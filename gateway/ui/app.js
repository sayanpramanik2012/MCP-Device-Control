'use strict';
// All remote data is inserted as text nodes. Never use innerHTML for device/client data.
const $ = (selector, root = document) => root.querySelector(selector);
const THEME_KEY = 'dc_admin_theme';
const SVG_NS = 'http://www.w3.org/2000/svg';

let csrf = null;
let tab = 'overview';
let unifiedView = 'by_ai';
let expandedPermsKey = null;
let showSetupConnections = false;
let pollTimer = null;
let countdownTimer = null;
let detail = null;
let pairingOpen = false;
let reviewingApproval = null;
let renamingDevice = null;
let renamingClient = null;
let accessFormDirty = false;
let guidePlatform = 'chatgpt';
let guideOpen = null;
let installOs = 'linux-arm64';
let drawId = 0;

let activityFilters = { client: '', device: '', tool: '', status: '' };
let activityPage = 1;
let activityPageSize = 10;
let activityRetentionDays = 7;
let activityCache = [];
let clientsCache = [];

const LEVELS = {
  full: {
    label: 'Full Access',
    tag: 'sudo',
    help: 'Complete system control, including sudo, Docker, installations, files and services.',
  },
  standard: {
    label: 'Standard Access',
    tag: 'non-root',
    help: 'Use files, apps and commands available to the MCP Device Controller account. No administrator access.',
  },
  read_only: {
    label: 'Read Only',
    tag: '14 tools',
    help: 'Inspect files and system health. Changes are blocked.',
  },
  disabled: {
    label: 'Disabled',
    tag: 'blocked',
    help: 'No AI app can use this device.',
  },
};

const ICON_PATHS = {
  add: 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z',
  block: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zM4 12c0-4.42 3.58-8 8-8 1.85 0 3.55.63 4.9 1.69L5.69 16.9A7.902 7.902 0 0 1 4 12zm8 8c-1.85 0-3.55-.63-4.9-1.69L18.31 7.1A7.902 7.902 0 0 1 20 12c0 4.42-3.58 8-8 8z',
  trash: 'M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z',
  back: 'M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z',
  chevLeft: 'M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z',
  chevRight: 'M10 6 8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z',
  chevDown: 'M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6z',
  chevUp: 'M7.41 15.41 12 10.83l4.59 4.58L18 14l-6-6-6 6z',
  info: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z',
  checkCircle: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z',
  warnTriangle: 'M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z',
  errorCircle: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z',
  warn: 'M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z',
  check: 'M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z',
  terminal: 'M20 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16c1.1 0 2-.9 2-2V6a2 2 0 0 0-2-2zm0 14H4V8h16v10zm-2-1h-6v-2h6v2zM7.5 17l-1.41-1.41L8.67 13l-2.59-2.59L7.5 9l4 4-4 4z',
  devices: 'M20 18c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2H4c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2H0v2h24v-2h-4zM4 6h16v10H4V6z',
  barChart: 'M4 9h4v11H4zm12 4h4v7h-4zm-6-9h4v16h-4z',
  hub: 'M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11c.54.5 1.25.81 2.04.81 1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3c0 .24.04.47.09.7L8.04 9.81C7.5 9.31 6.79 9 6 9c-1.66 0-3 1.34-3 3s1.34 3 3 3c.79 0 1.5-.31 2.04-.81l7.12 4.16c-.05.21-.08.43-.08.65 0 1.61 1.31 2.92 2.92 2.92s2.92-1.31 2.92-2.92-1.31-2.92-2.92-2.92z',
  edit: 'M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z',
  copy: 'M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z',
  tune: 'M3 17v2h6v-2H3zM3 5v2h10V5H3zm10 16v-2h8v-2h-8v-2h-2v6h2zM7 9v2H3v2h4v2h2V9H7zm14 4v-2H11v2h10zm-6-4h2V7h4V5h-4V3h-2v6z',
  grid: 'M3 3h8v8H3V3zm10 0h8v8h-8V3zM3 13h8v8H3v-8zm10 0h8v8h-8v-8z',
};

const PLATFORM_PATHS = {
  gemini: { fill: true, d: 'M12 1.5C12 7.299 16.701 12 22.5 12 16.701 12 12 16.701 12 22.5 12 16.701 7.299 12 1.5 12 7.299 12 12 7.299 12 1.5z' },
  chatgpt: { fill: true, d: 'M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073zM13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.795.795 0 0 0 .392-.681v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494zM3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646zM2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.676l5.815 3.355-2.02 1.168a.076.766 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.855l-5.833-3.387L15.119 7.2a.076.776 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667zm2.01-3.023l-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135l-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.795.795 0 0 0-.393.681zm1.097-2.365l2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.607-1.5z' },
  claude: { fill: true, d: 'M12 2.2c.55 0 1 .45 1 1v5.1l3.6-3.6a1 1 0 1 1 1.42 1.42L14.4 9.72l4.9-1.31a1 1 0 1 1 .52 1.93L14.9 11.66h5.9a1 1 0 1 1 0 2h-5.9l4.92 1.32a1 1 0 1 1-.52 1.93l-4.9-1.31 3.62 3.6a1 1 0 1 1-1.42 1.42L13 17.02v4.78a1 1 0 1 1-2 0v-4.78l-3.6 3.6a1 1 0 1 1-1.42-1.42l3.62-3.6-4.9 1.31a1 1 0 1 1-.52-1.93l4.92-1.32H3.2a1 1 0 1 1 0-2h5.9L4.18 10.34a1 1 0 1 1 .52-1.93l4.9 1.31L5.98 6.12A1 1 0 1 1 7.4 4.7L11 8.3V3.2c0-.55.45-1 1-1z' },
  cursor: { fill: true, d: 'M12 2L3.5 6.9v10.2L12 22l8.5-4.9V6.9L12 2zm6.4 6.1L12 19.3V12l6.4-3.9zM12 4.3l6.1 3.5L12 11.4 5.9 7.8 12 4.3z' },
  perplexity: { fill: false, d: 'M12 3v18M5.5 7.5L12 12l6.5-4.5M5.5 7.5v7L12 19l6.5-4.5v-7M5.5 14.5L12 10l6.5 4.5M8 4.5L12 8l4-3.5' },
  copilot: { fill: true, d: 'M12 4C7.58 4 4 6.69 4 10v2.5C2.9 12.8 2 13.8 2 15v2c0 1.1.9 2 2 2h2.2c.6 1.2 1.8 2 3.3 2h5c1.5 0 2.7-.8 3.3-2H20c1.1 0 2-.9 2-2v-2c0-1.2-.9-2.2-2-2.5V10c0-3.31-3.58-6-8-6zm-3 8.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zm6 0a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z' },
};

function h(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (key === 'checked') {
      node.checked = !!value;
      if (value) node.setAttribute('checked', '');
    } else if (key === 'class') {
      node.className = value;
    } else if (key.startsWith('on')) {
      node.addEventListener(key.slice(2), value);
    } else if (value !== false && value != null) {
      node.setAttribute(key, value === true ? '' : String(value));
    }
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

function setChildren(node, ...children) {
  node.replaceChildren(...children.flat().filter((c) => c != null && c !== false));
}

function svgIcon(name, sizeClass = 'ic-sm') {
  const d = ICON_PATHS[name] || ICON_PATHS.hub;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', sizeClass ? 'ic ' + sizeClass : 'ic');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', d);
  svg.appendChild(path);
  return svg;
}

function platformIcon(nameOrClient) {
  const label = typeof nameOrClient === 'string' ? nameOrClient : friendlyClient(nameOrClient);
  const rawId = typeof nameOrClient === 'object' && nameOrClient
    ? [nameOrClient.principal?.client_id, nameOrClient.principal?.client_issuer, nameOrClient.client_id, nameOrClient.client_issuer].filter(Boolean).join(' ')
    : '';
  const k = (String(label || '') + ' ' + rawId).toLowerCase();
  let spec = null;
  if (k.includes('gemini') || k.includes('google')) spec = PLATFORM_PATHS.gemini;
  else if (k.includes('chatgpt') || k.includes('openai') || k.includes('gpt')) spec = PLATFORM_PATHS.chatgpt;
  else if (k.includes('claude') || k.includes('anthropic')) spec = PLATFORM_PATHS.claude;
  else if (k.includes('cursor')) spec = PLATFORM_PATHS.cursor;
  else if (k.includes('perplexity')) spec = PLATFORM_PATHS.perplexity;
  else if (k.includes('copilot') || k.includes('vscode') || k.includes('vs code')) spec = PLATFORM_PATHS.copilot;

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  if (!spec) {
    svg.setAttribute('fill', 'currentColor');
    path.setAttribute('d', ICON_PATHS.hub);
  } else if (spec.fill) {
    svg.setAttribute('fill', 'currentColor');
    path.setAttribute('d', spec.d);
  } else {
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    path.setAttribute('d', spec.d);
  }
  svg.appendChild(path);
  return svg;
}

function setTheme(theme) {
  const resolved = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', resolved);
  try { window.localStorage?.setItem(THEME_KEY, resolved); } catch {}
  for (const btn of document.querySelectorAll('[data-theme-set]')) {
    const active = btn.getAttribute('data-theme-set') === resolved;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  }
}

function initTheme() {
  let saved = null;
  try { saved = window.localStorage?.getItem(THEME_KEY); } catch {}
  if (saved === 'light' || saved === 'dark') {
    setTheme(saved);
  } else {
    const prefersLight = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: light)').matches;
    setTheme(prefersLight ? 'light' : 'dark');
  }
}

async function api(path, options = {}) {
  const method = options.body !== undefined ? 'POST' : (options.method || 'GET');
  const response = await fetch('/admin/api' + path, {
    method,
    credentials: 'same-origin',
    headers: options.body !== undefined
      ? { 'content-type': 'application/json', 'x-csrf-token': csrf || '' }
      : {},
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 && path !== '/login') {
    showLogin();
    throw new Error('signed out');
  }
  if (!response.ok) {
    throw Object.assign(new Error(data.error || String(response.status)), { status: response.status, data });
  }
  return data;
}

function toast(message, kind = 'success') {
  const node = $('#toast');
  if (!node) return;
  const tone = kind === true ? 'error' : (kind === false || !kind ? 'success' : kind);
  const iconName = tone === 'error' ? 'errorCircle' : (tone === 'warn' ? 'warnTriangle' : 'checkCircle');
  node.className = 'toast ' + tone;
  setChildren(node, svgIcon(iconName), h('span', {}, message));
  node.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { node.hidden = true; }, tone === 'error' ? 5500 : 4200);
}

function isNamedLabel(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().toLowerCase() !== 'unlabelled client';
}

function friendlyClient(principalOrClient) {
  if (!principalOrClient) return 'AI app';
  if (typeof principalOrClient === 'object' && isNamedLabel(principalOrClient.label)) {
    return principalOrClient.label.trim();
  }
  const lookupId = typeof principalOrClient === 'string'
    ? principalOrClient
    : (principalOrClient.principal_id || principalOrClient.principal?.client_id || principalOrClient.client_id || '');
  if (lookupId && clientsCache.length) {
    const matched = clientsCache.find((c) => c.principal_id === lookupId || c.principal?.client_id === lookupId);
    if (matched && isNamedLabel(matched.label)) return matched.label.trim();
  }
  const id = typeof principalOrClient === 'string'
    ? principalOrClient
    : (principalOrClient.principal?.client_id || principalOrClient.principal?.client_issuer || principalOrClient.client_id || principalOrClient.client_issuer || '');
  let host = '';
  try { host = new URL(id, window.location.href).hostname.toLowerCase(); } catch {}
  const raw = String(id || '').toLowerCase();
  if (host.includes('chatgpt.com') || host.includes('openai.com') || raw.includes('chatgpt') || raw.includes('openai')) return 'ChatGPT';
  if (host.includes('claude.ai') || host.includes('anthropic.com') || raw.includes('claude') || raw.includes('anthropic')) return 'Claude';
  if (host.includes('gemini.google.com') || raw.includes('gemini')) return 'Gemini';
  if (host.includes('cursor.sh') || host.includes('cursor.com') || raw.includes('cursor')) return 'Cursor';
  if (host.includes('perplexity.ai') || raw.includes('perplexity')) return 'Perplexity';
  if (host.includes('github.com') || raw.includes('copilot')) return 'Copilot';
  if (host.includes('google.com')) return 'Google AI app';
  return 'AI app';
}

