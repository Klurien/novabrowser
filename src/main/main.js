'use strict';

const {
  app,
  BrowserWindow,
  WebContentsView,
  Menu,
  ipcMain,
  shell,
  session,
  dialog,
  nativeTheme,
  clipboard,
} = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs');
const http = require('http');
const { getDomain } = require('tldts');
const { Request } = require('@ghostery/adblocker-electron');
const { Store } = require('./store');
const { initAdBlocker } = require('./adblock');

app.setName('NovaBrowser');
if (process.platform === 'win32') app.setAppUserModelId('io.novafoundry.novabrowser');

const PARTITION = 'persist:novabrowser';
const UI_BG = '#0b0e14';
const IS_MAC = process.platform === 'darwin';
const IS_SMOKE = process.argv.includes('--smoke-test');
if (IS_SMOKE) {
  const smokeData = path.join(os.tmpdir(), 'novabrowser-smoke-profile');
  fs.mkdirSync(smokeData, { recursive: true });
  app.setPath('userData', smokeData);
}
const INTERNAL_PAGES = new Set(['newtab', 'settings', 'history', 'bookmarks']);
const INTERNAL_TITLES = {
  newtab: 'New Tab',
  settings: 'Settings',
  history: 'History',
  bookmarks: 'Bookmarks',
};

const SEARCH_ENGINES = {
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=' },
  brave: { name: 'Brave Search', url: 'https://search.brave.com/search?q=' },
  startpage: { name: 'Startpage', url: 'https://www.startpage.com/sp/search?query=' },
  google: { name: 'Google', url: 'https://www.google.com/search?q=' },
  bing: { name: 'Bing', url: 'https://www.bing.com/search?q=' },
};

const SENSITIVE_PERMISSIONS = new Set([
  'media',
  'geolocation',
  'notifications',
  'clipboard-read',
  'midi',
  'midiSysex',
  'display-capture',
]);

let win = null;
let store = null;
let tabSession = null;
let blocker = null;
let shieldsStatus = { ready: false, loading: true, error: null, source: null };
let tabs = new Map();
let webContentsToTab = new Map();
let activeTabId = null;
let tabSeq = 0;
let chromeHeight = 92;
let broadcastTimer = null;
let sleepTimer = null;
let quitting = false;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function activeTab() {
  return tabs.get(activeTabId) || null;
}

function domainOf(url) {
  try {
    const parsed = new URL(url);
    return getDomain(parsed.hostname) || parsed.hostname;
  } catch {
    return '';
  }
}

function hostnameOf(url) {
  try {
    return new URL(url).hostname || url;
  } catch {
    return url;
  }
}

function searchUrl(query) {
  const engine = SEARCH_ENGINES[store.settings.searchEngine] || SEARCH_ENGINES.duckduckgo;
  return engine.url + encodeURIComponent(query);
}

