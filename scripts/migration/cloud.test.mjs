import { test, onTestFinished } from 'vitest';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { applyProfile, capture, newProfile } from './cloud.mjs';

test('capture restores just the two selected drives and excludes old access tokens', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-migration-capture-'));
  onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
  const settings = path.join(root, 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ values: { quarkMountPath: '/custom-q', quarkLibraryDir: '/films' } }));
  const db = new DatabaseSync(path.join(root, 'data.db'));
  db.exec('CREATE TABLE x_storages (id INTEGER, mount_path TEXT, driver TEXT, addition TEXT, disabled INTEGER)');
  const insert = db.prepare('INSERT INTO x_storages VALUES (?, ?, ?, ?, ?)');
  insert.run(1, '/baidu', 'BaiduNetdisk', JSON.stringify({ refresh_token: 'synthetic', access_token: 'stale' }), 0);
  insert.run(2, '/custom-q', 'Quark', JSON.stringify({ cookie: 'fixture' }), 0);
  insert.run(3, '/unrelated', 'Quark', '{}', 0);
  db.close();
  const target = path.join(root, 'mounts.json');
  assert.deepEqual(capture(root, root, target), ['baidu', 'quark']);
  const result = JSON.parse(fs.readFileSync(target, 'utf8'));
  assert.equal(result.quark.library, '/films');
  assert.equal(result.quark.mount, '/custom-q');
  assert.deepEqual(JSON.parse(result.baidu.storage.addition), { refresh_token: 'synthetic' });
  assert.equal(result.baidu.storage.id, undefined);
});

test('new credentials are validated before making a profile', () => {
  assert.throws(() => newProfile('baidu', { client_id: 'test' }), /完整授权/);
  assert.throws(() => newProfile('quark', { mount: '/../invalid', cookie: 'test' }), /目录无效/);
  assert.equal(newProfile('quark', { cookie: 'test' }).storage.driver, 'Quark');
  const profile = newProfile('baidu', { client_id: 'fake-id', client_secret: 'fixture', refresh_token: 'test' });
  assert.equal(JSON.parse(profile.storage.addition).use_online_api, false);
});

test('create, verify and retry both drive configurations against local OpenList endpoints', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-migration-openlist-'));
  onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
  const rows = [];
  const requests = [];
  let denyQuark = true;
  const server = createServer(async (req, res) => {
    requests.push(req.url);
    if (req.method === 'PROPFIND') {
      res.writeHead(207).end();
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    const value = body ? JSON.parse(body) : null;
    const send = (data = {}, code = 200) => res.end(JSON.stringify({ data, code }));
    if (req.url === '/api/auth/login') return send({ token: 'fixture' });
    if (req.headers.authorization !== 'fixture') return send({}, 401);
    if (req.url.startsWith('/api/admin/storage/list')) return send({ content: rows });
    if (req.url.endsWith('/create')) {
      for (const field of ['disable_index', 'enable_sign', 'web_proxy', 'proxy_range', 'disable_proxy_sign']) {
        if (field in value && typeof value[field] !== 'boolean') return send({}, 400);
      }
      rows.push({ ...value, id: rows.length + 1 });
      return send();
    }
    if (req.url.endsWith('/update')) { rows.splice(rows.findIndex(row => row.id === value.id), 1, value); return send(); }
    if (req.url.endsWith('/fs/list')) return send({}, denyQuark && value.path.startsWith('/quark') ? 500 : 200);
    send({}, 404);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => new Promise(resolve => server.close(resolve)));
  const file = path.join(root, 'settings.json');
  const values = { openlistUser: 'admin', openlistPass: 'fixture', openlistPort: server.address().port };
  fs.writeFileSync(file, JSON.stringify({ values }));
  const baidu = newProfile('baidu', { client_id: 'id', client_secret: 'fixture', refresh_token: 'test' });
  Object.assign(baidu.storage, { disable_index: 0, enable_sign: 1, web_proxy: 0, proxy_range: 1, disable_proxy_sign: 0 });
  const quark = newProfile('quark', { cookie: 'fixture' });
  await applyProfile('baidu', baidu, file);
  await assert.rejects(() => applyProfile('quark', quark, file), /入库目录/);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).values.quarkMountPath, undefined);
  denyQuark = false;
  await applyProfile('quark', quark, file);
  assert.ok(!requests.includes('/api/admin/storage/update'));
  await applyProfile('quark', newProfile('quark', { cookie: 'new-fixture' }), file);
  const final = JSON.parse(fs.readFileSync(file, 'utf8')).values;
  assert.equal(final.baiduMountPath, '/baidu');
  assert.equal(final.quarkLibraryDir, '/影视资源');
  assert.equal(rows.length, 2);
  assert.ok(requests.includes('/api/admin/storage/update'));
});
