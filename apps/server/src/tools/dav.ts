/**
 * 极简 WebDAV 客户端（只做 PROPFIND Depth:1）。
 * 用于扫描百度网盘挂载目录，替代原来 PowerShell 里的 curl + [xml] 解析。
 */

import { davAuthHeader, davBase, remoteMountPath } from './mount.ts';

export interface DavEntry {
  /** 解码后的文件名/目录名 */
  name: string;
  /** 相对 /video 的完整路径，如 video/xxx/01.mp4 */
  path: string;
  dir: boolean;
  /** 字节数，目录为 0 */
  size: number;
}

export const PROPFIND_BODY =
  '<?xml version="1.0" encoding="utf-8"?>' +
  '<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/></d:prop></d:propfind>';

/** 逐段编码，避免中文/空格导致 404 */
export function davUrl(rel: string): string {
  const clean = remoteMountPath(rel).replace(/^\/+|\/+$/g, '');
  const enc = clean.split('/').map((s) => encodeURIComponent(s)).join('/');
  return `${davBase()}/${enc}`;
}

export async function checkDav(rel: string): Promise<boolean> {
  try {
    const res = await fetch(davUrl(rel), {
      method: 'PROPFIND', redirect: 'error', signal: AbortSignal.timeout(7000),
      headers: { Authorization: davAuthHeader(), Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' },
      body: PROPFIND_BODY,
    });
    await res.body?.cancel().catch(() => {});
    return res.status === 207;
  } catch {
    return false;
  }
}

function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&');
}

function lastSegment(href: string): string {
  const noSlash = href.replace(/\/+$/, '');
  const seg = noSlash.split('/').pop() || '';
  const decoded = decodeXml(seg);
  try {
    return decodeURIComponent(decoded);
  } catch {
    return decoded;
  }
}

function canonicalDavPath(pathname: string): string {
  return pathname.replace(/\/+$/, '').split('/').map(segment => {
    try { return encodeURIComponent(decodeURIComponent(segment)); }
    catch { return segment; }
  }).join('/');
}

function pick(block: string, localName: string): string | null {
  const re = new RegExp(`<[^>]*:?${localName}[^>]*>([\\s\\S]*?)<\\/[^>]*:?${localName}>`, 'i');
  const m = block.match(re);
  return m ? m[1] : null;
}

/**
 * 列出一个目录的直接子项（不递归）。
 * 失败（网络/401/404）返回空数组，由调用方决定是否当作空目录。
 */
export async function listDav(rel: string, timeoutMs = 30000): Promise<DavEntry[]> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const out = await listDavOnce(rel, timeoutMs);
    if (out.length) return out;
    if (attempt < 2) await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
  }
  return [];
}

export function listDavStrict(rel: string): Promise<DavEntry[]> {
  return listDavOnce(rel, 18000, true);
}

async function listDavOnce(rel: string, timeoutMs: number, strict = false): Promise<DavEntry[]> {
  const url = davUrl(rel);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'PROPFIND',
      ...(strict ? { redirect: 'error' as const } : {}),
      headers: {
        Authorization: davAuthHeader(),
        Depth: '1',
        'Content-Type': 'application/xml; charset=utf-8',
      },
      body: PROPFIND_BODY,
      signal: ctrl.signal,
    });
    if (strict && res.status !== 207) throw new Error('网盘未返回有效目录');
    if (!res.ok) return [];
    const xml = await res.text();
    if (strict && !/<(?:[a-z0-9]+:)?multistatus[\s>]/i.test(xml)) throw new Error('目录返回格式无效');
    const selfPath = canonicalDavPath(new URL(url).pathname);
    const selfName = lastSegment(selfPath);
    const blocks = xml.split(/<\/(?:[a-z0-9]+:)?response>/i);
    const out: DavEntry[] = [];
    for (const raw of blocks) {
      const block = raw.trim();
      if (!block) continue;
      const href = pick(block, 'href');
      if (!href) continue;
      const name = lastSegment(href.trim());
      if (strict ? canonicalDavPath(new URL(decodeXml(href.trim()), url).pathname) === selfPath : !name || name === selfName) continue;
      if (strict && (!name || /[\\/\u0000-\u001f]/.test(name) || name === '.' || name === '..')) throw new Error('网盘文件名无效');
      const isDir = /<[^>]*collection/i.test(block) || /<[^>]*:collection>/i.test(block);
      const lenRaw = pick(block, 'getcontentlength');
      const size = lenRaw ? Number(lenRaw.trim()) || 0 : 0;
      const parent = rel.replace(/^\/+|\/+$/g, '');
      out.push({ name, path: parent ? `${parent}/${name}` : name, dir: isDir, size: isDir ? 0 : size });
    }
    return out;
  } catch {
    if (strict) throw new Error('读取网盘目录失败，已保留上次片库');
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/** 简单并发池 */
export async function pool<T, R>(items: T[], limit: number, fn: (item: T, idx: number) => Promise<R>): Promise<R[]> {
  const ret: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length || 1) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      ret[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return ret;
}

// —— 写操作（D 批：refresh 用）——
// 只在这里发 DELETE/MKCOL/MOVE，避免各处自己拼 URL。

async function davWrite(method: string, rel: string, headers: Record<string, string> = {}, timeoutMs = 60000): Promise<number> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(davUrl(rel), {
      method,
      headers: { Authorization: davAuthHeader(), ...headers },
      signal: ctrl.signal,
    });
    // 读完 body 让连接可以复用
    await res.text().catch(() => '');
    return res.status;
  } catch {
    return 0;
  } finally {
    clearTimeout(timer);
  }
}

/** 删目录/文件，返回 HTTP 状态码（0 = 网络失败）。 */
export function davDelete(rel: string): Promise<number> {
  return davWrite('DELETE', rel);
}

/** 建目录（已存在一般返回 405），返回 HTTP 状态码。 */
export function davMkcol(rel: string): Promise<number> {
  return davWrite('MKCOL', rel);
}

/** 移动/改名，返回 HTTP 状态码（201/204 为成功）。 */
export function davMove(from: string, to: string): Promise<number> {
  return davWrite('MOVE', from, { Destination: davUrl(to), Overwrite: 'T' }, 120000);
}
