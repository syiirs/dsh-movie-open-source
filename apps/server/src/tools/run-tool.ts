import { spawn, type ChildProcess } from 'node:child_process';
import { killTree, trackChild } from '../lifecycle.ts';

/**
 * 统一子进程入口（R3）。
 *
 * 为什么不用 spawnSync：同步 spawn 会**阻塞整个服务进程**——换片跑 20–60s 期间
 * `/api/health` 都不响应，watchdog 可能判死、其他请求全排队。而且同步调用无法取消。
 * 这里统一给出：超时、AbortSignal 取消、stderr 收集、行回调、子进程登记（退出时统一杀）。
 */

export interface RunToolOpts {
  cwd?: string;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** stdout/stderr 最多保留多少字节（超出截断，防 32MB 级日志占内存） */
  maxBytes?: number;
  /** 逐行回调（去掉 \r），用于进度日志 */
  onLine?: (line: string, stream: 'out' | 'err') => void;
}

export interface RunToolResult {
  code: number;
  out: string;
  err: string;
  ms: number;
  timedOut: boolean;
  aborted: boolean;
}

/**
 * 跑一个子进程，永远不 reject。
 * @returns code=-1 表示启动失败或被杀；timedOut / aborted 标出原因
 */
export function runTool(file: string, args: string[], opts: RunToolOpts = {}): Promise<RunToolResult> {
  const { cwd, env, timeoutMs = 600_000, signal, maxBytes = 32 * 1024 * 1024, onLine } = opts;
  const t0 = Date.now();
  let timedOut = false;
  let aborted = false;
  let out = '';
  let err = '';
  let tailOut = '';
  let tailErr = '';
  let settled = false;

  return new Promise<RunToolResult>(resolve => {
    let cp: ChildProcess | undefined;
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (tailOut) feed(tailOut, 'out');
      if (tailErr) feed(tailErr, 'err');
      if (cp) killTree(cp, true);
      resolve({ code, out, err, ms: Date.now() - t0, timedOut, aborted });
    };
    const feed = (chunk: string, stream: 'out' | 'err') => {
      if (stream === 'out') {
        if (out.length < maxBytes) out += chunk;
      } else if (err.length < maxBytes) {
        err += chunk;
      }
      if (!onLine) return;
      const prev = stream === 'out' ? tailOut : tailErr;
      const merged = (prev + chunk).replace(/\r/g, '');
      const parts = merged.split('\n');
      const tail = parts.pop() ?? '';
      if (stream === 'out') tailOut = tail;
      else tailErr = tail;
      for (const line of parts) if (line.trim()) onLine(line, stream);
    };
    const onAbort = () => {
      aborted = true;
      if (cp) killTree(cp, true);
      finish(-1);
    };
    let child: ChildProcess;
    try {
      child = spawn(file, args, {
        cwd,
        env: { ...process.env, ...(env || {}) } as NodeJS.ProcessEnv,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e: any) {
      err = `spawn 失败：${String(e?.message || e)}`;
      resolve({ code: -1, out: '', err, ms: Date.now() - t0, timedOut: false, aborted: false });
      return;
    }
    cp = child;
    trackChild(child);
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (c: string) => feed(c, 'out'));
    child.stderr?.on('data', (c: string) => feed(c, 'err'));
    child.on('error', (e: Error) => {
      err += `${err ? '\n' : ''}${String(e?.message || e)}`;
      finish(-1);
    });
    child.on('close', (code: number | null) => finish(code ?? -1));

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child, true);
      finish(-1);
    }, timeoutMs);
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}
