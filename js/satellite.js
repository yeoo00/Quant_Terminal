/* ==================== Scientific RRG Sector Rotation Satellite Map & Playback ==================== */
(function (global) {
  "use strict";

  const E = global.QTEngine;
  const C = global.QTCharts;

  const PALETTE = [
    "#f04452", "#f5a623", "#3b82f6", "#00b578", "#22d3ee", "#a78bfa",
    "#ec4899", "#fb923c", "#84cc16", "#14b8a6", "#6366f1", "#eab308",
  ];
  const FONT_MONO = '"IBM Plex Mono", ui-monospace, monospace';
  const FONT_SANS = '"IBM Plex Sans", "HarmonyOS Sans SC", sans-serif';

  function drawQuadrant(canvas, opts) {
    const { asset: a, obs, ranked, dateIdx, scope, trailLen, selectedIdx, showLabels } = opts;
    const T = C.getTheme();
    const { ctx, w, h } = C.setupHiDPI(canvas);
    ctx.fillStyle = T.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 34, padR = 16, padT = 24, padB = 28;
    const cw = w - padL - padR, ch = h - padT - padB;
    const xOf = (v) => padL + (Math.max(0, Math.min(100, v)) / 100) * cw;
    const yOf = (v) => padT + (1 - Math.max(0, Math.min(100, v)) / 100) * ch;
    const mx = xOf(50), my = yOf(50);

    // Subtle scientific quadrant tint
    ctx.fillStyle = T.isLight ? "rgba(217,45,58,0.05)" : "rgba(240,68,82,0.065)";
    ctx.fillRect(mx, padT, padL + cw - mx, my - padT);
    ctx.fillStyle = T.isLight ? "rgba(217,119,6,0.045)" : "rgba(245,166,35,0.05)";
    ctx.fillRect(padL, padT, mx - padL, my - padT);
    ctx.fillStyle = T.isLight ? "rgba(8,145,178,0.045)" : "rgba(34,211,238,0.05)";
    ctx.fillRect(mx, my, padL + cw - mx, padT + ch - my);
    ctx.fillStyle = T.isLight ? "rgba(100,116,139,0.04)" : "rgba(100,116,139,0.045)";
    ctx.fillRect(padL, my, mx - padL, padT + ch - my);

    // Outer frame & grid
    ctx.strokeStyle = T.gridStrong;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, cw, ch);

    ctx.strokeStyle = T.grid;
    [25, 75].forEach((lv) => {
      ctx.beginPath(); ctx.moveTo(xOf(lv), padT); ctx.lineTo(xOf(lv), padT + ch); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(padL, yOf(lv)); ctx.lineTo(padL + cw, yOf(lv)); ctx.stroke();
    });

    // Center 50/50 crosshair
    ctx.save();
    ctx.strokeStyle = T.gold;
    ctx.globalAlpha = 0.48;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(mx, padT); ctx.lineTo(mx, padT + ch);
    ctx.moveTo(padL, my); ctx.lineTo(padL + cw, my);
    ctx.stroke();
    ctx.restore();

    // Quadrant titles
    ctx.font = `600 9.5px ${FONT_SANS}`;
    ctx.textAlign = "right";
    ctx.fillStyle = T.up; ctx.globalAlpha = 0.85;
    ctx.fillText("领涨主线 (高宏·高强)", padL + cw - 6, padT + 13);
    ctx.fillStyle = T.cyan;
    ctx.fillText("宏观潜伏 (高宏·低强)", padL + cw - 6, padT + ch - 6);
    ctx.textAlign = "left";
    ctx.fillStyle = T.gold;
    ctx.fillText("动量偏强 (低宏·高强)", padL + 6, padT + 13);
    ctx.fillStyle = T.sub;
    ctx.fillText("弱势回避 (低宏·低强)", padL + 6, padT + ch - 6);
    ctx.globalAlpha = 1;

    // Axis ticks & titles
    ctx.fillStyle = T.sub;
    ctx.font = `500 8.5px ${FONT_MONO}`;
    [0, 25, 50, 75, 100].forEach((lv) => {
      ctx.textAlign = "center";
      ctx.fillText(String(lv), xOf(lv), padT + ch + 11);
      ctx.textAlign = "right";
      ctx.fillText(String(lv), padL - 4, yOf(lv) + 3);
    });
    ctx.fillStyle = T.sub;
    ctx.font = `600 9px ${FONT_SANS}`;
    ctx.textAlign = "center";
    ctx.fillText("宏观顺风分 (X) →", padL + cw / 2, h - 4);
    ctx.save();
    ctx.translate(10, padT + ch / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText("主线强弱分 (Y) →", 0, 0);
    ctx.restore();

    const top3Set = new Set(ranked.slice(0, 3).map((r) => r.i));
    const hitBubbles = [];
    const labelsToPlace = [];
    const tEnd = Math.max(0, Math.min(a.dates.length - 1, dateIdx));
    const tStart = Math.max(0, tEnd - trailLen);

    // 1. Tapered Directional Trails (Old thin/faint -> New thick/bright + Arrowhead!)
    obs.forEach((o, idx) => {
      const col = PALETTE[idx % PALETTE.length];
      const isSel = idx === selectedIdx;
      const isTop = top3Set.has(idx) || (o.latest_weight || 0) > 0;
      const isFocus = scope === "all" || isTop || isSel;
      const xs = o.soft_series || [];
      const ys = o.rank_series || [];
      if (!isFocus || !xs.length || !ys.length) return;

      const pts = [];
      for (let t = tStart; t <= tEnd; t++) {
        if (xs[t] != null && ys[t] != null) pts.push({ x: xOf(xs[t]), y: yOf(ys[t]) });
      }
      if (pts.length < 2) return;

      ctx.save();
      ctx.lineCap = "round";
      for (let k = 1; k < pts.length; k++) {
        const prog = k / (pts.length - 1);
        ctx.strokeStyle = col;
        ctx.globalAlpha = (isSel ? 0.25 : 0.12) + prog * (isSel ? 0.75 : 0.55);
        ctx.lineWidth = (isSel ? 1.1 : 0.8) + prog * (isSel ? 1.8 : 1.1);
        ctx.beginPath();
        ctx.moveTo(pts[k - 1].x, pts[k - 1].y);
        ctx.lineTo(pts[k].x, pts[k].y);
        ctx.stroke();
      }

      // Tail origin dot
      ctx.fillStyle = col;
      ctx.globalAlpha = 0.5;
      ctx.beginPath();
      ctx.arc(pts[0].x, pts[0].y, 2, 0, Math.PI * 2);
      ctx.fill();

      // Direction chevron near head
      const pPrev = pts[Math.max(0, pts.length - 3)];
      const pHead = pts[pts.length - 1];
      const ang = Math.atan2(pHead.y - pPrev.y, pHead.x - pPrev.x);
      const dLen = Math.hypot(pHead.x - pPrev.x, pHead.y - pPrev.y);
      if (dLen > 3) {
        ctx.globalAlpha = isSel ? 0.95 : 0.72;
        ctx.fillStyle = col;
        const tipX = pHead.x - Math.cos(ang) * 7;
        const tipY = pHead.y - Math.sin(ang) * 7;
        ctx.beginPath();
        ctx.moveTo(tipX + Math.cos(ang) * 4, tipY + Math.sin(ang) * 4);
        ctx.lineTo(tipX + Math.cos(ang + 2.4) * 5, tipY + Math.sin(ang + 2.4) * 5);
        ctx.lineTo(tipX + Math.cos(ang - 2.4) * 5, tipY + Math.sin(ang - 2.4) * 5);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    });

    // 2. Bubbles
    obs.forEach((o, idx) => {
      const col = PALETTE[idx % PALETTE.length];
      const xs = o.soft_series || [], ys = o.rank_series || [];
      const vx = xs[tEnd] != null ? xs[tEnd] : (o.latest_macro != null ? o.latest_macro : 50);
      const vy = ys[tEnd] != null ? ys[tEnd] : (o.latest_rs_rank != null ? o.latest_rs_rank : 50);
      const bx = xOf(vx), by = yOf(vy);
      const isSel = idx === selectedIdx;
      const isTop = top3Set.has(idx) || (o.latest_weight || 0) > 0;
      const r = isSel ? 8.5 : (isTop ? 6.8 : 4.8);

      hitBubbles.push({ idx, x: bx, y: by, r: r + 11 });

      ctx.save();
      if (isSel) {
        ctx.strokeStyle = T.text;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(bx, by, r + 3.2, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.fillStyle = col;
      ctx.globalAlpha = (isSel || isTop || scope === "all") ? 0.95 : 0.38;
      ctx.beginPath();
      ctx.arc(bx, by, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = T.bg;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();

      if (showLabels && (isSel || isTop || scope === "all")) {
        const lbl = o.short || o.name.slice(0, 4);
        ctx.font = (isSel || isTop) ? `700 9.5px ${FONT_SANS}` : `500 8.5px ${FONT_SANS}`;
        const tw = ctx.measureText(lbl).width + 6;
        const initX = bx > padL + cw * 0.76 ? bx - r - tw - 2 : bx + r + 4;
        labelsToPlace.push({
          idx, lbl, bx, by, r, col, isSel, isTop,
          x: Math.max(padL + 2, Math.min(padL + cw - tw - 2, initX)),
          y: Math.max(padT + 14, Math.min(padT + ch - 4, by + 3)),
          w: tw, h: 12,
        });
      }
    });

    // 3. Iterative Label Collision Avoidance (Scientific De-overlapping)
    for (let iter = 0; iter < 14; iter++) {
      for (let i = 0; i < labelsToPlace.length; i++) {
        for (let j = i + 1; j < labelsToPlace.length; j++) {
          const aL = labelsToPlace[i], bL = labelsToPlace[j];
          const overlapX = (aL.x < bL.x + bL.w) && (aL.x + aL.w > bL.x);
          const overlapY = Math.abs(aL.y - bL.y) < 12;
          if (overlapX && overlapY) {
            const dy = aL.y <= bL.y ? -2.2 : 2.2;
            aL.y = Math.max(padT + 14, Math.min(padT + ch - 4, aL.y + dy));
            bL.y = Math.max(padT + 14, Math.min(padT + ch - 4, bL.y - dy));
          }
        }
      }
    }

    labelsToPlace.forEach((lb) => {
      ctx.save();
      ctx.font = (lb.isSel || lb.isTop) ? `700 9.5px ${FONT_SANS}` : `500 8.5px ${FONT_SANS}`;
      if (lb.isSel) {
        C.roundRectPath(ctx, lb.x - 2, lb.y - 9.5, lb.w + 2, 13, 3);
        ctx.fillStyle = T.pillBg;
        ctx.fill();
        ctx.strokeStyle = lb.col;
        ctx.lineWidth = 0.8;
        ctx.stroke();
      }
      ctx.fillStyle = lb.isSel ? T.text : (lb.isTop ? T.text2 : T.sub);
      ctx.textAlign = "left";
      ctx.fillText(lb.lbl, lb.x + 1, lb.y);
      ctx.restore();
    });

    return hitBubbles;
  }

  function drawSectorsComparison(canvas, opts) {
    const { asset: a, obs, ranked, selectedIdx, days } = opts;
    const T = C.getTheme();
    const { ctx, w, h } = C.setupHiDPI(canvas);
    ctx.fillStyle = T.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 8, padR = 52, padT = 16, padB = 22;
    const cw = w - padL - padR, ch = h - padT - padB;
    const n = a.dates.length;
    const i1 = n - 1;
    const i0 = Math.max(0, n - (days || 126));

    // Show Top 6 + selected sector if outside Top 6
    const showItems = ranked.slice(0, 6);
    if (selectedIdx >= 0 && !showItems.some((x) => x.i === selectedIdx) && obs[selectedIdx]) {
      showItems.push({ o: obs[selectedIdx], i: selectedIdx });
    }

    let ymin = 0, ymax = 0;
    const curves = showItems.map((item) => {
      const px = item.o.px_series || [];
      let base = px[i0];
      if (!base) {
        for (let k = i0; k <= i1; k++) if (px[k] > 0) { base = px[k]; break; }
      }
      base = base || 1;
      const arr = [];
      for (let i = i0; i <= i1; i++) {
        const r = px[i] != null ? ((px[i] / base - 1) * 100) : null;
        if (r != null) { if (r < ymin) ymin = r; if (r > ymax) ymax = r; }
        arr.push(r);
      }
      return { item, arr };
    });

    const yr = (ymax - ymin) || 5;
    ymin -= yr * 0.08; ymax += yr * 0.10;
    const xOf = (k) => padL + (k / Math.max(1, i1 - i0)) * cw;
    const yOf = (v) => padT + (1 - (v - ymin) / (ymax - ymin)) * ch;

    const ticks = E.computeNiceTicks(ymin, ymax, 5, false);
    ctx.font = `500 9px ${FONT_MONO}`;
    ctx.textAlign = "right";
    ticks.forEach((tv) => {
      const y = yOf(tv);
      if (y < padT - 2 || y > padT + ch + 2) return;
      ctx.strokeStyle = tv === 0 ? T.gridStrong : T.grid;
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
      ctx.fillStyle = T.sub;
      ctx.fillText((tv >= 0 ? "+" : "") + tv.toFixed(0) + "%", w - 4, y + 3);
    });

    for (let t = 0; t < 4; t++) {
      const idx = Math.round(i0 + ((i1 - i0) * t) / 3);
      ctx.fillStyle = T.sub;
      ctx.textAlign = t === 0 ? "left" : (t === 3 ? "right" : "center");
      ctx.fillText((a.dates[idx] || "").slice(2), t === 0 ? padL : (t === 3 ? w - padR : xOf(idx - i0)), h - 6);
    }

    curves.forEach(({ item, arr }) => {
      const col = PALETTE[item.i % PALETTE.length];
      const isSel = item.i === selectedIdx;
      ctx.save();
      ctx.strokeStyle = col;
      ctx.globalAlpha = isSel ? 1 : 0.65;
      ctx.lineWidth = isSel ? 2.4 : 1.3;
      ctx.beginPath();
      let st = false;
      arr.forEach((v, k) => {
        if (v == null) { st = false; return; }
        if (!st) { ctx.moveTo(xOf(k), yOf(v)); st = true; } else ctx.lineTo(xOf(k), yOf(v));
      });
      ctx.stroke();

      // End label pill for selected sector
      const lastV = arr[arr.length - 1];
      if (isSel && lastV != null) {
        const ly = Math.max(padT + 8, Math.min(padT + ch - 8, yOf(lastV)));
        C.roundRectPath(ctx, w - padR + 2, ly - 7, padR - 4, 14, 3);
        ctx.fillStyle = col;
        ctx.fill();
        ctx.fillStyle = "#fff";
        ctx.font = `700 8.5px ${FONT_MONO}`;
        ctx.textAlign = "right";
        ctx.fillText((lastV >= 0 ? "+" : "") + lastV.toFixed(1) + "%", w - 4, ly + 3);
      }
      ctx.restore();
    });
  }

  function drawNavComparison(canvas, a, s, days) {
    const n = a.dates.length;
    const i1 = n - 1;
    const i0 = Math.max(0, n - (days || 756));
    C.drawPortfolioNav(canvas, a, s, i0, i1, -1);
  }

  global.QTSatellite = {
    PALETTE,
    drawQuadrant,
    drawSectorsComparison,
    drawNavComparison,
  };
})(window);
