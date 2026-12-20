#!/usr/bin/env python3
"""Build mobile web bundle (www/ or docs/) + compressed dashboard.json.gz + Android/HarmonyOS icons."""

from __future__ import annotations

import argparse
import datetime as dt
import gzip
import json
import os
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from quant_engine import compute_dashboard_payload  # noqa: E402


def generate_icons(icons_dir: Path) -> None:
    """Generate crisp Android/HarmonyOS & PWA launcher icons from mobile/app_icon.png (with programmatic fallback)."""
    icons_dir.mkdir(parents=True, exist_ok=True)
    sizes = [48, 72, 96, 144, 192, 512]
    src_icon = ROOT / "mobile" / "app_icon.png"
    try:
        from PIL import Image, ImageDraw
    except ImportError:
        if src_icon.exists():
            for sz in sizes:
                shutil.copy2(src_icon, icons_dir / f"icon-{sz}.png")
            print(f"      Pillow not installed; copied {src_icon.name} as fallback icons.")
        else:
            print("[WARN] Pillow not installed; skipping PNG icon generation.")
        return
    if src_icon.exists():
        try:
            base = Image.open(src_icon).convert("RGBA")
            resample = getattr(Image, "Resampling", Image).LANCZOS
            for sz in sizes:
                resized = base.resize((sz, sz), resample)
                resized.save(icons_dir / f"icon-{sz}.png", format="PNG", optimize=True)
            print(f"      Generated {len(sizes)} icons from {src_icon.name}")
            return
        except Exception as exc:
            print(f"[WARN] Failed to load {src_icon.name} ({exc}); falling back to vector icon.")

    for sz in sizes:
        img = Image.new("RGBA", (sz, sz), (11, 14, 20, 255))
        draw = ImageDraw.Draw(img)
        margin = int(sz * 0.17)
        draw.rounded_rectangle(
            [margin // 2, margin // 2, sz - margin // 2, sz - margin // 2],
            radius=int(sz * 0.18),
            fill=(19, 23, 34, 255),
            outline=(232, 184, 75, 230),
            width=max(2, sz // 48),
        )
        bars = [
            (0.28, 0.70, 0.52, 0.44, 0.76, (20, 184, 129, 255)),
            (0.43, 0.62, 0.42, 0.34, 0.70, (242, 73, 87, 255)),
            (0.57, 0.54, 0.36, 0.28, 0.62, (242, 73, 87, 255)),
            (0.72, 0.46, 0.26, 0.22, 0.54, (232, 184, 75, 255)),
        ]
        bw = max(3, int(sz * 0.085))
        ww = max(1, sz // 36)
        for cx_r, y1_r, y2_r, hi_r, lo_r, col in bars:
            cx = int(sz * cx_r)
            draw.line([(cx, int(sz * hi_r)), (cx, int(sz * lo_r))], fill=col, width=ww)
            top = int(sz * min(y1_r, y2_r))
            bot = int(sz * max(y1_r, y2_r))
            draw.rounded_rectangle([cx - bw // 2, top, cx + bw // 2, bot], radius=max(1, bw // 4), fill=col)

        img.save(icons_dir / f"icon-{sz}.png")


def build_web(
    out_dir: Path,
    pages_url: str = "",
    repo: str = "",
    branch: str = "gh-pages",
    also_plain_json: bool = False,
) -> None:
    if out_dir.exists():
        shutil.rmtree(out_dir)
    (out_dir / "data").mkdir(parents=True, exist_ok=True)

    print("[1/3] Computing dashboard payload from local CSVs...")
    payload = compute_dashboard_payload(ROOT / "data")
    raw_bytes = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    gz_bytes = gzip.compress(raw_bytes, compresslevel=9)
    (out_dir / "data" / "dashboard.json.gz").write_bytes(gz_bytes)
    if also_plain_json:
        # GitHub Pages / jsDelivr automatically serves plain .json with HTTP gzip for legacy Android 7~9 WebViews
        (out_dir / "data" / "dashboard.json").write_bytes(raw_bytes)
    print(f"      dashboard.json.gz written ({len(gz_bytes) / 1024 / 1024:.2f} MB, raw {len(raw_bytes) / 1024 / 1024:.2f} MB)")

    build_time = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    meta = {
        "buildTime": build_time,
        "assets": list(payload.get("assets", {}).keys()),
        "freshSummary": (payload.get("meta") or {}).get("fresh_summary"),
    }
    (out_dir / "data" / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")

    print("[2/3] Building Quant Terminal Pro v5.5 modular mobile UI (mobile/)...")
    mobile_dir = ROOT / "mobile"
    html = (mobile_dir / "index_mobile.html").read_text(encoding="utf-8")
    cfg_obj = {
        "buildTime": build_time,
        "defaultPagesUrl": pages_url,
        "defaultRepo": repo,
        "defaultBranch": branch,
    }
    inject_cfg = f'\n<script>window.__QT_MOBILE_CONFIG__ = {json.dumps(cfg_obj, ensure_ascii=False)};</script>\n'
    if "</head>" in html:
        html = html.replace("</head>", inject_cfg + "</head>", 1)
    else:
        html = inject_cfg + html

    (out_dir / "index.html").write_text(html, encoding="utf-8")
    for fn in ["manifest.json", "sw.js"]:
        shutil.copy2(mobile_dir / fn, out_dir / fn)
    for sub in ["styles", "js", "fonts"]:
        src_sub = mobile_dir / sub
        if src_sub.exists():
            shutil.copytree(src_sub, out_dir / sub, dirs_exist_ok=True)

    print("[3/3] Generating Android & PWA launcher icons...")
    generate_icons(out_dir / "icons")
    print(f"[OK] Mobile web bundle ready at: {out_dir}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Build mobile web bundle for Android & HarmonyOS")
    parser.add_argument("--out", default=str(ROOT / "www"), help="Output directory (default: www/)")
    parser.add_argument("--pages-url", default=os.environ.get("QT_PAGES_URL", ""), help="GitHub Pages base URL")
    parser.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY", ""), help="GitHub owner/repo")
    parser.add_argument("--branch", default="gh-pages", help="Branch hosting dashboard.json.gz")
    parser.add_argument("--also-plain-json", action="store_true", help="Also emit dashboard.json for legacy WebView cloud fallback")
    args = parser.parse_args()
    build_web(
        Path(args.out),
        pages_url=args.pages_url,
        repo=args.repo,
        branch=args.branch,
        also_plain_json=args.also_plain_json,
    )


if __name__ == "__main__":
    main()
