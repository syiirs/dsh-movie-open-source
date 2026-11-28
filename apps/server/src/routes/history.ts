import type http from 'node:http';
import { recentHistory } from '../db/index.ts';
import type { Schema } from '../http/validate.ts';
import { checkQuery, sendInvalid, type QueryPlan } from './route-input.ts';

const QUERY_PLAN: QueryPlan = { limit: 'int' };

const QUERY_SCHEMA: Schema = {
  limit: { type: 'number', min: 1, max: 30, def: 12 },
};

/** GET /api/history?limit=12 —— 最近播放（标题 + 进度）。 */
export function historyRoute(_req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  const v = checkQuery(url, QUERY_PLAN, QUERY_SCHEMA);
  if (!v.ok) { sendInvalid(res, v); return; }

  const items = recentHistory(Number(v.value.limit));
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify({ ok: true, items }));
}
