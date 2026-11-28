// 纯 HTTP 冒烟（零依赖）：替代原先依赖 playwright-core 的浏览器 e2e。
// 用法：node e2e/smoke.mjs        （要求 5288 已启动）
// 环境变量：BASE_URL 默认 http://127.0.0.1:5288
const BASE = process.env.BASE_URL || "http://127.0.0.1:5288";
let fail = 0;
const ok = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`);
  if (!cond) fail++;
};

async function j(path) {
  const r = await fetch(BASE + path);
  const t = await r.text();
  let body = null;
  try { body = JSON.parse(t); } catch { /* keep null */ }
  return { status: r.status, type: r.headers.get("content-type") || "", text: t, body };
}

const health = await j("/api/health");
ok("health 200", health.status === 200);
ok("health ok", health.body?.ok === true, `titles=${health.body?.counts?.titles}`);
ok("titles>0", (health.body?.counts?.titles ?? 0) > 0);
ok("allItems>0", (health.body?.counts?.allItems ?? 0) > 0);

const html = await j("/");
ok("index 200", html.status === 200);
ok("index is html", /text\/html/.test(html.type));
ok("index has app root", /id="app"/.test(html.text));
ok("index single-file", html.text.length > 20000, `${(html.text.length / 1024).toFixed(0)} KB`);

const list = await j("/api/list?tab=net&size=8");
ok("list net 200", list.status === 200);
ok("list net items", (list.body?.items?.length ?? 0) > 0);
ok("list net total", (list.body?.total ?? 0) > 0, `total=${list.body?.total}`);

const one = list.body?.items?.[0];
if (one?.dav) {
  const det = await j("/api/detail/" + encodeURIComponent(one.dav));
  ok("detail 200", det.status === 200);
  ok("detail dav match", det.body?.item?.dav === one.dav);
  ok("detail has groups", Array.isArray(det.body?.item?.groups));
}

const search = await j("/api/search?q=" + encodeURIComponent("肖申克"));
ok("search 200", search.status === 200);
const hits = (search.body?.net?.length ?? 0) + (search.body?.all?.length ?? 0);
ok("search hit", hits > 0, `net=${search.body?.net?.length} all=${search.body?.all?.length} ${search.body?.ms}ms`);

const all = await j("/api/list?tab=all&size=5");
ok("list all 200", all.status === 200);
ok("list all items", (all.body?.items?.length ?? 0) > 0);

const comments = await j("/api/comments?title=" + encodeURIComponent("肖申克的救赎"));
ok("comments 200", comments.status === 200);
ok("comments shape", Array.isArray(comments.body?.items));

// 缩略图/封面：有就验一个（没有则跳过，不算失败）
const thumb = all.body?.items?.find((x) => x.thumb)?.thumb || one?.thumb;
if (thumb) {
  const r = await fetch(BASE + thumb);
  ok("thumb reachable", r.status === 200 || r.status === 304, String(r.status));
}

console.log(fail === 0 ? "\nALL PASS" : `\n${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
