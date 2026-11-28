/**
 * group-audit：目录名「声明」与文件「实际」结构的一致性审计。
 *
 * 口径（2026-11 定）：文件为准，目录名只作提示。
 *   - 分组永远由文件证据决定（子目录 / SxxEyy / 集号）
 *   - 目录名里的 `1-3季`、`+Q` 只用来和实际结构对账，**不生成组、不拆季**
 *   - 不一致就报出来，不静默
 */
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './paths.ts';

export interface Declared {
  /** 目录名声明的季号列表，如 [1,2,3]；没声明为空 */
  seasons: number[];
  /** 目录名声明含 Q 版/番外/特别篇 */
  special: boolean;
}

export interface Actual {
  seasonGroups: number;
  partGroups: number;
  specialGroups: number;
  files: number;
}

const CN = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];

function cn2num(s: string): number {
  if (/^\d+$/.test(s)) return Number(s);
  let n = 0;
  for (const ch of s) {
    const i = CN.indexOf(ch);
    if (i < 0) return 0;
    n = n * 10 + i;
  }
  return n;
}

/** 从目录名/标题里读「声明」——只读，不改任何数据 */
export function parseDeclared(text: string): Declared {
  const t = String(text || '');
  const seasons = new Set<number>();
  // 1-3季 / 第1-3季 / 1~3季
  const range = t.match(/(?:第)?\s*(\d{1,2})\s*[-–—~至]\s*(\d{1,2})\s*季/);
  if (range) {
    const a = Number(range[1]);
    const b = Number(range[2]);
    if (a > 0 && b >= a && b - a <= 20) for (let i = a; i <= b; i++) seasons.add(i);
  }
  // 全3季
  const all = t.match(/全\s*(\d{1,2})\s*季/) || t.match(/(\d{1,2})\s*季(?:全|完结)/);
  if (all) {
    const n = Number(all[1]);
    if (n > 0 && n <= 20) for (let i = 1; i <= n; i++) seasons.add(i);
  }
  // 第1季 第2季 各自出现
  for (const m of t.matchAll(/第\s*([0-9一二三四五六七八九十]{1,3})\s*季/g)) {
    const n = cn2num(m[1]);
    if (n > 0 && n <= 20) seasons.add(n);
  }
  // 单写：1季 / 第2季 已覆盖；再兜底「N季」单独出现
  if (seasons.size === 0) {
    const single = t.match(/(?:^|[^0-9])([1-9])\s*季(?:$|[^0-9])/);
    if (single) seasons.add(Number(single[1]));
  }
  const special = /[+＋]\s*(?:Q版|Q)|Q\s*版|番外|外传|特别篇|OVA|SP\b/i.test(t);
  return { seasons: [...seasons].sort((a, b) => a - b), special };
}

export function conflictOf(d: Declared, a: Actual): string[] {
  const out: string[] = [];
  if (d.seasons.length >= 2 && a.seasonGroups <= 1) {
    out.push(`目录名声明 ${d.seasons[0]}-${d.seasons[d.seasons.length - 1]} 季，文件只有 ${a.seasonGroups} 个季组`);
  }
  if (d.special && a.specialGroups === 0) {
    out.push('目录名声明含 Q版/番外，文件里没有特别篇组');
  }
  return out;
}

function isEpFile(n: string): boolean {
  return /S\d{1,2}E\d{1,3}/i.test(n) || /第\s*\d+\s*集/.test(n) || /E[Pp]?\d{1,3}/.test(n);
}

export function actualOf(item: any): Actual {
  const groups = Array.isArray(item?.groups) ? item.groups : [];
  const seasonGroups = groups.filter((g: any) => g?.type === 'season').length;
  const partGroups = groups.filter((g: any) => !g?.type || g?.type === 'part').length;
  const specialGroups = groups.filter((g: any) => g?.type === 'special').length;
  const files = groups.reduce((n: number, g: any) => n + (Array.isArray(g?.files) ? g.files.length : 0), 0);
  return { seasonGroups, partGroups, specialGroups, files };
}

function main() {
  const apply = !process.argv.includes('--all');
  const netPath = path.join(DATA_DIR, 'net.json');
  const raw = fs.readFileSync(netPath, 'utf8').replace(/^\uFEFF/, '');
  const net = JSON.parse(raw) as any[];
  const rows: string[] = [];
  let conflicts = 0;
  for (const it of net) {
    const declared = parseDeclared(`${it?.title || ''} ${it?.dav || ''}`);
    if (!declared.seasons.length && !declared.special) continue;
    const actual = actualOf(it);
    const issues = conflictOf(declared, actual);
    if (!issues.length) continue;
    conflicts++;
    const flat = actual.files && !isEpFile('') ? '' : '';
    rows.push(`- ${it.dav}\n    声明: 季[${declared.seasons.join(',') || '-'}] special=${declared.special}\n    实际: 季组 ${actual.seasonGroups} / 部组 ${actual.partGroups} / 特别 ${actual.specialGroups} / 文件 ${actual.files}\n    冲突: ${issues.join('；')}${flat}`);
  }
  console.log(`[group-audit] 共 ${net.length} 条，检出冲突 ${conflicts} 条`);
  for (const r of rows) console.log(r);
  if (apply && conflicts) console.log('[group-audit] 说明：本工具只报告，不改数据；结构性修复请改文件结构或补 parts-meta。');
}

if (process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('group-audit.ts')) main();
