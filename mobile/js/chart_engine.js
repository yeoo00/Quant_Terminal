/* ==================== Scientific + Eastmoney Pro HiDPI Canvas Chart Engine (v5.6 Perf-Tuned) ==================== */
(function (global) {
  "use strict";

  const E = global.QTEngine;
  const PAD_L = 8;
  const PAD_R = 56;
  const FONT_MONO = '"IBM Plex Mono", ui-monospace, monospace';
  const FONT_SANS = '"IBM Plex Sans", "HarmonyOS Sans SC", sans-serif';

  /* Cached Theme Palette — zero getComputedStyle() layout thrashing during 60fps gestures */
  let _cachedTheme = null;
  function invalidateThemeCache() { _cachedTheme = null; }

  function getTheme() {
    if (_cachedTheme) return _cachedTheme;
    const cs = getComputedStyle(document.documentElement);
    const isLight = document.documentElement.getAttribute("data-theme") === "light";
    const get = (k, fb) => (cs.getPropertyValue(k) || fb).trim();
    _cachedTheme = {
      isLight,
      bg: get("--chart-bg", isLight ? "#ffffff" : "#070a0f"),
      text: get("--text", isLight ? "#0f172a" : "#f1f5f9"),
      text2: get("--text-2", isLight ? "#334155" : "#cbd5e1"),
      sub: get("--sub", isLight ? "#64748b" : "#8896ae"),
      dim: get("--dim", isLight ? "#94a3b8" : "#5c6980"),
      grid: isLight ? "rgba(15, 23, 42, 0.075)" : "rgba(148, 163, 184, 0.085)",
      gridStrong: isLight ? "rgba(15, 23, 42, 0.16)" : "rgba(148, 163, 184, 0.18)",
      up: get("--up", "#f04452"),
      down: get("--down", "#00b578"),
      accent: get("--accent", "#3b82f6"),
      gold: get("--gold", "#f5a623"),
      purple: get("--purple", "#a78bfa"),
      cyan: get("--cyan", "#22d3ee"),
      orange: get("--orange", "#fb923c"),
      pillBg: isLight ? "rgba(255, 255, 255, 0.92)" : "rgba(10, 14, 22, 0.90)",
      priceLine: isLight ? "#0f172a" : "#f1f5f9",
      areaTop: isLight ? "rgba(37, 99, 235, 0.14)" : "rgba(59, 130, 246, 0.20)",
      areaBot: isLight ? "rgba(37, 99, 235, 0.0)" : "rgba(59, 130, 246, 0.0)",
      crossLine: isLight ? "rgba(37, 99, 235, 0.65)" : "rgba(245, 166, 35, 0.78)",
      crossPillBg: isLight ? "#0f172a" : "#f5a623",
      crossPillText: isLight ? "#ffffff" : "#080b11",
    };
    return _cachedTheme;
  }

  /* Cap DPR at 2.0 on 3x Android/HarmonyOS screens for 2x faster GPU fillrate with crisp edges */
  function setupHiDPI(canvas, overrideW, overrideH) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2.0);
    const w = Math.max(60, Math.round(overrideW || canvas.offsetWidth || canvas.clientWidth || 300));
    const h = Math.max(24, Math.round(overrideH || canvas.offsetHeight || canvas.clientHeight || 120));
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    const ctx = canvas.getContext("2d", { alpha: false });
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h, dpr };
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  }

  /* Fast Min-Max Bucketed Polyline Tracer (keeps 19-year 4700-bar views at 60fps without losing peaks) */
  function traceSeriesPath(ctx, arr, i0, i1, xOf, yOf, cw, transformFn) {
    const count = i1 - i0 + 1;
    const maxPts = Math.max(120, Math.round(cw * 1.4));
    let started = false;
    if (count <= maxPts) {
      for (let i = i0; i <= i1; i++) {
        const raw = arr[i];
        if (raw == null || !isFinite(raw)) { started = false; continue; }
        const v = transformFn ? transformFn(raw) : raw;
        const x = xOf(i), y = yOf(v);
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      }
      return;
    }
    const bucketSize = count / (cw * 0.95);
    for (let b = 0; b < Math.ceil(count / bucketSize); b++) {
      const b0 = i0 + Math.floor(b * bucketSize);
      const b1 = Math.min(i1, i0 + Math.floor((b + 1) * bucketSize) - 1);
      let minV = Infinity, maxV = -Infinity, minI = -1, maxI = -1;
      for (let i = b0; i <= b1; i++) {
        const raw = arr[i];
        if (raw == null || !isFinite(raw)) continue;
        const v = transformFn ? transformFn(raw) : raw;
        if (v < minV) { minV = v; minI = i; }
        if (v > maxV) { maxV = v; maxI = i; }
      }
      if (minI < 0) { started = false; continue; }
      const pts = minI <= maxI ? [[minI, minV], [maxI, maxV]] : [[maxI, maxV], [minI, minV]];
      for (let p = 0; p < pts.length; p++) {
        const x = xOf(pts[p][0]), y = yOf(pts[p][1]);
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      }
    }
  }

  /* ==================== MAIN PRICE / PORTFOLIO CHART ==================== */
  function drawMainChart(canvas, opts) {
    const {
      asset: a,
      slice: s,
      assetKey,
      i0,
      i1,
      crossIdx,
      overlays,
      drawings,
      pendingDrawing,
      rangeSel,
      isFs,
      portRelPct,
    } = opts;

    const T = getTheme();
    const { ctx, w, h } = setupHiDPI(canvas);
    ctx.fillStyle = T.bg;
    ctx.fillRect(0, 0, w, h);

    const dates = a.dates;
    const price = s.mainPrice;
    const benchArr = (a.is_rotation && a.rotation && Array.isArray(a.rotation.bench_nav)) ? a.rotation.bench_nav : null;
    const useRelPct = Boolean(a.is_rotation && portRelPct);
    const ma20 = a.is_rotation ? null : a.ma20;
    const ma60 = a.is_rotation ? null : a.ma60;
    const stopPx = s.stopPx;
    const pos = s.pos;
    const count = Math.max(2, i1 - i0 + 1);

    // Base anchor for left-edge zeroed relative return (%)
    let baseMain = 1, baseBench = 1;
    if (useRelPct) {
      for (let i = i0; i <= i1; i++) {
        if (price[i] != null && price[i] > 0) { baseMain = price[i]; break; }
      }
      if (benchArr) {
        for (let i = i0; i <= i1; i++) {
          if (benchArr[i] != null && benchArr[i] > 0) { baseBench = benchArr[i]; break; }
        }
      }
    }
    const toMainDisp = useRelPct ? (v) => (v / baseMain - 1) * 100 : null;
    const toBenchDisp = useRelPct ? (v) => (v / baseBench - 1) * 100 : null;
    const fmtDispY = (v) => useRelPct ? ((v >= 0 ? "+" : "") + v.toFixed(Math.abs(v) >= 100 ? 0 : 1) + "%") : E.fmtPrice(v);

    const padL = PAD_L;
    const padR = PAD_R;
    const padT = overlays.waves ? 28 : 16;
    const padB = 22;
    const cw = w - padL - padR;
    const ch = h - padT - padB;

    // 1. Compute Y bounds
    let ymin = Infinity, ymax = -Infinity, hiIdx = i0, loIdx = i0;
    for (let i = i0; i <= i1; i++) {
      const raw = price[i];
      if (raw != null && isFinite(raw)) {
        const v = toMainDisp ? toMainDisp(raw) : raw;
        if (v < ymin) { ymin = v; loIdx = i; }
        if (v > ymax) { ymax = v; hiIdx = i; }
      }
      if (benchArr && overlays.ma20 && benchArr[i] != null) {
        const bv = toBenchDisp ? toBenchDisp(benchArr[i]) : benchArr[i];
        if (bv < ymin) ymin = bv;
        if (bv > ymax) ymax = bv;
      }
      if (!useRelPct) {
        if (overlays.ma20 && ma20 && ma20[i] != null) {
          if (ma20[i] < ymin) ymin = ma20[i];
          if (ma20[i] > ymax) ymax = ma20[i];
        }
        if (overlays.ma60 && ma60 && ma60[i] != null) {
          if (ma60[i] < ymin) ymin = ma60[i];
          if (ma60[i] > ymax) ymax = ma60[i];
        }
        if (overlays.stop && stopPx && stopPx[i] != null && (pos[i] || 0) > 0) {
          if (stopPx[i] < ymin) ymin = stopPx[i];
        }
      }
    }
    if (!isFinite(ymin) || !isFinite(ymax)) { ymin = 0; ymax = 1; }
    const isLog = Boolean(!useRelPct && overlays.logScale && ymin > 0);
    if (isLog) {
      const lmin = Math.log(ymin), lmax = Math.log(ymax);
      const lr = Math.max(0.02, lmax - lmin);
      ymin = Math.exp(lmin - lr * 0.10);
      ymax = Math.exp(lmax + lr * 0.12);
    } else {
      const yr = (ymax - ymin) || Math.max(1e-3, Math.abs(ymax) * 0.05);
      ymin -= yr * 0.10;
      ymax += yr * 0.12;
    }

    const xOf = (idx) => padL + ((idx - i0) / Math.max(1, count - 1)) * cw;
    const yOf = (val) => {
      if (isLog) {
        const lv = Math.log(Math.max(1e-6, val));
        const lmin = Math.log(Math.max(1e-6, ymin));
        const lmax = Math.log(Math.max(1e-6, ymax));
        return padT + (1 - (lv - lmin) / Math.max(1e-9, lmax - lmin)) * ch;
      }
      return padT + (1 - (val - ymin) / Math.max(1e-9, ymax - ymin)) * ch;
    };
    const yToVal = (py) => {
      const frac = 1 - (py - padT) / Math.max(1, ch);
      let dispVal;
      if (isLog) {
        const lmin = Math.log(Math.max(1e-6, ymin));
        const lmax = Math.log(Math.max(1e-6, ymax));
        dispVal = Math.exp(lmin + frac * (lmax - lmin));
      } else {
        dispVal = ymin + frac * (ymax - ymin);
      }
      return useRelPct ? baseMain * (1 + dispVal / 100) : dispVal;
    };

    const { waves, changes } = E.analyzeWavesAndChanges(a, s, assetKey);

    // 2. 5-Tier Exposure Zone Shading + Top Micro-Ribbon (Merged Contiguous Blocks)
    if (overlays.zone) {
      const halfStep = (cw / Math.max(1, count - 1)) * 0.5;
      let runStart = i0;
      let runBand = E.posBandId(pos[i0] || 0);
      for (let i = i0 + 1; i <= i1 + 1; i++) {
        const b = i <= i1 ? E.posBandId(pos[i] || 0) : -1;
        if (b !== runBand) {
          if (runBand > 0) {
            const cfg = E.POS_BANDS[runBand];
            const x1 = Math.max(padL, xOf(runStart) - halfStep);
            const x2 = Math.min(w - padR, xOf(i - 1) + halfStep);
            const rw = Math.max(1, x2 - x1);
            ctx.fillStyle = T.isLight ? cfg.fillLight : cfg.fillDark;
            ctx.fillRect(x1, padT, rw, ch);
            ctx.fillStyle = cfg.solid;
            ctx.fillRect(x1, padT, rw, 2.5);
          }
          runStart = i;
          runBand = b;
        }
      }
    }

    // 3. Scientific Nice-Number Horizontal Grid & Right Y-Axis
    const yTicks = E.computeNiceTicks(ymin, ymax, isFs ? 6 : 5, isLog);
    const lastDispV = price[i1] != null ? (toMainDisp ? toMainDisp(price[i1]) : price[i1]) : null;
    const crossDispV = (crossIdx >= i0 && crossIdx <= i1 && price[crossIdx] != null)
      ? (toMainDisp ? toMainDisp(price[crossIdx]) : price[crossIdx]) : null;
    const lastPriceY = lastDispV != null ? yOf(lastDispV) : -999;
    const crossPriceY = crossDispV != null ? yOf(crossDispV) : -999;

    ctx.font = `500 9.5px ${FONT_MONO}`;
    ctx.textAlign = "right";
    yTicks.forEach((tv) => {
      const y = yOf(tv);
      if (y < padT - 2 || y > padT + ch + 2) return;
      ctx.save();
      ctx.strokeStyle = (useRelPct && Math.abs(tv) < 1e-6) ? T.gridStrong : T.grid;
      ctx.lineWidth = 1;
      if (!(useRelPct && Math.abs(tv) < 1e-6)) ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(padL, Math.round(y) + 0.5);
      ctx.lineTo(w - padR, Math.round(y) + 0.5);
      ctx.stroke();
      ctx.restore();
      if (Math.abs(y - lastPriceY) > 13 && Math.abs(y - crossPriceY) > 13) {
        ctx.fillStyle = T.sub;
        ctx.fillText(fmtDispY(tv), w - 4, y + 3);
      }
    });

    // Vertical date grid & X-axis labels
    const xTickCount = isFs ? 6 : 4;
    for (let t = 0; t < xTickCount; t++) {
      const idx = Math.round(i0 + ((i1 - i0) * t) / (xTickCount - 1));
      const x = xOf(idx);
      ctx.save();
      ctx.strokeStyle = T.grid;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 4]);
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, padT);
      ctx.lineTo(Math.round(x) + 0.5, padT + ch);
      ctx.stroke();
      ctx.restore();
      const lbl = (dates[idx] || "").slice(2);
      ctx.fillStyle = T.sub;
      ctx.textAlign = t === 0 ? "left" : (t === xTickCount - 1 ? "right" : "center");
      ctx.fillText(lbl, t === 0 ? padL : (t === xTickCount - 1 ? w - padR : x), h - 6);
    }

    // Axis separator hairline
    ctx.strokeStyle = T.gridStrong;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(w - padR + 0.5, padT);
    ctx.lineTo(w - padR + 0.5, padT + ch);
    ctx.moveTo(padL, padT + ch + 0.5);
    ctx.lineTo(w - padR, padT + ch + 0.5);
    ctx.stroke();

    // 4. Price Area Fill (Decimated for 60fps on 19-year views)
    if (!overlays.colorLine) {
      const grad = ctx.createLinearGradient(0, padT, 0, padT + ch);
      grad.addColorStop(0, T.areaTop);
      grad.addColorStop(1, T.areaBot);
      ctx.beginPath();
      const step = Math.max(1, Math.floor(count / (cw * 1.2)));
      let firstX = null, lastX = null;
      for (let i = i0; i <= i1; i += step) {
        const raw = price[i];
        if (raw == null) continue;
        const x = xOf(i), y = yOf(toMainDisp ? toMainDisp(raw) : raw);
        if (firstX === null) { firstX = x; ctx.moveTo(x, padT + ch); ctx.lineTo(x, y); }
        else ctx.lineTo(x, y);
        lastX = x;
      }
      if (price[i1] != null && lastX !== xOf(i1)) {
        lastX = xOf(i1);
        ctx.lineTo(lastX, yOf(toMainDisp ? toMainDisp(price[i1]) : price[i1]));
      }
      if (firstX !== null) {
        ctx.lineTo(lastX, padT + ch);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();
      }
    }

    function drawLine(arr, color, lw, dash, tf) {
      if (!arr) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      if (dash) ctx.setLineDash(dash);
      ctx.beginPath();
      traceSeriesPath(ctx, arr, i0, i1, xOf, yOf, cw, tf);
      ctx.stroke();
      ctx.restore();
    }

    // 5. Overlays: Benchmark / MA60 / MA20 / Trailing Stop
    if (benchArr) {
      if (overlays.ma20) drawLine(benchArr, T.sub, 1.35, [5, 3], toBenchDisp);
    } else {
      if (overlays.ma60) drawLine(ma60, T.purple, 1.15);
      if (overlays.ma20) drawLine(ma20, T.gold, 1.25);
    }
    if (!useRelPct && overlays.stop && stopPx) {
      ctx.save();
      ctx.strokeStyle = T.up;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      let started = false;
      const step = Math.max(1, Math.floor(count / (cw * 1.2)));
      for (let i = i0; i <= i1; i += step) {
        const v = (pos[i] || 0) > 0 ? stopPx[i] : null;
        if (v == null || !isFinite(v)) { started = false; continue; }
        const x = xOf(i), y = yOf(v);
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    }

    // 6. Main Price Curve
    if (overlays.colorLine && count <= 1400) {
      ctx.save();
      ctx.lineWidth = 1.85;
      ctx.lineCap = "round";
      for (let i = i0 + 1; i <= i1; i++) {
        if (price[i] == null || price[i - 1] == null) continue;
        ctx.strokeStyle = price[i] >= price[i - 1] ? T.up : T.down;
        ctx.beginPath();
        ctx.moveTo(xOf(i - 1), yOf(toMainDisp ? toMainDisp(price[i - 1]) : price[i - 1]));
        ctx.lineTo(xOf(i), yOf(toMainDisp ? toMainDisp(price[i]) : price[i]));
        ctx.stroke();
      }
      ctx.restore();
    } else {
      drawLine(price, T.priceLine, 1.9, null, toMainDisp);
    }

    // 7. Holding-Wave Interval Brackets & Return Pills
    if (overlays.waves && waves.length) {
      ctx.save();
      let lastLblRight = padL - 4;
      for (const wv of waves) {
        if (wv.endIdx < i0 || wv.startIdx > i1) continue;
        const xL = Math.max(padL, xOf(Math.max(i0, wv.startIdx)));
        const xR = Math.min(w - padR, xOf(Math.min(i1, wv.endIdx)));
        const bw = xR - xL;

        ctx.strokeStyle = T.isLight ? "rgba(15,23,42,0.14)" : "rgba(226,232,240,0.18)";
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 3]);
        if (wv.startIdx >= i0 && wv.startIdx <= i1) {
          const sx = xOf(wv.startIdx);
          ctx.beginPath(); ctx.moveTo(sx, padT + 2); ctx.lineTo(sx, padT + ch); ctx.stroke();
        }
        if (!wv.isOpen && wv.endIdx + 1 >= i0 && wv.endIdx + 1 <= i1) {
          const ex = xOf(wv.endIdx + 1);
          ctx.beginPath(); ctx.moveTo(ex, padT + 2); ctx.lineTo(ex, padT + ch); ctx.stroke();
        }
        ctx.setLineDash([]);

        if (bw < 14) continue;
        const brY = 12;
        const up = wv.retPct >= 0;
        const col = up ? T.up : T.down;
        const retTxt = `${up ? "+" : ""}${wv.retPct.toFixed(1)}%`;
        const spanTxt = `${wv.startDt.slice(5)}~${wv.isOpen ? "今" : wv.endDt.slice(5)}`;
        const lbl = bw >= 145 ? `${spanTxt}(${wv.days}日) ${retTxt}` : (bw >= 88 ? `${spanTxt} ${retTxt}` : retTxt);

        ctx.strokeStyle = col;
        ctx.globalAlpha = 0.55;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(xL + 1, brY + 5); ctx.lineTo(xL + 1, brY); ctx.lineTo(xR - 1, brY); ctx.lineTo(xR - 1, brY + 5);
        ctx.stroke();
        ctx.globalAlpha = 1;

        ctx.font = `600 9px ${FONT_MONO}`;
        const tw = ctx.measureText(lbl).width + 8;
        const cx = (xL + xR) / 2;
        const pxL = Math.max(padL + 2, Math.min(w - padR - tw - 2, cx - tw / 2));
        if (tw <= bw + 26 && pxL >= lastLblRight + 3) {
          roundRectPath(ctx, pxL, brY - 6, tw, 13, 3);
          ctx.fillStyle = T.pillBg;
          ctx.fill();
          ctx.strokeStyle = col;
          ctx.lineWidth = 0.8;
          ctx.stroke();
          ctx.fillStyle = col;
          ctx.textAlign = "left";
          ctx.fillText(lbl, pxL + 4, brY + 3.5);
          lastLblRight = pxL + tw;
        }
      }
      ctx.restore();
    }

    // 8. Position Change-Day Signals with 2D Staggered Anti-Collision Placement (Desktop fb64af22 Parity!)
    if (overlays.signals && count <= 900) {
      ctx.save();
      const placedBoxes = []; // { x1, y1, x2, y2 }
      const overlaps = (x1, y1, x2, y2) =>
        placedBoxes.some((b) => !(x2 + 3 < b.x1 || x1 - 3 > b.x2 || y2 + 2 < b.y1 || y1 - 2 > b.y2));
      const showDateInTag = count <= 240;

      for (const chg of changes) {
        if (chg.idx < i0 || chg.idx > i1) continue;
        const raw = price[chg.idx];
        if (raw == null) continue;
        const cx = xOf(chg.idx);
        const cy = yOf(toMainDisp ? toMainDisp(raw) : raw);
        const triY = chg.isUp ? Math.min(padT + ch - 7, cy + 9) : Math.max(padT + 9, cy - 9);

        ctx.fillStyle = chg.color;
        ctx.beginPath();
        if (chg.isUp) {
          ctx.moveTo(cx, triY - 4.8); ctx.lineTo(cx - 4, triY + 2.5); ctx.lineTo(cx + 4, triY + 2.5);
        } else {
          ctx.moveTo(cx, triY + 4.8); ctx.lineTo(cx - 4, triY - 2.5); ctx.lineTo(cx + 4, triY - 2.5);
        }
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = T.bg;
        ctx.lineWidth = 1;
        ctx.stroke();

        const txt = showDateInTag ? `${chg.shortTag} ${chg.date.slice(5)}` : chg.shortTag;
        ctx.font = `600 8.5px ${FONT_MONO}`;
        const tw = ctx.measureText(txt).width + 7;
        const th = 12.5;
        const tx = Math.max(padL + 2, Math.min(w - padR - tw - 2, cx - tw / 2));

        // Try 3 staggered vertical tiers before skipping
        const baseY = chg.isUp ? triY + 5 : triY - 17;
        const offsets = chg.isUp ? [0, 15, -24] : [0, -15, 24];
        let chosenY = null;
        for (let oi = 0; oi < offsets.length; oi++) {
          const candY = Math.max(padT + 3, Math.min(padT + ch - th - 2, baseY + offsets[oi]));
          if (!overlaps(tx, candY, tx + tw, candY + th)) {
            chosenY = candY;
            break;
          }
        }
        if (chosenY !== null) {
          placedBoxes.push({ x1: tx, y1: chosenY, x2: tx + tw, y2: chosenY + th });
          roundRectPath(ctx, tx, chosenY, tw, th, 3);
          ctx.fillStyle = T.pillBg;
          ctx.fill();
          ctx.strokeStyle = chg.color;
          ctx.lineWidth = 0.8;
          ctx.stroke();
          ctx.fillStyle = chg.color;
          ctx.textAlign = "left";
          ctx.fillText(txt, tx + 3.5, chosenY + 9);
        }
      }
      ctx.restore();
    }

    // 9. Peak High / Low Scientific Callouts
    if (overlays.peaks) {
      const drawPeak = (idx, isHigh) => {
        const raw = price[idx];
        if (raw == null) return;
        const v = toMainDisp ? toMainDisp(raw) : raw;
        const x = xOf(idx), y = yOf(v);
        const txt = (isHigh ? "H " : "L ") + fmtDispY(v);
        ctx.save();
        ctx.font = `600 9.5px ${FONT_MONO}`;
        const tw = ctx.measureText(txt).width;
        const goLeft = x > padL + cw * 0.62;
        const col = isHigh ? T.up : T.down;
        const lineEnd = goLeft ? x - 12 : x + 12;
        const ty = isHigh ? Math.max(padT + 10, y - 5) : Math.min(padT + ch - 4, y + 11);

        ctx.strokeStyle = col;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(lineEnd, ty - 2);
        ctx.stroke();
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(x, y, 2.2, 0, Math.PI * 2);
        ctx.fill();

        ctx.textAlign = goLeft ? "right" : "left";
        const tx = goLeft ? Math.max(padL + tw, lineEnd - 2) : Math.min(w - padR - tw, lineEnd + 2);
        ctx.fillText(txt, tx, ty + 1);
        ctx.restore();
      };
      drawPeak(hiIdx, true);
      drawPeak(loIdx, false);
    }

    // 10. Persisted + Live Preview Drawings (Cached DateMap -> Zero per-frame allocation!)
    const dateMap = E.getDateMap(a);
    function drawOneDrawing(dr, isPreview) {
      ctx.save();
      if (isPreview) ctx.setLineDash([4, 3]);
      if (dr.type === "hline") {
        const dv = toMainDisp ? toMainDisp(dr.p1.v) : dr.p1.v;
        const y = yOf(dv);
        if (y >= padT && y <= padT + ch) {
          ctx.strokeStyle = T.cyan;
          ctx.lineWidth = 1.4;
          ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
          roundRectPath(ctx, w - padR + 2, y - 7.5, padR - 4, 15, 3);
          ctx.fillStyle = T.cyan; ctx.fill();
          ctx.fillStyle = "#080b11"; ctx.font = `600 9px ${FONT_MONO}`; ctx.textAlign = "right";
          ctx.fillText(fmtDispY(dv), w - 4, y + 3);
        }
      } else if (dr.p2) {
        const idx1 = dateMap.has(dr.p1.d) ? dateMap.get(dr.p1.d) : i0;
        const idx2 = dateMap.has(dr.p2.d) ? dateMap.get(dr.p2.d) : i1;
        const x1 = xOf(idx1), y1 = yOf(toMainDisp ? toMainDisp(dr.p1.v) : dr.p1.v);
        const x2 = xOf(idx2), y2 = yOf(toMainDisp ? toMainDisp(dr.p2.v) : dr.p2.v);
        const pct = ((dr.p2.v - dr.p1.v) / Math.max(1e-9, dr.p1.v)) * 100;
        const days = Math.abs(idx2 - idx1);

        if (dr.type === "trend") {
          ctx.strokeStyle = T.gold; ctx.lineWidth = 1.65;
          ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
          ctx.fillStyle = T.gold;
          ctx.beginPath(); ctx.arc(x1, y1, 3.2, 0, Math.PI * 2); ctx.arc(x2, y2, 3.2, 0, Math.PI * 2); ctx.fill();
          const lbl = `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}% · ${days}日`;
          ctx.font = `600 9px ${FONT_MONO}`;
          const tw = ctx.measureText(lbl).width + 8;
          const lx = Math.max(padL + 2, Math.min(w - padR - tw - 2, x2 + 6));
          const ly = Math.max(padT + 4, Math.min(padT + ch - 16, y2 - 14));
          roundRectPath(ctx, lx, ly, tw, 14, 3);
          ctx.fillStyle = T.pillBg; ctx.fill();
          ctx.strokeStyle = T.gold; ctx.lineWidth = 0.8; ctx.stroke();
          ctx.fillStyle = T.gold; ctx.textAlign = "left";
          ctx.fillText(lbl, lx + 4, ly + 10);
        } else if (dr.type === "fib") {
          const lvls = [0, 0.236, 0.382, 0.5, 0.618, 1.0];
          const xL = Math.max(padL, Math.min(x1, x2));
          const xR = Math.min(w - padR, Math.max(x1, x2));
          lvls.forEach((lv) => {
            const fv = dr.p2.v + (dr.p1.v - dr.p2.v) * lv;
            const fy = yOf(toMainDisp ? toMainDisp(fv) : fv);
            if (fy < padT || fy > padT + ch) return;
            const hi = lv === 0.618 || lv === 0.382;
            ctx.strokeStyle = hi ? T.gold : T.sub;
            ctx.lineWidth = lv === 0.618 ? 1.35 : 0.9;
            ctx.beginPath(); ctx.moveTo(xL, fy); ctx.lineTo(xR, fy); ctx.stroke();
            ctx.fillStyle = hi ? T.gold : T.text2;
            ctx.font = `500 8.5px ${FONT_MONO}`; ctx.textAlign = "left";
            ctx.fillText(`${(lv * 100).toFixed(1)}% ${E.fmtPrice(fv)}`, xL + 4, fy - 2.5);
          });
        }
      }
      ctx.restore();
    }

    (drawings || []).forEach((dr) => drawOneDrawing(dr, false));
    if (pendingDrawing) {
      if (pendingDrawing.p2) {
        drawOneDrawing(pendingDrawing, true);
      } else if (pendingDrawing.p1) {
        const idx1 = dateMap.has(pendingDrawing.p1.d) ? dateMap.get(pendingDrawing.p1.d) : i0;
        const x1 = xOf(idx1), y1 = yOf(toMainDisp ? toMainDisp(pendingDrawing.p1.v) : pendingDrawing.p1.v);
        ctx.save();
        ctx.fillStyle = T.gold;
        ctx.beginPath(); ctx.arc(x1, y1, 4.5, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = T.bg; ctx.lineWidth = 1.5; ctx.stroke();
        ctx.restore();
      }
    }

    // 11. Range Selection Band
    if (rangeSel && rangeSel.i1 != null) {
      const raw1 = Math.min(rangeSel.i1, rangeSel.i2 != null ? rangeSel.i2 : rangeSel.i1);
      const raw2 = Math.max(rangeSel.i1, rangeSel.i2 != null ? rangeSel.i2 : rangeSel.i1);
      const r1 = Math.max(i0, raw1);
      const r2 = Math.min(i1, raw2);
      if (r2 >= i0 && r1 <= i1) {
        const rx1 = xOf(r1), rx2 = xOf(r2);
        const up = (price[raw2] || 0) >= (price[raw1] || 0);
        const rCol = up ? T.up : T.down;
        ctx.save();
        ctx.fillStyle = up ? "rgba(240,68,82,0.14)" : "rgba(0,181,120,0.14)";
        ctx.fillRect(rx1, padT, Math.max(2, rx2 - rx1), ch);
        ctx.strokeStyle = rCol; ctx.lineWidth = 1.4; ctx.setLineDash([4, 2]);
        ctx.beginPath();
        ctx.moveTo(rx1, padT); ctx.lineTo(rx1, padT + ch);
        ctx.moveTo(rx2, padT); ctx.lineTo(rx2, padT + ch);
        ctx.stroke(); ctx.setLineDash([]);
        [raw1, raw2].forEach((ri) => {
          if (ri >= i0 && ri <= i1 && price[ri] != null) {
            const px = xOf(ri), py = yOf(toMainDisp ? toMainDisp(price[ri]) : price[ri]);
            ctx.fillStyle = rCol;
            ctx.beginPath(); ctx.arc(px, py, 4, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = T.bg; ctx.lineWidth = 1.5; ctx.stroke();
            const dt = dates[ri].slice(2);
            ctx.font = `600 9px ${FONT_MONO}`;
            const dw = ctx.measureText(dt).width + 8;
            const bx = Math.max(padL, Math.min(w - padR - dw, px - dw / 2));
            roundRectPath(ctx, bx, padT + ch + 3, dw, 15, 3);
            ctx.fillStyle = rCol; ctx.fill();
            ctx.fillStyle = "#fff"; ctx.textAlign = "left";
            ctx.fillText(dt, bx + 4, padT + ch + 13.5);
          }
        });
        ctx.restore();
      }
    }

    // 12. Latest Price Dashed Line & Right-Axis Pill
    if (lastDispV != null) {
      const ly = yOf(lastDispV);
      ctx.save();
      ctx.strokeStyle = T.accent; ctx.globalAlpha = 0.45; ctx.setLineDash([2, 3]);
      ctx.beginPath(); ctx.moveTo(padL, ly); ctx.lineTo(w - padR, ly); ctx.stroke();
      ctx.restore();

      roundRectPath(ctx, w - padR + 2, ly - 7.5, padR - 4, 15, 3);
      ctx.fillStyle = T.accent; ctx.fill();
      ctx.fillStyle = "#ffffff"; ctx.font = `600 9.5px ${FONT_MONO}`; ctx.textAlign = "right";
      ctx.fillText(fmtDispY(lastDispV), w - 4, ly + 3.2);
    }

    // 13. Crosshair + Y-Axis & X-Axis Inverted Coordinate Pills
    if (crossDispV != null) {
      const cx = xOf(crossIdx), cy = yOf(crossDispV);
      ctx.save();
      ctx.strokeStyle = T.crossLine; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(cx, padT); ctx.lineTo(cx, padT + ch);
      ctx.moveTo(padL, cy); ctx.lineTo(w - padR, cy);
      ctx.stroke(); ctx.setLineDash([]);

      ctx.fillStyle = T.crossPillBg;
      ctx.beginPath(); ctx.arc(cx, cy, 4.2, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = T.bg; ctx.lineWidth = 1.6; ctx.stroke();

      roundRectPath(ctx, w - padR + 2, cy - 8, padR - 4, 16, 3);
      ctx.fillStyle = T.crossPillBg; ctx.fill();
      ctx.fillStyle = T.crossPillText; ctx.font = `700 9.5px ${FONT_MONO}`; ctx.textAlign = "right";
      ctx.fillText(fmtDispY(crossDispV), w - 4, cy + 3.2);

      const dtLbl = dates[crossIdx];
      ctx.font = `700 9px ${FONT_MONO}`;
      const dw = ctx.measureText(dtLbl).width + 10;
      const dx = Math.max(padL, Math.min(w - padR - dw, cx - dw / 2));
      roundRectPath(ctx, dx, padT + ch + 3, dw, 15.5, 3);
      ctx.fillStyle = T.crossPillBg; ctx.fill();
      ctx.fillStyle = T.crossPillText; ctx.textAlign = "left";
      ctx.fillText(dtLbl, dx + 5, padT + ch + 13.5);
      ctx.restore();
    }

    return { padL, padR, padT, padB, w, h, cw, ch, ymin, ymax, isLog, useRelPct, baseMain, xOf, yOf, yToVal };
  }

  /* ==================== SUB-CHART RENDERER (6 Indicators, Decimated for 60fps) ==================== */
  function drawSubChart(canvas, mode, opts) {
    const { asset: a, slice: s, derived, i0, i1, crossIdx } = opts;
    const T = getTheme();
    const { ctx, w, h } = setupHiDPI(canvas);
    ctx.fillStyle = T.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = PAD_L, padR = PAD_R, padT = 8, padB = 8;
    const cw = w - padL - padR, ch = h - padT - padB;
    const count = Math.max(2, i1 - i0 + 1);
    const xOf = (idx) => padL + ((idx - i0) / Math.max(1, count - 1)) * cw;
    const barStep = Math.max(1, Math.floor(count / cw));
    const barW = Math.max(1.2, (cw / count) * barStep);
    const ci = (crossIdx >= i0 && crossIdx <= i1) ? crossIdx : i1;

    ctx.strokeStyle = T.gridStrong;
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(w - padR + 0.5, 0); ctx.lineTo(w - padR + 0.5, h); ctx.stroke();

    const drawRightPill = (y, txt, bgCol) => {
      const py = Math.max(padT + 6, Math.min(padT + ch - 6, y));
      roundRectPath(ctx, w - padR + 2, py - 7, padR - 4, 14, 3);
      ctx.fillStyle = bgCol; ctx.fill();
      ctx.fillStyle = "#ffffff"; ctx.font = `600 9px ${FONT_MONO}`; ctx.textAlign = "right";
      ctx.fillText(txt, w - 4, py + 3);
    };

    if (mode === "score") {
      const yOf = (v) => padT + (1 - Math.max(0, Math.min(100, v)) / 100) * ch;
      const cv = s.score[ci] != null ? s.score[ci] : 50;
      const pillY = Math.max(padT + 6, Math.min(padT + ch - 6, yOf(cv)));
      ctx.fillStyle = T.isLight ? "rgba(217,45,58,0.06)" : "rgba(240,68,82,0.075)";
      ctx.fillRect(padL, padT, cw, yOf(s.enter) - padT);
      ctx.fillStyle = T.isLight ? "rgba(0,148,96,0.06)" : "rgba(0,181,120,0.075)";
      ctx.fillRect(padL, yOf(s.exit), cw, padT + ch - yOf(s.exit));

      [[s.enter, T.up, String(s.enter)], [50, T.dim, "50"], [s.exit, T.down, String(s.exit)]].forEach(([lv, col, txt]) => {
        const y = yOf(lv);
        ctx.save(); ctx.strokeStyle = col; ctx.globalAlpha = lv === 50 ? 0.35 : 0.55; ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke(); ctx.restore();
        if (Math.abs(y - pillY) > 13 && lv !== 50) {
          ctx.fillStyle = T.sub; ctx.font = `500 8.5px ${FONT_MONO}`; ctx.textAlign = "right";
          ctx.fillText(txt, w - 5, y + 3);
        }
      });

      ctx.strokeStyle = T.accent; ctx.lineWidth = 1.65; ctx.beginPath();
      traceSeriesPath(ctx, s.score, i0, i1, xOf, yOf, cw);
      ctx.stroke();
      drawRightPill(yOf(cv), cv.toFixed(1), cv >= s.enter ? T.up : (cv <= s.exit ? T.down : T.gold));
    } else if (mode === "pos") {
      const yOf = (v) => padT + (1 - Math.max(0, Math.min(100, v)) / 100) * ch;
      const cp = Math.round(s.pos[ci] || 0);
      const pillY = Math.max(padT + 6, Math.min(padT + ch - 6, yOf(cp)));
      [0, 50, 100].forEach((lv) => {
        const y = yOf(lv);
        ctx.strokeStyle = T.grid;
        ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
        if (Math.abs(y - pillY) > 13) {
          ctx.fillStyle = T.sub; ctx.font = `500 8.5px ${FONT_MONO}`; ctx.textAlign = "right";
          ctx.fillText(lv + "%", w - 4, y + 3);
        }
      });
      ctx.globalAlpha = 0.72;
      for (let i = i0; i <= i1; i += barStep) {
        const pv = s.pos[i] || 0;
        if (pv > 0) {
          const bid = E.posBandId(pv);
          ctx.fillStyle = bid > 0 ? E.POS_BANDS[bid].solid : T.up;
          const x = xOf(i), y = yOf(pv);
          ctx.fillRect(x - barW / 2, y, Math.max(1.2, barW - 0.25), padT + ch - y);
        }
      }
      ctx.globalAlpha = 1;
      if (s.posOther) {
        ctx.save(); ctx.strokeStyle = T.cyan; ctx.lineWidth = 1.3; ctx.setLineDash([3, 2]);
        ctx.beginPath(); traceSeriesPath(ctx, s.posOther, i0, i1, xOf, yOf, cw); ctx.stroke(); ctx.restore();
      }
      drawRightPill(yOf(cp), cp + "%", cp > 0 ? T.up : T.sub);
    } else if (mode === "dd") {
      const ddS = derived.ddStrat, ddA = derived.ddAsset;
      let minD = -5;
      for (let i = i0; i <= i1; i += barStep) {
        if (ddS[i] < minD) minD = ddS[i];
        if (ddA[i] < minD) minD = ddA[i];
      }
      minD = Math.floor(minD / 5) * 5 - 2;
      const yOf = (v) => padT + (v / minD) * ch;
      const pillY = Math.max(padT + 6, Math.min(padT + ch - 6, yOf(ddS[ci] || 0)));

      [0, minD / 2, minD].forEach((lv) => {
        const y = yOf(lv);
        ctx.strokeStyle = T.grid;
        ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
        if (Math.abs(y - pillY) > 13) {
          ctx.fillStyle = T.sub; ctx.font = `500 8.5px ${FONT_MONO}`; ctx.textAlign = "right";
          ctx.fillText(lv.toFixed(0) + "%", w - 4, y + 3);
        }
      });

      ctx.save(); ctx.strokeStyle = T.sub; ctx.globalAlpha = 0.65; ctx.lineWidth = 1.1; ctx.setLineDash([3, 3]);
      ctx.beginPath(); traceSeriesPath(ctx, ddA, i0, i1, xOf, yOf, cw); ctx.stroke(); ctx.restore();

      ctx.beginPath();
      ctx.moveTo(xOf(i0), yOf(0));
      for (let i = i0; i <= i1; i += barStep) ctx.lineTo(xOf(i), yOf(ddS[i]));
      ctx.lineTo(xOf(i1), yOf(ddS[i1]));
      ctx.lineTo(xOf(i1), yOf(0));
      ctx.closePath();
      ctx.fillStyle = T.isLight ? "rgba(37, 99, 235, 0.14)" : "rgba(59, 130, 246, 0.22)";
      ctx.fill();

      ctx.strokeStyle = T.accent; ctx.lineWidth = 1.5;
      ctx.beginPath(); traceSeriesPath(ctx, ddS, i0, i1, xOf, yOf, cw); ctx.stroke();
      drawRightPill(yOf(ddS[ci] || 0), (ddS[ci] || 0).toFixed(1) + "%", T.accent);
    } else if (mode === "macd") {
      const { dif, dea, hist } = derived;
      let maxAbs = 0.001;
      for (let i = i0; i <= i1; i += barStep) {
        if (dif[i] != null) maxAbs = Math.max(maxAbs, Math.abs(dif[i]));
        if (dea[i] != null) maxAbs = Math.max(maxAbs, Math.abs(dea[i]));
        if (hist[i] != null) maxAbs = Math.max(maxAbs, Math.abs(hist[i]));
      }
      const yOf = (v) => padT + (1 - (v + maxAbs) / (2 * maxAbs)) * ch;
      const y0 = yOf(0);
      ctx.strokeStyle = T.gridStrong;
      ctx.beginPath(); ctx.moveTo(padL, y0); ctx.lineTo(w - padR, y0); ctx.stroke();
      ctx.fillStyle = T.sub; ctx.font = `500 8.5px ${FONT_MONO}`; ctx.textAlign = "right";
      ctx.fillText(E.fmtPrice(maxAbs), w - 4, padT + 7);
      ctx.fillText("0", w - 4, y0 + 3);

      ctx.globalAlpha = 0.68;
      for (let i = i0; i <= i1; i += barStep) {
        const v = hist[i];
        if (v == null) continue;
        const x = xOf(i), y = yOf(v);
        ctx.fillStyle = v >= 0 ? T.up : T.down;
        ctx.fillRect(x - barW / 2, Math.min(y, y0), Math.max(1, barW - 0.3), Math.abs(y - y0));
      }
      ctx.globalAlpha = 1;
      ctx.strokeStyle = T.gold; ctx.lineWidth = 1.25; ctx.beginPath(); traceSeriesPath(ctx, dif, i0, i1, xOf, yOf, cw); ctx.stroke();
      ctx.strokeStyle = T.purple; ctx.lineWidth = 1.25; ctx.beginPath(); traceSeriesPath(ctx, dea, i0, i1, xOf, yOf, cw); ctx.stroke();
    } else if (mode === "rsi") {
      const arr = a.rsi14 || [];
      const yOf = (v) => padT + (1 - Math.max(0, Math.min(100, v)) / 100) * ch;
      const pillY = arr[ci] != null ? Math.max(padT + 6, Math.min(padT + ch - 6, yOf(arr[ci]))) : -999;
      ctx.fillStyle = T.isLight ? "rgba(217,45,58,0.06)" : "rgba(240,68,82,0.07)";
      ctx.fillRect(padL, padT, cw, yOf(70) - padT);
      ctx.fillStyle = T.isLight ? "rgba(0,148,96,0.06)" : "rgba(0,181,120,0.07)";
      ctx.fillRect(padL, yOf(30), cw, padT + ch - yOf(30));

      [[70, T.up, "70"], [50, T.dim, "50"], [30, T.down, "30"]].forEach(([lv, col, txt]) => {
        const y = yOf(lv);
        ctx.save(); ctx.strokeStyle = col; ctx.globalAlpha = 0.45; ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke(); ctx.restore();
        if (Math.abs(y - pillY) > 13 && lv !== 50) {
          ctx.fillStyle = T.sub; ctx.font = `500 8.5px ${FONT_MONO}`; ctx.textAlign = "right";
          ctx.fillText(txt, w - 5, y + 3);
        }
      });
      ctx.strokeStyle = T.purple; ctx.lineWidth = 1.5; ctx.beginPath();
      traceSeriesPath(ctx, arr, i0, i1, xOf, yOf, cw); ctx.stroke();
      if (arr[ci] != null) drawRightPill(yOf(arr[ci]), arr[ci].toFixed(1), T.purple);
    } else if (mode === "bias") {
      const arr = a.bias20 || [];
      let maxAbs = 2;
      for (let i = i0; i <= i1; i += barStep) if (arr[i] != null) maxAbs = Math.max(maxAbs, Math.abs(arr[i]));
      const yOf = (v) => padT + (1 - (v + maxAbs) / (2 * maxAbs)) * ch;
      const y0 = yOf(0);
      ctx.strokeStyle = T.gridStrong;
      ctx.beginPath(); ctx.moveTo(padL, y0); ctx.lineTo(w - padR, y0); ctx.stroke();
      ctx.fillStyle = T.sub; ctx.font = `500 8.5px ${FONT_MONO}`; ctx.textAlign = "right";
      ctx.fillText("+" + maxAbs.toFixed(0) + "%", w - 4, padT + 7);
      ctx.fillText("-" + maxAbs.toFixed(0) + "%", w - 4, padT + ch);
      ctx.globalAlpha = 0.72;
      for (let i = i0; i <= i1; i += barStep) {
        if (arr[i] == null) continue;
        const x = xOf(i), y = yOf(arr[i]);
        ctx.fillStyle = arr[i] >= 0 ? T.up : T.down;
        ctx.fillRect(x - barW / 2, Math.min(y, y0), Math.max(1, barW - 0.3), Math.abs(y - y0));
      }
      ctx.globalAlpha = 1;
      if (arr[ci] != null) drawRightPill(yOf(arr[ci]), arr[ci].toFixed(1) + "%", arr[ci] >= 0 ? T.up : T.down);
    }

    if (crossIdx >= i0 && crossIdx <= i1) {
      const cx = xOf(crossIdx);
      ctx.save(); ctx.strokeStyle = T.crossLine; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(cx, 0); ctx.lineTo(cx, h); ctx.stroke(); ctx.restore();
    }
  }

  /* ==================== PORTFOLIO NAV (Supports Rel% Zero-Anchor & Historical 08 NAV) ==================== */
  function drawPortfolioNav(canvas, a, s, i0, i1, crossIdx, useRelPct) {
    const T = getTheme();
    const { ctx, w, h } = setupHiDPI(canvas);
    ctx.fillStyle = T.bg;
    ctx.fillRect(0, 0, w, h);

    const nav = s.nav || a.price;
    const bench = (a.rotation && a.rotation.bench_nav) || null;
    const dates = a.dates;
    const padL = PAD_L, padR = PAD_R, padT = 14, padB = 22;
    const cw = w - padL - padR, ch = h - padT - padB;
    const rel = useRelPct !== false;

    const bN = nav[i0] || 1, bB = (bench && bench[i0]) ? bench[i0] : 1;
    const toN = rel ? (v) => (v / bN - 1) * 100 : (v) => v;
    const toB = rel ? (v) => (v / bB - 1) * 100 : (v) => v;
    const fmtY = (v) => rel ? ((v >= 0 ? "+" : "") + v.toFixed(Math.abs(v) >= 100 ? 0 : 1) + "%") : v.toFixed(2);

    let ymin = Infinity, ymax = -Infinity;
    for (let i = i0; i <= i1; i++) {
      if (nav[i] != null) { const vn = toN(nav[i]); if (vn < ymin) ymin = vn; if (vn > ymax) ymax = vn; }
      if (bench && bench[i] != null) { const vb = toB(bench[i]); if (vb < ymin) ymin = vb; if (vb > ymax) ymax = vb; }
    }
    if (!isFinite(ymin)) { ymin = 0; ymax = 1; }
    const yr = (ymax - ymin) || 1;
    ymin -= yr * 0.08; ymax += yr * 0.10;
    const xOf = (i) => padL + ((i - i0) / Math.max(1, i1 - i0)) * cw;
    const yOf = (v) => padT + (1 - (v - ymin) / (ymax - ymin)) * ch;

    const ci = (crossIdx >= i0 && crossIdx <= i1) ? crossIdx : i1;
    const curY = nav[ci] != null ? yOf(toN(nav[ci])) : -999;

    const ticks = E.computeNiceTicks(ymin, ymax, 5, false);
    ctx.font = `500 9px ${FONT_MONO}`;
    ctx.textAlign = "right";
    ticks.forEach((tv) => {
      const y = yOf(tv);
      if (y < padT - 2 || y > padT + ch + 2) return;
      ctx.save();
      ctx.strokeStyle = (rel && Math.abs(tv) < 1e-6) ? T.gridStrong : T.grid;
      if (!(rel && Math.abs(tv) < 1e-6)) ctx.setLineDash([2, 3]);
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
      ctx.restore();
      if (Math.abs(y - curY) > 13) {
        ctx.fillStyle = T.sub;
        ctx.fillText(fmtY(tv), w - 4, y + 3);
      }
    });

    for (let t = 0; t < 4; t++) {
      const idx = Math.round(i0 + ((i1 - i0) * t) / 3);
      ctx.fillStyle = T.sub;
      ctx.textAlign = t === 0 ? "left" : (t === 3 ? "right" : "center");
      ctx.fillText((dates[idx] || "").slice(2), t === 0 ? padL : (t === 3 ? w - padR : xOf(idx)), h - 6);
    }

    const grad = ctx.createLinearGradient(0, padT, 0, padT + ch);
    grad.addColorStop(0, T.isLight ? "rgba(217, 119, 6, 0.16)" : "rgba(245, 166, 35, 0.22)");
    grad.addColorStop(1, "rgba(245, 166, 35, 0)");
    ctx.beginPath();
    const step = Math.max(1, Math.floor((i1 - i0 + 1) / cw));
    ctx.moveTo(xOf(i0), padT + ch);
    for (let i = i0; i <= i1; i += step) if (nav[i] != null) ctx.lineTo(xOf(i), yOf(toN(nav[i])));
    if (nav[i1] != null) ctx.lineTo(xOf(i1), yOf(toN(nav[i1])));
    ctx.lineTo(xOf(i1), padT + ch);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    if (bench) {
      ctx.save(); ctx.strokeStyle = T.sub; ctx.lineWidth = 1.3; ctx.setLineDash([4, 3]);
      ctx.beginPath(); traceSeriesPath(ctx, bench, i0, i1, xOf, yOf, cw, toB); ctx.stroke(); ctx.restore();
    }

    ctx.strokeStyle = T.gold; ctx.lineWidth = 2;
    ctx.beginPath(); traceSeriesPath(ctx, nav, i0, i1, xOf, yOf, cw, toN); ctx.stroke();

    // Right value pill
    if (nav[ci] != null) {
      const py = Math.max(padT + 7, Math.min(padT + ch - 7, yOf(toN(nav[ci]))));
      roundRectPath(ctx, w - padR + 2, py - 7, padR - 4, 14, 3);
      ctx.fillStyle = T.gold; ctx.fill();
      ctx.fillStyle = "#080b11"; ctx.font = `700 9px ${FONT_MONO}`; ctx.textAlign = "right";
      ctx.fillText(fmtY(toN(nav[ci])), w - 4, py + 3);
    }

    if (crossIdx >= i0 && crossIdx <= i1 && nav[crossIdx] != null) {
      const cx = xOf(crossIdx), cy = yOf(toN(nav[crossIdx]));
      ctx.save();
      ctx.strokeStyle = T.crossLine; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(cx, padT); ctx.lineTo(cx, padT + ch); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = T.gold;
      ctx.beginPath(); ctx.arc(cx, cy, 4, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = T.bg; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.restore();
    }
  }

  /* ==================== CRISP SPARKLINE RENDERER ==================== */
  function drawSparkline(canvas, values, opts) {
    if (!canvas || !values || values.length < 2) return;
    const T = getTheme();
    const dpr = Math.min(window.devicePixelRatio || 1, 2.0);
    const w = Math.max(40, Math.round((opts && opts.w) || canvas.offsetWidth || 72));
    const h = Math.max(18, Math.round((opts && opts.h) || canvas.offsetHeight || 24));
    const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    let ymin = Infinity, ymax = -Infinity, firstV = null, lastV = null;
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (v != null && isFinite(v)) {
        if (firstV === null) firstV = v;
        lastV = v;
        if (v < ymin) ymin = v;
        if (v > ymax) ymax = v;
      }
    }
    if (!isFinite(ymin)) return;
    if (opts && opts.threshold != null && isFinite(opts.threshold)) {
      const span = Math.max(1e-6, ymax - ymin);
      if (opts.threshold >= ymin - span * 0.6 && opts.threshold <= ymax + span * 0.6) {
        ymin = Math.min(ymin, opts.threshold);
        ymax = Math.max(ymax, opts.threshold);
      }
    }
    const pad = 3;
    const yr = (ymax - ymin) || 1;
    const xOf = (i) => pad + (i / (values.length - 1)) * (w - pad * 2);
    const yOf = (v) => pad + (1 - (v - ymin) / yr) * (h - pad * 2);

    if (opts && opts.posArr && opts.posArr.length === values.length) {
      const step = (w - pad * 2) / values.length;
      ctx.fillStyle = T.isLight ? "rgba(217,45,58,0.09)" : "rgba(240,68,82,0.13)";
      for (let i = 0; i < values.length; i++) {
        if ((opts.posArr[i] || 0) > 0) ctx.fillRect(xOf(i) - step / 2, 0, step + 0.5, h);
      }
    }

    if (opts && opts.threshold != null && opts.threshold >= ymin && opts.threshold <= ymax) {
      const ty = yOf(opts.threshold);
      ctx.save(); ctx.strokeStyle = T.gold; ctx.globalAlpha = 0.6; ctx.setLineDash([2, 2]);
      ctx.beginPath(); ctx.moveTo(pad, ty); ctx.lineTo(w - pad, ty); ctx.stroke(); ctx.restore();
    }

    const col = (opts && opts.color) || (lastV >= firstV ? T.up : T.down);

    if (opts && opts.area) {
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, col + "33");
      grad.addColorStop(1, col + "00");
      ctx.beginPath();
      let firstX = null, lastX = null;
      for (let i = 0; i < values.length; i++) {
        if (values[i] == null) continue;
        const x = xOf(i), y = yOf(values[i]);
        if (firstX === null) { firstX = x; ctx.moveTo(x, h); ctx.lineTo(x, y); }
        else ctx.lineTo(x, y);
        lastX = x;
      }
      if (firstX !== null) {
        ctx.lineTo(lastX, h); ctx.closePath(); ctx.fillStyle = grad; ctx.fill();
      }
    }

    ctx.strokeStyle = col;
    ctx.lineWidth = (opts && opts.lw) || 1.45;
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    ctx.beginPath();
    let st = false, lastPt = null;
    for (let i = 0; i < values.length; i++) {
      if (values[i] == null) { st = false; continue; }
      const x = xOf(i), y = yOf(values[i]);
      if (!st) { ctx.moveTo(x, y); st = true; } else ctx.lineTo(x, y);
      lastPt = [x, y];
    }
    ctx.stroke();

    if (opts && opts.endDot && lastPt) {
      ctx.fillStyle = opts.endDotColor || col;
      ctx.beginPath(); ctx.arc(lastPt[0], lastPt[1], 2.2, 0, Math.PI * 2); ctx.fill();
    }
  }

  /* ==================== MAIN-CHART-GRADE INTERACTIVE MACRO FACTOR CHART ==================== */
  function drawFactorDetailChart(canvas, opts) {
    const { obs, dates, i0, i1, activeIdx } = opts;
    const T = getTheme();
    const { ctx, w, h } = setupHiDPI(canvas);
    ctx.fillStyle = T.bg;
    ctx.fillRect(0, 0, w, h);

    const series = obs.series || [];
    const okArr = obs.ok_series || [];
    const n = series.length;
    const s0 = Math.max(0, Math.min(n - 2, i0));
    const s1 = Math.max(s0 + 1, Math.min(n - 1, i1));
    const count = s1 - s0 + 1;

    let ymin = Infinity, ymax = -Infinity, hiIdx = s0, loIdx = s0;
    for (let i = s0; i <= s1; i++) {
      const v = series[i];
      if (v != null && isFinite(v)) {
        if (v < ymin) { ymin = v; loIdx = i; }
        if (v > ymax) { ymax = v; hiIdx = i; }
      }
    }
    if (!isFinite(ymin)) return null;
    if (obs.threshold_num != null && isFinite(obs.threshold_num)) {
      const sp = Math.max(1e-6, ymax - ymin);
      if (obs.threshold_num >= ymin - sp * 0.65 && obs.threshold_num <= ymax + sp * 0.65) {
        ymin = Math.min(ymin, obs.threshold_num);
        ymax = Math.max(ymax, obs.threshold_num);
      }
    }
    const yr = (ymax - ymin) || 1;
    ymin -= yr * 0.12; ymax += yr * 0.14;

    const padL = PAD_L, padR = PAD_R, padT = 16, padB = 22;
    const cw = w - padL - padR, ch = h - padT - padB;
    const xOf = (i) => padL + ((i - s0) / Math.max(1, s1 - s0)) * cw;
    const yOf = (v) => padT + (1 - (v - ymin) / (ymax - ymin)) * ch;
    const fmtF = (v) => Number(v).toFixed(Math.abs(v) >= 100 ? 1 : 2);

    // 1. Passing Regime Zone Shading + Top Micro-Ribbon (Identical visual language to Main Chart!)
    if (okArr.length) {
      const halfStep = (cw / Math.max(1, count - 1)) * 0.5;
      const zoneFill = obs.aux_only
        ? (T.isLight ? "rgba(124,58,237,0.065)" : "rgba(167,139,250,0.085)")
        : (T.isLight ? "rgba(217,45,58,0.06)" : "rgba(240,68,82,0.085)");
      const ribbonCol = obs.aux_only ? T.purple : T.up;
      let runStart = s0, runOk = okArr[s0] === 1 ? 1 : 0;
      for (let i = s0 + 1; i <= s1 + 1; i++) {
        const curOk = i <= s1 ? (okArr[i] === 1 ? 1 : 0) : -1;
        if (curOk !== runOk) {
          if (runOk === 1) {
            const x1 = Math.max(padL, xOf(runStart) - halfStep);
            const x2 = Math.min(w - padR, xOf(i - 1) + halfStep);
            const rw = Math.max(1, x2 - x1);
            ctx.fillStyle = zoneFill;
            ctx.fillRect(x1, padT, rw, ch);
            ctx.fillStyle = ribbonCol;
            ctx.fillRect(x1, padT, rw, 2.5);
          }
          runStart = i;
          runOk = curOk;
        }
      }
    }

    const activeVal = (activeIdx >= s0 && activeIdx <= s1 && series[activeIdx] != null) ? series[activeIdx] : null;
    const lastVal = series[s1] != null ? series[s1] : null;
    const activeY = activeVal != null ? yOf(activeVal) : -999;
    const lastY = lastVal != null ? yOf(lastVal) : -999;
    const thY = (obs.threshold_num != null && obs.threshold_num >= ymin && obs.threshold_num <= ymax) ? yOf(obs.threshold_num) : -999;

    // 2. Scientific Nice-Number Horizontal Grid & Right Y-Axis
    const ticks = E.computeNiceTicks(ymin, ymax, 5, false);
    ctx.font = `500 9.5px ${FONT_MONO}`;
    ctx.textAlign = "right";
    ticks.forEach((tv) => {
      const y = yOf(tv);
      if (y < padT - 2 || y > padT + ch + 2) return;
      ctx.save(); ctx.strokeStyle = T.grid; ctx.lineWidth = 1; ctx.setLineDash([2, 3]);
      ctx.beginPath(); ctx.moveTo(padL, Math.round(y) + 0.5); ctx.lineTo(w - padR, Math.round(y) + 0.5); ctx.stroke(); ctx.restore();
      if (Math.abs(y - activeY) > 13 && Math.abs(y - lastY) > 13 && Math.abs(y - thY) > 13) {
        ctx.fillStyle = T.sub;
        ctx.fillText(fmtF(tv), w - 4, y + 3);
      }
    });

    // Vertical Date Grid + 4 Clean X-Axis Ticks
    for (let t = 0; t < 4; t++) {
      const idx = Math.round(s0 + ((s1 - s0) * t) / 3);
      const x = xOf(idx);
      ctx.save(); ctx.strokeStyle = T.grid; ctx.lineWidth = 1; ctx.setLineDash([2, 4]);
      ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, padT); ctx.lineTo(Math.round(x) + 0.5, padT + ch); ctx.stroke(); ctx.restore();
      ctx.fillStyle = T.sub; ctx.font = `500 9px ${FONT_MONO}`;
      ctx.textAlign = t === 0 ? "left" : (t === 3 ? "right" : "center");
      ctx.fillText((dates[idx] || "").slice(2), t === 0 ? padL : (t === 3 ? w - padR : x), h - 6);
    }

    // Crisp Axis Hairlines
    ctx.strokeStyle = T.gridStrong; ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(w - padR + 0.5, padT); ctx.lineTo(w - padR + 0.5, padT + ch);
    ctx.moveTo(padL, padT + ch + 0.5); ctx.lineTo(w - padR, padT + ch + 0.5);
    ctx.stroke();

    // 3. Soft Gradient Area Fill
    const grad = ctx.createLinearGradient(0, padT, 0, padT + ch);
    grad.addColorStop(0, T.areaTop);
    grad.addColorStop(1, T.areaBot);
    ctx.beginPath();
    const step = Math.max(1, Math.floor(count / cw));
    let firstX = null, lastX = null;
    for (let i = s0; i <= s1; i += step) {
      if (series[i] == null) continue;
      const x = xOf(i), y = yOf(series[i]);
      if (firstX === null) { firstX = x; ctx.moveTo(x, padT + ch); ctx.lineTo(x, y); }
      else ctx.lineTo(x, y);
      lastX = x;
    }
    if (series[s1] != null && lastX !== xOf(s1)) { lastX = xOf(s1); ctx.lineTo(lastX, yOf(series[s1])); }
    if (firstX !== null) {
      ctx.lineTo(lastX, padT + ch); ctx.closePath(); ctx.fillStyle = grad; ctx.fill();
    }

    // 4. Threshold Line + Right Pill
    if (thY > -900) {
      ctx.save(); ctx.strokeStyle = T.gold; ctx.lineWidth = 1.25; ctx.setLineDash([4, 3]);
      ctx.beginPath(); ctx.moveTo(padL, thY); ctx.lineTo(w - padR, thY); ctx.stroke(); ctx.restore();
      if (Math.abs(thY - activeY) > 13 && Math.abs(thY - lastY) > 13) {
        roundRectPath(ctx, w - padR + 2, thY - 7, padR - 4, 14, 3);
        ctx.fillStyle = T.gold; ctx.fill();
        ctx.fillStyle = "#080b11"; ctx.font = `700 8.5px ${FONT_MONO}`; ctx.textAlign = "right";
        ctx.fillText(fmtF(obs.threshold_num), w - 4, thY + 3);
      }
    }

    // 5. High-Contrast Scientific Main Line (Matching Main Chart!)
    ctx.strokeStyle = T.priceLine; ctx.lineWidth = 1.9; ctx.lineJoin = "round"; ctx.lineCap = "round";
    ctx.beginPath();
    traceSeriesPath(ctx, series, s0, s1, xOf, yOf, cw);
    ctx.stroke();

    // 6. Interval High / Low Scientific Callouts (Matching Main Chart!)
    const drawPeak = (idx, isHigh) => {
      const v = series[idx];
      if (v == null) return;
      const x = xOf(idx), y = yOf(v);
      const txt = (isHigh ? "H " : "L ") + fmtF(v);
      ctx.save();
      ctx.font = `600 9px ${FONT_MONO}`;
      const tw = ctx.measureText(txt).width;
      const goLeft = x > padL + cw * 0.62;
      const col = isHigh ? T.up : T.down;
      const lineEnd = goLeft ? x - 11 : x + 11;
      const ty = isHigh ? Math.max(padT + 10, y - 4) : Math.min(padT + ch - 4, y + 10);
      ctx.strokeStyle = col; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(lineEnd, ty - 2); ctx.stroke();
      ctx.fillStyle = col; ctx.beginPath(); ctx.arc(x, y, 2.1, 0, Math.PI * 2); ctx.fill();
      ctx.textAlign = goLeft ? "right" : "left";
      const tx = goLeft ? Math.max(padL + tw, lineEnd - 2) : Math.min(w - padR - tw, lineEnd + 2);
      ctx.fillText(txt, tx, ty + 1);
      ctx.restore();
    };
    drawPeak(hiIdx, true);
    drawPeak(loIdx, false);

    // 7. Latest Value Dashed Line + Accent Right Pill
    if (lastVal != null) {
      ctx.save(); ctx.strokeStyle = T.accent; ctx.globalAlpha = 0.42; ctx.setLineDash([2, 3]);
      ctx.beginPath(); ctx.moveTo(padL, lastY); ctx.lineTo(w - padR, lastY); ctx.stroke(); ctx.restore();
      if (Math.abs(lastY - activeY) > 13) {
        roundRectPath(ctx, w - padR + 2, lastY - 7, padR - 4, 14, 3);
        ctx.fillStyle = T.accent; ctx.fill();
        ctx.fillStyle = "#fff"; ctx.font = `600 9px ${FONT_MONO}`; ctx.textAlign = "right";
        ctx.fillText(fmtF(lastVal), w - 4, lastY + 3);
      }
    }

    // 8. Interactive Crosshair + Coordinate Pills
    if (activeIdx >= s0 && activeIdx <= s1) {
      const ax = xOf(activeIdx);
      ctx.save();
      ctx.strokeStyle = T.crossLine; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(ax, padT); ctx.lineTo(ax, padT + ch);
      if (activeVal != null) { ctx.moveTo(padL, activeY); ctx.lineTo(w - padR, activeY); }
      ctx.stroke(); ctx.setLineDash([]);

      if (activeVal != null) {
        ctx.fillStyle = T.crossPillBg;
        ctx.beginPath(); ctx.arc(ax, activeY, 4.2, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = T.bg; ctx.lineWidth = 1.6; ctx.stroke();

        const py = Math.max(padT + 7, Math.min(padT + ch - 7, activeY));
        roundRectPath(ctx, w - padR + 2, py - 7.5, padR - 4, 15, 3);
        ctx.fillStyle = T.crossPillBg; ctx.fill();
        ctx.fillStyle = T.crossPillText; ctx.font = `700 9px ${FONT_MONO}`; ctx.textAlign = "right";
        ctx.fillText(fmtF(activeVal), w - 4, py + 3);
      }

      const dtLbl = dates[activeIdx] || "";
      ctx.font = `700 8.5px ${FONT_MONO}`;
      const dw = ctx.measureText(dtLbl).width + 10;
      const dx = Math.max(padL, Math.min(w - padR - dw, ax - dw / 2));
      roundRectPath(ctx, dx, padT + ch + 3, dw, 15, 3);
      ctx.fillStyle = T.crossPillBg; ctx.fill();
      ctx.fillStyle = T.crossPillText; ctx.textAlign = "left";
      ctx.fillText(dtLbl, dx + 5, padT + ch + 13);
      ctx.restore();
    }

    return { padL, padR, padT, padB, w, h, cw, ch, s0, s1 };
  }

  /* Synced Factor Score Sub-Chart (Rank756 0~100 with 55/45 bands & crosshair) */
  function drawFactorScoreSubChart(canvas, opts) {
    const { obs, i0, i1, activeIdx } = opts;
    const T = getTheme();
    const { ctx, w, h } = setupHiDPI(canvas);
    ctx.fillStyle = T.bg;
    ctx.fillRect(0, 0, w, h);

    const arr = obs.rank756_series || obs.soft_series || [];
    const n = arr.length;
    if (!n) return;
    const s0 = Math.max(0, Math.min(n - 2, i0));
    const s1 = Math.max(s0 + 1, Math.min(n - 1, i1));
    const padL = PAD_L, padR = PAD_R, padT = 6, padB = 6;
    const cw = w - padL - padR, ch = h - padT - padB;
    const xOf = (i) => padL + ((i - s0) / Math.max(1, s1 - s0)) * cw;
    const yOf = (v) => padT + (1 - Math.max(0, Math.min(100, v)) / 100) * ch;

    ctx.strokeStyle = T.gridStrong; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(w - padR + 0.5, 0); ctx.lineTo(w - padR + 0.5, h); ctx.stroke();

    ctx.fillStyle = T.isLight ? "rgba(217,45,58,0.06)" : "rgba(240,68,82,0.075)";
    ctx.fillRect(padL, padT, cw, yOf(55) - padT);
    ctx.fillStyle = T.isLight ? "rgba(0,148,96,0.06)" : "rgba(0,181,120,0.075)";
    ctx.fillRect(padL, yOf(45), cw, padT + ch - yOf(45));

    const ai = Math.max(s0, Math.min(s1, activeIdx >= 0 ? activeIdx : s1));
    const cv = arr[ai] != null ? arr[ai] : 50;
    const pillY = Math.max(padT + 6, Math.min(padT + ch - 6, yOf(cv)));

    [[55, T.up, "55"], [45, T.down, "45"]].forEach(([lv, col, txt]) => {
      const y = yOf(lv);
      ctx.save(); ctx.strokeStyle = col; ctx.globalAlpha = 0.5; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke(); ctx.restore();
      if (Math.abs(y - pillY) > 12) {
        ctx.fillStyle = T.sub; ctx.font = `500 8px ${FONT_MONO}`; ctx.textAlign = "right";
        ctx.fillText(txt, w - 5, y + 3);
      }
    });

    ctx.strokeStyle = obs.aux_only ? T.purple : T.accent;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    traceSeriesPath(ctx, arr, s0, s1, xOf, yOf, cw);
    ctx.stroke();

    roundRectPath(ctx, w - padR + 2, pillY - 6.5, padR - 4, 13, 3);
    ctx.fillStyle = cv >= 55 ? T.up : (cv <= 45 ? T.down : T.gold);
    ctx.fill();
    ctx.fillStyle = "#fff"; ctx.font = `700 8.5px ${FONT_MONO}`; ctx.textAlign = "right";
    ctx.fillText(Math.round(cv) + "分", w - 4, pillY + 3);

    if (activeIdx >= s0 && activeIdx <= s1) {
      const ax = xOf(activeIdx);
      ctx.save(); ctx.strokeStyle = T.crossLine; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(ax, 0); ctx.lineTo(ax, h); ctx.stroke(); ctx.restore();
    }
  }

  global.QTCharts = {
    PAD_L,
    PAD_R,
    getTheme,
    invalidateThemeCache,
    setupHiDPI,
    roundRectPath,
    drawMainChart,
    drawSubChart,
    drawPortfolioNav,
    drawSparkline,
    drawFactorDetailChart,
    drawFactorScoreSubChart,
  };
})(window);
