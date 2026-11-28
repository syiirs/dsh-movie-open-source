import type { IncomingMessage, ServerResponse } from 'node:http';
import { searchCovers } from '../tmdb.ts';
import type { Schema } from '../http/validate.ts';
import { checkQuery, sendInvalid, type QueryPlan } from './route-input.ts';

const QUERY_PLAN: QueryPlan = { title: 'string', year: 'int', kind: 'string' };
const QUERY_SCHEMA: Schema = {
  title: { type: 'string', required: true, trim: true, min: 1, max: 200 },
  year: { type: 'number', min: 1888, max: 2200 },
  kind: { type: 'string', trim: true, max: 16, def: '剧集' },
};

/** GET /api/covers?title=&year=&kind=  改名弹窗用：返回候选海报 */
export async function coversRoute(_req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const v = checkQuery(url, QUERY_PLAN, QUERY_SCHEMA);
  if (!v.ok) { sendInvalid(res, v); return; }
  const title = String(v.value.title);
  const year = v.value.year === undefined ? undefined : Number(v.value.year);
  const kind = String(v.value.kind);
  let items = await searchCovers(title, year, kind);
  // 中文译名常常只在另一类型下能搜到（例：《家弑服务》原名被误判成剧集）
  if (!items.length) {
    const other = kind === '电影' ? '剧集' : '电影';
    items = await searchCovers(title, year, other);
  }
  const body = JSON.stringify({ ok: true, items });
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}
