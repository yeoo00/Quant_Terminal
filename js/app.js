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
  let dualCalc = Object.assign({
    mode: "bridge",      // bridge (智能黄金双边桥梁 · 推荐) | split (双账户独立零换汇)
    cnCap: 70,           // A股账户总权益 (万元)
    usCap: 4.5,          // 美股账户总权益 (万美元)
    fx: 0,               // USD/CNH 汇率 (0 表示自动取最新汇率)
    qdiiChoice: "513100",// 溢出补缺选择: "513100"(补纳指) | "501018"(补原油) | "none"(双高不追)
    cnHold: 0,           // 现持 510300 (万元)
    cnGold: 0,           // 现持 518880 (万元)
    cnBond: 0,           // 现持 511260 (万元)
    cn513100: 0,         // 现持 513100 (万元)
    cn501018: 0,         // 现持 501018 (万元)
    usHold: 0,           // 现持 QQQ (万美元)
    usOil: 0,            // 现持 DBO/USO (万美元)
    usGold: 0,           // 现持 GLDM/GLD (万美元)
    usMode: "ndx",       // 独立模式美股托管: ndx | overseas3
    targetCnPct: 60,     // 独立模式目标A股占比 %
    lastExecDate: "",    // 上次点击「我已照单执行」同步的日期
    holdingsOpen: false, // 持仓微调抽屉展开状态
  }, S.loadJsonLS(S.LS.DUAL_CALC, {}));
  if (dualCalc.mode === "global") dualCalc.mode = "bridge";
  let lastBridgeSolution = null;
  let lastCalcCopyText = "";

  function saveUI() { S.saveJsonLS(S.LS.UI, UI); }
  function savePrefs() { S.saveJsonLS(S.LS.PREFS, PREFS); }
  function saveDualCalc() { S.saveJsonLS(S.LS.DUAL_CALC, dualCalc); }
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
  let annoBarOpen = false;
  let curTool = "crosshair";
  let pendingDrawing = null;
  let rangeSel = null;
  let mainScale = null;
  let fsOpen = false;
  let fsRotated = false;
  let fsSideOpen = true;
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
    const bondBull = Boolean(p.rotation && p.rotation.bond_bull && p.rotation.bond_bull[pn - 1]);
    const bondW = (ps.bondRatio > 0 && bondBull) ? Math.round(idle * ps.bondRatio) : 0;
    const cashW = Math.max(0, idle - bondW);
    const hList = E.parseHoldings(ps.holdings ? ps.holdings[pn - 1] : "", p.rotation);
    const oosCagr = ps.bt && ps.bt.OOS ? ps.bt.OOS.cagr : null;
    const colors = ["#f04452", "#3b82f6", "#e6b85c", "#00b578"];

    document.getElementById("homePortfolioHero").innerHTML = `
      <div class="hero-top">
        <span class="hero-title">跨市场 4 标的组合总控</span>
        <span class="hero-pill">${ps.label.split(" ")[0]} · ${ps.idleMeta ? ps.idleMeta.short : "十年债"} ›</span>
      </div>
      <div class="hero-mid">
        <div>
          <div class="hero-big num ${curPos > 0 ? "up" : "muted"}">${curPos}%</div>
          <div class="hero-lbl">风险总仓位${bondW > 0 ? ` · 十年债 ${bondW}%` : ""}</div>
        </div>
        <div>
          <div class="num" style="font-size:17px;font-weight:700;">${curNav.toFixed(3)}</div>
          <div class="hero-lbl num ${chg1d >= 0 ? "up" : "down"}">${E.fmtSigned(chg1d, 2, "%")} · OOS ${oosCagr !== null ? E.fmtSigned(oosCagr, 1, "%") : "-"}</div>
        </div>
        <canvas class="hero-spark" id="heroSparkCanvas"></canvas>
      </div>
      <div class="hero-bar">
        ${hList.map((h, i) => `<div class="hero-bar-seg" style="width:${h.wt}%;background:${colors[i % colors.length]};"></div>`).join("")}
        ${bondW > 0 ? `<div class="hero-bar-seg" style="width:${bondW}%;background:#e6b85c;opacity:0.85;"></div>` : ""}
        ${cashW > 0 ? `<div class="hero-bar-seg" style="width:${cashW}%;background:var(--border-strong);"></div>` : ""}
      </div>
      <div class="hero-alloc">
        ${hList.map((h, i) => `<span class="alloc-tag"><span class="dot-c" style="background:${colors[i % colors.length]};"></span>${h.name} <b class="num">${h.wt}%</b></span>`).join("")}
        ${bondW > 0 ? `<span class="alloc-tag"><span class="dot-c" style="background:#e6b85c;"></span>十年债511260 <b class="num warn">${bondW}%</b></span>` : ""}
        ${cashW > 0 ? `<span class="alloc-tag"><span class="dot-c" style="background:var(--dim);"></span>短债/现金 <b class="num">${cashW}%</b></span>` : ""}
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
              <div style="display:flex;gap:4px;">
                <button class="chip-btn gold" onclick="QTApp.openRebalanceCalcSheet()">双账户计算</button>
                <button class="chip-btn on" onclick="QTApp.switchTab('portfolio')">去组合总控</button>
              </div>
            </div>
            <div class="radar-v num">
              风险仓 <b class="${live.curPos > 0 ? "up" : "muted"}" style="font-size:15px;">${live.curPos}%</b>
              ${live.bondW > 0 ? ` · 十年债 <b class="warn">${live.bondW}%</b>` : ""}
              ${live.cashW > 0 ? ` · 短债 <b>${live.cashW}%</b>` : ""}
              · 08起净值 <b>${px != null ? px.toFixed(3) : "-"}</b>${bNav != null ? ` vs 基准 <b>${bNav.toFixed(3)}</b>` : ""}
            </div>
          </div>
          <div class="radar-card">
            <div class="radar-k"><span>当日目标持仓配比与实盘换算</span><span class="mono">${dt}</span></div>
            <div class="hero-alloc">${live.allocHtml}${live.bondHtml}${live.cashHtml}</div>
            <div class="rebal-box">
              <div class="rebal-hdr"><b>对比上周五${live.prevDt ? " (" + live.prevDt + ")" : ""} 调仓指令${s.isBuf ? "（已滤<5%）" : ""}</b></div>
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
    const bondRatio = s.bondRatio || 0;
    const bondBull = Boolean(p.rotation && p.rotation.bond_bull && p.rotation.bond_bull[idx]);
    const bondW = (bondRatio > 0 && bondBull) ? Math.round(idleW * bondRatio) : 0;
    const cashW = Math.max(0, idleW - bondW);

    const prevIdx = E.findPrevWeekIdx(p.dates, idx);
    const prevDt = prevIdx >= 0 ? p.dates[prevIdx] : null;
    const prevList = prevIdx >= 0 ? E.parseHoldings(s.holdings ? s.holdings[prevIdx] : "", p.rotation) : [];
    const curMap = {}, prevMap = {};
    hList.forEach((h) => { curMap[h.key] = h.wt; });
    let prevTotW = 0;
    prevList.forEach((h) => { prevMap[h.key] = h.wt; prevTotW += h.wt; });
    const prevIdleW = Math.max(0, Math.round(100 - prevTotW));
    const prevBondBull = prevIdx >= 0 && Boolean(p.rotation && p.rotation.bond_bull && p.rotation.bond_bull[prevIdx]);
    const prevBondW = (bondRatio > 0 && prevBondBull) ? Math.round(prevIdleW * bondRatio) : 0;
    const prevCashW = Math.max(0, prevIdleW - prevBondW);

    const capNum = parseFloat(liveCapitalWan);
    const hasCap = isFinite(capNum) && capNum > 0;
    const fmtAmt = (pct) => hasCap ? ` <b style="color:var(--gold);">${(capNum * pct / 100).toFixed(1)}万</b>` : "";
    const fmtDiffAmt = (dp) => hasCap ? ` / ${dp > 0 ? "+" : ""}${(capNum * dp / 100).toFixed(1)}万` : "";
    const colors = ["#f04452", "#3b82f6", "#e6b85c", "#00b578"];

    const allocHtml = hList.length
      ? hList.map((h, i) => `<span class="alloc-tag"><span class="dot-c" style="background:${colors[i % colors.length]};"></span>${h.name} <b class="num">${h.wt}%</b>${fmtAmt(h.wt)} <span class="mono muted">${h.etf}</span></span>`).join("")
      : `<span class="muted" style="font-size:11.5px;">4 大风险标的空仓，闲置资金全部切入固收防御层。</span>`;
    const bondHtml = bondW > 0
      ? `<span class="alloc-tag" style="border:1px solid rgba(230,184,92,0.35);"><span class="dot-c" style="background:#e6b85c;"></span>十年国债 <b class="num warn">${bondW}%</b>${fmtAmt(bondW)} <span class="mono muted">511260</span></span>`
      : "";
    const cashHtml = cashW > 0
      ? `<span class="alloc-tag"><span class="dot-c" style="background:var(--dim);"></span>短债/货基 <b class="num">${cashW}%</b>${fmtAmt(cashW)} <span class="mono muted">511360/SGOV</span></span>`
      : "";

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
      const dBond = bondW - prevBondW;
      if (dBond !== 0) {
        hasAny = true;
        acts.push(`<span class="micro-tag">${dBond > 0 ? "▲" : "▼"} 十年债511260 ${prevBondW}%→${bondW}% (${dBond > 0 ? "+" : ""}${dBond}%${fmtDiffAmt(dBond)})</span>`);
      } else if (bondW > 0) {
        acts.push(`<span class="muted mono" style="font-size:10.5px;">· 十年债511260 维持 ${bondW}%</span>`);
      }
      const dCash = cashW - prevCashW;
      if (dCash !== 0) {
        hasAny = true;
        acts.push(`<span class="micro-tag info">短债 ${prevCashW}%→${cashW}% (${dCash > 0 ? "申购+" : "赎回"}${dCash}%${fmtDiffAmt(dCash)})</span>`);
      }
      rebalHtml = hasAny
        ? acts.join("")
        : `<span class="down" style="font-weight:600;">与上周五 (${prevDt}) 持仓完全一致，本周无需调仓。</span>`;
    } else {
      rebalHtml = `<span class="muted">已到历史起点，无前一周持仓对照。</span>`;
    }

    return { hList, curPos, idleW, bondW, cashW, bondBull, prevDt, allocHtml, bondHtml, cashHtml, rebalHtml, colors };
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
    const isBH = s.engKey === "binary";

    document.getElementById("portSchemeChips").innerHTML = Object.keys(p.engines).map((ek) =>
      `<button class="pill-tab ${ek === s.engKey ? "active" : ""}" onclick="QTApp.setPortEngine('${ek}')">${p.engines[ek].label.split(" ")[0]}</button>`
    ).join("");

    document.getElementById("portCtrlStrip").innerHTML = `
      <button class="chip-btn ${!isBH && s.idleMode !== "cash0" ? "gold" : ""}" onclick="QTApp.cyclePortIdle()">${isBH ? "B&H无闲置" : s.idleMeta.btn}</button>
      <button class="chip-btn ${!isBH && s.isBuf ? "on" : ""}" onclick="QTApp.togglePref('PORTFOLIO','portBuf')">${!isBH && s.isBuf ? "<5%缓冲:开" : "<5%缓冲:关"}</button>
      <button class="chip-btn ${pref.staged ? "on" : ""}" onclick="QTApp.togglePref('PORTFOLIO','staged')">渐进建仓</button>
      <button class="chip-btn ${pref.ma20 ? "on" : ""}" onclick="QTApp.togglePref('PORTFOLIO','ma20')">防接飞刀</button>
      <button class="chip-btn ${pref.dz ? "on" : ""}" onclick="QTApp.togglePref('PORTFOLIO','dz')">死区防阴跌</button>
    `;

    const relBtn = document.getElementById("btnPortRelPct");
    if (relBtn) {
      relBtn.textContent = UI.portRelPct ? "区间%" : "08净值";
      relBtn.classList.toggle("on", UI.portRelPct);
    }
    [["1Y", 252], ["3Y", 756], ["10Y", 2520], ["ALL", 99999]].forEach(([k, dVal]) => {
      const b = document.getElementById("btnPortTf" + k);
      if (b) b.classList.toggle("on", portDays === dVal);
    });

    const live = buildPortfolioLiveBlock(p, s, n - 1);
    const bondStatusTag = live.bondBull
      ? `<span class="micro-tag">511260 ≥ MA60 承接</span>`
      : `<span class="micro-tag ok">511260 &lt; MA60 退短债</span>`;

    document.getElementById("portSummaryCard").innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;flex-wrap:wrap;">
        <div>
          <div style="font-size:11px;color:var(--sub);">${s.label} · ${s.idleMeta.tag}${s.isBuf ? " · <5%缓冲" : ""}</div>
          <div class="num up" style="font-size:23px;font-weight:700;margin-top:2px;">
            风险仓 ${live.curPos}%
            ${live.bondW > 0 ? `<span class="warn" style="font-size:13px;font-weight:700;"> + 十年债 ${live.bondW}%</span>` : ""}
            ${live.cashW > 0 ? `<span style="font-size:12px;color:var(--sub);font-weight:500;"> (短债 ${live.cashW}%)</span>` : ""}
          </div>
        </div>
        ${!isBH && s.bondRatio > 0 ? bondStatusTag : ""}
      </div>
      <div class="hero-bar" style="height:8px;margin:10px 0;">
        ${live.hList.map((h, i) => `<div class="hero-bar-seg" style="width:${h.wt}%;background:${live.colors[i % live.colors.length]};"></div>`).join("")}
        ${live.bondW > 0 ? `<div class="hero-bar-seg" style="width:${live.bondW}%;background:#e6b85c;opacity:0.88;"></div>` : ""}
        ${live.cashW > 0 ? `<div class="hero-bar-seg" style="width:${live.cashW}%;background:var(--border-strong);"></div>` : ""}
      </div>
      <div class="hero-alloc" id="portLiveAllocEl">${live.allocHtml}${live.bondHtml}${live.cashHtml}</div>
      <div class="live-cap-row">
        <span style="color:var(--text-2);font-weight:600;">单池总资金换算（仅存本机）</span>
        <div style="display:flex;align-items:center;gap:5px;">
          <input type="number" inputmode="decimal" min="0" step="1" class="live-cap-input" placeholder="如 100" value="${liveCapitalWan.replace(/"/g, "&quot;")}" oninput="QTApp.setLiveCapital(this.value)" />
          <span class="muted">万元</span>
        </div>
      </div>
      <div class="rebal-box">
        <div class="rebal-hdr">
          <b>对比上周五${live.prevDt ? " (" + live.prevDt + ")" : ""} 调仓指令${s.isBuf ? "（已滤<5%微调）" : ""}</b>
          <span class="mono">周五收盘确认 · 周一执行</span>
        </div>
        <div class="rebal-list" id="portLiveRebalEl">${live.rebalHtml}</div>
      </div>
      <button class="calc-entry-btn" onclick="QTApp.openRebalanceCalcSheet()">
        <span>🧮 A股 + 美股 双账户动态调仓计算器</span>
        <span style="font-size:10.5px;opacity:0.85;">含汇率折算 / 差额 / 手数 ›</span>
      </button>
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

    const pStep = document.getElementById("portCrossStepper");
    if (pStep) pStep.classList.toggle("show", Boolean(st.crossLocked && st.crossIdx >= i0 && st.crossIdx <= i1));

    C.drawPortfolioNav(document.getElementById("portCanvas"), p, s, i0, i1, st.crossLocked ? st.crossIdx : -1, UI.portRelPct);
    C.drawSubChart(document.getElementById("portDdCanvas"), "dd", {
      asset: p, slice: s, derived, i0, i1, crossIdx: st.crossLocked ? st.crossIdx : -1,
    });

    const nav = s.nav || p.price;
    const bench = (p.rotation && p.rotation.bench_nav) || null;
    const retN = (nav[ci] / (nav[i0] || 1) - 1) * 100;
    const retB = bench ? (bench[ci] / (bench[i0] || 1) - 1) * 100 : null;
    document.getElementById("portChartHud").innerHTML = UI.portRelPct
      ? `<b style="color:var(--text);">${p.dates[ci]}${st.crossLocked ? " [定格]" : ""}</b> <span class="warn">区间策略 ${E.fmtSigned(retN, 1, "%")}</span> ${retB !== null ? `<span class="muted">等权基准 ${E.fmtSigned(retB, 1, "%")}</span> <span class="accent">超额 ${E.fmtSigned(retN - retB, 1, "%")}</span>` : ""}`
      : `<b style="color:var(--text);">${p.dates[ci]}${st.crossLocked ? " [定格]" : ""}</b> <span class="warn">08起净值 ${(nav[ci] || 0).toFixed(3)}</span> ${bench ? `<span class="muted">等权基准 ${(bench[ci] || 0).toFixed(3)}</span>` : ""}`;
    document.getElementById("portDdBar").innerHTML = `
      <span><b class="accent">水下回撤</b> · 组合 vs 等权</span>
      <span>策略 ${(derived.ddStrat[ci] || 0).toFixed(1)}% / 基准 ${(derived.ddAsset[ci] || 0).toFixed(1)}%</span>
    `;
  }

  /* ==================== FULLSCREEN LANDSCAPE (Full Feature Parity + Trap-Free Crosshair!) ==================== */
  function layoutFullscreen() {
    const stage = document.getElementById("fsStage");
    fsRotated = window.innerHeight > window.innerWidth;
    stage.classList.toggle("rotated", fsRotated);
    const crossVisible = document.getElementById("fsCrossBar").classList.contains("show");
    const chromeH = 40 + (crossVisible ? 30 : 0);
    const totalH = Math.max(200, (fsRotated ? window.innerWidth : window.innerHeight) - chromeH);
    document.getElementById("fsMainCanvas").style.height = Math.round(totalH * 0.56) + "px";
    document.getElementById("fsScoreCanvas").style.height = Math.round(totalH * 0.22) + "px";
    document.getElementById("fsPosCanvas").style.height = Math.round(totalH * 0.22) + "px";
    const sideEl = document.getElementById("fsSidebar");
    if (sideEl) sideEl.classList.toggle("hidden", !fsSideOpen);
    const sideBtn = document.getElementById("fsSideToggle");
    if (sideBtn) sideBtn.classList.toggle("on", fsSideOpen);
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
    const isLocked = Boolean(st.crossLocked && st.crossIdx >= i0 && st.crossIdx <= i1);
    const ci = isLocked ? st.crossIdx : i1;
    const pCur = s.mainPrice[ci], prevP = ci > 0 ? s.mainPrice[ci - 1] : pCur;
    const chg = prevP ? ((pCur / prevP - 1) * 100) : 0;

    // Sync Crosshair Bar in Landscape (never trapped!)
    const crossBar = document.getElementById("fsCrossBar");
    const wasShown = crossBar.classList.contains("show");
    crossBar.classList.toggle("show", isLocked);
    if (isLocked) {
      document.getElementById("fsCrossLabel").textContent = `定格 ${a.dates[ci]} · 轻点图表或滑离十字线即可解除`;
    }
    if (wasShown !== isLocked) layoutFullscreen();

    // Sync Topbar Controls (Asset, Timeframe, 区间%, Portfolio Idle/Buf, Log)
    const ab = document.getElementById("fsAssetBtn");
    if (ab) ab.textContent = E.SHORT_LABEL[curAsset] + " ▾";

    document.querySelectorAll("#fsActions [data-fsdays]").forEach((b) => {
      b.classList.toggle("on", parseInt(b.dataset.fsdays, 10) === viewDays);
    });

    const relBtn = document.getElementById("fsRelPctBtn");
    if (relBtn) {
      relBtn.style.display = (a.is_rotation || a.is_portfolio) ? "inline-flex" : "none";
      relBtn.textContent = UI.portRelPct ? "区间%" : "08净值";
      relBtn.classList.toggle("on", UI.portRelPct);
    }
    const idleBtn = document.getElementById("fsIdleBtn");
    const bufBtn = document.getElementById("fsBufBtn");
    if (idleBtn && bufBtn) {
      const showPort = Boolean(a.is_portfolio);
      idleBtn.style.display = showPort ? "inline-flex" : "none";
      bufBtn.style.display = showPort ? "inline-flex" : "none";
      if (showPort) {
        idleBtn.textContent = s.engKey === "binary" ? "B&H" : s.idleMeta.short;
        idleBtn.classList.toggle("gold", s.engKey !== "binary" && s.idleMode !== "cash0");
        bufBtn.textContent = s.isBuf ? "5%缓冲:开" : "5%缓冲:关";
        bufBtn.classList.toggle("on", s.isBuf);
      }
    }

    document.getElementById("fsLogBtn").classList.toggle("on", UI.overlays.logScale);
    const segRet = ((pCur / (s.mainPrice[i0] || 1)) - 1) * 100;
    document.getElementById("fsHeaderInfo").innerHTML = `
      <b class="${chg >= 0 ? "up" : "down"}">${(a.is_portfolio && UI.portRelPct) ? E.fmtSigned(segRet, 1, "%") : E.fmtPrice(pCur)}</b>
      <span class="${chg >= 0 ? "up" : "down"}">${E.fmtSigned(chg, 2, "%")}</span>
      <span class="muted">${a.dates[ci]}</span>
      ${a.is_portfolio ? `<span>风仓 <b class="up">${Math.round(s.pos[ci] || 0)}%</b></span>` : `<span>分 <b class="accent">${(s.score[ci] || 0).toFixed(1)}</b></span><span>仓 <b class="${(s.pos[ci] || 0) > 0 ? "up" : "muted"}">${Math.round(s.pos[ci] || 0)}%</b></span>`}
    `;

    C.drawMainChart(document.getElementById("fsMainCanvas"), {
      asset: a, slice: s, assetKey: curAsset, i0, i1,
      crossIdx: isLocked ? st.crossIdx : -1,
      overlays: UI.overlays, drawings: DRAWINGS[curAsset] || [], pendingDrawing, rangeSel,
      isFs: true,
      portRelPct: UI.portRelPct,
    });
    const fsSub1Mode = a.is_portfolio ? "dd" : UI.sub1;
    const fsSub2Mode = a.is_portfolio ? "pos" : UI.sub2;
    C.drawSubChart(document.getElementById("fsScoreCanvas"), fsSub1Mode, {
      asset: a, slice: s, derived, i0, i1, crossIdx: isLocked ? st.crossIdx : -1,
    });
    C.drawSubChart(document.getElementById("fsPosCanvas"), fsSub2Mode, {
      asset: a, slice: s, derived, i0, i1, crossIdx: isLocked ? st.crossIdx : -1,
    });

    if (!fsSideOpen) return;
    if (a.is_portfolio) {
      const live = buildPortfolioLiveBlock(a, s, ci);
      document.getElementById("fsSidebar").innerHTML = `
        <div style="color:var(--gold);font-weight:700;margin-bottom:5px;">组合当日持仓 (${a.dates[ci]})</div>
        <div class="fs-kv"><span class="muted">风险总仓</span><b class="mono up">${live.curPos}%</b></div>
        ${live.hList.map((h) => `<div class="fs-kv"><span>${h.name}</span><b class="mono">${h.wt}%</b></div>`).join("")}
        ${live.bondW > 0 ? `<div class="fs-kv"><span class="warn">十年债511260</span><b class="mono warn">${live.bondW}%</b></div>` : ""}
        ${live.cashW > 0 ? `<div class="fs-kv"><span class="muted">短债/现金</span><b class="mono">${live.cashW}%</b></div>` : ""}
        <div class="fs-kv"><span class="muted">水下回撤</span><b class="mono down">${(derived.ddStrat[ci] || 0).toFixed(1)}%</b></div>
        <div class="fs-kv"><span class="muted">闲置引擎</span><b class="mono">${s.idleMeta.short}</b></div>
        <div style="margin-top:8px;">
          <button class="chip-btn gold" style="width:100%;justify-content:center;" onclick="QTApp.openRebalanceCalcSheet()">🧮 双账户计算器</button>
        </div>
      `;
      return;
    }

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
        const info = E.getObservableScore(o, s.engKey, ci, isLocked);
        const sc = info.score;
        const cls = sc == null ? "muted" : (sc >= s.enter ? "up" : (sc <= s.exit ? "down" : "warn"));
        return `<div class="fs-kv"><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:118px;">${o.name.slice(0, 9)}</span><b class="mono ${cls}">${sc != null ? Math.round(sc) : "—"}</b></div>`;
      }).join("")}
      ${auxFacs.length ? `<div style="color:var(--purple);font-weight:700;margin:9px 0 4px;">辅盘参考分</div>` + auxFacs.map((o) => {
        const info = E.getObservableScore(o, s.engKey, ci, isLocked);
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

    const portExtrasHtml = a.is_portfolio ? `
      <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border);">
        <div style="font-size:11.5px;font-weight:700;color:var(--gold);margin-bottom:6px;">闲置资金跷跷板引擎（511260 十年国债 ≥ MA60）</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:8px;">
          ${E.PORT_IDLE_ORDER.map((im) => {
            const m = E.PORT_IDLE_META[im];
            return `<button class="chip-btn ${s.idleMode === im ? "gold" : ""}" style="height:32px;justify-content:center;" onclick="QTApp.setPortIdle('${im}',true)">${m.short}</button>`;
          }).join("")}
        </div>
        <div class="switch-row">
          <div><div style="font-weight:600;">&lt;5% 无交易调仓缓冲带</div><div class="opt-sub">过滤已有持仓 &lt;5% 的周频微调，新开仓与清仓永远立即执行</div></div>
          <div class="toggle ${pref.portBuf !== false ? "on" : ""}" onclick="QTApp.togglePref('PORTFOLIO','portBuf',true)"></div>
        </div>
      </div>
    ` : "";

    const switchesHtml = `
      ${portExtrasHtml}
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
        ${!a.is_portfolio ? `
        <div class="switch-row">
          <div><div style="font-weight:600;">15% 波动率目标控仓</div><div class="opt-sub">切换主图与回测为周频 15% 目标波动率实仓</div></div>
          <div class="toggle ${pref.volMode ? "on" : ""}" onclick="QTApp.togglePref('${curAsset}','volMode',true)"></div>
        </div>` : ""}
      </div>
    `;
    openSheet("策略引擎与风控开关", engHtml + switchesHtml);
  }

  /* ==================== FOOLPROOF GOLD-BRIDGE DUAL-ACCOUNT CALCULATOR ==================== */
  function getDefaultFx() {
    const m = (DATA && DATA.meta) || {};
    return (m.fx_usdcnh && isFinite(m.fx_usdcnh) && m.fx_usdcnh > 4) ? Number(m.fx_usdcnh) : 7.25;
  }

  function solveGoldBridge() {
    const fx = (Number(dualCalc.fx) > 3) ? Number(dualCalc.fx) : getDefaultFx();
    const cnCap = Math.max(0, Number(dualCalc.cnCap) || 0);
    const usCap = Math.max(0, Number(dualCalc.usCap) || 0);
    const usCapCny = usCap * fx;
    const totCny = cnCap + usCapCny;

    const aCN = DATA.assets.CSI300_ETF;
    const aPort = DATA.assets.PORTFOLIO;
    const sPort = E.resolveEngineSlice(DATA, "PORTFOLIO", getPref("PORTFOLIO"));
    const pn = aPort.dates.length;
    const hList = E.parseHoldings(sPort.holdings ? sPort.holdings[pn - 1] : "", aPort.rotation);
    const wMap = { CSI300_ETF: 0, NDX: 0, GOLD: 0, OIL: 0 };
    hList.forEach((h) => { wMap[h.key] = h.wt; });

    const px510300 = aCN.price[aCN.dates.length - 1] || 4.0;
    const px511260 = (DATA.meta && DATA.meta.etf511260_px) || 135.0;
    const bondBull = Boolean(aPort.rotation && aPort.rotation.bond_bull && aPort.rotation.bond_bull[pn - 1]);
    const bondRatio = sPort.bondRatio != null ? sPort.bondRatio : 1.0;

    // Global targets (in 万元 RMB)
    const d300 = totCny * (wMap.CSI300_ETF / 100);
    const dNdx = totCny * (wMap.NDX / 100);
    const dGld = totCny * (wMap.GOLD / 100);
    const dOil = totCny * (wMap.OIL / 100);

    // 1. A-share 510300 strictly in CN account
    const tCn300 = Math.min(cnCap, d300);
    let remCn = Math.max(0, cnCap - tCn300);

    // 2. US account fills NDX + OIL; priority adapts to qdiiChoice so the higher-premium one stays 100% zero-premium in US!
    const usNeedCny = dNdx + dOil;
    const hasUsOverflow = usNeedCny > usCapCny + 0.05;
    const choice = dualCalc.qdiiChoice || "513100";
    let tUsQqqCny = 0, tUsOilCny = 0;
    if (choice === "501018") {
      // User says oil LOF premium is lower -> keep QQQ 100% in US first, let OIL overflow to A-share 501018
      tUsQqqCny = Math.min(usCapCny, dNdx);
      tUsOilCny = Math.min(Math.max(0, usCapCny - tUsQqqCny), dOil);
    } else {
      // Default: keep OIL 100% in US first (avoids oil LOF premium trap), let NDX overflow to A-share 513100
      tUsOilCny = Math.min(usCapCny, dOil);
      tUsQqqCny = Math.min(Math.max(0, usCapCny - tUsOilCny), dNdx);
    }
    let remUsCny = Math.max(0, usCapCny - tUsQqqCny - tUsOilCny);
    const ovNdxCny = Math.max(0, dNdx - tUsQqqCny);
    const ovOilCny = Math.max(0, dOil - tUsOilCny);
    const totOvCny = ovNdxCny + ovOilCny;

    // 3. Gold Two-Way Bridge (zero-premium on both sides!) with Anti-Churn Protection
    const curCnGold = Math.max(0, Number(dualCalc.cnGold) || 0);
    const curUsGoldCny = Math.max(0, Number(dualCalc.usGold) || 0) * fx;
    const curTotGold = curCnGold + curUsGoldCny;
    const goldDiffRatio = totCny > 0 ? Math.abs(dGld - curTotGold) / totCny : 1;
    let tCnGold = 0, tUsGoldCny = 0, goldRouteNote = "";

    if (dGld <= 0.01) {
      tCnGold = 0; tUsGoldCny = 0;
      goldRouteNote = "黄金空仓";
    } else if (sPort.isBuf && curTotGold > 0.05 && goldDiffRatio < 0.05 && curCnGold <= remCn + 0.05 && curUsGoldCny <= remUsCny + 0.05) {
      // Anti-churn: keep existing gold in place without cross-side shuffling!
      tCnGold = Math.min(remCn, curCnGold);
      tUsGoldCny = Math.min(remUsCny, curUsGoldCny);
      remCn = Math.max(0, remCn - tCnGold);
      remUsCny = Math.max(0, remUsCny - tUsGoldCny);
      goldRouteNote = "防倒手锁定原两侧黄金";
    } else if (bondBull && bondRatio > 0) {
      // 511260 is bullish -> put Gold in US free cash first so CN cash keeps earning 511260 10Y bond!
      tUsGoldCny = Math.min(remUsCny, dGld);
      remUsCny = Math.max(0, remUsCny - tUsGoldCny);
      tCnGold = Math.min(remCn, dGld - tUsGoldCny);
      remCn = Math.max(0, remCn - tCnGold);
      goldRouteNote = tUsGoldCny > 0.05 ? "优先美股GLDM，留A股吃十年债511260" : "美股已满，A股518880全额承接黄金";
    } else {
      // 511260 < MA60 (CN idle only 1.5% vs US SGOV 4%+) -> put Gold in CN 518880 first to free US cash for SGOV!
      tCnGold = Math.min(remCn, dGld);
      remCn = Math.max(0, remCn - tCnGold);
      tUsGoldCny = Math.min(remUsCny, dGld - tCnGold);
      remUsCny = Math.max(0, remUsCny - tUsGoldCny);
      goldRouteNote = "国内债退短融，优先A股518880、留美元吃SGOV";
    }

    // 4. Optional A-share QDII Overflow (only when US is full AND user didn't choose "none")
    let tCn513100 = 0, tCn501018 = 0;
    if (choice === "513100" && ovNdxCny > 0.05 && remCn > 0.05) {
      tCn513100 = Math.min(remCn, ovNdxCny);
      remCn = Math.max(0, remCn - tCn513100);
    } else if (choice === "501018") {
      if (ovOilCny > 0.05 && remCn > 0.05) {
        tCn501018 = Math.min(remCn, ovOilCny);
        remCn = Math.max(0, remCn - tCn501018);
      }
      if (ovNdxCny > 0.05 && remCn > 0.05) {
        tCn513100 = Math.min(remCn, ovNdxCny);
        remCn = Math.max(0, remCn - tCn513100);
      }
    }

    // 5. Remaining Idle Cash -> 511260 10Y Bond (if bull) + 511360 in CN; SGOV in US
    const tCnBond = (bondBull && bondRatio > 0) ? (remCn * bondRatio) : 0;
    const tCnCash = Math.max(0, remCn - tCnBond);
    const tUsQqq = tUsQqqCny / fx;
    const tUsOil = tUsOilCny / fx;
    const tUsGold = tUsGoldCny / fx;
    const tUsSgov = Math.max(0, usCap - tUsQqq - tUsOil - tUsGold);

    return {
      fx, cnCap, usCap, usCapCny, totCny, wMap, px510300, px511260, bondBull, bondRatio,
      sPort, hasUsOverflow, totOvCny, ovNdxCny, ovOilCny, goldRouteNote,
      dateStr: aPort.dates[pn - 1] || "",
      targets: {
        cn300: tCn300, cnGold: tCnGold, cn513100: tCn513100, cn501018: tCn501018, cnBond: tCnBond, cnCash: tCnCash,
        usQqq: tUsQqq, usOil: tUsOil, usGold: tUsGold, usSgov: tUsSgov,
      },
    };
  }

  function buildOrderChecklist(items, unitStr, capBase, useBuf, isUsd) {
    const sells = [], buys = [], holds = [];
    items.forEach((it) => {
      const diff = it.tgt - it.cur;
      const pctDiff = capBase > 0 ? (Math.abs(diff) / capBase) * 100 : 0;
      const isZeroEdge = (it.tgt <= 0.005 && it.cur > 0.005) || (it.cur <= 0.005 && it.tgt > 0.005);
      const minAbs = isUsd ? 0.02 : 0.10;
      let kind = "hold";
      if (Math.abs(diff) < minAbs) {
        kind = "hold";
      } else if (!isZeroEdge && !it.isCash && useBuf && pctDiff < 5) {
        kind = "hold";
        it.bufSkipped = true;
      } else {
        kind = diff < 0 ? "sell" : "buy";
      }
      it.diff = diff;
      it.kind = kind;
      if (kind === "sell") sells.push(it);
      else if (kind === "buy") buys.push(it);
      else if (it.tgt > 0.005 || it.cur > 0.005) holds.push(it);
    });
    const ordered = [...sells, ...buys];
    const renderRow = (it, stepNum) => {
      const isBuy = it.kind === "buy";
      const amtTxt = `${isBuy ? "+" : ""}${it.diff.toFixed(2)}${unitStr}`;
      const usdExact = isUsd ? ` ($${Math.round(Math.abs(it.diff) * 10000).toLocaleString()})` : "";
      let lotTxt = "";
      if (!isUsd && it.px && it.px > 0) {
        const lots = Math.floor((Math.abs(it.diff) * 10000) / it.px / 100);
        if (lots > 0) lotTxt = ` · 约 ${lots}手(${lots * 100}股)`;
      }
      const codeBtn = it.code
        ? `<button class="calc-code-copy mono" onclick="QTApp.copyCode('${it.code}')">${it.code} 复制</button>`
        : "";
      return `
        <div class="calc-ticket-row">
          <div style="display:flex;align-items:flex-start;min-width:0;flex:1;">
            <span class="calc-step-badge ${isBuy ? "buy" : "sell"}">${stepNum}</span>
            <div style="min-width:0;">
              <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                <b style="color:var(--text);">${isBuy ? "买入" : "卖出"} ${it.name}</b>
                ${codeBtn}
              </div>
              <div class="mono muted" style="font-size:10px;margin-top:2px;">
                目标 ${it.tgt.toFixed(2)}${unitStr} (现 ${it.cur.toFixed(2)})${lotTxt}${usdExact}
              </div>
              ${it.hint ? `<div style="font-size:10px;color:var(--sub);margin-top:1px;">${it.hint}</div>` : ""}
            </div>
          </div>
          <span class="calc-act-pill ${isBuy ? "buy" : "sell"} mono">${amtTxt}</span>
        </div>
      `;
    };
    const activeHtml = ordered.length
      ? ordered.map((it, idx) => renderRow(it, idx + 1)).join("")
      : `<div style="padding:6px 0;font-size:11.5px;color:var(--down);font-weight:600;">✓ 本账户无需买卖操作，维持现有持仓即可。</div>`;
    const holdHtml = holds.length
      ? `<div class="mono muted" style="font-size:10px;padding-top:6px;margin-top:4px;border-top:1px dashed var(--border);line-height:1.55;">
          维持不动：${holds.map((h) => `${h.name}(${h.code || ""}) ${h.tgt.toFixed(2)}${unitStr}${h.bufSkipped ? "[<5%缓冲]" : ""}`).join(" · ")}
        </div>`
      : "";
    return { ordered, holds, html: activeHtml + holdHtml };
  }

  function computeDualCalcResultHtml() {
    if (!DATA) return "";
    if (dualCalc.mode !== "split") {
      // === MODE 1: FOOLPROOF GOLD-BRIDGE WORKFLOW (Default & Recommended) ===
      const sol = solveGoldBridge();
      lastBridgeSolution = sol;
      const t = sol.targets;
      const cnPct = sol.totCny > 0 ? (sol.cnCap / sol.totCny) * 100 : 70;
      const usPct = 100 - cnPct;

      const curCn300 = Math.max(0, Number(dualCalc.cnHold) || 0);
      const curCnGold = Math.max(0, Number(dualCalc.cnGold) || 0);
      const curCnBond = Math.max(0, Number(dualCalc.cnBond) || 0);
      const curCn513 = Math.max(0, Number(dualCalc.cn513100) || 0);
      const curCn501 = Math.max(0, Number(dualCalc.cn501018) || 0);
      const curCnCash = Math.max(0, sol.cnCap - curCn300 - curCnGold - curCnBond - curCn513 - curCn501);

      const curUsQqq = Math.max(0, Number(dualCalc.usHold) || 0);
      const curUsOil = Math.max(0, Number(dualCalc.usOil) || 0);
      const curUsGold = Math.max(0, Number(dualCalc.usGold) || 0);
      const curUsSgov = Math.max(0, sol.usCap - curUsQqq - curUsOil - curUsGold);

      const cnItems = [
        { name: "沪深300 ETF", code: "510300", tgt: t.cn300, cur: curCn300, px: sol.px510300, hint: `全局A股目标 ${sol.wMap.CSI300_ETF}%` },
        { name: "黄金 ETF", code: "518880", tgt: t.cnGold, cur: curCnGold, px: null, hint: `黄金桥梁 · ${sol.goldRouteNote}` },
        { name: "纳指 ETF(补缺)", code: "513100", tgt: t.cn513100, cur: curCn513, px: null, hint: "下单前核对实时溢价 <2.5%" },
        { name: "南方原油(补缺)", code: "501018", tgt: t.cn501018, cur: curCn501, px: null, hint: "下单前核对实时溢价 <2.5%" },
        { name: "十年国债 ETF", code: "511260", tgt: t.cnBond, cur: curCnBond, px: sol.px511260, hint: sol.bondBull ? "511260 ≥ MA60 闲置吃息" : "511260 < MA60 熔断退短融" },
        { name: "短融/货基", code: "511360", tgt: t.cnCash, cur: curCnCash, px: null, isCash: true, hint: "闲置活期停泊" },
      ];
      const usItems = [
        { name: "原油 ETF", code: "DBO", tgt: t.usOil, cur: curUsOil, hint: `优先美股零溢价 (全局${sol.wMap.OIL}%) · 亦可用USO` },
        { name: "纳指100 ETF", code: "QQQ", tgt: t.usQqq, cur: curUsQqq, hint: `零溢价核心 (全局${sol.wMap.NDX}%) · 亦可用QQQM` },
        { name: "黄金 ETF", code: "GLDM", tgt: t.usGold, cur: curUsGold, hint: `黄金桥梁 · 零溢价 (全局${sol.wMap.GOLD}%)` },
        { name: "超短美债", code: "SGOV", tgt: t.usSgov, cur: curUsSgov, isCash: true, hint: "闲置美元吃 4%+ 短债利息" },
      ];

      const cnPlan = buildOrderChecklist(cnItems, "万", Math.max(1, sol.totCny), sol.sPort.isBuf, false);
      const usPlan = buildOrderChecklist(usItems, "万$", Math.max(1, sol.totCny / sol.fx), sol.sPort.isBuf, true);
      const totalTrades = cnPlan.ordered.length + usPlan.ordered.length;

      // Build plain-text copy memo
      const memoLines = [
        `【量化终端调仓单 · ${sol.dateStr}】`,
        `策略：${sol.sPort.label.split(" ")[0]} · 黄金双边桥梁 (总资产 ¥${sol.totCny.toFixed(1)}万 | A股${cnPct.toFixed(0)}%:美股${usPct.toFixed(0)}%)`,
        `--- A股账户 (先卖后买) ---`,
        ...(cnPlan.ordered.length
          ? cnPlan.ordered.map((x, i) => `${i + 1}. ${x.kind === "buy" ? "买入" : "卖出"} ${x.name}(${x.code}) ${x.diff > 0 ? "+" : ""}${x.diff.toFixed(2)}万 → 目标${x.tgt.toFixed(2)}万`)
          : ["本周无需操作"]),
        `--- 美股账户 (先卖后买) ---`,
        ...(usPlan.ordered.length
          ? usPlan.ordered.map((x, i) => `${i + 1}. ${x.kind === "buy" ? "买入" : "卖出"} ${x.name}(${x.code}) ${x.diff > 0 ? "+" : ""}${x.diff.toFixed(2)}万$ ($${Math.round(Math.abs(x.diff) * 10000)}) → 目标${x.tgt.toFixed(2)}万$`)
          : ["本周无需操作"]),
      ];
      lastCalcCopyText = memoLines.join("\n");

      const verdictHtml = totalTrades === 0
        ? `<div class="calc-verdict chill"><span>🟢 本周无需任何操作（安心躺平）</span><span class="mono">${sol.dateStr}</span></div>`
        : `<div class="calc-verdict action"><span>📋 本周共需操作 ${totalTrades} 笔（严格先卖后买）</span><span class="mono">${sol.dateStr}</span></div>`;

      const ovBoxHtml = sol.hasUsOverflow
        ? `<div class="calc-ov-box">
            <div style="font-size:11px;font-weight:700;color:var(--gold);">⚡ 美股余额已装满，溢出缺口约 ¥${sol.totOvCny.toFixed(1)}万 —— 瞄一眼行情，选溢价更低(&lt;2.5%)的补缺：</div>
            <div class="calc-ov-opts">
              <button class="calc-ov-btn ${(dualCalc.qdiiChoice || "513100") === "513100" ? "active" : ""}" onclick="QTApp.setDualQdiiChoice('513100')">用513100补纳指</button>
              <button class="calc-ov-btn ${dualCalc.qdiiChoice === "501018" ? "active" : ""}" onclick="QTApp.setDualQdiiChoice('501018')">用501018补原油</button>
              <button class="calc-ov-btn ${dualCalc.qdiiChoice === "none" ? "active" : ""}" onclick="QTApp.setDualQdiiChoice('none')">双高溢价·不追</button>
            </div>
          </div>`
        : `<div style="font-size:11px;color:var(--down);margin-bottom:9px;padding:7px 10px;border-radius:9px;background:var(--down-soft);">✓ 本周美股账户余额足以全额覆盖纳指+原油，<b>全程 0 QDII 溢价</b>！</div>`;

      return `
        ${verdictHtml}
        <div class="calc-drift-card">
          <div style="display:flex;justify-content:space-between;align-items:center;font-size:11px;">
            <b>双账户总资产 · ${sol.sPort.label.split(" ")[0]}</b>
            <span class="mono warn" style="font-weight:700;">¥${sol.totCny.toFixed(1)}万 / $${(sol.totCny / sol.fx).toFixed(2)}万</span>
          </div>
          <div class="calc-drift-bar">
            <div style="width:${cnPct.toFixed(1)}%;background:var(--up);"></div>
            <div style="width:${usPct.toFixed(1)}%;background:var(--accent);"></div>
          </div>
          <div style="display:flex;justify-content:space-between;font-size:10px;" class="mono">
            <span class="up">A股 ${cnPct.toFixed(0)}% (¥${sol.cnCap.toFixed(1)}万)</span>
            <span class="muted">汇率 ${sol.fx.toFixed(4)}</span>
            <span class="accent">美股 ${usPct.toFixed(0)}% ($${sol.usCap.toFixed(2)}万)</span>
          </div>
        </div>
        ${ovBoxHtml}
        <div class="calc-ticket">
          <div class="calc-box-hdr">
            <span>🇨🇳 A 股操作清单（按编号先卖后买）</span>
            <span class="mono muted">${cnPlan.ordered.length} 笔</span>
          </div>
          ${cnPlan.html}
        </div>
        <div class="calc-ticket">
          <div class="calc-box-hdr">
            <span>🇺🇸 美股操作清单（按编号先卖后买）</span>
            <span class="mono muted">${usPlan.ordered.length} 笔</span>
          </div>
          ${usPlan.html}
        </div>
        <div class="calc-foot-actions">
          <button class="calc-btn-exec" onclick="QTApp.confirmDualCalcExecuted()">✅ 我已照单执行（记住持仓）</button>
          <button class="calc-btn-copy" onclick="QTApp.copyDualCalcMemo()">📋 复制调仓单</button>
        </div>
        <div class="mono muted" style="font-size:10px;text-align:center;margin-top:6px;">
          ${dualCalc.lastExecDate ? `上次已同步持仓：${dualCalc.lastExecDate} · 下周只需核对总资金即可` : "首次使用或调仓完毕后点「我已照单执行」，以后每周免手填持仓"}
        </div>
      `;
    }

    // === MODE 2: SIMPLE INDEPENDENT SPLIT ACCOUNTS (Zero FX, Zero QDII) ===
    const fx = (Number(dualCalc.fx) > 3) ? Number(dualCalc.fx) : getDefaultFx();
    const cnCap = Math.max(0, Number(dualCalc.cnCap) || 0);
    const usCap = Math.max(0, Number(dualCalc.usCap) || 0);
    const totCny = cnCap + usCap * fx;
    const cnPct = totCny > 0 ? (cnCap / totCny) * 100 : 60;
    const aCN = DATA.assets.CSI300_ETF, aUS = DATA.assets.NDX, aGLD = DATA.assets.GOLD, aOIL = DATA.assets.OIL, aPort = DATA.assets.PORTFOLIO;
    const sCN = E.resolveEngineSlice(DATA, "CSI300_ETF", getPref("CSI300_ETF"));
    const sUS = E.resolveEngineSlice(DATA, "NDX", getPref("NDX"));
    const sGLD = E.resolveEngineSlice(DATA, "GOLD", getPref("GOLD"));
    const sOIL = E.resolveEngineSlice(DATA, "OIL", getPref("OIL"));
    const sPort = E.resolveEngineSlice(DATA, "PORTFOLIO", getPref("PORTFOLIO"));
    const posCN = Math.round(sCN.pos[aCN.dates.length - 1] || 0);
    const posUS = Math.round(sUS.pos[aUS.dates.length - 1] || 0);
    const posGLD = Math.round(sGLD.pos[aGLD.dates.length - 1] || 0);
    const posOIL = Math.round(sOIL.pos[aOIL.dates.length - 1] || 0);
    const px510300 = aCN.price[aCN.dates.length - 1] || 4.0;
    const px511260 = (DATA.meta && DATA.meta.etf511260_px) || 135.0;
    const bondBull = Boolean(aPort.rotation && aPort.rotation.bond_bull && aPort.rotation.bond_bull[aPort.dates.length - 1]);
    const bondRatio = sPort.bondRatio != null ? sPort.bondRatio : 1.0;

    // 2+2 Independent Pockets: CN = 50% 510300 + 50% Gold(518880) + idle 511260; US = 55% QQQ + 45% Oil(DBO) + idle SGOV
    const tCn300 = cnCap * 0.50 * (posCN / 100);
    const tCnGold = cnCap * 0.50 * (posGLD / 100);
    const cnIdle = Math.max(0, cnCap - tCn300 - tCnGold);
    const tCnBond = (bondBull && bondRatio > 0) ? cnIdle * bondRatio : 0;
    const tCnCash = Math.max(0, cnIdle - tCnBond);
    const tUsQqq = usCap * 0.55 * (posUS / 100);
    const tUsOil = usCap * 0.45 * (posOIL / 100);
    const tUsSgov = Math.max(0, usCap - tUsQqq - tUsOil);

    const curCn300 = Math.max(0, Number(dualCalc.cnHold) || 0);
    const curCnGold = Math.max(0, Number(dualCalc.cnGold) || 0);
    const curCnBond = Math.max(0, Number(dualCalc.cnBond) || 0);
    const curUsQqq = Math.max(0, Number(dualCalc.usHold) || 0);
    const curUsOil = Math.max(0, Number(dualCalc.usOil) || 0);

    const cnPlan = buildOrderChecklist([
      { name: "沪深300 ETF", code: "510300", tgt: tCn300, cur: curCn300, px: px510300, hint: `A股口袋50% × 信号${posCN}%` },
      { name: "黄金 ETF", code: "518880", tgt: tCnGold, cur: curCnGold, px: null, hint: `黄金口袋50% × 信号${posGLD}%` },
      { name: "十年国债 ETF", code: "511260", tgt: tCnBond, cur: curCnBond, px: px511260, hint: bondBull ? "≥MA60 闲置承接" : "<MA60 熔断退短融" },
      { name: "短融/货基", code: "511360", tgt: tCnCash, cur: Math.max(0, cnCap - curCn300 - curCnGold - curCnBond), isCash: true },
    ], "万", Math.max(1, cnCap), sPort.isBuf, false);

    const usPlan = buildOrderChecklist([
      { name: "纳指100 ETF", code: "QQQ", tgt: tUsQqq, cur: curUsQqq, hint: `纳指口袋55% × 信号${posUS}%` },
      { name: "原油 ETF", code: "DBO", tgt: tUsOil, cur: curUsOil, hint: `原油口袋45% × 信号${posOIL}%` },
      { name: "超短美债", code: "SGOV", tgt: tUsSgov, cur: Math.max(0, usCap - curUsQqq - curUsOil), isCash: true, hint: "闲置美元吃 4%+ 利息" },
    ], "万$", Math.max(1, usCap), sPort.isBuf, true);

    lastBridgeSolution = {
      dateStr: aPort.dates[aPort.dates.length - 1] || "",
      targets: { cn300: tCn300, cnGold: tCnGold, cn513100: 0, cn501018: 0, cnBond: tCnBond, cnCash: tCnCash, usQqq: tUsQqq, usOil: tUsOil, usGold: 0, usSgov: tUsSgov },
    };
    lastCalcCopyText = `【2+2独立口袋调仓单】总资产¥${totCny.toFixed(1)}万\nA股: ` +
      (cnPlan.ordered.map((x) => `${x.kind === "buy" ? "买" : "卖"}${x.code} ${x.diff.toFixed(2)}万`).join("，") || "不动") +
      `\n美股: ` + (usPlan.ordered.map((x) => `${x.kind === "buy" ? "买" : "卖"}${x.code} ${x.diff.toFixed(2)}万$`).join("，") || "不动");

    return `
      <div class="calc-drift-card">
        <div style="display:flex;justify-content:space-between;font-size:11px;">
          <b>2+2 独立口袋（零溢价 · 极低回撤 -8%）</b>
          <span class="mono warn">¥${totCny.toFixed(1)}万</span>
        </div>
        <div class="calc-drift-bar">
          <div style="width:${cnPct.toFixed(1)}%;background:var(--up);"></div>
          <div style="width:${(100 - cnPct).toFixed(1)}%;background:var(--accent);"></div>
        </div>
        <div style="font-size:10.5px;color:var(--sub);">A股 ${cnPct.toFixed(0)}% (推荐60~65%) · 美股 ${(100 - cnPct).toFixed(0)}% (推荐35~40%) · 4口袋互不干扰</div>
      </div>
      <div class="calc-ticket">
        <div class="calc-box-hdr"><span>🇨🇳 A 股账户 (50%沪深300 + 50%黄金518880)</span></div>
        ${cnPlan.html}
      </div>
      <div class="calc-ticket">
        <div class="calc-box-hdr"><span>🇺🇸 美股账户 (55%纳指QQQ + 45%原油DBO)</span></div>
        ${usPlan.html}
      </div>
      <div class="calc-foot-actions">
        <button class="calc-btn-exec" onclick="QTApp.confirmDualCalcExecuted()">✅ 我已照单执行（记住持仓）</button>
        <button class="calc-btn-copy" onclick="QTApp.copyDualCalcMemo()">📋 复制调仓单</button>
      </div>
    `;
  }

  function openRebalanceCalcSheet() {
    if (!DATA) return;
    const fxVal = (Number(dualCalc.fx) > 3) ? Number(dualCalc.fx) : getDefaultFx();
    const isBridge = dualCalc.mode !== "split";
    const holdOpen = Boolean(dualCalc.holdingsOpen);
    const html = `
      <div class="calc-mode-tabs">
        <button class="calc-mode-btn ${isBridge ? "active" : ""}" onclick="QTApp.setDualCalcMode('bridge')">🧠 黄金桥梁 (7:3 满血)</button>
        <button class="calc-mode-btn ${!isBridge ? "active" : ""}" onclick="QTApp.setDualCalcMode('split')">🛡️ 2+2 独立口袋 (极稳)</button>
      </div>
      <div class="calc-box">
        <div class="calc-box-hdr">
          <span>Step 1 · 核对两账户当前总权益（含现金与债券）</span>
          <span class="mono muted" style="font-size:10px;">仅存本机</span>
        </div>
        <div class="calc-grid-2">
          <div class="calc-field"><label>🇨🇳 A股总权益 (万元)</label><input type="number" inputmode="decimal" step="1" value="${dualCalc.cnCap}" oninput="QTApp.setDualCalcField('cnCap',this.value)" /></div>
          <div class="calc-field"><label>🇺🇸 美股总权益 (万美元)</label><input type="number" inputmode="decimal" step="0.5" value="${dualCalc.usCap}" oninput="QTApp.setDualCalcField('usCap',this.value)" /></div>
        </div>
      </div>
      <button class="calc-hold-toggle" onclick="QTApp.toggleDualHoldings()">
        <span>✏️ 手动核对/修改当前持仓（${dualCalc.lastExecDate ? "已同步至 " + dualCalc.lastExecDate : "首次可填或直接按空仓算"}）</span>
        <span>${holdOpen ? "收起 ▴" : "展开 ▾"}</span>
      </button>
      ${holdOpen ? `
      <div class="calc-box" style="margin-top:-4px;">
        <div class="calc-grid-2">
          <div class="calc-field"><label>A股现持 510300 (万)</label><input type="number" inputmode="decimal" step="0.5" value="${dualCalc.cnHold}" oninput="QTApp.setDualCalcField('cnHold',this.value)" /></div>
          <div class="calc-field"><label>A股现持 黄金518880 (万)</label><input type="number" inputmode="decimal" step="0.5" value="${dualCalc.cnGold}" oninput="QTApp.setDualCalcField('cnGold',this.value)" /></div>
          <div class="calc-field"><label>A股现持 十年债511260 (万)</label><input type="number" inputmode="decimal" step="0.5" value="${dualCalc.cnBond}" oninput="QTApp.setDualCalcField('cnBond',this.value)" /></div>
          <div class="calc-field"><label>参考汇率 USD/CNH</label><input type="number" inputmode="decimal" step="0.01" value="${fxVal.toFixed(4)}" oninput="QTApp.setDualCalcField('fx',this.value)" /></div>
          ${isBridge ? `
          <div class="calc-field"><label>A股现持 纳指513100 (万)</label><input type="number" inputmode="decimal" step="0.5" value="${dualCalc.cn513100}" oninput="QTApp.setDualCalcField('cn513100',this.value)" /></div>
          <div class="calc-field"><label>A股现持 原油501018 (万)</label><input type="number" inputmode="decimal" step="0.5" value="${dualCalc.cn501018}" oninput="QTApp.setDualCalcField('cn501018',this.value)" /></div>
          ` : ""}
          <div class="calc-field"><label>美股现持 QQQ (万$)</label><input type="number" inputmode="decimal" step="0.2" value="${dualCalc.usHold}" oninput="QTApp.setDualCalcField('usHold',this.value)" /></div>
          <div class="calc-field"><label>美股现持 DBO原油 (万$)</label><input type="number" inputmode="decimal" step="0.2" value="${dualCalc.usOil}" oninput="QTApp.setDualCalcField('usOil',this.value)" /></div>
          ${isBridge ? `<div class="calc-field"><label>美股现持 GLDM黄金 (万$)</label><input type="number" inputmode="decimal" step="0.2" value="${dualCalc.usGold}" oninput="QTApp.setDualCalcField('usGold',this.value)" /></div>` : ""}
        </div>
      </div>` : ""}
      <div id="dualCalcResult">${computeDualCalcResultHtml()}</div>
    `;
    openSheet("傻瓜式双账户调仓计算器", html);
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
        <div><b>版本：</b>量化决策终端 Pro v5.8（黄金双边桥梁傻瓜计算器 · 十年国债511260 · 黑金版）</div>
        <div><b>行情截止：</b>A股 ${m.domestic_last || "-"} ｜ 海外 ${m.overseas_last || "-"}</div>
        <div><b>数据范围：</b>${DATA.assets.CSI300_ETF.dates[0]} ~ ${DATA.assets.CSI300_ETF.dates[DATA.assets.CSI300_ETF.dates.length - 1]} (${DATA.assets.CSI300_ETF.dates.length}交易日)</div>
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
      if (fsOpen) {
        if (changed) {
          const n = DATA.assets[curAsset].dates.length;
          chartState.market.end = n - 1;
          chartState.market.start = Math.max(0, n - viewDays);
          chartState.market.crossIdx = -1;
          chartState.market.crossLocked = false;
        }
        drawFullscreenCharts();
        if (curTab === "market") renderMarketPage(false);
        return;
      }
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
      if (fsOpen) drawFullscreenCharts();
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
    toggleAnnoBar() {
      annoBarOpen = !annoBarOpen;
      document.getElementById("annoBar").classList.toggle("open", annoBarOpen);
      const b = document.getElementById("btnAnnoToggle");
      if (b) b.classList.toggle("on", annoBarOpen);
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
      if (curTab === "market") renderMarketPage(false);
      if (fsOpen) drawFullscreenCharts();
    },
    clearCross() {
      chartState.market.crossIdx = -1;
      chartState.market.crossLocked = false;
      if (curTab === "market") renderMarketPage(false);
      if (fsOpen) drawFullscreenCharts();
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
      if (fsOpen) drawFullscreenCharts();
    },
    setPortEngine(ek) {
      getPref("PORTFOLIO").engine = ek;
      savePrefs();
      renderPortfolioPage(false);
      renderHome();
      if (fsOpen && curAsset === "PORTFOLIO") drawFullscreenCharts();
    },
    cyclePortIdle() {
      const pref = getPref("PORTFOLIO");
      if (pref.engine === "binary") {
        showToast("买入持有(B&H)始终满仓，无闲置资金可配国债");
        return;
      }
      const idx = E.PORT_IDLE_ORDER.indexOf(pref.idleMode || "bond100");
      pref.idleMode = E.PORT_IDLE_ORDER[(idx + 1) % E.PORT_IDLE_ORDER.length];
      savePrefs();
      renderAll();
      if (fsOpen) drawFullscreenCharts();
      showToast("闲置引擎已切换：" + E.PORT_IDLE_META[pref.idleMode].desc);
    },
    setPortIdle(im, keepSheet) {
      const pref = getPref("PORTFOLIO");
      pref.idleMode = im;
      savePrefs();
      if (keepSheet) openStrategySheet();
      renderAll();
      if (fsOpen) drawFullscreenCharts();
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
    stepPortCross(delta) {
      const p = DATA.assets.PORTFOLIO;
      const st = chartState.port;
      const n = p.dates.length;
      const next = Math.max(0, Math.min(n - 1, (st.crossIdx >= 0 ? st.crossIdx : n - 1) + delta));
      st.crossIdx = next;
      st.crossLocked = true;
      if (next < st.start) { const sp = st.end - st.start; st.start = next; st.end = next + sp; }
      if (next > st.end) { const sp = st.end - st.start; st.end = next; st.start = Math.max(0, next - sp); }
      drawPortfolioCharts();
    },
    clearPortCross() {
      chartState.port.crossIdx = -1;
      chartState.port.crossLocked = false;
      drawPortfolioCharts();
    },
    togglePortRelPct() {
      UI.portRelPct = !UI.portRelPct;
      saveUI();
      if (curTab === "portfolio") renderPortfolioPage(false);
      if (curTab === "market") renderMarketPage(false);
      if (fsOpen) drawFullscreenCharts();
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
      if (aEl) aEl.innerHTML = live.allocHtml + live.bondHtml + live.cashHtml;
      if (rEl) rEl.innerHTML = live.rebalHtml;
    },
    openRebalanceCalcSheet,
    setDualCalcMode(m) {
      dualCalc.mode = m;
      saveDualCalc();
      openRebalanceCalcSheet();
    },
    toggleDualHoldings() {
      dualCalc.holdingsOpen = !dualCalc.holdingsOpen;
      saveDualCalc();
      openRebalanceCalcSheet();
    },
    setDualQdiiChoice(c) {
      dualCalc.qdiiChoice = c;
      saveDualCalc();
      const box = document.getElementById("dualCalcResult");
      if (box) box.innerHTML = computeDualCalcResultHtml();
    },
    setDualCalcField(k, v) {
      const num = parseFloat(v);
      dualCalc[k] = isFinite(num) ? num : 0;
      saveDualCalc();
      const box = document.getElementById("dualCalcResult");
      if (box) box.innerHTML = computeDualCalcResultHtml();
    },
    confirmDualCalcExecuted() {
      if (!lastBridgeSolution || !lastBridgeSolution.targets) return;
      const t = lastBridgeSolution.targets;
      dualCalc.cnHold = Number(t.cn300.toFixed(2));
      dualCalc.cnGold = Number(t.cnGold.toFixed(2));
      dualCalc.cnBond = Number(t.cnBond.toFixed(2));
      dualCalc.cn513100 = Number(t.cn513100.toFixed(2));
      dualCalc.cn501018 = Number(t.cn501018.toFixed(2));
      dualCalc.usHold = Number(t.usQqq.toFixed(2));
      dualCalc.usOil = Number(t.usOil.toFixed(2));
      dualCalc.usGold = Number(t.usGold.toFixed(2));
      dualCalc.lastExecDate = lastBridgeSolution.dateStr || new Date().toISOString().slice(0, 10);
      dualCalc.holdingsOpen = false;
      saveDualCalc();
      G.haptic(14);
      openRebalanceCalcSheet();
      showToast("已将当前目标同步为最新持仓！下周无需再手填");
    },
    copyCode(code) {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(code).catch(() => {});
        }
      } catch {}
      G.haptic(8);
      showToast("已复制代码：" + code);
    },
    copyDualCalcMemo() {
      if (!lastCalcCopyText) return;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(lastCalcCopyText).catch(() => {});
        }
      } catch {}
      G.haptic(10);
      showToast("已复制本周傻瓜调仓单到剪贴板");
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
      if (fsOpen) drawFullscreenCharts();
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
    openPortfolioFullscreen() {
      curAsset = "PORTFOLIO";
      viewDays = portDays;
      const n = DATA.assets.PORTFOLIO.dates.length;
      chartState.market.end = n - 1;
      chartState.market.start = Math.max(0, n - viewDays);
      chartState.market.crossIdx = chartState.port.crossIdx;
      chartState.market.crossLocked = chartState.port.crossLocked;
      this.openFullscreen();
    },
    toggleFsSide() {
      fsSideOpen = !fsSideOpen;
      layoutFullscreen();
      drawFullscreenCharts();
    },
    closeFullscreen() {
      fsOpen = false;
      document.getElementById("fsOverlay").classList.remove("open");
      if (screen.orientation && screen.orientation.unlock) {
        try { screen.orientation.unlock(); } catch {}
      }
      if (curTab === "portfolio") renderPortfolioPage(false);
      else drawMarketCharts();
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
        const res = await S.syncFromRemote(CFG, DATA);
        lastSyncDiag = res.diag || [];
        if (res.ok && res.data) {
          DATA = res.data;
          E.clearCaches();
          renderAll();
          showToast(`同步成功 (${res.label}) · 最新至 ${DATA.meta.overseas_last || DATA.meta.domestic_last}`);
        } else if (res.staleRemote) {
          showToast(`已拦截旧版云端覆盖（${res.staleReason}），完整历史已受保护`);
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
