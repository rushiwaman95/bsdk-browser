'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('Chrome', {
  navigate: url => ipcRenderer.invoke('navigate', url),
  back: () => ipcRenderer.invoke('back'),
  forward: () => ipcRenderer.invoke('forward'),
  reload: () => ipcRenderer.invoke('reload'),
  newIdentity: () => ipcRenderer.invoke('new-identity'),
  getState: () => ipcRenderer.invoke('get-state'),
  onTorStatus: callback => ipcRenderer.on('tor-status', (_e, data) => callback(data)),
  onPageState: callback => ipcRenderer.on('page-state', (_e, data) => callback(data)),
  onNavigationError: callback => ipcRenderer.on('navigation-error', (_e, data) => callback(data))
});
