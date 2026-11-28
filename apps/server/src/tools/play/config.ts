// 读取 baidu-watch 的单一配置入口 config.json（B 批：PS 的 Cfg() 的 TS 版）
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../paths.ts';

const SKILL = process.env.BAIDU_SKILL_DIR || DATA_DIR;

let cache: Record<string, unknown> | null = null;

function load(): Record<string, unknown> {
  if (cache) return cache;
  try {
    const raw = fs.readFileSync(path.join(SKILL, 'config.json'), 'utf8').replace(/^\uFEFF/, '');
    const o = JSON.parse(raw);
    cache = o && typeof o === 'object' ? (o as Record<string, unknown>) : {};
  } catch {
    cache = {};
  }
  return cache;
}

/** Cfg 'key' 的等价物：取不到返回默认值（PS 里 Cfg 缺省按空串处理） */
export function cfg(key: string, dflt = ''): string {
  const v = load()[key];
  if (v === undefined || v === null) return dflt;
  return String(v);
}

export function cfgNum(key: string, dflt: number): number {
  const n = Number(load()[key]);
  return Number.isFinite(n) ? n : dflt;
}

export const openlistDir = (): string => cfg('openlistDir', 'D:/Others/AI-Skills/openlist');
export const mpvExe = (): string => cfg('mpvExe', 'D:/Others/AI-Skills/mpv/mpv.exe');
export const mpvConfigDir = (): string => cfg('mpvConfigDir', 'D:/Others/AI-Skills/mpv/portable_config');
export const vsVenv = (): string => cfg('vsVenv', 'D:/Others/AI-Skills/vs-venv');
export const openlistPort = (): number => cfgNum('openlistPort', 5244);
export const davBase = (): string => cfg('davBase', 'http://127.0.0.1:5244/dav');
