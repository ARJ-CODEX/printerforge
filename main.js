'use strict';
/* PrinterForge main process — A.R.J. Least-privilege IPC, no shell,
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
  try {
    const st = await fsp.stat(settingsPath());
    if (!st.isFile() || st.size > 65536) throw new Error('settings file too large');
    settings = core.validateSettings(JSON.parse(await fsp.readFile(settingsPath(), 'utf8')));
  } catch { settings = core.validateSettings(null); }
  return settings;
}
/* Saves are serialized and in-memory settings change only after the
   rename succeeds: a failed (e.g. storage-full) save rolls back instead
   of silently diverging from disk, and concurrent saves cannot rename
   an older value over a newer one. */
let settingsQueue = Promise.resolve();
function saveSettings(next) {
  const task = settingsQueue.then(async () => {
    const validated = core.validateSettings(next);
    await fsp.mkdir(path.dirname(settingsPath()), { recursive: true });
    // Unique tmp name opened with 'wx': a pre-planted symlink at a fixed
    // .tmp path must never redirect this write outside the settings file.
    const tmp = settingsPath() + '.tmp-' + process.pid + '-' +
      Math.random().toString(36).slice(2);
    try {
      await fsp.writeFile(tmp, JSON.stringify(validated, null, 2),
        { mode: 0o600, flag: 'wx' });
      await fsp.rename(tmp, settingsPath());
    } catch (e) {
      try { await fsp.unlink(tmp); } catch { /* never created */ }
      throw e;
    }
    settings = validated;
    return settings;
  });
  settingsQueue = task.catch(() => {});
  return task;
}

/* Only the app's own index.html main frame may use IPC. */
const { pathToFileURL } = require('url');
function isTrustedSender(event) {
  try {
    const frame = event && event.senderFrame;
    if (!frame || frame.parent) return false;
    return frame.url === pathToFileURL(path.join(__dirname, 'index.html')).href;
  } catch { return false; }
}
function guard(handler) {
  return (event, input) => {
    if (!isTrustedSender(event)) throw new Error('Untrusted IPC sender.');
    return handler(event, input);
  };
}


/* ---------- Back/close law (2026-12-17) ----------
   Closing the window from the root screen always asks Stay/Exit first
   (Stay is the default). Unsaved data or a running operation gets
   stronger wording naming exactly what would be lost or stopped.
   Cleanup (child processes, timers, auto-revert/restore) runs only
   after Exit is confirmed, so a confirmed exit leaves no zombie or
   orphaned processes behind. Internal navigation stays immediate
   unless unsaved data or a running operation is involved. */
let arjAllowClose = false;
let arjClosePromptOpen = false;
const arjMainCloseState = () => engine.activeChildCount() > 0
    ? { running: true, detail: 'A printer action is still running and will be stopped.' } : null;
