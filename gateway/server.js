#!/usr/bin/env node
import http from 'node:http';
import crypto from 'node:crypto';
import { createDownloads } from './downloads.mjs';
import { publishedRoutes } from './published-routes.mjs';
const serveDownloads = createDownloads(new URL('../download/', import.meta.url).pathname, publishedRoutes);
import { WebSocketServer } from 'ws';
import { openDb, sha256, now } from './db.js';
import { createOAuth } from './oauth.js';
import { createPairing } from './pairing.js';
import { createWeb } from './web.js';
import { createApprovalStore, createDelegationAuthority, createClientAccessStore } from './execution-approvals.mjs';
import { createDeviceAccessStore, isElevationCommand, isDiskWipeCommand, permitsDeviceTool } from './device-access.mjs';
import { classifyAudit } from './audit-security.js';
import { officialSchemasMatch } from '../agent/managed-core.mjs';
import { exact, principalKey, principalId } from '../agent/trusted-context.mjs';

const VERSION = '0.2.0-completion.2';
const PROTOCOL_VERSION = 1;
const MCP_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_BODY = 4 * 1024 * 1024;


// ---- config: flags > env > defaults ---------------------------------------
const flag = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : (process.env[`RMCP_${n.toUpperCase().replace(/-/g, '_')}`] ?? d);
};
const cfg = {
  host: flag('host', '127.0.0.1'),
  port: Number(flag('port', 8765)),
  db: flag('db', './remote-mcp.db'),
  pingTimeoutMs: Number(flag('offline-timeout', 60)) * 1000,
  callTimeoutMs: Number(flag('call-timeout', 30)) * 1000,
  publicUrl: flag('public-url', null),
};
cfg.publicUrl ??= `http://${cfg.host === '0.0.0.0' ? '127.0.0.1' : cfg.host}:${cfg.port}`;
const db = openDb(cfg.db);
const approvals = createApprovalStore(db);
const clientAccess = createClientAccessStore(db);
const deviceAccess = createDeviceAccessStore(db, {
  knownDevice: id => !!db.prepare('SELECT 1 FROM devices WHERE device_id=? AND revoked_at IS NULL').get(id),
});
const delegation = createDelegationAuthority(db, { clientIssuer: flag('delegation-client-issuer', process.env.PUBLIC_AUTH_ISSUER ?? 'https://auth.example.com/'), proxyClientId: flag('delegating-proxy-client-id', process.env.RMCP_DELEGATING_PROXY_CLIENT_ID ?? null) });
const delegationMode = flag('delegation-mode', process.env.RMCP_DELEGATION_MODE ?? 'strict');
if (!['strict','legacy'].includes(delegationMode)) throw Error('invalid delegation mode');
const allowSynthetic = process.argv.includes('--synthetic-test-mode');
if (allowSynthetic && cfg.host !== '127.0.0.1') throw Error('synthetic test mode requires loopback');

