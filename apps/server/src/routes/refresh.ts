import http from 'node:http';
import { refresh } from '../tools/refresh.ts';
import { findRunning, startJob } from '../jobs.ts';
import { validate, type Schema } from '../http/validate.ts';
import { isHttpUrl } from './route-input.ts';

/**
 * POST /api/refresh         {dav, url?, pwd?, allowDowngrade?, async?}  → 真补全（转存覆盖，新目录就位后删旧）
 * POST /api/refresh-preview {dav, url?, pwd?}                          → 只探测站点候选，不转存
 *
 * D 批起不再 spawn `openlist/refresh-film.ps1`，改为进程内跑 tools/refresh.ts
 * （WebDAV 用 tools/dav.ts，索引/overrides 写走 db/store.ts）。
 * `allowDowngrade=true` 才允许新源分辨率低于旧源（G4 画质闸门默认拦截）。
 *
 * R2 起支持作业化：`?async=1` 立刻返回 202 {jobId}，进度用 `GET /api/jobs/<id>` 查、
 * `POST /api/jobs/<id>/cancel` 取消；不带 async=1 保持旧的同步语义（脚本兼容）。
 */

function json(res: http.ServerResponse, code: number, body: unknown) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

async function readJson(req: http.IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

const BODY_SCHEMA: Schema = {
  dav: { type: 'string', required: true, trim: true, min: 1, max: 500 },
  url: { type: 'string', trim: true, max: 1000 },
  pwd: { type: 'string', trim: true, max: 64 },
  allowDowngrade: { type: 'boolean' },
  completeCollection: { type: 'boolean' },
  async: { type: 'boolean' },
};

export async function refreshRoute(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  const body = await readJson(req);
  const v = validate(BODY_SCHEMA, body);
  if (!v.ok) { json(res, 400, { ok: false, error: v.error, field: v.field }); return; }
  // url 是可选的显式分享链接；给了就只接受 http(s)，避免把 file:/ftp: 之类塞进下游
  if (v.value.url && !isHttpUrl(v.value.url)) {
    json(res, 400, { ok: false, error: 'url must be http(s)', field: 'url' });
    return;
  }
  const dav = String(v.value.dav);
  const probe = url.pathname.startsWith('/api/refresh-preview');
  const opts = {
    dav,
    probe,
    url: v.value.url ? String(v.value.url) : undefined,
    pwd: v.value.pwd ? String(v.value.pwd) : undefined,
    allowDowngrade: v.value.allowDowngrade === true,
    completeCollection: !probe && v.value.completeCollection === true,
  };

  const asJob = !probe && (url.searchParams.get('async') === '1' || v.value.async === true);
  if (asJob) {
    const key = `refresh:${dav}`;
    const existing = findRunning(key);
    if (existing) {
      json(res, 202, { ok: true, jobId: existing.id, deduped: true, stage: existing.stage, job: existing });
      return;
    }
    const job = startJob('refresh', dav, ctx => refresh({ ...opts, onStage: ctx.setStage, signal: ctx.signal }), { key });
    json(res, 202, { ok: true, jobId: job.id, deduped: false, stage: job.stage });
    return;
  }

  try {
    const out = await refresh(opts);
    json(res, 200, out);
  } catch (e: any) {
    json(res, 500, { ok: false, stage: 'refresh', err: String(e?.message || e) });
  }
}
