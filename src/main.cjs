'use strict';

/**
 * AI Shell desktop — Electron main process.
 *
 * Owns one dsh host child process: seeds $DSH_HOME/profiles/aishell from
 * the bundled profile, spawns the bundled Node runtime on a dedicated
 * loopback port (3090+, never the dsh CLI defaults 3080/3081), waits for
 * the GUI, and loads the tokenized URL. The host runs next to any dsh the
 * user starts themselves — this app owns its full lifecycle.
 */

const { app, BrowserWindow, ipcMain, shell, Menu } = require('electron');
const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  resolveRuntimePaths,
  resolveDshHome,
  childEnv,
  readStampFile,
  profileAction,
  applyProfileSeed,
  findHostPort,
  waitForGui,
  parseTokenUrlLine,
  ensureProfileFallbacks,
  PROFILE_NAME,
} = require('./runtime.cjs');

const READY_TIMEOUT_MS = 180000;
const LOG_TAIL_LINES = 200;

/** @type {BrowserWindow | null} */
let mainWindow = null;
/** @type {import('node:child_process').ChildProcess | null} */
let hostChild = null;
let quitting = false;
let logStream = null;
let tokenUrl = null;
const logTail = [];

function resourcesRoot() {
  return app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', 'resources');
}

function logFilePath() {
  return path.join(app.getPath('logs'), 'aishell-host.log');
}

function pushLogLine(line) {
  logTail.push(line);
  if (logTail.length > LOG_TAIL_LINES) logTail.shift();
  if (logStream !== null) logStream.write(line + '\n');
  const url = parseTokenUrlLine(line);
  if (url !== undefined) tokenUrl = url;
}

function setStatus(text) {
  if (mainWindow !== null && !mainWindow.isDestroyed()) mainWindow.webContents.send('desktop:status', text);
}

function startHost(runtime, home, port) {
  const nodePaths = [
    path.join(runtime.runtimeRoot, 'host', 'node_modules'),
    path.join(home, 'profiles', 'node_modules'),
  ];
  if (process.platform === 'win32' && process.env.APPDATA) {
    const globalNpm = path.join(process.env.APPDATA, 'npm', 'node_modules');
    if (fs.existsSync(globalNpm)) nodePaths.push(globalNpm);
  }
  // Boot the seeded aishell profile (not the shipped `web` profile). The dsh
  // CLI treats a bare first positional as the profile name — `bin.js web ...`
  // would boot the official DeepSeek `web` profile and ignore our seeded
  // ~/.aishell/profiles/aishell entirely. `--profile aishell` selects our
  // profile; dsh-web-app in its bundles makes the host serve the web UI.
  const args = [runtime.hostBin, '--profile', PROFILE_NAME, '--no-open', '--host', '127.0.0.1', '--port', String(port)];
  const child = spawn(runtime.nodeBin, args, {
    cwd: home,
    env: childEnv(home, runtime.nodeHome, process.platform, process.env, nodePaths),
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  const onData = (chunk) => {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (line !== '') pushLogLine(line);
    }
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  return child;
}

function stopHost(child) {
  return new Promise((resolvePromise) => {
    if (child.exitCode !== null || child.signalCode !== null) { resolvePromise(); return; }
    const force = setTimeout(() => {
      if (process.platform === 'win32') {
        execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], () => resolvePromise());
      } else {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* gone */ } }
        resolvePromise();
      }
    }, 5000);
    child.once('exit', () => { clearTimeout(force); resolvePromise(); });
    if (process.platform === 'win32') {
      execFile('taskkill', ['/pid', String(child.pid), '/T'], () => {});
    } else {
      try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
    }
  });
}

function isGuiUrl(url) {
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(url);
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: 'AI Shell',
    backgroundColor: '#0B0F19',
    // No `icon`: the native title-bar icon would duplicate the sidebar brand
    // mark. GNOME/KDE system apps ship the same way — a titled bar with no
    // icon, just window controls. The app identity (icon + name) still
    // reaches the desktop environment via app.setName and the .desktop entry.
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  // The DSH host serves an HTML page whose <title> is "DeepSeek Harness".
  // Block that overwrite so the window keeps "AI Shell" — but let our own
  // error/splash pages set their titles (e.g. "AI Shell — startup problem").
  window.on('page-title-updated', (event, title) => {
    if (!title.startsWith('AI Shell')) event.preventDefault();
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url) && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(url) && !url.startsWith('file://')) {
      event.preventDefault();
      if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    }
  });
  window.on('focus', () => { window.flashFrame(false); });
  window.on('closed', () => { if (mainWindow === window) mainWindow = null; });
  return window;
}

