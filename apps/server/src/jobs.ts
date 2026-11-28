import { randomUUID } from 'node:crypto';
import { event } from './events.ts';
import { beginActivity } from './lifecycle.ts';

/**
 * 长任务作业化（R2）：换片这类 20–60s 的活不再「一个 HTTP 请求挂着等」。
 *
 * 旧行为：`POST /api/refresh` 一直阻塞到出结果（最长 900s），期间既看不到进度也不能取消，
 * 客户端断开只能靠服务端超时兜底。现在：
 *   POST /api/refresh?async=1        → 202 {ok, jobId}
 *   GET  /api/jobs?limit=20          → 最近作业列表
 *   GET  /api/jobs/<id>              → 单个作业（stage / progress / 日志尾 / 结果）
 *   POST /api/jobs/<id>/cancel       → 取消（杀子进程，作业标 cancelled）
 * 同步语义保留：不带 async=1 时仍然等结果直接返回，脚本/旧客户端不受影响。
 */

export type JobStatus = 'running' | 'done' | 'fail' | 'cancelled';

export interface JobLogLine {
  at: string;
  line: string;
}

export interface JobProgress {
  done: number;
  total: number;
}

export interface Job {
  id: string;
  kind: string;
  label: string;
  status: JobStatus;
  stage: string;
  progress: JobProgress | null;
  startedAt: string;
  finishedAt?: string;
  ms?: number;
  result?: unknown;
  error?: string;
  logs: JobLogLine[];
}

export interface JobCtx {
  id: string;
  signal: AbortSignal;
  setStage(stage: string): void;
  setProgress(done: number, total: number): void;
  log(line: string): void;
}

interface Entry {
  job: Job;
  abort: AbortController;
  key?: string;
}

const MAX_JOBS = 40;
const MAX_LOGS = 200;
const entries = new Map<string, Entry>();

function clock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

/** 对外视图：去掉内部字段，日志只给末尾 MAX_LOGS 行（已经是截断过的）。 */
export function jobView(job: Job): Job {
  return { ...job, logs: job.logs.slice(-MAX_LOGS) };
}

/** 同 key 的作业还在跑就复用，避免同一个 dav 被并发换两次。 */
export function findRunning(key: string): Job | null {
  for (const e of entries.values()) {
    if (e.key === key && e.job.status === 'running') return jobView(e.job);
  }
  return null;
}

export function runningCount(): number {
  let n = 0;
  for (const e of entries.values()) if (e.job.status === 'running') n++;
  return n;
}

/**
 * 起一个作业。worker 里的异步活要用 ctx.signal 做取消感知（如传给 runTool）。
 * 重复 key 且仍在跑 → 直接返回已有的作业（result 里 deduped=false 由调用方判断）。
 */
export function startJob(
  kind: string,
  label: string,
  worker: (ctx: JobCtx) => Promise<unknown>,
  opts: { key?: string } = {},
): Job {
  if (opts.key) {
    const running = findRunning(opts.key);
    if (running) return running;
  }

  const id = randomUUID().replace(/-/g, '').slice(0, 12);
  const abort = new AbortController();
  const t0 = Date.now();
  const job: Job = {
    id,
    kind,
    label,
    status: 'running',
    stage: 'start',
    progress: null,
    startedAt: new Date(t0).toISOString(),
    logs: [],
  };
  const entry: Entry = { job, abort, key: opts.key };
  entries.set(id, entry);
  trim();

  const ctx: JobCtx = {
    id,
    signal: abort.signal,
    setStage(stage: string) {
      if (job.status !== 'running') return;
      job.stage = String(stage || '');
      job.logs.push({ at: clock(Date.now()), line: `[stage] ${job.stage}` });
    },
    setProgress(done: number, total: number) {
      job.progress = { done, total };
    },
    log(line: string) {
      job.logs.push({ at: clock(Date.now()), line: String(line).slice(0, 500) });
      if (job.logs.length > MAX_LOGS * 2) job.logs.splice(0, job.logs.length - MAX_LOGS);
    },
  };

  event('job.start', { id, jobKind: kind, label });

  const releaseActivity = beginActivity();
  void (async () => {
    try {
      const result = await worker(ctx);
      if (job.status !== 'cancelled') {
        if (abort.signal.aborted) {
          job.status = 'cancelled';
          job.stage = 'cancelled';
          event('job.cancel', { id, jobKind: kind });
        } else {
          job.status = 'done';
          job.stage = 'done';
          job.result = result;
          event('job.done', { id, jobKind: kind, ms: Date.now() - t0 });
        }
      }
    } catch (e: any) {
      if (job.status !== 'cancelled') {
        if (abort.signal.aborted) {
          job.status = 'cancelled';
          job.stage = 'cancelled';
          event('job.cancel', { id, jobKind: kind });
        } else {
          job.status = 'fail';
          job.error = String(e?.message || e);
          event('job.fail', { id, jobKind: kind, err: job.error });
        }
      }
    } finally {
      job.ms = Date.now() - t0;
      job.finishedAt = new Date().toISOString();
      entry.key = undefined;
      releaseActivity();
    }
  })();

  return jobView(job);
}

export function getJob(id: string): Job | null {
  const e = entries.get(id);
  return e ? jobView(e.job) : null;
}

export function listJobs(limit = 20): Job[] {
  const all = Array.from(entries.values()).map(e => e.job);
  all.sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
  return all.slice(0, Math.max(1, Math.min(limit, MAX_JOBS))).map(jobView);
}

/** 取消一个作业：置状态 + abort（runTool 收到 signal 会杀掉子进程树）。 */
export function cancelJob(id: string): { ok: boolean; job?: Job; error?: string } {
  const e = entries.get(id);
  if (!e) return { ok: false, error: 'no such job' };
  if (e.job.status !== 'running') return { ok: false, job: jobView(e.job), error: `job already ${e.job.status}` };
  // 立刻置成 cancelled：worker 可能还卡在 await 上，不能让状态一直显示 running
  e.job.status = 'cancelled';
  e.job.stage = 'cancelled';
  e.abort.abort();
  event('job.cancelling', { id });
  return { ok: true, job: jobView(e.job) };
}

/** 取消全部在跑作业（服务退出时用）：置 cancelling 并 abort，子进程由 runTool 杀掉。 */
export function cancelAll(): number {
  let n = 0;
  for (const e of entries.values()) {
    if (e.job.status !== 'running') continue;
    e.job.status = 'cancelled';
    e.job.stage = 'cancelled';
    e.abort.abort();
    n++;
  }
  return n;
}

function trim(): void {  if (entries.size <= MAX_JOBS) return;
  const finished = Array.from(entries.entries())
    .filter(([, e]) => e.job.status !== 'running')
    .sort((a, b) => (a[1].job.startedAt < b[1].job.startedAt ? -1 : 1));
  while (entries.size > MAX_JOBS && finished.length) {
    const [id] = finished.shift()!;
    entries.delete(id);
  }
}

/** 仅供测试：清空作业表。 */
export function resetJobsForTest(): void {
  entries.clear();
}
