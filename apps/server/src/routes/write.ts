import http from 'node:http';
import { readBody } from '../body.ts';
import { readJsonSafe, writeJson } from '../db/atomic.ts';
import { dataFile } from '../tools/paths.ts';
import { writeProgress, renameTitle, addComment, listComments, setIntro, detectIntro, setGroupInterp } from '../db/write-api.ts';
import { remoteComments } from '../comments-maoyan.ts';
import { validate, type Schema } from '../http/validate.ts';
import { checkQuery, sendInvalid, type QueryPlan } from './route-input.ts';

function json(res: http.ServerResponse, code: number, body: unknown) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

const DAV_SCHEMA: Schema = {
  dav: { type: 'string', required: true, trim: true, min: 1, max: 500 },
};

const PROGRESS_SCHEMA: Schema = {
  dav: { type: 'string', required: true, trim: true, min: 1, max: 500 },
  season: { type: 'number', min: 0 },
  ep: { type: 'number', min: 0 },
  pos: { type: 'number', min: 0 },
  dur: { type: 'number', min: 0 },
  // 旧客户端可能传毫秒时间戳（数字）或已格式化的字符串，原样透传给写库层
  ts: { type: 'any' },
  file: { type: 'string', trim: true, max: 1000 },
};

const RENAME_SCHEMA: Schema = {
  dav: { type: 'string', required: true, trim: true, min: 1, max: 500 },
  title: { type: 'string', required: true, trim: true, min: 1, max: 200 },
  titleOrig: { type: 'string', trim: true, max: 200 },
  cover: { type: 'string', trim: true, max: 1000 },
  meta: { type: 'object' },
  part: { type: 'number', min: 0 },
  partType: { type: 'string', trim: true, max: 16 },
};

const COMMENT_SCHEMA: Schema = {
  title: { type: 'string', required: true, trim: true, min: 1, max: 200 },
  text: { type: 'string', required: true, trim: true, min: 1, max: 5000 },
  user: { type: 'string', trim: true, max: 40 },
  score: { type: 'number', min: 0, max: 10 },
};

const COMMENTS_QUERY_PLAN: QueryPlan = { title: 'string', remote: 'string' };
const COMMENTS_QUERY_SCHEMA: Schema = {
  title: { type: 'string', required: true, trim: true, min: 1, max: 200 },
  remote: { type: 'string', enum: ['0', '1'] },
};

const INTRO_SCHEMA: Schema = {
  dav: { type: 'string', required: true, trim: true, min: 1, max: 500 },
  start: { type: 'number', min: 0, def: 0 },
  end: { type: 'number', min: 0, def: 0 },
};

const INTERP_SCHEMA: Schema = {
  dav: { type: 'string', required: true, trim: true, min: 1, max: 500 },
  type: { type: 'string', trim: true, min: 1, max: 16, def: 'season' },
  no: { type: 'number', min: 0, def: 0 },
  interp: { type: 'number', enum: ['0', '1'], def: 0 },
};

/** POST /api/progress  {dav, season?, ep?, pos?, dur?, file?} */
export async function progressRoute(req: http.IncomingMessage, res: http.ServerResponse) {
  const v = validate(PROGRESS_SCHEMA, await readBody(req));
  if (!v.ok) { sendInvalid(res, v); return; }
  const row = writeProgress(v.value as any);
  json(res, 200, { ok: true, item: row });
}

