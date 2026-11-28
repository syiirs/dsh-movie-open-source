/**
 * ffprobe 单文件探测（远程 WebDAV）——`probe-cli.ts` 与 refresh 的画质闸门共用。
 * 只负责「一个相对路径 → 分辨率/码率/编码」这一件事，不做缓存、不写库。
 */
import { spawn } from 'node:child_process';

export const FFPROBE = process.env.FFPROBE || 'D:\\Others\\AI-Skills\\ffmpeg\\bin\\ffprobe.exe';
import { getSetting } from '../settings.ts';
import { davAuthHeader } from './mount.ts';
import { davUrl } from './dav.ts';



export type Probe = {
  w?: number;
  h?: number;
  fps?: number;
  vc?: string;
  ac?: string[];
  dur?: number;
  br?: number;
  hdr?: string;
  at?: string;
  err?: string;
};

/** 逐段编码，避免中文/空格/括号导致 404 */
export function encPath(p: string): string {
  return p.split('/').filter(Boolean).map((s) => encodeURIComponent(s)).join('/');
}

export function fpsOf(v: string | undefined): number | undefined {
  if (!v) return undefined;
  const [a, b] = v.split('/').map(Number);
  if (!b) return a || undefined;
  return Math.round((a / b) * 1000) / 1000;
}

/** 探测一条远程文件；失败返回 `{ err }`，从不抛异常。 */
export function probeOne(p: string, timeoutMs = 45000): Promise<Probe> {
  return new Promise((resolve) => {

    const url = davUrl(p);
    const auth = davAuthHeader();
    const ps = spawn(process.env.FFPROBE || getSetting('ffprobePath', FFPROBE), [
      '-v', 'error', '-print_format', 'json',
      '-show_entries', 'stream=codec_type,codec_name,width,height,r_frame_rate,color_transfer:format=duration,bit_rate',
      '-headers', `Authorization: ${auth}\r\n`,
      url,
    ], { windowsHide: true });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { try { ps.kill(); } catch { /* 超时已尽力 */ } }, timeoutMs);
    ps.stdout.on('data', (d) => { out += d; });
    ps.stderr.on('data', (d) => { err += d; });
    ps.on('close', () => {
      clearTimeout(timer);
      try {
        const j = JSON.parse(out || '{}');
        const vs = (j.streams || []).find((s: any) => s.codec_type === 'video') || {};
        const as = (j.streams || []).filter((s: any) => s.codec_type === 'audio').map((s: any) => s.codec_name).filter(Boolean);
        const ct = String(vs.color_transfer || '');
        const r: Probe = {
          w: vs.width, h: vs.height, fps: fpsOf(vs.r_frame_rate), vc: vs.codec_name, ac: as,
          dur: j.format?.duration ? Math.round(Number(j.format.duration)) : undefined,
          br: j.format?.bit_rate ? Math.round(Number(j.format.bit_rate) / 1000) : undefined,
          hdr: /smpte2084|arib-std-b67/i.test(ct) ? 'HDR' : undefined,
          at: new Date().toISOString().slice(0, 19),
        };
        if (!r.w && !r.h) { resolve({ err: (err || 'no video stream').trim().slice(0, 120) }); return; }
        resolve(r);
      } catch (e: any) {
        resolve({ err: String(e?.message || err || 'parse error').slice(0, 120) });
      }
    });
    ps.on('error', (e) => { clearTimeout(timer); resolve({ err: String(e.message).slice(0, 120) }); });
  });
}

/**
 * 有并发上限的 map：保持结果顺序，任一 fn 抛错则整体 reject。
 * 探测远程文件是 I/O 等待，串行跑 10 集要 30s+，并发 6 只要一个来回。
 */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const n = Math.max(1, Math.floor(limit) || 1);
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}
