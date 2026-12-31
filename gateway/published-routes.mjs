// Published download routes served by the gateway.
// Prebuilt release archives (.tar.gz / .zip) and their .sha256 files should be placed in /app/download
// or hosted via GitHub Releases (override with MCP_DC_BASE_URL).
export const publishedRoutes = {
  "/install.sh": {
    "file": "install-completion2.sh",
    "type": "text/plain; charset=utf-8",
    "sha256": "dynamic",
    "immutable": false
  },
  "/admin/install.sh": {
    "file": "install-completion2.sh",
    "type": "text/plain; charset=utf-8",
    "sha256": "dynamic",
    "immutable": false
  },
  "/install.ps1": {
    "file": "install-windows.ps1",
    "type": "text/plain; charset=utf-8",
    "sha256": "dynamic",
    "immutable": false
  },
  "/admin/install.ps1": {
    "file": "install-windows.ps1",
    "type": "text/plain; charset=utf-8",
    "sha256": "dynamic",
    "immutable": false
  },
  "/admin/releases/0.2.0-completion.2/install.sh": {
    "file": "install-completion2.sh",
    "type": "text/plain; charset=utf-8",
    "sha256": "dynamic",
    "immutable": false
  },
  "/admin/releases/0.2.0-completion.2/install.ps1": {
    "file": "install-windows.ps1",
    "type": "text/plain; charset=utf-8",
    "sha256": "dynamic",
    "immutable": false
  },
  "/admin/releases/0.2.0-completion.2/desktopcontrol-0.2.0-completion.2-linux-arm64.tar.gz": {
    "file": "desktopcontrol-0.2.0-completion.2-linux-arm64.tar.gz",
    "type": "application/gzip",
    "sha256": "release-artifact",
    "immutable": true
  },
  "/admin/releases/0.2.0-completion.2/desktopcontrol-0.2.0-completion.2-linux-arm64.tar.gz.sha256": {
    "file": "desktopcontrol-0.2.0-completion.2-linux-arm64.tar.gz.sha256",
    "type": "text/plain; charset=utf-8",
    "sha256": "release-artifact",
    "immutable": true
  },
  "/admin/releases/0.2.0-completion.2/desktopcontrol-0.2.0-completion.2-linux-x64.tar.gz": {
    "file": "desktopcontrol-0.2.0-completion.2-linux-x64.tar.gz",
    "type": "application/gzip",
    "sha256": "release-artifact",
    "immutable": true
  },
  "/admin/releases/0.2.0-completion.2/desktopcontrol-0.2.0-completion.2-linux-x64.tar.gz.sha256": {
    "file": "desktopcontrol-0.2.0-completion.2-linux-x64.tar.gz.sha256",
    "type": "text/plain; charset=utf-8",
    "sha256": "release-artifact",
    "immutable": true
  },
  "/admin/releases/0.2.0-completion.2/desktopcontrol-0.2.0-completion.2-win32-x64.zip": {
    "file": "desktopcontrol-0.2.0-completion.2-win32-x64.zip",
    "type": "application/zip",
    "sha256": "release-artifact",
    "immutable": true
  },
  "/admin/releases/0.2.0-completion.2/desktopcontrol-0.2.0-completion.2-win32-x64.zip.sha256": {
    "file": "desktopcontrol-0.2.0-completion.2-win32-x64.zip.sha256",
    "type": "text/plain; charset=utf-8",
    "sha256": "release-artifact",
    "immutable": true
  },
  "/admin/releases/0.2.0-completion.2/desktopcontrol-0.2.0-completion.2-win32-arm64.zip": {
    "file": "desktopcontrol-0.2.0-completion.2-win32-arm64.zip",
    "type": "application/zip",
    "sha256": "release-artifact",
    "immutable": true
  },
  "/admin/releases/0.2.0-completion.2/desktopcontrol-0.2.0-completion.2-win32-arm64.zip.sha256": {
    "file": "desktopcontrol-0.2.0-completion.2-win32-arm64.zip.sha256",
    "type": "text/plain; charset=utf-8",
    "sha256": "release-artifact",
    "immutable": true
  }
};
