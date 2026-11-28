import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

export const providers = ['baidu', 'quark'];
const defaults = {
  baidu: { mount: '/baidu', library: '/video', drivers: ['BaiduNetdisk'] },
  quark: { mount: '/quark', library: '/影视资源', drivers: ['Quark', 'QuarkOpen', 'QuarkTV'] },
};

function read(file, fallback = {}) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : fallback;
}

function write(file, value) {
  const temp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), { flag: 'wx' });
  try { fs.renameSync(temp, file); } finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
}

function cloudPath(value, allowRoot = false) {
  const parts = String(value).split('/').filter(Boolean);
  if ((!parts.length && !allowRoot) || parts.some(part => part === '.' || part === '..' || /[\\\r\n]/.test(part))) throw new Error('挂载路径或入库目录无效');
  return '/' + parts.join('/');
}

export function captureProfiles(openlist, library) {
  const values = read(path.join(library, 'settings.json')).values || {};
  const config = read(path.join(openlist, 'config.json')).database || {};
  const database = config.db_file ? path.resolve(path.dirname(openlist), config.db_file) : path.join(openlist, 'data.db');
  const profiles = {};
  if ((!config.type || config.type === 'sqlite3' || config.type === 'sqlite') && fs.existsSync(database)) {
    const table = (config.table_prefix || 'x_') + 'storages';
    if (!/^[a-zA-Z0-9_]+$/.test(table)) throw new Error('OpenList 存储表名称无效');
    const db = new DatabaseSync(database, { readOnly: true });
    try {
      const get = db.prepare(`SELECT * FROM "${table}" WHERE mount_path = ? AND disabled = 0`);
      for (const provider of providers) {
        const defaultConfig = defaults[provider];
        const mount = cloudPath(values[provider + 'MountPath'] || defaultConfig.mount);
        const storage = get.get(mount);
        if (!storage || !defaultConfig.drivers.includes(storage.driver)) continue;
        const addition = JSON.parse(storage.addition);
        if (!addition || typeof addition !== 'object' || Array.isArray(addition)) continue;
        // 本机缓存的访问令牌不跨机器。驱动恢复时用授权凭据重新获取。
        delete addition.access_token;
        delete addition.AccessToken;
        const { id, status, modified, disabled, ...portable } = storage;
        profiles[provider] = {
          mount,
          library: cloudPath(values[provider + 'LibraryDir'] || defaultConfig.library, true),
          storage: { ...portable, addition: JSON.stringify(addition) },
        };
      }
    } finally { db.close(); }
  }
  return profiles;
}

export function capture(openlist, library, destination) {
  const profiles = captureProfiles(openlist, library);
  write(destination, profiles);
  return Object.keys(profiles);
}

export function newProfile(provider, fields) {
  const base = defaults[provider];
  if (!base) throw new Error('网盘类型无效');
  const mount = cloudPath(fields.mount || base.mount);
  const library = cloudPath(fields.library || base.library, true);
  const clean = key => {
    const value = String(fields[key] || '').trim();
    if (!value || /[\r\n]/.test(value)) throw new Error('请填写完整授权信息');
    return value;
  };
  const baidu = provider === 'baidu';
  const addition = baidu ? {
    root_folder_path: '/', client_id: clean('client_id'), client_secret: clean('client_secret'),
    refresh_token: clean('refresh_token'), download_api: 'official', use_online_api: false,
    order_by: 'name', order_direction: 'asc', custom_crack_ua: 'netdisk',
    upload_thread: '3', upload_timeout: 60, upload_api: 'https://d.pcs.baidu.com', use_dynamic_upload_api: true,
  } : { root_folder_id: '0', cookie: clean('cookie'), order_by: 'none', order_direction: 'asc' };
  return { mount, library, storage: { mount_path: mount, driver: baidu ? 'BaiduNetdisk' : 'Quark',
    cache_expiration: 30, webdav_policy: 'native_proxy', addition: JSON.stringify(addition) } };
}

