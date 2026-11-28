/**
 * 给「合集/系列」里的每一部单独补元数据（groups[].meta）。
 *
 * 起因：`疾速追杀系列四部合集` 这种条目只有一份整包元数据，切到「第二部」时
 * 标题、海报、年份、评分、简介、类型都还是整包的。这里按每部的网盘目录名推一个搜索词
 * （`疾速追杀1 原盘…` → `疾速追杀1`），命中后把 meta 写进 net.json 的该组，
 * 同时写一份旁挂 `data/parts-meta.json`（键 `<dav>#<type>#<no>`，详情接口读它）。
 *
 * 字段来源统一走 fillMeta：title/cover/backdrop/year/score/imdbScore/genres/overview。
 * 已有值的字段只补空值、不覆盖（--force 才刷新）；写盘是「读旧 + 合并」，从不整份覆盖。
 *
 * 用法：
 *   node --experimental-strip-types apps/server/src/tools/meta-parts.ts            # dry
 *   ... --dav=quark/影视资源/ --apply                                            # 只处理某个前缀
 *   ... --all --apply                                                             # 全部合集条目
 *   ... --all --apply --force                                                     # 已有值也重新拉一遍
 */
import { readJsonSafe } from '../db/atomic.ts';
import { replaceNetEntries } from '../db/writeops.ts';
import { DATA_DIR, ROOT } from './paths.ts';
import { fillMeta, findExactMovie, numberedMovieParts, releaseYearFromPart } from './fill-meta.ts';
import { searchCovers } from '../tmdb.ts';
import { applyPartPatch, mergePartStore, missingPartFields, normalizePartMeta, type PartMeta } from '../lib/part-meta.ts';
import path from 'node:path';
import { writeJson } from '../db/atomic.ts';

const QUALITY = /(原盘|蓝光|remux|4k|2160p|1080p|720p|hdr|dv|杜比视界|杜比|中字|简英|简中|简体|特效|字幕|内封|外挂|无水印|收藏版|高码|h265|h264|hevc|x265|x264|ddp|atmos|truehd|多音轨)/gi;

function normName(s: string): string {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s·・_.\-—+＋|/【】()（）\[\]「」『』:：,，!！?？'"]+/g, '');
}

function digitsOf(s: string): string {
  const m = String(s || '').match(/(\d{1,3})\s*$/);
  return m ? String(Number(m[1])) : '';
}

/** 候选必须和搜索词同源：同前缀，且尾部数字一致（防止「速度与激情1」命中「速度与激情10」） */
function okMatch(query: string, hitName: string): boolean {
  const q = normName(query);
  const h = normName(hitName);
  if (!q || !h) return false;
  const qBase = normName(query.replace(/\d+\s*$/, ''));
  if (!(h === q || h.startsWith(q) || (qBase && h.startsWith(qBase)))) return false;
  const qd = digitsOf(query);
  const hd = digitsOf(hitName);
  if (qd) return hd === qd;
  return hd === '';
}


/** 从候选里挑和片名同名的那一部；有年份就用年份再筛一次（TMDB 搜索按热度排，「速度与激情」第一条是第 10 部） */
async function pickByExact(name: string, year: number, kind: string): Promise<any | null> {
  const hits = await searchCovers(name, year > 0 ? year : undefined, kind, 12);
  if (!hits || !hits.length) return null;
  const q = normName(name);
  const same = hits.filter((h: any) => normName(h.name) === q);
  if (!same.length) return null;
  if (year > 0) {
    const y = same.find((h: any) => Number(h.year) === year);
    if (y) return y;
  }
  return same[0];
}

/** 从片名或文件名里抠年份 */
function yearOf(s: string): number {
  const m = String(s || '').match(/(19|20)\d{2}/);
  return m ? Number(m[0]) : 0;
}

function searchTitleFor(label: string, no: number): string {
  let s = String(label || '').trim();
  s = s.replace(/\d{2,3}\s*帧/g, ' '); // FRAMENO 120帧/60帧
  // LEADNO: 文件名开头的集号/序号（09 速度与激情…）
  s = s.replace(/^\d{1,3}[\s._-]+/, '');
  s = s.replace(/[（(][^)）]*[)）]/g, ' ');
  s = s.replace(QUALITY, ' ');
  s = s.replace(/[\s._\-+]+/g, ' ').trim();
  // 「疾速追杀1 原盘…」去掉尾巴后可能剩「疾速追杀1」；没有集号就补一个
  if (!/\d\s*$/.test(s) && no > 0) s = s.replace(/\s+$/, '') + String(no);
  return s.trim();
}

