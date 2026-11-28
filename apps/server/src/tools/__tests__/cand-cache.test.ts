/**
 * 候选缓存回归：`data/cand.json` 是换片的降级路径（ego/站点挂了仍能换），
 * 也是「这条片子用哪个分享链接」的留档，所以键归一化、TTL、作废三条必须有测试。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let tmp = '';
const OLD_ENV = process.env.DSH_DATA_DIR;

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cand-'));
  process.env.DSH_DATA_DIR = tmp;
});

afterAll(() => {
  if (OLD_ENV === undefined) delete process.env.DSH_DATA_DIR;
  else process.env.DSH_DATA_DIR = OLD_ENV;
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {}
});

beforeEach(() => {
  try {
    fs.rmSync(path.join(tmp, 'cand.json'), { force: true });
  } catch {}
});

async function mod() {
  return import('../transfer/cand-cache.ts');
}

describe('cand-cache：候选缓存', () => {
  it('写入后能命中，搜索词归一化（空格/标点/大小写不敏感）', async () => {
    const c = await mod();
    c.putCached('与神同行', [{ href: 'https://pan.baidu.com/s/1aaa', text: '【与神同行 全2部】' }], { h: '/mv/x', t: '与神同行 (2017)' });
    const hit = c.getCached('与神同行 ');
    expect(hit?.links[0].href).toBe('https://pan.baidu.com/s/1aaa');
    expect(hit?.detail?.t).toBe('与神同行 (2017)');
    expect(c.getCached('与 神 同 行')).not.toBeNull();
  });

  it('过期条目不主动命中，但 getStale 仍能拿到（降级路径）', async () => {
    const c = await mod();
    c.putCached('奥本海默', [{ href: 'https://pan.baidu.com/s/1bbb', text: 'x' }]);
    const store = c.readStore();
    const key = Object.keys(store)[0];
    store[key].at = new Date(Date.now() - 30 * 86400000).toISOString();
    c.writeStore(store);

    expect(c.getCached('奥本海默')).toBeNull();
    expect(c.getStale('奥本海默')?.links.length).toBe(1);
  });

  it('markUsed 记录用过的链接，putCached 刷新候选时保留 used', async () => {
    const c = await mod();
    c.putCached('金特务', [{ href: 'https://pan.baidu.com/s/1ccc', text: '4K 高码版' }]);
    c.markUsed('金特务', 'https://pan.baidu.com/s/1ccc', '4K 高码版');
    c.putCached('金特务', [{ href: 'https://pan.baidu.com/s/1ccc', text: '4K 高码版' }]);
    expect(c.getCached('金特务')?.used?.href).toBe('https://pan.baidu.com/s/1ccc');
  });

  it('候选全挂时 invalidate 作废，下次未命中', async () => {
    const c = await mod();
    c.putCached('与神同行', [{ href: 'https://pan.baidu.com/s/1aaa', text: 'x' }]);
    c.invalidate('与神同行');
    expect(c.getCached('与神同行')).toBeNull();
    expect(c.getStale('与神同行')).toBeNull();
  });

  it('空候选不落盘；stats 统计条目与链接数', async () => {
    const c = await mod();
    c.putCached('空片子', []);
    expect(c.readStore()).toEqual({});

    c.putCached('A', [{ href: 'h1', text: 'a' }, { href: 'h2', text: 'b' }]);
    c.putCached('B', [{ href: 'h3', text: 'c' }]);
    const st = c.cacheStats();
    expect(st.entries).toBe(2);
    expect(st.links).toBe(3);
  });

  it('坏 JSON 不影响后续写入（容错）', async () => {
    const c = await mod();
    fs.writeFileSync(path.join(tmp, 'cand.json'), '{oops', 'utf8');
    expect(c.readStore()).toEqual({});
    c.putCached('坏库恢复', [{ href: 'h', text: 't' }]);
    expect(c.getCached('坏库恢复')?.links.length).toBe(1);
  });
});
