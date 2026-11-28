/**
 * D 批：一键补全（`openlist/refresh-film.ps1` 的 1:1 移植）。
 *
 * 每次换片使用独立转存目录。验证资源后切换索引、重建数据库，最后清理旧目录。
 *
 * 约定：
 *   - 网盘写操作同一时间只允许一处执行（模块级 running 锁）；
 *   - 索引 / overrides 一律经 db/store，不直接写 JSON 也不直接写库；
 *   - 全程日志追加到 `openlist/refresh.log`（补全验收要留完整日志）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { runTool } from './run-tool.ts';
import { defaultMount } from './mount.ts';
import { davDelete, davMkcol } from './dav.ts';
import { judgeDist, statsFrom, type DirStats } from './transfer/quality-gate.ts';
import { parseShareLink } from './transfer/share.ts';
import { localParts, oldStatsOf, probeDirOf } from './refresh/state.ts';
import { applyRefreshMove } from '../db/writeops.ts';
import { getSetting } from '../settings.ts';
import { apiList, countVideosOne, countVideosOneRetry, dirSizeGB, scanVideosOneRetry } from './refresh/openlist.ts';
import { completionError } from './refresh/collection.ts';
import { collectionComplete } from '../../../../packages/shared/src/cards.ts';
import { log, logFile } from './refresh/log.ts';
import { ensureOpenList } from './play/start.ts';
import { cfg } from './play/config.ts';
import { cleanTitle } from './play/clean.ts';
import * as store from '../db/store.ts';
import { applyProbes, queryDetail } from '../db/index.ts';
import { event } from '../events.ts';

import { ROOT } from './paths.ts';
const OPENLIST = process.env.DSH_OPENLIST || 'D:/Others/AI-Skills/openlist';
const nodeExe = () => getSetting('nodePath', process.env.DSH_NODE || process.execPath);

export interface RefreshReq {
  dav: string;
  dryRun?: boolean;
  probe?: boolean;
  completeCollection?: boolean;
  /** 指定分享链接（跳过站点搜索打分，直接转存这一条） */
  url?: string;
  pwd?: string;
  /** 明确允许画质降级（默认拦截：新源分辨率低于旧源就不换、保留旧目录） */
  allowDowngrade?: boolean;
  /** 阶段回调（R2：作业进度）。不是 HTTP 入参，由路由注入 */
  onStage?: (stage: string) => void;
  /** 取消信号（R2：取消作业时杀掉子进程） */
  signal?: AbortSignal;
}

export interface RefreshOut {
  ok: boolean;
  stage: string;
  err?: string;
  dav: string;
  newDav?: string;
  files?: number;
  sizeGB?: number;
  title?: string;
  /** probe / dryRun 透传 transfer-cli 的字段 */
  old?: unknown;
  cand?: unknown;
  top?: unknown;
  /** probe：每条候选的 hit/core/分组/加分明细/lapParts */
  cands?: unknown;
  link?: string;
  detail?: string;
  /** 转存失败时清理的本轮目录 */
  rolledBack?: string[];
  /** B4：refresh 成功但 probe 失败时的提示（不影响 ok） */
  warn?: string;
  /** G4：画质闸门的判定明细（旧/新实测分辨率、码率、是否拦下） */
  quality?: unknown;
  log?: string;
  ms?: number;
}

let running = false;

/** 跑一个 node 子进程（CLI），返回 stdout/exit。异步：换片期间不能堵住服务事件循环。 */
async function runNode(cli: string, env: Record<string, string> = {}, timeoutMs = 600_000, extra: string[] = [], signal?: AbortSignal): Promise<{ code: number; out: string; err: string }> {
  const r = await runTool(
    nodeExe(),
    ['--experimental-strip-types', '--no-warnings', path.join(ROOT, 'apps/server/src/tools', cli), ...extra],
    { cwd: ROOT, env, timeoutMs, signal },
  );
  return { code: r.code, out: r.out, err: r.err };
}

