import os
"""Verified identity adapter for FastMCP 4.1.6's Google token swap.

Never recover downstream identity from get_access_token().client_id: the stock
Google provider puts the upstream user subject there. No request headers or tool
arguments participate in this adapter.
"""
from fastmcp.server.auth.providers.google import GoogleProvider
from joserfc.errors import JoseError
from fastmcp.tools import ToolResult

IDENTITY_CLAIM = 'desktopcontrol_identity'
META_KEY = 'desktopcontrol/delegation'


def _text(value, limit=2048):
    return isinstance(value, str) and 0 < len(value) <= limit and not any(ord(c) < 32 or ord(c) == 127 for c in value)


class CanonicalGoogleProvider(GoogleProvider):
    async def load_access_token(self, token):
        validated = await super().load_access_token(token)
        if validated is None:
            return None
        try:
            # The library verifies algorithm, signature, issuer, audience and
            # expiry. Super has already checked JTI/upstream token validation.
            payload = self.jwt_issuer.verify_token(token)
            client_id = payload.get('client_id')
            subject = (validated.claims or {}).get('sub')
            if not _text(client_id) or not _text(subject, 255):
                return None
            identity = {
                'version': 1,
                'issuer': 'https://accounts.google.com',
                'subject': subject,
                'client_issuer': payload['iss'],
                'client_id': client_id,
            }
            return validated.model_copy(deep=True, update={
                'claims': {**(validated.claims or {}), IDENTITY_CLAIM: identity},
            })
        except (JoseError, ValueError, KeyError, TypeError):
            return None


def canonical_identity(token):
    identity = (token.claims or {}).get(IDENTITY_CLAIM) if token is not None else None
    keys = {'version', 'issuer', 'subject', 'client_issuer', 'client_id'}
    if not isinstance(identity, dict) or set(identity) != keys or identity.get('version') != 1:
        raise PermissionError('Verified external client identity required')
    if identity['issuer'] != 'https://accounts.google.com' or identity['client_issuer'] != (os.environ.get('PUBLIC_AUTH_URL', 'https://auth.example.com').rstrip('/') + '/'):
        raise PermissionError('Untrusted identity issuer')
    if not _text(identity['subject'], 255) or not _text(identity['client_id']):
        raise PermissionError('Invalid verified identity')
    return dict(identity)


async def forward_authorized(conn, tool, arguments, token, mode='strict'):
    """Forward with registry-owned purpose. Receiver MUST enforce proxy scope.

    No request metadata/headers are copied. All delegation values come from the
    provider verification result or the authenticated registry response.
    """
    ordinary = {'devices_list', 'get_file_info', 'list_directory', 'tools_list', 'tool_call', 'device_select'}
    if tool not in ordinary | {'pairing_approve'}:
        raise PermissionError('Gateway method is not allowed')
    if mode == 'legacy':
        if tool == 'pairing_approve':
            raise PermissionError('Enrollment requires trusted delegation')
        return await conn.call_tool(tool, arguments, raise_on_error=False)
    if mode != 'strict':
        raise PermissionError('Invalid delegation mode')
    identity = canonical_identity(token)
    resolved = await conn.call_tool('delegation_resolve', {}, meta={META_KEY: identity}, raise_on_error=False)
    grant = resolved.structured_content
    if resolved.is_error or not isinstance(grant, dict) or not _text(grant.get('grant_revision'), 128):
        raise PermissionError('Delegation registry denied the client')
    purpose = grant.get('purpose')
    delegated = {**identity, 'purpose': purpose, 'grant_revision': grant['grant_revision']}
    if purpose == 'enrollment':
        if tool != 'pairing_approve' or not _text(grant.get('device_id'), 63) or not _text(grant.get('pairing_code'), 9):
            raise PermissionError('Enrollment-only credential')
        if arguments.get('device_id') != grant['device_id'] or arguments.get('code') != grant['pairing_code']:
            raise PermissionError('Enrollment does not match the bound request')
        delegated['device_id'] = grant['device_id']
    elif purpose != 'tools' or tool not in ordinary:
        raise PermissionError('Purpose does not permit the requested method')
    return await conn.call_tool(tool, arguments, meta={META_KEY: delegated}, raise_on_error=False)


def response_payload(response):
    """Preserve protocol errors/approval data while keeping old success shapes."""
    if response.is_error:
        return ToolResult(content=response.content, structured_content=response.structured_content, is_error=True)
    if response.structured_content is not None:
        return response.structured_content
    return [block.text for block in response.content if block.type == 'text']
