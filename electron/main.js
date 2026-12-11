const { app, BrowserWindow, ipcMain, dialog, protocol, net, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

const WEB_ROOT = path.join(__dirname, '..', 'dist', 'desktop');
const FAKE = process.env.LMM_FAKE_UPDATE; // dev only: "none" | "available" | "error"

protocol.registerSchemesAsPrivileged([
  { scheme: 'lmm', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

// The app was renamed (Lara's Mixed Media -> Lara's Mixed Media Composer). Electron derives the data folder from the
// app name, so pin it to the original folder or every existing project and setting would seem to vanish.
const APP_NAME = "Lara's Mixed Media Composer";
if (path.basename(app.getPath('userData')) === APP_NAME) // only the default; tests and users that set their own folder keep it
  app.setPath('userData', path.join(app.getPath('appData'), "Lara's Mixed Media"));

if (!app.requestSingleInstanceLock()) { app.quit(); }

/* ---------- settings (small JSON file in the user data folder) ---------- */
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const SETTING_DEFAULTS = { autoUpdate: true, lastSaveDir: '', projectsDir: '', exportsDir: '' };
function readSettings() {
  let s;
  try { s = Object.assign({}, SETTING_DEFAULTS, JSON.parse(fs.readFileSync(settingsFile(), 'utf8'))); }
  catch (e) { s = Object.assign({}, SETTING_DEFAULTS); }
  for (const k of ['projectsDir', 'exportsDir']) if (typeof s[k] !== 'string') s[k] = '';
  return s;
}
function writeSettings(patch) {
  const s = Object.assign(readSettings(), patch);
  try { fs.mkdirSync(path.dirname(settingsFile()), { recursive: true }); fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2)); } catch (e) {}
  return s;
}

/* ---------- dialogs (native; in development runs a JSON file named by LMM_TEST_DIALOGS can answer them, for the automated tests) ---------- */
const testAnswers = () => {
  if (app.isPackaged || !process.env.LMM_TEST_DIALOGS) return null;
  try { return JSON.parse(fs.readFileSync(process.env.LMM_TEST_DIALOGS, 'utf8')); } catch (e) { return null; }
};
const testLog = (t, what) => { if (t && t.log) { try { fs.appendFileSync(t.log, JSON.stringify(what) + '\n'); } catch (e) {} } };
const parentWin = () => (win && !win.isDestroyed() ? win : undefined);
async function askSave(opts) {
  const t = testAnswers(); if (t && t.save) { testLog(t, { dialog: 'save', defaultPath: opts.defaultPath }); return { canceled: false, filePath: t.save }; }
  return dialog.showSaveDialog(parentWin(), opts);
}
async function askOpen(opts) {
  const t = testAnswers(); if (t && t.open) { testLog(t, { dialog: 'open', defaultPath: opts.defaultPath }); return { canceled: false, filePaths: [t.open] }; }
  return dialog.showOpenDialog(parentWin(), opts);
}
async function askFolder(opts) {
  const t = testAnswers(); if (t && t.folder) { testLog(t, { dialog: 'folder', defaultPath: opts.defaultPath }); return { canceled: false, filePaths: [t.folder] }; }
  return dialog.showOpenDialog(parentWin(), Object.assign({ properties: ['openDirectory', 'createDirectory'] }, opts));
}
let boxCount = 0;
async function askBox(opts) {
  const t = testAnswers();
  if (t && Array.isArray(t.boxes)) { const i = t.boxes[Math.min(boxCount++, t.boxes.length - 1)]; testLog(t, { dialog: 'box', message: opts.message, answer: i }); return i; }
  const r = await dialog.showMessageBox(parentWin(), opts); return r.response;
}

/* ---------- folders: projects (default <userData>/projects) and exports (default Documents/LMM exports) ---------- */
const defaultProjDir = () => path.join(app.getPath('userData'), 'projects');
const defaultExportDir = () => app.getPath('documents');
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch (e) { return false; } };
let projFallback = false;
// A chosen folder that has gone missing (a removed drive, say) never makes us create it again or delete anything: we show the default folder and tell the person.
function projRoot() {
  const p = readSettings().projectsDir;
  if (p && path.isAbsolute(p)) { if (isDir(p)) { projFallback = false; return p; } projFallback = true; return defaultProjDir(); }
  projFallback = false; return defaultProjDir();
}
// Exports start in the folder chosen in Settings; with none chosen, in the folder used last time, else Documents (as before 1.0.6).
function exportsRoot() {
  const s = readSettings();
  if (s.exportsDir && path.isAbsolute(s.exportsDir) && isDir(s.exportsDir)) return s.exportsDir;
  if (s.lastSaveDir && isDir(s.lastSaveDir)) return s.lastSaveDir;
  return defaultExportDir();
}

/* ---------- window ---------- */
let win = null;
function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 960, minHeight: 640, // below this the layout would start to deform
    backgroundColor: '#1a1411', title: APP_NAME, autoHideMenuBar: true,
    // No system title bar: the page draws its own drag strip; Windows draws only the minimise/maximise/close buttons at top right.
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#1a1411', symbolColor: '#f6f0e2', height: 36 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadURL('lmm://app/index.html');
  // Links open in the default browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('lmm://app/')) { e.preventDefault(); if (/^https:\/\//i.test(url)) shell.openExternal(url); } });
  // Every way out (window close, quit, restart to update) first waits for the page to finish saving.
  win.on('close', (e) => {
    if (flushed) return;
    e.preventDefault();
    if (closing) return;
    closing = true;
    safeToLeave().then((ok) => { closing = false; if (ok) { flushed = true; if (win && !win.isDestroyed()) win.close(); } });
  });
  win.on('closed', () => { win = null; rendererReady = false; });
  win.webContents.on('did-start-loading', () => { rendererReady = false; });
}
let flushed = false, closing = false, quitting = false, rendererReady = false, flushInFlight = null;
const FLUSH_WAIT = 5000;
// Asks the page to save what is pending and waits for its answer: { ok:true } saved, { ok:false } saving failed, { ok:false, timedOut:true } no answer in time.
function flushRenderer(ms = FLUSH_WAIT) {
  if (!win || win.isDestroyed() || !rendererReady || win.webContents.isCrashed()) return Promise.resolve({ ok: true }); // nothing in the page to save
  if (!flushInFlight) {
    flushInFlight = new Promise((resolve) => {
      const done = (_e, r) => { ipcMain.removeListener('lmm:flushed', done); flushInFlight = null; resolve({ ok: !r || r.ok !== false }); };
      ipcMain.on('lmm:flushed', done);
      win.webContents.send('lmm:flush');
    });
  }
  return Promise.race([flushInFlight, new Promise((r) => setTimeout(() => r({ ok: false, timedOut: true }), ms))]);
}
// True when it is safe to close: everything is saved, or the person chose to leave anyway after we said what happened.
async function safeToLeave() {
  for (;;) {
    const r = await flushRenderer();
    if (r.ok) return true;
    const idx = await askBox({
      type: 'warning', title: APP_NAME, defaultId: 0, cancelId: 0, noLink: true,
      buttons: [r.timedOut ? 'Keep waiting' : 'Go back', 'Leave anyway'],
      message: r.timedOut ? 'Saving is taking longer than usual.' : 'Your latest changes could not be saved.',
      detail: r.timedOut
        ? 'Your project is still being saved. Wait a little longer, or leave now and risk losing your latest changes.'
        : 'This can happen when the disk is full or the projects folder is not available. Go back and use Save a copy to keep your work, or leave now and lose the latest changes.',
    });
    if (idx === 1) return true;
    if (!r.timedOut) return false;
  }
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
  if (!(await safeToLeave())) return false; // saved first; if saving fails and the person goes back, nothing restarts
  flushed = true;
  if (autoUpdater) autoUpdater.quitAndInstall(); else app.quit();
  return true;
});
ipcMain.on('lmm:renderer-ready', () => { rendererReady = true; drainOpen(); });