const log = (lvl, msg) => console.log(`[${lvl}] ${msg}`);
const oauth = createOAuth({ db, publicUrl: cfg.publicUrl, log });
const pairing = createPairing({ db, log });
const json = (res, code, body, headers = {}) => {
  res.writeHead(code, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};

// ---- auth -----------------------------------------------------------------
const bearer = (req) => /^Bearer (.+)$/i.exec(req.headers.authorization || '')?.[1] || null;
const safeEq = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

function authClient(req) {
  const tok = bearer(req);
  if (!tok) return null;
  const h = sha256(tok);
  const row = db.prepare('SELECT * FROM client_tokens WHERE token_hash=? AND revoked_at IS NULL').get(h);
  if (row && safeEq(row.token_hash, h)) return row;
  return oauth.verifyAccess(tok);
}

// ---- device registry (live connections) ------------------------------------
/** device_id -> { ws, sessionId, lastSeen, tools, pending:Map } */
const devices = new Map();

function relay(deviceId, method, params, timeoutMs = cfg.callTimeoutMs, options = {}) {
  return new Promise((resolve, reject) => {
    const dev = devices.get(deviceId);
    if (!dev) return reject(new RelayError('DEVICE_OFFLINE', `Device ${deviceId} is offline`));
    const request_id = options.request_id ?? ('req_' + crypto.randomBytes(8).toString('hex'));
    const timer = setTimeout(() => {
      dev.pending.delete(request_id);
      reject(new RelayError('TIMEOUT', `Device ${deviceId} did not respond within ${timeoutMs / 1000}s`, request_id));
    }, timeoutMs);
    dev.pending.set(request_id, { resolve, reject, timer, request_id });
    dev.ws.send(JSON.stringify({ type: options.control ? 'execution_control' : 'request', request_id, method, params, ...(options.context ? { context: options.context } : {}) }));
  });
}
class RelayError extends Error {
  constructor(code, message, request_id) { super(message); this.code = code; this.request_id = request_id; }
}
function requireDeviceToolAccess(deviceId, operation, args) {
  const access = deviceAccess.get(deviceId);
  if (!permitsDeviceTool(access, operation)) {
    const code = access.state === 'expired' || access.level === 'disabled' ? 'DEVICE_ACCESS_DISABLED' : 'READ_ONLY_ACCESS';
    throw new RelayError(code, code);
  }
  if (access.level === 'standard' && isElevationCommand(operation, args)) {
    throw new RelayError('POLICY_DENIED', 'ELEVATION_REQUIRES_FULL_ACCESS');
  }
  if (!access.allow_disk_wipe && isDiskWipeCommand(operation, args)) {
    throw new RelayError('POLICY_DENIED', 'DISK_WIPE_REQUIRES_TOGGLE');
  }
  return access;
}
async function syncDeviceAccess(deviceId) {
  const dev = devices.get(deviceId);
  if (!dev || !['strict-bounded', 'managed-tools'].includes(dev.execution?.mode)) return;
  let access;
  try { access = deviceAccess.get(deviceId); } catch { return; }
  const key = `${access.level}:${access.require_approval}:${access.allow_disk_wipe}`;
  if (dev.lastSyncedAccess === key) return;
  try {
    const res = await relay(deviceId, 'access/update', { level: access.level, require_approval: access.require_approval, allow_disk_wipe: !!access.allow_disk_wipe }, 2000, { control: true });
    if (res?.status === 'updated') dev.lastSyncedAccess = key;
  } catch {}
}

// ---- audit ----------------------------------------------------------------
function audit(e) {
  // Deliberately metadata only: never arguments, file contents or stdout.
  // error_detail is retained for schema/history compatibility but new events keep it null.
  db.prepare(`INSERT INTO audit_logs (timestamp,client_id,device_id,tool,request_id,duration_ms,status,error_code,error_detail)
              VALUES (?,?,?,?,?,?,?,?,?)`).run(now(), e.client_id, e.device_id ?? null, e.tool, e.request_id ?? null,
    e.duration_ms, e.status, e.error_code ?? null, e.error_detail ?? null);
}

// ---- MCP (Streamable HTTP, JSON responses) ---------------------------------
const GATEWAY_TOOLS = [
  { name: 'delegation_resolve', description: 'Designated authenticated proxy only: resolve verified external identity.', inputSchema: {type:'object',properties:{}} },
  { name: 'execution_call', description: 'Mode-aware protected execution: strict-bounded or all pinned official managed-tools. Owner approval never executes; retry exact request with approval_id. Managed shell is not sandboxed.', inputSchema: {type:'object',properties:{device_id:{type:'string'},request:{type:'object'},approval_id:{type:'string'}},required:['device_id','request'],additionalProperties:false} },
  {
    name: 'devices_list',
    description: 'List registered remote devices and whether they are online.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'device_select',
    description: 'Select the default remote device for following tool calls. Clients that do not keep a session should instead pass device_id on every call.',
    inputSchema: { type: 'object', properties: { device_id: { type: 'string' } }, required: ['device_id'] },
  },
  {
    name: 'tools_list',
    description: 'Discover the tools a device offers, grouped by MCP server (built-in Desktop Commander plus any servers added in the console, e.g. chrome_*). Pass name for the full input schema of one tool. Call these with tool_call.',
    inputSchema: { type: 'object', properties: {
      device_id: { type: 'string', description: 'Target device (optional if one is selected).' },
      server: { type: 'string', description: 'Only this MCP server, e.g. chrome-devtools.' },
      name: { type: 'string', description: 'Return the full definition (with inputSchema) of this tool.' } } },
  },
  {
    name: 'tool_call',
    description: 'Call any tool of a device by name (see tools_list), including tools of servers added later. Use this for tools that are not listed natively.',
    inputSchema: { type: 'object', properties: {
      name: { type: 'string', description: 'Tool name as shown by tools_list, e.g. chrome_navigate_page.' },
      arguments: { type: 'object', description: 'Arguments for that tool.' },
      device_id: { type: 'string', description: 'Target device (optional if one is selected).' } }, required: ['name'] },
  },
  {
    name: 'pairing_approve',
    description: 'Approve one active device enrollment after the owner verified its one-time pairing code.',
    inputSchema: { type: 'object', properties: {
      device_id: { type: 'string' },
      code: { type: 'string' },
    }, required: ['device_id', 'code'] },
  },
];
const META = new Set(GATEWAY_TOOLS.map((t) => t.name));
const ERROR_CODES = new Set(['DELEGATION_DENIED','ENROLLMENT_ONLY','ENROLLMENT_REQUIRED','INVALID_ARGUMENT','ADMIN_REQUIRED','PAIRING_NOT_FOUND','ACCESS_DENIED','UNKNOWN_DEVICE','NO_DEVICE_SELECTED','DEVICE_OFFLINE','UNKNOWN_TOOL','STRICT_UNSUPPORTED','INVALID_APPROVAL','STRICT_ROUTE_REQUIRED','TIMEOUT','POLICY_DENIED','TOOL_ERROR','AGENT_ERROR','EXECUTION_UNKNOWN','INTERNAL_ERROR','TRUSTED_CONTEXT_REQUIRED','POLICY_UNAVAILABLE','UNSUPPORTED_REQUEST','EXECUTION_BUSY','AUDIT_OR_CLOCK_FAILED','APPROVAL_CAPACITY','DEVICE_ACCESS_DISABLED','READ_ONLY_ACCESS']);

// ---- stable tool list ------------------------------------------------------------
// The list a client sees must not depend on runtime state (which device is online/selected, which servers are running),
// because some clients read tools/list once and never refresh. Built-in tools come from a stored snapshot; everything
// else is reached through tools_list + tool_call.
const getSetting = (k) => db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value ?? null;
const setSetting = (k, v) => db.prepare('INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, v);
const builtinSnapshot = () => { try { return JSON.parse(getSetting('builtin_tools') ?? '[]'); } catch { return []; } };
const clientMode = (clientId, override) => (['stable', 'all'].includes(override) ? override : db.prepare('SELECT tool_mode FROM client_settings WHERE client_id=?').get(clientId)?.tool_mode ?? 'stable');


const toolErr = (code, message) => ({
  isError: true,
  content: [{ type: 'text', text: `${code}: ${message}` }],
  structuredContent: { error: { code, message } },
});

function listDevices() {
  return db.prepare('SELECT device_id,name,platform,hostname,last_seen,revoked_at FROM devices').all()
    .filter((d) => !d.revoked_at)
    .map((d) => ({
      device_id: d.device_id, name: d.name, platform: d.platform, hostname: d.hostname,
      status: devices.has(d.device_id) ? 'online' : 'offline', last_seen: d.last_seen,
      execution_mode: devices.has(d.device_id) ? devices.get(d.device_id)?.execution?.mode ?? 'legacy' : 'offline-unverified',
      synthetic_test: devices.get(d.device_id)?.execution?.synthetic_test ?? false,
    }));
}

/** explicit arg > X-Remote-Device header > session selection > client's last selection > the only online device */
function resolveDevice(ctx, args) {
  const explicit = args?.device_id ?? ctx.headerDevice;
  if (explicit) return String(explicit);
  if (ctx.session.device_id) return ctx.session.device_id;
  const def = db.prepare('SELECT device_id FROM client_defaults WHERE client_id=?').get(ctx.client.client_id);
  if (def) return def.device_id;
  const online = [...devices.keys()];
  return online.length === 1 ? online[0] : null;
}

// every routed tool accepts an optional device_id, so clients that do not keep a session still work
const withDeviceId = (t) => ({
  ...t,
  inputSchema: { ...t.inputSchema, type: 'object', properties: { ...(t.inputSchema?.properties ?? {}),
    device_id: { type: 'string', description: 'Target device (see devices_list). Optional if one was chosen with device_select.' } } },
});

async function handleRpc(ctx, msg) {
  const { client, session } = ctx;
  const { method, params = {}, id } = msg;
  switch (method) {
    case 'ping': return {};
    case 'tools/list': {
      // Unauthenticated identity discovery never exposes cached/live device schemas.
      if (delegationMode === 'strict') return { tools: GATEWAY_TOOLS.filter(t=>t.name!=='pairing_approve') };
      if (ctx.mode === 'stable') return { tools: [...GATEWAY_TOOLS.filter((t) => client.is_admin || t.name !== 'pairing_approve'), ...builtinSnapshot().map(withDeviceId)] };
      const dev = devices.get(resolveDevice(ctx)) ?? [...devices.values()][0]; // 'all': whatever the selected device exposes right now
      return { tools: [...GATEWAY_TOOLS.filter((t) => client.is_admin || t.name !== 'pairing_approve'), ...(dev?.tools ?? []).map(withDeviceId)] };
    }
    case 'tools/call': return callTool(ctx, params, id);
    case 'resources/list': return { resources: [] };
    case 'prompts/list': return { prompts: [] };
    default: throw rpcError(-32601, `Method not found: ${method}`);
  }
}
const rpcError = (code, message) => Object.assign(new Error(message), { rpc: { code, message } });

async function callTool(ctx, params, rpcId) {
  const { client, session } = ctx;
  const t0 = Date.now();
  let tool = params.name, args = params.arguments ?? {}, toolApproval;
  let auditPrincipal = client.client_id;
  let deviceId = null, status = 'success', errCode = null, request_id = 'req_' + crypto.randomBytes(8).toString('hex'), detail = null;
  try {
    const metadata = params._meta?.['desktopcontrol/delegation'];
    if (tool === 'delegation_resolve') {
      if (!exact(args,[])) throw new RelayError('INVALID_ARGUMENT','empty resolver arguments required');
      const auth = delegation.resolve(client, metadata, {identityOnly:true});
      auditPrincipal = principalId(auth.principal);
      const result = {purpose:auth.purpose,grant_revision:auth.grant_revision,...(auth.purpose==='enrollment'?{device_id:auth.device_id,pairing_code:auth.pairing_code}:{})};
      return {content:[{type:'text',text:JSON.stringify(result)}],structuredContent:result};
    }
    const auth = delegationMode === 'strict' || metadata !== undefined ? delegation.resolve(client,metadata) : null;
    if(auth) auditPrincipal=principalId(auth.principal);
    const permit = (did, permission, name) => !auth || delegation.permits(auth,did,permission,name);
    if (auth?.purpose === 'enrollment' && tool !== 'pairing_approve') throw new RelayError('ENROLLMENT_ONLY','enrollment capability cannot execute tools');
    if (tool === 'pairing_approve' && (auth?.purpose !== 'enrollment' || args.device_id !== auth.device_id || args.code !== auth.pairing_code)) throw new RelayError('ENROLLMENT_REQUIRED','bound enrollment capability required');
    if (tool === 'tool_call') { // unwrap: from here on this is an ordinary call of the inner tool (and is audited as such)
      toolApproval = args.approval_id;
      const inner = typeof args.name === 'string' ? args.name : '';
      if (!inner || META.has(inner)) throw new RelayError('INVALID_ARGUMENT', 'tool_call needs the name of a device tool (see tools_list)');
      const innerArgs = args.arguments && typeof args.arguments === 'object' && !Array.isArray(args.arguments) ? args.arguments : {};
      // Explicit virtual DEVICE operation keeps existing six-method Google adapter
      // compatibility; never forward this alias to a backend or a legacy target.
      tool = ['bounded_execute','managed_execute'].includes(inner) ? 'execution_call' : inner; args = { ...innerArgs, ...(args.device_id ? { device_id: args.device_id } : {}) };
    }
    if (tool === 'pairing_approve') {
      // Authority above is the exact live enrollment binding, never shared is_admin.
      const target = typeof args.device_id === 'string' ? args.device_id : '';
      const code = typeof args.code === 'string' ? args.code.trim().toUpperCase() : '';
      if (!/^[a-z0-9][a-z0-9._-]{1,62}$/.test(target) || !/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/.test(code))
        throw new RelayError('INVALID_ARGUMENT', 'invalid device id or pairing code');
      const request = db.prepare("SELECT id FROM pairing_requests WHERE device_id=? AND code=? AND status='pending' AND expires_at>? ORDER BY id DESC LIMIT 1")
        .get(target, code, Date.now());
      if (!request) throw new RelayError('PAIRING_NOT_FOUND', 'no active request matches that device and code');
      const changed = db.prepare("UPDATE pairing_requests SET status='approved' WHERE id=? AND status='pending' AND expires_at>?")
        .run(request.id, Date.now()).changes;
      if (!changed) throw new RelayError('PAIRING_NOT_FOUND', 'pairing request expired or was already handled');
      deviceId = target;
      log('INFO', 'pairing approved for ' + target);
      return { content: [{ type: 'text', text: 'Approved device ' + target + '.' }], structuredContent: { device_id: target, approved: true } };
    }
    if (tool === 'devices_list') {
      return { content: [{ type: 'text', text: JSON.stringify(listDevices().filter(d=>permit(d.device_id,'devices.read')), null, 2) }] };
    }
    if (tool === 'device_select') {
      const id = args.device_id;
      if (!permit(id,'devices.read')) throw new RelayError('ACCESS_DENIED','target unavailable');
      const row = db.prepare('SELECT device_id FROM devices WHERE device_id=? AND revoked_at IS NULL').get(id);
      if (!row) throw new RelayError('UNKNOWN_DEVICE', `Unknown device ${id}`);
      db.prepare('UPDATE sessions SET device_id=? WHERE session_id=?').run(id, session.session_id);
      db.prepare('INSERT INTO client_defaults VALUES (?,?,?) ON CONFLICT(client_id) DO UPDATE SET device_id=excluded.device_id, updated_at=excluded.updated_at')
        .run(client.client_id, id, now());
      deviceId = id;
      return { content: [{ type: 'text', text: `Selected device ${id} (${devices.has(id) ? 'online' : 'offline'})` }] };
    }
    if (tool === 'tools_list') {
      deviceId = resolveDevice(ctx, args);
      if (!deviceId) throw new RelayError('NO_DEVICE_SELECTED', 'No device selected; call devices_list then device_select');
      if (!permit(deviceId,'devices.read')) throw new RelayError('ACCESS_DENIED','target unavailable');
      const dev = devices.get(deviceId);
      if (!dev) throw new RelayError('DEVICE_OFFLINE', `Device ${deviceId} is offline`);
      const deviceLevel = deviceAccess.get(deviceId);
      if (deviceLevel.state === 'expired' || deviceLevel.level === 'disabled') throw new RelayError('DEVICE_ACCESS_DISABLED', 'DEVICE_ACCESS_DISABLED');
      const levelPermits = name => permitsDeviceTool(deviceLevel, name);
      if (dev.execution?.mode === 'strict-bounded') {
        const names = [...new Set((dev.policy?.effective?.rules ?? []).map(r=>r.operation))].filter(name=>permit(deviceId,'tools.execute',name)&&levelPermits(name));
        const executor={name:'bounded_execute',description:'Exact bounded operation with optional one-shot approval_id; not arbitrary shell.',inputSchema:{type:'object',properties:{request:{type:'object'},approval_id:{type:'string'}},required:['request'],additionalProperties:false}};
        if(args.name){if(args.name!=='bounded_execute'||!names.length)throw new RelayError('UNKNOWN_TOOL','bounded tool unavailable');return{content:[{type:'text',text:JSON.stringify(executor)}]};}
        return {content:[{type:'text',text:JSON.stringify({device_id:deviceId,execution_mode:'strict-bounded',operations:names,servers:[{server:'bounded',tools:names.length?[executor]:[]}]})}]};
      }
      if (dev.execution?.mode === 'managed-tools' && args.name === 'managed_execute') {
        const names=dev.tools.filter(t=>permit(deviceId,'tools.execute',t.name)&&levelPermits(t.name)).map(t=>t.name);
        if(!names.length)throw new RelayError('UNKNOWN_TOOL','managed executor unavailable');
        return{content:[{type:'text',text:JSON.stringify({name:'managed_execute',description:'Managed official tool request. Exact one-shot approval retry; shell is not sandboxed.',inputSchema:{type:'object',properties:{request:{type:'object',properties:{v:{const:1},device_id:{const:deviceId},operation:{enum:names},arguments:{type:'object'}},required:['v','device_id','operation','arguments'],additionalProperties:false},approval_id:{type:'string'}},required:['request'],additionalProperties:false}})}]};
      }
      if (typeof args.name === 'string' && args.name) {
        const t = dev.tools.find((x) => x.name === args.name && permit(deviceId,'tools.execute',x.name) && levelPermits(x.name));
        if (!t) throw new RelayError('UNKNOWN_TOOL', `No tool ${args.name.slice(0, 80)} on ${deviceId}`);
        return { content: [{ type: 'text', text: JSON.stringify(t, null, 2) }] };
      }
      // a tool belongs to the added server whose prefix it carries, otherwise to the built-in one
      const extra = dev.backends.filter((b) => b.prefix && b.status === 'running');
      const ownerOf = (t) => extra.find((b) => t.name.startsWith(b.prefix))?.name ?? 'desktop-commander';
      const groups = new Map();
      for (const t of dev.tools) {
        if (!permit(deviceId,'tools.execute',t.name) || !levelPermits(t.name)) continue;
        const server = ownerOf(t); if (args.server && server !== args.server) continue;
        if (!groups.has(server)) groups.set(server, []);
        groups.get(server).push({ name: t.name, description: String(t.description || '').split('\n')[0].slice(0, 140) });
      }
      const servers = [...groups].map(([server, tools]) => ({ server, tools }));
      return { content: [{ type: 'text', text: JSON.stringify({ device_id: deviceId, execution_mode:dev.execution?.mode??'legacy-full-access',...(dev.execution?.mode==='managed-tools'?{execution_tool:'managed_execute',request_format:{v:1,device_id:deviceId,operation:'original official tool name',arguments:{}}}:{}),servers }, null, 2) }] };
    }
    const { device_id: _target, ...forwardArgs } = args; // device_id is ours, not the backend's
    deviceId = resolveDevice(ctx, args);
    if (!deviceId) throw new RelayError('NO_DEVICE_SELECTED', 'No device selected; call devices_list then device_select');
    if (devices.get(deviceId)?.execution?.mode === 'managed-tools' && tool !== 'execution_call') {
      const operation=tool;
      args={device_id:deviceId,request:{v:1,device_id:deviceId,operation,arguments:forwardArgs},...(toolApproval!==undefined?{approval_id:toolApproval}:{})};
      tool='execution_call';
    }
    if (tool === 'execution_call') {
      requireDeviceToolAccess(deviceId, args.request?.operation, args.request?.arguments);
      if (!auth || auth.purpose !== 'tools' || !permit(deviceId,'tools.execute',args.request?.operation)) throw new RelayError('ACCESS_DENIED','strict execution grant required');
      if (!(exact(args,['device_id','request']) || exact(args,['device_id','request','approval_id'])) || args.request?.device_id !== deviceId) throw new RelayError('INVALID_ARGUMENT','exact structured target required');
      const dev = devices.get(deviceId);
      if (!dev || !['strict-bounded','managed-tools'].includes(dev.execution?.mode)) throw new RelayError('STRICT_UNSUPPORTED','target does not support strict execution');
      if (args.approval_id) {
        const a = approvals.get(args.approval_id);
        if (!a || a.state !== 'approved' || a.session_id !== dev.sessionId || a.principal_key !== principalKey(auth.principal) || a.grant_revision !== auth.grant_revision || a.device_id !== deviceId) throw new RelayError('INVALID_APPROVAL','approval unavailable');
      }
      await relay(deviceId,'grant/update',{principal:auth.principal,revision:auth.grant_revision},2000,{control:true});
      await syncDeviceAccess(deviceId);
      if (delegation.current(auth.principal)?.grant_revision !== auth.grant_revision) throw new RelayError('ACCESS_DENIED','grant changed');
      // Access may have changed while grant synchronization was in flight. Recheck immediately before dispatch.
      requireDeviceToolAccess(deviceId, args.request.operation, args.request.arguments);
      const context = {v:1,principal:auth.principal,grant_revision:auth.grant_revision,device_id:deviceId,issued_at_ms:Date.now(),expires_at_ms:Date.now()+30000,call_id:request_id};
      approvals.receipt(request_id,deviceId,args.approval_id,dev.policy?.effective?.revision,auth.grant_revision,'dispatched');
      let result;
      try { result = await relay(deviceId,'execution/execute',{request:args.request,...(Object.hasOwn(args,'approval_id')?{approval_id:args.approval_id}:{})},cfg.callTimeoutMs,{request_id,context}); }
      catch { approvals.receipt(request_id,deviceId,args.approval_id,null,auth.grant_revision,'unknown'); if(args.approval_id)approvals.finish(args.approval_id,'unknown'); status='unknown';errCode='EXECUTION_UNKNOWN';return{...toolErr('EXECUTION_UNKNOWN','execution outcome unknown; never auto retry'),structuredContent:{status:'unknown',request_id,error:{code:'EXECUTION_UNKNOWN'}}}; }
      if(result.status==='approval_required') approvals.add(result.approval,dev.sessionId);
      if(result.status==='executed' && args.approval_id) approvals.finish(args.approval_id,'consumed');
      approvals.receipt(request_id,deviceId,args.approval_id,result.approval?.policy_revision??dev.policy?.effective?.revision,auth.grant_revision,result.status);
      if(result.status==='unknown'&&args.approval_id)approvals.finish(args.approval_id,'unknown');
      const code=result.status==='approval_required'?'APPROVAL_REQUIRED':result.status==='denied'?result.reason:result.status==='unknown'?'EXECUTION_UNKNOWN':(dev.execution.mode==='managed-tools'?result.result?.isError:result.result?.code!==0)?'OPERATION_ERROR':null;
      if(code){status=result.status==='unknown'?'unknown':'error';errCode=ERROR_CODES.has(code)||code==='APPROVAL_REQUIRED'||code==='OPERATION_ERROR'?code:'AGENT_ERROR';}
      const structured={...result,...(code?{error:{code:errCode}}:{})};
      return {isError:!!code,content:[{type:'text',text:JSON.stringify(structured)}],structuredContent:structured};
    }
    requireDeviceToolAccess(deviceId, tool, forwardArgs);
    if (!permit(deviceId,'tools.execute',tool)) throw new RelayError('ACCESS_DENIED','target/tool unavailable');
    if (!devices.has(deviceId)) throw new RelayError('DEVICE_OFFLINE', `Device ${deviceId} is offline`);
    if (devices.get(deviceId).execution?.mode === 'strict-bounded') throw new RelayError('STRICT_ROUTE_REQUIRED','use bounded execution_call; no raw tools/call on strict target');
    // long-running tools may declare their own timeout (ms); give them headroom, capped at 5 min
    const wanted = Number(args.timeout_ms);
    const timeout = Number.isFinite(wanted) ? Math.min(Math.max(cfg.callTimeoutMs, wanted + 5000), 300000) : cfg.callTimeoutMs;
    requireDeviceToolAccess(deviceId, tool, forwardArgs);
    const promise = relay(deviceId, 'tools/call', { name: tool, arguments: forwardArgs }, timeout, {request_id});
    const result = await promise;
    ({status,error_code:errCode,error_detail:detail}=classifyAudit({result}));
    return result;
  } catch (e) {
    const classified=classifyAudit({error:e??{}});status=classified.status;detail=classified.error_detail;errCode = ERROR_CODES.has(e.code) ? e.code : classified.error_code; request_id = e.request_id ?? request_id;
    return toolErr(errCode, errCode); // fixed metadata only; no paths/arbitrary exceptions
  } finally {
    const knownDevice = typeof deviceId==='string' ? db.prepare('SELECT device_id FROM devices WHERE device_id=?').get(deviceId)?.device_id ?? null : null;
    const knownTool = META.has(tool) || devices.get(knownDevice)?.tools.some(t=>t.name===tool) ? tool : 'unknown';
    audit({ client_id: auditPrincipal, device_id: knownDevice, tool:knownTool, request_id, duration_ms: Date.now() - t0, status, error_code: errCode, error_detail: detail });
    log('INFO', `tools/call ${knownTool} → ${knownDevice ?? '-'} ${status} ${Date.now() - t0} ms`);
  }
}

async function readBody(req) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > MAX_BODY) throw new Error('body too large'); chunks.push(c); }
  return Buffer.concat(chunks).toString('utf8');
}

