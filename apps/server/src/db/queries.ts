/**
 * 只读查询层（R4 第三刀：从 db/index.ts 抽出）。
 *
 * 列表/详情/搜索/统计都在这里，全部经 core.getDb() 拿连接、不持有状态。
 * db/index.ts 会 re-export 本文件所有导出，历史引用（from '../db/index.ts'）不用改。
 */
import { getDb, netLinkFor } from './core.ts';
import { getSetting } from '../settings.ts';
import { loadPartMetas, mergePartMetas, partKey } from '../lib/part-meta.ts';
import { groupInScope, type PlayScope } from '../../../../packages/shared/src/protocol.ts';
import { formLabel, isSeries, matchesMediaKind, mediaInventory } from '../../../../packages/shared/src/cards.ts';
import { namedSeason, seriesStatusFields } from '../../../../packages/shared/src/media.ts';
import { cachedTvInfo } from '../tmdb.ts';
import { catalogRatings, libraryRatings } from '../lib/ratings.ts';
import { movieCollectionInventory } from '../lib/movie-collections.ts';

export interface ListQuery {
  tab?: 'net' | 'all';
  page?: number;
  size?: number;
  q?: string;
  kind?: string;
  genre?: string;
  region?: string;
  yearFrom?: number;
  yearTo?: number;
  scoreMin?: number;
  sort?: 'score' | 'year' | 'size' | 'pop' | 'title' | 'recent';
}

const SORTS: Record<string, string> = {
  score: 'score DESC NULLS LAST',
  year: 'year DESC NULLS LAST',
  size: 'size_gb DESC NULLS LAST',
  pop: 'pop DESC NULLS LAST',
  title: 'title COLLATE NOCASE ASC',
  // 历史索引存本地时间，新获取存 ISO UTC。按实际时间混排。
  recent: "CASE WHEN substr(updated_at,11,1) = ' ' THEN julianday(updated_at,'utc') ELSE julianday(updated_at) END DESC, rowid DESC",
};

function withSeriesStatus(item: any, fromCatalog = false) {
  if (!isSeries(item)) return item;
  const info = cachedTvInfo(item.title, Number(item.year) || undefined, item.kind);
  // 历史网盘 ep_total 有时是本地扫描数，只有 API 分母才与收录集数比较。
  item.publishedEpisodes = fromCatalog ? Number(item.epCount) || null : null;
  if (!info) return item;
  const fields = seriesStatusFields(item, info);
  const season = namedSeason(item.title);
  return { ...item, ...fields, publishedEpisodes: fields.publishedEpisodes ?? item.publishedEpisodes,
    totalUnits: season ? null : fields.totalSeasons || item.totalUnits };
}

function netPresentation(item: any, override?: any) {
  const ratings = item.scope === 'movie' && item.scopeMeta
    ? libraryRatings({ ...item.scopeMeta, kind: '电影' }, null, true)
    : libraryRatings(item, override ?? parseJsonText(item.ratingOverride, null));
  const doubanScore = [ratings.primary, ratings.secondary].find(rating => rating?.source === '豆瓣')?.value ?? 0;
  const inventory = mediaInventory(item);
  const collection = movieCollectionInventory(item);
  if (collection?.total) inventory.units = collection.have;
  return withSeriesStatus({ ...item, kindLabel: formLabel(item), inventory,
    ...(collection ? { colTotal: collection.total, totalUnits: null } : {}),
    ratings, doubanScore, ratingOverride: undefined, scopeMeta: undefined });
}

function matchIds(db: any, table: 'net' | 'all', q: string): string[] | null {
  const term = String(q || '').trim();
  if (!term || term.length < 3) return null;
  const fts = table === 'net' ? 'search_fts' : 'search_fts_all';
  const col = table === 'net' ? 'dav' : 'item_id';
  try {
    const rows = db.prepare(`SELECT ${col} AS k FROM ${fts} WHERE ${fts} MATCH ?`).all(`"${term.replace(/"/g, '""')}"`);
    if (rows.length) return rows.map((r: any) => String(r.k));
  } catch { /* 退回 LIKE */ }
  return null;
}

