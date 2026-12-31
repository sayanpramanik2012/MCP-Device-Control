REGISTRY_URL = os.environ.get('MCP_DC_REGISTRY_URL', 'https://devices.example.com').rstrip('/')
GATEWAY_WS_URL = REGISTRY_URL.replace('https://', 'wss://', 1) + '/device'
#!/usr/bin/python3
"""Dedicated native installer. Root: run ONLY an administrator-published immutable copy.
Fixture mode is non-root, filesystem-only and never invokes OS/service/enrollment commands.
"""
import argparse
import fcntl
import grp
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import platform
import pwd
import re
import shutil
import stat
import subprocess
import sys

ACCOUNT = 'dc-agent'
CONF = '/etc/mcp-device-controller'
APP = '/opt/mcp-device-controller/releases'
UNIT = '/etc/systemd/system/mcp-device-controller-agent.service'
STATE = CONF + '/installer-state.json'
CREDENTIAL = CONF + '/credential.json'
SNAP_TARGETS = [CONF + '/device.json', CONF + '/policy.json', UNIT, STATE]
SAFE_ENV = {'PATH':'/usr/sbin:/usr/bin:/sbin:/bin', 'LANG':'C.UTF-8', 'HOME':'/root'}

class Refused(Exception):
    pass

def require(value, message):
    if not value:
        raise Refused(message)

def encoded(value):
    return (json.dumps(value, sort_keys=True, indent=2) + '\n').encode()

def safe_relative(name):
    require(isinstance(name, str) and re.fullmatch(r'[A-Za-z0-9_./@+-]+', name), 'Invalid bundle member')
    p = PurePosixPath(name)
    require(not p.is_absolute() and all(x not in ('', '.', '..') for x in name.split('/')), 'Unsafe bundle member')
    return name

def secure_chain(path, owner, allow_leaf_write=False):
    """No symlink traversal; existing ancestors must have expected owner and no group/other writes."""
    path = Path(path)
    require(path.is_absolute(), 'Absolute path required')
    for p in [*reversed(path.parents), path]:
        try:
            s = p.lstat()
        except FileNotFoundError:
            continue
        require(not stat.S_ISLNK(s.st_mode), 'Symlink refused')
        if p == path and allow_leaf_write:
            continue
        require(s.st_uid == owner and not s.st_mode & 0o022, 'Untrusted ownership or writable ancestor')

def snapshot_file(path, max_bytes, trusted_owner=None):
    """Open every component with NOFOLLOW, hold fd, bound read, check identity/metadata around read."""
    path = Path(path)
    require(path.is_absolute(), 'Absolute source required')
    fd = os.open('/', os.O_RDONLY | os.O_DIRECTORY)
    try:
        for part in path.parts[1:-1]:
            new = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = new
        source = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
        try:
            before = os.fstat(source)
            require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1, 'Source must be a single-link regular file')
            require(before.st_size <= max_bytes, 'Source exceeds size limit')
            if trusted_owner is not None:
                require(before.st_uid == trusted_owner and not before.st_mode & 0o022, 'Writable source refused')
            data = bytearray()
            while len(data) <= max_bytes:
                chunk = os.read(source, min(65536, max_bytes + 1 - len(data)))
                if not chunk:
                    break
                data.extend(chunk)
            after = os.fstat(source)
            require(len(data) <= max_bytes and len(data) == before.st_size, 'Source changed or exceeds limit')
            require((before.st_dev,before.st_ino,before.st_size,before.st_mtime_ns,before.st_ctime_ns) ==
                    (after.st_dev,after.st_ino,after.st_size,after.st_mtime_ns,after.st_ctime_ns), 'Source changed while reading')
            return bytes(data)
        finally:
            os.close(source)
    finally:
        os.close(fd)

