import fs from 'node:fs';
import { getSetting } from '../settings.ts';
import path from 'node:path';
import crypto from 'node:crypto';
import type http from 'node:http';

/**
 * 远程封面按需缓存。
 * 前端把 https://image.tmdb.org/... 改成 /img?u=<encoded>，第一次访问时抓取并落盘，
 * 之后直接读本地文件（immutable 缓存头）。
 */
function cacheDir(): string {
  return getSetting('imgCacheDir', '') || (process.env.IMG_CACHE_DIR || 'D:/Others/AI-Skills/openlist/covers_all');
}
function maxBytes(): number {
  return Number(getSetting('imgMaxMB', 8)) * 1024 * 1024;
}
const UA = 'dsh-movie/1.0 (local library)';

type Entry = { ok: boolean; file?: string; status: number };
const inflight = new Map<string, Promise<Entry>>();

function keyOf(url: string): string {
  return 'tmdb_' + crypto.createHash('sha1').update(url).digest('hex').slice(0, 20) + '.jpg';
}

function allowed(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    // 只允许图片域名，避免被当成任意 URL 代理
    return /(^|\.)(tmdb\.org|themoviedb\.org|doubanio\.com|hdslb\.com|bilivideo\.com|bgm\.tv)$/i.test(u.hostname);
  } catch {
    return false;
  }
}

async function fetchToDisk(url: string, file: string): Promise<Entry> {
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 12000);
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'image/*' }, signal: ac.signal });
    clearTimeout(timer);
    if (!r.ok) return { ok: false, status: r.status };
    const len = Number(r.headers.get('content-length') || 0);
    if (len > maxBytes()) return { ok: false, status: 413 };
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length || buf.length > maxBytes()) return { ok: false, status: 413 };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.part';
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, file);
    return { ok: true, file, status: 200 };
  } catch {
    return { ok: false, status: 504 };
  }
}

async function ensure(url: string): Promise<Entry> {
  if (!allowed(url)) return { ok: false, status: 403 };
  const file = path.join(cacheDir(), keyOf(url));
  try {
    const st = fs.statSync(file);
    if (st.isFile() && st.size > 0) return { ok: true, file, status: 200 };
  } catch {
    /* miss */
  }
  const prev = inflight.get(url);
  if (prev) return prev;
  const p = fetchToDisk(url, file).finally(() => inflight.delete(url));
  inflight.set(url, p);
  return p;
}

export async function imgRoute(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  const target = url.searchParams.get('u') || '';
  const hit = await ensure(target);
  if (!hit.ok || !hit.file) {
    res.writeHead(hit.status === 403 ? 403 : 404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('image unavailable');
    return;
  }
  res.writeHead(200, {
    'Content-Type': 'image/jpeg',
    'Cache-Control': 'public, max-age=31536000, immutable',
  });
  if (req.method === 'HEAD') { res.end(); return; }
  fs.createReadStream(hit.file).pipe(res);
}
