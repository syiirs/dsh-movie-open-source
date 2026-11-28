import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const [action, keyFile, ...args] = process.argv.slice(2);

async function describe(file) {
  const digest = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) digest.update(chunk);
  return { sha256: digest.digest('hex'), size: fs.statSync(file).size };
}

function writeSigned(file, document) {
  const payload = Buffer.from(JSON.stringify(document));
  const signature = crypto.sign('sha256', payload, fs.readFileSync(keyFile));
  fs.writeFileSync(file, JSON.stringify({ payload: payload.toString('base64'), signature: signature.toString('base64') }) + '\n');
}

if (action === 'key') {
  const [publicFile] = args;
  if (!fs.existsSync(keyFile)) {
    fs.mkdirSync(path.dirname(keyFile), { recursive: true });
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 3072 });
    fs.writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
  }
  const publicKey = crypto.createPublicKey(fs.readFileSync(keyFile));
  fs.writeFileSync(publicFile, publicKey.export({ type: 'spki', format: 'pem' }));
} else if (action === 'feed') {
  const [installer, version, feed, packageBase] = args;
  const name = path.basename(installer);
  writeSigned(feed, {
    version,
    platform: 'win-x64',
    url: packageBase && packageBase !== '-' ? new URL(name, packageBase).href : name,
    ...await describe(installer),
  });
} else if (action === 'components') {
  const [file, rifeZip, baseUrl] = args;
  const components = { rife: await describe(rifeZip) };
  if (baseUrl && baseUrl !== '-') {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !url.pathname.endsWith('/')) {
      throw new Error('组件源需要使用不含查询参数的 HTTPS 目录地址');
    }
  }
  writeSigned(file, { schema: 1, platform: 'win-x64', baseUrl: baseUrl === '-' ? '' : baseUrl, components });
} else {
  throw new Error('Use key, feed, or components with the matching release paths.');
}