function normalizeInput(raw) {
  const input = String(raw || '').trim();
  if (!input) return null;

  if (/^nova:\/\//i.test(input)) {
    const page = input.replace(/^nova:\/\//i, '').replace(/\/+$/, '').toLowerCase();
    if (INTERNAL_PAGES.has(page)) return { internal: page };
  }

  if (/^https?:\/\//i.test(input)) return { url: input };

  // Any other scheme (mailto:, javascript:, file:, ...) is treated as a search
  // query. This prevents the omnibox from ever executing a dangerous scheme.
  if (/^[a-z][a-z0-9+.-]*:/i.test(input) && !/^[\w.-]+:\d+/.test(input)) {
    return { search: input };
  }

  const looksLikeLocalHost =
    /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(input);

  if (looksLikeLocalHost) return { url: `http://${input}` };

  const looksLikeHost =
    /^(localhost|(\d{1,3}\.){3}\d{1,3}|\[[0-9a-f:]+\])(:\d+)?(\/|$)/i.test(input) ||
    (!/\s/.test(input) && /^[^\s/]+\.[^\s/]{2,}/.test(input));

  if (looksLikeHost) return { url: `https://${input}` };
  return { search: input };
}

function browserUserAgent() {
  const chrome = process.versions.chrome || '130.0.0.0';
  let platformToken = 'X11; Linux x86_64';
  if (process.platform === 'win32') platformToken = 'Windows NT 10.0; Win64; x64';
  else if (process.platform === 'darwin') platformToken = 'Macintosh; Intel Mac OS X 10_15_7';
  else if (process.arch === 'arm64') platformToken = 'X11; Linux aarch64';
  return `Mozilla/5.0 (${platformToken}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
}

function deviceProfile() {
  const totalRamGb = Math.round((os.totalmem() / 1024 ** 3) * 10) / 10;
  const cpuCores = os.cpus().length;
  let profile = 'Balanced';
  if (totalRamGb < 8 || cpuCores <= 4) profile = 'Lite';
  else if (totalRamGb >= 16 && cpuCores >= 8) profile = 'Full';
  return { totalRamGb, freeRamGb: Math.round((os.freemem() / 1024 ** 3) * 10) / 10, cpuCores, profile, arch: os.arch() };
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function safeSend(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function scheduleBroadcast() {
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    if (win && !win.isDestroyed() && store) safeSend('nova:state', snapshot());
  }, 60);
}

function tabSummary(tab) {
  return {
    id: tab.id,
    title: tab.title || (tab.mode === 'internal' ? INTERNAL_TITLES[tab.internal] : tab.url),
    url: tab.mode === 'internal' ? `nova://${tab.internal}` : tab.url,
    mode: tab.mode,
    internal: tab.internal,
    favicon: tab.favicon || null,
    loading: Boolean(tab.loading),
    asleep: Boolean(tab.asleep),
    audible: Boolean(tab.audible),
    muted: Boolean(tab.muted),
    crashed: Boolean(tab.crashed),
    active: tab.id === activeTabId,
    canGoBack: Boolean(tab.canGoBack),
    canGoForward: Boolean(tab.canGoForward),
    secure: Boolean(tab.secure),
    blocked: tab.blocked || 0,
    domain: tab.domain || '',
    bookmarked: tab.mode === 'web' ? store.hasBookmark(tab.url) : false,
    zoom: tab.zoom || 1,
  };
}

function snapshot() {
  const active = activeTab();
  return {
    tabs: Array.from(tabs.values(), tabSummary),
    activeId: activeTabId,
    activeInternal: active && active.mode === 'internal' ? active.internal : null,
    activeMode: active ? active.mode : null,
    settings: {
      searchEngine: store.settings.searchEngine,
      shields: store.settings.shields,
      memorySaver: store.settings.memorySaver,
      sleepMinutes: store.settings.sleepMinutes,
      theme: store.settings.theme,
    },
    stats: {
      blocked: store.settings.stats.blocked,
      since: store.settings.stats.since,
      topSites: store.topSites(5),
      allowlistCount: store.data.allowlist.length,
    },
    allowlist: store.data.allowlist.slice(),
    shields: shieldsStatus,
    searchEngines: Object.fromEntries(
      Object.entries(SEARCH_ENGINES).map(([key, value]) => [key, value.name]),
    ),
    device: deviceProfile(),
    versions: {
      app: app.getVersion(),
      chrome: process.versions.chrome,
      electron: process.versions.electron,
      node: process.versions.node,
    },
    platform: process.platform,
    maximized: win ? win.isMaximized() : false,
    fullscreen: win ? win.isFullScreen() : false,
  };
}

// ---------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------

function createWindow() {
  if (IS_MAC && app.dock) {
    app.dock.setIcon(path.join(__dirname, '..', '..', 'assets', 'icon.png'));
  }
  win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 340,
    minHeight: 420,
    show: false,
    backgroundColor: UI_BG,
    title: 'NovaBrowser',
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
    ...(IS_MAC
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 16 } }
      : { frame: false }),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'ui.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });

  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  win.once('ready-to-show', () => win.show());
  win.on('resize', () => layoutActiveView());
  win.on('maximize', () => scheduleBroadcast());
  win.on('unmaximize', () => scheduleBroadcast());
  win.on('enter-full-screen', () => {
    layoutActiveView();
    scheduleBroadcast();
  });
  win.on('leave-full-screen', () => {
    layoutActiveView();
    scheduleBroadcast();
  });
  win.on('closed', () => {
    for (const tab of tabs.values()) {
      try {
        if (tab.view) tab.view.webContents.close();
      } catch {
        /* ignore */
      }
    }
    tabs.clear();
    webContentsToTab.clear();
    activeTabId = null;
    win = null;
  });

  win.webContents.on('did-finish-load', () => scheduleBroadcast());
  return win;
}

function layoutView(view, fullscreen = false) {
  if (!win || win.isDestroyed() || !view) return;
  const [width, height] = win.getContentSize();
  const y = fullscreen ? 0 : chromeHeight;
  view.setBounds({
    x: 0,
    y,
    width: Math.max(0, width),
    height: Math.max(0, height - y),
  });
}

function layoutActiveView() {
  if (!win || win.isDestroyed()) return;
  const active = activeTab();
  for (const tab of tabs.values()) {
    if (!tab.view) continue;
    const visible = Boolean(active && active.id === tab.id && tab.mode === 'web');
    layoutView(tab.view, Boolean(active && active.htmlFullscreen));
    tab.view.setVisible(visible);
  }
}

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

function ensureView(tab) {
  if (tab.view) return tab.view;
  const view = new WebContentsView({
    webPreferences: {
      partition: PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: true,
      backgroundThrottling: true,
      safeDialogs: true,
    },
  });
  tab.view = view;
  tab.webContentsId = view.webContents.id;
  webContentsToTab.set(tab.webContentsId, tab.id);
  win.contentView.addChildView(view);
  layoutView(view);
  view.setVisible(tab.id === activeTabId && tab.mode === 'web');
  wireTab(tab);
  return view;
}