function ago(value) {
  if (!value) return 'not yet';
  const seconds = Math.max(0, (Date.now() - new Date(value).getTime()) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return Math.floor(seconds / 60) + ' min ago';
  if (seconds < 86400) return Math.floor(seconds / 3600) + ' hr ago';
  return Math.floor(seconds / 86400) + ' days ago';
}

function expiryMillis(value) {
  if (typeof value === 'number') return value;
  const parsed = Date.parse(value || '');
  return Number.isFinite(parsed) ? parsed : null;
}

function enabledGrant(grant) {
  return !!grant && ((grant.permissions || []).length > 0);
}

function clientHasDevice(client, deviceId) {
  if (!client || client.revoked) return false;
  return (client.grants || []).some((g) => g.device_id === deviceId && enabledGrant(g));
}

function updateGlobalChrome({ devices, clients, approvals }) {
  if (Array.isArray(devices)) {
    const online = devices.filter((d) => d.status === 'online').length;
    const label = $('#topbar-online');
    const dot = $('#topbar-dot');
    if (label) label.textContent = online + ' / ' + devices.length + ' online';
    if (dot) dot.className = 'dot' + (online > 0 ? ' on' : '');
  }
  if (Array.isArray(clients)) {
    clientsCache = clients;
    const aiOnly = clients.filter((c) => c.kind !== 'enrollment');
    const allowed = aiOnly.filter((c) => !c.revoked && (c.grants || []).some(enabledGrant)).length;
    const metaAi = $('#meta-ai');
    if (metaAi) metaAi.textContent = allowed + ' / ' + aiOnly.length;
  }
  if (Array.isArray(approvals)) {
    const pendingCount = approvals.filter((a) => a.state === 'pending' || !a.state).length;
    const badge = $('#approvals-badge');
    if (badge) {
      badge.textContent = String(pendingCount);
      badge.classList.toggle('zero', pendingCount === 0);
    }
    const mBadge = $('#mobile-approvals-badge');
    if (mBadge) {
      mBadge.textContent = String(pendingCount);
      mBadge.classList.toggle('zero', pendingCount === 0);
    }
  }
}

function confirmModal({ title = 'Confirm action', message = '', confirmText = 'Confirm', cancelText = 'Cancel', danger = false } = {}) {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement;
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKey);
      backdrop.remove();
      if (prevFocus && typeof prevFocus.focus === 'function') prevFocus.focus();
      resolve(val);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    };
    const cancelBtn = h('button', { type: 'button', class: 'btn btn-secondary btn-sm', onclick: () => finish(false) }, cancelText);
    const okBtn = h('button', { type: 'button', class: 'btn ' + (danger ? 'btn-danger' : 'btn-primary') + ' btn-sm', onclick: () => finish(true) }, confirmText);
    const dialog = h('div', { class: 'dc-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, onclick: (e) => e.stopPropagation() },
      h('h3', { class: 'dc-modal-title' }, title),
      h('p', { class: 'dc-modal-body' }, message),
      h('div', { class: 'dc-modal-actions' }, cancelBtn, okBtn));
    const backdrop = h('div', { class: 'dc-modal-backdrop', onclick: () => finish(false) }, dialog);
    document.body.appendChild(backdrop);
    document.addEventListener('keydown', onKey);
    (danger ? cancelBtn : okBtn).focus();
  });
}