/** 按设置里的「网盘切换」过滤：多网盘且两个都勾 = 不过滤 */
function mountWhere(): { sql: string; args: string[] } | null {
  const mode = String(getSetting('mountMode', 'multi') || 'multi');
  const raw = String(getSetting('mountList', 'baidu,quark') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const allow = mode === 'multi' ? raw : [mode];
  const all = ['baidu', 'quark'];
  if (mode === 'multi' && allow.length >= all.length) return null;
  if (!allow.length) return null;
  return { sql: '(' + allow.map(() => 'dav LIKE ?').join(' OR ') + ')', args: allow.map((m) => m + '/%') };
}

/** 混合目录（剧集 + 剧场版）拆成两条：scope=tv / scope=movie，dav 保持基础值 */
export function splitScopes(it: any): any[] {
  const gs: any[] = Array.isArray(it?.groups) ? it.groups : [];
  if (!gs.some((g) => g?.type === 'season') || !gs.some((g) => g && groupInScope(g.type, 'movie'))) return [it];
  return [applyScope(it, 'tv'), applyScope(it, 'movie')];
}

function applyScope(item: any, scope: PlayScope) {
  const groups: any[] = (item.groups || []).filter((g: any) => g && groupInScope(g.type, scope));
  const paths = new Set(groups.flatMap((g) => (g.files || []).map((f: any) => f.path)).filter(Boolean));
  const files = (item.files || []).filter((f: any) => paths.has(f.path));
  if (scope === 'tv') {
    return { ...item, scope, groups, files, kind: !item.kind || item.kind === '电影' ? '剧集' : item.kind };
  }
  const g = groups.find((x) => x.meta?.title) || groups[0];
  const title = String(g?.meta?.title || g?.title || g?.label || '').trim() || item.title;
  const year = Number(g?.meta?.year || g?.year || 0) || item.year;
  const meta = g?.meta;
  const presentation = meta?.title ? { cover: meta.cover || item.cover, backdrop: meta.backdrop || item.backdrop,
    genres: meta.genres?.length ? meta.genres : item.genres, overview: meta.overview || item.overview,
    score: Number(meta.score) || null, scopeMeta: meta } : {};
  return { ...item, ...presentation, scope, groups, files, kind: '电影', title, year };
}

/** 混合目录判定条件（与 splitScopes 一致）：存在 season 组，且存在非 season/special 组 */
const MIXED_SQL = "EXISTS (SELECT 1 FROM groups g WHERE g.dav = titles.dav AND g.type = 'season')"
  + " AND EXISTS (SELECT 1 FROM groups g WHERE g.dav = titles.dav AND g.type NOT IN ('season','special'))";

/**
 * 混合目录拆分后，movie 卡展示的是拆分后的标题（`title` 字段），
 * 而 SQL 的 `ORDER BY title` 用的是整包标题——两者不一致时顺序看起来会跳。
 * 只在 sort=title 且结果集真有混合目录时改到内存里按最终标题比较：
 * localeCompare('zh')，同标题按 SQL 原始顺序（稳定）。
 */
function sortByDisplayTitle(items: any[]): any[] {
  return items
    .map((it, i) => ({ it, i }))
    .sort((a, b) => {
      const c = String(a.it?.title ?? '').localeCompare(String(b.it?.title ?? ''), 'zh');
      return c || a.i - b.i;
    })
    .map((x) => x.it);
}

/**
 * 该筛选条件的结果集里是否真有混合目录。
 * 没有混合目录时保持原来的 SQL 分页（不为 0 收益把整表 rowToItem 一遍）；
 * 有混合目录时，分页单位必须是拆分后的 scope 条目，只能先取全量再内存分页。
 */
function hasMixedRows(db: any, w: string, args: any[]): boolean {
  const wMixed = w ? `${w} AND (${MIXED_SQL})` : `WHERE (${MIXED_SQL})`;
  return !!db.prepare(`SELECT 1 AS x FROM titles ${wMixed} LIMIT 1`).get(...args);
}

function listFilters(qy: ListQuery, includeMixed: boolean): { where: string[]; args: unknown[] } {
  const where: string[] = [];
  const args: unknown[] = [];
  const add = (clause: string, value?: unknown) => {
    if (value === undefined || value === '') return;
    where.push(includeMixed ? `(${clause} OR (${MIXED_SQL}))` : clause);
    args.push(value);
  };
  add('media_matches_kind(kind, genres, ?) = 1', qy.kind);
  add('region LIKE ?', qy.region ? `%${qy.region}%` : undefined);
  add('year >= ?', qy.yearFrom);
  add('year <= ?', qy.yearTo);
  add('score >= ?', qy.scoreMin);
  add('genres LIKE ?', qy.genre ? `%${qy.genre}%` : undefined);
  return { where, args };
}

function matchesListFilters(item: any, qy: ListQuery): boolean {
  return (!qy.kind || matchesMediaKind(item, qy.kind)) && (!qy.region || String(item.region || '').includes(qy.region))
    && (!qy.yearFrom || Number(item.year) >= qy.yearFrom) && (!qy.yearTo || !!item.year && Number(item.year) <= qy.yearTo)
    && (qy.scoreMin == null || item.score != null && Number(item.score) >= qy.scoreMin)
    && (!qy.genre || (item.genres || []).some((g: string) => g.includes(qy.genre!)));
}

function sortPresentation(items: any[], sort: ListQuery['sort'] = 'score') {
  if (sort === 'title') return sortByDisplayTitle(items);
  if (sort === 'score' || sort === 'year') return items.sort((a, b) => (Number(b[sort]) || 0) - (Number(a[sort]) || 0));
  return items;
}

export function queryList(qy: ListQuery) {
  const db = getDb();
  const tab = qy.tab === 'all' ? 'all' : 'net';
  const page = Math.max(1, Number(qy.page || 1));
  const size = Math.min(200, Math.max(1, Number(qy.size || 60)));
  const where: string[] = [];
  const args: any[] = [];

  const ids = matchIds(db, tab, String(qy.q || ''));
  if (ids) {
    where.push(`(${tab === 'net' ? 'dav' : 'id'} IN (${ids.map(() => '?').join(',')}))`);
    args.push(...ids);
  } else if (String(qy.q || '').trim()) {
    where.push('title LIKE ?');
    args.push(`%${String(qy.q).trim()}%`);
  }
  const filters = listFilters(qy, tab === 'net');
  where.push(...filters.where);
  args.push(...filters.args);

  if (tab === 'net') {
    const mw = mountWhere();
    if (mw) { where.push(mw.sql); args.push(...mw.args); }
  }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  let order = SORTS[qy.sort || 'score'] || SORTS.score;
  if (tab === 'all') order = qy.sort === 'recent' ? SORTS.pop : order.replace('size_gb', 'pop');
  const table = tab === 'net' ? 'titles' : 'all_items';
  if (tab === 'net' && hasMixedRows(db, w, args)) {
    // 混合目录会拆成 tv + movie 两个条目：分页与 total 必须按拆分后的条目算。
    // 只在确实存在混合目录时走内存分页；否则保持原来的 SQL 分页（结果结构完全一致）。
    const rows = db.prepare(`SELECT * FROM titles ${w} ORDER BY ${order}`).all(...args);
    let items: any[] = [];
    for (const r of rows) {
      // 分部标题/年份在 parts-meta.json（不落 groups 表），拆分前先合并，movie 卡才拿得到 meta.title
      items.push(...splitScopes(mergePartMetas(rowToItem(r))));
    }
    items = sortPresentation(items.filter(it => matchesListFilters(it, qy)), qy.sort);
    return { tab, page, size, total: items.length, items: items.slice((page - 1) * size, page * size).map(item => netPresentation(item)) };
  }
  const total = Number(db.prepare(`SELECT COUNT(*) AS c FROM ${table} ${w}`).get(...args)?.c || 0);
  const rows = db.prepare(`SELECT * FROM ${table} ${w} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, size, (page - 1) * size);
  return { tab, page, size, total, items: rows.flatMap((r: any) => (tab === 'net' ? splitScopes(rowToItem(r)).map(item => netPresentation(item)) : [rowToAllItem(r)])) };
}

function parseJsonText(v: any, dflt: any) {
  if (v == null || v === '') return dflt;
  try { return JSON.parse(String(v)); } catch { return dflt; }
}


export function variantLabelOf(name: string | null | undefined, pr: any): string {
  const n = String(name || '');
  const parts: string[] = [];
  const h = Number(pr?.h || 0);
  if (/2160p|4k|uhd/i.test(n)) parts.push('4K');
  else if (/1080p/i.test(n)) parts.push('1080p');
  else if (/720p/i.test(n)) parts.push('720p');
  else if (h >= 2000) parts.push('4K');
  else if (h >= 1000) parts.push('1080p');
  else if (h > 0) parts.push(String(h) + 'p');
  if (pr?.hdr || /hdr|dolby\s*vision|\bdv\b/i.test(n)) parts.push('HDR');
  if (Number(pr?.fps || 0) >= 59 || /60fps/i.test(n)) parts.push('60fps');
  const vc = String(pr?.vc || '');
  if (/hevc|h265/i.test(vc) || /h\.?265|hevc|x265/i.test(n)) parts.push('H.265');
  else if (/h264/i.test(vc) || /h\.?264|x264|avc/i.test(n)) parts.push('H.264');
  const ac = Array.isArray(pr?.ac) ? pr!.ac.filter(Boolean) : [];
  if (/atmos/i.test(n)) parts.push('Atmos');
  else if (ac.length) parts.push(ac.slice(0, 2).join('/'));
  return parts.join(' · ') || '原始';
}

function rowToItem(r: any) {
  const db = getDb();
  const dav = String(r.dav);
  const files = db.prepare('SELECT n,s,ep,sea,p,probe FROM files WHERE dav=? ORDER BY fid').all(dav)
    .map((f: any) => ({ n: f.n, s: f.s, ep: f.ep, sea: f.sea, path: f.p, probe: parseJsonText(f.probe, null) }));
  const groups = db.prepare('SELECT type,no,sea,label,year,cover,cnt,size_gb,guess,interp FROM groups WHERE dav=? ORDER BY gid').all(dav)
    .map((g: any) => {
      const isSeason = g.type === 'season';
      const sea = isSeason ? Number(g.sea ?? 0) : 50 + Number(g.no ?? 1);
      const mine = files.filter((f: any) => Number(f.sea) === sea || (isSeason && sea === 0 && Number(f.sea) === 0));
      const eps = mine.filter((f: any) => Number(f.ep) > 0).map((f: any) => Number(f.ep)).sort((a: number, b: number) => a - b);
      return {
        type: g.type, no: g.no, sea: g.sea, label: g.label, year: g.year, cover: g.cover,
        count: g.cnt, sizeGB: g.size_gb, guess: !!g.guess, interp: g.interp == null ? null : Number(g.interp),
        eps: Array.from(new Set(eps)),
        files: mine.map((f: any) => ({ n: f.n, path: f.path, ep: f.ep, s: f.s, probe: f.probe, vk: variantLabelOf(f.n, f.probe) })),
        variants: (() => {
          const seen = new Map<string, any>();
          for (const f of mine as any[]) {
            const pr = f.probe || {};
            const label = variantLabelOf(f.n, pr);
            const cur = seen.get(label);
            if (!cur) {
              seen.set(label, { key: label, label, w: pr.w || null, h: pr.h || null, fps: pr.fps || null, hdr: pr.hdr || null, br: pr.br || null, count: 1 });
            } else {
              cur.count += 1;
              const better = Number(pr.h || 0) > Number(cur.h || 0) || (Number(pr.h || 0) === Number(cur.h || 0) && Number(pr.br || 0) > Number(cur.br || 0));
              if (better) Object.assign(cur, { w: pr.w || null, h: pr.h || null, fps: pr.fps || null, hdr: pr.hdr || null, br: pr.br || null });
            }
          }
          return Array.from(seen.values());
        })(),
      };
    });
  // 用 ffprobe 实测值补充/校正画质标签（文件名猜测可能漏）
  const pTags: string[] = [];
  for (const f of files as any[]) {
    const pr = f.probe;
    if (!pr || pr.err) continue;
    if (Number(pr.w) >= 3800 && !pTags.includes('4K')) pTags.push('4K');
    if (pr.hdr && !pTags.includes('HDR')) pTags.push('HDR');
    if (Number(pr.fps) >= 59 && !pTags.includes('60fps')) pTags.push('60fps');
  }
  const tags = Array.from(new Set([...(parseJsonText(r.tags, []) as string[]), ...pTags]));
  const thumb = r.cover && !/^https?:/i.test(String(r.cover))
    ? '/thumbs/' + String(r.cover).split(/[\\/]/).pop()!.replace(/\.[^.]+$/, '.webp')
    : null;
  return {
    id: r.id || dav, dav, title: r.title, titleOrig: r.title_orig, kind: r.kind, year: r.year,
    region: r.region, score: r.score, cover: r.cover, backdrop: r.backdrop, overview: r.overview,
    runtime: r.runtime, director: r.director, cast: r.cast, lang: r.lang, released: r.released,
    imdb: r.imdb, imdbScore: r.imdb_score, imdbVotes: r.imdb_votes,
    tags, thumb, genres: parseJsonText(r.genres, []), status: r.status,
    tvStatus: r.tv_status, epTotal: r.ep_total, totalSeasons: r.total_seasons,
    movieCount: r.movie_count, colTotal: r.col_total, totalUnits: r.total_units, pop: r.pop, broken: r.broken || '',
    introStart: r.intro_start != null ? Number(r.intro_start) : null,
    introEnd: r.intro_end != null ? Number(r.intro_end) : null,
    sizeGB: r.size_gb, groups, files,
    ratingOverride: db.prepare('SELECT json FROM overrides WHERE dav = ?').get(dav)?.json,
  };
}

function rowToAllItem(r: any) {
  const thumb = r.cover && !/^https?:/i.test(String(r.cover))
    ? '/thumbs/' + String(r.cover).split(/[\\/]/).pop()!.replace(/\.[^.]+$/, '.webp')
    : null;
  const netLink = r.title ? netLinkFor({ title: r.title, year: r.year, kind: r.kind }) : null;
  const item = {
    id: r.id, title: r.title, kind: r.kind, year: r.year, region: r.region, score: r.score, netLink, netDav: netLink?.dav ?? null,
    cover: r.cover, backdrop: r.backdrop, intro: r.intro, epCount: r.ep_count,
    colTotal: r.col_total, pop: r.pop, thumb,
    genres: parseJsonText(r.genres, []),
  };
  return withSeriesStatus({ ...item, kindLabel: formLabel(item), ratings: catalogRatings(item) }, true);
}

export function queryDetail(dav: string, scope?: string) {
  const db = getDb();
  const r = db.prepare('SELECT * FROM titles WHERE dav = ?').get(dav);
  if (!r) return null;
  let item: any = rowToItem(r);
  item.files = (db.prepare('SELECT n,s,ep,sea,p,probe FROM files WHERE dav=? ORDER BY sea, ep').all(dav) as any[])
    .map((f) => ({ n: f.n, s: f.s, ep: f.ep, sea: f.sea, p: f.p, path: f.p, probe: parseJsonText(f.probe, null) }));
  if (scope === 'tv' || scope === 'movie') {
    // 合集每一部的标题/年份旁挂在 data/parts-meta.json，路由层的 mergePartMetas 在
    // queryDetail 之后才执行；这里先补进当前 scope 的 groups，下面按 scope 取值才拿得到 meta。
    const metas = loadPartMetas();
    for (const g of item.groups) {
      const m = metas[partKey(dav, g)];
      if (m && m.title && !g.meta) g.meta = m;
    }
    item = applyScope(item, scope);
  }
  item.history = db.prepare('SELECT season,ep,pos,dur,ts,file FROM history WHERE dav=?').get(dav) || null;
  const ov = db.prepare('SELECT json FROM overrides WHERE dav=?').get(dav);
  item.override = ov ? parseJsonText(ov.json, null) : null;
  item.aliases = db.prepare('SELECT alias,src FROM aliases WHERE dav=?').all(dav);
  mergePartMetas(item);
  for (const group of item.groups || []) {
    if (!group.meta?.title) continue;
    const ratings = libraryRatings({ ...group.meta, kind: group.type === 'part' ? '电影' : '剧集' }, null, true);
    const doubanScore = [ratings.primary, ratings.secondary].find(rating => rating?.source === '豆瓣')?.value ?? 0;
    group.meta = { ...group.meta, ratings, doubanScore };
  }
  return netPresentation(item, item.override);
}

export function queryAllDetail(id: string) {
  const db = getDb();
  const r = db.prepare('SELECT * FROM all_items WHERE id = ?').get(id);
  if (!r) return null;
  const item: any = rowToAllItem(r);
  item._src = 'all';
  // 相关推荐：同类型、非同系列，按评分降序
  const base = String(r.title || '').replace(/[\s·・]+/g, '');
  const seriesOf = (t: string) => String(t || '')
    .replace(/[（(](19|20)\d{2}[)）]/g, '')
    .replace(/第\s*[一二三四五六七八九十0-9]+\s*[季部集]/g, '')
    .split(/[：:]/)[0]
    .replace(/[\s·・,，。._-]+/g, '');
  const sk = seriesOf(base);
  const cand = db.prepare("SELECT * FROM all_items WHERE id <> ? AND kind = ? ORDER BY score DESC LIMIT 120")
    .all(String(r.id), String(r.kind || ''));
  const out: any[] = [];
  const seen = new Set<string>();
  for (const c of cand) {
    const ck = seriesOf(String((c as any).title));
    if (!ck || ck === sk || (ck.length > 3 && sk.length > 3 && (ck.startsWith(sk) || sk.startsWith(ck)))) continue;
    if (seen.has(ck)) continue;
    seen.add(ck);
    out.push(rowToAllItem(c));
    if (out.length >= 8) break;
  }
  item.recs = out;
  return item;
}

export function searchAll(q: string, limit = 20, filters: ListQuery = {}) {
  const db = getDb();
  const term = String(q || '').trim();
  if (!term) return { net: [], all: [] };
  const mw = mountWhere();
  const pick = (table: 'net' | 'all') => {
    const ids = matchIds(db, table, term);
    const t = table === 'net' ? 'titles' : 'all_items';
    const col = table === 'net' ? 'dav' : 'id';
    const match = ids ? `${col} IN (${ids.map(() => '?').join(',')})` : 'title LIKE ?';
    const mount = table === 'net' ? mw : null;
    const selection = listFilters(filters, table === 'net');
    const where = [match, ...selection.where, ...(mount ? [mount.sql] : [])].join(' AND ');
    let order = SORTS[filters.sort || 'score'] || SORTS.score;
    if (table === 'all') order = filters.sort === 'recent' ? SORTS.pop : order.replace('size_gb', 'pop');
    return db.prepare(`SELECT * FROM ${t} WHERE ${where} ORDER BY ${order}${table === 'all' ? ' LIMIT ?' : ''}`)
      .all(...(ids || [`%${term}%`]), ...selection.args, ...(mount?.args || []), ...(table === 'all' ? [limit] : []));
  };
  const baseMatches = pick('net')
    .map(rowToItem)
    .flatMap((it: ReturnType<typeof rowToItem>) => splitScopes(mergePartMetas(it)));
  // 分部标题来自组和 parts-meta，整包 FTS 无法直接命中这些展示名。
  const mixed: any[] = db.prepare(`SELECT * FROM titles WHERE (${MIXED_SQL})${mw ? ` AND ${mw.sql}` : ''}`).all(...(mw?.args || []));
  const termLower = term.toLowerCase();
  const scopeMatches = mixed.flatMap((row) => splitScopes(mergePartMetas(rowToItem(row))))
    .filter((item) => item.scope === 'movie' && String(item.title).toLowerCase().includes(termLower));
  const net = sortPresentation([...new Map([...scopeMatches, ...baseMatches].map((item) => [`${item.dav}:${item.scope || ''}`, item])).values()]
    .filter(item => matchesListFilters(item, filters)), filters.sort).slice(0, limit).map(item => netPresentation(item));
  const all = pick('all').map(rowToAllItem).slice(0, limit);
  return { net, all };
}

export function netRecommendations(item: any): any[] {
  const kind = item.kind === '电影' ? '电影' : '剧集';
  const mount = mountWhere();
  const rows = getDb().prepare(`SELECT * FROM titles WHERE (media_matches_kind(kind, genres, ?) = 1 OR (${MIXED_SQL}))
    AND dav <> ?${mount ? ` AND ${mount.sql}` : ''} ORDER BY score DESC`).all(kind, item.dav, ...(mount?.args || []));
  const series = (title: string) => (namedSeason(title)?.title || title).split(/[：:]/)[0].replace(/[\s·・,，。._-]+/g, '').toLowerCase();
  const current = series(item.title);
  const genres = new Set<string>(item.genres || []);
  const seen = new Set<string>();
  const candidates = rows.flatMap((row: any) => splitScopes(mergePartMetas(rowToItem(row))))
    .filter((candidate: any) => matchesMediaKind(candidate, kind) && candidate.title)
    .map((candidate: any) => ({ item: candidate, name: series(candidate.title), shared: (candidate.genres || []).filter((g: string) => genres.has(g)).length }))
    .filter((candidate: any) => candidate.name && candidate.name !== current && !(candidate.name.length > 3 && current.length > 3 && (candidate.name.startsWith(current) || current.startsWith(candidate.name))));
  candidates.sort((a: any, b: any) => b.shared - a.shared || (Number(b.item.score) || 0) - (Number(a.item.score) || 0));
  const result = [];
  for (const { item: candidate, name } of candidates) {
    if (seen.has(name)) continue;
    seen.add(name);
    const { id, dav, scope, title, year, score, cover, thumb } = candidate;
    result.push({ id, dav, scope, title, year, score, cover, thumb, _src: 'net' });
    if (result.length === 8) break;
  }
  return result;
}

export function stats() {
  const db = getDb();
  const one = (sql: string) => Number(db.prepare(sql).get()?.c || 0);
  return {
    titles: one('SELECT COUNT(*) c FROM titles'),
    groups: one('SELECT COUNT(*) c FROM groups'),
    files: one('SELECT COUNT(*) c FROM files'),
    allItems: one('SELECT COUNT(*) c FROM all_items'),
    history: one('SELECT COUNT(*) c FROM history'),
    overrides: one('SELECT COUNT(*) c FROM overrides'),
  };
}
