import json
import os
from pathlib import Path
from urllib.parse import urlparse

_public_auth_url = os.environ.get("PUBLIC_AUTH_URL", "https://auth.example.com").rstrip("/")
_public_host = urlparse(_public_auth_url).hostname
if _public_host and "FASTMCP_HTTP_ALLOWED_HOSTS" not in os.environ:
    os.environ["FASTMCP_HTTP_ALLOWED_HOSTS"] = json.dumps(
        [_public_host, f"{_public_host}:*", "127.0.0.1:*", "localhost:*"]
    )

from cryptography.fernet import Fernet
from fastmcp import Client, FastMCP
from fastmcp.client.transports import StreamableHttpTransport
from fastmcp.server.auth import AuthContext
from trusted_context import CanonicalGoogleProvider, forward_authorized, response_payload
from fastmcp.server.dependencies import get_access_token
from fastmcp.server.middleware import AuthMiddleware
from key_value.aio.stores.redis import RedisStore
from key_value.aio.wrappers.encryption import FernetEncryptionWrapper

allowed_email = os.environ["ALLOWED_GOOGLE_EMAIL"].strip().casefold()
allowed_tools = {"devices_list", "get_file_info", "list_directory", "tools_list", "tool_call", "device_select", "pairing_approve"}

def authorize(ctx: AuthContext) -> bool:
    if ctx.token is None or ctx.component is None:
        return False
    claims = ctx.token.claims or {}
    return (
        str(claims.get("email", "")).strip().casefold() == allowed_email
        and str(claims.get("email_verified", "")).lower() == "true"
        and ctx.component.name in allowed_tools
    )

auth = CanonicalGoogleProvider(
    client_id=os.environ["GOOGLE_CLIENT_ID"],
    client_secret=os.environ["GOOGLE_CLIENT_SECRET"],
    base_url=os.environ.get("PUBLIC_AUTH_URL", "https://auth.example.com").rstrip("/"),
    redirect_path="/auth/callback",
    required_scopes=["openid", "https://www.googleapis.com/auth/userinfo.email"],
    jwt_signing_key=os.environ["JWT_SIGNING_KEY"],
    client_storage=FernetEncryptionWrapper(
        key_value=RedisStore(
            host=os.environ.get("REDIS_HOST", "127.0.0.1"),
            port=int(os.environ.get("REDIS_PORT", "6379")),
        ),
        fernet=Fernet(os.environ["STORAGE_ENCRYPTION_KEY"]),
    ),
)
_assets_dir = Path(__file__).resolve().parent / "assets"
_mcp_icons = []
try:
    from mcp.types import Icon
    _mcp_icons = [
        Icon(src=f"{_public_auth_url}/icon.png", mimeType="image/png", sizes=["256x256"]),
        Icon(src=f"{_public_auth_url}/favicon.svg", mimeType="image/svg+xml", sizes=["any"]),
    ]
except Exception:
    _mcp_icons = []

try:
    mcp = FastMCP(name="MCP Device Controller", auth=auth, icons=_mcp_icons or None, middleware=[AuthMiddleware(auth=authorize)])
except TypeError:
    mcp = FastMCP(name="MCP Device Controller", auth=auth, middleware=[AuthMiddleware(auth=authorize)])

try:
    from starlette.responses import FileResponse

    @mcp.custom_route("/icon.png", methods=["GET"])
    async def serve_icon_png(request):
        return FileResponse(_assets_dir / "icon.png", media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})

    @mcp.custom_route("/apple-touch-icon.png", methods=["GET"])
    async def serve_apple_icon(request):
        return FileResponse(_assets_dir / "icon.png", media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})

    @mcp.custom_route("/favicon.ico", methods=["GET"])
    async def serve_favicon_ico(request):
        return FileResponse(_assets_dir / "favicon.ico", media_type="image/x-icon", headers={"Cache-Control": "public, max-age=86400"})

    @mcp.custom_route("/favicon.svg", methods=["GET"])
    async def serve_favicon_svg(request):
        return FileResponse(_assets_dir / "favicon.svg", media_type="image/svg+xml", headers={"Cache-Control": "public, max-age=86400"})
except Exception:
    pass