function wireTab(tab) {
  const wc = tab.view.webContents;

  const updateNav = () => {
    try {
      tab.canGoBack = wc.navigationHistory.canGoBack();
      tab.canGoForward = wc.navigationHistory.canGoForward();
    } catch {
      tab.canGoBack = false;
      tab.canGoForward = false;
    }
    tab.audible = wc.isCurrentlyAudible();
  };

  wc.on('did-start-loading', () => {
    tab.loading = true;
    scheduleBroadcast();
  });

  wc.on('did-stop-loading', () => {
    tab.loading = false;
    updateNav();
    scheduleBroadcast();
  });

  wc.on('did-start-navigation', (_event, url, isInPlace, isMainFrame) => {
    if (!isMainFrame || isInPlace) return;
    tab.url = url;
    tab.domain = domainOf(url);
    tab.allowed = store.isAllowlisted(tab.domain);
    tab.blocked = 0;
    tab.favicon = null;
    tab.title = hostnameOf(url) || url;
    tab.secure = url.startsWith('https:');
    tab.loading = true;
    scheduleBroadcast();
  });

  wc.on('did-navigate', (_event, url, httpResponseCode) => {
    tab.url = url;
    tab.domain = domainOf(url);
    tab.allowed = store.isAllowlisted(tab.domain);
    tab.secure = url.startsWith('https:');
    updateNav();
    if (/^https?:/i.test(url)) {
      store.addHistory({ url, title: tab.title || url });
    }
    scheduleBroadcast();
  });

  wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
    if (!isMainFrame) return;
    tab.url = url;
    tab.domain = domainOf(url);
    tab.allowed = store.isAllowlisted(tab.domain);
    tab.secure = url.startsWith('https:');
    updateNav();
    scheduleBroadcast();
  });

  wc.on('page-title-updated', (_event, title) => {
    tab.title = title || tab.url;
    store.updateHistoryTitle(tab.url, tab.title);
    scheduleBroadcast();
  });

  wc.on('page-favicon-updated', (_event, favicons) => {
    tab.favicon = (favicons && favicons[0]) || null;
    scheduleBroadcast();
  });

  wc.on('media-started-playing', () => {
    tab.audible = true;
    scheduleBroadcast();
  });

  wc.on('media-paused', () => {
    tab.audible = wc.isCurrentlyAudible();
    scheduleBroadcast();
  });

  wc.on('render-process-gone', (_event, details) => {
    console.warn('[tab] renderer gone:', details.reason);
    tab.crashed = true;
    tab.loading = false;
    tab.title = 'Page crashed';
    scheduleBroadcast();
  });

  wc.on('enter-html-full-screen', () => {
    tab.htmlFullscreen = true;
    layoutActiveView();
    scheduleBroadcast();
  });

  wc.on('leave-html-full-screen', () => {
    tab.htmlFullscreen = false;
    layoutActiveView();
    scheduleBroadcast();
  });

  wc.setWindowOpenHandler((details) => {
    if (/^https?:/i.test(details.url)) {
      // OAuth / popup flows need a real window with an opener.
      if (details.disposition === 'new-window' || details.features) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: 540,
            height: 720,
            autoHideMenuBar: true,
            backgroundColor: '#ffffff',
            webPreferences: {
              partition: PARTITION,
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true,
            },
          },
        };
      }
      createTab({ url: details.url });
    } else if (/^(mailto|tel):/i.test(details.url)) {
      shell.openExternal(details.url).catch(() => {});
    }
    return { action: 'deny' };
  });

  wc.on('will-navigate', (event, url) => {
    let protocol = '';
    try {
      protocol = new URL(url).protocol;
    } catch {
      /* ignore */
    }
    if (!['http:', 'https:', 'about:'].includes(protocol)) {
      event.preventDefault();
      if (protocol === 'mailto:' || protocol === 'tel:') {
        shell.openExternal(url).catch(() => {});
      }
    }
  });

  wc.on('context-menu', (_event, params) => showContextMenu(tab, params));
  wc.on('before-input-event', (event, input) => {
    if (handleShortcut(input)) event.preventDefault();
  });

  wc.on('destroyed', () => {
    if (tab.webContentsId) webContentsToTab.delete(tab.webContentsId);
  });
}

function createTab({ url = null, internal = 'newtab', activate = true } = {}) {
  const id = ++tabSeq;
  const isInternal = !url;

  if (isInternal && !INTERNAL_PAGES.has(internal)) internal = 'newtab';

  const tab = {
    id,
    mode: isInternal ? 'internal' : 'web',
    internal: isInternal ? internal : null,
    title: isInternal ? INTERNAL_TITLES[internal] : url,
    url: isInternal ? `nova://${internal}` : url,
    domain: isInternal ? '' : domainOf(url),
    favicon: null,
    loading: false,
    asleep: false,
    audible: false,
    muted: false,
    crashed: false,
    secure: !isInternal && String(url).startsWith('https:'),
    canGoBack: false,
    canGoForward: false,
    blocked: 0,
    zoom: 1,
    lastActive: Date.now(),
    htmlFullscreen: false,
    view: null,
    webContentsId: null,
  };
  tab.allowed = isInternal ? false : store.isAllowlisted(tab.domain);
  tabs.set(id, tab);

  if (activate) activeTabId = id;

  if (!isInternal) {
    ensureView(tab);
    loadTab(tab, url, { history: false });
  }

  if (activate) {
    activateTab(id);
    if (isInternal) safeSend('nova:command', { type: 'focus-newtab' });
  } else {
    scheduleBroadcast();
  }
  return id;
}

function activateTab(id) {
  const tab = tabs.get(id);
  if (!tab) return;

  if (tab.asleep) wakeTab(tab);
  activeTabId = id;
  tab.lastActive = Date.now();

  for (const other of tabs.values()) {
    if (other.view) other.view.setVisible(other.id === id && other.mode === 'web');
  }
  layoutActiveView();
  scheduleBroadcast();

  if (tab.mode === 'internal') {
    safeSend('nova:command', { type: 'focus-newtab' });
  } else if (tab.view) {
    tab.view.webContents.focus();
  }
}

function closeTab(id) {
  const tab = tabs.get(id);
  if (!tab) return;
  const orderedBefore = Array.from(tabs.values());
  const closeIndex = orderedBefore.findIndex((item) => item.id === id);
  tabs.delete(id);
  if (tab.webContentsId) webContentsToTab.delete(tab.webContentsId);
  if (tab.view) {
    try {
      win.contentView.removeChildView(tab.view);
      tab.view.webContents.close();
    } catch {
      /* ignore */
    }
  }

  if (activeTabId === id) {
    const remaining = Array.from(tabs.values());
    if (remaining.length === 0) {
      activeTabId = null;
      createTab({ internal: 'newtab' });
      return;
    }
    const neighbor = remaining[Math.min(closeIndex, remaining.length - 1)] || remaining[remaining.length - 1];
    activeTabId = neighbor.id;
    activateTab(neighbor.id);
  } else {
    scheduleBroadcast();
  }
}

