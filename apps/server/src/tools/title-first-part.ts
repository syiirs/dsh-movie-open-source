/**
 * 合集条目的显示名统一为「第一部」的片名。
 *
 * 首页卡片和详情大标题要一致：卡片读 index.json 的 Title，详情默认显示第一部名。
 * 所以把「疾速追杀系列四部合集」这类整包名换成第一部名（旧名进 Aliases，仍可搜到）。
 *
 * 用法：node --experimental-strip-types apps/server/src/tools/title-first-part.ts [--apply]
 */
import path from 'node:path';
import { readJsonSafe } from '../db/atomic.ts';
import { writeJson } from '../db/atomic.ts';
import { DATA_DIR, INDEX_FILE } from './paths.ts';
import { loadPartMetas, partKey } from '../lib/part-meta.ts';

const QUALITY = /(原盘|蓝光|remux|4k|2160p|1080p|720p|hdr|dv|杜比视界|杜比|中字|简英|简中|简体|特效|字幕|内封|外挂|无水印|收藏版|高码|h265|h264|hevc|x265|x264|ddp|atmos|truehd|多音轨)/gi;

function cleanLabel(s: string): string {
  return String(s || '')
    .replace(/[（(][^)）]*[)）]/g, ' ')
    .replace(QUALITY, ' ')
    .replace(/[\s._\-+]+/g, ' ')
    .trim();
}

const apply = process.argv.includes('--apply');
const net = readJsonSafe<any[]>(path.join(DATA_DIR, 'net.json'), []);
const metas = loadPartMetas();
const byDav = new Map<string, any>();
for (const it of net) byDav.set(String(it.dav || ''), it);

const index = readJsonSafe<any[]>(INDEX_FILE, []);
let changed = 0;
for (const e of index) {
  const dav = String(e.DavPath || '');
  const it = byDav.get(dav);
  if (!it) continue;
  const groups: any[] = Array.isArray(it.groups) ? it.groups : [];
  const parts = groups.filter((g) => g && g.type === 'part');
  if (parts.length < 2) continue;
  const g0 = parts.slice().sort((a, b) => (Number(a.no) || 0) - (Number(b.no) || 0))[0];
  const rawLabel = String(g0.label || '');
  let first = cleanLabel(rawLabel);
  // 第一部：去掉结尾的「1」（「疾速追杀1」→「疾速追杀」）
  if ((Number(g0.no) || 1) === 1) first = first.replace(/[\s._-]*1\s*$/, '').trim();
  // 网盘名是「1-2部」「1+2」这类打包名时不可信，退回该部元数据
  if (/\d\s*[-+＋~]\s*\d/.test(first) || !/[\u4e00-\u9fa5]/.test(first)) {
    const meta = metas[partKey(dav, g0)];
    first = String((meta && meta.title) || first);
  }
  if (!first) continue;
  if (!first) continue;
  const cur = String(e.Title || '');
  if (cur === first) continue;
  console.log(`[first-part] ${cur} → ${first}`);
  if (!apply) continue;
  const aliases: string[] = Array.isArray(e.Aliases) ? e.Aliases : [];
  if (cur && !aliases.includes(cur)) aliases.push(cur);
  e.Aliases = aliases;
  e.Title = first;
  e.Updated = new Date().toISOString().slice(0, 19).replace('T', ' ');
  changed++;
}

if (apply) {
  writeJson(INDEX_FILE, index, true);
  console.log(`[first-part] 已更新 ${changed} 条 index.json；接着跑 rebuild.ts`);
} else {
  console.log('[first-part] dry（加 --apply 才写）');
}
