const { contextBridge, ipcRenderer, webFrame } = require('electron');
// Scale the whole UI up on big windows so it never looks lost; never below 1, never above 1.6.
// Window size is measured in device-independent pixels, so the page's own zoom does not feed back.
function fit() {
  const f = Math.max(1, Math.min(1.6, Math.min(window.outerWidth / 1300, window.outerHeight / 860)));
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
  out: {
    pickFolder: (sub) => ipcRenderer.invoke('lmm:out-folder', String(sub)),
    write: (h, name, data) => ipcRenderer.invoke('lmm:out-write', h, String(name), data),
    openFile: (name) => ipcRenderer.invoke('lmm:out-file', String(name)),
    append: (h, data) => ipcRenderer.invoke('lmm:out-append', h, data),
    end: (h, ok) => ipcRenderer.invoke('lmm:out-end', h, !!ok),
  },
  projects: {
    list: () => ipcRenderer.invoke('lmm:proj-list'),
    read: (id, name) => ipcRenderer.invoke('lmm:proj-read', String(id), String(name)),
    write: (id, json, files, keep) => ipcRenderer.invoke('lmm:proj-write', String(id), String(json), files, keep),
    remove: (id) => ipcRenderer.invoke('lmm:proj-remove', String(id)),
  },
  // Main asks the page to save before the window closes; we answer when the save is done.
  onFlush: (cb) => ipcRenderer.on('lmm:flush', async () => { try { await cb(); } catch (e) {} ipcRenderer.send('lmm:flushed'); }),
  onUpdate: (cb) => ipcRenderer.on('lmm:update', (_e, payload) => cb(payload)),
});
