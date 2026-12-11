
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const subscribe = (channel, callback) => {
  if (typeof callback !== 'function') {
    throw new TypeError('Callback must be a function');
  }

  const listener = (_event, data) => callback(data);
  ipcRenderer.on(channel, listener);

  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld('bsdk', {
  // Browser navigation
  navigate: (url) => ipcRenderer.invoke('navigate', url),
  back: () => ipcRenderer.invoke('back'),
  forward: () => ipcRenderer.invoke('forward'),
  reload: () => ipcRenderer.invoke('reload'),

  // Tor identity
  newIdentity: () => ipcRenderer.invoke('new-identity'),

  // Application information
  getBrand: () => ipcRenderer.invoke('get-brand'),
  getTheme: () => ipcRenderer.invoke('get-theme'),
  getState: () => ipcRenderer.invoke('get-state'),

  // Settings
  setTheme: (theme) => ipcRenderer.invoke('set-theme', theme),

  // Browser layout
  setChromeHeight: (height) => {
    ipcRenderer.send('chrome-height', height);
  },

  setOverlay: (visible) => {
    ipcRenderer.send('overlay-open', visible);
  },

  // Event subscriptions
  onTorStatus: (callback) => subscribe('tor-status', callback),
  onPageState: (callback) => subscribe('page-state', callback),
  onNavigationError: (callback) => subscribe('navigation-error', callback),
  onTheme: (callback) => subscribe('theme', callback)
});
