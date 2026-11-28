import fs from 'node:fs';
import { writeJson } from '../db/atomic.ts';
import crypto from 'node:crypto';
import path from 'node:path';
import { spawn } from 'node:child_process';

import { DATA_DIR } from './paths.ts';
import { davAuth, davBase } from './mount.ts';
const NET_JSON = path.join(DATA_DIR, 'net.json');
const OUT_JSON = path.join(DATA_DIR, 'intro.json');
const FFPROBE = process.env.FFMPEG_DIR ? path.join(process.env.FFMPEG_DIR, 'ffmpeg.exe') : 'D:/Others/AI-Skills/ffmpeg/bin/ffmpeg.exe';
const DAV_ROOT = davBase();
const DAV_AUTH = davAuth();
const B64 = Buffer.from(DAV_AUTH).toString('base64');

const SEC = Number(process.env.INTRO_SEC || 100);
const MAX_EPS = Number(process.env.INTRO_EPS || 3);
const WIN_MS = 250;

function davUrl(rel: string) {
  return DAV_ROOT + '/' + rel.split('/').map(encodeURIComponent).join('/');
}

function loadTitles(): any[] {
  const raw = JSON.parse(fs.readFileSync(NET_JSON, 'utf8'));
  return Array.isArray(raw) ? raw : raw.items || raw.net || [];
}

function pcmCachePath(url: string, seconds: number) {
  const dir = path.join(process.env.TEMP || '/tmp', 'introcache');
  fs.mkdirSync(dir, { recursive: true });
  const key = crypto.createHash('sha1').update(url + '|' + seconds).digest('hex').slice(0, 20);
  return path.join(dir, key + '.f32');
}

function readPcm(url: string, seconds: number): Promise<Float32Array> {
  const cache = pcmCachePath(url, seconds);
  if (fs.existsSync(cache)) {
    const buf = fs.readFileSync(cache);
    const n = Math.floor(buf.length / 4);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = buf.readFloatLE(i * 4);
    return Promise.resolve(out);
  }
  return new Promise((resolve, reject) => {
    const args = [
      '-v', 'error',
      '-headers', `Authorization: Basic ${B64}\r\n`,
      '-i', url,
      '-t', String(seconds),
      '-vn', '-ac', '1', '-ar', '8000',
      '-f', 's16le', '-',
    ];
    const p = spawn(FFPROBE, args);
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => { p.kill('SIGKILL'); reject(new Error('timeout')); }, 180_000);
    p.stdout.on('data', (c: Buffer) => chunks.push(c));
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error('ffmpeg exit ' + code));
      const buf = Buffer.concat(chunks);
      const n = Math.floor(buf.length / 2);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(i * 2) / 32768;
      const save = Buffer.alloc(n * 4);
      for (let i = 0; i < n; i++) save.writeFloatLE(out[i], i * 4);
      fs.writeFileSync(cache, save);
      resolve(out);
    });
  });
}

function envelope(pcm: Float32Array, winMs = WIN_MS, rate = 8000): Float32Array {
  const w = Math.max(1, Math.round((rate * winMs) / 1000));
  const n = Math.floor(pcm.length / w);
  const env = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    const base = i * w;
    for (let j = 0; j < w; j++) { const v = pcm[base + j]; s += v * v; }
    env[i] = Math.sqrt(s / w);
  }
  let max = 0;
  for (let i = 0; i < n; i++) if (env[i] > max) max = env[i];
  if (max > 0) for (let i = 0; i < n; i++) env[i] = env[i] / max;
  return env;
}

// 各集片头出现在不同位置（冷开场长度不同），用「滑动窗口 + 任意滞后」对齐：
// 在 A 集里找一段，能在 B 集里以某个偏移找到同样的能量形状，命中后向两侧延展。
function matchRun(a: Float32Array, b: Float32Array, win: number, maxLag: number) {
  const nA = a.length;
  const nB = b.length;
  let best = { score: 1e9, aStart: 0, bStart: 0, len: 0 };
  for (let s = 0; s + win <= nA; s += 2) {
    for (let lag = -maxLag; lag <= maxLag; lag += 2) {
      const t = s + lag;
      if (t < 0 || t + win > nB) continue;
      let d = 0;
      for (let i = 0; i < win; i++) d += Math.abs(a[s + i] - b[t + i]);
      d /= win;
      if (d < best.score) best = { score: d, aStart: s, bStart: t, len: win };
    }
  }
  if (best.score > 0.10) return { ...best, ok: false };
  const ext = (dir: number) => {
    let i = 0;
    while (true) {
      const ai = dir > 0 ? best.aStart + best.len + i : best.aStart - i - 1;
      const bi = dir > 0 ? best.bStart + best.len + i : best.bStart - i - 1;
      if (ai < 0 || bi < 0 || ai >= nA || bi >= nB) break;
      if (Math.abs(a[ai] - b[bi]) > 0.18) break;
      i++;
    }
    return i;
  };
  const right = ext(1);
  const left = ext(-1);
  const aStart = best.aStart - left;
  const bStart = best.bStart - left;
  const len = best.len + left + right;
  return { score: best.score, aStart, bStart, len, ok: len >= 12 };
}

