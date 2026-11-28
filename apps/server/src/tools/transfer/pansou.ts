import type { SiteCandidate, SiteSearchResult } from './site.ts';

interface PanSouLink {
  url?: unknown;
  password?: unknown;
  note?: unknown;
}

interface PanSouResponse {
  code?: number;
  data?: { total?: number; merged_by_type?: { baidu?: PanSouLink[] } };
}

const BAIDU_LINK = /^\/s\/([a-z0-9_-]+)\/?$/i;
const EXTRACT_CODE = /^[a-z0-9]{4}$/i;

function baiduCandidate(row: PanSouLink): SiteCandidate | undefined {
  if (!row || typeof row.url !== 'string') return;
  const url = URL.parse(row.url);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.host !== 'pan.baidu.com' || url.username || url.password) return;
  const match = BAIDU_LINK.exec(url.pathname);
  if (!match) return;

  const href = new URL('https://pan.baidu.com/s/' + match[1]);
  const password = url.searchParams.get('pwd') || (typeof row.password === 'string' ? row.password.trim() : '');
  if (EXTRACT_CODE.test(password)) href.searchParams.set('pwd', password);
  const text = typeof row.note === 'string' ? row.note.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
  return { href: href.href, text: text || '百度网盘分享链接' };
}

export async function searchPanSou(
  title: string,
  baseUrl: string,
  token: string,
  timeoutMs: number,
  refresh: boolean,
): Promise<SiteSearchResult> {
  const start = Date.now();
  const fail = (err: string): SiteSearchResult => ({ ok: false, title, links: [], err, ms: Date.now() - start });
  try {
    const url = new URL(baseUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      return fail('PanSou 服务地址无效');
    }
    url.pathname = url.pathname.replace(/\/+$/, '') + '/api/search';
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: JSON.stringify({ kw: title, res: 'merge', cloud_types: ['baidu'], refresh }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status === 401 || response.status === 403) return fail('PanSou 授权失败，请检查访问令牌');
    if (!response.ok) return fail(`PanSou 搜索失败（HTTP ${response.status}）`);

    const body: PanSouResponse = await response.json();
    if (body?.code !== 0 || typeof body.data?.total !== 'number') return fail('PanSou 搜索返回异常');
    const rows = body.data.merged_by_type?.baidu ?? [];
    if (!Array.isArray(rows)) return fail('PanSou 返回的候选格式无效');

    const links = new Map<string, SiteCandidate>();
    for (const row of rows) {
      const candidate = baiduCandidate(row);
      if (candidate && !links.has(candidate.href)) links.set(candidate.href, candidate);
    }
    if (!links.size) return fail('PanSou 没有找到可交给百度转存的分享链接');
    return { ok: true, title, links: [...links.values()], ms: Date.now() - start };
  } catch (error) {
    return fail(error instanceof Error && error.name === 'TimeoutError'
      ? 'PanSou 搜索超时'
      : '无法读取 PanSou 搜索结果，请检查服务地址和运行状态');
  }
}
