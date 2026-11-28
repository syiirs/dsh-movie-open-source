import http from 'node:http';

/** 带 HTTP 状态码的业务错误：4xx 不进 error.log，只有 5xx 记堆栈 */
export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = 'HttpError';
  }
}

/** 读 JSON body（B4 写操作统一入口）。 */
export async function readBody(req: http.IncomingMessage, limit = 1 << 20): Promise<any> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'payload too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) { resolve({}); return; }
      try { resolve(JSON.parse(raw)); } catch (e: any) { reject(new HttpError(400, 'bad json: ' + e?.message)); }
    });
    req.on('error', reject);
  });
}
