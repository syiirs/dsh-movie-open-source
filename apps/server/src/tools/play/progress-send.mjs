// C1：Lua 进度回写的发送端（替代 curl.exe）
// 用法：node progress-send.mjs <payload-file>
// payload 文件由 dsh-progress.lua 写成三部分（避免在 Lua 里做 JSON 转义）：
//   url=<服务端根地址>/api/progress
//   token=<X-DSH-Token，可空>
//   <原始 JSON body，可能多行，取剩余全部>
import fs from 'node:fs';

const file = process.argv[2] || '';
if (!file) process.exit(2);

let raw = '';
try {
  raw = fs.readFileSync(file, 'utf8');
} catch {
  process.exit(3);
}
// 发完即删，避免 %TEMP% 里堆积
try {
  fs.unlinkSync(file);
} catch {
  /* ignore */
}

const nl = raw.indexOf('\n');
const nl2 = nl < 0 ? -1 : raw.indexOf('\n', nl + 1);
if (nl < 0 || nl2 < 0) process.exit(4);
const url = raw.slice(0, nl).replace(/^url=/, '');
const token = raw.slice(nl + 1, nl2).replace(/^token=/, '');
const body = raw.slice(nl2 + 1);
if (!url || !body) process.exit(5);

const headers = { 'Content-Type': 'application/json' };
if (token) headers['X-DSH-Token'] = token;

try {
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body,
    signal: AbortSignal.timeout(8000),
  });
  process.exit(res.ok ? 0 : 6);
} catch {
  process.exit(7);
}
