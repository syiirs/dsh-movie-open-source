import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let dir = '';

async function load() {
  const mod = await import('../settings.ts');
  mod.resetSettingsCache();
  return mod;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshmovie-settings-'));
  process.env.DSH_DATA = dir;
});

afterEach(() => {
  delete process.env.DSH_DATA;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('settings：只认白名单、整体校验、原子落盘', () => {
  it('未知键整笔拒绝，文件不产生', async () => {
    const s = await load();
    const r = s.patchSettings({ nope: 1 }, 'test');
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain('未知设置项');
    expect(fs.existsSync(path.join(dir, 'settings.json'))).toBe(false);
  });

  it('一个字段非法则整笔不写（哪怕另一个合法）', async () => {
    const s = await load();
    const r = s.patchSettings({ probeConc: 99, candTtlDays: 7 }, 'test');
    expect(r.ok).toBe(false);
    expect(r.field).toBe('probeConc');
    expect(fs.existsSync(path.join(dir, 'settings.json'))).toBe(false);
  });

  it('写入后可读回，且数值被夹在范围内校验过', async () => {
    const s = await load();
    const r = s.patchSettings({ probeConc: 8, allowDowngrade: true }, 'agent:test');
    expect(r.ok).toBe(true);
    expect(r.changed.sort()).toEqual(['allowDowngrade', 'probeConc']);
    expect(s.getSetting('probeConc', 6)).toBe(8);
    expect(s.getSetting('allowDowngrade', false)).toBe(true);
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
    expect(raw.updatedBy).toBe('agent:test');
  });

  it('secret 默认打码，reveal 才给原文', async () => {
    const s = await load();
    const key = Buffer.alloc(16, 0xab).toString('hex');
    s.patchSettings({ tmdbKey: key, openlistPass: 'test-secret-value' }, 'test');
    const masked = s.settingsView(false).fields.find((f) => f.key === 'tmdbKey')!;
    expect(String(masked.value)).toContain('…');
    expect(String(masked.value)).not.toBe(key);
    const revealed = s.settingsView('tmdbKey').fields;
    expect(revealed.find((f) => f.key === 'tmdbKey')?.value).toBe(key);
    expect(revealed.find((f) => f.key === 'openlistPass')?.value).not.toBe('test-secret-value');
  });

  it('校验连接和挂载参数，不把无效值写入', async () => {
    const s = await load();
    expect(s.patchSettings({ tmdbKey: 'bad' }).field).toBe('tmdbKey');
    expect(s.patchSettings({ openlistUrl: 'file:///data' }).field).toBe('openlistUrl');
    expect(s.patchSettings({ baiduMountPath: '/baidu/../other' }).field).toBe('baiduMountPath');
    expect(s.patchSettings({ quarkMountPath: '/我的夸克', ollamaEnabled: false }).ok).toBe(true);
    expect(s.getSetting('quarkMountPath', '')).toBe('/我的夸克');
    expect(s.getSetting('ollamaEnabled', true)).toBe(false);
  });

  it('重复写入同一值时 changed 为空、不产生备份文件', async () => {
    const s = await load();
    s.patchSettings({ candTtlDays: 10 }, 'test');
    const before = fs.readdirSync(dir).length;
    const r = s.patchSettings({ candTtlDays: 10 }, 'test');
    expect(r.ok).toBe(true);
    expect(r.changed).toEqual([]);
    expect(fs.readdirSync(dir).length).toBe(before);
  });

  it('schema 不泄露 secret 的默认值', async () => {
    const s = await load();
    const sc = s.settingsSchema();
    const key = sc.fields.find((f) => f.key === 'tmdbKey')!;
    expect(key.def).toBe('');
    expect(sc.fields.find((f) => f.key === 'probeConc')!.def).toBe(6);
  });
});
