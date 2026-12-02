const { contextBridge, ipcRenderer } = require('electron');
const version = ipcRenderer.sendSync('lmm:version');
contextBridge.exposeInMainWorld('lmmDesktop', {
  version,
  getSettings: () => ipcRenderer.invoke('lmm:get-settings'),
  setAutoUpdate: (on) => ipcRenderer.invoke('lmm:set-auto-update', !!on),
  checkForUpdates: () => ipcRenderer.invoke('lmm:check'),
  restart: (hasWork) => ipcRenderer.invoke('lmm:restart', !!hasWork),
  saveFile: (name, data) => ipcRenderer.invoke('lmm:save-file', String(name), data),
  onUpdate: (cb) => ipcRenderer.on('lmm:update', (_e, payload) => cb(payload)),
});
