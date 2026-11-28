import type { IncomingMessage, ServerResponse } from 'node:http';
import { getToken } from '../auth.ts';
import { connectDesktopCloud, exportDesktopConfig, importDesktopConfig } from '../lib/desktop-config.ts';
import { libraryStatus, startLibrarySync, syncTargets, type SyncTarget } from '../lib/desktop-library.ts';
import { companionMedia } from '../lib/companion-media.ts';
let updatingConfig = false;

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  let bytes = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    const part = Buffer.from(chunk);
    bytes += part.length;
    if (bytes > 640 * 1024) throw new Error('请求文件太大');
    chunks.push(part);
  }
  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('请求格式无效');
  return parsed;
}

function send(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

export async function desktopRoute(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const remote = req.socket.remoteAddress;
  if (!process.env.DSH_DESKTOP_HOME || remote !== '127.0.0.1' || url.hostname !== '127.0.0.1' ||
      (req.headers.origin && req.headers.origin !== url.origin) || req.headers['x-dsh-token'] !== getToken()) {
    send(res, 403, { ok: false, error: '此操作需要本机客户端' });
    return;
  }
  const endpoint = url.pathname;
  if (req.method === 'GET' && (endpoint === '/api/desktop/companion/stream' || endpoint === '/api/desktop/companion/comments')) {
    await companionMedia(req, res, url);
    return;
  }
  if (endpoint === '/api/desktop/library' && req.method === 'GET') {
    send(res, 200, libraryStatus());
    return;
  }
  if (req.method !== 'POST') {
    send(res, 404, { ok: false, error: '未找到此客户端操作' });
    return;
  }
  try {
    const input = await body(req);
    if (endpoint === '/api/desktop/library') {
      const targets = input.targets;
      if (!Array.isArray(targets) || !targets.length || targets.length > 3 || targets.some(t => !syncTargets.includes(t))) {
        throw new Error('没有选择有效的资源来源');
      }
      if (updatingConfig && targets.some(target => target !== 'all')) throw new Error('正在保存网盘配置，请稍候再同步');
      startLibrarySync([...new Set<SyncTarget>(targets)]);
      send(res, 202, libraryStatus());
    } else if (endpoint === '/api/desktop/cloud' || endpoint === '/api/desktop/config/import') {
      if (updatingConfig) throw new Error('正在保存另一项配置，请稍后重试');
      updatingConfig = true;
      try {
        if (endpoint === '/api/desktop/config/import') {
          send(res, 200, await importDesktopConfig(input));
        } else {
          const provider = input.provider;
          if (provider !== 'baidu' && provider !== 'quark') throw new Error('网盘类型无效');
          await connectDesktopCloud(provider, input);
          send(res, 200, libraryStatus());
        }
      } finally { updatingConfig = false; }
    } else if (endpoint === '/api/desktop/config/export') {
      send(res, 200, await exportDesktopConfig(input));
    } else {
      send(res, 404, { ok: false, error: '未找到此客户端操作' });
    }
  } catch (error) {
    send(res, 400, { ok: false, error: error instanceof SyntaxError ? '请求或备份文件格式无效' : String((error as Error).message).slice(0, 180) });
  }
}