/* ---------- projects: <projects folder>/<id>/{project.json, thumb.jpg, p<N>.jpg} ---------- */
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

ipcMain.handle('lmm:proj-status', (e) => { if (!fromApp(e)) return null; const dir = projRoot(); return { fallback: projFallback, dir }; });
// Before an older project is migrated, keep a complete copy of it: <userData>/projects-backup/<id>-<timestamp>/. Nothing is ever removed from it.
ipcMain.handle('lmm:proj-backup', async (e, id) => {
  if (!fromApp(e)) return { ok: false };
  const src = projDir(id);
  const dest = path.join(app.getPath('userData'), 'projects-backup', id + '-' + new Date().toISOString().replace(/[:.]/g, '-'));
  await fs.promises.mkdir(dest, { recursive: true });
  for (const n of await fs.promises.readdir(src)) { if (okName(n) && !n.endsWith('.tmp')) await fs.promises.copyFile(path.join(src, n), path.join(dest, n), fs.constants.COPYFILE_EXCL); }
  return { ok: true, path: dest };
});

/* ---------- saving exports: native Save dialog, starting in the exports folder ---------- */
const safeFileName = (name, fallback) => path.basename(String(name)).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || fallback;
ipcMain.handle('lmm:save-file', async (_e, name, data) => {
  const safe = safeFileName(name, 'export');
  const r = await askSave({ defaultPath: path.join(exportsRoot(), safe) });
  if (r.canceled || !r.filePath) return { saved: false };
  await writeAtomic(r.filePath, Buffer.from(data));
  return { saved: true, path: r.filePath };
});

