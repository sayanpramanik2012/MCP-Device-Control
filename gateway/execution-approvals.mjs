import {principalKey,principalId,validPrincipal,validRevision,validGrantRevision,exact} from '../agent/trusted-context.mjs';
import {readDelegation} from './delegation-security.js';
import {randomUUID} from 'node:crypto';
// Only the explicitly designated, authenticated proxy may assert verified identity.
export function createDelegationAuthority(db,{clientIssuer=(process.env.PUBLIC_AUTH_ISSUER||'https://auth.example.com/').replace(/\/?$/,'/'),proxyClientId=null}={}){
 const failure=()=>{const e=Error('DELEGATION_DENIED');e.code='DELEGATION_DENIED';throw e;};
 function current(principal){
  if(!validPrincipal(principal)||principal.issuer!=='https://accounts.google.com'||principal.client_issuer!==clientIssuer)return null;
  const row=db.prepare('SELECT revision,grants_json,revoked FROM execution_client_grants_v2 WHERE principal_key=?').get(principalKey(principal));
  const enrollmentRows=db.prepare("SELECT p.device_id,p.code,p.id,p.expires_at FROM pairing_oauth o JOIN pairing_requests p ON p.id=o.request_id WHERE o.client_id=? AND o.expires_at>? AND p.expires_at>? AND p.status='pending'").all(principal.client_id,Date.now(),Date.now());
  const observedKind=db.prepare('SELECT kind FROM execution_observed_clients_v2 WHERE principal_id=?').get(principalId(principal))?.kind;
  if(enrollmentRows.length>1||(row&&enrollmentRows.length)||row?.revoked||(observedKind==='enrollment'&&row))return null;
  if(row&&!row.revoked&&validGrantRevision(row.revision)){try{const grants=JSON.parse(row.grants_json);if(!Array.isArray(grants)||grants.length>128||!grants.every(g=>exact(g,['device_id','permissions','tools'])&&typeof g.device_id==='string'&&Array.isArray(g.permissions)&&g.permissions.every(p=>['devices.read','tools.execute'].includes(p))&&Array.isArray(g.tools)&&g.tools.length<=128&&g.tools.every(t=>typeof t==='string'&&t.length<=128)))return null;return{purpose:'tools',grant_revision:row.revision,principal,grants};}catch{return null;}}
  // Enrollment capability is derived only from live registry binding, never a name/scope.
  const rows=db.prepare("SELECT p.device_id,p.code,p.id,p.expires_at FROM pairing_oauth o JOIN pairing_requests p ON p.id=o.request_id WHERE o.client_id=? AND o.expires_at>? AND p.expires_at>? AND p.status='pending'").all(principal.client_id,Date.now(),Date.now());
  return rows.length===1?{purpose:'enrollment',grant_revision:`enroll-${rows[0].id}-${rows[0].expires_at}`,device_id:rows[0].device_id,pairing_code:rows[0].code,principal,grants:[]}:null;
 }
 function resolve(client,metadata,{identityOnly=false}={}){
  const canDelegate=db.prepare('SELECT can_delegate FROM execution_proxy_permissions_v2 WHERE client_id=?').get(client.client_id)?.can_delegate===1;
  const parsed=readDelegation({...client,can_delegate:canDelegate},{'desktopcontrol/delegation':metadata},{proxyClientId,resolveOnly:identityOnly});
  if(!parsed)failure();
  const base=['version','issuer','subject','client_issuer','client_id'];
  if(!exact(metadata,identityOnly?base:[...base,'purpose','grant_revision',...(metadata?.purpose==='enrollment'?['device_id']:[])] )||metadata.version!==1)failure();
  const principal={issuer:metadata.issuer,subject:metadata.subject,client_issuer:metadata.client_issuer,client_id:metadata.client_id};
  if(!validPrincipal(principal)||principal.client_issuer!==clientIssuer)failure();
  const enrollment=db.prepare("SELECT 1 FROM pairing_oauth o JOIN pairing_requests p ON p.id=o.request_id WHERE o.client_id=? AND o.expires_at>? AND p.expires_at>? AND p.status='pending' LIMIT 1").get(principal.client_id,Date.now(),Date.now());
  if(!recordObservedClient(db,principal,enrollment||parsed.purpose==='enrollment'?'enrollment':'tools'))failure();
  const auth=current(principal);if(!auth)failure();
  if(!identityOnly&&(metadata.purpose!==auth.purpose||metadata.grant_revision!==auth.grant_revision||(auth.purpose==='enrollment'&&metadata.device_id!==auth.device_id)))failure();return auth;
 }
 function permits(auth,deviceId,permission,tool){return auth?.purpose==='tools'&&auth.grants.some(g=>g.device_id===deviceId&&g.permissions.includes(permission)&&(!tool||g.tools.includes(tool)));}
 return Object.freeze({resolve,current,permits});
}

