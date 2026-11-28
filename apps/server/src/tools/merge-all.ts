/**
 * merge-all —— 全网条目（data/all.json）生成器
 *
 * 数据来源（默认目录 data/catalog-source）：
 *   list.jsonl    豆瓣片库（id/title/rate/kind/labels/ep/cover）
 *   douban.jsonl  豆瓣补充（按 id 覆盖：year/region/genres/score/kind/blurb…）
 *   bgm.jsonl     Bangumi（id=bgm-NNN，title/year/score/region/genres/kind/cover/overview）
 *   tmdb.jsonl    TMDB（id=tmdb-movie-N / tmdb-tv-N，title/year/score/region/genres/kind/pop/cover/backdrop/overview）
 *
 * 两种模式：
 *   node --experimental-strip-types apps/server/src/tools/merge-all.ts            # 增量（默认）：以现有 all.json 为基，按上游增删
 *   node --experimental-strip-types apps/server/src/tools/merge-all.ts --fresh    # 全量：只依 jsonl 重建
 * 参数：--src=<目录>  --out=<all.json 路径>  --dry
 *
 * 去重键：titleKey(title)（去括号年份、季/部/集、标点空格、转小写）+ '|' + year
 * 顺序：豆瓣 → Bangumi → TMDB（后到的同键条目只补空字段，不覆盖已有值）
 */
import fs from 'node:fs';
import { writeJson } from '../db/atomic.ts';
import path from 'node:path';
import { pruneAllItems } from '../db/index.ts';
import { DATA_DIR } from './paths.ts';

const DEFAULT_SRC = path.join(DATA_DIR, 'catalog-source');

const argv = process.argv.slice(2);
const getArg = (name: string, def: string): string => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
};
const FRESH = argv.includes('--fresh');
const PRUNE = argv.includes('--prune');
const DRY = argv.includes('--dry');
const SRC = getArg('src', DEFAULT_SRC);
const OUT = getArg('out', path.join(DATA_DIR, 'all.json'));

type Item = {
  id: string;
  title: string;
  year: string;
  region: string;
  kind: string;
  genres: string[];
  score: string;
  pop: number;
  cover: string;
  intro: string;
  overview: string;
  backdrop: string;
  dbid: string;
  episodes: number;
  labels: string[];
};