async function setTab(next, focus = false) {
  if (accessFormDirty && next !== tab && !(await confirmModal({ title: 'Discard unsaved changes?', message: 'You have unsaved access level changes. Discard them and leave this view?', confirmText: 'Discard', danger: true }))) return;
  accessFormDirty = false;
  pairingOpen = false;
  reviewingApproval = null;
  renamingDevice = null;
  renamingClient = null;
  expandedPermsKey = null;
  tab = next;
  for (const button of document.querySelectorAll('[role="tab"][data-tab]')) {
    const selected = button.dataset.tab === tab;
    button.setAttribute('aria-selected', selected ? 'true' : 'false');
    button.classList.toggle('active', selected);
    button.tabIndex = selected ? 0 : -1;
  }
  for (const button of document.querySelectorAll('.mobile-tab[data-tab]')) {
    const selected = button.dataset.tab === tab;
    button.classList.toggle('active', selected);
    if (selected) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  if (focus) $('#tab-button-' + tab)?.focus();
  if (typeof window.scrollTo === 'function') window.scrollTo(0, 0);
  render();
}

function render() {
  const current = ++drawId;
  for (const name of ['overview', 'access_devices', 'approvals', 'audit']) {
    const section = $('#tab-' + name);
    if (section) section.hidden = name !== tab;
  }
  const action = {
    overview: renderOverview,
    access_devices: renderAccessAndDevices,
    approvals: renderApprovals,
    audit: renderActivity,
  }[tab];
  Promise.resolve(action?.(current)).catch((error) => {
    if (error.message !== 'signed out') toast(error.message, true);
  });
}

function showLogin(enrolled = true) {
  clearInterval(pollTimer);
  clearInterval(countdownTimer);
  csrf = null;
  accessFormDirty = false;
  $('#app').hidden = true;
  if ($('#nav-bar')) $('#nav-bar').hidden = true;
  if ($('#mobile-nav')) $('#mobile-nav').hidden = true;
  if ($('#who')) $('#who').hidden = true;
  if ($('#topbar-sep')) $('#topbar-sep').hidden = true;
  $('#logout').hidden = true;
  $('#login').hidden = false;
  $('#enroll').hidden = enrolled;
  $('#login-form').hidden = !enrolled;
  $('#code').value = '';
  if (enrolled) $('#code').focus();
}

function showApp() {
  $('#login').hidden = true;
  $('#app').hidden = false;
  if ($('#nav-bar')) $('#nav-bar').hidden = false;
  if ($('#mobile-nav')) $('#mobile-nav').hidden = false;
  if ($('#who')) $('#who').hidden = false;
  if ($('#topbar-sep')) $('#topbar-sep').hidden = false;
  $('#logout').hidden = false;
  render();
  clearInterval(pollTimer);
  clearInterval(countdownTimer);
  pollTimer = setInterval(() => {
    if (!document.hidden && !accessFormDirty && !reviewingApproval && !renamingDevice && !renamingClient && !expandedPermsKey) render();
  }, 10000);
  countdownTimer = setInterval(updateCountdowns, 1000);
  updateCountdowns();
}

function isAccessRevisionConflict(error) {
  return error?.data?.error === 'ACCESS_REVISION_CONFLICT';
}

function stateText(value) {
  if (!value || value === 'applied') return value ? 'Setting is active.' : 'Choose a level, then save.';
  if (value === 'expired') return 'Temporary access expired; this device is now disabled.';
  if (value === 'pending') return 'Waiting for the device to apply this setting.';
  if (value === 'unknown') return 'The device status is unknown. Check Activity before retrying.';
  if (value === 'error') return 'The device could not apply this setting.';
  return 'Device setting: ' + String(value).replace(/_/g, ' ') + '.';
}

async function emergencyStop() {
  if (!(await confirmModal({ title: 'Disable AI access everywhere?', message: 'This immediately disables AI access on every enrolled device.', confirmText: 'Disable all', danger: true }))) return;
  const devices = await api('/devices');
  let failures = 0;
  for (const device of devices) {
    const path = '/devices/' + encodeURIComponent(device.device_id) + '/access-level';
    const sendStop = (revision) => api(path, {
      body: { level: 'disabled', require_approval: true, expires_at: null, expected_revision: revision ?? null },
    });
    try {
      let current = await api(path);
      if (current.level === 'disabled') continue;
      try {
        await sendStop(current.revision);
      } catch (error) {
        if (!isAccessRevisionConflict(error)) throw error;
        current = await api(path);
        if (current.level !== 'disabled') await sendStop(current.revision);
      }
    } catch { failures++; }
  }
  toast(failures ? 'Could not confirm the stop on ' + failures + ' device(s). Review their settings.' : 'AI access disabled on all devices.', failures ? 'warn' : 'success');
  render();
}

async function confirmDeviceRevoke(device) {
  if (!(await confirmModal({ title: 'Remove device?', message: 'Remove ' + (device.name || device.device_id) + '? This disconnects the device. It does not uninstall MCP Device Controller.', confirmText: 'Remove device', danger: true }))) return;
  try {
    await api('/devices/' + encodeURIComponent(device.device_id) + '/revoke', { body: {} });
    toast('Device removed.');
    render();
  } catch (error) { toast(error.message, true); }
}

async function removeUnusedClient(client) {
  const label = client.kind === 'enrollment' ? 'this one-time device setup connection' : ('this unused ' + friendlyClient(client) + ' entry');
  if (!(await confirmModal({ title: 'Remove connection?', message: 'Remove ' + label + '? If the app connects again later, it will reappear automatically.', confirmText: 'Remove', danger: true }))) return;
  try {
    await api('/execution/clients/' + encodeURIComponent(client.principal_id) + '/remove', { body: {} });
    toast('Removed unused connection.', 'success');
    render();
  } catch (error) {
    toast('Could not remove connection: ' + error.message, 'error');
  }
}

async function toggleClientInline(client, allow) {
  const data = await api('/execution/clients/' + encodeURIComponent(client.principal_id) + '/access');
  if (data.kind === 'enrollment') return;
  const devices = data.devices || [];
  if (allow && !devices.length) {
    toast('No connected devices yet. Enroll a device first.', 'warn');
    return;
  }
  const grants = allow
    ? devices.map((device) => {
      const old = (data.grants || []).find((grant) => grant.device_id === device.device_id);
      const tools = [...new Set([...(device.tools || []), ...(old?.tools || [])])];
      return { device_id: device.device_id, permissions: ['devices.read', 'tools.execute'], tools };
    }).filter((g) => g.tools.length > 0)
    : [];
  if (allow && !grants.length) {
    toast('Wait for a device to come online before granting access.', 'warn');
    return;
  }
  const result = await api('/execution/clients/' + encodeURIComponent(client.principal_id) + '/access', {
    body: {
      expected_revision: data.revision,
      label: data.label,
      revoked: false,
      grants,
    },
  });
  const st = result?.sync?.state || 'applied';
  toast(friendlyClient(client) + (allow ? ' allowed.' : ' blocked.') + (st === 'pending' ? ' Waiting for device to sync.' : ''), st === 'applied' ? 'success' : 'warn');
}

async function toggleClientDeviceGrant(client, device, allow) {
  const data = await api('/execution/clients/' + encodeURIComponent(client.principal_id) + '/access');
  if (data.kind === 'enrollment') return;
  const devName = device.name || device.device_id;
  const rest = (data.grants || []).filter((g) => g.device_id !== device.device_id && enabledGrant(g));
  if (allow) {
    const liveDev = (data.devices || []).find((d) => d.device_id === device.device_id);
    const oldGrant = (data.grants || []).find((g) => g.device_id === device.device_id);
    const tools = [...new Set([...(liveDev?.tools || []), ...(oldGrant?.tools || [])])];
    if (!tools.length) {
      toast('Wait until ' + devName + ' is online to grant access.', 'warn');
      return;
    }
    rest.push({ device_id: device.device_id, permissions: ['devices.read', 'tools.execute'], tools });
  }
  const result = await api('/execution/clients/' + encodeURIComponent(client.principal_id) + '/access', {
    body: {
      expected_revision: data.revision,
      label: data.label,
      revoked: false,
      grants: rest,
    },
  });
  const st = result?.sync?.state || 'applied';
  toast(friendlyClient(client) + (allow ? ' allowed on ' : ' blocked on ') + devName + '.' + (st === 'pending' ? ' Waiting for device to sync.' : ''), st === 'applied' ? (allow ? 'success' : 'warn') : 'warn');
}

async function renameClientLabel(client, nextLabel) {
  const data = await api('/execution/clients/' + encodeURIComponent(client.principal_id) + '/access');
  if (data.kind === 'enrollment') return;
  await api('/execution/clients/' + encodeURIComponent(client.principal_id) + '/access', {
    body: {
      expected_revision: data.revision,
      label: nextLabel,
      revoked: Boolean(data.revoked),
      grants: data.revoked ? [] : (data.grants || []),
    },
  });
}

function buildDeviceAccessEditor(device, setting, settingError, { compactFooter = false, onSaved = null } = {}) {
  const currentLevel = setting?.configured_level || setting?.level || device.access_level || 'disabled';
  const levelSelect = h('select', {
    id: 'level-' + device.device_id,
    class: 'sr-only',
    'aria-label': 'Access level for ' + (device.name || device.device_id),
  }, ...Object.entries(LEVELS).map(([key, value]) => h('option', { value: key, selected: currentLevel === key }, value.label)));

  const approvalSupported = setting?.require_approval_supported === true;
  const approval = approvalSupported
    ? h('input', {
      type: 'checkbox',
      checked: setting?.require_approval === true,
      'aria-label': 'Require approval for ' + (device.name || device.device_id),
    })
    : null;

  const diskWipe = h('input', {
    type: 'checkbox',
    checked: currentLevel === 'full' && setting?.allow_disk_wipe === true,
    disabled: currentLevel !== 'full',
    'aria-label': 'Allow disk wipe commands for ' + (device.name || device.device_id),
  });

  const existingExpiry = expiryMillis(setting?.expires_at);
  const expiryOptions = [];
  if (existingExpiry !== null) {
    expiryOptions.push(h('option', { value: 'current', selected: true }, 'Keep current expiry (until ' + new Date(existingExpiry).toLocaleString() + ')'));
  }
  expiryOptions.push(
    h('option', { value: 'never', selected: existingExpiry === null }, 'No expiry'),
    h('option', { value: '3600000' }, '1 hour'),
    h('option', { value: '86400000' }, '24 hours'));
  const expiry = h('select', {
    id: 'expiry-' + device.device_id,
    class: 'select-input',
    'aria-label': 'Temporary access duration for ' + (device.name || device.device_id),
  }, ...expiryOptions);

  const help = h('p', { class: 'help', 'data-level-help': '' }, LEVELS[currentLevel]?.help || LEVELS.disabled.help);
  const dirtyBadge = h('span', { class: 'badge warn', hidden: true }, 'Unsaved changes');
  const presetButtons = [];

  const resetBtn = h('button', {
    type: 'button',
    class: 'btn btn-ghost btn-sm',
    hidden: true,
    onclick: () => {
      accessFormDirty = false;
      render();
    },
  }, 'Reset');

  const syncPresetUi = (selectedKey) => {
    for (const opt of levelSelect.querySelectorAll('option')) {
      if (opt.value === selectedKey) opt.setAttribute('selected', '');
      else opt.removeAttribute('selected');
    }
    levelSelect.value = selectedKey;
    help.textContent = (LEVELS[selectedKey] || LEVELS.disabled).help;
    for (const btn of presetButtons) {
      btn.classList.toggle('selected', btn.getAttribute('data-level') === selectedKey);
    }
    const isFull = selectedKey === 'full';
    diskWipe.disabled = !isFull;
    if (!isFull) diskWipe.checked = false;
  };

  const markDirty = () => {
    accessFormDirty = true;
    dirtyBadge.hidden = false;
    resetBtn.hidden = false;
  };

  levelSelect.addEventListener('change', () => {
    syncPresetUi(levelSelect.value);
    markDirty();
  });
  if (approval) approval.addEventListener('change', markDirty);
  diskWipe.addEventListener('change', markDirty);
  expiry.addEventListener('change', markDirty);

  for (const [key, info] of Object.entries(LEVELS)) {
    const btn = h('button', {
      type: 'button',
      class: 'preset-opt' + (currentLevel === key ? ' selected' : ''),
      'data-level': key,
      onclick: () => {
        syncPresetUi(key);
        markDirty();
      },
    },
    h('div', { class: 'preset-top' },
      h('span', { class: 'preset-name' }, info.label, h('span', { class: 'preset-check', 'aria-hidden': 'true' }, svgIcon('check'))),
      h('span', { class: 'preset-tag' }, info.tag)),
    h('span', { class: 'preset-desc' }, info.help));
    presetButtons.push(btn);
  }

  const status = settingError
    ? h('p', { class: 'setting-status warn' }, 'Access settings are not available yet. Refresh after the device reconnects.')
    : h('p', { class: 'setting-status' }, stateText(setting?.applied_state || setting?.state));

  const save = h('button', {
    type: 'button',
    class: 'btn btn-primary btn-sm',
    onclick: async () => {
      const level = levelSelect.value;
      if (!LEVELS[level]) {
        toast('Full Access is not available on this device version yet. Choose Standard, Read Only, or Disabled.', 'warn');
        return;
      }
      const expiresAt = expiry.value === 'current' ? setting.expires_at
        : expiry.value === 'never' ? null : Date.now() + Number(expiry.value);
      save.disabled = true;
      try {
        const result = await api('/devices/' + encodeURIComponent(device.device_id) + '/access-level', {
          body: {
            level,
            require_approval: approvalSupported ? approval.checked : null,
            allow_disk_wipe: level === 'full' ? !!diskWipe.checked : false,
            expires_at: expiresAt,
            expected_revision: setting?.revision ?? null,
          },
        });
        accessFormDirty = false;
        const syncState = result?.applied_state || result?.state || result?.sync?.state || 'applied';
        if (syncState === 'applied') {
          toast('Access settings saved and applied.', 'success');
        } else if (syncState === 'pending') {
          toast('Access settings saved. Waiting for device to sync.', 'warn');
        } else if (syncState === 'expired') {
          toast('Access settings saved. Temporary access has expired.', 'warn');
        } else {
          toast('Access settings saved, but device sync failed. Check Activity.', 'error');
        }
        if (typeof onSaved === 'function') onSaved();
        render();
      } catch (error) {
        if (isAccessRevisionConflict(error)) {
          accessFormDirty = false;
          toast('Access changed elsewhere. Current settings were reloaded; review them and save again.', 'warn');
          render();
        } else {
          toast('Could not save access settings: ' + error.message, 'error');
        }
      } finally { save.disabled = false; }
    },
  }, 'Save settings');

  const bodyNodes = [
    h('label', { class: 'field-label', for: 'level-' + device.device_id }, 'Access level'),
    levelSelect,
    h('div', { class: 'preset-grid' }, ...presetButtons),
    help,
    h('div', { class: 'settings-grid' },
      h('div', { class: 'setting-row' },
        h('div', { class: 'setting-text' },
          h('strong', {}, 'Ask before system changes'),
          h('span', {}, approvalSupported
            ? 'Require one-time approval (5-minute window)'
            : 'Global approval control is unavailable here. One-time requests appear under Approvals.')),
        approvalSupported
          ? h('label', { class: 'switch' }, approval, h('span', { class: 'slider' }))
          : null),
      h('div', { class: 'setting-row' },
        h('div', { class: 'setting-text' },
          h('strong', {}, 'Allow disk / partition wipe'),
          h('span', {}, 'Allow mkfs, fdisk, parted, dd, wipefs (Full Access only; off by default)')),
        h('label', { class: 'switch' }, diskWipe, h('span', { class: 'slider' }))),
      h('div', { class: 'setting-row' },
        h('div', { class: 'setting-text' },
          h('strong', {}, 'Temporary access'),
          h('span', {}, 'Automatically revert after selected duration')),
        expiry)),
  ];

  const footerNode = h('div', { class: compactFooter ? 'ai-device-drawer-foot' : 'panel-footer' },
    h('div', { class: 'status-inline' }, status, dirtyBadge),
    h('div', { class: 'footer-actions' }, resetBtn, save));

  return { bodyNodes, footerNode };
}

async function renderOverview(current = drawId) {
  const root = $('#tab-overview');
  if (!root) return;
  const [devicesRes, clientsRes, approvalsRes, auditSummary] = await Promise.all([
    api('/devices').catch(() => []),
    api('/execution/clients').catch(() => ({ items: [] })),
    api('/approvals').catch(() => ({ items: [], recent: [] })),
    api('/audit/summary').catch(() => null),
  ]);
  if (current !== drawId || tab !== 'overview') return;

  const devices = Array.isArray(devicesRes) ? devicesRes : [];
  const clients = Array.isArray(clientsRes?.items) ? clientsRes.items : [];
  const approvalsActive = Array.isArray(approvalsRes?.items) ? approvalsRes.items : [];
  const pending = approvalsActive.filter((item) => item.state === 'pending' || !item.state);

  updateGlobalChrome({ devices, clients, approvals: approvalsActive });

  const onlineCount = devices.filter((d) => d.status === 'online').length;
  const aiOnly = clients.filter((c) => c.kind !== 'enrollment');
  const enabledAi = aiOnly.filter((c) => !c.revoked && (c.grants || []).some(enabledGrant)).length;

  const retentionDays = Number(auditSummary?.retention_days || activityRetentionDays || 7);
  const totalCalls = Number(auditSummary?.total || 0);
  const blocked = Number(auditSummary?.blocked || 0);
  const successRate = Number(auditSummary?.success_rate || 0);

  const byTool = Array.isArray(auditSummary?.by_tool) ? auditSummary.by_tool : [];
  const byClient = Array.isArray(auditSummary?.by_client) ? auditSummary.by_client : [];
  const clientCounts = new Map();
  for (const row of byClient) {
    const clientName = friendlyClient(row.client_id);
    const cur = clientCounts.get(clientName) || { total: 0, errors: 0 };
    const cnt = Number(row.count || 0);
    const ok = Number(row.succeeded || 0);
    cur.total += cnt;
    cur.errors += Math.max(0, cnt - ok);
    clientCounts.set(clientName, cur);
  }
  const topTools = byTool.slice(0, 6).map((r) => [r.tool || 'Action', Number(r.count || 0)]);
  const topClients = [...clientCounts.entries()].sort((a, b) => b[1].total - a[1].total);
  const maxTool = topTools.length ? topTools[0][1] : 1;
  const maxClient = topClients.length ? topClients[0][1].total : 1;

  const heading = h('div', { class: 'page-head' },
    h('div', {},
      h('h1', {}, 'Overview'),
      h('p', {}, 'Live status across enrolled hosts, AI platforms, pending approvals, and tool usage.')),
    h('div', { class: 'head-actions' },
      h('button', { type: 'button', class: 'btn btn-danger-outline', onclick: () => emergencyStop() }, svgIcon('block', ''), 'Stop all AI access'),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: () => { setTab('access_devices'); pairingOpen = true; render(); } }, svgIcon('add', ''), 'Add device')));

  const strip = h('div', { class: 'analytics-strip', 'aria-label': 'System summary' },
    h('button', { type: 'button', class: 'metric-cell clickable', onclick: () => { unifiedView = 'by_device'; setTab('access_devices'); } },
      h('div', { class: 'metric-label' }, 'Devices online'),
      h('div', { class: 'metric-val' }, h('span', { class: 'dot' + (onlineCount > 0 ? ' on' : '') }), onlineCount + ' / ' + devices.length),
      h('div', { class: 'metric-sub' }, devices[0] ? (devices[0].name || devices[0].device_id) : 'No devices enrolled')),
    h('button', { type: 'button', class: 'metric-cell clickable', onclick: () => { unifiedView = 'by_ai'; setTab('access_devices'); } },
      h('div', { class: 'metric-label' }, 'AI platforms'),
      h('div', { class: 'metric-val' }, enabledAi + ' / ' + aiOnly.length),
      h('div', { class: 'metric-sub' }, 'Allowed to connect')),
    h('button', { type: 'button', class: 'metric-cell clickable', onclick: () => setTab('approvals') },
      h('div', { class: 'metric-label' }, 'Pending approvals'),
      h('div', { class: 'metric-val' }, String(pending.length)),
      h('div', { class: 'metric-sub' }, pending.length ? 'Action required (5m TTL)' : 'Queue is clear')),
    h('button', { type: 'button', class: 'metric-cell clickable', onclick: () => setTab('audit') },
      h('div', { class: 'metric-label' }, 'Tool calls (last ' + retentionDays + 'd)'),
      h('div', { class: 'metric-val' }, totalCalls.toLocaleString()),
      h('div', { class: 'metric-sub' }, totalCalls ? (successRate + '% success · ' + blocked.toLocaleString() + ' blocked') : 'No calls recorded yet')));

  const devicesCard = h('div', { class: 'analytics-card' },
    h('div', { class: 'analytics-card-head' },
      h('span', { class: 'analytics-card-title' }, svgIcon('devices'), 'Enrolled devices'),
      h('button', { type: 'button', class: 'btn btn-ghost btn-xs', onclick: () => { unifiedView = 'by_device'; setTab('access_devices'); } }, 'Manage')),
    devices.length
      ? h('div', { class: 'compact-list' }, ...devices.map((d) => {
        const levelKey = d.access_level || 'disabled';
        const levelInfo = LEVELS[levelKey] || LEVELS.disabled;
        const badgeCls = levelKey === 'disabled' ? 'danger' : levelKey === 'full' ? 'warn' : 'ok';
        const allowedAis = aiOnly.filter((c) => clientHasDevice(c, d.device_id)).map((c) => friendlyClient(c));
        return h('div', { class: 'compact-item' },
          h('div', {},
            h('div', { class: 'device-title' },
              h('span', { class: 'dot' + (d.status === 'online' ? ' on' : '') }),
              d.name || d.device_id),
            h('div', { class: 'meta-line' }, [d.platform, d.hostname, allowedAis.length ? ('AI: ' + allowedAis.join(', ')) : 'Last seen ' + ago(d.last_seen)].filter(Boolean).join(' · '))),
          h('span', { class: 'badge ' + badgeCls }, levelInfo.label));
      }))
      : h('div', { class: 'notice' }, svgIcon('info'), 'No devices enrolled yet.'));

  const approvalsCard = h('div', { class: 'analytics-card' },
    h('div', { class: 'analytics-card-head' },
      h('span', { class: 'analytics-card-title' }, svgIcon('checkCircle'), 'Pending approvals'),
      h('button', { type: 'button', class: 'btn btn-ghost btn-xs', onclick: () => setTab('approvals') }, 'View all')),
    pending.length
      ? h('div', { class: 'compact-list' }, ...pending.map((item) => {
        const clientName = friendlyClient(item.principal);
        const expiresAt = expiryMillis(item.expires_at);
        const remaining = expiresAt ? Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)) : null;
        return h('div', { class: 'compact-item' },
          h('div', {},
            h('div', { class: 'device-title' },
              h('code', {}, item.operation || 'Requested action'),
              h('span', { class: 'badge warn' }, 'Pending')),
            h('div', { class: 'meta-line' },
              h('span', { class: 'platform-badge-icon sm' }, platformIcon(clientName)),
              clientName,
              ' · ',
              h('span', { 'data-expires': String(expiresAt || '') },
                remaining == null ? 'Expiring soon' : 'Time left: ' + Math.floor(remaining / 60) + ':' + String(remaining % 60).padStart(2, '0')))),
          h('button', {
            type: 'button',
            class: 'btn btn-primary btn-xs',
            onclick: () => { setTab('approvals'); reviewingApproval = item.id; render(); },
          }, 'Review'));
      }))
      : h('div', { class: 'notice' }, svgIcon('info'), 'No pending approval requests.'));

  const toolUsageCard = h('div', { class: 'analytics-card' },
    h('div', { class: 'analytics-card-head' },
      h('span', { class: 'analytics-card-title' }, svgIcon('barChart'), 'Tool call usage'),
      h('span', { class: 'analytics-card-hint' }, 'Click a tool to inspect logs')),
    topTools.length
      ? h('div', { class: 'bar-list' }, ...topTools.map(([toolName, count]) => {
        const pct = Math.round((count / maxTool) * 100);
        const share = Math.round((count / totalCalls) * 100);
        return h('button', {
          type: 'button',
          class: 'bar-row',
          onclick: () => {
            activityFilters = { client: '', device: '', tool: toolName.toLowerCase(), status: '' };
            activityPage = 1;
            setTab('audit');
          },
        },
        h('div', { class: 'bar-row-top' },
          h('span', { class: 'bar-row-name' }, h('code', {}, toolName)),
          h('span', { class: 'bar-row-stat' }, count.toLocaleString() + ' · ' + share + '%')),
        h('div', { class: 'bar-track' }, h('div', { class: 'bar-fill accent', style: 'width:' + pct + '%' })));
      }))
      : h('div', { class: 'notice' }, svgIcon('info'), 'No tool calls recorded yet.'));

  const platformUsageCard = h('div', { class: 'analytics-card' },
    h('div', { class: 'analytics-card-head' },
      h('span', { class: 'analytics-card-title' }, svgIcon('hub'), 'Usage by AI platform'),
      h('span', { class: 'analytics-card-hint' }, 'Click a platform to inspect logs')),
    topClients.length
      ? h('div', { class: 'bar-list' }, ...topClients.map(([clientName, stats]) => {
        const pct = Math.round((stats.total / maxClient) * 100);
        const share = Math.round((stats.total / totalCalls) * 100);
        return h('button', {
          type: 'button',
          class: 'bar-row',
          onclick: () => {
            activityFilters = { client: clientName.toLowerCase(), device: '', tool: '', status: '' };
            activityPage = 1;
            setTab('audit');
          },
        },
        h('div', { class: 'bar-row-top' },
          h('span', { class: 'bar-row-name' },
            h('span', { class: 'platform-badge-icon' }, platformIcon(clientName)),
            clientName),
          h('span', { class: 'bar-row-stat' }, stats.total.toLocaleString() + ' · ' + share + '%' + (stats.errors ? ' (' + stats.errors.toLocaleString() + ' blocked)' : ''))),
        h('div', { class: 'bar-track' }, h('div', { class: 'bar-fill', style: 'width:' + pct + '%' })));
      }))
      : h('div', { class: 'notice' }, svgIcon('info'), 'No AI platform usage recorded yet.'));

  setChildren(root,
    heading,
    strip,
    h('div', { class: 'analytics-grid' }, devicesCard, approvalsCard),
    h('div', { class: 'analytics-grid' }, toolUsageCard, platformUsageCard));
}

