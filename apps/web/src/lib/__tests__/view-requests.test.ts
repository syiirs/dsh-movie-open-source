import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { api } from '../../api/client.ts';
import { useComments } from '../../composables/useComments.ts';
import { useDetailView } from '../../composables/useDetailView.ts';
import { useList } from '../../composables/useList.ts';
import { useFetchTask } from '../../composables/useFetchTask.ts';
import { useRefresh } from '../../composables/useRefresh.ts';

vi.mock('@shared', async () => import('../../../../../packages/shared/src/index.ts'));
vi.mock('../../api/client.ts', () => ({
  api: {
    list: vi.fn(), search: vi.fn(), tvStatus: vi.fn(), comments: vi.fn(), setInterp: vi.fn(),
    fetchPreview: vi.fn(), fetchRun: vi.fn(), job: vi.fn(), jobCancel: vi.fn(),
    refreshPreview: vi.fn(), refresh: vi.fn(),
  },
}));
vi.mock('../media.ts', () => ({ prefetchThumbs: vi.fn() }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.resetAllMocks();
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
});

afterEach(() => vi.unstubAllGlobals());

it('换片只提交已预览的候选，切到其他片后需要重新预览', async () => {
  const detail = ref({ dav: 'baidu/video/甲' });
  const refresh = useRefresh({ detail, showToast: vi.fn(), requireOnline: () => true });
  const link = 'https://pan.baidu.com/s/1fixture?pwd=test';
  vi.mocked(api.refreshPreview).mockResolvedValue({ ok: true, cand: { link } });
  vi.mocked(api.refresh).mockRejectedValue(new Error('夹具不执行实际转存'));
  await refresh.runRefresh();
  expect(api.refresh).not.toHaveBeenCalled();
  await refresh.doRefresh();
  await refresh.runRefresh();
  expect(api.refresh).toHaveBeenCalledWith('baidu/video/甲', link);
  detail.value = { dav: 'baidu/video/乙' };
  await refresh.runRefresh();
  expect(api.refresh).toHaveBeenCalledOnce();
  expect(refresh.preview.value).toBeNull();
});

it('换片预览迟到时不能用到新打开的片上', async () => {
  const detail = ref({ dav: 'baidu/video/甲' });
  const refresh = useRefresh({ detail, showToast: vi.fn(), requireOnline: () => true });
  const late = deferred<any>();
  vi.mocked(api.refreshPreview).mockReturnValueOnce(late.promise);
  const pending = refresh.doRefresh();
  detail.value = { dav: 'baidu/video/乙' };
  late.resolve({ ok: true, cand: { link: 'https://pan.baidu.com/s/1fixture' } });
  await pending;
  expect(refresh.preview.value).toBeNull();
  await refresh.runRefresh();
  expect(api.refresh).not.toHaveBeenCalled();
});

it.each(['cancel', 'close'] as const)('作业 ID 返回前执行 %s，取消迟到的后台作业', async (action) => {
  const late = deferred<{ ok: boolean; jobId: string }>();
  vi.mocked(api.fetchPreview).mockReturnValueOnce(late.promise);
  const task = useFetchTask({ showToast: vi.fn() });
  const starting = task.start({ title: '旧片' });
  await task[action]();
  expect(task.phase.value).toBe('idle');
  late.resolve({ ok: true, jobId: 'late' });
  await starting;
  expect(api.jobCancel).toHaveBeenCalledWith('late');
  expect(api.job).not.toHaveBeenCalled();
  expect(task.phase.value).toBe('idle');
});

