import type http from 'node:http';
import { queryAllDetail } from '../db/index.ts';
import { validate, type Schema } from '../http/validate.ts';
import { sendInvalid } from './route-input.ts';

const ID_SCHEMA: Schema = {
  id: { type: 'string', required: true, trim: true, min: 1, max: 200 },
};

/** GET /api/all/<id> —— 全网目录条目的详情（只有元数据，没有网盘文件） */
export function allDetailRoute(_req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  let id: string;
  try {
    id = decodeURIComponent(url.pathname.replace('/api/all/', ''));
  } catch {
    sendInvalid(res, { ok: false, error: 'bad url encoding', field: 'id' });
    return;
  }
  const v = validate(ID_SCHEMA, { id });
  if (!v.ok) { sendInvalid(res, v); return; }
  const item = queryAllDetail(String(v.value.id));
  if (!item) {
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'not found' }));
    return;
  }
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify({ ok: true, item }));
}
