import fs from 'node:fs';
import path from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes, scrypt as deriveKey } from 'node:crypto';
import { promisify } from 'node:util';
import { getSetting, patchSettings, resetSettingsCache, settingsPath } from '../settings.ts';
import { cloudLibrary, cloudMount, openlistBase, type CloudProvider } from '../tools/mount.ts';
import { testCloud } from './cloud-settings.ts';
import { libraryStatus, startLibrarySync } from './desktop-library.ts';

type Config = Record<string, string | number | boolean>;
type Preferences = { theme: 'dark' | 'light'; interpolation: 'auto' | 'on' | 'off'; height: number };
type MountProfile = { mount: string; library: string; storage: Record<string, unknown> };
type Snapshot = { settings: Config; preferences: Preferences; mounts?: Partial<Record<CloudProvider, MountProfile>> };
const normalKeys = [
  'mountMode', 'mountList', 'baiduMountPath', 'baiduLibraryDir', 'quarkMountPath', 'quarkLibraryDir',
  'transferTarget', 'allowDowngrade', 'pansouUrl', 'ollamaEnabled', 'ollamaUrl', 'ollamaModel', 'openlistUrl', 'openlistUser',
];
const secretKeys = ['tmdbKey', 'tmdbProxy', 'pansouToken', 'baiduTransferCookie', 'openlistPass', 'davAuth'];
const providers = ['baidu', 'quark'] as const;
const maxBytes = 384 * 1024;
const scrypt = promisify(deriveKey);
const aad = Buffer.from('DSH-CFG-v1');

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('配置备份格式无效');
  return value as Record<string, unknown>;
}

function preferences(value: unknown): Preferences {
  const { theme, interpolation, height } = object(value);
  if ((theme !== 'dark' && theme !== 'light') ||
      (interpolation !== 'auto' && interpolation !== 'on' && interpolation !== 'off') ||
      typeof height !== 'number' || ![0, 720, 1080, 2160].includes(height)) throw new Error('外观或播放偏好无效');
  return { theme, interpolation, height };
}

function libraryHome(): string { return process.env.DSH_DESKTOP_HOME || ''; }

function isManaged(): boolean {
  const marker = path.join(libraryHome(), 'managed-openlist-url');
  return Boolean(libraryHome() && fs.existsSync(marker) && fs.readFileSync(marker, 'utf8').trim() === openlistBase());
}

async function migration(): Promise<{
  captureProfiles: (openlist: string, data: string) => Snapshot['mounts'];
  applyProfile: (provider: CloudProvider, profile: MountProfile, settings: string) => Promise<void>;
  newProfile: (provider: CloudProvider, fields: Record<string, unknown>) => MountProfile;
}> {
  return import(new URL('../../../../scripts/migration/cloud.mjs', import.meta.url).href);
}

async function key(password: unknown, salt: Buffer): Promise<Buffer> {
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) throw new Error('备份密码须为 8 至 128 个字符');
  return await scrypt(password, salt, 32) as Buffer;
}

function settingsForBackup(encrypted: boolean): Config {
  const values: Config = {};
  const managed = isManaged();
  for (const name of [...normalKeys, ...(encrypted ? secretKeys : [])]) {
    if (managed && name.startsWith('openlist')) continue;
    const value = getSetting<string | number | boolean | null>(name, null);
    if (value === null) continue;
    if (!encrypted && name.endsWith('Url') && value) {
      try {
        const url = new URL(String(value));
        if (url.search || url.hash || url.username || url.password) continue;
      } catch { continue; }
    }
    values[name] = value;
  }
  return values;
}

export async function exportDesktopConfig(input: Record<string, unknown>) {
  const encrypted = input.encrypted === true;
  const snapshot: Snapshot = { settings: settingsForBackup(encrypted), preferences: preferences(input.preferences) };
  if (!encrypted) return { format: 'dsh-config', version: 1, encrypted: false, data: snapshot };
  const salt = randomBytes(16), iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', await key(input.password, salt), iv);
  cipher.setAAD(aad);
  const openlistData = process.env.DSH_DESKTOP_OPENLIST_DATA;
  if (isManaged() && openlistData) snapshot.mounts = (await migration()).captureProfiles(openlistData, path.dirname(settingsPath()));
  const raw = Buffer.from(JSON.stringify(snapshot));
  if (raw.length > maxBytes) throw new Error('配置备份过大');
  const data = Buffer.concat([cipher.update(raw), cipher.final()]);
  return {
    format: 'dsh-config', version: 1, encrypted: true,
    salt: salt.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64'),
  };
}

