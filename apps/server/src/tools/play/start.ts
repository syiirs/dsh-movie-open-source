// B 批：mpvplay.ps1 的「起播职责」搬进 Node
//   启动 mpv / 启动进度 watcher / rife 环境变量 / showplaylist / broken.json / OpenList 自愈
// 解析仍由 resolve.ts 负责（args 顺序逐行一致）
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { resolvePlay, type PlayReq } from './resolve.ts';
import { cfg } from './config.ts';
import { getToken } from '../../auth.ts';
import { getSetting } from '../../settings.ts';
import { openlistBase, openlistLogin } from '../mount.ts';
import { checkDav } from '../dav.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const OPENLIST = process.env.DSH_OPENLIST || 'D:/Others/AI-Skills/openlist';
const VS = process.env.MPV_VS_DIR || 'D:/Others/AI-Skills/mpv/portable_config/vs';
const VS_VENV = process.env.VS_VENV_DIR || 'D:/Others/AI-Skills/vs-venv';

const logPath = () => path.join(OPENLIST, 'mpvplay.log');
/** A3：单文件超 2 MB 就转成 mpvplay.log.1（只留一份），避免无限增长 */
const LOG_MAX_BYTES = 2 * 1024 * 1024;
function rotateLog(file: string): void {
  try {
    if (fs.statSync(file).size <= LOG_MAX_BYTES) return;
    const bak = file + '.1';
    try {
      fs.rmSync(bak, { force: true });
    } catch {
      /* 旧备份删不掉就算了 */
    }
    fs.renameSync(file, bak);
  } catch {
    /* 日志还不存在 */
  }
}
const brokenPath = () => path.join(OPENLIST, 'broken.json');

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function log(m: string): void {
  const d = new Date();
  const line = `[${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}] ${m}\r\n`;
  try {
    rotateLog(logPath());
  } catch {
    /* 轮转失败不影响写日志 */
  }
  try {
    fs.appendFileSync(logPath(), line, 'utf8');
  } catch {
    /* 日志失败不影响起播 */
  }
}

function readBroken(): Record<string, unknown>[] {
  try {
    const o = JSON.parse(fs.readFileSync(brokenPath(), 'utf8').replace(/^\uFEFF/, ''));
    return Array.isArray(o) ? o : [];
  } catch {
    return [];
  }
}

function saveBroken(arr: Record<string, unknown>[]): void {
  try {
    fs.writeFileSync(brokenPath(), JSON.stringify(arr, null, 4), 'utf8');
  } catch {
    /* ignore */
  }
}

export function addBroken(dav: string, why: string): void {
  const arr = readBroken().filter((x) => x && String(x.dav) !== dav);
  arr.push({ dav, at: new Date().toISOString().slice(0, 19), why });
  saveBroken(arr);
}

export function clearBroken(dav: string): void {
  const arr = readBroken();
  if (!arr.length) return;
  const keep = arr.filter((x) => x && String(x.dav) !== dav);
  if (keep.length !== arr.length) saveBroken(keep);
}

/** Get-NetTCPConnection -LocalPort 5244 -State Listen 的等价物 */
function portOpen(port: number, timeoutMs = 900): Promise<boolean> {
  return new Promise((res) => {
    const s = net.connect({ host: '127.0.0.1', port });
    const done = (v: boolean) => {
      s.destroy();
      res(v);
    };
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
    s.setTimeout(timeoutMs, () => done(false));
  });
}

/** PROPFIND Depth:0，http_code 必须 207 */
function davProbe(): Promise<boolean> {
  return checkDav('');
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** lib.ps1 的 Ensure-OpenList：没监听就起 openlist server，再探 207 */
export async function ensureOpenList(): Promise<boolean> {
  const remote = new URL(openlistBase());
  if (getSetting('openlistUrl', '') || !['127.0.0.1', 'localhost', '[::1]'].includes(remote.hostname)) return davProbe();
  const port = Number(remote.port) || (remote.protocol === 'https:' ? 443 : 80);
  if (!(await portOpen(port))) {
    try {
      const exe = cfg('openlistExe', 'D:/Others/AI-Skills/openlist/openlist.exe');
      const cwd = cfg('openlistDir', OPENLIST);
      spawn(exe, ['server'], { cwd, detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } catch (e) {
      log('openlist start err ' + String((e as Error)?.message || e));
    }
    for (let i = 0; i < 25; i++) {
      await sleep(800);
      if (await portOpen(port)) break;
    }
  }
  return davProbe();
}

/** 重登 + storage reload，再探一次（PS 443-461 的等价物） */
async function reloginAndReload(): Promise<boolean> {
  const base = openlistBase();
  try {
    const r = await fetch(base + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(openlistLogin()),
    });
    const o = (await r.json()) as { data?: { token?: string } };
    const tok = o?.data?.token || '';
    if (tok) {
      try {
        fs.writeFileSync(path.join(cfg('openlistDir', OPENLIST), '.token'), tok, 'utf8');
      } catch {
        /* ignore */
      }
      log('relogin ok');
    }
    await fetch(base + '/api/admin/storage/load', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: tok },
      body: '{"id":1}',
    }).catch(() => null);
  } catch (e) {
    log('relogin err ' + String((e as Error)?.message || e));
  }
  await sleep(800);
  return davProbe();
}

