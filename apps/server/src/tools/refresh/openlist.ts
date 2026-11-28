/**
 * 换片用的 OpenList 客户端（R4 第二刀：从 refresh.ts 抽出，699→598 之后再来一刀）。
 *
 * 为什么不用 WebDAV PROPFIND：它读的是驱动缓存，转存完立刻看不到新目录——
 * 旧 PS 版用 ApiList 而不是 PROPFIND 正是这个原因。所以列目录一律走 `/api/fs/list`
 * （`refresh:true` 强制驱动重拉），失败才退回 `listDav()`。
 *
 * token 会随 OpenList 重启失效：`apiList` 里 401 会 `token(true)` 重登一次并重试。
 */
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { runTool } from '../run-tool.ts';
import { listDav } from '../dav.ts';
import { getSetting } from '../../settings.ts';
import { ROOT } from '../paths.ts';
import { openlistBase, openlistLogin, remoteMountPath } from '../mount.ts';
import type { NetFile } from '../group.ts';

const nodeExe = () => getSetting('nodePath', process.env.DSH_NODE || process.execPath);

/** OpenList API base（与 WebDAV 同一实例）。 */
let cachedLogin: { connection: string; token: string } | undefined;

/** 取 OpenList token，没有就登录一次（token 会随 OpenList 重启失效）。 */
export async function token(force = false, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const base = openlistBase();
  const login = openlistLogin();
  const connection = JSON.stringify([base, login]);
  if (!force && cachedLogin?.connection === connection) return cachedLogin.token;
  try {
    const r = await fetch(base + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(login),
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000),
    });
    const o = (await r.json()) as { data?: { token?: string } };
    const t = o?.data?.token || '';
    if (t) cachedLogin = { connection, token: t };
    return t;
  } catch {
    signal?.throwIfAborted();
    return '';
  }
}

/**
 * 用 OpenList 的 /api/fs/list 列目录（`refresh:true` 强制驱动重新拉一次）。
 */
export async function apiList(davPath: string, page = 1, perPage = 0, signal?: AbortSignal): Promise<Array<{ name: string; dir: boolean; size: number }>> {
  let t = await token(false, signal);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const body = JSON.stringify({ path: remoteMountPath(davPath), password: '', page, per_page: perPage, refresh: true });
      const r = await fetch(openlistBase() + '/api/fs/list', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: t },
        body,
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000),
      });
      const j = (await r.json()) as any;
      if (Number(j?.code) === 200) {
        const content = Array.isArray(j?.data?.content) ? j.data.content : [];
        return content.map((c: any) => ({ name: String(c?.name ?? ''), dir: !!c?.is_dir, size: Number(c?.size) || 0 }));
      }
    } catch { /* 首次失败后重新登录再试一次 */ }
    signal?.throwIfAborted();
    if (attempt === 0) t = await token(true, signal);
  }
  return [];
}

/** 数一个目录里的视频数（递归 ≤3 层，与旧 CountVideos 一致）。 */
async function scanVideosOne(rel: string, signal?: AbortSignal, includePaths = false): Promise<{ count: number; videos: NetFile[] }> {
  const r = await runTool(
    nodeExe(),
    ['--experimental-strip-types', '--no-warnings', path.join(ROOT, 'apps/server/src/tools/scan-cli.ts'), '--one', rel,
      ...(includePaths ? ['--with-paths'] : [])],
    { cwd: ROOT, timeoutMs: 300_000, signal },
  );
  const lines = String(r.out || '').trim().split(/\r?\n/).filter(Boolean);
  const last = lines[lines.length - 1] || '';
  try {
    const result = JSON.parse(last);
    return { count: Number(result?.count) || 0, videos: Array.isArray(result?.videos) ? result.videos : [] };
  } catch {
    return { count: 0, videos: [] };
  }
}

export async function countVideosOne(rel: string, signal?: AbortSignal): Promise<number> {
  return (await scanVideosOne(rel, signal)).count;
}

/** 数视频，容忍 WebDAV 缓存：轮询到 >0 或超时。 */
export async function countVideosOneRetry(rel: string, tries = 8, signal?: AbortSignal): Promise<number> {
  return (await scanVideosOneRetry(rel, tries, signal, false)).count;
}

export async function scanVideosOneRetry(rel: string, tries = 8, signal?: AbortSignal, includePaths = true) {
  let result = { count: 0, videos: [] as NetFile[] };
  for (let i = 0; i < tries; i++) {
    signal?.throwIfAborted();
    result = await scanVideosOne(rel, signal, includePaths);
    if (result.count > 0) return result;
    await delay(1500, undefined, { signal });
  }
  return result;
}
/** 递归统计体积（深度 ≤3），返回 GB。用 OpenList API 避免 WebDAV 缓存。 */
export async function dirSizeGB(rel: string, depth = 3): Promise<number> {
  const api = await apiList('/' + rel.replace(/^\/+/, ''));
  const list = api.length ? api.map((e) => ({ name: e.name, path: rel + '/' + e.name, dir: e.dir, size: e.size })) : await listDav(rel);
  let bytes = 0;
  for (const e of list) {
    if (e.dir) {
      if (depth > 0) bytes += (await dirSizeGB(e.path, depth - 1)) * 1024 ** 3;
    } else {
      bytes += Number(e.size) || 0;
    }
  }
  return Math.round((bytes / 1024 ** 3) * 100) / 100;
}
