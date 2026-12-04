'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const HISTORY_LIMIT = 3000;
const SITE_STATS_LIMIT = 500;

function defaults() {
  const lowMemory = os.totalmem() < 8 * 1024 ** 3;
  return {
    settings: {
      searchEngine: 'duckduckgo',
      shields: true,
      memorySaver: true,
      sleepMinutes: lowMemory ? 5 : 20,
      theme: 'system',
      stats: {
        blocked: 0,
        since: Date.now(),
      },
    },
    allowlist: [],
    bookmarks: [],
    history: [],
    siteStats: {},
  };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function mergeDefaults(target, fallback) {
  if (Array.isArray(fallback)) return Array.isArray(target) ? target : clone(fallback);
  if (fallback && typeof fallback === 'object') {
    const out = {};
    for (const key of Object.keys(fallback)) {
      out[key] = mergeDefaults(target && target[key], fallback[key]);
    }
    // Preserve unknown keys (forward compatibility).
    if (target && typeof target === 'object') {
      for (const key of Object.keys(target)) {
        if (!(key in out)) out[key] = target[key];
      }
    }
    return out;
  }
  return target === undefined || target === null ? fallback : target;
}

class Store {
  constructor(file) {
    this.file = file;
    this.data = defaults();
    this._saveTimer = null;
    this._dirty = false;
  }

  async load() {
    try {
      const raw = await fs.promises.readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      this.data = mergeDefaults(parsed, defaults());
    } catch (err) {
      if (err && err.code !== 'ENOENT') {
        console.warn('[store] could not read store, starting fresh:', err.message);
        try {
          await fs.promises.rename(this.file, `${this.file}.corrupt`);
        } catch {
          /* ignore */
        }
      }
      this.data = defaults();
    }
    return this;
  }

  get settings() {
    return this.data.settings;
  }

  setSetting(key, value) {
    if (!(key in this.data.settings)) return false;
    this.data.settings[key] = value;
    this.saveSoon();
    return true;
  }

  // --------------------------------------------------------------------- //
  // History
  // --------------------------------------------------------------------- //
  addHistory({ url, title, time = Date.now() }) {
    if (!/^https?:/i.test(url)) return;
    const history = this.data.history;
    const last = history[history.length - 1];
    if (last && last.url === url && time - last.time < 30000) {
      last.time = time;
      if (title) last.title = title;
    } else {
      history.push({ url, title: title || url, time });
      if (history.length > HISTORY_LIMIT) {
        history.splice(0, history.length - HISTORY_LIMIT);
      }
    }
    this.saveSoon();
  }

  updateHistoryTitle(url, title) {
    if (!title || !/^https?:/i.test(url)) return;
    const history = this.data.history;
    for (let i = history.length - 1; i >= 0 && i >= history.length - 25; i -= 1) {
      if (history[i].url === url) {
        history[i].title = title;
        this.saveSoon();
        return;
      }
    }
  }

  listHistory(query = '', limit = 500) {
    const q = String(query || '').trim().toLowerCase();
    const rows = this.data.history
      .filter((entry) => {
        if (!q) return true;
        return (
          entry.url.toLowerCase().includes(q) ||
          String(entry.title || '').toLowerCase().includes(q)
        );
      })
      .slice(-limit)
      .reverse();
    return rows;
  }

  clearHistory() {
    this.data.history = [];
    this.saveSoon();
  }

  removeHistory(url, time) {
    this.data.history = this.data.history.filter(
      (entry) => !(entry.url === url && (time === undefined || entry.time === time)),
    );
    this.saveSoon();
  }

  // --------------------------------------------------------------------- //
  // Bookmarks
  // --------------------------------------------------------------------- //
  hasBookmark(url) {
    return this.data.bookmarks.some((bookmark) => bookmark.url === url);
  }

  toggleBookmark({ url, title }) {
    const existing = this.data.bookmarks.findIndex((bookmark) => bookmark.url === url);
    if (existing !== -1) {
      this.data.bookmarks.splice(existing, 1);
      this.saveSoon();
      return false;
    }
    this.data.bookmarks.unshift({ url, title: title || url, time: Date.now() });
    this.saveSoon();
    return true;
  }

  removeBookmark(url) {
    this.data.bookmarks = this.data.bookmarks.filter((bookmark) => bookmark.url !== url);
    this.saveSoon();
  }

  listBookmarks() {
    return this.data.bookmarks.slice();
  }

  // --------------------------------------------------------------------- //
  // Shields
  // --------------------------------------------------------------------- //
  isAllowlisted(domain) {
    return Boolean(domain) && this.data.allowlist.includes(domain);
  }

  setAllowlisted(domain, allowlisted) {
    if (!domain) return;
    const set = new Set(this.data.allowlist);
    if (allowlisted) set.add(domain);
    else set.delete(domain);
    this.data.allowlist = Array.from(set).sort();
    this.saveSoon();
  }

  bumpBlocked(domain, count = 1) {
    this.data.settings.stats.blocked += count;
    if (domain) {
      const stats = this.data.siteStats[domain] || { blocked: 0, last: 0 };
      stats.blocked += count;
      stats.last = Date.now();
      this.data.siteStats[domain] = stats;
      const domains = Object.keys(this.data.siteStats);
      if (domains.length > SITE_STATS_LIMIT) {
        domains
          .sort((a, b) => this.data.siteStats[a].blocked - this.data.siteStats[b].blocked)
          .slice(0, domains.length - 300)
          .forEach((key) => delete this.data.siteStats[key]);
      }
    }
    this.saveSoon();
  }

  topSites(limit = 6) {
    return Object.entries(this.data.siteStats)
      .map(([domain, stats]) => ({ domain, ...stats }))
      .sort((a, b) => b.blocked - a.blocked)
      .slice(0, limit);
  }

  resetStats() {
    this.data.settings.stats = { blocked: 0, since: Date.now() };
    this.data.siteStats = {};
    this.saveSoon();
  }

  // --------------------------------------------------------------------- //
  // Persistence
  // --------------------------------------------------------------------- //
  saveSoon() {
    this._dirty = true;
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this.flush().catch((err) => console.warn('[store] save failed:', err.message));
    }, 750);
  }

  async flush() {
    if (!this._dirty) return;
    this._dirty = false;
    const dir = path.dirname(this.file);
    await fs.promises.mkdir(dir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    await fs.promises.rename(tmp, this.file);
  }
}

module.exports = { Store };
