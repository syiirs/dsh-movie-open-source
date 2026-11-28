import http from 'node:http';
import { cancelJob, getJob, listJobs, runningCount } from '../jobs.ts';
import { validate, type Schema } from '../http/validate.ts';
import { checkQuery, sendInvalid, type QueryPlan } from './route-input.ts';

/**
 * 作业查询/取消（R2）。
 *   GET  /api/jobs?limit=20
 *   GET  /api/jobs/<id>
 *   POST /api/jobs/<id>/cancel
 */

function json(res: http.ServerResponse, code: number, body: unknown) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

const QUERY_PLAN: QueryPlan = { limit: 'int' };
const QUERY_SCHEMA: Schema = {
  limit: { type: 'number', min: 1, max: 100, def: 20 },
};

const ID_SCHEMA: Schema = {
  id: { type: 'string', required: true, trim: true, min: 1, max: 200 },
};

export async function jobsRoute(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  const rest = url.pathname.replace(/^\/api\/jobs\/?/, '').replace(/\/+$/, '');

  if (req.method === 'GET' && !rest) {
    const v = checkQuery(url, QUERY_PLAN, QUERY_SCHEMA);
    if (!v.ok) { sendInvalid(res, v); return; }
    const limit = Number(v.value.limit);
    json(res, 200, { ok: true, running: runningCount(), jobs: listJobs(limit) });
    return;
  }

  if (req.method === 'POST' && rest.endsWith('/cancel')) {
    const id = rest.slice(0, -'/cancel'.length).replace(/\/+$/, '');
    const v = validate(ID_SCHEMA, { id });
    if (!v.ok) { sendInvalid(res, v); return; }
    const r = cancelJob(String(v.value.id));
    json(res, r.ok ? 200 : 404, r.ok ? { ok: true, job: r.job } : { ok: false, error: r.error, job: r.job });
    return;
  }

  if (req.method === 'GET' && rest) {
    const v = validate(ID_SCHEMA, { id: rest });
    if (!v.ok) { sendInvalid(res, v); return; }
    const job = getJob(String(v.value.id));
    if (!job) { json(res, 404, { ok: false, error: 'no such job' }); return; }
    json(res, 200, { ok: true, job });
    return;
  }

  json(res, 405, { ok: false, error: 'method not allowed' });
}
