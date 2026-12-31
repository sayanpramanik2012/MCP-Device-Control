// Validation only. Authenticity MUST come from the authorized relay context adapter.
import {createHash} from 'node:crypto';
export const exact=(o,keys)=>o!==null&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
export const principalKey=p=>JSON.stringify([p.issuer,p.subject,p.client_issuer,p.client_id]);
export const principalId=p=>'delegated:'+createHash('sha256').update(principalKey(p)).digest('hex');
export function validPrincipal(p){
 if(!exact(p,['issuer','subject','client_issuer','client_id'])||!Object.entries(p).every(([k,s])=>typeof s==='string'&&s.length>0&&s.length<=(k==='client_id'?2048:k==='subject'?255:256)&&!/[\u0000-\u001f\u007f]/.test(s))) return false;
 try {return [p.issuer,p.client_issuer].every(value=>{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash;});}catch{return false;}
}
export const validRevision=s=>typeof s==='string'&&/^[A-Za-z0-9._-]{1,80}$/.test(s);
export const validGrantRevision=s=>typeof s==='string'&&s.length>0&&s.length<=128&&!/[\u0000-\u001f\u007f]/.test(s);
export function validContext(c,deviceId,t=Date.now()){
 return exact(c,['v','principal','grant_revision','device_id','issued_at_ms','expires_at_ms','call_id'])&&c.v===1&&validPrincipal(c.principal)&&validGrantRevision(c.grant_revision)&&c.device_id===deviceId&&Number.isSafeInteger(c.issued_at_ms)&&Number.isSafeInteger(c.expires_at_ms)&&c.issued_at_ms<=t+1000&&c.issued_at_ms>=t-60000&&c.expires_at_ms>t&&c.expires_at_ms>c.issued_at_ms&&c.expires_at_ms-c.issued_at_ms<=60000&&typeof c.call_id==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(c.call_id);
}
