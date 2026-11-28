/**
 * B2：百度网盘分享转存（纯 Node，无浏览器 UI）。
 *
 * 原来这一步靠 ego 在分享页里点「保存到网盘」，或在页面里 `page.evaluate(fetch(...))`；
 * 现在改为 Node 直接打百度 web 接口：
 *   1. GET  https://pan.baidu.com/s/<short>  → 提取码页（/share/init）里的 `window.yunData`
 *      给出 bdstoken / share_uk / shareid；
 *   2. 需要提取码时 POST /share/verify → 服务端下发 BDCLND，返回 `randsk` 即 sekey；
 *   3. GET  /share/list  → 根目录 fs_id 列表（目录也要带上，转存会连带整棵子树）；
 *   4. POST /share/transfer（带 sekey）→ 保存到目标目录。
 *
 * 实测坑：
 *   - verify 的 `surl` 必须用 `/share/init?surl=` 里的值（比短链少首位字符），用短链 ID 会 errno 105；
 *   - 不带 sekey 时第一次能过、重复调用会变成 duplicated/200025，稳定写法是每次都带；
 *   - transfer 的 path 是**保存目标目录**（如 `/video`），不存在会 errno 2「转存路径不存在」；
 *   - Node 的 fetch 遇到百度部分页面会 gzip 头错乱，请求统一带 `accept-encoding: identity`。
 */

import { absorbSetCookie, cookieHeader, type CookieJar } from './cookie.ts';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const PAN = 'https://pan.baidu.com';

export interface ShareLink {
  /** 短链 ID，如 1esIRLvg5qbQui0--cHWeCg */
  short: string;
  /** 提取码（没有则空） */
  pwd: string;
}

export interface ShareFile {
  fs_id: string;
  name: string;
  isdir: boolean;
  size: number;
}

export interface TransferResult {
  ok: boolean;
  errno: number;
  msg: string;
  /** 转存的顶层条目名（目录名/文件名） */
  names: string[];
  files: ShareFile[];
  shareid: string;
  /** 目标目录（百度侧路径） */
  path: string;
  sekey: string;
  ms: number;
}

export const TRANSFER_ERR: Record<number, string> = {
  0: '成功',
  2: '转存路径不存在',
  4: '同一分享二次转存被拒（百度限制，已有同名目录；可换候选或稍后重试）',
  12: '转存失败（可能空间不足或同名冲突）',
  105: '分享链接参数错误',
  [-9]: '提取码验证失败',
  200025: '提取码输入错误',
};

export function parseShareLink(raw: string): ShareLink | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  const short = (s.match(/pan\.baidu\.com\/s\/([A-Za-z0-9_-]+)/) || [])[1];
  if (!short) return null;
  const pwd = (s.match(/[?&]pwd=([A-Za-z0-9]{4})/) || [])[1] || '';
  return { short, pwd };
}

interface YunData {
  bdstoken: string;
  uk: string;
  share_uk: string;
  shareid: string;
  loginstate: string;
}

/**
 * 分享页（/share/init）把账号与分享信息放在
 * `<script id="locals-data" type="application/json">{…}</script>` 里；
 * 页面里那行 `window.yunData = { … }` 只是运行时拼装的模板，直接正则取不到值，
 * 所以优先解析 locals-data，取不到再退回旧的 window.yunData 正则。
 */
function pickYunData(html: string): YunData | null {
  const m = html.match(/<script id="locals-data" type="application\/json">([\s\S]*?)<\/script>/);
  if (m) {
    try {
      const j = JSON.parse(m[1]) as any;
      const out: YunData = {
        bdstoken: String(j.bdstoken || ''),
        uk: String(j.uk || ''),
        share_uk: String(j.share_uk || ''),
        shareid: String(j.shareid || ''),
        loginstate: String(j.loginstate ?? ''),
      };
      if (out.share_uk && out.shareid) return out;
    } catch {}
  }
  const at = html.indexOf('window.yunData=');
  if (at < 0) return null;
  const seg = html.slice(at + 'window.yunData='.length, at + 3000);
  const pick = (k: string): string => {
    const mm = seg.match(new RegExp(`${k}\\s*:\\s*['"]?([^'",}]+)`));
    return mm ? mm[1].trim() : '';
  };
  const out = {
    bdstoken: pick('bdstoken'),
    uk: pick('uk'),
    share_uk: pick('share_uk'),
    shareid: pick('shareid'),
    loginstate: pick('loginstate'),
  };
  return out.share_uk && out.shareid ? out : null;
}

interface PanResponse {
  status: number;
  url: string;
  text: string;
}

