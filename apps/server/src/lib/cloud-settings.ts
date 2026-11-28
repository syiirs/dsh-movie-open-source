import { createHmac, randomBytes } from 'node:crypto';
import { checkDav } from '../tools/dav.ts';
import { cloudLibrary, cloudMount, openlistBase, openlistLogin, remoteMountPath, type CloudProvider } from '../tools/mount.ts';

type Value = string | number | boolean;
type Storage = {
  id: number;
  driver: string;
  mount_path: string;
  addition: string;
  modified?: string;
  disabled?: boolean;
  status?: string;
};
export class CloudNotConnected extends Error {}
type Field = { key: string; label: string; type?: 'bool' | 'number'; secret?: boolean; choices?: string[]; min?: number; max?: number };
const baidu: Field[] = [
  { key: 'root_folder_path', label: '网盘根目录' },
  { key: 'use_online_api', label: '使用在线令牌刷新 API', type: 'bool' },
  { key: 'api_url_address', label: '令牌刷新 API 地址' },
  { key: 'client_id', label: 'OAuth Client ID' },
  { key: 'client_secret', label: 'OAuth Client Secret', secret: true },
  { key: 'refresh_token', label: 'OAuth Refresh Token', secret: true },
  { key: 'download_api', label: '下载接口', choices: ['official', 'crack', 'crack_video'] },
  { key: 'custom_crack_ua', label: '下载 User-Agent' },
  { key: 'order_by', label: '目录排序字段', choices: ['name', 'time', 'size'] },
  { key: 'order_direction', label: '目录排序方向', choices: ['asc', 'desc'] },
  { key: 'upload_api', label: '上传 API 地址' },
  { key: 'use_dynamic_upload_api', label: '自动选择上传 API', type: 'bool' },
  { key: 'upload_thread', label: '上传并发数', choices: Array.from({ length: 32 }, (_, index) => String(index + 1)) },
  { key: 'upload_timeout', label: '上传分片超时（秒）', type: 'number', min: 1 },
  { key: 'custom_upload_part_size', label: '上传分片大小（0 为自动）', type: 'number', min: 0 },
  { key: 'low_bandwith_upload_mode', label: '低带宽上传模式', type: 'bool' },
  { key: 'only_list_video_file', label: '只列视频文件', type: 'bool' },
];
const quark: Field[] = [
  { key: 'root_folder_id', label: '根目录 ID' },
  { key: 'cookie', label: '夸克 Cookie', secret: true },
  { key: 'order_by', label: '目录排序字段', choices: ['none', 'file_type', 'file_name', 'updated_at'] },
  { key: 'order_direction', label: '目录排序方向', choices: ['asc', 'desc'] },
  { key: 'use_transcoding_address', label: '使用转码地址', type: 'bool' },
  { key: 'only_list_video_file', label: '只列视频文件', type: 'bool' },
];
const quarkOpen: Field[] = [
  { key: 'root_folder_id', label: '根目录 ID' },
  { key: 'use_online_api', label: '使用在线令牌刷新 API', type: 'bool' },
  { key: 'api_url_address', label: '令牌刷新 API 地址' },
  { key: 'app_id', label: 'App ID' },
  { key: 'sign_key', label: 'Sign Key', secret: true },
  { key: 'refresh_token', label: 'Refresh Token', secret: true },
];
const versionKey = randomBytes(32);
const writes = new Set<CloudProvider>();

function fieldsFor(provider: CloudProvider, driver: string): Field[] | undefined {
  if (provider === 'baidu' && driver === 'BaiduNetdisk') return baidu;
  if (provider === 'quark') {
    if (driver === 'Quark') return quark;
    if (driver === 'QuarkOpen') return quarkOpen;
    if (driver === 'QuarkTV') return [{ key: 'root_folder_id', label: '根目录 ID' }];
  }
}

function revision(base: string, storage: Storage): string {
  return createHmac('sha256', versionKey).update(JSON.stringify([
    base, storage.id, storage.driver, storage.mount_path, storage.modified, storage.addition,
  ])).digest('hex');
}

async function request<T>(base: string, endpoint: string, token: string, body?: unknown): Promise<T> {
  let reply: { code?: number; data?: T };
  try {
    const response = await fetch(base + endpoint, {
      method: body === undefined ? 'GET' : 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(12_000),
    });
    reply = await response.json();
    if (!response.ok) throw new Error();
  } catch {
    throw new Error('OpenList 未响应或返回无效数据');
  }
  if (Number(reply?.code) !== 200) throw new Error('OpenList 拒绝操作，请检查账号权限或网盘授权');
  return reply.data as T;
}

async function session(): Promise<{ base: string; token: string }> {
  const base = openlistBase();
  const login = await request<{ token?: string }>(base, '/api/auth/login', '', openlistLogin());
  if (!login?.token) throw new Error('OpenList 管理员登录失败');
  return { base, token: login.token };
}

