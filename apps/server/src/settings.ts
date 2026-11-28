// 运行时设置：data/settings.json 是唯一可写来源，环境变量仍可覆盖（CI/脚本不受影响）。
//
// 约定：
// - 只有 FIELDS 里声明过的键才接受 PATCH；键名、类型、范围都在这里校验。
// - secret 字段读接口默认打码，只有本机 + `reveal=1` 才给原文。
// - 每次成功写入都先备份旧文件，再往 logs/settings-audit.jsonl 记一条（谁改的、改前改后）。
// - effect='restart' 的字段改了要重启才生效，页面上会标出来；'instant' 的当场生效（消费方每次读）。
import fs from 'node:fs';
import path from 'node:path';
import { writeJson } from './db/atomic.ts';
import { dataDir } from './db/store.ts';
import { event } from './events.ts';

export type FieldType = 'string' | 'number' | 'bool';
export type Effect = 'instant' | 'restart';

export interface FieldSpec {
  key: string;
  group: string;
  label: string;
  hint?: string;
  type: FieldType;
  secret?: boolean;
  min?: number;
  max?: number;
  choices?: Array<{ value: string; label: string }>;
  env?: string;
  def: string | number | boolean;
  effect: Effect;
}

/** 允许在设置页里改的字段。新增字段必须先在这里声明，PATCH 才认。 */
export const FIELDS: FieldSpec[] = [
  {
    key: 'tmdbKey',
    group: '外部服务',
    label: 'TMDB API Key',
    hint: '取不到就用技能目录的 tmdb_key.txt。改完立刻生效（下一次请求即用新 key）。',
    type: 'string',
    secret: true,
    def: '',
    effect: 'instant',
  },
  {
    key: 'openlistUser',
    group: '外部服务',
    label: 'OpenList 用户名',
    hint: '默认 admin；与 OpenList 自己的账号一致。',
    type: 'string',
    def: 'admin',
    effect: 'instant',
  },
  {
    key: 'openlistPass',
    group: '外部服务',
    label: 'OpenList 密码',
    hint: '改完下次取 token 就用新密码；OpenList 重启后 token 失效会自动重登。',
    type: 'string',
    secret: true,
    def: '',
    effect: 'instant',
  },
  {
    key: 'openlistPort',
    group: '外部服务',
    label: 'OpenList 端口',
    hint: '本机 OpenList 监听端口，默认 5244。',
    type: 'number',
    min: 1,
    max: 65535,
    def: 5244,
    effect: 'instant',
  },
  {
    key: 'probeConc',
    group: '换片与获取',
    label: '画质探测并发',
    hint: '换片后 ffprobe 的并发数，默认 6。调高更快但会抢带宽。',
    type: 'number',
    min: 1,
    max: 16,
    def: 6,
    effect: 'instant',
  },
  {
    key: 'candTtlDays',
    group: '换片与获取',
    label: '候选缓存天数',
    hint: '站点候选缓存多久算新鲜，默认 14 天；过期仍可在搜索失败时兜底。',
    type: 'number',
    min: 1,
    max: 120,
    def: 14,
    effect: 'instant',
  },
  {
    key: 'transferTarget',
    group: '换片与获取',
    label: '转存目标目录',
    hint: '转存到网盘的哪个目录，默认 /video；多网盘时写成 /挂载名/video（OpenList 侧绝对路径）。',
    type: 'string',
    def: '/video',
    effect: 'instant',
  },
  { key: 'pansouUrl', group: '换片与获取', label: 'PanSou 服务地址', hint: '填写后优先查 PanSou，找不到时接着搜原站点。留空只查原站点。', type: 'string', def: '', effect: 'instant' },
  { key: 'pansouToken', group: '换片与获取', label: 'PanSou 访问令牌', hint: '自建服务启用认证时填写。', type: 'string', secret: true, def: '', effect: 'instant' },
      {
    key: 'davMount',
    group: '外部服务',
    label: '网盘挂载名',
    hint: 'OpenList 里挂百度网盘的挂载路径名（默认 baidu）。改动即时生效，不用重启。',
    type: 'string',
    def: 'baidu',
    effect: 'instant',
  },
  {
    key: 'davBase',
    group: '外部服务',
    label: 'WebDAV 完整地址（可选）',
    hint: '留空则用 http://127.0.0.1:<OpenList 端口>/dav/<挂载名>；换机器或走反向代理时填完整地址。',
    type: 'string',
    def: '',
    effect: 'instant',
  },
  {
    key: 'davAuth',
    group: '外部服务',
    label: 'WebDAV 认证（可选）',
    hint: '留空则用上面 OpenList 的账号密码；两者都空时退回内置默认值。',
    type: 'string',
    secret: true,
    def: '',
    effect: 'instant',
  },
  {
    key: 'serverPort',
    env: 'PORT',
    group: '服务运行',
    label: '服务端口',
    hint: '改完需重启服务才生效（看门狗会按新端口拉起）；端口被占用会起不来。',
    type: 'number',
    min: 1024,
    max: 65535,
    def: 5288,
    effect: 'restart',
  },
  {
    key: 'nodePath',
    group: '服务运行',
    label: 'Node 可执行文件',
    hint: '留空用内置路径；换机器时再改。重启后生效。',
    type: 'string',
    def: '',
    effect: 'instant',
  },
  {
    key: 'castTtlDays',
    group: '缓存与媒体',
    label: '演职员缓存天数',
    hint: '详情页人员表缓存多久算新鲜，默认 7 天。',
    type: 'number',
    min: 1,
    max: 90,
    def: 7,
    effect: 'instant',
  },
  {
    key: 'castMax',
    group: '缓存与媒体',
    label: '人员表人数上限',
    hint: '详情页最多显示几位演职员，默认 12。',
    type: 'number',
    min: 4,
    max: 24,
    def: 12,
    effect: 'instant',
  },
  {
    key: 'imgCacheDir',
    group: '缓存与媒体',
    label: '封面缓存目录',
    hint: '留空用内置目录；换盘时再改。',
    type: 'string',
    def: '',
    effect: 'instant',
  },
  {
    key: 'imgMaxMB',
    group: '缓存与媒体',
    label: '封面单张上限（MB）',
    hint: '超过就拒绝缓存，默认 8。',
    type: 'number',
    min: 1,
    max: 32,
    def: 8,
    effect: 'instant',
  },
  {
    key: 'mountMode',
    group: '网盘',
    label: '网盘切换',
    hint: '多网盘：按勾选显示；单盘：只显示该盘',
    type: 'string',
    def: 'multi',
    effect: 'instant',
  },
  {
    key: 'mountList',
    group: '网盘',
    label: '启用的网盘',
    hint: '逗号分隔，如 baidu,quark',
    type: 'string',
    def: 'baidu,quark',
    effect: 'instant',
  },
  {
    key: 'allowDowngrade',
    group: '换片与获取',
    label: '默认允许降画质',
    hint: '关掉时画质闸门会拦下「新源比旧源差」的换片；单次请求仍可用 allowDowngrade 覆盖。',
    type: 'bool',
    def: false,
    effect: 'instant',
  },
  { key: 'openlistUrl', group: '外部服务', label: 'OpenList API 地址', hint: '留空时使用本机和上面的端口', type: 'string', def: '', effect: 'instant' },
  { key: 'tmdbProxy', group: '外部服务', label: 'TMDB 代理地址', hint: '留空时沿用系统代理设置', type: 'string', secret: true, def: '', effect: 'instant' },
  { key: 'tmdbTimeoutMs', group: '外部服务', label: 'TMDB 请求超时（毫秒）', type: 'number', min: 500, max: 30000, def: 2500, effect: 'instant' },
  { key: 'ollamaEnabled', group: '外部服务', label: '启用 Ollama 找片', type: 'bool', def: true, effect: 'instant' },
  { key: 'ollamaUrl', group: '外部服务', label: 'Ollama API 地址', type: 'string', def: 'http://127.0.0.1:11434', effect: 'instant' },
  { key: 'ollamaModel', group: '外部服务', label: 'Ollama 模型', hint: '留空时自动选择已安装的模型', type: 'string', def: '', effect: 'instant' },
  { key: 'ollamaTimeoutMs', group: '外部服务', label: 'Ollama 请求超时（毫秒）', type: 'number', min: 500, max: 60000, def: 8000, effect: 'instant' },
  { key: 'baiduMountPath', group: '百度网盘', label: 'OpenList 挂载路径', hint: '选择已存在的百度存储。更换来源后按需要重新导入索引', type: 'string', def: '/baidu', effect: 'instant' },
  { key: 'baiduLibraryDir', group: '百度网盘', label: '入库目录', hint: '供连接测试、导入使用', type: 'string', def: '/video', effect: 'instant' },
  { key: 'baiduTransferCookie', group: '百度网盘', label: '分享转存 Cookie', hint: '独立于 OpenList 的 OAuth 授权。留空时使用旧配置', type: 'string', secret: true, def: '', effect: 'instant' },
  { key: 'quarkMountPath', group: '夸克网盘', label: 'OpenList 挂载路径', hint: '选择已存在的夸克存储。更换来源后按需要重新导入索引', type: 'string', def: '/quark', effect: 'instant' },
  { key: 'quarkLibraryDir', group: '夸克网盘', label: '入库目录', hint: '供连接测试、导入使用', type: 'string', def: '/影视资源', effect: 'instant' },
  { key: 'serverHost', group: '服务运行', label: '服务监听地址', env: 'HOST', type: 'string', def: '127.0.0.1', effect: 'restart', choices: [
    { value: '127.0.0.1', label: '仅本机' }, { value: '0.0.0.0', label: '局域网 IPv4' },
    { value: '::', label: '所有 IPv6 接口' },
  ] },
  { key: 'idleMinutes', group: '服务运行', label: '空闲退出时间（分钟）', hint: '0 表示停用', env: 'DSH_IDLE_MINUTES', type: 'number', min: 0, max: 1440, def: 5, effect: 'restart' },
  { key: 'mpvExe', group: '服务运行', label: 'mpv 可执行文件', hint: '留空时沿用播放器配置', type: 'string', def: '', effect: 'instant' },
  { key: 'mpvConfigDir', group: '服务运行', label: 'mpv 配置目录', type: 'string', def: '', effect: 'instant' },
  { key: 'ffprobePath', group: '服务运行', label: 'ffprobe 可执行文件', env: 'FFPROBE', type: 'string', def: '', effect: 'instant' },
];

