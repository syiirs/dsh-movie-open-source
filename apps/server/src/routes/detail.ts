import type http from 'node:http';
import { netRecommendations, queryDetail } from '../db/index.ts';
import { validate, type Schema } from '../http/validate.ts';
import { sendInvalid } from './route-input.ts';

const PATH_SCHEMA: Schema = {
  dav: { type: 'string', required: true, trim: true, min: 1, max: 500 },
  scope: { type: 'string', enum: ['tv', 'movie'] },
};

/** GET /api/detail/<dav>（dav 需 encodeURIComponent） */
export function detailRoute(_req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  let raw: string;
  try {
    raw = decodeURIComponent(url.pathname.slice('/api/detail/'.length));
  } catch {
    sendInvalid(res, { ok: false, error: 'bad url encoding', field: 'dav' });
    return;
  }
  const v = validate(PATH_SCHEMA, { dav: raw, scope: url.searchParams.get('scope') || undefined });
  if (!v.ok) { sendInvalid(res, v); return; }
  const dav = String(v.value.dav);
  const scope = v.value.scope ? String(v.value.scope) : '';
  const item = queryDetail(dav, scope);
  if (item) item.recs = netRecommendations(item);
  const code = item ? 200 : 404;
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(item ? { ok: true, item } : { ok: false, error: 'not found', dav }));
}