/* ---------- streamed exports: frames go to disk one at a time ---------- */
const outs = new Map(); let outSeq = 0;
const cleanName = (n) => path.basename(String(n)).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 180) || 'export';
const exportStart = () => exportsRoot();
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
// Free bytes where an open export goes ({ free: null } when that cannot be found out; the page then never blocks). Tests can set LMM_TEST_FREE_BYTES (development runs only).
ipcMain.handle('lmm:out-free', async (_e, h) => {
  const t = process.env.LMM_TEST_FREE_BYTES;
  if (!app.isPackaged && t !== undefined && t !== '') return { free: t === 'unknown' ? null : Number(t) };
  const o = outs.get(h); if (!o) return { free: null };
  try { const st = await fs.promises.statfs(o.dir || path.dirname(o.file)); const free = Number(st.bavail) * Number(st.bsize); return { free: isFinite(free) ? free : null }; }
  catch (err) { return { free: null }; }
});
ipcMain.handle('lmm:out-end', async (_e, h, ok) => {
  const o = outs.get(h); if (!o) return false; outs.delete(h);
  if (o.dir && !ok) { try { await fs.promises.rmdir(o.dir); } catch (err) {} } // the empty folder this export made; rmdir refuses when anything is inside
  if (o.fh) { await o.fh.close(); if (!ok) await fs.promises.rm(o.file, { force: true }); } // only removes the unfinished file this export created
  return true;
});