function groupsOf(): string[] {
  const out: string[] = [];
  for (const f of FIELDS) if (!out.includes(f.group)) out.push(f.group);
  return out;
}

export interface SettingsFile {
  updatedAt?: string;
  updatedBy?: string;
  values: Record<string, unknown>;
}

export function settingsPath(): string {
  return path.join(dataDir(), 'settings.json');
}

let cache: { at: number; data: SettingsFile } | null = null;

function readRaw(): SettingsFile {
  const p = settingsPath();
  let mtime = 0;
  try {
    mtime = fs.statSync(p).mtimeMs;
  } catch {
    mtime = 0;
  }
  if (cache && cache.at === mtime) return cache.data;
  let data: SettingsFile = { values: {} };
  try {
    const raw = fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '');
    const o = JSON.parse(raw);
    if (o && typeof o === 'object' && o.values && typeof o.values === 'object') data = o as SettingsFile;
  } catch {
    data = { values: {} };
  }
  cache = { at: mtime, data };
  return data;
}

/** 供服务端代码读取：settings.json → fallback（通常是 env 或历史默认值）。 */
export function getSetting<T>(key: string, fallback: T): T {
  const v = readRaw().values[key];
  if (v === undefined || v === null || v === '') return fallback;
  if (typeof fallback === 'number') {
    const n = Number(v);
    return (Number.isFinite(n) ? n : fallback) as unknown as T;
  }
  if (typeof fallback === 'boolean') return Boolean(v) as unknown as T;
  return String(v) as unknown as T;
}

