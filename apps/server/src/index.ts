import http from 'node:http';
import { getSetting } from './settings.ts';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { healthRoute } from './routes/health.ts';
import { desktopRoute } from './routes/desktop.ts';
import { listRoute } from './routes/list.ts';
import { detailRoute } from './routes/detail.ts';
import { castRoute } from './routes/cast.ts';
import { coversRoute } from './routes/covers.ts';
import { fetchPreviewRoute, fetchRunRoute } from './routes/fetch.ts';
import { settingsRoute } from './routes/settings.ts';
import { searchRoute } from './routes/search.ts';
import { historyRoute } from './routes/history.ts';
import { progressRoute, renameRoute, commentsRoute, introRoute, introDetectRoute, interpRoute } from './routes/write.ts';
import { refreshRoute } from './routes/refresh.ts';
import { jobsRoute } from './routes/jobs.ts';
import { nlRoute } from './routes/nl.ts';
import { tvStatusRoute } from './routes/tvstatus.ts';
import { allDetailRoute } from './routes/allDetail.ts';
import { diagRoute } from './routes/diag.ts';
import { imgRoute } from './routes/img.ts';
import { encodingMiddleware, sendEncoded } from './http/encode.ts';
import { requireAuth, getToken } from './auth.ts';
import { accessLog, errorLog, initLogs } from './access-log.ts';
import { initEvents, event } from './events.ts';
import { getDb } from './db/index.ts';
import { clearMark, detectDrift, rebuildFromJson } from './db/consistency.ts';
import { auditVault } from './vault.ts';
import { beginActivity, installProcessGuards, isIdleFor, onShutdown, shutdown } from './lifecycle.ts';
import { cancelAll } from './jobs.ts';
import { writeText } from './db/atomic.ts';
import { DATA_DIR as pathsDataDir, LOG_DIR as pathsLogDir, THUMBS_DIR } from './tools/paths.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../../..');           // dsh-movie/
const WEB_DIST = path.join(ROOT, 'apps/web/dist');
// 数据/日志/缩略图目录统一由 tools/paths.ts 解析（DSH_DATA_DIR / DSH_LOG_DIR / THUMBS_DIR / DSH_ROOT 可覆盖）
const DATA_DIR = pathsDataDir;
const LOG_DIR = pathsLogDir;
const THUMBS_ROOT = THUMBS_DIR;
const COVERS_ROOT = process.env.COVERS_DIR || 'D:/Others/AI-Skills/openlist';
const PORT = Number(process.env.PORT || getSetting('serverPort', 5288));
const HOST = process.env.HOST || getSetting('serverHost', '127.0.0.1');

const STATIC_SKIP = ['thumbs', 'covers', 'covers_all', 'image', 'bg', 'assets'];

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => Promise<void> | void;

const routes: Array<{ method: string; prefix: string; handler: Handler }> = [
  { method: 'GET', prefix: '/api/health', handler: healthRoute },
  { method: 'GET', prefix: '/api/desktop/', handler: desktopRoute },
  { method: 'POST', prefix: '/api/desktop/', handler: desktopRoute },
  { method: 'GET', prefix: '/api/diag', handler: diagRoute },
  { method: 'GET', prefix: '/api/list', handler: listRoute },
  { method: 'GET', prefix: '/api/detail/', handler: detailRoute },
  { method: 'GET', prefix: '/api/cast', handler: castRoute },
  { method: 'GET', prefix: '/api/covers', handler: coversRoute as any },
  { method: 'POST', prefix: '/api/fetch/preview', handler: fetchPreviewRoute },
  { method: 'POST', prefix: '/api/fetch/run', handler: fetchRunRoute },
  { method: 'GET', prefix: '/api/all/', handler: allDetailRoute },
  { method: 'GET', prefix: '/api/search', handler: searchRoute },
  { method: 'GET', prefix: '/api/history', handler: historyRoute },
  { method: 'POST', prefix: '/api/progress', handler: progressRoute },
  { method: 'POST', prefix: '/api/intro-detect', handler: introDetectRoute },
  { method: 'POST', prefix: '/api/intro', handler: introRoute },
    { method: 'POST', prefix: '/api/interp', handler: interpRoute },
  { method: 'POST', prefix: '/api/rename', handler: renameRoute as any },
  { method: 'GET', prefix: '/api/comments', handler: commentsRoute },
  { method: 'POST', prefix: '/api/comments', handler: commentsRoute },
  { method: 'POST', prefix: '/api/nl', handler: nlRoute },
  { method: 'GET', prefix: '/api/tvstatus', handler: tvStatusRoute },
  { method: 'POST', prefix: '/api/refresh-preview', handler: refreshRoute },
  { method: 'POST', prefix: '/api/refresh', handler: refreshRoute },
  { method: 'GET', prefix: '/api/jobs', handler: jobsRoute },
  { method: 'GET', prefix: '/api/settings', handler: settingsRoute },
  { method: 'PATCH', prefix: '/api/settings', handler: settingsRoute },
  { method: 'POST', prefix: '/api/settings', handler: settingsRoute },
  { method: 'POST', prefix: '/api/jobs/', handler: jobsRoute },
];

