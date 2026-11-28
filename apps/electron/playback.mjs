import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

function mpvCommand(pipe, commands) {
  return new Promise((resolve, reject) => {
    const connection = net.connect('\\\\.\\pipe\\' + pipe);
    const result = {};
    let buffer = '';
    let remaining = commands.length;
    connection.setTimeout(1500, () => connection.destroy(new Error('mpv 没有响应')));
    connection.once('error', reject);
    connection.once('close', () => {
      if (remaining) reject(new Error('mpv 已退出'));
    });
    connection.once('connect', () => {
      for (const [index, command] of commands.entries()) {
        connection.write(JSON.stringify({ command, request_id: index + 1 }) + '\n');
      }
    });
    connection.setEncoding('utf8').on('data', chunk => {
      buffer += chunk;
      if (buffer.length > 1024 * 1024) return connection.destroy(new Error('mpv 的响应过大'));
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        let entry;
        try { entry = JSON.parse(line); } catch { continue; }
        const index = entry.request_id - 1;
        if (!commands[index] || Object.hasOwn(result, index)) continue;
        result[index] = entry.error === 'success' ? entry.data : null;
        if (--remaining === 0) {
          resolve(result);
          connection.destroy();
          return;
        }
      }
    });
  });
}

export function createPlayback(host) {
  let player;
  let transition = Promise.resolve();
  let stopping = false;

  async function close() {
    const previous = player;
    player = undefined;
    if (!previous) return;
    await mpvCommand(previous.ipcPipe, [['quit']]).catch(() => {});
  }

  function play(link) {
    const url = new URL(link);
    if (url.protocol !== 'mpvplay:' || url.hostname !== 'play' || url.pathname.replaceAll('/', '') || link.length > 4096) {
      throw new Error('播放请求无效');
    }
    const next = transition.then(async () => {
      if (stopping) throw new Error('客户端正在退出');
      await close();
      player = await host.play(link);
      if (stopping) await close();
    });
    transition = next.catch(() => {});
    return next;
  }

  async function read() {
    const active = player;
    if (!active) return { active: false };
    const props = ['media-title', 'pause', 'time-pos', 'duration', 'volume', 'playlist-pos', 'playlist-count'];
    try {
      const state = await mpvCommand(active.ipcPipe, props.map(key => ['get_property', key]));
      return { active: true, title: String(state[0] || ''), paused: !!state[1], position: Number(state[2]) || 0,
        duration: Number(state[3]) || 0, volume: Number(state[4]) || 0, index: Number(state[5]) || 0, count: Number(state[6]) || 0 };
    } catch { return { active: false }; }
  }

  async function control(action, value) {
    if (!player) throw new Error('电脑上还没有打开播放器');
    const simple = {
      toggle: ['cycle', 'pause'], previous: ['playlist-prev'], next: ['playlist-next'],
    };
    const bounded = typeof value === 'number' && Number.isFinite(value);
    let command = Object.hasOwn(simple, action) ? simple[action] : undefined;
    if (action === 'seek' && bounded && value >= 0 && value <= 86400) command = ['seek', value, 'absolute'];
    if (action === 'volume' && bounded && value >= 0 && value <= 100) command = ['set_property', 'volume', value];
    if (!command) throw new Error('遥控指令无效');
    await mpvCommand(player.ipcPipe, [command]);
  }

  async function stop() {
    stopping = true;
    await Promise.race([transition, delay(1500)]);
    await close();
  }

  return { play, read, control, stop };
}
