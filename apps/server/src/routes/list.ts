import type http from 'node:http';
import { queryList } from '../db/index.ts';
import type { Schema } from '../http/validate.ts';
import { checkQuery, sendInvalid, type QueryPlan } from './route-input.ts';

/**
 * 列表只给「卡片渲染 + 直接播放第一集」需要的最小字段：
 * 完整条目（每集 probe、分组内全部文件）由 /api/detail/<dav> 打开详情时再取。
 * 60 条一页：完整 538 KB → 轻量约 66 KB（再 gzip 后约 12 KB）。要全量传 `fields=full`。
 */
export function lightItem(it: any) {
  return {
    ...it,
    // 卡片只需要「播第一集」的那一条（App.vue 里就是 it.files[0]）；整串路径是体积大头
    files: (it?.files || []).slice(0, 1).map((f: any) => ({ n: f.n, ep: f.ep, s: f.s, path: f.path })),
    groups: (it?.groups || []).map((g: any) => ({ ...g, files: undefined })),
  };
}

export const LIST_FILTER_PLAN: QueryPlan = {
  kind: 'string',
  genre: 'string',
  region: 'string',
  yearFrom: 'int',
  yearTo: 'int',
  scoreMin: 'num',
  sort: 'string',
};
const QUERY_PLAN: QueryPlan = { ...LIST_FILTER_PLAN, tab: 'string', page: 'int', size: 'int', q: 'string', fields: 'string' };

/** page/size 必须是正整数，size 最多 200（DB 层也会截断，这里提前 400 掉）。 */
export const LIST_FILTER_SCHEMA: Schema = {
  kind: { type: 'string', trim: true, max: 16 },
  genre: { type: 'string', trim: true, max: 40 },
  region: { type: 'string', trim: true, max: 40 },
  yearFrom: { type: 'number', min: 1800, max: 2200 },
  yearTo: { type: 'number', min: 1800, max: 2200 },
  scoreMin: { type: 'number', min: 0, max: 10 },
  sort: { type: 'string', enum: ['score', 'year', 'size', 'pop', 'title', 'recent'], def: 'score' },
};
const QUERY_SCHEMA: Schema = { ...LIST_FILTER_SCHEMA,
  tab: { type: 'string', enum: ['net', 'all'], def: 'net' },
  // page 必须有上限：page*size 超过 SQLite 的 int64 时 OFFSET 绑定会报 datatype mismatch（500）
  page: { type: 'number', min: 1, max: 1_000_000, def: 1 },
  size: { type: 'number', min: 1, max: 200, def: 60 },
  q: { type: 'string', trim: true, max: 200 },
  fields: { type: 'string', enum: ['full', 'light'], def: 'light' },
};

/** B2：改读 SQLite（FTS5 搜索 + 过滤 + 排序 + 分页）。 */
export function listRoute(_req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  const v = checkQuery(url, QUERY_PLAN, QUERY_SCHEMA);
  if (!v.ok) { sendInvalid(res, v); return; }

  const out = queryList({
    tab: v.value.tab === 'all' ? 'all' : 'net',
    page: Number(v.value.page),
    size: Number(v.value.size),
    q: v.value.q ? String(v.value.q) : undefined,
    kind: v.value.kind ? String(v.value.kind) : undefined,
    genre: v.value.genre ? String(v.value.genre) : undefined,
    region: v.value.region ? String(v.value.region) : undefined,
    yearFrom: v.value.yearFrom === undefined ? undefined : Number(v.value.yearFrom),
    yearTo: v.value.yearTo === undefined ? undefined : Number(v.value.yearTo),
    scoreMin: v.value.scoreMin === undefined ? undefined : Number(v.value.scoreMin),
    sort: (v.value.sort as any) || undefined,
  });
  const full = v.value.fields === 'full';
  const body = full ? out : { ...out, items: (out.items as any[]).map(lightItem) };
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify({ ok: true, ...body }));
}
