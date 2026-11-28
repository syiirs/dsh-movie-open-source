import type { IncomingMessage, ServerResponse } from 'node:http';
import { startJob } from '../jobs.ts';
import { fetchPreview, fetchRun } from '../tools/fetch.ts';
import { validate, type Schema } from '../http/validate.ts';
import { sendInvalid } from './route-input.ts';

/**
 * 「获取资源」两步接口，都走作业化（返回 jobId，前端轮询进度，可取消）：
 *
 *   POST /api/fetch/preview {title, year?, kind?}  → 搜站点 + 选源，结果等人确认
 *   POST /api/fetch/run     {title, href?, pwd?}   → 真转存 + 建索引（会动网盘）
 */

function readBody(req: IncomingMessage): Promise<any> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

function send(res: ServerResponse, code: number, obj: unknown): void {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

const PREVIEW_SCHEMA: Schema = {
  title: { type: 'string', required: true, trim: true, min: 1, max: 200 },
  year: { type: 'number', min: 1888, max: 2200 },
  kind: { type: 'string', trim: true, max: 16 },
};

const RUN_SCHEMA: Schema = {
  title: { type: 'string', required: true, trim: true, min: 1, max: 200 },
  year: { type: 'number', min: 1888, max: 2200 },
  kind: { type: 'string', trim: true, max: 16 },
  href: { type: 'string', trim: true, max: 1000 },
  pwd: { type: 'string', trim: true, max: 100 },
};

export async function fetchPreviewRoute(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const v = validate(PREVIEW_SCHEMA, await readBody(req));
  if (!v.ok) { sendInvalid(res, v); return; }
  const title = String(v.value.title);
  const job = startJob('fetch-preview', title, async (ctx) => {
    ctx.setStage('search');
    const out = await fetchPreview(
      {
        title,
        year: v.value.year === undefined ? undefined : Number(v.value.year),
        kind: v.value.kind ? String(v.value.kind) : undefined,
      },
      (m) => ctx.log(m),
    );
    ctx.setStage(out.ok ? 'preview' : 'failed');
    return out;
  });
  send(res, 202, { ok: true, jobId: job.id, stage: job.stage, title });
}

export async function fetchRunRoute(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const v = validate(RUN_SCHEMA, await readBody(req));
  if (!v.ok) { sendInvalid(res, v); return; }
  const title = String(v.value.title);
  const job = startJob(
    'fetch-run',
    title,
    async (ctx) => {
      const out = await fetchRun(
        {
          title,
          year: v.value.year === undefined ? undefined : Number(v.value.year),
          kind: v.value.kind ? String(v.value.kind) : undefined,
          href: v.value.href ? String(v.value.href) : undefined,
          pwd: v.value.pwd ? String(v.value.pwd) : undefined,
        },
        (m) => ctx.log(m),
        ctx.signal,
        ctx.setStage,
      );
      ctx.setStage(out.ok ? 'done' : 'failed');
      return out;
    },
    { key: `fetch:${title}` },
  );
  send(res, 202, { ok: true, jobId: job.id, stage: job.stage, title });
}
