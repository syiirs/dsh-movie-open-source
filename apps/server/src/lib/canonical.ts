/**
 * 片名规范化：一条确定流程，不用巨型正则。
 *
 * 步骤（顺序固定，任何一步都不许插队）：
 *   1 归一化  去 BOM/零宽、全角标点→半角、压空白
 *   2 附加段  按 +/＋ 切开，只取第一段
 *   3 抽年份  19xx/20xx 取出单独保存，名字里不留
 *   4 去前缀  形如 `X 肖申克`、`Q请回答`、`J.机智医生` 的 1-2 位字母码
 *   5 去括号  年份抽走后剩余的括号内容
 *   6 词表    画质/编码/音轨/字幕/来源/语言 一律按词表剥，不做模糊猜
 *   7 季部    第N季、全N季、N-M季、S01、Season N；第1部去尾部 1
 *   8 字典    与 data/all.json 完全同名才采用（不做子串匹配）
 *   9 兜底    剥完为空或只剩 1 个字 → 用原名
 */
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../tools/paths.ts';

/** 画质 / 编码 / 音轨 / 字幕 / 语言 / 来源 —— 只剥这些词，不改动片名本身 */
export const JUNK_WORDS = [
  '4K', '8K', '2160P', '1440P', '1080P', '720P', '576P', '480P', 'UHD', 'HDR10', 'HDR', 'DV', '杜比视界', '杜比全景声',
  'WEB', 'DL', 'REMUXED', 'BLU', 'RAY', 'PROPER', 'REPACK', 'EXTENDED', 'IMAX',
  'REMUX', 'BLURAY', 'BLU-RAY', '蓝光', '蓝光原盘', '原盘', 'WEB-DL', 'WEBDL', 'WEBRIP', 'HDTV', 'HDCAM', 'BD', 'BDMV',
  'H265', 'H.265', 'HEVC', 'H264', 'H.264', 'AVC', 'X265', 'X264', '10BIT', '8BIT',
  'DDP', 'DD+', 'DTS', 'DTS-HD', 'DTS:X', 'TRUEHD', 'ATMOS', 'AAC', 'AC3', 'FLAC', 'LPCM', '5.1', '7.1', '2.0', '1.0',
  '60FPS', '120FPS', '60帧', '120帧', '高码', '高码率', '低码', '内封', '外挂', '硬字幕', '软字幕', '字幕', '中字', '中文',
  '简中', '繁中', '简英', '双语', '多语', '国配', '国语', '粤语', '韩语', '英语', '日语', '英三语', '中英', '内嵌',
  '纯净版', '无水印', '无删减', '未删减', '收藏版', '终极版', '精修', '特效字幕', '官方译制', '官译', '国语配音',
  '合集', '全集', '系列', '打包', '收藏',
  // 单字标记：只在「整词」匹配时才会被剥，正常片名不受影响
  '硬', '软', '国', '粤', '中', '英', '韩', '日',
];

const QUALITY_SET = new Set(JUNK_WORDS.map((w) => w.toUpperCase()));

export interface NameParts {
  /** 洗完的名字 */
  name: string;
  /** 抽出的年份（没有就是 null） */
  year: number | null;
  /** 原始输入 */
  raw: string;
}

const FULLWIDTH: Array<[RegExp, string]> = [
  [/[\u3000\s]+/g, ' '],
  [/[（【［]/g, '('],
  [/[）】］]/g, ')'],
  [/[＋]/g, '+'],
  [/[！]/g, '!'],
];

function normalize(raw: string): string {
  let s = String(raw ?? '');
  s = s.replace(/^\uFEFF/, '').replace(/[\u200B-\u200D\uFEFF]/g, '');
  for (const [re, to] of FULLWIDTH) s = s.replace(re, to);
  return s.trim();
}

/** 主流程：只返回洗好的名字（保留旧 API） */
export function stripName(raw: string): string {
  return parseName(raw).name;
}

