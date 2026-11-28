import type http from 'node:http';
import { searchAll, type ListQuery } from '../db/index.ts';
import type { Schema } from '../http/validate.ts';
import { checkQuery, sendInvalid, type QueryPlan } from './route-input.ts';
import { LIST_FILTER_PLAN, LIST_FILTER_SCHEMA } from './list.ts';

const QUERY_PLAN: QueryPlan = { ...LIST_FILTER_PLAN, q: 'string', limit: 'int' };

/** q 只做长度上限（空 q 仍是合法请求，返回空列表）；limit 1..50。 */
const QUERY_SCHEMA: Schema = {
  ...LIST_FILTER_SCHEMA,
  q: { type: 'string', trim: true, max: 200 },
  limit: { type: 'number', min: 1, max: 50, def: 20 },
};

/** GET /api/search?q=xxx&limit=20 —— FTS5 跨网盘/全网。 */
export function searchRoute(_req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  const v = checkQuery(url, QUERY_PLAN, QUERY_SCHEMA);
  if (!v.ok) { sendInvalid(res, v); return; }

  const q = String(v.value.q || '');
  const limit = Number(v.value.limit);
  const t0 = Date.now();
  const out = searchAll(q, limit, v.value as ListQuery);
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify({ ok: true, q, ms: Date.now() - t0, net: out.net, all: out.all }));
}