function specOf(key: string): FieldSpec | undefined {
  return FIELDS.find((f) => f.key === key);
}

function effective(f: FieldSpec): unknown {
  if (f.env && process.env[f.env] != null && process.env[f.env] !== '') return process.env[f.env];
  const stored = readRaw().values[f.key];
  return stored === undefined || stored === null || stored === '' ? f.def : stored;
}

function mask(s: string): string {
  if (!s) return '';
  if (s.length <= 8) return '••••';
  return s.slice(0, 3) + '…' + s.slice(-4);
}

export interface FieldView extends FieldSpec {
  value: string | number | boolean;
  set: boolean;
  source: 'settings.json' | '默认值' | '启动配置';
}

/** 给页面看：secret 打码；reveal=true 才给原文（路由侧已限定本机）。 */
export function settingsView(reveal: boolean | string = false): {
  updatedAt: string;
  updatedBy: string;
  groups: string[];
  fields: FieldView[];
  readOnly: Array<{ key: string; label: string; value: string }>;
} {
  const data = readRaw();
  const fields = FIELDS.map((f) => {
    const raw = effective(f);
    const set = data.values[f.key] !== undefined && data.values[f.key] !== '';
    let value: string | number | boolean = raw as string | number | boolean;
    if (f.secret && typeof raw === 'string' && reveal !== true && reveal !== f.key) value = mask(raw);
    const overridden = f.env && process.env[f.env] != null && process.env[f.env] !== '';
    return { ...f, def: f.secret ? '' : f.def, value, set, source: overridden ? ('启动配置' as const) : set ? ('settings.json' as const) : ('默认值' as const) };
  });
  return {
    updatedAt: data.updatedAt || '',
    updatedBy: data.updatedBy || '',
    groups: groupsOf(),
    fields,
    readOnly: [
      { key: 'dataDir', label: '数据目录', value: dataDir() },
      { key: 'indexFile', label: '索引文件', value: process.env.DSH_INDEX || '(技能目录 index.json)' },
      { key: 'node', label: 'Node', value: process.version },
    ],
  };
}