function binary(value: unknown, max: number, exact?: number): Buffer {
  if (typeof value !== 'string' || value.length > Math.ceil(max / 3) * 4 || !/^[\w+/]*={0,2}$/.test(value)) throw new Error('加密备份格式无效');
  const decoded = Buffer.from(value, 'base64');
  if (!decoded.length || decoded.length > max || (exact !== undefined && decoded.length !== exact)) throw new Error('加密备份格式无效');
  return decoded;
}

export async function importDesktopConfig(input: Record<string, unknown>) {
  if (providers.some(provider => libraryStatus()[provider].phase === 'loading')) throw new Error('网盘正在同步，请稍后导入');
  const doc = object(input.document);
  if (doc.format !== 'dsh-config' || doc.version !== 1 || typeof doc.encrypted !== 'boolean') throw new Error('请选择 DSH 影视配置备份');
  let raw = doc.data;
  if (doc.encrypted) {
    const iv = binary(doc.iv, 12, 12), salt = binary(doc.salt, 16, 16), tag = binary(doc.tag, 16, 16);
    const encrypted = binary(doc.data, maxBytes);
    const decipher = createDecipheriv('aes-256-gcm', await key(input.password, salt), iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    try { raw = JSON.parse(Buffer.concat([decipher.update(encrypted), decipher.final()]).toString()); }
    catch { throw new Error('密码错误或加密备份已损坏'); }
  }
  const snapshot = object(raw);
  const saved = object(snapshot.settings);
  const next = preferences(snapshot.preferences);
  const allowed = new Set([...normalKeys, ...(doc.encrypted ? secretKeys : [])]);
  if (Object.entries(saved).some(([name, value]) => !allowed.has(name) || !['string', 'boolean', 'number'].includes(typeof value))) {
    throw new Error('备份包含无效的设置项');
  }
  const mounts = snapshot.mounts === undefined ? {} : object(snapshot.mounts);
  if (Object.keys(mounts).length && (!doc.encrypted || !isManaged() || saved.openlistUrl)) {
    throw new Error('还原网盘授权需要客户端内置的网盘服务');
  }
  for (const [name, mount] of Object.entries(mounts)) {
    if (!providers.includes(name as CloudProvider)) throw new Error('备份中含有未知网盘类型');
    const cfg = object(mount);
    const storage = object(cfg.storage);
    const drivers = name === 'baidu' ? ['BaiduNetdisk'] : ['Quark', 'QuarkOpen', 'QuarkTV'];
    if (typeof cfg.mount !== 'string' || typeof cfg.library !== 'string' || storage.mount_path !== cfg.mount ||
        typeof storage.addition !== 'string' || !drivers.includes(String(storage.driver))) {
      throw new Error('备份中的网盘挂载无效');
    }
    object(JSON.parse(storage.addition));
  }

  if (Object.keys(saved).length) {
    const applied = patchSettings(saved, 'desktop-config');
    if (!applied.ok) throw new Error(applied.error || '无法导入配置');
  }
  const warnings: string[] = [];
  for (const provider of providers) {
    if (!mounts[provider]) continue;
    try {
      await (await migration()).applyProfile(provider, mounts[provider] as MountProfile, settingsPath());
      resetSettingsCache();
      startLibrarySync([provider]);
    } catch { warnings.push(provider === 'baidu' ? '百度授权未恢复，请在网盘管理确认。' : '夸克授权未恢复，请在网盘管理确认。'); }
  }
  return { preferences: next, warnings };
}

export async function connectDesktopCloud(provider: CloudProvider, input: Record<string, unknown>) {
  if (libraryStatus()[provider].phase === 'loading') throw new Error('该网盘正在同步，请稍后修改连接');
  const mount = input.mount;
  const library = input.library;
  if (typeof mount !== 'string' || typeof library !== 'string') throw new Error('请填写网盘挂载和影片目录');
  const previous = { [provider + 'MountPath']: cloudMount(provider), [provider + 'LibraryDir']: '/' + cloudLibrary(provider) };
  if (input.credentials !== undefined) {
    if (!isManaged()) throw new Error('新增网盘授权需要客户端内置的网盘服务');
    const credentials = object(input.credentials);
    const tools = await migration();
    await tools.applyProfile(provider, tools.newProfile(provider, { ...credentials, mount, library }), settingsPath());
    resetSettingsCache();
  } else {
    const change = patchSettings({ [provider + 'MountPath']: mount, [provider + 'LibraryDir']: library }, 'desktop-cloud');
    if (!change.ok) throw new Error(change.error || '网盘路径无效');
    try { await testCloud(provider); }
    catch (error) {
      if (change.changed.length && cloudMount(provider) === mount.trim().replace(/\/+$/, '') &&
          '/' + cloudLibrary(provider) === ('/' + library.trim().split('/').filter(Boolean).join('/'))) {
        patchSettings(previous, 'desktop-cloud');
      }
      throw error;
    }
  }
  startLibrarySync([provider]);
}
