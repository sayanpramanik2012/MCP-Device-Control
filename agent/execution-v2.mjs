import {randomUUID} from 'node:crypto';
import {validOperation,runOperation} from './bounded-operations.mjs';
import {exact,principalKey,principalId,validPrincipal,validContext,validRevision,validGrantRevision} from './trusted-context.mjs';
const keys=['v','device_id','operation','command','argv','cwd'];
const binding=r=>JSON.stringify(keys.map(k=>r[k]));
const deny=reason=>({status:'denied',reason});
export function createExecutionCore({deviceId,policy:input,audit,shareRoot}){
 const validRequest=(r,id)=>validOperation(r,id,shareRoot);
 if(process.platform!=='linux'||process.getuid?.()===0||process.geteuid?.()===0)throw Error('ORDINARY_LINUX_ONLY');
 if(typeof audit!=='function')throw Error('AUDIT_REQUIRED');
 let policy,active=false,lastTime=performance.now();
 const approvals=new Map(),grants=new Map();
 function replacePolicy(p){policy=null;approvals.clear();if(!exact(p,['v','device_id','revision','default','approval_ttl_ms','rules'])||p.v!==1||p.device_id!==deviceId||!validRevision(p.revision)||p.default!=='deny'||!Number.isInteger(p.approval_ttl_ms)||p.approval_ttl_ms<1||p.approval_ttl_ms>300000||!Array.isArray(p.rules)||p.rules.length>128)throw Error('INVALID_POLICY');for(const rule of p.rules){if(!exact(rule,[...keys,'decision'])||!['allow','ask','deny'].includes(rule.decision))throw Error('INVALID_POLICY');const {decision,...r}=rule;if(!validRequest(r,deviceId))throw Error('INVALID_POLICY_OPERATION');}policy=structuredClone(p);}
 replacePolicy(input);
 function emit(event,fields={}){const out=audit({v:2,event,device_id:deviceId,policy_revision:policy?.revision??null,...fields});if(out&&typeof out.then==='function'){Promise.resolve(out).catch(()=>{});throw Error('SYNC_AUDIT_REQUIRED');}}
 function tick(){const t=performance.now();if(t<lastTime||!Number.isFinite(t)){invalidate();throw Error('CLOCK_INVALID');}lastTime=t;for(const [id,a]of approvals)if(t>=a.deadline)approvals.delete(id);return t;}
 function invalidate(){approvals.clear();grants.clear();}
 function setGrant(principal,revision){if(!validPrincipal(principal)||!validGrantRevision(revision))throw Error('INVALID_GRANT');const key=principalKey(principal);if(grants.get(key)!==revision){for(const[id,a]of approvals)if(a.principal_key===key)approvals.delete(id);grants.set(key,revision);}}
 function authorized(c){return validContext(c,deviceId)&&grants.get(principalKey(c.principal))===c.grant_revision;}
 function describe(){return {schema_version:2,device_id:deviceId,capability:'execution_policy_v2',mode:'strict-bounded',effective:policy?structuredClone(policy):null,editable:false,local_constraints:{shell:false,elevation:false}};}
 function review(id){tick();const a=approvals.get(id);return a?{...structuredClone(a.metadata),request:structuredClone(a.request),state:a.state}:deny('INVALID_APPROVAL');}
 function decide(id,params,actor){try{tick();const a=approvals.get(id);if(!a||a.state!=='pending'||!exact(params,['decision','expected_revision','request_fingerprint'])||!['approve','deny'].includes(params.decision)||params.expected_revision!==policy?.revision||params.request_fingerprint!==a.metadata.request_fingerprint||typeof actor!=='string'||!actor||actor.length>160)return deny('INVALID_APPROVAL');emit('approval_decided',{approval_id:id,outcome:params.decision});if(params.decision==='deny'){approvals.delete(id);return{status:'denied',reason:'OWNER_DENIED'};}a.state='approved';return{status:'approved'};}catch{return deny('AUDIT_OR_CLOCK_FAILED');}}
 async function execute(request,context,approvalId){
 try{
 const t=tick();if(!authorized(context))return deny('TRUSTED_CONTEXT_REQUIRED');if(!policy||!validRequest(request,deviceId))return deny('UNSUPPORTED_REQUEST');
 const matches=policy.rules.filter(r=>binding(r)===binding(request));const action=['deny','ask','allow'].find(d=>matches.some(r=>r.decision===d))??'deny';if(action==='deny')return deny('POLICY_DENIED');
 const pkey=principalKey(context.principal);
 if(approvalId!==undefined){const a=approvals.get(approvalId);if(!a||a.state!=='approved'||a.binding!==binding(request)||a.principal_key!==pkey||a.metadata.grant_revision!==context.grant_revision||a.metadata.policy_revision!==policy.revision)return deny('INVALID_APPROVAL');approvals.delete(approvalId);}
 else if(action==='ask'){
 if(approvals.size>=128)return deny('APPROVAL_CAPACITY');const id=randomUUID(),snapshot=structuredClone(request);const metadata={id,device_id:deviceId,principal:structuredClone(context.principal),grant_revision:context.grant_revision,policy_revision:policy.revision,operation:request.operation,request_fingerprint:randomUUID(),created_at:Date.now(),expires_at:Date.now()+policy.approval_ttl_ms};
 emit('approval_requested',{approval_id:id,request_id:context.call_id,grant_revision:context.grant_revision,principal_id:principalId(context.principal)});approvals.set(id,{metadata,request:snapshot,binding:binding(snapshot),principal_key:pkey,state:'pending',deadline:t+policy.approval_ttl_ms});return{status:'approval_required',approval:metadata};}
 if(active)return deny('EXECUTION_BUSY');active=true;
 try{const snapshot=structuredClone(request);emit('execution_started',{approval_id:approvalId??null,request_id:context.call_id,grant_revision:context.grant_revision,operation:snapshot.operation});const result=await runOperation(snapshot,shareRoot);let audit_status='recorded';try{emit('execution_finished',{request_id:context.call_id,outcome:result.code===0?'success':'error'});}catch{audit_status='failed';}return{status:'executed',result,audit_status};}finally{active=false;}
 }catch{return deny('AUDIT_OR_CLOCK_FAILED');}
 }
 return Object.freeze({execute,decide,review,describe,setGrant,invalidate,replacePolicy});
}
