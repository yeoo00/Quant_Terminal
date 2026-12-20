/* ==================== Scientific + Eastmoney Pro HiDPI Canvas Chart Engine ==================== */
(function (global) {
  "use strict";

  const E = global.QTEngine;
  const PAD_L = 8;
  const PAD_R = 56;
  const FONT_MONO = '"IBM Plex Mono", ui-monospace, monospace';
  const FONT_SANS = '"IBM Plex Sans", "HarmonyOS Sans SC", sans-serif';

  function getTheme() {
    const cs = getComputedStyle(document.documentElement);
    const isLight = document.documentElement.getAttribute("data-theme") === "light";
    const get = (k, fb) => (cs.getPropertyValue(k) || fb).trim();
    return {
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
  }

  /* Fix for CSS rotate(90deg) Fullscreen: always read offsetWidth/offsetHeight instead of getBoundingClientRect */
  function setupHiDPI(canvas, overrideW, overrideH) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2.75);
    const w = Math.max(60, Math.round(overrideW || canvas.offsetWidth || canvas.clientWidth || 300));
    const h = Math.max(24, Math.round(overrideH || canvas.offsetHeight || canvas.clientHeight || 120));
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    const ctx = canvas.getContext("2d");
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

  /* ==================== MAIN PRICE CHART (Full Desktop Parity + Scientific Polish) ==================== */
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
    } = opts;

    const T = getTheme();
    const { ctx, w, h } = setupHiDPI(canvas);
    ctx.fillStyle = T.bg;
    ctx.fillRect(0, 0, w, h);

    const dates = a.dates;
    const price = s.mainPrice;
    const benchArr = (a.is_rotation && a.rotation && Array.isArray(a.rotation.bench_nav)) ? a.rotation.bench_nav : null;
    const ma20 = a.is_rotation ? null : a.ma20;
    const ma60 = a.is_rotation ? null : a.ma60;
    const stopPx = s.stopPx;
    const pos = s.pos;
    const count = Math.max(2, i1 - i0 + 1);

    const padL = PAD_L;
    const padR = PAD_R;
    const padT = overlays.waves ? 28 : 16;
    const padB = 22;
    const cw = w - padL - padR;
    const ch = h - padT - padB;

    // 1. Compute Y bounds
    let ymin = Infinity, ymax = -Infinity, hiIdx = i0, loIdx = i0;
    for (let i = i0; i <= i1; i++) {
      const v = price[i];
      if (v != null && isFinite(v)) {
        if (v < ymin) { ymin = v; loIdx = i; }
        if (v > ymax) { ymax = v; hiIdx = i; }
      }
      if (benchArr && overlays.ma20 && benchArr[i] != null) {
        if (benchArr[i] < ymin) ymin = benchArr[i];
        if (benchArr[i] > ymax) ymax = benchArr[i];
      }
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
    if (!isFinite(ymin) || !isFinite(ymax)) { ymin = 0; ymax = 1; }
    const isLog = Boolean(overlays.logScale && ymin > 0);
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
      if (isLog) {
        const lmin = Math.log(Math.max(1e-6, ymin));
        const lmax = Math.log(Math.max(1e-6, ymax));
        return Math.exp(lmin + frac * (lmax - lmin));
      }
      return ymin + frac * (ymax - ymin);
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
    const lastPriceY = price[i1] != null ? yOf(price[i1]) : -999;
    const crossPriceY = (crossIdx >= i0 && crossIdx <= i1 && price[crossIdx] != null) ? yOf(price[crossIdx]) : -999;
    ctx.font = `500 9.5px ${FONT_MONO}`;
    ctx.textAlign = "right";
    yTicks.forEach((tv) => {
      const y = yOf(tv);
      if (y < padT - 2 || y > padT + ch + 2) return;
      ctx.save();
      ctx.strokeStyle = T.grid;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(padL, Math.round(y) + 0.5);
      ctx.lineTo(w - padR, Math.round(y) + 0.5);
      ctx.stroke();
      ctx.restore();
      if (Math.abs(y - lastPriceY) > 13 && Math.abs(y - crossPriceY) > 13) {
        ctx.fillStyle = T.sub;
        ctx.fillText(E.fmtPrice(tv), w - 4, y + 3);
      }
    });

    // Vertical date grid & X-axis labels
    const xTickCount = isFs ? 6 : 4;
    ctx.textAlign = "center";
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

    // 4. Price Area Fill (Only when not segmented color line)
    if (!overlays.colorLine) {
      const grad = ctx.createLinearGradient(0, padT, 0, padT + ch);
      grad.addColorStop(0, T.areaTop);
      grad.addColorStop(1, T.areaBot);
      ctx.beginPath();
      let firstX = null, lastX = null;
      for (let i = i0; i <= i1; i++) {
        if (price[i] == null) continue;
        const x = xOf(i), y = yOf(price[i]);
        if (firstX === null) { firstX = x; ctx.moveTo(x, padT + ch); ctx.lineTo(x, y); }
        else ctx.lineTo(x, y);
        lastX = x;
      }
      if (firstX !== null) {
        ctx.lineTo(lastX, padT + ch);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();
      }
    }

    // Helper for smooth polyline
    function drawLine(arr, color, lw, dash) {
      if (!arr) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      if (dash) ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (let i = i0; i <= i1; i++) {
        const v = arr[i];
        if (v == null || !isFinite(v)) { started = false; continue; }
        const x = xOf(i), y = yOf(v);
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    }

    // 5. Overlays: Benchmark / MA60 / MA20 / Trailing Stop
    if (benchArr) {
      if (overlays.ma20) drawLine(benchArr, T.sub, 1.35, [5, 3]);
    } else {
      if (overlays.ma60) drawLine(ma60, T.purple, 1.15);
      if (overlays.ma20) drawLine(ma20, T.gold, 1.25);
    }
    if (overlays.stop && stopPx) {
      const activeStop = new Array(dates.length).fill(null);
      for (let i = i0; i <= i1; i++) {
        if ((pos[i] || 0) > 0 && stopPx[i] != null) activeStop[i] = stopPx[i];
      }
      drawLine(activeStop, T.up, 1.2, [4, 3]);
    }

    // 6. Main Price Curve (Scientific Smooth Line OR Up/Down Segmented Color Line)
    if (overlays.colorLine) {
      ctx.save();
      ctx.lineWidth = 1.9;
      ctx.lineCap = "round";
      for (let i = i0 + 1; i <= i1; i++) {
        if (price[i] == null || price[i - 1] == null) continue;
        ctx.strokeStyle = price[i] >= price[i - 1] ? T.up : T.down;
        ctx.beginPath();
        ctx.moveTo(xOf(i - 1), yOf(price[i - 1]));
        ctx.lineTo(xOf(i), yOf(price[i]));
        ctx.stroke();
      }
      ctx.restore();
    } else {
      drawLine(price, T.priceLine, 1.9);
    }

    // 7. Holding-Wave Interval Brackets & Return Pills (Desktop Signature Feature!)
    if (overlays.waves && waves.length) {
      ctx.save();
      let lastLblRight = padL - 4;
      for (const wv of waves) {
        if (wv.endIdx < i0 || wv.startIdx > i1) continue;
        const xL = Math.max(padL, xOf(Math.max(i0, wv.startIdx)));
        const xR = Math.min(w - padR, xOf(Math.min(i1, wv.endIdx)));
        const bw = xR - xL;

        // Vertical dashed wave boundary guides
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

        // Bracket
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

    // 8. Position Change-Day Signals (试35% / 买100% / 加100% / 止减50% / 止损0% / 清仓)
    if (overlays.signals && count <= 850) {
      ctx.save();
      let lastUpRight = -999, lastDnRight = -999;
      const showDateInTag = count <= 240;
      for (const chg of changes) {
        if (chg.idx < i0 || chg.idx > i1) continue;
        const pv = price[chg.idx];
        if (pv == null) continue;
        const cx = xOf(chg.idx);
        const cy = yOf(pv);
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
        const tx = Math.max(padL + 2, Math.min(w - padR - tw - 2, cx - tw / 2));
        const ty = chg.isUp ? Math.min(padT + ch - 14, triY + 5) : Math.max(padT + 4, triY - 17);
        const lastR = chg.isUp ? lastUpRight : lastDnRight;
        if (tx >= lastR + 4) {
          roundRectPath(ctx, tx, ty, tw, 12.5, 3);
          ctx.fillStyle = T.pillBg;
          ctx.fill();
          ctx.strokeStyle = chg.color;
          ctx.lineWidth = 0.8;
          ctx.stroke();
          ctx.fillStyle = chg.color;
          ctx.textAlign = "left";
          ctx.fillText(txt, tx + 3.5, ty + 9);
          if (chg.isUp) lastUpRight = tx + tw; else lastDnRight = tx + tw;
        }
      }
      ctx.restore();
    }

    // 9. Peak High / Low Scientific Callouts (Anti-clipping)
    if (overlays.peaks) {
      const drawPeak = (idx, isHigh) => {
        const v = price[idx];
        if (v == null) return;
        const x = xOf(idx), y = yOf(v);
        const txt = (isHigh ? "H " : "L ") + E.fmtPrice(v);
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

    // 10. Persisted + Live Preview Drawings (hline / trend / fib)
    const dateMap = new Map();
    for (let i = 0; i < dates.length; i++) dateMap.set(dates[i], i);

    function drawOneDrawing(dr, isPreview) {
      ctx.save();
      if (isPreview) ctx.setLineDash([4, 3]);
      if (dr.type === "hline") {
        const y = yOf(dr.p1.v);
        if (y >= padT && y <= padT + ch) {
          ctx.strokeStyle = T.cyan;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(padL, y);
          ctx.lineTo(w - padR, y);
          ctx.stroke();
          roundRectPath(ctx, w - padR + 2, y - 7.5, padR - 4, 15, 3);
          ctx.fillStyle = T.cyan;
          ctx.fill();
          ctx.fillStyle = "#080b11";
          ctx.font = `600 9px ${FONT_MONO}`;
          ctx.textAlign = "right";
          ctx.fillText(E.fmtPrice(dr.p1.v), w - 4, y + 3);
        }
      } else if (dr.p2) {
        const idx1 = dateMap.has(dr.p1.d) ? dateMap.get(dr.p1.d) : i0;
        const idx2 = dateMap.has(dr.p2.d) ? dateMap.get(dr.p2.d) : i1;
        const x1 = xOf(idx1), y1 = yOf(dr.p1.v);
        const x2 = xOf(idx2), y2 = yOf(dr.p2.v);
        const pct = ((dr.p2.v - dr.p1.v) / Math.max(1e-9, dr.p1.v)) * 100;
        const days = Math.abs(idx2 - idx1);

        if (dr.type === "trend") {
          ctx.strokeStyle = T.gold;
          ctx.lineWidth = 1.65;
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
          ctx.fillStyle = T.gold;
          ctx.beginPath();
          ctx.arc(x1, y1, 3.2, 0, Math.PI * 2);
          ctx.arc(x2, y2, 3.2, 0, Math.PI * 2);
          ctx.fill();
          const lbl = `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}% · ${days}日`;
          ctx.font = `600 9px ${FONT_MONO}`;
          const tw = ctx.measureText(lbl).width + 8;
          const lx = Math.max(padL + 2, Math.min(w - padR - tw - 2, x2 + 6));
          const ly = Math.max(padT + 4, Math.min(padT + ch - 16, y2 - 14));
          roundRectPath(ctx, lx, ly, tw, 14, 3);
          ctx.fillStyle = T.pillBg;
          ctx.fill();
          ctx.strokeStyle = T.gold;
          ctx.lineWidth = 0.8;
          ctx.stroke();
          ctx.fillStyle = T.gold;
          ctx.textAlign = "left";
          ctx.fillText(lbl, lx + 4, ly + 10);
        } else if (dr.type === "fib") {
          const lvls = [0, 0.236, 0.382, 0.5, 0.618, 1.0];
          const xL = Math.max(padL, Math.min(x1, x2));
          const xR = Math.min(w - padR, Math.max(x1, x2));
          lvls.forEach((lv) => {
            const fv = dr.p2.v + (dr.p1.v - dr.p2.v) * lv;
            const fy = yOf(fv);
            if (fy < padT || fy > padT + ch) return;
            const hi = lv === 0.618 || lv === 0.382;
            ctx.strokeStyle = hi ? T.gold : T.sub;
            ctx.lineWidth = lv === 0.618 ? 1.35 : 0.9;
            ctx.beginPath();
            ctx.moveTo(xL, fy);
            ctx.lineTo(xR, fy);
            ctx.stroke();
            ctx.fillStyle = hi ? T.gold : T.text2;
            ctx.font = `500 8.5px ${FONT_MONO}`;
            ctx.textAlign = "left";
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
        const x1 = xOf(idx1), y1 = yOf(pendingDrawing.p1.v);
        ctx.save();
        ctx.fillStyle = T.gold;
        ctx.beginPath();
        ctx.arc(x1, y1, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = T.bg;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
      }
    }

    // 11. Range Selection Band (Desktop Parity)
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
        ctx.strokeStyle = rCol;
        ctx.lineWidth = 1.4;
        ctx.setLineDash([4, 2]);
        ctx.beginPath();
        ctx.moveTo(rx1, padT); ctx.lineTo(rx1, padT + ch);
        ctx.moveTo(rx2, padT); ctx.lineTo(rx2, padT + ch);
        ctx.stroke();
        ctx.setLineDash([]);
        [raw1, raw2].forEach((ri) => {
          if (ri >= i0 && ri <= i1 && price[ri] != null) {
            const px = xOf(ri), py = yOf(price[ri]);
            ctx.fillStyle = rCol;
            ctx.beginPath(); ctx.arc(px, py, 4, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = T.bg; ctx.lineWidth = 1.5; ctx.stroke();
            const dt = dates[ri].slice(2);
            ctx.font = `600 9px ${FONT_MONO}`;
            const dw = ctx.measureText(dt).width + 8;
            const bx = Math.max(padL, Math.min(w - padR - dw, px - dw / 2));
            roundRectPath(ctx, bx, padT + ch + 3, dw, 15, 3);
            ctx.fillStyle = rCol;
            ctx.fill();
            ctx.fillStyle = "#fff";
            ctx.textAlign = "left";
            ctx.fillText(dt, bx + 4, padT + ch + 13.5);
          }
        });
        ctx.restore();
      }
    }

    // 12. Latest Price Dashed Line & Right-Axis Pill
    const lastV = price[i1];
    if (lastV != null) {
      const ly = yOf(lastV);
      ctx.save();
      ctx.strokeStyle = T.accent;
      ctx.globalAlpha = 0.45;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(padL, ly);
      ctx.lineTo(w - padR, ly);
      ctx.stroke();
      ctx.restore();

      roundRectPath(ctx, w - padR + 2, ly - 7.5, padR - 4, 15, 3);
      ctx.fillStyle = T.accent;
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.font = `600 9.5px ${FONT_MONO}`;
      ctx.textAlign = "right";
      ctx.fillText(E.fmtPrice(lastV), w - 4, ly + 3.2);
    }

    // 13. Crosshair + Y-Axis & X-Axis Inverted Coordinate Pills
    if (crossIdx >= i0 && crossIdx <= i1 && price[crossIdx] != null) {
      const cx = xOf(crossIdx);
      const cy = yOf(price[crossIdx]);
      ctx.save();
      ctx.strokeStyle = T.crossLine;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(cx, padT); ctx.lineTo(cx, padT + ch);
      ctx.moveTo(padL, cy); ctx.lineTo(w - padR, cy);
      ctx.stroke();
      ctx.setLineDash([]);

      // Highlighted Point
      ctx.fillStyle = T.crossPillBg;
      ctx.beginPath(); ctx.arc(cx, cy, 4.2, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = T.bg; ctx.lineWidth = 1.6; ctx.stroke();

      // Right Y-axis Price Pill
      roundRectPath(ctx, w - padR + 2, cy - 8, padR - 4, 16, 3);
      ctx.fillStyle = T.crossPillBg;
      ctx.fill();
      ctx.fillStyle = T.crossPillText;
      ctx.font = `700 9.5px ${FONT_MONO}`;
      ctx.textAlign = "right";
      ctx.fillText(E.fmtPrice(price[crossIdx]), w - 4, cy + 3.2);

      // Bottom X-axis Date Pill
      const dtLbl = dates[crossIdx];
      ctx.font = `700 9px ${FONT_MONO}`;
      const dw = ctx.measureText(dtLbl).width + 10;
      const dx = Math.max(padL, Math.min(w - padR - dw, cx - dw / 2));
      roundRectPath(ctx, dx, padT + ch + 3, dw, 15.5, 3);
      ctx.fillStyle = T.crossPillBg;
      ctx.fill();
      ctx.fillStyle = T.crossPillText;
      ctx.textAlign = "left";
      ctx.fillText(dtLbl, dx + 5, padT + ch + 13.5);
      ctx.restore();
    }

    return { padL, padR, padT, padB, w, h, cw, ch, ymin, ymax, isLog, xOf, yOf, yToVal };
  }

  /* ==================== SUB-CHART RENDERER (6 Indicators!) ==================== */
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
    const barW = Math.max(1.2, cw / count);
    const ci = (crossIdx >= i0 && crossIdx <= i1) ? crossIdx : i1;

    // Right axis border
    ctx.strokeStyle = T.gridStrong;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(w - padR + 0.5, 0);
    ctx.lineTo(w - padR + 0.5, h);
    ctx.stroke();

    const drawRightPill = (y, txt, bgCol) => {
      const py = Math.max(padT + 6, Math.min(padT + ch - 6, y));
      roundRectPath(ctx, w - padR + 2, py - 7, padR - 4, 14, 3);
      ctx.fillStyle = bgCol;
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.font = `600 9px ${FONT_MONO}`;
      ctx.textAlign = "right";
      ctx.fillText(txt, w - 4, py + 3);
    };

    if (mode === "score") {
      const yOf = (v) => padT + (1 - Math.max(0, Math.min(100, v)) / 100) * ch;
      const cv = s.score[ci] != null ? s.score[ci] : 50;
      const pillY = Math.max(padT + 6, Math.min(padT + ch - 6, yOf(cv)));
      // Bullish >=55 & Bearish <=45 zones
      ctx.fillStyle = T.isLight ? "rgba(217,45,58,0.06)" : "rgba(240,68,82,0.075)";
      ctx.fillRect(padL, padT, cw, yOf(s.enter) - padT);
      ctx.fillStyle = T.isLight ? "rgba(0,148,96,0.06)" : "rgba(0,181,120,0.075)";
      ctx.fillRect(padL, yOf(s.exit), cw, padT + ch - yOf(s.exit));

      [[s.enter, T.up, String(s.enter)], [50, T.dim, "50"], [s.exit, T.down, String(s.exit)]].forEach(([lv, col, txt]) => {
        const y = yOf(lv);
        ctx.save();
        ctx.strokeStyle = col;
        ctx.globalAlpha = lv === 50 ? 0.35 : 0.55;
        ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
        ctx.restore();
        if (Math.abs(y - pillY) > 13 && lv !== 50) {
          ctx.fillStyle = T.sub; ctx.font = `500 8.5px ${FONT_MONO}`; ctx.textAlign = "right";
          ctx.fillText(txt, w - 5, y + 3);
        }
      });

      // Score curve
      ctx.strokeStyle = T.accent;
      ctx.lineWidth = 1.65;
      ctx.beginPath();
      let st = false;
      for (let i = i0; i <= i1; i++) {
        const v = s.score[i];
        if (v == null) { st = false; continue; }
        const x = xOf(i), y = yOf(v);
        if (!st) { ctx.moveTo(x, y); st = true; } else ctx.lineTo(x, y);
      }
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
      for (let i = i0; i <= i1; i++) {
        const pv = s.pos[i] || 0;
        if (pv > 0) {
          const bid = E.posBandId(pv);
          const col = bid > 0 ? E.POS_BANDS[bid].solid : T.up;
          const x = xOf(i), y = yOf(pv);
          ctx.fillStyle = col;
          ctx.globalAlpha = 0.72;
          ctx.fillRect(x - barW / 2, y, Math.max(1.2, barW - 0.3), padT + ch - y);
          ctx.globalAlpha = 1;
        }
      }
      if (s.posOther) {
        ctx.save();
        ctx.strokeStyle = T.cyan;
        ctx.lineWidth = 1.3;
        ctx.setLineDash([3, 2]);
        ctx.beginPath();
        for (let i = i0; i <= i1; i++) {
          const x = xOf(i), y = yOf(s.posOther[i] || 0);
          if (i === i0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.restore();
      }
      drawRightPill(yOf(cp), cp + "%", cp > 0 ? T.up : T.sub);
    } else if (mode === "dd") {
      // Scientific Underwater Drawdown Plot (Strategy vs Asset/Benchmark)
      const ddS = derived.ddStrat, ddA = derived.ddAsset;
      let minD = -5;
      for (let i = i0; i <= i1; i++) {
        if (ddS[i] < minD) minD = ddS[i];
        if (ddA[i] < minD) minD = ddA[i];
      }
      minD = Math.floor(minD / 5) * 5 - 2;
      const yOf = (v) => padT + (v / minD) * ch;

      [0, minD / 2, minD].forEach((lv) => {
        const y = yOf(lv);
        ctx.strokeStyle = T.grid;
        ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
        ctx.fillStyle = T.sub; ctx.font = `500 8.5px ${FONT_MONO}`; ctx.textAlign = "right";
        ctx.fillText(lv.toFixed(0) + "%", w - 4, y + 3);
      });

      // Asset drawdown dashed line
      ctx.save();
      ctx.strokeStyle = T.sub;
      ctx.globalAlpha = 0.65;
      ctx.lineWidth = 1.1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      for (let i = i0; i <= i1; i++) {
        const x = xOf(i), y = yOf(ddA[i]);
        if (i === i0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();

      // Strategy drawdown filled area
      ctx.beginPath();
      ctx.moveTo(xOf(i0), yOf(0));
      for (let i = i0; i <= i1; i++) ctx.lineTo(xOf(i), yOf(ddS[i]));
      ctx.lineTo(xOf(i1), yOf(0));
      ctx.closePath();
      ctx.fillStyle = T.isLight ? "rgba(37, 99, 235, 0.14)" : "rgba(59, 130, 246, 0.22)";
      ctx.fill();

      ctx.strokeStyle = T.accent;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = i0; i <= i1; i++) {
        const x = xOf(i), y = yOf(ddS[i]);
        if (i === i0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();

      drawRightPill(yOf(ddS[ci] || 0), (ddS[ci] || 0).toFixed(1) + "%", T.accent);
    } else if (mode === "macd") {
      const { dif, dea, hist } = derived;
      let maxAbs = 0.001;
      for (let i = i0; i <= i1; i++) {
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

      for (let i = i0; i <= i1; i++) {
        const v = hist[i];
        if (v == null) continue;
        const x = xOf(i), y = yOf(v);
        ctx.fillStyle = v >= 0 ? T.up : T.down;
        ctx.globalAlpha = 0.68;
        ctx.fillRect(x - barW / 2, Math.min(y, y0), Math.max(1, barW - 0.35), Math.abs(y - y0));
        ctx.globalAlpha = 1;
      }
      const drawM = (arr, col) => {
        ctx.strokeStyle = col; ctx.lineWidth = 1.25; ctx.beginPath();
        let st = false;
        for (let i = i0; i <= i1; i++) {
          if (arr[i] == null) { st = false; continue; }
          if (!st) { ctx.moveTo(xOf(i), yOf(arr[i])); st = true; } else ctx.lineTo(xOf(i), yOf(arr[i]));
        }
        ctx.stroke();
      };
      drawM(dif, T.gold);
      drawM(dea, T.purple);
    } else if (mode === "rsi") {
      const arr = a.rsi14 || [];
      const yOf = (v) => padT + (1 - Math.max(0, Math.min(100, v)) / 100) * ch;
      ctx.fillStyle = T.isLight ? "rgba(217,45,58,0.06)" : "rgba(240,68,82,0.07)";
      ctx.fillRect(padL, padT, cw, yOf(70) - padT);
      ctx.fillStyle = T.isLight ? "rgba(0,148,96,0.06)" : "rgba(0,181,120,0.07)";
      ctx.fillRect(padL, yOf(30), cw, padT + ch - yOf(30));

      [[70, T.up, "70"], [50, T.dim, "50"], [30, T.down, "30"]].forEach(([lv, col, txt]) => {
        const y = yOf(lv);
        ctx.save(); ctx.strokeStyle = col; ctx.globalAlpha = 0.45; ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke(); ctx.restore();
        ctx.fillStyle = T.sub; ctx.font = `500 8.5px ${FONT_MONO}`; ctx.textAlign = "right";
        ctx.fillText(txt, w - 5, y + 3);
      });
      ctx.strokeStyle = T.purple; ctx.lineWidth = 1.5; ctx.beginPath();
      let st = false;
      for (let i = i0; i <= i1; i++) {
        if (arr[i] == null) { st = false; continue; }
        if (!st) { ctx.moveTo(xOf(i), yOf(arr[i])); st = true; } else ctx.lineTo(xOf(i), yOf(arr[i]));
      }
      ctx.stroke();
      if (arr[ci] != null) drawRightPill(yOf(arr[ci]), arr[ci].toFixed(1), T.purple);
    } else if (mode === "bias") {
      const arr = a.bias20 || [];
      let maxAbs = 2;
      for (let i = i0; i <= i1; i++) if (arr[i] != null) maxAbs = Math.max(maxAbs, Math.abs(arr[i]));
      const yOf = (v) => padT + (1 - (v + maxAbs) / (2 * maxAbs)) * ch;
      const y0 = yOf(0);
      ctx.strokeStyle = T.gridStrong;
      ctx.beginPath(); ctx.moveTo(padL, y0); ctx.lineTo(w - padR, y0); ctx.stroke();
      ctx.fillStyle = T.sub; ctx.font = `500 8.5px ${FONT_MONO}`; ctx.textAlign = "right";
      ctx.fillText("+" + maxAbs.toFixed(0) + "%", w - 4, padT + 7);
      ctx.fillText("-" + maxAbs.toFixed(0) + "%", w - 4, padT + ch);
      for (let i = i0; i <= i1; i++) {
        if (arr[i] == null) continue;
        const x = xOf(i), y = yOf(arr[i]);
        ctx.fillStyle = arr[i] >= 0 ? T.up : T.down;
        ctx.globalAlpha = 0.72;
        ctx.fillRect(x - barW / 2, Math.min(y, y0), Math.max(1, barW - 0.3), Math.abs(y - y0));
        ctx.globalAlpha = 1;
      }
      if (arr[ci] != null) drawRightPill(yOf(arr[ci]), arr[ci].toFixed(1) + "%", arr[ci] >= 0 ? T.up : T.down);
    }

    // Synced Vertical Crosshair
    if (crossIdx >= i0 && crossIdx <= i1) {
      const cx = xOf(crossIdx);
      ctx.save();
      ctx.strokeStyle = T.crossLine;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(cx, 0); ctx.lineTo(cx, h); ctx.stroke();
      ctx.restore();
    }
  }

  /* ==================== PORTFOLIO NAV & UNDERWATER DRAWDOWN ==================== */
  function drawPortfolioNav(canvas, a, s, i0, i1, crossIdx) {
    const T = getTheme();
    const { ctx, w, h } = setupHiDPI(canvas);
    ctx.fillStyle = T.bg;
    ctx.fillRect(0, 0, w, h);

    const nav = s.nav || a.price;
    const bench = (a.rotation && a.rotation.bench_nav) || null;
    const dates = a.dates;
    const padL = PAD_L, padR = PAD_R, padT = 14, padB = 22;
    const cw = w - padL - padR, ch = h - padT - padB;
    const bN = nav[i0] || 1, bB = (bench && bench[i0]) ? bench[i0] : 1;

    let ymin = 0, ymax = 0;
    for (let i = i0; i <= i1; i++) {
      const vn = (nav[i] / bN - 1) * 100;
      if (vn < ymin) ymin = vn;
      if (vn > ymax) ymax = vn;
      if (bench && bench[i] != null) {
        const vb = (bench[i] / bB - 1) * 100;
        if (vb < ymin) ymin = vb;
        if (vb > ymax) ymax = vb;
      }
    }
    const yr = (ymax - ymin) || 5;
    ymin -= yr * 0.08; ymax += yr * 0.10;
    const xOf = (i) => padL + ((i - i0) / Math.max(1, i1 - i0)) * cw;
    const yOf = (v) => padT + (1 - (v - ymin) / (ymax - ymin)) * ch;

    const ticks = E.computeNiceTicks(ymin, ymax, 5, false);
    ctx.font = `500 9px ${FONT_MONO}`;
    ctx.textAlign = "right";
    ticks.forEach((tv) => {
      const y = yOf(tv);
      if (y < padT - 2 || y > padT + ch + 2) return;
      ctx.save();
      ctx.strokeStyle = tv === 0 ? T.gridStrong : T.grid;
      if (tv !== 0) ctx.setLineDash([2, 3]);
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
      ctx.restore();
      ctx.fillStyle = T.sub;
      ctx.fillText((tv >= 0 ? "+" : "") + tv.toFixed(0) + "%", w - 4, y + 3);
    });

    // X ticks
    for (let t = 0; t < 4; t++) {
      const idx = Math.round(i0 + ((i1 - i0) * t) / 3);
      ctx.fillStyle = T.sub;
      ctx.textAlign = t === 0 ? "left" : (t === 3 ? "right" : "center");
      ctx.fillText((dates[idx] || "").slice(2), t === 0 ? padL : (t === 3 ? w - padR : xOf(idx)), h - 6);
    }

    // Strategy area
    const grad = ctx.createLinearGradient(0, padT, 0, padT + ch);
    grad.addColorStop(0, T.isLight ? "rgba(217, 119, 6, 0.16)" : "rgba(245, 166, 35, 0.22)");
    grad.addColorStop(1, "rgba(245, 166, 35, 0)");
    ctx.beginPath();
    ctx.moveTo(xOf(i0), padT + ch);
    for (let i = i0; i <= i1; i++) ctx.lineTo(xOf(i), yOf((nav[i] / bN - 1) * 100));
    ctx.lineTo(xOf(i1), padT + ch);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    if (bench) {
      ctx.save();
      ctx.strokeStyle = T.sub;
      ctx.lineWidth = 1.3;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      for (let i = i0; i <= i1; i++) {
        const x = xOf(i), y = yOf((bench[i] / bB - 1) * 100);
        if (i === i0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    }

    ctx.strokeStyle = T.gold;
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = i0; i <= i1; i++) {
      const x = xOf(i), y = yOf((nav[i] / bN - 1) * 100);
      if (i === i0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();

    if (crossIdx >= i0 && crossIdx <= i1) {
      const cx = xOf(crossIdx);
      const cy = yOf((nav[crossIdx] / bN - 1) * 100);
      ctx.save();
      ctx.strokeStyle = T.crossLine;
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(cx, padT); ctx.lineTo(cx, padT + ch); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = T.gold;
      ctx.beginPath(); ctx.arc(cx, cy, 4, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }
  }

  /* ==================== CRISP SPARKLINE RENDERER (Watchlist, Hero, Factors) ==================== */
  function drawSparkline(canvas, values, opts) {
    if (!canvas || !values || values.length < 2) return;
    const T = getTheme();
    const { ctx, w, h } = setupHiDPI(canvas, opts && opts.w, opts && opts.h);
    ctx.clearRect(0, 0, w, h);

    const valid = values.filter((v) => v != null && isFinite(v));
    if (valid.length < 2) return;
    let ymin = Math.min(...valid), ymax = Math.max(...valid);
    if (opts && opts.threshold != null && isFinite(opts.threshold)) {
      // Include threshold only if reasonably close so scale isn't crushed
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

    // Optional holding background shading
    if (opts && opts.posArr && opts.posArr.length === values.length) {
      const step = (w - pad * 2) / values.length;
      for (let i = 0; i < values.length; i++) {
        if ((opts.posArr[i] || 0) > 0) {
          ctx.fillStyle = T.isLight ? "rgba(217,45,58,0.09)" : "rgba(240,68,82,0.13)";
          ctx.fillRect(xOf(i) - step / 2, 0, step + 0.5, h);
        }
      }
    }

    // Optional threshold dashed line
    if (opts && opts.threshold != null && opts.threshold >= ymin && opts.threshold <= ymax) {
      const ty = yOf(opts.threshold);
      ctx.save();
      ctx.strokeStyle = T.gold;
      ctx.globalAlpha = 0.6;
      ctx.setLineDash([2, 2]);
      ctx.beginPath(); ctx.moveTo(pad, ty); ctx.lineTo(w - pad, ty); ctx.stroke();
      ctx.restore();
    }

    const col = (opts && opts.color) || (valid[valid.length - 1] >= valid[0] ? T.up : T.down);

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
        ctx.lineTo(lastX, h);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();
      }
    }

    ctx.strokeStyle = col;
    ctx.lineWidth = (opts && opts.lw) || 1.45;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.beginPath();
    let st = false;
    let lastPt = null;
    for (let i = 0; i < values.length; i++) {
      if (values[i] == null) { st = false; continue; }
      const x = xOf(i), y = yOf(values[i]);
      if (!st) { ctx.moveTo(x, y); st = true; } else ctx.lineTo(x, y);
      lastPt = [x, y];
    }
    ctx.stroke();

    if (opts && opts.endDot && lastPt) {
      ctx.fillStyle = opts.endDotColor || col;
      ctx.beginPath();
      ctx.arc(lastPt[0], lastPt[1], 2.3, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /* ==================== FACTOR FULL DETAIL CHART (Bottom Sheet) ==================== */
  function drawFactorDetailChart(canvas, obs, dates, activeIdx) {
    const T = getTheme();
    const { ctx, w, h } = setupHiDPI(canvas);
    ctx.fillStyle = T.bg;
    ctx.fillRect(0, 0, w, h);

    const series = obs.series || [];
    const n = series.length;
    const i0 = Math.max(0, n - 504);
    const i1 = n - 1;
    let ymin = Infinity, ymax = -Infinity;
    for (let i = i0; i <= i1; i++) {
      const v = series[i];
      if (v != null && isFinite(v)) { if (v < ymin) ymin = v; if (v > ymax) ymax = v; }
    }
    if (!isFinite(ymin)) return;
    if (obs.threshold_num != null && isFinite(obs.threshold_num)) {
      const sp = Math.max(1e-6, ymax - ymin);
      if (obs.threshold_num >= ymin - sp * 0.5 && obs.threshold_num <= ymax + sp * 0.5) {
        ymin = Math.min(ymin, obs.threshold_num);
        ymax = Math.max(ymax, obs.threshold_num);
      }
    }
    const yr = (ymax - ymin) || 1;
    ymin -= yr * 0.1; ymax += yr * 0.1;

    const padL = 8, padR = 52, padT = 12, padB = 20;
    const cw = w - padL - padR, ch = h - padT - padB;
    const xOf = (i) => padL + ((i - i0) / Math.max(1, i1 - i0)) * cw;
    const yOf = (v) => padT + (1 - (v - ymin) / (ymax - ymin)) * ch;

    const ticks = E.computeNiceTicks(ymin, ymax, 4, false);
    ctx.font = `500 9px ${FONT_MONO}`;
    ctx.textAlign = "right";
    ticks.forEach((tv) => {
      const y = yOf(tv);
      if (y < padT || y > padT + ch) return;
      ctx.strokeStyle = T.grid;
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
      ctx.fillStyle = T.sub;
      ctx.fillText(tv.toFixed(Math.abs(tv) >= 100 ? 0 : 2), w - 4, y + 3);
    });

    if (obs.threshold_num != null && obs.threshold_num >= ymin && obs.threshold_num <= ymax) {
      const ty = yOf(obs.threshold_num);
      ctx.save();
      ctx.strokeStyle = T.gold;
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 3]);
      ctx.beginPath(); ctx.moveTo(padL, ty); ctx.lineTo(w - padR, ty); ctx.stroke();
      ctx.restore();
      roundRectPath(ctx, w - padR + 2, ty - 7, padR - 4, 14, 3);
      ctx.fillStyle = T.gold;
      ctx.fill();
      ctx.fillStyle = "#080b11";
      ctx.font = `700 8.5px ${FONT_MONO}`;
      ctx.textAlign = "right";
      ctx.fillText(Number(obs.threshold_num).toFixed(2), w - 4, ty + 3);
    }

    ctx.strokeStyle = T.accent;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    let st = false;
    for (let i = i0; i <= i1; i++) {
      if (series[i] == null) { st = false; continue; }
      if (!st) { ctx.moveTo(xOf(i), yOf(series[i])); st = true; } else ctx.lineTo(xOf(i), yOf(series[i]));
    }
    ctx.stroke();

    if (activeIdx >= i0 && activeIdx <= i1 && series[activeIdx] != null) {
      const ax = xOf(activeIdx), ay = yOf(series[activeIdx]);
      ctx.save();
      ctx.strokeStyle = T.crossLine;
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(ax, padT); ctx.lineTo(ax, padT + ch); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = T.accent;
      ctx.beginPath(); ctx.arc(ax, ay, 4, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }

    // X ticks
    ctx.fillStyle = T.sub;
    ctx.font = `500 8.5px ${FONT_MONO}`;
    [i0, Math.round((i0 + i1) / 2), i1].forEach((idx, k) => {
      ctx.textAlign = k === 0 ? "left" : (k === 2 ? "right" : "center");
      ctx.fillText((dates[idx] || "").slice(2), k === 0 ? padL : (k === 2 ? w - padR : xOf(idx)), h - 5);
    });
  }

  global.QTCharts = {
    PAD_L,
    PAD_R,
    getTheme,
    setupHiDPI,
    roundRectPath,
    drawMainChart,
    drawSubChart,
    drawPortfolioNav,
    drawSparkline,
    drawFactorDetailChart,
  };
})(window);
