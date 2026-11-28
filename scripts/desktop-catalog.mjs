import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createHash, sign } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { projectCatalog } from '../packages/shared/src/public-catalog.ts';

const [source, out, key] = process.argv.slice(2);
if (!source || !out || !key) throw new Error('用法: desktop-catalog.mjs <目录数据目录> <发布目录> <签名密钥文件>');
const read = name => JSON.parse(readFileSync(join(source, name), 'utf8').replace(/^\uFEFF/, ''));
const catalog = projectCatalog(read('all.json'), read('catalog-score-sources.json'));
const data = gzipSync(JSON.stringify(catalog), { level: 9 });
const payload = Buffer.from(JSON.stringify({
  schema: 1, count: catalog.items.length, size: data.length,
  sha256: createHash('sha256').update(data).digest('hex'),
}));
const signature = sign('sha256', payload, readFileSync(key));
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'catalog.json.gz'), data);
writeFileSync(join(out, 'manifest.json'), JSON.stringify({ payload: payload.toString('base64'), signature: signature.toString('base64') }) + '\n');
console.log(`已生成公开目录 ${catalog.items.length} 条，压缩后 ${data.length} 字节。`);
