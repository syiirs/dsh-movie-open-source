/**
 * 同画质去重：同一内容的多个文件（细节参数不同）只保留「最好」的那条。
 *
 *   node --experimental-strip-types apps/server/src/tools/dedupe-files.ts [--apply] [--dav=前缀]
 *
 * 判同：把文件名里的画质/编码/音轨/字幕等「细节参数」剥掉，剩下的内容骨架必须完全一致，
 *       且分辨率相同，才算同一内容（所以 S01E01 vs S02E01、[01] vs [02]、Uncut vs EXTENDED 都不会误合）。
 * 保留：分辨率 → 体积大 → 音轨多 → 码率高。
 * 只改 data/net.json 的 files 列表，**绝不删网盘文件**；--apply 才写入（默认 dry）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { replaceNetEntries } from '../db/writeops.ts';

import { DATA_DIR as DATA } from './paths.ts';
const APPLY = process.argv.slice(2).includes('--apply');
const DAV_PREFIX = (process.argv.slice(2).find((a) => a.startsWith('--dav=')) || '').slice(6);

const readJson = (f: string): any => {
  const p = path.join(DATA, f);
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')) : null;
};

const probe: Record<string, any> = readJson('probe.json') || {};
const net: any[] = readJson('net.json') || [];

const DETAIL = /(2160p|1080p|720p|4k|uhd|hdr(?!d)|dv|remux|bluray|blu-ray|web-?dl|webrip|x264|x265|h\.?264|h\.?265|avc|hevc|ddp|dd\+|atmos|truehd|dts|aac|flac|(?<![0-9])[57]\.1(?![0-9])|5audios|多音轨|中英|简中|繁中|中字|字幕|内封|外挂|国粤|双语|双音|高码|原盘)/gi;

function contentOf(file: any, dav = ""): string {
  // 关键：同名的 01.mkv 在不同季目录下是不同内容，所以把「相对目录」也纳入指纹
  const full = String(file?.path || "");
  const rel = dav && full.startsWith(dav) ? full.slice(dav.length) : full;
  const dir = rel.replace(/\/[^/]*$/, "");
  const name = String(file?.n || "").replace(/\.[^.]+$/, "");
  const norm = (s: string) => s.replace(DETAIL, "").replace(/[\s._\-[\]()（）【】·]+/g, "").toLowerCase();
  return norm(dir) + "|" + norm(name);
}

function heightOf(file: any): number {
  const h = Number(probe?.[file?.path]?.h) || 0;
  if (h > 0) return h;
  const n = String(file?.n || '');
  if (/2160p/i.test(n)) return 2160;
  if (/1080p/i.test(n)) return 1080;
  if (/720p/i.test(n)) return 720;
  return 0;
}
const audioCount = (f: any) => (Array.isArray(probe?.[f?.path]?.ac) ? probe[f.path].ac.length : 0);
const bitrate = (f: any) => Number(probe?.[f?.path]?.br) || 0;

const plan: Array<{ dav: string; keep: string; drop: string[]; h: number }> = [];
for (const it of net) {
  if (DAV_PREFIX && !String(it.dav || '').startsWith(DAV_PREFIX)) continue;
  const all: any[] = Array.isArray(it.files) ? it.files : [];
  const files = [...new Map(all.map((f) => [String(f?.path || f?.n || ''), f])).values()];
  if (files.length < 2) continue;
  const buckets = new Map<string, any[]>();
  for (const f of files) {
    const key = `${contentOf(f, String(it.dav || ''))}|${heightOf(f)}`;
    const arr = buckets.get(key) || [];
    arr.push(f);
    buckets.set(key, arr);
  }
  for (const arr of buckets.values()) {
    if (arr.length < 2) continue;
    const ranked = [...arr].sort(
      (a, b) => heightOf(b) - heightOf(a) || Number(b?.s || 0) - Number(a?.s || 0) || audioCount(b) - audioCount(a) || bitrate(b) - bitrate(a),
    );
    plan.push({
      dav: String(it.dav || ''),
      keep: String(ranked[0]?.path || ''),
      drop: ranked.slice(1).map((f) => String(f?.path || f?.n || '')),
      h: heightOf(ranked[0]),
    });
  }
}

if (!plan.length) {
  console.log('[dedupe] 没有发现同内容同分辨率的多余文件');
  process.exit(0);
}

let totalDrop = 0;
for (const p of plan) {
  console.log(`\n[dav] ${p.dav}`);
  console.log(`  保留 [${p.h}p] ${p.keep}`);
  for (const d of p.drop) console.log(`  剔除 [${p.h}p] ${d}`);
  totalDrop += p.drop.length;
}
console.log(`\n[dedupe] ${plan.length} 组，剔除 ${totalDrop} 个文件（网盘文件不动）`);

if (!APPLY) {
  console.log('[dedupe] dry-run，未写入。确认后加 --apply；随后跑 rebuild.ts');
  process.exit(0);
}

const dropByDav = new Map<string, Set<string>>();
for (const p of plan) {
  const s = dropByDav.get(p.dav) || new Set<string>();
  for (const d of p.drop) s.add(d);
  dropByDav.set(p.dav, s);
}
for (const it of net) {
  const dropSet = dropByDav.get(String(it.dav || ''));
  if (!dropSet) continue;
  it.files = (it.files || []).filter((f: any) => !dropSet.has(String(f?.path || f?.n || '')));
}
replaceNetEntries(net);
console.log(`[dedupe] 已写入 net.json，共剔除 ${totalDrop} 个文件`);
