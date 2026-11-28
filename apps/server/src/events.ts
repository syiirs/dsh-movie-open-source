/**
 * 结构化事件日志（P1）：`logs/events.jsonl`，一行一个 JSON。
 *
 * 换片/画质闸门/备份这些「会动真实网盘」的动作，事后要能复盘：
 * 当时给了哪些候选、评分多少、闸门怎么判的、花了多久。stdout 日志会被轮转和覆盖，
 * 这里只落关键字段，便于 grep 与二次分析。
 */
import fs from 'node:fs';
import path from 'node:path';

let dir = '';

export function initEvents(logDir: string): void {
  dir = logDir;
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    /* 目录建不了就不落盘 */
  }
}

/**
 * 追加一条事件；写失败静默（日志不能影响主流程）。
 *
 * `kind` 放在展开之后：事件名是查询主键，绝不能被 payload 里的同名字段覆盖
 * （jobs.ts 曾经把作业类型也叫 kind 传进来，写出的事件全变成 "refresh"）。
 * payload 里要记作业类型请用 `jobKind`。
 */
export function event(kind: string, data: Record<string, unknown> = {}): void {
  if (!dir) return;
  const line = JSON.stringify({ at: new Date().toISOString(), ...data, kind });
  try {
    fs.appendFileSync(path.join(dir, 'events.jsonl'), line + '\n', 'utf8');
  } catch {
    /* 忽略 */
  }
}
