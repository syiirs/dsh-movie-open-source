/**
 * 元数据填充的唯一实现（A-1）。
 *
 * 所有需要「按片名找 TMDB → 拿封面/评分/类型/题材/简介/片长」的地方都调这里：
 * 转存后自动补全、导入后补全、改名后补图、批量回填 CLI。
 * 以前 meta-match（精简版）与 fix-data-cli（老流程）各写一套，字段集合不一致，
 * 才会出现「夸克少一半字段」；现在只有这一份。
 */
import { searchCovers, detailOf, tmdbTitleKey, type CoverHit, type MetaDetail } from '../tmdb.ts';
import { stripName } from '../lib/canonical.ts';

export interface MetaPatch {
  cover?: string;
  backdrop?: string;
  year?: number | null;
  metaTitle?: string;
  metaAt?: string;
  imdbScore?: number;
  score?: number;
  kind?: string;
  genres?: string[];
  overview?: string;
  runtime?: number;
  epTotal?: number;
  seasonTotal?: number;
}

export interface FillResult {
  hit: CoverHit & { matchedQuery?: string; hitKind?: string };
  detail: MetaDetail | null;
  patch: MetaPatch;
}

/** 合集/系列类片名 TMDB 上查不到，逐级退到「单片名」再试 */
export function titleVariants(title: string): string[] {
  const out: string[] = [];
  const push = (s: string) => {
    const v = s.trim();
    if (v && !out.includes(v)) out.push(v);
  };
  push(title);
  push(stripName(title));
  // 片名里带年份（如「湮灭 2018」「Project Hail Mary (2026)」）时 TMDB 搜不到
  push(title.replace(/[\s._-]*(19|20)\d{2}\s*$/g, ''));
  push(title.replace(/[（(][^)）]*[)）]/g, ''));
  push(title.replace(/(系列|合集|全集|四部|三部|两部|二部|\d+\s*部)\s*$/g, ''));
  push(title.replace(/(系列|合集|全集).*$/g, ''));
  return out;
}

/** 以明确的分部结构识别电影合集，单个 part 也可能是剧集的回退分组。 */
export function numberedMovieParts<T extends { type?: string; no?: number; year?: string | number; files?: unknown[] }>(groups: T[] | null | undefined): T[] {
  const main = Array.isArray(groups) ? groups.filter(group => group && group.type !== 'special') : [];
  return main.length > 1 && main.every(group => group.type === 'part' && Number(group.no) > 0) ? main : [];
}

export function releaseYearFromPart(group: { year?: string | number; files?: unknown[] }): number | undefined {
  const fromFiles = new Set<number>();
  for (const file of Array.isArray(group.files) ? group.files : []) {
    const entry = file as { n?: string; path?: string; p?: string } | null;
    const name = (typeof file === 'string' ? file : entry?.n || entry?.path || entry?.p || '').split(/[\\/]/).at(-1) || '';
    const hit = name.match(/(?:^|[^\d])((?:19|20)\d{2})(?!\d)/);
    if (hit) fromFiles.add(Number(hit[1]));
  }
  if (fromFiles.size === 1) return [...fromFiles][0];
  return Number(group.year) || undefined;
}

export async function findExactMovie(title: string, year?: number): Promise<CoverHit | null> {
  const name = tmdbTitleKey(title);
  if (!name) return null;
  const hits = await searchCovers(title, year, '电影', 12);
  const matches = hits.filter(hit => (!year || Number(hit.year) === year) &&
    [hit.name, hit.originalName].some(value => tmdbTitleKey(value) === name));
  return matches.length === 1 ? matches[0] : null;
}

