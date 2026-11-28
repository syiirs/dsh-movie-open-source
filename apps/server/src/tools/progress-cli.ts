/**
 * B2：播放进度回写（Node）。watch_progress.ps1 只留 mpv IPC 一侧，
 * history.json 合并、`/api/progress` 上报、watch.log 都在这里做。
 *
 * 用法：
 *   PROGRESS_REQ='{"dav":"video/x","season":1,"ep":2,"pos":123.4,"dur":2700,"file":"01 第一季/02.mkv"}'
 *   node --experimental-strip-types apps/server/src/tools/progress-cli.ts
 *
 * 输入也可走 argv[2]。输出单行 JSON：
 *   { ok, dav, season, ep, pos, dur, posted, history: {key,count}, log? }
 */

import fs from 'node:fs';
import { writeJson } from '../db/atomic.ts';
import path from 'node:path';

const OPENLIST = process.env.DSH_OPENLIST || 'D:/Others/AI-Skills/openlist';
const HIST = process.env.WATCH_HISTORY || path.join(OPENLIST, 'history.json');
const LOG = process.env.WATCH_LOG || path.join(OPENLIST, 'watch.log');
const API = process.env.DSH_API || `http://127.0.0.1:${process.env.DSH_PORT || 5288}`;

interface Req {
  dav?: string;
  season?: number;
  ep?: number;
  pos?: number;
  dur?: number;
  file?: string;
}

interface Rec {
  dav: string;
  season: number;
  ep: number;
  file: string;
  part: string;
  pos: number;
  dur: number;
  ts: string;
}

function readReq(): Req {
  const raw = process.env.PROGRESS_REQ || process.argv[2] || '{}';
  try {
    return JSON.parse(raw) as Req;
  } catch {
    return {};
  }
}

function pad(n: number): string {
  return n < 10 ? '0' + n : String(n);
}

function nowText(d = new Date()): string {
  return (
    d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
    pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds())
  );
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

/** 读 history.json（对象 map；兼容旧的数组格式、PS 写的 BOM、损坏文件） */
function readHistory(): Record<string, Rec> {
  const out: Record<string, Rec> = {};
  try {
    // PS 5.1 的 Set-Content -Encoding UTF8 会带 BOM，JSON.parse 会直接报错
    const text = fs.readFileSync(HIST, 'utf8').replace(/^\uFEFF/, '');
    let obj = JSON.parse(text) as any;
    if (typeof obj === 'string') obj = JSON.parse(obj); // 极端情况：被二次序列化
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
    for (const [k, v] of Object.entries(obj)) {
      if (v && typeof v === 'object') out[k] = v as Rec;
    }
    // 兼容旧数据：把 "dav|季" 键改回 dav
    for (const k of Object.keys(out)) {
      const dav = String((out[k] as any).dav || '');
      if (dav && k !== dav) {
        out[dav] = out[k];
        delete out[k];
      }
    }
  } catch {}
  return out;
}

async function main(): Promise<void> {
  const req = readReq();
  const dav = String(req.dav || '').trim();
  if (!dav) {
    console.log(JSON.stringify({ ok: false, err: 'dav 为空' }));
    process.exitCode = 1;
    return;
  }
  const season = Number(req.season ?? -1);
  const ep = Number(req.ep ?? 0) || 0;
  const pos = round1(Number(req.pos ?? 0) || 0);
  const dur = round1(Number(req.dur ?? 0) || 0);
  const fileRel = String(req.file || '').replace(/^\/+/, '');
  const part = /^([^/]+)\//.test(fileRel) ? fileRel.split('/')[0] : '';

  // 1) history.json：一部片子只留一条，清掉旧版按季分裂的 "dav|季" 键
  const h = readHistory();
  for (const k of Object.keys(h)) {
    if (k.startsWith(dav + '|')) delete h[k];
  }
  h[dav] = { dav, season, ep, file: fileRel, part, pos, dur, ts: nowText() };
  try {
    writeJson(HIST, h, true);
  } catch (e) {
    console.log(JSON.stringify({ ok: false, err: '写 history.json 失败：' + String((e as Error).message || e) }));
    process.exitCode = 1;
    return;
  }

  // 2) 同步到服务（失败静默，和旧 ps1 一致）
  let posted = false;
  try {
    const res = await fetch(API + '/api/progress', {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ dav, season, ep, pos, dur, file: fileRel }),
      signal: AbortSignal.timeout(3000),
    });
    posted = res.ok;
  } catch {}

  // 3) watch.log 追加一行
  try {
    fs.appendFileSync(LOG, `${nowText()}  ${dav}  pos=${pos}/${dur}\n`, 'utf8');
  } catch {}

  console.log(JSON.stringify({ ok: true, dav, season, ep, pos, dur, posted, history: { key: dav, count: Object.keys(h).length } }));
}

main().catch((e) => {
  console.log(JSON.stringify({ ok: false, err: String((e as Error)?.message || e) }));
  process.exitCode = 1;
});