function cycleTab(direction = 1) {
  const ordered = Array.from(tabs.keys());
  if (ordered.length < 2) return;
  const index = ordered.indexOf(activeTabId);
  const next = (index + direction + ordered.length) % ordered.length;
  activateTab(ordered[next]);
}

function selectTabIndex(index) {
  const ordered = Array.from(tabs.keys());
  if (!ordered.length) return;
  if (index === 8) return activateTab(ordered[ordered.length - 1]);
  if (index < ordered.length) activateTab(ordered[index]);
}

function loadTab(tab, url, { history = true } = {}) {
  if (!url) return;
  tab.mode = 'web';
  tab.internal = null;
  tab.url = url;
  tab.domain = domainOf(url);
  tab.allowed = store.isAllowlisted(tab.domain);
  tab.secure = url.startsWith('https:');
  tab.blocked = 0;
  tab.loading = true;
  tab.crashed = false;
  tab.asleep = false;
  tab.favicon = null;
  tab.title = hostnameOf(url) || url;
  ensureView(tab);
  layoutActiveView();
  tab.view.webContents.loadURL(url).catch(() => {
    /* aborted navigations are normal */
  });
  scheduleBroadcast();
}

function openInternal(page) {
  if (!INTERNAL_PAGES.has(page)) return;
  for (const tab of tabs.values()) {
    if (tab.mode === 'internal' && tab.internal === page) {
      activateTab(tab.id);
      return;
    }
  }
  createTab({ internal: page });
}

function openInternalInTab(tab, page) {
  if (!INTERNAL_PAGES.has(page)) return;
  if (tab.view) {
    try {
      win.contentView.removeChildView(tab.view);
      if (tab.webContentsId) webContentsToTab.delete(tab.webContentsId);
      tab.view.webContents.close();
    } catch {
      /* ignore */
    }
  }
  tab.view = null;
  tab.webContentsId = null;
  tab.mode = 'internal';
  tab.internal = page;
  tab.title = INTERNAL_TITLES[page];
  tab.url = `nova://${page}`;
  tab.domain = '';
  tab.allowed = false;
  tab.favicon = null;
  tab.loading = false;
  tab.asleep = false;
  tab.crashed = false;
  tab.blocked = 0;
  activeTabId = tab.id;
  layoutActiveView();
  scheduleBroadcast();
  safeSend('nova:command', { type: 'focus-newtab' });
}

function navigateActive(raw) {
  const tab = activeTab();
  if (!tab) return;
  const parsed = normalizeInput(raw);
  if (!parsed) return;
  if (parsed.internal) {
    openInternalInTab(tab, parsed.internal);
    return;
  }
  const url = parsed.url || searchUrl(parsed.search);
  loadTab(tab, url);
  if (tab.view) tab.view.webContents.focus();
}

function reloadActive() {
  const tab = activeTab();
  if (!tab || tab.mode !== 'web') return;
  if (tab.asleep) {
    wakeTab(tab);
    return;
  }
  if (tab.loading) tab.view?.webContents.stop();
  else tab.view?.webContents.reload();
}

function goBack() {
  const tab = activeTab();
  if (tab?.view) {
    try {
      tab.view.webContents.navigationHistory.goBack();
    } catch {
      /* ignore */
    }
  }
}

function goForward() {
  const tab = activeTab();
  if (tab?.view) {
    try {
      tab.view.webContents.navigationHistory.goForward();
    } catch {
      /* ignore */
    }
  }
}

function setZoom(factor) {
  const tab = activeTab();
  if (!tab || !tab.view) return;
  tab.zoom = Math.min(5, Math.max(0.25, Math.round(factor * 100) / 100));
  tab.view.webContents.setZoomFactor(tab.zoom);
  scheduleBroadcast();
}

function changeZoom(delta) {
  const tab = activeTab();
  if (!tab) return;
  setZoom((tab.zoom || 1) + delta);
}

function toggleBookmark() {
  const tab = activeTab();
  if (!tab || tab.mode !== 'web' || !/^https?:/i.test(tab.url)) return;
  const added = store.toggleBookmark({ url: tab.url, title: tab.title });
  safeSend('nova:command', {
    type: 'toast',
    tone: added ? 'success' : 'info',
    text: added ? 'Bookmark added' : 'Bookmark removed',
    detail: tab.title,
  });
  scheduleBroadcast();
  return added;
}

function toggleMute(id) {
  const tab = tabs.get(id);
  if (!tab?.view) return;
  tab.muted = !tab.muted;
  tab.view.webContents.setAudioMuted(tab.muted);
  scheduleBroadcast();
}

// ---------------------------------------------------------------------------
// Memory saver
// ---------------------------------------------------------------------------

function sleepTab(tab) {
  if (!tab || !tab.view || tab.id === activeTabId) return false;
  const wc = tab.view.webContents;
  if (wc.isCurrentlyAudible() || wc.isDevToolsOpened()) return false;
  tab.savedUrl = wc.getURL() || tab.url;
  tab.savedTitle = tab.title;
  tab.savedFavicon = tab.favicon;
  try {
    if (tab.webContentsId) webContentsToTab.delete(tab.webContentsId);
    win.contentView.removeChildView(tab.view);
    tab.view.webContents.close();
  } catch {
    /* ignore */
  }
  tab.view = null;
  tab.webContentsId = null;
  tab.asleep = true;
  tab.loading = false;
  tab.audible = false;
  tab.canGoBack = false;
  tab.canGoForward = false;
  scheduleBroadcast();
  return true;
}

