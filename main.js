'use strict';
/* PrinterForge main process by A.R.J. Least-privilege IPC, no shell,
   sandboxed renderer, tracked child processes killed on quit. */
const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const fsp = require('fs/promises');
const path = require('path');
const core = require('./core');
const engine = require('./engine');

let win = null;
let settings = core.validateSettings(null);

function settingsPath() { return path.join(app.getPath('userData'), 'settings.json'); }
async function loadSettings() {
  try { settings = core.validateSettings(JSON.parse(await fsp.readFile(settingsPath(), 'utf8'))); }
  catch { settings = core.validateSettings(null); }
  return settings;
}
async function saveSettings(next) {
  settings = core.validateSettings(next);
  await fsp.mkdir(path.dirname(settingsPath()), { recursive: true });
  const tmp = settingsPath() + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify(settings, null, 2), { mode: 0o600 });
  await fsp.rename(tmp, settingsPath());
  return settings;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1220, height: 840, minWidth: 380, minHeight: 560,
    backgroundColor: '#0a0a0c', title: 'PrinterForge',
    icon: path.join(__dirname, 'icon-512.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'index.html'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.on('closed', () => { win = null; });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
  app.whenReady().then(async () => {
    await loadSettings();
    ipcMain.handle('pf:snapshot', () => engine.snapshot());
    ipcMain.handle('pf:settings-get', () => settings);
    ipcMain.handle('pf:settings-set', (_e, input) => saveSettings(input));
    // Mutations are two-step: an exact preview plus a single-use plan
    // token, then explicit confirmation. Both steps are validated again
    // in the engine against fresh CUPS state.
    ipcMain.handle('pf:plan', (_e, input) => engine.createPlan(input));
    ipcMain.handle('pf:execute', (_e, input) => engine.executePlan(input));
    ipcMain.handle('pf:export', async (_e, input) => {
      const kind = input && input.kind;
      if (!['json', 'text'].includes(kind)) return { ok: false, error: 'Invalid export type.' };
      // The report is generated in the main process from fresh system data,
      // never from renderer-supplied content.
      const report = engine.buildReport(await engine.snapshot());
      const { canceled, filePath } = await dialog.showSaveDialog(win, {
        title: 'Export PrinterForge report',
        defaultPath: kind === 'json' ? 'printerforge-report.json' : 'printerforge-report.txt',
        filters: [{ name: kind === 'json' ? 'JSON' : 'Text', extensions: [kind === 'json' ? 'json' : 'txt'] }],
      });
      if (canceled || !filePath) return { ok: false, canceled: true };
      const body = kind === 'json' ? JSON.stringify(report, null, 2) + '\n' : core.buildReportText(report);
      await fsp.writeFile(filePath, body, 'utf8');
      return { ok: true, filePath };
    });
    ipcMain.handle('pf:open-github', () => shell.openExternal('https://github.com/ARJ-CODEX'));
    createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
}
app.on('before-quit', () => engine.killAllChildren());
app.on('window-all-closed', () => {
  engine.killAllChildren();
  if (process.platform !== 'darwin') app.quit();
});
