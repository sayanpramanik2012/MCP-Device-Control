// Only authenticated, server-designated proxies may supply delegation metadata.
// This parser is NOT the grant engine. Caller must re-resolve grants/revisions
// and enforce purpose/target on every path before listing or dispatching.
const META = 'desktopcontrol/delegation';
const fail = () => { throw Object.assign(new Error('Delegation context rejected'), { code: 'ACCESS_DENIED' }); };
const text = (v, n) => typeof v === 'string' && v.length > 0 && v.length <= n && !/[\x00-\x1f\x7f]/.test(v);

export function readDelegation(client, meta, { proxyClientId, resolveOnly = false } = {}) {
  const d = meta?.[META];
  const designated = text(proxyClientId, 2048) && client?.client_id === proxyClientId && client?.can_delegate === true;
  // A designated proxy without context is never silently a legacy/admin caller.
  if (d === undefined) { if (designated) fail(); return null; }
  if (!designated || !d || typeof d !== 'object' || Array.isArray(d)) fail();
  const allowed = new Set(['version', 'issuer', 'subject', 'client_issuer', 'client_id', 'purpose', 'grant_revision', 'device_id']);
  if (Object.keys(d).some(k => !allowed.has(k)) || d.version !== 1 ||
      d.issuer !== 'https://accounts.google.com' || d.client_issuer !== (process.env.PUBLIC_AUTH_ISSUER || 'https://auth.example.com/').replace(/\/?$/, '/') ||
      !text(d.subject, 255) || !text(d.client_id, 2048)) fail();
  if (resolveOnly !== !('purpose' in d)) fail();
  if ('purpose' in d) {
    if (!['tools', 'enrollment'].includes(d.purpose) || !text(d.grant_revision, 128)) fail();
    if (d.purpose === 'enrollment' && (!text(d.device_id, 63) || !/^[a-z0-9][a-z0-9._-]{1,62}$/.test(d.device_id))) fail();
    if (d.purpose === 'tools' && 'device_id' in d) fail();
  } else if ('grant_revision' in d || 'device_id' in d) fail();
  return Object.freeze({ ...d });
}