function wakeTab(tab) {
  if (!tab || tab.mode !== 'web') return;
  tab.asleep = false;
  ensureView(tab);
  layoutActiveView();
  const url = tab.savedUrl || tab.url;
  tab.title = tab.savedTitle || tab.title;
  tab.favicon = tab.savedFavicon || tab.favicon;
  loadTab(tab, url);
}

function maybeSleepTabs() {
  if (!store?.settings.memorySaver) return;
  const minutes = Number(store.settings.sleepMinutes) || 0;
  if (minutes <= 0) return;
  const cutoff = Date.now() - minutes * 60 * 1000;
  const candidates = Array.from(tabs.values()).filter(
    (tab) =>
      tab.mode === 'web' &&
      tab.view &&
      tab.id !== activeTabId &&
      !tab.loading &&
      tab.view.webContents.isCurrentlyAudible() === false &&
      tab.lastActive < cutoff,
  );
  for (const tab of candidates) sleepTab(tab);
}

function sleepBackgroundTabs() {
  let count = 0;
  for (const tab of tabs.values()) {
    if (tab.id !== activeTabId && sleepTab(tab)) count += 1;
  }
  if (count > 0) {
    safeSend('nova:command', { type: 'toast', tone: 'info', text: `Slept ${count} background tab${count === 1 ? '' : 's'}` });
  }
  scheduleBroadcast();
}

// ---------------------------------------------------------------------------
// Shields
// ---------------------------------------------------------------------------

function isBypassed(webContentsId) {
  if (!store?.settings.shields) return true;
  const tabId = webContentsToTab.get(webContentsId);
  const tab = tabId ? tabs.get(tabId) : null;
  if (!tab) return false;
  return Boolean(tab.allowed);
}

function handleBlocked(webContentsId, url) {
  const tabId = webContentsToTab.get(webContentsId);
  const tab = tabId ? tabs.get(tabId) : null;
  if (tab) {
    tab.blocked = (tab.blocked || 0) + 1;
  }
  const domain = tab?.domain || domainOf(url);
  store.bumpBlocked(domain, 1);
  if (process.env.NOVA_DEBUG_SHIELDS === '1') {
    console.log(
      '[shields:count]',
      webContentsId,
      'tab',
      tab ? tab.id : 'none',
      'tabBlocked',
      tab ? tab.blocked : 0,
      'global',
      store.settings.stats.blocked,
    );
  }
  scheduleBroadcast();
}

async function initShields() {
  shieldsStatus = { ready: false, loading: true, error: null, source: null };
  scheduleBroadcast();
  try {
    blocker = await initAdBlocker({
      cachePath: path.join(app.getPath('userData'), 'adblock-engine.bin'),
      tabSession,
      bypass: isBypassed,
      onBlocked: handleBlocked,
      onStatus: (status) => {
        shieldsStatus = { ...status, loading: false };
        scheduleBroadcast();
      },
    });
  } catch (err) {
    shieldsStatus = { ready: false, loading: false, error: err.message, source: null };
    scheduleBroadcast();
  }
}

async function reloadShields() {
  try {
    if (blocker) {
      blocker.disableBlockingInSession(tabSession);
      blocker = null;
    }
  } catch {
    /* ignore */
  }
  await initShields();
}

function activeDomain() {
  const tab = activeTab();
  if (!tab || tab.mode !== 'web') return '';
  return tab.domain || domainOf(tab.url);
}

function toggleSiteShields() {
  const domain = activeDomain();
  if (!domain) return null;
  const allowlisted = !store.isAllowlisted(domain);
  store.setAllowlisted(domain, allowlisted);
  const tab = activeTab();
  if (tab) {
    tab.allowed = allowlisted;
    tab.blocked = 0;
    if (tab.view) tab.view.webContents.reload();
  }
  scheduleBroadcast();
  return { domain, allowlisted };
}

// ---------------------------------------------------------------------------
// Permissions, downloads, context menu
// ---------------------------------------------------------------------------

function wireSession() {
  tabSession.setUserAgent(browserUserAgent());

  tabSession.setPermissionRequestHandler(async (wc, permission, callback, details) => {
    const origin = details?.requestingUrl || wc.getURL();
    let host = origin;
    try {
      host = new URL(origin).hostname;
    } catch {
      /* ignore */
    }
    if (permission === 'fullscreen' || permission === 'clipboard-sanitized-write') {
      callback(true);
      return;
    }
    if (!SENSITIVE_PERMISSIONS.has(permission)) {
      callback(false);
      return;
    }
    try {
      const { response } = await dialog.showMessageBox(win, {
        type: 'question',
        buttons: ['Block', 'Allow'],
        defaultId: 0,
        cancelId: 0,
        title: 'Permission request',
        message: `${host} wants to use ${permission.replace(/-/g, ' ')}`,
        detail: 'NovaBrowser lets you decide per request. You can block and the site will keep working.',
      });
      callback(response === 1);
    } catch {
      callback(false);
    }
  });

  tabSession.setPermissionCheckHandler((_wc, permission) => {
    if (permission === 'fullscreen' || permission === 'clipboard-sanitized-write') return true;
    // Sensitive permissions still go through the request handler, which prompts.
    if (SENSITIVE_PERMISSIONS.has(permission)) return true;
    return false;
  });

  tabSession.on('will-download', (_event, item) => {
    const name = item.getFilename();
    safeSend('nova:command', {
      type: 'toast',
      tone: 'info',
      text: `Downloading ${name}`,
      detail: item.getTotalBytes() > 0 ? `${Math.round(item.getTotalBytes() / 1024)} KB` : '',
      timeout: 4000,
    });
    item.once('done', (_e, state) => {
      safeSend('nova:command', {
        type: 'toast',
        tone: state === 'completed' ? 'success' : 'error',
        text: state === 'completed' ? `Downloaded ${name}` : `Download failed: ${name}`,
        detail: state === 'completed' ? 'Saved to your Downloads folder' : state,
        timeout: 6000,
      });
    });
  });
}

