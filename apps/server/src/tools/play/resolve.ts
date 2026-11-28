/**
 * B1 播放解析：给定 dav / 季 / 集，算出 mpv 完整参数数组（供 mpvplay.ps1 调用）
 *
 * 用法：
 *   PLAY_REQ='{"dav":"video/xxx","mode":"season","season":1,"ep":2,"start":3,"t":120,"file":"01.mkv","interp":0}' \
 *     node --experimental-strip-types apps/server/src/tools/play/resolve.ts
 * 输出单行 JSON：
 *   { ok, url, urls[], args[], title, kind, mode, subs[], intro, pinTitle, rife, watch:{dav,ep,season,file}, level }
 * 失败：{ ok:false, err, code? }（code 与旧 ps1 的 exit code 对齐：3 无文件 / 4 集号越界 / 5 OpenList 不可用）
 *
 * 说明：这里是 mpvplay.ps1 旧 play 分支的 1:1 移植（标题优先级、整目录季集解析、
 * 多部合集下钻、播放记忆、外挂/本地字幕、片头标记、补帧判定、ep 元数据），
 * 目的就是让 ps1 只负责起进程，参数由这一个地方产出。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { listDav, davUrl } from '../dav.ts';
import { davAuthHeader } from '../mount.ts';
import type { DavEntry } from '../dav.ts';
import { cleanTitle } from './clean.ts';
import { epOf } from '../group.ts';
import { DATA_DIR, INDEX_FILE } from '../paths.ts';
import { groupInScope, type PlayScope } from '../../../../../packages/shared/src/protocol.ts';

const OPENLIST = process.env.DSH_OPENLIST || 'D:/Others/AI-Skills/openlist';
const SKILL = process.env.BAIDU_SKILL_DIR || DATA_DIR;
/** overrides 的唯一事实来源在 data/（技能目录那份只是镜像，见 db/store.ts）；统一走 paths.ts。 */
const DATA = DATA_DIR;
const WEB = process.env.BAIDU_WEB_DIR || path.join(DATA_DIR, 'posters');
const MPV_DIR = process.env.MPV_CONFIG_DIR || 'D:/Others/AI-Skills/mpv/portable_config';
const TMP = os.tmpdir();
const VIDEO_EXT = /\.(mkv|mp4|m4v|avi|mov|wmv|flv|ts|m2ts|webm|rmvb|mpg|mpeg|iso)$/i;
const SUB_EXT = /\.(srt|ass|ssa|vtt|sup|sub|idx)$/i;

export type PlayReq = {
  dav: string;
  start?: number | string;
  ep?: number | string;
  season?: number | string;
  t?: number | string;
  file?: string;
  resume?: boolean;
  scope?: PlayScope;
  mode?: string;
  interp?: number | string;
};

type Cmd = { path: string; name: string; size: number; ep: number; sea: number };

const num = (v: unknown, def = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : def;
};
const base = (p: string): string => p.split(/[\\/]/).pop() || p;
const noExt = (p: string): string => base(p).replace(/\.[^.]+$/, '');
const readJson = <T>(f: string, def: T): T => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8')) as T;
  } catch {
    return def;
  }
};

// ---------------- 索引 / 标题 ----------------

type IdxItem = { Title?: string; DavPath?: string; NetdiskName?: string; Kind?: string };

function indexEntries(): IdxItem[] {
  const raw = readJson<unknown>(process.env.DSH_INDEX ? INDEX_FILE : path.join(SKILL, 'index.json'), []);
  if (Array.isArray(raw)) return raw as IdxItem[];
  const o = raw as { items?: IdxItem[] };
  return o?.items || [];
}

/**
 * 读 data/overrides.json（唯一事实来源）。
 * 技能目录里那份是镜像，只在 data 缺失时兜底，避免起播因为数据文件搬家而丢标题。
 */