async function detectFor(title: any): Promise<any> {
  const files = (title.files || []).filter((f: any) => /\.(mkv|mp4|m4v|ts)$/i.test(f.path || ''));
  if (files.length < 2) return { intro: 0, reason: 'too-few-files' };
  // 片头按「同一目录（同一季/同一部）」共用：先按目录分组，取集数最多的一组里前几集比对
  const byDir = new Map<string, any[]>();
  for (const f of files) {
    const dir = String(f.path || '').split('/').slice(0, -1).join('/');
    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir)!.push(f);
  }
  const groups = [...byDir.entries()].sort((a, b) => {
    if (b[1].length !== a[1].length) return b[1].length - a[1].length;
    const sa = /第一季|Season ?1|S01/i.test(a[0]) ? 1 : 0;
    const sb = /第一季|Season ?1|S01/i.test(b[0]) ? 1 : 0;
    return sb - sa;
  });
  const pool = groups.length && groups[0][1].length >= 2 ? groups[0][1] : files;
  const picks = pool.slice(0, MAX_EPS);
  if (process.env.INTRO_DEBUG) console.log('[intro-dbg] group=' + (groups[0] ? groups[0][0] : '-') + ' eps=' + pool.length);

  const envs: Float32Array[] = [];
  for (const f of picks.slice(0, 3)) {
    const url = davUrl(f.path);
    const t0 = Date.now();
    const pcm = await readPcm(url, SEC);
    const env = envelope(pcm);
    envs.push(env);
    console.log('[intro] ' + title.title + ' ' + path.basename(f.path) + ' pcm=' + pcm.length + ' env=' + env.length + ' ' + (Date.now() - t0) + 'ms');
    if (envs.length >= 3) break;
  }
  if (envs.length < 2) return { intro: 0, reason: 'too-few-episodes' };

  const WIN = 16;      // 16 * 250ms = 4s 的匹配片段
  const MAXLAG = 240;  // ±60s
  const ref = envs[0];
  const pairs: any[] = [];
  for (let i = 1; i < envs.length; i++) {
    const m = matchRun(ref, envs[i], WIN, MAXLAG);
    if (process.env.INTRO_DEBUG) {
      console.log('[intro-dbg] pair0-' + i + ' score=' + m.score.toFixed(3) + ' aStart=' + Math.round(m.aStart * WIN_MS / 1000) + 's lag=' + Math.round((m.bStart - m.aStart) * WIN_MS / 1000) + 's len=' + Math.round(m.len * WIN_MS / 1000) + 's ok=' + m.ok);
    }
    if (m.ok) pairs.push({ ...m, pair: i });
  }
  // 只有「多集在同一位置出现同样长度的片段」才算片头，单集命中多半是台标/音效
  const good = pairs.filter((x) => x.len >= 40 && x.score <= 0.10);
  if (!good.length) return { intro: 0, reason: 'low-confidence', pairs: pairs.length, episodes: picks.map((f: any) => path.basename(f.path)) };
  const base = good[0];
  const agree = good.filter((x) => Math.abs(x.aStart - base.aStart) <= 12 && Math.abs(x.len - base.len) <= 12);
  if (agree.length !== good.length) {
    return { intro: 0, reason: 'inconsistent', pairs: pairs.length, episodes: picks.map((f: any) => path.basename(f.path)) };
  }
  const aStart = Math.round(agree.reduce((n, x) => n + x.aStart, 0) / agree.length);
  const len = Math.round(agree.reduce((n, x) => n + x.len, 0) / agree.length);
  const startSec = Math.round((aStart * WIN_MS) / 1000);
  const lenSec = Math.round((len * WIN_MS) / 1000);
  const intro = startSec + lenSec;
  if (process.env.INTRO_DEBUG) console.log('[intro-dbg] agree=' + agree.length + '/' + good.length + ' start=' + startSec + 's end=' + intro + 's len=' + lenSec + 's');
  return { intro, start: startSec, len: lenSec, score: Number((agree.reduce((n, x) => n + x.score, 0) / agree.length).toFixed(3)), episodes: picks.map((f: any) => path.basename(f.path)) };
}

async function main() {
  const args = process.argv.slice(2);
  const davArg = args.find((a) => a.startsWith('--dav='))?.slice('--dav='.length);
  const single = args.find((a) => a.startsWith('--title='))?.slice('--title='.length);
  const all = args.includes('--all');

  const titles = loadTitles();
  const targets = all ? titles : titles.filter((t) => (davArg ? t.dav === davArg : single ? t.title === single : false));
  if (!targets.length) { console.log('[intro] no target'); process.exit(2); }

  let db: any = {};
  if (fs.existsSync(OUT_JSON)) {
    try { db = JSON.parse(fs.readFileSync(OUT_JSON, 'utf8')); } catch { db = {}; }
  }

  for (const t of targets) {
    const key = String(t.dav || t.title);
    if (!titles.length) continue;
    try {
      const r = await detectFor(t);
      db[key] = { ...r, at: new Date().toISOString() };
      writeJson(OUT_JSON, db, true);
      console.log(`[intro] ${t.title} => intro=${r.intro}s (${r.reason || 'ok'})`);
    } catch (e: any) {
      console.log(`[intro] ${t.title} ERR ${e?.message || e}`);
      db[key] = { intro: 0, err: String(e?.message || e), at: new Date().toISOString() };
      writeJson(OUT_JSON, db, true);
    }
  }
  console.log('[intro] DONE');
}

main();