/* ---------- project files (.lmm): a zip with project.json and the photos; the page builds and checks the zip ---------- */
const MAX_LMM = 1024 * 1024 * 1024;
ipcMain.handle('lmm:save-copy', async (e, name, data) => {
  if (!fromApp(e)) return { saved: false };
  let safe = safeFileName(name, 'project.lmm'); if (!/\.lmm$/i.test(safe)) safe += '.lmm';
  const buf = Buffer.from(data);
  if (buf.length > MAX_LMM) return { saved: false, error: 'This project is bigger than 1 GB, which is too big for one project file.' };
  const r = await askSave({ title: 'Save a copy of this project', defaultPath: path.join(exportsRoot(), safe), filters: [{ name: APP_NAME + " project", extensions: ['lmm'] }] });
  if (r.canceled || !r.filePath) return { saved: false };
  const file = /\.lmm$/i.test(r.filePath) ? r.filePath : r.filePath + '.lmm';
  await writeAtomic(file, buf);
  return { saved: true, path: file };
});
async function readLmm(p) {
  const name = path.basename(String(p));
  try {
    if (!/\.lmm$/i.test(name)) return { name, error: 'This is not a project file. Project files end in .lmm.' };
    const st = await fs.promises.stat(p);
    if (!st.isFile()) return { name, error: 'This is not a project file.' };
    if (st.size > MAX_LMM) return { name, error: 'This project file is bigger than 1 GB, which is more than the app can open.' };
    return { name, data: await fs.promises.readFile(p) };
  } catch (err) { return { name, error: 'The file could not be read. Check that it still exists and try again.' }; }
}
ipcMain.handle('lmm:open-dialog', async (e) => {
  if (!fromApp(e)) return null;
  const r = await askOpen({ title: 'Open a project file', defaultPath: exportsRoot(), properties: ['openFile'], filters: [{ name: APP_NAME + " project", extensions: ['lmm'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  return readLmm(r.filePaths[0]);
});
// A .lmm given on the command line, by double-click (a second launch forwards its path to the first), or by the system's open-file event.
const pendingOpen = [];
const lmmFromArgs = (argv, cwd) => { for (const a of (argv || []).slice(1)) { if (typeof a === 'string' && !a.startsWith('-') && /\.lmm$/i.test(a)) return path.resolve(cwd || process.cwd(), a); } return null; };
function queueOpen(p) { if (p) { pendingOpen.push(p); drainOpen(); } }
async function drainOpen() {
  if (!rendererReady || !win || win.isDestroyed()) return;
  while (pendingOpen.length && rendererReady && win && !win.isDestroyed()) {
    const r = await readLmm(pendingOpen.shift());
    if (win && !win.isDestroyed()) win.webContents.send('lmm:open-project', r);
  }
}
app.on('open-file', (e, p) => { e.preventDefault(); queueOpen(p); });

/* ---------- folder settings ---------- */
const sameDir = (a, b) => { const n = (x) => path.resolve(x).replace(/[\\/]+$/, ''); return process.platform === 'win32' || process.platform === 'darwin' ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b); };
const inside = (child, parent) => { const c = path.resolve(child) + path.sep, p = path.resolve(parent) + path.sep; const f = (x) => (process.platform === 'win32' || process.platform === 'darwin' ? x.toLowerCase() : x); return f(c).startsWith(f(p)); };
async function canWrite(dir) {
  const t = path.join(dir, '.lmm-write-test-' + process.pid); // our own scratch file, removed straight away
  try { await fs.promises.writeFile(t, 'x'); await fs.promises.rm(t, { force: true }); return true; } catch (e) { return false; }
}
const projectIds = async (root) => { const out = []; let names = []; try { names = await fs.promises.readdir(root); } catch (e) { return out; } for (const id of names) { if (okId(id) && isDir(path.join(root, id)) && fs.existsSync(path.join(root, id, 'project.json'))) out.push(id); } return out; };
const dirFiles = async (d) => (await fs.promises.readdir(d)).filter((n) => okName(n) && !n.endsWith('.tmp'));
const crypto = require('crypto');
const hashFile = (f) => new Promise((res, rej) => { const h = crypto.createHash('sha256'); fs.createReadStream(f).on('data', (c) => h.update(c)).on('error', rej).on('end', () => res(h.digest('hex'))); });
async function dirSize(d) { let n = 0; for (const f of await dirFiles(d)) { try { n += (await fs.promises.stat(path.join(d, f))).size; } catch (e) {} } return n; }
async function sameContents(a, b, skip) {
  const fa = (await dirFiles(a)).filter((n) => n !== skip).sort(), fb = (await dirFiles(b)).filter((n) => n !== skip).sort();
  if (fa.join('/') !== fb.join('/')) return false;
  for (const f of fa) if ((await hashFile(path.join(a, f))) !== (await hashFile(path.join(b, f)))) return false;
  return true;
}
// Checks a folder chosen as the new projects folder. Returns { ok:false, message } in plain words, or { ok:true, ... } with the numbers for the confirmation.
async function planProjects(dest) {
  if (typeof dest !== 'string' || !path.isAbsolute(dest) || !isDir(dest)) return { ok: false, message: 'That folder could not be found. Choose another one.' };
  const src = projRoot();
  if (sameDir(src, dest)) return { ok: false, message: 'That is already your projects folder.' };
  if (inside(dest, src) || inside(src, dest)) return { ok: false, message: 'Choose a folder that is not inside the current projects folder, and not one that contains it.' };
  if (!(await canWrite(dest))) return { ok: false, message: 'The app cannot save into that folder. Choose another one, or check that it is not read-only.' };
  const ids = await projectIds(src); let bytes = 0; for (const id of ids) bytes += await dirSize(path.join(src, id));
  try { const fs2 = await fs.promises.statfs(dest); const free = fs2.bavail * fs2.bsize; if (free < bytes * 1.1 + 50e6) return { ok: false, message: 'There is not enough free space in that folder. Free up some space or choose another folder.' }; } catch (e) {}
  return { ok: true, path: dest, count: ids.length, bytes, existing: (await projectIds(dest)).length, from: src };
}
// Copies every project into the new folder, checks each copy against its original, and only then switches. Originals are never moved or deleted.
async function copyProjects(src, dest) {
  const ids = await projectIds(src), map = {}; let copied = 0, skipped = 0;
  for (const id of ids) {
    const from = path.join(src, id); let newId = id, to = path.join(dest, id);
    if (fs.existsSync(to)) {
      if (await sameContents(from, to)) { skipped++; map[id] = id; continue; }
      do { newId = Date.now().toString(36) + Math.random().toString(36).slice(2, 8); to = path.join(dest, newId); } while (fs.existsSync(to));
    }
    await fs.promises.mkdir(to, { recursive: true });
    for (const f of await dirFiles(from)) await fs.promises.copyFile(path.join(from, f), path.join(to, f), fs.constants.COPYFILE_EXCL);
    if (newId !== id) { // the folder already had a different project with this id: keep both, the incoming one as a copy
      const j = JSON.parse(await fs.promises.readFile(path.join(to, 'project.json'), 'utf8'));
      j.id = newId; j.name = String(j.name || 'Project').slice(0, 33) + ' (copy)';
      await writeAtomic(path.join(to, 'project.json'), JSON.stringify(j));
      if (!(await sameContents(from, to, 'project.json'))) throw new Error('verify');
    } else if (!(await sameContents(from, to))) throw new Error('verify');
    map[id] = newId; copied++;
  }
  return { map, copied, skipped };
}
ipcMain.handle('lmm:folders-get', async (e) => {
  if (!fromApp(e)) return null;
  const s = readSettings(), pr = projRoot();
  const ids = await projectIds(pr); let bytes = 0; for (const id of ids) bytes += await dirSize(path.join(pr, id));
  return {
    projects: { path: pr, isDefault: sameDir(pr, defaultProjDir()), defaultPath: defaultProjDir(), fallback: projFallback, chosen: s.projectsDir, count: ids.length, bytes },
    exports: { path: exportsRoot(), isDefault: !s.exportsDir || !isDir(s.exportsDir), defaultPath: defaultExportDir() },
  };
});
ipcMain.handle('lmm:folders-choose', async (e, kind) => {
  if (!fromApp(e)) return null;
  const start = kind === 'exports' ? exportsRoot() : projRoot();
  const r = await askFolder({ title: kind === 'exports' ? 'Choose the exports folder' : 'Choose the projects folder', defaultPath: start });
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
});
ipcMain.handle('lmm:folders-plan', async (e, dest) => (fromApp(e) ? planProjects(dest) : { ok: false, message: 'Not allowed.' }));
let moving = false;
ipcMain.handle('lmm:folders-apply', async (e, dest) => {
  if (!fromApp(e) || moving) return { ok: false, message: 'Another change is already running. Wait for it to finish.' };
  moving = true;
  try {
    const plan = await planProjects(dest); if (!plan.ok) return plan;
    const saved = await flushRenderer(); // latest changes onto disk before copying
    if (!saved.ok) return { ok: false, message: 'Your latest changes could not be saved, so nothing was copied. Try again in a moment.' };
    let res;
    try { res = await copyProjects(plan.from, dest); }
    catch (err) { return { ok: false, message: 'The copy could not be checked, so the app has stayed on the old folder and your projects are untouched. Some files may have been left in the new folder; it is safe to delete them. Try another folder.' }; }
    writeSettings({ projectsDir: sameDir(dest, defaultProjDir()) ? '' : dest });
    return { ok: true, path: dest, from: plan.from, copied: res.copied, skipped: res.skipped, map: res.map };
  } finally { moving = false; }
});
ipcMain.handle('lmm:exports-set', async (e, dest) => {
  if (!fromApp(e)) return { ok: false, message: 'Not allowed.' };
  if (dest === '') { writeSettings({ exportsDir: '' }); return { ok: true, path: exportsRoot() }; }
  if (typeof dest !== 'string' || !path.isAbsolute(dest) || !isDir(dest)) return { ok: false, message: 'That folder could not be found. Choose another one.' };
  if (!(await canWrite(dest))) return { ok: false, message: 'The app cannot save into that folder. Choose another one, or check that it is not read-only.' };
  writeSettings({ exportsDir: dest });
  return { ok: true, path: dest };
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
  queueOpen(lmmFromArgs(process.argv, process.cwd())); // opened by double-clicking a .lmm file
  // "Update automatically": check shortly after start, only when the switch is on.
  if (readSettings().autoUpdate) setTimeout(checkForUpdates, 4000);
  // Also check every 2 hours while the app stays open, so long sessions still get fixes.
  setInterval(() => { if (readSettings().autoUpdate && !updateReady) checkForUpdates(); }, 2 * 60 * 60 * 1000);
});
app.on('second-instance', (_e, argv, cwd) => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } queueOpen(lmmFromArgs(argv, cwd)); });
// Any quit (the app asked to quit, an update installing on exit, ...) saves first, even when no window close comes first.
app.on('before-quit', (e) => {
  if (flushed || !win || win.isDestroyed()) return;
  e.preventDefault();
  if (quitting) return;
  quitting = true;
  safeToLeave().then((ok) => { quitting = false; if (ok) { flushed = true; app.quit(); } });
});
app.on('window-all-closed', () => app.quit());
