/**
 * A1：写接口鉴权。
 *
 * - 服务启动时读取 data/token（不存在就生成 32 字节 hex 并落盘）；
 * - 首页 HTML 由 serveStatic 内联 window.__DSH_TOKEN，前端所有请求带 X-DSH-Token；
 * - 服务端统一校验：本机回环（127.0.0.1 / ::1）豁免，其余来源必须带正确 token；
 * - 兼容旧头 X-Auth（mpv Lua 进度上报仍在用），但只作 token 别名，不再有“开关”。
 *
 * 进度侧双保险：Lua 打的是 127.0.0.1（回环豁免），且 `start.ts` 已把 data/token 写进
 * `%TEMP%\mpvplay-watch.txt` 的 `auth=` 行、Lua 用 X-Auth 带上；两者任一失效进度都还能写。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type http from 'node:http';
import { DATA_DIR } from './tools/paths.ts';

// 与库/快照同一个数据目录（DSH_DATA_DIR / DSH_ROOT 可覆盖），不再自己拼 ROOT/data
export const TOKEN_FILE = path.join(DATA_DIR, 'token');

let cached = '';

function readTokenFile(): string {
  try {
    const t = fs.readFileSync(TOKEN_FILE, 'utf8').replace(/^\uFEFF/, '').trim();
    if (t) return t;
  } catch {
    /* 首次运行 */
  }
  const t = crypto.randomBytes(32).toString('hex');
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(TOKEN_FILE, t + '\n', 'utf8');
  } catch {
    /* 落盘失败仍返回内存 token（重启会变，但服务可用） */
  }
  return t;
}

/** 当前进程的 token（懒加载，只读一次文件）。 */
export function getToken(): string {
  if (!cached) cached = process.env.DSH_AUTH_TOKEN || readTokenFile();
  return cached;
}

/** 仅供测试重置内存缓存。 */
export function resetTokenCache(): void {
  cached = '';
}

function isLoopback(req: http.IncomingMessage): boolean {
  const a = String(req.socket?.remoteAddress || '');
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}

function sameToken(got: string, want: string): boolean {
  if (!got || !want || got.length !== want.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(got, 'utf8'), Buffer.from(want, 'utf8'));
  } catch {
    return false;
  }
}

/**
 * 返回 true 表示放行；false 表示已写 401 响应。
 * 豁免顺序：回环地址 → X-DSH-Token → 旧头 X-Auth。
 */
export function requireAuth(req: http.IncomingMessage, res: http.ServerResponse): boolean {
  if (isLoopback(req)) return true;
  const want = getToken();
  const got = String(req.headers['x-dsh-token'] || req.headers['x-auth'] || '').trim();
  if (sameToken(got, want)) return true;
  res.writeHead(401, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(
    JSON.stringify({
      ok: false,
      error: got
        ? 'unauthorized: X-DSH-Token 不匹配（token 见服务器 data/token）'
        : 'unauthorized: 缺少 X-DSH-Token（非本机访问写接口需要首页注入的 token）',
    }),
  );
  return false;
}
