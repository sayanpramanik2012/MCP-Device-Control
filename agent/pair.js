import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { spawn } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const DEFAULT_REGISTRY = (process.env.MCP_DC_REGISTRY_URL || 'https://devices.example.com').replace(/\/+$/, '');
const DEFAULT_AUTH = (process.env.MCP_DC_AUTH_URL || 'https://auth.example.com').replace(/\/+$/, '');
const REDIRECT_URI = DEFAULT_REGISTRY + '/admin/enroll/callback';
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const flag = (args, name, fallback) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : fallback; };
const makeCode = () => {
  const c = [...crypto.randomBytes(8)].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  return c.slice(0, 4) + '-' + c.slice(4);
};
const b64url = (b) => Buffer.from(b).toString('base64url');
const formatFetchError = (url, err) => {
  const cause = err && err.cause;
  const detail = cause ? (cause.code || cause.message || String(cause)) : '';
  const base = (err && err.message) ? err.message : String(err);
  let host = url;
  try { host = new URL(url).host; } catch {}
  return detail && !base.includes(detail) ? `${base} (${detail}) contacting ${host}` : `${base} contacting ${host}`;
};
export async function fetchWithRetry(url, init, attempts = 3) {
  let lastErr = null;
  for (let i = 1; i <= attempts; i++) {
    try {
      const response = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
      if ((response.status === 502 || response.status === 503 || response.status === 504) && i < attempts) {
        await new Promise((r) => setTimeout(r, 600 * i));
        continue;
      }
      return response;
    } catch (err) {
      lastErr = err;
      if (i < attempts) {
        await new Promise((r) => setTimeout(r, 600 * i));
        continue;
      }
      throw new Error(formatFetchError(url, err));
    }
  }
  throw new Error(formatFetchError(url, lastErr));
}
const postJson = async (url, body) => {
  const response = await fetchWithRetry(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error_description || data.error || ('HTTP ' + response.status));
  return data;
};
function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      const command = "Start-Process -FilePath '" + url.replace(/'/g, "''") + "'";
      const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { detached: true, stdio: 'ignore', windowsHide: true });
      p.unref();
      return true;
    }
    const candidates = process.platform === 'darwin' ? [['open', [url]]] : [['xdg-open', [url]], ['gio', ['open', url]]];
    for (const [command, argv] of candidates) {
      try {
        const p = spawn(command, argv, { detached: true, stdio: 'ignore' });
        p.on('error', () => {});
        p.unref();
        return true;
      } catch {}
    }
  } catch {}
  return false;
}
async function approveWithMcp(authBase, accessToken, deviceId, code) {
  const transport = new StreamableHTTPClientTransport(new URL(authBase + '/mcp'), {
    requestInit: { headers: { authorization: 'Bearer ' + accessToken } },
  });
  const client = new Client({ name: 'desktop-control-enroller', version: '0.1.0' }, { capabilities: {} });
  try {
    await client.connect(transport);
    const result = await client.callTool({ name: 'pairing_approve', arguments: { device_id: deviceId, code } });
    if (result.isError) {
      const detail = (result.content || []).filter((x) => x.type === 'text').map((x) => x.text).join(' ').slice(0, 300);
      throw new Error(detail || 'Owner approval failed');
    }
  } finally {
    await client.close().catch(() => {});
  }
}
async function exchangeCode(authBase, code, clientId, redirectUri, verifier) {
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: clientId,
    code,
    redirect_uri: redirectUri,
    code_verifier: verifier,
    resource: authBase + '/mcp',
  });
  const response = await fetchWithRetry(authBase + '/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: form,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || typeof data.access_token !== 'string') throw new Error(data.error_description || data.error || ('OAuth token exchange failed (HTTP ' + response.status + ')'));
  return data.access_token;
}
function saveConfig(configPath, config) {
  fs.mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 });
  const tmp = configPath + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, configPath);
  if (process.platform !== 'win32') fs.chmodSync(configPath, 0o600);
}
export async function pair(args) {
  let registryBase = (args[1] && !args[1].startsWith('--') ? args[1] : flag(args, 'registry', DEFAULT_REGISTRY)).replace(/\/$/, '');
  let authBase = flag(args, 'auth-url', DEFAULT_AUTH).replace(/\/$/, '');
  const registry = new URL(registryBase), auth = new URL(authBase);
  if (registry.protocol !== 'https:' || auth.protocol !== 'https:') {
    throw new Error('Enrollment URLs must use HTTPS.');
  }
  const slugify = (v) => String(v || '').toLowerCase().replace(/\.local$/, '').replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63);
  const defaultHost = os.hostname().replace(/\.local$/i, '') || 'linux-device';
  let explicitId = flag(args, 'device-id', null);
  let explicitName = flag(args, 'name', null);
  if (!explicitName && !explicitId && process.stdin.isTTY && process.stdout.isTTY) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = (await rl.question(`Device name [${defaultHost}]: `)).trim();
      if (answer) explicitName = answer.slice(0, 64);
    } finally { rl.close(); }
  }
  const name = (explicitName || explicitId || defaultHost).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 64) || defaultHost;
  let deviceId = explicitId || slugify(name) || slugify(defaultHost) || 'linux-device';
  if (!/^[a-z0-9][a-z0-9._-]{1,62}$/.test(deviceId)) throw new Error('Invalid device ID. Use lowercase letters, digits, dot, underscore, or dash.');
  const configPath = flag(args, 'config', path.join(os.homedir(), '.config', 'remote-mcp', 'device.json'));
  const platform = process.platform + '-' + process.arch;

  console.log('Requesting a short-lived enrollment code for ' + deviceId + '…');
  // Option 1: If the 3-minute pairing window is open in the Admin UI, pair directly with 1-click Approve (no OAuth URL needed).
  const winResp = await fetchWithRetry(registryBase + '/admin/enroll/request', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ device_id: deviceId, name, hostname: os.hostname(), platform }),
  });
  if (winResp.ok) {
    const winReq = await winResp.json().catch(() => ({}));
    const winCode = winReq.code, winPoll = winReq.poll_token, winExp = Number(winReq.expires_in) || 180;
    if (!winCode || !winPoll) throw new Error('The registry returned an incomplete pairing request.');
    console.log('\nDevice: ' + deviceId);
    console.log('Pairing code: ' + winCode);
    console.log('Pairing window is open on ' + registryBase + ' — confirm this code and click Approve in Step 3.');
    console.log('This code expires in about ' + winExp + ' seconds.');
    const winDeadline = Date.now() + winExp * 1000;
    while (Date.now() < winDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      const poll = await postJson(registryBase + '/admin/enroll/poll', { poll_token: winPoll });
      if (poll.status === 'approved') {
        const config = {
          gateway: `wss://${registry.host}/device`,
          device_id: poll.device_id,
          device_secret: poll.device_secret,
          name,
          desktop_commander: { command: ['npx', '-y', '@wonderwhy-er/desktop-commander@latest'] },
        };
        saveConfig(configPath, config);
        console.log('Device enrolled via open pairing window. Secure config saved to ' + configPath + '.');
        console.log('Start the native agent with: node agent.js --config ' + configPath);
        return;
      }
      if (['denied', 'expired', 'consumed'].includes(poll.status)) throw new Error('Device pairing ' + poll.status + '. Run the installer again.');
    }
    throw new Error('Device pairing timed out. Run the installer again.');
  } else if (winResp.status !== 404) {
    const winErr = await winResp.json().catch(() => ({}));
    throw new Error(winErr.error_description || winErr.error || ('HTTP ' + winResp.status));
  }

  // Fallback: pairing window is closed — use Google OAuth enrollment flow.
  const request = await postJson(registryBase + '/admin/enroll/request/oauth', {
    device_id: deviceId, name, hostname: os.hostname(), platform,
  });
  const code = request.code, pollToken = request.poll_token, expiresIn = Number(request.expires_in) || 180;
  if (!code || !pollToken) throw new Error('The registry returned an incomplete pairing request.');

  const verifier = b64url(crypto.randomBytes(32));
  const state = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const redirectUri = REDIRECT_URI;
  const dcr = await postJson(authBase + '/register', {
    client_name: ('MCP Device Controller device ' + deviceId.slice(0, 28) + ' | code ' + code).slice(0, 80),
    redirect_uris: [redirectUri],
    grant_types: ['authorization_code'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  });
  if (!dcr.client_id) throw new Error('OAuth client registration did not return a client ID.');
  await postJson(registryBase + '/admin/enroll/bind/oauth', {
    poll_token: pollToken,
    client_id: dcr.client_id,
    redirect_uri: redirectUri,
    state,
    code_challenge: challenge,
  });
  const authorization = new URL(authBase + '/authorize');
  authorization.searchParams.set('response_type', 'code');
  authorization.searchParams.set('client_id', dcr.client_id);
  authorization.searchParams.set('redirect_uri', redirectUri);
  authorization.searchParams.set('code_challenge', challenge);
  authorization.searchParams.set('code_challenge_method', 'S256');
  authorization.searchParams.set('state', state);
  authorization.searchParams.set('scope', 'openid https://www.googleapis.com/auth/userinfo.email');
  authorization.searchParams.set('resource', authBase + '/mcp');

  console.log('\nDevice: ' + deviceId);
  console.log('Pairing code: ' + code);
  console.log('On the Google sign-in/authorization page, confirm the device name and this exact code.');
  console.log('This code expires in about ' + expiresIn + ' seconds.');
  console.log('Sign-in URL: ' + authorization.toString());
  if (openBrowser(authorization.toString())) console.log('Opened the default browser. If it did not open, use the URL above.');

  const deadline = Date.now() + expiresIn * 1000;
  let approvalStarted = false;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const poll = await postJson(registryBase + '/admin/enroll/poll/oauth', { poll_token: pollToken });
    if (poll.status === 'authorized' && !approvalStarted) {
      approvalStarted = true;
      const accessToken = await exchangeCode(authBase, poll.authorization_code, poll.client_id, poll.redirect_uri, verifier);
      await approveWithMcp(authBase, accessToken, deviceId, code);
      console.log('Google owner approval matched. The registry is issuing the device credential…');
    }
    if (poll.status === 'approved') {
      const config = {
        gateway: `wss://${registry.host}/device`,
        device_id: poll.device_id,
        device_secret: poll.device_secret,
        name,
        desktop_commander: { command: ['npx', '-y', '@wonderwhy-er/desktop-commander@latest'] },
      };
      saveConfig(configPath, config);
      console.log('Device enrolled. Secure config saved to ' + configPath + '.');
      console.log('Start the native agent with: node agent.js --config ' + configPath);
      return;
    }
    if (['denied', 'expired', 'consumed'].includes(poll.status)) throw new Error('Device pairing ' + poll.status + '. Run the installer again.');
  }
  throw new Error('Device pairing timed out. Run the installer again.');
}
