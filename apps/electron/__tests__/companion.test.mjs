import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { expect, it, vi } from 'vitest';
import { createCompanion } from '../companion.mjs';

it('pairs devices and limits them to catalog, controlled playback, and the selected media', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-companion-'));
  const privateRoot = 'baidu/video/示例';
  const mpv = { play: vi.fn(), control: vi.fn(), read: vi.fn(() => ({ active: true })) };
  const receive = vi.fn();
  const origin = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    receive(url.pathname, req.headers['x-dsh-token']);
    if (url.pathname === '/api/list') {
      res.end(JSON.stringify({ items: [{ title: '示例', dav: privateRoot, scope: 'tv' }], total: 1 }));
    } else if (url.pathname.startsWith('/api/detail/')) {
      res.end(JSON.stringify({ item: { title: '示例', files: [{ n: '02.mp4', sea: 1, ep: 2, path: privateRoot + '/02.mp4' }] } }));
    } else if (url.pathname === '/api/desktop/companion/stream' && req.headers.range === 'bytes=0-2') {
      res.writeHead(206, { 'Content-Range': 'bytes 0-2/9', 'Content-Type': 'video/mp4' });
      res.end('abc');
    } else res.writeHead(404).end();
  }).listen(0, '127.0.0.1');
  await once(origin, 'listening');
  const companion = createCompanion({ home, origin: 'http://127.0.0.1:' + origin.address().port, token: () => 'local-secret' },
    mpv, { testLoopback: true });
  try {
    const { address, pair } = await companion.start('127.0.0.1');
    const fetchPath = (endpoint, init) => fetch(address + endpoint, init);
    expect((await fetchPath('/library')).status).toBe(401);
    const pairRequest = body => fetchPath('/pair', { method: 'POST', body: JSON.stringify(body) });
    expect((await pairRequest({ code: 'wrong' })).status).toBe(403);
    const { token } = await (await pairRequest({ code: pair.code, name: '联测手机' })).json();
    const headers = { Authorization: 'Bearer ' + token };
    const { items } = await (await fetchPath('/library', { headers })).json();
    expect(items[0]).toMatchObject({ title: '示例' });
    expect(JSON.stringify(items)).not.toContain(privateRoot);
    const { episodes } = await (await fetchPath('/title/' + items[0].id, { headers })).json();
    expect(episodes[0]).toMatchObject({ episode: 2, season: 1 });
    expect(JSON.stringify(episodes)).not.toContain(privateRoot);
    const play = await fetchPath('/player/play', { headers, method: 'POST', body: JSON.stringify({ id: episodes[0].id }) });
    expect(play.status).toBe(200);
    expect(new URL(mpv.play.mock.calls[0][0]).searchParams.get('ep')).toBe('2');
    expect(new URL(mpv.play.mock.calls[0][0]).searchParams.get('mode')).toBe('season');
    const stream = await fetchPath('/stream/' + episodes[0].id, { headers: { ...headers, Range: 'bytes=0-2' } });
    expect(stream.status).toBe(206);
    expect(stream.headers.get('content-range')).toBe('bytes 0-2/9');
    expect(await stream.text()).toBe('abc');
    expect((await fetchPath('/api/settings', { headers })).status).toBe(404);
    expect(receive).not.toHaveBeenCalledWith('/api/settings', expect.anything());
    expect(receive).toHaveBeenCalledWith('/api/desktop/companion/stream', 'local-secret');
    companion.revoke(companion.info().devices[0].id);
    expect((await fetchPath('/library', { headers })).status).toBe(401);
  } finally {
    await companion.stop();
    origin.close();
    origin.closeAllConnections();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
