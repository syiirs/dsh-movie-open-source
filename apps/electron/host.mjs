import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export function readObject(file, fallback = {}) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

export function writeObject(file, value) {
  const tmp = file + '.' + randomBytes(8).toString('hex') + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
}

async function freePort() {
  const socket = net.createServer();
  return new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', () => {
      const { port } = socket.address();
      socket.close(error => error ? reject(error) : resolve(port));
    });
  });
}

function run(executable, args, options) {
  return new Promise((resolve, reject) => {
    const process = spawn(executable, args, { ...options, windowsHide: true });
    let output = '';
    process.stdout.setEncoding('utf8').on('data', chunk => { output = (output + chunk).slice(-16384); });
    process.stderr.resume();
    process.once('error', reject);
    process.once('close', code => resolve({ code, output }));
  });
}

async function waitFor(child, origin, endpoint, check) {
  for (let attempt = 0; attempt < 80 && child.exitCode === null; attempt++) {
    try {
      const response = await fetch(origin + endpoint, { signal: AbortSignal.timeout(900) });
      if (response.ok && check(await response.json())) return;
    } catch { /* The local service is still starting. */ }
    await delay(250);
  }
  throw new Error('本机服务启动失败，请查看客户端日志。');
}

function startLogged(executable, args, options, file) {
  if (fs.existsSync(file) && fs.statSync(file).size > 4 * 1024 * 1024) fs.renameSync(file, file + '.old');
  const fd = fs.openSync(file, 'a');
  try {
    const child = spawn(executable, args, { ...options, windowsHide: true, stdio: ['ignore', fd, fd] });
    child.on('error', error => fs.appendFileSync(file, String(error) + '\n'));
    return child;
  } finally { fs.closeSync(fd); }
}

