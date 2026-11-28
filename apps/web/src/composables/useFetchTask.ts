import { computed, ref, type Ref } from 'vue';
import { api } from '../api/client.ts';
import type { Toast } from './useIntro.ts';
import type { Item } from '../lib/media.ts';

/**
 * 「获取资源」任务面板的状态机。
 *
 *   idle → previewing → await_confirm → transferring → done / failed
 *
 * 用户规则：
 *  - 任何阶段都能手动缩小（小条挂在右下角，页面照常用）；
 *  - 只有「结果等你确认」和「任务结束」会自动弹回，普通进度不打扰；
 *  - 同一时间只跑一个任务。
 */

export type FetchPhase = 'idle' | 'previewing' | 'await_confirm' | 'transferring' | 'done' | 'failed';

export interface FetchCand {
  text: string;
  s: number;
  quality: string;
  eps: number;
  group: number;
  href?: string;
}

const STAGE_TEXT: Record<string, string> = {
  search: '搜站点',
  preview: '选源',
  openlist: '检查网盘连接',
  transfer: '转存中',
  'wait-files': '等待网盘目录同步',
  index: '正在更新片库',
  metadata: '正在补齐片名和元数据',
  done: '完成',
  failed: '失败',
  cancelled: '已取消',
  start: '准备中',
};

