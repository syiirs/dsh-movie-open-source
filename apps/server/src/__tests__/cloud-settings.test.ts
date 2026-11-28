import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../tools/mount.ts', () => ({
  openlistBase: () => 'http://fixture',
  openlistLogin: () => ({ username: 'fixture', password: 'fixture' }),
  cloudMount: (provider: string) => '/' + provider,
  cloudLibrary: (provider: string) => provider === 'baidu' ? 'video' : '影视资源',
  remoteMountPath: (path: string) => '/' + path,
}));
vi.mock('../tools/dav.ts', () => ({ checkDav: async () => true }));

import { cloudSettings, saveCloud, testCloud } from '../lib/cloud-settings.ts';

function server() {
  const storages = [
    { id: 1, mount_path: '/baidu', driver: 'BaiduNetdisk', status: 'work',
      addition: JSON.stringify({ root_folder_path: '/', refresh_token: 'old-token', AccessToken: 'cached-token', keep: 7 }) },
    { id: 2, mount_path: '/quark', driver: 'Quark', status: 'work',
      addition: JSON.stringify({ root_folder_id: '0', cookie: 'old-cookie', keep: 8 }) },
  ];
  const writes: Array<{ id: number; addition: string }> = [];
  const listed: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    const body = JSON.parse(String(init.body || '{}'));
    const success = (data?: unknown) => Response.json({ code: 200, data });
    if (path === '/api/auth/login') return success({ token: 'fixture' });
    if (path === '/api/admin/storage/list') return success({ content: storages });
    if (path === '/api/admin/storage/get') return success(storages.find(row => row.id === Number(new URL(url).searchParams.get('id'))));
    if (path === '/api/admin/storage/update') {
      writes.push(body);
      storages[body.id - 1] = body;
      return success();
    }
    if (path === '/api/fs/list') {
      listed.push(body.path);
      return JSON.parse(storages[1].addition).cookie === 'invalid'
        ? Response.json({ code: 401, message: 'internal diagnostics' })
        : success({ content: [] });
    }
    return Response.json({ code: 404 });
  });
  return { storages, writes, listed };
}

afterEach(() => vi.unstubAllGlobals());

describe('网盘授权参数', () => {
  it('只显示实际驱动的参数，凭据用已设置标记代替', async () => {
    const { listed } = server();
    const baidu = await cloudSettings('baidu');
    expect(baidu.fields.find(f => f.key === 'refresh_token')).toMatchObject({ set: true, value: '' });
    const quark = await cloudSettings('quark');
    expect(quark.fields.map(f => f.key)).toContain('cookie');
    expect(quark.fields.map(f => f.key)).not.toContain('refresh_token');
    await testCloud('quark');
    expect(listed).toEqual(['/quark/影视资源']);
  });

  it('只更新选定网盘，保留其他驱动参数并拒绝过期版本', async () => {
    const { writes } = server();
    const { revision } = await cloudSettings('baidu');
    await saveCloud('baidu', revision, { refresh_token: 'new-token', root_folder_path: '/video' });
    expect(writes.map(w => w.id)).toEqual([1]);
    expect(JSON.parse(writes[0].addition)).toEqual({ refresh_token: 'new-token', root_folder_path: '/video', AccessToken: '', keep: 7 });
    await expect(saveCloud('baidu', revision, { refresh_token: 'again' })).rejects.toThrow('重新读取');
    expect(writes).toHaveLength(1);
  });

  it('新授权不能读取目录时恢复原配置', async () => {
    const { storages, writes } = server();
    const original = storages[1].addition;
    const { revision } = await cloudSettings('quark');
    await expect(saveCloud('quark', revision, { cookie: 'invalid' })).rejects.toThrow('已恢复');
    expect(writes.map(w => w.id)).toEqual([2, 2]);
    expect(storages[1].addition).toBe(original);
  });
});
