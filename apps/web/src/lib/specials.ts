type SpecialFile = { path?: string; n?: string; vk?: string; s?: number | null; ep?: number };
type Variant = { label: string; h?: number };
type SpecialGroup = {
  type: string;
  label?: string;
  title?: string;
  meta?: { title?: string; kind?: string } | null;
  files?: (SpecialFile | string)[];
  variants?: Variant[];
  sizeGB?: number;
};

type SpecialEntry = {
  id: string;
  title: string;
  files: SpecialFile[];
  variants: Variant[];
  episode?: number;
  series?: { id: string; title: string; declared: boolean };
};

type SpecialWork = Pick<SpecialEntry, 'id' | 'title' | 'files' | 'variants'> & { eps: number[] };

const genericName = /^(?:特别篇|番外|外传|正片|视频|电影|原画|ova|oad|sp|extras?|specials?|第\s*\d+\s*[部季集])$/i;
const technicalSuffix = /(?:[\s._-]+(?:UHD|4K|2160P|1080P|720P|HDR|REMUX|BLURAY|WEB[-_. ]?DL|(?:x|H[. ]?)26[45]|HEVC|AVC|\d{2,3}\s*帧)\b|\s*(?:内封|外挂|简英字幕|简中字幕|全\s*\d+\s*集)).*$/i;
const keyOf = (name: string) => name.normalize('NFKC').toLowerCase().replace(/[\s:：·._+\-]/g, '');
const slash = (value: string) => value.replace(/\\/g, '/').replace(/\/+$/, '');

function cleanTitle(raw: string): string {
  return raw.replace(/\s*[（(\[]\s*(?:19|20)\d{2}\s*[）)\]].*$/, '')
    .replace(/(?<=[.\s_-])(?:19|20)\d{2}(?=[.\s_-]).*$/, '')
    .replace(technicalSuffix, '').replace(/^\d{1,2}[\s._-]+(?=\S)/, '')
    .replace(/[._]+/g, ' ').trim();
}

