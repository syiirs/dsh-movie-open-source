import fs from 'node:fs';
import path from 'node:path';
import { createHash, verify } from 'node:crypto';
import { Agent, get, type AgentOptions } from 'node:https';
import type { IncomingMessage } from 'node:http';
import { gunzipSync } from 'node:zlib';
import { CATALOG_MAX_ROWS, PUBLIC_CATALOG_URL, projectCatalog } from '../../../../packages/shared/src/public-catalog.ts';
import { readJsonSafe, writeJson, MAX_JSON_BYTES } from '../db/atomic.ts';
import { publishCatalogSnapshot, publishScannedFolder } from '../db/writeops.ts';
import { DATA_DIR } from '../tools/paths.ts';
import { cloudLibrary, cloudMount, type CloudProvider } from '../tools/mount.ts';
import { CloudNotConnected, testCloud } from './cloud-settings.ts';
import { type DavEntry, listDavStrict, pool } from '../tools/dav.ts';
import { cleanTitle, epOf, groupFiles, isVideo, seaOf } from '../tools/group.ts';
import { getDb } from '../db/index.ts';
import { httpsProxySettings } from '../tmdb-transport.ts';

export const syncTargets = ['all', 'baidu', 'quark'] as const;
export type SyncTarget = typeof syncTargets[number];
type Completed = { updatedAt: string; count: number };
type Progress = {
  phase: 'idle' | 'loading' | 'ready' | 'connect' | 'error';
  message?: string;
  updatedAt?: string;
  count?: number;
};
const progress: Partial<Record<SyncTarget, Progress>> = {};
const statePath = path.join(DATA_DIR, 'desktop-library-sync.json');

export function libraryStatus() {
  const last = readJsonSafe<Partial<Record<SyncTarget, Completed>>>(statePath, {});
  const state = (target: SyncTarget): Progress => ({
    phase: last[target] ? 'ready' : 'idle',
    ...last[target],
    ...progress[target],
  });
  return { all: state('all'), baidu: state('baidu'), quark: state('quark') };
}

async function readLimited(url: URL, limit: number): Promise<Buffer> {
  const signal = AbortSignal.timeout(30000);
  const proxyEnv = url.protocol === 'https:' ? await httpsProxySettings() : null;
  if (proxyEnv) {
    const agent = new Agent({ proxyEnv } as AgentOptions);
    try {
      const response = await new Promise<IncomingMessage>((resolve, reject) => {
        get(url, { agent, signal }, resolve).on('error', reject);
      });
      if (response.statusCode !== 200) {
        response.destroy();
        throw new Error('全网目录下载失败，请稍后重试');
      }
      return await collect(response, limit);
    } finally { agent.destroy(); }
  }
  const result = await fetch(url, { redirect: 'error', cache: 'no-store', signal });
  if (!result.ok || !result.body) throw new Error('全网目录下载失败，请稍后重试');
  const reader = result.body.getReader();
  try {
    return await collect((async function* () {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        yield value;
      }
    })(), limit);
  } finally { await reader.cancel().catch(() => {}); }
}

async function collect(stream: AsyncIterable<Uint8Array>, limit: number): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const value of stream) {
    size += value.length;
    if (size > limit) throw new Error('全网目录文件超过大小限制');
    chunks.push(value);
  }
  return Buffer.concat(chunks, size);
}

async function catalog(): Promise<number> {
  const keyPath = process.env.DSH_CATALOG_PUBLIC_KEY;
  if (!keyPath) throw new Error('未安装全网目录验证公钥');
  const base = process.env.DSH_CATALOG_URL || PUBLIC_CATALOG_URL;
  const envelope = JSON.parse((await readLimited(new URL('manifest.json', base), 16 * 1024)).toString());
  if (typeof envelope.payload !== 'string' || typeof envelope.signature !== 'string') throw new Error('全网目录清单格式无效');
  const signed = Buffer.from(envelope.payload, 'base64');
  if (!verify('sha256', signed, fs.readFileSync(keyPath), Buffer.from(envelope.signature, 'base64'))) {
    throw new Error('全网目录签名无效，已保留上次目录');
  }
  const meta = JSON.parse(signed.toString());
  if (meta.schema !== 1 || !Number.isSafeInteger(meta.count) || meta.count < 1 || meta.count > CATALOG_MAX_ROWS ||
      !Number.isSafeInteger(meta.size) || meta.size < 1 || meta.size > MAX_JSON_BYTES || !/^[a-f0-9]{64}$/.test(meta.sha256)) {
    throw new Error('全网目录清单内容无效');
  }
  const data = await readLimited(new URL('catalog.json.gz', base), meta.size);
  if (data.length !== meta.size || createHash('sha256').update(data).digest('hex') !== meta.sha256) {
    throw new Error('全网目录下载不完整，已保留上次目录');
  }
  const raw = JSON.parse(gunzipSync(data, { maxOutputLength: MAX_JSON_BYTES }).toString());
  const { items, ratings } = projectCatalog(raw.items, raw.ratings);
  if (items.length !== meta.count) throw new Error('全网目录条数校验失败');
  publishCatalogSnapshot(items, ratings);
  return items.length;
}

