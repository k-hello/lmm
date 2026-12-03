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
  restart: () => ipcRenderer.invoke('lmm:restart'),
  saveFile: (name, data) => ipcRenderer.invoke('lmm:save-file', String(name), data),
  out: {
    pickFolder: (sub) => ipcRenderer.invoke('lmm:out-folder', String(sub)),
    write: (h, name, data) => ipcRenderer.invoke('lmm:out-write', h, String(name), data),
    openFile: (name) => ipcRenderer.invoke('lmm:out-file', String(name)),
    append: (h, data) => ipcRenderer.invoke('lmm:out-append', h, data),
    end: (h, ok) => ipcRenderer.invoke('lmm:out-end', h, !!ok),
    freeSpace: (h) => ipcRenderer.invoke('lmm:out-free', h),
  },
  projects: {
    list: () => ipcRenderer.invoke('lmm:proj-list'),
    read: (id, name) => ipcRenderer.invoke('lmm:proj-read', String(id), String(name)),
    write: (id, json, files, keep) => ipcRenderer.invoke('lmm:proj-write', String(id), String(json), files, keep),
    remove: (id) => ipcRenderer.invoke('lmm:proj-remove', String(id)),
    backup: (id) => ipcRenderer.invoke('lmm:proj-backup', String(id)),
    status: () => ipcRenderer.invoke('lmm:proj-status'),
  },
  saveCopy: (name, data) => ipcRenderer.invoke('lmm:save-copy', String(name), data),
  openProjectDialog: () => ipcRenderer.invoke('lmm:open-dialog'),
  // A .lmm file the app was asked to open (double-click, command line, or the Open dialog's twin); { name, data } or { name, error }.
  onOpenFile: (cb) => ipcRenderer.on('lmm:open-project', (_e, f) => cb(f)),
  folders: {
    get: () => ipcRenderer.invoke('lmm:folders-get'),
    choose: (kind) => ipcRenderer.invoke('lmm:folders-choose', String(kind)),
    plan: (dir) => ipcRenderer.invoke('lmm:folders-plan', String(dir)),
    apply: (dir) => ipcRenderer.invoke('lmm:folders-apply', String(dir)),
    setExports: (dir) => ipcRenderer.invoke('lmm:exports-set', String(dir)),
  },
  // Tells the main process the page can now answer save requests and receive files to open.
  ready: () => ipcRenderer.send('lmm:renderer-ready'),
  // Main asks the page to save before the window closes; we answer when the save is done.
  // The answer says whether the save worked; a failed save is reported so the main process can tell the person.
  onFlush: (cb) => ipcRenderer.on('lmm:flush', async () => { let ok = true; try { ok = (await cb()) !== false; } catch (e) { ok = false; } ipcRenderer.send('lmm:flushed', { ok }); }),
  onUpdate: (cb) => ipcRenderer.on('lmm:update', (_e, payload) => cb(payload)),
});
