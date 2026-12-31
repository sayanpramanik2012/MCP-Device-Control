// Metadata-only classification. Never copy exception text, paths, content or
// arbitrary agent-supplied codes to audit storage. Integrator owns server wiring.
const CODES = new Set([
  'POLICY_DENIED', 'APPROVAL_REQUIRED', 'APPROVAL_DENIED', 'APPROVAL_EXPIRED',
  'APPROVAL_CONSUMED', 'APPROVAL_REVOKED', 'APPROVAL_MISMATCH',
  'ACCESS_DENIED', 'GRANT_REVOKED', 'GRANT_REVISION_MISMATCH',
  'ADMIN_REQUIRED', 'INVALID_ARGUMENT', 'UNKNOWN_DEVICE', 'DEVICE_OFFLINE',
  'NO_DEVICE_SELECTED', 'UNKNOWN_TOOL', 'TIMEOUT', 'AGENT_ERROR', 'TOOL_ERROR',
  'PAIRING_NOT_FOUND', 'UNSUPPORTED_METHOD', 'INTERNAL_ERROR',
]);

export function classifyAudit({ result, error } = {}) {
  if (!error && result?.isError !== true) return { status: 'success', error_code: null, error_detail: null };
  const code = error?.code ?? result?.structuredContent?.error?.code;
  return {
    status: 'error',
    error_code: CODES.has(code) ? code : (error ? 'INTERNAL_ERROR' : 'TOOL_ERROR'),
    error_detail: null,
  };
}
