import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchPreview, fetchRun } from '../tools/fetch.ts';
import { runTool } from '../tools/run-tool.ts';
import { apiList, countVideosOne } from '../tools/refresh/openlist.ts';
import { ensureOpenList } from '../tools/play/start.ts';
import { addIndexEntry } from '../db/store.ts';
import { queryDetail, resetNetIndex } from '../db/index.ts';
import { getSetting } from '../settings.ts';
import { getCached } from '../tools/transfer/cand-cache.ts';

vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn(async () => undefined) }));
vi.mock('../tools/run-tool.ts', () => ({ runTool: vi.fn() }));
vi.mock('../tools/refresh/openlist.ts', () => ({ apiList: vi.fn(), countVideosOne: vi.fn() }));
vi.mock('../tools/play/start.ts', () => ({ ensureOpenList: vi.fn() }));
vi.mock('../db/store.ts', () => ({ addIndexEntry: vi.fn() }));
vi.mock('../db/index.ts', () => ({ queryDetail: vi.fn(), resetNetIndex: vi.fn() }));
vi.mock('../settings.ts', () => ({ getSetting: vi.fn((_: string, fallback: unknown) => fallback) }));
vi.mock('../tools/transfer/cand-cache.ts', () => ({ getCached: vi.fn(), getStale: vi.fn(), putCached: vi.fn() }));

const sandboxRun = vi.mocked(runTool);
const dav = 'baidu/video/转存夹具';
const reply = (out = '', code = 0, err = '') => ({ out, code, err, ms: 1, timedOut: false, aborted: false });
const transfer = () => reply(JSON.stringify({ ok: true, names: ['转存夹具'] }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(ensureOpenList).mockResolvedValue(true);
  vi.mocked(apiList).mockResolvedValue([]);
  vi.mocked(countVideosOne).mockResolvedValue(1);
  vi.mocked(addIndexEntry).mockReturnValue({ ok: true, added: true, title: '转存夹具', dav });
  vi.mocked(queryDetail).mockReturnValue({ title: '转存夹具', files: [{}], sizeGB: 2.5 });
  sandboxRun.mockResolvedValue(reply()).mockResolvedValueOnce(transfer());
});
afterEach(() => vi.unstubAllGlobals());