async function renderAccessAndDevices(current = drawId) {
  if (pairingOpen) return renderPairing(current);
  const root = $('#tab-access_devices');
  const [devicesRes, clientsRes] = await Promise.all([
    api('/devices').catch(() => []),
    api('/execution/clients').catch(() => ({ items: [] })),
  ]);
  if (current !== drawId || tab !== 'access_devices') return;

  const devices = Array.isArray(devicesRes) ? devicesRes : [];
  const clients = Array.isArray(clientsRes?.items) ? clientsRes.items : [];
  updateGlobalChrome({ devices, clients });

  const deviceSettings = new Map();
  const deviceErrors = new Map();
  await Promise.all(devices.map(async (device) => {
    try {
      const setting = await api('/devices/' + encodeURIComponent(device.device_id) + '/access-level');
      deviceSettings.set(device.device_id, setting);
    } catch (err) {
      deviceErrors.set(device.device_id, err);
    }
  }));
  if (current !== drawId || tab !== 'access_devices') return;

  const aiClients = clients.filter((c) => c.kind !== 'enrollment');
  const setupClients = clients.filter((c) => c.kind === 'enrollment');

  const callCountById = new Map();
  for (const r of activityCache) {
    if (!r.client_id) continue;
    callCountById.set(r.client_id, (callCountById.get(r.client_id) || 0) + 1);
  }

  const heading = h('div', { class: 'page-head' },
    h('div', {},
      h('h1', {}, 'Access & Devices'),
      h('p', {}, 'Control which AI platform can reach each device, and manage device-level access presets and guardrails.')),
    h('div', { class: 'head-actions' },
      h('button', { type: 'button', class: 'btn btn-danger-outline', onclick: () => emergencyStop() }, svgIcon('block', ''), 'Stop all AI access'),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: () => { pairingOpen = true; render(); } }, svgIcon('add', ''), 'Add device')));

  const viewTabs = h('div', { class: 'view-toolbar' },
    h('div', { class: 'seg-tabs inline', role: 'tablist', 'aria-label': 'Access and devices view' },
      h('button', {
        type: 'button',
        role: 'tab',
        class: 'seg-tab' + (unifiedView === 'by_ai' ? ' active' : ''),
        'aria-selected': String(unifiedView === 'by_ai'),
        'data-view': 'by_ai',
        onclick: async () => {
          if (accessFormDirty && !(await confirmModal({ title: 'Discard unsaved changes?', message: 'You have unsaved access level changes. Discard them?', confirmText: 'Discard', danger: true }))) return;
          accessFormDirty = false;
          expandedPermsKey = null;
          unifiedView = 'by_ai';
          render();
        },
      }, svgIcon('hub', 'ic-xs'), 'By AI App (' + aiClients.length + ')'),
      h('button', {
        type: 'button',
        role: 'tab',
        class: 'seg-tab' + (unifiedView === 'by_device' ? ' active' : ''),
        'aria-selected': String(unifiedView === 'by_device'),
        'data-view': 'by_device',
        onclick: async () => {
          if (accessFormDirty && !(await confirmModal({ title: 'Discard unsaved changes?', message: 'You have unsaved access level changes. Discard them?', confirmText: 'Discard', danger: true }))) return;
          accessFormDirty = false;
          expandedPermsKey = null;
          unifiedView = 'by_device';
          render();
        },
      }, svgIcon('devices', 'ic-xs'), 'By Device (' + devices.length + ')'),
      h('button', {
        type: 'button',
        role: 'tab',
        class: 'seg-tab' + (unifiedView === 'matrix' ? ' active' : ''),
        'aria-selected': String(unifiedView === 'matrix'),
        'data-view': 'matrix',
        onclick: async () => {
          if (accessFormDirty && !(await confirmModal({ title: 'Discard unsaved changes?', message: 'You have unsaved access level changes. Discard them?', confirmText: 'Discard', danger: true }))) return;
          accessFormDirty = false;
          expandedPermsKey = null;
          unifiedView = 'matrix';
          render();
        },
      }, svgIcon('grid', 'ic-xs'), 'Matrix')),
    h('span', { class: 'meta-line' },
      'Google sign-in verifies the owner. Each device enforces its own access preset for every enabled AI app.'));

  const nodes = [heading, viewTabs];
  if (unifiedView === 'by_ai') {
    nodes.push(...buildByAiNodes(aiClients, setupClients, devices, deviceSettings, deviceErrors, callCountById));
  } else if (unifiedView === 'by_device') {
    nodes.push(...buildByDeviceNodes(devices, aiClients, deviceSettings, deviceErrors));
  } else {
    nodes.push(...buildMatrixNodes(aiClients, devices, deviceSettings));
  }
  nodes.push(buildConnectGuidePanel(aiClients.length === 0));
  setChildren(root, ...nodes.filter(Boolean));
}