async function drive(provider: CloudProvider): Promise<number> {
  const library = cloudLibrary(provider);
  const mount = cloudMount(provider);
  const folder = [provider, library].filter(Boolean).join('/');
  await testCloud(provider);
  const root = await listDavStrict(folder);
  let visited = 1;
  let filesSeen = 0;
  const categories = /^(电影|电视剧|剧集|动漫|动画|综艺|纪录片|电影合集|movies|tv|series|anime|documentaries)$/i;
  const roots: DavEntry[] = [];
  for (const child of root) {
    if (child.dir && categories.test(child.name)) {
      visited++;
      roots.push(...await listDavStrict(child.path));
    } else roots.push(child);
  }
  const match = getDb().prepare('SELECT title, year, kind, region, score, cover, backdrop, intro, genres FROM all_items WHERE title = ? LIMIT 2');
  async function scan(dir: string, depth: number): Promise<DavEntry[]> {
    if (++visited > 5000 || depth > 8) throw new Error('影片目录过大，请选择更具体的文件夹');
    const children = await listDavStrict(dir);
    const videos = children.filter(child => !child.dir && isVideo(child.name));
    for (const child of children) if (child.dir) videos.push(...await scan(child.path, depth + 1));
    return videos;
  }
  const entries = (await pool(roots.filter(child => child.dir || isVideo(child.name)), 4, async child => {
    const videos = child.dir ? await scan(child.path, 1) : [child];
    if (!videos.length) return null;
    filesSeen += videos.length;
    if (filesSeen > 50000) throw new Error('视频文件过多，请选择更具体的文件夹');
    const rawName = child.dir ? child.name : child.name.replace(/\.[^.]+$/, '');
    const title = cleanTitle(rawName) || rawName;
    const files = videos.map(file => ({
      n: file.name, p: file.path, s: Math.round(file.size / 1024 ** 3 * 100) / 100,
      ep: epOf(file.name), sea: seaOf(file.path),
    }));
    const episodic = files.some(file => file.sea > 0 && file.sea < 50) ||
      videos.some(file => /\bS\d{1,2}[ ._-]*E\d{1,4}\b|第\s*\d+\s*集/i.test(file.name));
    const matches = match.all(title) as Array<{ kind: string; year: number; region: string; score: number; cover: string; backdrop: string; intro: string; genres: string }>;
    const metadata = matches.length === 1 && (!episodic || matches[0].kind !== '电影') ? matches[0] : undefined;
    const kind = episodic || (metadata?.kind && metadata.kind !== '电影') ? '剧集' : '电影';
    return {
      ...(metadata ? { ...metadata, overview: metadata.intro, genres: JSON.parse(metadata.genres || '[]') } : {}),
      dav: child.path, title, kind, files, groups: groupFiles(child.path, files, kind),
      sizeGB: files.reduce((sum, file) => sum + file.s, 0),
      updatedAt: new Date().toISOString().slice(0, 19),
    };
  })).filter(entry => entry !== null);
  if (library !== cloudLibrary(provider) || mount !== cloudMount(provider)) throw new Error('网盘目录刚刚变更，请重新加载');
  publishScannedFolder(folder, entries);
  return entries.length;
}

export function startLibrarySync(targets: SyncTarget[]): void {
  for (const target of targets) {
    if (progress[target]?.phase === 'loading') continue;
    progress[target] = { phase: 'loading', message: target === 'all' ? '正在加载公开目录…' : '正在读取网盘…' };
    void (target === 'all' ? catalog() : drive(target)).then(count => {
      const last = readJsonSafe<Partial<Record<SyncTarget, Completed>>>(statePath, {});
      const done = { count, updatedAt: new Date().toISOString() };
      progress[target] = { phase: 'ready', ...done };
      try { writeJson(statePath, { ...last, [target]: done }); } catch { /* 同步已成功，当前会话仍可显示结果 */ }
    }).catch(error => {
      progress[target] = {
        phase: error instanceof CloudNotConnected ? 'connect' : 'error',
        message: error instanceof CloudNotConnected ? '请在设置中连接该网盘' : String(error?.message || '加载失败').slice(0, 160),
      };
    });
  }
}
