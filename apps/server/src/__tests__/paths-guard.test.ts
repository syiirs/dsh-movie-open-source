/**
 * 守卫：服务端代码不许自己拼「数据 / 日志 / 索引 / 缩略图」路径。
 *
 * 唯一来源是 `apps/server/src/tools/paths.ts`（ROOT / DATA_DIR / LOG_DIR / THUMBS_DIR /
 * INDEX_FILE / DB_FILE / dataFile() / dataDirOf()），它们都认
 * DSH_ROOT / DSH_DATA_DIR（含历史别名 DSH_DATA）/ DSH_LOG_DIR / DSH_INDEX / DSH_DB / THUMBS_DIR。
 *
 * 起因（2026-11-10）：同一天三个 agent 各自手拼路径，三种写法各有花样 ——
 *   process.cwd()/data、path.join(ROOT,'data')、path.resolve(__dirname,'../../../../data')
 * 都不看环境变量，结果夹具 / 子 agent 起的服务把文件写进了主仓库 data/。
 * 这条测试让同类写法直接变红，并打印 文件:行。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/** apps/server/src，不依赖 cwd */
const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 例外文件（相对 apps/server/src，正斜杠）→ 为什么可以例外 */
const ALLOW: Record<string, string> = {
  'tools/paths.ts': '唯一定义处：ROOT/DATA_DIR/LOG_DIR/THUMBS_DIR 只在这里拼一次，别的文件一律 import',
  'db/core.ts':
    '旧入口：ROOT 由 __dirname 推出（模块自身位置，不是 cwd），DATA_DIR 按 DSH_DATA_DIR || DSH_DATA || <root>/data 解析，属既定现状（2026-11-10 明确保留）',
  'db/writeops.ts':
    '写操作记账日志固定落在「数据目录的兄弟目录 logs/」（<parent of dataRoot>/logs），writeops.test.ts 按这个形状断言，暂不动',
};

interface Rule {
  name: string;
  re: RegExp;
}

const RULES: Rule[] = [
  {
    name: 'process.cwd()',
    re: /process\.cwd\(\)/,
  },
  {
    // path.join(root,'data') / path.resolve(HERE,'../../../../data') / path.join(x,'data/net.json')
    // 也用 .* 而不是 [^)]*：path.join(path.dirname(x), 'logs') 这种嵌套调用不能漏
    name: 'path.join/resolve 里手拼 data|logs|thumbs',
    re: /path\.(?:join|resolve)\(.*['"][^'"]*\b(?:data|logs|thumbs)(?:\/[^'"]*)?['"]/,
  },
  {
    // ROOT + '/data' / 'data/net.json' 这类纯字符串拼接
    name: "字符串里手拼 'data' / 'data/xxx'",
    re: /(?:\+\s*['"]\/?data['"]|['"][./]*data\/[^'"]*['"])/i,
  },
  {
    // `${root}/data` / `${DATA}/data/net.json`
    name: '模板串里手拼 /data',
    re: /\$\{[^}]*\}\/(?:data|logs|thumbs)\b/,
  },
];

/** 注释行不算违规：整段块注释抹成等长空白（保持行号），行注释只裁掉整行注释 */
function stripComments(text: string): string[] {
  const noBlock = text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  return noBlock.split(/\r?\n/).map((line) => {
    const t = line.trim();
    if (t.startsWith('//') || t.startsWith('*')) return '';
    const i = line.indexOf('//');
    if (i < 0) return line;
    // 引号出现在 // 之前时可能是字符串里的 //，保守起来不裁
    if (/['"`]/.test(line.slice(0, i))) return line;
    return line.slice(0, i);
  });
}

function walk(dir: string, out: string[] = []): string[] {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === '__tests__' || ent.name === 'node_modules') continue;
      walk(full, out);
    } else if (ent.isFile() && ent.name.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

function violations(): string[] {
  const bad: string[] = [];
  for (const file of walk(SRC)) {
    const rel = path.relative(SRC, file).split(path.sep).join('/');
    if (ALLOW[rel]) continue;
    const lines = stripComments(fs.readFileSync(file, 'utf8'));
    lines.forEach((line, idx) => {
      for (const rule of RULES) {
        if (rule.re.test(line)) bad.push(`${rel}:${idx + 1}  [${rule.name}]  ${line.trim()}`);
      }
    });
  }
  return bad;
}

describe('paths 守卫：数据/日志路径只能来自 tools/paths.ts', () => {
  it('apps/server/src 下（__tests__ 与白名单除外）没有手拼路径', () => {
    const files = walk(SRC);
    expect(files.length).toBeGreaterThan(20);
    const bad = violations();
    expect(bad, `手拼路径会无视 DSH_DATA_DIR/DSH_ROOT，请改走 apps/server/src/tools/paths.ts：\n${bad.join('\n')}`).toEqual([]);
  });

  it('规则本身能命中 2026-11-10 那三种事故写法', () => {
    const samples = [
      "const f = path.join(process.cwd(), 'data');",
      "const DATA = path.join(ROOT, 'data');",
      "const DATA_DIR = path.resolve(HERE, '../../../../data');",
      "const D = ROOT + '/data';",
      "read('data/net.json');",
    ];
    for (const s of samples) {
      expect(RULES.some((r) => r.re.test(s)), `守卫漏了这种写法：${s}`).toBe(true);
    }
  });

  it('白名单文件都还存在（改名了要同步改这张表）', () => {
    for (const rel of Object.keys(ALLOW)) {
      expect(fs.existsSync(path.join(SRC, rel)), `白名单里的 ${rel} 不存在了`).toBe(true);
    }
  });
});
