import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {exact} from './trusted-context.mjs';
const keys=['v','device_id','operation','command','argv','cwd'];
export function validOperation(r,deviceId,shareRoot){
 if(!exact(r,keys)||r.v!==1||r.device_id!==deviceId||!Array.isArray(r.argv))return false;
 if(r.operation==='host.hostname'||r.operation==='host.metadata')return r.command===(r.operation==='host.hostname'?'/usr/bin/hostname':'builtin:host.metadata')&&r.argv.length===0&&r.cwd==='/';
 return r.operation==='share.read'&&typeof shareRoot==='string'&&r.command==='builtin:share.read'&&r.cwd===shareRoot&&r.argv.length===1&&typeof r.argv[0]==='string'&&r.argv[0].length<=240&&r.argv[0].split('/').every(p=>/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(p)&&p!=='.'&&p!=='..');
}
function readShare(root,relative){
 if(!path.isAbsolute(root)||path.normalize(root)!==root||root==='/'||fs.realpathSync(root)!==root)throw Error('UNSAFE_SHARE');
 const dirs=[],parts=relative.split('/');
 try{
  let dir=fs.openSync(root,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);dirs.push(dir);
  for(const component of parts.slice(0,-1)){dir=fs.openSync(`/proc/self/fd/${dir}/${component}`,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);dirs.push(dir);}
  const fd=fs.openSync(`/proc/self/fd/${dir}/${parts.at(-1)}`,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{
   const before=fs.fstatSync(fd);if(!before.isFile()||before.nlink!==1||before.size>16384)throw Error('UNSAFE_SHARE_FILE');
   const buffer=Buffer.alloc(16385);let count=0,n;
   while(count<buffer.length&&(n=fs.readSync(fd,buffer,count,buffer.length-count,null))>0)count+=n;
   const after=fs.fstatSync(fd);if(count>16384||after.nlink!==1||after.size!==count||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs)throw Error('CHANGED_OR_LARGE_FILE');
   return buffer.subarray(0,count).toString('utf8');
  }finally{fs.closeSync(fd);}
 }finally{for(const fd of dirs.reverse())fs.closeSync(fd);}
}
export async function runOperation(request,shareRoot){
 if(request.operation==='host.hostname')return new Promise(resolve=>execFile('/usr/bin/hostname',[],{cwd:'/',shell:false,env:{LANG:'C',PATH:'/usr/bin:/bin'},timeout:2000,maxBuffer:4096},(error,stdout,stderr)=>resolve({code:error?.code??0,stdout,stderr})));
 if(request.operation==='host.metadata')return{code:0,stdout:JSON.stringify({hostname:os.hostname(),platform:os.platform(),release:os.release(),arch:os.arch()}),stderr:''};
 try{return{code:0,stdout:readShare(shareRoot,request.argv[0]),stderr:''};}catch{return{code:'SHARE_READ_DENIED',stdout:'',stderr:''};}
}
