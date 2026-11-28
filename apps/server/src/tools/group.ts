/**
 * 片源分组规则（从 gen3.ps1 逐条移植）。
 * 只在「结构」上负责：哪些文件属于第几季 / 第几部 / 剧场版。
 * 片名、年份、封面等元数据由 enrich 阶段补，不在这里做。
 */

export interface NetFile {
  /** 文件名 */
  n: string;
  /** 大小 GB（两位小数） */
  s: number;
  /** 集号，-1 表示没有 */
  ep: number;
  /** 完整相对路径 video/... */
  p: string;
  /** 季号：0 无，1..49 季，51.. 部（50+no） */
  sea: number;
}

export interface PartGroup {
  type: 'season' | 'part' | 'special';
  no: number;
  sea: number;
  label: string;
  title: string;
  year: string;
  cover: string;
  count: number;
  sizeGB: number;
  files: string[];
  guess?: boolean;
}

const CN: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

/** 目录名 → 季/部号（与 netfiles2.ps1 的 SeaOf 完全一致） */
export function seaOf(path: string): number {
  const parts = path.replace(/\/+$/, '').split('/');
  const episode = parts.at(-1)?.match(/S(\d{1,2})[ ._-]?E\d{1,3}/i);
  if (episode && Number(episode[1]) > 0) return Number(episode[1]);
  // 季号可能写在更上层的目录（如 …/01 第一季（2018）全15集 …/4K 内嵌简中字幕/01.mp4）
  let leaf = '';
  for (let i = parts.length - 2; i >= 0 && i >= parts.length - 6; i--) {
    const seg = parts[i] || '';
    if (/季|部|S(?:eason)?[ ._-]?\d|^\d{1,2}\s*第?[一二三四五六七八九十]?季/i.test(seg)) { leaf = seg; break; }
  }
  if (!leaf) leaf = parts.length >= 2 ? parts[parts.length - 2] || '' : '';
  if (!leaf) return 0;
  let m = leaf.match(/第\s*([0-9]+)\s*季/);
  if (m) return Number(m[1]);
  m = leaf.match(/第\s*([0-9]+)\s*部/);
  if (m) return 50 + Number(m[1]);
  m = leaf.match(/第\s*([一二三四五六七八九十]+)\s*季/);
  if (m && CN[m[1]] !== undefined) return CN[m[1]];
  m = leaf.match(/第\s*([一二三四五六七八九十]+)\s*部/);
  if (m && CN[m[1]] !== undefined) return 50 + CN[m[1]];
  m = leaf.match(/S(?:eason)?[ ._-]?(\d{1,2})/i);
  if (m) return Number(m[1]);
  m = leaf.match(/^(\d{1,2})\s*第?[一二三四五六七八九十]?季/);
  if (m) return Number(m[1]);
  return 0;
}

/** 文件名 → 集号，-1 表示没有 */
export function epOf(name: string): number {
  let m = name.match(/S(\d{1,2})[ ._-]?E(\d{1,3})/i);
  if (m) return Number(m[2]);
  m = name.match(/第\s*(\d{1,3})\s*[集话話]/);
  if (m) return Number(m[1]);
  m = name.match(/^EP?(\d{1,3})[ ._-]/i);
  if (m) return Number(m[1]);
  m = name.match(/E(\d{2,3})\b/i);
  if (m) return Number(m[1]);
  m = name.match(/^(\d{1,3})[ .]/);
  if (m) return Number(m[1]);
  m = name.match(/\[(?:19|20)\d{2}\]\[(\d{1,3})\]/);
  if (m) return Number(m[1]);
  const bracketed = [...name.matchAll(/\[(\d{1,3})\]/g)];
  if (bracketed.length === 1) return Number(bracketed[0][1]);
  m = name.match(/(?:^|[ ._-])(\d{1,3})\.[a-z0-9]{2,4}$/i);
  if (m) return Number(m[1]);
  return -1;
}

const EXT_RE = /\.(mkv|mp4|avi|mov|wmv|flv|ts|m2ts|webm|rmvb|mpg|mpeg|iso)$/i;
export function isVideo(name: string): boolean {
  return EXT_RE.test(name);
}