/** agent 用：字段说明，不含任何取值。 */
export function settingsSchema(): { groups: string[]; fields: Array<Omit<FieldSpec, 'def'> & { def: unknown }> } {
  return {
    groups: groupsOf(),
    fields: FIELDS.map((f) => ({ ...f, def: f.secret ? '' : f.def })),
  };
}

export interface PatchResult {
  ok: boolean;
  error?: string;
  field?: string;
  changed: string[];
  note?: string;
}

function coerce(f: FieldSpec, v: unknown): { ok: true; value: unknown } | { ok: false; error: string } {
  if (f.type === 'bool') {
    if (typeof v !== 'boolean') return { ok: false, error: `${f.key} 需要布尔值` };
    return { ok: true, value: v };
  }
  if (f.type === 'number') {
    const n = Number(v);
    if (!Number.isFinite(n)) return { ok: false, error: `${f.key} 需要数字` };
    if (f.min !== undefined && n < f.min) return { ok: false, error: `${f.key} 不能小于 ${f.min}` };
    if (f.max !== undefined && n > f.max) return { ok: false, error: `${f.key} 不能大于 ${f.max}` };
    return { ok: true, value: Math.floor(n) };
  }
  if (typeof v !== 'string') return { ok: false, error: `${f.key} 需要字符串` };
  const s = v.trim();
  const limit = f.secret ? 16384 : 500;
  if (s.length > limit) return { ok: false, error: `${f.label} 太长（最多 ${limit} 字）` };
  if (f.choices && !f.choices.some((choice) => choice.value === s)) return { ok: false, error: `${f.label} 选项无效` };
  if (s && f.key === 'tmdbKey' && !/^[a-f0-9]{32}$/i.test(s)) return { ok: false, error: 'TMDB API Key 需要 32 位十六进制字符' };
  if (s && ['openlistUrl', 'davBase', 'ollamaUrl', 'tmdbProxy', 'pansouUrl'].includes(f.key)) {
    try {
      const url = new URL(s);
      if (!['https:', 'http:'].includes(url.protocol) || url.search || url.hash ||
          (f.key !== 'tmdbProxy' && (url.username || url.password))) throw new Error();
    } catch {
      return { ok: false, error: `${f.label} 需要有效的 HTTP 或 HTTPS 地址` };
    }
  }
  if (s && ['baiduMountPath', 'quarkMountPath', 'baiduLibraryDir', 'quarkLibraryDir'].includes(f.key) &&
      (!s.startsWith('/') || /[\\?#]/.test(s) || s.split('/').some((part) => part === '..' || part === '.'))) {
    return { ok: false, error: `${f.label} 需要以 / 开头的网盘路径` };
  }
  return { ok: true, value: s };
}

/**
 * 应用一次增量修改。整体成功才落盘：任何一个字段校验失败，文件不动。
 */
export function patchSettings(input: Record<string, unknown>, actor = 'unknown'): PatchResult {
  if (!input || typeof input !== 'object') return { ok: false, error: '需要 JSON 对象', changed: [] };
  const keys = Object.keys(input);
  if (!keys.length) return { ok: false, error: '没有要改的字段', changed: [] };

  const next: Record<string, unknown> = { ...readRaw().values };
  const changed: string[] = [];
  for (const k of keys) {
    const f = specOf(k);
    if (!f) return { ok: false, error: `未知设置项：${k}`, field: k, changed: [] };
    const r = coerce(f, input[k]);
    if (!r.ok) return { ok: false, error: r.error, field: k, changed: [] };
    if (next[k] !== r.value) changed.push(k);
    next[k] = r.value;
  }
  if (!changed.length) return { ok: true, changed: [], note: '内容没有变化' };

  const file = settingsPath();
  const old = readRaw();
  const stamp = new Date().toISOString().replace('T', ' ').slice(0, 19);

  // 备份旧文件（第一次写入时旧文件可能不存在，忽略）
  try {
    if (fs.existsSync(file)) {
      const keep = `${file}.${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.bak`;
      fs.copyFileSync(file, keep);
    }
  } catch (e) {
    return { ok: false, error: `备份旧配置失败：${String(e).slice(0, 120)}`, changed: [] };
  }

  const doc: SettingsFile = { updatedAt: stamp, updatedBy: actor, values: next };
  try {
    writeJson(file, doc, true);
  } catch (e) {
    return { ok: false, error: `写入失败：${String(e).slice(0, 120)}`, changed: [] };
  }
  cache = null;
  pruneBackups(file);

  const diff = changed.map((k) => {
    const f = specOf(k)!;
    const before = old.values[k] === undefined ? f.def : old.values[k];
    const fmt = (v: unknown) => (f.secret ? (v ? '已设置' : '未设置') : String(v ?? ''));
    return { key: k, before: fmt(before), after: fmt(next[k]) };
  });
  event('settings.patch', { actor, changed: diff });
  return { ok: true, changed };
}

/** 只留最近 KEEP_BACKUPS 份 .bak，避免 data/ 里堆垃圾（备份会把它一起打包）。 */
const KEEP_BACKUPS = 10;
function pruneBackups(file: string): void {
  try {
    const dir = path.dirname(file);
    const base = path.basename(file) + '.';
    const olds = fs
      .readdirSync(dir)
      .filter((n) => n.startsWith(base) && n.endsWith('.bak'))
      .sort();
    for (const n of olds.slice(0, Math.max(0, olds.length - KEEP_BACKUPS))) {
      fs.unlinkSync(path.join(dir, n));
    }
  } catch {
    /* 清不掉就算了，不影响写入 */
  }
}

/** 只读环境信息（不写文件，测试用）。 */
export function resetSettingsCache(): void {
  cache = null;
}