function sendJson(res: http.ServerResponse, code: number, body: unknown) {
  const text = JSON.stringify(body);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

/** A1：首页内联 token（同源页面才能读到，非本机写接口要靠它）。 */
function htmlWithToken(file: string): string | null {
  let html: string;
  try {
    html = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const tag = `<script>window.__DSH_TOKEN=${JSON.stringify(getToken())};</script>`;
  return html.includes('</head>') ? html.replace('</head>', tag + '</head>') : tag + html;
}

function sendHtml(req: http.IncomingMessage, res: http.ServerResponse, file: string) {
  const html = htmlWithToken(file);
  if (html == null) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('web build not found: run `npm run build:web`');
    return;
  }
  const body = Buffer.from(html, 'utf8');
  sendEncoded(req, res, 200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }, body);
}

function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  // A2：解码失败直接 400；解析与边界校验统一走 path.resolve + root + sep
  let rel: string;
  try {
    rel = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('bad url encoding');
    return;
  }
  if (rel === '/' || rel === '') rel = '/index.html';
  // 封面/剧照在旧数据目录（openlist/covers、covers_all、image），缩略图在 data/thumbs
  const isThumb = /^\/thumbs\//.test(rel);
  const isMedia = isThumb || /^\/(covers|covers_all|image|bg)\//.test(rel);
  const root = path.resolve(isThumb ? THUMBS_ROOT : isMedia ? COVERS_ROOT : WEB_DIST);
  if (isThumb) rel = rel.replace(/^\/thumbs/, '');
  const abs = path.resolve(root, '.' + rel);
  if (abs !== root && !abs.startsWith(root + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('forbidden');
    return;
  }
  fs.stat(abs, (err, st) => {
    if (err || !st.isFile()) {
      if (isMedia) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('not found'); return; }
      // 已弃用 Service Worker：这些路径明确 404，避免回落到 index.html 让旧 SW 误判更新成功
      if (/^\/(sw\.js|workbox-[^/]*\.js|manifest\.webmanifest)$/.test(rel)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('service worker disabled');
        return;
      }
      sendHtml(req, res, path.join(WEB_DIST, 'index.html'));
      return;
    }
    const ext = path.extname(abs).toLowerCase();
    if (ext === '.html') { sendHtml(req, res, abs); return; }
    // D4：缩略图文件名带 hash → 一年 immutable；封面/背景可换图 → 一周；其余保持校验
    const cache = isThumb
      ? 'public, max-age=31536000, immutable'
      : isMedia
        ? 'public, max-age=604800'
        : 'no-cache';
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': cache,
    });
    fs.createReadStream(abs).pipe(res);
  });
}

