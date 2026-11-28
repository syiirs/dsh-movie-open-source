/**
 * B2：转存 CLI —— 搜片（ego）→ 打分选源 → Node 直接打百度 share/transfer。
 *
 * 用法：
 *   TRANSFER_REQ='{"title":"奥本海默","target":"/video"}' node --experimental-strip-types apps/server/src/tools/transfer-cli.ts
 *   ... '{"url":"https://pan.baidu.com/s/1xxx?pwd=abcd","target":"/video"}'   # 跳过搜索，直接转存
 *   ... '{"title":"…","probe":true}'      # 只列候选，不转存（refresh-preview）
 *   ... '{"title":"…","dryRun":true}'     # 只搜 + 选源，不转存
 *
 * 输出单行 JSON，字段与旧 ego refresh-tool 的 out.json 兼容（refresh-film.ps1 直接消费）：
 *   成功 { ok, names, link:{href,text}, detail, errno:0, ms }
 *   探测 { ok, probe:true, detail, old, cand, top }
 *   试跑 { ok, dryRun:true, detail, link, top }
 *   失败 { ok:false, stage, err, tried?, detail? }
 */

import { writeFileSync } from 'node:fs';
import { loadCookieJar, saveCookieJar, COOKIE_FILE } from './transfer/cookie.ts';
import { parseShareLink, transferShare, TRANSFER_ERR, type ShareLink } from './transfer/share.ts';
import { siteSearch, type SiteCandidate } from './transfer/site.ts';
import { invalidate, markUsed } from './transfer/cand-cache.ts';
import { qualityOf, rankLinks, type Scored } from './transfer/score.ts';

interface Req {
  title?: string;
  oldName?: string;
  oldTitle?: string;
  oldEps?: number;
  /** 本地条目有几组（part/season）；>1 时启用「多部选源」规则 */
  oldParts?: number;
  url?: string;
  pwd?: string;
  target?: string;
  probe?: boolean;
  dryRun?: boolean;
  /** 忽略候选缓存（`data/cand.json`）强制重搜 */
  forceSearch?: boolean;
}

function readReq(): Req {
  const raw = process.env.TRANSFER_REQ || process.argv[2] || '{}';
  return JSON.parse(raw) as Req;
}

function emit(o: Record<string, unknown>): void {
  const line = JSON.stringify(o);
  console.log(line);
  // PS 5.1 捕获 stdout 默认按 GBK 解码，中文会乱；调用方给 TRANSFER_OUT 时另写一份 UTF-8 文件
  const out = process.env.TRANSFER_OUT;
  if (out) {
    try {
      writeFileSync(out, line, 'utf8');
    } catch {}
  }
}

