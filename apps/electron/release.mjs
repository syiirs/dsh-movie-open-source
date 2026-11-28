import { createHash, randomBytes, verify } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { readObject } from './host.mjs';

const exec = promisify(execFile);
const rifeZip = 'DSH-Movie-RIFE-win-x64.zip';

function signed(text, key) {
  const envelope = JSON.parse(text);
  const payload = Buffer.from(envelope.payload, 'base64');
  if (!verify('sha256', payload, key, Buffer.from(envelope.signature, 'base64'))) throw new Error('发布文件的签名校验失败');
  const record = JSON.parse(payload.toString());
  if (record.platform !== 'win-x64') throw new Error('发布文件的系统不匹配');
  return record;
}

function source(value) {
  const url = new URL(value);
  if (url.username || url.password || url.hash || !(url.protocol === 'https:' || (url.protocol === 'file:' && !url.host && !url.search))) {
    throw new Error('发布源需要使用 HTTPS 或本机文件');
  }
  return url;
}

async function contents(url, network, signal) {
  if (url.protocol === 'file:') {
    const file = fileURLToPath(url);
    if (fs.statSync(file).size > 65536) throw new Error('发布清单过大');
    return fs.readFileSync(file, 'utf8');
  }
  const response = await network(url.href, { signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]) });
  if (!response.ok || !response.body) throw new Error('暂时无法获取发布清单');
  const reader = response.body.getReader();
  const parts = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > 65536) throw new Error('发布清单过大');
      parts.push(part.value);
    }
    return Buffer.concat(parts).toString('utf8');
  } finally { await reader.cancel().catch(() => {}); }
}

async function download(url, target, meta, network, progress = () => {}, signal = AbortSignal.timeout(30 * 60000)) {
  if (!Number.isSafeInteger(meta.size) || meta.size < 1 || meta.size > 8 * 1024 ** 3 ||
      !/^[0-9a-f]{64}$/i.test(meta.sha256 || '')) throw new Error('发布文件的校验信息无效');
  const response = url.protocol === 'file:' ? null : await network(url.href, { signal });
  if (response && (!response.ok || !response.body)) throw new Error('发布文件下载失败');
  const stream = response ? Readable.fromWeb(response.body) : fs.createReadStream(fileURLToPath(url));
  const sha = createHash('sha256');
  let received = 0;
  let sent = -1;
  await pipeline(stream, new Transform({
    transform(chunk, _encoding, done) {
      received += chunk.length;
      if (received > meta.size) return done(new Error('发布文件超过清单大小'));
      sha.update(chunk);
      const percent = Math.floor(received * 100 / meta.size);
      if (percent !== sent) progress(sent = percent);
      done(null, chunk);
    },
  }), fs.createWriteStream(target, { flags: 'wx' }), { signal });
  if (received !== meta.size || sha.digest('hex').toLowerCase() !== meta.sha256.toLowerCase()) {
    throw new Error('发布文件下载不完整或校验失败');
  }
}

const readText = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '';
const componentFile = host => path.join(host.install, 'components.json');
const publicKey = host => fs.readFileSync(path.join(host.install, 'updates-public.pem'));
const validRife = dir => fs.existsSync(path.join(dir, '.verified')) &&
  ['python312/python312.dll', 'python312/Lib/site-packages/vapoursynth/plugins/models/rife/rife_v4.6.onnx']
    .every(file => fs.existsSync(path.join(dir, file)));

export function createRelease(host, network) {
  const raw = readText(componentFile(host));
  const component = raw ? signed(raw, publicKey(host)) : undefined;
  const meta = component?.components?.rife;
  const available = /^[0-9a-f]{64}$/i.test(meta?.sha256 || '');
  const cache = path.join(host.home, 'components');
  const directory = available ? path.join(cache, 'rife-' + meta.sha256.toUpperCase()) : '';
  if (available && validRife(directory) && !fs.lstatSync(directory).isSymbolicLink()) host.rife = directory;

  async function prepareRife(progress) {
    if (host.rife) return;
    if (!available) throw new Error('此版本未附带补帧组件清单');
    const localRoot = readText(path.join(host.install, 'component-source.txt'));
    const local = path.isAbsolute(localRoot) ? path.join(localRoot, rifeZip) : '';
    const url = local && fs.existsSync(local) ? pathToFileURL(local) : source(new URL(rifeZip, component.baseUrl).href);
    fs.mkdirSync(cache, { recursive: true });
    if (fs.lstatSync(cache).isSymbolicLink()) throw new Error('组件目录不能使用链接');
    const stage = fs.mkdtempSync(path.join(cache, '.prepare-'));
    const zip = path.join(stage, 'payload.zip');
    const output = path.join(stage, 'data');
    try {
      await download(url, zip, meta, network, progress);
      fs.mkdirSync(output);
      const tar = path.join(process.env.SystemRoot || 'C:/Windows', 'System32', 'tar.exe');
      await exec(tar, ['-xf', zip, '-C', output], { windowsHide: true, timeout: 120000 });
      fs.writeFileSync(path.join(output, '.verified'), 'verified\n');
      if (!validRife(output)) throw new Error('补帧组件缺少必要文件');
      const previous = path.join(cache, path.basename(stage) + '-previous');
      if (fs.existsSync(directory)) fs.renameSync(directory, previous);
      try {
        fs.renameSync(output, directory);
      } catch (error) {
        if (fs.existsSync(previous)) fs.renameSync(previous, directory);
        throw error;
      }
      host.rife = directory;
      fs.rmSync(previous, { recursive: true, force: true });
    } finally { fs.rmSync(stage, { recursive: true, force: true }); }
  }

  async function checkUpdate(confirm, progress, signal = new AbortController().signal) {
    const address = readObject(path.join(host.home, 'update-source.json')).manifest ||
      readText(path.join(host.install, 'update-url.txt'));
    if (!address) throw new Error('此测试安装未配置更新地址');
    const feed = source(path.isAbsolute(address) ? pathToFileURL(address).href : address);
    const update = signed(await contents(feed, network, signal), publicKey(host));
    const current = readText(path.join(host.install, 'version.txt'));
    const parts = value => /^\d+\.\d+\.\d+$/.test(value) ? value.split('.').map(Number) : [0, 0, 0];
    if (!/^\d+\.\d+\.\d+$/.test(update.version || '')) throw new Error('更新版本号无效');
    const newer = parts(update.version).findIndex((value, index) => value !== parts(current)[index]);
    if (newer < 0 || parts(update.version)[newer] < parts(current)[newer]) return null;
    const file = source(new URL(update.url, feed).href);
    if (file.protocol !== feed.protocol || !file.pathname.endsWith('.exe') ||
        (file.protocol === 'file:' && path.dirname(fileURLToPath(file)) !== path.dirname(fileURLToPath(feed)))) {
      throw new Error('更新安装包的地址无效');
    }
    if (!await confirm(update.version)) return false;
    signal.throwIfAborted();
    const updates = path.join(host.home, 'updates');
    fs.mkdirSync(updates, { recursive: true });
    const tmp = path.join(updates, randomBytes(12).toString('hex') + '.partial');
    const setup = path.join(updates, 'DSH-Movie-Setup-' + update.version + '.exe');
    try {
      await download(file, tmp, update, network, progress, AbortSignal.any([signal, AbortSignal.timeout(30 * 60000)]));
      signal.throwIfAborted();
      fs.renameSync(tmp, setup);
      return setup;
    } finally { fs.rmSync(tmp, { force: true }); }
  }

  return { available, prepareRife, checkUpdate };
}
