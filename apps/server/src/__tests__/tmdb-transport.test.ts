import { describe, expect, it } from 'vitest';
import { parseWindowsProxy } from '../tmdb-transport.ts';

describe('Windows TMDB 代理配置', () => {
  it('支持单一地址及代理例外', () => {
    const raw = '    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    127.0.0.1:7897\r\n    ProxyOverride    REG_SZ    <local>;*.internal\r\n';
    expect(parseWindowsProxy(raw)).toEqual({ HTTPS_PROXY: 'http://127.0.0.1:7897', NO_PROXY: '*.internal' });
  });

  it('按协议读取 HTTPS 代理，关闭系统代理时忽略配置', () => {
    const raw = 'ProxyEnable REG_DWORD 0x1\nProxyServer REG_SZ http=proxy:81;https=https://secure:82';
    expect(parseWindowsProxy(raw)?.HTTPS_PROXY).toBe('https://secure:82');
    expect(parseWindowsProxy(raw.replace('0x1', '0x0'))).toBeNull();
  });
});
