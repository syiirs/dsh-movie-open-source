/**
 * 卡片角标与集数文案。
 *
 * 网盘卡规则来源：旧站 `template3.html` `cardNetHTML()`/`pillsHTML()`，
 * 收集角标用「全 N 季/部」或「收录数/总数 季/部」（见 `collectionBadge`）。
 * 全网卡：类型 + 完结状态 + `共 xx 季|部`，右下集数仅剧集显示 `全 xx 集`。
 */

export interface CardGroup {
  type?: string;
  no?: number | null;
  count?: number | null;
  eps?: number[] | null;
  files?: unknown[] | null;
}

export interface CardItem {
  _src?: 'net' | 'all' | string | null;
  kind?: string | null;
  status?: string | null;
  tvStatus?: string | null;
  epTotal?: number | null;
  publishedEpisodes?: number | null;
  epCount?: number | null;
  colTotal?: number | null;
  totalUnits?: number | null;
  totalSeasons?: number | null;
  groups?: CardGroup[] | null;
  files?: unknown[] | null;
  movies?: unknown[] | null;
  inventory?: { episodes: number; specials: number; files: number; units: number };
}

export type BadgeKind = 'k' | 'ok' | 'run' | 'soon' | 'full' | 'part' | 'mv';

export interface Badge {
  text: string;
  kind: BadgeKind;
}

const SERIES_KIND = /剧集|动漫|综艺/;

export function isSeries(it: Pick<CardItem, 'kind'>): boolean {
  return SERIES_KIND.test(String(it.kind || ''));
}

/** 该条目的「完结」判定：有 tvStatus 时只看 tvStatus，没有才看 status（旧站同此）。 */
function isDone(it: CardItem): boolean {
  const st = String(it.tvStatus || '');
  if (st) return /Ended|Canceled/i.test(st);
  return it.status === '完结';
}

/** 组的类型：season 一定是剧集；part 看文件名有没有集号来决定电影/剧集。 */
const KIDS=/\u5c11\u513f|\u513f\u7ae5|kids/i;
const ANIM=/\u52a8\u753b|\u52a8\u6f2b|\u756a\u5267|animation/i;
const DOC=/\u7eaa\u5f55|documentary/i;
const REAL=/\u771f\u4eba\u79c0|reality/i;

/** 展示标签：大类仍是 电影/剧集，标签取 genres 里能映射的类型词 */
export function formLabel(it: any): string {
  const rawKind = String(it?.kind || '');
  if (rawKind === '动漫') return '动漫';
  const kind = String(it?.kind || "");
  const gs = (Array.isArray(it?.genres) ? it.genres : []).map((x: any) => String(x || ""));
  const has = (re: RegExp) => gs.some((g: string) => re.test(g));
  if (kind === '电影' && (has(ANIM) || has(KIDS))) return it.scope === 'movie' ? '剧场版' : '电影';
  if (has(KIDS)) return '少儿动画';
  if (has(ANIM)) return '动漫';
  if (has(DOC)) return kind === "\u7535\u5f71" ? "\u7eaa\u5f55\u7535\u5f71" : "\u7eaa\u5f55\u7247";
  if (has(REAL)) return "\u771f\u4eba\u79c0";
  return kind === "\u7535\u5f71" ? "\u7535\u5f71" : "\u7535\u89c6\u5267";
}

export function matchesMediaKind(it: { kind?: string | null; genres?: unknown[] | null; scope?: string }, filter: string): boolean {
  if (!filter) return true;
  if (filter === '电影') return it.kind === '电影';
  if (filter === '剧集') return isSeries(it) || it.kind === '电视剧';
  const label = formLabel(it);
  if (filter === '动漫') return label === '动漫' || label === '少儿动画';
  if (filter === '综艺') return it.kind === '综艺' || label === '真人秀';
  if (filter === '纪录片') return label === '纪录片' || label === '纪录电影';
  return it.kind === filter;
}

export function groupKind(g: any): '电影' | '剧集' {
  if (!g) return '电影';
  if (g.kind === '电影' || g.kind === '剧集') return g.kind;
  if (g.type === 'season') return '剧集';
  const files: any[] = Array.isArray(g.files) ? g.files : Array.isArray(g.eps) ? g.eps : [];
  const isEp = (x: any) => {
    const n = String((x && (x.n || x.name)) || '');
    return /\bS\d{1,2}E\d{1,3}\b/i.test(n) || /第\s*\d+\s*集/.test(n) || /\bEP?\d{1,3}\b/i.test(n) || Number(x && x.ep) > 0;
  };
  return files.some(isEp) ? '剧集' : '电影';
}

