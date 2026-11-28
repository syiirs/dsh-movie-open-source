"""P1 图片管线：把海报压成 480px WebP 缩略图（卡片用），原图仍给详情页用。

用法：python tools/make_thumbs.py [--width 480] [--quality 80]
输出：data/thumbs/<原文件名去扩展>.webp
"""
import json
import os
import sys
import time

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
COVERS = r"D:\Others\AI-Skills\openlist"
OUT = os.path.join(ROOT, "data", "thumbs")

WIDTH = 480
QUALITY = 80
args = sys.argv[1:]
for i, a in enumerate(args):
    if a == "--width" and i + 1 < len(args):
        WIDTH = int(args[i + 1])
    if a == "--quality" and i + 1 < len(args):
        QUALITY = int(args[i + 1])


def collect():
    paths = set()
    for name in ("net.json", "all.json"):
        p = os.path.join(ROOT, "data", name)
        if not os.path.exists(p):
            continue
        with open(p, "r", encoding="utf-8") as f:
            data = json.load(f)
        rows = data.get("items", []) if isinstance(data, dict) else data
        for it in rows:
            c = it.get("cover") or ""
            if c:
                paths.add(c)
    return sorted(paths)


def src_of(cover: str) -> str:
    c = cover.replace("\\", "/")
    if c.startswith("/"):
        c = c[1:]
    return os.path.join(COVERS, c)


def main():
    os.makedirs(OUT, exist_ok=True)
    covers = collect()
    ok = skip = fail = 0
    saved_in = saved_out = 0
    t0 = time.time()
    for cover in covers:
        src = src_of(cover)
        base = os.path.basename(src)
        stem = os.path.splitext(base)[0]
        dst = os.path.join(OUT, stem + ".webp")
        if not os.path.exists(src):
            fail += 1
            continue
        if os.path.exists(dst) and os.path.getmtime(dst) >= os.path.getmtime(src):
            skip += 1
            saved_in += os.path.getsize(src)
            saved_out += os.path.getsize(dst)
            continue
        try:
            im = Image.open(src).convert("RGB")
            w, h = im.size
            if w > WIDTH:
                im = im.resize((WIDTH, round(h * WIDTH / w)), Image.LANCZOS)
            im.save(dst, "WEBP", quality=QUALITY, method=4)
            ok += 1
            saved_in += os.path.getsize(src)
            saved_out += os.path.getsize(dst)
        except Exception as e:  # noqa: BLE001
            fail += 1
            print("FAIL", base, e)
        if (ok + skip) % 200 == 0:
            print(f"[thumb] {ok + skip}/{len(covers)} new={ok} skip={skip} fail={fail}")
    sec = round(time.time() - t0, 1)
    ratio = (saved_out / saved_in * 100) if saved_in else 0
    print(f"[thumb] DONE covers={len(covers)} new={ok} skip={skip} fail={fail} {sec}s "
          f"size {saved_in / 1048576:.1f}MB -> {saved_out / 1048576:.1f}MB ({ratio:.0f}%)")


if __name__ == "__main__":
    main()
