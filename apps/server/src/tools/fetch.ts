import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { runTool } from './run-tool.ts';
import { getSetting } from '../settings.ts';
import { siteSearch } from './transfer/site.ts';
import { rankLinks } from './transfer/score.ts';
import { addIndexEntry } from '../db/store.ts';
import { queryDetail, resetNetIndex } from '../db/index.ts';
import { apiList, countVideosOne } from './refresh/openlist.ts';
import { ensureOpenList } from './play/start.ts';

/**
 * 「获取资源」：把全网资源里还没入库的片，搜站点 → 人选源 → 转存进网盘 → 建索引条目。
 *
 * 与 refresh（换片）的区别：refresh 改的是已有 dav 的目录，这里是从零新增一条。
 * 两步分开，中间必须由人点「确认获取」——真转存会动网盘。
 */

import { ROOT, dataFile } from './paths.ts';
const nodeExe = () => getSetting('nodePath', process.execPath);
const TARGET_DEFAULT = '/video';
/** 转存目标目录（设置页可改，多盘时形如 /ali/video） */
function targetDir(): string {
  const v = String(getSetting('transferTarget', TARGET_DEFAULT) || TARGET_DEFAULT).trim();
  return v.startsWith('/') ? v.replace(/\/+$/, '') : '/' + v.replace(/\/+$/, '');
}

export interface FetchCand {
  text: string;
  s: number;
  quality: string;
  eps: number;
  group: number;
  href?: string;
}

export interface FetchPreviewOut {
  ok: boolean;
  stage: string;
  title: string;
  cands: FetchCand[];
  detail?: string;
  err?: string;
  ms?: number;
}

export async function fetchPreview(
  req: { title: string; year?: number; kind?: string },
  log: (m: string) => void = () => {},
): Promise<FetchPreviewOut> {
  const t0 = Date.now();
  const title = String(req.title || '').trim();
  if (!title) return { ok: false, stage: 'args', title, cands: [], err: '缺片名' };
  try {
    log(`搜站点：${title}`);
    const res = await siteSearch(title);
    if (!res || res.ok === false) {
      return { ok: false, stage: 'search', title, cands: [], err: String((res as any)?.err || '站点搜索失败') };
    }
    const links = Array.isArray(res.links) ? res.links : [];
    log(`站点返回 ${links.length} 个分享链接`);
    const ranked = rankLinks(links as any[], title, 0, title);
    const cands: FetchCand[] = ranked.slice(0, 8).map((r: any) => ({
      text: String(r.text || '').slice(0, 300),
      s: Number(r.s) || 0,
      quality: String(r.d?.quality || ''),
      eps: Number(r.d?.eps) || 0,
      group: Number(r.d?.group) || 0,
      href: String(r.href || ''),
    }));
    return {
      ok: true,
      stage: 'preview',
      title,
      cands,
      detail: String(((res as any).detail && (res as any).detail.t) || ''),
      ms: Date.now() - t0,
    };
  } catch (e) {
    return { ok: false, stage: 'exception', title, cands: [], err: String((e as Error)?.message || e) };
  }
}

export interface FetchRunOut {
  ok: boolean;
  stage: string;
  dav?: string;
  title?: string;
  sizeGB?: number;
  added?: boolean;
  err?: string;
  warning?: string;
  log?: string[];
  ms?: number;
}

async function waitForAcquiredFiles(dav: string, log: (m: string) => void, signal?: AbortSignal): Promise<boolean> {
  const deadline = AbortSignal.timeout(40_000);
  const check = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const parent = dav.slice(0, dav.lastIndexOf('/'));
  try {
    for (let attempt = 1; attempt <= 4; attempt++) {
      check.throwIfAborted();
      // 转存直接写百度。先让 OpenList 重读父目录，WebDAV 才能解析新目录。
      await apiList(parent, 1, 0, check);
      check.throwIfAborted();
      if (await countVideosOne(dav, check) > 0) return true;
      log(`等待网盘同步新目录（${attempt}/4）`);
      if (attempt < 4) await delay(1500, undefined, { signal: check });
    }
  } catch (e) {
    signal?.throwIfAborted();
    if (!deadline.aborted) throw e;
  }
  return false;
}

// 转存可并行，索引、元数据和全量重建依次写入，避免两个获取作业交叉覆盖。
let importTail = Promise.resolve();