function buildByAiNodes(aiClients, setupClients, devices, deviceSettings, deviceErrors, callCountById) {
  const out = [];

  if (!aiClients.length) {
    out.push(h('div', { class: 'notice' }, svgIcon('info'), 'No AI apps have connected yet. Connect one using the guide below, then return here to allow it.'));
  }

  for (const client of aiClients) {
    const name = friendlyClient(client);
    const activeGrants = (client.grants || []).filter((g) => enabledGrant(g) && (!devices.length || devices.some((d) => d.device_id === g.device_id)));
    const enabled = !client.revoked && activeGrants.length > 0;
    const calls = (callCountById.get(client.principal_id) || 0)
      + (client.principal?.client_id && client.principal.client_id !== client.principal_id ? (callCountById.get(client.principal.client_id) || 0) : 0);
    const isRenaming = renamingClient === client.principal_id;

    let titleNode;
    if (isRenaming) {
      const nameInput = h('input', {
        type: 'text',
        class: 'rename-input',
        value: name,
        maxlength: '48',
        'aria-label': 'Label for AI connection',
      });
      const saveLabelBtn = h('button', { type: 'submit', class: 'btn btn-primary btn-xs' }, 'Save');
      titleNode = h('form', {
        class: 'rename-form',
        onsubmit: async (ev) => {
          ev.preventDefault();
          const next = nameInput.value.trim();
          if (!next || next.length > 48) {
            toast('Enter an AI app name (1 to 48 characters).', 'warn');
            return;
          }
          saveLabelBtn.disabled = true;
          try {
            await renameClientLabel(client, next);
            renamingClient = null;
            toast('AI connection labeled as "' + next + '".', 'success');
            render();
          } catch (err) {
            toast('Could not rename AI connection: ' + err.message, 'error');
            saveLabelBtn.disabled = false;
          }
        },
      },
      nameInput,
      saveLabelBtn,
      h('button', { type: 'button', class: 'btn btn-ghost btn-xs', onclick: () => { renamingClient = null; render(); } }, 'Cancel'));
      nameInput.addEventListener('keydown', (ev) => {
        if (ev.key === 'Escape') { renamingClient = null; render(); }
      });
      setTimeout(() => { nameInput.focus(); nameInput.select?.(); }, 0);
    } else {
      titleNode = h('div', { class: 'device-title' },
        name,
        h('button', {
          type: 'button',
          class: 'icon-btn',
          title: 'Rename AI app',
          'aria-label': 'Rename ' + name,
          onclick: () => { renamingClient = client.principal_id; render(); },
        }, svgIcon('edit', 'ic-xs')),
        h('span', { class: 'badge ' + (enabled ? 'ok' : '') }, enabled ? 'Allowed' : 'Blocked'));
    }

    const masterSwitch = h('input', {
      type: 'checkbox',
      checked: enabled,
      'aria-label': 'Allow ' + name,
      onchange: async (event) => {
        const nextAllow = event.target.checked;
        masterSwitch.disabled = true;
        try {
          await toggleClientInline(client, nextAllow);
          render();
        } catch (error) {
          masterSwitch.checked = !nextAllow;
          toast(error.status === 409 ? 'Access changed in another session. Reloaded current state.' : error.message, error.status === 409 ? 'warn' : 'error');
          render();
        } finally {
          masterSwitch.disabled = false;
        }
      },
    });

    const deviceItems = devices.length
      ? devices.map((device) => {
        const allowedOnDevice = clientHasDevice(client, device.device_id);
        const setting = deviceSettings.get(device.device_id) || null;
        const settingError = deviceErrors.get(device.device_id) || null;
        const levelKey = setting?.configured_level || setting?.level || device.access_level || 'disabled';
        const levelInfo = LEVELS[levelKey] || LEVELS.disabled;
        const levelBadgeCls = levelKey === 'disabled' ? 'danger' : levelKey === 'full' ? 'warn' : 'ok';
        const drawerKey = client.principal_id + '::' + device.device_id;
        const isDrawerOpen = expandedPermsKey === drawerKey;

        const devToggle = h('input', {
          type: 'checkbox',
          checked: allowedOnDevice,
          'aria-label': 'Allow ' + name + ' to control ' + (device.name || device.device_id),
          onchange: async (event) => {
            const nextAllow = event.target.checked;
            devToggle.disabled = true;
            try {
              await toggleClientDeviceGrant(client, device, nextAllow);
              render();
            } catch (error) {
              devToggle.checked = !nextAllow;
              toast(error.status === 409 ? 'Access changed in another session. Reloaded current state.' : error.message, error.status === 409 ? 'warn' : 'error');
              render();
            } finally {
              devToggle.disabled = false;
            }
          },
        });

        let drawerNode = null;
        if (isDrawerOpen) {
          const { bodyNodes, footerNode } = buildDeviceAccessEditor(device, setting, settingError, {
            compactFooter: true,
            onSaved: () => { expandedPermsKey = null; },
          });
          drawerNode = h('div', { class: 'ai-device-drawer' }, ...bodyNodes, footerNode);
        }

        return h('div', { class: 'ai-device-item' },
          h('div', { class: 'ai-device-row' + (allowedOnDevice ? '' : ' denied') },
            h('div', { class: 'row-left' },
              h('span', { class: 'row-icon' }, svgIcon('devices')),
              h('div', {},
                h('div', { class: 'device-title' },
                  h('span', { class: 'dot' + (device.status === 'online' ? ' on' : '') }),
                  device.name || device.device_id,
                  h('span', { class: 'badge ' + levelBadgeCls }, levelInfo.label + ' · ' + levelInfo.tag),
                  setting?.require_approval ? h('span', { class: 'badge' }, 'Approval required') : null,
                  setting?.expires_at ? h('span', { class: 'badge warn' }, 'Temp expiry') : null),
                h('div', { class: 'meta-line' },
                  [device.platform, device.hostname, 'Last seen ' + ago(device.last_seen)].filter(Boolean).join(' · ')))),
            h('div', { class: 'row-right' },
              h('button', {
                type: 'button',
                class: 'btn ' + (isDrawerOpen ? 'btn-secondary' : 'btn-ghost') + ' btn-xs',
                'aria-expanded': String(isDrawerOpen),
                onclick: async () => {
                  if (accessFormDirty && !(await confirmModal({ title: 'Discard unsaved changes?', message: 'You have unsaved access level changes. Discard them?', confirmText: 'Discard', danger: true }))) return;
                  accessFormDirty = false;
                  expandedPermsKey = isDrawerOpen ? null : drawerKey;
                  render();
                },
              }, svgIcon('tune', 'ic-xs'), 'Permissions', svgIcon(isDrawerOpen ? 'chevUp' : 'chevDown', 'ic-xs')),
              h('label', {
                class: 'switch',
                title: allowedOnDevice ? ('Block ' + name + ' on ' + (device.name || device.device_id)) : ('Allow ' + name + ' on ' + (device.name || device.device_id)),
              }, devToggle, h('span', { class: 'slider' })))),
          drawerNode);
      })
      : [h('div', { class: 'panel-body' }, h('div', { class: 'notice' }, svgIcon('info'), 'No devices enrolled yet. Click Add device above to pair a host.'))];

    out.push(h('article', { class: 'panel' },
      h('div', { class: 'panel-header' },
        h('div', { class: 'row-left' },
          h('span', { class: 'row-icon brand-icon', 'aria-hidden': 'true' }, platformIcon(name)),
          h('div', {},
            titleNode,
            h('div', { class: 'meta-line' },
              'Google sign-in · ',
              activeGrants.length + ' of ' + devices.length + ' device(s) allowed',
              calls ? ' · ' + calls + ' recent call' + (calls === 1 ? '' : 's') : ''))),
        h('div', { class: 'row-right' },
          !enabled && activeGrants.length === 0
            ? h('button', { type: 'button', class: 'btn btn-danger-text btn-xs', onclick: () => removeUnusedClient(client) }, svgIcon('trash', 'ic-xs'), 'Remove')
            : null,
          h('span', { class: 'meta-line' }, enabled ? 'Active' : 'Blocked'),
          h('label', { class: 'switch', title: enabled ? 'Block ' + name : 'Allow ' + name }, masterSwitch, h('span', { class: 'slider' })))),
      h('div', { class: 'ai-device-list' }, ...deviceItems)));
  }

  if (setupClients.length) {
    out.push(h('div', { class: 'hidden-setup-bar' },
      h('span', {},
        svgIcon('info', 'ic-xs'),
        ' ',
        setupClients.length + ' one-time device setup connection' + (setupClients.length === 1 ? '' : 's') + ' hidden (used only during pairing; cannot control devices).'),
      h('div', { class: 'row-right' },
        h('button', {
          type: 'button',
          class: 'btn btn-ghost btn-xs',
          onclick: () => { showSetupConnections = !showSetupConnections; render(); },
        }, showSetupConnections ? 'Hide' : 'Show'),
        h('button', {
          type: 'button',
          class: 'btn btn-danger-text btn-xs',
          onclick: async () => {
            if (!(await confirmModal({ title: 'Clean up setup connections?', message: 'Remove ' + setupClients.length + ' one-time setup connection(s)?', confirmText: 'Remove all', danger: true }))) return;
            for (const sc of setupClients) {
              try { await api('/execution/clients/' + encodeURIComponent(sc.principal_id) + '/remove', { body: {} }); } catch {}
            }
            showSetupConnections = false;
            toast('Cleaned up one-time setup connection(s).', 'success');
            render();
          },
        }, svgIcon('trash', 'ic-xs'), 'Clean up'))));

    if (showSetupConnections) {
      out.push(h('div', { class: 'list-group' }, ...setupClients.map((client) => h('div', { class: 'list-row' },
        h('div', { class: 'row-left' },
          h('span', { class: 'row-icon' }, svgIcon('hub')),
          h('div', {},
            h('div', { class: 'device-title' }, 'Device setup connection', h('span', { class: 'badge' }, 'setup only')),
            h('div', { class: 'meta-line' }, 'One-time enrollment principal · 0 device grants'))),
        h('div', { class: 'row-right' },
          h('button', { type: 'button', class: 'btn btn-danger-text btn-xs', onclick: () => removeUnusedClient(client) }, svgIcon('trash', 'ic-xs'), 'Remove'))))));
    }
  }

  return out;
}

function buildByDeviceNodes(devices, aiClients, deviceSettings, deviceErrors) {
  if (!devices.length) {
    return [h('div', { class: 'empty-box' },
      h('h2', {}, 'No devices enrolled'),
      h('p', {}, 'Add a Linux device to begin. The installer will show a pairing code; approve only the device you are setting up.'),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: () => { pairingOpen = true; render(); } }, svgIcon('add', ''), 'Add device'))];
  }

  return devices.map((device) => {
    const setting = deviceSettings.get(device.device_id) || null;
    const settingError = deviceErrors.get(device.device_id) || null;
    const isRenaming = renamingDevice === device.device_id;
    let titleNode;
    if (isRenaming) {
      const nameInput = h('input', {
        type: 'text',
        class: 'rename-input',
        value: device.name || device.device_id,
        maxlength: '64',
        'aria-label': 'New name for ' + (device.name || device.device_id),
      });
      const saveNameBtn = h('button', { type: 'submit', class: 'btn btn-primary btn-xs' }, 'Save');
      const cancelNameBtn = h('button', {
        type: 'button',
        class: 'btn btn-ghost btn-xs',
        onclick: () => { renamingDevice = null; render(); },
      }, 'Cancel');
      titleNode = h('form', {
        class: 'rename-form',
        onsubmit: async (ev) => {
          ev.preventDefault();
          const nextName = nameInput.value.trim();
          if (!nextName || nextName.length > 64) {
            toast('Enter a device name (1 to 64 characters).', 'warn');
            return;
          }
          saveNameBtn.disabled = true;
          try {
            const res = await api('/devices/' + encodeURIComponent(device.device_id) + '/rename', { body: { name: nextName } });
            renamingDevice = null;
            toast('Device renamed to "' + (res.name || nextName) + '".', 'success');
            render();
          } catch (error) {
            toast('Could not rename device: ' + error.message, 'error');
            saveNameBtn.disabled = false;
          }
        },
      }, nameInput, saveNameBtn, cancelNameBtn);
      nameInput.addEventListener('keydown', (ev) => {
        if (ev.key === 'Escape') { renamingDevice = null; render(); }
      });
      setTimeout(() => { nameInput.focus(); nameInput.select?.(); }, 0);
    } else {
      titleNode = h('div', { class: 'device-title' },
        h('span', { class: 'dot' + (device.status === 'online' ? ' on' : '') }),
        device.name || device.device_id,
        h('button', {
          type: 'button',
          class: 'icon-btn',
          title: 'Rename device',
          'aria-label': 'Rename ' + (device.name || device.device_id),
          onclick: () => { renamingDevice = device.device_id; render(); },
        }, svgIcon('edit', 'ic-xs')),
        h('span', { class: 'badge ' + (device.status === 'online' ? 'ok' : '') }, device.status === 'online' ? 'online' : 'offline'));
    }

    const { bodyNodes, footerNode } = buildDeviceAccessEditor(device, setting, settingError);

    const allowedAiSection = h('div', { class: 'device-ai-section' },
      h('span', { class: 'field-label' }, 'Allowed AI apps on this device'),
      aiClients.length
        ? h('div', { class: 'ai-pill-grid' }, ...aiClients.map((client) => {
          const allowed = clientHasDevice(client, device.device_id);
          const cname = friendlyClient(client);
          const pillBtn = h('button', {
            type: 'button',
            class: 'ai-pill-toggle ' + (allowed ? 'allowed' : 'blocked'),
            'aria-pressed': String(allowed),
            onclick: async () => {
              pillBtn.disabled = true;
              try {
                await toggleClientDeviceGrant(client, device, !allowed);
                render();
              } catch (err) {
                toast(err.status === 409 ? 'Access changed in another session. Reloaded current state.' : err.message, err.status === 409 ? 'warn' : 'error');
                render();
              } finally {
                pillBtn.disabled = false;
              }
            },
          },
          h('span', { class: 'platform-badge-icon sm' }, platformIcon(cname)),
          cname,
          h('span', { class: 'badge ' + (allowed ? 'ok' : '') }, allowed ? 'Allowed' : 'Blocked'));
          return pillBtn;
        }))
        : h('p', { class: 'meta-line' }, 'No AI apps connected yet.'));

    return h('article', { class: 'panel' },
      h('div', { class: 'panel-header' },
        h('div', {},
          titleNode,
          h('div', { class: 'meta-line' },
            [device.platform, device.hostname, 'Last seen ' + ago(device.last_seen)].filter(Boolean).join(' · '))),
        h('button', { type: 'button', class: 'btn btn-danger-text btn-sm', onclick: () => confirmDeviceRevoke(device) }, svgIcon('trash'), 'Remove device')),
      h('div', { class: 'panel-body' }, ...bodyNodes, allowedAiSection),
      footerNode);
  });
}

