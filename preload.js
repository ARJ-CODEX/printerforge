'use strict';
/* PrinterForge preload — A.R.J. Narrow, explicit bridge only. */
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('printerForge', {
  snapshot: () => ipcRenderer.invoke('pf:snapshot'),
  settingsGet: () => ipcRenderer.invoke('pf:settings-get'),
  settingsSet: s => ipcRenderer.invoke('pf:settings-set', s),
  plan: request => ipcRenderer.invoke('pf:plan', request),
  execute: (token, confirm) => ipcRenderer.invoke('pf:execute', { token, confirm }),
  exportReport: kind => ipcRenderer.invoke('pf:export', { kind }),
  cancelPlan: token => ipcRenderer.invoke('pf:cancel-plan', { token }),
  history: () => ipcRenderer.invoke('pf:history'),
  printFilePlan: request => ipcRenderer.invoke('pf:print-file-plan', request),
  openLink: url => ipcRenderer.invoke('pf:open-link', { url }),
  openGithub: () => ipcRenderer.invoke('pf:open-github'),
});
