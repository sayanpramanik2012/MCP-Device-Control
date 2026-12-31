import { randomUUID } from 'node:crypto';

const SUPPORTED = new Set(['full', 'standard', 'read_only', 'disabled']);
const ELEVATION_RE = /(?:^|[;&|(\n`]\s*)(?:\/usr\/bin\/|\/bin\/)?(?:sudo|su|pkexec|doas|runas)(?:\s|$)|-Verb\s+RunAs(?:\s|$)/i;
const DISK_WIPE_RE = /(?:^|[;&|(\n`]\s*)(?:(?:\/usr\/bin\/|\/bin\/)?(?:sudo|su|pkexec|doas|runas)\s+(?:-\S+\s+)*)?(?:\/usr\/sbin\/|\/sbin\/|\/usr\/bin\/|\/bin\/)?(?:mkfs(?:\.[a-z0-9]+)?|fdisk|sfdisk|gdisk|parted|wipefs|dd|format|diskpart|clear-disk|remove-partition|initialize-disk|format-volume)(?:\s|$)/i;
export const READ_ONLY_TOOLS = new Set([
  'get_config',
  'read_file',
  'read_multiple_files',
  'list_directory',
  'get_file_info',
  'start_search',
  'get_more_search_results',
  'stop_search',
  'list_searches',
  'read_process_output',
  'list_sessions',
  'list_processes',
  'get_usage_stats',
  'get_recent_tool_calls',
]);

function fail(code, status = 400) {
  throw Object.assign(new Error(code), { code, status });
}
function exact(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).sort().join(',') === [...keys].sort().join(',');
}
function validateDeviceId(id, knownDevice) {
  if (typeof id !== 'string' || id.length < 1 || id.length > 128 || !knownDevice(id)) fail('UNKNOWN_DEVICE', 404);
}
function currentRow(db, id) {
  return db.prepare('SELECT device_id,level,require_approval,allow_disk_wipe,expires_at,revision,updated_at FROM device_access_levels_v1 WHERE device_id=?').get(id);
}
function present(row, now) {
  const configured = row?.level ?? 'standard';
  const requireApproval = row ? row.require_approval !== 0 : true;
  const expires = row?.expires_at ?? null;
  const revision = row?.revision ?? 'default-standard-v1';
  const expired = expires !== null && expires <= now;
  return {
    level: expired ? 'disabled' : configured,
    configured_level: configured,
    require_approval: requireApproval,
    require_approval_supported: true,
    allow_disk_wipe: (row ? row.allow_disk_wipe === 1 : false) && !expired && configured === 'full',
    allow_disk_wipe_supported: true,
    expires_at: expires,
    revision,
    state: expired ? 'expired' : 'applied',
    applied_state: expired ? 'expired' : 'applied',
    supported_levels: ['full', 'standard', 'read_only', 'disabled'],
    full_supported: true,
  };
}

export function isElevationCommand(operation, args) {
  if (operation !== 'start_process' && operation !== 'interact_with_process') return false;
  const text = String(args?.command ?? args?.input ?? '');
  return ELEVATION_RE.test(text);
}

export function isDiskWipeCommand(operation, args) {
  if (operation !== 'start_process' && operation !== 'interact_with_process') return false;
  const text = String(args?.command ?? args?.input ?? '');
  return DISK_WIPE_RE.test(text);
}

export function permitsDeviceTool(access, operation) {
  if (!access || access.state === 'expired' || access.level === 'disabled') return false;
  if (access.level === 'read_only') return READ_ONLY_TOOLS.has(operation);
  return access.level === 'standard' || access.level === 'full';
}

export function createDeviceAccessStore(db, { knownDevice, now = Date.now } = {}) {
  if (typeof knownDevice !== 'function') throw new TypeError('knownDevice is required');
  db.exec(`CREATE TABLE IF NOT EXISTS device_access_levels_v1 (
    device_id TEXT PRIMARY KEY,
    level TEXT NOT NULL,
    require_approval INTEGER NOT NULL DEFAULT 1,
    allow_disk_wipe INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER,
    revision TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`);
  const cols = db.prepare('PRAGMA table_info(device_access_levels_v1)').all().map(c => c.name);
  if (!cols.includes('require_approval')) {
    db.exec('ALTER TABLE device_access_levels_v1 ADD COLUMN require_approval INTEGER NOT NULL DEFAULT 1');
  }
  if (!cols.includes('allow_disk_wipe')) {
    db.exec('ALTER TABLE device_access_levels_v1 ADD COLUMN allow_disk_wipe INTEGER NOT NULL DEFAULT 0');
  }

  function get(id) {
    validateDeviceId(id, knownDevice);
    return present(currentRow(db, id), now());
  }

  function update(id, body) {
    validateDeviceId(id, knownDevice);
    if (!(exact(body, ['level', 'require_approval', 'expires_at', 'expected_revision']) || exact(body, ['level', 'require_approval', 'allow_disk_wipe', 'expires_at', 'expected_revision']))) fail('INVALID_ACCESS_REQUEST');
    if (!(typeof body.require_approval === 'boolean' || body.require_approval === null)) fail('INVALID_ACCESS_REQUEST');
    if ('allow_disk_wipe' in body && !(typeof body.allow_disk_wipe === 'boolean' || body.allow_disk_wipe === null)) fail('INVALID_ACCESS_REQUEST');
    if (!SUPPORTED.has(body.level)) fail('INVALID_ACCESS_LEVEL');
    if (!(body.expires_at === null || Number.isSafeInteger(body.expires_at) && body.expires_at >= 0)) fail('INVALID_ACCESS_EXPIRY');
    if (!(body.expected_revision === null || typeof body.expected_revision === 'string' && body.expected_revision.length <= 80)) fail('INVALID_ACCESS_REQUEST');

    db.exec('BEGIN IMMEDIATE');
    try {
      const before = present(currentRow(db, id), now());
      if (before.revision !== body.expected_revision) fail('ACCESS_REVISION_CONFLICT', 409);
      const revision = randomUUID();
      const requireApproval = body.require_approval === null ? (before.require_approval ? 1 : 0) : (body.require_approval ? 1 : 0);
      const allowDiskWipe = body.level !== 'full' ? 0 : (('allow_disk_wipe' in body && body.allow_disk_wipe !== null) ? (body.allow_disk_wipe ? 1 : 0) : (before.allow_disk_wipe ? 1 : 0));
      db.prepare(`INSERT INTO device_access_levels_v1(device_id,level,require_approval,allow_disk_wipe,expires_at,revision,updated_at)
        VALUES(?,?,?,?,?,?,?) ON CONFLICT(device_id) DO UPDATE SET
        level=excluded.level, require_approval=excluded.require_approval, allow_disk_wipe=excluded.allow_disk_wipe, expires_at=excluded.expires_at,
        revision=excluded.revision, updated_at=excluded.updated_at`)
        .run(id, body.level, requireApproval, allowDiskWipe, body.expires_at, revision, now());
      const result = present(currentRow(db, id), now());
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function permits(id, operation) {
    return permitsDeviceTool(get(id), operation);
  }

  return Object.freeze({ get, update, permits });
}