it('取消时使已在途的轮询失效', async () => {
  vi.useFakeTimers();
  try {
    const late = deferred<any>();
    vi.mocked(api.fetchPreview).mockResolvedValue({ ok: true, jobId: 'preview' });
    vi.mocked(api.job).mockReturnValueOnce(late.promise);
    const task = useFetchTask({ showToast: vi.fn() });
    await task.start({ title: '测试' });
    await vi.advanceTimersByTimeAsync(1200);
    await task.cancel();
    late.resolve({ job: { status: 'done', result: { ok: true, cands: [{}] } } });
    await vi.advanceTimersByTimeAsync(2400);
    expect(task.cands.value).toEqual([]);
    expect(task.err.value).toBe('已取消');
    expect(api.job).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it('服务端主动取消时显示取消提示', async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(api.fetchPreview).mockResolvedValue({ ok: true, jobId: 'preview' });
    vi.mocked(api.job).mockResolvedValue({ job: { status: 'cancelled', stage: 'cancelled' } });
    const task = useFetchTask({ showToast: vi.fn() });
    await task.start({ title: '测试' });
    await vi.advanceTimersByTimeAsync(2400);
    expect(task.err.value).toBe('已取消');
    expect(api.job).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it.each(['preview', 'transfer'])('获取任务 %s 收到 fail 时停止轮询并显示原因和日志', async (stage) => {
  vi.useFakeTimers();
  try {
    const task = useFetchTask({ showToast: vi.fn() });
    vi.mocked(api.fetchPreview).mockResolvedValue({ ok: true, jobId: 'preview' });
    vi.mocked(api.fetchRun).mockResolvedValue({ ok: true, jobId: 'transfer' });
    if (stage === 'transfer') {
      vi.mocked(api.job).mockResolvedValueOnce({ job: { status: 'done', result: { ok: true, cands: [{}] } } });
    }
    vi.mocked(api.job).mockResolvedValue({
      job: { status: 'fail', error: '模拟失败', logs: ['旧日志', { at: '12:00:00', line: '模拟失败日志' }] },
    });
    await task.start({ title: '测试' });
    if (stage === 'transfer') {
      await vi.advanceTimersByTimeAsync(1200);
      await task.confirm();
    }
    await vi.advanceTimersByTimeAsync(1200);
    expect(task.phase.value).toBe('failed');
    expect(task.err.value).toBe('模拟失败');
    expect(task.logs.value).toEqual(['[12:00:00] 模拟失败日志', '旧日志']);
    const calls = vi.mocked(api.job).mock.calls.length;
    await vi.advanceTimersByTimeAsync(2400);
    expect(api.job).toHaveBeenCalledTimes(calls);
  } finally {
    vi.useRealTimers();
  }
});

describe('前端请求归属', () => {
  it('网盘单季卡的总集数和更新状态使用 API 值，重复卡共用请求', async () => {
    const a = { _src: 'net', kind: '剧集', title: '单季剧', year: 2026, epTotal: 20, tvStatus: 'Ended' };
    const b = { ...a };
    const state = useList();
    vi.mocked(api.tvStatus).mockResolvedValue({ ok: true, info: { episodes: 8, status: 'Returning Series', seasons: 1 } });
    await Promise.all([state.decorateTv([a]), state.decorateTv([b])]);
    expect(a).toMatchObject({ publishedEpisodes: 8, tvStatus: 'Returning Series' });
    expect(b).toMatchObject({ publishedEpisodes: 8, tvStatus: 'Returning Series' });
    expect(api.tvStatus).toHaveBeenCalledOnce();
  });

  it('先发的网盘列表最后返回，不覆盖新的全网结果或来源', async () => {
    const old = deferred<any>();
    const next = deferred<any>();
    vi.mocked(api.list).mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
    vi.mocked(api.tvStatus).mockResolvedValue({ ok: true, info: null });
    const state = useList();
    const oldLoad = state.load();
    state.tab.value = 'all';
    const nextLoad = state.load();
    next.resolve({ items: [{ id: 'all-id' }], total: 12 });
    await nextLoad;
    old.resolve({ items: [{ id: 'net-id' }], total: 45 });
    await oldLoad;
    expect(state.items.value).toEqual([{ id: 'all-id', _src: 'all' }]);
    expect(state.total.value).toBe(12);
  });

  it('旧请求失败时，当前搜索继续显示加载状态', async () => {
    const old = deferred<any>();
    const next = deferred<any>();
    vi.mocked(api.list).mockReturnValueOnce(old.promise);
    vi.mocked(api.search).mockReturnValueOnce(next.promise);
    const state = useList();
    const oldLoad = state.load();
    state.q.value = '新片';
    const nextLoad = state.load();
    old.reject(new Error('旧请求失败'));
    await oldLoad;
    expect(state.loading.value).toBe(true);
    expect(state.err.value).toBe('');
    next.resolve({ net: [{ id: 'found' }], all: [], ms: 2 });
    await nextLoad;
    expect(state.loading.value).toBe(false);
    expect(state.items.value).toEqual([{ id: 'found', _src: 'net' }]);
  });

  it('离开详情后收到的旧短评不覆盖当前片的短评', async () => {
    const a = deferred<any>();
    const b = deferred<any>();
    vi.mocked(api.comments).mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
    const detail = ref({ title: 'A' });
    const state = useComments({ detail, showToast: vi.fn() });
    const aLoad = state.loadComments();
    detail.value = { title: 'B' };
    const bLoad = state.loadComments();
    b.resolve({ items: ['B 的评论'] });
    await bLoad;
    a.resolve({ items: ['A 的评论'] });
    await aLoad;
    expect(state.comments.value).toEqual(['B 的评论']);
  });
});

describe('分组补帧', () => {
  it('保存的关闭值能覆盖整片偏好，切组后延迟写入不影响当前组', async () => {
    const first = { type: 'season', no: 1, interp: 0 };
    const second = { type: 'season', no: 2, interp: 0 };
    let group = first;
    const detail = ref({ dav: 'baidu/video/demo' });
    const dv = useDetailView({
      detail, curGroup: () => group, qualityLabel: ref(null), showToast: vi.fn(), hasGroups: () => true,
    });
    localStorage.setItem(dv.interpKey(detail.value), '1');
    dv.loadInterp();
    expect(dv.interpNow()).toBe(0);
    const save = deferred<any>();
    vi.mocked(api.setInterp).mockReturnValueOnce(save.promise);
    const toggled = dv.toggleInterp();
    group = second;
    dv.loadInterp();
    save.resolve({ ok: true });
    await toggled;
    expect(dv.interpNow()).toBe(0);
    group = first;
    dv.loadInterp();
    expect(dv.interpNow()).toBe(1);
  });

  it('同画质的本地偏好按组保存，另一组仍读取自己的偏好', async () => {
    const variants = [{ label: '1080p', h: 1080 }, { label: '720p', h: 720 }];
    let group = { type: 'season', no: 1, interp: 1, variants };
    const dv = useDetailView({
      detail: ref({ dav: 'baidu/video/demo' }), curGroup: () => group,
      qualityLabel: ref('1080p'), showToast: vi.fn(), hasGroups: () => true,
    });
    dv.loadInterp();
    await dv.toggleInterp();
    dv.loadInterp();
    expect(dv.interpNow()).toBe(0);
    group = { ...group, no: 2 };
    dv.loadInterp();
    expect(dv.interpNow()).toBe(1);
  });

  it.each([false, true])('特别篇各自记住补帧并传给对应播放文件（多画质 %s）', async multiVariant => {
    const variants = multiVariant ? [{ label: '1080p', h: 1080 }, { label: '720p', h: 720 }] : [];
    const first = { type: 'special', no: 0, interp: 0, specialId: '纪录片', variants };
    const second = { ...first, specialId: '电影' };
    let group = first;
    const detail = ref({ dav: 'baidu/video/demo' });
    const qualityLabel = ref('1080p');
    const dv = useDetailView({ detail, curGroup: () => group, qualityLabel, showToast: vi.fn(), hasGroups: () => true });
    const navigation = { href: '' };
    vi.stubGlobal('location', navigation);
    const expectPlay = (file: string, interp: '0' | '1') => {
      dv.playFile(detail.value as any, file, dv.interpNow());
      const params = new URL(navigation.href).searchParams;
      expect(params.get('interp')).toBe(interp);
      expect(params.get('file')).toBe(file);
    };

    dv.loadInterp();
    await dv.toggleInterp();
    expectPlay('纪录片.mkv', '1');
    group = second;
    dv.loadInterp();
    expectPlay('电影.mkv', '0');
    group = first;
    dv.loadInterp();
    expectPlay('纪录片.mkv', '1');
    if (multiVariant) {
      qualityLabel.value = '720p';
      dv.loadInterp();
      expect(dv.interpNow()).toBe(0);
    }
    expect(api.setInterp).not.toHaveBeenCalled();
  });
});