class Installer:
    def __init__(self, args):
        self.args = args
        self.fixture = args.fixture_root is not None
        if self.fixture:
            require(os.geteuid() != 0, 'Fixture mode refuses root')
            self.root = Path(args.fixture_root).absolute()
            # The fixture root may live beneath a normal root-owned /home or /var; check its own chain separately.
            require(self.root.is_dir() and self.root.lstat().st_uid == os.geteuid() and not self.root.lstat().st_mode & 0o077,
                    'Private disposable fixture root required')
            require(self.root.resolve() == self.root, 'Fixture root must not traverse symlinks')
            require(snapshot_file(self.root / '.desktopcontrol-fixture', 128) == b'DISPOSABLE-NATIVE-INSTALLER-FIXTURE\n', 'Fixture marker missing')
            self.owner = os.geteuid()
            self.uid, self.gid = 10001,10001
        else:
            require(os.geteuid() == 0, 'Administrator provisioning required; no automatic elevation')
            self.root = Path('/')
            self.owner = 0
            secure_chain(Path(__file__).absolute(), 0)
            self.uid = self.gid = None
        self.owners = {}
        self.check_destinations()

    def p(self, absolute):
        require(absolute.startswith('/') and '..' not in Path(absolute).parts, 'Invalid destination')
        return self.root / absolute.lstrip('/')

    def check_destinations(self):
        for target in [CONF, APP, '/etc/systemd/system', '/run/mcp-device-controller-installer']:
            if not self.fixture:
                secure_chain(self.p(target), 0)
            else:
                current = self.p(target)
                while current != self.root:
                    if current.exists() or current.is_symlink():
                        s = current.lstat()
                        require(not stat.S_ISLNK(s.st_mode) and s.st_uid == self.owner and not s.st_mode & 0o022,
                                'Fixture destination boundary refused')
                    current = current.parent

    def ownership(self, absolute, uid, gid):
        if self.fixture:
            self.owners[absolute] = [uid,gid]
            ledger = self.root / '.fixture-ownership.json'
            old = json.loads(ledger.read_text()) if ledger.exists() else {}
            old.update(self.owners)
            ledger.write_bytes(encoded(old))
        else:
            os.chown(self.p(absolute), uid, gid, follow_symlinks=False)

    def ensure_parents(self,path):
        missing=[]
        cursor=path.parent
        while not cursor.exists():
            require(not cursor.is_symlink(),'Parent symlink refused')
            missing.append(cursor)
            cursor=cursor.parent
        require(not cursor.is_symlink(),'Parent symlink refused')
        for parent in reversed(missing):
            parent.mkdir(mode=0o755)
            parent.chmod(0o755)

    def directory(self, absolute, mode=0o755, uid=0, gid=0):
        path = self.p(absolute)
        self.ensure_parents(path)
        # Only trusted destinations, or initial fixed writable leaf, are created by administrator.
        path.mkdir(mode=mode, exist_ok=True)
        require(not path.is_symlink() and path.is_dir(), 'Directory boundary refused')
        os.chmod(path, mode)
        self.ownership(absolute, uid, gid)

    def write(self, absolute, data, mode=0o644, gid=0):
        self.check_destinations()
        path = self.p(absolute)
        self.ensure_parents(path)
        require(not path.is_symlink(), 'Destination symlink refused')
        tmp = path.parent / ('.' + path.name + '.installer-tmp')
        if tmp.exists() or tmp.is_symlink():
            stale=tmp.lstat()
            require(stat.S_ISREG(stale.st_mode) and stale.st_nlink==1 and stale.st_uid==self.owner and
                    not stale.st_mode & 0o022,'Untrusted stale atomic-write file')
            tmp.unlink()
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode)
        try:
            with os.fdopen(fd, 'wb') as f:
                f.write(data)
                f.flush()
                os.fsync(f.fileno())
            os.chmod(tmp, mode)
            if not self.fixture:
                os.chown(tmp,0,gid,follow_symlinks=False)
            os.replace(tmp,path)
            dfd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                os.fsync(dfd)
            finally:
                os.close(dfd)
            self.ownership(absolute,0,gid)
        finally:
            if tmp.exists():
                tmp.unlink()

    def command(self, argv, interactive=False):
        if self.fixture:
            with (self.root / '.fixture-commands.jsonl').open('a') as f:
                f.write(json.dumps(argv) + '\n')
            if argv[0]=='/usr/bin/systemctl':
                path=self.root/'.fixture-service.json'
                state=json.loads(path.read_text()) if path.exists() else {'active':False,'enabled':False,'starts':0}
                operation=argv[1]
                if operation=='stop':
                    state['active']=False
                elif operation=='disable':
                    state['enabled']=False
                elif operation=='enable':
                    require(self.p(UNIT).is_file() and self.p(CONF+'/device.json').is_file(),'FIXTURE start without installed unit/config')
                    state['enabled']=True
                    state['active']=self.args.fixture_fail!='service-start'
                    state['runtime']=json.loads(self.p(CONF+'/device.json').read_text())['desktop_commander']['command'][0]
                    state['starts']+=1
                elif operation=='is-active':
                    require(state['active'],'FIXTURE service is not active')
                elif operation=='daemon-reload':
                    state['unit_loaded']=self.p(UNIT).is_file()
                else:
                    raise Refused('Unexpected fixture service command')
                path.write_bytes(encoded(state))
                path.chmod(0o600)
            return ''
        binary = Path(argv[0]).resolve(strict=True)
        secure_chain(binary, 0)
        result = subprocess.run([str(binary),*argv[1:]], env=SAFE_ENV, text=True, check=True,
                                stdout=None if interactive else subprocess.PIPE, timeout=240)
        return result.stdout or ''

    def service(self, *argv):
        result=self.command(['/usr/bin/systemctl',*argv])
        if argv[:2]==('enable','--now'):
            self.checkpoint('service-start')
        return result

    def checkpoint(self, name):
        if self.fixture and self.args.fixture_fail == name:
            raise Refused('FIXTURE interrupted at ' + name)

    def account(self,create=False):
        if self.fixture:
            if not (self.root / '.fixture-account').exists():
                require(create,'Managed dedicated account missing; explicit repair required')
                self.command(['/usr/sbin/useradd','--system','--user-group','--home-dir','/var/lib/mcp-device-controller','--shell','/usr/sbin/nologin',ACCOUNT])
                (self.root / '.fixture-account').write_text(ACCOUNT)
            return
        try:
            user = pwd.getpwnam(ACCOUNT)
        except KeyError:
            require(create,'Managed dedicated account missing; explicit repair required')
            self.command(['/usr/sbin/useradd','--system','--user-group','--home-dir','/var/lib/mcp-device-controller','--shell','/usr/sbin/nologin',ACCOUNT])
            user = pwd.getpwnam(ACCOUNT)
        require(user.pw_uid != 0 and user.pw_dir == '/var/lib/mcp-device-controller' and
                user.pw_shell in ('/usr/sbin/nologin','/sbin/nologin') and
                grp.getgrgid(user.pw_gid).gr_name == ACCOUNT and
                set(os.getgrouplist(ACCOUNT,user.pw_gid)) == {user.pw_gid}, 'Dedicated account has unexpected identity/groups/home/shell')
        self.uid,self.gid = user.pw_uid,user.pw_gid

    def bundle(self):
        root = Path(self.args.bundle).absolute()
        require(root.resolve() == root, 'Bundle symlink traversal refused')
        if not self.fixture:
            secure_chain(root,0)
        raw = snapshot_file(root / 'manifest.json', 4*1024*1024, None if self.fixture else 0)
        require(hashlib.sha256(raw).hexdigest() == self.args.manifest_sha256, 'Manifest digest mismatch')
        m = json.loads(raw)
        require(m.get('format') == 1 and re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.-]+)?',m.get('release','')), 'Unsupported manifest/release')
        machine = {'aarch64':'arm64','x86_64':'x64'}.get(platform.machine())
        require(m.get('platform') == 'linux-'+str(machine), 'Bundle platform mismatch')
        require(re.fullmatch(r'\d+\.\d+\.\d+',m.get('node_version','')), 'Exact Node version required')
        major,minor,_ = map(int,m['node_version'].split('.'))
        require(major>22 or major==22 and minor>=13, 'Node >=22.13 required')
        require(m.get('agent_entry') == 'agent/agent.js' and m.get('runtime_entry') == 'runtime/bin/node', 'Unsupported executable layout')
        b = m.get('backend',{})
        require(b.get('package') == '@wonderwhy-er/desktop-commander' and re.fullmatch(r'\d+\.\d+\.\d+',b.get('version','')),
                'Exact backend package/version required')
        safe_relative(b.get('entry'))
        policy = m.get('policy',{})
        require(policy.get('schema') == 'desktopcontrol-policy/v1' and policy.get('file') == 'policy.json' and
                isinstance(policy.get('review_id'),str) and 1<=len(policy['review_id'])<=120, 'Reviewed versioned policy required')
        files = m.get('files')
        require(isinstance(files,dict) and 4<=len(files)<=20000, 'Invalid manifest file inventory')
        total = 0
        bodies = {}
        for name, meta in files.items():
            safe_relative(name)
            require(name != 'manifest.json' and isinstance(meta,dict), 'Invalid member metadata')
            require(type(meta.get('size')) is int and 0<=meta['size']<=128*1024*1024 and meta.get('mode') in (0o644,0o755), 'Invalid size/mode')
            total += meta['size']
            require(total<=256*1024*1024, 'Bundle exceeds bounded staging budget')
            if not self.fixture:
                secure_chain(root / name,0)
            body = snapshot_file(root / name,meta['size'],None if self.fixture else 0)
            require(len(body)==meta['size'] and hashlib.sha256(body).hexdigest()==meta.get('sha256'), 'Bundle member integrity mismatch')
            bodies[name]=body
        require(all(name in files for name in [m['agent_entry'],m['runtime_entry'],b['entry'],'policy.json']), 'Missing required bundle member')
        require(files[m['runtime_entry']]['mode']==0o755, 'Runtime must be executable')
        p = json.loads(bodies['policy.json'])
        require(isinstance(p,dict) and p.get('schema_version')==1 and p.get('replace_defaults') is False and
                p.get('allow_custom_backends') is False and p.get('allowed_paths')==['/var/lib/mcp-device-controller/workspace'],
                'Policy v1 boundary requires defaults retained, custom backends off and dedicated workspace')
        return m,raw,bodies

    def release(self,m,raw,bodies):
        base = APP+'/'+m['release']
        dest = self.p(base)
        if dest.exists() and not (dest/'manifest.json').exists():
            # No complete marker means it was never eligible for service activation.
            require(not dest.is_symlink(),'Partial release symlink refused')
            if not self.fixture:
                secure_chain(dest,0)
                for parent,dirs,files in os.walk(dest,followlinks=False):
                    for child in dirs+files:
                        secure_chain(Path(parent)/child,0)
            shutil.rmtree(dest)
        if dest.exists():
            require(snapshot_file(dest / 'manifest.json',4*1024*1024)==raw, 'Release name already exists with different content')
            for name,body in bodies.items():
                require(snapshot_file(dest / name,len(body))==body,'Existing release integrity mismatch')
            return base
        # Fully validated in-memory bytes, never re-open user input after validation.
        self.directory(base,0o755)
        for name,body in bodies.items():
            self.write(base+'/'+name,body,m['files'][name]['mode'])
            self.checkpoint('during-copy')
        self.write(base+'/manifest.json',raw)
        return base

    def verify_runtime(self,base,m):
        if self.fixture:
            self.command(['fixture-runtime-version-NOT-EXECUTED',m['node_version']])
            return
        actual=self.command(['/usr/sbin/runuser','--user',ACCOUNT,'--',base+'/'+m['runtime_entry'],'--version'])
        require(actual.strip()=='v'+m['node_version'],'Bundled runtime version does not match manifest')

    def enroll(self,base,m):
        if self.p(CREDENTIAL).exists():
            return json.loads(snapshot_file(self.p(CREDENTIAL),65536))
        self.directory('/var/lib/mcp-device-controller-enrollment',0o700,self.uid,self.gid)
        staged=self.p('/var/lib/mcp-device-controller-enrollment/device.json')
        if not staged.exists():
            if self.fixture:
                self.command(['fixture-enrollment','NOT-GOOGLE',ACCOUNT])
                cfg={'gateway':GATEWAY_WS_URL,'device_id':'FIXTURE-DEVICE','device_secret':'FIXTURE-NOT-A-REAL-SECRET','name':'FIXTURE'}
                # Simulated worker output, never a real pairing request or root write on production.
                staged.write_bytes(encoded(cfg))
                staged.chmod(0o600)
                self.ownership('/var/lib/mcp-device-controller-enrollment/device.json',self.uid,self.gid)
            else:
                # Bundled code runs only as the unprivileged worker, never as administrator.
                self.command(['/usr/sbin/runuser','--user',ACCOUNT,'--','/usr/bin/env','-i','HOME=/var/lib/mcp-device-controller',
                              'PATH='+base+'/runtime/bin:/usr/bin:/bin',base+'/'+m['runtime_entry'],base+'/'+m['agent_entry'],
                              'pair','--registry',REGISTRY_URL,'--config','/var/lib/mcp-device-controller-enrollment/device.json'],interactive=True)
        self.checkpoint('after-worker-enrollment')
        cfg=json.loads(snapshot_file(staged,65536))
        require(isinstance(cfg,dict) and cfg.get('gateway')==GATEWAY_WS_URL and
                all(isinstance(cfg.get(k),str) and 1<=len(cfg[k])<=4096 for k in ['device_id','device_secret','name']), 'Invalid enrollment output')
        # Never import command/extra_path/custom-backend settings from worker-writable output.
        credential={k:cfg[k] for k in ['gateway','device_id','device_secret','name']}
        self.write(CREDENTIAL,encoded(credential),0o640,self.gid)
        return credential

    def capture(self):
        result={}
        for target in SNAP_TARGETS:
            path=self.p(target)
            result[target]=None if not path.exists() else {
                'data':snapshot_file(path,1024*1024).hex(),
                'mode':stat.S_IMODE(path.lstat().st_mode),
                'gid':self.gid if target in (CONF+'/device.json',CONF+'/policy.json') else 0}
        return result

    def restore(self, snapshot):
        require(isinstance(snapshot,dict) and set(snapshot)==set(SNAP_TARGETS),'Invalid recovery inventory')
        if snapshot[UNIT] is not None and snapshot[STATE] is not None:
            self.verify_release(json.loads(bytes.fromhex(snapshot[STATE]['data'])))
        for target,record in snapshot.items():
            if record is None:
                path=self.p(target)
                if path.exists():
                    require(not path.is_symlink(),'Recovery symlink refused')
                    path.unlink()
            else:
                self.write(target,bytes.fromhex(record['data']),record['mode'],record['gid'])
        self.service('daemon-reload')
        if snapshot[UNIT] is not None:
            self.service('enable','--now','mcp-device-controller-agent.service')
            self.service('is-active','--quiet','mcp-device-controller-agent.service')

    def begin(self):
        self.write(CONF+'/pending.json',encoded(self.capture()),0o600)
        if self.p(UNIT).exists():
            self.service('stop','mcp-device-controller-agent.service')

    def finish(self):
        pending=self.p(CONF+'/pending.json')
        pending.unlink()

    def recover(self):
        pending=self.p(CONF+'/pending.json')
        if pending.exists():
            self.account()
            snapshot=json.loads(snapshot_file(pending,8*1024*1024))
            if self.p(UNIT).exists():
                self.service('stop','mcp-device-controller-agent.service')
                if snapshot[UNIT] is None:
                    self.service('disable','mcp-device-controller-agent.service')
            self.restore(snapshot)
            self.finish()

    def rollback(self):
        self.account()
        path=self.p(CONF+'/rollback.json')
        require(path.exists(),'No retained rollback snapshot')
        previous=json.loads(snapshot_file(path,8*1024*1024))
        # Verify all old immutable release bytes against its pinned manifest before restart.
        state=previous[STATE]
        require(state is not None,'No previous installed release')
        old=json.loads(bytes.fromhex(state['data']))
        self.verify_release(old)
        current=self.capture()
        self.begin()
        self.restore(previous)
        self.write(CONF+'/rollback.json',encoded(current),0o600)
        self.finish()
        print('Rollback completed; credential preserved')

    def verify_release(self,state):
        release=state.get('release','')
        require(re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.-]+)?',release),'Invalid installed release')
        base=self.p(APP+'/'+release)
        raw=snapshot_file(base/'manifest.json',4*1024*1024)
        require(hashlib.sha256(raw).hexdigest()==state.get('manifest_sha256'),'Retained manifest changed')
        m=json.loads(raw)
        for name,meta in m['files'].items():
            safe_relative(name)
            body=snapshot_file(base/name,128*1024*1024)
            require(len(body)==meta['size'] and hashlib.sha256(body).hexdigest()==meta['sha256'],'Retained release integrity mismatch')

    def uninstall(self):
        if not self.p(STATE).exists():
            print('No managed installation; nothing removed')
            return
        state=json.loads(snapshot_file(self.p(STATE),65536))
        if state.get('installed') is False:
            print('Already uninstalled; private state preserved')
            return
        self.account()
        self.begin()
        self.service('disable','mcp-device-controller-agent.service')
        if self.p(UNIT).exists():
            self.p(UNIT).unlink()
        self.service('daemon-reload')
        self.write(STATE,encoded(dict(state,installed=False)),0o600)
        self.finish()
        print('Managed launch unit removed; account, releases, workspace, policy and credential preserved')

    def install(self):
        m,raw,bodies=self.bundle()
        marker=self.p(CONF+'/managed.json')
        if not marker.exists():
            require(not any(self.p(p).exists() for p in [CONF,UNIT,APP,'/var/lib/mcp-device-controller','/var/lib/mcp-device-controller-enrollment']),'Unmanaged installation target exists; explicit migration required')
        else:
            require(snapshot_file(marker,128)==b'{"installer_format":1}\n','Unmanaged or incompatible installation marker')
        old=None
        if self.p(STATE).exists():
            old=json.loads(snapshot_file(self.p(STATE),65536))
        if old and old.get('installed',True):
            if old.get('release')==m['release'] and old.get('manifest_sha256')==self.args.manifest_sha256:
                self.account()
                self.release(m,raw,bodies)
                print('Release already installed; enrollment and service unchanged')
                return
            require(self.args.action=='update','Another release installed; use explicit update')
        elif self.args.action=='update':
            raise Refused('Update requires an installed release')
        self.account(create=not marker.exists())
        self.directory(CONF,0o750,0,self.gid)
        if not marker.exists():
            self.write(CONF+'/managed.json',b'{"installer_format":1}\n',0o600)
        self.directory(APP)
        self.directory('/var/lib/mcp-device-controller',0o700,self.uid,self.gid)
        if self.fixture:
            self.directory('/var/lib/mcp-device-controller/workspace',0o700,self.uid,self.gid)
        else:
            self.command(['/usr/sbin/runuser','--user',ACCOUNT,'--','/usr/bin/mkdir','-p','/var/lib/mcp-device-controller/workspace'])
        base=self.release(m,raw,bodies)
        self.verify_runtime(base,m)
        self.begin()
        credential=self.enroll(base,m)
        self.checkpoint('after-enrollment')
        config=dict(credential, desktop_commander={'command':[base+'/'+m['runtime_entry'],base+'/'+m['backend']['entry']]})
        self.write(CONF+'/device.json',encoded(config),0o640,self.gid)
        self.write(CONF+'/policy.json',bodies['policy.json'],0o640,self.gid)
        self.checkpoint('after-config')
        unit='\n'.join(['[Unit]','Description=MCP Device Controller dedicated native worker','After=network-online.target','Wants=network-online.target','','[Service]',
                        'User=dc-agent','Group=dc-agent','WorkingDirectory=/var/lib/mcp-device-controller','Environment=HOME=/var/lib/mcp-device-controller',
                        'Environment=PATH='+base+'/runtime/bin:/usr/bin:/bin',
                        'ExecStart='+base+'/'+m['runtime_entry']+' '+base+'/'+m['agent_entry']+' --config /etc/mcp-device-controller/device.json --policy /etc/mcp-device-controller/policy.json',
                        'StateDirectory=mcp-device-controller','StateDirectoryMode=0700','UMask=0077','NoNewPrivileges=yes','CapabilityBoundingSet=',
                        'AmbientCapabilities=','ProtectSystem=strict','ProtectHome=yes','PrivateTmp=yes','RestrictSUIDSGID=yes',
                        'ReadOnlyPaths=/opt/mcp-device-controller /etc/mcp-device-controller','ReadWritePaths=/var/lib/mcp-device-controller',
                        'Restart=on-failure','RestartSec=5','','[Install]','WantedBy=multi-user.target',''])
        self.write(UNIT,unit.encode())
        self.checkpoint('after-unit')
        self.service('daemon-reload')
        self.service('enable','--now','mcp-device-controller-agent.service')
        self.service('is-active','--quiet','mcp-device-controller-agent.service')
        self.checkpoint('after-service')
        self.write(STATE,encoded({'release':m['release'],'manifest_sha256':self.args.manifest_sha256,'installed':True}),0o600)
        self.checkpoint('after-state')
        if old and old.get('installed',True):
            self.write(CONF+'/rollback.json',snapshot_file(self.p(CONF+'/pending.json'),8*1024*1024),0o600)
        self.finish()
        print('FIXTURE install passed; no OS commands or Google requests' if self.fixture else 'Dedicated service active; registry/reboot acceptance remains required')

    def run(self):
        # Serialize all lifecycle actions before any production mutation.
        self.directory('/run/mcp-device-controller-installer',0o700)
        lock=self.p('/run/mcp-device-controller-installer/lock')
        fd=os.open(lock,os.O_WRONLY|os.O_CREAT|os.O_NOFOLLOW,0o600)
        try:
            fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
            self.recover()
            if self.args.action in ('install','update'):
                self.install()
            elif self.args.action=='rollback':
                self.rollback()
            elif self.args.action=='recover':
                print('Pending transaction recovered; credential preserved')
            else:
                self.uninstall()
        finally:
            os.close(fd)

def main():
    os.umask(0o077)
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--fixture-root')
    p.add_argument('action',choices=['install','update','rollback','uninstall','recover'])
    p.add_argument('--bundle')
    p.add_argument('--manifest-sha256')
    p.add_argument('--fixture-fail')
    args=p.parse_args()
    try:
        require(not args.fixture_fail or args.fixture_root,'Fault injection is fixture-only')
        if args.action in ('install','update'):
            require(args.bundle and re.fullmatch('[a-f0-9]{64}',args.manifest_sha256 or ''),'Pinned manifest SHA256 and bundle required')
        Installer(args).run()
        return 0
    except (Refused,OSError,ValueError,KeyError,subprocess.SubprocessError) as exc:
        # Never print parsed credential material or child output on failure.
        print('MCP Device Controller installer refused: '+(str(exc) if isinstance(exc,Refused) else type(exc).__name__),file=sys.stderr)
        return 1

if __name__=='__main__':
    sys.exit(main())
