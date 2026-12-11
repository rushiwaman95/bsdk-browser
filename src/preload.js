'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('chrome', {
  navigate: url => ipcRenderer.invoke('navigate', url),
  back: () => ipcRenderer.invoke('back'),
  forward: () => ipcRenderer.invoke('forward'),
  reload: () => ipcRenderer.invoke('reload'),
  newIdentity: () => ipcRenderer.invoke('new-identity'),
  getState: () => ipcRenderer.invoke('get-state'),
  getBrand: () => ipcRenderer.invoke('get-brand'),
  setChromeHeight: h => ipcRenderer.send('chrome-height', h),
  setOverlay: open => ipcRenderer.send('overlay-open', !!open),
  onTorStatus: callback => ipcRenderer.on('tor-status', (_e, data) => callback(data)),
  onPageState: callback => ipcRenderer.on('page-state', (_e, data) => callback(data)),
  onNavigationError: callback => ipcRenderer.on('navigation-error', (_e, data) => callback(data))
});
