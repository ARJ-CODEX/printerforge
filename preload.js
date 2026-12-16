'use strict';
/* PrinterForge preload by A.R.J. Narrow, explicit bridge only. */
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('printerForge', {
  snapshot: () => ipcRenderer.invoke('pf:snapshot'),
  settingsGet: () => ipcRenderer.invoke('pf:settings-get'),
  settingsSet: s => ipcRenderer.invoke('pf:settings-set', s),
  plan: request => ipcRenderer.invoke('pf:plan', request),
  execute: (token, confirm) => ipcRenderer.invoke('pf:execute', { token, confirm }),
  exportReport: kind => ipcRenderer.invoke('pf:export', { kind }),
  openGithub: () => ipcRenderer.invoke('pf:open-github'),
});
