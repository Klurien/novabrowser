'use strict';

const fs = require('fs');
const path = require('path');
const { ElectronBlocker } = require('@ghostery/adblocker-electron');
const fetch = require('cross-fetch');

const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DEBUG = process.env.NOVA_DEBUG_SHIELDS === '1';

async function readCache(cachePath) {
  try {
    const buffer = await fs.promises.readFile(cachePath);
    return ElectronBlocker.deserialize(new Uint8Array(buffer));
  } catch {
    return null;
  }
}

async function writeCache(cachePath, blocker) {
  try {
    await fs.promises.mkdir(path.dirname(cachePath), { recursive: true });
    const tmp = `${cachePath}.tmp`;
    await fs.promises.writeFile(tmp, Buffer.from(blocker.serialize()));
    await fs.promises.rename(tmp, cachePath);
  } catch (err) {
    console.warn('[shields] could not cache filter engine:', err.message);
  }
}

function instrumentBlocker(blocker, tabSession, hooks) {
  // The Electron wrapper looks these methods up dynamically on every request,
  // which lets us add per-site bypass + telemetry without forking the library.
  const originalBeforeRequest = blocker.onBeforeRequest.bind(blocker);
  blocker.onBeforeRequest = (details, callback) => {
    let bypassed = false;
    try {
      bypassed = hooks.bypass(details.webContentsId, details.url);
    } catch {
      bypassed = false;
    }
    if (DEBUG) {
      console.log(
        '[shields:req]',
        details.webContentsId,
        details.resourceType,
        bypassed ? 'BYPASS' : 'check',
        details.url.slice(0, 140),
      );
    }
    if (bypassed) {
      callback({});
      return;
    }
    originalBeforeRequest(details, (response) => {
      if (response && (response.cancel === true || response.redirectURL)) {
        if (DEBUG) console.log('[shields:block]', details.url.slice(0, 160));
        try {
          hooks.onBlocked(details.webContentsId, details.url);
        } catch (err) {
          console.warn('[shields] counter failed:', err.message);
        }
      }
      callback(response);
    });
  };

  const originalHeadersReceived = blocker.onHeadersReceived.bind(blocker);
  blocker.onHeadersReceived = (details, callback) => {
    if (hooks.bypass(details.webContentsId, details.url)) {
      callback({});
      return;
    }
    originalHeadersReceived(details, callback);
  };

  const originalCosmetics = blocker.onInjectCosmeticFilters.bind(blocker);
  blocker.onInjectCosmeticFilters = async (event, url, msg) => {
    if (hooks.bypass(event.sender.id, url)) {
      return { active: false };
    }
    return originalCosmetics(event, url, msg);
  };

  blocker.enableBlockingInSession(tabSession);
  return blocker;
}

/**
 * Loads the Ghostery/EasyList engine, enables it on the tab session and wires
 * per-site bypass + blocked-request telemetry.
 */
async function initAdBlocker({ cachePath, tabSession, bypass, onBlocked, onStatus }) {
  const exists = fs.existsSync(cachePath);
  let age = Infinity;
  if (exists) {
    try {
      age = Date.now() - fs.statSync(cachePath).mtimeMs;
    } catch {
      age = Infinity;
    }
  }

  let blocker = null;
  let source = 'download';

  if (exists && age <= CACHE_TTL_MS) {
    blocker = await readCache(cachePath);
    source = 'cache';
  }

  if (!blocker) {
    try {
      blocker = await ElectronBlocker.fromPrebuiltAdsAndTracking(fetch);
      await writeCache(cachePath, blocker);
      source = 'download';
    } catch (err) {
      // Offline / CDN hiccup: a stale cached engine is much better than none.
      blocker = await readCache(cachePath);
      source = 'stale-cache';
      if (!blocker) {
        console.warn('[shields] engine unavailable:', err.message);
        onStatus({ ready: false, error: err.message, source: null });
        return null;
      }
    }
  }

  instrumentBlocker(blocker, tabSession, { bypass, onBlocked });

  onStatus({
    ready: true,
    source,
    engine: 'Ghostery adblocker (EasyList + EasyPrivacy + uBO compatible)',
    updatedAt: Date.now(),
  });

  return blocker;
}

module.exports = { initAdBlocker };
