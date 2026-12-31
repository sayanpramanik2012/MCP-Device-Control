// Device pairing. Manual TOTP-admin pairing stays available; browser enrollment uses a
// one-time owner OAuth client and the same short-lived pairing record/device secret.
import crypto from 'node:crypto';
import { sha256, newSecret, now } from './db.js';

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L
const DEVICE_ID = /^[a-z0-9][a-z0-9._-]{1,62}$/;
const PAIR_CODE = /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;
const MAX_PENDING = 5, REQUEST_TTL_MS = 180_000;
const DEVICE_PUBLIC_URL = (process.env.PUBLIC_DEVICE_URL || 'https://devices.example.com').replace(/\/+$/, '');
const AUTH_ISSUER = (process.env.PUBLIC_AUTH_ISSUER || 'https://auth.example.com/').replace(/\/?$/, '/');
const AUTH_CALLBACK = `${DEVICE_PUBLIC_URL}/admin/enroll/callback`;
const str = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, n) : null);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function createPairing({ db, log }) {
  const hits = [];
  const windowOpen = () => {
    const r = db.prepare("SELECT value FROM settings WHERE key='pairing_open_until'").get();
    return r && Number(r.value) > Date.now() ? Number(r.value) : 0;
  };
  const send = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(JSON.stringify(body)); };
  const page = (res, code, title, text) => {
    res.writeHead(code, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
      'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' });
    res.end(`<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>body{font:17px system-ui;max-width:34rem;margin:12vh auto;padding:0 1rem;color:#18181b}main{border:1px solid #ddd;border-radius:16px;padding:1.5rem}h1{font-size:1.35rem}code{font-size:1.2rem}</style><main><h1>${esc(title)}</h1><p>${esc(text)}</p></main>`);
  };
  const makeCode = () => { const c = [...crypto.randomBytes(8)].map((b) => ALPHABET[b % ALPHABET.length]).join(''); return `${c.slice(0, 4)}-${c.slice(4)}`; };
  async function body(req) {
    let n = 0; const c = [];
    for await (const ch of req) { n += ch.length; if (n > 4096) throw new Error('too large'); c.push(ch); }
    return JSON.parse(Buffer.concat(c).toString('utf8') || '{}');
  }
  const remoteOf = (req) => (req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',').pop().trim() : req.socket.remoteAddress);
  const expireOld = () => {
    const t = Date.now();
    db.prepare("UPDATE pairing_requests SET status='denied' WHERE status='pending' AND expires_at<=?").run(t);
    db.prepare('DELETE FROM pairing_oauth WHERE expires_at<=?').run(t);
  };
  const createRequest = (req, m, oauth) => {
    const device_id = str(m.device_id, 64);
    if (!device_id || !DEVICE_ID.test(device_id)) return { error: 'invalid device_id (a-z 0-9 . _ -)' };
    if (db.prepare('SELECT 1 FROM devices WHERE device_id=? AND revoked_at IS NULL').get(device_id)) return { error: 'device_id already exists', status: 409 };
    expireOld();
    if (db.prepare("SELECT COUNT(*) n FROM pairing_requests WHERE status='pending'").get().n >= MAX_PENDING)
      return { error: 'too many pending requests', status: 429 };
    const poll = newSecret(), code = makeCode();
    const created = Date.now(), windowUntil = windowOpen();
    const expiresAt = oauth ? created + REQUEST_TTL_MS : Math.min(windowUntil, created + REQUEST_TTL_MS);
    if (expiresAt <= created) return { error: 'pairing window is closed' };
    const result = db.prepare('INSERT INTO pairing_requests (code,poll_hash,device_id,name,hostname,platform,remote,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(code, sha256(poll), device_id, str(m.name, 80), str(m.hostname, 80), str(m.platform, 40), remoteOf(req), now(), expiresAt);
    log('INFO', `pairing request for ${device_id} (${oauth ? 'browser' : 'manual'})`);
    return { request_id: Number(result.lastInsertRowid), code, poll_token: poll, expires_in: Math.max(1, Math.round((expiresAt - Date.now()) / 1000)) };
  };

  return {
    async handle(req, res, url) {
      const p = url.pathname;
      if (!['/pair/request', '/pair/poll', '/pair/request/oauth', '/pair/poll/oauth', '/pair/bind/oauth', '/pair/callback'].includes(p)) return false;

      if (p === '/pair/callback') {
        if (req.method !== 'GET') return page(res, 405, 'Method not allowed', 'Return to the device setup command.'), true;
        const state = url.searchParams.get('state') || '';
        const row = state.length >= 32 && state.length <= 256
          ? db.prepare('SELECT po.request_id,po.expires_at,po.authorization_code,pr.device_id,pr.code,pr.status FROM pairing_oauth po JOIN pairing_requests pr ON pr.id=po.request_id WHERE po.state_hash=?')
            .get(sha256(state))
          : null;
        if (!row || row.expires_at <= Date.now() || row.status !== 'pending') return page(res, 410, 'Setup link expired', 'Restart the setup command on the device.'), true;
        if (url.searchParams.get('iss') !== AUTH_ISSUER) return page(res, 400, 'Could not verify sign-in', 'The identity provider did not match. Restart device setup.'), true;
        const error = url.searchParams.get('error');
        if (error) {
          db.prepare("UPDATE pairing_requests SET status='denied' WHERE id=? AND status='pending'").run(row.request_id);
          log('INFO', `browser pairing denied for ${row.device_id}`);
          return page(res, 200, 'Device setup cancelled', 'Return to the terminal. The device was not enrolled.'), true;
        }
        const authCode = str(url.searchParams.get('code'), 2048);
        if (!authCode) return page(res, 400, 'Could not verify sign-in', 'The authorization response was incomplete. Restart device setup.'), true;
        const changed = db.prepare('UPDATE pairing_oauth SET authorization_code=? WHERE request_id=? AND state_hash=? AND authorization_code IS NULL')
          .run(authCode, row.request_id, sha256(state)).changes;
        if (changed) log('INFO', `owner sign-in returned for device ${row.device_id}`);
        return page(res, 200, 'Sign-in complete', `Return to the terminal to finish enrolling ${row.device_id}. Device code: ${row.code}`), true;
      }

      if (req.method !== 'POST') { send(res, 404, { error: 'not found' }); return true; }
      const t = Date.now(); while (hits.length && t - hits[0] > 60_000) hits.shift();
      if (hits.push(t) > 60) { send(res, 429, { error: 'slow down' }); return true; }
      let m; try { m = await body(req); } catch { send(res, 400, { error: 'bad request' }); return true; }

      if (p === '/pair/request' || p === '/pair/request/oauth') {
        const oauth = p.endsWith('/oauth');
        if (!oauth && !windowOpen()) { send(res, 404, { error: 'pairing closed' }); return true; }
        const created = createRequest(req, m, oauth);
        if (created.error) { send(res, created.status || 400, { error: created.error }); return true; }
        send(res, 200, { code: created.code, poll_token: created.poll_token, expires_in: created.expires_in });
        return true;
      }

      if (p === '/pair/bind/oauth') {
        const poll = str(m.poll_token, 256), clientId = str(m.client_id, 256);
        const redirectUri = str(m.redirect_uri, 500), state = str(m.state, 256), challenge = str(m.code_challenge, 128);
        if (!poll || !clientId || !state || !challenge || redirectUri !== AUTH_CALLBACK
          || !/^[A-Za-z0-9_-]{32,256}$/.test(state) || !/^[A-Za-z0-9_-]{43}$/.test(challenge))
          return send(res, 400, { error: 'invalid authorization binding' }), true;
        const pair = db.prepare("SELECT id,expires_at FROM pairing_requests WHERE poll_hash=? AND status='pending'").get(sha256(poll));
        if (!pair || pair.expires_at <= Date.now()) return send(res, 410, { error: 'pairing request expired' }), true;
        try {
          db.prepare('INSERT INTO pairing_oauth (request_id,state_hash,client_id,redirect_uri,code_challenge,expires_at) VALUES (?,?,?,?,?,?)')
            .run(pair.id, sha256(state), clientId, redirectUri, challenge, pair.expires_at);
        } catch { return send(res, 409, { error: 'authorization is already bound' }), true; }
        send(res, 200, { status: 'bound' });
        return true;
      }

      // Poll endpoints are protected by the random 256-bit poll token. Browser OAuth returns
      // only an authorization code here; the device exchanges it with its in-memory PKCE verifier.
      if (p === '/pair/poll' || p === '/pair/poll/oauth') {
        const row = db.prepare('SELECT * FROM pairing_requests WHERE poll_hash=?').get(sha256(String(m.poll_token || '')));
        if (!row) return send(res, 404, { error: 'unknown request' }), true;
        if (row.status === 'pending') {
          if (p.endsWith('/oauth')) {
            const auth = db.prepare('SELECT client_id,redirect_uri,authorization_code,expires_at FROM pairing_oauth WHERE request_id=?').get(row.id);
            if (auth?.authorization_code && auth.expires_at > Date.now())
              return send(res, 200, { status: 'authorized', authorization_code: auth.authorization_code, client_id: auth.client_id, redirect_uri: auth.redirect_uri }), true;
          }
          return send(res, 200, { status: Date.now() > row.expires_at ? 'expired' : 'pending' }), true;
        }
        if (row.status === 'denied') return send(res, 200, { status: 'denied' }), true;
        if (row.status === 'consumed') return send(res, 200, { status: 'consumed' }), true;
        if (row.expires_at <= Date.now()) return send(res, 200, { status: 'expired' }), true;
        // No await inside this write transaction: the claim, credential hash and
        // binding cleanup are one durable change, including across DB connections.
        db.exec('BEGIN IMMEDIATE');
        let secret;
        try {
          const current = db.prepare('SELECT status,expires_at FROM pairing_requests WHERE id=?').get(row.id);
          if (!current || current.status !== 'approved' || current.expires_at <= Date.now()) {
            db.exec('ROLLBACK');
            return send(res, 200, { status: current?.status === 'approved' ? 'expired' : (current?.status || 'consumed') }), true;
          }
          secret = newSecret();
          const up = db.prepare('INSERT INTO devices (device_id,name,platform,hostname,secret_hash,created_at,revoked_at) VALUES (?,?,?,?,?,?,NULL) ON CONFLICT(device_id) DO UPDATE SET name=excluded.name,platform=excluded.platform,hostname=excluded.hostname,secret_hash=excluded.secret_hash,created_at=excluded.created_at,revoked_at=NULL WHERE devices.revoked_at IS NOT NULL')
            .run(row.device_id, row.name || row.device_id, row.platform, row.hostname, sha256(secret), now());
          if (!up.changes) {
            db.exec('ROLLBACK');
            return send(res, 409, { error: 'device_id already exists' }), true;
          }
          db.prepare("UPDATE pairing_requests SET status='consumed' WHERE id=? AND status='approved'").run(row.id);
          db.prepare('DELETE FROM pairing_oauth WHERE request_id=?').run(row.id);
          db.exec('COMMIT');
        } catch {
          db.exec('ROLLBACK');
          return send(res, 409, { error: 'device credential could not be issued; request not consumed' }), true;
        }
        // A lost HTTP response never reissues/rotates the credential. Recovery is
        // owner revoke + fresh enrollment; see TRUSTED-CONTEXT-CONTRACT.md.
        log('INFO', `device ${row.device_id} paired`);
        send(res, 200, { status: 'approved', device_id: row.device_id, device_secret: secret });
        return true;
      }
      return false;
    },
  };
}
