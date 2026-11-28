import { coveredFilms, movieFileTitle, publishedMovieCollection } from '../../lib/movie-collections.ts';
import { mediaInventory } from '../../../../../packages/shared/src/cards.ts';
import { namedSeason } from '../../../../../packages/shared/src/media.ts';
import { epOf, groupFiles, type NetFile } from '../group.ts';

function episodesOf(item: any) {
  const keys = new Set<string>();
  const named = namedSeason(String(item.title || ''))?.no;
  for (const group of item.groups || []) {
    if (group.type !== 'season') continue;
    const season = named || Number(group.sea || group.no) || 1;
    for (const file of group.files || []) {
      const name = typeof file === 'string' ? file : file.n || file.path || '';
      const leaf = name.split(/[\\/]/).pop() || '';
      const codec = /(?:^|[\s._-])[hx][. ]?(26[45])(\.[^.]+)$/i.exec(leaf);
      const stored = Number(file?.ep);
      const ep = stored > 0 && stored !== Number(codec?.[1]) ? stored : epOf(codec ? leaf.replace(codec[0], codec[2]) : leaf);
      if (ep > 0) keys.add(`${season}:${ep}`);
    }
  }
  return keys;
}

function movieNames(files: unknown[]) {
  const names = new Set<string>();
  for (const file of files) {
    const { name } = movieFileTitle(file);
    const key = name.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}]/gu, '');
    if (/[\p{L}]/u.test(key)) names.add(key);
  }
  return names;
}

function specialFiles(item: any): unknown[] {
  return (item.groups || []).filter((group: any) => group.type === 'special').flatMap((group: any) => group.files || []);
}

/** 真实转存完再核对。站点标注集数只用于预览，不能用来授权替换旧目录。 */
export function completionError(current: any, dav: string, files: NetFile[]): string | null {
  const oldGroups = current.groups || [];
  if (oldGroups.some((group: any) => group.type === 'season') && oldGroups.some((group: any) => group.type === 'part')) {
    return '旧目录同时包含电影和剧集，无法安全自动替换';
  }
  const byPath = new Map(files.map(file => [file.p, file]));
  const groups = groupFiles(dav, files, current.kind).map(group => ({
    ...group, files: group.files.map(file => byPath.get(file)!).filter(Boolean),
  }));
  const candidate = { title: current.title, kind: current.kind, files, groups };
  const oldInventory = current.inventory ?? mediaInventory(current);
  if (current.kind === '电影') {
    const films = publishedMovieCollection(current);
    const before: ReadonlySet<number | string> = films ? coveredFilms(films, current) : movieNames(current.files || []);
    const after: ReadonlySet<number | string> = films ? coveredFilms(films, candidate) : movieNames(files);
    const total = films?.length ?? (Number(current.totalUnits) || Number(current.colTotal) || 0);
    if (!before.size) return '无法确认原目录中的电影片名';
    if ([...before].some(id => !after.has(id))) return '候选缺少已收录的电影';
    if (after.size <= before.size) return '候选没有补到缺少的电影';
    if (total && after.size < total) return `候选只有 ${after.size}/${total} 部`;
    const extras = specialFiles(current).filter(file => !films || !coveredFilms(films, { files: [file] }).size);
    const names = movieNames(files);
    if ([...movieNames(extras)].some(name => !names.has(name))) return '候选缺少原目录里的附加作品';
    return null;
  }
  const before = episodesOf(current);
  const after = episodesOf(candidate);
  if ([...before].some(ep => !after.has(ep))) return '候选缺少已收录的集号';
  if (after.size <= oldInventory.episodes) return '候选没有补到缺少的集数';
  const expected = Number(current.publishedEpisodes) || 0;
  if (expected && after.size < expected) return `候选只有 ${after.size}/${expected} 集`;
  const extraNames = movieNames(specialFiles(candidate));
  if (specialFiles(candidate).length < oldInventory.specials ||
      [...movieNames(specialFiles(current))].some(name => !extraNames.has(name))) return '候选缺少原目录里的特别篇';
  return null;
}
