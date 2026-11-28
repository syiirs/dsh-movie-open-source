import { execFile } from 'node:child_process';
import { Agent, get, type AgentOptions } from 'node:https';
import { getSetting } from './settings.ts';

type ProxyEnv = { HTTPS_PROXY: string; NO_PROXY?: string };

let windowsProxy: { expires: number; value: Promise<ProxyEnv | null> } | undefined;
let proxyAgent: { key: string; agent: Agent } | undefined;

/** WinINET 的静态代理支持单一地址和按协议分配的地址。 */
export function parseWindowsProxy(settings: string): ProxyEnv | null {
  const enabled = /^\s*ProxyEnable[ \t]+REG_DWORD[ \t]+0x1\s*$/im.test(settings);
  const server = /^\s*ProxyServer[ \t]+REG_SZ[ \t]+([^\r\n]+)/im.exec(settings)?.[1].trim();
  if (!enabled || !server) return null;
  const address = server.includes('=')
    ? server.split(';').map((entry) => entry.trim()).find((entry) => /^https=/i.test(entry))?.slice(6)
    : server;
  if (!address) return null;
  const proxy = address.includes('://') ? address : 'http://' + address;
  try {
    const url = new URL(proxy);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  } catch {
    return null;
  }
  const bypass = /^\s*ProxyOverride[ \t]+REG_SZ[ \t]+([^\r\n]+)/im.exec(settings)?.[1];
  return { HTTPS_PROXY: proxy, NO_PROXY: bypass?.split(';').map((key) => key.trim()).filter((key) => key && key !== '<local>').join(',') };
}

export async function httpsProxySettings(override = ''): Promise<ProxyEnv | null> {
  const explicit = override || process.env.https_proxy || process.env.HTTPS_PROXY;
  if (explicit) return { HTTPS_PROXY: explicit, NO_PROXY: process.env.no_proxy || process.env.NO_PROXY };
  if (process.platform !== 'win32') return null;
  if (!windowsProxy || Date.now() >= windowsProxy.expires) {
    const value = new Promise<ProxyEnv | null>((resolve) => {
      execFile('reg.exe', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
        { windowsHide: true, timeout: 1500, encoding: 'utf8' },
        (err, output) => resolve(err ? null : parseWindowsProxy(output)));
    });
    windowsProxy = { value, expires: Date.now() + 60_000 };
  }
  return windowsProxy.value;
}

export async function requestTmdb(url: string, signal: AbortSignal): Promise<{ ok: boolean; json(): Promise<any> }> {
  const proxyEnv = await httpsProxySettings(getSetting('tmdbProxy', ''));
  if (!proxyEnv) return fetch(url, { signal });
  const key = JSON.stringify(proxyEnv);
  if (proxyAgent?.key !== key) {
    proxyAgent?.agent.destroy();
    const options: AgentOptions & { proxyEnv: ProxyEnv } = { keepAlive: true, proxyEnv };
    proxyAgent = { key, agent: new Agent(options) };
  }
  const agent = proxyAgent.agent;
  return new Promise((resolve, reject) => {
    get(url, { agent, signal }, (res) => {
      const status = res.statusCode || 0;
      if (status < 200 || status >= 300) {
        res.on('error', () => {});
        res.resume();
        resolve({ ok: false, json: async () => null });
        return;
      }
      resolve({
        ok: true,
        async json() {
          const chunks: Buffer[] = [];
          for await (const chunk of res) chunks.push(chunk);
          return JSON.parse(Buffer.concat(chunks).toString('utf8'));
        },
      });
    }).on('error', reject);
  });
}
