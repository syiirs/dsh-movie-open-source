/**
 * 响应编码回归：gzip 只在「够大 + 可压 + 客户端支持」时启用，ETag/304 只对 GET 生效，
 * 状态码与小正文必须原样保留（否则会悄悄改掉接口语义）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import zlib from 'node:zlib';
import { MIN_BYTES, encodingMiddleware, sendEncoded } from '../encode.ts';

const BIG = JSON.stringify({ ok: true, items: Array.from({ length: 200 }, (_, i) => ({ dav: `video/片${i}`, n: i, path: `video/片${i}/a.mkv` })) });

let server: http.Server;
let base = '';

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://x');
    encodingMiddleware(req, res);
    if (url.pathname === '/api/big') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(BIG);
      return;
    }
    if (url.pathname === '/api/small') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('{"ok":true}');
      return;
    }
    if (url.pathname === '/api/png') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(Buffer.alloc(4096, 7));
      return;
    }
    if (url.pathname === '/api/missing') {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: false, error: 'x'.repeat(2000) }));
      return;
    }
    if (url.pathname === '/html') {
      sendEncoded(req, res, 200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }, Buffer.from('<html>' + 'a'.repeat(5000) + '</html>'));
      return;
    }
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('nope');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

describe('encodingMiddleware', () => {
  it('大 JSON + 客户端支持 gzip → 压缩（Content-Length 变小，正文解压后与原数据一致）', async () => {
    const r = await fetch(base + '/api/big', { headers: { 'Accept-Encoding': 'gzip' } });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-encoding')).toBe('gzip');
    expect(r.headers.get('vary')).toContain('Accept-Encoding');
    expect(r.headers.get('etag')).toBeTruthy();
    // fetch 会自动解压，所以正文仍是原文；压缩效果看 Content-Length（线上传输字节数）
    const wire = Number(r.headers.get('content-length'));
    expect(wire).toBeGreaterThan(0);
    expect(wire).toBeLessThan(Buffer.byteLength(BIG) * 0.5);
    const body = Buffer.from(await r.arrayBuffer());
    expect(body.toString('utf8')).toBe(BIG);
    expect(zlib.gunzipSync(zlib.gzipSync(body)).toString('utf8')).toBe(BIG);
  });

  it('no-store 的 GET 大响应改成 no-cache，才有条件请求', async () => {
    const r = await fetch(base + '/api/big');
    expect(r.headers.get('cache-control')).toBe('no-cache');
  });

  it('同一 ETag 回传 → 304 且无正文', async () => {
    const first = await fetch(base + '/api/big');
    const etag = first.headers.get('etag')!;
    await first.arrayBuffer();
    const second = await fetch(base + '/api/big', { headers: { 'If-None-Match': etag } });
    expect(second.status).toBe(304);
    expect((await second.arrayBuffer()).byteLength).toBe(0);
  });

  it('小正文（<1KB）不压缩，Content-Length 正确', async () => {
    const r = await fetch(base + '/api/small', { headers: { 'Accept-Encoding': 'gzip' } });
    expect(r.headers.get('content-encoding')).toBeNull();
    expect(await r.text()).toBe('{"ok":true}');
    expect(Number(r.headers.get('content-length'))).toBeLessThan(MIN_BYTES);
  });

  it('客户端不接受 gzip → 不压缩', async () => {
    const r = await fetch(base + '/api/big', { headers: { 'Accept-Encoding': 'identity' } });
    expect(r.headers.get('content-encoding')).toBeNull();
    expect(await r.text()).toBe(BIG);
  });

  it('gzip;q=0 表示明确拒绝 → 不压缩（q 值不能只看出现）', async () => {
    const r = await fetch(base + '/api/big', { headers: { 'Accept-Encoding': 'gzip;q=0, identity' } });
    expect(r.headers.get('content-encoding')).toBeNull();
    expect(await r.text()).toBe(BIG);
  });

  it('Accept-Encoding: * → 允许 gzip', async () => {
    const r = await fetch(base + '/api/big', { headers: { 'Accept-Encoding': '*' } });
    expect(r.headers.get('content-encoding')).toBe('gzip');
    await r.arrayBuffer();
  });

  it('非文本 content-type 不压缩（图片）', async () => {
    const r = await fetch(base + '/api/png', { headers: { 'Accept-Encoding': 'gzip' } });
    expect(r.headers.get('content-encoding')).toBeNull();
    expect((await r.arrayBuffer()).byteLength).toBe(4096);
  });

  it('状态码原样透传（404 不被吞成 200）', async () => {
    const r = await fetch(base + '/api/missing');
    expect(r.status).toBe(404);
    expect((await r.json()).ok).toBe(false);
  });

  it('sendEncoded 直接发 HTML 也能压 + 304', async () => {
    const r = await fetch(base + '/html', { headers: { 'Accept-Encoding': 'gzip' } });
    expect(r.headers.get('content-encoding')).toBe('gzip');
    const etag = r.headers.get('etag')!;
    await r.arrayBuffer();
    const again = await fetch(base + '/html', { headers: { 'If-None-Match': etag } });
    expect(again.status).toBe(304);
  });
});