/** POST /api/rename   {dav, title, titleOrig?, cover?} */
export async function renameRoute(req: http.IncomingMessage, res: http.ServerResponse) {
  const v = validate(RENAME_SCHEMA, await readBody(req));
  if (!v.ok) { sendInvalid(res, v); return; }

  const dav = String(v.value.dav);
  const title = String(v.value.title);
  const titleOrig = v.value.titleOrig === undefined ? undefined : String(v.value.titleOrig);
  const cover = v.value.cover ? String(v.value.cover) : undefined;
  const out = renameTitle(dav, title, titleOrig, cover);
  // 选中候选后把类型/评分/题材/简介一并回写，避免「改了名但类型还是错的」
  const meta = v.value.meta && typeof v.value.meta === 'object' ? v.value.meta as Record<string, any> : null;
  if (meta) {
    const file = dataFile('overrides.json');
    const ov = readJsonSafe<Record<string, any>>(file, {});
    const cur = ov[dav] && typeof ov[dav] === 'object' ? ov[dav] : {};
    const patch: Record<string, unknown> = {};
    if (meta.kind === '电影' || meta.kind === '剧集') patch.kind = meta.kind;
    if (Number.isFinite(Number(meta.score))) patch.score = Number(meta.score);
    if (typeof meta.overview === 'string' && meta.overview) patch.overview = meta.overview;
    if (Array.isArray(meta.genres) && meta.genres.length) patch.genres = meta.genres.slice(0, 6).map(String);
    if (typeof meta.backdrop === 'string' && meta.backdrop) patch.backdrop = meta.backdrop;
    if (typeof meta.title === 'string' && meta.title) patch.metaTitle = meta.title;
    ov[dav] = { ...cur, ...patch, metaAt: new Date().toISOString() };
    writeJson(file, ov, true);
    // 改名/换封面后，清掉这一条的「分部封面」缓存，否则第一部仍显示旧海报
    const titleChanged = title !== (titleOrig ?? title);
    if (meta.cover || meta.backdrop || titleChanged) {
      const pf = dataFile('parts-meta.json');
      const pm = readJsonSafe<Record<string, any>>(pf, {});
      const partNo = Number(v.value.part) || 0;
      const partType = String(v.value.partType || 'part');
      let hit = 0;
      for (const k of Object.keys(pm)) {
        if (!k.startsWith(dav + '#')) continue;
        // 带了部号就只清这一部，没带才整条清
        if (partNo > 0) {
          if (k === `${dav}#${partType}#${partNo}`) { delete pm[k]; hit++; }
        } else {
          delete pm[k];
          hit++;
        }
      }
      if (hit) writeJson(pf, pm, true);
    }
  }
  json(res, 200, { ok: true, ...out });
}

/** GET /api/comments?title=… / POST /api/comments {title,text,user?} */
export async function commentsRoute(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  if ((req.method || 'GET').toUpperCase() === 'POST') {
    const v = validate(COMMENT_SCHEMA, await readBody(req));
    if (!v.ok) { sendInvalid(res, v); return; }
    const row = addComment(v.value as any);
    json(res, 200, { ok: true, item: row });
    return;
  }
  const v = checkQuery(url, COMMENTS_QUERY_PLAN, COMMENTS_QUERY_SCHEMA);
  if (!v.ok) { sendInvalid(res, v); return; }
  const title = String(v.value.title);
  const local = listComments(title).map((c: any) => ({ ...c, src: 'local' }));
  const remote = v.value.remote === '0' ? [] : await remoteComments(title);
  json(res, 200, { ok: true, items: local.concat(remote), local, remote });
}

/** POST /api/intro  {dav, start, end} —— 手动设置片头区间（秒） */
export async function introRoute(req: http.IncomingMessage, res: http.ServerResponse) {
  const v = validate(INTRO_SCHEMA, await readBody(req));
  if (!v.ok) { sendInvalid(res, v); return; }
  const row = setIntro(String(v.value.dav), Number(v.value.start), Number(v.value.end));
  json(res, 200, { ok: true, item: row });
}

/** POST /api/intro-detect  {dav} —— 后台跑 intro-cli.ts 做自动检测（约 40s/集） */
export async function introDetectRoute(req: http.IncomingMessage, res: http.ServerResponse) {
  const v = validate(DAV_SCHEMA, await readBody(req));
  if (!v.ok) { sendInvalid(res, v); return; }
  const out = await detectIntro(String(v.value.dav));
  json(res, 200, out);
}

/** POST /api/interp  {dav,type,no,interp} —— 设置某一季/某一部的补帧偏好 */
export async function interpRoute(req: http.IncomingMessage, res: http.ServerResponse) {
  const v = validate(INTERP_SCHEMA, await readBody(req));
  if (!v.ok) { sendInvalid(res, v); return; }
  try {
    const interp = Number(v.value.interp) === 1 ? 1 : 0;
    json(res, 200, setGroupInterp(String(v.value.dav), String(v.value.type), Number(v.value.no), interp as 0 | 1));
  } catch (e: any) {
    json(res, 500, { ok: false, error: String(e?.message || e) });
  }
}
