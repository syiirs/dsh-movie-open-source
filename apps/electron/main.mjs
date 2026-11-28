import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, net, shell } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHost, writeObject } from './host.mjs';
import { createPlayback } from './playback.mjs';
import { createRelease } from './release.mjs';
import { createCompanion } from './companion.mjs';

const program = path.dirname(fileURLToPath(import.meta.url));
const install = process.defaultApp ? (process.env.DSH_ELECTRON_INSTALL || program) : path.dirname(process.execPath);
const home = path.resolve(process.env.DSH_DESKTOP_HOME || path.join(app.getPath('appData'), '..', 'Local', 'DSH Movie'));
const fixture = process.env.DSH_ELECTRON_FIXTURE === '1';
if (fixture && !process.env.DSH_DESKTOP_HOME) throw new Error('fixture 模式需要指定独立资料目录');
fs.mkdirSync(path.join(home, 'electron'), { recursive: true });
app.setPath('userData', path.join(home, 'electron'));
app.setAppUserModelId('app.dshmovie.desktop');
app.setName('DSH 影视');

const host = createHost({ install, home, fixture, site: process.env.DSH_ELECTRON_SITE || path.join(install, 'site'),
  runtime: process.env.DSH_ELECTRON_TOOLS || path.join(install, 'runtime') });
const player = createPlayback(host);
const release = createRelease(host, (url, init) => net.fetch(url, init));
let companion;
let window;
let closing = false;
let stopped = false;
let preparing;
const updateLifetime = new AbortController();
let checking;
let showUpdateResult = false;

function event(value) {
  if (window && !window.isDestroyed()) window.webContents.send('dsh:event', value);
}

function warn(error) {
  if (!closing && window && !window.isDestroyed()) {
    void dialog.showMessageBox(window, { type: 'error', title: 'DSH 影视', message: String(error.message || error).slice(0, 250) });
  }
}

function authorize(event) {
  if (closing || event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame ||
      !event.senderFrame || new URL(event.senderFrame.url).origin !== host.origin) throw new Error('此操作需要片库窗口');
}

function reportRife(state, percent = 0, error = '') {
  event({ type: 'rife-component', state, percent, error });
}

async function openExternal(link) {
  const url = new URL(link);
  if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) await shell.openExternal(url.href);
}

function checkUpdate(manual = false) {
  if (manual) showUpdateResult = true;
  checking ??= runUpdate().finally(() => {
    checking = undefined;
    showUpdateResult = false;
  });
  return checking;
}

async function runUpdate() {
  let downloading;
  const signal = updateLifetime.signal;
  function report(percent) {
    event({ type: 'update-download', download: downloading ? { version: downloading, percent } : null });
    if (window && !window.isDestroyed()) window.setProgressBar(downloading ? percent / 100 : -1);
  }
  try {
    const setup = await release.checkUpdate(async version => {
      if (closing) return false;
      const answer = await dialog.showMessageBox(window, {
        title: '检查更新', type: 'question', buttons: ['下载并安装', '稍后'], defaultId: 0, cancelId: 1,
        message: '发现新版本 ' + version, detail: '下载后，客户端将重新启动完成安装。',
        signal,
      });
      if (answer.response !== 0 || closing) return false;
      downloading = version;
      report(0);
      return true;
    }, report, signal);
    if (setup === false || closing) return;
    if (!setup) {
      if (showUpdateResult) await dialog.showMessageBox(window, { type: 'info', message: '当前已是最新版本。', signal });
      return;
    }
    const process = spawn(setup, ['--wait-pid', String(globalThis.process.pid)], {
      env: { ...globalThis.process.env, DSH_DESKTOP_HOME: home }, detached: true, stdio: 'ignore', windowsHide: true,
    });
    await new Promise((resolve, reject) => { process.once('spawn', resolve); process.once('error', reject); });
    process.unref();
    app.quit();
  } catch (error) {
    if (showUpdateResult || downloading) warn(error);
  } finally {
    if (downloading) {
      downloading = undefined;
      report(0);
    }
  }
}

