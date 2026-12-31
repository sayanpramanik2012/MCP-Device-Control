const PHASES = new Set([
  'Preparation',
  'UI staging',
  'Access controls',
  'Authentication setup',
  'HTTPS route',
  'DNS cutover',
  'Acceptance',
  'Cleanup',
  'Complete',
  'Blocked',
]);

const NEXT_STEPS = new Set([
  'Verify the source and live baseline',
  'Finish the responsive admin UI',
  'Enforce the access levels',
  'Build the authentication service',
  'Prepare HTTPS and the certificate',
  'Move DNS to the new service',
  'Verify Google sign-in and MCP access',
  'Remove the old authentication setup',
  'Waiting for the DNS record change',
  'Waiting for Google sign-in',
  'Review the blocked setup step',
  'Setup complete',
]);

const STEP_DEFINITIONS = Object.freeze([
  { id: 'baseline', title: 'Baseline and source checks' },
  { id: 'ui', title: 'Simple responsive UI' },
  { id: 'access_levels', title: 'Permission levels and approvals' },
  { id: 'auth_service', title: 'Authentication service' },
  { id: 'https_route', title: 'HTTPS route and certificate' },
  { id: 'dns_cutover', title: 'DNS cutover' },
  { id: 'acceptance', title: 'Google sign-in and MCP check' },
  { id: 'old_auth_cleanup', title: 'Old authentication cleanup' },
]);
const STEP_BY_ID = new Map(STEP_DEFINITIONS.map((step) => [step.id, step]));
const STATUSES = new Set(['pending', 'in_progress', 'done', 'blocked']);

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value, keys) => isRecord(value)
  && Object.keys(value).sort().join(',') === [...keys].sort().join(',');

function canonicalSteps(input) {
  if (!Array.isArray(input) || input.length > STEP_DEFINITIONS.length) {
    throw new Error('INVALID_SETUP_PROGRESS');
  }
  const seen = new Set();
  for (const step of input) {
    if (!exactKeys(step, ['id', 'status']) || !STEP_BY_ID.has(step.id) || !STATUSES.has(step.status) || seen.has(step.id)) {
      throw new Error('INVALID_SETUP_PROGRESS');
    }
    seen.add(step.id);
  }
  return STEP_DEFINITIONS.map(({ id, title }) => ({
    id,
    title,
    status: input.find((step) => step.id === id)?.status ?? 'pending',
  }));
}

export function normalizeSetupProgress(input, updatedAt = new Date()) {
  if (!exactKeys(input, ['phase', 'next_step', 'steps']) || !PHASES.has(input.phase) || !NEXT_STEPS.has(input.next_step)) {
    throw new Error('INVALID_SETUP_PROGRESS');
  }
  const stamp = updatedAt instanceof Date ? updatedAt.toISOString() : new Date(updatedAt).toISOString();
  return {
    phase: input.phase,
    next_step: input.next_step,
    updated_at: stamp,
    steps: canonicalSteps(input.steps),
  };
}

export function defaultSetupProgress(updatedAt = new Date()) {
  return normalizeSetupProgress({
    phase: 'Preparation',
    next_step: 'Verify the source and live baseline',
    steps: [],
  }, updatedAt);
}

export function readSetupProgress(db, updatedAt = new Date()) {
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get('setup_progress');
  if (!row) return defaultSetupProgress(updatedAt);
  try {
    const stored = JSON.parse(row.value);
    if (!exactKeys(stored, ['phase', 'next_step', 'updated_at', 'steps'])
      || typeof stored.updated_at !== 'string'
      || Number.isNaN(Date.parse(stored.updated_at))
      || !Array.isArray(stored.steps)) {
      throw new Error('INVALID_SETUP_PROGRESS');
    }
    const normalized = normalizeSetupProgress({
      phase: stored.phase,
      next_step: stored.next_step,
      steps: stored.steps.map((step) => ({ id: step.id, status: step.status })),
    }, new Date(stored.updated_at));
    if (normalized.updated_at !== new Date(stored.updated_at).toISOString()) throw new Error('INVALID_SETUP_PROGRESS');
    return normalized;
  } catch {
    return {
      phase: 'Blocked',
      next_step: 'Review the blocked setup step',
      updated_at: new Date(updatedAt).toISOString(),
      steps: STEP_DEFINITIONS.map(({ id, title }) => ({ id, title, status: id === 'baseline' ? 'blocked' : 'pending' })),
    };
  }
}

export function saveSetupProgress(db, input, updatedAt = new Date()) {
  const progress = normalizeSetupProgress(input, updatedAt);
  db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run('setup_progress', JSON.stringify(progress));
  return progress;
}