function showContextMenu(tab, params) {
  const wc = tab.view?.webContents;
  if (!wc) return;
  const items = [];

  if (params.linkURL) {
    items.push(
      { label: 'Open link in new tab', click: () => createTab({ url: params.linkURL }) },
      { label: 'Copy link address', click: () => clipboard.writeText(params.linkURL) },
      { type: 'separator' },
    );
  }

  if (params.mediaType === 'image' && params.srcURL) {
    items.push(
      { label: 'Open image in new tab', click: () => createTab({ url: params.srcURL }) },
      { label: 'Copy image address', click: () => clipboard.writeText(params.srcURL) },
      { type: 'separator' },
    );
  }

  if (params.isEditable) {
    items.push(
      { role: 'undo' },
      { role: 'redo' },
      { type: 'separator' },
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
      { role: 'selectAll' },
      { type: 'separator' },
    );
  } else if (params.selectionText) {
    items.push({ role: 'copy' }, { type: 'separator' });
  }

  items.push(
    {
      label: 'Back',
      enabled: Boolean(tab.canGoBack),
      click: () => {
        try {
          wc.navigationHistory.goBack();
        } catch {
          /* ignore */
        }
      },
    },
    {
      label: 'Forward',
      enabled: Boolean(tab.canGoForward),
      click: () => {
        try {
          wc.navigationHistory.goForward();
        } catch {
          /* ignore */
        }
      },
    },
    { label: 'Reload', click: () => wc.reload() },
    { type: 'separator' },
    { label: 'Inspect element', click: () => wc.inspectElement(params.x, params.y) },
  );

  Menu.buildFromTemplate(items).popup({ window: win });
}

// ---------------------------------------------------------------------------
// Keyboard shortcuts (content area)
// ---------------------------------------------------------------------------

