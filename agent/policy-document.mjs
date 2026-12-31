import path from 'node:path';import{exact,validRevision}from'./trusted-context.mjs';
export function decodePolicyDocument(document,deviceId){
 if(!exact(document,['schema_version','replace_defaults','allow_custom_backends','allowed_paths','execution'])||document.schema_version!==1||document.replace_defaults!==false||document.allow_custom_backends!==false||!Array.isArray(document.allowed_paths)||document.allowed_paths.length!==1||typeof document.allowed_paths[0]!=='string'||!path.isAbsolute(document.allowed_paths[0])||path.normalize(document.allowed_paths[0])!==document.allowed_paths[0]||document.allowed_paths[0]==='/')throw Error('INVALID_DESKTOPCONTROL_POLICY_V1');
 const e=document.execution;
 if(exact(e,['mode'])&&e.mode==='legacy-full-access')return{mode:e.mode,shareRoot:document.allowed_paths[0]};
 if(e.mode==='managed-tools'){
  if(!exact(e,['mode','revision','default','approval_ttl_ms','rules'])||!validRevision(e.revision)||!['ask','deny'].includes(e.default)||!Number.isInteger(e.approval_ttl_ms)||e.approval_ttl_ms<1||e.approval_ttl_ms>300000||!Array.isArray(e.rules)||e.rules.length>128)throw Error('INVALID_MANAGED_POLICY');
  for(const r of e.rules)if(!(exact(r,['tool','decision'])||exact(r,['tool','decision','arguments']))||typeof r.tool!=='string'||!['allow','ask','deny'].includes(r.decision)||('arguments'in r&&(!r.arguments||Array.isArray(r.arguments)||typeof r.arguments!=='object')))throw Error('INVALID_MANAGED_RULE');
  return{mode:e.mode,shareRoot:document.allowed_paths[0],policy:{v:1,device_id:deviceId,revision:e.revision,default:e.default,approval_ttl_ms:e.approval_ttl_ms,rules:structuredClone(e.rules)}};
 }
 if(!exact(e,['mode','revision','default','approval_ttl_ms','rules'])||e.mode!=='strict-bounded'||!validRevision(e.revision)||e.default!=='deny'||!Number.isInteger(e.approval_ttl_ms)||e.approval_ttl_ms<1||e.approval_ttl_ms>300000||!Array.isArray(e.rules)||e.rules.length>128)throw Error('INVALID_BOUNDED_POLICY');
 const rules=e.rules.map(r=>{if(!exact(r,['operation','command','argv','cwd','decision']))throw Error('INVALID_BOUNDED_RULE');return{v:1,device_id:deviceId,...structuredClone(r)};});
 return{mode:e.mode,shareRoot:document.allowed_paths[0],policy:{v:1,device_id:deviceId,revision:e.revision,default:e.default,approval_ttl_ms:e.approval_ttl_ms,rules}};
}