async function showError(message) {
  if (mainWindow === null || mainWindow.isDestroyed()) return;
  await mainWindow.loadFile(path.join(__dirname, 'error.html'));
  mainWindow.webContents.send('desktop:error', {
    message,
    log: logTail.join('\n'),
    logFile: logFilePath(),
  });
}

async function boot() {
  const runtime = resolveRuntimePaths(resourcesRoot(), process.platform, process.arch, app.isPackaged);
  const home = resolveDshHome(process.env, os.homedir());
  pushLogLine('[desktop] home: ' + home);

  if (!fs.existsSync(runtime.nodeBin)) throw new Error('bundled Node runtime is missing: ' + runtime.nodeBin);
  if (!fs.existsSync(runtime.hostBin)) throw new Error('bundled dsh host is missing: ' + runtime.hostBin);

  const stamp = readStampFile(runtime.stampFile);
  const stampText = stamp === undefined ? 'unknown' : [stamp.host, stamp.profile].join(' / ');
  const profileDir = path.join(home, 'profiles', PROFILE_NAME);
  const action = profileAction(profileDir, stampText);
  if (action !== 'leave') {
    setStatus(action === 'seed' ? 'Installing the bundled profile…' : 'Updating the bundled profile…');
    pushLogLine('[desktop] profile action: ' + action + ' (' + stampText + ')');
    applyProfileSeed(runtime.profileSeed, profileDir, action, stampText, { appVersion: app.getVersion() });
  }

  try { ensureProfileFallbacks(home, path.join(runtime.runtimeRoot, 'host')); }
  catch (error) { pushLogLine('[desktop] fallback healing warning: ' + String(error?.message ?? error)); }

  setStatus('Starting the host…');
  const port = await findHostPort();
  pushLogLine('[desktop] spawning host on 127.0.0.1:' + port);
  hostChild = startHost(runtime, home, port);
  const child = hostChild;
  let exited = false;
  child.once('exit', (code, signal) => {
    exited = true;
    pushLogLine('[desktop] host exited: code=' + String(code) + ' signal=' + String(signal));
    if (!quitting) void showError('The host process stopped unexpectedly.');
  });
  await waitForGui(port, { deadlineMs: READY_TIMEOUT_MS, isAlive: () => !exited });
  for (let waited = 0; tokenUrl === null && waited < 5000; waited += 250) {
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
  }
  const target = tokenUrl ?? ('http://127.0.0.1:' + port + '/');
  pushLogLine('[desktop] GUI ready, loading ' + (tokenUrl === null ? 'the bare URL' : 'the tokenized URL'));
  await mainWindow.loadURL(target);
}

async function run() {
  // Close any previous window (e.g. the error page) before creating a new
  // one on retry, so we don't orphan a stale window.
  if (mainWindow !== null && !mainWindow.isDestroyed()) mainWindow.destroy();
  mainWindow = createWindow();
  await mainWindow.loadFile(path.join(__dirname, 'splash.html'));
  try { await boot(); }
  catch (error) {
    pushLogLine('[desktop] boot failed: ' + String(error?.message ?? error));
    await showError(String(error?.message ?? error));
  }
}

// Set the application name early. On Linux this becomes the Wayland app_id
// and WM_CLASS, which the desktop environment uses to match the running
// window to its .desktop entry (application menu icon + display name).
app.setName('aishell');
// Drop the default Electron menu bar (File/Edit/View/Window/Help) — it is
// meaningless for a hosted web UI and only adds a redundant row above the
// DSH interface. VS Code / Slack / Discord all do the same.
Menu.setApplicationMenu(null);

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow === null || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.whenReady().then(run).catch((error) => { console.error(error); app.quit(); });
}

app.on('window-all-closed', () => { app.quit(); });

app.on('before-quit', (event) => {
  if (quitting) return;
  quitting = true;
  if (hostChild !== null) {
    event.preventDefault();
    const child = hostChild;
    hostChild = null;
    void stopHost(child).then(() => app.quit());
  }
});

ipcMain.on('desktop:retry', () => { if (!quitting) void run(); });
ipcMain.on('desktop:reveal-log', () => { shell.showItemInFolder(logFilePath()); });
ipcMain.on('desktop:quit', () => { app.quit(); });

app.whenReady().then(() => {
  try {
    fs.mkdirSync(path.dirname(logFilePath()), { recursive: true });
    logStream = fs.createWriteStream(logFilePath(), { flags: 'a' });
  } catch { logStream = null; }
});
