/* ==================== Quant Terminal Pro v5.5 Main Application Controller ==================== */
(function (global) {
  "use strict";

  const CFG = global.__QT_MOBILE_CONFIG__ || {
    buildTime: "",
    defaultPagesUrl: "",
    defaultRepo: "",
    defaultBranch: "gh-pages",
  };

  const S = global.QTStorage;
  const E = global.QTEngine;
  const C = global.QTCharts;
  const G = global.QTGestures;
  const SAT = global.QTSatellite;

  const SUB_POOL = ["score", "pos", "dd", "macd", "rsi", "bias"];
  const SUB_LABEL = {
    score: "宏观综合分",
    pos: "建议仓位 & 波控",
    dd: "水下回撤对比",
    macd: "MACD (12,26,9)",
    rsi: "RSI (14)",
    bias: "乖离率 BIAS(20)",
  };

  // Persistent UI & Strategy Preferences
  let UI = Object.assign({
    theme: "dark",       // dark | light
    colorMode: "cn",     // cn | us
    subCount: 2,         // 1 | 2
    sub1: "score",
    sub2: "pos",
    portRelPct: true,    // Default ON: left-edge 0% normalized return for live tracking
    overlays: {
      ma20: true,
      ma60: true,
      stop: true,
      zone: true,
      waves: true,
      signals: true,
      peaks: true,
      colorLine: false,
      logScale: false,
    },
  }, S.loadJsonLS(S.LS.UI, {}));
  UI.overlays = Object.assign(
    { ma20: true, ma60: true, stop: true, zone: true, waves: true, signals: true, peaks: true, colorLine: false, logScale: false },
    UI.overlays || {}
  );

  let PREFS = S.loadJsonLS(S.LS.PREFS, {});
  let DRAWINGS = S.loadDrawings();
  let liveCapitalWan = localStorage.getItem(S.LS.LIVE_CAP) || "";

  function saveUI() { S.saveJsonLS(S.LS.UI, UI); }
  function savePrefs() { S.saveJsonLS(S.LS.PREFS, PREFS); }
  function getPref(key) {
    if (!PREFS[key]) PREFS[key] = E.defaultPref(key);
    return PREFS[key];
  }

  // Runtime State
  let DATA = null;
  let curTab = "home";
  let curAsset = "CSI300_ETF";
  let curSeg = "radar";
  let viewDays = 252;
  let portDays = 756;
  let wlSort = { key: "default", dir: -1 };
  let drawBarOpen = false;
  let curTool = "crosshair";
  let pendingDrawing = null;
  let rangeSel = null;
  let mainScale = null;
  let fsOpen = false;
  let fsRotated = false;
  let lastSyncDiag = [];
  let subSyncTimer = null;

  // Interactive Factor Detail Sheet State
  let facSheet = { idx: -1, days: 504, activeIdx: -1, map: null };

  const chartState = {
    market: { start: 0, end: 0, crossIdx: -1, crossLocked: false },
    port: { start: 0, end: 0, crossIdx: -1, crossLocked: false },
  };

  // Satellite State
  let satMarket = "CN_ROTATION";
  let satView = "quad"; // quad | sectors | nav
  let satScope = "focus"; // focus | all
  let satTrail = 20;
  let satShowLabels = true;
  let satSelectedIdx = -1;
  let satDateOffset = 0; // 0 = latest, negative = days back
  let satHitBubbles = [];
  let satPlayTimer = null;

  /* ==================== Theme & Capacitor StatusBar Sync ==================== */
  function applyTheme() {
    document.documentElement.setAttribute("data-theme", UI.theme);
    document.documentElement.setAttribute("data-color-mode", UI.colorMode);
    C.invalidateThemeCache();
    const bgHex = UI.theme === "light" ? "#f3f5f8" : "#080b11";
    const meta = document.getElementById("metaThemeColor");
    if (meta) meta.setAttribute("content", bgHex);

    const icon = document.getElementById("themeIcon");
    if (icon) {
      icon.innerHTML = UI.theme === "light"
        ? '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>'
        : '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/>';
    }
    if (global.Capacitor && global.Capacitor.Plugins && global.Capacitor.Plugins.StatusBar) {
      try {
        const sb = global.Capacitor.Plugins.StatusBar;
        sb.setBackgroundColor({ color: bgHex });
        sb.setStyle({ style: UI.theme === "light" ? "LIGHT" : "DARK" });
      } catch {}
    }
  }

  /* ==================== Toast ==================== */
  function showToast(msg) {
    const el = document.getElementById("toastBox");
    el.textContent = msg;
    el.style.display = "block";
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.style.display = "none"; }, 2600);
  }

  /* ==================== Header ==================== */
  function renderHeader() {
    const m = DATA.meta || {};
    document.getElementById("hdrDate").textContent = `A股 ${m.domestic_last || "-"} · 海外 ${m.overseas_last || "-"}`;
    const dot = document.getElementById("freshDot");
    const fs = m.fresh_summary || { ok: true, stale: 0, warn: 0 };
    dot.className = "fresh-dot " + (fs.stale > 0 ? "stale" : (fs.warn > 0 ? "warn" : "ok"));
  }

  /* ==================== PAGE 1: HOME ==================== */
  function renderHome() {
    const m = DATA.meta || {};
    const al = m.alerts || {};
    document.getElementById("homeAlertSlot").innerHTML = al.blackswan_lock
      ? `<div class="alert-banner"><svg class="ic" style="color:var(--up);margin-top:1px;" viewBox="0 0 24 24"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><path d="M12 9v4M12 17h.01"/></svg><div><b>美元流动性黑天鹅双红灯锁定</b>：SOFR-IORB=${al.sofr_iorb_bp}bp，CCC利差=${al.ccc_chg60}，风险资产上限压至 50%（黄金豁免）。</div></div>`
      : "";

    // Portfolio Hero Card with Sparkline
    const p = DATA.assets.PORTFOLIO;
    const ps = E.resolveEngineSlice(DATA, "PORTFOLIO", getPref("PORTFOLIO"));
    const pn = p.dates.length;
    const curNav = ps.nav ? ps.nav[pn - 1] : p.latest.price;
    const prevNav = ps.nav && pn > 1 ? ps.nav[pn - 2] : curNav;
    const chg1d = prevNav ? ((curNav / prevNav - 1) * 100) : (p.latest.chg1d || 0);
    const curPos = Math.round(ps.pos[pn - 1] || 0);
    const idle = Math.max(0, 100 - curPos);
    const hList = E.parseHoldings(ps.holdings ? ps.holdings[pn - 1] : "", p.rotation);
    const oosCagr = ps.bt && ps.bt.OOS ? ps.bt.OOS.cagr : null;
    const colors = ["#f04452", "#3b82f6", "#f5a623", "#00b578"];

    document.getElementById("homePortfolioHero").innerHTML = `
      <div class="hero-top">
        <span class="hero-title">跨市场 4 标的组合总控</span>
        <span class="hero-pill">${ps.label.split(" ")[0]} ›</span>
      </div>
      <div class="hero-mid">
        <div>
          <div class="hero-big num ${curPos > 0 ? "up" : "muted"}">${curPos}%</div>
          <div class="hero-lbl">当前建议总仓位</div>
        </div>
        <div>
          <div class="num" style="font-size:17px;font-weight:700;">${curNav.toFixed(3)}</div>
          <div class="hero-lbl num ${chg1d >= 0 ? "up" : "down"}">${E.fmtSigned(chg1d, 2, "%")} · OOS ${oosCagr !== null ? E.fmtSigned(oosCagr, 1, "%") : "-"}</div>
        </div>
        <canvas class="hero-spark" id="heroSparkCanvas"></canvas>
      </div>
      <div class="hero-bar">
        ${hList.map((h, i) => `<div class="hero-bar-seg" style="width:${h.wt}%;background:${colors[i % colors.length]};"></div>`).join("")}
        <div class="hero-bar-seg" style="width:${idle}%;background:var(--border-strong);"></div>
      </div>
      <div class="hero-alloc">
        ${hList.map((h, i) => `<span class="alloc-tag"><span class="dot-c" style="background:${colors[i % colors.length]};"></span>${h.name} <b class="num">${h.wt}%</b></span>`).join("")}
        <span class="alloc-tag"><span class="dot-c" style="background:var(--dim);"></span>短债/现金 <b class="num">${idle}%</b></span>
      </div>
    `;

    // Sortable Macro Watchlist with 60D Sparklines
    document.getElementById("sortChgInd").textContent = wlSort.key === "chg" ? (wlSort.dir > 0 ? "↑" : "↓") : "";
    document.getElementById("sortPosInd").textContent = wlSort.key === "pos" ? (wlSort.dir > 0 ? "↑" : "↓") : "";

    const rows = E.MACRO_KEYS.map((k) => {
      const a = DATA.assets[k];
      const s = E.resolveEngineSlice(DATA, k, getPref(k));
      const n = a.dates.length;
      const px = a.price[n - 1];
      const chg = a.latest.chg1d || 0;
      const sc = s.score[n - 1] || 0;
      const pos = Math.round(s.pos[n - 1] || 0);
      const st = s.stopState ? s.stopState[n - 1] : 0;
      const drop = E.getConsecScoreDrop(s.score, n - 1);
      return { k, a, s, n, px, chg, sc, pos, st, drop5: pos > 0 && drop.days >= 5 };
    });

    if (wlSort.key === "chg") rows.sort((x, y) => (x.chg - y.chg) * wlSort.dir);
    else if (wlSort.key === "pos") rows.sort((x, y) => ((x.pos - y.pos) || (x.sc - y.sc)) * wlSort.dir);

    document.getElementById("wlMacroList").innerHTML = rows.map((r) => {
      const scCol = r.sc >= r.s.enter ? "var(--up)" : (r.sc <= r.s.exit ? "var(--down)" : "var(--gold)");
      return `
        <div class="wl-row" onclick="QTApp.openAsset('${r.k}')">
          <div>
            <div class="wl-name">
              <span>${E.SHORT_LABEL[r.k]}</span>
              ${r.st === 1 ? '<span class="micro-tag danger">一级减半</span>' : (r.st === 2 ? '<span class="micro-tag danger">止损锁</span>' : "")}
              ${r.drop5 ? '<span class="micro-tag">降分</span>' : ""}
            </div>
            <div class="wl-code mono">${r.a.code}</div>
          </div>
          <div><canvas class="wl-spark" id="wlSpark_${r.k}"></canvas></div>
          <div class="wl-px-col">
            <div class="wl-px num ${r.chg >= 0 ? "up" : "down"}">${E.fmtPrice(r.px)}</div>
            <span class="wl-chg num ${r.chg >= 0 ? "up" : "down"}">${E.fmtSigned(r.chg, 2, "%")}</span>
          </div>
          <div class="wl-pos-col">
            <div class="wl-pos num ${r.pos > 0 ? "up" : "muted"}">${r.pos}%</div>
            <div class="wl-sc-txt mono">${r.sc.toFixed(1)}分</div>
            <div class="sc-ruler">
              <div class="sc-ruler-fill" style="width:${Math.min(100, Math.max(0, r.sc))}%;background:${scCol};"></div>
              <span class="sc-ruler-tick" style="left:45%;"></span>
              <span class="sc-ruler-tick" style="left:55%;"></span>
            </div>
          </div>
        </div>
      `;
    }).join("");

    // Dual Rotation Quick Cards
    document.getElementById("wlRotGrid").innerHTML = E.ROT_KEYS.map((k) => {
      const a = DATA.assets[k];
      const s = E.resolveEngineSlice(DATA, k, getPref(k));
      const n = a.dates.length;
      const pos = Math.round(s.pos[n - 1] || 0);
      const hList = E.parseHoldings(s.holdings ? s.holdings[n - 1] : "", a.rotation);
      const holdTxt = hList.length ? hList.map((h) => `${h.name} ${h.wt}%`).join(" · ") : "宏观总阀关闭 · 空仓观望";
      return `
        <div class="rot-mini-card" onclick="QTApp.openSatellite('${k}')">
          <div class="rot-mini-top">
            <span class="rot-mini-name">${E.SHORT_LABEL[k]}</span>
            <span class="rot-mini-pos num ${pos > 0 ? "up" : "muted"}">${pos}%</span>
          </div>
          <div class="rot-mini-holds">${holdTxt}</div>
          <div class="rot-mini-foot mono">
            <span>${a.code}</span>
            <span class="accent">卫星图 ›</span>
          </div>
        </div>
      `;
    }).join("");

    // Paint Sparklines after DOM layout
    requestAnimationFrame(() => {
      const navArr = (ps.nav || p.price).slice(-60);
      C.drawSparkline(document.getElementById("heroSparkCanvas"), navArr, { w: 96, h: 42, area: true, endDot: true });
      rows.forEach((r) => {
        const subPx = r.a.price.slice(-60);
        const subPos = r.s.pos.slice(-60);
        C.drawSparkline(document.getElementById("wlSpark_" + r.k), subPx, { w: 64, h: 28, posArr: subPos, endDot: true });
      });
    });
  }

  /* ==================== PAGE 2: MARKET TERMINAL ==================== */
  function getActiveIdx(a) {
    const st = chartState.market;
    const n = a.dates.length;
    if (st.crossLocked && st.crossIdx >= 0 && st.crossIdx < n) return st.crossIdx;
    return n - 1;
  }

  function countActiveStratRules(pref) {
    let c = 0;
    if (pref.staged) c++;
    if (pref.ma20) c++;
    if (pref.dz) c++;
    if (pref.volMode) c++;
    return c;
  }

  function renderMarketPage(resetViewport) {
    const a = DATA.assets[curAsset];
    const pref = getPref(curAsset);
    const s = E.resolveEngineSlice(DATA, curAsset, pref);
    const n = a.dates.length;

    // Header title & strategy badge
    document.getElementById("mktTitleName").textContent = E.SHORT_LABEL[curAsset];
    document.getElementById("mktTitleCode").textContent = `${a.code} · ${s.label.split(" ")[0]}`;
    document.getElementById("stratBadgeCnt").textContent = String(countActiveStratRules(pref));
    const relBtn = document.getElementById("btnMktRelPct");
    if (relBtn) {
      relBtn.style.display = a.is_rotation ? "inline-flex" : "none";
      relBtn.textContent = UI.portRelPct ? "区间%" : "净值";
      relBtn.classList.toggle("on", UI.portRelPct);
    }
    document.getElementById("btnLogScale").classList.toggle("on", UI.overlays.logScale);
    document.getElementById("btnSubCount").textContent = UI.subCount === 2 ? "双副图" : "单副图";
    document.getElementById("btnSubCount").classList.toggle("on", UI.subCount === 2);

    // Compact Quote Panel
    const idx = getActiveIdx(a);
    const px = s.mainPrice[idx];
    const prevPx = idx > 0 ? s.mainPrice[idx - 1] : px;
    const chg = prevPx ? ((px / prevPx - 1) * 100) : (a.latest.chg1d || 0);
    const diff = prevPx ? (px - prevPx) : 0;
    const sc = s.score[idx] != null ? s.score[idx] : 0;
    const pos = Math.round(s.pos[idx] || 0);
    const posOther = Math.round((s.posOther && s.posOther[idx]) || 0);
    const stopPx = s.stopPx ? s.stopPx[idx] : null;
    const st = s.stopState ? s.stopState[idx] : 0;
    const distStop = (stopPx && pos > 0 && px > 0) ? ((px / stopPx - 1) * 100) : null;
    const rsi = a.rsi14 && a.rsi14[idx] != null ? a.rsi14[idx] : null;
    const fine = E.posFineLabel(pos);
    const drop = E.getConsecScoreDrop(s.score, idx);

    document.getElementById("mktMiniPx").innerHTML = `<span class="${chg >= 0 ? "up" : "down"}">${E.fmtPrice(px)}</span>`;

    let statusText = fine.label + ` ${pos}%`;
    if (st === 1) statusText = "一级止损减半 (50%)";
    if (st === 2) statusText = "二级止损空仓锁定";

    document.getElementById("quotePanel").innerHTML = `
      <div class="qc-top">
        <div class="qc-price-col">
          <div class="qc-price num ${chg >= 0 ? "up" : "down"}">${E.fmtPrice(px)}</div>
          <div class="qc-sub-row num">
            <span class="${chg >= 0 ? "up" : "down"}">${E.fmtSigned(diff, px < 20 ? 3 : 2)} (${E.fmtSigned(chg, 2, "%")})</span>
            <span class="muted mono" style="font-size:10.5px;">${a.dates[idx]}${chartState.market.crossLocked ? " [定格]" : ""}</span>
          </div>
        </div>
        <div class="qc-grid">
          <div class="qc-kv"><span class="k">宏观分</span><span class="v num ${sc >= s.enter ? "up" : (sc <= s.exit ? "down" : "warn")}">${sc.toFixed(1)}</span></div>
          <div class="qc-kv"><span class="k">${s.isVt ? "15%波控" : "建议仓"}</span><span class="v num ${pos > 0 ? "up" : "muted"}">${pos}%</span></div>
          <div class="qc-kv"><span class="k">${s.isVt ? "原主仓" : "15%波控"}</span><span class="v num">${posOther}%</span></div>
          <div class="qc-kv"><span class="k">止损线</span><span class="v num">${stopPx && pos > 0 ? E.fmtPrice(stopPx) : "—"}</span></div>
          <div class="qc-kv"><span class="k">距止损</span><span class="v num ${distStop != null ? "up" : "muted"}">${distStop != null ? ("+" + distStop.toFixed(1) + "%") : "—"}</span></div>
          <div class="qc-kv"><span class="k">RSI(14)</span><span class="v num">${rsi != null ? rsi.toFixed(1) : "—"}</span></div>
        </div>
      </div>
      <div class="qc-status-strip">
        <span style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <span class="dot-c" style="background:${fine.color};"></span>
          <b>${statusText}</b>
          ${s.isVt ? '<span class="micro-tag info">15%波控模式</span>' : ""}
          ${pos > 0 && drop.days >= 5 ? `<span class="micro-tag">连降${drop.days}日 (${drop.delta})</span>` : ""}
          ${a.latest && a.latest.euphoria_tripped && !chartState.market.crossLocked ? '<span class="micro-tag danger">超买锁利</span>' : ""}
        </span>
        ${(a.is_rotation && !a.is_portfolio) ? `<button class="chip-btn on" onclick="QTApp.openSatellite('${curAsset}')">卫星图 ›</button>` : ""}
      </div>
    `;

    // Rich Annotation Layer Chips
    const annoDefs = [
      ["waves", "波段收益", "#f04452"],
      ["signals", "变仓信号", "#38bdf8"],
      ["zone", "持仓色带", "#fb7185"],
      ["ma20", a.is_rotation ? "等权基准" : "MA20", "#f5a623"],
      ...(!a.is_rotation ? [["ma60", "MA60", "#a78bfa"]] : []),
      ["stop", "止损线", "#f04452"],
      ["peaks", "极值高低", "#00b578"],
      ["colorLine", "涨跌彩线", "#22d3ee"],
    ];
    document.getElementById("annoBar").innerHTML = annoDefs.map(([k, lbl, col]) =>
      `<button class="anno-chip ${UI.overlays[k] ? "on" : ""}" onclick="QTApp.toggleOverlay('${k}')"><span class="anno-dot" style="background:${col};"></span>${lbl}</button>`
    ).join("");

    // Reset viewport if switching asset or initial load
    const stObj = chartState.market;
    if (resetViewport || stObj.end <= stObj.start || stObj.end >= n) {
      stObj.end = n - 1;
      stObj.start = Math.max(0, n - viewDays);
      stObj.crossIdx = -1;
      stObj.crossLocked = false;
      rangeSel = null;
      pendingDrawing = null;
    }

    updateSubVisibility();
    drawMarketCharts();
    renderMarketSubPanels();
  }

  function updateSubVisibility() {
    const show2 = UI.subCount === 2;
    document.getElementById("sub2Bar").style.display = show2 ? "flex" : "none";
    document.getElementById("subCanvas2").style.display = show2 ? "block" : "none";
  }

  function formatSubHeader(mode, a, s, derived, ci) {
    if (mode === "score") {
      const v = s.score[ci] != null ? s.score[ci].toFixed(1) : "—";
      return `<span><b class="accent">${SUB_LABEL[mode]}</b> · 多≥${s.enter} / 空≤${s.exit}</span><span class="sub-switch-hint">${v} ↻</span>`;
    }
    if (mode === "pos") {
      const p1 = Math.round(s.pos[ci] || 0);
      const p2 = Math.round((s.posOther && s.posOther[ci]) || 0);
      return `<span><b class="up">${s.isVt ? "15%波控实仓" : "建议仓位"}</b> &amp; <b style="color:var(--cyan);">${s.isVt ? "原主仓(虚线)" : "15%波控(虚线)"}</b></span><span class="sub-switch-hint">${p1}% / ${p2}% ↻</span>`;
    }
    if (mode === "dd") {
      const ds = (derived.ddStrat[ci] || 0).toFixed(1);
      const da = (derived.ddAsset[ci] || 0).toFixed(1);
      return `<span><b class="accent">水下回撤</b> · 策略(面) vs 标的(虚)</span><span class="sub-switch-hint">${ds}% / ${da}% ↻</span>`;
    }
    if (mode === "macd") {
      const d = derived.dif[ci], e = derived.dea[ci], h = derived.hist[ci];
      return `<span><b class="warn">MACD</b> DIF:${d != null ? E.fmtPrice(d) : "-"} DEA:${e != null ? E.fmtPrice(e) : "-"}</span><span class="sub-switch-hint">柱 ${h != null ? E.fmtPrice(h) : "-"} ↻</span>`;
    }
    if (mode === "rsi") {
      const v = a.rsi14 && a.rsi14[ci] != null ? a.rsi14[ci].toFixed(1) : "—";
      return `<span><b style="color:var(--purple);">RSI(14)</b> · 超买70 / 超卖30</span><span class="sub-switch-hint">${v} ↻</span>`;
    }
    const v = a.bias20 && a.bias20[ci] != null ? a.bias20[ci].toFixed(2) + "%" : "—";
    return `<span><b class="warn">BIAS(20)</b> · 相对MA20乖离率</span><span class="sub-switch-hint">${v} ↻</span>`;
  }

  function drawMarketCharts() {
    if (!DATA) return;
    const a = DATA.assets[curAsset];
    const s = E.resolveEngineSlice(DATA, curAsset, getPref(curAsset));
    const derived = E.getDerivedIndicators(a, s, curAsset);
    const { changeByIdx } = E.analyzeWavesAndChanges(a, s, curAsset);
    const st = chartState.market;
    const n = a.dates.length;
    const i0 = Math.max(0, Math.min(n - 10, st.start));
    const i1 = Math.max(i0 + 9, Math.min(n - 1, st.end));
    const ci = (st.crossLocked && st.crossIdx >= i0 && st.crossIdx <= i1) ? st.crossIdx : i1;

    // Jump to latest button visibility
    document.getElementById("jumpLatestBtn").classList.toggle("show", i1 < n - 4);

    // Main Canvas
    const kCanvas = document.getElementById("kCanvas");
    mainScale = C.drawMainChart(kCanvas, {
      asset: a,
      slice: s,
      assetKey: curAsset,
      i0,
      i1,
      crossIdx: st.crossLocked ? st.crossIdx : -1,
      overlays: UI.overlays,
      drawings: DRAWINGS[curAsset] || [],
      pendingDrawing,
      rangeSel,
      isFs: false,
      portRelPct: UI.portRelPct,
    });

    // HUD strip
    const pStart = s.mainPrice[i0] || 1;
    const pCur = s.mainPrice[ci];
    const prevP = ci > 0 ? s.mainPrice[ci - 1] : pCur;
    const dayChg = prevP ? ((pCur / prevP - 1) * 100) : 0;
    const segRet = ((pCur / pStart) - 1) * 100;
    const ma20v = (!a.is_rotation && a.ma20) ? a.ma20[ci] : null;
    const ma60v = (!a.is_rotation && a.ma60) ? a.ma60[ci] : null;
    const stopv = (s.stopPx && (s.pos[ci] || 0) > 0) ? s.stopPx[ci] : null;
    const ev = changeByIdx[ci];

    document.getElementById("chartHud").innerHTML = `
      <b style="color:var(--text);">${a.dates[ci]}</b>
      <span>收 <b class="${dayChg >= 0 ? "up" : "down"}">${E.fmtPrice(pCur)}</b> (${E.fmtSigned(dayChg, 2, "%")})</span>
      <span>视口 <b class="${segRet >= 0 ? "up" : "down"}">${E.fmtSigned(segRet, 1, "%")}</b></span>
      ${ma20v != null ? `<span style="color:var(--gold);">M20 ${E.fmtPrice(ma20v)}</span>` : ""}
      ${ma60v != null ? `<span style="color:var(--purple);">M60 ${E.fmtPrice(ma60v)}</span>` : ""}
      ${stopv != null ? `<span class="up">止损 ${E.fmtPrice(stopv)}</span>` : ""}
      ${ev ? `<span class="micro-tag info">${ev.fullTag}</span>` : ""}
    `;

    // Floating Auto-Avoiding Crosshair Tooltip & Stepper
    const tt = document.getElementById("crossTooltip");
    const stepper = document.getElementById("crossStepper");
    if (st.crossLocked && st.crossIdx >= i0 && st.crossIdx <= i1) {
      const ratio = (st.crossIdx - i0) / Math.max(1, i1 - i0);
      tt.classList.add("show");
      tt.classList.toggle("dock-right", ratio < 0.48);
      tt.innerHTML = `
        <div class="ct-hdr"><span>${a.dates[ci]}</span><span class="${dayChg >= 0 ? "up" : "down"}">${E.fmtSigned(dayChg, 2, "%")}</span></div>
        <div class="ct-row"><span class="k">收盘/净值</span><span class="v">${E.fmtPrice(pCur)}</span></div>
        ${ma20v != null ? `<div class="ct-row"><span class="k">MA20</span><span class="v" style="color:var(--gold);">${E.fmtPrice(ma20v)}</span></div>` : ""}
        ${ma60v != null ? `<div class="ct-row"><span class="k">MA60</span><span class="v" style="color:var(--purple);">${E.fmtPrice(ma60v)}</span></div>` : ""}
        ${stopv != null ? `<div class="ct-row"><span class="k">移动止损</span><span class="v up">${E.fmtPrice(stopv)}</span></div>` : ""}
        <div class="ct-row"><span class="k">宏观分</span><span class="v accent">${(s.score[ci] || 0).toFixed(1)}</span></div>
        <div class="ct-row"><span class="k">建议仓位</span><span class="v ${(s.pos[ci] || 0) > 0 ? "up" : "muted"}">${Math.round(s.pos[ci] || 0)}%</span></div>
        <div class="ct-row"><span class="k">策略回撤</span><span class="v down">${(derived.ddStrat[ci] || 0).toFixed(1)}%</span></div>
        ${ev ? `<div class="ct-event" style="background:var(--accent-soft);color:var(--accent);">${ev.fullTag}</div>` : ""}
      `;
      stepper.classList.add("show");
    } else {
      tt.classList.remove("show");
      stepper.classList.remove("show");
    }

    // Sub-Charts
    document.getElementById("sub1Bar").innerHTML = formatSubHeader(UI.sub1, a, s, derived, ci);
    C.drawSubChart(document.getElementById("subCanvas1"), UI.sub1, {
      asset: a, slice: s, derived, i0, i1, crossIdx: st.crossLocked ? st.crossIdx : -1,
    });
    if (UI.subCount === 2) {
      document.getElementById("sub2Bar").innerHTML = formatSubHeader(UI.sub2, a, s, derived, ci);
      C.drawSubChart(document.getElementById("subCanvas2"), UI.sub2, {
        asset: a, slice: s, derived, i0, i1, crossIdx: st.crossLocked ? st.crossIdx : -1,
      });
    }

    renderRangePanel(a, s);
    if (fsOpen) drawFullscreenCharts();
  }

  /* ==================== Range Statistics Card (Full Desktop Parity) ==================== */
  function renderRangePanel(a, s) {
    const el = document.getElementById("rangePanel");
    if (!rangeSel || rangeSel.i1 == null || rangeSel.i2 == null || rangeSel.i1 === rangeSel.i2) {
      el.classList.remove("show");
      return;
    }
    const r = E.computeRangeStats(a, s, curAsset, rangeSel.i1, rangeSel.i2);
    if (!r) { el.classList.remove("show"); return; }
    const dec = r.p1 < 20 ? 3 : 2;
    el.classList.add("show");
    el.innerHTML = `
      <div class="rp-hdr">
        <div>
          <b style="font-size:12.5px;">区间统计</b>
          <span class="mono muted" style="font-size:10.5px;margin-left:6px;">${r.d1} → ${r.d2} (${r.tradingDays}交易日/${r.calDays}自然日)</span>
        </div>
        <button class="chip-btn" onclick="QTApp.clearRangeSel()">关闭</button>
      </div>
      <div class="rp-grid num">
        <div class="rp-item"><span class="rk">区间涨跌幅</span><span class="rv ${r.pct >= 0 ? "up" : "down"}">${E.fmtSigned(r.pct, 2, "%")} (${E.fmtSigned(r.chg, dec)})</span></div>
        <div class="rp-item"><span class="rk">起止价格</span><span class="rv">${r.p1.toFixed(dec)} → ${r.p2.toFixed(dec)}</span></div>
        <div class="rp-item"><span class="rk">最高 (${r.maxDt.slice(5)}) / 最低 (${r.minDt.slice(5)})</span><span class="rv"><span class="up">${r.maxPx.toFixed(dec)}</span> / <span class="down">${r.minPx.toFixed(dec)}</span></span></div>
        <div class="rp-item"><span class="rk">区间振幅 / 最大回撤</span><span class="rv"><span class="warn">${r.amp.toFixed(1)}%</span> / <span class="down">${r.maxDd.toFixed(1)}%</span></span></div>
        <div class="rp-item"><span class="rk">同期策略收益 (${r.engLabel})</span><span class="rv ${r.stratPct >= 0 ? "up" : "down"}">${E.fmtSigned(r.stratPct, 2, "%")}</span></div>
        <div class="rp-item"><span class="rk">相对标的超额 (Alpha)</span><span class="rv ${r.excessPct >= 0 ? "up" : "down"}">${E.fmtSigned(r.excessPct, 2, "%")}</span></div>
        <div class="rp-item"><span class="rk">区间持仓占比</span><span class="rv accent">${r.holdRatio.toFixed(0)}%</span></div>
        <div class="rp-item"><span class="rk">区间年化波动率</span><span class="rv">${r.annVol.toFixed(1)}%</span></div>
      </div>
    `;
  }

  /* ==================== Market Detail Panels (Radar / Factors / Backtest / Guidance) ==================== */
  function renderMarketSubPanels() {
    const a = DATA.assets[curAsset];
    const pref = getPref(curAsset);
    const s = E.resolveEngineSlice(DATA, curAsset, pref);
    const idx = getActiveIdx(a);
    renderActionRadar(a, s, idx);
    renderFactorsTab(a, s, idx);
    renderBacktestTab(s.bt);
    renderGuidanceTab(a);
  }

  /* Exact Desktop Parity Action Radar! */
  function renderActionRadar(a, s, idx) {
    const panel = document.getElementById("seg-radar");
    const dt = a.dates[idx];
    const px = s.mainPrice[idx];
    const ma20 = a.ma20 ? a.ma20[idx] : null;
    const sc = s.score[idx];
    const curP = Math.round(s.pos[idx] || 0);
    const curOther = Math.round((s.posOther && s.posOther[idx]) || 0);
    const rsi = a.rsi14 ? a.rsi14[idx] : null;
    const bias = a.bias20 ? a.bias20[idx] : null;
    const dec = (px != null && px < 20) ? 3 : 2;
    const isPinned = chartState.market.crossLocked;
    const fine = E.posFineLabel(curP);

    if (a.is_rotation) {
      if (a.is_portfolio) {
        const live = buildPortfolioLiveBlock(a, s, idx);
        const bNav = a.rotation && a.rotation.bench_nav ? a.rotation.bench_nav[idx] : null;
        panel.innerHTML = `
          <div class="radar-card hi">
            <div class="radar-k">
              <span>${isPinned ? dt + " 组合快照" : "当前 4 标的组合执行状态"} · ${s.label}</span>
              <button class="chip-btn on" onclick="QTApp.switchTab('portfolio')">去组合总控</button>
            </div>
            <div class="radar-v num">
              总仓位 <b class="${live.curPos > 0 ? "up" : "muted"}" style="font-size:15px;">${live.curPos}%</b>
              · 闲置短债 <b>${live.idleW}%</b>
              · 08起净值 <b>${px != null ? px.toFixed(3) : "-"}</b>${bNav != null ? ` vs 基准 <b>${bNav.toFixed(3)}</b>` : ""}
            </div>
          </div>
          <div class="radar-card">
            <div class="radar-k"><span>当日目标持仓配比与实盘换算</span><span class="mono">${dt}</span></div>
            <div class="hero-alloc">${live.allocHtml}${live.cashHtml}</div>
            <div class="rebal-box">
              <div class="rebal-hdr"><b>对比上周五${live.prevDt ? " (" + live.prevDt + ")" : ""} 调仓指令</b></div>
              <div class="rebal-list">${live.rebalHtml}</div>
            </div>
          </div>
        `;
        return;
      }
      const hList = E.parseHoldings(s.holdings ? s.holdings[idx] : "", a.rotation);
      const bNav = a.rotation && a.rotation.bench_nav ? a.rotation.bench_nav[idx] : null;
      const holdsHtml = hList.length
        ? hList.map((h) => `<span class="alloc-tag" style="border:1px solid var(--border);">${h.name} <b class="num up">${h.wt}%</b> <span class="mono muted">${h.etf}</span></span>`).join("")
        : `<span class="muted">宏观总阀关闭，严格空仓观望（0%）。</span>`;
      panel.innerHTML = `
        <div class="radar-card hi">
          <div class="radar-k">
            <span>${isPinned ? dt + " 轮动快照" : "当前组合/轮动执行状态"} · ${s.label}</span>
            <button class="chip-btn on" onclick="QTApp.openSatellite('${curAsset}')">打开卫星图</button>
          </div>
          <div class="radar-v num">
            总仓位 <b class="${curP > 0 ? "up" : "muted"}" style="font-size:15px;">${curP}%</b>
            · 净值 <b>${px != null ? px.toFixed(3) : "-"}</b>
            ${bNav != null ? ` vs 基准 <b>${bNav.toFixed(3)}</b>` : ""}
          </div>
        </div>
        <div class="radar-card">
          <div class="radar-k"><span>当日目标持仓配比与 ETF 映射</span><span class="mono">${dt}</span></div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;">${holdsHtml}</div>
        </div>
      `;
      return;
    }

    // 1. Current wave / flat-period tracking (Exact Desktop Math)
    let waveHtml = "";
    if (curP > 0) {
      let startI = idx;
      while (startI > 0 && (s.pos[startI - 1] || 0) > 0) startI--;
      const holdDays = idx - startI + 1;
      let eq = 1.0, peak = 1.0, waveDd = 0;
      for (let k = startI + 1; k <= idx; k++) {
        if (a.price[k] > 0 && a.price[k - 1] > 0) {
          let r = a.price[k] / a.price[k - 1] - 1;
          if (curAsset === "OIL") r = Math.max(-0.30, Math.min(0.30, r));
          eq *= 1 + ((s.pos[k - 1] || 0) / 100) * r;
          if (eq > peak) peak = eq;
          waveDd = Math.min(waveDd, eq / peak - 1);
        }
      }
      const wRet = (eq - 1) * 100;
      waveHtml = `<b class="num ${wRet >= 0 ? "up" : "down"}">${E.fmtSigned(wRet, 2, "%")}</b> <span class="muted" style="font-size:11px;">${a.dates[startI].slice(5)}起 ${holdDays}日 · 波段回撤 ${(waveDd * 100).toFixed(1)}%</span>`;
    } else {
      let flatStart = idx;
      while (flatStart > 0 && (s.pos[flatStart - 1] || 0) <= 0) flatStart--;
      const flatDays = idx - flatStart + 1;
      const sinceRet = (px && a.price[flatStart]) ? ((px / a.price[flatStart] - 1) * 100) : 0;
      waveHtml = `<b class="num">空仓 ${flatDays}日</b> <span class="muted" style="font-size:11px;">${a.dates[flatStart].slice(5)}起 · ${sinceRet < 0 ? `<span class="up">避跌 ${sinceRet.toFixed(1)}%</span>` : `标的 ${E.fmtSigned(sinceRet, 1, "%")}`}</span>`;
    }

    // 2. MA20 Regime
    const aboveMa20 = px != null && ma20 != null && px >= ma20;
    const ma20Gap = (px != null && ma20 != null && ma20 !== 0) ? ((px / ma20 - 1) * 100) : null;
    const ma20Txt = ma20Gap == null ? "—"
      : (aboveMa20
        ? `<span class="up num">右侧 (${E.fmtSigned(ma20Gap, 2, "%")} MA20)</span>`
        : `<span class="warn num">左侧 (差 +${Math.abs(ma20Gap).toFixed(2)}% 站MA20 ${ma20.toFixed(dec)})</span>`);

    // 3. Stop state & Next Threshold Guidance (Exact Desktop Rules!)
    const stopPx = s.stopPx ? s.stopPx[idx] : null;
    const stopSt = s.stopState ? (s.stopState[idx] || 0) : 0;
    let coolDays = 0;
    if (stopSt === 2 && s.stopState) {
      let c = idx;
      while (c >= 0 && (s.stopState[c] || 0) === 2) { coolDays++; c--; }
    }

    let nextAct = "";
    if (stopSt === 2) {
      const needCool = Math.max(0, 5 - coolDays);
      nextAct = `止损空仓锁定：已冷却 ${coolDays}/5 日${needCool > 0 ? `（还差 ${needCool} 日）` : "（满5日）"}；周末须站回 MA20(${ma20 ? ma20.toFixed(dec) : "-"}) 且宏观分≥50 解锁。`;
    } else if (stopSt === 1) {
      nextAct = `一级止损防御（50% 底仓防 V 反）：连破 3 日止损线(${stopPx ? stopPx.toFixed(dec) : "-"})或深破 1.35× 将彻底清仓 0%；周末站回 MA20 且分≥50 恢复满仓。`;
    } else if (s.engKey === "smart" && sc != null) {
      const dEnt = s.enter - sc;
      const dEx = sc - s.exit;
      if (s.isStaged) {
        if (curP <= 0) {
          nextAct = s.isMa20
            ? `渐进+右侧：需分≥${s.enter}（差 ${E.fmtSigned(dEnt, 1)} 分）且收盘≥MA20 先试探 35%，次周起按分加满。`
            : `渐进建仓：分≥${s.enter}（差 ${E.fmtSigned(dEnt, 1)} 分）首周先试探 35%，下周五起站上 MA20 按分动态加满。`;
        } else {
          const baseP = s.isVt ? curOther : curP;
          if (baseP >= 99.5) {
            nextAct = `已渐进加满 100%${s.isVt ? `（15%波控现缩至 ${curP}%）` : ""}：距清仓线(${s.exit}分)安全垫 +${dEx.toFixed(1)} 分，45~55 死区稳持。`;
          } else {
            const rawStep = Math.round(Math.max(0, Math.min(1, (sc - 50) / 15)) * 45 / 5) * 5;
            if (!aboveMa20) nextAct = `渐进试探中(${baseP}%)：收盘低于 MA20 暂停加仓，站回 MA20 且分>50 恢复加满（清仓安全垫 +${dEx.toFixed(1)} 分）。`;
            else if (rawStep <= 0) nextAct = `渐进试探中(${baseP}%)：宏观分(${sc.toFixed(1)})≤50 暂停加仓，升至 >50 恢复加满（清仓安全垫 +${dEx.toFixed(1)} 分）。`;
            else {
              const nextP = Math.min(100, baseP + rawStep);
              const wks = Math.max(1, Math.ceil((100 - baseP) / rawStep));
              nextAct = `渐进加仓中(${baseP}%)：若周五维持 ${sc.toFixed(1)} 分且≥MA20，加 +${rawStep}% → ${nextP}%（约 ${wks} 周加满），清仓垫 +${dEx.toFixed(1)} 分。`;
            }
          }
        }
      } else {
        nextAct = curP > 0
          ? `持仓中：距清仓线(${s.exit}分)安全垫 +${dEx.toFixed(1)} 分 · 45~55 分死区维持原仓位。`
          : `空仓观望：距开仓线(${s.enter}分)差 ${E.fmtSigned(dEnt, 1)} 分${s.isMa20 ? " 且需站上 MA20" : ""}。`;
      }
    }

    const drop = E.getConsecScoreDrop(s.score, idx);
    const stopBuf = stopSt === 2
      ? `<b class="up">二级空仓锁(0%)</b> · 冷却 ${coolDays}/5日`
      : ((curP > 0 && px > 0 && stopPx != null)
        ? `止损 <b class="up num">${stopPx.toFixed(dec)}</b> (距 ${((stopPx / px - 1) * 100).toFixed(1)}%)`
        : `RSI距80: <b class="num">${rsi != null ? (80 - rsi).toFixed(1) : "-"}</b> · 乖离距12%: <b class="num">${bias != null ? (12 - bias).toFixed(1) + "%" : "-"}</b>`);

    panel.innerHTML = `
      <div class="radar-card hi" style="border-left-color:${fine.color};">
        <div class="radar-k">
          <span>${isPinned ? dt + " 历史快照" : "今日行动指令"} · ${s.label}</span>
          <button class="chip-btn ${s.isMa20 ? "on" : ""}" onclick="QTApp.togglePref('${curAsset}','ma20')">${s.isMa20 ? "已开纯右侧" : "切纯右侧"}</button>
        </div>
        <div class="radar-v">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px;">
            <b class="num" style="font-size:16px;color:${fine.color};">${curP}%</b>
            <span class="micro-tag info">${fine.label}</span>
            <span>${ma20Txt}</span>
          </div>
          <div style="font-size:11.5px;color:var(--text-2);">${nextAct}</div>
          ${curP > 0 && drop.days >= 5 ? `<div style="margin-top:6px;padding-top:6px;border-top:1px dashed var(--border);font-size:11px;color:var(--gold);">左侧预警（仅提示）：宏观综合分已连续 ${drop.days} 日走弱（累计 ${drop.delta} 分），建议暂缓追高加仓。</div>` : ""}
        </div>
      </div>
      <div class="radar-two">
        <div class="radar-card">
          <div class="radar-k"><span>当前波段 / 空仓跟踪</span></div>
          <div class="radar-v" style="font-size:12px;">${waveHtml}</div>
        </div>
        <div class="radar-card">
          <div class="radar-k"><span>日频硬风控 / 超买缓冲</span></div>
          <div class="radar-v" style="font-size:11.5px;">${stopBuf}</div>
        </div>
      </div>
    `;
  }

  /* Scientific Small-Multiples Macro Factors with Individual & Reference Scores (Synced with Locked Date!) */
  function renderFactorsTab(a, s, idx) {
    const el = document.getElementById("seg-factors");
    const obs = a.observables || [];
    if (!obs.length) {
      el.innerHTML = `<div class="guide-card">当前为组合/轮动视图，请前往「轮动」页或单个宏观标的查看底层正交观测因子。</div>`;
      return;
    }

    const isPinned = chartState.market.crossLocked;
    let mainSum = 0, mainValid = 0, mainOk = 0, mainTotal = 0;
    let auxSum = 0, auxValid = 0, auxOk = 0, auxTotal = 0;

    const scored = obs.map((o, i) => {
      const info = E.getObservableScore(o, s.engKey, idx, isPinned);
      if (o.aux_only) {
        auxTotal++;
        if (info.okVal === 1) auxOk++;
        if (info.score != null && isFinite(info.score)) { auxSum += info.score; auxValid++; }
      } else {
        mainTotal++;
        if (info.okVal === 1) mainOk++;
        if (info.score != null && isFinite(info.score)) { mainSum += info.score; mainValid++; }
      }
      return { o, i, ...info };
    });

    const mainAvg = mainValid ? (mainSum / mainValid) : null;
    const auxAvg = auxValid ? (auxSum / auxValid) : null;
    const scoreTone = (sc) => sc == null ? "muted" : (sc >= s.enter ? "up" : (sc <= s.exit ? "down" : "warn"));
    const scoreBg = (sc, isAux) => {
      if (sc == null) return "var(--surface-2)";
      if (sc >= s.enter) return "var(--up-soft)";
      if (sc <= s.exit) return "var(--down-soft)";
      return isAux ? "var(--purple-soft)" : "var(--gold-soft)";
    };
    const scoreColorVar = (sc) => sc == null ? "var(--sub)" : (sc >= s.enter ? "var(--up)" : (sc <= s.exit ? "var(--down)" : "var(--gold)"));

    const summaryHtml = `
      <div class="fac-summary-grid" style="${auxTotal === 0 ? "grid-template-columns:1fr;" : ""}">
        <div class="fac-sum-card">
          <div>
            <div class="fac-sum-k">核心正交均分${isPinned ? " [定格]" : ""}</div>
            <div class="fac-sum-sub mono">${mainOk}/${mainTotal} 达标 · 计入主仓</div>
          </div>
          <div class="fac-sum-v num ${scoreTone(mainAvg)}">${mainAvg != null ? mainAvg.toFixed(1) : "—"}</div>
        </div>
        ${auxTotal > 0 ? `
        <div class="fac-sum-card aux">
          <div>
            <div class="fac-sum-k" style="color:var(--purple);">辅盘参考均分</div>
            <div class="fac-sum-sub mono">${auxOk}/${auxTotal} 符合 · 仅参考不改仓</div>
          </div>
          <div class="fac-sum-v num ${scoreTone(auxAvg)}">${auxAvg != null ? auxAvg.toFixed(1) : "—"}</div>
        </div>` : ""}
      </div>
    `;

    let auxSepRendered = false;
    const cardsHtml = scored.map(({ o, i, score, okVal }) => {
      let sep = "";
      if (o.aux_only && !auxSepRendered) {
        auxSepRendered = true;
        sep = `<div class="fac-sep"><span>辅盘参考观测点（独立计算参考分 · 不改主策略仓位）</span><span class="mono">均 ${auxAvg != null ? auxAvg.toFixed(1) : "—"}</span></div>`;
      }
      const valAtIdx = (isPinned && o.series && o.series[idx] != null) ? o.series[idx] : o.latest;
      const valStr = valAtIdx != null ? (Number(valAtIdx).toFixed(2) + (o.unit || "")) : "—";
      const chgStr = o.chg20 != null ? E.fmtSigned(Number(o.chg20), 2) : "—";
      const srcCls = o.aux_only ? "src-aux" : (o.source === "国内" ? "src-cn" : "src-us");
      const srcTxt = o.aux_only ? "参" : (o.source === "国内" ? "内" : "外");
      const statusBadge = o.aux_only
        ? (okVal === 1 ? `<span class="micro-tag info">参考符合</span>` : `<span class="micro-tag" style="background:var(--surface-2);color:var(--sub);">参考观望</span>`)
        : (okVal === 1 ? `<span class="micro-tag danger">看多达标</span>` : `<span class="micro-tag ok">偏空未达</span>`);
      const scNum = score != null ? Math.round(score) : null;
      const scCol = scoreColorVar(scNum);
      const scPillTxt = scNum != null ? (o.aux_only ? `参 ${scNum}` : `${scNum}分`) : "—";

      const fState = o.fresh || "fresh";
      const fMd = (o.data_date && o.data_date.length >= 10) ? o.data_date.slice(5) : (o.data_date || "-");
      const freqLbl = o.data_freq ? (o.data_freq + "更") : "日更";
      const freshPill = `<span class="fresh-pill ${fState} mono"><span class="fp-dot"></span>${fMd} · ${freqLbl}</span>`;

      return `${sep}
        <div class="fac-card ${o.aux_only ? "aux" : ""}" onclick="QTApp.openFactorSheet(${i})">
          <div>
            <div class="fac-top">
              <span class="src-badge ${srcCls}">${srcTxt}</span>
              <span class="fac-name">${o.name}</span>
              ${statusBadge}
            </div>
            <div class="fac-meta">
              ${freshPill}
              <span>门槛 ${o.threshold_text || "-"}</span>
              <span class="mono">20日 ${chgStr}</span>
            </div>
          </div>
          <div class="fac-right">
            <div class="fac-right-top">
              <span class="fac-val num">${valStr}</span>
              <span class="fac-score-pill mono" style="background:${scoreBg(scNum, o.aux_only)};color:${scCol};">${scPillTxt}</span>
            </div>
            <div class="fac-score-bar">
              <div class="fac-score-fill" style="width:${scNum != null ? Math.max(0, Math.min(100, scNum)) : 0}%;background:${scCol};"></div>
              <span class="sc-ruler-tick" style="left:45%;"></span>
              <span class="sc-ruler-tick" style="left:55%;"></span>
            </div>
            <canvas class="fac-spark" id="facSpark_${i}"></canvas>
          </div>
        </div>
      `;
    }).join("");

    el.innerHTML = summaryHtml + cardsHtml;

    // Render embedded small-multiple sparklines with threshold lines
    requestAnimationFrame(() => {
      const T = C.getTheme();
      scored.forEach(({ o, i, okVal }) => {
        const c = document.getElementById("facSpark_" + i);
        if (!c || !o.series) return;
        const endI = isPinned ? Math.min(o.series.length - 1, idx) : o.series.length - 1;
        const slice = o.series.slice(Math.max(0, endI - 120), endI + 1);
        C.drawSparkline(c, slice, {
          w: 82,
          h: 22,
          threshold: o.threshold_num,
          color: o.aux_only ? T.purple : (okVal === 1 ? T.up : T.down),
          endDot: true,
          lw: 1.35,
        });
      });
    });
  }

  function buildPortfolioLiveBlock(p, s, idx) {
    const hList = E.parseHoldings(s.holdings ? s.holdings[idx] : "", p.rotation);
    const curPos = Math.round(s.pos[idx] || 0);
    const idleW = Math.max(0, 100 - curPos);
    const prevIdx = E.findPrevWeekIdx(p.dates, idx);
    const prevDt = prevIdx >= 0 ? p.dates[prevIdx] : null;
    const prevList = prevIdx >= 0 ? E.parseHoldings(s.holdings ? s.holdings[prevIdx] : "", p.rotation) : [];
    const curMap = {}, prevMap = {};
    hList.forEach((h) => { curMap[h.key] = h.wt; });
    let prevTotW = 0;
    prevList.forEach((h) => { prevMap[h.key] = h.wt; prevTotW += h.wt; });
    const prevIdleW = Math.max(0, Math.round(100 - prevTotW));

    const capNum = parseFloat(liveCapitalWan);
    const hasCap = isFinite(capNum) && capNum > 0;
    const fmtAmt = (pct) => hasCap ? ` <b style="color:var(--gold);">${(capNum * pct / 100).toFixed(1)}万</b>` : "";
    const fmtDiffAmt = (dp) => hasCap ? ` / ${dp > 0 ? "+" : ""}${(capNum * dp / 100).toFixed(1)}万` : "";
    const colors = ["#f04452", "#3b82f6", "#f5a623", "#00b578"];

    const allocHtml = hList.length
      ? hList.map((h, i) => `<span class="alloc-tag"><span class="dot-c" style="background:${colors[i % colors.length]};"></span>${h.name} <b class="num">${h.wt}%</b>${fmtAmt(h.wt)} <span class="mono muted">${h.etf}</span></span>`).join("")
      : `<span class="muted" style="font-size:11.5px;">当前 4 大宏观标的均空仓，100%${fmtAmt(100)} 停泊闲置短债/货币 ETF。</span>`;
    const cashHtml = idleW > 0 ? `<span class="alloc-tag"><span class="dot-c" style="background:var(--dim);"></span>短债/现金 <b class="num">${idleW}%</b>${fmtAmt(idleW)} <span class="mono muted">511360/SGOV</span></span>` : "";

    const secKeys = (p.rotation && p.rotation.sector_keys) || [];
    const secShorts = (p.rotation && p.rotation.sector_shorts) || [];
    let rebalHtml = "";
    if (prevIdx >= 0) {
      const acts = [];
      let hasAny = false;
      for (let ci = 0; ci < secKeys.length; ci++) {
        const k = secKeys[ci];
        const cw = Math.round(curMap[k] || 0), pw = Math.round(prevMap[k] || 0);
        const dw = cw - pw;
        if (dw !== 0) {
          hasAny = true;
          const isBuy = dw > 0;
          const actTxt = pw === 0 ? "新买" : (cw === 0 ? "清仓" : (isBuy ? "加仓" : "减仓"));
          acts.push(`<span class="micro-tag ${isBuy ? "danger" : "ok"}">${isBuy ? "▲" : "▼"} ${secShorts[ci]} ${pw}%→${cw}% (${actTxt}${dw > 0 ? "+" : ""}${dw}%${fmtDiffAmt(dw)})</span>`);
        } else if (cw > 0) {
          acts.push(`<span class="muted mono" style="font-size:10.5px;">· ${secShorts[ci]} 维持 ${cw}%</span>`);
        }
      }
      const dIdle = idleW - prevIdleW;
      if (dIdle !== 0) {
        hasAny = true;
        acts.push(`<span class="micro-tag info">短债 ${prevIdleW}%→${idleW}% (${dIdle > 0 ? "申购+" : "赎回"}${dIdle}%${fmtDiffAmt(dIdle)})</span>`);
      }
      rebalHtml = hasAny
        ? acts.join("")
        : `<span class="down" style="font-weight:600;">与上周五 (${prevDt}) 持仓完全一致，本周无需调仓。</span>`;
    } else {
      rebalHtml = `<span class="muted">已到历史起点，无前一周持仓对照。</span>`;
    }

    return { hList, curPos, idleW, prevDt, allocHtml, cashHtml, rebalHtml, colors };
  }

  function renderBacktestGrid(bt) {
    if (!bt) return "";
    const cols = [];
    if (bt.PRE) cols.push({ key: "PRE", title: "样本前 08–14" });
    cols.push({ key: "IS", title: "样本内 15–21" });
    cols.push({ key: "OOS", title: "样本外 22–今" });
    cols.push({ key: "ALL", title: bt.PRE ? "全样本 08–今" : "全周期" });
    return `<div class="bt-grid ${cols.length === 4 ? "four" : ""}">${cols.map(({ key, title }) => {
      const d = bt[key] || {};
      return `
        <div class="bt-card">
          <div class="bt-title">${title}</div>
          <div class="bt-cagr num ${(d.cagr || 0) >= 0 ? "up" : "down"}">${E.fmtSigned(d.cagr || 0, 1, "%")}</div>
          <div class="bt-bh mono">基准 ${E.fmtSigned(d.bh_cagr || 0, 1, "%")}</div>
          <div class="bt-kv"><span>夏普</span><b class="num">${(d.sharpe || 0).toFixed(2)}</b></div>
          <div class="bt-kv"><span>回撤</span><b class="num down">${(d.mdd || 0).toFixed(1)}%</b></div>
          ${d.win_rate != null ? `<div class="bt-kv"><span>胜率</span><b class="num">${(d.win_rate || 0).toFixed(0)}%</b></div>` : ""}
          ${d.pl != null ? `<div class="bt-kv"><span>盈亏比</span><b class="num">${(d.pl || 0).toFixed(1)}</b></div>` : ""}
          ${d.trades != null ? `<div class="bt-kv"><span>笔数</span><b class="num">${d.trades}</b></div>` : ""}
        </div>
      `;
    }).join("")}</div>`;
  }

  function renderBacktestTab(bt) {
    document.getElementById("seg-backtest").innerHTML = renderBacktestGrid(bt);
  }

  function renderGuidanceTab(a) {
    const el = document.getElementById("seg-guidance");
    const g = a.guidance;
    if (!g) { el.innerHTML = ""; return; }
    const tags = (g.aux_focus || []).map((x) => `<span class="alloc-tag">${x}</span>`).join("");
    const notes = (g.notes || []).map((t, i) => `<div class="guide-card"><b class="mono accent">${String(i + 1).padStart(2, "0")}.</b> ${t}</div>`).join("");
    el.innerHTML = `
      <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:9px;">${tags}</div>
      ${notes}
      <div class="guide-stop-box">
        <b>渐进建仓 + 两段式空仓止损纪律：</b>空仓新开仓首周先试探 <b>35%</b>，次周起收盘≥MA20 按宏观分每周末动态加满；持仓中首次跌破 0.75×Vol60 先减半至 <b>50%</b> 防 V 反踏空，连破 3 日或深破 1.35× 彻底清仓 <b>0%</b>，冷却≥5日且周末站回 MA20 + 分≥50 解锁。
      </div>
    `;
  }

  /* ==================== PAGE 3: SATELLITE RRG & PLAYBACK ==================== */
  function stopSatPlay() {
    if (satPlayTimer) {
      clearInterval(satPlayTimer);
      satPlayTimer = null;
      const btn = document.getElementById("satPlayBtn");
      if (btn) btn.textContent = "▶ 回放";
    }
  }

  function renderSatellitePage() {
    document.getElementById("satMarketCN").classList.toggle("active", satMarket === "CN_ROTATION");
    document.getElementById("satMarketUS").classList.toggle("active", satMarket === "US_ROTATION");
    document.getElementById("satModeQuad").classList.toggle("on", satView === "quad");
    document.getElementById("satModeSectors").classList.toggle("on", satView === "sectors");
    document.getElementById("satModeNav").classList.toggle("on", satView === "nav");
    document.getElementById("satQuadTools").style.display = satView === "quad" ? "flex" : "none";
    document.getElementById("satPlaybackBar").style.display = satView === "quad" ? "flex" : "none";
    document.getElementById("satScopeBtn").textContent = satScope === "focus" ? "聚焦Top3" : "全部行业";
    document.getElementById("satScopeBtn").classList.toggle("on", satScope === "focus");
    document.getElementById("satTrailBtn").textContent = `尾迹${satTrail}日`;
    document.getElementById("satLblBtn").classList.toggle("on", satShowLabels);

    const a = DATA.assets[satMarket];
    const s = E.resolveEngineSlice(DATA, satMarket, getPref(satMarket));
    const n = a.dates.length;
    const maxBack = Math.min(252, n - 1);
    const slider = document.getElementById("satSlider");
    slider.max = String(maxBack);
    slider.value = String(maxBack + satDateOffset);
    const dateIdx = Math.max(0, Math.min(n - 1, n - 1 + satDateOffset));

    const pos = Math.round(s.pos[dateIdx] || 0);
    document.getElementById("satValveTxt").textContent = `总阀 ${pos}% · ${a.dates[dateIdx]}`;

    const obs = a.observables || [];
    const ranked = obs.map((o, i) => {
      const comp = (satDateOffset < 0 && o.rank756_series && o.rank756_series[dateIdx] != null)
        ? o.rank756_series[dateIdx]
        : (o.latest_comp || 0);
      return { o, i, comp };
    }).sort((x, y) => y.comp - x.comp);
    if (satSelectedIdx < 0 && ranked.length) satSelectedIdx = ranked[0].i;

    const canvas = document.getElementById("satCanvas");
    if (satView === "quad") {
      satHitBubbles = SAT.drawQuadrant(canvas, {
        asset: a, obs, ranked, dateIdx,
        scope: satScope, trailLen: satTrail,
        selectedIdx: satSelectedIdx, showLabels: satShowLabels,
      });
      document.getElementById("satHud").innerHTML = `<b>${a.dates[dateIdx]}</b> <span>${satMarket === "CN_ROTATION" ? "A股 12 行业" : "美股 10 行业"} · 尾迹 ${satTrail} 日 · 点击气泡高亮</span>`;
    } else if (satView === "sectors") {
      SAT.drawSectorsComparison(canvas, { asset: a, obs, ranked, selectedIdx: satSelectedIdx, days: 126 });
      document.getElementById("satHud").innerHTML = `<b>近 6 个月 Top6 行业相对涨跌幅（起点归零）</b>`;
    } else {
      SAT.drawNavComparison(canvas, a, s, 756);
      const i0 = Math.max(0, n - 756);
      const nav = s.nav || a.price;
      const rFinal = ((nav[n - 1] / (nav[i0] || 1)) - 1) * 100;
      document.getElementById("satHud").innerHTML = `<b>近 3 年轮动策略净值 <span class="${rFinal >= 0 ? "up" : "down"}">${E.fmtSigned(rFinal, 1, "%")}</span>（金线）vs 基准（虚线）</b>`;
    }

    const sel = obs[satSelectedIdx];
    const selMacro = (sel && sel.soft_series && sel.soft_series[dateIdx] != null) ? sel.soft_series[dateIdx] : (sel ? sel.latest_macro : "-");
    const selRs = (sel && sel.rank_series && sel.rank_series[dateIdx] != null) ? sel.rank_series[dateIdx] : (sel ? sel.latest_rs_rank : "-");
    const selComp = (sel && satDateOffset < 0 && sel.rank756_series && sel.rank756_series[dateIdx] != null) ? sel.rank756_series[dateIdx] : (sel ? sel.latest_comp : 0);

    document.getElementById("satDetailSlot").innerHTML = sel ? `
      <div class="sat-detail">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <div style="font-size:14px;font-weight:700;">${sel.short || sel.name} <span class="mono accent" style="font-size:11.5px;">${sel.etf || ""}</span></div>
          <span class="micro-tag ${sel.latest_weight > 0 ? "danger" : "info"}">${sel.latest_weight > 0 ? "当前持仓 " + sel.latest_weight + "%" : "观察梯队"}</span>
        </div>
        <div class="sat-metrics-3 num">
          <div class="sat-m-box"><div class="k">综合打分</div><div class="v warn">${Number(selComp || 0).toFixed(1)}</div></div>
          <div class="sat-m-box"><div class="k">宏观顺风 (X)</div><div class="v">${selMacro != null ? Number(selMacro).toFixed(1) : "-"}</div></div>
          <div class="sat-m-box"><div class="k">主线强弱 (Y)</div><div class="v">${selRs != null ? Number(selRs).toFixed(1) : "-"}</div></div>
        </div>
        <div style="font-size:11px;color:var(--sub);line-height:1.48;"><b>宏观传导锚：</b>${sel.driver_txt || "-"}</div>
      </div>
    ` : "";

    document.getElementById("satListArea").innerHTML = ranked.map((item, rankIdx) => {
      const o = item.o;
      const col = SAT.PALETTE[item.i % SAT.PALETTE.length];
      const isSel = item.i === satSelectedIdx;
      const mVal = (o.soft_series && o.soft_series[dateIdx] != null) ? o.soft_series[dateIdx] : o.latest_macro;
      const rVal = (o.rank_series && o.rank_series[dateIdx] != null) ? o.rank_series[dateIdx] : o.latest_rs_rank;
      return `
        <div class="fac-card" style="grid-template-columns:1fr auto;${isSel ? "border-color:var(--accent);background:var(--surface-2);" : ""}" onclick="QTApp.selectSatSector(${item.i})">
          <div>
            <div class="fac-top">
              <span class="dot-c" style="background:${col};"></span>
              <span class="mono muted" style="font-size:11px;">#${rankIdx + 1}</span>
              <span class="fac-name">${o.short || o.name}</span>
              ${o.latest_weight > 0 ? `<span class="micro-tag danger">持仓 ${o.latest_weight}%</span>` : (rankIdx < 3 ? `<span class="micro-tag">Top3</span>` : "")}
            </div>
            <div class="fac-meta mono">
              <span>ETF ${o.etf || "-"}</span>
              <span>宏 ${mVal != null ? Number(mVal).toFixed(0) : "-"} · 强 ${rVal != null ? Number(rVal).toFixed(0) : "-"}</span>
            </div>
          </div>
          <div class="fac-right num">
            <div class="fac-val warn">${Number(item.comp || 0).toFixed(1)}</div>
            <div style="font-size:10.5px;" class="${(o.chg20 || 0) >= 0 ? "up" : "down"}">20日 ${E.fmtSigned(o.chg20 || 0, 1, "%")}</div>
          </div>
        </div>
      `;
    }).join("");
  }

  /* ==================== PAGE 4: PORTFOLIO ==================== */
  function renderPortfolioPage(resetViewport) {
    const p = DATA.assets.PORTFOLIO;
    const pref = getPref("PORTFOLIO");
    const s = E.resolveEngineSlice(DATA, "PORTFOLIO", pref);
    const n = p.dates.length;

    document.getElementById("portSchemeChips").innerHTML = Object.keys(p.engines).map((ek) =>
      `<button class="pill-tab ${ek === s.engKey ? "active" : ""}" onclick="QTApp.setPortEngine('${ek}')">${p.engines[ek].label.split(" ")[0]}</button>`
    ).join("");

    document.getElementById("portCtrlStrip").innerHTML = `
      <button class="chip-btn ${pref.cash3 ? "gold" : ""}" onclick="QTApp.togglePref('PORTFOLIO','cash3')">1.5%短债吃息</button>
      <button class="chip-btn ${pref.staged ? "on" : ""}" onclick="QTApp.togglePref('PORTFOLIO','staged')">渐进建仓</button>
      <button class="chip-btn ${pref.ma20 ? "on" : ""}" onclick="QTApp.togglePref('PORTFOLIO','ma20')">防接飞刀</button>
      <button class="chip-btn ${pref.dz ? "on" : ""}" onclick="QTApp.togglePref('PORTFOLIO','dz')">死区防阴跌</button>
    `;

    const relBtn = document.getElementById("btnPortRelPct");
    if (relBtn) {
      relBtn.textContent = UI.portRelPct ? "区间%" : "08净值";
      relBtn.classList.toggle("on", UI.portRelPct);
    }
    ["1Y", "3Y", "ALL"].forEach((k) => {
      const b = document.getElementById("btnPortTf" + k);
      const dVal = k === "1Y" ? 252 : (k === "3Y" ? 756 : 99999);
      if (b) b.classList.toggle("on", portDays === dVal);
    });

    const live = buildPortfolioLiveBlock(p, s, n - 1);
    document.getElementById("portSummaryCard").innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <div>
          <div style="font-size:11px;color:var(--sub);">${s.label}${pref.cash3 ? " · 含1.5%短债吃息" : ""}</div>
          <div class="num up" style="font-size:24px;font-weight:700;margin-top:2px;">总仓位 ${live.curPos}% <span style="font-size:12px;color:var(--sub);font-weight:500;">(闲置短债 ${live.idleW}%)</span></div>
        </div>
      </div>
      <div class="hero-bar" style="height:8px;margin:10px 0;">
        ${live.hList.map((h, i) => `<div class="hero-bar-seg" style="width:${h.wt}%;background:${live.colors[i % live.colors.length]};"></div>`).join("")}
        <div class="hero-bar-seg" style="width:${live.idleW}%;background:var(--border-strong);"></div>
      </div>
      <div class="hero-alloc" id="portLiveAllocEl">${live.allocHtml}${live.cashHtml}</div>
      <div class="live-cap-row">
        <span style="color:var(--text-2);font-weight:600;">实盘总资金换算（仅存本机）</span>
        <div style="display:flex;align-items:center;gap:5px;">
          <input type="number" inputmode="decimal" min="0" step="1" class="live-cap-input" placeholder="如 100" value="${liveCapitalWan.replace(/"/g, "&quot;")}" oninput="QTApp.setLiveCapital(this.value)" />
          <span class="muted">万元</span>
        </div>
      </div>
      <div class="rebal-box">
        <div class="rebal-hdr">
          <b>对比上周五${live.prevDt ? " (" + live.prevDt + ")" : ""} 调仓指令</b>
          <span class="mono">周五收盘确认 · 周一执行</span>
        </div>
        <div class="rebal-list" id="portLiveRebalEl">${live.rebalHtml}</div>
      </div>
    `;

    if (resetViewport || chartState.port.end <= chartState.port.start) {
      chartState.port.end = n - 1;
      chartState.port.start = Math.max(0, n - portDays);
      chartState.port.crossIdx = -1;
      chartState.port.crossLocked = false;
    }
    drawPortfolioCharts();

    document.getElementById("portBtArea").innerHTML = renderBacktestGrid(s.bt);
    document.getElementById("portGuideArea").innerHTML = ((p.guidance && p.guidance.notes) || []).map((t, i) =>
      `<div class="guide-card"><b class="mono accent">${String(i + 1).padStart(2, "0")}.</b> ${t}</div>`
    ).join("");
  }

  function drawPortfolioCharts() {
    if (!DATA) return;
    const p = DATA.assets.PORTFOLIO;
    const s = E.resolveEngineSlice(DATA, "PORTFOLIO", getPref("PORTFOLIO"));
    const derived = E.getDerivedIndicators(p, s, "PORTFOLIO");
    const st = chartState.port;
    const n = p.dates.length;
    const i0 = Math.max(0, Math.min(n - 10, st.start));
    const i1 = Math.max(i0 + 9, Math.min(n - 1, st.end));
    const ci = (st.crossLocked && st.crossIdx >= i0 && st.crossIdx <= i1) ? st.crossIdx : i1;

    C.drawPortfolioNav(document.getElementById("portCanvas"), p, s, i0, i1, st.crossLocked ? st.crossIdx : -1, UI.portRelPct);
    C.drawSubChart(document.getElementById("portDdCanvas"), "dd", {
      asset: p, slice: s, derived, i0, i1, crossIdx: st.crossLocked ? st.crossIdx : -1,
    });

    const nav = s.nav || p.price;
    const bench = (p.rotation && p.rotation.bench_nav) || null;
    const retN = (nav[ci] / (nav[i0] || 1) - 1) * 100;
    const retB = bench ? (bench[ci] / (bench[i0] || 1) - 1) * 100 : null;
    document.getElementById("portChartHud").innerHTML = UI.portRelPct
      ? `<b style="color:var(--text);">${p.dates[ci]}</b> <span class="warn">区间策略 ${E.fmtSigned(retN, 1, "%")}</span> ${retB !== null ? `<span class="muted">等权基准 ${E.fmtSigned(retB, 1, "%")}</span> <span class="accent">超额 ${E.fmtSigned(retN - retB, 1, "%")}</span>` : ""}`
      : `<b style="color:var(--text);">${p.dates[ci]}</b> <span class="warn">08起净值 ${(nav[ci] || 0).toFixed(3)}</span> ${bench ? `<span class="muted">等权基准 ${(bench[ci] || 0).toFixed(3)}</span>` : ""}`;
    document.getElementById("portDdBar").innerHTML = `
      <span><b class="accent">水下回撤</b> · 组合 vs 等权</span>
      <span>策略 ${(derived.ddStrat[ci] || 0).toFixed(1)}% / 基准 ${(derived.ddAsset[ci] || 0).toFixed(1)}%</span>
    `;
  }

  /* ==================== FULLSCREEN LANDSCAPE ==================== */
  function layoutFullscreen() {
    const stage = document.getElementById("fsStage");
    fsRotated = window.innerHeight > window.innerWidth;
    stage.classList.toggle("rotated", fsRotated);
    const totalH = (fsRotated ? window.innerWidth : window.innerHeight) - 38;
    document.getElementById("fsMainCanvas").style.height = Math.round(totalH * 0.56) + "px";
    document.getElementById("fsScoreCanvas").style.height = Math.round(totalH * 0.22) + "px";
    document.getElementById("fsPosCanvas").style.height = Math.round(totalH * 0.22) + "px";
  }

  function drawFullscreenCharts() {
    if (!fsOpen || !DATA) return;
    const a = DATA.assets[curAsset];
    const s = E.resolveEngineSlice(DATA, curAsset, getPref(curAsset));
    const derived = E.getDerivedIndicators(a, s, curAsset);
    const st = chartState.market;
    const n = a.dates.length;
    const i0 = Math.max(0, Math.min(n - 10, st.start));
    const i1 = Math.max(i0 + 9, Math.min(n - 1, st.end));
    const ci = (st.crossLocked && st.crossIdx >= i0 && st.crossIdx <= i1) ? st.crossIdx : i1;
    const pCur = s.mainPrice[ci], prevP = ci > 0 ? s.mainPrice[ci - 1] : pCur;
    const chg = prevP ? ((pCur / prevP - 1) * 100) : 0;

    document.getElementById("fsLogBtn").classList.toggle("on", UI.overlays.logScale);
    document.getElementById("fsHeaderInfo").innerHTML = `
      <b class="accent">${E.SHORT_LABEL[curAsset]}</b>
      <b class="${chg >= 0 ? "up" : "down"}">${E.fmtPrice(pCur)}</b>
      <span class="${chg >= 0 ? "up" : "down"}">${E.fmtSigned(chg, 2, "%")}</span>
      <span class="muted">${a.dates[ci]}</span>
      <span>分 <b class="accent">${(s.score[ci] || 0).toFixed(1)}</b></span>
      <span>仓 <b class="${(s.pos[ci] || 0) > 0 ? "up" : "muted"}">${Math.round(s.pos[ci] || 0)}%</b></span>
    `;

    C.drawMainChart(document.getElementById("fsMainCanvas"), {
      asset: a, slice: s, assetKey: curAsset, i0, i1,
      crossIdx: st.crossLocked ? st.crossIdx : -1,
      overlays: UI.overlays, drawings: DRAWINGS[curAsset] || [], pendingDrawing, rangeSel, isFs: true,
    });
    C.drawSubChart(document.getElementById("fsScoreCanvas"), UI.sub1, {
      asset: a, slice: s, derived, i0, i1, crossIdx: st.crossLocked ? st.crossIdx : -1,
    });
    C.drawSubChart(document.getElementById("fsPosCanvas"), UI.sub2, {
      asset: a, slice: s, derived, i0, i1, crossIdx: st.crossLocked ? st.crossIdx : -1,
    });

    const ma20v = a.ma20 ? a.ma20[ci] : null, ma60v = a.ma60 ? a.ma60[ci] : null;
    const stopv = (s.stopPx && (s.pos[ci] || 0) > 0) ? s.stopPx[ci] : null;
    const rsiv = a.rsi14 ? a.rsi14[ci] : null, biasv = a.bias20 ? a.bias20[ci] : null;
    const facs = (a.observables || []).filter((o) => !o.aux_only).slice(0, 8);
    const auxFacs = (a.observables || []).filter((o) => o.aux_only).slice(0, 4);
    document.getElementById("fsSidebar").innerHTML = `
      <div style="color:var(--accent);font-weight:700;margin-bottom:4px;">当日盘口指标</div>
      <div class="fs-kv"><span class="muted">MA20</span><b class="mono">${E.fmtPrice(ma20v)}</b></div>
      <div class="fs-kv"><span class="muted">MA60</span><b class="mono">${E.fmtPrice(ma60v)}</b></div>
      <div class="fs-kv"><span class="muted">止损线</span><b class="mono up">${stopv ? E.fmtPrice(stopv) : "—"}</b></div>
      <div class="fs-kv"><span class="muted">RSI(14)</span><b class="mono">${rsiv != null ? rsiv.toFixed(1) : "—"}</b></div>
      <div class="fs-kv"><span class="muted">BIAS20</span><b class="mono">${biasv != null ? biasv.toFixed(1) + "%" : "—"}</b></div>
      <div class="fs-kv"><span class="muted">策略回撤</span><b class="mono down">${(derived.ddStrat[ci] || 0).toFixed(1)}%</b></div>
      <div style="color:var(--accent);font-weight:700;margin:9px 0 4px;">核心正交分</div>
      ${facs.map((o) => {
        const info = E.getObservableScore(o, s.engKey, ci, st.crossLocked);
        const sc = info.score;
        const cls = sc == null ? "muted" : (sc >= s.enter ? "up" : (sc <= s.exit ? "down" : "warn"));
        return `<div class="fs-kv"><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:118px;">${o.name.slice(0, 9)}</span><b class="mono ${cls}">${sc != null ? Math.round(sc) : "—"}</b></div>`;
      }).join("")}
      ${auxFacs.length ? `<div style="color:var(--purple);font-weight:700;margin:9px 0 4px;">辅盘参考分</div>` + auxFacs.map((o) => {
        const info = E.getObservableScore(o, s.engKey, ci, st.crossLocked);
        const sc = info.score;
        const cls = sc == null ? "muted" : (sc >= s.enter ? "up" : (sc <= s.exit ? "down" : "warn"));
        return `<div class="fs-kv"><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:118px;">${o.name.slice(0, 9)}</span><b class="mono ${cls}">${sc != null ? Math.round(sc) : "—"}</b></div>`;
      }).join("") : ""}
    `;
  }

  /* ==================== DRAWING & MEASURE TOOL LOGIC ==================== */
  function updateDrawHint() {
    const banner = document.getElementById("drawHintBanner");
    const txt = document.getElementById("drawHintText");
    document.querySelectorAll("#drawBar [data-tool]").forEach((b) => {
      b.classList.toggle("on", b.dataset.tool === curTool);
    });
    if (curTool === "crosshair") {
      banner.classList.remove("show");
      return;
    }
    banner.classList.add("show");
    const hints = {
      measure: "区间统计：在主图上拖动或依次点击起止日期",
      hline: "水平线：点击主图任意价位放置水平支撑/压力线",
      trend: pendingDrawing ? "趋势线：请点击第 2 个端点完成连线" : "趋势线：请点击第 1 个起点",
      fib: pendingDrawing ? "黄金分割：请点击第 2 个端点生成回撤位" : "黄金分割：请点击波段起点",
    };
    txt.textContent = hints[curTool] || "";
  }

  function handleToolPoint(tool, phase, idx, val) {
    const a = DATA.assets[curAsset];
    const s = E.resolveEngineSlice(DATA, curAsset, getPref(curAsset));
    const safeIdx = Math.max(0, Math.min(a.dates.length - 1, idx));
    const pxVal = (val != null && isFinite(val)) ? val : s.mainPrice[safeIdx];

    if (tool === "measure") {
      if (phase === "down") {
        rangeSel = { i1: safeIdx, i2: safeIdx };
      } else if (phase === "move" && rangeSel) {
        rangeSel.i2 = safeIdx;
      } else if (phase === "up" && rangeSel) {
        if (Math.abs(rangeSel.i2 - rangeSel.i1) < 2) {
          // Allow two-tap measure as well as drag
          if (pendingDrawing && pendingDrawing.type === "measure_tap") {
            rangeSel = { i1: pendingDrawing.i1, i2: safeIdx };
            pendingDrawing = null;
          } else {
            pendingDrawing = { type: "measure_tap", i1: safeIdx };
            rangeSel = { i1: safeIdx, i2: safeIdx };
            showToast("已定起点 " + a.dates[safeIdx] + "，再点终点完成区间统计");
          }
        } else {
          pendingDrawing = null;
        }
      }
      drawMarketCharts();
      return;
    }

    if (tool === "hline" && phase === "up") {
      if (!DRAWINGS[curAsset]) DRAWINGS[curAsset] = [];
      DRAWINGS[curAsset].push({ type: "hline", p1: { d: a.dates[safeIdx], v: pxVal } });
      S.saveDrawings(DRAWINGS);
      G.haptic(10);
      showToast("已添加水平线 " + E.fmtPrice(pxVal));
      curTool = "crosshair";
      updateDrawHint();
      drawMarketCharts();
      return;
    }

    if ((tool === "trend" || tool === "fib")) {
      if (phase === "up") {
        if (!pendingDrawing || pendingDrawing.type !== tool) {
          pendingDrawing = { type: tool, p1: { d: a.dates[safeIdx], v: pxVal }, p2: null };
          G.haptic(8);
          updateDrawHint();
          drawMarketCharts();
        } else {
          pendingDrawing.p2 = { d: a.dates[safeIdx], v: pxVal };
          if (!DRAWINGS[curAsset]) DRAWINGS[curAsset] = [];
          DRAWINGS[curAsset].push(pendingDrawing);
          S.saveDrawings(DRAWINGS);
          pendingDrawing = null;
          G.haptic(12);
          showToast(tool === "trend" ? "趋势线已保存" : "黄金分割已保存");
          curTool = "crosshair";
          updateDrawHint();
          drawMarketCharts();
        }
      } else if (phase === "move" && pendingDrawing && pendingDrawing.type === tool) {
        pendingDrawing.p2 = { d: a.dates[safeIdx], v: pxVal };
        drawMarketCharts();
      }
    }
  }

  /* ==================== BOTTOM SHEETS ==================== */
  function openSheet(title, html) {
    document.getElementById("sheetTitle").textContent = title;
    document.getElementById("sheetContent").innerHTML = html;
    document.getElementById("sheetMask").classList.add("open");
  }
  function closeSheet() {
    document.getElementById("sheetMask").classList.remove("open");
  }

  function openAssetPicker() {
    const html = E.ALL_KEYS.map((k) => {
      const a = DATA.assets[k];
      const s = E.resolveEngineSlice(DATA, k, getPref(k));
      const n = a.dates.length;
      const px = s.mainPrice[n - 1];
      const pos = Math.round(s.pos[n - 1] || 0);
      return `
        <div class="opt-row ${k === curAsset ? "active" : ""}" onclick="QTApp.openAsset('${k}');QTApp.closeSheet();">
          <div>
            <div style="font-weight:700;font-size:13.5px;">${E.SHORT_LABEL[k]} <span class="mono muted" style="font-size:11px;font-weight:500;">${a.code}</span></div>
            <div class="opt-sub">${a.name}</div>
          </div>
          <div style="text-align:right;" class="num">
            <div style="font-weight:700;">${E.fmtPrice(px)}</div>
            <div style="font-size:11px;" class="${pos > 0 ? "up" : "muted"}">仓 ${pos}%</div>
          </div>
        </div>
      `;
    }).join("");
    openSheet("切换分析标的", html);
  }

  function openStrategySheet() {
    const a = DATA.assets[curAsset];
    const pref = getPref(curAsset);
    const s = E.resolveEngineSlice(DATA, curAsset, pref);
    const engHtml = Object.keys(a.engines).map((ek) => `
      <div class="opt-row ${ek === pref.engine ? "active" : ""}" onclick="QTApp.setEngine('${curAsset}','${ek}')">
        <div>
          <div style="font-weight:700;font-size:13px;">${a.engines[ek].label}</div>
          <div class="opt-sub">进场 ≥${a.engines[ek].enter ?? 55} · 出场 ≤${a.engines[ek].exit ?? 45}</div>
        </div>
        <span class="accent" style="font-weight:700;">${ek === pref.engine ? "✓" : ""}</span>
      </div>
    `).join("");

    const switchesHtml = `
      <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border);">
        <div style="font-size:11.5px;font-weight:700;color:var(--sub);margin-bottom:4px;">风控与仓位执行模块（同步桌面端）</div>
        <div class="switch-row">
          <div><div style="font-weight:600;">渐进建仓</div><div class="opt-sub">首周先试探 35%，次周站 MA20 按宏观分逐步加满</div></div>
          <div class="toggle ${pref.staged ? "on" : ""}" onclick="QTApp.togglePref('${curAsset}','staged',true)"></div>
        </div>
        <div class="switch-row">
          <div><div style="font-weight:600;">防接飞刀（纯右侧 MA20）</div><div class="opt-sub">开仓须同时满足收盘 ≥ MA20，提高胜率</div></div>
          <div class="toggle ${pref.ma20 ? "on" : ""}" onclick="QTApp.togglePref('${curAsset}','ma20',true)"></div>
        </div>
        ${s.hasDz ? `
        <div class="switch-row">
          <div><div style="font-weight:600;">死区防阴跌</div><div class="opt-sub">45~55 滞回死区中持续走弱时主动风控降仓</div></div>
          <div class="toggle ${pref.dz ? "on" : ""}" onclick="QTApp.togglePref('${curAsset}','dz',true)"></div>
        </div>` : ""}
        <div class="switch-row">
          <div><div style="font-weight:600;">15% 波动率目标控仓</div><div class="opt-sub">切换主图与回测为周频 15% 目标波动率实仓</div></div>
          <div class="toggle ${pref.volMode ? "on" : ""}" onclick="QTApp.togglePref('${curAsset}','volMode',true)"></div>
        </div>
      </div>
    `;
    openSheet("策略引擎与风控开关", engHtml + switchesHtml);
  }

  /* ==================== INTERACTIVE MACRO FACTOR DETAIL SHEET (Touch-Scrubbable!) ==================== */
  function renderFactorSheetView() {
    if (facSheet.idx < 0 || !DATA) return;
    const a = DATA.assets[curAsset];
    const s = E.resolveEngineSlice(DATA, curAsset, getPref(curAsset));
    const o = (a.observables || [])[facSheet.idx];
    if (!o) return;
    const n = a.dates.length;
    const i1 = n - 1;
    const i0 = Math.max(0, n - facSheet.days);
    if (facSheet.activeIdx < i0 || facSheet.activeIdx > i1) facSheet.activeIdx = i1;
    const ai = facSheet.activeIdx;

    const val = (o.series && o.series[ai] != null) ? o.series[ai] : null;
    const prev20 = (ai >= 20 && o.series && o.series[ai - 20] != null) ? o.series[ai - 20] : null;
    const chg20 = (val != null && prev20 != null) ? (val - prev20) : (ai === i1 ? o.chg20 : null);
    const info = E.getObservableScore(o, s.engKey, ai, true);
    const sc = info.score;
    const scCls = sc == null ? "muted" : (sc >= s.enter ? "up" : (sc <= s.exit ? "down" : "warn"));
    const statusTxt = o.aux_only
      ? (info.okVal === 1 ? "参考符合" : "参考观望")
      : (info.okVal === 1 ? "看多达标" : "偏空未达");
    const statusCls = info.okVal === 1 ? (o.aux_only ? "info" : "danger") : "ok";

    const hudEl = document.getElementById("facSheetHud");
    if (hudEl) {
      hudEl.innerHTML = `
        <div>
          <div style="display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;">
            <span class="mono" style="font-size:11.5px;font-weight:700;color:var(--text);">${a.dates[ai]}</span>
            <span class="num accent" style="font-size:20px;font-weight:700;">${val != null ? Number(val).toFixed(2) + (o.unit || "") : "—"}</span>
            <span class="num ${scCls}" style="font-size:13.5px;font-weight:700;">${o.aux_only ? "参 " : ""}${sc != null ? Math.round(sc) + "分" : "—"}</span>
          </div>
          <div class="mono muted" style="font-size:10.5px;margin-top:2px;">
            20日 ${chg20 != null ? E.fmtSigned(Number(chg20), 2) : "—"} · Rank756 ${info.r756 ?? "-"} · Soft ${info.soft ?? "-"}
          </div>
        </div>
        <span class="micro-tag ${statusCls}">${statusTxt}</span>
      `;
    }

    document.querySelectorAll("#facTfBar [data-fdays]").forEach((b) => {
      b.classList.toggle("on", parseInt(b.dataset.fdays, 10) === facSheet.days);
    });

    const canvas = document.getElementById("factorDetailCanvas");
    if (canvas) {
      facSheet.map = C.drawFactorDetailChart(canvas, { obs: o, dates: a.dates, i0, i1, activeIdx: ai });
    }
    const scCanvas = document.getElementById("factorScoreCanvas");
    if (scCanvas) {
      C.drawFactorScoreSubChart(scCanvas, { obs: o, i0, i1, activeIdx: ai });
    }
    const scHdr = document.getElementById("facScoreBarHdr");
    if (scHdr) {
      scHdr.innerHTML = `<span><b class="${o.aux_only ? "" : "accent"}" style="${o.aux_only ? "color:var(--purple);" : ""}">Rank756 历史分位分</b> · 看多≥55 / 偏空≤45</span><span class="mono">${info.r756 ?? "-"}分</span>`;
    }
  }

  function bindFactorCanvasEvents(canvas) {
    if (!canvas || canvas.__qtBound) return;
    canvas.__qtBound = true;
    let raf = 0;

    const pickAtClientX = (clientX) => {
      const m = facSheet.map;
      if (!m) return;
      const rect = canvas.getBoundingClientRect();
      const lx = clientX - rect.left;
      const ratio = Math.max(0, Math.min(1, (lx - m.padL) / Math.max(1, m.cw)));
      const nextIdx = Math.round(m.s0 + ratio * (m.s1 - m.s0));
      if (nextIdx !== facSheet.activeIdx) {
        facSheet.activeIdx = nextIdx;
        if (!raf) {
          raf = requestAnimationFrame(() => { raf = 0; renderFactorSheetView(); });
        }
      }
    };

    canvas.addEventListener("touchstart", (e) => {
      if (e.touches.length === 1) {
        e.preventDefault();
        pickAtClientX(e.touches[0].clientX);
      }
    }, { passive: false });

    canvas.addEventListener("touchmove", (e) => {
      if (e.touches.length === 1) {
        e.preventDefault();
        pickAtClientX(e.touches[0].clientX);
      }
    }, { passive: false });

    let mDown = false;
    canvas.addEventListener("mousedown", (e) => { mDown = true; pickAtClientX(e.clientX); });
    canvas.addEventListener("mousemove", (e) => { if (mDown) pickAtClientX(e.clientX); });
    window.addEventListener("mouseup", () => { mDown = false; });
    canvas.addEventListener("click", (e) => { pickAtClientX(e.clientX); });
  }

  function openFactorSheet(facIdx) {
    const a = DATA.assets[curAsset];
    const o = (a.observables || [])[facIdx];
    if (!o) return;
    facSheet.idx = facIdx;
    facSheet.days = 504;
    facSheet.activeIdx = getActiveIdx(a);
    const fState = o.fresh || "fresh";
    const freqLbl = o.data_freq ? (o.data_freq + "更") : "日更";
    const freshTxt = fState === "stale" ? "已过期" : (fState === "warn" ? "略滞后" : "最新");
    const html = `
      <div class="fac-sheet-hud" id="facSheetHud"></div>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:7px;flex-wrap:wrap;">
        <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
          <span class="fresh-pill ${fState} mono"><span class="fp-dot"></span>${o.data_date || "-"} · ${freqLbl} (${freshTxt})</span>
          <span class="fresh-pill mono">门槛 ${o.threshold_text || "-"}</span>
        </div>
        <span class="mono muted" style="font-size:10px;">${o.aux_only ? "辅盘参考 · 不改仓" : (o.source || "") + "核心因子"}</span>
      </div>
      <div class="fac-sheet-bar">
        <div style="display:flex;gap:4px;" id="facTfBar">
          <button class="chip-btn" data-fdays="126" onclick="QTApp.setFactorDays(126)">6月</button>
          <button class="chip-btn" data-fdays="252" onclick="QTApp.setFactorDays(252)">1年</button>
          <button class="chip-btn on" data-fdays="504" onclick="QTApp.setFactorDays(504)">2年</button>
          <button class="chip-btn" data-fdays="1260" onclick="QTApp.setFactorDays(1260)">5年</button>
          <button class="chip-btn" data-fdays="99999" onclick="QTApp.setFactorDays(99999)">全部</button>
        </div>
        <div style="display:flex;gap:4px;">
          <button class="chip-btn mono" onclick="QTApp.stepFactor(-1)">‹日</button>
          <button class="chip-btn mono" onclick="QTApp.stepFactor(1)">日›</button>
          <button class="chip-btn mono" onclick="QTApp.stepFactor(999999)">最新</button>
        </div>
      </div>
      <div class="fac-chart-frame">
        <canvas id="factorDetailCanvas" class="fac-detail-canvas"></canvas>
        <div class="fac-score-bar-hdr" id="facScoreBarHdr"></div>
        <canvas id="factorScoreCanvas" class="fac-score-canvas"></canvas>
      </div>
      <div class="mono muted" style="font-size:10px;margin-bottom:7px;">红/紫底色带 = 满足看多门槛区间 · 在图表上按住左右滑动即可联动查数</div>
      <div style="font-size:12px;line-height:1.62;color:var(--text-2);">${o.desc || "暂无详细释义。"}</div>
    `;
    openSheet(o.name, html);
    requestAnimationFrame(() => {
      const c1 = document.getElementById("factorDetailCanvas");
      const c2 = document.getElementById("factorScoreCanvas");
      bindFactorCanvasEvents(c1);
      bindFactorCanvasEvents(c2);
      renderFactorSheetView();
    });
  }

  function openDateJumpSheet() {
    const a = DATA.assets[curAsset];
    const minD = a.dates[0], maxD = a.dates[a.dates.length - 1];
    const curD = a.dates[getActiveIdx(a)];
    openSheet("跳转并定格历史日期", `
      <div class="set-field">
        <label>选择日期（${minD} ~ ${maxD}）</label>
        <input id="inJumpDate" type="date" min="${minD}" max="${maxD}" value="${curD}" />
        <div class="set-hint">跳转后自动定格十字星，并将行动雷达与宏观因子同步至该日历史快照。</div>
      </div>
      <button class="btn-primary" onclick="QTApp.confirmDateJump()">跳转并定格</button>
      <button class="btn-sec" onclick="QTApp.jumpToLatest();QTApp.closeSheet();">解除定格 · 回到最新</button>
    `);
  }

  async function openSettingsSheet() {
    const meta = await S.idbGet(S.KEY_META);
    const m = DATA.meta || {};
    const html = `
      <div class="set-field">
        <label>界面主题</label>
        <div class="seg-choice">
          <button class="${UI.theme === "dark" ? "active" : ""}" onclick="QTApp.setTheme('dark')">深邃暗夜</button>
          <button class="${UI.theme === "light" ? "active" : ""}" onclick="QTApp.setTheme('light')">科研纸白</button>
        </div>
      </div>
      <div class="set-field">
        <label>涨跌色彩习惯</label>
        <div class="seg-choice">
          <button class="${UI.colorMode === "cn" ? "active" : ""}" onclick="QTApp.setColorMode('cn')">红涨绿跌 (A股/东财)</button>
          <button class="${UI.colorMode === "us" ? "active" : ""}" onclick="QTApp.setColorMode('us')">绿涨红跌 (海外券商)</button>
        </div>
      </div>
      <div style="padding:10px;border-radius:10px;background:var(--surface-2);font-size:11.5px;line-height:1.65;margin-bottom:12px;">
        <div><b>版本：</b>量化决策终端 Pro v5.6（19年引擎 · 黑金 Grok 版）</div>
        <div><b>行情截止：</b>A股 ${m.domestic_last || "-"} ｜ 海外 ${m.overseas_last || "-"}</div>
        <div><b>数据来源：</b>${meta ? `${meta.source} (${meta.syncedAt.slice(0, 16).replace("T", " ")})` : `内置离线包 (${CFG.buildTime || "本地"})`}</div>
        <div><b>关联仓库：</b><span class="mono">${CFG.defaultRepo || "未绑定"}</span></div>
      </div>
      <div class="set-field">
        <label>GitHub 私有仓库只读 Token（可选）</label>
        <input id="inGhToken" type="password" value="${localStorage.getItem(S.LS.TOKEN) || ""}" placeholder="ghp_... 或 github_pat_..." />
      </div>
      <div class="set-field">
        <label>自定义云端同步地址（可选）</label>
        <input id="inCloudUrl" type="text" value="${localStorage.getItem(S.LS.CLOUD) || ""}" placeholder="https://<user>.github.io/<repo>" />
      </div>
      <div class="set-field">
        <label>局域网 PC 终端地址（可选，直连 app.py）</label>
        <input id="inLanUrl" type="text" value="${localStorage.getItem(S.LS.LAN) || ""}" placeholder="http://192.168.1.100:8765" />
      </div>
      ${lastSyncDiag.length ? `<div style="font-size:10.5px;color:var(--sub);margin-bottom:10px;line-height:1.5;"><b>最近同步诊断：</b><br>${lastSyncDiag.join("<br>")}</div>` : ""}
      <button class="btn-primary" onclick="QTApp.saveSettings()">保存配置并刷新</button>
      <button class="btn-sec" onclick="QTApp.resetOfflineCache()">重置为 APK 内置离线包</button>
    `;
    openSheet("显示偏好与数据源设置", html);
  }

  function openHelpSheet() {
    openSheet("操作手势与量化术语指南", `
      <div style="font-size:12px;line-height:1.65;color:var(--text-2);">
        <div style="font-weight:700;color:var(--text);margin-bottom:6px;">东方财富级图表手势</div>
        <div class="guide-card">
          • <b>单指左右滑动</b>：带惯性阻尼平移历史行情，向左滑后右下角浮现「⇥ 最新」一键回弹。<br>
          • <b>双指捏合缩放</b>：以两指中心指向的日期为锚点精准缩放。<br>
          • <b>长按 0.2 秒</b>：震动呼出定格十字星与自动避让浮窗；<b>松手后保留定格</b>，可用顶部「‹ 上一日 / 下一日 ›」逐日复盘（同步联动下方行动雷达与宏观因子快照），轻点图表取消定格。<br>
          • <b>轻点副图区</b>：循环切换「宏观分 / 建议仓位 / 水下回撤 / MACD / RSI / BIAS」。<br>
          • <b>画线与区间统计</b>：点击右上角画笔图标，支持区间 10 项统计、趋势线、水平线、黄金分割，画线自动持久化保存。
        </div>
        <div style="font-weight:700;color:var(--text);margin:10px 0 6px;">核心量化机制</div>
        <div class="guide-card">
          • <b>波段收益括号</b>：主图顶部括号自动汇总每个完整持仓波段的起止日期、交易日数与策略净收益。<br>
          • <b>5 档持仓色带</b>：主图背景按轻仓/试探/中仓/重仓/满仓分色显示，顶条为高对比度色带。<br>
          • <b>水下回撤图</b>：实时对比策略净值回撤与标的原始回撤，直观衡量风控护城河。<br>
          • <b>RRG 卫星图回放</b>：拖动底部滑块或点击「▶ 回放」可动画观察行业在四象限的顺时针轮动迁徙。
        </div>
      </div>
    `);
  }

  /* ==================== PUBLIC API (Bound to HTML Events) ==================== */
  const QTApp = {
    switchTab(tab) {
      stopSatPlay();
      curTab = tab;
      document.body.classList.toggle("in-market", tab === "market");
      document.querySelectorAll(".page").forEach((p) => p.classList.remove("active"));
      document.getElementById("page-" + tab).classList.add("active");
      document.querySelectorAll(".tab-item").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
      document.getElementById("appBody").scrollTop = 0;
      document.getElementById("mktHeader").classList.remove("collapsed");
      if (tab === "home") renderHome();
      if (tab === "market") renderMarketPage(false);
      if (tab === "satellite") renderSatellitePage();
      if (tab === "portfolio") renderPortfolioPage(false);
    },
    openAsset(k) {
      const changed = k !== curAsset;
      curAsset = k;
      curTool = "crosshair";
      updateDrawHint();
      this.switchTab("market");
      if (changed) renderMarketPage(true);
    },
    openSatellite(mktKey) {
      satMarket = mktKey;
      satSelectedIdx = -1;
      satDateOffset = 0;
      this.switchTab("satellite");
    },
    sortWatchlist(key) {
      if (wlSort.key === key) wlSort.dir *= -1;
      else { wlSort.key = key; wlSort.dir = -1; }
      renderHome();
    },
    toggleTheme() {
      UI.theme = UI.theme === "dark" ? "light" : "dark";
      saveUI();
      applyTheme();
      renderAll();
    },
    setTheme(t) {
      UI.theme = t;
      saveUI();
      applyTheme();
      renderAll();
      openSettingsSheet();
    },
    setColorMode(m) {
      UI.colorMode = m;
      saveUI();
      applyTheme();
      renderAll();
      openSettingsSheet();
    },
    toggleOverlay(k) {
      UI.overlays[k] = !UI.overlays[k];
      saveUI();
      if (curTab === "market") renderMarketPage(false);
      if (fsOpen) drawFullscreenCharts();
    },
    toggleSubCount() {
      UI.subCount = UI.subCount === 2 ? 1 : 2;
      saveUI();
      updateSubVisibility();
      document.getElementById("btnSubCount").textContent = UI.subCount === 2 ? "双副图" : "单副图";
      document.getElementById("btnSubCount").classList.toggle("on", UI.subCount === 2);
      drawMarketCharts();
    },
    cycleSubSlot(slot) {
      const key = slot === 1 ? "sub1" : "sub2";
      const other = slot === 1 ? UI.sub2 : UI.sub1;
      let idx = (SUB_POOL.indexOf(UI[key]) + 1) % SUB_POOL.length;
      if (UI.subCount === 2 && SUB_POOL[idx] === other) idx = (idx + 1) % SUB_POOL.length;
      UI[key] = SUB_POOL[idx];
      saveUI();
      drawMarketCharts();
    },
    switchSeg(seg) {
      curSeg = seg;
      document.querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b.dataset.seg === seg));
      document.querySelectorAll(".seg-panel").forEach((p) => p.classList.remove("active"));
      document.getElementById("seg-" + seg).classList.add("active");
    },
    toggleDrawBar() {
      drawBarOpen = !drawBarOpen;
      document.getElementById("drawBar").classList.toggle("open", drawBarOpen);
      document.getElementById("btnDrawToggle").classList.toggle("active", drawBarOpen);
      if (!drawBarOpen) this.setTool("crosshair");
    },
    setTool(t) {
      curTool = t;
      pendingDrawing = null;
      if (t !== "measure") rangeSel = null;
      updateDrawHint();
      drawMarketCharts();
    },
    undoDrawing() {
      const list = DRAWINGS[curAsset];
      if (!list || !list.length) { showToast("当前标的无画线可撤销"); return; }
      list.pop();
      S.saveDrawings(DRAWINGS);
      drawMarketCharts();
      showToast("已撤销上一条画线");
    },
    clearDrawings() {
      DRAWINGS[curAsset] = [];
      rangeSel = null;
      pendingDrawing = null;
      S.saveDrawings(DRAWINGS);
      drawMarketCharts();
      showToast("已清空当前标的全部画线");
    },
    clearRangeSel() {
      rangeSel = null;
      pendingDrawing = null;
      if (curTool === "measure") curTool = "crosshair";
      updateDrawHint();
      drawMarketCharts();
    },
    stepCross(delta) {
      const a = DATA.assets[curAsset];
      const st = chartState.market;
      const n = a.dates.length;
      const next = Math.max(0, Math.min(n - 1, (st.crossIdx >= 0 ? st.crossIdx : n - 1) + delta));
      st.crossIdx = next;
      st.crossLocked = true;
      if (next < st.start) { const sp = st.end - st.start; st.start = next; st.end = next + sp; }
      if (next > st.end) { const sp = st.end - st.start; st.end = next; st.start = Math.max(0, next - sp); }
      renderMarketPage(false);
    },
    clearCross() {
      chartState.market.crossIdx = -1;
      chartState.market.crossLocked = false;
      renderMarketPage(false);
    },
    jumpToLatest() {
      const a = DATA.assets[curAsset];
      const n = a.dates.length;
      const st = chartState.market;
      const span = Math.max(30, st.end - st.start);
      st.end = n - 1;
      st.start = Math.max(0, n - 1 - span);
      st.crossIdx = -1;
      st.crossLocked = false;
      renderMarketPage(false);
    },
    confirmDateJump() {
      const val = (document.getElementById("inJumpDate") || {}).value;
      if (!val) return;
      const a = DATA.assets[curAsset];
      let idx = a.dates.findIndex((d) => d >= val);
      if (idx < 0) idx = a.dates.length - 1;
      const st = chartState.market;
      const half = Math.max(30, Math.round((st.end - st.start) / 2));
      st.start = Math.max(0, idx - half);
      st.end = Math.min(a.dates.length - 1, st.start + half * 2);
      st.crossIdx = idx;
      st.crossLocked = true;
      closeSheet();
      renderMarketPage(false);
      showToast("已定格至 " + a.dates[idx]);
    },
    setEngine(k, ek) {
      getPref(k).engine = ek;
      savePrefs();
      openStrategySheet();
      renderAll();
    },
    setPortEngine(ek) {
      getPref("PORTFOLIO").engine = ek;
      savePrefs();
      renderPortfolioPage(false);
      renderHome();
    },
    setPortDays(days) {
      portDays = days;
      if (DATA) {
        const n = DATA.assets.PORTFOLIO.dates.length;
        chartState.port.end = n - 1;
        chartState.port.start = Math.max(0, n - portDays);
        renderPortfolioPage(false);
      }
    },
    togglePortRelPct() {
      UI.portRelPct = !UI.portRelPct;
      saveUI();
      if (curTab === "portfolio") renderPortfolioPage(false);
      if (curTab === "market") renderMarketPage(false);
    },
    setLiveCapital(val) {
      liveCapitalWan = String(val || "").trim();
      try { localStorage.setItem(S.LS.LIVE_CAP, liveCapitalWan); } catch {}
      if (!DATA) return;
      const p = DATA.assets.PORTFOLIO;
      const s = E.resolveEngineSlice(DATA, "PORTFOLIO", getPref("PORTFOLIO"));
      const live = buildPortfolioLiveBlock(p, s, p.dates.length - 1);
      const aEl = document.getElementById("portLiveAllocEl");
      const rEl = document.getElementById("portLiveRebalEl");
      if (aEl) aEl.innerHTML = live.allocHtml + live.cashHtml;
      if (rEl) rEl.innerHTML = live.rebalHtml;
    },
    setFactorDays(days) {
      facSheet.days = days;
      renderFactorSheetView();
    },
    stepFactor(delta) {
      if (!DATA || facSheet.idx < 0) return;
      const n = DATA.assets[curAsset].dates.length;
      const i0 = Math.max(0, n - facSheet.days);
      facSheet.activeIdx = delta > 9999 ? (n - 1) : Math.max(i0, Math.min(n - 1, facSheet.activeIdx + delta));
      renderFactorSheetView();
    },
    togglePref(k, field, keepSheet) {
      const p = getPref(k);
      p[field] = !p[field];
      savePrefs();
      if (keepSheet) openStrategySheet();
      renderAll();
    },
    openFullscreen() {
      fsOpen = true;
      document.getElementById("fsOverlay").classList.add("open");
      if (screen.orientation && screen.orientation.lock) {
        screen.orientation.lock("landscape").catch(() => {});
      }
      layoutFullscreen();
      drawFullscreenCharts();
    },
    closeFullscreen() {
      fsOpen = false;
      document.getElementById("fsOverlay").classList.remove("open");
      if (screen.orientation && screen.orientation.unlock) {
        try { screen.orientation.unlock(); } catch {}
      }
      drawMarketCharts();
    },
    setFsDays(days) {
      viewDays = days;
      const n = DATA.assets[curAsset].dates.length;
      chartState.market.end = n - 1;
      chartState.market.start = Math.max(0, n - viewDays);
      drawFullscreenCharts();
      drawMarketCharts();
    },
    // Satellite Actions
    setSatMarket(k) { stopSatPlay(); satMarket = k; satSelectedIdx = -1; satDateOffset = 0; renderSatellitePage(); },
    setSatView(v) { stopSatPlay(); satView = v; renderSatellitePage(); },
    toggleSatScope() { satScope = satScope === "focus" ? "all" : "focus"; renderSatellitePage(); },
    cycleSatTrail() { satTrail = satTrail === 10 ? 20 : (satTrail === 20 ? 40 : (satTrail === 40 ? 60 : 10)); renderSatellitePage(); },
    toggleSatLabels() { satShowLabels = !satShowLabels; renderSatellitePage(); },
    selectSatSector(i) { satSelectedIdx = i; renderSatellitePage(); },
    stepSatDate(d) {
      stopSatPlay();
      const n = DATA.assets[satMarket].dates.length;
      satDateOffset = Math.max(-Math.min(252, n - 1), Math.min(0, satDateOffset + d));
      renderSatellitePage();
    },
    onSatSlider(val) {
      stopSatPlay();
      const max = parseInt(document.getElementById("satSlider").max, 10) || 252;
      satDateOffset = Math.min(0, parseInt(val, 10) - max);
      renderSatellitePage();
    },
    resetSatDate() { stopSatPlay(); satDateOffset = 0; renderSatellitePage(); },
    toggleSatPlay() {
      if (satPlayTimer) { stopSatPlay(); return; }
      const maxBack = Math.min(252, DATA.assets[satMarket].dates.length - 1);
      if (satDateOffset >= 0) satDateOffset = -Math.min(120, maxBack);
      document.getElementById("satPlayBtn").textContent = "❚❚ 暂停";
      satPlayTimer = setInterval(() => {
        satDateOffset += 3;
        if (satDateOffset >= 0) {
          satDateOffset = 0;
          renderSatellitePage();
          stopSatPlay();
          return;
        }
        renderSatellitePage();
      }, 150);
    },
    // Sheets
    openAssetPicker,
    openStrategySheet,
    openFactorSheet,
    openDateJumpSheet,
    openSettingsSheet,
    openHelpSheet,
    closeSheet,
    // Sync & Settings
    async syncData() {
      const btn = document.getElementById("btnSync");
      btn.classList.add("syncing");
      try {
        const res = await S.syncFromRemote(CFG);
        lastSyncDiag = res.diag || [];
        if (res.ok && res.data) {
          DATA = res.data;
          E.clearCaches();
          renderAll();
          showToast(`同步成功 (${res.label}) · 最新至 ${DATA.meta.overseas_last || DATA.meta.domestic_last}`);
        } else {
          showToast("云端同步暂不可达，请在右上角设置中查看诊断");
        }
      } finally {
        btn.classList.remove("syncing");
      }
    },
    saveSettings() {
      localStorage.setItem(S.LS.TOKEN, (document.getElementById("inGhToken") || {}).value.trim());
      localStorage.setItem(S.LS.CLOUD, (document.getElementById("inCloudUrl") || {}).value.trim());
      localStorage.setItem(S.LS.LAN, (document.getElementById("inLanUrl") || {}).value.trim());
      closeSheet();
      showToast("配置已保存，正在刷新...");
      setTimeout(() => location.reload(), 350);
    },
    async resetOfflineCache() {
      await S.idbClear();
      localStorage.removeItem(S.LS.LAN);
      closeSheet();
      showToast("已重置为内置离线包");
      setTimeout(() => location.reload(), 350);
    },
  };
  global.QTApp = QTApp;

  function renderAll() {
    if (!DATA) return;
    renderHeader();
    renderHome();
    if (curTab === "market") renderMarketPage(false);
    if (curTab === "satellite") renderSatellitePage();
    if (curTab === "portfolio") renderPortfolioPage(false);
  }

  /* ==================== EVENT BINDINGS & INIT ==================== */
  document.querySelectorAll("#tfTabs .tf-btn").forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll("#tfTabs .tf-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      viewDays = parseInt(btn.dataset.days, 10) || 252;
      if (DATA) {
        const n = DATA.assets[curAsset].dates.length;
        chartState.market.end = n - 1;
        chartState.market.start = Math.max(0, n - viewDays);
        drawMarketCharts();
      }
    };
  });

  // Sticky collapsible mini-price in Market Header on scroll
  document.getElementById("appBody").addEventListener("scroll", (e) => {
    if (curTab === "market") {
      document.getElementById("mktHeader").classList.toggle("collapsed", e.target.scrollTop > 88);
    }
  }, { passive: true });

  // Tap hit-test on Satellite Quadrant
  document.getElementById("satCanvas").addEventListener("click", (e) => {
    if (satView !== "quad" || !satHitBubbles.length) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    let best = -1, bestD = 999;
    satHitBubbles.forEach((b) => {
      const d = Math.hypot(x - b.x, y - b.y);
      if (d <= b.r && d < bestD) { bestD = d; best = b.idx; }
    });
    if (best >= 0) { satSelectedIdx = best; renderSatellitePage(); }
  });

  // Decoupled 60fps crosshair sync: canvas & tooltip redraw immediately, heavy lower panels debounce at 140ms
  function scheduleSubPanelsSync() {
    clearTimeout(subSyncTimer);
    subSyncTimer = setTimeout(() => {
      if (DATA && curTab === "market") {
        const a = DATA.assets[curAsset];
        const s = E.resolveEngineSlice(DATA, curAsset, getPref(curAsset));
        const idx = getActiveIdx(a);
        renderActionRadar(a, s, idx);
        renderFactorsTab(a, s, idx);
      }
    }, 140);
  }

  // Attach Eastmoney Gesture Engine to Market, Fullscreen & Portfolio Charts
  G.attachChartGestures({
    el: document.getElementById("chartTouchArea"),
    getState: () => chartState.market,
    getTotalLen: () => (DATA ? DATA.assets[curAsset].dates.length : 10),
    isRotated: () => false,
    getTool: () => curTool,
    getMainCanvas: () => document.getElementById("kCanvas"),
    getMainScale: () => mainScale,
    onRender: drawMarketCharts,
    onCrossChange: () => {
      drawMarketCharts();
      scheduleSubPanelsSync();
    },
    onToolPoint: handleToolPoint,
  });

  G.attachChartGestures({
    el: document.getElementById("fsTouchArea"),
    getState: () => chartState.market,
    getTotalLen: () => (DATA ? DATA.assets[curAsset].dates.length : 10),
    isRotated: () => fsRotated,
    getTool: () => "crosshair",
    onRender: drawFullscreenCharts,
    onCrossChange: drawFullscreenCharts,
  });

  G.attachChartGestures({
    el: document.getElementById("portTouchArea"),
    getState: () => chartState.port,
    getTotalLen: () => (DATA ? DATA.assets.PORTFOLIO.dates.length : 10),
    isRotated: () => false,
    getTool: () => "crosshair",
    onRender: drawPortfolioCharts,
    onCrossChange: drawPortfolioCharts,
  });

  window.addEventListener("resize", () => {
    if (!DATA) return;
    if (fsOpen) { layoutFullscreen(); drawFullscreenCharts(); }
    if (curTab === "home") renderHome();
    if (curTab === "market") drawMarketCharts();
    if (curTab === "satellite") renderSatellitePage();
    if (curTab === "portfolio") drawPortfolioCharts();
  });
  window.addEventListener("orientationchange", () => setTimeout(() => window.dispatchEvent(new Event("resize")), 260));

  // Android / HarmonyOS Hardware Back Button Handling
  if (global.Capacitor && global.Capacitor.Plugins && global.Capacitor.Plugins.App) {
    let lastBack = 0;
    global.Capacitor.Plugins.App.addListener("backButton", () => {
      if (fsOpen) { QTApp.closeFullscreen(); return; }
      if (document.getElementById("sheetMask").classList.contains("open")) { closeSheet(); return; }
      if (chartState.market.crossLocked) { QTApp.clearCross(); return; }
      if (curTab !== "home") { QTApp.switchTab("home"); return; }
      const now = Date.now();
      if (now - lastBack < 1800) global.Capacitor.Plugins.App.exitApp();
      else { lastBack = now; showToast("再按一次返回键退出量化终端"); }
    });
  }

  if (!global.Capacitor && "serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  applyTheme();
  S.loadInitialDashboard(CFG).then(({ data }) => {
    DATA = data;
    renderAll();
    document.getElementById("loadingMask").style.display = "none";
  }).catch((err) => {
    document.getElementById("loadingMask").innerHTML = `<div style="padding:24px;text-align:center;color:var(--up);line-height:1.6;">数据加载失败：${err && err.message ? err.message : err}</div>`;
  });
})(window);
