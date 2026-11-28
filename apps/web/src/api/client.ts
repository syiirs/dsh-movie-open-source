import type { DesktopPreferences, Drive, LibrarySource, LibraryStatus } from '../../../../packages/shared/src/desktop-library';

/** 唯一网络出口：所有请求都走这里，方便统一加 X-Auth、错误处理与埋点。 */
const ENV_BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/$/, '');

/**
 * file:// 打开（单文件构建）时没有同源后端，只能显式指向本机服务：默认生产端口 5288，
 * 换端口用 VITE_API_BASE 覆盖。http(s) 下优先走相对路径（同源），不写死端口。
 */
function defaultBase(): string {
  if (ENV_BASE) return ENV_BASE;
  if (typeof location !== 'undefined' && location.protocol.startsWith('http')) return '';
  return 'http://127.0.0.1:5288';
}

export const API_BASE = defaultBase();

declare global {
  interface Window {
    /** A1：首页由服务端内联注入，非本机访问写接口时要用 */
    __DSH_TOKEN?: string;
  }
}

/** 统一鉴权头：首页注入了 token 就带上（本机回环由服务端豁免）。 */
function authHeaders(): Record<string, string> {
  const t = typeof window !== 'undefined' ? window.__DSH_TOKEN : '';
  return t ? { 'X-DSH-Token': String(t) } : {};
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(API_BASE + path, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...authHeaders(),
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text }; }
  if (!res.ok || (body && body.ok === false)) {
    const detail = [body?.error, body?.err, res.statusText]
      .find((value) => typeof value === 'string' && value.trim());
    throw new ApiError(res.status, detail || `请求失败（HTTP ${res.status}）`);
  }
  return body as T;
}

export type ListParams = {
  tab?: 'net' | 'all';
  page?: number;
  size?: number;
  q?: string;
  kind?: string;
  genre?: string;
  region?: string;
  yearFrom?: number;
  yearTo?: number;
  scoreMin?: number;
  sort?: 'score' | 'year' | 'size' | 'pop' | 'title' | 'recent';
};

export type ListResp = {
  ok: boolean;
  tab: string;
  page: number;
  size: number;
  total: number;
  ms?: number;
  items: any[];
};

export type DetailResp = { ok: boolean; item: any };

export type SearchResp = {
  ok: boolean;
  q: string;
  ms: number;
  net: any[];
  all: any[];
};

function qs(params: Record<string, unknown>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    p.set(k, String(v));
  }
  return p.toString();
}

export interface CastItem {
  name: string;
  role: string;
  profile: string;
}

