/** 搜索站点候选，读写由调用方传进来的单次运行目录。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE = 'https://www.xn--wcv59z.com/';

function overlap(a, b) {
  a = a.replace(/\s/g, '');
  b = b.replace(/\s/g, '');
  let best = 0;
  for (let i = 0; i < a.length; i++) {
    for (let len = best + 1; i + len <= a.length; len++) {
      if (b.includes(a.slice(i, i + len))) best = len;
      else break;
    }
  }
  return best;
}

export async function runSiteSearch(workUrl) {
  const work = fileURLToPath(workUrl);
  const cfg = JSON.parse(fs.readFileSync(path.join(work, 'in.json'), 'utf8'));
  const title = String(cfg.title || '').trim();
  const write = (value) => fs.writeFileSync(path.join(work, 'out.json'), JSON.stringify({ title, ...value }), 'utf8');
  if (!title) {
    write({ ok: false, links: [], err: 'title 为空' });
    return;
  }

  const task = await taskSpace(cfg.space);
  try {
    const page = (await task.pages())[0] || (await task.newPage());
    await page.goto(SITE, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForSelector('input[name=q]', { state: 'visible', timeout: 22000 });
    const hasPopup = await page.evaluate(() => {
      const close = document.querySelector('.popup-close');
      return !!close?.getClientRects().length;
    });
    if (hasPopup) await page.click('.popup-close');
    await page.fill('input[name=q]', title);
    const before = await page.url();
    await page.press('input[name=q]', 'Enter');
    await page.waitForFunction((from) => location.href !== from && document.readyState !== 'loading', before, { timeout: 12000 });

    const results = await page.evaluate(() =>
      [...document.querySelectorAll("a[href*='/mv/'],a[href*='/tv/']")]
        .map((a) => ({ h: a.href, t: (a.textContent || '').trim() }))
        .filter((a) => a.t.length >= 2),
    );
    const uniq = [...new Map(results.map((r) => [r.h + '|' + r.t, r])).values()];
    if (!uniq.length) {
      write({ ok: false, links: [], err: '站点没有搜索结果' });
      return;
    }
    uniq.sort((a, b) => overlap(title, b.t) - overlap(title, a.t));
    const detail = uniq[0];
    await page.goto(detail.h, { waitUntil: 'domcontentloaded', timeout: 90000 });
    // 候选列表可能在页面加载后才渲染。等待后仍为空时返回明确错误。
    await page.waitForFunction(() => !!document.querySelector("a[href*='pan.baidu.com']"), undefined, { timeout: 10000 })
      .catch(() => {});
    const links = await page.evaluate(() =>
      [...document.querySelectorAll("a[href*='pan.baidu.com']")].map((a) => ({
        href: a.href,
        text: (a.textContent || '').trim().slice(0, 200),
      })),
    );
    write({ ok: links.length > 0, detail, links, err: links.length ? undefined : '详情页没有百度网盘链接' });
  } catch (err) {
    write({ ok: false, links: [], err: String(err?.message || err) });
  } finally {
    await task.finish({ keep: [] });
  }
}
