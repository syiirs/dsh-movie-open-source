/**
 * 路由入口参数校验：非法输入必须 400 且带 field（形状与 refresh.ts 一致）。
 *
 * 不碰数据库：所有用例都在校验阶段就被拦下，不会走到查询/写库。
 */
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { listRoute } from '../list.ts';
import { jobsRoute } from '../jobs.ts';
import { fetchPreviewRoute } from '../fetch.ts';
import { commentsRoute, introRoute } from '../write.ts';

function mockRes() {
  const res: any = {
    statusCode: 0,
    headers: {} as Record<string, unknown>,
    body: '',
    writeHead(code: number, headers?: Record<string, unknown>) {
      res.statusCode = code;
      Object.assign(res.headers, headers || {});
      return res;
    },
    end(chunk?: unknown) {
      res.body = chunk === undefined ? '' : String(chunk);
    },
  };
  return res;
}

function mockReq(method = 'GET', body?: unknown): any {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
  const req = Readable.from(chunks) as any;
  req.method = method;
  req.headers = {};
  return req;
}

function expectInvalid(res: any, field: string) {
  expect(res.statusCode).toBe(400);
  const parsed = JSON.parse(res.body);
  expect(parsed.ok).toBe(false);
  expect(parsed.field).toBe(field);
  expect(typeof parsed.error).toBe('string');
}

describe('route input validation', () => {
  it('GET /api/list：page 不是数字 → 400 field=page', () => {
    const res = mockRes();
    listRoute(mockReq(), res, new URL('http://x/api/list?page=abc'));
    expectInvalid(res, 'page');
  });

  it('GET /api/list：size 超过 200 → 400 field=size', () => {
    const res = mockRes();
    listRoute(mockReq(), res, new URL('http://x/api/list?size=201'));
    expectInvalid(res, 'size');
  });

  it('GET /api/jobs：limit=abc → 400 field=limit', () => {
    const res = mockRes();
    jobsRoute(mockReq(), res, new URL('http://x/api/jobs?limit=abc'));
    expectInvalid(res, 'limit');
  });

  it('POST /api/fetch/preview：缺 title → 400 field=title', async () => {
    const res = mockRes();
    await fetchPreviewRoute(mockReq('POST', {}), res);
    expectInvalid(res, 'title');
  });

  it('POST /api/intro：缺 dav → 400 field=dav', async () => {
    const res = mockRes();
    await introRoute(mockReq('POST', { start: 1, end: 2 }), res);
    expectInvalid(res, 'dav');
  });

  it('GET /api/comments：remote 只允许 0/1 → 400 field=remote', async () => {
    const res = mockRes();
    await commentsRoute(mockReq(), res, new URL('http://x/api/comments?title=x&remote=2'));
    expectInvalid(res, 'remote');
  });
});