/** 粗略清洗（正式片名清洗由 enrich 用 index/overrides/TMDB 决定） */
export function cleanTitle(raw: string): string {
  let t = raw;
  t = t.replace(/[【\[（(][^】\]）)]*[】\]）)]/g, ' ');
  t = t.replace(EXT_RE, '');
  t = t.replace(/^\s*\d{1,3}\s*[.\-_ ]\s*/, '');
  t = t.replace(/\s*\(?((19|20)\d{2})\)?\s*$/, '');
  t = t.replace(
    /\b(4k|2160p|1080p|720p|hdr|remux|web-?dl|bluray|hevc|h\.?265|h\.?264|x265|x264|aac|dts|truehd|atmos)\b/gi,
    ' ',
  );
  t = t.replace(/(中英双字|中英字幕|中文字幕|中字|简中|繁中|简繁英|简繁|内封|外挂|高码率|蓝光原盘|无水印|双语|双音|国粤|60帧|120帧|60fps|HDR10)/gi, ' ');
  t = t.replace(/(中英双字|中英字幕|中文字幕|中字|简中|繁中|简繁英|简繁|内封|外挂|高码率|蓝光原盘|无水印|双语|双音|国粤)/g, ' ');
  return t.replace(/[\s._\-]+$/g, '').replace(/\s{2,}/g, ' ').trim();
}

/** 从「部」的目录名/文件名里取部名（保留冒号副标题） */
export function getPartName(raw: string): string {
  const s = String(raw || '');
  const idx = Math.max(s.indexOf('：'), s.indexOf(':'));
  let t: string;
  if (idx > 0) {
    t = `${cleanTitle(s.slice(0, idx))}：${cleanTitle(s.slice(idx + 1))}`;
  } else {
    t = cleanTitle(s);
  }
  if (!t) return '';
  t = t.replace(/\.[A-Za-z0-9]{2,4}$/, '');
  t = t.replace(/^\s*\d{1,3}\s*[.\-_ ]\s*/, '');
  t = t.replace(/\s*\(?((19|20)\d{2})\)?\s*$/, '');
  t = t.replace(/[\s._\-]+$/g, '');
  t = t.replace(/\s{2,}/g, ' ').trim();
  if (/^[\s.\-_]*$/.test(t)) return '';
  return t;
}

