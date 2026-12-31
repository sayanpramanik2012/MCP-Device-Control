# MCP Device Control

**MCP Device Control** is a self-hosted **multi-device MCP fleet & security control plane**. It lets you connect your own Linux servers, Raspberry Pis, Windows PCs, and Android Linux chroots to a single private gateway and control them securely from any MCP-compatible AI client (Gemini, Claude, ChatGPT, MCP Inspector, etc.).

Everything runs on your own infrastructure—no third-party cloud relay, no vendor lock-in.

## What's Included

| Folder | What it does |
| :--- | :--- |
| `gateway/` | Node.js relay server, SQLite database, built-in OAuth 2.1 server (`oauth.js`), device pairing, policy/approval engine, and the web **Admin UI** (`gateway/ui/`). |
| `agent/` | Managed device agent that runs on each target machine, enforces local execution policies, writes rotating local audit logs, and spawns the local stdio MCP tool worker. |
| `download/` | One-line installer scripts for Linux (`systemd`), Linux/Android chroots (`--no-systemd`), and Windows (`PowerShell`). |
| `oauth-gateway/` | Optional Python/FastMCP **Google Account OAuth proxy** (backed by Redis) if you want AI clients to sign in with Google instead of the built-in admin-token OAuth consent page. |
| `scripts/` | Helper scripts (including `apply-main-protection.sh` for GitHub `main` branch protection). |

## How It Works

1. **Gateway (`gateway/`)** runs in Docker on your server behind an HTTPS reverse proxy (Nginx, Caddy, or Traefik).
2. **Web Admin UI (`/admin`)** lets you view online devices, generate one-line install commands, manage per-device access policies, and inspect live activity/audit logs.
3. **Device Agent (`agent/`)** connects outbound over WebSocket (`wss://<your-domain>/device`)—so your home PCs, Raspberry Pis, and phones don't need any open inbound ports.
4. **AI Client OAuth (`/mcp`)** connects your AI assistant using either:
   - **Built-in OAuth 2.1 (default, 1 container):** Full RFC 8414/9728 metadata, RFC 7591 dynamic client registration, PKCE (S256), and refresh token rotation—approved with your Admin Token.
   - **Google OAuth Proxy (optional `--profile google-oauth`):** Sign in with your allowlisted Google account (`ALLOWED_GOOGLE_EMAIL`), with encrypted session storage in Redis.

---

## Quick Start (Step-by-Step)

### Prerequisites
- A server with **Docker** and **Docker Compose**
- A domain with **HTTPS** (reverse proxy like Nginx, Caddy, or Traefik) — HTTPS is required by MCP OAuth and WebSockets

### Step 1: Clone and Configure `.env`
```bash
git clone https://github.com/sayanpramanik2012/MCP-Device-Control.git
cd MCP-Device-Control
cp .env.example .env
```

Edit `.env` and set your own public domain(s):
```env
RMCP_PUBLIC_URL=https://devices.yourdomain.com
PUBLIC_DEVICE_URL=https://devices.yourdomain.com
PUBLIC_AUTH_ISSUER=https://devices.yourdomain.com/
RMCP_DELEGATION_MODE=strict
```

### Step 2: Start the Gateway

**Option A — Core Relay + Admin UI + Built-in OAuth 2.1 (Simplest):**
```bash
docker compose up -d --build
```
The gateway listens on `127.0.0.1:18742`.