// IDLE-EXIT：没有活动请求和后台作业超过 DSH_IDLE_MINUTES（默认 5，0=关闭）时自动退出。
// 退出前写 data/.idle-exit 标记，伴随看护据此判断「是主动退出」而不重启
const server = http.createServer(async (req, res) => {
  const releaseActivity = beginActivity();
  let handlerFinished = false;
  res.once('close', () => {
    if (handlerFinished) releaseActivity();
  });
  try {
    await handleRequest(req, res);
  } finally {
    handlerFinished = true;
    if (res.destroyed || res.writableFinished) releaseActivity();
  }
});

async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse) {
  const url = new URL(req.url || '/', `http://${req.headers.host || HOST}`);
  const method = (req.method || 'GET').toUpperCase();
  // E1：静态资源（缩略图/封面/构建产物）不记访问日志，避免刷屏；API 与页面照记
  const t0 = process.hrtime.bigint();
  // finish 时 Node 已清掉响应头，这里包一层 end 统计实际发出的字节数
  let sent = 0;
  const realEnd = res.end.bind(res);
  (res as any).end = (chunk?: any, ...rest: any[]) => {
    if (chunk) sent += Buffer.byteLength(typeof chunk === 'string' ? chunk : chunk);
    return (realEnd as any)(chunk, ...rest);
  };
  const seg1 = url.pathname.split('/')[1] || '';
  const silent = method === 'OPTIONS' || STATIC_SKIP.includes(seg1) || url.pathname === '/api/health';
  if (!silent) {
    res.once('finish', () => {
      accessLog({
        method,
        path: url.pathname + url.search,
        status: res.statusCode,
        ms: Number((process.hrtime.bigint() - t0) / 1000000n),
        ip: String(req.socket.remoteAddress || '').replace(/^::ffff:/, ''),
        bytes: sent || undefined,
        ua: String(req.headers['user-agent'] || '').slice(0, 120),
      });
    });
  }

  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-DSH-Token',
      'Access-Control-Max-Age': '86400',
    });
    res.end();
    return;
  }


  if (url.pathname === '/img') {
    await imgRoute(req, res, url);
    return;
  }

  if (url.pathname.startsWith('/api/')) {
    if (url.pathname !== '/api/desktop/companion/stream') encodingMiddleware(req, res);
    if (!requireAuth(req, res)) return;
    const hit = routes.find(r => r.method === method && url.pathname.startsWith(r.prefix));
    if (!hit) { sendJson(res, 404, { ok: false, error: 'no such api' }); return; }
    try {
      await hit.handler(req, res, url);
    } catch (e: any) {
      // E2：业务错误带 status（body 解析 400/413）；未知异常一律 500 并落 error.log
      const code = Number(e?.status) || 500;
      if (code >= 500) errorLog(`${method} ${url.pathname}`, e);
      if (!res.headersSent) sendJson(res, code, { ok: false, error: String(e?.message || e) });
    }
    return;
  }

  serveStatic(req, res, url);
}

initLogs(LOG_DIR);
initEvents(LOG_DIR);

// —— 运行时守卫（P0）：整仓压在 --experimental-strip-types / node:sqlite 上，版本不匹配直接说清楚 ——
const NODE_MAJOR = Number(process.versions.node.split('.')[0]) || 0;
const TESTED_MAJOR = 26;
if (NODE_MAJOR < 22) {
  console.error(`[dsh-movie] Node ${process.versions.node} 太旧：--experimental-strip-types 需要 >= 22，已退出`);
  process.exit(1);
}
if (NODE_MAJOR !== TESTED_MAJOR) {
  console.warn(`[dsh-movie] Node v${NODE_MAJOR} 未在本机验证过（当前验证版本 v${TESTED_MAJOR}）；先跑 scripts\\build.ps1 五道闸门再上线`);
}

