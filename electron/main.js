const { app, BrowserWindow, ipcMain, dialog, protocol, net, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

const WEB_ROOT = path.join(__dirname, '..', 'dist', 'desktop');
const FAKE = process.env.LMM_FAKE_UPDATE; // dev only: "none" | "available" | "error"

protocol.registerSchemesAsPrivileged([
  { scheme: 'lmm', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

if (!app.requestSingleInstanceLock()) { app.quit(); }

/* ---------- settings (small JSON file in the user data folder) ---------- */
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
function readSettings() {
  try { return Object.assign({ autoUpdate: true, lastSaveDir: '' }, JSON.parse(fs.readFileSync(settingsFile(), 'utf8'))); }
  catch (e) { return { autoUpdate: true, lastSaveDir: '' }; }
}
function writeSettings(patch) {
  const s = Object.assign(readSettings(), patch);
  try { fs.mkdirSync(path.dirname(settingsFile()), { recursive: true }); fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2)); } catch (e) {}
  return s;
}

/* ---------- window ---------- */
let win = null;
function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 960, minHeight: 640, // below this the layout would start to deform
    backgroundColor: '#1a1411', title: 'Lara\'s Mixed Media', autoHideMenuBar: true,
    // No system title bar: the page draws its own drag strip; Windows draws only the minimise/maximise/close buttons at top right.
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#1a1411', symbolColor: '#f6f0e2', height: 36 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadURL('lmm://app/index.html');
  // Links open in the default browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('lmm://app/')) { e.preventDefault(); if (/^https:\/\//i.test(url)) shell.openExternal(url); } });
  // Autosave on close: ask the page to save first (at most a few seconds), then really close.
  win.on('close', (e) => {
    if (flushed) return;
    e.preventDefault();
    if (closing) return;
    closing = true;
    flushRenderer().then(() => { flushed = true; if (win && !win.isDestroyed()) win.close(); });
  });
  win.on('closed', () => { win = null; });
}
let flushed = false, closing = false;
function flushRenderer() {
  return new Promise((resolve) => {
    if (!win || win.isDestroyed()) return resolve();
    const t = setTimeout(finish, 4000);
    function finish() { clearTimeout(t); ipcMain.removeListener('lmm:flushed', finish); resolve(); }
    ipcMain.once('lmm:flushed', finish);
    win.webContents.send('lmm:flush');
  });
}

/* ---------- updates ---------- */
const send = (payload) => { if (win && !win.isDestroyed()) win.webContents.send('lmm:update', payload); };
let checking = false;
let autoUpdater = null;

function setupUpdater() {
  if (!app.isPackaged) return; // dev runs use the simulator below
  autoUpdater = require('electron-updater').autoUpdater;
  autoUpdater.autoDownload = true;          // download in the background once found
  autoUpdater.autoInstallOnAppQuit = true;  // install when the app is next closed
  autoUpdater.autoRunAppAfterInstall = true;
  autoUpdater.on('checking-for-update', () => send({ state: 'checking' }));
  autoUpdater.on('update-available', (i) => send({ state: 'available', version: i && i.version }));
  autoUpdater.on('update-not-available', () => { checking = false; send({ state: 'none' }); });
  autoUpdater.on('download-progress', (p) => send({ state: 'downloading', percent: p.percent }));
  autoUpdater.on('update-downloaded', () => { checking = false; updateReady = true; send({ state: 'ready' }); });
  autoUpdater.on('error', () => { checking = false; send({ state: 'error' }); });
}

function simulate() {
  send({ state: 'checking' });
  setTimeout(() => {
    if (FAKE === 'error') { checking = false; return send({ state: 'error' }); }
    if (FAKE !== 'available') { checking = false; return send({ state: 'none' }); }
    send({ state: 'available', version: '9.9.9' });
    let p = 0;
    const t = setInterval(() => { p += 20; if (p >= 100) { clearInterval(t); checking = false; send({ state: 'ready' }); } else send({ state: 'downloading', percent: p }); }, 400);
  }, 900);
}

let updateReady = false;
function checkForUpdates() {
  if (checking) return;
  checking = true;
  if (!autoUpdater) return simulate();
  autoUpdater.checkForUpdates().catch(() => { checking = false; send({ state: 'error' }); });
}

ipcMain.on('lmm:version', (e) => { e.returnValue = app.getVersion(); });
ipcMain.handle('lmm:get-settings', () => readSettings());
ipcMain.handle('lmm:set-auto-update', (_e, on) => writeSettings({ autoUpdate: !!on }));
ipcMain.handle('lmm:check', () => checkForUpdates());
ipcMain.handle('lmm:restart', async () => {
  await flushRenderer(); // projects are autosaved; make sure the latest change is on disk, then restart without a warning
  flushed = true;
  if (autoUpdater) autoUpdater.quitAndInstall(); else app.quit();
  return true;
});

/* ---------- projects: <userData>/projects/<id>/{project.json, thumb.jpg, p<N>.jpg} ---------- */
const projRoot = () => path.join(app.getPath('userData'), 'projects');
const okId = (s) => /^[a-z0-9]{6,40}$/.test(s);
const okName = (s) => /^[A-Za-z0-9_.-]{1,64}$/.test(s) && s !== '.' && s !== '..';
const projDir = (id) => { if (!okId(id)) throw new Error('bad project id'); return path.join(projRoot(), id); };
const fromApp = (e) => !e.senderFrame || /^lmm:\/\/app\//.test(e.senderFrame.url);
async function writeAtomic(file, data) { const tmp = file + '.tmp'; await fs.promises.writeFile(tmp, data); await fs.promises.rename(tmp, file); }
ipcMain.handle('lmm:proj-list', async (e) => {
  if (!fromApp(e)) return [];
  const out = [];
  let ids = []; try { ids = await fs.promises.readdir(projRoot()); } catch (err) { return out; }
  for (const id of ids) {
    if (!okId(id)) continue;
    try {
      const dir = projDir(id); const json = await fs.promises.readFile(path.join(dir, 'project.json'), 'utf8');
      let bytes = 0; for (const n of await fs.promises.readdir(dir)) { try { bytes += (await fs.promises.stat(path.join(dir, n))).size; } catch (err) {} }
      out.push({ id, json, bytes });
    } catch (err) {}
  }
  return out;
});
ipcMain.handle('lmm:proj-read', async (e, id, name) => {
  if (!fromApp(e) || !okName(name)) return null;
  try { return await fs.promises.readFile(path.join(projDir(id), name)); } catch (err) { return null; }
});
ipcMain.handle('lmm:proj-write', async (e, id, json, files, keep) => {
  if (!fromApp(e)) return false;
  const dir = projDir(id); await fs.promises.mkdir(dir, { recursive: true });
  for (const f of (files || [])) { if (!okName(f.name) || f.name === 'project.json') continue; await writeAtomic(path.join(dir, f.name), Buffer.from(f.data)); }
  if (Array.isArray(keep)) { // drop images that are no longer part of the project
    const ok = new Set(keep.concat(['project.json']));
    for (const n of await fs.promises.readdir(dir)) { if (!ok.has(n) && okName(n)) await fs.promises.rm(path.join(dir, n), { force: true }); }
  }
  await writeAtomic(path.join(dir, 'project.json'), json); // last, so a half-written save never hides an older good one
  return true;
});
ipcMain.handle('lmm:proj-remove', async (e, id) => {
  if (!fromApp(e)) return false;
  const dir = projDir(id); if (path.dirname(dir) !== projRoot()) return false;
  await fs.promises.rm(dir, { recursive: true, force: true }); return true;
});

/* ---------- saving exports: native Save dialog ---------- */
ipcMain.handle('lmm:save-file', async (_e, name, data) => {
  const safe = path.basename(String(name)).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'export';
  const s = readSettings();
  const start = path.join(s.lastSaveDir && fs.existsSync(s.lastSaveDir) ? s.lastSaveDir : app.getPath('documents'), safe);
  const r = await dialog.showSaveDialog(win, { defaultPath: start });
  if (r.canceled || !r.filePath) return { saved: false };
  await fs.promises.writeFile(r.filePath, Buffer.from(data));
  writeSettings({ lastSaveDir: path.dirname(r.filePath) });
  return { saved: true, path: r.filePath };
});

/* ---------- streamed exports: frames go to disk one at a time ---------- */
const outs = new Map(); let outSeq = 0;
const cleanName = (n) => path.basename(String(n)).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 180) || 'export';
function exportStart() { const s = readSettings(); return s.lastSaveDir && fs.existsSync(s.lastSaveDir) ? s.lastSaveDir : app.getPath('documents'); }
const TEST_OUT = process.env.LMM_TEST_OUT_DIR; // automated tests only: skips the dialogs
ipcMain.handle('lmm:out-folder', async (_e, sub) => {
  const r = TEST_OUT ? { canceled: false, filePaths: [TEST_OUT] } : await dialog.showOpenDialog(win, { title: 'Choose where to save the frames', defaultPath: exportStart(), properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return { ok: false };
  const base = r.filePaths[0]; const name = cleanName(sub);
  let dir = path.join(base, name), k = 2;
  while (fs.existsSync(dir)) dir = path.join(base, name + ' (' + (k++) + ')');
  await fs.promises.mkdir(dir, { recursive: true });
  writeSettings({ lastSaveDir: base });
  const h = ++outSeq; outs.set(h, { dir }); return { ok: true, handle: h, dir };
});
ipcMain.handle('lmm:out-write', async (_e, h, name, data) => {
  const o = outs.get(h); if (!o || !o.dir) throw new Error('Export folder is not open');
  await fs.promises.writeFile(path.join(o.dir, cleanName(name)), Buffer.from(data)); return true;
});
ipcMain.handle('lmm:out-file', async (_e, name) => {
  const r = TEST_OUT ? { canceled: false, filePath: path.join(TEST_OUT, cleanName(name)) } : await dialog.showSaveDialog(win, { defaultPath: path.join(exportStart(), cleanName(name)) });
  if (r.canceled || !r.filePath) return { ok: false };
  const fh = await fs.promises.open(r.filePath, 'w');
  writeSettings({ lastSaveDir: path.dirname(r.filePath) });
  const h = ++outSeq; outs.set(h, { fh, file: r.filePath }); return { ok: true, handle: h, file: r.filePath };
});
ipcMain.handle('lmm:out-append', async (_e, h, data) => {
  const o = outs.get(h); if (!o || !o.fh) throw new Error('Export file is not open');
  await o.fh.write(Buffer.from(data)); return true;
});
ipcMain.handle('lmm:out-end', async (_e, h, ok) => {
  const o = outs.get(h); if (!o) return false; outs.delete(h);
  if (o.fh) { await o.fh.close(); if (!ok) await fs.promises.rm(o.file, { force: true }); } // only removes the unfinished file this export created
  return true;
});

/* ---------- app protocol: serves dist/desktop as lmm://app/ ---------- */
function registerProtocol() {
  protocol.handle('lmm', (req) => {
    const u = new URL(req.url);
    let rel = decodeURIComponent(u.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.normalize(path.join(WEB_ROOT, rel));
    if (!file.startsWith(WEB_ROOT + path.sep)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
}

app.commandLine.appendSwitch('js-flags', '--max-old-space-size=4096');
app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  registerProtocol();
  setupUpdater();
  createWindow();
  // "Update automatically": check shortly after start, only when the switch is on.
  if (readSettings().autoUpdate) setTimeout(checkForUpdates, 4000);
  // Also check every 2 hours while the app stays open, so long sessions still get fixes.
  setInterval(() => { if (readSettings().autoUpdate && !updateReady) checkForUpdates(); }, 2 * 60 * 60 * 1000);
});
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());