async function handleMcp(req, res) {
  const client = authClient(req);
  if (!client) return json(res, 401, { error: 'unauthorized' }, { 'www-authenticate': oauth.wwwAuthenticate, 'access-control-allow-origin': '*' });

  const sid = req.headers['mcp-session-id'];
  if (req.method === 'DELETE') {
    if (sid) db.prepare('DELETE FROM sessions WHERE session_id=? AND client_id=?').run(sid, client.client_id);
    res.writeHead(204); return res.end();
  }
  if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' }, { allow: 'POST, DELETE' });

  let msg;
  try { msg = JSON.parse(await readBody(req)); } catch { return json(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
  if (Array.isArray(msg) || typeof msg !== 'object' || msg === null)
    return json(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Batching not supported' } });

  // initialize: create session
  if (msg.method === 'initialize') {
    const session_id = crypto.randomUUID();
    db.prepare('INSERT INTO sessions (session_id,client_id,created_at,last_seen) VALUES (?,?,?,?)').run(session_id, client.client_id, now(), now());
    const asked = msg.params?.protocolVersion;
    log('INFO', `client ${client.client_id} connected`);
    return json(res, 200, {
      jsonrpc: '2.0', id: msg.id,
      result: {
        protocolVersion: MCP_VERSIONS.includes(asked) ? asked : MCP_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'mcp-device-controller', title: 'MCP Device Controller', version: VERSION, icons: [{ src: `${cfg.publicUrl.replace(/\/+$/, '')}/icon.png`, mimeType: 'image/png', sizes: ['256x256'] }, { src: `${cfg.publicUrl.replace(/\/+$/, '')}/favicon.svg`, mimeType: 'image/svg+xml', sizes: ['any'] }] },
      },
    }, { 'mcp-session-id': session_id });
  }

  const session = sid && db.prepare('SELECT * FROM sessions WHERE session_id=? AND client_id=?').get(sid, client.client_id);
  if (!session) return json(res, sid ? 404 : 400, { jsonrpc: '2.0', id: msg.id ?? null, error: { code: -32000, message: sid ? 'Unknown session' : 'Missing Mcp-Session-Id' } });
  db.prepare('UPDATE sessions SET last_seen=? WHERE session_id=?').run(now(), sid);

  if (msg.id === undefined) { res.writeHead(202); return res.end(); } // notification
  try {
    const mode = clientMode(client.client_id, new URL(req.url, 'http://x').searchParams.get('tools'));
    const result = await handleRpc({ client, session, mode, headerDevice: req.headers['x-remote-device'] }, msg);
    json(res, 200, { jsonrpc: '2.0', id: msg.id, result });
  } catch (e) {
    json(res, 200, { jsonrpc: '2.0', id: msg.id, error: e.rpc ?? { code: -32603, message: 'Internal error' } });
    if (!e.rpc) log('ERROR', 'RPC_HANDLER_ERROR');
  }
}

/** Send the console-managed MCP server list to a connected agent (it reconciles: start/stop/update). */
function pushConfig(deviceId) {
  const dev = devices.get(deviceId); if (!dev) return false;
  if (dev.execution) return false;
  const backends = db.prepare('SELECT name,template,params,enabled,enabled_tools FROM device_backends WHERE device_id=? ORDER BY created_at').all(deviceId)
    .map((r) => ({ name: r.name, template: r.template, params: JSON.parse(r.params), enabled: !!r.enabled, enabled_tools: r.enabled_tools ? JSON.parse(r.enabled_tools) : null }));
  dev.ws.send(JSON.stringify({ type: 'config', backends }));
  return true;
}

function revokeDevice(id) {
  const n = db.prepare('UPDATE devices SET revoked_at=? WHERE device_id=? AND revoked_at IS NULL').run(now(), id).changes;
  devices.get(id)?.ws.close(4003, 'revoked'); // drop the live connection; the agent exits on 4003
  return n;
}
const executionAdmin = {
  accessList() { return {items:clientAccess.list(),devices:this.accessCatalog()}; },
  accessCatalog() { return listDevices().map(d=>({...d,tools:devices.get(d.device_id)?.execution?.mode==='strict-bounded'?[...new Set((devices.get(d.device_id).policy?.effective?.rules??[]).map(r=>r.operation))]:(devices.get(d.device_id)?.tools??[]).map(t=>t.name)})); },
  accessGet(id) { const client=clientAccess.get(id);if(!client)throw Object.assign(Error('UNKNOWN_OBSERVED_CLIENT'),{status:404,code:'UNKNOWN_OBSERVED_CLIENT'});return{...client,devices:this.accessCatalog()}; },
  accessRemove(id) { return clientAccess.remove(id); },
  async accessUpdate(id,body) { const old=clientAccess.get(id);const saved=clientAccess.update(id,body,this.accessCatalog());const targets=[...new Set([...(old?.grants??[]),...saved.grants].map(g=>g.device_id))];let pending=false;for(const target of targets){const dev=devices.get(target);if(!['strict-bounded','managed-tools'].includes(dev?.execution?.mode))continue;try{const result=await relay(target,'grant/update',{principal:saved.principal,revision:saved.revision},2000,{control:true});if(result.status!=='updated')pending=true;}catch{pending=true;}}return{...saved,sync:{state:pending?'pending':'applied'}}; },
  deviceAccessGet(id) { return deviceAccess.get(id); },
  async deviceAccessUpdate(id,body) { const saved = deviceAccess.update(id,body); const dev = devices.get(id); if (dev) dev.lastSyncedAccess = null; await syncDeviceAccess(id); return saved; },
  list: () => approvals.list(),
  async policy(id) { const dev=devices.get(id);if(!dev)return{schema_version:2,device_id:id,capability:'offline',editable:false,effective:null};if(!['strict-bounded','managed-tools'].includes(dev.execution?.mode))return{schema_version:2,device_id:id,capability:'legacy',mode:'legacy-full-access',editable:false,effective:null};const view=await relay(id,'execution/policy',{},2000,{control:true});dev.policy=view;return view; },
  async review(id) { const a=approvals.get(id),dev=a&&devices.get(a.device_id);if(!a||!['pending','approved'].includes(a.state)||!dev||dev.sessionId!==a.session_id)throw new RelayError('APPROVAL_UNAVAILABLE','approval unavailable');return relay(a.device_id,'execution/review',{approval_id:id},2000,{control:true}); },
  async decide(id,m) { if(!exact(m,['decision','expected_state','expected_revision','request_fingerprint'])||!['approve','deny'].includes(m.decision)||m.expected_state!=='pending')throw new RelayError('INVALID_ARGUMENT','exact decision required');const existing=approvals.get(id),dev=existing&&devices.get(existing.device_id);if(!existing||!dev||delegation.current(existing.principal)?.grant_revision!==existing.grant_revision)throw new RelayError('APPROVAL_UNAVAILABLE','approval unavailable');const a=approvals.claim(id,m,dev.sessionId);if(!a)throw new RelayError('APPROVAL_CONFLICT','approval expired or changed');try{const result=await relay(a.device_id,'execution/decide',{approval_id:id,decision:m.decision,expected_revision:m.expected_revision,request_fingerprint:m.request_fingerprint,actor:'totp-admin'},2000,{control:true});approvals.finish(id,result.status==='approved'?'approved':'denied');approvals.event('approval_decision',a.device_id,id,result.status);if(result.status!=='approved'&&m.decision==='approve')throw new RelayError('APPROVAL_CONFLICT','device rejected stale approval');return{id,state:result.status,expires_at:a.expires_at};}catch(e){if(approvals.get(id)?.state==='deciding')approvals.finish(id,'unknown');throw e;} }
};
const web = createWeb({ db, publicUrl: cfg.publicUrl, log, devices, listDevices, revokeDevice, pushConfig, executionAdmin });

// ---- management API (admin token required) ---------------------------------
async function handleApi(req, res, url) {
  // Reached through a reverse proxy (it adds forwarding headers)? Then the management API does not exist.
  if (req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || req.headers.forwarded) return json(res, 404, { error: 'not found' });
  const client = authClient(req);
  if (!client) return json(res, 401, { error: 'unauthorized' });
  if (!client.is_admin) return json(res, 403, { error: 'admin token required' });
  if (req.method === 'GET' && url.pathname === '/api/devices') return json(res, 200, listDevices());
  const m = /^\/api\/devices\/([^/]+)\/revoke$/.exec(url.pathname);
  if (req.method === 'POST' && m) {
    const n = revokeDevice(decodeURIComponent(m[1]));
    return json(res, n ? 200 : 404, { revoked: n > 0 });
  }
  json(res, 404, { error: 'not found' });
}

// ---- HTTP server -----------------------------------------------------------
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/health') return json(res, 200, { status: 'ok', version: VERSION });
    if (serveDownloads(req, res)) return;
    // Only these explicit method/path pairs are public enrollment aliases.
    const enrollmentAliases = {
      'POST /admin/enroll/request': '/pair/request',
      'POST /admin/enroll/poll': '/pair/poll',
      'POST /admin/enroll/request/oauth': '/pair/request/oauth',
      'POST /admin/enroll/bind/oauth': '/pair/bind/oauth',
      'POST /admin/enroll/poll/oauth': '/pair/poll/oauth',
      'GET /admin/enroll/callback': '/pair/callback',
    };
    const enrollmentPath = enrollmentAliases[`${req.method} ${url.pathname}`];
    if (enrollmentPath) {
      const enrollmentUrl = new URL(url); enrollmentUrl.pathname = enrollmentPath;
      if (await pairing.handle(req, res, enrollmentUrl)) return;
    }
    if (await web.handle(req, res, url)) return;
    if (await oauth.handle(req, res, url)) return;
    if (await pairing.handle(req, res, url)) return;
    if (url.pathname === '/mcp') {
      if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type, mcp-session-id, mcp-protocol-version', 'access-control-allow-methods': 'POST, DELETE, OPTIONS', 'access-control-expose-headers': 'mcp-session-id, www-authenticate' }); return res.end(); }
      return await handleMcp(req, res);
    }
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    json(res, 404, { error: 'not found' });
  } catch (e) {
    log('ERROR', 'HTTP_HANDLER_ERROR');
    if (!res.headersSent) json(res, 500, { error: 'internal error' });
  }
});

