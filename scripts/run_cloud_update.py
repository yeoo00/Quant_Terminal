#!/usr/bin/env python3
"""Run domestic + overseas incremental data updates inside GitHub Actions."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from data_updater import update_domestic, update_overseas  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description="Cloud market data updater")
    parser.add_argument("--mode", choices=["all", "domestic", "overseas"], default="all")
    args = parser.parse_args()

    data_dir = ROOT / "data"
    any_ok = False

    if args.mode in ("all", "domestic"):
        print("=== Updating Domestic (A-Share + Sectors) ===")
        res_cn = update_domestic(data_dir / "a_share_domestic_data.csv")
        print(res_cn.get("message", ""))
        for line in res_cn.get("logs", []):
            print("  ", line)
        if res_cn.get("ok"):
            any_ok = True

    if args.mode in ("all", "overseas"):
        print("=== Updating Overseas (Yahoo Finance + FRED) ===")
        res_us = update_overseas(data_dir / "overseas_market_data.csv", proxy="")
        print(res_us.get("message", ""))
        for line in res_us.get("logs", []):
            print("  ", line)
        if res_us.get("ok"):
            any_ok = True

    if not any_ok:
        print("[WARN] Both channels failed; keeping existing CSV files intact.")
        sys.exit(0)


if __name__ == "__main__":
    main()
