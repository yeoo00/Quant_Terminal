#!/usr/bin/env python3
"""将最新本地数据与 ui/index.html 打包为独立单文件快照 quant_terminal_offline.html。"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import quant_engine as qe

UI_HTML = ROOT / "ui" / "index.html"
OUT_HTML = ROOT / "quant_terminal_offline.html"
ANCHOR = '<script>\nconst ASSET_ORDER = '


def main() -> None:
    html = UI_HTML.read_text(encoding="utf-8")
    if ANCHOR not in html:
        raise RuntimeError(f"在 {UI_HTML} 中未找到注入锚点: {ANCHOR!r}")

    payload = qe.compute_dashboard_payload(ROOT / "data")
    fresh = payload["meta"]["fresh_summary"]
    if not fresh.get("ok"):
        print(f"[WARN] 新鲜度存在非 fresh 提示: {fresh}")

    # 紧凑无 NaN 序列化，并安全转义 </ 防止提前闭合 <script>
    payload_json = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False).replace("</", "<\\/")
    inject = f"<script>window.__EMBEDDED_DASHBOARD__={payload_json};</script>\n"
    offline_html = html.replace(ANCHOR, inject + ANCHOR, 1)

    tmp_out = OUT_HTML.with_suffix(".html.tmp")
    tmp_out.write_text(offline_html, encoding="utf-8")
    tmp_out.replace(OUT_HTML)

    size_mb = OUT_HTML.stat().st_size / (1024 * 1024)
    meta = payload["meta"]
    port_note = payload["assets"]["PORTFOLIO"]["latest"]["fuse_note"]
    print(f"[OK] 已生成 {OUT_HTML} ({size_mb:.2f} MB)")
    print(f"     数据截止: 国内 {meta['domestic_last']} | 海外 {meta['overseas_last']} | 新鲜度: ok={fresh['ok']} (warn={fresh['warn']}, stale={fresh['stale']})")
    print(f"     组合默认快照: {port_note}")


if __name__ == "__main__":
    main()
