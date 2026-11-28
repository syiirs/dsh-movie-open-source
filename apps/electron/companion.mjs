import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { readObject, writeObject } from './host.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const pairTimeout = 5 * 60_000;

function localAddress(address) {
  return /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(address || '');
}

function localInterfaces() {
  return Object.entries(networkInterfaces()).flatMap(([name, interfaces]) => (interfaces || [])
    .filter(item => item.family === 'IPv4' && !item.internal && localAddress(item.address))
    .map(item => ({ name, address: item.address })));
}

function send(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function json(req) {
  let length = 0;
  const bytes = [];
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 4096) throw new Error('请求过大');
    bytes.push(chunk);
  }
  const value = JSON.parse(Buffer.concat(bytes).toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('请求格式错误');
  return value;
}

function viewItem(item, id) {
  return { id, title: String(item.title || ''), kind: String(item.kind || ''), year: Number(item.year) || null,
    score: Number(item.ratings?.primary?.value ?? item.score) || null };
}

export function createCompanion(host, player, { testLoopback = false } = {}) {
  const storage = path.join(host.home, 'companion-devices.json');
  let devices = readObject(storage, []);
  if (!Array.isArray(devices)) devices = [];
  let server;
  let address;
  let pair;
  const items = new Map();
  const files = new Map();

  function remember(map, key, value) {
    const id = digest(key).slice(0, 32);
    map.set(id, value);
    if (map.size > 15000) map.delete(map.keys().next().value);
    return id;
  }

  function rotateCode() {
    if (!address) throw new Error('请先启用局域网连接');
    pair = { code: String(randomInt(0, 1_000_000)).padStart(6, '0'), expires: Date.now() + pairTimeout, attempts: 0 };
    return info();
  }

  function info() {
    return { interfaces: localInterfaces(), address, pair: pair && pair.expires > Date.now() ? { code: pair.code, expires: pair.expires } : null,
      devices: devices.map(({ id, name }) => ({ id, name })) };
  }

  async function start(ip) {
    if (address && new URL(address).hostname === ip) return info();
    if (!localInterfaces().some(row => row.address === ip) && !(testLoopback && ip === '127.0.0.1')) {
      throw new Error('请选择有效的局域网网卡');
    }
    await stop();
    const listener = createServer({ maxHeaderSize: 8192, requestTimeout: 10000 }, (req, res) => {
      void handle(req, res).catch(error => {
        if (!res.headersSent && !res.destroyed) send(res, 400, { error: String(error.message || error).slice(0, 110) });
        else if (!res.destroyed) res.destroy();
      });
    });
    await new Promise((resolve, reject) => {
      listener.once('error', reject);
      listener.listen(testLoopback ? 0 : 5389, ip, resolve);
    });
    server = listener;
    address = 'http://' + ip + ':' + listener.address().port;
    return rotateCode();
  }

  async function stop() {
    const running = server;
    server = undefined;
    address = undefined;
    pair = undefined;
    items.clear();
    files.clear();
    if (!running) return;
    await new Promise(resolve => {
      running.close(resolve);
      running.closeAllConnections();
    });
  }

  function revoke(id) {
    devices = devices.filter(device => device.id !== id);
    writeObject(storage, devices);
    return info();
  }

  function allowed(req) {
    const raw = req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
    if (!raw) return false;
    const hash = Buffer.from(digest(raw), 'hex');
    return devices.some(device => /^[a-f0-9]{64}$/.test(device.hash) && timingSafeEqual(hash, Buffer.from(device.hash, 'hex')));
  }

  async function backend(endpoint, init = {}) {
    const { headers, ...rest } = init;
    const response = await fetch(host.origin + endpoint, {
      ...rest, headers: { 'X-DSH-Token': host.token(), ...headers }, redirect: 'error',
    });
    return response;
  }

  async function relay(req, res, endpoint) {
    const abort = new AbortController();
    res.once('close', () => abort.abort());
    const headers = { 'Accept-Encoding': 'identity', ...(req.headers.range ? { Range: req.headers.range } : {}) };
    const upstream = await backend(endpoint, { headers, signal: abort.signal });
    const output = { 'Cache-Control': 'private, no-store' };
    for (const key of ['content-type', 'accept-ranges', 'content-range', 'content-length']) {
      const value = upstream.headers.get(key);
      if (value) output[key] = value;
    }
    res.writeHead(upstream.status, output);
    if (upstream.body) await pipeline(Readable.fromWeb(upstream.body), res);
    else res.end();
  }

  async function handle(req, res) {
    if (!address || req.headers.origin || req.headers.host !== new URL(address).host ||
        (!localAddress(req.socket.remoteAddress) && !(testLoopback && req.socket.remoteAddress === '127.0.0.1'))) {
      send(res, 403, { error: '请在局域网中通过客户端连接' });
      return;
    }
    const url = new URL(req.url, address);
    if (url.origin !== address) return send(res, 400, { error: '地址无效' });
    const { pathname } = url;
    if (req.method === 'POST' && pathname === '/pair') {
      const code = pair;
      if (!code || code.expires <= Date.now() || code.attempts >= 6) return send(res, 403, { error: '请在电脑上重新生成配对码' });
      code.attempts++;
      const body = await json(req);
      if (body.code !== code.code || pair !== code) return send(res, 403, { error: '配对码不正确' });
      if (devices.length >= 12) return send(res, 409, { error: '请先在电脑上移除一台设备' });
      const token = randomBytes(32).toString('hex');
      const name = typeof body.name === 'string' ? body.name.trim().slice(0, 40) : '';
      const next = [...devices, { id: randomBytes(8).toString('hex'), name: name || '手机', hash: digest(token) }];
      writeObject(storage, next);
      devices = next;
      pair = undefined;
      return send(res, 200, { token, name: 'DSH 影视' });
    }
    if (!allowed(req)) return send(res, 401, { error: '请先连接并配对电脑' });
    if (req.method === 'GET' && pathname === '/library') {
      const tab = url.searchParams.get('tab') === 'all' ? 'all' : 'net';
      const page = Number(url.searchParams.get('page')) || 1;
      if (!Number.isInteger(page) || page < 1 || page > 500) return send(res, 400, { error: '页码无效' });
      const query = new URLSearchParams({ tab, size: '40', page: String(page), q: (url.searchParams.get('q') || '').slice(0, 160) });
      const response = await backend('/api/list?' + query);
      if (!response.ok) return send(res, 502, { error: '电脑片库暂时不可用' });
      const value = await response.json();
      const result = value.items.filter(row => tab === 'all' ? row.id : row.dav).map(row => {
        const key = { tab, id: row.id, dav: row.dav, scope: row.scope };
        return viewItem(row, remember(items, JSON.stringify(key), key));
      });
      return send(res, 200, { items: result, page, total: value.total });
    }
    if (req.method === 'GET' && pathname.startsWith('/title/')) {
      const id = pathname.slice('/title/'.length);
      const key = items.get(id);
      if (!key) return send(res, 404, { error: '请刷新片库再打开详情' });
      const endpoint = key.tab === 'all' ? '/api/all/' + encodeURIComponent(key.id) :
        '/api/detail/' + encodeURIComponent(key.dav) + (key.scope ? '?scope=' + encodeURIComponent(key.scope) : '');
      const response = await backend(endpoint);
      if (!response.ok) return send(res, 404, { error: '资源已变更，请刷新片库' });
      const body = await response.json();
      const row = body.item;
      const episodes = (key.tab === 'net' ? row.files || [] : []).slice(0, 1500).filter(file => file.path).map(file => ({
        id: remember(files, id + ':' + file.path, { ...key, file }),
        title: String(file.n || '影片'), season: Number(file.sea) || 0, episode: Number(file.ep) || 0,
      }));
      return send(res, 200, { ...viewItem(row, id), overview: String(row.overview || row.intro || ''), episodes });
    }
    if (req.method === 'GET' && pathname === '/player') return send(res, 200, await player.read());
    if (req.method === 'POST' && pathname === '/player/control') {
      const body = await json(req);
      await player.control(body.action, body.value);
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/player/play') {
      const body = await json(req);
      const entry = files.get(body.id);
      if (!entry) return send(res, 404, { error: '请重新打开详情并选集' });
      const { file, dav, scope } = entry;
      const query = new URLSearchParams({ dav, file: file.path, mode: file.ep > 0 && scope !== 'movie' ? 'season' : 'epi' });
      if (file.sea) query.set('season', String(file.sea));
      if (file.ep) query.set('ep', String(file.ep));
      if (scope) query.set('scope', scope);
      await player.play('mpvplay://play?' + query);
      return send(res, 200, { ok: true });
    }
    const media = /^\/(stream|comments)\/([a-f0-9]{32})$/.exec(pathname);
    if (req.method === 'GET' && media) {
      const entry = files.get(media[2]);
      if (!entry) return send(res, 404, { error: '请重新打开详情并选集' });
      const query = new URLSearchParams({ dav: entry.dav, file: entry.file.path });
      return relay(req, res, '/api/desktop/companion/' + media[1] + '?' + query);
    }
    send(res, 404, { error: '此操作未开放给手机' });
  }

  return { info, start, stop, rotateCode, revoke };
}
