/**
 * 换片流程的「本地状态 / 网盘画质」层（R4 拆分第一刀，从 refresh.ts 抽出）。
 *
 * 这里的函数不需要 refresh 的闭包状态（out / setStage / log），也不发网盘写请求，
 * 只读 `data/*.json` 与 WebDAV 目录列表；抽出来之后可以单独测（root 可注入）。
 *
 * 对应原 refresh.ts:123-223 的同名函数，行为逐字保持不变。
 */
import fs from 'node:fs';
import path from 'node:path';
import { getSetting } from '../../settings.ts';
import { listDav } from '../dav.ts';
import { dropNetEntries as dropNetIn } from '../../db/writeops.ts';
import { probeOne, mapLimit } from '../probe-one.ts';
import { MAX_PROBE, statsFrom, type DirStats, type ProbePoint } from '../transfer/quality-gate.ts';
import { dataDirOf } from '../paths.ts';

export const ROOT = process.env.DSH_ROOT || 'D:/Others/AI-Skills/dsh-movie';

function readJson(file: string): any {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

/**
 * 本地这条有几组（part/season）。读 data/net.json（权威层的投影，rebuild 前也是当前值），
 * 找不到就当 1 组（单部），保证单部行为与以前完全一致。
 */
export function localParts(dav: string, root: string = ROOT): number {
  try {
    const raw = readJson(path.join(dataDirOf(root), 'net.json'));
    const arr: any[] = Array.isArray(raw) ? raw : raw?.items || [];
    const hit = arr.find((e) => String(e?.dav ?? '') === dav);
    const n = Array.isArray(hit?.groups) ? hit.groups.length : 0;
    return n > 0 ? n : 1;
  } catch {
    return 1;
  }
}

/**
 * 内容已被换掉（旧目录删了、新目录就是新片源）时，把 net.json 里这些 dav 的条目删掉，
 * 让 enrich 走「全新条目」分支、按扫盘结果重写 files/groups/sizeGB。
 * 不删的话：remapDav 已经把旧条目的 dav 改成新 dav，enrich 会认为「旧结构仍然有效」
 * （enrich-cli.ts:197 的设计：结构以旧数据为准），于是新条目挂着旧文件名和旧体积。
 *
 * 实现已搬到 `db/writeops.ts`（R1：改 data/*.json 的业务写只有一个入口），这里保留旧签名。
 */
export function dropNetEntries(davs: string[], root: string = ROOT): number {
  return dropNetIn(davs, dataDirOf(root));
}

export const VIDEO_EXT_RE = /\.(mkv|mp4|m2ts|ts|avi|mov|m4v|wmv|flv|rmvb|webm)$/i;

/**
 * 旧目录的实测画质分布：`data/probe.json` 里该 dav 下每个有真值的文件都算一点。
 * 没有真值就返回空统计，调用方据此跳过闸门（宁可不拦，也不误拦）。
 */
export function oldStatsOf(dav: string, root: string = ROOT): DirStats {
  try {
    const raw = readJson(path.join(dataDirOf(root), 'probe.json'));
    const pre = dav.replace(/\/+$/, '') + '/';
    const pts: ProbePoint[] = [];
    for (const [k, v] of Object.entries(raw || {})) {
      if (!k.startsWith(pre)) continue;
      const p = v as { h?: number; br?: number };
      const h = Number(p?.h) || 0;
      if (h > 0) pts.push({ path: k, h, br: Number(p?.br) || 0 });
    }
    return statsFrom(pts);
  } catch {
    return statsFrom([]);
  }
}

/** 并发探测量：WebDAV 上一集 3s 左右，6 路并发既够快又不会把 OpenList 打满 */
export function probeConc(): number {
  const v = getSetting('probeConc', Number(process.env.DSH_PROBE_CONC || 6));
  return Math.max(1, Math.min(16, Math.floor(Number(v) || 6)));
}
/** @deprecated 保留给测试/脚本的静态值，运行时请用 probeConc() */
export const PROBE_CONC = 6;

/** 抽样点数（首/中/末）：一致就直接判，出现差异才全量补探 */
export const SAMPLE_POINTS = 3;

/**
 * 新目录的画质分布。
 * 先**并发**探首/中/末三点（sampled=true）：高度一致就直接返回，均匀目录不必全量探；
 * 一旦出现两种高度，说明是混合画质目录，才补探到 MAX_PROBE（≤MAX_PROBE 时即全量，sampled=false）。
 * 并发 + 抽样一起用：10 集从串行 32s 降到 4s 左右，最坏（混合）也在 10s 上下。
 */
export async function probeDirOf(dav: string): Promise<DirStats> {
  const entries = await listDav(dav);
  const vids = entries
    .filter((e) => !e.dir && VIDEO_EXT_RE.test(e.name))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((e) => e.path);
  if (vids.length === 0) return statsFrom([]);

  const probePaths = async (ps: string[]): Promise<ProbePoint[]> => {
    const rs = await mapLimit(ps, probeConc(), (p) => probeOne(p));
    return ps.map((p, i) => ({ path: p, h: Number(rs[i]?.h) || 0, br: Number(rs[i]?.br) || 0 }));
  };

  // 文件本来就少：直接全量，拿到精确值
  if (vids.length <= SAMPLE_POINTS) return statsFrom(await probePaths(vids), false);

  const idx = Array.from(new Set([0, Math.floor((vids.length - 1) / 2), vids.length - 1]));
  const sample = await probePaths(idx.map((i) => vids[i]));
  const hs = new Set(sample.filter((x) => x.h > 0).map((x) => x.h));
  if (hs.size <= 1) return statsFrom(sample, true);

  // 混合画质：补探其余文件（≤MAX_PROBE 时得到精确分布）
  const done = new Set(sample.map((p) => p.path));
  const more = await probePaths(vids.slice(0, MAX_PROBE).filter((p) => !done.has(p)));
  return statsFrom([...sample, ...more], vids.length > MAX_PROBE);
}