function buildMatrixNodes(aiClients, devices, deviceSettings) {
  if (!aiClients.length || !devices.length) {
    return [h('div', { class: 'notice' }, svgIcon('info'), 'Connect at least one AI app and one device to view the permission matrix.')];
  }

  const headCells = [
    h('th', {}, 'AI Platform'),
    ...devices.map((d) => {
      const setting = deviceSettings.get(d.device_id) || null;
      const levelKey = setting?.configured_level || setting?.level || d.access_level || 'disabled';
      const levelInfo = LEVELS[levelKey] || LEVELS.disabled;
      const badgeCls = levelKey === 'disabled' ? 'danger' : levelKey === 'full' ? 'warn' : 'ok';
      return h('th', { class: 'matrix-cell-center' },
        h('div', { class: 'matrix-dev-head' },
          h('span', { class: 'matrix-dev-name' },
            h('span', { class: 'dot' + (d.status === 'online' ? ' on' : '') }),
            d.name || d.device_id),
          h('span', { class: 'badge ' + badgeCls }, levelInfo.label),
          h('button', {
            type: 'button',
            class: 'btn btn-ghost btn-xs',
            onclick: () => { unifiedView = 'by_device'; render(); },
          }, svgIcon('tune', 'ic-xs'), 'Edit preset')));
    }),
  ];

  const bodyRows = aiClients.map((client) => {
    const name = friendlyClient(client);
    const activeCount = devices.filter((d) => clientHasDevice(client, d.device_id)).length;
    return h('tr', {},
      h('td', {},
        h('div', { class: 'row-left' },
          h('span', { class: 'row-icon brand-icon', 'aria-hidden': 'true' }, platformIcon(name)),
          h('div', {},
            h('div', { class: 'device-title' }, name),
            h('div', { class: 'meta-line' }, activeCount + ' of ' + devices.length + ' devices')))),
      ...devices.map((device) => {
        const allowed = clientHasDevice(client, device.device_id);
        const toggle = h('input', {
          type: 'checkbox',
          checked: allowed,
          'aria-label': 'Allow ' + name + ' on ' + (device.name || device.device_id),
          onchange: async (e) => {
            const nextAllow = e.target.checked;
            toggle.disabled = true;
            try {
              await toggleClientDeviceGrant(client, device, nextAllow);
              render();
            } catch (err) {
              toggle.checked = !nextAllow;
              toast(err.status === 409 ? 'Access changed in another session. Reloaded current state.' : err.message, err.status === 409 ? 'warn' : 'error');
              render();
            } finally {
              toggle.disabled = false;
            }
          },
        });
        return h('td', { class: 'matrix-cell-center' },
          h('label', { class: 'switch' }, toggle, h('span', { class: 'slider' })));
      }));
  });

  return [
    h('article', { class: 'panel' },
      h('div', { class: 'matrix-wrap' },
        h('table', { class: 'matrix-table' },
          h('thead', {}, h('tr', {}, ...headCells)),
          h('tbody', {}, ...bodyRows)))),
  ];
}

function buildConnectGuidePanel(defaultOpen) {
  const mcpUrl = (typeof window !== 'undefined' && window.location && window.location.origin && window.location.origin !== 'null') ? (window.location.origin + '/mcp') : 'https://mcp.example.com/mcp';
  const copyMcp = async (text, msg) => {
    try {
      await navigator.clipboard?.writeText(text);
      toast(msg, 'success');
    } catch {
      toast('Copy the value manually from the box.', 'warn');
    }
  };
  const isGuideExpanded = guideOpen === null ? defaultOpen : guideOpen;
  const platformGuides = {
    chatgpt: {
      label: 'ChatGPT',
      icon: 'chatgpt',
      steps: [
        'Open ChatGPT Settings -> Apps & Connectors -> Create a new MCP connector.',
        'Paste the MCP Server URL above and choose OAuth authentication (no API key needed).',
        'Complete Google sign-in, then return here and turn on the ChatGPT toggle above.',
      ],
    },
    claude: {
      label: 'Claude',
      icon: 'claude',
      steps: [
        'Open Claude Settings -> Connectors -> Add remote connector.',
        'Paste the MCP Server URL above and continue to Google sign-in.',
        'Once connected, return here and turn on the Claude toggle above.',
      ],
    },
    gemini: {
      label: 'Gemini / MCP',
      icon: 'gemini',
      steps: [
        'Open your AI client MCP settings and add a new Remote MCP (Streamable HTTP) server.',
        'Paste the MCP Server URL above and authorize with your Google account.',
        'Return here and enable the new connection toggle above.',
      ],
    },
    cursor: {
      label: 'Cursor / VS Code',
      icon: 'cursor',
      steps: [
        'Add the MCP Device Controller entry below to your MCP config file (mcp.json).',
        'Reload MCP servers and complete the Google OAuth prompt in your browser.',
        'Return here and enable the connection toggle above.',
      ],
      snippet: JSON.stringify({ mcpServers: { 'mcp-device-controller': { url: mcpUrl } } }, null, 2),
    },
  };
  const activeGuide = platformGuides[guidePlatform] || platformGuides.chatgpt;

  return h('article', { class: 'panel guide-panel' },
    h('div', { class: 'panel-header' },
      h('div', {},
        h('div', { class: 'device-title' }, 'Connect an AI app'),
        h('div', { class: 'meta-line' }, 'Remote MCP endpoint and setup steps for ChatGPT, Claude, Gemini, or Cursor.')),
      h('button', {
        type: 'button',
        class: 'btn btn-secondary btn-xs',
        onclick: () => { guideOpen = !isGuideExpanded; render(); },
      }, isGuideExpanded ? 'Hide guide' : 'Show guide')),
    isGuideExpanded
      ? h('div', { class: 'panel-body' },
        h('div', { class: 'guide-url-row' },
          h('div', { class: 'guide-url-meta' },
            h('span', { class: 'field-label' }, 'MCP Server URL'),
            h('span', { class: 'badge ok' }, 'OAuth · Google sign-in')),
          h('div', { class: 'code-block' },
            h('code', {}, mcpUrl),
            h('button', {
              type: 'button',
              class: 'btn btn-secondary btn-xs',
              onclick: () => copyMcp(mcpUrl, 'MCP Server URL copied.'),
            }, svgIcon('copy', 'ic-xs'), 'Copy'))),
        h('div', { class: 'seg-tabs', role: 'tablist', 'aria-label': 'AI platform setup guide' },
          ...Object.entries(platformGuides).map(([key, info]) => h('button', {
            type: 'button',
            role: 'tab',
            class: 'seg-tab' + (guidePlatform === key ? ' active' : ''),
            'aria-selected': guidePlatform === key ? 'true' : 'false',
            onclick: () => { guidePlatform = key; render(); },
          },
          h('span', { class: 'platform-badge-icon sm' }, platformIcon(info.icon)),
          info.label))),
        h('ol', { class: 'guide-steps' }, ...activeGuide.steps.map((s) => h('li', {}, s))),
        activeGuide.snippet
          ? h('div', { class: 'code-block code-block-pre' },
            h('pre', {}, h('code', {}, activeGuide.snippet)),
            h('button', {
              type: 'button',
              class: 'btn btn-secondary btn-xs',
              onclick: () => copyMcp(activeGuide.snippet, 'MCP config snippet copied.'),
            }, svgIcon('copy', 'ic-xs'), 'Copy'))
          : null)
      : null);
}

