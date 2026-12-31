<div align="center">

# MCP Device Control

**Self-hosted multi-device MCP fleet & security control plane.**  
Connect your Linux servers, Raspberry Pis, Windows PCs, and Android Linux chroots to a single private gateway and manage them securely from any MCP-compatible AI client.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Docker](https://img.shields.io/badge/Docker-Compose%20Ready-2496ED?logo=docker&logoColor=white)](docker-compose.yml)
[![MCP](https://img.shields.io/badge/Protocol-MCP%20%2F%20OAuth%202.1-6366F1)](#connecting-ai-clients-oauth)
[![Platforms](https://img.shields.io/badge/Platforms-Linux%20%7C%20Windows%20%7C%20Android%20Chroot-111827)](#installing-device-agents)

[Features](#-features) · [Architecture](#-architecture) · [Docker Compose](#-quick-start-docker-compose) · [Install Agents](#-installing-device-agents) · [AI OAuth](#-connecting-ai-clients-oauth) · [Configuration](#-environment-variables) · [Security](#-security-model) · [License](#-license)

</div>

---

## ✨ Features

- 🌐 **100% Self-Hosted Relay & Gateway** — Runs as a single Node.js container backed by SQLite. No third-party cloud relay, no subscriptions, no vendor lock-in.
- 🖥️ **Multi-Device Fleet Management** — Enroll and switch between Linux (`x64` / `ARM64`), Raspberry Pi, Windows (`x64` / `ARM64`), and non-systemd Linux environments (such as Android Termux/Debian chroots and containers via `--no-systemd`).
- 🎛️ **Built-In Web Admin UI (`/admin`)** — Monitor online/offline devices, copy one-line OS-specific install commands, manage per-device access levels, and browse aggregated Activity & Audit dashboards.
- 🔐 **Dual OAuth 2.1 Support** — Connect Gemini, Claude, ChatGPT, or any MCP client using either the **built-in OAuth 2.1 server** (PKCE + Dynamic Client Registration + Admin Token consent) or the optional **Google Account OAuth Proxy** (backed by Redis).
- 🛡️ **Policy & Approval Engine** — Enforces per-device execution policies, path boundaries, elevation guards, and signed delegation checks.
- 📜 **Bounded Rotating Audit Logs** — Every agent maintains automatic rotating local JSONL audit logs (`2 MiB` / `8,192` records, `5` archives) synced with gateway audit summaries.
- 🔌 **Zero Inbound Ports on Devices** — Agents dial out over HTTPS/WebSockets (`wss://`), so home PCs, Pis, and phones work cleanly behind NAT and firewalls.

---

## 🧭 Architecture

```mermaid
flowchart LR
    AI["AI Clients<br/>(Gemini, Claude, ChatGPT, MCP Inspector)"]
    OG["Optional Google OAuth Proxy<br/>(oauth-gateway + Redis)"]
    GW["MCP Device Control Gateway<br/>(Node.js + SQLite + Admin UI + OAuth 2.1)"]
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

## 🚀 Quick Start (Docker Compose)

### Prerequisites
- **Docker** and **Docker Compose** on a Linux host/VPS
- A **domain name with HTTPS** (reverse proxy such as Nginx, Caddy, or Traefik — HTTPS is required by MCP OAuth and WebSockets)

### 1. Clone the Repository & Create `.env`

```bash
git clone https://github.com/sayanpramanik2012/MCP-Device-Control.git
cd MCP-Device-Control
cp .env.example .env
```

Edit `.env` with your own public domain:

```env
RMCP_PUBLIC_URL=https://devices.yourdomain.com
PUBLIC_DEVICE_URL=https://devices.yourdomain.com
PUBLIC_AUTH_ISSUER=https://devices.yourdomain.com/
RMCP_DELEGATION_MODE=strict
```

### 2. Run with Docker Compose

The included [`docker-compose.yml`](docker-compose.yml) supports two deployment modes:

```yaml
services:
  mcp-device-control:
    build: .
    container_name: mcp-device-control
    restart: unless-stopped
    ports:
      - "127.0.0.1:18742:8765"
    env_file:
      - .env
    volumes:
      - mcp-device-control-data:/data

  # Optional: Google Account OAuth proxy (--profile google-oauth)
  oauth-gateway:
    build: ./oauth-gateway
    container_name: mcp-device-control-oauth-gateway
    profiles: ["google-oauth"]
    restart: unless-stopped
    depends_on:
      - mcp-device-control
      - oauth-store
    ports:
      - "127.0.0.1:18744:18744"
    env_file:
      - .env
    environment:
      RELAY_MCP_URL: http://mcp-device-control:8765/mcp
      REDIS_HOST: oauth-store
      REDIS_PORT: "6379"

  oauth-store:
    image: redis:7-alpine
    container_name: mcp-device-control-oauth-store
    profiles: ["google-oauth"]
    restart: unless-stopped
    command: ["redis-server", "--appendonly", "yes"]
    volumes:
      - mcp-device-control-redis:/data

volumes:
  mcp-device-control-data:
  mcp-device-control-redis:
```

- **Option A — Core Relay + Admin UI + Built-in OAuth 2.1 (Recommended for most setups):**
  ```bash
  docker compose up -d --build
  ```
- **Option B — Core Relay + Google Account OAuth Proxy + Redis:**
  ```bash
  docker compose --profile google-oauth up -d --build
  ```

### 3. Configure Your HTTPS Reverse Proxy

Proxy your domain to `127.0.0.1:18742` with WebSocket upgrades enabled (example for **Nginx**):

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

> If using **Option B (Google OAuth)**, add a second HTTPS proxy block pointing `https://auth.yourdomain.com` → `http://127.0.0.1:18744`.

### 4. Generate Your Admin Token & Open the Web UI

```bash
docker exec mcp-device-control node gateway/admin.js --db /data/remote-mcp.db admin-token
```

Visit **`https://devices.yourdomain.com/admin`** and sign in with the generated token.

---

## 💻 Installing Device Agents

Open **Install and pair on your host** in the Admin UI, or run the installer directly on any target machine:

| Platform | Command |
| :--- | :--- |
| 🐧 **Linux (systemd)**<br/>Ubuntu, Debian, Raspberry Pi, Oracle Cloud | `curl -fsSL https://devices.yourdomain.com/admin/install.sh \| sh` |
| 📱 **Android / Linux Chroot (`--no-systemd`)**<br/>Termux Debian chroot, containers, WSL | `curl -fsSL https://devices.yourdomain.com/admin/install.sh \| sh -s -- --no-systemd --device-id my-phone` |
| 🪟 **Windows (PowerShell as Admin)**<br/>Windows 10 / 11 (`x64` & `ARM64`) | `irm https://devices.yourdomain.com/admin/install.ps1 \| iex` |

> **Prebuilt release bundles:** Binary agent runtime archives (`.tar.gz` / `.zip` + `.sha256`) are intentionally kept out of Git history. Host them via **GitHub Releases** (and set `MCP_DC_BASE_URL`) or mount them into `/app/download/` on the gateway container.

---

## 🤖 Connecting AI Clients (OAuth)

Add a remote MCP server in your AI client (Gemini, Claude, ChatGPT, MCP Inspector, etc.):

### Mode 1: Built-In OAuth 2.1 (Single Container)
- **MCP Server URL:** `https://devices.yourdomain.com/mcp`
- Supports RFC 8414 / 9728 discovery metadata, RFC 7591 dynamic client registration, PKCE (`S256`), and rotating refresh tokens.
- When prompted in the browser, approve the connection using your Admin Token.

### Mode 2: Google Account OAuth Proxy (`--profile google-oauth`)
- **MCP Server URL:** `https://auth.yourdomain.com/mcp`
- Create a **Web Application** OAuth 2.0 Client in Google Cloud Console with redirect URI:
  `https://auth.yourdomain.com/auth/callback`
- Set `ALLOWED_GOOGLE_EMAIL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `JWT_SIGNING_KEY`, `STORAGE_ENCRYPTION_KEY`, and `RELAY_CLIENT_KEY` in `.env`.
- Sign in with your allowlisted Google account when prompted by your AI client.

---

## ⚙️ Environment Variables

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

## 📁 Project Structure

```text
MCP-Device-Control/
├── gateway/               # Node.js relay server, SQLite DB, OAuth 2.1, pairing & Admin UI
│   └── ui/                # Web Admin dashboard (devices, installers, policies, audit logs)
├── agent/                 # Managed device agent, policy engine & rotating local audit logger
├── download/              # Linux systemd, Android/chroot (--no-systemd) & Windows installers
├── oauth-gateway/         # Optional Python/FastMCP Google OAuth proxy + Dockerfile
├── scripts/               # Governance & CI helper templates
├── Dockerfile             # Portable Node 22 container image for the core gateway
├── docker-compose.yml     # Core + optional Google OAuth Compose stack
├── .env.example           # Documented environment variable template
├── LICENSE                # MIT License
└── THIRD_PARTY_NOTICES.md # Open-source dependency attributions
```

---

## 🛡️ Security Model

- **Outbound-only connections:** Managed devices never listen on public ports; all traffic flows over outbound HTTPS/WSS to your private gateway.
- **Least-privilege execution:** Linux agents run under a dedicated restricted non-root system user with configurable path boundaries and elevation guards.
- **Tamper-evident & bounded logging:** Local agent audit logs auto-rotate (`2 MiB` / `8,192` records, `5` archives) and surface in the Admin UI.
- **Clean secret hygiene:** All credentials stay in `.env` or runtime mounts—never committed to Git.

---

## 📄 License & Attributions

Released under the **[MIT License](LICENSE)** — Copyright © 2026 Sayan Pramanik.

See **[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)** for third-party open-source license notices. MCP Device Control is an independent, self-hosted project and is not affiliated with or endorsed by any third-party MCP vendor.