/**
 * B2：百度网盘 cookie 罐（分享转存用）。
 *
 * 来源：ego 浏览器已登录 pan.baidu.com 的会话，用 CDP `Network.getAllCookies` 导出，
 * 可由用户配置的导出脚本保存为一行 `k=v; k=v ...`。
 * 文件默认 `OPENLIST/baidu_cookie.txt`，可用 BAIDU_COOKIE_FILE 覆盖；
 * 也可以直接把整行 cookie 放进环境变量 BAIDU_COOKIE（优先级最高）。
 *
 * 注入方式之所以是 cookie 而不是 OAuth：`share/transfer` 只认浏览器会话 cookie
 * （BDUSS/STOKEN/BDCLND + verify 返回的 sekey），OpenList 的 access_token 走不通。
 */

import fs from 'node:fs';
import path from 'node:path';
import { getSetting } from '../../settings.ts';

const OPENLIST = process.env.DSH_OPENLIST || 'D:/Others/AI-Skills/openlist';

export const COOKIE_FILE = process.env.BAIDU_COOKIE_FILE || path.join(OPENLIST, 'baidu_cookie.txt');

/** 导出脚本位置（ego 运行时；由 `ego-browser nodejs -e "await import('file:///…')"` 跑） */
export const DUMP_SCRIPT = process.env.BAIDU_COOKIE_DUMP || path.join(OPENLIST, 'export-cookie.mjs');

export type CookieJar = Map<string, string>;

export function parseCookieHeader(raw: string): CookieJar {
  const jar: CookieJar = new Map();
  for (const part of String(raw || '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) jar.set(k, v);
  }
  return jar;
}

export function cookieHeader(jar: CookieJar): string {
  return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
}

/** 读 cookie：环境变量 > 文件；不存在的报错里带导出命令 */
export function loadCookieJar(file = COOKIE_FILE): CookieJar {
  const env = String(getSetting('baiduTransferCookie', process.env.BAIDU_COOKIE || '')).trim();
  if (env) {
    const jar = parseCookieHeader(env);
    if (!jar.has('BDUSS')) throw new Error('配置的百度转存 Cookie 里没有 BDUSS');
    return jar;
  }
  if (!fs.existsSync(file)) {
    throw new Error(`缺少百度 cookie 文件 ${file}（用 ego 导出：ego-browser nodejs -e "await import('file:///${dumpScriptUrl()}')"）`);
  }
  const jar = parseCookieHeader(fs.readFileSync(file, 'utf8'));
  if (!jar.has('BDUSS')) throw new Error(`${file} 里没有 BDUSS，重新导出`);
  return jar;
}

export function dumpScriptUrl(): string {
  return DUMP_SCRIPT.replace(/\\/g, '/');
}

export function saveCookieJar(jar: CookieJar, file = COOKIE_FILE): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, cookieHeader(jar), 'utf8');
}

/** 吸收响应的 Set-Cookie（BDCLND 等由服务端下发） */
export function absorbSetCookie(jar: CookieJar, res: Response): void {
  const anyHeaders = res.headers as unknown as { getSetCookie?: () => string[] };
  const raw = typeof anyHeaders.getSetCookie === 'function' ? anyHeaders.getSetCookie() : [];
  for (const line of raw) {
    const kv = line.split(';')[0] || '';
    const i = kv.indexOf('=');
    if (i <= 0) continue;
    const k = kv.slice(0, i).trim();
    const v = kv.slice(i + 1).trim();
    if (k) jar.set(k, v);
  }
}
