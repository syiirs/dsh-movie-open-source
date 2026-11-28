/**
 * 站点候选打分（从 transfer-cli 抽出来，便于单测与回归）。
 *
 * 历史坑（2026-11-07 修）：`titleHit` 拿「旧网盘目录全名」当片名做整串包含，
 * 而 dav 形如 `video/Y-与神同行系列`——`video/`、`Y-`、`系列` 全在 core 里，
 * 于是 `flat.includes(core)` 对全库恒假，+8 从未生效；同时「4K+HDR+中字−3(合集)=7」
 * 反而压过真正的 1080P 源（1 分）。现在的规则：
 *   1) 片名核优先用站点标题（hitKey），没有才退回旧目录名；core 抹掉目录前缀/序号前缀/系列词；
 *   2) 排序先按「是否点名命中」分组（命中 → 未命中非合集 → 未命中且合集/系列/打包），组内再按分；
 *   3) epsFrom 不只认「集」，也认「全N部 / N部 / N季 / S01 / Season 1」。
 */

export interface SiteCandidateLike {
  href: string;
  text: string;
}

export interface ScorePart {
  /** 加分项名称（probe 会原样打印，便于人工核对） */
  label: string;
  pts: number;
}

export interface ScoreDetail {
  /** 候选标题是否真的点名了这部片 */
  hit: boolean;
  /** 用来比对的片名核（已清洗） */
  core: string;
  /** epsFrom 结果（0 = 没解析出集/部/季数） */
  eps: number;
  /** 画质档：4K / 1080P / 未知 */
  quality: string;
  /** 各项加分明细，顺序即计算顺序 */
  parts: ScorePart[];
  /** 本地网盘这个条目有几组（part/season），单部 = 1 */
  lapParts: number;
  /** 排序组：0 命中，1 未命中且非合集，2 未命中且合集/系列/打包（排末尾） */
  group: number;
}

export interface Scored extends SiteCandidateLike {
  s: number;
  d: ScoreDetail;
}

const COLLECTION_RE = /合集|全集|系列|打包/i;

function resourceText(text: string): string {
  return text.replace(/【[^】]*】/g, (block) =>
    /^【\s*▶.*▶\uFE0F?\s*】$|4K\s*精品影视/i.test(block) ? ' ' : block,
  ).replace(/4K\s*精品影视/gi, ' ');
}

export function qualityOf(t: string): string {
  const specs = resourceText(t);
  return /\b(?:4K|2160P|UHD)\b/i.test(specs) ? '4K' : /\b1080P\b/i.test(specs) ? '1080P' : '未知';
}

/**
 * 从标题里抠「集数/部数/季数」：
 *   「全12集」「12集」「第2季」「1-2季」「全2部」「2部」「S01」「Season 3」
 * 取到范围内的最大数字（区间 `1-2季` 取 2），0 < n < 500 之外返回 0。
 */
export function epsFrom(t: string): number {
  const s = String(t || '');
  const num = (x: string | undefined): number => {
    const v = Number(x || 0);
    return v > 0 && v < 500 ? v : 0;
  };
  // 区间优先：「1-2季」「1~12集」
  const range = /(\d{1,3})\s*[-~～至到]\s*(\d{1,3})\s*[集部季]/.exec(s);
  if (range) {
    const hi = num(range[2]);
    if (hi) return hi;
  }
  const m =
    /全\s*(\d{1,3})\s*[集部季]/.exec(s) ||
    /(?:第|共)\s*(\d{1,3})\s*[集部季]/.exec(s) ||
    /(\d{1,3})\s*[集部季]/.exec(s) ||
    /S(\d{1,2})(?!\d)/i.exec(s) ||
    /season\s*(\d{1,2})/i.exec(s);
  return num(m?.[1]);
}

/**
 * 片名核心：去目录前缀/序号前缀/扩展名/年份/季部/方括号/画质与字幕与系列词/标点。
 * 用于判断候选是否真的点名了这部片。
 */
export function coreTitle(s: string): string {
  return String(s || '')
    .replace(/\\/g, '/')
    .split('/')
    .pop()!
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[（(](19|20)\d{2}[)）]/g, '')
    .replace(/[\s._-]+(19|20)\d{2}$/, '')
    .replace(/(第\s*[0-9一二三四五六七八九十]+\s*[季部])|(season\s*\d+)|(S\d{1,2}\b)/gi, '')
    .replace(/[\[【][^\]】]{0,24}[\]】]/g, ' ')
    .replace(
      /(4K|2160P?|1080P|720P|UHD|HDR|DV|杜比视界|60帧|120帧|60fps|国粤|双语|中\[?字\]?|内封|外挂|字幕|合集|全集|全\s*\d+\s*[集部季]|\d+\s*[集部季]|系列|REMUX|蓝光原盘|原盘|精修|简体|繁体|特效|收藏版|终极版|顶级|纯净版|无水印|未删减|高清|体积更小|年糕分享)/gi,
      ' ',
    )
    .replace(/^[A-Za-z]{1,2}[-_]/, '')
    .replace(/[\s·・_.\-—+|/:：]+/g, '');
}

