import { beforeEach, describe, expect, it, vi } from 'vitest';
import { refresh } from '../refresh.ts';

const mocks = vi.hoisted(() => ({
  response: '',
  mkcol: vi.fn(),
  remove: vi.fn(),
  list: vi.fn(),
  run: vi.fn(),
  moveIndex: vi.fn(),
  queryDetail: vi.fn(),
  oldStats: vi.fn(),
  scanVideos: vi.fn(),
}));

vi.mock('node:fs', () => ({
  default: {
    existsSync: () => Boolean(mocks.response),
    readFileSync: () => mocks.response,
    unlinkSync: () => { mocks.response = ''; },
  },
}));
vi.mock('node:timers/promises', () => ({ setTimeout: async () => {} }));
vi.mock('../dav.ts', () => ({ davMkcol: mocks.mkcol, davDelete: mocks.remove }));
vi.mock('../mount.ts', () => ({ defaultMount: () => 'baidu' }));
vi.mock('../run-tool.ts', () => ({ runTool: mocks.run }));
vi.mock('../play/start.ts', () => ({ ensureOpenList: async () => true }));
vi.mock('../refresh/openlist.ts', () => ({
  apiList: mocks.list,
  countVideosOne: async () => 1,
  countVideosOneRetry: async () => 1,
  scanVideosOneRetry: mocks.scanVideos,
  dirSizeGB: async () => 2,
}));
vi.mock('../refresh/state.ts', () => ({ localParts: () => 1, oldStatsOf: mocks.oldStats }));
vi.mock('../refresh/log.ts', () => ({ log: () => {}, logFile: () => 'refresh.log' }));
vi.mock('../../db/store.ts', () => ({ readIndex: () => [{ DavPath: 'baidu/video/原目录', Title: '测试片' }] }));
vi.mock('../../db/writeops.ts', () => ({ applyRefreshMove: mocks.moveIndex }));
vi.mock('../../db/index.ts', () => ({ queryDetail: mocks.queryDetail, applyProbes: () => 1 }));
vi.mock('../../settings.ts', () => ({ getSetting: (_key: string, fallback: unknown) => fallback }));
vi.mock('../../events.ts', () => ({ event: () => {} }));

const oldDav = 'baidu/video/原目录';
const ok = { code: 0, err: '', out: '' };

