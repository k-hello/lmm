const { contextBridge, ipcRenderer, webFrame } = require('electron');
// Scale the whole UI up on big windows so it never looks lost; never below 1, never above 1.6.
// Window size is measured in device-independent pixels, so the page's own zoom does not feed back.
function fit() {
  const f = Math.max(1, Math.min(1.6, Math.min(window.outerWidth / 1300, window.outerHeight / 880)));
  webFrame.setZoomFactor(f);
  document.documentElement.style.setProperty('--dt', (36 / f) + 'px'); // keeps the title strip exactly as tall as the window buttons
}
window.addEventListener('resize', fit);
window.addEventListener('DOMContentLoaded', fit);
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
