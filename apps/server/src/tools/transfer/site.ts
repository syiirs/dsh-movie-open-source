/**
 * 搜索供获取资源和换片使用的候选。有 PanSou 配置时优先走 API，原站点通过 ego 搜索。
 *
 * 站点 https://www.xn--wcv59z.com/ 有 POW 反爬，Node 直接 fetch 拿不到搜索结果，
 * 所以「搜片名 → 详情页 → 百度网盘分享链接列表」这一步留在 ego 浏览器里跑脚本，
 * 只把候选链接交回来；转存由 `share.ts` 用 Node 打接口完成。
 *
 * ego 脚本：`ego/site-search.mjs`，通过 `ego-browser nodejs -e "await import(...)"` 执行，
 * 每次搜索在 EGO_TRANSFER_DIR 下创建独立的输入输出目录。
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getSetting } from '../../settings.ts';
import { getCached, getStale, putCached } from './cand-cache.ts';
import { searchPanSou } from './pansou.ts';

const EGO_ROOT = process.env.EGO_APP_DIR || 'C:/Program Files/Citro Labs/ego lite/Application';
export const WORK_DIR = process.env.EGO_TRANSFER_DIR || 'D:/Others/AI-Skills/openlist/_ego';
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ego', 'site-search.mjs');

export interface SiteCandidate {
  href: string;
  text: string;
}

export interface SiteSearchResult {
  ok: boolean;
  title: string;
  detail?: { h: string; t: string };
  links: SiteCandidate[];
  err?: string;
  ms: number;
  /** 候选来自本地缓存，没走 ego（`ms` 为 0 表示直接命中） */
  fromCache?: boolean;
  /** 缓存已过期，是因为 ego/站点这次失败才退回来的 */
  stale?: boolean;
}

export interface SiteSearchOpts {
  /** 忽略缓存强制重搜（站点改版/缓存全失效时用） */
  force?: boolean;
  /** 缓存有效期（天），默认 14 */
  ttlDays?: number;
}

/** 取安装目录里版本号最大的 ego-browser.exe */
export function egoBrowserExe(): string {
  const fixed = process.env.EGO_BROWSER_EXE;
  if (fixed && fs.existsSync(fixed)) return fixed;
  let dirs: string[] = [];
  try {
    dirs = fs
      .readdirSync(EGO_ROOT, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^\d+\.\d+/.test(d.name))
      .map((d) => d.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  } catch {
    dirs = [];
  }
  for (const d of dirs) {
    const exe = path.join(EGO_ROOT, d, 'ego-browser.exe');
    if (fs.existsSync(exe)) return exe;
  }
  throw new Error(`找不到 ego-browser.exe（${EGO_ROOT}）`);
}

/**
 * PanSou 使用服务自己的缓存；原站点继续使用本地候选缓存和过期兜底。
 */
export async function siteSearch(title: string, timeoutMs = 180_000, opts: SiteSearchOpts = {}): Promise<SiteSearchResult> {
  const pansouUrl = getSetting('pansouUrl', '');
  if (!pansouUrl) return searchOriginalSite(title, timeoutMs, opts);

  const first = await searchPanSou(title, pansouUrl, getSetting('pansouToken', ''), Math.min(timeoutMs, 20_000), opts.force === true);
  const remainingMs = timeoutMs - first.ms;
  if (first.ok || remainingMs <= 0) return first;

  const original = await searchOriginalSite(title, remainingMs, opts);
  return {
    ...original,
    err: original.ok ? original.err : [first.err, original.err].filter(Boolean).join('；'),
    ms: first.ms + original.ms,
  };
}

async function searchOriginalSite(title: string, timeoutMs: number, opts: SiteSearchOpts): Promise<SiteSearchResult> {
  if (!opts.force) {
    const hit = getCached(title, opts.ttlDays);
    if (hit) return { ok: true, title, detail: hit.detail, links: hit.links, ms: 0, fromCache: true };
  }
  const res = await siteSearchLive(title, timeoutMs);
  if (res.ok && res.links.length) {
    putCached(title, res.links, res.detail);
    return res;
  }
  const stale = getStale(title);
  if (stale) {
    return { ok: true, title, detail: stale.detail, links: stale.links, ms: res.ms, fromCache: true, stale: true, err: res.err };
  }
  return res;
}

/** 真正跑 ego 的那一步 */
async function siteSearchLive(title: string, timeoutMs = 180_000): Promise<SiteSearchResult> {
  const t0 = Date.now();
  fs.mkdirSync(WORK_DIR, { recursive: true });
  const work = fs.mkdtempSync(path.join(WORK_DIR, 'search-'));
  const inFile = path.join(work, 'in.json');
  const outFile = path.join(work, 'out.json');
  const fileUrlArg = (file: string) => pathToFileURL(file).href.replace(/'/g, '%27');
  try {
    fs.writeFileSync(inFile, JSON.stringify({ title, space: `refresh-${path.basename(work)}` }), 'utf8');
    const child = spawn(egoBrowserExe(), [
      'nodejs', '-e', `await (await import('${fileUrlArg(SCRIPT)}')).runSiteSearch('${fileUrlArg(work)}')`,
    ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr = (stderr + d.toString('utf8')).slice(0, 300); });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    try {
      await new Promise<void>((resolve, reject) => {
        child.once('error', reject);
        child.once('close', () => resolve());
      });
    } finally {
      clearTimeout(timer);
    }
    if (!fs.existsSync(outFile)) throw new Error(`站点搜索没有返回结果${stderr ? `：${stderr}` : ''}`);
    const raw = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    return {
      ok: !!raw.ok,
      title,
      detail: raw.detail,
      links: Array.isArray(raw.links) ? raw.links : [],
      err: raw.err,
      ms: Date.now() - t0,
    };
  } catch (err) {
    return { ok: false, title, links: [], err: String((err as Error)?.message || err), ms: Date.now() - t0 };
  } finally {
    for (const file of [inFile, outFile]) {
      try { fs.unlinkSync(file); } catch { /* 文件可能还未创建 */ }
    }
    try { fs.rmdirSync(work); } catch { /* 只清理本轮已知文件 */ }
  }
}