/** 按类型分别计数：电影按「部」，剧集按「季」，special 两边都不算。 */
export function kindCounts(it: CardItem): { movies: number; seasons: number; specials: number; mixed: boolean } {
  const groups = (it.groups || []).filter((g: any) => g && g.type !== 'special');
  const specials = (it.groups || []).filter((g: any) => g && g.type === 'special').length;
  const movies = groups.filter((g: any) => groupKind(g) === '电影').length;
  const seasons = groups.filter((g: any) => groupKind(g) === '剧集').length;
  // 没有分组的单条：按 kind 判
  if (!groups.length) {
    if (String(it.kind || '') === '电影') return { movies: 1, seasons: 0, specials, mixed: false };
    return { movies: 0, seasons: 1, specials, mixed: false };
  }
  return { movies, seasons, specials, mixed: movies > 0 && seasons > 0 };
}

function positiveCount(value: unknown): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

function countEpisodeFiles(files: unknown[], eps: number[] = [], bySeason = false): number {
  const numbers = new Set(eps.filter(positiveCount).map(String));
  const unnumbered = new Set<string>();
  files.forEach((file, index) => {
    const f = file as { ep?: number; sea?: number; path?: string; n?: string } | null;
    const rawName = typeof file === 'string' ? file : (f?.n || f?.path || '');
    const name = rawName.split(/[\\/]/).at(-1) || '';
    const seasonEpisode = /S(\d{1,2})[ ._-]?E(\d{1,3})(?!\d)/i.exec(name);
    const episode = /第\s*(\d{1,3})\s*[集话話]|\bEP?\s*(\d{1,3})(?!\d)|^(\d{1,3})[ ._-]/i.exec(name);
    const ep = positiveCount(f?.ep) || positiveCount(seasonEpisode?.[2] || episode?.slice(1).find(Boolean));
    if (ep) numbers.add(bySeason ? `${f?.sea || positiveCount(seasonEpisode?.[1])}:${ep}` : String(ep));
    else unnumbered.add(typeof file === 'string' ? file : (f?.path || f?.n || String(index)));
  });
  return numbers.size + unnumbered.size;
}

/** 同一季同集号的多个文件只算一集，特别篇仍计入。 */
function collectedEps(it: CardItem): number {
  const groups = it.groups || [];
  if (groups.length) return groups.reduce((sum, group) => {
    if (group.type === 'part' && groupKind(group) === '电影') return sum;
    const measured = countEpisodeFiles(group.files || [], group.eps || []);
    return sum + (measured || positiveCount(group.count));
  }, 0);
  return it.files?.length ? countEpisodeFiles(it.files, [], true) : positiveCount(it.epCount);
}

/** 在列表裁剪文件前计算一次。同集的多个画质只占一个集号，特别篇单列。 */
export function mediaInventory(it: CardItem): NonNullable<CardItem['inventory']> {
  const groups = it.groups || [];
  const movies = it.kind === '电影';
  const main = groups.filter(g => g.type !== 'special' && (movies || g.type === 'season' || groupKind(g) === '剧集'));
  const fileTotal = (g: CardGroup) => g.files?.length ?? positiveCount(g.count);
  const episodeTotal = (g: CardGroup) => countEpisodeFiles(g.files || [], g.eps || []) || fileTotal(g);
  return {
    episodes: movies ? 0 : groups.length ? main.reduce((sum, g) => sum + episodeTotal(g), 0) : countEpisodeFiles(it.files || [], [], true),
    specials: groups.filter(g => g.type === 'special').reduce((sum, g) => sum + fileTotal(g), 0),
    files: it.files?.length ?? groups.reduce((sum, g) => sum + fileTotal(g), 0),
    units: main.filter(g => fileTotal(g) > 0).length,
  };
}

function isAll(it: CardItem): boolean {
  return it._src === 'all';
}

/** 网盘条目收集单位：part 分组或电影 → 部，其余 → 季。 */
function unitOf(it: CardItem): '季' | '部' {
  const g = (it.groups || [])[0];
  if (g?.type === 'part') return '部';
  if (String(it.kind || '') === '电影') return '部';
  return '季';
}

export type EpTone = 'done' | 'run' | 'soon' | 'none';

export interface EpBadge {
  text: string;
  tone: EpTone;
}

function hasStatus(it: CardItem): boolean {
  return Boolean(String(it.tvStatus || '').trim() || String(it.status || '').trim());
}

/**
 * 卡片右下角集数 + 颜色 tone（用户 2026-11-06 定稿）：
 * 已完结 收全 `全xx集` / 未全 `xx/xx 集`
 * 更新中 收全 `更新至xx集` / 未全 `xx/xx 集`
 * 待上映（仅全网）有总集数 `xx集`，否则不写
 * 电影不写
 */
