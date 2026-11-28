import http from 'node:http';
import { readBody } from '../body.ts';
import { parseNlWithLlm, type NlFilters } from '../nl.ts';
import { queryList } from '../db/index.ts';
import { validate, type Schema } from '../http/validate.ts';
import { sendInvalid } from './route-input.ts';

const SORTS = ['score', 'year', 'size', 'pop', 'title'] as const;
type SortKey = (typeof SORTS)[number];
function sortOf(v: any): SortKey {
  return (SORTS as readonly string[]).includes(String(v)) ? (String(v) as SortKey) : 'score';
}

const BODY_SCHEMA: Schema = {
  q: { type: 'string', required: true, trim: true, min: 1, max: 200 },
  size: { type: 'number', min: 6, max: 60, def: 24 },
};

function json(res: http.ServerResponse, code: number, body: unknown) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

function dropExcluded(items: any[], f: NlFilters) {
  const ex = f.excludeGenres || [];
  if (!ex.length) return items;
  return items.filter((it) => {
    const gs = String((it.genres || []).join(' ') || it.genre || '');
    return !ex.some((g) => gs.includes(g));
  });
}

/** POST /api/nl {q,size?} → 自然语言找片：解析成筛选条件，同时查网盘库与全网库 */
export async function nlRoute(req: http.IncomingMessage, res: http.ServerResponse) {
  const body = await readBody(req);
  const v = validate(BODY_SCHEMA, body);
  if (!v.ok) { sendInvalid(res, v); return; }
  const q = String(v.value.q);
  const t0 = Date.now();
  const { filters, explain, used } = await parseNlWithLlm(q);
  const size = Number(v.value.size);

  const netRes = queryList({
    tab: 'net', page: 1, size,
    q: filters.q, kind: filters.kind, genre: filters.genre, region: filters.region,
    yearFrom: filters.yearFrom, yearTo: filters.yearTo, scoreMin: filters.scoreMin,
    sort: sortOf(filters.sort),
  });
  const allRes = queryList({
    tab: 'all', page: 1, size,
    q: filters.q, kind: filters.kind, genre: filters.genre, region: filters.region,
    yearFrom: filters.yearFrom, yearTo: filters.yearTo, scoreMin: filters.scoreMin,
    sort: sortOf(filters.sort),
  });

  json(res, 200, {
    ok: true, q, used, filters, explain,
    ms: Date.now() - t0,
    net: dropExcluded(netRes.items || [], filters),
    netTotal: netRes.total,
    all: dropExcluded(allRes.items || [], filters),
    allTotal: allRes.total,
  });
}
