/**
 * 网盘挂载点的唯一解析口（A 版：只做配置化，不改数据模型）。
 *
 * 取值优先级（高 → 低）：
 *   1. 环境变量 DAV_ROOT / DAV_AUTH（脚本、一次性排障用）
 *   2. 设置页 data/settings.json（davBase / davMount / openlistPort / openlistUser / openlistPass）
 *   3. 写死的历史默认值（http://127.0.0.1:5244/dav/baidu，授权由设置提供）
 *
 * 注意：这里只决定「访问哪个挂载点」，不改变 data/*.json 里 dav 的形态
 * （仍是 video/xxx 单根相对路径）。要做多网盘，得再来一次路径模型迁移，那是另一笔账。
 */
import { getSetting } from '../settings.ts';
import { cfg } from './play/config.ts';

const FALLBACK_BASE = 'http://127.0.0.1:5244/dav/baidu';
const FALLBACK_AUTH = 'admin:';

/** 当前生效的 WebDAV 根地址（不带结尾斜杠）。 */
export function openlistBase(defaultPort = Number(cfg('openlistPort', '5244')) || 5244): string {
  return getSetting('openlistUrl', '').replace(/\/+$/, '') || `http://127.0.0.1:${getSetting('openlistPort', defaultPort)}`;
}

export function openlistLogin(): { username: string; password: string } {
  const [fallback, ...parts] = FALLBACK_AUTH.split(':');
  return {
    username: getSetting('openlistUser', cfg('openlistUser', fallback)),
    password: getSetting('openlistPass', cfg('openlistPass', '') || parts.join(':')),
  };
}

export type CloudProvider = 'baidu' | 'quark';

export function cloudMount(provider: CloudProvider): string {
  return '/' + getSetting(`${provider}MountPath`, provider).split('/').filter(Boolean).join('/');
}

export function cloudLibrary(provider: CloudProvider): string {
  return getSetting(`${provider}LibraryDir`, provider === 'baidu' ? '/video' : '/影视资源').replace(/^\/+|\/+$/g, '');
}

/** 索引保留逻辑网盘前缀，向 OpenList 发请求时才替换挂载路径。 */
export function remoteMountPath(path: string): string {
  const clean = path.replace(/^\/+/, '');
  const [mount, ...rest] = clean.split('/');
  if (mount === 'baidu' || mount === 'quark') return '/' + [cloudMount(mount).slice(1), ...rest].filter(Boolean).join('/');
  return '/' + clean;
}

export function davBase(): string {
  const explicit = process.env.DAV_ROOT || getSetting('davBase', '');
  if (explicit) return String(explicit).replace(/\/+$/, '');
  // 多网盘：base 不含挂载名，挂载名由每条 dav 的第一段自带（baidu/video/xxx）
  return openlistBase() + '/dav';
}

/** Basic 认证串 `user:pass`。 */
export function davAuth(): string {
  const explicit = process.env.DAV_AUTH || getSetting('davAuth', '');
  if (explicit) return String(explicit);
  const { username, password } = openlistLogin();
  return `${username}:${password}`;
}

/** 直接把 `user:pass` 编成 Authorization 头值。 */
export function davAuthHeader(): string {
  return 'Basic ' + Buffer.from(davAuth(), 'utf8').toString('base64');
}

export const DAV_FALLBACK_BASE = FALLBACK_BASE;

/** 当前默认挂载名（多网盘下每条 dav 的第一段）。 */
export function defaultMount(): string {
  return String(getSetting('davMount', 'baidu') || 'baidu').replace(/^\/+|\/+$/g, '') || 'baidu';
}

/** 新目录的 dav 前缀，形如 `baidu/video`。 */
export function davPrefix(): string {
  return `${defaultMount()}/video`;
}

/** 给未带挂载名的旧式路径补默认挂载名；已带前缀的原样返回。 */
export function withMount(p: string): string {
  if (!p) return p;
  const mount = defaultMount();
  if (p === mount || p.startsWith(mount + '/')) return p;
  return `${mount}/${p.replace(/^\/+/, '')}`;
}
