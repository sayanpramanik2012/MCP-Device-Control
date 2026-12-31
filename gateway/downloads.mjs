import fs from 'node:fs';
import path from 'node:path';
// Only publisher-built exact route entries. Never map URL paths to filesystem paths.
export function createDownloads(root, routes) {
 return (req,res)=>{
  const entry=Object.hasOwn(routes,req.url)?routes[req.url]:null;
  if(!entry)return false;
  if(!['GET','HEAD'].includes(req.method)){res.writeHead(405,{'allow':'GET, HEAD'});res.end();return true;}
  if(path.basename(entry.file)!==entry.file)throw Error('Invalid published filename');
  const fullPath=path.join(root,entry.file);
  if(entry.type.startsWith('text/plain')&&(entry.file.endsWith('.sh')||entry.file.endsWith('.ps1'))){
   fs.readFile(fullPath,'utf8',(err,text)=>{
    if(err){res.writeHead(503,{'cache-control':'no-store'});res.end();return;}
    const pub=(process.env.PUBLIC_DEVICE_URL||'').replace(/\/+$/,'');
    const ghRelease=process.env.MCP_DC_BASE_URL||'https://github.com/sayanpramanik2012/MCP-Device-Controller/releases/download/v0.2.0-completion.2';
    const hasLocal=fs.existsSync(path.join(root,'desktopcontrol-0.2.0-completion.2-linux-x64.tar.gz'))||fs.existsSync(path.join(root,'desktopcontrol-0.2.0-completion.2-linux-arm64.tar.gz'));
    let body=text;
    if(process.env.MCP_DC_BASE_URL||!hasLocal){
     body=body
      .replaceAll('https://devices.example.com/admin/releases/${VERSION}',ghRelease)
      .replaceAll('https://devices.example.com/admin/releases/$version',ghRelease);
    }
    if(pub)body=body.replaceAll('https://devices.example.com',pub);
    const buf=Buffer.from(body,'utf8');
    res.writeHead(200,{'content-type':entry.type,'content-length':buf.length,'x-content-type-options':'nosniff','cache-control':'no-store'});
    if(req.method==='HEAD'){res.end();return;}
    res.end(buf);
   });
   return true;
  }
  fs.open(fullPath,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW,(err,fd)=>{
   if(err){res.writeHead(503,{'cache-control':'no-store'});res.end();return;}
   fs.fstat(fd,(err,st)=>{
    if(err||!st.isFile()||st.nlink!==1){fs.close(fd,()=>{});res.writeHead(503);res.end();return;}
    res.writeHead(200,{'content-type':entry.type,'content-length':st.size,'x-content-type-options':'nosniff','cache-control':entry.immutable?'public, max-age=31536000, immutable':'no-store','etag':`"sha256-${entry.sha256}"`});
    if(req.method==='HEAD'){fs.close(fd,()=>{});res.end();return;}
    const stream=fs.createReadStream(null,{fd,autoClose:true});
    stream.on('error',()=>res.destroy());res.on('close',()=>stream.destroy());stream.pipe(res);
   });
  });
  return true;
 };
}