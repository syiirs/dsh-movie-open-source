import { spawn, type ChildProcess } from 'node:child_process';

/**
 * 进程生命周期（R3）：崩溃/退出时的收尾与子进程治理。
 *
 * 要解决的问题：
 * - 长任务（换片）中途被强杀 → 子进程（ego / ffprobe / node CLI）变孤儿，占着浏览器和 DAV 连接；
 * - watchdog 拉起新实例时旧实例还在 → 双实例同时写库；
 * - Ctrl+C 直接掐断，`.write-pending.json` 留着，下次启动白跑一次重建。
 *
 * 用法：`trackChild(cp)` 登记子进程；`onShutdown(fn)` 注册收尾钩子；
 * `shutdown(reason)` 按「停止接新请求 → 等在跑作业 → 杀子进程 → 关资源」顺序收尾。
 */

const children = new Set<ChildProcess>();
const activity = new Set<symbol>();
let lastActivityEnd = Date.now();
const hooks: Array<{ name: string; fn: () => Promise<void> | void }> = [];
let closing = false;
let finished = false;

export function isClosing(): boolean {
  return closing;
}

export function trackChild(cp: ChildProcess): void {
  children.add(cp);
  cp.once('exit', () => children.delete(cp));
}

export function untrackChild(cp: ChildProcess): void {
  children.delete(cp);
}

export function childCount(): number {
  return children.size;
}

/** 请求和后台作业结束后才开始计算空闲时间。 */
export function beginActivity(): () => void {
  const id = Symbol();
  activity.add(id);
  return () => {
    if (activity.delete(id)) lastActivityEnd = Date.now();
  };
}

export function isIdleFor(ms: number): boolean {
  return activity.size === 0 && Date.now() - lastActivityEnd >= ms;
}

/** 注册收尾钩子；按注册顺序执行，单个钩子失败不影响其他钩子。 */
export function onShutdown(name: string, fn: () => Promise<void> | void): void {
  hooks.push({ name, fn });
}

/** 杀掉子进程树（Windows 用 taskkill /T，否则 SIGTERM/SIGKILL）。 */
export function killTree(cp: ChildProcess, force = false): void {
  try {
    if (process.platform === 'win32' && cp.pid) {
      spawn('taskkill', ['/pid', String(cp.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
      return;
    }
    cp.kill(force ? 'SIGKILL' : 'SIGTERM');
  } catch {
    /* 进程可能已经没了 */
  }
}

/**
 * 杀光登记的子进程。先 SIGTERM，force=true 时直接 SIGKILL。
 * @returns 被杀的子进程数
 */
export function killChildren(force = false): number {
  let n = 0;
  for (const cp of Array.from(children)) {
    if (cp.exitCode !== null || cp.killed) continue;
    killTree(cp, force);
    n++;
  }
  return n;
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} 超时 ${ms}ms`)), ms);
    p.then(
      v => { clearTimeout(t); resolve(v); },
      e => { clearTimeout(t); reject(e); },
    );
  });
}

/**
 * 优雅退出。重复调用安全（第二次直接返回）。
 * @param reason 记日志的原因（signal 名 / uncaughtException …）
 * @param code 退出码
 * @param timeoutMs 每个钩子的最长等待
 */
export async function shutdown(reason: string, code = 0, timeoutMs = 8000): Promise<void> {
  if (finished) return;
  finished = true;
  closing = true;
  console.log(`[lifecycle] 开始收尾：${reason}（子进程 ${children.size} 个）`);

  for (const h of hooks) {
    try {
      await withTimeout(Promise.resolve(h.fn()), timeoutMs, `shutdown hook ${h.name}`);
    } catch (e: any) {
      console.error(`[lifecycle] 钩子 ${h.name} 失败：${String(e?.message || e)}`);
    }
  }

  const first = killChildren(false);
  if (first) {
    await new Promise(r => setTimeout(r, 1200));
    const left = killChildren(true);
    console.log(`[lifecycle] 子进程：SIGTERM ${first} 个，强杀 ${left} 个`);
  }
  console.log(`[lifecycle] 收尾完成：${reason}`);
  process.exit(code);
}

/**
 * 装上进程级失败钩子。
 * - uncaughtException / unhandledRejection 都记日志；崩溃前尝试优雅收尾（避免孤儿进程与双实例）；
 * - SIGINT / SIGTERM / SIGHUP 走 shutdown。
 */
export function installProcessGuards(opts: { onCrash?: (kind: string, err: unknown) => void } = {}): void {
  const report = (kind: string, err: unknown) => {
    const msg = err instanceof Error ? `${err.stack || err.message}` : String(err);
    console.error(`[lifecycle] ${kind}: ${msg}`);
    try {
      opts.onCrash?.(kind, err);
    } catch {
      /* 记录失败不再抛 */
    }
  };

  process.on('uncaughtException', err => {
    report('uncaughtException', err);
    void shutdown('uncaughtException', 1);
  });

  process.on('unhandledRejection', reason => {
    // 单次未处理拒绝不该拖垮常驻服务：记日志 + 留事件，继续跑
    report('unhandledRejection', reason);
    if (closing) return;
  });

  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(sig, () => {
      void shutdown(sig, 0);
    });
  }
}

/** 仅供测试：清空登记表与钩子。 */
export function resetLifecycleForTest(): void {
  children.clear();
  activity.clear();
  lastActivityEnd = Date.now();
  hooks.length = 0;
  closing = false;
  finished = false;
}