/** 清理旧版遗留的 watch_progress watcher（C 批起改由 mpv Lua 回写，这里只做收尾） */
export function killWatchers(): void {
  const script = [
    "-NoProfile",
    '-Command',
    "Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | Where-Object { $_.CommandLine -match 'watch_progress\\.ps1' } | ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } catch {} }",
  ];
  spawnSync('powershell.exe', script, { windowsHide: true, timeout: 15000 });
}

const TMP = process.env.TEMP || process.env.TMP || 'C:/Windows/Temp';

/**
 * C 批：不再起常驻 watcher，改为把这一场的上下文写给 mpv Lua（scripts/dsh-progress.lua），
 * 由 mpv 的 file-loaded / end-file 事件直接 POST /api/progress。
 */
function writeWatchCtx(plan: Record<string, unknown>, dav: string): boolean {
  try {
    const watch = (plan.watch as Record<string, unknown>) || {};
    const urls = Array.isArray(plan.urls) ? (plan.urls as string[]) : [];
    const paths = Array.isArray(plan.paths) ? (plan.paths as string[]) : [];
    const baseEp = Number(watch.ep) || 0;
    const eps = Array.isArray(plan.eps) ? (plan.eps as number[]) : [];
    const files = urls.map((u, i) => ({
      url: u,
      // 优先用 resolve 算出的真实集号；epi/ep 模式 playlist 只有一条，回退 watch.ep
      ep: eps[i] ?? (urls.length > 1 && baseEp > 0 ? baseEp + i : baseEp),
      file: paths[i] || '',
    }));
    const api = process.env.DSH_API || `http://127.0.0.1:${process.env.PORT || 5288}`;
    // C1：进度发送不再依赖 curl，交给 node + progress-send.mjs
    const sendScript = path.join(__dirname, 'progress-send.mjs');
    // mpv v0.41 的 Lua 没有 mp.utils，读不了 JSON；这里写行格式：
    //   api=/auth=/node=/send=/dav=/season= 各一行，文件行是 f=<url>\t<ep>\t<file>
    const lines = [
      `api=${api}`,
      `auth=${getToken()}`,
      `node=${process.execPath}`,
      `send=${sendScript}`,
      `dav=${dav}`,
      `season=${Number(watch.season) || 0}`,
      ...files.map((f) => `f=${f.url}\t${f.ep}\t${f.file}`),
    ];
    fs.writeFileSync(path.join(TMP, 'mpvplay-watch.txt'), lines.join('\n') + '\n', 'utf8');
    // 清掉 C 批早期的 JSON 版上下文，避免误读旧文件
    try {
      fs.unlinkSync(path.join(TMP, 'mpvplay-watch.json'));
    } catch {
      /* 不存在 */
    }
    // 部署 Lua（内容变了才覆盖）
    const luaSrc = path.join(__dirname, 'dsh-progress.lua');
    const luaDst = path.join(getSetting('mpvConfigDir', cfg('mpvConfigDir', 'D:/Others/AI-Skills/mpv/portable_config')), 'scripts', 'dsh-progress.lua');
    if (fs.existsSync(luaSrc)) {
      const src = fs.readFileSync(luaSrc, 'utf8');
      let old = '';
      try {
        old = fs.readFileSync(luaDst, 'utf8');
      } catch {
        /* 首次部署 */
      }
      if (src !== old) {
        fs.mkdirSync(path.dirname(luaDst), { recursive: true });
        fs.writeFileSync(luaDst, src, 'utf8');
        log('progress lua deployed');
      }
    }
    return true;
  } catch (e) {
    log('watch ctx err ' + String((e as Error)?.message || e));
    return false;
  }
}

function showPlaylist(): void {
  try {
    const child = spawn(
      'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(OPENLIST, 'showplaylist.ps1'), '-Delay', '3'],
      { detached: true, stdio: 'ignore', windowsHide: true },
    );
    child.unref();
  } catch (e) {
    log('showplaylist err ' + String((e as Error)?.message || e));
  }
}

export type StartResult = {
  ok: boolean;
  code?: number;
  err?: string;
  mode?: string;
  rife?: boolean;
  urls?: number;
  pid?: number;
  /** 桌面版在切换片子或关闭窗口时可经此管道让 mpv 正常退出并回写进度。 */
  ipcPipe?: string;
  dumped?: boolean;
};

