/**
 * 路由入口校验的共用小工具。
 *
 * query 参数从 URL 取出来永远是字符串，不能直接交给 `validate` 做 number 校验；
 * 这里先按声明转成 number（转不动就留 NaN，由 `validate` 以 `xxx must be number` 报错），
 * 再统一走 `http/validate.ts`。400 响应形状与 refresh.ts 保持一致：
 * `{ok:false, error, field}`。
 *
 * 只服务于路由层，不改动 `http/validate.ts` 的语义。
 */
import type http from 'node:http';
import { validate, type Invalid, type Schema, type Validated } from '../http/validate.ts';

/** query 参数的取值方式：字符串 / 整数 / 数字 / 布尔开关 */
export type QueryKind = 'string' | 'int' | 'num' | 'flag';
export type QueryPlan = Record<string, QueryKind>;

/** 按 plan 从 URL 读 query；缺省或空串直接不放进对象（交给 schema 的 required/def 处理）。 */
export function readQuery(url: URL, plan: QueryPlan): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, kind] of Object.entries(plan)) {
    const raw = url.searchParams.get(key);
    if (raw === null || raw === '') continue;
    if (kind === 'string') { out[key] = raw; continue; }
    if (kind === 'flag') { out[key] = raw === '1' || raw === 'true'; continue; }
    const n = Number(raw.trim());
    // int 用 NaN 表达「不是正整数」；num 只拦非有限值
    out[key] = kind === 'int'
      ? (Number.isInteger(n) ? n : NaN)
      : (Number.isFinite(n) ? n : NaN);
  }
  return out;
}

/**
 * 严格解码 query 值：逐字符还原 percent-encoding 的字节，再用 fatal 的 UTF-8 解码器复验。
 *
 * `new URL().searchParams` 会把坏序列（`%E0%A4%A`、`%E0%A4`、`%FF`）静默替换成 U+FFFD，
 * 路由层只看得到替换后的字符串，于是坏编码被当成正常参数（返回 200）。这里在进 validate
 * 之前先按原始 query 校验，解不开就以 400 + field 拒绝，避免「非法输入 200」。
 */
function decodeQueryValue(raw: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '%') {
      const hex = raw.slice(i + 1, i + 3);
      if (!/^[0-9a-fA-F]{2}$/.test(hex)) throw new Error('bad percent-encoding');
      bytes.push(parseInt(hex, 16));
      i += 2;
    } else if (ch === '+') {
      bytes.push(0x20);
    } else {
      const cp = raw.codePointAt(i)!;
      const text = String.fromCodePoint(cp);
      for (const b of Buffer.from(text, 'utf8')) bytes.push(b);
      if (cp > 0xffff) i++;
    }
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes));
}

/** 返回第一个坏编码所在的字段名；全部合法则 null。 */
function badQueryEncoding(url: URL, plan: QueryPlan): string | null {
  if (!url.search) return null;
  for (const pair of url.search.slice(1).split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    const rawKey = eq < 0 ? pair : pair.slice(0, eq);
    const rawVal = eq < 0 ? '' : pair.slice(eq + 1);
    let key: string;
    try {
      key = decodeQueryValue(rawKey);
    } catch {
      return 'query';
    }
    // 只校验 schema 声明过的字段；未知参数保持原行为（忽略）
    if (!Object.prototype.hasOwnProperty.call(plan, key)) continue;
    try {
      decodeQueryValue(rawVal);
    } catch {
      return key;
    }
  }
  return null;
}

/** 读 query → validate；校验失败直接 400（带 field），调用方用 `ok` 判断。 */
export function checkQuery(url: URL, plan: QueryPlan, schema: Schema): Validated | Invalid {
  const bad = badQueryEncoding(url, plan);
  if (bad) return { ok: false, error: 'bad url encoding', field: bad };
  return validate(schema, readQuery(url, plan));
}

/** 统一 400 响应（与 refresh.ts 的 body 形状一致）。 */
export function sendInvalid(res: http.ServerResponse, v: Invalid): void {
  const body = JSON.stringify({ ok: false, error: v.error, field: v.field });
  res.writeHead(400, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

/** 只放行 http(s) 的绝对 URL（`url` 这类外部地址参数用）。 */
export function isHttpUrl(v: unknown): boolean {
  if (typeof v !== 'string' || !v) return false;
  try {
    const u = new URL(v);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}
