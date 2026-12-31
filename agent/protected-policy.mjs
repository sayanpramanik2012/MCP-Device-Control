// POSIX & Windows policy trust checks.
import fs from 'node:fs';
import path from 'node:path';

export function assertProtectedStat(st, kind) {
  if (st.uid!==0 || (st.mode & 0o022)!==0 || st.isSymbolicLink() || (kind==='file' ? !st.isFile() || st.nlink!==1 : !st.isDirectory())) throw new Error('UNPROTECTED_POLICY_PATH');
}

function readProtectedWindowsPolicy(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || path.normalize(file) !== file) throw new Error('INVALID_POLICY_PATH');
  const programDataRoots = ['MCPDeviceController', 'DesktopControl'].map((d) => path.resolve(process.env.ProgramData || 'C:\\ProgramData', d).toLowerCase());
  const resolved = path.resolve(file).toLowerCase();
  if (!programDataRoots.some((root) => resolved.startsWith(root + path.sep))) throw new Error('UNPROTECTED_POLICY_PATH');
  const st = fs.lstatSync(file);
  if (!st.isFile() || st.isSymbolicLink()) throw new Error('UNPROTECTED_POLICY_PATH');
  if (st.size > 65536) throw new Error('POLICY_TOO_LARGE');
  const raw = fs.readFileSync(file, 'utf8');
  if (Buffer.byteLength(raw, 'utf8') > 65536) throw new Error('POLICY_TOO_LARGE');
  return { raw, policy: JSON.parse(raw) };
}

export function readProtectedPolicy(file) {
  if (process.platform === 'win32') return readProtectedWindowsPolicy(file);
  if (process.platform!=='linux' || typeof file!=='string' || !path.isAbsolute(file) || path.normalize(file)!==file) throw new Error('INVALID_POLICY_PATH');
  assertProtectedStat(fs.lstatSync(file),'file');
  for(let dir=path.dirname(file);;dir=path.dirname(dir)) {
    assertProtectedStat(fs.lstatSync(dir),'directory');
    if(dir==='/') break;
  }
  const fd=fs.openSync(file,fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const before=fs.fstatSync(fd);
    assertProtectedStat(before,'file');
    if(before.size>65536) throw new Error('POLICY_TOO_LARGE');
    const buffer=Buffer.alloc(65537);
    let count=0, read;
    while(count<buffer.length && (read=fs.readSync(fd,buffer,count,buffer.length-count,null))>0) count+=read;
    if(count>65536) throw new Error('POLICY_TOO_LARGE');
    const after=fs.fstatSync(fd);
    if(before.ino!==after.ino || before.dev!==after.dev || before.mtimeMs!==after.mtimeMs || before.ctimeMs!==after.ctimeMs || before.size!==count) throw new Error('POLICY_CHANGED_DURING_READ');
    const raw=buffer.subarray(0,count).toString('utf8');
    return {raw,policy:JSON.parse(raw)};
  } finally { fs.closeSync(fd); }
}