// ---- device WebSocket ------------------------------------------------------
const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });

server.on('upgrade', (req, socket, head) => {
  const reject = (code, text) => { socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
  if (new URL(req.url, 'http://x').pathname !== '/device') return reject(404, 'Not Found');
  const deviceId = req.headers['x-device-id'];
  const tok = bearer(req);
  if (!deviceId || !tok) return reject(401, 'Unauthorized');
  const row = db.prepare('SELECT * FROM devices WHERE device_id=? AND revoked_at IS NULL').get(String(deviceId));
  const h = sha256(tok);
  if (!row || !safeEq(row.secret_hash, h)) { log('WARN', `device auth rejected for ${String(deviceId).slice(0, 64)}`); return reject(401, 'Unauthorized'); }
  wss.handleUpgrade(req, socket, head, (ws) => onDevice(ws, row));
});

function onDevice(ws, row) {
  const deviceId = row.device_id;
  let dev = null;
  const helloTimer = setTimeout(() => ws.close(4001, 'hello timeout'), 10000);

  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw.toString()); } catch { return; }
    if (!dev) {
      if (m.type !== 'hello' || m.device_id !== deviceId || m.protocol_version !== PROTOCOL_VERSION) return ws.close(4002, 'bad hello');
      if (m.execution && !(m.execution.version===2 && m.execution.trusted_context_version===1 && (m.execution.mode==='strict-bounded'||(m.execution.mode==='managed-tools'&&m.execution.adapter==='official-dc-0.3.9/v1'&&officialSchemasMatch(m.tools))))) return ws.close(4002,'unsupported strict capability');
      if (m.execution?.synthetic_test && !allowSynthetic) return ws.close(4002,'synthetic fixture forbidden');
      clearTimeout(helloTimer);
      devices.get(deviceId)?.ws.close(4000, 'replaced'); // newest connection wins
      const session_id = crypto.randomUUID();
      const execution = m.execution?.version===2 && m.execution?.trusted_context_version===1 && ['strict-bounded','managed-tools'].includes(m.execution?.mode) ? m.execution : null;
      dev = { ws, sessionId: session_id, lastSeen: Date.now(), tools: execution?.mode==='strict-bounded' ? [] : (m.tools ?? []), pending: new Map(), backends: [], custom: !execution && m.custom_backends === true, execution, policy: execution ? m.policy : null };
      devices.set(deviceId, dev);
      db.prepare("UPDATE devices SET name=CASE WHEN name IS NULL OR TRIM(name)='' THEN COALESCE(?,device_id) ELSE name END, platform=?, hostname=?, capabilities=?, last_seen=? WHERE device_id=?")
        .run(m.name ?? null, m.platform ?? null, m.hostname ?? null, JSON.stringify((dev.tools).map((t) => t.name)), now(), deviceId);
      ws.send(JSON.stringify({ type: 'hello_ack', session_id }));
      pushConfig(deviceId);
      syncDeviceAccess(deviceId).catch(() => {});
      if (Array.isArray(m.builtin_tools) && m.builtin_tools.length && JSON.stringify(m.builtin_tools) !== getSetting('builtin_tools')) setSetting('builtin_tools', JSON.stringify(m.builtin_tools));
      log('INFO', `device ${deviceId} connected (${dev.tools.length} tools)`);
      return;
    }
    dev.lastSeen = Date.now();
    if (m.type === 'ping') {
      db.prepare('UPDATE devices SET last_seen=? WHERE device_id=?').run(now(), deviceId);
      return ws.send(JSON.stringify({ type: 'pong' }));
    }
    if (m.type === 'tools_changed') { if (!dev.execution && Array.isArray(m.tools)) dev.tools = m.tools; return; }
    if (m.type === 'backends_status') { if (Array.isArray(m.backends)) dev.backends = m.backends.slice(0, 20); return; }
    if (m.type === 'response') {
      const p = dev.pending.get(m.request_id);
      if (!p) return;
      dev.pending.delete(m.request_id); clearTimeout(p.timer);
      if (m.error) p.reject(new RelayError(m.error.code || 'AGENT_ERROR', m.error.message || 'agent error', m.request_id));
      else p.resolve(m.result);
    }
  });

  ws.on('close', () => {
    clearTimeout(helloTimer);
    if (!dev) return;
    approvals.disconnect(deviceId,dev.sessionId);
    if (devices.get(deviceId) === dev) { devices.delete(deviceId); log('INFO', `device ${deviceId} disconnected`); }
    for (const p of dev.pending.values()) { clearTimeout(p.timer); p.reject(new RelayError('DEVICE_OFFLINE', `Device ${deviceId} is offline`, p.request_id)); }
    dev.pending.clear();
    db.prepare('UPDATE devices SET last_seen=? WHERE device_id=?').run(now(), deviceId);
  });
  ws.on('error', () => {});
}

// keepalive sweep: drop devices silent for > offline-timeout
setInterval(() => {
  for (const [id, dev] of devices) {
    if (Date.now() - dev.lastSeen > cfg.pingTimeoutMs) { log('WARN', `device ${id} timed out`); dev.ws.terminate(); }
  }
}, 5000).unref();

server.listen(cfg.port, cfg.host, () => log('INFO', `gateway ${VERSION} listening on ${cfg.host}:${cfg.port}`));
