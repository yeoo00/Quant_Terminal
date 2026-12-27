#!/usr/bin/env python3
"""一次性修复 quant_terminal_v5.4 的 P0/P1/P2 海外数据缺陷并验证回测引擎。"""
import argparse
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import pandas as pd

import data_updater as du
import quant_engine as qe

OVS_CSV = ROOT / "data" / "overseas_market_data.csv"
DOM_CSV = ROOT / "data" / "a_share_domestic_data.csv"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--proxy", default="", help="可选代理，如 127.0.0.1:7890")
    ap.add_argument("--audit-only", action="store_true", help="跳过联网更新，仅执行本地断言与引擎复核")
    args = ap.parse_args()

    if not args.audit_only:
        # 1. 自动备份原表
        bak = OVS_CSV.with_suffix(".csv.bak_pre_fix")
        if OVS_CSV.exists() and not bak.exists():
            shutil.copy2(OVS_CSV, bak)
            print(f"[BACKUP] 已备份原表至 {bak}")

        # 2. 先清理 USDCNH 周末行（NDX / US_M2 交由 force_full_cols 在拉取成功后原子覆写，避免断网丢数据）
        df_old = pd.read_csv(OVS_CSV, index_col=0, parse_dates=True).sort_index()
        if "USDCNH" in df_old.columns:
            wknd_mask = df_old.index.day_of_week >= 5
            wknd_cnt = int(df_old.loc[wknd_mask, "USDCNH"].notna().sum())
            if wknd_cnt > 0:
                df_old.loc[wknd_mask, "USDCNH"] = pd.NA
                df_old.to_csv(OVS_CSV, encoding="utf-8-sig")
                print(f"[CLEAN] 已剔除 USDCNH {wknd_cnt} 条周末行")
            else:
                print("[CLEAN] USDCNH 无周末行")

        # 3. 触发全量回补（要求 data_updater.py 已支持 force_full_cols 且已补回 T10YIE）
        res = du.update_overseas(
            OVS_CSV,
            proxy=args.proxy,
            force_full_cols=["NDX", "US_M2", "T10YIE"],
        )
        print("[UPDATE]", res.get("message"))
        for line in res.get("logs", []):
            print("  ", line)
        if not res.get("ok"):
            raise SystemExit(1)

    # 4. 关键断言验证
    df_new = pd.read_csv(OVS_CSV, index_col=0, parse_dates=True).sort_index()
    ndx = df_new["NDX"].dropna()
    ndx_ret = ndx.pct_change()
    ndx_jump_1116 = float(abs(ndx_ret.loc["2026-11-16"]))
    ndx_max_abs = float(ndx_ret.abs().max())
    m2_cnt = int(df_new["US_M2"].notna().sum())
    m2_gap = int(df_new["US_M2"].dropna().index.to_series().diff().dt.days.max())
    t10_last = df_new["T10YIE"].dropna().index.max().strftime("%Y-%m-%d")
    usdcnh_wknd = int(df_new.loc[df_new.index.day_of_week >= 5, "USDCNH"].notna().sum()) if "USDCNH" in df_new.columns else 0

    print(f"[CHECK] NDX 有效行数={len(ndx)}, 2026-11-16 日涨跌={ndx_ret.loc['2026-11-16']*100:.2f}%, 全样本最大绝对日波动={ndx_max_abs*100:.2f}%")
    print(f"[CHECK] US_M2 有效点数={m2_cnt}, 最大间隔={m2_gap}天")
    print(f"[CHECK] T10YIE 最新日期={t10_last}")
    print(f"[CHECK] USDCNH 周末行数={usdcnh_wknd}")
    ovs_audit = du.audit_overseas_df(df_new)
    for line in ovs_audit:
        print("  ", line)

    assert ndx_jump_1116 < 0.05, f"NDX 2026-11-16 仍存在异常跳变: {ndx_jump_1116:.4f}"
    assert ndx_max_abs < 0.15, f"NDX 全样本存在异常跳变: {ndx_max_abs:.4f}"
    assert m2_cnt >= 145 and m2_gap <= 45, f"US_M2 仍有断档: cnt={m2_cnt}, gap={m2_gap}"
    assert usdcnh_wknd == 0, f"USDCNH 仍含周末行: {usdcnh_wknd}"
    assert any("[AUDIT OK]" in x for x in ovs_audit), f"海外数据门禁未通过: {ovs_audit}"

    # 4b. 国内底表关键断言验证（CN10Y 2012起预热 + ETF511260 + CN_M1_YOY +45d 滞后完整度）
    dom_new = pd.read_csv(DOM_CSV, index_col=0, parse_dates=True).sort_index()
    cn10_s = dom_new["CN10Y"].dropna()
    b10_s = dom_new["ETF511260_CLOSE"].dropna() if "ETF511260_CLOSE" in dom_new.columns else pd.Series(dtype=float)
    m1_s = dom_new["CN_M1_YOY"].dropna()
    m1_gap = int(m1_s.index.to_series().diff().dt.days.max())
    print(f"[CHECK] CN10Y 覆盖={cn10_s.index.min().date()}..{cn10_s.index.max().date()} (n={len(cn10_s)})")
    print(f"[CHECK] ETF511260 覆盖={b10_s.index.min().date()}..{b10_s.index.max().date()} (n={len(b10_s)}, max|r|={b10_s.pct_change().abs().max()*100:.2f}%)")
    print(f"[CHECK] CN_M1_YOY(+45d) 覆盖={m1_s.index.min().date()}..{m1_s.index.max().date()} (n={len(m1_s)}, 最大间隔={m1_gap}天)")
    dom_audit = du.audit_domestic_df(dom_new)
    for line in dom_audit:
        print("  ", line)

    assert cn10_s.index.min() <= pd.Timestamp("2014-12-31"), f"CN10Y 缺少 2015 前预热期: {cn10_s.index.min()}"
    assert len(b10_s) >= 2000 and b10_s.pct_change().abs().max() < 0.035, f"ETF511260 异常: n={len(b10_s)}"
    assert len(m1_s) >= 140 and m1_gap <= 45, f"CN_M1_YOY 断档或样本不足: n={len(m1_s)}, gap={m1_gap}"
    assert any("[AUDIT OK]" in x for x in dom_audit), f"国内数据门禁未通过: {dom_audit}"

    # 5. 验证 quant_engine 端到端无报错、新鲜度全绿、观测点文案完整
    payload = qe.compute_dashboard_payload(ROOT / "data")
    fresh = payload["meta"]["fresh_summary"]
    assert fresh["ok"], f"存在非 fresh 数据源告警: {fresh}"
    for akey, asset in payload["assets"].items():
        for obs in asset.get("observables", []):
            assert obs.get("desc"), f"{akey}.{obs['id']} 缺少中文说明 OBS_DESCS"
            assert obs.get("fresh") == "fresh", f"{akey}.{obs['id']} 新鲜度异常: {obs.get('fresh')} ({obs.get('fresh_note')})"

    for akey, label in [("CSI300_ETF", "A股 M3"), ("NDX", "纯^NDX C3"), ("GOLD", "黄金 G0"), ("OIL", "原油 O0")]:
        bt_st = payload["assets"][akey]["engines"]["smart"]["backtest_st"]
        bt_full = payload["assets"][akey]["engines"]["smart"]["backtest_ma20_st_dz"]
        print(f"[ENGINE OK] {label:10s} 默认(_st)      OOS CAGR={bt_st['OOS']['cagr']:+.2f}%, Sh={bt_st['OOS']['sharpe']:.2f}, MDD={bt_st['OOS']['mdd']:.2f}% | ALL CAGR={bt_st['ALL']['cagr']:+.2f}%, Sh={bt_st['ALL']['sharpe']:.2f}")
        print(f"[ENGINE OK] {label:10s} 全开(_ma20_dz) OOS CAGR={bt_full['OOS']['cagr']:+.2f}%, Sh={bt_full['OOS']['sharpe']:.2f}, MDD={bt_full['OOS']['mdd']:.2f}% | ALL CAGR={bt_full['ALL']['cagr']:+.2f}%, Sh={bt_full['ALL']['sharpe']:.2f}")
    print("\n[PORTFOLIO ALL & OOS (_ma20_st 默认渐进+飞刀 · 1.5%短债 vs 100%十年国债(≥MA60) vs +5%缓冲带)]")
    port = payload["assets"]["PORTFOLIO"]["engines"]
    for ek in ["rank756", "consensus", "vote23", "smart", "soft", "binary"]:
        suf = "_ma20_st" if ek != "binary" else ""
        b_sh = port[ek][f"backtest_vt{suf}"]["ALL"]
        b_b100 = port[ek].get(f"backtest_b100{suf}", port[ek][f"backtest_vt{suf}"])["ALL"]
        b_buf = port[ek].get(f"backtest_b100_buf{suf}", port[ek].get(f"backtest_b100{suf}", port[ek][f"backtest_vt{suf}"]))["ALL"]
        print(f"  {ek:9s}: 短债 {b_sh['cagr']:+.2f}%/{b_sh['sharpe']:.2f}/{b_sh['mdd']:.1f}% | 10Y债 {b_b100['cagr']:+.2f}%/{b_b100['sharpe']:.2f}/{b_b100['mdd']:.1f}% | +5%缓冲 {b_buf['cagr']:+.2f}%/{b_buf['sharpe']:.2f}/{b_buf['mdd']:.1f}% (T{b_buf['ann_turn']:.1f}x)")


if __name__ == "__main__":
    main()
