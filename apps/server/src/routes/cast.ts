import type { IncomingMessage, ServerResponse } from 'node:http';
import { castFor } from '../cast.ts';
import type { Schema } from '../http/validate.ts';
import { checkQuery, sendInvalid, type QueryPlan } from './route-input.ts';

const QUERY_PLAN: QueryPlan = { dav: 'string', title: 'string', year: 'int', kind: 'string' };
const QUERY_SCHEMA: Schema = {
  dav: { type: 'string', trim: true, max: 500 },
  title: { type: 'string', required: true, trim: true, min: 1, max: 200 },
  year: { type: 'number', min: 1888, max: 2200 },
  kind: { type: 'string', trim: true, max: 16 },
};

/**
 * GET /api/cast?dav=&title=&year=&kind=
 *
 * 详情页人员表。只读缓存 + 现查一次；取不到就返回空列表，前端据此不渲染。
 */
export async function castRoute(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const v = checkQuery(url, QUERY_PLAN, QUERY_SCHEMA);
  if (!v.ok) { sendInvalid(res, v); return; }
  const dav = v.value.dav ? String(v.value.dav) : '';
  const title = String(v.value.title);
  const year = v.value.year === undefined ? undefined : Number(v.value.year);
  const kind = v.value.kind ? String(v.value.kind) : undefined;
  try {
    const out = await castFor(dav, title, year, kind);
    const body = JSON.stringify({ ok: true, items: out.items, cached: out.cached, failed: out.failed });
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
    });
    res.end(body);
  } catch (e) {
    const body = JSON.stringify({ ok: true, items: [], failed: true, error: String((e as Error)?.message || e) });
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
    });
    res.end(body);
  }
}