async function main() {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const all = argv.includes('--all');
  const force = argv.includes('--force');
  const davArg = argv.find((a) => a.startsWith('--dav='))?.slice('--dav='.length) || '';
  if (!apply && !all && !davArg) {
    console.log('[parts] 默认 dry；加 --apply 才写盘。可配 --all 或 --dav=前缀');
  }

  const file = path.join(DATA_DIR, 'net.json');
  const sideCache: Record<string, any> = readJsonSafe<Record<string, any>>(path.join(DATA_DIR, 'parts-meta.json'), {});
  const net = readJsonSafe<any[]>(file, []);
  /** 这次实际动过的旁挂条目（写盘时按「读旧 + 合并」落盘） */
  const writes: Array<{ key: string; meta: PartMeta }> = [];
  let touched = 0;
  let candidates = 0;

  for (const it of net) {
    const dav = String(it?.dav || '');
    if (davArg && !dav.includes(davArg)) continue;
    const groups: any[] = Array.isArray(it?.groups) ? it.groups : [];
    const parts = groups.filter((g) => g && (g.type === 'part' || groups.length > 1));
    const movieParts = numberedMovieParts(groups);
    if (parts.length < 2) continue;
    candidates++;
    const unmatched: string[] = [];
    for (const g of parts) {
      const sk = `${dav}#${String(g.type || 'part')}#${Number(g.no) || 0}`;
      if (!g.meta && sideCache[sk]) g.meta = { ...sideCache[sk] };
      if (g.meta) {
        for (const f of normalizePartMeta(g.meta)) {
          console.log(`[parts] 归一 ${it.title} ${g.type}#${g.no} 补 ${f}（历史数据字段名）`);
        }
      }

      let hit: any = null;
      let q = '';
      const isMoviePart = movieParts.includes(g);
      if (g.meta && String(g.meta.title || '').trim()) {
        q = String(g.meta.title).trim();
        // 已经齐了就不联网（TMDB 调用有次数成本）
        if (!force && !missingPartFields(g.meta).length) continue;
        hit = isMoviePart
          ? await findExactMovie(q, releaseYearFromPart(g) || Number(g.meta.year) || undefined)
          : await pickByExact(q, Number(g.meta.year) || 0, String(it.kind || ''));
        if (!hit) {
          console.log(`[parts] 未匹配 ${it.title} ${g.type}#${g.no}（${q}），保留已有字段`);
          continue;
        }
      } else {
        // 特别篇没有「第N部」编号，片名要从文件名里取（「速度与激情：特别行动（2019）4K 120帧」）
        const isSpecialPart = g.type === 'special' || Number(g.no) === 0;
        const rawLabel = isSpecialPart
          ? String((g.files && g.files[0] && g.files[0].n) || g.label || '').replace(/\.[a-z0-9]{2,4}$/i, '')
          : String(g.label || it.title || '');
        const q0 = searchTitleFor(rawLabel, isSpecialPart ? 0 : Number(g.no) || parts.indexOf(g) + 1);
        const tries = [q0];
        const base = q0.replace(/\d+\s*$/, '').trim();
        if (base && base !== q0) tries.push(base);
        const wantYear = releaseYearFromPart(g) || yearOf(String(g.label || ''));
        const title = String(it.title || '').trim();
        if (isMoviePart && title && wantYear) tries.push(Number(g.no) === 1 ? title : `${title}${g.no}`);
        for (const cand of new Set(tries)) {
          const h = isMoviePart ? await findExactMovie(cand, wantYear || undefined) : await pickByExact(cand, wantYear, it.kind);
          if (h) {
            hit = h;
            q = cand;
            break;
          }
        }
        if (!hit) {
          unmatched.push(`${it.title} 第${g.no}部（${q0}）`);
          continue;
        }
        g.meta = { ...(g.meta || {}), title: String(hit.name || '').trim(), year: Number(hit.year) || 0 };
      }

      // 精确匹配已经定好是哪一部，fillMeta 只负责拉详情并落字段（不再自己搜索，避免退回热度首条）
      const fm: any = await fillMeta({
        title: hit.name,
        year: Number(hit.year) || undefined,
        kind: isMoviePart ? '电影' : it.kind,
        hit,
      });
      const p: any = (fm && fm.patch) || {};
      const changed = applyPartPatch(g.meta as PartMeta, p, { force });
      if (changed.length) {
        g.meta.at = new Date().toISOString();
        touched++;
        writes.push({ key: sk, meta: g.meta as PartMeta });
        console.log(
          `[parts] ${q || String(g.meta.title)} → ${g.meta.title} (${g.meta.year})` +
            ` 分 ${Number(g.meta.score) || '—'} imdb ${Number(g.meta.imdbScore) || '—'}` +
            ` 类型[${(g.meta.genres || []).join('/') || '—'}] 补:${changed.join(',')}`,
        );
      }
    }
    if (unmatched.length) console.log(`[parts] 未匹配 ${unmatched.length} 部：${unmatched.join('；')}`);
  }

  console.log(`[parts] 合集条目 ${candidates} 个，补到 ${touched} 部（${apply ? '写入' : 'dry'}）`);
  if (apply && touched) {
    replaceNetEntries(net);
    // 权威副本：rebuild/enrich 会重写 groups，把自定义字段冲掉，所以另存一份（读旧 + 合并，不整份覆盖）
    const side: Record<string, any> = readJsonSafe<Record<string, any>>(path.join(DATA_DIR, 'parts-meta.json'), {});
    const merged = mergePartStore(side, writes);
    writeJson(path.join(DATA_DIR, 'parts-meta.json'), merged);
    console.log(`[parts] 旁挂文件 ${Object.keys(merged).length} 条（本次更新 ${writes.length} 条）→ data/parts-meta.json`);
    console.log('[parts] 已写入 net.json；接着跑 rebuild.ts 重建库');
    console.log(`[parts] 提示：cd ${ROOT} && node --experimental-strip-types apps/server/src/tools/rebuild.ts`);
  }
}

main();
