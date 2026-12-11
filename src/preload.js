'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// main.js passes --theme-dark or --theme-light so the first paint already has the right colors
const initialTheme = process.argv.includes('--theme-dark') ? 'dark' : 'light';

contextBridge.exposeInMainWorld('lumen', {
  initialTheme,
  navigate: url => ipcRenderer.invoke('navigate', url),
  back: () => ipcRenderer.invoke('back'),
  forward: () => ipcRenderer.invoke('forward'),
  reload: () => ipcRenderer.invoke('reload'),
  newIdentity: () => ipcRenderer.invoke('new-identity'),
  getState: () => ipcRenderer.invoke('get-state'),
  getBrand: () => ipcRenderer.invoke('get-brand'),
  getTheme: () => ipcRenderer.invoke('get-theme'),
  setTheme: setting => ipcRenderer.invoke('set-theme', setting),
  setChromeHeight: h => ipcRenderer.send('chrome-height', h),
  setOverlay: open => ipcRenderer.send('overlay-open', !!open),
  onTheme: callback => ipcRenderer.on('theme', (_e, data) => callback(data)),
  onTorStatus: callback => ipcRenderer.on('tor-status', (_e, data) => callback(data)),
  onPageState: callback => ipcRenderer.on('page-state', (_e, data) => callback(data)),
  onNavigationError: callback => ipcRenderer.on('navigation-error', (_e, data) => callback(data))
});