export function epBadge(it: CardItem): EpBadge | null {
  const kind = String(it.kind || '');
  if (!SERIES_KIND.test(kind)) return null;

  const total = positiveCount(it.publishedEpisodes === undefined ? it.epTotal : it.publishedEpisodes);

  if (isAll(it)) {
    if (!total) return null;
    if (it.status === '待上映') return { text: `${total}集`, tone: 'soon' };
    if (isDone(it) || !hasStatus(it)) return { text: `全${total}集`, tone: 'done' };
    return { text: `更新至${total}集`, tone: 'run' };
  }

  const collected = it.inventory?.episodes ?? collectedEps(it);
  if (!collected && !total) return null;
  const status = String(it.tvStatus || it.status || '').trim();
  const tone: EpTone = isDone(it) || status === '已完结' ? 'done'
    : /^(Returning Series|In Production|更新中)$/i.test(status) ? 'run' : 'none';
  if (!total) return { text: `${collected} 集`, tone };
  if (collected === total && tone === 'done') return { text: `全${total}集`, tone };
  if (collected === total && tone === 'run') return { text: `更新至${total}集`, tone };
  return { text: `${collected}/${total} 集`, tone };
}

export function epText(it: CardItem): string {
  return epBadge(it)?.text ?? '';
}

function collectionTotal(it: CardItem): number {
  return positiveCount(it.totalUnits) || positiveCount(it.kind === '电影' ? it.colTotal : it.totalSeasons);
}

/** 只有可核对的分母才用于隐藏补全入口。 */
export function collectionComplete(it: CardItem): boolean {
  const inventory = it.inventory ?? mediaInventory(it);
  const total = collectionTotal(it);
  if (it.kind === '电影') return total > 0 && inventory.files > 0 && Math.max(inventory.units, total === 1 ? 1 : 0) >= total;
  const episodes = positiveCount(it.publishedEpisodes);
  return isSeries(it) && episodes > 0 && inventory.episodes === episodes && (!total || inventory.units >= total);
}

/** 季数达标但仍缺集时保留季数比例，集数由右下角角标展示。 */
function collectionBadge(it: CardItem): Badge | null {
  const have = it.inventory?.units ?? it.groups?.length ?? 0;
  const unit = unitOf(it);
  const total = collectionTotal(it);
  // 拿不到分母就不显示：格式只允许 x/x 与 全 x，不输出半成品
  if (total <= 1) return null;

  const incompleteEpisodes = unit === '季' && it.inventory && positiveCount(it.publishedEpisodes) > it.inventory.episodes;
  return have >= total && !incompleteEpisodes
    ? { text: `全 ${total} ${unit}`, kind: 'full' }
    : { text: `${have}/${total} ${unit}`, kind: 'part' };
}

/** 全网角标：`共 xx 季`（电影 `共 xx 部`）。 */
function allUnitsBadge(it: CardItem): Badge | null {
  const total = Number(it.totalUnits) || Number(it.totalSeasons) || Number(it.colTotal) || 0;
  if (total <= 1) return null;
  const unit = String(it.kind || '') === '电影' ? '部' : '季';
  return { text: `全 ${total} ${unit}`, kind: 'full' };
}

/** 海报角标。顺序：类型 → 状态 → 收集/总季部 → 剧场版。 */
export function posterBadges(it: CardItem): Badge[] {
  const out: Badge[] = [];
  const kind = String(it.kind || '');
  if (kind) out.push({ text: formLabel(it), kind: 'k' });

  let status = String(it.status || '');
  const tv = String(it.tvStatus || '');
  if (tv) {
    // 只有明确的连载/完结状态才出角标；电影的 Released / Post Production 等不显示
    if (/Ended|Canceled/i.test(tv)) status = '完结';
    else if (/Returning|Production|Planned|Rumored|Pilot/i.test(tv)) status = '更新中';
    else status = '';
  }
  // 电影/纪录片是一次性发行，没有「追更」概念：只保留「待上映」
  const oneShot = /^(电影|纪录片)$/.test(kind);
  if (status === '待上映') out.push({ text: '待上映', kind: 'soon' });
  else if (oneShot) { /* 电影/纪录片不显示 已完结/更新中 */ }
  else if (status === '完结') out.push({ text: '已完结', kind: 'ok' });
  else if (status === '更新中') out.push({ text: '更新中', kind: 'run' });
  const units = isAll(it) ? allUnitsBadge(it) : collectionBadge(it);
  if (units) out.push(units);

  if (!isAll(it)) {
    const movies = it.movies || [];
    if (movies.length) out.push({ text: `+剧场版${movies.length}`, kind: 'mv' });
  }

  return out;
}
