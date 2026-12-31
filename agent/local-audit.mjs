// Bounded append journal with automatic log rotation, not tamper-proof against another same-UID process.
import fs from 'node:fs';import path from 'node:path';
const allowed=new Set(['v','event','device_id','policy_revision','grant_revision','approval_id','request_id','operation','outcome','principal_id']);
export function createBoundedAudit({directory,maxBytes=2097152,maxRecords=8192,maxArchives=5}){
 if(!Number.isSafeInteger(maxBytes)||maxBytes<256||maxBytes>16777216||!Number.isSafeInteger(maxRecords)||maxRecords<1||maxRecords>100000||!Number.isSafeInteger(maxArchives)||maxArchives<0||maxArchives>20)throw Error('INVALID_AUDIT_LIMIT');
 const isWin=process.platform==='win32';
 const dir=fs.lstatSync(directory);
 if(!dir.isDirectory()||dir.isSymbolicLink()||(!isWin&&(dir.uid!==process.getuid()||(dir.mode&0o077)!==0))||fs.realpathSync(directory).toLowerCase()!==path.resolve(directory).toLowerCase())throw Error('UNSAFE_AUDIT_DIRECTORY');
 const file=path.join(directory,'events.jsonl');
 const openFlags=fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_APPEND|(isWin?0:fs.constants.O_NOFOLLOW);
 const syncDir=()=>{if(!isWin){const dfd=fs.openSync(directory,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(dfd);}finally{fs.closeSync(dfd);}}};
 let fd=fs.openSync(file,openFlags,0o600);
 const check=()=>{const st=fs.fstatSync(fd);if(!st.isFile()||(!isWin&&(st.uid!==process.getuid()||(st.mode&0o077)!==0||st.nlink!==1)))throw Error('UNSAFE_AUDIT_FILE');return st;};
 let size=0,count=0,closed=false;
 const rotate=()=>{
  fs.closeSync(fd);fd=-1;
  if(maxArchives>0){
   const oldest=path.join(directory,`events.${maxArchives}.jsonl`);
   if(fs.existsSync(oldest))fs.rmSync(oldest,{force:true});
   for(let i=maxArchives-1;i>=1;i--){
    const src=path.join(directory,`events.${i}.jsonl`);
    if(fs.existsSync(src))fs.renameSync(src,path.join(directory,`events.${i+1}.jsonl`));
   }
   if(fs.existsSync(file))fs.renameSync(file,path.join(directory,'events.1.jsonl'));
  }else if(fs.existsSync(file)){
   fs.rmSync(file,{force:true});
  }
  fd=fs.openSync(file,openFlags,0o600);
  size=check().size;count=0;
  syncDir();
 };
 try{
  size=check().size;
  count=fs.readFileSync(file,'utf8').split('\n').length-1;
  if(size>=maxBytes||count>=maxRecords)rotate();
  else syncDir();
 }catch(e){if(fd>=0)try{fs.closeSync(fd);}catch{}throw e;}
 return Object.freeze({write(event){
  if(closed)throw Error('AUDIT_CLOSED');if(check().size!==size)throw Error('AUDIT_CHANGED');
  const safe={timestamp:new Date().toISOString()};
  for(const[k,v]of Object.entries(event))if(allowed.has(k)){if(v!==null&&typeof v!=='number'&&(typeof v!=='string'||v.length>160||/[\u0000-\u001f]/.test(v)))throw Error('INVALID_AUDIT_METADATA');safe[k]=v;}
  const record=Buffer.from(JSON.stringify(safe)+'\n');
  if(record.length>maxBytes)throw Error('AUDIT_FULL');
  if(size+record.length>maxBytes||count>=maxRecords)rotate();
  let offset=0;while(offset<record.length)offset+=fs.writeSync(fd,record,offset,record.length-offset);fs.fsyncSync(fd);size+=record.length;count++;
 },close(){if(!closed){closed=true;if(fd>=0){fs.closeSync(fd);fd=-1;}}}});
}
