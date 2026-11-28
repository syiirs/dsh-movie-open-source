import type { IncomingMessage, ServerResponse } from 'node:http';
import { patchSettings, settingsSchema, settingsView } from '../settings.ts';
import { cloudSettings, saveCloud, testCloud, testOpenlist } from '../lib/cloud-settings.ts';
import { ollamaModels } from '../nl.ts';
import { testTmdbConnection } from '../tmdb.ts';

/**
 * 设置接口。
 *
 *   GET   /api/settings?reveal=1   读当前设置（secret 默认打码；reveal 只在本机放行）
 *   GET   /api/settings/schema     字段说明（给 agent 看，不含取值）
 *   PATCH /api/settings            {key: value, ...} 增量修改，整体校验通过才落盘
 *
 * 安全：设置里有 API key 与网盘账号，**只允许本机回环访问**，局域网来的直接 403。
 */

function isLocal(req: IncomingMessage): boolean {
  const a = String(req.socket.remoteAddress || '');
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 128 * 1024) throw new Error('参数请求过大');
    chunks.push(chunk);
  }
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch { throw new Error('参数请求格式无效'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('参数请求需要 JSON 对象');
  return parsed as Record<string, unknown>;
}

async function testConnection(service: string) {
  if (service === 'baidu' || service === 'quark') return testCloud(service);
  if (service === 'openlist') return testOpenlist();
  if (service === 'tmdb') {
    if (!(await testTmdbConnection())) throw new Error('TMDB 未通过，请检查密钥和代理');
    return { message: 'TMDB 密钥和连接有效' };
  }
  if (service === 'ollama') {
    const models = await ollamaModels().catch(() => { throw new Error('无法连接 Ollama，请检查地址和服务状态'); });
    return { message: models.length ? `连接成功，共 ${models.length} 个模型` : '连接成功，尚未安装模型', models };
  }
  throw new Error('未知连接类型');
}

function send(res: ServerResponse, code: number, obj: unknown): void {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

export async function settingsRoute(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  if (!isLocal(req) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    send(res, 403, { ok: false, error: '设置页只允许本机访问' });
    return;
  }
  const origin = req.headers.origin;
  if (origin && origin !== url.origin) {
    send(res, 403, { ok: false, error: '请在本机站点内管理参数' });
    return;
  }
  const cloud = /^\/api\/settings\/cloud\/(baidu|quark)$/.exec(url.pathname)?.[1];
  const test = /^\/api\/settings\/test\/(baidu|quark|openlist|tmdb|ollama)$/.exec(url.pathname)?.[1];
  try {
    if ((cloud === 'baidu' || cloud === 'quark') && req.method === 'GET') {
      send(res, 200, { ok: true, ...await cloudSettings(cloud) });
      return;
    }
    if ((cloud === 'baidu' || cloud === 'quark') && req.method === 'PATCH') {
      const { revision, patch } = await readBody(req);
      if (typeof revision !== 'string' || !patch || typeof patch !== 'object' || Array.isArray(patch)) {
        send(res, 400, { ok: false, error: '缺少驱动版本或修改项' });
        return;
      }
      send(res, 200, { ok: true, ...await saveCloud(cloud, revision, patch as Record<string, unknown>) });
      return;
    }
    if (test && req.method === 'POST') {
      send(res, 200, { ok: true, ...await testConnection(test) });
      return;
    }
  } catch (e) {
    send(res, 400, { ok: false, error: e instanceof SyntaxError ? 'OpenList 驱动配置格式无效' : String((e as Error).message) });
    return;
  }
  if (url.pathname === '/api/settings/schema' && req.method === 'GET') {
    send(res, 200, { ok: true, ...settingsSchema() });
    return;
  }
  if (url.pathname !== '/api/settings') {
    send(res, 404, { ok: false, error: '参数接口不存在' });
    return;
  }
  if (req.method === 'GET') {
    const reveal = url.searchParams.get('reveal') === '1';
    send(res, 200, { ok: true, reveal, ...settingsView(reveal ? (url.searchParams.get('key') || true) : false) });
    return;
  }
  if (req.method === 'PATCH' || req.method === 'POST') {
    let body: Record<string, unknown>;
    try { body = await readBody(req); } catch (e) {
      send(res, 400, { ok: false, error: String((e as Error).message), field: 'body' });
      return;
    }
    const actor = String(body.__actor || 'settings-page').slice(0, 40);
    delete body.__actor;
    const r = patchSettings(body, actor);
    if (!r.ok) {
      send(res, 400, { ok: false, error: r.error, field: r.field });
      return;
    }
    send(res, 200, { ok: true, changed: r.changed, note: r.note, ...settingsView(false) });
    return;
  }
  send(res, 405, { ok: false, error: '只支持 GET / PATCH' });
}
