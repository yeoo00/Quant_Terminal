/* ==================== Strategy Resolver, Wave/Change Analyzer & Scientific Math ==================== */
(function (global) {
  "use strict";

  const MACRO_KEYS = ["CSI300_ETF", "NDX", "GOLD", "OIL"];
  const ROT_KEYS = ["CN_ROTATION", "US_ROTATION"];
  const ALL_KEYS = ["CSI300_ETF", "NDX", "GOLD", "OIL", "PORTFOLIO", "CN_ROTATION", "US_ROTATION"];

  const SHORT_LABEL = {
    CSI300_ETF: "A股 510300",
    NDX: "纳指 NDX",
    GOLD: "黄金 GC=F",
    OIL: "原油 WTI",
    PORTFOLIO: "组合总控",
    CN_ROTATION: "A股轮动",
    US_ROTATION: "美股轮动",
  };

  const POS_BANDS = {
    1: { fillDark: "rgba(56, 189, 248, 0.08)", fillLight: "rgba(37, 99, 235, 0.06)", solid: "#38bdf8", label: "轻仓 ≤25%" },
    2: { fillDark: "rgba(245, 166, 35, 0.09)", fillLight: "rgba(217, 119, 6, 0.07)", solid: "#f5a623", label: "试探/减半 35~50%" },
    3: { fillDark: "rgba(251, 146, 60, 0.10)", fillLight: "rgba(234, 88, 12, 0.08)", solid: "#fb923c", label: "中仓 55~75%" },
    4: { fillDark: "rgba(244, 114, 182, 0.10)", fillLight: "rgba(219, 39, 119, 0.07)", solid: "#f472b6", label: "重仓 76~95%" },
    5: { fillDark: "rgba(240, 68, 82, 0.10)", fillLight: "rgba(217, 45, 58, 0.075)", solid: "#f04452", label: "满仓 100%" },
  };

  function posBandId(p) {
    if (!p || p <= 0) return 0;
    if (p <= 25) return 1;
    if (p <= 52) return 2;
    if (p <= 75) return 3;
    if (p < 96) return 4;
    return 5;
  }

  function posFineLabel(p) {
    if (!p || p <= 0) return { label: "空仓", color: "var(--down)" };
    if (p <= 38) return { label: "试探建仓", color: "var(--gold)" };
    if (p <= 55) return { label: "半仓/防反", color: "var(--orange)" };
    if (p < 96) return { label: "渐进加仓", color: "var(--up)" };
    return { label: "满仓持有", color: "var(--up)" };
  }

  function fmtPrice(v, fallbackDec) {
    if (v === null || v === undefined || !isFinite(v)) return "—";
    const abs = Math.abs(v);
    if (fallbackDec != null) return v.toFixed(fallbackDec);
    if (abs >= 1000) return v.toFixed(1);
    if (abs >= 20) return v.toFixed(2);
    return v.toFixed(3);
  }

  function fmtSigned(v, dec = 2, suffix = "") {
    if (v === null || v === undefined || !isFinite(v)) return "—";
    return (v >= 0 ? "+" : "") + v.toFixed(dec) + suffix;
  }

  const PORT_IDLE_ORDER = ["bond100", "bond50", "short", "cash0"];
  const PORT_IDLE_META = {
    bond100: { short: "100%十年债", btn: "闲置:100%十年债", tag: "100%十年债(≥MA60)", ratio: 1.0, shortApr: 1.5, desc: "511260 ≥ MA60 闲置全配十年国债，跌破退回 1.5% 短债" },
    bond50:  { short: "50%十年债",  btn: "闲置:50%十年债",  tag: "50%十年债+50%短债", ratio: 0.5, shortApr: 1.5, desc: "511260 ≥ MA60 闲置一半配十年债 + 一半停泊短债" },
    short:   { short: "1.5%短债",   btn: "闲置:1.5%短债",   tag: "+1.5%短债",         ratio: 0.0, shortApr: 1.5, desc: "闲置资金 100% 停泊 511360/SGOV 短债（按 1.5% 计息）" },
    cash0:   { short: "0%现金",     btn: "闲置:0%现金",     tag: "0%现金对照",        ratio: 0.0, shortApr: 0.0, desc: "纯风险资产收益，闲置现金按 0% 计息" },
  };

  function defaultPref(assetKey) {
    // 19-year optimal desktop defaults: 渐进建仓 ON + 防接飞刀 ON; Portfolio default = rank756 + 100%十年国债 + <5%缓冲带
    return {
      engine: assetKey === "PORTFOLIO" ? "rank756" : "smart",
      staged: true,
      ma20: true,
      dz: false,
      volMode: false,
      idleMode: "bond100",
      portBuf: true,
    };
  }

  function resolveEngineSlice(data, assetKey, pref) {
    const a = data.assets[assetKey];
    const p = Object.assign(defaultPref(assetKey), pref || {});
    const defEng = assetKey === "PORTFOLIO" && a.engines && a.engines.rank756 ? "rank756" : "smart";
    const engKey = (a.engines && a.engines[p.engine]) ? p.engine : defEng;
    const e = a.engines[engKey];

    let suf = "";
    if (p.ma20 && (e["pos_ma20"] || e["pos_ma20_st"])) suf += "_ma20";
    if (p.staged && (e["pos" + suf + "_st"])) suf += "_st";
    if (p.dz && e["pos" + suf + "_dz"]) suf += "_dz";

    const isPort = Boolean(a.is_portfolio);
    if (isPort) {
      const isBH = engKey === "binary";
      const useBuf = !isBH && Boolean(p.portBuf) && Array.isArray(e["pos_buf" + suf]);
      const bufTag = useBuf ? "_buf" : "";
      const imKey = isBH ? "cash0" : (PORT_IDLE_META[p.idleMode] ? p.idleMode : "bond100");
      const imMap = { cash0: "", short: "_vt", bond50: "_b50", bond100: "_b100" };
      const imSuf = imMap[imKey] || "";
      const pos = e["pos" + bufTag + suf] || e["pos" + suf] || e.pos || a.pos || [];
      const holdings = e["holdings" + bufTag + suf] || e["holdings" + suf] || e.holdings || null;
      const nav = e["nav" + imSuf + bufTag + suf] || e["nav" + imSuf + suf] || e["nav" + suf] || e.nav || null;
      const bt = e["backtest" + imSuf + bufTag + suf] || e["backtest" + imSuf + suf] || e["backtest" + suf] || e.backtest || a.backtest;
      const imMeta = PORT_IDLE_META[imKey] || PORT_IDLE_META.cash0;
      const score = e.score || a.score || [];
      const mainPrice = nav || a.price;
      return {
        engKey,
        label: e.label || engKey,
        enter: e.enter != null ? e.enter : 55,
        exit: e.exit != null ? e.exit : 45,
        isStaged: suf.includes("_st"),
        isMa20: suf.includes("_ma20"),
        isDz: suf.includes("_dz"),
        isVt: imKey !== "cash0",
        idleMode: imKey,
        idleMeta: imMeta,
        bondRatio: isBH ? 0.0 : imMeta.ratio,
        isBuf: useBuf,
        hasDz: Boolean(e["pos_st_dz"] || e["pos_dz"] || e["pos_ma20_st_dz"]),
        score,
        pos,
        posRaw: pos,
        posVt: pos,
        posOther: pos,
        stopPx: null,
        stopState: null,
        nav,
        holdings,
        bt,
        mainPrice,
        pref: p,
        cacheKey: `${assetKey}|${engKey}|${suf}|${imKey}|${useBuf ? 1 : 0}`,
      };
    }

    const rawPos = e["pos" + suf] || e.pos || a.pos || [];
    const rawPosVt = e["pos_vt" + suf] || e.pos_vt || a.pos_vt || rawPos;
    const useVt = Boolean(p.volMode && rawPosVt && rawPosVt.length);

    const pos = useVt ? rawPosVt : rawPos;
    const posOther = useVt ? rawPos : rawPosVt;
    const stopPx = e["stop_px" + suf] || e.stop_px || null;
    const stopState = e["stop_state" + suf] || e.stop_state || null;
    const nav = e["nav" + suf] || e.nav || null;
    const holdings = e["holdings" + suf] || e.holdings || null;
    const bt = (useVt && (e["backtest_vt" + suf] || e.backtest_vt))
      ? (e["backtest_vt" + suf] || e.backtest_vt)
      : (e["backtest" + suf] || e.backtest || a.backtest);
    const score = e.score || a.score || [];
    const mainPrice = (a.is_rotation && nav) ? nav : a.price;

    return {
      engKey,
      label: e.label || engKey,
      enter: e.enter != null ? e.enter : 55,
      exit: e.exit != null ? e.exit : 45,
      isStaged: suf.includes("_st"),
      isMa20: suf.includes("_ma20"),
      isDz: suf.includes("_dz"),
      isVt: useVt,
      idleMode: "cash0",
      idleMeta: PORT_IDLE_META.cash0,
      bondRatio: 0.0,
      isBuf: false,
      hasDz: Boolean(e["pos_st_dz"] || e["pos_dz"] || e["pos_ma20_st_dz"]),
      score,
      pos,
      posRaw: rawPos,
      posVt: rawPosVt,
      posOther,
      stopPx,
      stopState,
      nav,
      holdings,
      bt,
      mainPrice,
      pref: p,
      cacheKey: `${assetKey}|${engKey}|${suf}|${useVt ? 1 : 0}`,
    };
  }

  /* ISO Week helper: locate previous week's last trading day for live rebalance diff */
  function _isoWeekKey(dateStr) {
    if (!dateStr || dateStr.length < 10) return "";
    const parts = dateStr.split("-");
    const d = new Date(Date.UTC(+parts[0], +parts[1] - 1, +parts[2]));
    const dayNum = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
    return d.getUTCFullYear() + "-W" + String(weekNo).padStart(2, "0");
  }

  function findPrevWeekIdx(dates, idx) {
    if (!dates || idx <= 0) return -1;
    const curWk = _isoWeekKey(dates[idx]);
    for (let i = idx - 1; i >= 0; i--) {
      if (_isoWeekKey(dates[i]) !== curWk) return i;
    }
    return -1;
  }

  const _dateMapCache = new WeakMap();
  function getDateMap(asset) {
    if (_dateMapCache.has(asset)) return _dateMapCache.get(asset);
    const m = new Map();
    const dates = asset.dates || [];
    for (let i = 0; i < dates.length; i++) m.set(dates[i], i);
    _dateMapCache.set(asset, m);
    return m;
  }

  function parseHoldings(str, rot) {
    if (!str || !rot || !rot.sector_shorts) return [];
    return str.split(",").filter(Boolean).map((part) => {
      const [idxStr, wtStr] = part.split(":");
      const idx = parseInt(idxStr, 10);
      return {
        idx,
        key: (rot.sector_keys && rot.sector_keys[idx]) || String(idx),
        name: rot.sector_shorts[idx] || ("#" + idx),
        etf: (rot.sector_etfs && rot.sector_etfs[idx]) || "",
        wt: parseFloat(wtStr) || 0,
      };
    });
  }

  function getConsecScoreDrop(scArr, idx) {
    if (!scArr || idx < 1) return { days: 0, delta: "0.0" };
    let days = 0;
    let k = idx;
    while (k > 0 && scArr[k] != null && scArr[k - 1] != null && scArr[k] < scArr[k - 1]) {
      days++;
      k--;
    }
    const delta = days > 0 ? (scArr[idx] - scArr[idx - days]).toFixed(1) : "0.0";
    return { days, delta };
  }

  function getObservableScore(o, engKey, idx, isPinned) {
    const okVal = (isPinned && Array.isArray(o.ok_series))
      ? o.ok_series[idx]
      : (o.ok ? 1 : 0);
    const r756 = Array.isArray(o.rank756_series) ? o.rank756_series[idx] : null;
    const soft = Array.isArray(o.soft_series) ? o.soft_series[idx] : null;
    const r504 = Array.isArray(o.rank_series) ? o.rank_series[idx] : null;
    let score = null;
    if (engKey === "consensus" || engKey === "vote23") {
      const vals = [r756, soft, okVal === 1 ? 100 : (okVal === 0 ? 0 : null)].filter((x) => x != null && isFinite(x));
      score = vals.length ? Math.round(vals.reduce((acc, x) => acc + x, 0) / vals.length) : null;
    } else if (engKey === "soft") {
      score = soft;
    } else if (engKey === "rank504") {
      score = r504;
    } else if (engKey === "binary") {
      score = o.aux_only
        ? (r756 != null ? r756 : (okVal === 1 ? 100 : (okVal === 0 ? 0 : null)))
        : (okVal === 1 ? 100 : (okVal === 0 ? 0 : null));
    } else {
      score = r756;
    }
    if (score == null && r756 != null) score = r756;
    return { score, okVal, r756, soft };
  }

  /* ==================== Exact Desktop Parity: Waves & Position Changes ==================== */
  const _waveCache = new Map();

  function analyzeWavesAndChanges(a, s, assetKey) {
    const key = s.cacheKey + "|" + a.dates.length;
    if (_waveCache.has(key)) return _waveCache.get(key);

    const posArr = s.pos || [];
    const stopArr = s.stopPx || [];
    const stopStArr = s.stopState || [];
    const mainPx = s.mainPrice;
    const n = a.dates.length;
    const waves = [];
    const changes = [];
    const changeByIdx = {};

    let i = 0;
    while (i < n) {
      if ((posArr[i] || 0) > 0) {
        const startIdx = i;
        let j = i;
        while (j + 1 < n && (posArr[j + 1] || 0) > 0) j++;
        const endIdx = j;
        const isOpen = endIdx === n - 1;
        let eq = 1.0;
        if (a.is_rotation) {
          const pS = mainPx[startIdx];
          const pE = mainPx[Math.min(n - 1, endIdx + 1)];
          if (pS > 0 && pE > 0) eq = pE / pS;
        } else {
          for (let k = startIdx + 1; k <= Math.min(n - 1, endIdx + 1); k++) {
            if (a.price[k] > 0 && a.price[k - 1] > 0) {
              let r = a.price[k] / a.price[k - 1] - 1;
              if (assetKey === "OIL") r = Math.max(-0.30, Math.min(0.30, r));
              const wEff = (posArr[k - 1] || 0) / 100;
              const wPrev = k >= 2 ? ((posArr[k - 2] || 0) / 100) : 0;
              eq *= 1 + wEff * r - Math.abs(wEff - wPrev) * 0.001;
            }
          }
        }
        waves.push({
          startIdx,
          endIdx,
          isOpen,
          days: endIdx - startIdx + 1,
          retPct: (eq - 1) * 100,
          startDt: a.dates[startIdx],
          endDt: a.dates[endIdx],
        });
        i = endIdx + 1;
      } else {
        i++;
      }
    }

    for (let k = 1; k < n; k++) {
      const prevP = Math.round(posArr[k - 1] || 0);
      const newP = Math.round(posArr[k] || 0);
      if (newP === prevP) continue;
      const prevSt = stopStArr[k - 1] || 0;
      const newSt = stopStArr[k] || 0;
      let kind = "chg", shortTag = `${newP}%`, fullTag = `${prevP}%→${newP}%`, color = "#94a3b8", isUp = newP > prevP;
      if (prevP === 0 && newP > 0) {
        if (prevSt === 2 && newSt === 0) {
          kind = "unlock"; shortTag = `解锁${newP}%`; fullTag = `止损解锁 0%→${newP}%`; color = "#38bdf8";
        } else if (newP < 50) {
          kind = "open"; shortTag = `试${newP}%`; fullTag = `试探建仓 0%→${newP}%`; color = "#f5a623";
        } else {
          kind = "open"; shortTag = `买${newP}%`; fullTag = `建仓 0%→${newP}%`; color = "#f04452";
        }
      } else if (prevP > 0 && newP > prevP) {
        kind = "add"; shortTag = `加${newP}%`;
        fullTag = (prevSt === 1 && newSt === 0) ? `止损解除 ${prevP}%→${newP}%` : `加仓 ${prevP}%→${newP}%`;
        color = "#f04452";
      } else if (prevP > 0 && newP === 0) {
        const sp = stopArr[k], px = a.price[k];
        const isStop = (newSt === 2) || (sp != null && px != null && px <= sp * 1.0005);
        kind = isStop ? "stop" : "exit";
        shortTag = isStop ? "止损0%" : "清仓";
        fullTag = isStop ? `二级硬止损 ${prevP}%→0%` : `周频清仓 ${prevP}%→0%`;
        color = isStop ? "#fb7185" : "#00b578";
      } else if (newSt === 1 && prevSt === 0) {
        kind = "stop_soft"; shortTag = `止减${newP}%`; fullTag = `一级止损减半 ${prevP}%→${newP}%`; color = "#fb923c";
      } else {
        kind = "trim"; shortTag = `减${newP}%`; fullTag = `风控减仓 ${prevP}%→${newP}%`; color = "#f5a623";
      }
      const ev = { idx: k, date: a.dates[k], prevP, newP, kind, shortTag, fullTag, color, isUp };
      changes.push(ev);
      changeByIdx[k] = ev;
    }

    const res = { waves, changes, changeByIdx };
    _waveCache.set(key, res);
    return res;
  }

  /* ==================== Exact Desktop Parity: 10-Metric Range Statistics ==================== */
  function computeRangeStats(a, s, assetKey, idxA, idxB, overrideSeries, overrideName) {
    const i1 = Math.max(0, Math.min(idxA, idxB));
    const i2 = Math.min(a.dates.length - 1, Math.max(idxA, idxB));
    const d1 = a.dates[i1], d2 = a.dates[i2];
    const pxArr = overrideSeries || s.mainPrice;
    const p1 = pxArr[i1], p2 = pxArr[i2];
    if (p1 == null || p2 == null) return null;

    const tradingDays = i2 - i1 + 1;
    const calDays = Math.max(1, Math.round((new Date(d2) - new Date(d1)) / 86400000) + 1);
    const chg = p2 - p1;
    const pct = (chg / Math.max(1e-9, p1)) * 100;

    let maxPx = -Infinity, minPx = Infinity, maxDt = d1, minDt = d1;
    let peak = -Infinity, maxDd = 0;
    const dailyRets = [];
    for (let i = i1; i <= i2; i++) {
      const p = pxArr[i];
      if (p == null) continue;
      if (p > maxPx) { maxPx = p; maxDt = a.dates[i]; }
      if (p < minPx) { minPx = p; minDt = a.dates[i]; }
      if (p > peak) peak = p;
      const dd = (p / Math.max(1e-9, peak) - 1) * 100;
      if (dd < maxDd) maxDd = dd;
      if (i > i1 && pxArr[i - 1] > 0) dailyRets.push(p / pxArr[i - 1] - 1);
    }
    const amp = ((maxPx - minPx) / Math.max(1e-9, p1)) * 100;
    let annVol = 0;
    if (dailyRets.length >= 2) {
      const meanR = dailyRets.reduce((acc, x) => acc + x, 0) / dailyRets.length;
      const varR = dailyRets.reduce((acc, x) => acc + (x - meanR) ** 2, 0) / (dailyRets.length - 1);
      annVol = Math.sqrt(varR * 252) * 100;
    }

    let stratEq = 1.0, holdDays = 0, validSc = 0, sumSc = 0;
    for (let i = i1; i <= i2; i++) {
      const posCur = (s.pos[i] || 0) / 100;
      if (posCur > 0) holdDays++;
      if (s.score[i] != null) { validSc++; sumSc += s.score[i]; }
      if (!a.is_rotation && i > i1 && a.price[i - 1] > 0 && a.price[i] != null) {
        let r = a.price[i] / a.price[i - 1] - 1;
        if (assetKey === "OIL") r = Math.max(-0.30, Math.min(0.30, r));
        const wEff = (s.pos[i - 1] || 0) / 100;
        const wPrev = i >= 2 ? ((s.pos[i - 2] || 0) / 100) : 0;
        stratEq *= 1 + wEff * r - Math.abs(wEff - wPrev) * 0.001;
      }
    }
    let stratPct = (stratEq - 1) * 100;
    let excessPct = stratPct - pct;
    if (a.is_rotation) {
      const navArr = s.mainPrice;
      const n1 = navArr[i1], n2 = navArr[i2];
      stratPct = (n1 > 0 && n2 != null) ? ((n2 / n1 - 1) * 100) : pct;
      const bn = (a.rotation && a.rotation.bench_nav) || [];
      const b1 = bn[i1], b2 = bn[i2];
      const bPct = (b1 > 0 && b2 != null) ? ((b2 / b1 - 1) * 100) : 0;
      excessPct = (overrideSeries ? pct : stratPct) - bPct;
    }

    return {
      i1, i2, d1, d2, p1, p2, chg, pct, tradingDays, calDays,
      maxPx, minPx, maxDt, minDt, amp, maxDd, annVol,
      stratPct, excessPct,
      holdRatio: (holdDays / Math.max(1, tradingDays)) * 100,
      avgScore: validSc ? sumSc / validSc : null,
      engLabel: s.isVt ? "15%波控" : s.label.split(" ")[0],
      overrideName: overrideName || null,
    };
  }

  /* ==================== Scientific Derived Indicators (MACD + Underwater Drawdown) ==================== */
  const _derivedCache = new Map();

  function getDerivedIndicators(a, s, assetKey) {
    const key = s.cacheKey + "|" + a.dates.length;
    if (_derivedCache.has(key)) return _derivedCache.get(key);

    const px = s.mainPrice;
    const n = px.length;

    // 1. MACD (12, 26, 9)
    const dif = new Array(n).fill(null);
    const dea = new Array(n).fill(null);
    const hist = new Array(n).fill(null);
    let ema12 = null, ema26 = null, ema9 = null;
    const k12 = 2 / 13, k26 = 2 / 27, k9 = 2 / 10;
    for (let i = 0; i < n; i++) {
      const v = px[i];
      if (v == null || !isFinite(v)) continue;
      ema12 = ema12 === null ? v : (v * k12 + ema12 * (1 - k12));
      ema26 = ema26 === null ? v : (v * k26 + ema26 * (1 - k26));
      const d = ema12 - ema26;
      ema9 = ema9 === null ? d : (d * k9 + ema9 * (1 - k9));
      dif[i] = d;
      dea[i] = ema9;
      hist[i] = (d - ema9) * 2;
    }

    // 2. Underwater Drawdown (Strategy vs Asset/Benchmark)
    const ddAsset = new Array(n).fill(0);
    const ddStrat = new Array(n).fill(0);
    const benchRef = (a.is_rotation && a.rotation && a.rotation.bench_nav) ? a.rotation.bench_nav : a.price;

    let pkA = -Infinity;
    for (let i = 0; i < n; i++) {
      const v = benchRef[i];
      if (v != null && v > 0) {
        if (v > pkA) pkA = v;
        ddAsset[i] = (v / pkA - 1) * 100;
      } else {
        ddAsset[i] = i > 0 ? ddAsset[i - 1] : 0;
      }
    }

    let eq = 1.0, pkS = 1.0;
    for (let i = 0; i < n; i++) {
      if (a.is_rotation && s.nav && s.nav[i] > 0) {
        eq = s.nav[i];
      } else if (i > 0 && a.price[i] > 0 && a.price[i - 1] > 0) {
        let r = a.price[i] / a.price[i - 1] - 1;
        if (assetKey === "OIL") r = Math.max(-0.30, Math.min(0.30, r));
        const wEff = (s.pos[i - 1] || 0) / 100;
        const wPrev = i >= 2 ? ((s.pos[i - 2] || 0) / 100) : 0;
        eq *= 1 + wEff * r - Math.abs(wEff - wPrev) * 0.001;
      }
      if (eq > pkS) pkS = eq;
      ddStrat[i] = (eq / pkS - 1) * 100;
    }

    const res = { dif, dea, hist, ddAsset, ddStrat };
    _derivedCache.set(key, res);
    return res;
  }

  /* ==================== Scientific Nice Numbers Tick Generator (Heckbert) ==================== */
  function niceNum(range, round) {
    const exp = Math.floor(Math.log10(Math.max(range, 1e-12)));
    const frac = range / Math.pow(10, exp);
    let niceFrac;
    if (round) {
      if (frac < 1.5) niceFrac = 1;
      else if (frac < 3) niceFrac = 2;
      else if (frac < 7) niceFrac = 5;
      else niceFrac = 10;
    } else {
      if (frac <= 1) niceFrac = 1;
      else if (frac <= 2) niceFrac = 2;
      else if (frac <= 5) niceFrac = 5;
      else niceFrac = 10;
    }
    return niceFrac * Math.pow(10, exp);
  }

  function computeNiceTicks(vmin, vmax, maxTicks, isLog) {
    if (!isFinite(vmin) || !isFinite(vmax) || vmax <= vmin) return [vmin || 0];
    if (isLog && vmin > 0 && vmax > 0) {
      const lmin = Math.log(vmin), lmax = Math.log(vmax);
      const count = Math.max(3, maxTicks || 5);
      const ticks = [];
      for (let i = 0; i < count; i++) {
        ticks.push(Math.exp(lmin + (lmax - lmin) * (i / (count - 1))));
      }
      return ticks;
    }
    const range = niceNum(vmax - vmin, false);
    const step = niceNum(range / Math.max(2, (maxTicks || 5) - 1), true);
    const start = Math.ceil(vmin / step) * step;
    const ticks = [];
    for (let v = start; v <= vmax + step * 0.001; v += step) {
      ticks.push(Number(v.toPrecision(10)));
      if (ticks.length > 10) break;
    }
    return ticks.length ? ticks : [vmin, (vmin + vmax) / 2, vmax];
  }

  function clearCaches() {
    _waveCache.clear();
    _derivedCache.clear();
  }

  global.QTEngine = {
    MACRO_KEYS,
    ROT_KEYS,
    ALL_KEYS,
    SHORT_LABEL,
    POS_BANDS,
    PORT_IDLE_ORDER,
    PORT_IDLE_META,
    posBandId,
    posFineLabel,
    fmtPrice,
    fmtSigned,
    defaultPref,
    resolveEngineSlice,
    parseHoldings,
    findPrevWeekIdx,
    getDateMap,
    getConsecScoreDrop,
    getObservableScore,
    analyzeWavesAndChanges,
    computeRangeStats,
    getDerivedIndicators,
    computeNiceTicks,
    clearCaches,
  };
})(window);