// —— 启动自愈（P0）：上次写入没落完快照、或库与 JSON 计数对不上，就从 JSON 重建派生库 ——
try {
  const counts = { titles: 0, allItems: 0 };
  const db = getDb();
  counts.titles = Number(db.prepare('SELECT COUNT(*) c FROM titles').get()?.c) || 0;
  counts.allItems = Number(db.prepare('SELECT COUNT(*) c FROM all_items').get()?.c) || 0;
  const drift = detectDrift(DATA_DIR, counts);
  if (drift.drift) {
    console.warn(`[dsh-movie] 数据分叉：${drift.why} → 从 JSON 重建派生库`);
    event('consistency.rebuild', { why: drift.why });
    const r = rebuildFromJson(ROOT);
    clearMark(DATA_DIR);
    if (r.ok) console.log(`[dsh-movie] 派生库已重建（${r.ms}ms）`);
    else console.error(`[dsh-movie] 重建失败：${r.err}`);
    event('consistency.done', { ok: r.ok, ms: r.ms, err: r.err });
  }
} catch (e: any) {
  console.error('[dsh-movie] 一致性检查跳过：', String(e?.message || e));
}

// —— 启动审计（Vault）：index + overrides + net 三层语义是否对得上；只记录、不自动修 ——
try {
  const a = auditVault();
  const structural = a.missingNet.length + a.extraNet.length + a.orphanOverrides.length;
  const soft = a.sizeMismatch.length + a.missingFields.length;
  if (structural || soft) {
    console.warn(`[dsh-movie] Vault 审计：结构 ${structural} 项、字段 ${soft} 项（明细见 logs/events.jsonl）`);
    event('vault.audit', {
      missingNet: a.missingNet.slice(0, 20),
      extraNet: a.extraNet.slice(0, 20),
      orphanOverrides: a.orphanOverrides.slice(0, 20),
      sizeMismatch: a.sizeMismatch.slice(0, 20),
      missingFields: a.missingFields.slice(0, 20),
      counts: a.counts,
    });
  } else {
    console.log(`[dsh-movie] Vault 审计通过：index ${a.counts.index} / net ${a.counts.net} / overrides ${a.counts.overrides} / 合并 ${a.counts.merged}`);
  }
} catch (e: any) {
  console.error('[dsh-movie] Vault 审计跳过：', String(e?.message || e));
}

const idleMin = Number(process.env.DSH_IDLE_MINUTES ?? getSetting('idleMinutes', 5));
if (Number.isFinite(idleMin) && idleMin > 0) {
  const idleMs = idleMin * 60_000;
  const idleTimer = setInterval(() => {
    if (isIdleFor(idleMs)) {
      clearInterval(idleTimer);
      console.log(`[idle] ${idleMin} 分钟无请求，自动退出`);
      try { writeText(path.join(pathsDataDir, '.idle-exit'), String(Date.now())); } catch {}
      void shutdown('idle');
    }
  }, Math.min(60_000, Math.max(10, idleMs))).unref();
}

server.listen(PORT, HOST, () => {
  console.log(`[dsh-movie] http://${HOST}:${PORT}  web=${WEB_DIST}  data=${DATA_DIR}`);
});

// —— 生命周期（R3）：优雅退出 + 崩溃留痕，避免孤儿 ego/ffprobe 与 watchdog 双实例 ——
server.keepAliveTimeout = 5000;
server.headersTimeout = 15000;
server.requestTimeout = 0; // 静态大文件与长响应不加硬超时，业务超时由各工具自己管

onShutdown('http', () => new Promise<void>(resolve => {
  if (!server.listening) { resolve(); return; }
  server.close(() => resolve());
  // 还挂在长连接上的请求最多等 3s，超时直接断开，别拖住退出
  setTimeout(() => {
    server.closeAllConnections?.();
    resolve();
  }, 3000).unref?.();
}));

onShutdown('jobs', () => {
  const n = cancelAll();
  if (n) console.log(`[dsh-movie] 取消在跑作业 ${n} 个`);
});

onShutdown('db', () => {
  try {
    getDb().close();
  } catch {
    /* 已经关了 */
  }
});

installProcessGuards({
  onCrash: (kind, err) => {
    const msg = err instanceof Error ? err.message : String(err);
    event('crash', { kind, err: msg.slice(0, 500) });
  },
});