export async function refresh(req: RefreshReq): Promise<RefreshOut> {
  const dav = String(req?.dav || '').trim().replace(/\/+$/, '');
  const t0 = Date.now();
  const out: RefreshOut = { ok: false, stage: '', dav };
  // R2：阶段变更同时通知作业层（/api/jobs/<id> 的 stage），失败不影响换片
  const setStage = (stage: string): void => {
    out.stage = stage;
    try {
      req.onStage?.(stage);
    } catch {
      /* 进度回调异常不打断流程 */
    }
  };

  const done = () => {
    const res = {
      ...out,
      log: logFile(),
      ms: Date.now() - t0,
    } as RefreshOut;
    // 结构化留痕：换片会动真实网盘，事后要能复盘（logs/events.jsonl）
    event(res.ok ? 'refresh.done' : 'refresh.fail', {
      dav,
      newDav: res.newDav || '',
      stage: res.stage,
      err: res.err || '',
      warn: res.warn || '',
      ms: res.ms,
      title: res.title || '',
      files: res.files,
      sizeGB: res.sizeGB,
    });
    return res;
  };

  if (!dav) {
    setStage('args');
    out.err = 'dav required';
    return done();
  }
  if (req.url?.trim() && !parseShareLink(req.url)) {
    setStage('args');
    out.err = '指定候选不是可识别的百度网盘分享链接';
    return done();
  }
  if (running) {
    setStage('busy');
    out.err = '另一个补全正在进行（网盘写操作串行）';
    return done();
  }
  running = true;
  let ownedDav = '';
  let commitStarted = false;
  const transferOut = path.join(OPENLIST, `_transfer-out-${randomUUID()}.json`);
  log(`=== refresh start dav=${dav} dryRun=${!!req.dryRun} probe=${!!req.probe}`);

  const finish = async () => {
    if (!out.ok && ownedDav && !commitStarted) {
      const code = await davDelete(ownedDav);
      log(`rollback ${ownedDav} -> ${code}`);
      if ([200, 204, 404].includes(code)) out.rolledBack = [ownedDav];
      else out.err += `；本轮目录 ${ownedDav} 清理失败（HTTP ${code}）`;
    } else if (!out.ok && commitStarted) {
      out.err += `；旧目录 ${dav} 和新目录 ${ownedDav} 已保留，请核对索引并重建后再清理`;
    }
    return done();
  };

  try {
    const oldItem = req.probe || req.completeCollection ? queryDetail(dav) : null;
    if (req.completeCollection && (!oldItem || collectionComplete(oldItem))) {
      setStage('collection');
      out.err = oldItem ? '资源已经收齐' : '片库中找不到待补全资源';
      return done();
    }
    if (!(await ensureOpenList())) {
      setStage('openlist');
      out.err = 'OpenList 起不来';
      log('fail openlist');
      return done();
    }

    // 1) 索引条目
    setStage('index');
    const idx = store.readIndex();
    const entry = idx.find((e) => String(e?.DavPath ?? '') === dav);
    if (!entry) {
      setStage('index');
      out.err = `索引里没有 ${dav}`;
      log('fail index: not found');
      return done();
    }
    const title = String(entry.Title || '') || cleanTitle(dav);
    out.title = title;
    setStage('search');
    log(`index ok title=${title}`);

    // 2) 搜片 + 转存
    const oldEps = oldItem?.kind !== '电影' && oldItem?.inventory?.episodes > 0
      ? oldItem.inventory.episodes : await countVideosOne(dav, req.signal);
    const oldParts = oldItem?.inventory?.units || localParts(dav);
    const oldStats = req.probe ? oldStatsOf(dav) : null;
    log(`oldEps=${oldEps} oldParts=${oldParts}`);
    let target = transferTarget();
    if (!req.probe && !req.dryRun) {
      setStage('prepare-transfer');
      const mount = defaultMount();
      if (target.startsWith(`/${mount}/`)) target = target.slice(mount.length + 1);
      const parts = target.split('/').slice(1);
      if (!parts.length || parts.some((s) => !isDirectoryEntryName(s)) || !isDirectoryEntryName(mount)) {
        throw new Error('转存目标路径无效');
      }
      target += `/DSH-换片-${randomUUID()}`;
      const candidate = mount + target;
      const oldPath = normalizedDav(dav, mount);
      const newPath = candidate.toLowerCase();
      if (newPath === oldPath || newPath.startsWith(oldPath + '/')) {
        throw new Error('转存目录不能位于旧目录内');
      }
      if (idx.some((item) => item !== entry && normalizedDav(String(item.DavPath || ''), mount).startsWith(oldPath + '/'))) {
        throw new Error('旧目录包含其他已索引条目，无法安全清理');
      }
      req.signal?.throwIfAborted();
      const code = await davMkcol(candidate);
      if (code !== 201) throw new Error(`无法创建本轮转存目录 ${candidate}（HTTP ${code}）`);
      ownedDav = candidate;
      log(`created transfer directory ${ownedDav}`);
    }
    setStage('search');
    const tr = await runTool(
      nodeExe(),
      ['--experimental-strip-types', '--no-warnings', path.join(ROOT, 'apps/server/src/tools/transfer-cli.ts')],
      {
        cwd: ROOT,
        env: {
          TRANSFER_REQ: JSON.stringify({
            title,
            oldName: dav,
            oldTitle: title,
            oldEps,
            oldParts,
            target,
            dryRun: !!req.dryRun,
            probe: !!req.probe,
            ...(req.url ? { url: req.url } : {}),
            ...(req.pwd ? { pwd: req.pwd } : {}),
          }),
          TRANSFER_OUT: transferOut,
        },
        timeoutMs: 900_000,
        signal: req.signal,
        onLine: (line, stream) => {
          if (stream === 'err' && line.trim()) log('transfer stderr: ' + line.trim().slice(0, 500));
        },
      },
    );
    if (tr.aborted) {
      setStage('transfer');
      out.err = '已取消（转存进程被终止）';
      log('cancel transfer');
      return await finish();
    }
    if (!fs.existsSync(transferOut)) {
      setStage('search');
      out.err = '转存脚本没有输出（ego 或 node 可能没跑起来）';
      log('fail search: no output file');
      return await finish();
    }
    let res: any = {};
    try {
      res = JSON.parse(fs.readFileSync(transferOut, 'utf8').replace(/^\uFEFF/, ''));
    } catch (e: any) {
      setStage('search');
      out.err = '转存输出解析失败: ' + String(e?.message || e);
      log('fail search: bad json');
      return await finish();
    }
    if (req.probe && res.probe) {
      out.ok = true;
      setStage('probe');
      out.old = { ...res.old, ...(oldItem?.kind === '电影'
        ? { unit: '部', collected: oldItem.inventory?.units || 1 }
        : { unit: '集', collected: oldEps }) };
      if (oldStats && oldStats.n > 0) {
        const h = oldStats.maxH;
        out.old = { ...out.old as object, quality: h >= 2000 ? '4K' : h === 1080 ? '1080P' : `${h}p`, probeCount: oldStats.n };
      }
      out.cand = res.cand;
      out.top = res.top;
      out.cands = res.cands;
      log('ok probe');
      return done();
    }
    if (req.dryRun && res.dryRun) {
      out.ok = true;
      setStage('search-only');
      out.link = String(res.link?.text ?? res.link ?? '');
      out.detail = String(res.detail?.t ?? res.detail ?? '');
      log('ok search-only');
      return done();
    }

    // 3) 只核对本轮目录内的文件，避免把其它任务新增的资源认成本轮转存。
    setStage('transfer');
    if (!res.ok) {
      out.err = String(res.err || 'transfer failed');
      setStage(String(res.stage || 'transfer'));
      log('fail transfer: ' + out.err);
      return await finish();
    }
    setStage('organize');
    if (!ownedDav || res.path !== target || !Array.isArray(res.names) || !res.names.length ||
        !res.names.every(isDirectoryEntryName)) throw new Error('无法核对本轮转存的目标目录或文件名');
    const names = new Set<string>(res.names);
    let newDav = '';
    for (let i = 0; i < 12; i++) {
      req.signal?.throwIfAborted();
      const entries = await apiList('/' + ownedDav);
      const found = new Set(entries.map((entry) => entry.name));
      if (found.size === names.size && [...names].every((name) => found.has(name))) {
        newDav = entries.length === 1 && entries[0].dir ? `${ownedDav}/${entries[0].name}` : ownedDav;
        break;
      }
      await delay(800, undefined, { signal: req.signal });
    }
    if (!newDav) throw new Error('本轮转存目录的内容与转存结果不一致');
    out.newDav = newDav;
    log(`newDav=${newDav}`);

    // 5) 复核新目录里有视频
    setStage('verify');
    const scanned = req.completeCollection ? await scanVideosOneRetry(newDav, 8, req.signal) : null;
    const vc = scanned ? scanned.count : await countVideosOneRetry(newDav, 8, req.signal);
    out.files = vc;
    log(`verify files=${vc}`);
    if (vc <= 0) {
      setStage('verify');
      out.err = '新目录里没有视频文件，旧目录保留';
      log('fail verify: rollback new dir');
      return await finish();
    }

    if (scanned && oldItem) {
      setStage('collection');
      const problem = completionError(oldItem, newDav, scanned.videos);
      if (problem) {
        out.err = problem + '，旧目录保留';
        return await finish();
      }
    }

    // 5.5) G4 画质闸门：标题不可信（`【4K/1080】` 可能只有 1080p），一个目录还可能混两种画质；
    //      按「旧目录 probe 真值分布 vs 新区抽样/全量」比，高画质集数不许变少
    setStage('quality-gate');
    const oldS = oldStatsOf(dav);
    const newS = oldS.n > 0 ? await probeDirOf(newDav) : statsFrom([]);
    const peakBr = (s: DirStats) =>
      s.files.filter((f) => f.h === s.maxH).map((f) => f.br).sort((a, b) => b - a)[0] || 0;
    const verdict = judgeDist(oldS, newS, peakBr(oldS), peakBr(newS));
    out.quality = { ...verdict, probed: newS.files.length, mixed: newS.mixed };
    const allowDowngrade =
      req.allowDowngrade === undefined ? getSetting('allowDowngrade', false) : !!req.allowDowngrade;
    event('refresh.gate', {
      dav,
      newDav,
      block: verdict.block,
      reason: verdict.reason,
      warn: verdict.warn || '',
      oldMaxH: oldS.maxH,
      oldHi: oldS.hi,
      oldN: oldS.n,
      newMaxH: newS.maxH,
      newHi: newS.hi,
      newN: newS.n,
      probed: newS.files.length,
      sampled: newS.sampled,
      mixed: newS.mixed,
      allowDowngrade,
    });
    log(
      `quality old=${oldS.maxH}p hi=${oldS.hi}/${oldS.n} new=${newS.maxH}p hi=${newS.hi}/${newS.n} ` +
        `probed=${newS.files.length} mixed=${newS.mixed} block=${verdict.block} ${verdict.warn || verdict.reason}`,
    );
    if (oldS.n > 0 && newS.n > 0) {
      if (verdict.block) {
        if (allowDowngrade) {
          out.warn = `已放行画质降级：${verdict.reason}`;
        } else {
          setStage('quality-gate');
          out.err = `画质闸门拦截：${verdict.reason}，旧目录保留；确需降级请传 allowDowngrade=true`;
          log('fail quality-gate: rollback new dir');
          return await finish();
        }
      } else if (verdict.warn) {
        out.warn = verdict.warn;
      }
    } else {
      log(`quality skipped (oldN=${oldS.n}, newN=${newS.n})`);
    }

    // 6) 改索引 + 迁 key + 丢旧 net 条目：唯一入口在 db/writeops.ts。
    setStage('index');
    const sizeGB = await dirSizeGB(newDav);
    req.signal?.throwIfAborted();
    out.sizeGB = sizeGB;
    commitStarted = true;
    const mv = applyRefreshMove({ oldDav: dav, newDav, sizeGB });
    log(`index moved -> ${newDav} (sizeGB=${sizeGB})`);
    setStage('remap');
    log(`remap files=${JSON.stringify(mv.remap.files)} absent=${JSON.stringify(mv.remap.missing)}`);

    // 内容已换：被 remap 过的旧 net 条目已丢掉，让 enrich 按扫盘重建结构
    if (mv.droppedNet) log(`drop net entries=${mv.droppedNet} (dav/newDav)`);

    // 7) 重建库，并核对库里有新文件后再清理旧目录。
    setStage('rebuild');
    const rb = await runNode('rebuild.ts', {}, 900_000, [], req.signal);
    log(`rebuild exit=${rb.code}` + (rb.out ? ' out=' + rb.out.trim().slice(0, 500) : ''));
    if (rb.code !== 0) {
      out.err = 'rebuild 失败：' + (rb.err || rb.out || '').trim().slice(0, 300);
      setStage('rebuild');
      return await finish();
    }
    if (!queryDetail(newDav)?.files?.length) throw new Error('重建后库中没有新路径的视频');

    // 8.5) B4：新片入库后顺手 ffprobe（分辨率/帧率/HDR 真值），失败只记 warning
    setStage('probe');
    try {
      const pr = await runNode('probe-cli.ts', {}, 300_000, [`--dav=${newDav}`], req.signal);
      log(`probe exit=${pr.code}` + (pr.out ? ' out=' + pr.out.trim().slice(0, 300) : ''));
      const applied = applyProbes(newDav);
      log(`probe applied=${applied}`);
      if (pr.code !== 0) out.warn = [out.warn, `probe 失败：${(pr.err || pr.out || '').trim().slice(0, 200)}`].filter(Boolean).join('；');
    } catch (e: any) {
      out.warn = [out.warn, `probe 异常：${String(e?.message || e).slice(0, 200)}`].filter(Boolean).join('；');
      log('probe exception: ' + out.warn);
    }

    setStage('delete-old');
    const delCode = req.signal?.aborted ? null : await davDelete(dav);
    log(`delete old ${dav} -> ${delCode ?? 'cancelled'}`);
    if (delCode === null || ![200, 204, 404].includes(delCode)) {
      const reason = delCode === null ? '任务已取消' : `HTTP ${delCode}`;
      out.warn = [out.warn, `新资源已入库，旧目录 ${dav} 待清理（${reason}）`].filter(Boolean).join('；');
    }
    out.ok = true;
    setStage('done');
    log(`=== refresh done ${dav} -> ${newDav} files=${vc} sizeGB=${sizeGB}`);
    return await finish();
  } catch (e: any) {
    out.err = String(e?.message || e);
    log('exception: ' + out.err);
    return await finish();
  } finally {
    try { fs.unlinkSync(transferOut); } catch { /* 转存工具可能尚未生成输出 */ }
    running = false;
  }
}

function isDirectoryEntryName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value !== '.' && value !== '..' && !/[\\/]/.test(value);
}

function normalizedDav(dav: string, mount: string): string {
  const p = dav.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  return (p.startsWith('video/') || p === 'video' ? `${mount}/${p}` : p).toLowerCase();
}

/** 转存目标目录（设置页 transferTarget，多盘时形如 /ali/video） */
function transferTarget(): string {
  const v = String(getSetting('transferTarget', '/video') || '/video').trim();
  return v.startsWith('/') ? v.replace(/\/+$/, '') : '/' + v.replace(/\/+$/, '');
}