describe('获取资源从转存到入库', () => {
  it('PanSou 候选保留提取码，确认后复用原百度转存和入库流程', async () => {
    vi.mocked(getSetting).mockImplementation((key, fallback) => (key === 'pansouUrl' ? 'http://127.0.0.1:8888' : fallback) as typeof fallback);
    const search = vi.fn(async () => Response.json({
      code: 0,
      data: { total: 1, merged_by_type: { baidu: [
        { url: 'https://pan.baidu.com/s/mock-source', password: 'a1b2', note: '转存夹具 全12集 4K' },
      ] } },
    }));
    vi.stubGlobal('fetch', search);

    const preview = await fetchPreview({ title: '转存夹具' });
    expect(preview).toMatchObject({
      ok: true, cands: [{ href: 'https://pan.baidu.com/s/mock-source?pwd=a1b2', eps: 12, quality: '4K' }],
    });
    expect(search).toHaveBeenCalledOnce();
    expect(getCached).not.toHaveBeenCalled();
    expect(runTool).not.toHaveBeenCalled();
    const selected = preview.cands[0];
    expect(await fetchRun({ title: '转存夹具', href: selected.href })).toMatchObject({ ok: true, dav, added: true });
    const request = sandboxRun.mock.calls[0]?.[2]?.env?.TRANSFER_REQ;
    expect(JSON.parse(request || '{}')).toMatchObject({ url: selected.href, target: '/video' });
    expect(addIndexEntry).toHaveBeenCalledWith(expect.objectContaining({ dav, source: 'fetch' }));
  });

  it.each([
    Response.json({ code: 0, data: { total: 0 } }),
    new Response(null, { status: 503 }),
  ])('PanSou 无候选或失败时沿用原站点的候选', async (response) => {
    vi.mocked(getSetting).mockImplementation((key, fallback) => (key === 'pansouUrl' ? 'http://127.0.0.1:8888' : fallback) as typeof fallback);
    const link = { href: 'https://pan.baidu.com/s/original-test', text: '转存夹具 全12集' };
    vi.mocked(getCached).mockReturnValue({ title: '转存夹具', links: [link], at: new Date().toISOString() });
    vi.stubGlobal('fetch', vi.fn(async () => response));
    expect(await fetchPreview({ title: '转存夹具' })).toMatchObject({ ok: true, cands: [link] });
  });

  it('OpenList 不可用时先停止，避免转存后无法入库', async () => {
    vi.mocked(ensureOpenList).mockResolvedValue(false);
    expect(await fetchRun({ title: '转存夹具' })).toMatchObject({ ok: false, stage: 'openlist' });
    expect(runTool).not.toHaveBeenCalled();
    expect(addIndexEntry).not.toHaveBeenCalled();
  });

  it('重读父目录并等待视频可扫，验证入库后才返回成功', async () => {
    vi.mocked(countVideosOne).mockResolvedValueOnce(0);
    const result = await fetchRun({ title: '转存夹具' });
    expect(vi.mocked(ensureOpenList).mock.invocationCallOrder[0]).toBeLessThan(sandboxRun.mock.invocationCallOrder[0]);
    expect(apiList).toHaveBeenCalledTimes(2);
    expect(apiList).toHaveBeenCalledWith('baidu/video', 1, 0, expect.any(AbortSignal));
    expect(vi.mocked(apiList).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(countVideosOne).mock.invocationCallOrder[0]);
    expect(vi.mocked(countVideosOne).mock.invocationCallOrder[1]).toBeLessThan(vi.mocked(addIndexEntry).mock.invocationCallOrder[0]);
    expect(sandboxRun.mock.calls[1]?.[1][2]).toMatch(/rebuild\.ts$/);
    expect(queryDetail).toHaveBeenCalledWith(dav);
    expect(resetNetIndex).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ ok: true, dav, sizeGB: 2.5 });
  });

  it('未读到视频时保留网盘路径，跳过索引和重建', async () => {
    vi.mocked(countVideosOne).mockResolvedValue(0);
    const result = await fetchRun({ title: '转存夹具' });
    expect(result).toMatchObject({ ok: false, stage: 'index', dav });
    expect(result.err).toContain('已转存到网盘');
    expect(addIndexEntry).not.toHaveBeenCalled();
    expect(sandboxRun).toHaveBeenCalledOnce();
  });

  it('重建退出失败时返回未入库状态，跳过后续补全', async () => {
    sandboxRun.mockReset().mockResolvedValueOnce(transfer()).mockResolvedValueOnce(reply('', 1, '没有文件'));
    const result = await fetchRun({ title: '转存夹具' });
    expect(result).toMatchObject({ ok: false, dav, stage: 'index' });
    expect(result.err).toContain('没有文件');
    expect(queryDetail).not.toHaveBeenCalled();
    expect(sandboxRun).toHaveBeenCalledTimes(2);
  });

  it('元数据报告有写入时复用扫描结果同步片库', async () => {
    sandboxRun.mockReset()
      .mockResolvedValueOnce(transfer())
      .mockResolvedValueOnce(reply())
      .mockResolvedValueOnce(reply('[canonical] 已更新 0 条'))
      .mockResolvedValueOnce(reply('[meta] 1 命中 / 1 目标，已写 1 条\n[meta] 已写 overrides.json'))
      .mockResolvedValueOnce(reply());
    const result = await fetchRun({ title: '转存夹具' });
    expect(result.ok).toBe(true);
    expect(sandboxRun.mock.calls[4]?.[1]).toContain('--skip-scan');
  });
});
