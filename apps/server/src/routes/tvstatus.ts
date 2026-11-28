import type http from 'node:http';
import { tvInfo } from '../tmdb.ts';
import { namedSeason } from '../../../../packages/shared/src/media.ts';
import type { Schema } from '../http/validate.ts';
import { checkQuery, sendInvalid, type QueryPlan } from './route-input.ts';

function json(res: http.ServerResponse, code: number, body: unknown) {
  const buf = Buffer.from(JSON.stringify(body));
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': String(buf.length) });
  res.end(buf);
}

const QUERY_PLAN: QueryPlan = { title: 'string', year: 'int', kind: 'string' };
const QUERY_SCHEMA: Schema = {
  title: { type: 'string', required: true, trim: true, min: 1, max: 200 },
  year: { type: 'number', min: 1888, max: 2200 },
  kind: { type: 'string', trim: true, max: 16, def: '剧集' },
};

/** GET /api/tvstatus?title=…&year=…&kind=… —— 给卡片补 完结状态 / 总季数。 */
export async function tvStatusRoute(_req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  const v = checkQuery(url, QUERY_PLAN, QUERY_SCHEMA);
  if (!v.ok) { sendInvalid(res, v); return; }
  const title = String(v.value.title);
  const year = v.value.year === undefined ? undefined : Number(v.value.year);
  const kind = String(v.value.kind);
  const season = kind === '电影' ? null : namedSeason(title);
  const info = await tvInfo(title, year, kind, season?.no);
  json(res, 200, { ok: true, info });
}
