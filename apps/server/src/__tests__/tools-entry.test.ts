import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * tools/ 下有两类模块：
 *  - 库（可被 import）：group.ts、fetch.ts、run-tool.ts、refresh.ts、play/*、transfer/*、refresh/*
 *  - 入口脚本（只能被 spawn，import 会有副作用：读 argv、读 env、写文件、process.exit）
 *
 * 这条守卫把「入口脚本只能当子进程跑」钉死。以后想把某个 CLI 改成可 import，
 * 先把它拆成 main() + 纯函数，再往白名单里加，而不是直接从路由里 import。
 */
const LIB_TOOLS = new Set([
  'tools/group.ts',
  'tools/fetch.ts',
  'tools/run-tool.ts',
  'tools/refresh.ts',
  'tools/play/clean.ts', // 片名清洗纯函数（db/core.ts 复用）
  'tools/paths.ts', // 路径单一来源（lib/ 也读它，见 lib/douban.ts）
  'tools/mount.ts', // 连接配置和路径解析
  'tools/dav.ts', // WebDAV 客户端
  'tools/play/config.ts', // 兼容读取旧播放器配置
]);

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '__tests__' || e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.ts')) out.push(p);
  }
  return out;
}

describe('tools/ 入口脚本不被 import', () => {
  it('运行时代码只 import 库模块，不 import 入口脚本', () => {
    const bad: string[] = [];
    for (const file of walk(SRC)) {
      const rel = path.relative(SRC, file).split(path.sep).join('/');
      if (rel.startsWith('tools/')) continue; // 工具之间互相 spawn 不走 import，这里只看上层
      const text = fs.readFileSync(file, 'utf8');
      for (const m of text.matchAll(/from\s+'([^']*\/tools\/([^']+))'|from\s+'\.\.?\/tools\/([^']+)'/g)) {
        const ref = (m[2] || m[3] || '').replace(/\.ts$/, '') + '.ts';
        if (LIB_TOOLS.has('tools/' + ref)) continue;
        bad.push(rel + ' → ' + ref);
      }
    }
    expect(bad).toEqual([]);
  });
});