const arjCleanupBeforeExit = () => { engine.killAllChildren(); };
async function arjRendererCloseState(target) {
  try {
    if (!target || target.isDestroyed() || target.webContents.isDestroyed()) return null;
    return await Promise.race([
      target.webContents.executeJavaScript(
        'window.__arjCloseState ? window.__arjCloseState() : null'),
      new Promise(resolve => setTimeout(() => resolve(null), 1500)),
    ]);
  } catch { return null; }
}
function installCloseGuard(target) {
  target.on('close', event => {
    if (arjAllowClose) return;
    event.preventDefault();
    if (arjClosePromptOpen) return;
    arjClosePromptOpen = true;
    void (async () => {
      try {
        const states = [await arjRendererCloseState(target)];
        try { states.push(arjMainCloseState ? arjMainCloseState() : null); } catch {}
        const details = [];
        let dirty = false;
        let running = false;
        for (const state of states) {
          if (!state || typeof state !== 'object') continue;
          if (state.dirty) dirty = true;
          if (state.running) running = true;
          if (typeof state.detail === 'string' && state.detail.trim() &&
              !details.includes(state.detail.trim())) details.push(state.detail.trim());
        }
        const atRisk = dirty || running || details.length > 0;
        const { response } = await dialog.showMessageBox(target, {
          type: atRisk ? 'warning' : 'question',
          title: 'Exit PrinterForge?',
          message: atRisk
            ? 'Exit PrinterForge and discard or stop what is in progress?'
            : 'Exit PrinterForge?',
          detail: details.length ? details.join('\n\n')
            : 'Choose Stay to keep using PrinterForge, or Exit to close it.',
          buttons: ['Stay', 'Exit'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        if (response !== 1) return;
        try { await arjCleanupBeforeExit(); } catch {}
        arjAllowClose = true;
        if (!target.isDestroyed()) target.close();
      } finally {
        arjClosePromptOpen = false;
      }
    })();
  });
}

function createWindow() {
  arjAllowClose = false;
  arjClosePromptOpen = false;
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
  win.webContents.on('will-attach-webview', e => e.preventDefault());
  win.webContents.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  win.on('closed', () => { win = null; });
  installCloseGuard(win);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
  app.whenReady().then(async () => {
    await loadSettings();
    ipcMain.handle('pf:snapshot', guard(() => engine.snapshot()));
    ipcMain.handle('pf:settings-get', guard(() => settings));
    ipcMain.handle('pf:settings-set', guard((_e, input) => saveSettings(input)));
    // Mutations are two-step: an exact preview plus a single-use plan
    // token, then explicit confirmation. Both steps are validated again
    // in the engine against fresh CUPS state.
    ipcMain.handle('pf:plan', guard((_e, input) => engine.createPlan(input)));
    ipcMain.handle('pf:execute', guard((_e, input) => engine.executePlan(input)));
    ipcMain.handle('pf:cancel-plan', guard((_e, input) =>
      engine.cancelPlan(input && input.token)));
    ipcMain.handle('pf:history', guard(() => engine.history()));
    // Print-a-file: the file is chosen here in a native dialog and only
    // its name/size reach the renderer preview; the path stays in main.
    let choosingFile = false;
    ipcMain.handle('pf:print-file-plan', guard(async (_e, input) => {
      if (choosingFile) return { ok: false, error: 'A file chooser is already open.' };
      choosingFile = true;
      try {
        const { canceled, filePaths } = await dialog.showOpenDialog(win, {
          title: 'Choose a file to print', properties: ['openFile'],
        });
        if (canceled || !filePaths || !filePaths[0]) return { ok: false, canceled: true };
        const filePath = filePaths[0];
        let st;
        try { st = await fsp.stat(filePath); } catch {
          return { ok: false, error: 'That file could not be read. Nothing was printed.' };
        }
        if (!st.isFile() || st.size < 1 || st.size > 100_000_000) {
          return { ok: false, error: 'Choose a non-empty file up to 100 MB to print.' };
        }
        return await engine.createPrintFilePlan(input,
          { path: filePath, name: path.basename(filePath), size: st.size,
            mtimeMs: st.mtimeMs, dev: st.dev, ino: st.ino });
      } finally { choosingFile = false; }
    }));
    let exporting = false;
    ipcMain.handle('pf:export', guard(async (_e, input) => {
      if (exporting) return { ok: false, error: 'An export is already in progress.' };
      exporting = true;
      try {
      const kind = input && input.kind;
      if (!['json', 'text', 'csv'].includes(kind)) return { ok: false, error: 'Invalid export type.' };
      // Destination first, then fresh data: a report generated before a
      // long save-dialog wait would be stale by the time it is written.
      const { canceled, filePath } = await dialog.showSaveDialog(win, {
        title: 'Export PrinterForge report',
        defaultPath: `printerforge-report.${kind === 'json' ? 'json' : kind === 'csv' ? 'csv' : 'txt'}`,
        filters: [{ name: kind.toUpperCase(), extensions: [kind === 'text' ? 'txt' : kind] }],
      });
      if (canceled || !filePath) return { ok: false, canceled: true };
      // The report is generated in the main process from fresh system data,
      // never from renderer-supplied content. A failed or truncated
      // history read is disclosed in the report, never silently omitted.
      const snap = await engine.snapshot();
      const hist = await engine.history().catch(() => null);
      if (hist && hist.ok) {
        snap.completedJobs = hist.jobs;
        snap.completedTotal = hist.total;
        snap.completedTruncated = hist.truncated === true;
        snap.completedSkipped = hist.skipped || 0;
      } else {
        snap.historyError = (hist && hist.error) || 'history could not be read';
      }
      const report = engine.buildReport(snap);
      const body = kind === 'json' ? JSON.stringify(report, null, 2) + '\n'
        : kind === 'csv' ? core.buildReportCsv(report) : core.buildReportText(report);
      // Atomic write via a unique wx tmp file in the target directory,
      // then rename (replaces a planted symlink itself, never follows
      // it), then read back and verify byte-for-byte before success.
      const tmp = filePath + '.tmp-' + process.pid + '-' +
        Math.random().toString(36).slice(2);
      try {
        await fsp.writeFile(tmp, body, { mode: 0o600, flag: 'wx' });
        await fsp.rename(tmp, filePath);
      } catch (e) {
        try { await fsp.unlink(tmp); } catch { /* never created */ }
        return { ok: false, error: 'Export failed: the file could not be written.' };
      }
      const back = await fsp.readFile(filePath, 'utf8').catch(() => null);
      if (back !== body) {
        return { ok: false, error: 'Export could not be verified after writing. Check the file before relying on it.' };
      }
      return { ok: true, filePath };
      } finally { exporting = false; }
    }));
    // Both spellings: an anchor's href property normalizes a bare
    // origin to "...pages.dev/" with a trailing slash, so listing
    // only the slash-less form would refuse the apps/donate icons.
    const ARJ_LINKS = ['https://github.com/ARJ-CODEX',
      'https://arj-apps.pages.dev', 'https://arj-apps.pages.dev/',
      'https://arj-donate.pages.dev', 'https://arj-donate.pages.dev/'];
    ipcMain.handle('pf:open-link', guard((_e, input) => {
      const url = input && input.url;
      if (!ARJ_LINKS.includes(url)) throw new Error('Link not allowed.');
      return shell.openExternal(url);
    }));
    ipcMain.handle('pf:open-github', guard(() => shell.openExternal('https://github.com/ARJ-CODEX')));
    createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
}
app.on('before-quit', () => engine.killAllChildren());
app.on('window-all-closed', () => {
  engine.killAllChildren();
  if (process.platform !== 'darwin') app.quit();
});
