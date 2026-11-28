import { afterEach, expect, it, vi } from 'vitest';
import { searchPanSou } from '../transfer/pansou.ts';

const url = 'http://127.0.0.1:8888/proxy/';
afterEach(() => vi.unstubAllGlobals());

it('请求百度候选，跳过其他主机，去重并保留有效提取码', async () => {
  const search = vi.fn(async () => Response.json({
    code: 0,
    data: { total: 5, merged_by_type: {
      quark: [{ url: 'https://pan.quark.cn/s/extra' }],
      baidu: [
        { url: 'https://pan.baidu.com/s/share-1?from=source', password: 'abc1', note: '片名 1080P' },
        { url: 'https://pan.baidu.com/s/share-1?pwd=abc1', note: '重复' },
        { url: 'https://pan.baidu.com/s/share-2?pwd=xyz2', note: ' 原画\n全8集 ' },
        { url: 'https://pan.baidu.com.example/s/unrelated' },
      ],
    } },
  }));
  vi.stubGlobal('fetch', search);
  const result = await searchPanSou('片名', url, 'test-token', 500, true);
  expect(result).toMatchObject({ ok: true, links: [
    { href: 'https://pan.baidu.com/s/share-1?pwd=abc1', text: '片名 1080P' },
    { href: 'https://pan.baidu.com/s/share-2?pwd=xyz2', text: '原画 全8集' },
  ] });
  expect(search).toHaveBeenCalledWith(new URL('http://127.0.0.1:8888/proxy/api/search'), expect.objectContaining({
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-token' },
    body: JSON.stringify({ kw: '片名', res: 'merge', cloud_types: ['baidu'], refresh: true }),
  }));
});

it.each([
  [Response.json({ code: 0, data: { total: 0 } }), /没有找到/],
  [Response.json({ code: 7 }), /返回异常/],
  [new Response(null, { status: 401 }), /授权失败/],
])('区分空结果、格式异常和认证失败', async (response, message) => {
  vi.stubGlobal('fetch', vi.fn(async () => response));
  const result = await searchPanSou('片名', url, '', 500, false);
  expect(result).toMatchObject({ ok: false, links: [], err: expect.stringMatching(message) });
});