async function panFetch(
  jar: CookieJar,
  url: string,
  opt: { method?: string; referer?: string; body?: string; json?: boolean } = {},
): Promise<PanResponse> {
  const res = await fetch(url, {
    method: opt.method || 'GET',
    redirect: 'follow',
    headers: {
      'user-agent': UA,
      cookie: cookieHeader(jar),
      referer: opt.referer || `${PAN}/`,
      'accept-language': 'zh-CN,zh;q=0.9',
      'accept-encoding': 'identity',
      ...(opt.json ? { 'x-requested-with': 'XMLHttpRequest' } : {}),
      ...(opt.body ? { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' } : {}),
    },
    body: opt.body,
    signal: AbortSignal.timeout(30000),
  });
  absorbSetCookie(jar, res);
  return { status: res.status, url: res.url, text: await res.text() };
}

function jsonOf(text: string): any {
  const s = String(text || '').trim();
  const at = s.indexOf('{');
  if (at < 0) return null;
  try {
    return JSON.parse(s.slice(at));
  } catch {
    return null;
  }
}

/**
 * 把分享链接转存到 `target`（百度侧绝对路径，如 `/video`）。
 * `target` 必须已存在，本函数不创建目录。
 */
export async function transferShare(
  jar: CookieJar,
  link: ShareLink,
  opts: { target?: string; keepSeKey?: string; dryRun?: boolean } = {},
): Promise<TransferResult> {
  const t0 = Date.now();
  const target = opts.target || '/video';
  const base: TransferResult = {
    ok: false,
    errno: -1,
    msg: '',
    names: [],
    files: [],
    shareid: '',
    path: target,
    sekey: '',
    ms: 0,
  };

  // 1) 打开分享页（可能落在 /share/init 提取码页，yunData 仍然在页面里）
  const first = await panFetch(jar, `${PAN}/s/${link.short}`);
  // verify/list 用的 surl 是短链 ID 去掉开头的 "1"（老格式），
  // 例：/s/1esIRLvg5qbQui0--cHWeCg → surl=esIRLvg5qbQui0--cHWeCg；用整段短链会 errno 105。
  const surl = (first.url.match(/share\/init\?surl=([A-Za-z0-9_-]+)/) || [])[1] || link.short.replace(/^1(?=.)/, '');
  const yun = pickYunData(first.text);
  if (!yun) {
    return { ...base, errno: 105, msg: '分享页里没有 yunData（链接失效 / 需要登录）', ms: Date.now() - t0 };
  }
  const referer = /share\/init/.test(first.url) ? first.url : `${PAN}/s/${link.short}`;

  // 2) 提取码 → BDCLND + sekey
  let sekey = opts.keepSeKey || '';
  if (!sekey) {
    if (/share\/init/.test(first.url) || link.pwd) {
      const v = await panFetch(
        jar,
        `${PAN}/share/verify?surl=${surl}&t=${Date.now()}&channel=chunlei&web=1&app_id=250528&clienttype=0`,
        { method: 'POST', referer, body: 'pwd=' + encodeURIComponent(link.pwd), json: true },
      );
      const vj = jsonOf(v.text) || {};
      if (vj.errno !== 0) {
        return { ...base, errno: Number(vj.errno ?? 105), msg: TRANSFER_ERR[Number(vj.errno)] || '提取码校验失败', ms: Date.now() - t0 };
      }
      sekey = vj.randsk ? decodeURIComponent(vj.randsk) : '';
    }
  }

  // 3) 列根目录
  const listUrl =
    `${PAN}/share/list?uk=${yun.share_uk}&shareid=${yun.shareid}&shorturl=${surl}` +
    `&dir=/&root=1&order=other&desc=1&showempty=0&web=1&page=1&num=100&t=${Date.now()}` +
    `&channel=chunlei&app_id=250528&clienttype=0`;
  const lr = await panFetch(jar, listUrl, { referer, json: true });
  const lj = jsonOf(lr.text) || {};
  if (lj.errno !== 0) {
    return {
      ...base,
      shareid: yun.shareid,
      errno: Number(lj.errno ?? 2),
      msg: lj.show_msg || TRANSFER_ERR[Number(lj.errno)] || '列目录失败',
      ms: Date.now() - t0,
    };
  }
  const files: ShareFile[] = (lj.list || [])
    .map((f: any) => ({ fs_id: String(f.fs_id || ''), name: String(f.server_filename || ''), isdir: !!f.isdir, size: Number(f.size || 0) }))
    .filter((f: ShareFile) => f.fs_id);
  if (!files.length) {
    return { ...base, shareid: yun.shareid, errno: 3, msg: '分享页里没有文件', ms: Date.now() - t0 };
  }

  // 4) 转存（目录也带 fs_id，整棵子树一起过去）；dryRun 只列不存
  if (opts.dryRun) {
    return {
      ...base,
      ok: true,
      errno: 0,
      msg: 'dry-run：只列出分享内容',
      names: files.map((f) => f.name),
      files,
      shareid: yun.shareid,
      sekey,
      ms: Date.now() - t0,
    };
  }
  const qs = new URLSearchParams({
    shareid: yun.shareid,
    from: yun.share_uk,
    bdstoken: yun.bdstoken,
    channel: 'chunlei',
    web: '1',
    app_id: '250528',
    clienttype: '0',
  });
  if (sekey) qs.set('sekey', sekey);
  const body =
    'fsidlist=' + encodeURIComponent(JSON.stringify(files.map((f) => f.fs_id))) +
    '&path=' + encodeURIComponent(target);
  const tr = await panFetch(jar, `${PAN}/share/transfer?${qs.toString()}`, {
    method: 'POST',
    referer,
    body,
    json: true,
  });
  const tj = jsonOf(tr.text) || {};
  const errno = Number(tj.errno ?? -1);
  const dupNames: string[] = ((tj.duplicated && tj.duplicated.list) || []).map((d: any) => String(d.server_filename || ''));
  const extraNames: string[] = ((tj.extra && tj.extra.list) || []).map((d: any) => String(d.to || d.from || '').split('/').filter(Boolean).pop() || '');
  const ok = errno === 0;
  const names = ok ? (extraNames.length ? extraNames : dupNames.length ? dupNames : files.map((f) => f.name)) : [];
  return {
    ok,
    errno,
    msg: ok ? '成功' : tj.show_msg || TRANSFER_ERR[errno] || `errno ${errno}`,
    names,
    files,
    shareid: yun.shareid,
    sekey,
    path: target,
    ms: Date.now() - t0,
  };
}

/** 探测分享链接（只读）：返回文件列表，不转存 */
export async function peekShare(
  jar: CookieJar,
  link: ShareLink,
): Promise<{ ok: boolean; errno: number; msg: string; files: ShareFile[] }> {
  const r = await transferShare(jar, link, { dryRun: true });
  return { ok: r.ok, errno: r.errno, msg: r.msg, files: r.files };
}
