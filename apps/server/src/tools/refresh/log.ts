/**
 * 换片用的日志（R4 第二刀：从 refresh.ts 抽出，openlist.ts 也要用）。
 * 全程追加到 `openlist/refresh.log`——补全验收要求留完整日志。
 */
import fs from 'node:fs';
import path from 'node:path';

export const OPENLIST = process.env.DSH_OPENLIST || 'D:/Others/AI-Skills/openlist';

export function logFile(): string {
  return path.join(OPENLIST, 'refresh.log');
}

export function log(m: string): void {
  const d = new Date();
  const p2 = (n: number) => String(n).padStart(2, '0');
  const ts = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
  const line = `[${ts}] ${m}`;
  try {
    fs.appendFileSync(logFile(), line + '\n', 'utf8');
  } catch {
    /* 日志失败不阻塞主流程 */
  }
}

/** 追加一行 stdout 日志（refresh-cli 直跑时看得到时间戳）。 */
export function logStdout(m: string): void {
  log(m);
  try {
    console.log(`[refresh] ${m}`);
  } catch {
    /* ignore */
  }
}
