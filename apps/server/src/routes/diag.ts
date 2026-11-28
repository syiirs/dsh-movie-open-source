// F3：health 面板的后端数据（诊断用，只读）
import type http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { DB_PATH, stats } from '../db/index.ts';
import { LOG_DIR } from '../tools/paths.ts';

/** 读日志尾部若干行（文件不存在返回空） */
function tail(file: string, lines: number): string[] {
  try {
    const st = fs.statSync(file, { throwIfNoEntry: false });
    if (!st || !st.isFile()) return [];
    // 只读尾部 64 KB，避免大日志全量加载
    const size = Math.min(st.size, 64 * 1024);
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(size);
    try {
      fs.readSync(fd, buf, 0, size, Math.max(0, st.size - size));
    } finally {
      fs.closeSync(fd);
    }
    return buf.toString('utf8').split(/\r?\n/).filter(Boolean).slice(-lines);
  } catch {
    return [];
  }
}


/** F2：看门狗告警文件（不存在=无告警） */
function readAlert(file: string): string | null {
  try {
    const st = fs.statSync(file, { throwIfNoEntry: false });
    if (!st || !st.isFile()) return null;
    return fs.readFileSync(file, 'utf8').trim() || null;
  } catch {
    return null;
  }
}

export function diagRoute(_req: http.IncomingMessage, res: http.ServerResponse) {
  const logDir = LOG_DIR;
  let dbSizeMB = 0;
  let counts: any = null;
  let error: string | null = null;
  try {
    counts = stats();
    const st = fs.statSync(DB_PATH, { throwIfNoEntry: false });
    dbSizeMB = st ? Math.round((st.size / 1024 / 1024) * 10) / 10 : 0;
  } catch (e: any) {
    error = String(e?.message || e);
  }
  const body = {
    ok: !error,
    error,
    db: DB_PATH,
    dbSizeMB,
    counts,
    logs: {
      access: tail(path.join(logDir, 'access.log'), 20),
      errors: tail(path.join(logDir, 'error.log'), 10),
    },
    /** F2：看门狗连续失败时写的告警（恢复正常自动删除） */
    alert: readAlert(path.join(logDir, 'ALERT.txt')),
  };
  res.writeHead(error ? 500 : 200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}