export function useFetchTask(opts: { showToast: Toast; onAcquired?: (dav: string, source: Item | null) => void }) {
  const { showToast, onAcquired } = opts;

  const phase = ref<FetchPhase>('idle');
  const busy = computed(() => phase.value === 'previewing' || phase.value === 'transferring');
  const minimized = ref(false);
  const stage = ref('');
  const logs = ref<string[]>([]);
  const cands = ref<FetchCand[]>([]);
  const result = ref<any>(null);
  const err = ref('');
  const title = ref('');
  const item = ref<any>(null);
  const jobId = ref('');

  let timer: ReturnType<typeof setInterval> | null = null;
  let generation = 0;
  let requestPending = false;

  const phaseText = computed(() => {
    switch (phase.value) {
      case 'previewing':
        return '正在搜索资源';
      case 'await_confirm':
        return '已找到资源，等你确认';
      case 'transferring':
        return '正在转存';
      case 'done':
        return '获取完成';
      case 'failed':
        return '获取失败';
      default:
        return '';
    }
  });

  const stageText = computed(() => STAGE_TEXT[stage.value] || stage.value || '');

  function stopPoll(): void {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function reset(): void {
    generation++;
    stopPoll();
    phase.value = 'idle';
    minimized.value = false;
    stage.value = '';
    logs.value = [];
    cands.value = [];
    result.value = null;
    err.value = '';
    jobId.value = '';
  }

  function pushLog(m: string): void {
    logs.value = [m, ...logs.value].slice(0, 40);
  }

  function poll(job: string, current: number, onDone: (r: any) => void): void {
    stopPoll();
    let polling = false;
    timer = setInterval(async () => {
      if (polling) return;
      polling = true;
      try {
        const j = await api.job(job);
        if (current !== generation || jobId.value !== job || !j || j.ok === false) return;
        const job_ = j.job || j;
        if (job_.stage) stage.value = String(job_.stage);
        const lines = Array.isArray(job_.logs) ? job_.logs.flatMap((entry: any) => {
          if (typeof entry === 'string') return [entry];
          if (typeof entry?.line !== 'string') return [];
          return [entry.at ? `[${entry.at}] ${entry.line}` : entry.line];
        }) : [];
        if (lines.length) logs.value = lines.slice(-40).reverse();
        if (['done', 'fail', 'failed', 'cancelled'].includes(job_.status)) {
          stopPoll();
          jobId.value = '';
          if (job_.status === 'cancelled') {
            phase.value = 'failed';
            err.value = '已取消';
            minimized.value = false;
          } else {
            onDone(job_);
          }
        }
      } catch {
        /* 轮询失败忽略，下次再试 */
      } finally {
        polling = false;
      }
    }, 1200);
  }

  async function cancelRemote(job: string): Promise<boolean> {
    try {
      await api.jobCancel(job);
      return true;
    } catch (e) {
      showToast('取消后台作业失败：' + String((e as Error)?.message || e));
      return false;
    }
  }

  async function launch(
    submit: () => Promise<{ jobId: string }>,
    current: number,
    onDone: (job: any) => void,
  ): Promise<void> {
    requestPending = true;
    try {
      const { jobId: job } = await submit();
      if (current !== generation) {
        await cancelRemote(job);
        return;
      }
      jobId.value = job;
      poll(job, current, onDone);
    } finally {
      requestPending = false;
    }
  }

  /** 第一步：搜源。it 是全网条目（title/year/kind）。 */
  async function start(it: any): Promise<void> {
    if (busy.value || requestPending) {
      showToast('已有任务在跑，等它结束再试');
      return;
    }
    const t = String(it?.title || '').trim();
    if (!t) {
      showToast('缺少片名');
      return;
    }
    reset();
    const current = generation;
    item.value = it;
    title.value = t;
    phase.value = 'previewing';
    stage.value = 'search';
    minimized.value = false;

    try {
      await launch(() => api.fetchPreview({
        title: t, year: Number(it?.year) || undefined, kind: String(it?.kind || '') || undefined,
      }), current, (job) => {
        const out = job.result || {};
        if (out.ok && Array.isArray(out.cands) && out.cands.length) {
          cands.value = out.cands;
          phase.value = 'await_confirm';
          minimized.value = false; // 需要人决定：自动弹回
        } else {
          phase.value = 'failed';
          err.value = String(out.err || job.error || '没找到可用资源');
        }
        minimized.value = false;
      });
    } catch (e: any) {
      if (current !== generation) return;
      phase.value = 'failed';
      err.value = String(e?.message || e);
      showToast('搜索失败：' + err.value);
    }
  }

  /** 第二步：确认后真转存。 */
  async function confirm(cand?: FetchCand): Promise<void> {
    if (phase.value !== 'await_confirm' || requestPending) return;
    const current = generation;
    phase.value = 'transferring';
    stage.value = 'transfer';
    err.value = '';
    try {
      await launch(() => api.fetchRun({
        title: title.value,
        href: cand?.href || undefined,
      }), current, (job) => {
        const out = job.result || {};
        if (out.ok) {
          phase.value = 'done';
          result.value = out;
          showToast('获取完成：' + (out.dav || ''));
          onAcquired?.(String(out.dav || ''), item.value);
        } else {
          phase.value = 'failed';
          err.value = String(out.err || job.error || '转存失败');
          showToast(out.stage === 'index' ? err.value : '获取失败：' + err.value);
        }
        minimized.value = false; // 任务结束：自动弹回
      });
    } catch (e: any) {
      if (current !== generation) return;
      phase.value = 'failed';
      err.value = String(e?.message || e);
      minimized.value = false;
    }
  }

  async function cancel(): Promise<void> {
    const job = jobId.value;
    if (!job) {
      reset();
      return;
    }
    const current = ++generation;
    stopPoll();
    jobId.value = '';
    requestPending = true;
    try {
      const ok = await cancelRemote(job);
      if (current !== generation) return;
      if (ok) pushLog('已取消');
      phase.value = 'failed';
      err.value = ok ? '已取消' : '后台作业取消失败';
      minimized.value = false;
    } finally {
      requestPending = false;
    }
  }

  function minimize(): void {
    if (phase.value === 'idle') return;
    minimized.value = true;
  }

  function expand(): void {
    minimized.value = false;
  }

  function close(): void {
    if (busy.value) void cancel();
    reset();
  }

  return {
    phase,
    busy,
    minimized,
    stage,
    stageText,
    phaseText,
    logs,
    cands,
    result,
    err,
    title,
    item,
    jobId,
    start,
    confirm,
    cancel,
    minimize,
    expand,
    close,
  };
}
