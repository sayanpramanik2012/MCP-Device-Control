# Security Policy

Because **MCP Device Controller** manages remote devices and executes commands, we take security reports seriously.

## Reporting a Vulnerability

**Please do NOT open a public GitHub Issue for security vulnerabilities.**

Instead, report vulnerabilities privately using GitHub's Private Vulnerability Reporting:
- 👉 [Open a Private Security Advisory](https://github.com/sayanpramanik2012/MCP-Device-Controller/security/advisories/new)

Please include:
- Affected component (`gateway/`, `agent/`, `oauth-gateway/`, or `download/`)
- Clear reproduction steps or proof of concept
- Potential impact and any suggested mitigation

## Scope
- Authentication & OAuth 2.1 / Google OAuth delegation bypasses
- Device policy, path boundary, or privilege escalation bypasses
- Gateway WebSocket/API injection or credential exposure

We will acknowledge valid reports promptly and coordinate a fix before public disclosure.