function overrides(): Record<string, unknown> {
  const fromData = readJson<Record<string, unknown> | null>(path.join(DATA, 'overrides.json'), null);
  if (fromData && typeof fromData === 'object') return fromData;
  return readJson<Record<string, unknown>>(path.join(SKILL, 'overrides.json'), {});
}

/** Get-CleanTitle：按索引里的 DavPath 前缀取 Title，再清洗 */
function cleanTitleFromDav(rel: string): string {
  const rel2 = rel.replace(/\\/g, '/');
  const file = base(rel2);
  let hit: IdxItem | undefined;
  for (const it of indexEntries()) {
    const dp = String(it.DavPath || '').replace(/\/+$/, '');
    if (!dp) continue;
    if (rel2 === dp || rel2.startsWith(`${dp}/`)) {
      if (!hit || dp.length > String(hit.DavPath).length) hit = it;
    }
  }
  const rawBase = hit && hit.Title ? String(hit.Title) : noExt(file);
  let clean = cleanTitle(rawBase) || rawBase;
  const m = file.match(/s(\d{1,2})[ ._-]?e(\d{1,3})/i);
  if (m) clean += ` S${m[1].padStart(2, '0')}E${m[2].padStart(2, '0')}`;
  return clean;
}

/** 标题优先级：overrides.title > index.json（同 DavPath）> 目录名清洗 */
function titleOf(dav: string): string {
  const ov = overrides();
  const v = ov[dav];
  if (typeof v === 'string' && v) return v;
  if (v && typeof v === 'object' && typeof (v as { title?: unknown }).title === 'string') {
    const t = String((v as { title?: string }).title);
    if (t) return t;
  }
  const hit = indexEntries().find((it) => String(it.DavPath || '') === dav);
  if (hit && hit.Title) {
    const c = cleanTitle(String(hit.Title));
    if (c) return c;
  }
  return cleanTitle(dav.replace(/^video\//, ''));
}

// ---------------- DAV 目录解析 ----------------

async function listVideos(rel: string, includeSubdirs = false): Promise<Cmd[]> {
  const es = await listDav(rel);
  const out = es.filter((e) => !e.dir && VIDEO_EXT.test(e.name))
    .map((e) => ({ path: e.path, name: e.name, size: e.size, ep: -1, sea: 0 }));
  if (out.length && !includeSubdirs) return out;
  for (const d of es.filter((e) => e.dir)) out.push(...(await listVideos(d.path, includeSubdirs)));
  return out;
}

const CN_SEA: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

/** Get-SeasonFiles：递归取视频，文件名/路径里解析集号季号，按 sea/ep/name 排序 */
async function seasonFiles(rel: string, includeSubdirs = false): Promise<Cmd[]> {
  const files = await listVideos(rel, includeSubdirs);
  for (const f of files) {
    const n = f.name;
    f.ep = epOf(n);
    let m: RegExpMatchArray | null;
    if ((m = n.match(/s(\d{1,2})[ ._-]?e(\d{1,3})/i))) {
      f.sea = Number(m[1]);
    }
    if (f.sea === 0) {
      const dpath = f.path || rel;
      if ((m = dpath.match(/第\s*([0-9一二三四五六七八九十]+)\s*季/i))) {
        const g = m[1];
        f.sea = /^\d+$/.test(g) ? Number(g) : CN_SEA[g] || 0;
      } else if ((m = dpath.match(/\bS(?:eason)?[ ._-]?(\d{1,2})\b/i))) {
        f.sea = Number(m[1]);
      }
    }
  }
  return files.sort((a, b) => {
    const sa = a.sea > 0 ? a.sea : 99;
    const sb = b.sea > 0 ? b.sea : 99;
    if (sa !== sb) return sa - sb;
    const ea = a.ep >= 0 ? a.ep : 9999;
    const eb = b.ep >= 0 ? b.ep : 9999;
    if (ea !== eb) return ea - eb;
    return a.name.localeCompare(b.name, 'zh-CN');
  });
}

function historyPath(file: string, dav: string): string {
  const roots = [dav, dav.replace(/^[^/]+\/(?=video\/)/, '')];
  let p = file.replace(/\\/g, '/').replace(/^\/+/, '');
  for (;;) {
    const root = roots.find((r) => p.startsWith(r + '/'));
    if (root) {
      p = p.slice(root.length + 1);
    } else if (/^https?:\/\//i.test(p)) {
      // 旧版进度写入器在非百度挂载下可能把 WebDAV URL 拼进 file。
      try {
        const urlPath = new URL(p).pathname;
        if (!urlPath.startsWith('/dav/')) return '';
        p = decodeURIComponent(urlPath.slice(5));
      } catch {
        return '';
      }
    } else {
      return p;
    }
  }
}

function scopedPaths(dav: string, scope: PlayScope): Set<string> {
  interface NetEntry {
    dav: string;
    groups?: { type: string; files?: (string | { path?: string; p?: string })[] }[];
  }
  const items = readJson<NetEntry[]>(path.join(DATA, 'net.json'), []);
  const groups = (Array.isArray(items) ? items.find((item) => item.dav === dav)?.groups : undefined) || [];
  return new Set(groups
    .filter((g) => groupInScope(g.type, scope))
    .flatMap((g) => (g.files || []).map((f) => historyPath(typeof f === 'string' ? f : f.path || f.p || '', dav)))
    .filter(Boolean));
}

/** Get-CjkName：从文件名里抠第一段 2 个以上连续汉字 */
function cjkName(name: string): string {
  let b = noExt(name);
  b = b.replace(/(2160p|1080p|720p|4k|hdr|remux|web-?dl|bluray|blu-ray|x26[45]|h26[45]|hevc|aac|dts|truehd|atmos|10bit|8bit|60fps|120fps|hq)/gi, ' ');
  b = b.replace(/[\[\]【】（）(){}<>]/g, ' ');
  b = b.replace(/[@_~·．。#&+]/g, ' ');
  b = b.replace(/\d+/g, ' ');
  const m = b.match(/[\u4e00-\u9fff]{2,}/);
  return m ? m[0] : '';
}

/** Get-DirKind：电影（一部一个文件夹）/ 剧集 */
function dirKind(rel: string, files: Cmd[]): 'movies' | 'series' {
  const ov = overrides();
  const v = ov[rel];
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const k = (v as { kind?: string }).kind;
    if (k === 'movies' || k === 'series') return k;
  }
  for (const it of indexEntries()) {
    if (!it.DavPath || !it.Kind || it.DavPath !== rel) continue;
    if (/剧集|动漫|动画|综艺/.test(it.Kind)) return 'series';
    if (/电影/.test(it.Kind)) return 'movies';
  }
  const tags = readJson<Record<string, { e?: unknown; t?: unknown }[]>>(path.join(WEB, 'filetags.json'), {});
  const tl = tags[rel];
  if (Array.isArray(tl)) {
    if (tl.some((x) => x && x.e)) return 'series';
    const ts = [...new Set(tl.map((x) => String(x?.t || '')).filter(Boolean))];
    if (tl.length >= 2 && ts.length >= 2) return 'movies';
  }
  // 子目录结构：第N季/Season N = 剧集；一部一个文件夹 = 电影
  const subs = [
    ...new Set(
      files
        .map((f) => {
          const fp = f.path;
          if (!fp || !fp.startsWith(rel)) return '';
          const segs = fp.slice(rel.length).replace(/^\/+/, '').split('/');
          return segs.length >= 2 ? segs[0] : '';
        })
        .filter(Boolean),
    ),
  ];
  if (subs.length >= 2) {
    if (subs.some((s) => /第\s*[0-9一二三四五六七八九十]+\s*季/.test(s) || /\b(season|s)\s*[0-9]{1,2}/i.test(s))) return 'series';
    if (/全\s*[0-9一二三四五六七八九十]+\s*部/.test(rel) || /第\s*[0-9一二三四五六七八九十]+\s*部/.test(rel)) return 'movies';
    if (subs.some((s) => /^[0-9]{1,2}\s*-\s*[0-9]{1,2}\s*部/.test(s))) return 'movies';
    const titles = [...new Set(subs.map((s) => cleanTitle(s)).filter(Boolean))];
    if (titles.length >= 2) return 'movies';
  }
  if (files.length >= 2) {
    const names = [...new Set(files.slice(0, 12).map((f) => cjkName(f.name)).filter(Boolean))];
    if (names.length >= 2) return 'movies';
  }
  const epStrong = files.filter(
    (f) => /s\d{1,2}[ ._-]?e\d{1,3}/i.test(f.name) || /第\s*\d{1,3}\s*[集话話]/.test(f.name) || /(^|[^a-z])ep?\.?\s?\d{1,3}([^0-9]|$)/i.test(f.name),
  ).length;
  if (epStrong >= 2) return 'series';
  const epNum = files.filter((f) => /^\d{1,3}[ ._-]/.test(f.name)).length;
  if (files.length >= 2 && epNum >= 2) return 'series';
  return 'movies';
}

// ---------------- 字幕 ----------------

function subScore(subName: string, videoName: string): number {
  let s = 0;
  const sb = noExt(subName);
  const vb = noExt(videoName);
  if (sb === vb) s += 100;
  else if (sb.startsWith(vb)) s += 60;
  else if (vb.startsWith(sb)) s += 40;
  else if (sb.length > 1 && vb.includes(sb.slice(0, Math.min(6, sb.length)))) s += 20;
  if (/(chs|sc|zh-?cn|简|简体)/i.test(subName)) s += 12;
  else if (/(cht|tc|zh-?tw|繁|繁體)/i.test(subName)) s += 9;
  if (/(english|英文字幕|\beng\b)/i.test(subName)) s += 3;
  if (/(commentary|解说|预告|花絮|sample)/i.test(subName)) s -= 5;
  return s;
}

/** A4：字幕缓存最多留 14 天，每次起播顺手清一次（进程内只扫一遍） */
const SUBS_TTL_MS = 14 * 24 * 3600 * 1000;
let subsPruned = false;
function pruneSubsDir(dir: string): void {
  if (subsPruned) return;
  subsPruned = true;
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  const now = Date.now();
  for (const n of names) {
    const p = path.join(dir, n);
    try {
      const st = fs.statSync(p);
      if (st.isFile() && now - st.mtimeMs > SUBS_TTL_MS) fs.unlinkSync(p);
    } catch {
      /* 正在用的文件跳过 */
    }
  }
}

/** Save-SubFile：下载到 %TEMP%\mpvsubs\<sha1前16>.<ext>，命中缓存直接复用 */
async function saveSubFile(rel: string): Promise<string | null> {
  const dir = path.join(TMP, 'mpvsubs');
  fs.mkdirSync(dir, { recursive: true });
  pruneSubsDir(dir);
  const ext = path.extname(rel);
  // 旧 ps1 用 Get-FileHash 的 ToString()，是大写十六进制；保持同名才能复用已有的字幕缓存
  const key = crypto.createHash('sha1').update(rel, 'utf8').digest('hex').slice(0, 16).toUpperCase();
  const dest = path.join(dir, key + ext);
  try {
    if (fs.statSync(dest).size > 0) return dest;
  } catch {
    /* 未缓存 */
  }
  try {
    const res = await fetch(davUrl(rel), {
      headers: { Authorization: davAuthHeader() },
      signal: AbortSignal.timeout(120000),
    });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length) return null;
    fs.writeFileSync(dest, buf);
    return dest;
  } catch {
    return null;
  }
}

/** Get-LocalSubs：openlist\subs\ 下按片名（可带集号）匹配，最多 3 条 */
function localSubs(title: string, ep: number): string[] {
  const dir = path.join(OPENLIST, 'subs');
  let all: string[];
  try {
    all = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isFile() && /\.(srt|ass|ssa|vtt|sup)$/i.test(d.name))
      .map((d) => path.join(dir, d.name));
  } catch {
    return [];
  }
  if (!all.length) return [];
  const key = title.replace(/[\\/:*?"<>|]/g, ' ').trim();
  const picked: string[] = [];
  for (const f of all) {
    const bn = noExt(f);
    let hit = false;
    if (key && (bn.startsWith(key) || bn.includes(key))) hit = true;
    if (!hit) {
      const kb = key.replace(/\s+/g, '');
      const fb = bn.replace(/\s+/g, '');
      if (kb.length >= 2 && fb.includes(kb)) hit = true;
    }
    if (!hit) continue;
    if (ep > 0) {
      const nm = String(ep);
      const hasEp = new RegExp(`s\\d{1,2}[ ._-]?e0*${nm}\\b`, 'i').test(bn) ||
        new RegExp(`第\\s*0*${nm}\\s*[集话話]`).test(bn) ||
        new RegExp(`\\bE0*${nm}\\b`, 'i').test(bn) ||
        new RegExp(`(^|[^0-9])${nm}([^0-9]|$)`).test(bn);
      if (!hasEp) {
        const anyEp = /s\d{1,2}[ ._-]?e\d{1,3}/i.test(bn) || /第\s*\d{1,3}\s*[集话話]/.test(bn) || /\bE\d{1,3}\b/i.test(bn);
        if (anyEp) continue;
      }
    }
    picked.push(f);
    if (picked.length >= 3) break;
  }
  return picked;
}

// ---------------- 元数据文件 ----------------

function writeEpMeta(meta: Record<string, unknown>): void {
  try {
    fs.writeFileSync(path.join(TMP, 'mpvplay-ep.json'), JSON.stringify(meta), 'utf8');
  } catch {
    /* 忽略 */
  }
}

/** 片头标记：读 data/intro.json，往 skip-intro.json 里写当前播放 URL 的标记（保留其它条目） */
function markIntro(dav: string, urls: string[]): number {
  const introMap = readJson<Record<string, { intro?: number; start?: number }>>(path.join(DATA, 'intro.json'), {});
  const hit = introMap[dav];
  if (!hit || !urls.length) return 0;
  const itStart = Number(hit.start) || 0;
  const itEnd = Number(hit.intro) || 0;
  if (!(itEnd > itStart && itEnd > 3)) return 0;
  const markFile = path.join(MPV_DIR, 'script-opts/skip-intro.json');
  let doc = readJson<{ marks?: Record<string, { start: number; end: number }>; auto_skip_start?: boolean; auto_skip_end?: boolean }>(markFile, null as never);
  if (!doc || !doc.marks) doc = { marks: {}, auto_skip_start: true, auto_skip_end: false };
  doc.marks = doc.marks || {};
  doc.marks[urls[0]] = { start: itEnd, end: 0 };
  doc.auto_skip_start = true;
  doc.auto_skip_end = false;
  try {
    fs.mkdirSync(path.dirname(markFile), { recursive: true });
    fs.writeFileSync(markFile, JSON.stringify(doc), 'utf8');
  } catch {
    /* 无 mpv 配置目录时忽略 */
  }
  return itEnd;
}

// ---------------- 主流程 ----------------

export async function resolvePlay(req: PlayReq): Promise<Record<string, unknown>> {
  const dav = String(req.dav || '').replace(/\/+$/, '');
  if (!dav) return { ok: false, err: 'missing dav' };
  const interp = num(req.interp) === 1;
  const epArg = num(req.ep);
  let seasonArg = num(req.season);
  let startArg = num(req.start);
  const tArg = num(req.t);
  const fileArg = String(req.file || '');
  const resume = req.resume === true;
  const scope = req.scope;
  const mode = resume ? 'season' : req.mode === 'epi' || req.mode === 'season' ? req.mode : '';
  const episodePlaylist = !resume && mode === 'season' && !!fileArg && epArg > 0 && scope !== 'movie';

  let title = titleOf(dav);
  let targets: string[] = [];
  let epsList: number[] = [];
  let kind: 'movies' | 'series' | '' = '';
  let modeOut = 'file';
  let movTitles: string[] = [];
  let seaN = 0;
  let selectedFile: Cmd | undefined;

  const isFile = VIDEO_EXT.test(dav);
  if (isFile) {
    targets = [dav];
    modeOut = 'file';
  } else {
    let files = await seasonFiles(dav, mode === 'season' || !!fileArg || !!scope);
    if (!files.length) return { ok: false, err: 'no files in dir', code: 3, dav };
    if (scope) {
      const allowed = scopedPaths(dav, scope);
      files = files.filter((f) => allowed.has(historyPath(f.path, dav)));
      if (!files.length) return { ok: false, err: '未找到此卡片对应的视频文件', code: 4, dav };
    }
    const allFiles = files.slice();
    kind = episodePlaylist || scope === 'tv' ? 'series' : scope === 'movie' ? 'movies' : dirKind(dav, allFiles);
    if (resume || episodePlaylist) {
      const want = fileArg ? historyPath(fileArg, dav) : '';
      let matches = fileArg
        ? allFiles.filter((f) => want && historyPath(f.path, dav) === want)
        : allFiles.filter((f) => (seasonArg <= 0 || f.sea === seasonArg) && (epArg > 0 ? f.ep === epArg : allFiles.length === 1));
      if (episodePlaylist && want && !want.includes('/') && !matches.length) {
        matches = allFiles.filter((f) => f.name === want);
      }
      if (matches.length !== 1) {
        return { ok: false, err: resume ? '无法定位历史文件，请在详情页选择要播放的文件' : '播放文件不存在或文件名有歧义', code: 4, dav };
      }
      selectedFile = matches[0];
      seasonArg = selectedFile.sea;
      files = kind === 'series' && (episodePlaylist || selectedFile.ep > 0 || seasonArg > 0)
        ? allFiles.filter((f) => f.sea === seasonArg)
        : [selectedFile];
      startArg = files.indexOf(selectedFile) + 1;
    } else if (fileArg) {
      const want = historyPath(fileArg, dav);
      const matches = allFiles.filter((f) => historyPath(f.path, dav) === want);
      const hits = matches.length || want.includes('/') ? matches : allFiles.filter((f) => f.name === want);
      if (hits.length !== 1) return { ok: false, err: '播放文件不存在或文件名有歧义', code: 4, dav };
      files = hits;
    }
    if (seasonArg) {
      const sn = seasonArg;
      const picked = allFiles.filter((f) => f.sea === sn);
      if (!resume && !fileArg) {
        if (picked.length) files = picked;
        else if (sn !== 1 || allFiles.some(f => f.sea > 0)) return { ok: false, err: '没有找到所选季的文件', code: 4, dav };
      }
      const seas = [...new Set(allFiles.map((f) => f.sea).filter((x) => x > 0))];
      if (seas.length > 1) {
        const cnS: Record<number, string> = { 1: '一', 2: '二', 3: '三', 4: '四', 5: '五', 6: '六', 7: '七', 8: '八', 9: '九', 10: '十' };
        if (sn > 50) title += ` 第${sn - 50}部`;
        else if (cnS[sn]) title += ` 第${cnS[sn]}季`;
      }
    }
    if ((fileArg || resume) && kind === 'movies' && files.length === 1) {
      const fpT = files[0].path;
      const relT = fpT.startsWith(dav) ? fpT.slice(dav.length).replace(/^\/+/, '') : fpT;
      const segT = relT.split('/');
      let labT = segT.length >= 2 ? cleanTitle(segT[0]) : '';
      if (!labT) labT = cleanTitle(noExt(files[0].name));
      if (labT) title = labT;
    }
    if (kind === 'movies') {
      movTitles = files.map((f) => {
        const relp = f.path.startsWith(dav) ? f.path.slice(dav.length).replace(/^\/+/, '') : f.path;
        const segs = relp.split('/');
        let label = segs.length >= 2 ? cleanTitle(segs[0]) : '';
        if (!label) label = cleanTitle(noExt(f.name));
        if (!label) label = noExt(f.name);
        return label;
      });
    }
    if (mode === 'epi') {
      let k = epArg || 1;
      if (k < 1) k = 1;
      if (k > files.length) return { ok: false, err: `epi out of range (${k}/${files.length})`, code: 4, dav };
      targets = [files[k - 1].path];
      title = `${title} 第${k}集`;
      modeOut = 'epi';
    } else if (mode === 'season' || startArg) {
      targets = files.map((f) => f.path);
      epsList = files.map((f) => {
        if (f.ep > 0) return f.ep;
        if (f === selectedFile && epArg > 0) return epArg;
        const m1 = f.name.match(/^(\d{1,3})[^0-9]/);
        if (m1) return Number(m1[1]);
        const m2 = f.name.match(/(?:ep|e)(\d{1,3})[^0-9]/i);
        if (m2) return Number(m2[1]);
        return 0;
      });
      if (!epsList.some((x) => x > 0)) epsList = targets.map((_, i) => i + 1);
      modeOut = 'season';
    } else if (epArg) {
      const n = epArg;
      if (n < 1 || n > files.length) return { ok: false, err: `ep out of range (${n}/${files.length})`, code: 4, dav };
      targets = [files[n - 1].path];
      title = `${cleanTitleFromDav(dav)} 第${n}集`;
      modeOut = 'ep';
    } else {
      targets = [files[0].path];
      modeOut = 'first';
    }

    // 统一写 ep 元数据（任何整目录播放都写，避免 lua 读到上一次的旧片名）
    seaN = new Set(allFiles.map((f) => f.sea).filter((x) => x > 0)).size;
    const meta: Record<string, unknown> = { base: title, season: 0, eps: epsList.slice(), mode: kind, seasons: seaN };
    if (kind === 'movies' && movTitles.length) meta.titles = movTitles;
    if (kind === 'series' && !epsList.length) meta.eps = [1];
    if (seasonArg && (selectedFile || seaN > 1)) meta.season = seasonArg;
    writeEpMeta(meta);
  }

  const urls = targets.map(davUrl);
  const firstIndex = selectedFile && startArg > 0 ? startArg - 1 : 0;
  const safeTitle = title.replace(/"/g, "'");
  const args: string[] = [...urls, `--http-header-fields=Authorization: ${davAuthHeader()}`];
  if (resume && tArg > 3) {
    // mpv 的全局 --start 会作用于每一集，续播只应跳转当前文件。
    args.splice(firstIndex, 1, '--{', `--start=${tArg}`, urls[firstIndex], '--}');
  }
  args.push('--input-ipc-server=\\\\.\\pipe\\mpvsocket');
  args.push('--cache=yes');
  args.push('--demuxer-max-bytes=1536MiB');
  args.push('--demuxer-readahead-secs=60');
  args.push('--force-window=yes');
  args.push('--save-position-on-quit=yes');
  const pinTitle = !(kind === 'movies' && targets.length > 1);
  if (pinTitle) args.push(`--force-media-title=${safeTitle}`);
  if (modeOut === 'season' || startArg || resume) {
    if (!resume && tArg > 3) args.push(`--start=${tArg}`);
    args.push('--no-resume-playback');
    args.push('--save-position-on-quit=no');
    if (startArg >= 1) args.push(`--playlist-start=${startArg - 1}`);
  }

  // 播放记忆
  let pref: { aid?: number; sid?: number; vol?: number } = {};
  try {
    const prefsAll = readJson<Record<string, { aid?: number; sid?: number; vol?: number }>>(path.join(OPENLIST, 'playprefs.json'), {});
    for (const k of [urls[firstIndex], targets[firstIndex]]) {
      if (k && prefsAll[k]) {
        pref = prefsAll[k];
        break;
      }
    }
    if (num(pref.aid) > 0) args.push(`--aid=${num(pref.aid)}`);
    if (num(pref.sid) > 0) args.push(`--sid=${num(pref.sid)}`);
    if (num(pref.vol) > 0) args.push(`--volume=${num(pref.vol)}`);
  } catch {
    /* 忽略 */
  }

  // 外挂字幕：同目录、同名/语言标记，下载到本地缓存
  const addedSubs: string[] = [];
  try {
    const dirCache = new Map<string, DavEntry[]>();
    for (const tg of targets.slice(firstIndex)) {
      if (addedSubs.length >= 3) break;
      const segs = tg.split('/');
      if (segs.length < 2) continue;
      const dirRel = segs.slice(0, -1).join('/');
      if (!dirCache.has(dirRel)) dirCache.set(dirRel, await listDav(dirRel));
      const vName = segs[segs.length - 1];
      const cands = (dirCache.get(dirRel) || [])
        .filter((e) => !e.dir && SUB_EXT.test(e.name))
        .map((e) => ({ name: e.name, rel: `${dirRel.replace(/\/+$/, '')}/${e.name}`, score: subScore(e.name, vName) }))
        .filter((c) => c.score > 0)
        .sort((a, b) => b.score - a.score);
      for (const c of cands) {
        if (addedSubs.length >= 3) break;
        const local = await saveSubFile(c.rel);
        if (local) {
          args.push(`--sub-file=${local}`);
          addedSubs.push(c.name);
        }
      }
    }
  } catch {
    /* 忽略 */
  }

  // 本地字幕库
  let subEp = 0;
  const actualEp = selectedFile && selectedFile.ep > 0 ? selectedFile.ep : epArg;
  if (kind === 'series') subEp = actualEp || startArg || 0;
  const libSubs = localSubs(title, subEp);
  for (const ls of libSubs) args.push(`--sub-file=${ls}`);

  const intro = markIntro(dav, urls.slice(firstIndex));

  // 补帧：4K 源跳过（算力不够），否则交给 vapoursynth 的 rife.vpy
  const is4k = /2160p|4k|uhd/i.test(targets.join(' '));
  let rife = false;
  if (interp && !is4k && process.env.DSH_DESKTOP_RIFE_READY !== '0') {
    args.push('--vf=vapoursynth=rife.vpy');
    rife = true;
  }

  // 播放进度 watcher 需要的上下文
  let watchEp = 0;
  if (kind === 'series') watchEp = actualEp || startArg || 1;
  const watchSeason = seasonArg && (selectedFile || seaN > 1) ? seasonArg : 0;
  const watch = { dav, ep: watchEp, season: watchSeason, file: fileArg };

  return {
    ok: true,
    url: urls[firstIndex],
    urls,
    paths: targets,
    // 每一集真实集号（与 urls 一一对应；C 批进度回写按它落 ep，不能靠下标猜）
    eps: epsList.slice(),
    args,
    title,
    kind: kind || 'file',
    mode: modeOut,
    subs: addedSubs,
    intro,
    pinTitle,
    rife,
    watch,
    level: 0,
  };
}

const isMain = (process.argv[1] || '').replace(/\\/g, '/').endsWith('/resolve.ts');
if (isMain) {
  const raw = process.env.PLAY_REQ || process.argv[2] || '{}';
  resolvePlay(JSON.parse(raw) as PlayReq)
    .then((r) => console.log(JSON.stringify(r)))
    .catch((e) => {
      console.log(JSON.stringify({ ok: false, err: String(e?.message || e) }));
      process.exit(1);
    });
}
