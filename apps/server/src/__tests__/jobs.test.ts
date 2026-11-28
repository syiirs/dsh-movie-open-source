import { describe, expect, it, beforeEach, vi } from 'vitest';
import { beginActivity, isIdleFor, resetLifecycleForTest } from '../lifecycle.ts';
import {
  cancelAll,
  cancelJob,
  findRunning,
  getJob,
  jobView,
  listJobs,
  resetJobsForTest,
  runningCount,
  startJob,
} from '../jobs.ts';
import type { JobCtx } from '../jobs.ts';

const tick = (ms = 25) => new Promise(r => setTimeout(r, ms));

describe('jobs 作业注册表（R2）', () => {
  beforeEach(() => resetJobsForTest());

  it('正常完成：stage/result/ms 都落到作业上', async () => {
    const job = startJob('refresh', 'video/demo', async (ctx: JobCtx) => {
      ctx.setStage('search');
      ctx.log('搜到 3 条候选');
      return { ok: true, newDav: 'video/Demo' };
    });
    expect(job.status).toBe('running');
    await tick();
    const done = getJob(job.id)!;
    expect(done.status).toBe('done');
    expect(done.stage).toBe('done');
    expect(done.result).toEqual({ ok: true, newDav: 'video/Demo' });
    expect(typeof done.ms).toBe('number');
    expect(done.logs.some(l => l.line.includes('搜到 3 条候选'))).toBe(true);
    expect(done.logs.some(l => l.line === '[stage] search')).toBe(true);
  });

  it('抛错：status=fail 且带 error', async () => {
    const job = startJob('refresh', 'bad', async () => {
      throw new Error('网盘 502');
    });
    await tick();
    const j = getJob(job.id)!;
    expect(j.status).toBe('fail');
    expect(j.error).toContain('网盘 502');
  });

  it('取消在跑作业：status=cancelled，signal 被 abort', async () => {
    let seen = false;
    const job = startJob('refresh', 'slow', async (ctx: JobCtx) => {
      ctx.setStage('transfer');
      ctx.signal.addEventListener('abort', () => { seen = true; }, { once: true });
      await tick(200);
      return { ok: true };
    });
    const r = cancelJob(job.id);
    expect(r.ok).toBe(true);
    await tick(50);
    const j = getJob(job.id)!;
    expect(j.status).toBe('cancelled');
    expect(seen).toBe(true);
  });

  it('同 key 复用：第二个 startJob 返回同一个 job', async () => {
    const a = startJob('refresh', 'video/x', async () => { await tick(80); return 1; }, { key: 'refresh:video/x' });
    const b = startJob('refresh', 'video/x', async () => 2, { key: 'refresh:video/x' });
    expect(b.id).toBe(a.id);
    expect(findRunning('refresh:video/x')?.id).toBe(a.id);
    await tick(120);
    expect(runningCount()).toBe(0);
    expect(findRunning('refresh:video/x')).toBeNull();
  });

  it('列表按开始时间倒序，单个作业视图不共享引用', async () => {
    const a = startJob('refresh', 'a', async () => 'a');
    await tick(5);
    const b = startJob('refresh', 'b', async () => 'b');
    await tick(20);
    const list = listJobs(10);
    expect(list.map(j => j.id)).toEqual([b.id, a.id]);
    const view = jobView(getJob(a.id)!);
    view.logs.push({ at: 'x', line: '外部改动' });
    expect(getJob(a.id)!.logs.some(l => l.line === '外部改动')).toBe(false);
  });

  it('cancelAll 只动在跑的作业', async () => {
    const done = startJob('refresh', 'done', async () => 1);
    await tick(20);
    const running = startJob('refresh', 'running', async () => { await tick(200); return 2; });
    expect(cancelAll()).toBe(1);
    await tick(30);
    expect(getJob(done.id)!.status).toBe('done');
    expect(getJob(running.id)!.status).toBe('cancelled');
  });

  it('取消未知/已结束作业返回 ok:false', async () => {
    expect(cancelJob('nope').ok).toBe(false);
    const j = startJob('refresh', 'quick', async () => 1);
    await tick(20);
    const r = cancelJob(j.id);
    expect(r.ok).toBe(false);
    expect(r.error).toContain('done');
  });

  it('活动请求和后台作业收尾都结束后才开始空闲计时', async () => {
    vi.useFakeTimers();
    resetLifecycleForTest();
    try {
      const finishRequest = beginActivity();
      await vi.advanceTimersByTimeAsync(1000);
      expect(isIdleFor(100)).toBe(false);
      finishRequest();
      const job = startJob('refresh', 'slow', async () => {
        await tick(1000);
      });
      await vi.advanceTimersByTimeAsync(500);
      expect(isIdleFor(100)).toBe(false);
      cancelJob(job.id);
      await vi.advanceTimersByTimeAsync(499);
      expect(isIdleFor(100)).toBe(false);
      await vi.advanceTimersByTimeAsync(100);
      expect(isIdleFor(100)).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(isIdleFor(100)).toBe(true);
    } finally {
      resetLifecycleForTest();
      vi.useRealTimers();
    }
  });
});