export function parseName(raw: string): NameParts {
  const original = String(raw ?? '').trim();
  let s = normalize(raw);

  // 2 附加段：`正片+番外` 只取正片
  s = s.split('+')[0];

  // 3 抽年份（优先括号里的，其次独立的 4 位数）
  //    括号里的年份一定是发布年份；尾部裸 4 位数**只有在剥掉后还能命中片名库**时才当年份，
  //    否则《请回答1988》《请回答1994》这类「片名本身带年份」会被误剥成《请回答》。
  let year: number | null = null;
  const parenYear = s.match(/[([]\s*(19\d{2}|20\d{2})\s*[)\]]/);
  if (parenYear) {
    const n = Number(parenYear[1]);
    if (n >= 1900 && n <= 2099) year = n;
    s = s.replace(parenYear[0], ' ');
  } else {
    const tailYear = s.match(/\b(19\d{2}|20\d{2})\s*$/);
    if (tailYear) {
      const n = Number(tailYear[1]);
      const base = s.replace(tailYear[0], ' ').trim();
      if (n >= 1900 && n <= 2099 && dictHasName(base)) {
        year = n;
        s = base;
      }
    }
  }

  // 4 前缀码：`X 肖申克` / `Q请回答` / `J.机智医生`（字母后面必须是汉字，避免吃掉 `X-Men`）
  s = s.replace(/^\s*[A-Za-z]{1,2}(?=[\s._-]?[\u4e00-\u9fa5])[\s._-]*/u, '');

  // 5 去括号：`(导演剪辑版)` 这类剩余括号整体删
  s = s.replace(/\([^()]*\)/g, ' ');

  // 5.5 粘连词：中文质量词常和片名粘在一起（`内封中字`），按子串剥
  s = s
    .replace(/\d+\s*-\s*\d+\s*[季部]/g, ' ')
    .replace(/[全第]?\s*\d+\s*[季部]/g, ' ')
    .replace(/[全第]?\s*[一二三四五六七八九十]{1,3}\s*[季部]/g, ' ')
    .replace(/(内封|外挂|硬字幕|软字幕|中字|简中|繁中|简英|中英|双语|国配|国语|粤语|韩语|英语|日语|字幕|未删减|无删减|无水印|纯净版|收藏版|精修|特效字幕|官译|杜比视界|杜比全景声|蓝光原盘|蓝光|原盘|高清)/g, ' ')
    .replace(/[《》「」『』]/g, ' ')
    .replace(/\b(REMUX|BLURAY|WEB[- ]?DL|WEBDL|HDR10?|DOLBY|ATMOS|HEVC|AVC)\b/gi, ' ');

  // 6 词表：按分隔符切词，命中的整词丢掉
  s = s
    .split(/[\s._\-|/]+/)
    .filter((tok) => {
      const t = tok.trim();
      if (!t) return false;
      const up = t.toUpperCase();
      if (QUALITY_SET.has(up)) return false;
      if (/^全?\d+集(全)?$/.test(t) || /^\d+\/\d+集$/.test(t)) return false;
      // `2160p`、`x265-10bit` 这种带后缀的也按词表前缀判
      for (const w of JUNK_WORDS) {
        const W = w.toUpperCase();
        if (up === W || up.startsWith(W + '-') || up.startsWith(W + '.')) return false;
      }
      return true;
    })
    .join(' ')
    .trim();

  // 7 季部标记
  s = s
    .replace(/第\s*\d+\s*[季部]/g, ' ')
    .replace(/全\s*\d+\s*[季部]/g, ' ')
    .replace(/\b\d+\s*-\s*\d+\s*[季部]/g, ' ')
    .replace(/\bS\d{1,2}(E\d{1,3})?\b/gi, ' ')
    .replace(/\bSeason\s*\d+/gi, ' ')
    .replace(/\b\d+\s*部\b/g, ' ');

  s = s.replace(/\(\s*\)/g, ' ').replace(/[\s._\-|/]+/g, ' ').replace(/[&+]+\s*$/g, '').trim();
  // 第 1 部常带结尾的 1：`疾速追杀1` → `疾速追杀`
  s = s.replace(/([\u4e00-\u9fa5])1$/u, '$1').trim();

  // 8.5 去其他语言别名：以中文开头的名字，遇到第一段非中文（假名/韩文/西里尔/拉丁）就截断。
  //     例外：整名本来就是外语（不以中文开头）时不动。
  {
    const m =
      s.match(/^([\u4e00-\u9fa5][\u4e00-\u9fa5·：:！!？?、，,～.\-]*?)\s*(?=[\u3040-\u30ff\uac00-\ud7af\u0400-\u04ff])/u) ||
      s.match(/^([\u4e00-\u9fa5][\u4e00-\u9fa5·：:！!？?、，,～.\-]+?)\s+(?=[A-Za-z]{3,})/u);
    if (m) {
      const zh = m[1].replace(/[^\u4e00-\u9fa5]/g, '');
      if (zh.length >= 2) s = m[1].trim();
    }
  }

  // 9 兜底
  if (!s || s.replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '').length < 2) s = normalize(original);

  return { name: s, year, raw: original };
}

let dict: Set<string> | null = null;
function dictionary(): Set<string> {
  if (dict) return dict;
  dict = new Set<string>();
  try {
    const all = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'all.json'), 'utf8'));
    const arr: any[] = Array.isArray(all) ? all : Array.isArray(all?.items) ? all.items : [];
    for (const it of arr) {
      const t = String(it?.title || it?.name || '').trim();
      if (t) dict.add(t);
    }
  } catch {
    /* 没有字典就退化为纯清洗 */
  }
  return dict;
}

const dictNorm = (s: string) => s.replace(/[\s._\-·:!?,()\[\]]+/g, '').toLowerCase();

/** 归一后是否命中片名库（用于「剥年份会不会把片名剥坏」的判断） */
function dictHasName(name: string): boolean {
  const target = dictNorm(name);
  if (!target) return false;
  for (const t of dictionary()) if (dictNorm(t) === target) return true;
  return false;
}

export function resetCanonicalDict(): void {
  dict = null;
}

/**
 * 用字典校准：只有**完全同名**才换（子串匹配会「阿凡达3 → 阿凡达」）。
 * 比较前两侧都先同名归一（去标点、小写、压空白）。
 */
export function canonicalTitle(raw: string): string {
  const { name } = parseName(raw);
  const norm = (s: string) => s.replace(/[\s._\-·:!?,()\[\]]+/g, '').toLowerCase();
  const target = norm(name);
  if (!target) return name;
  for (const t of dictionary()) {
    if (norm(t) === target) return t;
  }
  return name;
}

/** 整包目录名 → 规范标题（合集取第 1 部名） */
export function canonicalForItem(raw: string): string {
  return canonicalTitle(raw);
}
