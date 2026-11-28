/**
 * 写路径一致性（P0）：JSON 是权威层，库是派生。
 *
 * 现有写接口是「单事务写库 → 导出快照」，两件事之间进程若被杀，库就比 JSON 新。
 * 这里不去反转写路径（那要重写所有写接口，收益不抵风险），而是：
 *   1. 写之前落一个 `.write-pending.json` 标记；
 *   2. 快照导出成功后清掉；
 *   3. 启动时若发现「标记还在」或「库/JSON 计数对不上」，直接从 JSON 重建派生库自愈。
 * 结果：崩溃后不会带着一份分叉的库继续跑，最坏只是启动慢 2-3 秒。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const MARK_NAME = '.write-pending.json';

export function markPath(dir: string): string {
  return path.join(dir, MARK_NAME);
}

/** 写操作开始（调用方在临界区入口调用）。失败不影响正常写入。 */
export function markWrite(dir: string, op: string, dav?: string): void {
  try {
    fs.writeFileSync(markPath(dir), JSON.stringify({ op, dav: dav || '', at: new Date().toISOString() }), 'utf8');
  } catch {
    /* 标记只是护栏，写不了就算了 */
  }
}

/** 快照导出成功之后清标记。 */
export function clearMark(dir: string): void {
  try {
    fs.rmSync(markPath(dir), { force: true });
  } catch {
    /* 已经没了 */
  }
}

function jsonLen(dir: string, name: string): number | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8').replace(/^\uFEFF/, ''));
    if (Array.isArray(raw)) return raw.length;
    if (raw && typeof raw === 'object') return Object.keys(raw).length;
    return null;
  } catch {
    return null;
  }
}

export interface DriftReport {
  drift: boolean;
  why: string;
  counts: { titles: number; allItems: number };
  files: { net: number | null; all: number | null };
}

/**
 * 库与 JSON 是否分叉。计数取不到（文件缺/坏）时按「不分叉」处理，避免误重建。
 * @param counts 库里 titles / all_items 的行数
 */
export function detectDrift(dir: string, counts: { titles: number; allItems: number }): DriftReport {
  const net = jsonLen(dir, 'net.json');
  const all = jsonLen(dir, 'all.json');
  const base: DriftReport = { drift: false, why: '', counts, files: { net, all } };

  if (fs.existsSync(markPath(dir))) {
    let op = '';
    try {
      op = String(JSON.parse(fs.readFileSync(markPath(dir), 'utf8'))?.op || '');
    } catch {
      /* 标记文件本身坏了也照样处理 */
    }
    return { ...base, drift: true, why: `上次写入未完成（${op || '未知写操作'}）` };
  }
  if (net !== null && net !== counts.titles) {
    return { ...base, drift: true, why: `net.json 有 ${net} 条，库 titles 有 ${counts.titles} 条` };
  }
  if (all !== null && all !== counts.allItems) {
    return { ...base, drift: true, why: `all.json 有 ${all} 条，库 all_items 有 ${counts.allItems} 条` };
  }
  return base;
}

export interface RecoverResult {
  ran: boolean;
  ok: boolean;
  ms: number;
  err?: string;
}

/**
 * 从 JSON 重建派生库（`rebuild.ts --skip-scan`：不重新扫盘，因为 JSON 就是权威）。
 * 用 spawnSync 而不是 import：rebuild.ts 是脚本，导进来会直接执行并 process.exit。
 */
export function rebuildFromJson(root: string): RecoverResult {
  const t0 = Date.now();
  const r = spawnSync(
    process.execPath,
    ['--experimental-strip-types', '--no-warnings', path.join(root, 'apps/server/src/tools/rebuild.ts'), '--skip-scan'],
    { cwd: root, encoding: 'utf8' },
  );
  const ms = Date.now() - t0;
  if (r.status === 0) return { ran: true, ok: true, ms };
  const tail = String(r.stderr || r.stdout || '').trim().split('\n').slice(-3).join(' | ');
  return { ran: true, ok: false, ms, err: tail || `exit ${r.status}` };
}
