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
  win.on('closed', () => { win = null; });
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
  autoUpdater.on('update-downloaded', () => { checking = false; send({ state: 'ready' }); });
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
ipcMain.handle('lmm:restart', async (_e, hasWork) => {
  if (hasWork) {
    const r = await dialog.showMessageBox(win, {
      type: 'question', buttons: ['Not now', 'Restart anyway'], defaultId: 0, cancelId: 0,
      title: 'Restart to update',
      message: 'Restart now?',
      detail: 'Your frames only live in memory. Export them first if you want to keep them. The update also installs the next time you close the app.',
    });
    if (r.response !== 1) return false;
  }
  if (autoUpdater) autoUpdater.quitAndInstall(); else app.quit();
  return true;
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

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  registerProtocol();
  setupUpdater();
  createWindow();
  // "Update automatically": check shortly after start, only when the switch is on.
  if (readSettings().autoUpdate) setTimeout(checkForUpdates, 4000);
});
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());