export type StartOpts = { dump?: string | null };

export async function startPlay(req: PlayReq, opts: StartOpts = {}): Promise<StartResult> {
  if (!req?.dav) {
    log('no dav');
    return { ok: false, code: 2, err: 'no dav' };
  }

  // 只接受桌面启动器传来的环境变量，在线播放请求不能指定宿主窗口。
  const windowId = process.env.DSH_MPV_WINDOW_ID;
  if (windowId !== undefined && (!/^[1-9][0-9]{0,18}$/.test(windowId) || BigInt(windowId) > 0x7fff_ffff_ffff_ffffn)) {
    return { ok: false, code: 2, err: '播放器宿主窗口无效' };
  }

  let up = await ensureOpenList();
  if (!up) {
    log('ensure failed, try re-login + storage reload');
    up = await reloginAndReload();
    if (!up) {
      log('openlist unavailable');
      return { ok: false, code: 5, err: 'openlist unavailable' };
    }
  }

  const plan = await resolvePlay(req);
  if (!plan || plan.ok !== true) {
    const code = Number((plan as { code?: number })?.code) || 0;
    const err = String((plan as { err?: string })?.err || 'resolve failed');
    log('resolve refused: ' + err);
    if (code === 3) addBroken(req.dav, 'no files');
    return { ok: false, code: code || 1, err };
  }

  const args = (plan.args as string[]) || [];
  const customConfigDir = getSetting('mpvConfigDir', '');
  if (customConfigDir) args.unshift('--config-dir=' + customConfigDir);
  if (!args.length) {
    log('resolve: empty args');
    return { ok: false, code: 1, err: 'empty args' };
  }

  const ipcPipe = windowId || process.env.DSH_MPV_CONTROL === '1'
    ? 'dsh-movie-mpv-' + randomUUID() : undefined;
  if (ipcPipe) {
    const oldPipe = args.findIndex(arg => arg.startsWith('--input-ipc-server='));
    if (oldPipe !== -1) args.splice(oldPipe, 1);
    args.unshift(`--input-ipc-server=\\\\.\\pipe\\${ipcPipe}`);
    if (windowId) args.unshift(`--wid=${windowId}`);
  }
  const kind = String(plan.kind || '');
  const mode = String(plan.mode || '');
  const urls = Array.isArray(plan.urls) ? plan.urls.length : 0;
  const rife = plan.rife === true;
  log(`resolve ok kind=${kind} mode=${mode} urls=${urls} title=${String(plan.title || '')}`);

  const dumpFile = opts.dump || process.env.MPVVOD_DUMP_ARGS || '';
  if (dumpFile) {
    fs.writeFileSync(dumpFile, args.join('\n'), 'utf8');
    log('dump args -> ' + dumpFile);
    return { ok: true, dumped: true, mode, rife, urls };
  }

  if (!ipcPipe) killWatchers();
  writeWatchCtx(plan as Record<string, unknown>, req.dav);

  const env: NodeJS.ProcessEnv = { ...process.env };
  let cwd: string | undefined;
  if (rife) {
    env.PYTHONPATH = path.join(VS_VENV, 'Lib', 'site-packages');
    const vapourSynth = path.join(VS_VENV, 'Lib', 'site-packages', 'vapoursynth');
    env.PATH = vapourSynth + ';' + (env.PATH || '');
    if (ipcPipe) env.VSSCRIPT_PATH = path.join(vapourSynth, 'vsscript.dll');
    env.RIFE_MULTI = '2';
    env.RIFE_SCALE = '0.5';
    cwd = VS;
    log('mode=rife');
  }

  const exe = getSetting('mpvExe', cfg('mpvExe', 'D:/Others/AI-Skills/mpv/mpv.exe'));
  // C5：mpv 不存在时给出人话，而不是 spawn 抛 ENOENT
  if (!fs.existsSync(exe)) {
    log('mpv missing: ' + exe);
    return { ok: false, code: 6, err: `mpv 未找到：${exe}（检查 config.json 的 mpvExe）` };
  }
  let child;
  try {
    child = spawn(exe, args, { cwd, env, detached: true, stdio: 'ignore', windowsHide: false });
    // 桌面端需要可靠地拿到实际 PID。等 spawn 或 error，再让 CLI 退出。
    if (ipcPipe) await once(child, 'spawn');
    child.unref();
  } catch (e) {
    log('mpv start err ' + String((e as Error)?.message || e));
    return { ok: false, code: 1, err: 'mpv start failed' };
  }

  clearBroken(req.dav);
  if (!ipcPipe && mode === 'season' && urls > 1) showPlaylist();
  log('ok (node)');
  return { ok: true, mode, rife, urls, pid: child.pid, ...(ipcPipe ? { ipcPipe } : {}) };
}