export const api = {
  desktopLibrary: () => request<LibraryStatus>('/api/desktop/library'),
  syncDesktopLibrary: (targets: LibrarySource[]) =>
    request<LibraryStatus>('/api/desktop/library', { method: 'POST', body: JSON.stringify({ targets }) }),
  connectDesktopCloud: (provider: Drive, mount: string, library: string, credentials?: Record<string, string>) =>
    request<LibraryStatus>('/api/desktop/cloud', { method: 'POST', body: JSON.stringify({ provider, mount, library, credentials }) }),
  exportDesktopConfig: (preferences: DesktopPreferences, encrypted: boolean, password: string) =>
    request<unknown>('/api/desktop/config/export', { method: 'POST', body: JSON.stringify({ preferences, encrypted, password }) }),
  importDesktopConfig: (document: unknown, password: string) =>
    request<{ preferences: DesktopPreferences; warnings: string[] }>('/api/desktop/config/import', { method: 'POST', body: JSON.stringify({ document, password }) }),
  health: () => request<{ ok: boolean; version: string; uptimeSec: number; counts: Record<string, number | null>; features?: Record<string, boolean> }>('/api/health'),

  /** F3：health 面板（库大小 + 日志尾部） */
  diag: () => request<{
    ok: boolean;
    db: string;
    dbSizeMB: number;
    counts: Record<string, number | null> | null;
    logs: { access: string[]; errors: string[] };
    alert: string | null;
  }>('/api/diag'),

  list: (params: ListParams = {}) => request<ListResp>('/api/list?' + qs(params)),

  detail: (dav: string, scope?: string) => request<DetailResp>('/api/detail/' + encodeURIComponent(dav) + (scope ? '?scope=' + encodeURIComponent(scope) : '')),

  /** 详情页人员表（TMDB）；取不到时 items 为空，前端据此不渲染 */
  cast: (p: { dav?: string; title: string; year?: number; kind?: string }) =>
    request<{ ok: boolean; items: CastItem[]; cached?: boolean; failed?: boolean }>('/api/cast?' + qs(p)),

  allItem: (id: string) => request<{ ok: boolean; item: any }>('/api/all/' + encodeURIComponent(id)),

  search: (q: string, limit = 20, filters: Omit<ListParams, 'q' | 'tab' | 'page' | 'size'> = {}) =>
    request<SearchResp>('/api/search?' + qs({ q, limit, ...filters })),

  history: (limit = 12) => request<{ ok: boolean; items: any[] }>('/api/history?' + qs({ limit })),

  tvStatus: (title: string, year?: number | string | null, kind?: string | null) => {
    const q = new URLSearchParams({ title: String(title || '') });
    if (year) q.set('year', String(year));
    if (kind) q.set('kind', String(kind));
    return request<{ ok: boolean; info: any }>('/api/tvstatus?' + q.toString());
  },

  // ---- B4 写操作 ----
  progress: (p: { dav: string; season?: number; ep?: number; pos?: number; dur?: number; file?: string }) =>
    request<{ ok: boolean; item?: any }>('/api/progress', { method: 'POST', body: JSON.stringify(p) }),

  covers: (p: { title: string; year?: number; kind?: string }) =>
    request<{ ok: boolean; items: Array<{ id: number; name: string; year?: number; cover: string }> }>('/api/covers?' + qs(p)),
  rename: (p: { dav: string; title: string; titleOrig?: string; cover?: string; meta?: any; part?: number; partType?: string }) =>
    request<{ ok: boolean; title?: string; old?: string; error?: string }>('/api/rename', {
      method: 'POST',
      body: JSON.stringify(p),
    }),

  comments: (title: string) => request<{ ok: boolean; items: any[] }>('/api/comments?' + qs({ title })),

  comment: (p: { title: string; text: string; user?: string }) =>
    request<{ ok: boolean; item?: any }>('/api/comments', { method: 'POST', body: JSON.stringify(p) }),

  settings: (reveal = false, key = '') => request<any>('/api/settings' + (reveal ? '?reveal=1&key=' + encodeURIComponent(key) : '')),
  patchSettings: (patch: Record<string, unknown>) =>
    request<any>('/api/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ __actor: 'settings-page', ...patch }),
    }),
  cloudSettings: (provider: 'baidu' | 'quark') => request<any>('/api/settings/cloud/' + provider),
  patchCloudSettings: (provider: 'baidu' | 'quark', revision: string, patch: Record<string, unknown>) =>
    request<any>('/api/settings/cloud/' + provider, { method: 'PATCH', body: JSON.stringify({ revision, patch }) }),
  testSettingsConnection: (service: 'baidu' | 'quark' | 'openlist' | 'tmdb' | 'ollama') =>
    request<{ ok: boolean; message: string; models?: string[] }>('/api/settings/test/' + service, { method: 'POST' }),
  refreshPreview: (dav: string) =>
    request<any>('/api/refresh-preview', { method: 'POST', body: JSON.stringify({ dav }) }),

  refresh: (dav: string, url: string) =>
    request<any>('/api/refresh', { method: 'POST', body: JSON.stringify({ dav, url, completeCollection: true }) }),

  /** 「获取资源」：第一步搜站点选源（作业），第二步真转存（作业） */
  fetchPreview: (p: { title: string; year?: number; kind?: string }) =>
    request<{ ok: boolean; jobId: string; stage?: string }>('/api/fetch/preview', {
      method: 'POST',
      body: JSON.stringify(p),
    }),
  fetchRun: (p: { title: string; href?: string; pwd?: string }) =>
    request<{ ok: boolean; jobId: string; stage?: string }>('/api/fetch/run', {
      method: 'POST',
      body: JSON.stringify(p),
    }),

  /** 作业查询/取消（换片、获取资源共用） */
  job: (id: string) => request<any>('/api/jobs/' + encodeURIComponent(id)),
  jobCancel: (id: string) =>
    request<any>('/api/jobs/' + encodeURIComponent(id) + '/cancel', { method: 'POST' }),

  nlSearch: (q: string) =>
    request<any>('/api/nl', { method: 'POST', body: JSON.stringify({ q }) }),
  introDetect: (dav: string) => request<any>('/api/intro-detect', { method: 'POST', body: JSON.stringify({ dav }) }),
  setInterp: (p: { dav: string; type: string; no: number; interp: 0 | 1 }) =>
    request<any>('/api/interp', { method: 'POST', body: JSON.stringify(p) }),
  setIntro: (dav: string, start: number, end: number) =>
    request<any>('/api/intro', { method: 'POST', body: JSON.stringify({ dav, start, end }) }),
};

/** 本地账号（只做个性化：头像 + 网盘偏好，不影响其它接口鉴权） */
export const authApi = {
  _key: 'dsh_token',
  token(): string {
    try {
      return localStorage.getItem('dsh_token') || '';
    } catch {
      return '';
    }
  },
  me: () =>
    request<any>('/api/auth/me', { headers: { 'x-dsh-token': authApi.token() } }),
  login: (p: { username: string; password: string }) =>
    request<any>('/api/auth/login', { method: 'POST', body: JSON.stringify(p) }),
  register: (p: { username: string; password: string; nickname?: string }) =>
    request<any>('/api/auth/register', { method: 'POST', body: JSON.stringify(p) }),
  logout: () =>
    request<any>('/api/auth/logout', { method: 'POST', headers: { 'x-dsh-token': authApi.token() } }),
  patchMe: (p: { nickname?: string; avatar?: string; settings?: Record<string, unknown> }) =>
    request<any>('/api/auth/me', {
      method: 'PATCH',
      body: JSON.stringify(p),
      headers: { 'x-dsh-token': authApi.token() },
    }),
};

export type TvStatusInfo = (import('@shared').SeriesStatus & { year?: number }) | null;

/** 补卡片用的 TMDB 状态：完结状态 + 总季/集数（服务端有 7 天缓存）。 */
export function tvStatus(title: string, year?: number | string | null, kind?: string | null): Promise<{ ok: boolean; info: TvStatusInfo }> {
  const q = new URLSearchParams({ title: String(title || '') });
  if (year) q.set('year', String(year));
  if (kind) q.set('kind', String(kind));
  return request(`/api/tvstatus?${q.toString()}`);
}
