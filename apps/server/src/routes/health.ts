import type http from 'node:http';
import os from 'node:os';
import { stats, DB_PATH } from '../db/index.ts';

const VERSION = '0.0.2';
const STARTED = Date.now();

/** 可用的局域网地址（过滤回环、169.254、Hyper-V 的 172.16-31） */
function lanUrls(): string[] {
  const out: string[] = [];
  const port = process.env.PORT || '5288';
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const ip = a.address;
      if (ip.startsWith('169.254.')) continue;
      const m = /^172\.(\d+)\./.exec(ip);
      if (m && +m[1] >= 16 && +m[1] <= 31) continue;
      if (/vEthernet|Hyper-V|Loopback|WSL/i.test(name)) continue;
      out.push(`http://${ip}:${port}`);
    }
  }
  return out;
}

export function healthRoute(_req: http.IncomingMessage, res: http.ServerResponse) {
  let counts: any = null;
  let dbError: string | null = null;
  try {
    counts = stats();
  } catch (e: any) {
    dbError = String(e?.message || e);
  }
  const body = {
    ok: !dbError,
    version: VERSION,
    uptimeSec: Math.round((Date.now() - STARTED) / 1000),
    db: DB_PATH,
    counts,
    error: dbError,
    features: { write: true, refresh: true, comments: true, fts: true },
    lan: lanUrls(),
  };
  res.writeHead(dbError ? 500 : 200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}
