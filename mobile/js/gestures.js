/* ==================== Eastmoney-Grade Touch & Mouse Gesture Engine (Trap-Free v5.7) ==================== */
/* Features: Fling Inertia, 2-Finger Anchor Pinch-Zoom, Smart Crosshair (Grab Line to Scrub / Swipe Away or Tap to Dismiss) */
(function (global) {
  "use strict";

  function haptic(ms) {
    try {
      if (navigator.vibrate) navigator.vibrate(ms || 10);
    } catch {}
  }

  function attachChartGestures(opts) {
    const {
      el,
      getState,      // () => { start, end, crossIdx, crossLocked }
      getTotalLen,   // () => number
      isRotated,     // () => boolean
      getTool,       // () => "crosshair" | "measure" | "hline" | "trend" | "fib"
      getMainCanvas, // () => HTMLCanvasElement
      getMainScale,  // () => scale object returned by drawMainChart
      onRender,      // () => void
      onCrossChange, // (idx, locked) => void
      onToolPoint,   // (tool, phase, idx, val) => void   phase: "down"|"move"|"up"|"tap"
    } = opts;

    let mode = "idle"; // idle | pending | pending_locked_near | pending_locked_far | pan | scroll | cross | pinch | tool
    let startX = 0, startY = 0;
    let initStart = 0, initEnd = 0;
    let initDist = 0, anchorRatio = 0.5, anchorIdx = 0;
    let lpTimer = null;
    let rafId = 0;
    let flingRaf = 0;
    let velocity = 0; // indices per ms
    let lastMoveTime = 0, lastMoveX = 0;
    let tapStartTime = 0;

    const padL = 8, padR = 56;

    const sched = () => {
      if (!rafId) {
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          onRender();
        });
      }
    };

    const stopFling = () => {
      if (flingRaf) {
        cancelAnimationFrame(flingRaf);
        flingRaf = 0;
      }
      velocity = 0;
    };

    const getLocalCoords = (clientX, clientY) => {
      const rect = el.getBoundingClientRect();
      const rot = isRotated ? isRotated() : false;
      if (rot) {
        return {
          x: clientY - rect.top,
          y: rect.right - clientX,
          spanW: rect.height,
          spanH: rect.width,
        };
      }
      return {
        x: clientX - rect.left,
        y: clientY - rect.top,
        spanW: rect.width,
        spanH: rect.height,
      };
    };

    const idxFromLocalX = (lx, spanW) => {
      const st = getState();
      const ratio = Math.max(0, Math.min(1, (lx - padL) / Math.max(1, spanW - padL - padR)));
      return Math.round(st.start + ratio * (st.end - st.start));
    };

    const localXFromIdx = (idx, spanW) => {
      const st = getState();
      const span = Math.max(1, st.end - st.start);
      const ratio = (idx - st.start) / span;
      return padL + ratio * Math.max(1, spanW - padL - padR);
    };

    const valFromClient = (clientX, clientY) => {
      const mc = getMainCanvas ? getMainCanvas() : null;
      const sc = getMainScale ? getMainScale() : null;
      if (!mc || !sc || !sc.yToVal) return null;
      const rect = mc.getBoundingClientRect();
      const rot = isRotated ? isRotated() : false;
      const ly = rot ? (rect.right - clientX) : (clientY - rect.top);
      return sc.yToVal(ly);
    };

    const clampRange = (start, span, totalLen) => {
      const sp = Math.max(20, Math.min(totalLen - 1, Math.round(span)));
      const ns = Math.max(0, Math.min(totalLen - 1 - sp, Math.round(start)));
      return { start: ns, end: ns + sp };
    };

    const unlockCross = (st) => {
      if (st.crossLocked || st.crossIdx >= 0) {
        st.crossIdx = -1;
        st.crossLocked = false;
        if (onCrossChange) onCrossChange(-1, false);
      }
    };

    const startFling = (vIdxPerMs) => {
      stopFling();
      if (Math.abs(vIdxPerMs) < 0.015) return;
      velocity = Math.max(-0.9, Math.min(0.9, vIdxPerMs));
      let prevT = performance.now();
      let acc = 0;
      const step = (now) => {
        const dt = Math.min(32, now - prevT);
        prevT = now;
        velocity *= Math.pow(0.92, dt / 16);
        acc += velocity * dt;
        const delta = Math.trunc(acc);
        if (delta !== 0) {
          acc -= delta;
          const st = getState();
          const totalLen = getTotalLen();
          const span = st.end - st.start;
          const next = clampRange(st.start + delta, span, totalLen);
          if (next.start === st.start) {
            stopFling();
            return;
          }
          st.start = next.start;
          st.end = next.end;
          onRender();
        }
        if (Math.abs(velocity) > 0.012) {
          flingRaf = requestAnimationFrame(step);
        } else {
          flingRaf = 0;
        }
      };
      flingRaf = requestAnimationFrame(step);
    };

    /* -------------------- TOUCH EVENTS -------------------- */
    el.addEventListener("touchstart", (e) => {
      stopFling();
      clearTimeout(lpTimer);
      const st = getState();
      const tool = getTool ? getTool() : "crosshair";

      if (e.touches.length === 1) {
        const t = e.touches[0];
        const pt = getLocalCoords(t.clientX, t.clientY);
        startX = pt.x;
        startY = pt.y;
        lastMoveX = pt.x;
        lastMoveTime = performance.now();
        tapStartTime = lastMoveTime;
        initStart = st.start;
        initEnd = st.end;

        if (tool && tool !== "crosshair") {
          mode = "tool";
          el.classList.add("locking");
          const idx = idxFromLocalX(pt.x, pt.spanW);
          const val = valFromClient(t.clientX, t.clientY);
          if (onToolPoint) onToolPoint(tool, "down", idx, val);
          return;
        }

        // Smart locked-crosshair UX:
        // - Grabbing near the crosshair line (±38px) scrubs dates smoothly;
        // - Swiping anywhere else automatically unlocks crosshair and pans the timeline!
        // - Quick tapping anywhere dismisses the crosshair immediately!
        if (st.crossLocked && st.crossIdx >= 0) {
          const lineX = localXFromIdx(st.crossIdx, pt.spanW);
          mode = Math.abs(pt.x - lineX) <= 38 ? "pending_locked_near" : "pending_locked_far";
          return;
        }

        mode = "pending";
        lpTimer = setTimeout(() => {
          if (mode === "pending") {
            mode = "cross";
            el.classList.add("locking");
            haptic(12);
            const idx = idxFromLocalX(startX, pt.spanW);
            st.crossIdx = idx;
            st.crossLocked = true;
            if (onCrossChange) onCrossChange(idx, true);
            sched();
          }
        }, 185);
      } else if (e.touches.length === 2) {
        mode = "pinch";
        el.classList.add("locking");
        initStart = st.start;
        initEnd = st.end;
        const p1 = getLocalCoords(e.touches[0].clientX, e.touches[0].clientY);
        const p2 = getLocalCoords(e.touches[1].clientX, e.touches[1].clientY);
        initDist = Math.hypot(p1.x - p2.x, p1.y - p2.y);
        const midX = (p1.x + p2.x) / 2;
        anchorRatio = Math.max(0.05, Math.min(0.95, (midX - padL) / Math.max(1, p1.spanW - padL - padR)));
        anchorIdx = initStart + anchorRatio * (initEnd - initStart);
      }
    }, { passive: true });

    el.addEventListener("touchmove", (e) => {
      const st = getState();
      const totalLen = getTotalLen();
      const tool = getTool ? getTool() : "crosshair";

      if (e.touches.length === 1) {
        const t = e.touches[0];
        const pt = getLocalCoords(t.clientX, t.clientY);
        const dx = pt.x - startX;
        const dy = pt.y - startY;

        if (mode === "tool") {
          e.preventDefault();
          const idx = idxFromLocalX(pt.x, pt.spanW);
          const val = valFromClient(t.clientX, t.clientY);
          if (onToolPoint) onToolPoint(tool, "move", idx, val);
          return;
        }

        if (mode === "pending_locked_near" && (Math.abs(dx) > 7 || Math.abs(dy) > 7)) {
          mode = "cross";
          el.classList.add("locking");
        }

        if (mode === "pending_locked_far" && (Math.abs(dx) > 9 || Math.abs(dy) > 9)) {
          const rot = isRotated ? isRotated() : false;
          if (rot || Math.abs(dx) >= Math.abs(dy) * 0.85) {
            // Auto-unlock crosshair & seamlessly pan timeline!
            unlockCross(st);
            mode = "pan";
            el.classList.add("locking");
          } else {
            mode = "scroll";
          }
        }

        if (mode === "pending" && (Math.abs(dx) > 6 || Math.abs(dy) > 6)) {
          clearTimeout(lpTimer);
          const rot = isRotated ? isRotated() : false;
          mode = (rot || Math.abs(dx) >= Math.abs(dy) * 0.9) ? "pan" : "scroll";
          if (mode === "pan") el.classList.add("locking");
        }

        if (mode === "pan") {
          e.preventDefault();
          const span = initEnd - initStart;
          const plotW = Math.max(100, pt.spanW - padL - padR);
          const shift = Math.round((-dx / plotW) * span);
          const next = clampRange(initStart + shift, span, totalLen);
          st.start = next.start;
          st.end = next.end;

          const now = performance.now();
          const dt = Math.max(4, now - lastMoveTime);
          const stepIdx = (-(pt.x - lastMoveX) / plotW) * span;
          velocity = 0.6 * (stepIdx / dt) + 0.4 * velocity;
          lastMoveX = pt.x;
          lastMoveTime = now;
          sched();
        } else if (mode === "cross") {
          e.preventDefault();
          const idx = idxFromLocalX(pt.x, pt.spanW);
          if (idx !== st.crossIdx) {
            st.crossIdx = idx;
            if (onCrossChange) onCrossChange(idx, true);
            sched();
          }
        }
      } else if (e.touches.length === 2 && mode === "pinch") {
        e.preventDefault();
        const p1 = getLocalCoords(e.touches[0].clientX, e.touches[0].clientY);
        const p2 = getLocalCoords(e.touches[1].clientX, e.touches[1].clientY);
        const dist = Math.hypot(p1.x - p2.x, p1.y - p2.y);
        if (initDist > 12) {
          const oldSpan = initEnd - initStart;
          const newSpan = Math.max(24, Math.min(totalLen - 1, Math.round(oldSpan * (initDist / dist))));
          const desiredStart = anchorIdx - anchorRatio * newSpan;
          const next = clampRange(desiredStart, newSpan, totalLen);
          st.start = next.start;
          st.end = next.end;
          sched();
        }
      }
    }, { passive: false });

    el.addEventListener("touchend", (e) => {
      clearTimeout(lpTimer);
      el.classList.remove("locking");
      const st = getState();
      const tool = getTool ? getTool() : "crosshair";

      if (mode === "tool" && e.changedTouches.length) {
        const t = e.changedTouches[0];
        const pt = getLocalCoords(t.clientX, t.clientY);
        const idx = idxFromLocalX(pt.x, pt.spanW);
        const val = valFromClient(t.clientX, t.clientY);
        if (onToolPoint) onToolPoint(tool, "up", idx, val);
      } else if (mode === "pan") {
        if (performance.now() - lastMoveTime < 90) {
          startFling(velocity);
        }
      } else if ((mode === "pending_locked_near" || mode === "pending_locked_far") && performance.now() - tapStartTime < 480) {
        // Generous single-tap anywhere dismisses locked crosshair cleanly!
        unlockCross(st);
        sched();
      }
      mode = "idle";
    }, { passive: true });

    /* -------------------- MOUSE EVENTS (Desktop / Tablet / Trackpad / Browser Preview) -------------------- */
    let mouseDown = false;
    let mouseMoved = false;

    el.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      stopFling();
      const st = getState();
      const pt = getLocalCoords(e.clientX, e.clientY);
      const tool = getTool ? getTool() : "crosshair";
      startX = pt.x; startY = pt.y;
      initStart = st.start; initEnd = st.end;
      mouseDown = true;
      mouseMoved = false;
      if (tool && tool !== "crosshair") {
        const idx = idxFromLocalX(pt.x, pt.spanW);
        const val = valFromClient(e.clientX, e.clientY);
        if (onToolPoint) onToolPoint(tool, "down", idx, val);
      }
    });

    window.addEventListener("mousemove", (e) => {
      if (!mouseDown) return;
      const st = getState();
      const totalLen = getTotalLen();
      const pt = getLocalCoords(e.clientX, e.clientY);
      const tool = getTool ? getTool() : "crosshair";
      if (Math.abs(pt.x - startX) > 4 || Math.abs(pt.y - startY) > 4) mouseMoved = true;

      if (tool && tool !== "crosshair") {
        const idx = idxFromLocalX(pt.x, pt.spanW);
        const val = valFromClient(e.clientX, e.clientY);
        if (onToolPoint) onToolPoint(tool, "move", idx, val);
        return;
      }
      if (mouseMoved) {
        // Dragging pans timeline smoothly even if crosshair was active
        const span = initEnd - initStart;
        const plotW = Math.max(100, pt.spanW - padL - padR);
        const shift = Math.round((-(pt.x - startX) / plotW) * span);
        const next = clampRange(initStart + shift, span, totalLen);
        st.start = next.start;
        st.end = next.end;
        sched();
      }
    });

    window.addEventListener("mouseup", (e) => {
      if (!mouseDown) return;
      mouseDown = false;
      const st = getState();
      const pt = getLocalCoords(e.clientX, e.clientY);
      const tool = getTool ? getTool() : "crosshair";

      if (tool && tool !== "crosshair") {
        const idx = idxFromLocalX(pt.x, pt.spanW);
        const val = valFromClient(e.clientX, e.clientY);
        if (onToolPoint) onToolPoint(tool, "up", idx, val);
        return;
      }
      if (!mouseMoved && e.target && el.contains(e.target)) {
        const idx = idxFromLocalX(pt.x, pt.spanW);
        if (st.crossLocked) {
          // Clicking anywhere while locked immediately dismisses crosshair (trap-free!)
          unlockCross(st);
        } else {
          st.crossIdx = idx;
          st.crossLocked = true;
          if (onCrossChange) onCrossChange(st.crossIdx, true);
        }
        sched();
      }
    });

    el.addEventListener("wheel", (e) => {
      e.preventDefault();
      stopFling();
      const st = getState();
      const totalLen = getTotalLen();
      const pt = getLocalCoords(e.clientX, e.clientY);
      const ratio = Math.max(0.05, Math.min(0.95, (pt.x - padL) / Math.max(1, pt.spanW - padL - padR)));
      const anchor = st.start + ratio * (st.end - st.start);
      const oldSpan = st.end - st.start;
      const factor = e.deltaY < 0 ? 0.82 : 1.22;
      const newSpan = Math.max(24, Math.min(totalLen - 1, Math.round(oldSpan * factor)));
      const next = clampRange(anchor - ratio * newSpan, newSpan, totalLen);
      st.start = next.start;
      st.end = next.end;
      sched();
    }, { passive: false });

    return { stopFling };
  }

  global.QTGestures = { attachChartGestures, haptic };
})(window);
