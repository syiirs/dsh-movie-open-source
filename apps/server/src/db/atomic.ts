import fs from 'node:fs';
import path from 'node:path';

/**
 * 全仓唯一的落盘原语（注意：`db/write.ts` 是写接口业务层，别混淆）。
 *
 * 为什么要有这一层：`data/*.json` 是权威层，而写它的地方原本散在
 * store / enrich / scan / merge-all / probe / progress / intro 七八个脚本里，
 * 每个都自己拼 tmp 名、自己 rename、有的还忘记 `mkdir`。
 * 结果就是这类事故：tmp 残留、写一半的 JSON、BOM 把 JSON.parse 打崩、
 * 以及「改了一份没改另一份」。
 *
 * 约定：**凡是要落盘的 JSON/文本，一律走本文件**
 * （`writeJson` / `writeText` / `updateJson`），不要在别处直接 `writeFileSync`。
 * 例外只有三类：二进制缓存（img）、诊断产物（_validate/_report/_reconcile）、
 * 以及跨进程通信的临时文件（TRANSFER_OUT、写锁定标记），
 * 白名单在 `__tests__/atomic.test.ts`。
 */

/** 16MB：超过这个体积就别整文件读进内存了 */
export const MAX_JSON_BYTES = 16 * 1024 * 1024;

/** 读 JSON，容忍 BOM / 空文件 / 坏 JSON（一律回退默认值，绝不抛）。 */
export function readJsonSafe<T>(file: string, dflt: T): T {
  try {
    if (!fs.existsSync(file)) return dflt;
    if (fs.statSync(file).size > MAX_JSON_BYTES) return dflt;
    const txt = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    if (!txt.trim()) return dflt;
    return JSON.parse(txt) as T;
  } catch {
    return dflt;
  }
}

/**
 * 原子写：同目录 tmp → 写 → rename。
 * `verify=true` 时回读比对（`.json` 还会 parse 一次），不一致直接抛。
 */
export function writeAtomic(file: string, text: string, verify = true): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
  try {
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* 可能已 rename */ }
    throw e;
  }
  if (!verify) return;
  const after = fs.readFileSync(file, 'utf8');
  if (after !== text) throw new Error(`写入校验失败：${path.basename(file)}`);
  if (/\.json$/i.test(file)) JSON.parse(after.replace(/^\uFEFF/, ''));
}

/** 写 JSON；`pretty` 时按 1 空格缩进（和 data/ 里现有文件一致）。 */
export function writeJson(file: string, value: unknown, pretty = false): void {
  writeAtomic(file, JSON.stringify(value, null, pretty ? 1 : 0));
}

/** 写纯文本（jsonl 等），同样走原子路径；统一 LF。 */
export function writeText(file: string, text: string): void {
  writeAtomic(file, text.replace(/\r\n/g, '\n'));
}

/**
 * 读—改—写。`fn` 抛错时文件保持原样（不会写半截）。
 * 返回写入后的值，方便调用方打日志。
 */
export function updateJson<T>(file: string, dflt: T, fn: (cur: T) => T): T {
  const next = fn(readJsonSafe<T>(file, dflt));
  writeJson(file, next);
  return next;
}

/** 追加一行 JSON（事件日志一类），不做原子替换，所以单独一个函数。 */
export function appendJsonl(file: string, obj: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(obj) + '\n', 'utf8');
}