async function main(): Promise<void> {
  const t0 = Date.now();
  const req = readReq();
  const title = String(req.title || '').trim();
  const oldName = String(req.oldName || '');
  const target = String(req.target || '/video');

  // 1) 候选来源：直给链接，或去站点搜
  let detail: { h: string; t: string } | undefined;
  const direct = String(req.url || '').trim();
  const directLink = parseShareLink(direct);
  if (direct && !directLink) {
    emit({ ok: false, stage: 'args', err: '指定候选不是可识别的百度网盘分享链接' });
    process.exitCode = 1;
    return;
  }
  let links: SiteCandidate[] = [];
  let fromCache = false;
  let staleCache = false;
  if (directLink) {
    if (!directLink.pwd && req.pwd) directLink.pwd = String(req.pwd);
    links = [{ href: direct, text: '手动指定链接' }];
  } else {
    const sr = await siteSearch(title, undefined, { force: req.forceSearch === true });
    if (!sr.ok) {
      emit({ ok: false, stage: 'search', err: sr.err || '搜索失败', ms: Date.now() - t0 });
      process.exitCode = 1;
      return;
    }
    fromCache = sr.fromCache === true;
    staleCache = sr.stale === true;
    detail = sr.detail;
    links = sr.links.filter((candidate) => parseShareLink(candidate.href));
    if (!links.length) {
      emit({ ok: false, stage: 'search', err: '没有可识别的百度网盘分享候选', ms: Date.now() - t0 });
      process.exitCode = 1;
      return;
    }
  }

  const oldEps = Number(req.oldEps || 0);
  const reqParts = Number(req.oldParts || 1);
  const oldParts = reqParts > 0 ? Math.floor(reqParts) : 1;
  // 片名核优先用站点标题（req.title），没有才退回旧目录名；排序已按「是否点名命中」分组
  const scored: Scored[] = rankLinks(links, oldName, oldEps, title, oldParts);
  const top = scored.slice(0, 6).map((x) => ({ s: x.s, t: x.text.slice(0, 80) }));

  if (req.probe) {
    const best = scored[0];
    emit({
      ok: true,
      probe: true,
      detail,
      old: { dir: req.oldTitle || oldName, quality: qualityOf(oldName), eps: Number(req.oldEps || 0), lapParts: oldParts },
      cand: {
        link: best.href,
        text: best.text.slice(0, 120),
        quality: best.d.quality,
        eps: best.d.eps,
        hit: best.d.hit,
        core: best.d.core,
        lapParts: best.d.lapParts,
      },
      top,
      // 每条候选的判定明细：hit / core / 分组 / 各项加分 / epsFrom / 本地组数，便于人工核对与回归
      cands: scored.map((x) => ({
        s: x.s,
        group: x.d.group,
        hit: x.d.hit,
        core: x.d.core,
        eps: x.d.eps,
        lapParts: x.d.lapParts,
        quality: x.d.quality,
        parts: x.d.parts,
        t: x.text.slice(0, 120),
      })),
      cache: { fromCache, stale: staleCache },
      ms: Date.now() - t0,
    });
    return;
  }
  if (req.dryRun) {
    emit({
      ok: true,
      dryRun: true,
      detail,
      link: { href: scored[0].href, text: scored[0].text.slice(0, 160), s: scored[0].s },
      top,
      cache: { fromCache, stale: staleCache },
      ms: Date.now() - t0,
    });
    return;
  }

  // 2) 逐候选转存（失效链接跳过）
  const jar = loadCookieJar();
  const tried: string[] = [];
  // C2：网络抖动 / errno 12 退避 3 秒重试一次（errno 4 是百度二次转存限制，重试无意义）
  const RETRY_ERRNO = new Set([12]);
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  for (const cand of scored.slice(0, 8)) {
    const link: ShareLink | null = parseShareLink(cand.href);
    if (!link) {
      tried.push(cand.text.slice(0, 30) + ' -> 无法识别链接');
      continue;
    }
    if (!link.pwd && req.pwd) link.pwd = String(req.pwd);
    let r: Awaited<ReturnType<typeof transferShare>> | null = null;
    let thrown = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        r = await transferShare(jar, link, { target });
      } catch (e) {
        thrown = String((e as Error)?.message || e).slice(0, 60);
        if (attempt === 0) {
          await sleep(3000);
          continue;
        }
        break;
      }
      if (r.ok || attempt === 1 || !RETRY_ERRNO.has(Number(r.errno))) break;
      await sleep(3000);
    }
    if (!r) {
      tried.push(cand.text.slice(0, 30) + ' -> ' + (thrown || 'transfer 异常'));
      continue;
    }
    if (r.ok) {
      try {
        saveCookieJar(jar, COOKIE_FILE);
      } catch {}
      if (!directLink) markUsed(title, cand.href, cand.text);
      emit({
        ok: true,
        names: r.names,
        link: { href: cand.href, text: cand.text.slice(0, 200), s: cand.s },
        detail,
        errno: 0,
        shareid: r.shareid,
        path: r.path,
        cache: { fromCache, stale: staleCache },
        ms: Date.now() - t0,
      });
      return;
    }
    tried.push(cand.text.slice(0, 30) + ' -> errno ' + r.errno + (TRANSFER_ERR[r.errno] ? `（${TRANSFER_ERR[r.errno]}）` : ''));
  }

  // 缓存里的候选全挂了：作废，下一次自动重新搜索（避免一直拿死链换片）
  let hint = '';
  if (fromCache) {
    invalidate(title);
    hint = '；候选来自缓存且全部失败，缓存已作废，重试会重新搜索';
  }
  emit({
    ok: false,
    stage: 'transfer',
    err: '候选全部失败：' + (tried.join(' | ') || '无可用链接') + hint,
    tried,
    detail,
    cache: { fromCache, stale: staleCache, invalidated: fromCache },
    ms: Date.now() - t0,
  });
  process.exitCode = 1;
}

main().catch((e) => {
  emit({ ok: false, stage: 'exception', err: String((e as Error)?.message || e) });
  process.exitCode = 1;
});
