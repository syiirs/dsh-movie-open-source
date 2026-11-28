import { afterEach, expect, test, vi } from 'vitest';
import { listDavStrict } from '../dav.ts';

afterEach(() => vi.unstubAllGlobals());

test('strict WebDAV listing skips the directory itself when its href uses different escaping', async () => {
  const root = 'baidu/video/示例 (2026)+';
  const self = '/dav/baidu/video/%e7%a4%ba%e4%be%8b%20%282026%29+/';
  vi.stubGlobal('fetch', vi.fn(async () => new Response(
    '<D:multistatus xmlns:D="DAV:">' +
    '<D:response><D:href>' + self + '</D:href><D:collection/></D:response>' +
    '<D:response><D:href>' + self + '01.mp4</D:href><D:getcontentlength>42</D:getcontentlength></D:response>' +
    '</D:multistatus>',
    { status: 207 },
  )));
  const files = await listDavStrict(root);
  expect(files).toEqual([{ name: '01.mp4', path: root + '/01.mp4', dir: false, size: 42 }]);
});