function handleShortcut(input) {
  if (!input || input.type !== 'keyDown') return false;
  const key = String(input.key || '').toLowerCase();
  const mod = input.control || input.meta;
  const shift = input.shift;

  if (mod && key === 't') return createTab({}) !== null;
  if (mod && key === 'w') {
    if (activeTabId) closeTab(activeTabId);
    return true;
  }
  if (mod && key === 'l') {
    safeSend('nova:command', { type: 'focus-url' });
    return true;
  }
  if ((mod && key === 'r') || key === 'f5') {
    reloadActive();
    return true;
  }
  if (input.alt && key === 'arrowleft') {
    goBack();
    return true;
  }
  if (input.alt && key === 'arrowright') {
    goForward();
    return true;
  }
  if (mod && key === 'tab') {
    cycleTab(shift ? -1 : 1);
    return true;
  }
  if (mod && /^[1-9]$/.test(key)) {
    selectTabIndex(Number(key) - 1);
    return true;
  }
  if (mod && (key === '=' || key === '+')) {
    changeZoom(0.1);
    return true;
  }
  if (mod && key === '-') {
    changeZoom(-0.1);
    return true;
  }
  if (mod && key === '0') {
    setZoom(1);
    return true;
  }
  if (key === 'f11') {
    win.setFullScreen(!win.isFullScreen());
    return true;
  }
  if (key === 'f12' || (mod && shift && key === 'i')) {
    const tab = activeTab();
    if (tab?.view) tab.view.webContents.toggleDevTools();
    return true;
  }
  if (mod && key === 'd') {
    toggleBookmark();
    return true;
  }
  if (mod && key === 'h') {
    openInternal('history');
    return true;
  }
  if (mod && shift && key === 'o') {
    openInternal('bookmarks');
    return true;
  }
  if (mod && shift && key === 'delete') {
    openInternal('history');
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

function registerIpc() {
  const handle = (channel, fn) => {
    ipcMain.handle(channel, async (event, ...args) => {
      if (!win || event.sender !== win.webContents) return null;
      return fn(...args);
    });
  };

  const on = (channel, fn) => {
    ipcMain.on(channel, (event, ...args) => {
      if (!win || event.sender !== win.webContents) return;
      fn(...args);
    });
  };

  handle('nova:sync', () => snapshot());
  handle('nova:tab:create', (options = {}) => {
    if (options && options.internal) return createTab({ internal: String(options.internal) });
    if (options && options.url) return createTab({ url: String(options.url) });
    return createTab({ internal: 'newtab' });
  });
  handle('nova:tab:close', (id) => closeTab(Number(id)));
  handle('nova:tab:activate', (id) => activateTab(Number(id)));
  handle('nova:tab:cycle', (direction) => cycleTab(direction === -1 ? -1 : 1));
  handle('nova:tab:mute', (id) => toggleMute(Number(id)));
  handle('nova:tab:sleep', (id) => sleepTab(tabs.get(Number(id))));

  handle('nova:nav:go', (input) => navigateActive(input));
  handle('nova:nav:back', () => goBack());
  handle('nova:nav:forward', () => goForward());
  handle('nova:nav:reload', () => reloadActive());
  handle('nova:nav:stop', () => activeTab()?.view?.webContents.stop());
  handle('nova:nav:home', () => openInternal('newtab'));
  handle('nova:nav:internal', (page) => openInternal(String(page)));

  handle('nova:zoom:change', (delta) => changeZoom(Number(delta) || 0));
  handle('nova:zoom:set', (value) => setZoom(Number(value) || 1));
  handle('nova:zoom:reset', () => setZoom(1));

  handle('nova:bookmark:toggle', () => toggleBookmark());
  handle('nova:bookmark:list', () => store.listBookmarks());
  handle('nova:bookmark:remove', (url) => {
    store.removeBookmark(String(url));
    scheduleBroadcast();
  });

  handle('nova:history:list', (query) => store.listHistory(String(query || '')));
  handle('nova:history:clear', () => {
    store.clearHistory();
    safeSend('nova:command', { type: 'toast', tone: 'info', text: 'History cleared' });
  });
  handle('nova:history:remove', (url, time) => {
    store.removeHistory(String(url), time);
  });

  handle('nova:shields:toggle-site', () => toggleSiteShields());
  handle('nova:shields:set-site', ({ domain, allowlisted }) => {
    const safeDomain = String(domain || '').slice(0, 255);
    if (!/^[a-z0-9.-]+$/i.test(safeDomain)) return null;
    store.setAllowlisted(safeDomain, Boolean(allowlisted));
    for (const tab of tabs.values()) {
      if (tab.mode === 'web' && tab.domain === safeDomain) tab.allowed = Boolean(allowlisted);
    }
    scheduleBroadcast();
    return snapshot();
  });
  handle('nova:shields:reload', () => reloadShields());

  handle('nova:settings:set', (key, value) => {
    if (key === 'searchEngine') {
      if (!SEARCH_ENGINES[value]) return snapshot();
      store.setSetting(key, value);
    } else if (key === 'shields' || key === 'memorySaver') {
      store.setSetting(key, Boolean(value));
    } else if (key === 'sleepMinutes') {
      const minutes = Number(value);
      if (![0, 5, 10, 20, 30, 60].includes(minutes)) return snapshot();
      store.setSetting(key, minutes);
    } else if (key === 'theme') {
      if (!['system', 'dark', 'light'].includes(value)) return snapshot();
      store.setSetting(key, value);
      nativeTheme.themeSource = value;
    }
    scheduleBroadcast();
    return snapshot();
  });

  handle('nova:settings:reset-stats', () => {
    store.resetStats();
    for (const tab of tabs.values()) tab.blocked = 0;
    scheduleBroadcast();
    return snapshot();
  });

  handle('nova:perf:sleep-background', () => sleepBackgroundTabs());

  handle('nova:window:minimize', () => win.minimize());
  handle('nova:window:maximize', () => {
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  handle('nova:window:close', () => win.close());
  handle('nova:window:fullscreen', () => win.setFullScreen(!win.isFullScreen()));

  handle('nova:shell:open-external', (url) => {
    if (/^https?:\/\//i.test(String(url))) shell.openExternal(String(url));
  });

  handle('nova:devtools', () => {
    const tab = activeTab();
    if (tab?.view) tab.view.webContents.toggleDevTools();
    else win.webContents.toggleDevTools();
  });

  handle('nova:downloads:open-folder', () => shell.openPath(app.getPath('downloads')));
  handle('nova:app:quit', () => app.quit());

  on('nova:ui:chrome-height', (height) => {
    const value = Number(height);
    if (Number.isFinite(value) && value > 30 && value < 200) {
      chromeHeight = Math.round(value);
      layoutActiveView();
    }
  });

  on('nova:ui:ready', () => {
    safeSend('nova:state', snapshot());
  });
}

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------

function installMenu() {
  if (!IS_MAC) {
    Menu.setApplicationMenu(null);
    return;
  }
  const template = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'close' }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function bootstrap() {
  store = await new Store(path.join(app.getPath('userData'), 'nova-store.json')).load();
  nativeTheme.themeSource = store.settings.theme || 'system';

  tabSession = session.fromPartition(PARTITION);
  wireSession();

  installMenu();
  registerIpc();
  createWindow();
  createTab({ internal: 'newtab' });

  initShields().catch((err) => console.warn('[shields] init failed:', err));

  sleepTimer = setInterval(maybeSleepTabs, 30000);
  sleepTimer.unref?.();

  if (IS_SMOKE) runSmokeTest().catch((err) => {
    console.error('SMOKE ERROR', err);
    app.exit(1);
  });
}

async function waitForUrl(wc, prefix, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    let url = '';
    try {
      url = wc.getURL();
    } catch {
      /* destroyed */
    }
    if (url.startsWith(prefix) && !wc.isLoading()) return true;
    await delay(120);
  }
  return false;
}

async function waitForTabUrl(tab, prefix, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (tab.view) {
      try {
        const wc = tab.view.webContents;
        if (wc.getURL().startsWith(prefix) && !wc.isLoading()) return true;
      } catch {
        /* view still being created */
      }
    }
    await delay(120);
  }
  return false;
}

async function runSmokeTest() {
  await delay(1600);
  const chromeShot = await win.webContents.capturePage();
  fs.mkdirSync('/tmp/novabrowser-smoke', { recursive: true });
  fs.writeFileSync('/tmp/novabrowser-smoke/newtab.png', chromeShot.toPNG());

  const uiState = await win.webContents.executeJavaScript(
    `({ tabs: document.querySelectorAll('.tab').length, omnibox: Boolean(document.querySelector('#omnibox')), title: document.title })`,
  );

  // Menu + settings page render checks.
  await win.webContents.executeJavaScript(`document.querySelector('#menu-btn').click(); true`);
  await delay(250);
  fs.writeFileSync('/tmp/novabrowser-smoke/menu.png', (await win.webContents.capturePage()).toPNG());
  await win.webContents.executeJavaScript(`document.querySelector('#menu-btn').click(); true`);

  openInternal('settings');
  await delay(600);
  const settingsState = await win.webContents.executeJavaScript(
    `({ visible: !document.querySelector('#settings').hidden, engineOptions: document.querySelectorAll('#set-engine option').length, device: document.querySelector('#device-badge').textContent })`,
  );
  fs.writeFileSync('/tmp/novabrowser-smoke/settings.png', (await win.webContents.capturePage()).toPNG());
  if (activeTab()?.internal === 'settings') closeTab(activeTabId);
  await delay(300);

  // Give the shields engine time to load the prebuilt lists (first run may download).
  for (let i = 0; i < 80 && !shieldsStatus.ready && !shieldsStatus.error; i += 1) {
    await delay(250);
  }

  let engineBlocks = false;
  let engineError = shieldsStatus.error || null;
  try {
    if (blocker) {
      const result = blocker.match(
        Request.fromRawDetails({
          url: 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js',
          type: 'script',
          sourceUrl: 'https://example.com/',
        }),
      );
      engineBlocks = Boolean(result && result.match);
    }
  } catch (err) {
    engineError = err.message;
  }

  let server = null;
  let fixtureLoaded = false;
  let fixtureBlocked = 0;
  let fixtureStats = 0;
  let pageLoaded = false;
  let pageTitle = '';
  let pageShotPath = '';
  let shieldsState = null;
  let fixtureFinalUrl = '';
  let pageFinalUrl = '';
  let omniboxAfter = '';
  const baselineBlocked = store.settings.stats.blocked;
  const tab = activeTab();

  const submitOmnibox = async (value) => {
    await win.webContents.executeJavaScript(
      `(() => {
        const input = document.querySelector('#omnibox');
        input.value = ${JSON.stringify(value)};
        document.querySelector('#omnibox-form').requestSubmit();
        return true;
      })()`,
    );
  };

  try {
    const fixture = fs.readFileSync(path.join(__dirname, '..', '..', 'test', 'fixture.html'), 'utf8');
    server = http.createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(fixture);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const fixtureUrl = `http://127.0.0.1:${port}/`;

    // Exercise the real user path: type in the omnibox and submit the form.
    await submitOmnibox(fixtureUrl);
    fixtureLoaded = await waitForTabUrl(tab, fixtureUrl, 12000);
    fixtureFinalUrl = tab.view ? tab.view.webContents.getURL() : '';
    await delay(2500);
    fixtureBlocked = tab?.blocked || 0;
    fixtureStats = store.settings.stats.blocked - baselineBlocked;
  } finally {
    if (server) server.close();
  }

  if (fixtureLoaded) {
    // Typing a bare host should normalize to https:// and navigate.
    await submitOmnibox('example.com');
    pageLoaded = await waitForTabUrl(tab, 'https://example.com/', 15000);
    if (pageLoaded && tab.view) {
      pageFinalUrl = tab.view.webContents.getURL();
      pageTitle = await tab.view.webContents.executeJavaScript('document.title').catch(() => '');
      await delay(600);
      omniboxAfter = await win.webContents.executeJavaScript(`document.querySelector('#omnibox').value`);
      const pageShot = await tab.view.webContents.capturePage();
      pageShotPath = '/tmp/novabrowser-smoke/page.png';
      fs.writeFileSync(pageShotPath, pageShot.toPNG());

      await win.webContents.executeJavaScript(`document.querySelector('#site-shield').click(); true`);
      await delay(300);
      shieldsState = await win.webContents.executeJavaScript(
        `({ visible: !document.querySelector('#shields-popover').hidden, domain: document.querySelector('#sh-domain').textContent, toggle: document.querySelector('#sh-toggle').checked })`,
      );
      fs.writeFileSync('/tmp/novabrowser-smoke/shields.png', (await win.webContents.capturePage()).toPNG());
      await win.webContents.executeJavaScript(`document.querySelector('#sh-close').click(); true`);
    }
  }

  const result = {
    app: 'NovaBrowser',
    chrome: process.versions.chrome,
    electron: process.versions.electron,
    uiState,
    settingsState,
    shieldsState,
    shieldsReady: shieldsStatus.ready,
    shieldsSource: shieldsStatus.source,
    engineBlocksAdUrl: engineBlocks,
    engineError,
    fixtureLoaded,
    fixtureFinalUrl,
    fixtureBlockedRequests: fixtureBlocked,
    globalBlockedRequests: fixtureStats,
    pageLoaded,
    pageFinalUrl,
    omniboxAfter,
    pageTitle,
    screenshots: ['/tmp/novabrowser-smoke/newtab.png', pageShotPath].filter(Boolean),
  };
  console.log('SMOKE_RESULT ' + JSON.stringify(result));
  await store.flush().catch(() => {});
  const ok = Boolean(
    uiState.tabs >= 1 &&
      uiState.omnibox &&
      settingsState?.visible &&
      settingsState?.engineOptions >= 5 &&
      shieldsState?.visible &&
      shieldsState?.domain === 'example.com' &&
      shieldsStatus.ready &&
      engineBlocks &&
      fixtureLoaded &&
      fixtureBlocked > 0 &&
      pageLoaded &&
      pageFinalUrl === 'https://example.com/',
  );
  app.exit(ok ? 0 : 1);
}

// ---------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  app.whenReady().then(bootstrap).catch((err) => {
    console.error('Failed to start NovaBrowser:', err);
    app.exit(1);
  });

  app.on('activate', () => {
    if (!win) {
      createWindow();
      createTab({ internal: 'newtab' });
    }
  });

  app.on('window-all-closed', () => {
    if (!IS_MAC) app.quit();
  });

  app.on('before-quit', (event) => {
    if (quitting) return;
    if (!store) return;
    event.preventDefault();
    quitting = true;
    if (sleepTimer) clearInterval(sleepTimer);
    store.flush().finally(() => app.quit());
  });
}