async function renderPairing(current = drawId) {
  const root = $('#tab-access_devices');
  const state = await api('/pairing');
  if (current !== drawId || tab !== 'access_devices') return;
  const expires = expiryMillis(state.open_until);
  const minutes = expires ? Math.max(0, Math.ceil((expires - Date.now()) / 60000)) : 0;
  const pending = (state.pending || []).map((request) => h('article', { class: 'panel' },
    h('div', { class: 'panel-body' },
      h('div', { class: 'device-title' }, request.device_id || 'New device'),
      h('p', { class: 'pairing-code' }, request.code),
      h('p', { class: 'meta-line' }, (request.hostname || 'Unknown host') + ' · ' + (request.platform || 'Unknown system')),
      h('p', { class: 'help' }, 'Approve only if this exact code is on the device you are setting up.'),
      h('div', { class: 'head-actions' },
        h('button', {
          type: 'button',
          class: 'btn btn-primary btn-sm',
          onclick: async () => {
            try {
              await api('/pairing/approve', { body: { id: request.id } });
              toast('Device approved. It is collecting its connection details.');
              render();
            } catch (error) { toast(error.message, true); }
          },
        }, 'Approve device'),
        h('button', {
          type: 'button',
          class: 'btn btn-secondary btn-sm',
          onclick: async () => {
            try { await api('/pairing/deny', { body: { id: request.id } }); render(); }
            catch (error) { toast(error.message, true); }
          },
        }, 'Deny')))));

  const baseOrigin = (typeof window !== 'undefined' && window.location && window.location.origin && window.location.origin !== 'null')
    ? window.location.origin
    : ('https:' + '//' + 'devices.example.com');
  const installScriptUrl = baseOrigin + '/admin/install.sh';
  const installCmd = 'curl -fsSL ' + installScriptUrl + ' | sh';
  const x64TarballUrl = baseOrigin + '/admin/releases/0.2.0-completion.2/desktopcontrol-0.2.0-completion.2-linux-x64.tar.gz';

  const makeCopyBtn = (text, label = 'Copy') => h('button', {
    type: 'button',
    class: 'btn btn-secondary btn-xs',
    onclick: async () => {
      try {
        await navigator.clipboard?.writeText(text);
        toast('Command copied.', 'success');
      } catch {
        toast('Copy the command manually from the box.', 'warn');
      }
    },
  }, svgIcon('copy', 'ic-xs'), label);

  const osOptions = [
    ['linux-arm64', 'Linux ARM64'],
    ['linux-x64', 'Linux x64'],
    ['android-chroot', 'Android / Chroot'],
    ['macos', 'macOS'],
    ['windows', 'Windows'],
  ];

  const osTabs = h('div', { class: 'seg-tabs', role: 'tablist', 'aria-label': 'Target operating system' },
    ...osOptions.map(([key, label]) => h('button', {
      type: 'button',
      role: 'tab',
      class: 'seg-tab' + (installOs === key ? ' active' : ''),
      'aria-selected': installOs === key ? 'true' : 'false',
      onclick: () => { installOs = key; render(); },
    }, label)));

  let osBody;
  if (installOs === 'linux-arm64') {
    osBody = h('div', { class: 'stack-sm' },
      h('p', { class: 'meta-line' }, 'Oracle Cloud ARM, Raspberry Pi 4/5, Ubuntu or Debian ARM64 · Auto-installs missing prerequisites.'),
      h('div', { class: 'code-block' }, h('code', {}, installCmd), makeCopyBtn(installCmd)),
      h('p', { class: 'help' }, 'Run on the target Linux host. Non-systemd hosts (Debian chroot, containers) are auto-detected; for non-interactive setup pass ', h('code', {}, '-- --no-systemd --device-id <name>'), '.'));
  } else if (installOs === 'linux-x64') {
    osBody = h('div', { class: 'stack-sm' },
      h('p', { class: 'meta-line' }, 'Standard x86_64 Linux servers (Ubuntu, Debian) · Auto-detects architecture and installs missing prerequisites.'),
      h('div', { class: 'code-block' }, h('code', {}, installCmd), makeCopyBtn(installCmd)),
      h('p', { class: 'help' }, 'Non-systemd hosts are auto-detected (or pass ', h('code', {}, '-- --no-systemd --device-id <name>'), '). Direct x64 archive: ', h('code', {}, x64TarballUrl)));
  } else if (installOs === 'android-chroot') {
    const chrootCmd = installCmd + ' -s -- --no-systemd --device-id <device-name>';
    osBody = h('div', { class: 'stack-sm' },
      h('p', { class: 'meta-line' }, 'Rooted Android / Debian chroot (e.g. LineageOS + Debian) & non-systemd containers · Uses a lightweight watchdog launcher.'),
      h('div', { class: 'code-block' }, h('code', {}, chrootCmd), makeCopyBtn(chrootCmd)),
      h('p', { class: 'help' }, 'Auto-detects when ', h('code', {}, 'systemd'), ' is missing and installs ', h('code', {}, '/opt/mcp-device-controller/start-agent.sh'), ', ', h('code', {}, 'stop-agent.sh'), ' (add ', h('code', {}, 'start-agent.sh'), ' to your boot script), and logs to ', h('code', {}, '/var/log/mcp-device-controller-agent.log'), '. Replace ', h('code', {}, '<device-name>'), ' before running.'));
  } else if (installOs === 'macos') {
    osBody = h('div', { class: 'notice' },
      svgIcon('info'),
      h('span', {}, h('strong', {}, 'Not yet supported · '), 'Native macOS (launchd) agent packaging is not included in this release. Currently Linux ARM64 and Linux x64 hosts are supported.'));
  } else {
    const winInstallUrl = baseOrigin + '/admin/install.ps1';
    const winInstallCmd = 'irm ' + winInstallUrl + ' | iex';
    osBody = h('div', { class: 'stack-sm' },
      h('p', { class: 'meta-line' }, 'Windows 10 / 11 (x64 & ARM64) · Auto-detects architecture, bundles Node.js, and installs an elevated startup task.'),
      h('div', { class: 'code-block' }, h('code', {}, winInstallCmd), makeCopyBtn(winInstallCmd)),
      h('p', { class: 'help' }, 'Run in ', h('strong', {}, 'PowerShell as Administrator'), '. Enrolls safely in Standard mode; toggle Full Access in the UI when needed.'));
  }

  setChildren(root,
    h('div', { class: 'page-head' },
      h('div', {},
        h('h1', {}, 'Add a device'),
        h('p', {}, 'Follow these three steps to pair a host with MCP Device Controller.')),
      h('div', { class: 'head-actions' },
        h('button', { type: 'button', class: 'btn btn-secondary', onclick: () => { pairingOpen = false; render(); } }, svgIcon('back'), 'Back to Access & Devices'))),
    h('article', { class: 'panel' },
      h('div', { class: 'panel-header' },
        h('div', { class: 'step-head' },
          h('span', { class: 'step-num' }, '1'),
          h('div', {},
            h('div', { class: 'device-title' }, expires && expires > Date.now() ? 'Pairing is open · about ' + minutes + ' min left' : 'Open pairing window'),
            h('div', { class: 'meta-line' }, 'A short pairing window protects device enrollment.'))),
        expires && expires > Date.now()
          ? h('button', { type: 'button', class: 'btn btn-secondary btn-sm', onclick: async () => { await api('/pairing/close', { body: {} }); render(); } }, 'Close pairing')
          : h('button', { type: 'button', class: 'btn btn-primary btn-sm', onclick: async () => { await api('/pairing/open', { body: { minutes: 3 } }); render(); } }, 'Open for 3 minutes'))),
    h('article', { class: 'panel' },
      h('div', { class: 'panel-header' },
        h('div', { class: 'step-head' },
          h('span', { class: 'step-num' }, '2'),
          h('div', {},
            h('div', { class: 'device-title' }, 'Install and pair on your host'),
            h('div', { class: 'meta-line' }, 'Choose your operating system to get the install command.')))),
      h('div', { class: 'panel-body' }, osTabs, osBody)),
    h('article', { class: 'panel' },
      h('div', { class: 'panel-header' },
        h('div', { class: 'step-head' },
          h('span', { class: 'step-num' }, '3'),
          h('div', {},
            h('div', { class: 'device-title' }, 'Verify code and approve'),
            h('div', { class: 'meta-line' }, 'Match the pairing code shown in the terminal, then approve.')))),
      h('div', { class: 'panel-body' },
        ...(pending.length ? pending : [h('div', { class: 'notice' }, svgIcon('info'), 'Waiting for the installer to request pairing.')]))));
}

function displayApprovalState(value) {
  const state = String(value || 'unknown').toLowerCase();
  return state.replace(/_/g, ' ').replace(/^./, (letter) => letter.toUpperCase());
}

function updateCountdowns() {
  for (const node of document.querySelectorAll('[data-expires]')) {
    const expiresAt = Number(node.dataset.expires);
    if (!Number.isFinite(expiresAt) || expiresAt <= 0) continue;
    const remaining = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
    node.textContent = remaining
      ? 'Time left: ' + Math.floor(remaining / 60) + ':' + String(remaining % 60).padStart(2, '0')
      : 'Expired. Ask the AI to submit the action again.';
    const card = node.closest('.approval-card');
    if (card) {
      const review = card.querySelector('button');
      if (review) review.disabled = remaining <= 0;
    } else {
      for (const button of document.querySelectorAll('#tab-approvals .approval-decision')) button.disabled = remaining <= 0;
    }
  }
}

function approvalCard(item, isPending) {
  const client = friendlyClient(item.principal);
  const device = item.device_id || 'Device';
  const expiresAt = expiryMillis(item.expires_at);
  const remaining = expiresAt ? Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)) : null;
  const status = isPending ? 'Waiting for your decision' : displayApprovalState(item.state);
  const eventAt = expiryMillis(item.resolved_at || item.created_at || item.expires_at);

  if (isPending) {
    return h('article', { class: 'panel approval-card pending' },
      h('div', { class: 'panel-body' },
        h('div', { class: 'setting-row' },
          h('div', {},
            h('div', { class: 'device-title' },
              device,
              ' · ',
              h('code', {}, item.operation || 'Requested action'),
              h('span', { class: 'badge warn' }, 'Pending')),
            h('div', { class: 'meta-line' },
              h('span', { class: 'platform-badge-icon sm' }, platformIcon(client)),
              client,
              ' · ',
              status,
              ' · ',
              h('span', { class: 'countdown', 'data-expires': String(expiresAt || '') },
                remaining == null ? 'Approval expires soon.' : 'Time left: ' + Math.floor(remaining / 60) + ':' + String(remaining % 60).padStart(2, '0')))),
          h('button', { type: 'button', class: 'btn btn-primary btn-sm', onclick: () => { reviewingApproval = item.id; render(); } }, 'Review'))));
  }

  const badgeCls = item.state === 'approved' ? 'ok' : (item.state === 'denied' || item.state === 'revoked' ? 'danger' : '');
  return h('div', { class: 'list-row approval-card history' },
    h('div', { class: 'row-left' },
      h('span', { class: 'row-icon brand-icon', 'aria-hidden': 'true' }, platformIcon(client)),
      h('div', {},
        h('div', { class: 'device-title' }, device, ' · ', h('code', {}, item.operation || 'Requested action')),
        h('div', { class: 'meta-line' },
          client,
          ' · ',
          item.state === 'approved'
            ? 'Approved once. The AI must retry the exact action before expiry; approval does not execute it.'
            : status))),
    h('div', { class: 'row-right' },
      h('span', { class: 'badge ' + badgeCls }, status),
      item.state === 'approved' && remaining != null
        ? h('span', { class: 'meta-line countdown', 'data-expires': String(expiresAt || '') }, 'Time left: ' + Math.ceil(remaining / 60) + ' min')
        : h('span', { class: 'meta-line' }, eventAt ? new Date(eventAt).toLocaleString() : 'Recent request')));
}

async function renderApprovals(current = drawId) {
  const root = $('#tab-approvals');
  if (reviewingApproval) return renderApprovalReview(current);
  const result = await api('/approvals');
  if (current !== drawId || tab !== 'approvals') return;
  const active = result.items || [];
  updateGlobalChrome({ approvals: active });
  const pending = active.filter((item) => item.state === 'pending' || !item.state);
  const inProgress = active.filter((item) => item.state && item.state !== 'pending');
  const recent = result.recent || [];

  setChildren(root,
    h('div', { class: 'page-head' },
      h('div', {},
        h('h1', {}, 'Approvals'),
        h('p', {}, 'Review an action before it runs. Approval allows one exact retry; it does not run the action.'))),
    h('p', { class: 'field-label' }, 'Pending (' + pending.length + ')'),
    ...(pending.length
      ? pending.map((item) => approvalCard(item, true))
      : [h('div', { class: 'notice' }, svgIcon('info'), 'No action is waiting for approval.')]),
    inProgress.length ? h('p', { class: 'field-label' }, 'Approved or processing') : null,
    inProgress.length ? h('div', { class: 'list-group' }, ...inProgress.map((item) => approvalCard(item, false))) : null,
    recent.length ? h('p', { class: 'field-label' }, 'Recent decisions') : null,
    recent.length ? h('div', { class: 'list-group' }, ...recent.map((item) => approvalCard(item, false))) : null);
}

async function renderApprovalReview(current = drawId) {
  const root = $('#tab-approvals');
  const approvalId = reviewingApproval;
  const approval = await api('/approvals/' + encodeURIComponent(approvalId));
  if (current !== drawId || tab !== 'approvals' || reviewingApproval !== approvalId) return;
  const expiresAt = expiryMillis(approval.expires_at);
  const remaining = expiresAt ? Math.max(0, expiresAt - Date.now()) : 0;
  const actionDetails = approval.request || approval.execution_inputs || { operation: approval.operation };
  const clientName = friendlyClient(approval.principal);

  const approve = h('button', {
    type: 'button',
    class: 'btn btn-primary btn-sm approval-decision',
    disabled: approval.state !== 'pending' || remaining <= 0,
    onclick: async () => {
      if (approval.state !== 'pending' || Date.now() >= expiresAt) return toast('This approval expired. Ask the AI to submit it again.', 'warn');
      try {
        await api('/approvals/' + encodeURIComponent(approvalId) + '/decision', {
          body: {
            decision: 'approve',
            expected_state: 'pending',
            expected_revision: approval.policy_revision,
            request_fingerprint: approval.request_fingerprint,
          },
        });
        reviewingApproval = null;
        toast('Approved once. This does not run the action. The AI must retry the exact request.');
        render();
      } catch (error) { toast(error.message, true); }
    },
  }, 'Approve once');

  const deny = h('button', {
    type: 'button',
    class: 'btn btn-secondary btn-sm approval-decision',
    disabled: approval.state !== 'pending' || remaining <= 0,
    onclick: async () => {
      if (approval.state !== 'pending' || Date.now() >= expiresAt) return toast('This approval expired. Ask the AI to submit it again.', 'warn');
      try {
        await api('/approvals/' + encodeURIComponent(approvalId) + '/decision', {
          body: {
            decision: 'deny',
            expected_state: 'pending',
            expected_revision: approval.policy_revision,
            request_fingerprint: approval.request_fingerprint,
          },
        });
        reviewingApproval = null;
        toast('Request denied.', 'warn');
        render();
      } catch (error) { toast(error.message, true); }
    },
  }, 'Deny');

  setChildren(root,
    h('div', { class: 'page-head' },
      h('div', {},
        h('h1', {}, 'Review exact action'),
        h('p', {}, clientName + ' · ' + (approval.device_id || 'Device'))),
      h('div', { class: 'head-actions' },
        h('button', { type: 'button', class: 'btn btn-secondary btn-sm', onclick: () => { reviewingApproval = null; render(); } }, svgIcon('back'), 'Back'))),
    h('article', { class: 'panel' },
      h('div', { class: 'panel-header' },
        h('div', { class: 'device-title' }, h('code', {}, approval.operation || 'Requested action'), h('span', { class: 'badge warn' }, 'Pending')),
        h('span', { class: 'status-inline countdown', 'data-expires': String(expiresAt || '') },
          remaining ? 'Time left: ' + Math.ceil(remaining / 1000) + ' seconds' : 'Expired. Ask the AI to submit the action again.')),
      h('div', { class: 'panel-body' },
        h('details', { open: true },
          h('summary', {}, 'Show exact action details'),
          h('pre', { class: 'approval-detail' }, JSON.stringify(actionDetails, null, 2))),
        h('div', { class: 'notice warn' }, svgIcon('warn'), 'Approve only if you recognize the action. Approval does not execute it; the AI must retry the same request before it expires.')),
      h('div', { class: 'panel-footer' },
        h('span', { class: 'meta-line' }, '5-minute approval window'),
        h('div', { class: 'footer-actions' }, deny, approve))));
}