async function storageFor(provider: CloudProvider, base: string, token: string): Promise<Storage> {
  const mount = cloudMount(provider);
  const list = await request<{ content?: Storage[] }>(base, '/api/admin/storage/list?page=1&per_page=0', token);
  const selected = list?.content?.find(row => row.mount_path === mount);
  if (!selected) throw new CloudNotConnected(`OpenList 中找不到挂载 ${mount}`);
  if (!fieldsFor(provider, selected.driver)) throw new Error('所选挂载的驱动与网盘类型不匹配');
  const storage = await request<Storage>(base, '/api/admin/storage/get?id=' + selected.id, token);
  if (!storage || storage.id !== selected.id || storage.mount_path !== mount || storage.driver !== selected.driver) {
    throw new Error('OpenList 挂载刚刚发生变化，请重新读取');
  }
  return storage;
}

function additionOf(storage: Storage): Record<string, Value> {
  const saved = JSON.parse(storage.addition || '{}') as Record<string, Value>;
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error('OpenList 驱动配置格式无效');
  return saved;
}

export async function cloudSettings(provider: CloudProvider) {
  const { base, token } = await session();
  const storage = await storageFor(provider, base, token);
  const saved = additionOf(storage);
  const fields = fieldsFor(provider, storage.driver)!;
  return {
    revision: revision(base, storage),
    driver: storage.driver,
    mount: storage.mount_path,
    active: !storage.disabled && storage.status === 'work',
    fields: fields.map(field => ({
      ...field,
      value: field.secret ? '' : saved[field.key] ?? (field.type === 'bool' ? false : ''),
      set: field.secret ? Boolean(saved[field.key]) : undefined,
    })),
  };
}

async function listDirectory(base: string, token: string, path: string): Promise<void> {
  await request(base, '/api/fs/list', token, { path, page: 1, per_page: 1, refresh: true });
}

export async function testCloud(provider: CloudProvider) {
  const { base, token } = await session();
  const storage = await storageFor(provider, base, token);
  if (storage.disabled) throw new CloudNotConnected('该网盘已停用，请在网盘管理中启用');
  const path = [provider, cloudLibrary(provider)].filter(Boolean).join('/');
  await listDirectory(base, token, remoteMountPath(path));
  if (!(await checkDav(path))) {
    throw new Error('OpenList 可以读目录，WebDAV 未通过，请检查 WebDAV 地址和认证');
  }
  return { message: '授权、入库目录和 WebDAV 均可访问' };
}

export async function testOpenlist() {
  await session();
  return { message: 'OpenList 管理员登录成功' };
}

export async function saveCloud(provider: CloudProvider, expected: string, patch: Record<string, unknown>) {
  if (writes.has(provider)) throw new Error('正在保存该网盘，请稍候');
  writes.add(provider);
  try {
    const { base, token } = await session();
    const storage = await storageFor(provider, base, token);
    if (expected !== revision(base, storage)) throw new Error('连接或驱动配置已变化，请重新读取后再编辑');
    if (storage.disabled) throw new Error('该存储已停用，请先在 OpenList 启用');
    const fields = fieldsFor(provider, storage.driver)!;
    const previous = additionOf(storage);
    const next = { ...previous };
    for (const [key, value] of Object.entries(patch)) {
      const field = fields.find(entry => entry.key === key);
      if (!field || typeof value !== (field.type === 'bool' ? 'boolean' : field.type || 'string')) {
        throw new Error('驱动参数不在允许范围内');
      }
      if (typeof value === 'string' && (value.length > (field.secret ? 16384 : 2048) || /[\r\n]/.test(value) ||
          (field.choices && !field.choices.includes(value)))) throw new Error(`${field.label} 格式无效`);
      if (typeof value === 'number' && (!Number.isSafeInteger(value) || value < (field.min ?? 0) || value > (field.max ?? Number.MAX_SAFE_INTEGER))) {
        throw new Error(`${field.label} 数值无效`);
      }
      if (field.secret && value === '') continue;
      if (['api_url_address', 'upload_api'].includes(key) && value && !/^https:\/\/[^\s]+$/i.test(String(value))) throw new Error('API 需要 HTTPS 地址');
      next[key] = value as Value;
    }
    if (JSON.stringify(next) === JSON.stringify(previous)) return cloudSettings(provider);
    if (patch.refresh_token || patch.client_id || patch.client_secret || patch.app_id || patch.sign_key) {
      if ('AccessToken' in next) next.AccessToken = '';
      if ('access_token' in next) next.access_token = '';
    }
    try {
      await request(base, '/api/admin/storage/update', token, { ...storage, addition: JSON.stringify(next) });
      await listDirectory(base, token, storage.mount_path);
    } catch {
      try {
        await request(base, '/api/admin/storage/update', token, storage);
      } catch {
        throw new Error('驱动验证失败，且 OpenList 未确认恢复旧配置。请在 OpenList 检查该挂载');
      }
      throw new Error('驱动验证失败，已恢复 OpenList 原配置');
    }
    return cloudSettings(provider);
  } finally {
    writes.delete(provider);
  }
}
