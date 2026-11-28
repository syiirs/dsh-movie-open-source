/**
 * 脏标题自动清洗：用库内 14,983 条真实片名做「通配 / 子序列」匹配还原被插字符的片名。
 *
 *   node --experimental-strip-types apps/server/src/tools/clean-titles.ts --dry
 *   node --experimental-strip-types apps/server/src/tools/clean-titles.ts --apply
 *
 * 只改 index.json 的 Title（旧脏名进 Aliases），绝不动 DavPath / 网盘目录。
 * 结果同时写 data/titles-fix.json 留档，可回滚。
 */
import fs from 'node:fs';
import path from 'node:path';
import { writeJson } from '../db/atomic.ts';
import { replaceNetEntries } from '../db/writeops.ts';
import { cleanTitle } from './play/clean.ts';

import { DATA_DIR as DATA, INDEX_FILE } from './paths.ts';
const INDEX = INDEX_FILE;
const APPLY = process.argv.slice(2).includes('--apply');

/** 人工覆盖清单：{ "<DavPath>": "真名" }，优先于任何自动推断 */
const MANUAL: Record<string, string> = (() => {
  try {
    const p = path.join(DATA, 'titles-manual.json');
    return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')) : {};
  } catch {
    return {};
  }
})();

const isCJK = (c: string) => /[\u4e00-\u9fa5]/.test(c);
/** 脏名里可疑的干扰字符：夹在汉字之间的拉丁字母、#、.、·、~、_ 等 */
const SUSPECT = /[A-Za-z#.·~_+*@$%^&!]/;

function readJson(file: string): any {
  const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(raw);
}

function loadDict(): string[] {
  const out: string[] = [];
  for (const f of ['all.json']) {
    const p = path.join(DATA, f);
    if (!fs.existsSync(p)) continue;
    const arr = readJson(p);
    const list = Array.isArray(arr) ? arr : arr?.items || [];
    for (const it of list) {
      const t = String(it?.title || it?.Title || '').trim();
      if (t) out.push(t);
    }
  }
  return [...new Set(out)];
}

/** 通配：把可疑字符当 .（同长度匹配） */
function wildcardMatch(dirty: string, dict: string[]): string[] {
  const chars = [...dirty];
  let pattern = '';
  let suspect = 0;
  for (const c of chars) {
    if (SUSPECT.test(c) || (!isCJK(c) && !/[0-9]/.test(c))) {
      pattern += '.';
      suspect++;
    } else {
      pattern += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  if (!suspect) return [];
  const re = new RegExp('^' + pattern + '$');
  return dict.filter((t) => [...t].length === chars.length && re.test(t));
}

/** 子序列：脏名里的汉字按顺序出现在候选里，长度差 ≤ 2 */
function subsequenceMatch(dirty: string, dict: string[]): string[] {
  const cjk = [...dirty].filter(isCJK).join('');
  if (cjk.length < 3) return [];
  const hits: string[] = [];
  for (const t of dict) {
    if (Math.abs([...t].length - [...dirty].length) > 2) continue;
    let i = 0;
    for (const c of t) {
      if (i < cjk.length && c === cjk[i]) i++;
    }
    if (i === cjk.length) hits.push(t);
  }
  return hits;
}

function isDirty(title: string): boolean {
  // 只看「审查式替换」的痕迹：'#'，或片名正文（首个汉字到最后一个汉字之间）夹了拉丁字母 / 断点符
  if (title.includes('#')) return true;
  const base = cleanTitle(title) || title;
  const chars = [...base];
  const first = chars.findIndex(isCJK);
  let last = -1;
  chars.forEach((c, i) => {
    if (isCJK(c)) last = i;
  });
  if (first < 0 || last <= first) return false;
  for (let i = first + 1; i < last; i++) {
    if (/[A-Za-z.·]/.test(chars[i])) return true;
  }
  return false;
}

const main = () => {
  const dict = loadDict();
  const idx = readJson(INDEX);
  const list: any[] = Array.isArray(idx) ? idx : idx.items || [];
  const fixes: any[] = [];

  for (const it of list) {
    const title = String(it.Title || '').trim();
    // 人工覆盖清单优先（data/titles-manual.json：{ "<DavPath>": "真名" }）
    const manual = MANUAL[String(it.DavPath || '')];
    if (manual && manual !== title) {
      fixes.push({ dav: it.DavPath, old: title, new: manual, from: 'manual', conf: 'high' });
      continue;
    }
    if (!title || !isDirty(title)) continue;
    const base = cleanTitle(title) || title;
    let hits = wildcardMatch(base, dict);
    let from = 'wildcard';
    if (hits.length !== 1) {
      const sub = subsequenceMatch(base, dict);
      if (sub.length === 1) {
        hits = sub;
        from = 'subsequence';
      } else if (sub.length > 1) {
        hits = sub;
        from = 'subsequence?';
      }
    }
    if (!hits.length) {
      fixes.push({ dav: it.DavPath, old: title, new: '', from: 'none', conf: 'unmatched' });
      continue;
    }
    // 打分：结尾数字一致 > 长度接近 > 前缀汉字一致
    const tailDigits = (s: string) => (s.match(/(\d+)\D*$/) || [])[1] || '';
    const baseTail = tailDigits(base);
    const baseCJK = [...base].filter(isCJK).join('');
    const score = (t: string) => {
      const tCJK = [...t].filter(isCJK).join('');
      let s = 0;
      if (baseTail && t.includes(baseTail)) s += 4;
      s -= Math.abs([...t].length - [...base].length);
      let p = 0;
      while (p < tCJK.length && p < baseCJK.length && tCJK[p] === baseCJK[p]) p++;
      s += Math.min(p, 4);
      return s;
    };
    hits = [...hits].sort((a, b) => score(b) - score(a));
    // 硬约束：脏名结尾有数字（续集序号）时，候选必须含这个数字
    if (baseTail) {
      const keep = hits.filter((t) => t.includes(baseTail));
      // 字典里没有带这个序号的片名 → 宁可判未命中，也不瞎猜
      hits = keep;
    }
    from = hits.length > 1 ? from.replace('?', '') + '+score' : from;
    const best = hits[0];
    const conf = hits.length === 1 ? (from === 'wildcard' ? 'high' : 'mid') : 'low';
    fixes.push({ dav: it.DavPath, old: title, new: best, from, conf, alts: hits.slice(1, 4) });
  }

  console.log(`[clean] 字典 ${dict.length} 条，脏标题 ${fixes.length} 条`);
  for (const f of fixes) {
    console.log(`  [${f.conf}/${f.from}] ${f.old}  →  ${f.new || '(未命中)'}`);
  }

  if (!APPLY) {
    console.log('[clean] dry-run：未写入。确认后加 --apply（只写 high/mid，low/unmatched 留在 titles-fix.json 供人工看）');
    writeJson(path.join(DATA, 'titles-fix.json'), { at: new Date().toISOString(), fixes }, true);
    return;
  }

  let changed = 0;
  for (const it of list) {
    const f = fixes.find((x) => x.dav === it.DavPath && (x.conf === 'high' || x.conf === 'mid'));
    if (!f) continue;
    const aliases: string[] = Array.isArray(it.Aliases) ? it.Aliases : [];
    if (!aliases.includes(f.old)) aliases.push(f.old);
    it.Aliases = aliases;
    it.Title = f.new;
    it.Updated = new Date().toISOString().slice(0, 19).replace('T', ' ');
    changed++;
  }
  if (changed) {
    fs.copyFileSync(INDEX, `${INDEX}.bak-${Date.now()}`);
    writeJson(INDEX, idx, true);
  }
  // 库里展示走 data/net.json 的 title（rebuild 从它重建 titles 表），必须同步，否则接口还是脏名
  const fixMap = new Map<string, string>();
  {
    const p = path.join(DATA, 'titles-fix.json');
    if (fs.existsSync(p)) {
      try {
        const prev = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
        for (const f of prev?.fixes || []) {
          if (f?.dav && f?.new && (f.conf === 'high' || f.conf === 'mid')) fixMap.set(String(f.dav), String(f.new));
        }
      } catch {
        /* 旧档坏了就只按本轮 */
      }
    }
  }
  for (const f of fixes) if (f.conf === 'high' || f.conf === 'mid') fixMap.set(f.dav, f.new);
  let netTouched = 0;
  for (const name of ['net', 'scan']) {
    const p = path.join(DATA, name + '.json');
    if (!fs.existsSync(p)) continue;
    const arr = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')) as any[];
    if (!Array.isArray(arr)) continue;
    let touched = 0;
    for (const it of arr) {
      const d = it?.dav ?? it?.DavPath;
      const t = d ? fixMap.get(String(d)) : undefined;
      if (t && it.title !== t) {
        it.title = t;
        touched++;
      }
    }
    if (touched) {
      if (name === 'net') replaceNetEntries(arr);
      else writeJson(p, arr);
      netTouched += touched;
    }
  }
  writeJson(path.join(DATA, 'titles-fix.json'), { at: new Date().toISOString(), applied: changed, netTouched, fixes }, true);
  console.log(`[clean] 已改 ${changed} 条（net/scan 同步 ${netTouched} 处）；下一步跑 rebuild.ts`);
};

main();