/** 真正转存 + 建索引。href 可选：不传就让 transfer-cli 自己选源。 */
export async function fetchRun(
  req: { title: string; year?: number; kind?: string; href?: string; pwd?: string },
  log: (m: string) => void = () => {},
  signal?: AbortSignal,
  setStage: (stage: string) => void = () => {},
): Promise<FetchRunOut> {
  const t0 = Date.now();
  const title = String(req.title || '').trim();
  if (!title) return { ok: false, stage: 'args', err: '缺片名' };

  setStage('openlist');
  const openListReady = await ensureOpenList();
  signal?.throwIfAborted();
  if (!openListReady) return { ok: false, stage: 'openlist', err: 'OpenList 未启动或不可达' };

  const target = targetDir().replace(/^\/baidu(?=\/)/, '');
  const body: Record<string, unknown> = { title, target };
  if (req.href) body.url = req.href;
  if (req.pwd) body.pwd = req.pwd;
  const outFile = dataFile(`_fetch_${randomUUID()}.json`);

  setStage('transfer');
  log(`开始转存：${title}`);
  const r = await runTool(
    nodeExe(),
    ['--experimental-strip-types', '--no-warnings', path.join(ROOT, 'apps/server/src/tools/transfer-cli.ts')],
    {
      cwd: ROOT,
      env: { TRANSFER_REQ: JSON.stringify(body), TRANSFER_OUT: outFile },
      timeoutMs: 900_000,
      signal,
      onLine: (l) => log(String(l).slice(0, 300)),
    },
  );
  let parsed: any = null;
  try {
    parsed = JSON.parse(fs.readFileSync(outFile, 'utf8'));
  } catch {
    try {
      parsed = JSON.parse(r.out.trim().split('\n').pop() || '{}');
    } catch {
      parsed = null;
    }
  }
  try {
    fs.unlinkSync(outFile);
  } catch {
    /* ignore */
  }
  if (r.aborted) return { ok: false, stage: 'cancelled', err: '已取消' };
  if (!parsed) return { ok: false, stage: 'transfer', err: '转存输出无法解析：' + r.err.slice(0, 200) };
  if (parsed.ok === false) return { ok: false, stage: String(parsed.stage || 'transfer'), err: String(parsed.err || '转存失败') };

  const names: string[] = Array.isArray(parsed.names) ? parsed.names.map(String) : [];
  const name = names[0];
  if (!name) return { ok: false, stage: 'transfer', err: '转存成功但没有新目录' };
  const dav = ['baidu', target.replace(/^\/+|\/+$/g, ''), name].filter(Boolean).join('/');
  log(`新目录：${dav}`);

  const incomplete = (err: string): FetchRunOut => ({
    ok: false, stage: 'index', dav, title, err: `已转存到网盘，入库未完成：${err}`,
    ms: Date.now() - t0,
  });
  setStage('wait-files');
  if (!await waitForAcquiredFiles(dav, log, signal)) {
    return incomplete('新目录暂未读到视频');
  }

  const previousImport = importTail;
  let release!: () => void;
  importTail = new Promise<void>((resolve) => { release = resolve; });
  const run = (file: string, args: string[], timeoutMs: number) =>
    runTool(
      nodeExe(),
      ['--experimental-strip-types', '--no-warnings', path.join(ROOT, 'apps/server/src/tools', file), ...args],
      { cwd: ROOT, timeoutMs, signal },
    );
  try {
    setStage('index');
    await previousImport;
    signal?.throwIfAborted();
    const sizeGB = Number(parsed.sizeGB) > 0 ? Number(parsed.sizeGB) : 0;
    const idx = addIndexEntry({ dav, title, sizeGB, source: 'fetch' });
    if (!idx.ok) return incomplete(idx.err || '无法写入索引');
    log(`索引：${idx.added ? '新增' : '已更新'}`);

    const rebuilt = await run('rebuild.ts', [], 900_000);
    signal?.throwIfAborted();
    if (rebuilt.code !== 0) {
      const reason = (rebuilt.err || rebuilt.out).trim().slice(-240);
      log(`片库重建失败（${rebuilt.code}）：${reason}`);
      return incomplete(reason || '片库重建失败');
    }
    resetNetIndex();
    let item = queryDetail(dav);
    if (!item?.files?.length) return incomplete('重建后没有可播放的文件');

    // 规范名和元数据可以缺失，已入库的资源仍然展示。
    setStage('metadata');
    const args = [`--dav=${dav}`, '--apply'];
    const canonical = await run('canonicalize.ts', args, 300_000);
    const meta = await run('meta-match.ts', args, 120_000);
    signal?.throwIfAborted();
    log(`元数据：${meta.out.trim().split(/\r?\n/).pop() || '没有匹配结果'}`);
    let warning = canonical.code !== 0 || meta.code !== 0 ? '已入库，片名或元数据补全未完成' : '';
    if (/已更新 [1-9]\d* 条/.test(canonical.out) || /已写 [1-9]\d* 条/.test(meta.out)) {
      // 已有本次扫描结果，补全后同步字段即可。
      const synced = await run('rebuild.ts', ['--skip-scan'], 900_000);
      signal?.throwIfAborted();
      if (synced.code === 0) {
        resetNetIndex();
        item = queryDetail(dav) ?? item;
      } else {
        log(`元数据同步失败（${synced.code}）`);
        warning = '已入库，元数据同步未完成';
      }
    }
    return { ok: true, stage: 'done', dav, title: item.title || title, sizeGB: item.sizeGB || sizeGB,
      added: idx.added, warning: warning || undefined, ms: Date.now() - t0 };
  } catch (e) {
    signal?.throwIfAborted();
    const message = String((e as Error)?.message || e).slice(0, 240);
    return incomplete(message);
  } finally {
    release();
  }
}