async function desktop(action) {
  if (typeof action !== 'string' || action.length > 800 * 1024) throw new Error('客户端请求格式无效');
  if (action.startsWith('save-config:')) {
    const contents = JSON.parse(action.slice('save-config:'.length));
    const result = await dialog.showSaveDialog(window, {
      title: '导出配置备份', defaultPath: 'DSH-影视配置.dshconfig', filters: [{ name: 'DSH 影视配置', extensions: ['dshconfig'] }],
    });
    if (!result.canceled && result.filePath) writeObject(result.filePath, contents);
    return;
  }
  switch (action) {
    case 'theme-dark':
    case 'theme-light':
      nativeTheme.themeSource = action.slice(6);
      return;
    case 'open-cloud':
      return openExternal(new URL('/@manage', host.cloud.openlistUrl));
    case 'copy-cloud-password':
      if (!host.managedCloud) throw new Error('请先启用客户端自带的 OpenList。');
      clipboard.writeText(host.cloud.openlistPass || '');
      return;
    case 'import-cloud': {
      const result = await dialog.showOpenDialog(window, { title: '导入网盘配置', properties: ['openFile'],
        filters: [{ name: '网盘配置文件', extensions: ['json'] }] });
      if (!result.canceled && result.filePaths[0]) {
        await host.importCloud(result.filePaths[0]);
        event('cloud-profiles-updated');
      }
      return;
    }
    case 'check-updates':
      return checkUpdate(true);
    case 'rife-status':
      reportRife(host.rife ? 'ready' : preparing ? 'downloading' : 'missing');
      return;
    case 'prepare-rife':
      if (host.rife || preparing) return;
      reportRife('downloading');
      preparing = release.prepareRife(percent => reportRife('downloading', percent));
      try {
        await preparing;
        reportRife('ready', 100);
      } catch (error) { reportRife('failed', 0, String(error.message)); }
      finally { preparing = undefined; }
      return;
    default:
      throw new Error('未知的客户端操作');
  }
}

async function begin() {
  await host.start();
  companion = createCompanion(host, player);
  Menu.setApplicationMenu(null);
  ipcMain.handle('dsh:desktop', async (event, action) => {
    authorize(event);
    try { await desktop(action); } catch (error) { warn(error); }
  });
  ipcMain.handle('dsh:play', async (event, uri) => {
    authorize(event);
    try { await player.play(uri); } catch (error) { warn(error); }
  });
  ipcMain.handle('dsh:companion', async (event, action, value) => {
    authorize(event);
    switch (action) {
      case 'info': return companion.info();
      case 'start': return companion.start(value);
      case 'code': return companion.rotateCode();
      case 'revoke': return companion.revoke(value);
      case 'stop': await companion.stop(); return companion.info();
      default: throw new Error('未知的局域网操作');
    }
  });
  window = new BrowserWindow({
    width: 1280, height: 800, minWidth: 790, minHeight: 520, show: false, title: 'DSH 影视',
    backgroundColor: '#131416', webPreferences: {
      preload: path.join(program, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false,
    },
  });
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  window.webContents.session.setPermissionCheckHandler(() => false);
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  window.webContents.on('will-navigate', (event, uri) => {
    if (new URL(uri).origin === host.origin) return;
    event.preventDefault();
    if (uri.startsWith('mpvplay://play?')) Promise.resolve().then(() => player.play(uri)).catch(warn);
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    void openExternal(url).catch(warn);
    return { action: 'deny' };
  });
  window.once('ready-to-show', () => {
    window.show();
    void checkUpdate();
  });
  await window.loadURL(host.origin);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { window?.restore(); window?.focus(); });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', event => {
    if (stopped) return;
    event.preventDefault();
    if (closing) return;
    closing = true;
    updateLifetime.abort();
    void Promise.allSettled([player.stop(), companion?.stop(), checking]).finally(() => {
      host.stop();
      stopped = true;
      app.quit();
    });
  });
  void app.whenReady().then(begin).catch(error => {
    if (!closing) dialog.showErrorBox('DSH 影视', String(error.message || error).slice(0, 250));
    app.quit();
  });
}
