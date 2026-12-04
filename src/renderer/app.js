'use strict';

(() => {
  const nova = window.nova;
  if (!nova) {
    console.error('NovaBrowser preload API missing');
    return;
  }

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  const QUICK_LINKS = [
    { name: 'GitHub', url: 'https://github.com', color: '#6e40c9', label: 'GH' },
    { name: 'YouTube', url: 'https://youtube.com', color: '#e5484d', label: 'YT' },
    { name: 'Wikipedia', url: 'https://wikipedia.org', color: '#5c6773', label: 'W' },
    { name: 'Reddit', url: 'https://reddit.com', color: '#f26d3d', label: 'R' },
    { name: 'Hacker News', url: 'https://news.ycombinator.com', color: '#f59f00', label: 'HN' },
    { name: 'Stack Overflow', url: 'https://stackoverflow.com', color: '#e8930c', label: 'SO' },
    { name: 'MDN', url: 'https://developer.mozilla.org', color: '#3b82f6', label: 'MDN' },
    { name: 'Archive', url: 'https://archive.org', color: '#22b8cf', label: 'IA' },
  ];

  const COLORS = ['#7c6bff', '#22b8cf', '#f59f00', '#f06595', '#51cf66', '#ff6b6b', '#845ef7', '#339af0'];

  let state = null;
  let currentInternal = null;
  let historyTimer = null;
  let historyToken = 0;
  let menuOpen = false;
  let shieldsOpen = false;

  const body = document.body;
  const chrome = $('#chrome');
  const tabsEl = $('#tabs');
  const omnibox = $('#omnibox');
  const omniboxForm = $('#omnibox-form');
  const newtabSearch = $('#nt-search');
  const newtabInput = $('#nt-search-input');
  const backBtn = $('#back');
  const forwardBtn = $('#forward');
  const reloadBtn = $('#reload');
  const shieldBtn = $('#site-shield');
  const shieldCount = $('#shield-count');
  const security = $('#security');
  const starBtn = $('#bookmark-star');
  const menuBtn = $('#menu-btn');
  const shieldsPop = $('#shields-popover');
  const menuPop = $('#menu-popover');
  const shToggle = $('#sh-toggle');
  const historySearch = $('#history-search');

  const tabElements = new Map();
  const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');

  // --------------------------------------------------------------------- //
  // Utilities
  // --------------------------------------------------------------------- //

  function escapeSelector(value) {
    return String(value).replace(/[^a-zA-Z0-9_-]/g, '');
  }

  function hashString(value) {
    let hash = 0;
    for (let i = 0; i < value.length; i += 1) {
      hash = (hash << 5) - hash + value.charCodeAt(i);
      hash |= 0;
    }
    return Math.abs(hash);
  }

  function colorFor(value) {
    return COLORS[hashString(String(value || 'nova')) % COLORS.length];
  }

  function initialFor(value) {
    const clean = String(value || '?')
      .replace(/^https?:\/\//i, '')
      .replace(/^www\./i, '');
    return (clean.charAt(0) || '?').toUpperCase();
  }

  function formatNumber(value) {
    const number = Number(value) || 0;
    try {
      return new Intl.NumberFormat(undefined, {
        notation: 'compact',
        maximumFractionDigits: 1,
      }).format(number);
    } catch {
      return String(number);
    }
  }

  function formatTime(timestamp) {
    try {
      return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  }

  function dayLabel(timestamp) {
    const date = new Date(timestamp);
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const day = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    if (day === today) return 'Today';
    if (day === today - 86400000) return 'Yesterday';
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
  }

  function displayUrlForActive() {
    if (!state) return '';
    const tab = state.tabs.find((item) => item.id === state.activeId);
    if (!tab) return '';
    if (tab.mode === 'web') return tab.url;
    if (tab.internal === 'newtab') return '';
    return `nova://${tab.internal}`;
  }

  function activeTab() {
    if (!state) return null;
    return state.tabs.find((tab) => tab.id === state.activeId) || null;
  }

  function isSiteAllowed(domain) {
    return Boolean(state && domain && state.allowlist.includes(domain));
  }

  async function call(promise, fallbackMessage) {
    try {
      return await promise;
    } catch (error) {
      console.error(error);
      showToast({
        tone: 'error',
        text: fallbackMessage || 'Something went wrong',
        detail: error && error.message,
      });
      return null;
    }
  }

  // --------------------------------------------------------------------- //
  // Theme + chrome measurement
  // --------------------------------------------------------------------- //

  function applyTheme() {
    const preference = state?.settings.theme || 'system';
    const resolved =
      preference === 'system' ? (mediaQuery.matches ? 'dark' : 'light') : preference;
    document.documentElement.dataset.theme = resolved;
  }

  mediaQuery.addEventListener('change', applyTheme);

  function measureChrome() {
    const height = Math.round(chrome.getBoundingClientRect().height);
    if (height > 0) nova.setChromeHeight(height);
  }

  new ResizeObserver(measureChrome).observe(chrome);
  window.addEventListener('resize', () => {
    measureChrome();
    repositionOpenPopovers();
  });

  // --------------------------------------------------------------------- //
  // Toasts
  // --------------------------------------------------------------------- //

  const toastIcons = {
    success: 'i-check',
    error: 'i-alert',
    info: 'i-info',
  };

  function showToast({ text, detail = '', tone = 'info', timeout = 4200 }) {
    const host = $('#toasts');
    const toast = document.createElement('div');
    toast.className = `toast ${tone}`;

    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('class', 'toast-icon icon');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#${toastIcons[tone] || 'i-info'}`);
    icon.appendChild(use);

    const copy = document.createElement('div');
    copy.className = 'toast-copy';
    const textEl = document.createElement('div');
    textEl.className = 'toast-text';
    textEl.textContent = text || '';
    copy.appendChild(textEl);
    if (detail) {
      const detailEl = document.createElement('div');
      detailEl.className = 'toast-detail';
      detailEl.textContent = detail;
      copy.appendChild(detailEl);
    }

    toast.append(icon, copy);
    host.appendChild(toast);

    while (host.children.length > 4) host.firstElementChild.remove();

    const remove = () => {
      toast.classList.add('leaving');
      setTimeout(() => toast.remove(), 180);
    };
    if (timeout > 0) setTimeout(remove, timeout);
    toast.addEventListener('click', remove);
  }

  // --------------------------------------------------------------------- //
  // Tabs
  // --------------------------------------------------------------------- //

  function createTabElement(id) {
    const tab = document.createElement('div');
    tab.className = 'tab';
    tab.dataset.id = String(id);
    tab.setAttribute('role', 'tab');
    tab.setAttribute('tabindex', '-1');

    const icon = document.createElement('span');
    icon.className = 'tab-icon';

    const img = document.createElement('img');
    img.className = 'tab-favicon';
    img.alt = '';
    img.draggable = false;
    img.hidden = true;

    const fallback = document.createElement('span');
    fallback.className = 'tab-fallback';
    fallback.hidden = true;

    icon.append(img, fallback);

    const title = document.createElement('span');
    title.className = 'tab-title';

    const audio = document.createElement('button');
    audio.className = 'tab-audio';
    audio.type = 'button';
    audio.title = 'Mute tab';
    audio.setAttribute('aria-label', 'Mute tab');
    audio.innerHTML = '<svg class="icon"><use href="#i-volume"></use></svg>';

    const close = document.createElement('button');
    close.className = 'tab-close';
    close.type = 'button';
    close.title = 'Close tab';
    close.setAttribute('aria-label', 'Close tab');
    close.innerHTML = '<svg class="icon"><use href="#i-x"></use></svg>';

    tab.append(icon, title, audio, close);

    tab.addEventListener('click', (event) => {
      if (event.target.closest('.tab-close') || event.target.closest('.tab-audio')) return;
      call(nova.activateTab(id));
    });
    tab.addEventListener('auxclick', (event) => {
      if (event.button === 1) {
        event.preventDefault();
        call(nova.closeTab(id));
      }
    });
    close.addEventListener('click', (event) => {
      event.stopPropagation();
      call(nova.closeTab(id));
    });
    audio.addEventListener('click', (event) => {
      event.stopPropagation();
      call(nova.muteTab(id));
    });

    return tab;
  }

  function updateTabElement(element, tab) {
    element.classList.toggle('active', tab.active);
    element.classList.toggle('loading', tab.loading);
    element.classList.toggle('asleep', tab.asleep);
    element.classList.toggle('audible', tab.audible);

    const title = $('.tab-title', element);
    title.textContent = tab.title || 'New Tab';
    element.title = tab.asleep ? `${tab.title}\nSleeping — click to wake` : tab.title;

    const img = $('.tab-favicon', element);
    const fallback = $('.tab-fallback', element);
    const favicon = tab.favicon && /^(https?:|data:)/i.test(tab.favicon) ? tab.favicon : null;

    if (favicon) {
      if (img.dataset.src !== favicon) {
        img.dataset.src = favicon;
        img.src = favicon;
      }
      img.hidden = false;
      fallback.hidden = true;
    } else {
      img.hidden = true;
      fallback.hidden = false;
      let label = '';
      if (tab.internal === 'newtab') label = 'N';
      else if (tab.internal === 'settings') label = 'S';
      else if (tab.internal === 'history') label = 'H';
      else if (tab.internal === 'bookmarks') label = 'B';
      else label = initialFor(tab.domain || tab.title);
      fallback.textContent = label;
      fallback.style.background = colorFor(tab.domain || tab.internal || tab.title);
    }

    img.onerror = () => {
      img.hidden = true;
      fallback.hidden = false;
      fallback.textContent = tab.internal ? title.textContent.charAt(0) : initialFor(tab.domain || tab.title);
      fallback.style.background = colorFor(tab.domain || tab.internal || tab.title);
    };
    img.onload = () => {
      img.hidden = false;
      fallback.hidden = true;
    };

    const audio = $('.tab-audio', element);
    audio.title = tab.muted ? 'Unmute tab' : 'Mute tab';
    audio.querySelector('use')?.setAttribute('href', tab.muted ? '#i-volume-off' : '#i-volume');
  }

  function renderTabs() {
    if (!state) return;
    const seen = new Set();
    const existing = new Map(
      Array.from(tabsEl.children, (element) => [Number(element.dataset.id), element]),
    );

    for (const tab of state.tabs) {
      let element = existing.get(tab.id);
      if (!element) {
        element = createTabElement(tab.id);
      }
      updateTabElement(element, tab);
      seen.add(tab.id);
      tabsEl.appendChild(element);
    }

    for (const [id, element] of existing) {
      if (!seen.has(id)) element.remove();
    }

    tabElements.clear();
    for (const tab of state.tabs) tabElements.set(tab.id, $('.tab[data-id="' + tab.id + '"]'));
  }

  // --------------------------------------------------------------------- //
  // New tab page
  // --------------------------------------------------------------------- //

  function greeting() {
    const hour = new Date().getHours();
    if (hour < 5) return 'Still up?';
    if (hour < 12) return 'Good morning.';
    if (hour < 18) return 'Good afternoon.';
    return 'Good evening.';
  }

  function renderQuickLinks() {
    const host = $('#nt-quick');
    if (host.childElementCount) return;
    for (const link of QUICK_LINKS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'nt-link';
      button.title = link.url;

      const icon = document.createElement('span');
      icon.className = 'nt-link-icon';
      icon.style.background = `linear-gradient(135deg, ${link.color}, ${colorFor(link.name)})`;
      icon.textContent = link.label;

      const label = document.createElement('span');
      label.className = 'nt-link-label';
      label.textContent = link.name;

      button.append(icon, label);
      button.addEventListener('click', () => call(nova.navigate(link.url)));
      host.appendChild(button);
    }
  }

  function renderNewtab() {
    if (!state) return;
    renderQuickLinks();
    $('#nt-greeting').textContent = greeting();
    $('#nt-version').textContent = state.versions.app;
    $('#nt-chrome').textContent = state.versions.chrome;

    const blocked = state.stats.blocked || 0;
    $('#stat-blocked').textContent = formatNumber(blocked);
    $('#stat-blocked').title = `${blocked.toLocaleString()} ads and trackers blocked`;
    $('#stat-tabs').textContent = String(state.tabs.length);
    $('#stat-tabs-label').textContent = state.tabs.length === 1 ? 'tab open' : 'tabs open';

    const sleep = state.settings.memorySaver
      ? state.settings.sleepMinutes > 0
        ? `After ${state.settings.sleepMinutes}m`
        : 'Manual'
      : 'Off';
    $('#stat-memory').textContent = sleep;

    const pill = $('#nt-shield-pill');
    const label = $('#nt-shield-label');
    pill.classList.remove('starting', 'error');
    if (!state.settings.shields) {
      label.textContent = 'Shields off';
      pill.classList.add('error');
    } else if (state.shields.ready) {
      label.textContent = 'Shields up';
    } else if (state.shields.error) {
      label.textContent = 'Shields error';
      pill.classList.add('error');
    } else {
      label.textContent = 'Shields starting';
      pill.classList.add('starting');
    }

    const topSite = state.stats.topSites && state.stats.topSites[0];
    if (topSite && topSite.blocked > 0) {
      $('#nt-tip').textContent = `Shields have blocked ${topSite.blocked.toLocaleString()} requests on ${topSite.domain}.`;
    } else if (state.settings.memorySaver && state.settings.sleepMinutes > 0) {
      $('#nt-tip').textContent = `Background tabs hibernate after ${state.settings.sleepMinutes} minutes to keep Nova light on low-RAM devices.`;
    } else {
      $('#nt-tip').textContent = 'Tip: press Ctrl+T for a new tab, Ctrl+L to jump to the address bar, and Ctrl+D to bookmark.';
    }
  }

  // --------------------------------------------------------------------- //
  // Settings
  // --------------------------------------------------------------------- //

  function renderSettingSelects() {
    if (!state) return;
    const engineSelect = $('#set-engine');
    const expected = Object.entries(state.searchEngines || {});
    if (engineSelect.options.length !== expected.length) {
      engineSelect.replaceChildren();
      for (const [key, name] of expected) {
        const option = document.createElement('option');
        option.value = key;
        option.textContent = name;
        engineSelect.appendChild(option);
      }
    }
    engineSelect.value = state.settings.searchEngine;
    $('#set-shields').checked = Boolean(state.settings.shields);
    $('#set-memory').checked = Boolean(state.settings.memorySaver);
    $('#set-sleep').value = String(state.settings.sleepMinutes);
    $('#set-theme').value = state.settings.theme;
  }

  function renderSettings() {
    if (!state) return;
    renderSettingSelects();

    const status = $('#shield-status');
    status.classList.remove('ok', 'err');
    if (state.shields.loading) {
      status.textContent = 'Starting Ghostery filter engine…';
    } else if (state.shields.ready) {
      status.textContent = `Ready · ${state.shields.source || 'cache'} · EasyList + EasyPrivacy`;
      status.classList.add('ok');
    } else {
      status.textContent = `Unavailable: ${state.shields.error || 'unknown error'}`;
      status.classList.add('err');
    }

    const allowlist = $('#allowlist');
    allowlist.replaceChildren();
    if (!state.allowlist.length) {
      const empty = document.createElement('span');
      empty.className = 'muted small';
      empty.textContent = 'No sites allowed';
      allowlist.appendChild(empty);
    } else {
      for (const domain of state.allowlist) {
        const chip = document.createElement('span');
        chip.className = 'chip';
        const text = document.createElement('span');
        text.textContent = domain;
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.title = `Turn shields back on for ${domain}`;
        remove.setAttribute('aria-label', `Turn shields back on for ${domain}`);
        remove.innerHTML = '<svg class="icon"><use href="#i-x"></use></svg>';
        remove.addEventListener('click', () => {
          call(nova.setSiteShields({ domain, allowlisted: false }));
          showToast({ tone: 'success', text: 'Shields re-enabled', detail: domain });
        });
        chip.append(text, remove);
        allowlist.appendChild(chip);
      }
    }

    $('#device-badge').textContent = state.device.profile;
    $('#device-profile').textContent = `${state.device.profile} profile · ${state.device.totalRamGb} GB RAM · ${state.device.cpuCores} cores · ${state.device.arch}`;
    $('#profile-text').textContent = `${state.device.profile} · ${state.device.freeRamGb} GB free of ${state.device.totalRamGb} GB · ${state.device.cpuCores} CPU cores`;

    const since = new Date(state.stats.since).toLocaleDateString();
    $('#stats-since').textContent = `Since ${since} · ${state.stats.blocked.toLocaleString()} blocked`;
    $('#shield-badge').textContent = state.shields.ready ? 'Protected' : 'Starting';

    const about = $('#about-kv');
    about.replaceChildren();
    const rows = [
      ['NovaBrowser', state.versions.app],
      ['Chromium', state.versions.chrome],
      ['Electron', state.versions.electron],
      ['Node.js', state.versions.node],
      ['Profile', `${state.device.profile} (${state.device.arch})`],
      ['Shield engine', state.shields.ready ? 'Ghostery / EasyList' : 'Unavailable'],
    ];
    for (const [name, value] of rows) {
      const row = document.createElement('div');
      row.className = 'kv-row';
      const key = document.createElement('span');
      key.textContent = name;
      const val = document.createElement('b');
      val.textContent = value;
      row.append(key, val);
      about.appendChild(row);
    }
  }

  // --------------------------------------------------------------------- //
  // History
  // --------------------------------------------------------------------- //

  function emptyState(title, subtitle) {
    const wrap = document.createElement('div');
    wrap.className = 'empty-state';
    const strong = document.createElement('strong');
    strong.textContent = title;
    const span = document.createElement('span');
    span.textContent = subtitle;
    wrap.append(strong, span);
    return wrap;
  }

  function makeSiteDot(value) {
    const dot = document.createElement('span');
    dot.className = 'site-dot';
    dot.style.background = colorFor(value);
    dot.textContent = initialFor(value);
    return dot;
  }

  async function refreshHistory() {
    if (!state || state.activeInternal !== 'history') return;
    const token = ++historyToken;
    const query = historySearch.value.trim();
    const rows = await call(nova.listHistory(query), 'Could not load history');
    if (token !== historyToken || !state || state.activeInternal !== 'history') return;

    const host = $('#history-list');
    host.replaceChildren();

    if (!rows || rows.length === 0) {
      host.appendChild(
        emptyState(
          query ? 'No matches' : 'No history yet',
          query ? 'Try a different search term.' : 'Pages you visit will show up here.',
        ),
      );
      return;
    }

    let lastDay = '';
    for (const entry of rows) {
      const day = dayLabel(entry.time);
      if (day !== lastDay) {
        lastDay = day;
        const header = document.createElement('div');
        header.className = 'date-header';
        header.textContent = day;
        host.appendChild(header);
      }

      const row = document.createElement('div');
      row.className = 'history-row';

      const dot = makeSiteDot(entry.url);
      const main = document.createElement('div');
      main.className = 'history-main';
      const title = document.createElement('div');
      title.className = 'history-title';
      title.textContent = entry.title || entry.url;
      const url = document.createElement('div');
      url.className = 'history-url';
      url.textContent = entry.url;
      main.append(title, url);

      const time = document.createElement('span');
      time.className = 'history-time';
      time.textContent = formatTime(entry.time);

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'history-remove';
      remove.title = 'Remove from history';
      remove.setAttribute('aria-label', 'Remove from history');
      remove.innerHTML = '<svg class="icon"><use href="#i-trash"></use></svg>';
      remove.addEventListener('click', async (event) => {
        event.stopPropagation();
        await call(nova.removeHistory(entry.url, entry.time));
        refreshHistory();
      });

      row.append(dot, main, time, remove);
      row.addEventListener('click', () => call(nova.navigate(entry.url)));
      host.appendChild(row);
    }
  }

  // --------------------------------------------------------------------- //
  // Bookmarks
  // --------------------------------------------------------------------- //

  async function refreshBookmarks() {
    if (!state || state.activeInternal !== 'bookmarks') return;
    const bookmarks = await call(nova.listBookmarks(), 'Could not load bookmarks');
    if (!state || state.activeInternal !== 'bookmarks') return;
    const host = $('#bookmarks-list');
    host.replaceChildren();

    if (!bookmarks || bookmarks.length === 0) {
      host.appendChild(emptyState('No bookmarks yet', 'Press Ctrl+D on any page to save it here.'));
      return;
    }

    for (const bookmark of bookmarks) {
      const card = document.createElement('div');
      card.className = 'bookmark-card';
      card.title = bookmark.url;

      const top = document.createElement('div');
      top.className = 'bookmark-top';
      top.append(makeSiteDot(bookmark.url));
      const title = document.createElement('div');
      title.className = 'bookmark-title';
      title.textContent = bookmark.title || bookmark.url;
      top.appendChild(title);

      const url = document.createElement('div');
      url.className = 'bookmark-url';
      url.textContent = bookmark.url;

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'bookmark-remove';
      remove.title = 'Remove bookmark';
      remove.setAttribute('aria-label', 'Remove bookmark');
      remove.innerHTML = '<svg class="icon"><use href="#i-x"></use></svg>';
      remove.addEventListener('click', async (event) => {
        event.stopPropagation();
        await call(nova.removeBookmark(bookmark.url));
        refreshBookmarks();
      });

      card.append(top, url, remove);
      card.addEventListener('click', () => call(nova.navigate(bookmark.url)));
      host.appendChild(card);
    }
  }

  // --------------------------------------------------------------------- //
  // Toolbar + pages
  // --------------------------------------------------------------------- //

  function renderToolbar() {
    if (!state) return;
    const tab = activeTab();
    const isWeb = Boolean(tab && tab.mode === 'web');

    backBtn.disabled = !tab || !tab.canGoBack;
    forwardBtn.disabled = !tab || !tab.canGoForward;

    const reloadUse = reloadBtn.querySelector('use');
    reloadUse?.setAttribute('href', tab && tab.loading ? '#i-stop' : '#i-reload');
    reloadBtn.title = tab && tab.loading ? 'Stop loading (Esc)' : 'Reload (Ctrl+R)';
    reloadBtn.setAttribute('aria-label', tab && tab.loading ? 'Stop loading' : 'Reload');

    shieldBtn.disabled = !isWeb;
    shieldCount.hidden = !tab || !tab.blocked;
    shieldCount.textContent = tab && tab.blocked ? formatNumber(tab.blocked) : '0';
    const allowed = Boolean(tab && isSiteAllowed(tab.domain));
    shieldBtn.classList.toggle('off', !state.settings.shields || allowed);
    shieldBtn.title = !isWeb
      ? 'Shields for this site'
      : `${tab.blocked || 0} requests blocked on this page · ${state.settings.shields && !allowed ? 'Shields on' : 'Shields off'}`;

    security.classList.toggle('hidden', !isWeb);
    security.classList.toggle('insecure', Boolean(tab && isWeb && !tab.secure));
    const securityUse = security.querySelector('use');
    const secure = Boolean(tab && tab.secure);
    securityUse?.setAttribute('href', secure ? '#i-lock' : '#i-unlock');
    security.title = secure ? 'Connection is secure' : 'Connection is not secure';

    starBtn.disabled = !isWeb;
    starBtn.classList.toggle('starred', Boolean(tab && tab.bookmarked));

    if (document.activeElement !== omnibox) {
      omnibox.value = displayUrlForActive();
    }
    omnibox.placeholder = state.settings.searchEngine === 'duckduckgo'
      ? 'Search DuckDuckGo or enter address'
      : 'Search or enter address';

    $('#zoom-label').textContent = isWeb ? `${Math.round((tab.zoom || 1) * 100)}%` : '—';
  }

  function renderInternal() {
    if (!state) return;
    const page = state.activeMode === 'internal' ? state.activeInternal : null;
    for (const name of ['newtab', 'settings', 'history', 'bookmarks']) {
      $(`#${name}`).hidden = name !== page;
    }

    if (page === 'newtab') renderNewtab();
    if (page === 'settings') renderSettings();

    if (page !== currentInternal) {
      if (page === 'history') {
        historyToken += 1;
        refreshHistory();
      }
      if (page === 'bookmarks') refreshBookmarks();
    }
    currentInternal = page;
  }

  function renderWindowState() {
    if (!state) return;
    const use = $('#win-max').querySelector('use');
    use?.setAttribute('href', state.maximized ? '#i-restore' : '#i-maximize');
    $('#win-max').title = state.maximized ? 'Restore' : 'Maximize';
  }

  function render() {
    if (!state) return;
    applyTheme();
    renderTabs();
    renderToolbar();
    renderInternal();
    renderWindowState();
    if (shieldsOpen) renderShieldsPanel();
    const tab = activeTab();
    document.title = tab ? `${tab.title} — NovaBrowser` : 'NovaBrowser';
  }

  // --------------------------------------------------------------------- //
  // Popovers
  // --------------------------------------------------------------------- //

  function positionPopover(popover, anchor) {
    if (popover.hidden) return;
    const rect = anchor.getBoundingClientRect();
    const width = popover.offsetWidth;
    const height = popover.offsetHeight;
    const margin = 8;
    let left = rect.right - width;
    left = Math.max(margin, Math.min(window.innerWidth - width - margin, left));
    let top = rect.bottom + 7;
    if (top + height > window.innerHeight - margin) {
      top = Math.max(margin, window.innerHeight - height - margin);
    }
    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
  }

  function repositionOpenPopovers() {
    if (shieldsOpen) positionPopover(shieldsPop, shieldBtn);
    if (menuOpen) positionPopover(menuPop, menuBtn);
  }

  function closeShields() {
    shieldsOpen = false;
    shieldsPop.hidden = true;
  }

  function closeMenu() {
    menuOpen = false;
    menuPop.hidden = true;
  }

  function closePopovers() {
    closeShields();
    closeMenu();
  }

  function renderShieldsPanel() {
    const tab = activeTab();
    const isWeb = Boolean(tab && tab.mode === 'web');
    const domain = isWeb ? tab.domain : '';
    const allowed = isWeb && isSiteAllowed(domain);
    const globallyOn = Boolean(state.settings.shields);

    $('#sh-domain').textContent = domain || 'No site selected';
    $('#sh-count').textContent = isWeb
      ? `${Number(tab.blocked || 0).toLocaleString()} blocked on this page`
      : 'Open a website to manage shields';
    $('#sh-page-count').textContent = formatNumber(isWeb ? tab.blocked : 0);
    $('#sh-total-count').textContent = formatNumber(state.stats.blocked);
    shToggle.disabled = !isWeb || !globallyOn;
    shToggle.checked = Boolean(isWeb && globallyOn && !allowed);
    $('#sh-state').textContent = !globallyOn
      ? 'Global shields are off'
      : allowed
        ? 'Off for this site'
        : 'On for this site';
    $('#sh-icon').classList.toggle('off', !globallyOn || allowed);
    $('#sh-hint').textContent = !globallyOn ? 'Turn on in settings' : isWeb ? 'Reloads to apply' : '';
  }

  function toggleShieldsPanel(force) {
    const next = typeof force === 'boolean' ? force : !shieldsOpen;
    closeMenu();
    shieldsOpen = next;
    shieldsPop.hidden = !next;
    if (next) {
      renderShieldsPanel();
      positionPopover(shieldsPop, shieldBtn);
    }
  }

  function toggleMenu(force) {
    const next = typeof force === 'boolean' ? force : !menuOpen;
    closeShields();
    menuOpen = next;
    menuPop.hidden = !next;
    if (next) positionPopover(menuPop, menuBtn);
  }

  // --------------------------------------------------------------------- //
  // Commands + events
  // --------------------------------------------------------------------- //

  function focusOmnibox() {
    omnibox.focus();
    omnibox.select();
  }

  function handleCommand(command) {
    if (!command || !command.type) return;
    if (command.type === 'focus-url') {
      focusOmnibox();
    } else if (command.type === 'focus-newtab') {
      setTimeout(() => {
        if (state && state.activeInternal === 'newtab') {
          const search = $('#nt-search-input');
          if (search) search.focus();
        }
      }, 30);
    } else if (command.type === 'toast') {
      showToast(command);
    }
  }

  function bindEvents() {
    $('#new-tab').addEventListener('click', () => call(nova.createTab()));
    omniboxForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const value = omnibox.value.trim();
      if (value) {
        call(nova.navigate(value));
        omnibox.blur();
      }
    });

    omnibox.addEventListener('focus', () => omnibox.select());
    omnibox.addEventListener('blur', () => {
      omnibox.value = displayUrlForActive();
    });

    backBtn.addEventListener('click', () => call(nova.back()));
    forwardBtn.addEventListener('click', () => call(nova.forward()));
    reloadBtn.addEventListener('click', () => call(nova.reload()));
    $('#home').addEventListener('click', () => call(nova.home()));
    starBtn.addEventListener('click', async () => {
      const added = await call(nova.toggleBookmark(), 'Could not update bookmark');
      if (typeof added === 'boolean') {
        showToast({
          tone: added ? 'success' : 'info',
          text: added ? 'Bookmark added' : 'Bookmark removed',
          detail: activeTab()?.title,
        });
      }
    });

    $('#downloads-btn').addEventListener('click', () => call(nova.openDownloads()));

    shieldBtn.addEventListener('click', () => toggleShieldsPanel());
    menuBtn.addEventListener('click', () => toggleMenu());
    $('#sh-close').addEventListener('click', closeShields);
    shToggle.addEventListener('change', async () => {
      const result = await call(nova.toggleSiteShields(), 'Could not update shields');
      if (result) {
        showToast({
          tone: 'success',
          text: result.allowlisted ? `Shields off for ${result.domain}` : `Shields on for ${result.domain}`,
          detail: 'Page reloaded to apply.',
        });
      }
      renderShieldsPanel();
    });
    $('#sh-settings').addEventListener('click', () => {
      closeShields();
      call(nova.openInternal('settings'));
    });

    menuPop.addEventListener('click', (event) => {
      const button = event.target.closest('[data-action]');
      if (!button) return;
      const action = button.dataset.action;
      if (action === 'newtab') call(nova.createTab());
      else if (action === 'history') call(nova.openInternal('history'));
      else if (action === 'bookmarks') call(nova.openInternal('bookmarks'));
      else if (action === 'settings') call(nova.openInternal('settings'));
      else if (action === 'zoom-in') call(nova.zoomChange(0.1));
      else if (action === 'zoom-out') call(nova.zoomChange(-0.1));
      else if (action === 'zoom-reset') call(nova.zoomReset());
      else if (action === 'downloads') call(nova.openDownloads());
      else if (action === 'fullscreen') call(nova.toggleFullscreen());
      else if (action === 'devtools') call(nova.toggleDevTools());
      else if (action === 'quit') call(nova.quit());
      if (action !== 'zoom-in' && action !== 'zoom-out' && action !== 'zoom-reset') closeMenu();
    });

    document.addEventListener('pointerdown', (event) => {
      if (shieldsOpen && !shieldsPop.contains(event.target) && !shieldBtn.contains(event.target)) closeShields();
      if (menuOpen && !menuPop.contains(event.target) && !menuBtn.contains(event.target)) closeMenu();
    });

    // New tab page
    newtabSearch.addEventListener('submit', (event) => {
      event.preventDefault();
      const value = newtabInput.value.trim();
      if (value) call(nova.navigate(value));
    });
    $('#nt-shield-pill').addEventListener('click', () => call(nova.openInternal('settings')));

    // Settings
    $('#set-shields').addEventListener('change', (event) => {
      call(nova.setSetting('shields', event.target.checked));
      showToast({
        tone: 'info',
        text: event.target.checked ? 'Shields enabled' : 'Shields disabled',
        detail: 'Reload the page if a site still looks the same.',
      });
    });
    $('#set-memory').addEventListener('change', (event) => {
      call(nova.setSetting('memorySaver', event.target.checked));
    });
    $('#set-sleep').addEventListener('change', (event) => {
      call(nova.setSetting('sleepMinutes', Number(event.target.value)));
    });
    $('#set-theme').addEventListener('change', (event) => {
      call(nova.setSetting('theme', event.target.value));
    });
    $('#set-engine').addEventListener('change', (event) => {
      call(nova.setSetting('searchEngine', event.target.value));
    });
    $('#shield-retry').addEventListener('click', async () => {
      showToast({ tone: 'info', text: 'Refreshing filter lists…' });
      await call(nova.reloadShields(), 'Could not refresh filters');
    });
    $('#sleep-now').addEventListener('click', () => call(nova.sleepBackgroundTabs()));
    $('#reset-stats').addEventListener('click', async () => {
      if (!window.confirm('Reset all blocking statistics?')) return;
      await call(nova.resetStats(), 'Could not reset stats');
      showToast({ tone: 'success', text: 'Statistics reset' });
    });
    $('#clear-history').addEventListener('click', async () => {
      if (!window.confirm('Clear all browsing history?')) return;
      await call(nova.clearHistory(), 'Could not clear history');
      showToast({ tone: 'success', text: 'History cleared' });
    });

    // History
    historySearch.addEventListener('input', () => {
      clearTimeout(historyTimer);
      historyTimer = setTimeout(refreshHistory, 150);
    });
    $('#history-clear').addEventListener('click', async () => {
      if (!window.confirm('Clear all browsing history?')) return;
      await call(nova.clearHistory(), 'Could not clear history');
      refreshHistory();
    });

    // Window controls
    $('#win-min').addEventListener('click', () => call(nova.minimize()));
    $('#win-max').addEventListener('click', () => call(nova.maximize()));
    $('#win-close').addEventListener('click', () => call(nova.closeWindow()));
    $('#drag-region').addEventListener('dblclick', () => call(nova.maximize()));

    // Horizontal tab scrolling with the wheel
    tabsEl.addEventListener('wheel', (event) => {
      if (event.deltaY === 0) return;
      event.preventDefault();
      tabsEl.scrollLeft += event.deltaY;
    }, { passive: false });

    // Keyboard shortcuts
    document.addEventListener('keydown', (event) => {
      const mod = event.ctrlKey || event.metaKey;
      const key = String(event.key || '').toLowerCase();
      const target = event.target;
      const typing = target && target.matches && target.matches('input, textarea, select, [contenteditable="true"]');

      if (event.key === 'Escape') {
        if (shieldsOpen || menuOpen) {
          closePopovers();
          event.preventDefault();
        } else if (target === omnibox) {
          omnibox.value = displayUrlForActive();
          omnibox.blur();
        } else if (typing) {
          target.blur();
        } else {
          call(nova.stop());
        }
        return;
      }

      if (event.key === 'F11') {
        event.preventDefault();
        call(nova.toggleFullscreen());
        return;
      }
      if (event.key === 'F12' || (mod && event.shiftKey && key === 'i')) {
        event.preventDefault();
        call(nova.toggleDevTools());
        return;
      }
      if (mod && key === 'l') {
        event.preventDefault();
        focusOmnibox();
        return;
      }
      if (mod && key === 't') {
        event.preventDefault();
        call(nova.createTab());
        return;
      }
      if (mod && key === 'w') {
        event.preventDefault();
        if (state?.activeId) call(nova.closeTab(state.activeId));
        return;
      }
      if (mod && key === 'r') {
        event.preventDefault();
        call(nova.reload());
        return;
      }
      if (mod && key === 'd') {
        event.preventDefault();
        call(nova.toggleBookmark()).then((added) => {
          if (typeof added === 'boolean') {
            showToast({
              tone: added ? 'success' : 'info',
              text: added ? 'Bookmark added' : 'Bookmark removed',
              detail: activeTab()?.title,
            });
          }
        });
        return;
      }
      if (mod && key === 'h') {
        event.preventDefault();
        call(nova.openInternal('history'));
        return;
      }
      if (mod && event.shiftKey && key === 'o') {
        event.preventDefault();
        call(nova.openInternal('bookmarks'));
        return;
      }
      if (mod && key === 'tab') {
        event.preventDefault();
        call(nova.cycleTab(event.shiftKey ? -1 : 1));
        return;
      }
      if (mod && /^[1-9]$/.test(key)) {
        event.preventDefault();
        const index = Number(key) - 1;
        const tab = index === 8 ? state?.tabs[state.tabs.length - 1] : state?.tabs[index];
        if (tab) call(nova.activateTab(tab.id));
        return;
      }
      if (mod && (key === '=' || key === '+')) {
        event.preventDefault();
        call(nova.zoomChange(0.1));
        return;
      }
      if (mod && key === '-') {
        event.preventDefault();
        call(nova.zoomChange(-0.1));
        return;
      }
      if (mod && key === '0') {
        event.preventDefault();
        call(nova.zoomReset());
        return;
      }
      if (event.altKey && key === 'arrowleft') {
        event.preventDefault();
        call(nova.back());
        return;
      }
      if (event.altKey && key === 'arrowright') {
        event.preventDefault();
        call(nova.forward());
        return;
      }
      if (event.altKey && key === 'home') {
        event.preventDefault();
        call(nova.home());
        return;
      }
    });
  }

  function init() {
    body.classList.add(`platform-${nova.platform}`);
    bindEvents();
    measureChrome();
    nova.onState((next) => {
      state = next;
      render();
    });
    nova.onCommand(handleCommand);
    nova.ready();
    nova.sync().then((next) => {
      if (next) {
        state = next;
        render();
      }
    }).catch(() => {});
  }

  init();
})();