async function openlist(port, settings) {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('无效的本机 OpenList 端口');
  const origin = 'http://127.0.0.1:' + port;
  async function api(endpoint, body, token) {
    const response = await fetch(origin + endpoint, {
      method: body === undefined ? 'GET' : 'POST', redirect: 'error',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000),
    });
    const result = await response.json();
    if (!response.ok || result.code !== 200) throw new Error('OpenList 未完成该操作，请检查本机服务和网盘授权');
    return result.data;
  }
  const login = await api('/api/auth/login', { username: settings.openlistUser, password: settings.openlistPass });
  if (!login?.token) throw new Error('无法登录新机 OpenList');
  return { origin, request: (endpoint, body) => api(endpoint, body, login.token) };
}

export async function applyProfile(provider, profile, settingsPath) {
  const base = defaults[provider];
  const mount = cloudPath(profile.mount);
  const library = cloudPath(profile.library, true);
  const folder = library === '/' ? mount : mount + library;
  if (!base?.drivers.includes(profile.storage?.driver) || profile.storage.mount_path !== mount) throw new Error('挂载或驱动配置无效');
  const settings = read(settingsPath);
  const { origin, request } = await openlist(Number(settings.values.openlistPort), settings.values);
  const stored = (await request('/api/admin/storage/list?page=1&per_page=0'))?.content || [];
  const existing = stored.find(row => row.mount_path === mount);
  const marker = 'DSH migration: ' + provider + ':';
  const remark = marker + createHash('sha256').update(JSON.stringify(profile.storage)).digest('hex');
  if (existing && !existing.remark?.startsWith(marker)) throw new Error('挂载路径已被占用，请使用其他路径或在 OpenList 手动处理');
  const storage = { ...profile.storage, mount_path: mount, remark, disabled: false };
  // SQLite snapshots store these OpenList API booleans as integers.
  for (const key of ['disable_index', 'enable_sign', 'web_proxy', 'proxy_range', 'disable_proxy_sign']) {
    if (storage[key] === 0 || storage[key] === 1) storage[key] = storage[key] === 1;
  }
  if (existing) storage.id = existing.id;
  // 同一组授权重试时保留 OpenList 已刷新的令牌。
  if (existing?.remark !== remark) {
    await request(existing ? '/api/admin/storage/update' : '/api/admin/storage/create', storage);
  }
  try {
    await request('/api/fs/list', { path: folder, page: 1, per_page: 1, refresh: true });
    const authorization = 'Basic ' + Buffer.from(settings.values.openlistUser + ':' + settings.values.openlistPass).toString('base64');
    const davPath = folder.split('/').map(encodeURIComponent).join('/');
    const dav = await fetch(origin + '/dav' + davPath + '/', {
      method: 'PROPFIND', redirect: 'error', headers: { Authorization: authorization, Depth: '0' },
      signal: AbortSignal.timeout(15000),
    });
    if (dav.status !== 207) throw new Error('WebDAV 不可读取');
  } catch {
    throw new Error('无法读取该网盘的入库目录或 WebDAV，请检查授权及目录路径');
  }
  // 完整验证后才让项目使用该挂载。
  const latest = read(settingsPath);
  if (latest.values.openlistPort !== settings.values.openlistPort || latest.values.openlistUrl !== settings.values.openlistUrl) {
    throw new Error('网盘服务已变更，请重新导入配置');
  }
  latest.values[provider + 'MountPath'] = mount;
  latest.values[provider + 'LibraryDir'] = library;
  write(settingsPath, latest);
}

async function main() {
  const [action, ...args] = process.argv.slice(2);
  if (action === 'capture') {
    console.log('已保存当前网盘配置：' + capture(...args).join('、'));
    return;
  }
  if (action === 'apply') {
    const [provider, mode, source, settings] = args;
    let profile;
    if (mode === 'current') profile = read(source)[provider];
    else if (mode === 'new') profile = newProfile(provider, JSON.parse(fs.readFileSync(0, 'utf8').replace(/^\uFEFF/, '')));
    else throw new Error('网盘配置模式无效');
    if (!profile) throw new Error('换机包缺少该网盘的当前配置');
    await applyProfile(provider, profile, settings);
    console.log('已验证入库目录和 WebDAV');
    return;
  }
  throw new Error('未知的网盘迁移命令');
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error instanceof SyntaxError ? '网盘迁移配置格式无效' : error.message);
    process.exitCode = 1;
  });
}
