// E1：访问日志 + 错误日志（本地文件，按大小轮转，DSH_ACCESS_LOG=0 关闭）
import fs from 'node:fs';
import path from 'node:path';

const MAX_BYTES = 8 * 1024 * 1024;      // 单文件上限，超过就挪成 .1 重开
let dir = '';
let cur = '';
let written = 0;
const enabled = process.env.DSH_ACCESS_LOG !== '0';

function open(name: string): string {
  const file = path.join(dir, name);
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const st = fs.statSync(file, { throwIfNoEntry: false });
    if (st && st.size > MAX_BYTES) {
      const old = file + '.1';
      try { fs.rmSync(old, { force: true }); } catch { /* ignore */ }
      fs.renameSync(file, old);
    }
    written = fs.existsSync(file) ? fs.statSync(file).size : 0;
  } catch { /* 日志失败不影响业务 */ }
  return file;
}

/** 指定日志目录（默认 <repo>/logs），服务启动时调一次 */
export function initLogs(logDir: string): void {
  if (!enabled) return;
  dir = logDir;
  cur = open('access.log');
  open('error.log');
}

function append(file: string, line: string): void {
  if (!enabled || !dir) return;
  const buf = Buffer.from(line + '\n', 'utf8');
  try {
    fs.appendFileSync(file, buf);
    if (file === cur) {
      written += buf.length;
      if (written > MAX_BYTES) cur = open('access.log');
    }
  } catch { /* ignore */ }
}

export type AccessInfo = {
  method: string;
  path: string;
  status: number;
  ms: number;
  ip: string;
  bytes?: number;
  ua?: string;
};

/** 访问日志：一行一条，制表符分隔（方便 awk / Excel） */
export function accessLog(info: AccessInfo): void {
  const ts = new Date().toISOString();
  append(cur, [ts, info.ip, info.method, info.path, info.status, `${info.ms}ms`, `${info.bytes ?? '-'}B`, info.ua || '-'].join('\t'));
}

/** 错误日志：带堆栈，用于 500 与启动异常 */
export function errorLog(where: string, err: unknown): void {
  if (!enabled || !dir) return;
  const ts = new Date().toISOString();
  const e = err as any;
  const text = e?.stack ? String(e.stack) : String(e?.message || e);
  append(path.join(dir, 'error.log'), `[${ts}] ${where}\n${text}\n`);
}
