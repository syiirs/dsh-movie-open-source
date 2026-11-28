/**
 * 路径唯一来源（统一 #1）。
 *
 * 以前 ROOT 在 10 个 CLI 里各写一遍、索引路径另存一份、数据目录在别处拼，
 * 换机/换盘要改十几处。现在所有路径都从这里取，环境变量只作覆盖。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = process.env.DSH_ROOT || fileURLToPath(new URL('../../../../', import.meta.url));
/** DSH_DATA_DIR 是正式名字；DSH_DATA 是历史别名（老 CLI/测试在用），保留兼容 */
export const DATA_DIR = process.env.DSH_DATA_DIR || process.env.DSH_DATA || path.join(ROOT, 'data');
export const LOG_DIR = process.env.DSH_LOG_DIR || path.join(ROOT, 'logs');
/** 缩略图缓存：DSH_DATA_DIR 变，它跟着变；THUMBS_DIR 可单独指到别的盘 */
export const THUMBS_DIR = process.env.THUMBS_DIR || path.join(DATA_DIR, 'thumbs');
/** 片名 → dav 的索引默认位于资料目录 */
export const INDEX_FILE = process.env.DSH_INDEX || path.join(process.env.SKILL_DIR || DATA_DIR, 'index.json');
export const DB_FILE = process.env.DSH_DB || path.join(DATA_DIR, 'dsh-movie.db');

/** data/ 下的具名文件 */
export function dataFile(name: string): string {
  return path.join(DATA_DIR, name);
}

/**
 * 某个 root 对应的数据目录。
 * 不传 / 传的就是 ROOT → DATA_DIR（DSH_DATA_DIR 生效）；只有单测显式注入的临时 root
 * 才退回 `<root>/data`，保持老测试的夹具形状不变。
 */
export function dataDirOf(root?: string): string {
  return !root || root === ROOT ? DATA_DIR : path.join(root, 'data');
}
