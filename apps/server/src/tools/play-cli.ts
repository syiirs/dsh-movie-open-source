// B 批入口：mpvplay:// 协议 → Node 起播（PS 只剩一行调用）
// 用法:
//   node --experimental-strip-types --no-warnings play-cli.ts "mpvplay://play?dav=video%2Fxxx&ep=2"
//   PLAY_REQ='{"dav":"video/xxx"}' node ... play-cli.ts
//   加 --dump <file> 只导出 mpv 参数不启动（验收用）
import { startPlay, type StartResult } from './play/start.ts';
import type { PlayReq } from './play/resolve.ts';

function parseUri(uri: string): { action: string; q: Record<string, string> } {
  const i = uri.indexOf('?');
  const head = i < 0 ? uri : uri.slice(0, i);
  const tail = i < 0 ? '' : uri.slice(i + 1);
  const action = (head.replace(/^mpvplay:\/\//i, '').replace(/\/+$/, '') || 'play').toLowerCase();
  const q: Record<string, string> = {};
  for (const kv of tail.split('&')) {
    if (!kv) continue;
    const eq = kv.indexOf('=');
    const k = eq < 0 ? kv : kv.slice(0, eq);
    const v = eq < 0 ? '' : kv.slice(eq + 1);
    const dec = (s: string) => {
      try {
        return decodeURIComponent(s.replace(/\+/g, ' '));
      } catch {
        return s;
      }
    };
    if (k) q[dec(k)] = dec(v);
  }
  return { action, q };
}

const argv = process.argv.slice(2);
let uri = '';
let dump: string | null = null;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--dump') {
    dump = argv[++i] || '';
  } else if (a.startsWith('--dump=')) {
    dump = a.slice(7);
  } else if (!uri && !a.startsWith('--')) {
    uri = a;
  }
}

let req: PlayReq | null = null;
if (process.env.PLAY_REQ) {
  try {
    req = JSON.parse(process.env.PLAY_REQ) as PlayReq;
  } catch {
    req = null;
  }
}
if (!req && uri) {
  const { action, q } = parseUri(uri);
  if (action !== 'play') {
    console.log(JSON.stringify({ ok: false, code: 2, err: 'unsupported action: ' + action }));
    process.exit(2);
  }
  req = {
    dav: q.dav || '',
    ep: q.ep,
    season: q.season,
    start: q.start,
    t: q.t,
    file: q.file,
    resume: q.resume === '1',
    scope: q.scope === 'tv' || q.scope === 'movie' ? q.scope : undefined,
    mode: q.mode,
    interp: q.interp,
  } as PlayReq;
}
if (!req || !req.dav) {
  console.log(JSON.stringify({ ok: false, code: 2, err: 'no dav' }));
  process.exit(2);
}

const res: StartResult = await startPlay(req, { dump });

// 大参数 dump 场景不打整份 JSON（避免 PS 侧再解析）
const brief = dump
  ? { ok: res.ok, code: res.code, dumped: res.dumped, mode: res.mode, urls: res.urls, err: res.err }
  : res;
console.log(JSON.stringify(brief));
if (dump && res.ok) {
  process.exit(0);
}
process.exit(res.ok ? 0 : res.code || 1);