function recordObservedClient(db,principal,kind){
 db.exec('BEGIN IMMEDIATE');try{
  const id=principalId(principal),key=principalKey(principal),time=Date.now();
  if(!db.prepare('SELECT 1 FROM execution_observed_clients_v2 WHERE principal_id=?').get(id)&&db.prepare('SELECT COUNT(*) n FROM execution_observed_clients_v2').get().n>=256){
   db.prepare("DELETE FROM execution_observed_clients_v2 WHERE principal_id=(SELECT o.principal_id FROM execution_observed_clients_v2 o WHERE o.kind='tools' AND NOT EXISTS(SELECT 1 FROM execution_client_grants_v2 g WHERE g.principal_key=o.principal_key) ORDER BY o.last_seen,o.principal_id LIMIT 1)").run();
   if(db.prepare('SELECT COUNT(*) n FROM execution_observed_clients_v2').get().n>=256){db.exec('COMMIT');return false;}
  }
  db.prepare("INSERT INTO execution_observed_clients_v2(principal_id,principal_key,principal_json,label,kind,first_seen,last_seen) VALUES(?,?,?,'Unlabelled client',?,?,?) ON CONFLICT(principal_id) DO UPDATE SET last_seen=excluded.last_seen,kind=CASE WHEN execution_observed_clients_v2.kind='enrollment' THEN 'enrollment' ELSE excluded.kind END").run(id,key,JSON.stringify(principal),kind,time,time);
  db.exec('COMMIT');return true;
 }catch(e){db.exec('ROLLBACK');throw e;}
}
export function createClientAccessStore(db){
 const shape=r=>r?{principal_id:r.principal_id,principal:JSON.parse(r.principal_json),label:r.label,kind:r.kind,first_seen:r.first_seen,last_seen:r.last_seen,revision:r.revision??null,revoked:!!r.revoked,grants:JSON.parse(r.grants_json??'[]')}:null;
 const select='SELECT o.*,g.revision,g.revoked,g.grants_json FROM execution_observed_clients_v2 o LEFT JOIN execution_client_grants_v2 g ON g.principal_key=o.principal_key';
 const get=id=>shape(db.prepare(select+' WHERE o.principal_id=?').get(id));
 function refuse(code,status=400){throw Object.assign(Error(code),{code,status});}
 function update(id,body,catalog){
  if(!exact(body,['expected_revision','label','revoked','grants'])||!(body.expected_revision===null||validGrantRevision(body.expected_revision))||typeof body.label!=='string'||!body.label.trim()||body.label.length>160||/[\u0000-\u001f\u007f]/.test(body.label)||typeof body.revoked!=='boolean'||!Array.isArray(body.grants)||body.grants.length>128||(body.revoked&&body.grants.length))refuse('INVALID_ACCESS_DOCUMENT');
  db.exec('BEGIN IMMEDIATE');try{
   const existing=get(id);if(!existing)refuse('UNKNOWN_OBSERVED_CLIENT',404);if(existing.revision!==body.expected_revision)refuse('ACCESS_REVISION_CONFLICT',409);
   if(existing.kind==='enrollment'&&(!body.revoked||body.grants.length))refuse('ENROLLMENT_CLIENT_NOT_TOOL_CLIENT',409);
   const seen=new Set();
   for(const g of body.grants){
    if(!exact(g,['device_id','permissions','tools'])||typeof g.device_id!=='string'||seen.has(g.device_id)||!Array.isArray(g.permissions)||!g.permissions.length||g.permissions.length>2||new Set(g.permissions).size!==g.permissions.length||!g.permissions.every(p=>['devices.read','tools.execute'].includes(p))||!Array.isArray(g.tools)||g.tools.length>128||new Set(g.tools).size!==g.tools.length||!g.tools.every(t=>typeof t==='string'&&/^[A-Za-z0-9_.-]{1,128}$/.test(t))||(g.permissions.includes('tools.execute')?!g.tools.length:g.tools.length>0))refuse('INVALID_DEVICE_GRANT');
    seen.add(g.device_id);
    if(!db.prepare('SELECT 1 FROM devices WHERE device_id=? AND revoked_at IS NULL').get(g.device_id))refuse('DEVICE_UNAVAILABLE',409);
    const live=catalog.find(d=>d.device_id===g.device_id),old=existing.grants.find(d=>d.device_id===g.device_id);
    const allowed=live?.status==='online'?live.tools:(old?.tools??[]);
    if(!g.tools.every(t=>allowed.includes(t)))refuse('TOOL_CATALOG_UNAVAILABLE_OR_CHANGED',409);
   }
   const key=principalKey(existing.principal),revision=randomUUID();
   db.prepare('INSERT INTO execution_client_grants_v2(principal_key,principal_json,revision,grants_json,revoked)VALUES(?,?,?,?,?) ON CONFLICT(principal_key)DO UPDATE SET revision=excluded.revision,grants_json=excluded.grants_json,revoked=excluded.revoked').run(key,JSON.stringify(existing.principal),revision,JSON.stringify(body.grants),body.revoked?1:0);
   db.prepare('UPDATE execution_observed_clients_v2 SET label=? WHERE principal_id=?').run(body.label,id);
   db.prepare("UPDATE command_approvals_v2 SET state='revoked',terminal_at=? WHERE principal_key=? AND state IN ('pending','approved','deciding')").run(Date.now(),key);
   db.prepare('INSERT INTO execution_access_events_v2(timestamp,principal_id,revision,outcome,actor_type)VALUES(?,?,?,?,?)').run(Date.now(),id,revision,body.revoked?'revoked':'applied','totp-admin');
   db.exec('COMMIT');return get(id);
  }catch(e){db.exec('ROLLBACK');throw e;}
 }
 function remove(id){
  db.exec('BEGIN IMMEDIATE');try{
   const existing=get(id);if(!existing)refuse('UNKNOWN_OBSERVED_CLIENT',404);
   const hasActiveGrants=existing.kind!=='enrollment'&&!existing.revoked&&(existing.grants||[]).some(g=>(g.permissions||[]).length>0);
   if(hasActiveGrants)refuse('CLIENT_HAS_ACTIVE_GRANTS',409);
   const key=principalKey(existing.principal);
   db.prepare('DELETE FROM execution_client_grants_v2 WHERE principal_key=?').run(key);
   db.prepare('DELETE FROM execution_observed_clients_v2 WHERE principal_id=?').run(id);
   db.prepare("INSERT INTO execution_access_events_v2(timestamp,principal_id,revision,outcome,actor_type)VALUES(?,?,'removed','removed','totp-admin')").run(Date.now(),id);
   db.exec('COMMIT');return{removed:true,principal_id:id};
  }catch(e){db.exec('ROLLBACK');throw e;}
 }
 return{get,list:()=>db.prepare(select+' ORDER BY o.last_seen DESC,o.principal_id LIMIT 256').all().map(shape),update,remove};
}

