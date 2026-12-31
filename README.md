<div align="center">

<img src="gateway/ui/icon.png" alt="MCP Device Controller" width="64" height="64" />

# MCP Device Controller

**Self-hosted multi-device MCP fleet & security control plane.**  
Connect your Linux servers, Raspberry Pis, Windows PCs, and Android Linux chroots to a single private gateway and manage them securely from any MCP-compatible AI client.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Docker Hub](https://img.shields.io/badge/Docker%20Hub-amd64%20%7C%20arm64-2496ED?logo=docker&logoColor=white)](https://hub.docker.com/r/sayanpramanik/mcp-device-controller)
[![MCP](https://img.shields.io/badge/Protocol-MCP%20%2F%20OAuth%202.1-6366F1)](#connecting-ai-clients-oauth)
[![Platforms](https://img.shields.io/badge/Platforms-Linux%20%7C%20Windows%20%7C%20Android%20Chroot-111827)](#installing-device-agents)

[Features](#features) · [Architecture](#architecture) · [Quick Start](#quick-start) · [Install Agents](#installing-device-agents) · [AI OAuth](#connecting-ai-clients-oauth) · [Configuration](#environment-variables) · [Security](#security-model) · [License](#license)

</div>

---

## Features

- **Self-Hosted Relay & Gateway:** Runs as a single Node.js service backed by SQLite—no third-party cloud relay, no subscriptions, no vendor lock-in.
- **Multi-Device Fleet Management:** Enroll and switch between Linux (`x64` / `ARM64`), Raspberry Pi, Windows (`x64` / `ARM64`), and non-systemd environments (Android Termux/Debian chroots and containers via `--no-systemd`).
- **Built-In Web Admin UI (`/admin`):** View online/offline devices, copy OS-specific install commands, manage per-device access policies, and inspect aggregated Activity & Audit logs.
- **Dual OAuth 2.1 Support:** Connect Gemini, Claude, ChatGPT, or any MCP client using either the built-in OAuth 2.1 server (PKCE + Dynamic Client Registration + Admin Token consent) or the optional Google Account OAuth Proxy (backed by Redis).
- **Policy & Approval Engine:** Enforces per-device execution policies, path boundaries, elevation guards, and signed delegation checks.
- **Bounded Rotating Audit Logs:** Every agent keeps automatic rotating local JSONL audit logs (`2 MiB` / `8,192` records, `5` archives) synced with gateway summaries.
- **Zero Inbound Ports on Devices:** Agents dial out over HTTPS/WebSockets (`wss://`), so home PCs, Raspberry Pis, and phones work cleanly behind NAT and firewalls.

---

## Architecture

```mermaid
flowchart LR
    AI["AI Clients<br/>(Gemini, Claude, ChatGPT, MCP Inspector)"]
    OG["Optional Google OAuth Proxy<br/>(oauth-gateway + Redis)"]
    GW["MCP Device Controller Gateway<br/>(Node.js + SQLite + Admin UI + OAuth 2.1)"]
    L1["Linux / Raspberry Pi<br/>(systemd agent)"]
    W1["Windows PC<br/>(PowerShell service agent)"]
    A1["Android / Chroot<br/>(--no-systemd watchdog)"]

    AI -->|"OAuth 2.1 / HTTPS"| GW
    AI -.->|"Optional Google Sign-In"| OG
    OG -.->|"Bearer + Delegation"| GW
    L1 -->|"Outbound WSS"| GW
    W1 -->|"Outbound WSS"| GW
    A1 -->|"Outbound WSS"| GW
```

---

## Quick Start

Choose the setup method that fits your workflow:

1. [Option 1: Deploy with Docker Compose (Recommended)](#option-1-deploy-with-docker-compose-recommended)
2. [Option 2: Deploy Without Docker (Bare Metal / Node.js 22+)](#option-2-deploy-without-docker-bare-metal--nodejs-22)
3. [Option 3: Let an AI Agent Set It Up (Claude, ChatGPT, Hermes, Cursor)](#option-3-let-an-ai-agent-set-it-up)

> **Prerequisite for all modes:** A domain pointing to your server with **HTTPS** (Nginx, Caddy, or Traefik). HTTPS is required by MCP OAuth and WebSockets.

---

### Option 1: Deploy with Docker Compose (Recommended)

Pre-built multi-architecture images (`linux/amd64` and `linux/arm64`) are published automatically to Docker Hub on every `main` release—no local build or Git clone required.

1. **Download `docker-compose.yml` and `.env.example`:**
   ```bash
   mkdir -p mcp-device-controller && cd mcp-device-controller
   curl -fsSLO https://raw.githubusercontent.com/sayanpramanik2012/MCP-Device-Controller/main/docker-compose.yml
   curl -fsSLO https://raw.githubusercontent.com/sayanpramanik2012/MCP-Device-Controller/main/.env.example
   cp .env.example .env
   ```
   Set your public domain in `.env`:
   ```env
   RMCP_PUBLIC_URL=https://devices.yourdomain.com
   PUBLIC_DEVICE_URL=https://devices.yourdomain.com
   PUBLIC_AUTH_ISSUER=https://devices.yourdomain.com/
   RMCP_DELEGATION_MODE=strict
   ```

2. **Start with Docker Compose** (pulls pre-built images from [`docker-compose.yml`](docker-compose.yml)):
   ```yaml
   services:
     mcp-device-controller:
       image: sayanpramanik/mcp-device-controller:latest
       container_name: mcp-device-controller
       restart: unless-stopped
       ports:
         - "127.0.0.1:18742:8765"
       env_file:
         - .env
       volumes:
         - mcp-device-controller-data:/data
   ```
   - **Core gateway + Admin UI + Built-in OAuth 2.1:**
     ```bash
     docker compose up -d
     ```
   - **With optional Google Account OAuth Proxy + Redis:**
     ```bash
     docker compose --profile google-oauth up -d
     ```
   - **Update later to the latest release:**
     ```bash
     docker compose pull && docker compose up -d
     ```

3. **Generate your Admin Token and open the Web UI:**
   ```bash
   docker exec mcp-device-controller node gateway/admin.js --db /data/remote-mcp.db admin-token
   ```
   Open `https://devices.yourdomain.com/admin` and sign in with that token.

---

### Option 2: Deploy Without Docker (Bare Metal / Node.js 22+)

1. **Install Node.js `>= 22.13`** and clone the repo:
   ```bash
   git clone https://github.com/sayanpramanik2012/MCP-Device-Controller.git /opt/mcp-device-controller
   cd /opt/mcp-device-controller
   npm install --omit=dev
   cp .env.example .env
   ```
   Edit `.env` with your public domain (`RMCP_PUBLIC_URL`, `PUBLIC_DEVICE_URL`, `PUBLIC_AUTH_ISSUER`).

2. **Create the data directory and start the gateway:**
   ```bash
   sudo mkdir -p /var/lib/mcp-device-controller
   set -a && source .env && set +a
   node gateway/server.js --host 127.0.0.1 --port 18742 --db /var/lib/mcp-device-controller/remote-mcp.db
   ```

3. **(Recommended) Run as a `systemd` service:**
   Save as `/etc/systemd/system/mcp-device-controller.service`:
   ```ini
   [Unit]
   Description=MCP Device Controller Gateway
   After=network-online.target
   Wants=network-online.target

   [Service]
   Type=simple
   WorkingDirectory=/opt/mcp-device-controller
   EnvironmentFile=/opt/mcp-device-controller/.env
   ExecStart=/usr/bin/node /opt/mcp-device-controller/gateway/server.js --host 127.0.0.1 --port 18742 --db /var/lib/mcp-device-controller/remote-mcp.db
   Restart=always
   RestartSec=3

   [Install]
   WantedBy=multi-user.target
   ```
   Enable and start it:
   ```bash
   sudo systemctl daemon-reload
   sudo systemctl enable --now mcp-device-controller
   ```

4. **Generate your Admin Token:**
   ```bash
   node /opt/mcp-device-controller/gateway/admin.js --db /var/lib/mcp-device-controller/remote-mcp.db admin-token
   ```

5. *(Optional)* To run the **Google OAuth Proxy** without Docker, install Python 3.12+ and Redis, then run `pip install -r oauth-gateway/requirements.txt` and `python3 oauth-gateway/relay_gateway.py` with the Google OAuth variables from `.env.example`.

---

### Option 3: Let an AI Agent Set It Up

If you use an AI agent with shell access (**Claude Code**, **ChatGPT / Codex**, **Hermes**, **Cursor**, **Gemini CLI**, etc.), copy and paste one of the standard prompts below.

#### Prompt A — Deploy the Server (Gateway + Admin UI + HTTPS)

```text
Set up MCP Device Controller (https://github.com/sayanpramanik2012/MCP-Device-Controller) on this server.

1. First ask me ONLY for:
   - My public domain for the gateway (e.g. devices.yourdomain.com)
   - Whether I want Docker Compose (default) or bare-metal Node.js 22+
   - Whether I want Built-in OAuth 2.1 (default) or the optional Google OAuth Proxy
2. If Docker Compose is chosen, download docker-compose.yml and .env.example from the repo and pull the pre-built multi-arch images (sayanpramanik/mcp-device-controller:latest, plus sayanpramanik/mcp-device-controller-oauth-gateway:latest if Google OAuth is selected). If bare-metal is chosen, clone the repo and follow Option 2 in README.md. Configure .env with my domain.
3. Deploy the gateway bound to 127.0.0.1:18742 (and 127.0.0.1:18744 if Google OAuth is selected).
4. Configure or show me the exact HTTPS reverse proxy block with WebSocket upgrades enabled.
5. Generate my initial Admin Token using gateway/admin.js, verify the gateway responds on /admin, and print the Admin UI URL plus the MCP OAuth URL to connect my AI client.
6. Do not commit .env or expose secrets in logs.
```

#### Prompt B — Install & Pair a Device Agent (Linux, Raspberry Pi, Windows, or Android Chroot)

```text
Install and pair the MCP Device Controller agent on this machine using my gateway at https://<YOUR-GATEWAY-DOMAIN>.

1. Detect the OS, CPU architecture, and whether systemd is running.
2. Choose the matching installer from https://<YOUR-GATEWAY-DOMAIN>/admin/install.sh (Linux/macOS/chroot) or /admin/install.ps1 (Windows):
   - Standard Linux with systemd: curl -fsSL https://<YOUR-GATEWAY-DOMAIN>/admin/install.sh | sh
   - Android / Termux Debian chroot or container without systemd: curl -fsSL https://<YOUR-GATEWAY-DOMAIN>/admin/install.sh | sh -s -- --no-systemd --device-id <friendly-name>
   - Windows (Administrator PowerShell): irm https://<YOUR-GATEWAY-DOMAIN>/admin/install.ps1 | iex
3. Run the installer, show me the pairing link/code if browser approval is required, and verify the agent service/watchdog is running and online.
```

---

### Reverse Proxy (HTTPS + WebSockets)

Point your HTTPS reverse proxy to `127.0.0.1:18742` with WebSocket upgrades enabled (example for **Nginx**):

```nginx
server {
    listen 443 ssl http2;
    server_name devices.yourdomain.com;

    location / {
        proxy_pass http://127.0.0.1:18742;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

> If using the optional **Google OAuth Proxy**, add a second HTTPS block pointing `https://auth.yourdomain.com` to `http://127.0.0.1:18744`.

---

## Installing Device Agents

Open **Install and pair on your host** in the Admin UI, or run the installer directly on any target machine:

| Platform | Command |
| :--- | :--- |
| **Linux (systemd)** — Ubuntu, Debian, Raspberry Pi, VPS | `curl -fsSL https://devices.yourdomain.com/admin/install.sh \| sh` |
| **Android / Linux Chroot (`--no-systemd`)** — Termux chroot, containers, WSL | `curl -fsSL https://devices.yourdomain.com/admin/install.sh \| sh -s -- --no-systemd --device-id my-phone` |
| **Windows (PowerShell as Admin)** — Windows 10 / 11 (`x64` & `ARM64`) | `irm https://devices.yourdomain.com/admin/install.ps1 \| iex` |

> **Prebuilt release bundles:** Official agent runtime archives (`linux-x64`, `linux-arm64`, `win32-x64`, `win32-arm64` + `.sha256`) are hosted on [GitHub Releases](https://github.com/sayanpramanik2012/MCP-Device-Controller/releases) and fetched automatically by the installer scripts when local archives aren't mounted in `/app/download/` (override anytime via `MCP_DC_BASE_URL`).

---

## Connecting AI Clients (OAuth)

Add a remote MCP server in your AI client (Gemini, Claude, ChatGPT, MCP Inspector, etc.):

- **Mode 1 — Built-In OAuth 2.1 (Single Container):**
  - MCP URL: `https://devices.yourdomain.com/mcp`
  - Supports RFC 8414 / 9728 discovery metadata, RFC 7591 dynamic client registration, PKCE (`S256`), and rotating refresh tokens.
  - Approve the browser consent prompt with your Admin Token.
- **Mode 2 — Google Account OAuth Proxy (`--profile google-oauth`):**
  - MCP URL: `https://auth.yourdomain.com/mcp`
  - Create a **Web Application** OAuth 2.0 Client in Google Cloud Console with redirect URI `https://auth.yourdomain.com/auth/callback`.
  - Set `ALLOWED_GOOGLE_EMAIL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `JWT_SIGNING_KEY`, `STORAGE_ENCRYPTION_KEY`, and `RELAY_CLIENT_KEY` in `.env`, then sign in with your Google account.

---

## Environment Variables

### Core Gateway (Required)

| Variable | Default / Example | Description |
| :--- | :--- | :--- |
| `RMCP_PUBLIC_URL` | `https://devices.example.com` | Public HTTPS origin of the gateway (used for OAuth metadata & pairing). |
| `PUBLIC_DEVICE_URL` | `https://devices.example.com` | Public HTTPS origin where device agents enroll and connect over WSS. |
| `PUBLIC_AUTH_ISSUER` | `https://auth.example.com/` | Expected OAuth issuer URL (trailing `/` recommended). |
| `RMCP_DELEGATION_MODE` | `strict` | Delegation enforcement mode (`strict` or `legacy`). |
| `MCP_DC_BASE_URL` | *(optional)* | Custom download base URL for installer scripts (e.g., GitHub Releases). |

### Optional Google OAuth Proxy (`--profile google-oauth`)

| Variable | Example | Description |
| :--- | :--- | :--- |
| `PUBLIC_AUTH_URL` | `https://auth.example.com` | Public HTTPS URL of `oauth-gateway` (no trailing `/`). |
| `ALLOWED_GOOGLE_EMAIL` | `you@example.com` | Google account email allowed to authorize AI clients. |
| `GOOGLE_CLIENT_ID` | `...apps.googleusercontent.com` | Google Cloud OAuth 2.0 Client ID. |
| `GOOGLE_CLIENT_SECRET` | `GOCSPX-...` | Google Cloud OAuth 2.0 Client Secret. |
| `JWT_SIGNING_KEY` | `openssl rand -hex 32` | Random secret for signing OAuth JWTs. |
| `STORAGE_ENCRYPTION_KEY` | `Fernet.generate_key()` | Fernet key encrypting OAuth session tokens in Redis. |
| `RELAY_CLIENT_KEY` | *(generated token)* | Bearer token used by `oauth-gateway` to authenticate to the core relay. |
| `RMCP_DELEGATING_PROXY_CLIENT_ID` | *(proxy client ID)* | Client ID bound to the delegating OAuth proxy. |

---

## Project Structure

```text
MCP-Device-Controller/
├── gateway/               # Node.js relay server, SQLite DB, OAuth 2.1, pairing & Admin UI
│   └── ui/                # Web Admin dashboard (devices, installers, policies, audit logs)
├── agent/                 # Managed device agent, policy engine & rotating local audit logger
├── download/              # Linux systemd, Android/chroot (--no-systemd) & Windows installers
├── oauth-gateway/         # Optional Python/FastMCP Google OAuth proxy + Dockerfile
├── scripts/               # Governance & main branch protection scripts
├── Dockerfile             # Portable Node 22 container image for the core gateway
├── docker-compose.yml     # Core + optional Google OAuth Compose stack
├── .env.example           # Documented environment variable template
├── CONTRIBUTING.md        # Issue -> branch -> PR workflow guide
├── SECURITY.md            # Private vulnerability reporting policy
├── LICENSE                # MIT License
└── THIRD_PARTY_NOTICES.md # Open-source dependency attributions
```

---

## Security Model

- **Outbound-only connections:** Managed devices never open inbound ports; all traffic flows over outbound HTTPS/WSS to your private gateway.
- **Least-privilege execution:** Linux agents run under a dedicated restricted non-root system user with configurable path boundaries and elevation guards.
- **Bounded rotating audit logs:** Local agent audit logs auto-rotate (`2 MiB` / `8,192` records, `5` archives) and sync with the Admin UI.
- **Private vulnerability reporting:** Never post security bugs in public issues—see [SECURITY.md](SECURITY.md).

---

## License & Attributions

Released under the **[MIT License](LICENSE)** — Copyright © 2026 Sayan Pramanik.

See **[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)** for third-party open-source license notices. MCP Device Controller is an independent, self-hosted project and is not affiliated with or endorsed by any third-party MCP vendor.