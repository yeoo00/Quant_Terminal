#!/usr/bin/env python3
"""
双通道数据更新引擎：
  - update_domestic(): 强制本机直连（绕过系统代理），通过 AKShare 增量更新国内 A 股本土数据并写入 data/a_share_domestic_data.csv
  - update_overseas(): 支持可选代理端口，拉取 Yahoo Finance + FRED 海外数据（含严格发布滞后）并写入 data/overseas_market_data.csv
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
import datetime as dt
import io
import json
import os
import threading
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Dict, List, Tuple

import pandas as pd

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
_PROXY_ENV_LOCK = threading.Lock()

YAHOO_SERIES = {
    "SPX": ("^GSPC", "America/New_York"),
    "NDX": ("^NDX", "America/New_York"),
    "CSI300_ETF": ("510300.SS", "Asia/Shanghai"),
    "GOLD": ("GC=F", "America/New_York"),
    "OIL": ("CL=F", "America/New_York"),
    "SPY": ("SPY", "America/New_York"),
    "RSP": ("RSP", "America/New_York"),
    "HSI": ("^HSI", "Asia/Hong_Kong"),
    "USDCNH": ("CNY=X", "Asia/Shanghai"),
    "DXY": ("DX-Y.NYB", "America/New_York"),
    "COPPER": ("HG=F", "America/New_York"),
    "GLD": ("GLD", "America/New_York"),
    "SLV": ("SLV", "America/New_York"),
    "HYG": ("HYG", "America/New_York"),
    "IEF": ("IEF", "America/New_York"),
    "VIX": ("^VIX", "America/New_York"),
    "VIX3M": ("^VIX3M", "America/New_York"),
    "RBOB": ("RB=F", "America/New_York"),
    "SOX": ("^SOX", "America/New_York"),
    "MOVE": ("^MOVE", "America/New_York"),
    "IWM": ("IWM", "America/New_York"),
    "EEM": ("EEM", "America/New_York"),
    "XOP": ("XOP", "America/New_York"),
    "GDX": ("GDX", "America/New_York"),
    "HO": ("HO=F", "America/New_York"),
    "USO": ("USO", "America/New_York"),
    "USL": ("USL", "America/New_York"),
    "XLK": ("XLK", "America/New_York"),
    "XLF": ("XLF", "America/New_York"),
    "XLE": ("XLE", "America/New_York"),
    "XLV": ("XLV", "America/New_York"),
    "XLI": ("XLI", "America/New_York"),
    "XLP": ("XLP", "America/New_York"),
    "XLU": ("XLU", "America/New_York"),
    "XLY": ("XLY", "America/New_York"),
}

# (FRED series_id, publication_lag_days)
FRED_SERIES = {
    "DGS10": ("DGS10", 0),
    "REAL10Y": ("DFII10", 0),
    "WALCL": ("WALCL", 2),
    "WTREGEN": ("WTREGEN", 2),
    "RRPONTSYD": ("RRPONTSYD", 1),
    "US_M2": ("M2SL", 55),
    "SOFR": ("SOFR", 1),
    "IORB": ("IORB", 1),
    "HY_OAS": ("BAMLH0A0HYM2", 1),
    "CCC_OAS": ("BAMLH0A3HYC", 1),
    "NFCI": ("NFCI", 5),
    "T10YIE": ("T10YIE", 1),   # [FIX P1] 补回漏配的10年期盈亏平衡通胀预期
    "T5YIFR": ("T5YIFR", 1),
    "T10Y2Y": ("T10Y2Y", 1),
}

# A股 12 大热门与全周期行业指数（腾讯直连源，支持按 start_date 极速增量更新）
CN_SECTOR_SERIES = [
    ("sh000993", "CN_TECH", "科技/芯片(全指信息)", "159939 / 512480"),
    ("sh000994", "CN_TELECOM", "通信/算力(全指电信)", "515880"),
    ("sh000819", "CN_NONFER", "有色金属(铜金稀土)", "512400"),
    ("sz399998", "CN_COAL", "煤炭能源(高股息)", "515220"),
    ("sh000995", "CN_UTIL", "电力公用(AI算电)", "159611"),
    ("sh000922", "CN_DIV", "中证红利(高股息)", "515080"),
    ("sz399986", "CN_BANK", "中证银行(金融基石)", "512800"),
    ("sz399975", "CN_BROKER", "证券公司(牛市旗手)", "512880"),
    ("sz399967", "CN_DEFENSE", "中证军工(国防航空)", "512660"),
    ("sz399808", "CN_NEWENG", "中证新能(锂电光伏)", "516160"),
    ("sh000991", "CN_PHARMA", "全指医药(创新药)", "159938 / 512010"),
    ("sh000932", "CN_CONS", "中证消费(白酒食品)", "159928"),
]


def _to_series(df: pd.DataFrame, date_col: str, val_col: str, name: str) -> pd.Series:
    d = df[[date_col, val_col]].copy()
    d[date_col] = pd.to_datetime(d[date_col], errors="coerce")
    d[val_col] = pd.to_numeric(d[val_col], errors="coerce")
    d = d.dropna().sort_values(date_col).drop_duplicates(subset=[date_col], keep="last")
    s = d.set_index(date_col)[val_col]
    s.name = name
    return s


def _merge_save(
    existing_path: Path,
    new_df: pd.DataFrame,
    overwrite_cols: List[str] | None = None,
) -> Tuple[pd.DataFrame, int]:
    if existing_path.exists():
        old = pd.read_csv(existing_path, index_col=0, parse_dates=True).sort_index()
        if overwrite_cols:
            for col in overwrite_cols:
                if col in old.columns and col in new_df.columns and new_df[col].notna().any():
                    old[col] = pd.NA
        # Update overlapping dates with fresh values, keep older history intact
        combined = new_df.combine_first(old).sort_index()
    else:
        combined = new_df.sort_index()
    combined.index.name = "date"
    existing_path.parent.mkdir(parents=True, exist_ok=True)
    combined.to_csv(existing_path, encoding="utf-8-sig")
    return combined, len(combined)


def update_domestic(csv_path: Path) -> Dict[str, object]:
    """强制本机真直连并发更新国内本土数据 + A股 12 大行业指数（NO_PROXY=* 绕过系统代理 + 腾讯2路限流防SSLEOFError + 3次退避重试）。"""
    t0 = time.time()
    logs: List[str] = []
    # 临时屏蔽代理环境变量并设 NO_PROXY=*，加互斥锁避免与并发海外更新线程竞态
    _PROXY_ENV_LOCK.acquire()
    saved_env: Dict[str, str | None] = {}
    for k in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy", "NO_PROXY", "no_proxy"):
        saved_env[k] = os.environ.get(k)
        if k.lower() != "no_proxy":
            os.environ.pop(k, None)
    os.environ["NO_PROXY"] = "*"
    os.environ["no_proxy"] = "*"

    try:
        try:
            import akshare as ak  # type: ignore
        except ImportError as e:
            return {
                "ok": False,
                "message": "未安装 akshare，请先运行: pip install -U akshare pandas",
                "logs": [str(e)],
            }

        today_d = dt.date.today()
        end_str = today_d.strftime("%Y%m%d")
        yr_now = today_d.year
        prev_last_dt = None
        cn10y_need_warmup = True
        etf511260_need_full = True
        if csv_path.exists():
            try:
                old_chk = pd.read_csv(csv_path, index_col=0, parse_dates=True)
                if "HS300_CLOSE" in old_chk.columns and old_chk["HS300_CLOSE"].notna().any():
                    prev_last_dt = old_chk["HS300_CLOSE"].dropna().index.max().date()
                if "CN10Y" in old_chk.columns and old_chk["CN10Y"].notna().any():
                    cn10y_need_warmup = old_chk["CN10Y"].dropna().index.min().date() > dt.date(2014, 1, 1)
                if "ETF511260_CLOSE" in old_chk.columns and old_chk["ETF511260_CLOSE"].notna().sum() > 1500:
                    etf511260_need_full = False
            except Exception:
                prev_last_dt = None
        if prev_last_dt is not None:
            backfill_from = prev_last_dt - dt.timedelta(days=14)
            inc_start_yr = max(2015, backfill_from.year)
            full_start_str = backfill_from.strftime("%Y%m%d")
            logs.append(f"[INFO] 并发增量模式(6线程)：本地最新 {prev_last_dt.isoformat()} -> 目标 {today_d.isoformat()}（回溯至 {backfill_from.isoformat()}）")
        else:
            inc_start_yr = 2015
            full_start_str = "20150101"
            logs.append(f"[INFO] 并发全量初始化模式：2015-01-01 -> {today_d.isoformat()}")

        sec_path = csv_path.parent / "a_share_sectors_data.csv"
        sec_start_str = "20140101"
        if sec_path.exists():
            try:
                old_sec = pd.read_csv(sec_path, index_col=0, parse_dates=True)
                if "CN_TECH_CLOSE" in old_sec.columns and old_sec["CN_TECH_CLOSE"].notna().any():
                    sec_last = old_sec["CN_TECH_CLOSE"].dropna().index.max().date()
                    sec_start_str = (sec_last - dt.timedelta(days=14)).strftime("%Y%m%d")
            except Exception:
                sec_start_str = "20140101"

        series_list: List[pd.Series] = []
        sec_series: List[pd.Series] = []
        ok_sec = 0
        skip_cnt = 0
        tx_sem = threading.Semaphore(3)
        tx_hdr = {"User-Agent": UA, "Accept": "*/*", "Connection": "close"}

        def _retry(fn, retries: int = 3, base_delay: float = 0.6, sem: threading.Semaphore | None = None):
            last_err: Exception | None = None
            for attempt in range(retries):
                try:
                    if sem is not None:
                        with sem:
                            res = fn()
                            time.sleep(0.05)
                            return res
                    return fn()
                except Exception as exc:
                    last_err = exc
                    if attempt < retries - 1:
                        time.sleep(base_delay * (attempt + 1))
            assert last_err is not None
            raise last_err

        def _fetch_tx_direct(sym_tx: str, s_str: str, e_str: str) -> pd.DataFrame:
            """腾讯官方 K 线直连（HTTP 优先绕过 TUN/VPN 443 TLS 拦截，HTTPS 自动兜底；与 ak.index_zh_daily_tx 精确同源同量纲）。"""
            import requests as _req  # type: ignore

            s_iso = f"{s_str[:4]}-{s_str[4:6]}-{s_str[6:8]}"
            e_iso = f"{e_str[:4]}-{e_str[4:6]}-{e_str[6:8]}"
            y_start, y_end = int(s_str[:4]), int(e_str[:4])
            rows_all: List[Tuple[str, float, float]] = []
            sess = _req.Session()
            sess.trust_env = False
            try:
                y = y_start
                while y <= y_end:
                    y2 = min(y + 1, y_end)
                    q_param = f"{sym_tx},day,{y}-01-01,{y2}-12-31,640,qfq"
                    payload_obj = None
                    last_exc: Exception | None = None
                    for scheme in ("http", "https"):
                        url = (
                            f"{scheme}://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get"
                            f"?_var=kline_dayqfq&param={urllib.parse.quote(q_param, safe='')}"
                        )
                        try:
                            resp = sess.get(url, headers=tx_hdr, timeout=10)
                            if resp.status_code != 200 or "=" not in resp.text:
                                raise RuntimeError(f"HTTP {resp.status_code}")
                            payload_obj = json.loads(resp.text.split("=", 1)[1])
                            break
                        except Exception as exc:
                            last_exc = exc
                    if payload_obj is None:
                        assert last_exc is not None
                        raise last_exc
                    node = (payload_obj.get("data") or {}).get(sym_tx) or {}
                    klist = node.get("qfqday") or node.get("day") or []
                    for r in klist:
                        if len(r) < 6:
                            continue
                        dt_s = str(r[0])
                        if dt_s < s_iso or dt_s > e_iso:
                            continue
                        try:
                            cl = float(r[2])
                            # row[8] 为成交额(万元)，×10000 精确对齐 ak.index_zh_daily_tx 的元单位
                            amt = float(r[8]) * 10000.0 if (len(r) > 8 and r[8] not in ("", None)) else float(r[5])
                            rows_all.append((dt_s, cl, amt))
                        except Exception:
                            continue
                    y = y2 + 1
            finally:
                sess.close()
            if not rows_all:
                return pd.DataFrame(columns=["date", "close", "amount"])
            return pd.DataFrame(rows_all, columns=["date", "close", "amount"]).drop_duplicates(subset=["date"], keep="last")

        def _fetch_tx_pair(sym_tx: str, c_close: str, c_amt: str, label: str, s_str: str, is_sector: bool):
            def _do():
                try:
                    df_direct = _fetch_tx_direct(sym_tx, s_str, end_str)
                    if not df_direct.empty:
                        return df_direct
                except Exception:
                    pass
                return ak.index_zh_daily_tx(symbol=sym_tx, start_date=s_str, end_date=end_str)

            d = _retry(_do, retries=3, base_delay=0.6, sem=tx_sem)
            d = d[d["date"].astype(str) >= ("2014-01-01" if is_sector else "2015-01-01")].copy()
            if d.empty:
                return is_sector, [], f"[SKIP] {label}: empty"
            out_s = [_to_series(d, "date", "close", c_close), _to_series(d, "date", "amount", c_amt)]
            return is_sector, out_s, f"[OK] {label}: {len(d)} 行 (最新 {d['date'].max()})"

        def _fetch_cn10y():
            # 主源：中债登官方收益率曲线（免疫东财 TLS 断连，按自然年分段兼容单次≤1年限制）
            cn10y_start_yr = 2012 if cn10y_need_warmup else inc_start_yr
            cn10y_start_str = "20120101" if cn10y_need_warmup else full_start_str
            try:
                frames = []
                for yr in range(cn10y_start_yr, yr_now + 1):
                    a = max(cn10y_start_str, f"{yr}0101")
                    b = min(end_str, f"{yr}1231")
                    if a > b:
                        continue
                    df_cb = _retry(lambda a=a, b=b: ak.bond_china_yield(start_date=a, end_date=b), retries=2, base_delay=0.6)
                    if df_cb is not None and not df_cb.empty and "曲线名称" in df_cb.columns and "10年" in df_cb.columns:
                        sub = df_cb[df_cb["曲线名称"].astype(str).str.contains("国债")]
                        if not sub.empty:
                            frames.append(sub[["日期", "10年"]])
                if frames:
                    cb_all = pd.concat(frames, ignore_index=True)
                    return False, [_to_series(cb_all, "日期", "10年", "CN10Y")], f"[OK] 中国10Y国债(中债登): {len(cb_all)} 行"
            except Exception:
                pass
            # 备源：东方财富中美国债收益率
            by = _retry(lambda: ak.bond_zh_us_yield_em(start_date=cn10y_start_str), retries=3, base_delay=0.8)
            dc = [c for c in by.columns if "日期" in c][0]
            vc = [c for c in by.columns if "中国" in c and "10年" in c][0]
            return False, [_to_series(by, dc, vc, "CN10Y")], f"[OK] 中国10Y国债: {len(by)} 行"

        def _fetch_cn_m1():
            # 新浪宏观货币供应量（免疫东财 TLS 断连；严格施加 +45 自然日发布滞后，彻底杜绝未来函数）
            df_m = _retry(lambda: ak.macro_china_money_supply_sina(), retries=3, base_delay=0.8)
            if df_m is None or df_m.empty:
                return False, [], "[SKIP] 中国M1同比: empty"
            dt_col = "统计时间" if "统计时间" in df_m.columns else df_m.columns[0]
            m1_cols = [c for c in df_m.columns if "M1" in str(c) and "同比" in str(c)]
            if not m1_cols:
                return False, [], "[SKIP] 中国M1同比: 未找到M1同比列"
            vc = m1_cols[0]
            dt_s = pd.to_datetime(df_m[dt_col].astype(str).str.replace(".", "-", regex=False) + "-01", errors="coerce")
            vals = pd.to_numeric(df_m[vc], errors="coerce")
            s = pd.Series(vals.to_numpy(), index=dt_s, name="CN_M1_YOY").dropna()
            s = s[~s.index.duplicated(keep="last")].sort_index()
            # 央行通常于次月 10~15 日公布上月数据；以统计月初 +45 自然日作为严格保守可用日
            s.index = s.index + pd.Timedelta(days=45)
            s = s[s.index >= pd.Timestamp("2012-01-01")]
            if s.empty:
                return False, [], "[SKIP] 中国M1同比: 清洗后为空"
            return False, [s], f"[OK] 中国M1同比(新浪·+45d): {len(s)} 行 (最新 {s.index.max().date()})"

        def _fetch_fdr007():
            frames = []
            for yr in range(inc_start_yr, yr_now + 1):
                a, b = f"{yr}0101", min(end_str, f"{yr}1231")
                for attempt in range(3):
                    try:
                        d = ak.interest_rate_repo_hist_cm(start_date=a, end_date=b)
                        if d is not None and not d.empty:
                            frames.append(d)
                        break
                    except Exception:
                        if attempt < 2:
                            time.sleep(0.8)
            if not frames:
                return False, [], "[SKIP] FDR007: empty"
            repo = pd.concat(frames, ignore_index=True)
            return False, [_to_series(repo, "date", "FDR007", "FDR007")], f"[OK] 银行间 FDR007: {len(repo)} 行"

        def _fetch_pe():
            pe = _retry(lambda: ak.stock_a_ttm_lyr(), retries=3, base_delay=0.8)
            dc = [c for c in pe.columns if "date" in c.lower() or "日期" in c][0]
            vc = [c for c in pe.columns if "middlepettm" in c.lower() or "中位数" in c][0]
            return False, [_to_series(pe, dc, vc, "A_MEDIAN_PE_TTM")], f"[OK] 全A中位数PE: {len(pe)} 行"

        def _fetch_ebs():
            ebs = _retry(lambda: ak.stock_ebs_lg(), retries=3, base_delay=0.8)
            dc = [c for c in ebs.columns if "日期" in c or "date" in c.lower()][0]
            vc = [c for c in ebs.columns if "股债利差" in c and "均线" not in c][0]
            return False, [_to_series(ebs, dc, vc, "CN_EBS")], f"[OK] A股股债利差: {len(ebs)} 行"

        def _fetch_margin():
            frames = []
            for yr in range(inc_start_yr, yr_now + 1):
                a, b = f"{yr}0101", min(end_str, f"{yr}1231")
                for attempt in range(3):
                    try:
                        d = ak.stock_margin_sse(start_date=a, end_date=b)
                        if d is not None and not d.empty:
                            frames.append(d)
                        break
                    except Exception:
                        if attempt < 2:
                            time.sleep(1.0)
            if not frames:
                return False, [], "[SKIP] 沪市两融: empty"
            m_sh = pd.concat(frames, ignore_index=True)
            dc = [c for c in m_sh.columns if "日期" in c][0]
            vc = [c for c in m_sh.columns if "融资融券余额" in c][0]
            return False, [_to_series(m_sh, dc, vc, "MARGIN_SH")], f"[OK] 沪市两融: {len(m_sh)} 行"

        def _fetch_if():
            if_df = _retry(lambda: ak.futures_main_sina(symbol="IF0"), retries=3, base_delay=0.8)
            if_df = if_df[if_df["日期"].astype(str) >= "2015-01-01"].copy()
            return False, [_to_series(if_df, "日期", "收盘价", "IF_MAIN_CLOSE")], f"[OK] IF主力连续: {len(if_df)} 行"

        jobs = []
        for sym_tx, c_close, c_amt, label, s_ovr in [
            ("sh000300", "HS300_CLOSE", "HS300_AMT", "沪深300", full_start_str),
            ("sh000852", "ZZ1000_CLOSE", "ZZ1000_AMT", "中证1000", full_start_str),
            ("sh510300", "ETF510300_CLOSE", "ETF510300_AMT", "沪深300ETF", full_start_str),
            ("sh511260", "ETF511260_CLOSE", "ETF511260_AMT", "十年国债ETF", "20170801" if etf511260_need_full else full_start_str),
        ]:
            jobs.append((label, _fetch_tx_pair, (sym_tx, c_close, c_amt, label, s_ovr, False)))
        jobs.extend([
            ("中国10Y国债", _fetch_cn10y, ()),
            ("中国M1同比", _fetch_cn_m1, ()),
            ("FDR007", _fetch_fdr007, ()),
            ("全A中位数PE", _fetch_pe, ()),
            ("A股股债利差", _fetch_ebs, ()),
            ("沪市两融", _fetch_margin, ()),
            ("IF主力连续", _fetch_if, ()),
        ])
        for sym_tx, skey, slabel, _ in CN_SECTOR_SERIES:
            jobs.append((f"行业 {slabel}", _fetch_tx_pair, (sym_tx, f"{skey}_CLOSE", f"{skey}_AMT", f"行业 {slabel}", sec_start_str, True)))

        with ThreadPoolExecutor(max_workers=6) as pool:
            fmap = {pool.submit(fn, *args): lbl for lbl, fn, args in jobs}
            for fut in as_completed(fmap):
                lbl = fmap[fut]
                try:
                    is_sec, s_out, msg = fut.result()
                    if is_sec:
                        if s_out:
                            sec_series.extend(s_out)
                            ok_sec += 1
                        else:
                            skip_cnt += 1
                            logs.append(msg)
                    else:
                        if s_out:
                            series_list.extend(s_out)
                        else:
                            skip_cnt += 1
                        logs.append(msg)
                except Exception as e:
                    skip_cnt += 1
                    logs.append(f"[SKIP] {lbl}: {e}")

        if not series_list:
            return {"ok": False, "message": "国内数据更新失败：无任何接口返回成功", "logs": logs}

        new_df = pd.concat(series_list, axis=1, sort=True).sort_index()
        merged, total_rows = _merge_save(csv_path, new_df)
        logs.extend(audit_domestic_df(merged))
        if sec_series:
            sec_new = pd.concat(sec_series, axis=1, sort=True).sort_index()
            _merge_save(sec_path, sec_new)
            logs.append(f"[OK] A股热门行业指数: {ok_sec}/{len(CN_SECTOR_SERIES)} 项更新成功")

        elapsed = time.time() - t0
        valid_idx = merged["HS300_CLOSE"].dropna().index
        last_dt = valid_idx.max().date().isoformat()
        added_days = int((valid_idx.date > prev_last_dt).sum()) if prev_last_dt is not None else len(valid_idx)
        span_txt = f"{prev_last_dt.isoformat()} → {last_dt}（补齐 {added_days} 个交易日）" if prev_last_dt else f"更新至 {last_dt}"
        warn_suffix = f" · ⚠️{skip_cnt}项跳过" if skip_cnt > 0 else ""
        return {
            "ok": True,
            "message": f"国内数据 {span_txt}（含 {ok_sec}/{len(CN_SECTOR_SERIES)} 行业{warn_suffix} · 耗时 {elapsed:.1f}s）",
            "last_date": last_dt,
            "added_days": added_days,
            "logs": logs,
        }
    finally:
        for k, v in saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        _PROXY_ENV_LOCK.release()


def _build_opener(proxy: str = ""):
    if proxy and proxy.strip():
        p = proxy.strip()
        if "://" not in p:
            p = "http://" + p
        return urllib.request.build_opener(urllib.request.ProxyHandler({"http": p, "https": p}))
    return urllib.request.build_opener()


def _make_fetcher(proxy: str = ""):
    """构建线程安全海外请求器：
    - 使用 curl_cffi 原生 Chrome/Safari TLS 指纹，不再用旧 UA 覆盖导致指纹与请求头冲突触发 HTTP 403；
    - 支持 Yahoo Finance Cookie + Crumb 自动预热与 403 自动切换指纹重试。
    """
    p = proxy.strip() if proxy else ""
    if p and "://" not in p:
        p = "http://" + p
    proxies = {"http": p, "https": p} if p else None

    try:
        from curl_cffi import requests as creq  # type: ignore

        tl = threading.local()
        all_sessions: List[object] = []
        sess_lock = threading.Lock()
        yahoo_crumb_lock = threading.Lock()
        yahoo_auth: Dict[str, object] = {"ready": False, "crumb": "", "cookies": {}}

        base_headers = {
            "Accept": "application/json,text/csv,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9",
        }
        yahoo_headers = {
            "Accept": "application/json,text/plain,*/*",
            "Accept-Language": "en-US,en;q=0.9",
            "Referer": "https://finance.yahoo.com/",
            "Origin": "https://finance.yahoo.com",
        }

        def _get_sess(profile: str = "chrome", reset: bool = False):
            sess = getattr(tl, "sess", None)
            cur_prof = getattr(tl, "profile", None)
            if sess is None or reset or cur_prof != profile:
                sess = creq.Session(impersonate=profile)
                tl.sess = sess
                tl.profile = profile
                with sess_lock:
                    all_sessions.append(sess)
            return sess

        def _ensure_yahoo_crumb(force: bool = False, profile: str = "chrome") -> str:
            with yahoo_crumb_lock:
                if yahoo_auth["ready"] and not force:
                    return str(yahoo_auth["crumb"] or "")
                try:
                    s = creq.Session(impersonate=profile)
                    try:
                        # Step 1: 预热 Yahoo 会话 Cookie（fc.yahoo.com 正常返回 404 但会下发有效 A3 Cookie）
                        try:
                            s.get("https://fc.yahoo.com", headers=yahoo_headers, proxies=proxies, timeout=10)
                        except Exception:
                            pass
                        # Step 2: 获取 Crumb 令牌
                        r_c = s.get(
                            "https://query1.finance.yahoo.com/v1/test/getcrumb",
                            headers=yahoo_headers,
                            proxies=proxies,
                            timeout=10,
                        )
                        crumb = r_c.text.strip() if (r_c.status_code == 200 and r_c.text and "{" not in r_c.text) else ""
                        ck = dict(s.cookies.items()) if hasattr(s, "cookies") else {}
                        yahoo_auth["crumb"] = crumb
                        yahoo_auth["cookies"] = ck
                        yahoo_auth["ready"] = True
                        return crumb
                    finally:
                        try:
                            s.close()
                        except Exception:
                            pass
                except Exception:
                    yahoo_auth["ready"] = True
                    return ""

        def fetch_cffi(url: str, timeout: int = 20, is_yahoo: bool = False, profile: str = "chrome", reset_sess: bool = False) -> str:
            sess = _get_sess(profile=profile, reset=reset_sess)
            hdrs = yahoo_headers if is_yahoo else base_headers
            req_url = url
            if is_yahoo:
                crumb = _ensure_yahoo_crumb(force=reset_sess, profile=profile)
                ck = yahoo_auth.get("cookies") or {}
                if ck and hasattr(sess, "cookies"):
                    for k_c, v_c in ck.items():
                        try:
                            sess.cookies.set(k_c, v_c, domain=".yahoo.com")
                        except Exception:
                            pass
                if crumb and "crumb=" not in req_url:
                    sep = "&" if "?" in req_url else "?"
                    req_url = f"{req_url}{sep}crumb={urllib.parse.quote(crumb)}"
            r = sess.get(req_url, headers=hdrs, proxies=proxies, timeout=timeout)
            if r.status_code != 200:
                raise RuntimeError(f"HTTP {r.status_code}")
            return r.text

        def close_all() -> None:
            with sess_lock:
                for s in all_sessions:
                    try:
                        s.close()  # type: ignore
                    except Exception:
                        pass
                all_sessions.clear()

        return fetch_cffi, close_all, "curl_cffi(Chrome原生指纹·Yahoo 3线程抗403)"
    except Exception:
        def fetch_urllib(url: str, timeout: int = 20, is_yahoo: bool = False, profile: str = "chrome", reset_sess: bool = False) -> str:
            opener = _build_opener(proxy)
            hdrs = {"User-Agent": UA, "Accept": "*/*"}
            if is_yahoo:
                hdrs["Referer"] = "https://finance.yahoo.com/"
            req = urllib.request.Request(url, headers=hdrs)
            with opener.open(req, timeout=timeout) as r:
                return r.read().decode("utf-8")

        return fetch_urllib, (lambda: None), "urllib(Yahoo 3线程)"


def update_overseas(
    csv_path: Path,
    proxy: str = "",
    force_full_cols: List[str] | None = None,
) -> Dict[str, object]:
    """并发更新 Yahoo Finance（3 线程抗 403 + Cookie/Crumb 预热）+ FRED（6 线程）海外数据。"""
    import random

    t0 = time.time()
    logs: List[str] = []
    force_set = set(force_full_cols or [])
    if force_set:
        logs.append(f"[INFO] 指定全量重拉并覆写列：{', '.join(sorted(force_set))}")
    fetch_text, close_fetcher, engine_name = _make_fetcher(proxy)
    logs.append(f"[INFO] 请求通道：{engine_name}" + (f"（代理 {proxy.strip()}）" if proxy and proxy.strip() else "（系统直连/默认网络）"))
    prev_last_dt = None
    old_chk = pd.DataFrame()
    if csv_path.exists():
        try:
            old_chk = pd.read_csv(csv_path, index_col=0, parse_dates=True)
            ref_col = "NDX" if ("NDX" in old_chk.columns and old_chk["NDX"].notna().any()) else "SPX"
            if ref_col in old_chk.columns and old_chk[ref_col].notna().any():
                prev_last_dt = old_chk[ref_col].dropna().index.max().date()
        except Exception:
            prev_last_dt = None
            old_chk = pd.DataFrame()
    if prev_last_dt is not None:
        backfill_from = min(prev_last_dt - dt.timedelta(days=14), dt.date.today() - dt.timedelta(days=30))
        start_ts = int(dt.datetime(backfill_from.year, backfill_from.month, backfill_from.day, tzinfo=dt.timezone.utc).timestamp())
        fred_cosd = (backfill_from - dt.timedelta(days=90)).isoformat()
        logs.append(f"[INFO] 并发增量模式：本地最新 {prev_last_dt.isoformat()} -> 今天（回溯至 {backfill_from.isoformat()}）")
    else:
        start_ts = 1388534400  # 2014-01-01
        fred_cosd = "2013-01-01"
        logs.append("[INFO] 并发全量初始化模式：2014-01-01 -> 今天")
    end_ts = int(time.time()) + 86400

    cols: Dict[str, pd.Series] = {}
    ok_y, ok_f = 0, 0

    def _fetch_yahoo_one(k: str, sym: str, tz: str) -> Tuple[str, pd.Series | None, str | None]:
        enc = urllib.parse.quote(sym)
        last_err: Exception | None = None
        use_start_ts = 1388534400 if k in force_set else start_ts
        # 错峰微延迟，避免瞬时并发触发 Yahoo 403/429
        time.sleep(random.uniform(0.08, 0.25))
        retry_plan = (
            ("query1.finance.yahoo.com", "chrome", False),
            ("query2.finance.yahoo.com", "safari", True),
            ("query1.finance.yahoo.com", "edge", True),
        )
        for attempt, (host, prof, do_reset) in enumerate(retry_plan):
            try:
                url = f"https://{host}/v8/finance/chart/{enc}?period1={use_start_ts}&period2={end_ts}&interval=1d"
                p = json.loads(fetch_text(url, timeout=18, is_yahoo=True, profile=prof, reset_sess=do_reset))
                res = p["chart"]["result"][0]
                if not res.get("timestamp"):
                    raise RuntimeError("empty timestamp")
                dates = pd.to_datetime(res["timestamp"], unit="s", utc=True).tz_convert(tz).normalize().tz_localize(None)
                s = pd.Series(res["indicators"]["quote"][0]["close"], index=dates, dtype="float64")
                meta = res.get("meta") or {}
                rmp = meta.get("regularMarketPrice")
                rmt = meta.get("regularMarketTime")
                if rmp is not None and rmt is not None:
                    rm_dt = pd.to_datetime(rmt, unit="s", utc=True).tz_convert(tz).normalize().tz_localize(None)
                    if rm_dt not in s.index:
                        s.loc[rm_dt] = float(rmp)
                    else:
                        cur_val = s.loc[rm_dt]
                        if (isinstance(cur_val, pd.Series) and cur_val.isna().all()) or (not isinstance(cur_val, pd.Series) and pd.isna(cur_val)):
                            s.loc[rm_dt] = float(rmp)
                s = s[~s.index.duplicated(keep="last")].dropna().sort_index()
                if sym.endswith("=X"):
                    s = s[s.index.day_of_week < 5]
                return k, s, None
            except Exception as e:
                last_err = e
                if attempt < 2:
                    time.sleep(0.8 * (attempt + 1) + random.uniform(0.1, 0.4))
        return k, None, f"[SKIP] Yahoo {k}({sym}): {last_err}"

    def _fetch_fred_raw(sid: str, cosd: str, lag: int) -> pd.Series:
        last_e: Exception | None = None
        for attempt in range(3):
            try:
                url = f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={sid}&cosd={cosd}"
                txt = fetch_text(url, timeout=22)
                df_f = pd.read_csv(io.StringIO(txt))
                df_f.columns = ["d", "v"]
                df_f["d"] = pd.to_datetime(df_f["d"])
                df_f["v"] = pd.to_numeric(df_f["v"], errors="coerce")
                s = df_f.set_index("d")["v"].dropna()
                s = s[s.index >= "2013-01-01"]
                if lag > 0:
                    s.index = s.index + pd.Timedelta(days=lag)
                return s
            except Exception as e:
                last_e = e
                if attempt < 2:
                    time.sleep(0.6 * (attempt + 1))
        raise last_e or RuntimeError(f"FRED {sid} failed")

    def _fetch_fred_job(k: str, sid: str, lag: int) -> Tuple[str, pd.Series | None, List[str]]:
        j_logs: List[str] = []
        has_big_gap = False
        if k == "US_M2" and not old_chk.empty and k in old_chk.columns:
            s_old = old_chk[k].dropna()
            if len(s_old) > 10:
                max_gap = s_old.index.to_series().diff().dt.days.max()
                has_big_gap = bool(pd.notna(max_gap) and max_gap > 45)
        need_full = (
            k in force_set
            or has_big_gap
            or old_chk.empty
            or k not in old_chk.columns
            or not old_chk[k].notna().any()
            or old_chk[k].dropna().index.min() > pd.Timestamp("2016-01-01")
        )
        use_cosd = "2013-01-01" if need_full else fred_cosd
        try:
            s = _fetch_fred_raw(sid, use_cosd, lag)
            if k == "IORB" and need_full:
                try:
                    s_ioer = _fetch_fred_raw("IOER", "2013-01-01", lag)
                    s = s.combine_first(s_ioer)
                    j_logs.append(f"[OK] IORB 已无缝拼接 2021-07 前 IOER 历史（始于 {s.index.min().date()}）")
                except Exception as e_ioer:
                    j_logs.append(f"[WARN] IOER 历史拼接失败: {e_ioer}")
            return k, s, j_logs
        except Exception as e:
            j_logs.append(f"[SKIP] FRED {k}({sid}): {e}")
            return k, None, j_logs

    try:
        # Yahoo 降速为 3 线程抗 403/429，FRED 独立 6 线程并发
        with ThreadPoolExecutor(max_workers=3) as y_pool, ThreadPoolExecutor(max_workers=6) as f_pool:
            y_futs = [y_pool.submit(_fetch_yahoo_one, k, sym, tz) for k, (sym, tz) in YAHOO_SERIES.items()]
            f_futs = [f_pool.submit(_fetch_fred_job, k, sid, lag) for k, (sid, lag) in FRED_SERIES.items()]
            for fut in as_completed(y_futs):
                k, s, err = fut.result()
                if s is not None:
                    cols[k] = s
                    ok_y += 1
                elif err:
                    logs.append(err)
            for fut in as_completed(f_futs):
                k, s, j_logs = fut.result()
                logs.extend(j_logs)
                if s is not None:
                    cols[k] = s
                    ok_f += 1
    finally:
        try:
            close_fetcher()
        except Exception:
            pass

    if not cols:
        return {
            "ok": False,
            "message": "海外数据更新失败：无法连接 Yahoo/FRED（如在国内请填写右上角代理地址，如 127.0.0.1:7890）",
            "logs": logs[:15],
        }

    new_df = pd.DataFrame(cols).sort_index()
    overwrite_list = sorted(force_set & set(cols.keys()))
    merged, total_rows = _merge_save(csv_path, new_df, overwrite_cols=overwrite_list)
    audit_logs = audit_overseas_df(merged)
    logs.extend(audit_logs)
    ref_col = "NDX" if ("NDX" in merged.columns and merged["NDX"].notna().any()) else "SPX"
    valid_idx = merged[ref_col].dropna().index
    last_dt = valid_idx.max().date().isoformat()
    added_days = int((valid_idx.date > prev_last_dt).sum()) if prev_last_dt is not None else len(valid_idx)
    span_txt = f"{prev_last_dt.isoformat()} → {last_dt}（补齐 {added_days} 个交易日）" if prev_last_dt else f"更新至 {last_dt}"
    elapsed = time.time() - t0
    if ok_y == 0:
        logs.insert(0, f"[WARN] Yahoo 行情全部被拦截 0/{len(YAHOO_SERIES)}（多为当前代理出口 IP 被风控），FRED 成功 {ok_f}/{len(FRED_SERIES)}（耗时 {elapsed:.1f}s）")
        return {
            "ok": False,
            "message": f"⚠️ Yahoo 行情全部失败 (0/{len(YAHOO_SERIES)} · 仅 FRED {ok_f}/{len(FRED_SERIES)} 成功)：请切换冷门/家宽代理节点或在右上角填入代理地址后重试",
            "last_date": last_dt,
            "added_days": added_days,
            "logs": logs,
        }
    logs.insert(0, f"[OK] Yahoo 成功 {ok_y}/{len(YAHOO_SERIES)}，FRED 成功 {ok_f}/{len(FRED_SERIES)}（耗时 {elapsed:.1f}s）")
    return {
        "ok": True,
        "message": f"海外数据 {span_txt}（Yahoo {ok_y} + FRED {ok_f} · 耗时 {elapsed:.1f}s）",
        "last_date": last_dt,
        "added_days": added_days,
        "logs": logs,
    }


# 已人工核实为真实历史极端行情的单日跳变（避免每次增量更新重复误报）
_KNOWN_REAL_JUMPS = {
    ("COPPER", "2025-07-31"),  # COMEX 精炼铜关税豁免引发的真实单日暴跌 (-22.25%)
}


def audit_overseas_df(df: pd.DataFrame) -> List[str]:
    """海外底表增量更新后的自动化数据质量门禁。"""
    warns: List[str] = []
    # 1. 核心权益/商品单日跳变检测（防跨指数换码拼接）
    for col, thresh in [("NDX", 0.15), ("SPX", 0.15), ("GOLD", 0.15), ("COPPER", 0.15)]:
        if col in df.columns:
            s = df[col].dropna()
            s = s[s.index.day_of_week < 5]
            ret = s.pct_change().abs()
            bad = ret[ret > thresh]
            if not bad.empty:
                bad = bad[[(col, d.strftime("%Y-%m-%d")) not in _KNOWN_REAL_JUMPS for d in bad.index]]
            if not bad.empty:
                dt_str = bad.index[-1].strftime("%Y-%m-%d")
                warns.append(f"[AUDIT WARN] {col} 存在异常单日跳变 {bad.iloc[-1]*100:.2f}% @ {dt_str}（请核查是否换码拼接）")

    # 2. 外汇周末脏点 & 单日 >5% V型尖刺检测
    for col in ["USDCNH", "DXY"]:
        if col in df.columns:
            s = df[col].dropna()
            wknd = int((s.index.day_of_week >= 5).sum())
            if wknd > 0:
                warns.append(f"[AUDIT WARN] {col} 含 {wknd} 条周末行，建议清理")
            ret = s[s.index.day_of_week < 5].pct_change().abs()
            bad = ret[ret > 0.05]
            if not bad.empty:
                warns.append(f"[AUDIT WARN] {col} 存在 >5% 异常波动（最新 {bad.iloc[-1]*100:.2f}% @ {bad.index[-1].strftime('%Y-%m-%d')}）")

    # 3. 月频 US_M2 断档检测（最大间隔 >45天）
    if "US_M2" in df.columns:
        s = df["US_M2"].dropna()
        if len(s) > 10:
            max_gap = int(s.index.to_series().diff().dt.days.max())
            if max_gap > 45:
                warns.append(f"[AUDIT WARN] US_M2 历史最大断档 {max_gap} 天（有效点 {len(s)}），建议执行 force_full_cols=['US_M2']")

    # 4. 关键宏观点新鲜度检测（相对 NDX 最新日期滞后 >10 自然日告警）
    if "NDX" in df.columns and df["NDX"].notna().any():
        ref_dt = df["NDX"].dropna().index.max()
        for col in ["T10YIE", "DGS10", "REAL10Y", "DXY", "GOLD", "OIL"]:
            if col in df.columns and df[col].notna().any():
                lag_days = (ref_dt - df[col].dropna().index.max()).days
                if lag_days > 10:
                    warns.append(f"[AUDIT WARN] {col} 停更滞后 {lag_days} 天（最新 {df[col].dropna().index.max().strftime('%Y-%m-%d')}）")

    if not warns:
        warns.append("[AUDIT OK] 核心行情、汇率、US_M2 与关键宏观指标均通过完整性与跳变校验")
    return warns


def audit_domestic_df(df: pd.DataFrame) -> List[str]:
    """国内底表增量更新后的自动化数据质量门禁。"""
    warns: List[str] = []
    # 1. 核心权益指数/ETF & 十年国债ETF 单日跳变检测（防换码/除权拼接异常；兼容2015东财前复权最大12.8%）
    for col, thresh in [("HS300_CLOSE", 0.15), ("ETF510300_CLOSE", 0.15), ("ETF511260_CLOSE", 0.035)]:
        if col not in df.columns or not df[col].notna().any():
            warns.append(f"[AUDIT WARN] 缺失核心行情列 {col}")
            continue
        s = df[col].dropna()
        ret = s.pct_change().abs()
        bad = ret[ret > thresh]
        if not bad.empty:
            warns.append(f"[AUDIT WARN] {col} 存在异常单日跳变 {bad.iloc[-1]*100:.2f}% @ {bad.index[-1].strftime('%Y-%m-%d')}")

    ref_dt = df["HS300_CLOSE"].dropna().index.max() if ("HS300_CLOSE" in df.columns and df["HS300_CLOSE"].notna().any()) else None

    # 2. 中国10Y国债收益率（中债登）完整性与合理区间检测
    if "CN10Y" not in df.columns or not df["CN10Y"].notna().any():
        warns.append("[AUDIT WARN] 缺失 CN10Y 列")
    else:
        s10 = df["CN10Y"].dropna()
        if s10.index.min() > pd.Timestamp("2014-12-31"):
            warns.append(f"[AUDIT WARN] CN10Y 起始日 {s10.index.min().strftime('%Y-%m-%d')} 晚于 2014-12-31，2015年初中美利差将缺预热期")
        if float(s10.min()) < 0.5 or float(s10.max()) > 8.0:
            warns.append(f"[AUDIT WARN] CN10Y 存在异常量纲/越界值 [{s10.min():.3f}, {s10.max():.3f}]")
        if ref_dt is not None:
            lag10 = (ref_dt - s10.index.max()).days
            if lag10 > 10:
                warns.append(f"[AUDIT WARN] CN10Y 停更滞后 {lag10} 天（最新 {s10.index.max().strftime('%Y-%m-%d')}）")

    # 3. 月频 CN_M1_YOY（+45d 滞后）断档与新鲜度检测
    if "CN_M1_YOY" not in df.columns or not df["CN_M1_YOY"].notna().any():
        warns.append("[AUDIT WARN] 缺失 CN_M1_YOY 列（中国M1同比）")
    else:
        sm1 = df["CN_M1_YOY"].dropna()
        if len(sm1) < 140:
            warns.append(f"[AUDIT WARN] CN_M1_YOY 有效月频点仅 {len(sm1)} 条（建议覆盖 2012 至今）")
        if len(sm1) > 10:
            max_gap = int(sm1.index.to_series().diff().dt.days.max())
            if max_gap > 45:
                warns.append(f"[AUDIT WARN] CN_M1_YOY 历史最大断档 {max_gap} 天")
        if ref_dt is not None:
            lag_m1 = (ref_dt - sm1.index.max()).days
            if lag_m1 > 45:
                warns.append(f"[AUDIT WARN] CN_M1_YOY 停更滞后 {lag_m1} 天（最新 {sm1.index.max().strftime('%Y-%m-%d')}）")

    # 4. 期指、成交额与十年国债ETF新鲜度检测
    if ref_dt is not None:
        for col in ["IF_MAIN_CLOSE", "HS300_AMT", "ETF511260_CLOSE"]:
            if col in df.columns and df[col].notna().any():
                lag = (ref_dt - df[col].dropna().index.max()).days
                if lag > 7:
                    warns.append(f"[AUDIT WARN] {col} 滞后 {lag} 天（最新 {df[col].dropna().index.max().strftime('%Y-%m-%d')}）")

    if not warns:
        warns.append("[AUDIT OK] 国内核心行情、ETF511260、CN10Y 与 CN_M1_YOY(+45d) 均通过完整性与跳变校验")
    return warns
