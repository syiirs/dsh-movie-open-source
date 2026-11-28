import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { getDb } from '../db/index.ts';
import { davUrl } from '../tools/dav.ts';
import { isVideo } from '../tools/group.ts';
import { davAuthHeader } from '../tools/mount.ts';

function decodeXml(value: string): string {
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (encoded, key: string) => {
    if (key[0] !== '#') return entities[key] ?? encoded;
    const point = key[1].toLowerCase() === 'x' ? Number.parseInt(key.slice(2), 16) : Number(key.slice(1));
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : '';
  });
}

export function parseCompanionComments(xml: string) {
  const rows = [];
  for (const match of xml.matchAll(/<d\s+[^<>]*?\bp="([^"<>]{1,180})"[^<>]*>([^<]{1,500})<\/d>/gu)) {
    const [time] = match[1].split(',');
    const seconds = Number(time);
    const text = decodeXml(match[2]).replace(/[\r\n\t]+/g, ' ').trim();
    if (Number.isFinite(seconds) && seconds >= 0 && text) rows.push({ seconds, text });
    if (rows.length >= 15000) break;
  }
  return rows.sort((left, right) => left.seconds - right.seconds);
}

export async function companionMedia(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const finish = (code: number, value?: unknown) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(value ?? null));
  };
  const dav = url.searchParams.get('dav') || '';
  const file = url.searchParams.get('file') || '';
  if (!dav || !file || file.length > 900 || !isVideo(file) ||
      !getDb().prepare('SELECT 1 FROM files WHERE dav=? AND p=?').get(dav, file)) {
    finish(404, { error: '片库里找不到此视频' });
    return;
  }
  const comments = url.pathname.endsWith('/comments');
  const abort = new AbortController();
  const deadline = setTimeout(() => abort.abort(), 15000);
  res.once('close', () => abort.abort());
  try {
    const range = req.headers.range;
    if (!comments && range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) {
      finish(416, { error: '不支持这个分段范围' });
      return;
    }
    const source = comments ? file.replace(/\.[^.\/]+$/u, '.xml') : file;
    const response = await fetch(davUrl(source), {
      headers: {
        Authorization: davAuthHeader(),
        'Accept-Encoding': 'identity',
        ...(!comments && range ? { Range: range } : {}),
      },
      signal: abort.signal,
    });
    if (comments) {
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        finish(200, { items: [] });
        return;
      }
      const reader = response.body.getReader();
      const output: Buffer[] = [];
      let size = 0;
      try {
        for (;;) {
          const piece = await reader.read();
          if (piece.done) break;
          size += piece.value.length;
          if (size > 2 * 1024 * 1024) throw new Error('弹幕文件过大');
          output.push(Buffer.from(piece.value));
        }
      } finally { await reader.cancel().catch(() => {}); }
      finish(200, { items: parseCompanionComments(Buffer.concat(output).toString('utf8')) });
      return;
    }
    clearTimeout(deadline);
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      finish(response.status === 416 ? 416 : 502, { error: '网盘视频暂时无法读取' });
      return;
    }
    const headers: Record<string, string> = {
      'Content-Type': response.headers.get('content-type') || 'application/octet-stream',
      'Cache-Control': 'private, no-store',
    };
    for (const key of ['accept-ranges', 'content-length', 'content-range']) {
      const value = response.headers.get(key);
      if (value) headers[key] = value;
    }
    res.writeHead(response.status, headers);
    await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), res);
  } catch {
    if (!res.headersSent && !res.destroyed) finish(502, { error: comments ? '弹幕暂时无法读取' : '网盘视频暂时无法读取' });
  } finally { clearTimeout(deadline); }
}