function transferResponse(result: Record<string, unknown>) {
  mocks.run.mockImplementationOnce(async (_node, _args, opts) => {
    const req = JSON.parse(opts.env.TRANSFER_REQ);
    mocks.response = JSON.stringify({ path: req.target, ...result });
    return ok;
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.response = '';
  mocks.mkcol.mockResolvedValue(201);
  mocks.remove.mockResolvedValue(204);
  mocks.list.mockResolvedValue([{ name: '原目录', dir: true, size: 0 }]);
  mocks.run.mockResolvedValue(ok);
  mocks.moveIndex.mockReturnValue({ remap: { files: [], missing: [] }, droppedNet: 1 });
  mocks.queryDetail.mockReturnValue({ files: [{}] });
  mocks.oldStats.mockReturnValue({ n: 0, files: [] });
});

describe('换片目录归属', () => {
  it('指定链接无效时在创建转存目录之前拒绝', async () => {
    expect(await refresh({ dav: oldDav, url: 'https://example.invalid/not-a-share' }))
      .toMatchObject({ ok: false, stage: 'args' });
    expect(mocks.mkcol).not.toHaveBeenCalled();
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('预览不创建目录或写索引', async () => {
    transferResponse({ ok: true, probe: true });
    expect(await refresh({ dav: oldDav, probe: true })).toMatchObject({ ok: true, stage: 'probe' });
    expect(mocks.mkcol).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.moveIndex).not.toHaveBeenCalled();
  });

  it('预览现有资源优先展示已实测的画质及覆盖范围', async () => {
    transferResponse({ ok: true, probe: true, old: { quality: '未知', eps: 12 } });
    mocks.oldStats.mockReturnValue({ n: 5, maxH: 1080 });
    expect(await refresh({ dav: oldDav, probe: true })).toMatchObject({
      ok: true, old: { quality: '1080P', eps: 12, probeCount: 5 },
    });
  });

  it('创建目录发生冲突时，不运行转存，也不尝试删除', async () => {
    mocks.mkcol.mockResolvedValue(405);
    expect(await refresh({ dav: oldDav })).toMatchObject({ ok: false, stage: 'prepare-transfer' });
    expect(mocks.run).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it('转存失败只清理本轮创建的目录', async () => {
    transferResponse({ ok: false, stage: 'transfer', err: '转存失败' });
    const result = await refresh({ dav: oldDav });
    const [ownedDav] = mocks.mkcol.mock.calls[0];
    expect(result).toMatchObject({ ok: false, rolledBack: [ownedDav] });
    expect(mocks.remove.mock.calls).toEqual([[ownedDav]]);
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it('目录出现了其它文件时，不将它认作转存结果', async () => {
    transferResponse({ ok: true, names: ['预期目录'] });
    const result = await refresh({ dav: oldDav });
    const [ownedDav] = mocks.mkcol.mock.calls[0];
    expect(result).toMatchObject({ ok: false, stage: 'organize' });
    expect(mocks.list.mock.calls).toEqual(Array.from({ length: 12 }, () => ['/' + ownedDav]));
    expect(mocks.moveIndex).not.toHaveBeenCalled();
    expect(mocks.remove.mock.calls).toEqual([[ownedDav]]);
  });

  it('重建失败时保留两份资源', async () => {
    transferResponse({ ok: true, names: ['原目录'] });
    mocks.run.mockResolvedValueOnce({ code: 1, err: 'rebuild error', out: '' });
    const result = await refresh({ dav: oldDav });
    expect(result).toMatchObject({ ok: false, stage: 'rebuild' });
    expect(result.err).toContain('已保留');
    expect(mocks.moveIndex).toHaveBeenCalledOnce();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it('同名资源可以在独立目录下入库，旧目录清理失败时返回可定位的提示', async () => {
    transferResponse({ ok: true, names: ['原目录'] });
    mocks.remove.mockResolvedValue(403);
    const result = await refresh({ dav: oldDav });
    expect(result).toMatchObject({ ok: true, stage: 'done' });
    expect(result.newDav).toBe(mocks.mkcol.mock.calls[0][0] + '/原目录');
    expect(result.warn).toContain('旧目录 ' + oldDav + ' 待清理');
    expect(mocks.remove.mock.calls).toEqual([[oldDav]]);
    expect(mocks.queryDetail.mock.invocationCallOrder[0]).toBeLessThan(mocks.remove.mock.invocationCallOrder[0]);
  });

  function completionFixture(episodes: number[], publishedEpisodes = 3) {
    transferResponse({ ok: true, names: ['原目录'] });
    mocks.queryDetail.mockReturnValueOnce({
      kind: '剧集', title: '测试片', publishedEpisodes,
      groups: [{ type: 'season', no: 1, files: [{ n: '01.mp4', ep: 1 }] }],
    });
    mocks.scanVideos.mockResolvedValue({ count: episodes.length, videos: episodes.map(ep => {
      const n = String(ep).padStart(2, '0') + '.mp4';
      return { n, ep, sea: 0, s: 1, p: '/candidate/' + n };
    }) });
  }

  it('补全按钮的候选即使文件更多也必须保留已收录的集号', async () => {
    completionFixture([2, 3, 4]);
    const result = await refresh({ dav: oldDav, completeCollection: true });
    expect(result).toMatchObject({ ok: false, stage: 'collection', err: '候选缺少已收录的集号，旧目录保留' });
    expect(mocks.moveIndex).not.toHaveBeenCalled();
    expect(mocks.remove.mock.calls).toEqual([[mocks.mkcol.mock.calls[0][0]]]);
  });

  it('补全按钮拦住仅补了一部分的候选', async () => {
    completionFixture([1, 2]);
    expect(await refresh({ dav: oldDav, completeCollection: true }))
      .toMatchObject({ ok: false, stage: 'collection', err: '候选只有 2/3 集，旧目录保留' });
    expect(mocks.moveIndex).not.toHaveBeenCalled();
  });

  it('补全按钮确认全收齐后才更新索引和清理原目录', async () => {
    completionFixture([1, 2, 3]);
    expect(await refresh({ dav: oldDav, completeCollection: true })).toMatchObject({ ok: true, stage: 'done', files: 3 });
    expect(mocks.moveIndex).toHaveBeenCalledOnce();
    expect(mocks.remove.mock.calls).toEqual([[oldDav]]);
  });

  it('收齐的作品从过期页面提交时在转存之前拒绝', async () => {
    completionFixture([1], 1);
    expect(await refresh({ dav: oldDav, completeCollection: true }))
      .toMatchObject({ ok: false, stage: 'collection', err: '资源已经收齐' });
    expect(mocks.mkcol).not.toHaveBeenCalled();
    expect(mocks.run).not.toHaveBeenCalled();
  });
});
