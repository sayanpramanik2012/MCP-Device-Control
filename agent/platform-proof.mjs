import fs from'node:fs';import path from'node:path';import{readProtectedPolicy,assertProtectedStat}from'./protected-policy.mjs';
function need(ok){if(!ok)throw Error('DEDICATED_LINUX_ACCOUNT_REQUIRED');}
export function checkLinuxIdentity({uid,euid,gid,egid,groups,user,group,status,allowElevation=false}){
 need(uid>0&&uid===euid&&gid>0&&gid===egid&&user?.name==='dc-agent'&&user.uid===uid&&user.gid===gid&&['/var/lib/mcp-device-controller','/var/lib/desktop-control'].includes(user.home)&&['/usr/sbin/nologin','/sbin/nologin'].includes(user.shell)&&group?.name==='dc-agent'&&group.gid===gid&&groups.every(g=>g===gid)&&group.members.every(n=>n==='dc-agent'));
 const st=Object.fromEntries(status.trim().split('\n').map(line=>{const i=line.indexOf(':');return[line.slice(0,i),line.slice(i+1).trim()];}));
 if(!allowElevation)need(st.NoNewPrivs==='1');
 for(const field of (allowElevation?['CapInh','CapPrm','CapEff','CapAmb']:['CapInh','CapPrm','CapEff','CapBnd','CapAmb']))need(/^0+$/.test(st[field]??''));
 for(const [field,id]of [['Uid',uid],['Gid',gid]])need(st[field]?.split(/\s+/).length===4&&st[field].split(/\s+/).every(n=>Number(n)===id));
 return true;
}
function verifyWindowsPlatform({configPath,policyPath,codePath}){
 readProtectedPolicy(configPath);
 readProtectedPolicy(policyPath);
 const progRoots=['MCPDeviceController','DesktopControl'].map(d=>path.resolve(process.env.ProgramFiles||'C:\\Program Files',d).toLowerCase());
 const execResolved=path.resolve(process.execPath).toLowerCase();
 const codeResolved=path.resolve(codePath,'..').toLowerCase();
 if(!progRoots.some(r=>execResolved.startsWith(r+path.sep))||!progRoots.some(r=>codeResolved.startsWith(r+path.sep)))throw Error('UNPROTECTED_WINDOWS_INSTALL');
 if(fs.lstatSync(process.execPath).isSymbolicLink()||fs.lstatSync(path.resolve(codePath,'..')).isSymbolicLink())throw Error('UNPROTECTED_WINDOWS_INSTALL');
 return Object.freeze({verified:true,platform:'win32',dedicated_account:true,non_admin:true,protected_policy:true,protected_code:true});
}
export function verifyPlatform({configPath,policyPath,codePath}){
 if(process.platform==='win32')return verifyWindowsPlatform({configPath,policyPath,codePath});
 need(process.platform==='linux');const uid=process.getuid(),gid=process.getgid();
 const users=fs.readFileSync('/etc/passwd','utf8').split('\n').map(l=>l.split(':')).filter(r=>r.length===7),u=users.find(r=>r[0]==='dc-agent');const g=fs.readFileSync('/etc/group','utf8').split('\n').map(l=>l.split(':')).find(r=>r[0]==='dc-agent');
 checkLinuxIdentity({uid,euid:process.geteuid(),gid,egid:process.getegid(),groups:process.getgroups(),user:u&&{name:u[0],uid:Number(u[2]),gid:Number(u[3]),home:u[5],shell:u[6]},group:g&&{name:g[0],gid:Number(g[2]),members:g[3]?g[3].split(','):[]},status:fs.readFileSync('/proc/self/status','utf8'),allowElevation:process.env.DESKTOP_CONTROL_ALLOW_ELEVATION==='1'});
 need(users.every(r=>r[0]==='dc-agent'||Number(r[2])!==uid&&Number(r[3])!==gid));
 readProtectedPolicy(configPath);readProtectedPolicy(policyPath);
 const protect=file=>{const st=fs.lstatSync(file);assertProtectedStat(st,st.isDirectory()?'directory':'file');};
 for(const target of [process.execPath,path.resolve(codePath,'..')]){for(let p=target;;p=path.dirname(p)){protect(p);if(p==='/')break;}}
 let count=0;const walk=p=>{need(++count<30000);protect(p);if(fs.lstatSync(p).isDirectory())for(const name of fs.readdirSync(p))walk(path.join(p,name));};walk(path.resolve(codePath,'..'));
 return Object.freeze({verified:true,platform:'linux',dedicated_account:true,non_admin:true,protected_policy:true,protected_code:true});
}