export function singleMovieFileIdentity(files: unknown[] | undefined): { title: string; year: number } | null {
  if (files?.length !== 1) return null;
  const file = files[0] as { n?: string; path?: string; p?: string } | string | null;
  const raw = (typeof file === 'string' ? file : file?.n || file?.path || file?.p || '').split(/[\\/]/).at(-1) || '';
  const stem = raw.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/^\d{1,2}[ ._-]+/, '');
  const match = /^(.*?)\s*[（(\[]((?:19|20)\d{2})[）)\]]/.exec(stem) ??
    /^(.*)[ ._-]((?:19|20)\d{2})(?=$|[ ._-]+(?:\d{3,4}p|4k|uhd|hdr|web|blu|remux|hevc|x26[45]|h26[45])\b)/i.exec(stem);
  const title = match?.[1].replace(/[._]+/g, ' ').trim();
  return title && /[\p{L}]/u.test(title) ? { title, year: Number(match?.[2]) } : null;
}

/**
 * 按片名填充元数据。cur 是已有的 override（用于「没取到的字段保留旧值」）。
 * 返回 null 表示 TMDB 完全没命中（调用方决定是否写负缓存）。
 */
export async function fillMeta(input: {
  title: string;
  year?: number;
  kind?: string;
  cur?: MetaPatch | null;
  /** 调用方已经用精确匹配（RULES §4）挑好的候选；给了就跳过搜索这一步 */
  hit?: CoverHit | null;
}): Promise<FillResult | null> {
  const title = String(input.title || '').trim();
  if (!title) return null;
  const cur: MetaPatch = input.cur || {};
  const kind = input.kind === '电影' ? '电影' : '剧集';
  const other = kind === '电影' ? '剧集' : '电影';
  const year = Number(input.year) > 0 ? Number(input.year) : undefined;

  let hit: (CoverHit & { matchedQuery?: string; hitKind?: string }) | undefined;
  if (input.hit) {
    // 调用方（如 meta-parts 的 pickByExact）已经做过同名精确匹配，这里不再重复搜索：
    // 重复搜索会退回「TMDB 热度首条」，把「速度与激情2」写成「速度与激情10」。
    hit = { ...input.hit, matchedQuery: title, hitKind: String((input.hit as any).kind || kind) };
  } else if (kind === '电影') {
    for (const nm of titleVariants(title)) {
      const match = await findExactMovie(nm, year);
      if (match) { hit = { ...match, matchedQuery: nm, hitKind: kind }; break; }
    }
  } else {
    for (const nm of titleVariants(title)) {
      for (const [y, k] of [[year, kind], [undefined, kind], [year, other], [undefined, other]] as Array<[number | undefined, string]>) {
        const hits = await searchCovers(nm, y, k, 1);
        if (hits[0]) {
          hit = hits[0];
          hit.matchedQuery = nm;
          hit.hitKind = k;
          break;
        }
      }
      if (hit) break;
    }
  }
  if (!hit) return null;

  const detail = await detailOf(hit.hitKind || kind, hit.id);
  const changedFilm = kind === '电影' && (
    (!!cur.year && !!hit.year && Number(cur.year) !== Number(hit.year)) ||
    (!!cur.metaTitle && ![hit.name, hit.originalName].some(name => tmdbTitleKey(name) === tmdbTitleKey(cur.metaTitle)))
  );
  const fallback = changedFilm ? {} : cur;
  const patch: MetaPatch = {
    ...cur,
    cover: hit.cover,
    backdrop: hit.backdrop || fallback.backdrop || '',
    year: year || hit.year || fallback.year || null,
    metaTitle: hit.name,
    metaAt: new Date().toISOString(),
    imdbScore: Number(hit.score) > 0 ? Number(hit.score) : fallback.imdbScore || 0,
    kind: hit.hitKind || cur.kind || kind,
    score: Number(hit.score) > 0 ? Number(hit.score) : fallback.score || 0,
    genres: (detail && detail.genres && detail.genres.length ? detail.genres : fallback.genres) || [],
    overview: String((detail && detail.overview) || hit.overview || fallback.overview || ''),
    runtime: (detail && detail.runtime) || fallback.runtime || 0,
    epTotal: hit.hitKind === '电影' ? 0 : detail?.episodes || fallback.epTotal || 0,
    seasonTotal: hit.hitKind === '电影' ? 0 : detail?.seasons || fallback.seasonTotal || 0,
  };
  return { hit, detail, patch };
}