export function createApprovalStore(db){
 db.exec('BEGIN IMMEDIATE');try{
 db.exec(`CREATE TABLE IF NOT EXISTS execution_schema_v2 (name TEXT PRIMARY KEY,version INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS command_approvals_v2 (id TEXT PRIMARY KEY,device_id TEXT NOT NULL,principal_key TEXT NOT NULL,principal_json TEXT NOT NULL,grant_revision TEXT NOT NULL,policy_revision TEXT NOT NULL,request_fingerprint TEXT NOT NULL,operation TEXT NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,state TEXT NOT NULL,session_id TEXT NOT NULL,terminal_at INTEGER);
 CREATE INDEX IF NOT EXISTS approvals_v2_pending ON command_approvals_v2(state,expires_at);
 CREATE TABLE IF NOT EXISTS execution_proxy_permissions_v2 (client_id TEXT PRIMARY KEY,can_delegate INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS execution_client_grants_v2 (principal_key TEXT PRIMARY KEY,principal_json TEXT NOT NULL,revision TEXT NOT NULL,grants_json TEXT NOT NULL,revoked INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS execution_observed_clients_v2 (principal_id TEXT PRIMARY KEY,principal_key TEXT NOT NULL UNIQUE,principal_json TEXT NOT NULL,label TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('tools','enrollment')),first_seen INTEGER NOT NULL,last_seen INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS execution_access_events_v2 (id INTEGER PRIMARY KEY AUTOINCREMENT,timestamp INTEGER NOT NULL,principal_id TEXT NOT NULL,revision TEXT NOT NULL,outcome TEXT NOT NULL,actor_type TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS execution_receipts_v2 (request_id TEXT PRIMARY KEY,device_id TEXT NOT NULL,approval_id TEXT,policy_revision TEXT,grant_revision TEXT,outcome TEXT NOT NULL,created_at INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS execution_control_events_v2 (id INTEGER PRIMARY KEY AUTOINCREMENT,timestamp INTEGER NOT NULL,event TEXT NOT NULL,device_id TEXT,approval_id TEXT,outcome TEXT NOT NULL);
 `);
 const version=db.prepare("SELECT version FROM execution_schema_v2 WHERE name='approvals'").get();if(version&&version.version!==1)throw Error('UNSUPPORTED_EXECUTION_SCHEMA');
 db.prepare("INSERT OR IGNORE INTO execution_schema_v2(name,version) VALUES ('approvals',1)").run();
 const accessVersion=db.prepare("SELECT version FROM execution_schema_v2 WHERE name='client-access'").get();if(accessVersion&&accessVersion.version!==1)throw Error('UNSUPPORTED_CLIENT_ACCESS_SCHEMA');
 db.prepare("INSERT OR IGNORE INTO execution_schema_v2(name,version)VALUES('client-access',1)").run();db.exec('COMMIT');
 }catch(e){db.exec('ROLLBACK');throw e;}
 const columns=db.prepare('PRAGMA table_info(command_approvals_v2)').all();
 if(!columns.some(c=>c.name==='terminal_at'))db.exec('ALTER TABLE command_approvals_v2 ADD COLUMN terminal_at INTEGER');
 db.prepare("UPDATE command_approvals_v2 SET terminal_at=CASE WHEN state='expired' THEN expires_at ELSE created_at END WHERE state IN ('denied','consumed','unknown','expired','revoked') AND terminal_at IS NULL").run();
 const historyWindowMs=24*60*60*1000,retentionMs=30*24*60*60*1000;
 const expire=(now=Date.now())=>{
  db.prepare("UPDATE command_approvals_v2 SET state='expired',terminal_at=expires_at WHERE state IN ('pending','approved') AND expires_at<=?").run(now);
  db.prepare("DELETE FROM command_approvals_v2 WHERE state IN ('denied','consumed','unknown','expired','revoked') AND terminal_at<?").run(now-retentionMs);
 };
 const shape=r=>r?{...r,principal:JSON.parse(r.principal_json),principal_json:undefined}:null;
 const summary=r=>({id:r.id,device_id:r.device_id,principal:{client_id:JSON.parse(r.principal_json).client_id},operation:r.operation,created_at:r.created_at,expires_at:r.expires_at,resolved_at:r.terminal_at??null,state:r.state});
 return Object.freeze({
 add(a,session){if(!validPrincipal(a.principal)||!validGrantRevision(a.grant_revision)||!validRevision(a.policy_revision)||!Number.isSafeInteger(a.expires_at))throw Error('INVALID_APPROVAL_METADATA');expire();if(db.prepare("SELECT COUNT(*) AS n FROM command_approvals_v2 WHERE state IN ('pending','approved','deciding')").get().n>=1024)throw Error('APPROVAL_CAPACITY');db.prepare(`INSERT INTO command_approvals_v2(id,device_id,principal_key,principal_json,grant_revision,policy_revision,request_fingerprint,operation,created_at,expires_at,state,session_id) VALUES(?,?,?,?,?,?,?,?,?,?,'pending',?)`).run(a.id,a.device_id,principalKey(a.principal),JSON.stringify(a.principal),a.grant_revision,a.policy_revision,a.request_fingerprint,a.operation,a.created_at,a.expires_at,session);},
 get(id){expire();return shape(db.prepare('SELECT * FROM command_approvals_v2 WHERE id=?').get(id));},
 list(){const now=Date.now();expire(now);const columns='SELECT id,device_id,principal_json,operation,created_at,expires_at,state,terminal_at FROM command_approvals_v2 ';const items=db.prepare(columns+"WHERE state IN ('pending','approved','deciding') ORDER BY expires_at,created_at,id LIMIT 128").all().map(summary);const recent=db.prepare(columns+"WHERE state IN ('denied','consumed','expired','revoked','unknown') AND terminal_at>=? ORDER BY terminal_at DESC,id DESC LIMIT 128").all(now-historyWindowMs).map(summary);return{items,recent,next_cursor:null};},
 claim(id,expected,session){expire();const changed=db.prepare("UPDATE command_approvals_v2 SET state='deciding' WHERE id=? AND state='pending' AND policy_revision=? AND request_fingerprint=? AND session_id=? AND expires_at>?").run(id,expected.expected_revision,expected.request_fingerprint,session,Date.now()).changes;return changed?shape(db.prepare('SELECT * FROM command_approvals_v2 WHERE id=?').get(id)):null;},
 finish(id,state){if(!['approved','denied','consumed','unknown','expired','revoked'].includes(state))throw Error('INVALID_APPROVAL_STATE');db.prepare('UPDATE command_approvals_v2 SET state=?,terminal_at=? WHERE id=?').run(state,state==='approved'?null:Date.now(),id);},
 disconnect(device,session){db.prepare("UPDATE command_approvals_v2 SET state='unknown',terminal_at=? WHERE device_id=? AND session_id=? AND state IN ('pending','approved','deciding')").run(Date.now(),device,session);},
 event(event,device,id,outcome){db.prepare('INSERT INTO execution_control_events_v2(timestamp,event,device_id,approval_id,outcome) VALUES(?,?,?,?,?)').run(Date.now(),event,device??null,id??null,outcome);},
 receipt(id,device,approval,policy,grant,outcome){db.prepare('INSERT INTO execution_receipts_v2(request_id,device_id,approval_id,policy_revision,grant_revision,outcome,created_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(request_id) DO UPDATE SET outcome=excluded.outcome').run(id,device,approval??null,policy??null,grant??null,outcome,Date.now());}
 });
}