**Option B — With Google Account OAuth Proxy:**
Fill in the Google OAuth section of `.env` (`PUBLIC_AUTH_URL`, `ALLOWED_GOOGLE_EMAIL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `JWT_SIGNING_KEY`, `STORAGE_ENCRYPTION_KEY`, `RELAY_CLIENT_KEY`), then run:
```bash
docker compose --profile google-oauth up -d --build
```
The Google OAuth MCP endpoint listens on `127.0.0.1:18744`.

### Step 3: Put It Behind HTTPS (Reverse Proxy)
Point your reverse proxy to the local container port(s) with WebSocket support enabled:
- `https://devices.yourdomain.com` → `http://127.0.0.1:18742` (make sure `/device` upgrades WebSockets!)
- *(Only if using Option B)* `https://auth.yourdomain.com` → `http://127.0.0.1:18744`

### Step 4: Create Your Admin Token & Open the Website
Generate your owner/admin token inside the container:
```bash
docker exec mcp-device-control node gateway/admin.js --db /data/remote-mcp.db admin-token
```
Open `https://devices.yourdomain.com/admin` in your browser and sign in with that token.

### Step 5: Install & Pair Devices
From the Admin UI (**Install and pair on your host**), copy the command for your platform—or run the installer directly:

- **Linux (systemd — servers, Raspberry Pi, Ubuntu/Debian):**
  ```bash
  curl -fsSL https://devices.yourdomain.com/admin/install.sh | sh
  ```
- **Linux / Android chroot (no systemd — Termux/Debian chroot, containers):**
  ```bash
  curl -fsSL https://devices.yourdomain.com/admin/install.sh | sh -s -- --no-systemd --device-id my-phone
  ```
- **Windows (PowerShell as Administrator):**
  ```powershell
  irm https://devices.yourdomain.com/admin/install.ps1 | iex
  ```

> **Note on release bundles:** Prebuilt agent runtime archives (`.tar.gz` / `.zip` + `.sha256`) are not committed to Git history. Publish them via **GitHub Releases** (and set `MCP_DC_BASE_URL`) or place them into `/app/download/` on your gateway container.

### Step 6: Connect Your AI Client
In your MCP-compatible AI client, add a new remote MCP server:
- **Option A (Built-in OAuth 2.1):** `https://devices.yourdomain.com/mcp`
- **Option B (Google OAuth Proxy):** `https://auth.yourdomain.com/mcp`

Complete the OAuth sign-in flow in your browser, and your enrolled devices will immediately appear as tools.

---

## Environment Variables Reference

| Variable | Required | Description |
| :--- | :--- | :--- |
| `RMCP_PUBLIC_URL` | Yes | Public HTTPS URL of the gateway (used for OAuth metadata & pairing). |
| `PUBLIC_DEVICE_URL` | Yes | Public HTTPS URL where device agents enroll and connect. |
| `PUBLIC_AUTH_ISSUER` | Yes | Expected OAuth issuer URL (with trailing `/`). |
| `RMCP_DELEGATION_MODE` | No | `strict` (default) or `legacy`. |
| `MCP_DC_BASE_URL` | No | Override download base URL for installer scripts (e.g., GitHub Releases URL). |
| `PUBLIC_AUTH_URL` | Google OAuth only | Public HTTPS URL of `oauth-gateway` (no trailing `/`). |
| `ALLOWED_GOOGLE_EMAIL` | Google OAuth only | Google account email allowed to authorize AI clients. |
| `GOOGLE_CLIENT_ID` | Google OAuth only | Google Cloud OAuth 2.0 Web Client ID. |
| `GOOGLE_CLIENT_SECRET` | Google OAuth only | Google Cloud OAuth 2.0 Web Client Secret. |
| `JWT_SIGNING_KEY` | Google OAuth only | Random 32-byte hex secret for signing OAuth JWTs. |
| `STORAGE_ENCRYPTION_KEY` | Google OAuth only | Fernet key for encrypting OAuth tokens in Redis. |
| `RELAY_CLIENT_KEY` | Google OAuth only | Bearer token used by `oauth-gateway` to call the core relay. |
| `RMCP_DELEGATING_PROXY_CLIENT_ID` | Google OAuth only | Client ID bound to the delegating OAuth proxy. |

## Security Model
- **Outbound-only device connections:** Agents dial out over HTTPS/WSS—no inbound firewall ports required on client machines.
- **Dedicated restricted service account:** On Linux, the agent runs under a dedicated non-root system user with bounded local policies.
- **Bounded rotating local audit logs:** Every tool call is logged locally with automatic rotation (2 MiB / 8,192 records, 5 archives) plus aggregated gateway auditing.
- **Private credentials never committed:** All secrets live in `.env` or container mounts, verified by CI on every pull request.

## License
Licensed under the [MIT License](LICENSE). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party open-source attributions.