function episodeNumber(stem: string): number {
  const name = stem.trim();
  const match = /(?:^|[\s._-])(?:S\d{1,2}E|EP?)(\d{1,3})(?=$|[\s._-])/i.exec(name)
    || /第\s*(\d{1,3})\s*[集话話]/.exec(name)
    || /^(\d{1,3})(?:$|[\s._-](?=\s*(?:1080p|720p|2160p|4k|\[)))/i.exec(name);
  return match ? Number(match[1]) : 0;
}

function fullTitle(work: string, title: string): string {
  if (!work || !title || keyOf(title).includes(keyOf(work))) return title || work;
  return `${work}：${title}`;
}

function entriesFor(group: SpecialGroup, work: string, dav: string): SpecialEntry[] {
  const root = slash(dav);
  const hasTitle = (name: string) => !!name && !genericName.test(name) && !/^\d+$/.test(name);
  const paths = new Set<string>();
  const candidates = (group.files || []).flatMap(raw => {
    const file = typeof raw === 'string' ? { path: raw } : raw;
    const path = file.path || file.n || '';
    if (!path || paths.has(path)) return [];
    paths.add(path);
    const relative = root && slash(path).startsWith(root + '/') ? slash(path).slice(root.length + 1) : slash(path);
    const pieces = relative.split('/');
    const filename = pieces.pop() || '';
    const stem = (file.n || filename).split(/[\\/]/).at(-1)!.replace(/\.[a-z0-9]{2,4}$/i, '');
    const rawFolder = pieces.reverse().find(piece => hasTitle(cleanTitle(piece))) || '';
    const folder = cleanTitle(rawFolder);
    const episode = episodeNumber(stem);
    const name = episode ? '' : cleanTitle(stem);
    const year = stem.match(/(?:^|[^\d])((?:19|20)\d{2})(?!\d)/)?.[1] || '';
    return [{ file, path, folder, rawFolder, episode, name, year }];
  });

  // 一个目录可能放多部片。只有目录指向单一作品时，才优先使用目录里的中文片名。
  const worksByFolder = new Map<string, Set<string>>();
  for (const candidate of candidates) {
    if (!candidate.folder) continue;
    const works = worksByFolder.get(candidate.folder) || new Set<string>();
    works.add(candidate.episode ? '' : `${keyOf(candidate.name)}:${candidate.year}`);
    worksByFolder.set(candidate.folder, works);
  }
  const identities = new Set(candidates.map(c => c.episode ? c.folder : `${c.folder}/${keyOf(c.name)}:${c.year}`));
  const knownTitle = identities.size === 1 ? String(group.meta?.title || group.title || group.label || '').trim() : '';
  const found = new Map<string, SpecialEntry>();
  for (const candidate of candidates) {
    const { file, path, name, folder, rawFolder, episode, year } = candidate;
    const useFolder = folder && (episode || worksByFolder.get(folder)?.size === 1 && (!hasTitle(name) || /[一-龥]/.test(folder) && !/[一-龥]/.test(name)));
    const named = hasTitle(knownTitle) ? knownTitle : fullTitle(work, (useFolder ? folder : name) || '特别篇');
    const title = episode ? `${named} · 第${String(episode).padStart(2, '0')}集` : named;
    const seriesTitle = hasTitle(knownTitle) ? knownTitle : folder;
    const series = episode && seriesTitle ? { id: keyOf(seriesTitle), title: seriesTitle,
      declared: /全\s*\d+\s*[集话話]/.test(rawFolder) || identities.size === 1 && /剧集|动漫|综艺/.test(group.meta?.kind || '') } : undefined;
    const id = series ? `${series.id}:ep:${episode}` : hasTitle(name) || name && year ? `${keyOf(name)}:${year}` : path;
    const current = found.get(id);
    if (current) current.files.push(file);
    else found.set(id, { id, title, files: [file], variants: [], episode: episode || undefined, series });
  }
  for (const entry of found.values()) {
    const labels = new Set(entry.files.map(file => file.vk));
    entry.variants = (group.variants || []).filter(variant => labels.has(variant.label));
  }
  return [...found.values()];
}

function episodicEntries(entries: SpecialEntry[]): SpecialEntry[][] {
  const buckets = new Map<string, SpecialEntry[]>();
  for (const entry of entries) {
    if (!entry.series) continue;
    const bucket = buckets.get(entry.series.id) || [];
    bucket.push(entry);
    buckets.set(entry.series.id, bucket);
  }
  return [...buckets.values()].filter(bucket => bucket.length > 1 || bucket.some(entry => entry.series?.declared));
}

const fileSize = (files: SpecialFile[]) => files.reduce((sum, file) => sum + (Number(file.s) || 0), 0);

export function specialPlaybackGroups<T extends SpecialGroup>(groups: T[], movie: boolean, work: string, dav: string) {
  const main = groups.filter(group => group.type !== 'special');
  const special = groups.filter(group => group.type === 'special');
  if (!special.length) return groups;
  return [...main, ...special.flatMap((group, index) => {
    const entries = entriesFor(group, work, dav);
    if (!entries.length) return [group];
    const seasons = movie ? [] : episodicEntries(entries);
    const groupedEpisodes = new Set(seasons.flat());
    const works: SpecialWork[] = seasons.map(season => {
      const ordered = season.sort((a, b) => a.episode! - b.episode!);
      const files = ordered.flatMap(entry => entry.files.map(file => ({ ...file, ep: entry.episode })));
      const variants = [...new Map(ordered.flatMap(entry => entry.variants).map(variant => [variant.label, variant])).values()];
      const { id, title } = ordered[0].series!;
      return { id: `series:${id}`, title, files, variants, eps: ordered.map(entry => entry.episode!) };
    });
    for (const entry of entries) {
      if (!groupedEpisodes.has(entry)) works.push({ ...entry, id: `work:${entry.id}`, eps: [] });
    }
    return works.map(({ id, title, files, variants, eps }) => ({
      ...group, title, label: title, files, eps, count: files.length, variants,
      sizeGB: fileSize(files) || (works.length === 1 ? group.sizeGB : 0),
      meta: works.length === 1 ? group.meta : null,
      specialTitle: title, specialId: `${index}:${id}`,
    }));
  })];
}