const str = (v: unknown): string => (v == null ? '' : String(v));
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** 归一化标题：去年份/季/部/集、去标点空格、小写 */
function titleKey(title: string): string {
  return str(title)
    .replace(/[（(]\s*(19|20)\d{2}\s*[)）]/g, ' ')
    .replace(/\b(?:19|20)\d{2}\b/g, ' ')
    .replace(/第\s*[0-9零一二三四五六七八九十百]+\s*[季部集期章]/g, ' ')
    .replace(/\bseason\s*\d+\b/gi, ' ')
    .replace(/\bS\d{1,2}\b/gi, ' ')
    .replace(/[\s\u3000]+/g, '')
    .replace(/[·•:：;；,，.。!！?？'"“”‘’()（）\[\]【】《》<>\-_/\\|、]/g, '')
    .toLowerCase();
}

function readJsonl(file: string): any[] {
  if (!fs.existsSync(file)) {
    console.warn(`[merge-all] 缺少 ${file}，跳过`);
    return [];
  }
  const out: any[] = [];
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    try {
      out.push(JSON.parse(s));
    } catch {
      /* 忽略坏行 */
    }
  }
  return out;
}

/** 类型归一：movie→电影 / tv→剧集 / 其它原样 */
function normKind(k: string): string {
  const s = str(k).trim();
  if (!s) return '';
  if (s === 'movie') return '电影';
  if (s === 'tv' || s === 'series') return '剧集';
  return s;
}

/** genres 可能是数组也可能是 "剧情 / 历史" 字符串 */
function normGenres(g: unknown): string[] {
  if (Array.isArray(g)) return g.map((x) => str(x).trim()).filter(Boolean);
  return str(g)
    .split(/[/、,，|]/)
    .map((x) => x.trim())
    .filter(Boolean);
}

function emptyItem(): Item {
  return {
    id: '',
    title: '',
    year: '',
    region: '',
    kind: '',
    genres: [],
    score: '',
    pop: 0,
    cover: '',
    intro: '',
    overview: '',
    backdrop: '',
    dbid: '',
    episodes: 0,
    labels: [],
  };
}

/** 用 src 里的非空字段补进 it（不覆盖已有值） */
function fill(it: Item, src: Partial<Item>): void {
  const s = src as Record<string, unknown>;
  for (const [k, v] of Object.entries(s)) {
    if (v == null || v === '' || v === 0 || (Array.isArray(v) && v.length === 0)) continue;
    const cur = (it as unknown as Record<string, unknown>)[k];
    if (cur == null || cur === '' || cur === 0 || (Array.isArray(cur) && cur.length === 0)) {
      (it as unknown as Record<string, unknown>)[k] = v;
    }
  }
}

function fromList(r: any): Item {
  const it = emptyItem();
  const yearMatch = str(r.title).match(/[（(]\s*((?:19|20)\d{2})\s*[)）]/);
  it.title = str(r.title).replace(/\s+/g, ' ').trim();
  it.year = yearMatch ? yearMatch[1] : '';
  it.region = Array.isArray(r.labels) ? str(r.labels[0]) : '';
  it.labels = Array.isArray(r.labels) ? r.labels.map(str) : [];
  it.kind = normKind(r.kind);
  it.score = str(r.rate);
  it.cover = str(r.cover);
  it.dbid = str(r.id);
  it.episodes = num(str(r.ep).replace(/[^\d]/g, ''));
  return it;
}

function fromDouban(r: any): Item {
  const it = emptyItem();
  it.title = str(r.title).replace(/\s+/g, ' ').trim();
  it.year = str(r.year);
  it.region = str(r.region);
  it.kind = normKind(r.kind);
  it.genres = normGenres(r.genres);
  it.score = str(r.score);
  it.cover = str(r.cover);
  it.intro = str(r.blurb);
  it.dbid = str(r.id);
  return it;
}

function fromBgm(r: any): Item {
  const it = emptyItem();
  it.title = str(r.title).replace(/\s+/g, ' ').trim();
  it.year = str(r.year);
  it.region = str(r.region);
  it.kind = normKind(r.kind) || '动漫';
  it.genres = normGenres(r.genres);
  it.score = str(r.score);
  it.cover = str(r.cover);
  it.overview = str(r.overview).trim();
  return it;
}

function fromTmdb(r: any): Item {
  const it = emptyItem();
  it.title = str(r.title).replace(/\s+/g, ' ').trim();
  it.year = str(r.year);
  it.region = str(r.region);
  it.kind = normKind(r.kind);
  it.genres = normGenres(r.genres);
  it.score = str(r.score);
  it.pop = num(r.pop);
  it.cover = str(r.cover);
  it.backdrop = str(r.backdrop);
  it.overview = str(r.overview).trim();
  return it;
}

/** 季号：第N季 / Season N / S0N；无季写 0 */
function seasonOf(title: string): number {
  const s = str(title);
  const cn: Record<string, number> = { 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
  const a = s.match(/第\s*([0-9零一二三四五六七八九十]+)\s*季/);
  if (a) {
    const v = a[1];
    return /^\d+$/.test(v) ? Number(v) : (cn[v] ?? 0);
  }
  const b = s.match(/\bseason\s*(\d+)\b/i) || s.match(/\bS(\d{1,2})\b/);
  return b ? Number(b[1]) : 0;
}

/** 去重键：标题（不去季）+ 季号 */
function itemKey(it: { title: string }): string {
  return titleKey(it.title) + '#' + seasonOf(it.title);
}

function main(): void {
  const list = readJsonl(path.join(SRC, 'list.jsonl'));
  const douban = readJsonl(path.join(SRC, 'douban.jsonl'));
  const bgm = readJsonl(path.join(SRC, 'bgm.jsonl'));
  const tmdb = readJsonl(path.join(SRC, 'tmdb.jsonl'));

  // 豆瓣按 id 建补充表
  const dById = new Map<string, any>();
  for (const r of douban) if (r?.id) dById.set(str(r.id), r);

  const byKey = new Map<string, Item>();
  const order: string[] = [];

  const push = (it: Item): void => {
    if (!it.title) return;
    const key = itemKey(it);
    const hit = byKey.get(key);
    if (hit) {
      fill(hit, it);
      return;
    }
    byKey.set(key, it);
    order.push(key);
  };

  for (const r of list) {
    const it = fromList(r);
    const extra = dById.get(it.dbid);
    if (extra) fill(it, fromDouban(extra));
    push(it);
  }
  for (const r of bgm) push(fromBgm(r));
  for (const r of tmdb) push(fromTmdb(r));

  let items: Item[];
  let pruned: Item[] = [];

  if (FRESH) {
    items = order.map((k) => byKey.get(k)!);
    console.log(`[merge-all] fresh：list ${list.length} + douban ${douban.length} + bgm ${bgm.length} + tmdb ${tmdb.length} → ${items.length}`);
  } else {
    // 增量：以现有 all.json 为基（保 id/封面/intro 等既有增强），按上游键增删
    let prev: Item[] = [];
    if (fs.existsSync(OUT)) {
      const raw = JSON.parse(fs.readFileSync(OUT, 'utf8'));
      prev = Array.isArray(raw) ? raw : raw.items || [];
    }
    const keep: Item[] = [];
    const prevKeys = new Set<string>();
    for (const p of prev) {
      const key = itemKey(p);
      prevKeys.add(key);
      const fresh = byKey.get(key);
      if (!fresh) {
        if (PRUNE) pruned.push(p);
        else keep.push(p); // 默认保底：上游没有也先留着（--prune 才清）
        continue;
      }
      const merged = { ...fresh, ...p } as Item; // 旧值优先（保留 id/封面/简介）
      fill(merged, fresh);
      keep.push(merged);
    }
    const added = order.filter((k) => !prevKeys.has(k)).map((k) => byKey.get(k)!);
    items = keep.concat(added);
    const matched = prev.filter((p) => byKey.has(itemKey(p))).length;
    console.log(`[merge-all] merge：匹配 ${matched}，保底保留 ${prev.length - matched}，上游新增 ${added.length} → ${items.length}`);
    if (PRUNE) {
      console.log(`[merge-all] prune：上游已删除 ${pruned.length} 条${DRY ? '（dry，不删）' : ''}`);
      for (const p of pruned) console.log(`  - ${p.title}（${p.id || '无 id'}）${p.year ? ' ' + p.year : ''}`);
    }
  }

  // 统一 id 与字段顺序
  items.forEach((it, i) => {
    it.id = `a${i + 1}`;
    it.genres = it.genres || [];
    it.labels = it.labels || [];
    it.region = it.region || '';
    it.year = it.year || '';
  });

  if (DRY) {
    console.log('[merge-all] --dry，不写文件/不写库');
    return;
  }
  if (PRUNE) {
    // B2：库为源 —— 上游删掉的就从库内删，再导出快照；不再写 data/all.json
    const gone = pruneAllItems(pruned.map((p) => ({ id: p.id, title: p.title, year: p.year })));
    console.log(`[merge-all] 库内删除 ${gone.length} 条，已导出快照`);
    if (gone.length !== pruned.length) console.log(`[merge-all] 有 ${pruned.length - gone.length} 条在库内没找到（可能已被删/改名）`);
    return;
  }
  writeJson(OUT, items);
  const kinds: Record<string, number> = {};
  for (const it of items) kinds[it.kind || '(空)'] = (kinds[it.kind || '(空)'] || 0) + 1;
  console.log(`[merge-all] 写出 ${OUT}（${items.length} 条）`, JSON.stringify(kinds));
}

main();
