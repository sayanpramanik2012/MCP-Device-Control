import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import WebSocket from 'ws';
import {createExecutionCore}from'./execution-v2.mjs';import{createBoundedAudit}from'./local-audit.mjs';import{readProtectedPolicy}from'./protected-policy.mjs';import{exact}from'./trusted-context.mjs';
import {decodePolicyDocument}from'./policy-document.mjs';
export async function runStrictAgent(cfg,{syntheticTest=false,configPath}={}){
 const c=cfg.execution,u=new URL(cfg.gateway);if(syntheticTest&&!(u.protocol==='ws:'&&u.hostname==='127.0.0.1'))throw Error('SYNTHETIC_LOOPBACK_ONLY');
 if(c.share_root&&(path.resolve(c.audit_directory)===path.resolve(c.share_root)||path.resolve(c.audit_directory).startsWith(path.resolve(c.share_root)+path.sep)))throw Error('AUDIT_OUTSIDE_SHARE_REQUIRED');
 if(!syntheticTest)readProtectedPolicy(configPath);
 if(!fs.existsSync(c.audit_directory))fs.mkdirSync(c.audit_directory,{mode:0o700});
 const journal=createBoundedAudit({directory:c.audit_directory});
 function load(){let loaded;if(!syntheticTest)loaded=readProtectedPolicy(c.policy_file);else{const st=fs.lstatSync(c.policy_file);if(!st.isFile()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o077)!==0||st.nlink!==1||st.size>65536)throw Error('UNSAFE_SYNTHETIC_POLICY');const raw=fs.readFileSync(c.policy_file,'utf8');loaded={raw,policy:JSON.parse(raw)};}if(c.document_schema==='desktopcontrol-policy/v1'){const decoded=decodePolicyDocument(loaded.policy,cfg.device_id);if(decoded.mode!=='strict-bounded'||decoded.shareRoot!==c.share_root)throw Error('LOCAL_MODE_RESTART_REQUIRED');loaded.policy=decoded.policy;}return loaded;}
 let loaded=load(),raw=loaded.raw;const core=createExecutionCore({deviceId:cfg.device_id,policy:loaded.policy,shareRoot:c.share_root,audit:journal.write});let stopped=false,ws,retry,finish;
 const done=new Promise(resolve=>{finish=resolve;});
 function refresh(){try{loaded=load();if(loaded.raw!==raw){core.replacePolicy(loaded.policy);raw=loaded.raw;}return true;}catch{raw=null;try{core.replacePolicy(null);}catch{}return false;}}
 const describe=()=>({...core.describe(),synthetic_test:syntheticTest});
 function connect(){if(stopped)return;ws=new WebSocket(cfg.gateway,{headers:{authorization:`Bearer ${cfg.device_secret}`,'x-device-id':cfg.device_id},maxPayload:131072});let ping;
 ws.on('open',()=>{ws.send(JSON.stringify({type:'hello',device_id:cfg.device_id,protocol_version:1,name:cfg.name??cfg.device_id,platform:`${process.platform}-${process.arch}`,hostname:os.hostname(),tools:[],builtin_tools:[],custom_backends:false,execution:{version:2,trusted_context_version:1,mode:'strict-bounded',synthetic_test:syntheticTest},policy:describe()}));ping=setInterval(()=>ws.readyState===1&&ws.send(JSON.stringify({type:'ping'})),10000);});
 ws.on('message',async data=>{let m;try{m=JSON.parse(data.toString());}catch{return;}if(m.type==='hello_ack'||m.type==='pong')return;
 if(m.type==='config')return; // strict agent never starts remotely configured MCP backends
 const reply=result=>ws.readyState===1&&ws.send(JSON.stringify({type:'response',request_id:m.request_id,result}));
 if(m.type!=='request'&&m.type!=='execution_control')return;
 if(!refresh())return reply({status:'denied',reason:'POLICY_UNAVAILABLE'});
 try{
  if(m.type==='execution_control'){
   if(m.method==='grant/update'&&exact(m.params,['principal','revision'])){core.setGrant(m.params.principal,m.params.revision);return reply({status:'updated'});}
   if(m.method==='execution/invalidate'){core.invalidate();return reply({status:'invalidated'});}
   if(m.method==='execution/policy')return reply(describe());
   if(m.method==='execution/review'&&exact(m.params,['approval_id']))return reply(core.review(m.params.approval_id));
   if(m.method==='execution/decide'&&exact(m.params,['approval_id','decision','expected_revision','request_fingerprint','actor'])){const{approval_id,actor,...params}=m.params;return reply(core.decide(approval_id,params,actor));}
  }else if(m.method==='execution/execute'&&(exact(m.params,['request'])||exact(m.params,['request','approval_id'])))return reply(await core.execute(m.params.request,m.context,m.params.approval_id));
  return reply({status:'denied',reason:'STRICT_ROUTE_REQUIRED'});
 }catch{return reply({status:'denied',reason:'INVALID_CONTROL_OR_REQUEST'});}
 });
 ws.on('close',code=>{clearInterval(ping);core.invalidate();if(code===4003){stopped=true;process.exitCode=3;journal.close();finish();return;}if(!stopped)retry=setTimeout(connect,syntheticTest?100:1000);});ws.on('error',()=>{});
 }
 connect();
 const stop=()=>{stopped=true;clearTimeout(retry);ws?.terminate();core.invalidate();journal.close();finish();};process.once('SIGTERM',stop);process.once('SIGINT',stop);
 await done;process.removeListener('SIGTERM',stop);process.removeListener('SIGINT',stop);
}
