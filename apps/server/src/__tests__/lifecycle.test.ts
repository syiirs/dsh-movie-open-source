import { describe, expect, it, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import { childCount, killChildren, resetLifecycleForTest, trackChild } from '../lifecycle.ts';
import { runTool } from '../tools/run-tool.ts';

/**
 * 子进程治理（R3）：
 * - 登记的子进程在服务退出时能被杀干净（不留孤儿 ego/ffprobe）；
 * - runTool 的超时 / 取消会真的杀掉子进程树；
 * - runTool 永远 resolve，不 reject（调用方不用套 try）。
 */

const NODE = process.execPath;

function longChild(): ReturnType<typeof spawn> {
  return spawn(NODE, ['-e', 'setTimeout(()=>{},60000)'], { windowsHide: true, stdio: 'ignore' });
}

const waitExit = (cp: ReturnType<typeof spawn>, ms = 8000) =>
  new Promise<number | null>(resolve => {
    if (cp.exitCode !== null) { resolve(cp.exitCode); return; }
    const t = setTimeout(() => resolve(null), ms);
    cp.once('exit', code => { clearTimeout(t); resolve(code); });
  });

/** 等登记表清空（taskkill 是异步的，退出事件稍晚到） */
async function waitNoChildren(ms = 4000): Promise<number> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (childCount() === 0) return 0;
    await new Promise(r => setTimeout(r, 25));
  }
  return childCount();
}

afterEach(() => resetLifecycleForTest());

describe('lifecycle 子进程治理', () => {
  it('trackChild 后 killChildren 真的杀掉子进程', async () => {
    const cp = longChild();
    trackChild(cp);
    expect(childCount()).toBe(1);
    expect(killChildren(true)).toBe(1);
    const code = await waitExit(cp, 5000);
    expect(code).not.toBe(null);
  });

  it('runTool 超时会杀掉子进程并标 timedOut', async () => {
    const r = await runTool(NODE, ['-e', 'setTimeout(()=>{},30000)'], { timeoutMs: 400 });
    expect(r.timedOut).toBe(true);
    expect(r.code).toBe(-1);
    expect(await waitNoChildren()).toBe(0);
  });

  it('runTool 收到 abort 时提前结束并标 aborted', async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 200);
    const t0 = Date.now();
    const r = await runTool(NODE, ['-e', 'setTimeout(()=>{},30000)'], { signal: ac.signal, timeoutMs: 20000 });
    expect(r.aborted).toBe(true);
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(await waitNoChildren()).toBe(0);
  });

  it('runTool 收集输出、逐行回调、正常返回 code', async () => {
    const lines: string[] = [];
    const r = await runTool(NODE, ['-e', "console.log('第一行'); console.log('第二行')"], {
      onLine: line => lines.push(line),
    });
    expect(r.code).toBe(0);
    expect(r.out).toContain('第一行');
    expect(lines).toEqual(['第一行', '第二行']);
  });

  it('runTool 启动不存在可执行文件时 resolve 而不是抛', async () => {
    const r = await runTool('definitely-not-a-real-binary-xyz', []);
    expect(r.code).toBe(-1);
    expect(r.err.length).toBeGreaterThan(0);
  });
});
