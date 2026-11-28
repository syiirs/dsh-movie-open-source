import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { startPlay } from '../play/start.ts';

const { start, spawnSync, writeFile, statFile } = vi.hoisted(() => ({
  start: vi.fn(),
  spawnSync: vi.fn(),
  writeFile: vi.fn(),
  statFile: vi.fn(() => { throw new Error('no log'); }),
}));

vi.mock('node:fs', () => ({
  default: {
    statSync: statFile,
    appendFileSync: vi.fn(),
    writeFileSync: writeFile,
    unlinkSync: vi.fn(),
    readFileSync: vi.fn(() => { throw new Error('not found'); }),
    existsSync: (file: string) => file.endsWith('mpv.exe'),
  },
}));
vi.mock('node:child_process', () => ({ spawn: start, spawnSync }));
vi.mock('../play/config.ts', () => ({ cfg: (_key: string, fallback: string) => fallback }));
vi.mock('../../settings.ts', () => ({ getSetting: (key: string, fallback: unknown) => (
  key === 'openlistUrl' ? 'http://127.0.0.1:5301' : fallback
) }));
vi.mock('../../auth.ts', () => ({ getToken: () => 'test-token' }));
vi.mock('../dav.ts', () => ({ checkDav: async () => true }));
vi.mock('../play/resolve.ts', () => ({
  resolvePlay: async () => ({
    ok: true, args: ['https://example.invalid/episode1', 'https://example.invalid/episode2', '--input-ipc-server=\\\\.\\pipe\\mpvsocket'],
    kind: 'series', mode: 'season', urls: ['https://example.invalid/episode1', 'https://example.invalid/episode2'],
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('DSH_MPV_WINDOW_ID', undefined);
  start.mockImplementation(() => {
    const process = Object.assign(new EventEmitter(), { pid: 1234, unref: vi.fn() });
    queueMicrotask(() => process.emit('spawn'));
    return process;
  });
});
afterEach(() => vi.unstubAllEnvs());

describe('桌面内嵌播放启动', () => {
  it('传给 mpv 一个窗口句柄，返回 PID 和独立管道，跳过旧窗口和 watcher', async () => {
    vi.stubEnv('DSH_MPV_WINDOW_ID', '4294967296');
    const result = await startPlay({ dav: 'baidu/video/测试' });
    expect(result).toMatchObject({ ok: true, pid: 1234, ipcPipe: expect.stringMatching(/^dsh-movie-mpv-[a-f0-9-]{36}$/) });
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0]?.[1]).toEqual([
      '--wid=4294967296', `--input-ipc-server=\\\\.\\pipe\\${result.ipcPipe}`,
      'https://example.invalid/episode1', 'https://example.invalid/episode2',
    ]);
    expect(spawnSync).not.toHaveBeenCalled();
    expect(writeFile).toHaveBeenCalledWith(expect.stringMatching(/mpvplay-watch\.txt$/), expect.any(String), 'utf8');
  });

  it('普通点播继续调用原来的启动逻辑', async () => {
    const result = await startPlay({ dav: 'baidu/video/测试' });
    expect(result).toMatchObject({ ok: true, pid: 1234 });
    expect(result).not.toHaveProperty('ipcPipe');
    expect(start.mock.calls[0]?.[1]).toEqual(['https://example.invalid/episode1', 'https://example.invalid/episode2', '--input-ipc-server=\\\\.\\pipe\\mpvsocket']);
    expect(start.mock.calls[1]?.[1]).toContain('-Delay');
    expect(spawnSync).toHaveBeenCalledTimes(1);
  });

  it.each(['', '0', '-1', 'not-a-window', '9223372036854775808'])('宿主句柄无效时不启动 mpv（%j）', async (id) => {
    vi.stubEnv('DSH_MPV_WINDOW_ID', id);
    expect(await startPlay({ dav: 'baidu/video/测试' })).toMatchObject({ ok: false, code: 2 });
    expect(start).not.toHaveBeenCalled();
  });
});