function yearOf(text: string): string {
  const m = text.match(/\(((19|20)\d{2})\)/) || text.match(/((19|20)\d{2})/);
  return m ? String(m[1]).replace(/[()]/g, '') : '';
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/**
 * 主入口：把一部片的全部文件分成若干组。
 * @param dav 该片的 dav 目录（video/xxx），用于算相对路径
 * @param kind 条目类型（剧集/动漫/综艺/电影…）
 */

/** 特别版 / OVA / 花絮这类非主线内容：单独成组，不参与「第N部 / 第N季」编号 */
const SPECIAL_RE =
  /(^|[^a-z0-9])(ova|oad|sp\d{0,3}|ncop|nced|nc(?:op|ed)|pv|preview)([^a-z0-9]|$)|特别篇|特别版|特典|花絮|预告|番外/i;

function isSpecialFile(name: string, ep: number): boolean {
  if (ep > 0) return false; // 有集号的一律算主线，避免误切正片
  return SPECIAL_RE.test(String(name || ''));
}

/** 从已分组结果里把特别篇摘出来，追加为 type='special' 的一组 */
const TITLE_SPECIAL_RE = /特别|外传|番外|前传|独立篇|衍生|Q\s*版|Q\s*[（(]/;

function withSpecial(groups: PartGroup[], files: NetFile[]): PartGroup[] {
  // 1) 组名命中「特别/外传/番外/前传」的整组先摘出来（如《速度与激情：特别行动》），
  //    否则它会被算成「第9部」，后面的编号全错位
  const moved: PartGroup[] = [];
  const mains: PartGroup[] = [];
  for (const g of groups) {
    if (g.type === 'part' && TITLE_SPECIAL_RE.test(String(g.label || g.title || ''))) moved.push(g);
    else mains.push(g);
  }
  if (moved.length) {
    groups = mains;
    const extra = moved.flatMap((g) => g.files);
    files = files;
    // 先占位，真正合并到下面的 special 组里
    (groups as any).__moved = extra;
  }
  const byPath = new Map<string, NetFile>();
  for (const f of files) byPath.set(f.p, f);
  const special: string[] = [];
  for (const g of groups) {
    const keep: string[] = [];
    for (const rel of g.files) {
      const nf = byPath.get(rel);
      if (nf && isSpecialFile(nf.n, Number(nf.ep) || 0)) special.push(rel);
      else keep.push(rel);
    }
    if (keep.length !== g.files.length) {
      g.files = keep;
      g.count = keep.length;
      g.sizeGB = round1(keep.reduce((acc, rel) => acc + (byPath.get(rel)?.s || 0), 0));
    }
  }
  const movedFiles: string[] = (groups as any).__moved || [];
  delete (groups as any).__moved;
  if (movedFiles.length) special.push(...movedFiles);
  // 主线部数重新编号（去掉外传后不留空号）
  let seq = 0;
  for (const g of groups) if (g.type === 'part') g.no = ++seq;
  const kept = groups.filter((g) => g.files.length > 0);
  if (special.length > 0 && kept.length > 0) {
    const size = special.reduce((acc, rel) => acc + (byPath.get(rel)?.s || 0), 0);
    kept.push({
      type: 'special',
      no: 0,
      sea: 0,
      label: '特别篇',
      title: '特别篇',
      year: '',
      cover: '',
      count: special.length,
      sizeGB: round1(size),
      files: special,
    });
  }
  return kept;
}

export function groupFiles(davRaw: string, filesRaw: NetFile[], kind: string): PartGroup[] {
  // 同一路径被扫到两次时只保留一条（否则集数、体积都会翻倍）
  const seen = new Set<string>();
  const files = filesRaw
    .filter((f) => (seen.has(f.p) ? false : (seen.add(f.p), true)))
    .map((f) => {
      // 集号缺失时按文件名补（01.mp4 → 1），否则「第几集」全为空
      const ep = Number(f.ep);
      if (Number.isFinite(ep) && ep > 0) return f;
      const guess = epOf(f.n);
      return guess > 0 ? { ...f, ep: guess } : f;
    });
  const dav = davRaw;
  const prefix = dav.replace(/\/+$/, '') + '/';
  const relList = files.map((f) => {
    const inner = f.p.startsWith(prefix) ? f.p.slice(prefix.length) : f.p;
    const seg = inner.split('/');
    // 注意：files 里保留完整路径（video/...），只有 dir 用相对路径判断
    return { f, rel: f.p, dir: seg.length > 1 ? String(seg[0]) : '' };
  });

  const epLike = relList.filter((r) => {
    const n = r.f.n;
    return /^\s*\d{1,3}\s*[.\-_ ]/.test(n) || /S\d{1,2}E\d{1,3}/i.test(n) || /\bEP?\d{1,3}\b/i.test(n);
  }).length;

  let isEpSet = epLike >= 2;
  let multiParts = false;
  if (isEpSet) {
    const rests: string[] = [];
    for (const r of relList) {
      const n = r.f.n;
      if (!/^\s*\d{1,3}\s*[.\-_ ]/.test(n)) continue;
      let rest = n.replace(/^\s*\d{1,3}\s*[.\-_ ]\s*/, '').replace(/\.[A-Za-z0-9]{2,4}$/, '');
      rest = rest.replace(/[\s.\-_]+/g, ' ').trim();
      if (rest) rests.push(rest);
    }
    const uniq = [...new Set(rests)];
    if (uniq.length >= 2) {
      let cp = uniq[0];
      for (const r of uniq) {
        let k = 0;
        const lim = Math.min(cp.length, r.length);
        while (k < lim && cp[k] === r[k]) k++;
        cp = cp.slice(0, k);
        if (cp.length < 2) break;
      }
      const minLen = Math.min(...uniq.map((x) => x.length));
      if (cp.length >= 2 && cp.length < minLen) {
        isEpSet = false;
        multiParts = true;
      }
    }
  }

  const seaMap = new Map<number, NetFile[]>();
  for (const f of files) {
    if (f.sea > 0) {
      const arr = seaMap.get(f.sea) || [];
      arr.push(f);
      seaMap.set(f.sea, arr);
    }
  }
  const seaKeys = [...seaMap.keys()].sort((a, b) => a - b);

  const groups: PartGroup[] = [];

  if (seaKeys.length >= 2) {
    for (const nn of seaKeys) {
      const own = relList.filter((r) => r.f.sea === nn);
      const size = own.reduce((acc, r) => acc + r.f.s, 0);
      const isPart = nn > 50;
      groups.push({
        type: isPart ? 'part' : 'season',
        no: isPart ? nn - 50 : nn,
        sea: nn,
        label: '',
        title: '',
        year: '',
        cover: '',
        count: own.length,
        sizeGB: round1(size),
        files: own.map((r) => r.rel),
      });
    }
    // 有季号时，无季号的文件（如 Q 版/番外整组）不能丢：并入特别篇
    const orphan = relList.filter((r) => !(r.f.sea > 0));
    if (orphan.length) {
      const size = orphan.reduce((acc, r) => acc + r.f.s, 0);
      groups.push({
        type: 'special',
        no: 0,
        sea: 0,
        label: '特别篇',
        title: '特别篇',
        year: '',
        cover: '',
        count: orphan.length,
        sizeGB: round1(size),
        files: orphan.map((r) => r.rel),
      });
    }
    return withSpecial(groups, files);
  }

  const isSeriesKind = /剧集|动漫|综艺/.test(kind);
  const standaloneMovie = kind === '电影' && files.length === 1 && !seaKeys.length;
  if ((files.length >= 2 || standaloneMovie) && !isEpSet && !isSeriesKind) {
    const dirs = [...new Set(relList.map((r) => r.dir).filter(Boolean))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    if (dirs.length >= 2) {
      dirs.forEach((dd, i) => {
        const own = relList.filter((r) => r.dir === dd);
        const size = own.reduce((acc, r) => acc + r.f.s, 0);
        const nm = getPartName(dd) || `第${i + 1}部`;
        groups.push({
          type: 'part',
          no: i + 1,
          sea: 0,
          label: nm,
          title: nm,
          year: yearOf(dd),
          cover: '',
          count: 1,
          sizeGB: round1(size),
          files: own.map((r) => r.rel),
        });
      });
    } else if (multiParts) {
      relList.forEach((r, i) => {
        const nm = getPartName(r.f.n) || `第${i + 1}部`;
        groups.push({
          type: 'part',
          no: i + 1,
          sea: 0,
          label: nm,
          title: nm,
          year: yearOf(r.f.n),
          cover: '',
          count: 1,
          sizeGB: round1(r.f.s),
          files: [r.rel],
          guess: getPartName(r.f.n) === '',
        });
      });
    } else {
      const nm = relList.length ? getPartName(relList[0].f.n) : '';
      const size = files.reduce((acc, f) => acc + f.s, 0);
      groups.push({
        type: 'part',
        no: 1,
        sea: 0,
        label: nm || '第1部',
        title: nm || '第1部',
        year: relList.length ? yearOf(relList[0].f.n) : '',
        cover: '',
        count: relList.length,
        sizeGB: round1(size),
        files: relList.map((r) => r.rel),
        guess: !nm,
      });
    }
    return withSpecial(groups, files);
  }

  const size = files.reduce((acc, f) => acc + f.s, 0);
  groups.push({
    type: 'season',
    no: 0,
    sea: 0,
    label: '',
    title: '',
    year: '',
    cover: '',
    count: files.length,
    sizeGB: round1(size),
    files: relList.map((r) => r.rel),
  });
  return withSpecial(groups, files);
}
