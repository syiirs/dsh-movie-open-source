import type { IncomingMessage, ServerResponse } from 'node:http';
import { openlistBase } from '../tools/mount.ts';
import { event } from '../events.ts';

/**
 * OpenList 反代：把 OpenList 的管理界面搬到本站同源下（/openlist/* → 127.0.0.1:5244）。
 *
 * 为什么要反代：跨端口直接 iframe 会被 OpenList 自己的登录态与相对路径搞乱，
 * 而且我们要用本站的 token 做门；反代后是同源、登录一次就够。
 *
 * 处理要点：
 * - 文本类型（html/js/css/json）把绝对路径 `/xxx` 改写成 `/openlist/xxx`，否则资源全落回站点根；
 * - 二进制（图片/视频/下载）原样流式转发，保留 Range 以便边下边播；
 * - 不吃 accept-encoding，让上游回明文，改写后再交给我们自己的压缩层。
 */

const TEXTY = /^(text\/|application\/(?:javascript|json|xml)|image\/svg)/i;
const MAX_REWRITE = 8 * 1024 * 1024;

function rewrite(s: string): string {
  return s
    // href="/x" / src="/x" / action="/x"
    .replace(/(\b(?:href|src|action)=["'])\/(?!openlist\/|\/)/gi, '$1/openlist/')
    // css: url(/x)
    .replace(/url\((['"]?)\/(?!openlist\/)/gi, 'url($1/openlist/')
    // js 里的绝对接口与资源前缀
    .replace(/(["'`])\/(api|assets|static|dav|manifest\.json|favicon\.ico|images)\//g, '$1/openlist/$2/')
    .replace(/(["'`])\/(manifest\.json|favicon\.ico)/g, '$1/openlist/$2');
}

export async function openlistRoute(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const rest = url.pathname.replace(/^\/openlist/, '') || '/';
  const target = openlistBase() + rest + (url.search || '');

  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (!v) continue;
    const key = k.toLowerCase();
    if (['host', 'connection', 'accept-encoding', 'content-length', 'upgrade', 'x-dsh-token'].includes(key)) continue;
    headers[key] = Array.isArray(v) ? v.join(', ') : String(v);
  }

  const method = String(req.method || 'GET').toUpperCase();
  const hasBody = !['GET', 'HEAD'].includes(method);

  let r: Response;
  try {
    r = await fetch(target, {
      method,
      headers,
      body: hasBody ? (req as unknown as BodyInit) : undefined,
      // @ts-expect-error Node 的 fetch 需要 duplex 才能流式上传
      duplex: hasBody ? 'half' : undefined,
      redirect: 'manual',
    });
  } catch (e) {
    event('openlist.proxy.fail', { path: rest, err: String(e).slice(0, 200) });
    const body = JSON.stringify({ ok: false, error: 'OpenList 未启动或不可达', detail: String(e).slice(0, 160) });
    res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
    return;
  }

  const ctype = String(r.headers.get('content-type') || '');
  const outHeaders: Record<string, string> = {};
  for (const [k, v] of r.headers.entries()) {
    const key = k.toLowerCase();
    if (['content-length', 'content-encoding', 'transfer-encoding', 'connection', 'content-security-policy'].includes(key)) continue;
    // OpenList 自己的 x-frame-options 会拦住 iframe
    if (key === 'x-frame-options') continue;
    outHeaders[key] = v;
  }

  if (TEXTY.test(ctype)) {
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length <= MAX_REWRITE) {
      let text = rewrite(buf.toString('utf8'));
      // SPA 里运行时拼的绝对地址（axios/fetch 直接给 '/api/...'）改不了源码，注入一段 shim 统一加前缀
      if (/text\/html/i.test(ctype)) {
        const shim = '<script>(function(){var P="/openlist";function fix(u){try{if(typeof u!=="string")return u;var a=document.createElement("a");a.href=u;if(a.origin!==location.origin)return u;if(a.pathname.indexOf(P)===0)return u;return P+a.pathname+a.search+a.hash;}catch(e){return u;}}var f=window.fetch;if(f){window.fetch=function(u,o){try{if(typeof u==="string")u=fix(u);else if(u&&u.url)u=fix(u.url);}catch(e){}return f.call(this,u,o);};}var xo=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){try{arguments[1]=fix(u);}catch(e){}return xo.apply(this,arguments);};})();<\/script>';
        text = text.replace(/<head[^>]*>/i, (m) => m + shim);
      }
      const body = Buffer.from(text, 'utf8');
      outHeaders['content-length'] = String(body.length);
      res.writeHead(r.status, outHeaders);
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }
    outHeaders['content-length'] = String(buf.length);
    res.writeHead(r.status, outHeaders);
    res.end(buf);
    return;
  }

  const len = r.headers.get('content-length');
  if (len) outHeaders['content-length'] = len;
  res.writeHead(r.status, outHeaders);
  if (req.method === 'HEAD' || !r.body) {
    res.end();
    return;
  }
  const reader = r.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) res.write(Buffer.from(value));
    }
  } catch {
    /* 客户端中途断开（拖进度条很常见），不用处理 */
  } finally {
    res.end();
  }
}