function renderActivityView(root) {
  const f = activityFilters;
  const hasFilter = Boolean(f.client || f.device || f.tool || f.status);
  const filtered = activityCache.filter((entry) => {
    const client = friendlyClient(entry.client_id).toLowerCase();
    const device = String(entry.device_id || '').toLowerCase();
    const tool = String(entry.tool || '').toLowerCase();
    const status = entry.status === 'success' ? 'success' : 'error';
    if (f.client && !client.includes(f.client)) return false;
    if (f.device && !device.includes(f.device)) return false;
    if (f.tool && !tool.includes(f.tool)) return false;
    if (f.status && status !== f.status) return false;
    return true;
  });

  const total = filtered.length;
  const succeeded = filtered.filter((r) => r.status === 'success').length;
  const blocked = total - succeeded;
  const successRate = total ? Math.round((succeeded / total) * 100) : 0;

  const totalPages = Math.max(1, Math.ceil(total / activityPageSize));
  if (activityPage > totalPages) activityPage = totalPages;
  if (activityPage < 1) activityPage = 1;
  const startIdx = (activityPage - 1) * activityPageSize;
  const pageRows = filtered.slice(startIdx, startIdx + activityPageSize);
  const showingStart = total ? startIdx + 1 : 0;
  const showingEnd = Math.min(startIdx + activityPageSize, total);

  const pageSelect = h('select', {
    id: 'page-size-select',
    class: 'select-input page-size-select',
    'aria-label': 'Events per page',
    onchange: (event) => {
      activityPageSize = Number(event.target.value) || 10;
      activityPage = 1;
      renderActivityView(root);
    },
  },
  h('option', { value: '10', selected: activityPageSize === 10 }, '10'),
  h('option', { value: '25', selected: activityPageSize === 25 }, '25'),
  h('option', { value: '50', selected: activityPageSize === 50 }, '50'));

  const makeFilter = (key, label, placeholder) => {
    const id = 'filter-' + key;
    return h('div', { class: 'filter-field' },
      h('label', { for: id }, label),
      h('input', {
        id,
        class: 'text-input',
        type: 'search',
        placeholder,
        'aria-label': label,
        value: f[key],
        oninput: (event) => {
          activityFilters[key] = event.target.value.trim().toLowerCase();
          activityPage = 1;
          const pos = event.target.selectionStart;
          renderActivityView(root);
          const next = document.getElementById(id);
          if (next) {
            next.focus();
            if (typeof next.setSelectionRange === 'function' && pos != null) next.setSelectionRange(pos, pos);
          }
        },
      }));
  };

  const statusSelect = h('div', { class: 'filter-field' },
    h('label', { for: 'filter-status' }, 'Result'),
    h('select', {
      id: 'filter-status',
      class: 'select-input',
      'aria-label': 'Filter activity by result',
      onchange: (event) => {
        activityFilters.status = event.target.value;
        activityPage = 1;
        renderActivityView(root);
      },
    },
    h('option', { value: '', selected: f.status === '' }, 'Any result'),
    h('option', { value: 'success', selected: f.status === 'success' }, 'Success'),
    h('option', { value: 'error', selected: f.status === 'error' }, 'Needs attention')));

  const pageButtons = [];
  for (let p = 1; p <= totalPages; p += 1) {
    if (totalPages > 7 && p > 2 && p < totalPages - 1 && Math.abs(p - activityPage) > 1) {
      if (p === 3 || p === totalPages - 2) pageButtons.push(h('span', { class: 'muted' }, '…'));
      continue;
    }
    pageButtons.push(h('button', {
      type: 'button',
      class: 'page-btn' + (p === activityPage ? ' active' : ''),
      'aria-current': p === activityPage ? 'page' : 'false',
      onclick: () => {
        activityPage = p;
        renderActivityView(root);
        if (typeof window.scrollTo === 'function') window.scrollTo(0, 0);
      },
    }, String(p)));
  }

  setChildren(root,
    h('div', { class: 'page-head' },
      h('div', {},
        h('h1', {}, 'Activity'),
        h('p', {}, 'Paginated tool-call audit log. Stores action metadata only, never command output.'))),
    h('div', { class: 'activity-summary-bar' },
      h('div', { class: 'activity-summary-stats' },
        h('span', {}, 'Matching calls: ', h('strong', {}, String(total))),
        h('span', {}, 'Success rate: ', h('strong', {}, total ? successRate + '%' : '—')),
        h('span', {}, 'Blocked/denied: ', h('strong', {}, String(blocked)))),
      h('div', { class: 'activity-controls-right' },
        h('div', { class: 'page-size-wrap' },
          h('label', { for: 'activity-retention-select' }, 'Keep logs'),
          h('select', {
            id: 'activity-retention-select',
            class: 'select-input page-size-select',
            'aria-label': 'Activity retention period',
            onchange: async (e) => {
              const days = Number(e.target.value);
              e.target.disabled = true;
              try {
                const res = await api('/audit/retention', { body: { retention_days: days } });
                activityRetentionDays = res?.retention_days || days;
                const pruned = Number(res?.pruned || 0);
                toast('Activity retention set to ' + activityRetentionDays + ' days.' + (pruned ? ' Removed ' + pruned + ' older event(s).' : ''), 'success');
                await renderActivity(drawId);
              } catch (err) {
                toast('Could not update retention: ' + err.message, 'error');
                e.target.value = String(activityRetentionDays);
              } finally {
                e.target.disabled = false;
              }
            },
          },
          ...[7, 30, 90].map((days) => h('option', { value: String(days), selected: activityRetentionDays === days }, days + ' days')))),
        h('div', { class: 'page-size-wrap' },
          h('label', { for: 'page-size-select' }, 'Per page'),
          pageSelect))),
    h('div', { class: 'filter-bar' },
      makeFilter('client', 'AI app', 'Gemini, ChatGPT...'),
      makeFilter('device', 'Device', 'Oracle 3...'),
      makeFilter('tool', 'Action', 'start_process...'),
      statusSelect,
      h('button', {
        type: 'button',
        class: 'btn btn-secondary',
        disabled: !hasFilter,
        onclick: () => {
          activityFilters = { client: '', device: '', tool: '', status: '' };
          activityPage = 1;
          renderActivityView(root);
        },
      }, 'Clear')),
    pageRows.length
      ? h('div', { class: 'list-group activity-list' }, ...pageRows.map((entry) => {
        const clientName = friendlyClient(entry.client_id);
        return h('article', { class: 'list-row activity-card' },
          h('div', { class: 'row-left' },
            h('span', { class: 'row-icon', 'aria-hidden': 'true' }, svgIcon('terminal')),
            h('div', {},
              h('div', { class: 'device-title' }, h('code', {}, entry.tool || 'Action')),
              h('div', { class: 'meta-line' },
                h('span', { class: 'platform-badge-icon sm' }, platformIcon(clientName)),
                clientName,
                ' · ',
                entry.device_id || 'Device',
                ' · ',
                entry.error_code ? 'This action did not complete.' : 'Recorded result.'))),
          h('div', { class: 'row-right' },
            h('span', { class: 'badge ' + (entry.status === 'success' ? 'ok' : 'danger') }, entry.error_code || entry.status || 'unknown'),
            h('span', { class: 'meta-line' }, entry.timestamp ? new Date(entry.timestamp).toLocaleString() : '')));
      }))
      : h('div', { class: 'notice' }, svgIcon('info'), activityCache.length ? 'No activity matches your current filters.' : 'No activity yet.'),
    total
      ? h('div', { class: 'pagination-bar', 'aria-label': 'Activity pagination' },
        h('span', {}, 'Showing ', h('strong', {}, showingStart + '–' + showingEnd), ' of ', h('strong', {}, String(total))),
        h('div', { class: 'pagination-controls' },
          h('button', {
            type: 'button',
            class: 'page-btn',
            disabled: activityPage <= 1,
            'aria-label': 'Previous page',
            onclick: () => {
              activityPage = Math.max(1, activityPage - 1);
              renderActivityView(root);
              if (typeof window.scrollTo === 'function') window.scrollTo(0, 0);
            },
          }, svgIcon('chevLeft'), 'Prev'),
          ...pageButtons,
          h('button', {
            type: 'button',
            class: 'page-btn',
            disabled: activityPage >= totalPages,
            'aria-label': 'Next page',
            onclick: () => {
              activityPage = Math.min(totalPages, activityPage + 1);
              renderActivityView(root);
              if (typeof window.scrollTo === 'function') window.scrollTo(0, 0);
            },
          }, 'Next', svgIcon('chevRight'))))
      : null);
}

async function renderActivity(current = drawId) {
  const root = $('#tab-audit');
  const query = new URLSearchParams({ limit: '5000' });
  const [rows, retention] = await Promise.all([
    api('/audit?' + query.toString()),
    api('/audit/retention').catch(() => null),
  ]);
  if (current !== drawId || tab !== 'audit') return;
  if (retention && [7, 30, 90].includes(Number(retention.retention_days))) {
    activityRetentionDays = Number(retention.retention_days);
  }
  activityCache = Array.isArray(rows) ? rows : [];
  renderActivityView(root);
}

/* EVENT WIRING */
$('#login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const message = $('#login-msg');
  message.textContent = '';
  try {
    const result = await api('/login', { body: { code: $('#code').value.trim() } });
    csrf = result.csrf;
    showApp();
  } catch (error) {
    message.textContent = error.status === 429
      ? 'Too many attempts. Try again in ' + Math.ceil((error.data.retry_after || 60) / 60) + ' min.'
      : error.status === 401 ? 'Code not accepted.'
      : error.data?.error === 'bad origin' ? 'Open this page at the gateway’s configured address.'
      : 'Sign-in failed (' + error.message + ').';
    $('#code').value = '';
  }
});

$('#logout').addEventListener('click', async () => {
  try { await api('/logout', { body: {} }); } catch {}
  showLogin();
});

if ($('#brand-home')) {
  $('#brand-home').addEventListener('click', (event) => {
    if (!$('#app').hidden) {
      event.preventDefault();
      setTab('overview');
    }
  });
}

for (const btn of document.querySelectorAll('[data-theme-set]')) {
  btn.addEventListener('click', () => setTheme(btn.getAttribute('data-theme-set')));
}

for (const button of document.querySelectorAll('[role="tab"][data-tab]')) {
  button.addEventListener('click', () => setTab(button.dataset.tab));
  button.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const tabs = [...document.querySelectorAll('[role="tab"][data-tab]')];
    const current = tabs.indexOf(button);
    const next = event.key === 'Home' ? 0
      : event.key === 'End' ? tabs.length - 1
      : (current + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
    setTab(tabs[next].dataset.tab, true);
  });
}

for (const button of document.querySelectorAll('.mobile-tab[data-tab]')) {
  button.addEventListener('click', () => setTab(button.dataset.tab));
}

document.addEventListener('keydown', (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const tag = (document.activeElement && document.activeElement.tagName) || '';
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  if ($('#app').hidden) return;
  const map = { '1': 'overview', '2': 'access_devices', '3': 'approvals', '4': 'audit' };
  if (map[event.key]) setTab(map[event.key]);
});

initTheme();

(async () => {
  try {
    const session = await api('/session');
    if (session.authenticated) {
      csrf = session.csrf;
      showApp();
    } else {
      showLogin(session.enrolled);
    }
  } catch { showLogin(); }
})();
