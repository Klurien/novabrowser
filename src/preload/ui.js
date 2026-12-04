'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

function invoke(channel) {
  return (...args) => ipcRenderer.invoke(channel, ...args);
}

contextBridge.exposeInMainWorld('nova', {
  platform: process.platform,

  // State + lifecycle
  sync: invoke('nova:sync'),
  ready: () => ipcRenderer.send('nova:ui:ready'),
  setChromeHeight: (height) => ipcRenderer.send('nova:ui:chrome-height', height),
  onState: (callback) => subscribe('nova:state', callback),
  onCommand: (callback) => subscribe('nova:command', callback),

  // Tabs
  createTab: (options) => ipcRenderer.invoke('nova:tab:create', options || {}),
  closeTab: invoke('nova:tab:close'),
  activateTab: invoke('nova:tab:activate'),
  cycleTab: invoke('nova:tab:cycle'),
  muteTab: invoke('nova:tab:mute'),
  sleepTab: invoke('nova:tab:sleep'),

  // Navigation
  navigate: invoke('nova:nav:go'),
  back: invoke('nova:nav:back'),
  forward: invoke('nova:nav:forward'),
  reload: invoke('nova:nav:reload'),
  stop: invoke('nova:nav:stop'),
  home: invoke('nova:nav:home'),
  openInternal: invoke('nova:nav:internal'),

  // Zoom
  zoomChange: invoke('nova:zoom:change'),
  zoomSet: invoke('nova:zoom:set'),
  zoomReset: invoke('nova:zoom:reset'),

  // Bookmarks + history
  toggleBookmark: invoke('nova:bookmark:toggle'),
  listBookmarks: invoke('nova:bookmark:list'),
  removeBookmark: invoke('nova:bookmark:remove'),
  listHistory: invoke('nova:history:list'),
  clearHistory: invoke('nova:history:clear'),
  removeHistory: invoke('nova:history:remove'),

  // Shields + settings
  toggleSiteShields: invoke('nova:shields:toggle-site'),
  setSiteShields: invoke('nova:shields:set-site'),
  reloadShields: invoke('nova:shields:reload'),
  setSetting: invoke('nova:settings:set'),
  resetStats: invoke('nova:settings:reset-stats'),
  sleepBackgroundTabs: invoke('nova:perf:sleep-background'),

  // Window + app
  minimize: invoke('nova:window:minimize'),
  maximize: invoke('nova:window:maximize'),
  closeWindow: invoke('nova:window:close'),
  toggleFullscreen: invoke('nova:window:fullscreen'),
  openExternal: invoke('nova:shell:open-external'),
  toggleDevTools: invoke('nova:devtools'),
  openDownloads: invoke('nova:downloads:open-folder'),
  quit: invoke('nova:app:quit'),
});