/** 候选是否标了「全N部 / 全N季 / 第N季」——本地多部/多季时只认这种整包源 */
const FULL_SET_RE = /全\s*\d+\s*[部季]|第\s*\d+\s*季/i;

/**
 * 单候选打分；hitKey 传站点标题（无则退回 oldName）；
 * localParts = 本地条目有几组（net.json 的 groups.length），>1 时启用「多部选源」规则。
 */
export function scoreLink(l: SiteCandidateLike, oldName: string, oldEps = 0, hitKey = '', localParts = 1): Scored {
  const text = String(l.text || '');
  const specs = resourceText(text);
  const br = (specs.match(/【[^】]*】/g) || []).join(' ');
  const head = specs.slice(0, 60);
  const t = head + ' ' + br;
  const old4k = /4K|2160|UHD/i.test(oldName);
  const quality = qualityOf(specs);
  const is4k = quality === '4K';
  const lapParts = Number(localParts) > 0 ? Math.floor(Number(localParts)) : 1;
  const parts: ScorePart[] = [];
  const add = (label: string, pts: number): void => {
    if (pts) parts.push({ label, pts });
  };

  let s = 0;
  if (is4k) {
    s += 6;
    add('4K', 6);
  }
  if (/HDR|杜比视界|DV/i.test(t)) {
    s += 3;
    add('HDR/DV', 3);
  }
  if (/60帧|60fps|120帧/i.test(t)) {
    s += 2;
    add('高帧率', 2);
  }
  if (/双语|国粤|国英|多音轨/i.test(t)) {
    s += 1;
    add('多音轨', 1);
  }
  if (/已完结|完结|全\s*\d+\s*[集部季]|共\s*\d+\s*[集部季]/.test(t)) {
    s += 2;
    add('完结/全N部', 2);
  }
  if (/中字|字幕/i.test(t)) {
    s += 1;
    add('中字', 1);
  }
  if (!old4k && quality === '1080P') {
    s += 1;
    add('1080P', 1);
  }
  if (old4k && quality === '1080P') {
    s -= 2;
    add('旧源4K降1080P', -2);
  }

  const core = coreTitle(hitKey || oldName);
  const flat = text.replace(/[\s·・_.\-—+|/]+/g, '');
  const hit = core.length >= 2 && flat.includes(core);
  if (hit) {
    s += 8;
    add('片名命中', 8);
  } else if (COLLECTION_RE.test(t)) {
    s -= 3;
    add('未命中且是合集', -3);
  }

  const candEps = epsFrom(text);
  if (oldEps > 0 && candEps > 0 && Math.abs(candEps - oldEps) <= 1) {
    s += 3;
    add('集数接近旧目录', 3);
  }

  // 排序组：命中最优先；未命中且是「合集/系列/打包」直接沉底
  let group = hit ? 0 : COLLECTION_RE.test(t) ? 2 : 1;

  // 多部选源（本地 groups.length > 1）：只认整包源，单部/单季的候选一律沉底并按集数扣分，
  // 否则「单部 4K」会压过「全2部」，转存后删旧目录会丢片。
  if (lapParts > 1) {
    if (!FULL_SET_RE.test(t)) {
      group = 2;
      parts.push({ label: '本地多部但候选非全N部', pts: 0 });
    }
    if (candEps < lapParts) {
      s -= 8;
      add('集数少于本地组数', -8);
    }
  }

  return { ...l, s, d: { hit, core, eps: candEps, quality, parts, lapParts, group } };
}

/**
 * 分组排序：先按组（0 命中 → 1 未命中非合集 → 2 沉底），
 * 组内命中优先，再按分数降序（同分保持原顺序，sort 稳定）。
 */
export function rankLinks(
  links: SiteCandidateLike[],
  oldName: string,
  oldEps = 0,
  hitKey = '',
  localParts = 1,
): Scored[] {
  return links
    .map((l) => scoreLink(l, oldName, oldEps, hitKey, localParts))
    .sort(
      (a, b) =>
        a.d.group - b.d.group || Number(b.d.hit) - Number(a.d.hit) || b.s - a.s,
    );
}