async def relay(tool, arguments):
    # Capture the authenticated external request before opening the inner client.
    # Never copy caller headers or request _meta into delegated identity.
    token = get_access_token()
    mode = os.environ.get("RMCP_DELEGATION_MODE", "strict")
    key = (os.environ.get("RELAY_CLIENT_KEY") or Path(os.environ.get("RELAY_KEY_FILE", "/run/desktopcontrol-relay-key")).read_text()).strip()
    transport = StreamableHttpTransport(
        os.environ.get("RELAY_MCP_URL", "http://mcp-device-controller:8765/mcp"), headers={"Authorization": "Bearer " + key}
    )
    async with Client(transport, timeout=15) as conn:
        response = await forward_authorized(conn, tool, arguments, token, mode)
        return response_payload(response)

@mcp.tool
async def devices_list():
    """List enrolled devices and their online status."""
    return await relay("devices_list", {})

def check_target(device_id):
    import re
    if not isinstance(device_id, str) or not re.fullmatch(r"[a-z0-9][a-z0-9._-]{1,62}", device_id):
        raise ValueError("Invalid device ID.")

@mcp.tool
async def get_file_info(path: str, device_id: str = "pi"):
    """Get metadata for an allowed file on the selected device. Pass device_id explicitly when choosing a device."""
    check_target(device_id)
    return await relay("tool_call", {"name": "get_file_info", "arguments": {"path": path}, "device_id": device_id})

@mcp.tool
async def list_directory(path: str, depth: int = 1, device_id: str = "pi"):
    """List the selected device share directory, one level deep."""
    check_target(device_id)
    return await relay("tool_call", {"name": "list_directory", "arguments": {"path": path, "depth": depth}, "device_id": device_id})


# Device agents enforce their own filesystem/OS restrictions. The strict adapter
# requires the registry to authorize canonical client/device grants before dispatch. Do not resurrect a
# POSIX-only proxy path filter: native Windows agents require native semantics.

@mcp.tool
async def tools_list(device_id: str = "pi", name: str | None = None):
    """Discover the selected device's tool schemas. Pass a supported tool name for its full input schema."""
    check_target(device_id)
    if name is None:
        import json
        raw = await relay("tools_list", {"device_id": device_id})
        try:
            parsed = json.loads(raw[0]) if isinstance(raw, list) and len(raw) == 1 else raw
            if isinstance(parsed, dict) and isinstance(parsed.get("servers"), list):
                names = {t["name"] for srv in parsed["servers"] for t in srv.get("tools", []) if isinstance(t, dict) and isinstance(t.get("name"), str)}
                return {"supported_tools": sorted(names), "device_id": device_id}
        except (ValueError, KeyError, TypeError):
            pass
        return raw
    if not isinstance(name, str) or not name or len(name) > 128:
        raise ValueError("Invalid tool name")
    return await relay("tools_list", {"device_id": device_id, "name": name})

@mcp.tool
async def device_select(device_id: str = "pi"):
    """Select the approved enrolled device. Use the explicit device ID on each call."""
    check_target(device_id)
    return await relay("device_select", {"device_id": device_id})

@mcp.tool
async def tool_call(name: str, arguments: dict, device_id: str = "pi"):
    """Execute an approved native device tool. Discover exact argument schemas with tools_list. Commands run under the restricted native systemd agent account, not Docker."""
    check_target(device_id)
    if not isinstance(name, str) or not name or len(name) > 128:
        raise ValueError("Invalid tool name")
    if not isinstance(arguments, dict):
        raise ValueError("Tool arguments must be an object")
    if "device_id" in arguments:
        raise ValueError("Pass device_id only as the outer argument")
    return await relay("tool_call", {"name": name, "arguments": arguments, "device_id": device_id})


@mcp.tool
async def pairing_approve(device_id: str, code: str):
    """Approve a browser-authorized device enrollment using its one-time code."""
    check_target(device_id)
    import re
    if not isinstance(code, str) or not re.fullmatch(r"[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}", code.strip().upper()):
        raise ValueError("Invalid pairing code.")
    return await relay("pairing_approve", {"device_id": device_id, "code": code.strip().upper()})


if __name__ == "__main__":
    mcp.run(transport="http", host=os.environ.get("OAUTH_GATEWAY_HOST", "0.0.0.0"), port=int(os.environ.get("OAUTH_GATEWAY_PORT", "18744")))
