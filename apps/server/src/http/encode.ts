/**
 * HTTP 响应编码（零依赖）：gzip + ETag/304。
 *
 * 为什么要它：`/api/list?tab=net&size=60` 的 JSON 有 500+ KB（每部片都带全部文件和分组），
 * 局域网浏览时一首屏就要传半兆；`index.html` 单文件 155 KB 也是每次 no-store 重下。
 * 这里统一在响应出口做gzip，并给 GET 加 ETag，浏览器第二次直接 304。
 *
 * 只压缩「值得压缩」的正文：>= 1 KB、content-type 是 JSON/文本/SVG。
 * 关闭方式：环境变量 DSH_NO_COMPRESS=1。
 */
import http from 'node:http';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

export const MIN_BYTES = 1024;
const MIN_RATIO = 0.9; // 压缩后没小 10% 就不压
const COMPRESSIBLE = /^(?:application\/(?:json|javascript|xml)|text\/|image\/svg\+xml)/i;

export function isCompressible(contentType: string | undefined): boolean {
  return COMPRESSIBLE.test(String(contentType || ''));
}

/**
 * 解析 Accept-Encoding 的 q 值：`gzip;q=0` 表示明确拒绝，`*` 表示其余编码都接受。
 * 旧实现只做 `/\bgzip\b/`，会把 `gzip;q=0`、`x-gzip` 也当成支持，违反 RFC 9110。
 */
export function acceptsGzip(header: string | undefined): boolean {
  const raw = String(header || '');
  if (!raw) return false;
  let wildcard: number | null = null;
  let gzip: number | null = null;
  for (const part of raw.split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    let q = 1;
    for (const p of params) {
      const m = /^\s*q\s*=\s*([0-9.]+)\s*$/.exec(p);
      if (m) q = Number(m[1]);
    }
    if (!Number.isFinite(q)) q = 0;
    if (name === 'gzip' || name === 'x-gzip') gzip = Math.max(gzip ?? 0, q);
    else if (name === '*') wildcard = q;
  }
  // 显式写了 gzip 就以它为准（q=0 时不能再被 * 覆盖）；否则看 *
  if (gzip !== null) return gzip > 0;
  return wildcard !== null && wildcard > 0;
}

export function etagOf(body: Buffer): string {
  return '"' + crypto.createHash('sha1').update(body).digest('base64url').slice(0, 22) + '"';
}

export function ifNoneMatchHit(req: http.IncomingMessage, etag: string): boolean {
  const raw = String(req.headers['if-none-match'] || '');
  if (!raw) return false;
  return raw.split(',').some((t) => {
    const v = t.trim();
    return v === '*' || v === etag || v === 'W/' + etag;
  });
}

/** 已拿到完整正文时走这里：决定 304 / gzip / 原样，只写一次头。 */
export function sendEncoded(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  code: number,
  headers: Record<string, string | number>,
  body: Buffer,
  writeHead: (code: number, headers: Record<string, string | number>) => any = res.writeHead.bind(res),
  endFn: (chunk?: any) => any = res.end.bind(res),
) {
  const type = String(headers['Content-Type'] || '');
  const method = String(req.method || 'GET').toUpperCase();
  const isGet = method === 'GET' || method === 'HEAD';
  const out: Record<string, string | number> = { ...headers };
  delete out['Content-Length'];

  if (isGet && body.length > 0) out.ETag = etagOf(body);
  if (acceptsGzip(req.headers['accept-encoding'])) out.Vary = 'Accept-Encoding';

  // 路由里写 no-store 的接口其实是「数据会变、但可以用 ETag 复验」，改成 no-cache 才有 304
  if (isGet && String(out['Cache-Control'] || '') === 'no-store' && body.length >= MIN_BYTES) {
    out['Cache-Control'] = 'no-cache';
  }

  if (isGet && out.ETag && ifNoneMatchHit(req, String(out.ETag))) {
    writeHead(304, out);
    endFn();
    return;
  }

  const noCompress = process.env.DSH_NO_COMPRESS === '1';
  if (!noCompress && body.length >= MIN_BYTES && isCompressible(type) && acceptsGzip(req.headers['accept-encoding'])) {
    const gz = zlib.gzipSync(body, { level: 6 });
    if (gz.length < body.length * MIN_RATIO) {
      out['Content-Encoding'] = 'gzip';
      out['Content-Length'] = gz.length;
      writeHead(code, out);
      endFn(gz);
      return;
    }
  }

  out['Content-Length'] = body.length;
  writeHead(code, out);
  endFn(body);
}

/**
 * 装到 ServerResponse 上：拦 writeHead/write/end，攒出完整正文后统一走 sendEncoded。
 * 只给 `/api/*` 这类「一次性写 JSON」的响应用；流式响应（静态文件、图片）不要装。
 */
export function encodingMiddleware(req: http.IncomingMessage, res: http.ServerResponse) {
  const chunks: Buffer[] = [];
  let status = 200;
  let headers: Record<string, string | number> = {};
  const realWriteHead = res.writeHead.bind(res) as any;
  const realEnd = res.end.bind(res) as any;

  res.writeHead = ((code: number, hdrs?: any) => {
    status = Number(code) || 200;
    if (hdrs && typeof hdrs === 'object') headers = { ...headers, ...hdrs };
    return res;
  }) as any;

  res.write = ((chunk: any) => {
    if (chunk != null) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    return true;
  }) as any;

  res.end = ((chunk?: any) => {
    if (chunk != null && typeof chunk !== 'function') {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
    const body = chunks.length ? Buffer.concat(chunks) : Buffer.alloc(0);
    sendEncoded(req, res, status || res.statusCode || 200, headers, body, realWriteHead, realEnd);
    return res;
  }) as any;

  return () => realEnd();
}