export function createHost({ install, site, runtime, home, fixture = false }) {
  const data = path.join(home, 'data');
  const logs = path.join(home, 'logs');
  const skill = path.join(home, 'local-config');
  const list = path.join(home, 'openlist');
  const listData = path.join(list, 'data');
  const config = path.join(home, 'mpv', 'portable_config');
  const temp = path.join(home, 'temp');
  const settings = path.join(data, 'settings.json');
  const marker = path.join(home, 'managed-openlist-url');
  const node = path.join(runtime, 'node', 'node.exe');
  const mpv = path.join(runtime, 'mpv', 'mpv.exe');
  const db = path.join(data, 'dsh-movie.db');
  let origin;
  let listProcess;
  let siteProcess;
  let rifePath;
  let closing = false;

  function options(extra = {}) {
    const env = { ...process.env };
    for (const key of ['DSH_AUTH_TOKEN', 'DAV_ROOT', 'DAV_AUTH', 'PLAY_REQ', 'NODE_OPTIONS', 'NODE_PATH',
      'BAIDU_COOKIE', 'BAIDU_COOKIE_FILE', 'DSH_MPV_WINDOW_ID', 'DSH_MPV_CONTROL', 'MPVVOD_DUMP_ARGS']) delete env[key];
    const python = path.join(rifePath || runtime, 'python312');
    return { cwd: site, env: Object.assign(env, {
      DSH_ROOT: site, DSH_DATA_DIR: data, DSH_DB: db, DSH_INDEX: path.join(data, 'index.json'), DSH_LOG_DIR: logs,
      DSH_OPENLIST: list, DSH_DESKTOP_HOME: home, DSH_DESKTOP_OPENLIST_DATA: listData,
      DSH_CATALOG_PUBLIC_KEY: path.join(install, 'updates-public.pem'), DSH_NODE: node, DSH_IDLE_MINUTES: '0',
      DSH_API: origin, PORT: new URL(origin).port, HOST: '127.0.0.1', COVERS_DIR: list, IMG_CACHE_DIR: path.join(list, 'covers_all'),
      THUMBS_DIR: path.join(data, 'thumbs'), BAIDU_SKILL_DIR: skill, SKILL_DIR: skill, BAIDU_WEB_DIR: path.join(home, 'posters'),
      EGO_TRANSFER_DIR: path.join(temp, 'ego'), TMDB_KEY_FILE: path.join(skill, 'tmdb_key.txt'), MPV_CONFIG_DIR: config,
      MPV_VS_DIR: path.join(config, 'vs'), VS_VENV_DIR: python, DSH_DESKTOP_RIFE_READY: rifePath ? '1' : '0',
      FFPROBE: path.join(runtime, 'ffmpeg', 'ffprobe.exe'), FFMPEG_DIR: path.join(runtime, 'ffmpeg'), TEMP: temp, TMP: temp,
      ...(rifePath ? { PATH: python + path.delimiter + env.PATH } : {}), ...extra,
    }) };
  }

  function nodeArgs(script, args = []) {
    return ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', path.join(site, script), ...args];
  }

  async function startOpenList(values) {
    const location = path.join(listData, 'config.json');
    const openlist = path.join(runtime, 'openlist', 'openlist.exe');
    let password = values.openlistPass;
    if (!fs.existsSync(location) || !password) {
      password = randomBytes(24).toString('hex');
      const initialized = await run(openlist, ['admin', 'set', password, '--data', listData], {
        cwd: list, env: { ...process.env, OPENLIST_ADMIN_PASSWORD: password }, signal: AbortSignal.timeout(20000),
      });
      if (initialized.code !== 0 || !fs.existsSync(location)) throw new Error('本机 OpenList 初始化失败。');
    }
    const port = await freePort();
    const listConfig = readObject(location);
    listConfig.scheme = { ...listConfig.scheme, address: '127.0.0.1', http_port: port, https_port: -1 };
    writeObject(location, listConfig);
    const url = 'http://127.0.0.1:' + port;
    if (closing) throw new Error('客户端正在退出');
    listProcess = startLogged(openlist, ['server', '--data', listData], { cwd: list }, path.join(logs, 'openlist.log'));
    await waitFor(listProcess, url, '/api/public/settings', r => r.code === 200);
    Object.assign(values, { openlistUrl: url, openlistPort: port, openlistUser: 'admin', openlistPass: password });
    fs.writeFileSync(marker, url);
  }

  async function start() {
    for (const folder of [data, logs, skill, listData, config, temp]) fs.mkdirSync(folder, { recursive: true });
    const seed = fixture ? path.join(site, 'fixtures', 'data') : path.join(install, 'seed');
    if (fs.existsSync(seed)) fs.cpSync(seed, data, { recursive: true, force: false });
    const mpvDefaults = path.join(runtime, 'mpv', 'portable_config');
    if (fs.existsSync(mpvDefaults) && !fixture) fs.cpSync(mpvDefaults, config, { recursive: true, force: false });
    const index = path.join(data, 'index.json');
    if (!fs.existsSync(index)) {
      if (fixture) fs.copyFileSync(path.join(site, 'fixtures', 'index.json'), index);
      else fs.writeFileSync(index, '[]');
    }
    const tokenFile = path.join(data, 'token');
    if (!fs.existsSync(tokenFile)) fs.writeFileSync(tokenFile, randomBytes(32).toString('hex') + '\n', { flag: 'wx', mode: 0o600 });
    origin = 'http://127.0.0.1:' + await freePort();
    const document = readObject(settings);
    const values = document.values ||= {};
    if (!values.openlistUrl || (fs.existsSync(marker) && fs.readFileSync(marker, 'utf8').trim() === values.openlistUrl)) {
      await startOpenList(values);
    }
    Object.assign(values, { nodePath: node, mpvExe: mpv, mpvConfigDir: config, ffprobePath: path.join(runtime, 'ffmpeg', 'ffprobe.exe'),
      serverHost: '127.0.0.1', serverPort: Number(new URL(origin).port) });
    writeObject(settings, document);
    const initial = await run(node, nodeArgs('apps/server/src/db/migrate-cli.ts', ['--bootstrap-only']), {
      ...options(), signal: AbortSignal.timeout(90000),
    });
    if (initial.code !== 0) throw new Error('无法读取本机片库。');
    if (closing) throw new Error('客户端正在退出');
    siteProcess = startLogged(node, nodeArgs('apps/server/src/index.ts'), options(), path.join(logs, 'site.log'));
    await waitFor(siteProcess, origin, '/api/health', r => r.ok && path.resolve(r.db) === db);
    return origin;
  }

  function stop() {
    closing = true;
    siteProcess?.kill();
    listProcess?.kill();
  }

  async function play(link) {
    const child = await run(node, nodeArgs('apps/server/src/tools/play-cli.ts', [link]), {
      ...options({ DSH_MPV_CONTROL: '1' }), signal: AbortSignal.timeout(60000),
    });
    const value = JSON.parse(child.output.trim().split('\n').at(-1) || '{}');
    if (child.code !== 0 || !value.ok || !Number.isSafeInteger(value.pid) ||
      !/^dsh-movie-mpv-[0-9a-f-]{36}$/.test(value.ipcPipe || '')) throw new Error(value.err || 'mpv 未能启动。');
    return value;
  }

  async function importCloud(file) {
    if (!listProcess || listProcess.exitCode !== null) throw new Error('请先启用客户端自带的 OpenList。');
    if (fs.statSync(file).size > 1024 * 1024) throw new Error('网盘配置文件过大。');
    const profile = readObject(file);
    const names = [];
    for (const provider of ['baidu', 'quark']) {
      if (!profile[provider]) continue;
      const result = await run(node, nodeArgs('scripts/migration/cloud.mjs', ['apply', provider, 'current', file, settings]), {
        ...options(), signal: AbortSignal.timeout(45000),
      });
      if (result.code !== 0) throw new Error(provider + ' 网盘配置校验失败。');
      names.push(provider);
    }
    if (!names.length) throw new Error('配置文件中没有百度或夸克的授权。');
  }

  return {
    start, stop, play, importCloud, home, install,
    get origin() { return origin; },
    get cloud() { return readObject(settings).values || {}; },
    get managedCloud() { return listProcess && listProcess.exitCode === null; },
    get rife() { return rifePath; },
    set rife(value) { rifePath = value; },
    token: () => fs.readFileSync(path.join(data, 'token'), 'utf8').trim(),
  };
}
