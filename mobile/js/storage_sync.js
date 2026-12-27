/* ==================== Storage, Preferences & Anti-Downgrade Multi-Mirror Cloud Sync ==================== */
(function (global) {
  "use strict";

  const IDB_NAME = "qt_mobile_db_v54"; // Keep same IDB name for seamless in-place upgrades
  const IDB_STORE = "kv";
  const KEY_DASH = "dashboard_json_text";
  const KEY_META = "dashboard_sync_meta";
  const MIN_SCHEMA_VER = 57;

  const LS = {
    CLOUD: "qt_mobile_cloud_url",
    LAN: "qt_mobile_lan_url",
    TOKEN: "qt_mobile_gh_token",
    PREFS: "qt_mobile_prefs_v57",
    UI: "qt_mobile_ui_v57",
    DRAWINGS: "qt_drawings_v55",
    LIVE_CAP: "qt_live_cap_v56",
    DUAL_CALC: "qt_dual_calc_v57",
  };

  const HAS_GZIP = typeof DecompressionStream !== "undefined";

  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) {
          req.result.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbGet(key) {
    try {
      const db = await openDB();
      return await new Promise((res, rej) => {
        const req = db.transaction(IDB_STORE, "readonly").objectStore(IDB_STORE).get(key);
        req.onsuccess = () => res(req.result);
        req.onerror = () => rej(req.error);
      });
    } catch {
      return null;
    }
  }

  async function idbSet(key, val) {
    try {
      const db = await openDB();
      return await new Promise((res) => {
        const tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).put(val, key);
        tx.oncomplete = () => res(true);
        tx.onerror = () => res(false);
      });
    } catch {
      return false;
    }
  }

  async function idbClear() {
    try {
      const db = await openDB();
      return await new Promise((res) => {
        const tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).clear();
        tx.oncomplete = () => res(true);
        tx.onerror = () => res(false);
      });
    } catch {
      return false;
    }
  }

  /**
   * Anti-downgrade & full-history guard:
   * Prevents stale gh-pages/CDN snapshots (e.g. legacy 2015-start v5.5 payloads without PRE backtest or 511260 bond engine)
   * from ever overwriting a newer 19-year (2008-now) bundled or synced dataset.
   */
  function inspectPayloadQuality(d) {
    if (!d || !d.assets || !d.assets.CSI300_ETF || !d.assets.PORTFOLIO) {
      return { ok: false, reason: "结构不完整" };
    }
    const cn = d.assets.CSI300_ETF;
    const port = d.assets.PORTFOLIO;
    const firstDate = (cn.dates && cn.dates[0]) || "9999-12-31";
    const lastDate = (cn.dates && cn.dates[cn.dates.length - 1]) || "";
    const smartBt = (cn.engines && cn.engines.smart && (cn.engines.smart.backtest_ma20_st || cn.engines.smart.backtest)) || {};
    const hasPre = Boolean(smartBt && smartBt.PRE);
    const rankEng = (port.engines && port.engines.rank756) || {};
    const hasBond100 = Boolean(rankEng.nav_b100_buf_ma20_st || rankEng.nav_b100_ma20_st);
    const schemaVer = Number((d.meta && d.meta.schema_ver) || 0);
    return {
      ok: true,
      firstDate,
      lastDate,
      hasPre,
      hasBond100,
      schemaVer,
    };
  }

  function isCandidateAcceptable(candidate, baseline) {
    const q = inspectPayloadQuality(candidate);
    if (!q.ok) return { ok: false, reason: q.reason };
    // Never accept a payload missing pre-2015 history (2008-2014) or PRE backtest
    if (q.firstDate > "2010-12-31") {
      return { ok: false, reason: `历史起点截断(${q.firstDate}，缺少2008–2014样本前)` };
    }
    if (!q.hasPre) {
      return { ok: false, reason: "缺少样本前(PRE 08–14)回测结构" };
    }
    if (baseline) {
      const bq = inspectPayloadQuality(baseline);
      if (bq.ok) {
        if (bq.hasBond100 && !q.hasBond100) {
          return { ok: false, reason: "缺少十年国债511260闲置引擎与5%缓冲带字段" };
        }
        if (bq.schemaVer >= MIN_SCHEMA_VER && q.schemaVer > 0 && q.schemaVer < bq.schemaVer) {
          return { ok: false, reason: `云端结构版本(v${q.schemaVer})低于本地(v${bq.schemaVer})` };
        }
      }
    }
    return { ok: true, reason: "" };
  }

  async function fetchMaybeGzip(url, headers, timeoutMs) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs || 18000);
    try {
      const res = await fetch(url, { cache: "no-store", headers: headers || {}, signal: ctrl.signal });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const cleanUrl = url.split("?")[0];
      if (cleanUrl.endsWith(".gz")) {
        const buf = await res.arrayBuffer();
        const bytes = new Uint8Array(buf);
        if (bytes.length > 0 && bytes[0] === 0x7b) {
          return new TextDecoder("utf-8").decode(bytes);
        }
        if (!HAS_GZIP) throw new Error("NO_GZIP");
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
        return await new Response(stream).text();
      }
      return await res.text();
    } finally {
      clearTimeout(timer);
    }
  }

  function loadJsonLS(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJsonLS(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch {}
  }

  async function loadBundledDashboard() {
    if (HAS_GZIP) {
      try {
        const txt = await fetchMaybeGzip("./data/dashboard.json.gz", {}, 15000);
        return JSON.parse(txt);
      } catch {}
    }
    try {
      const txt = await fetchMaybeGzip("./data/dashboard.json", {}, 15000);
      return JSON.parse(txt);
    } catch {
      const txt = await fetchMaybeGzip("/api/dashboard", {}, 15000);
      return JSON.parse(txt);
    }
  }

  async function loadInitialDashboard(cfg) {
    const lanBase = (localStorage.getItem(LS.LAN) || "").trim().replace(/\/+$/, "");
    if (lanBase) {
      try {
        const txt = await fetchMaybeGzip(lanBase + "/api/dashboard", {}, 10000);
        const parsed = JSON.parse(txt);
        const chk = isCandidateAcceptable(parsed, null);
        if (chk.ok) return { data: parsed, notice: null };
      } catch {
        // Fallback to local cache / bundle
      }
    }

    const meta = await idbGet(KEY_META);
    if (
      meta &&
      (meta.schemaVer || 0) >= MIN_SCHEMA_VER &&
      (!cfg.buildTime || (meta.syncedAt || "") >= cfg.buildTime)
    ) {
      const cached = await idbGet(KEY_DASH);
      if (cached) {
        try {
          const parsed = JSON.parse(cached);
          const q = inspectPayloadQuality(parsed);
          if (q.ok && q.firstDate <= "2010-12-31" && q.hasPre && q.hasBond100) {
            return { data: parsed, notice: null };
          }
        } catch {}
      }
      // Auto-purge stale/legacy cache (e.g. accidental v5.5 cloud overwrite)
      await idbClear();
    } else if (meta && (meta.schemaVer || 0) < MIN_SCHEMA_VER) {
      await idbClear();
    }

    const bundled = await loadBundledDashboard();
    return { data: bundled, notice: null };
  }

  async function syncFromRemote(cfg, currentData) {
    const diag = [];
    let rejectedStale = null;
    const lanBase = (localStorage.getItem(LS.LAN) || "").trim().replace(/\/+$/, "");
    if (lanBase) {
      try {
        await fetch(lanBase + "/api/update/domestic", { method: "POST" });
        await fetch(lanBase + "/api/update/overseas", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        const txt = await fetchMaybeGzip(lanBase + "/api/dashboard", {}, 15000);
        const parsed = JSON.parse(txt);
        const chk = isCandidateAcceptable(parsed, currentData);
        if (!chk.ok) {
          diag.push(`局域网 PC 已拦截: ${chk.reason}`);
          rejectedStale = chk.reason;
        } else {
          await idbSet(KEY_DASH, txt);
          await idbSet(KEY_META, {
            syncedAt: new Date().toISOString(),
            source: "局域网 PC",
            schemaVer: Number((parsed.meta && parsed.meta.schema_ver) || MIN_SCHEMA_VER),
          });
          return { ok: true, data: parsed, label: "局域网 PC", diag };
        }
      } catch (e) {
        diag.push(`局域网 PC: ${e && e.message ? e.message : "连接失败"}`);
      }
    }

    const token = (localStorage.getItem(LS.TOKEN) || "").trim();
    const custom = (localStorage.getItem(LS.CLOUD) || "").trim();
    const repo = cfg.defaultRepo || "";
    const br = cfg.defaultBranch || "gh-pages";
    const ext = HAS_GZIP ? "dashboard.json.gz" : "dashboard.json";
    const candidates = [];

    if (token && repo) {
      candidates.push({
        url: `https://api.github.com/repos/${repo}/contents/data/${ext}?ref=${br}`,
        headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github.raw+json" },
        label: "GitHub 私有仓库 API",
      });
    }
    if (custom) {
      const u = (custom.endsWith(".gz") || custom.endsWith(".json"))
        ? custom
        : (custom.replace(/\/+$/, "") + "/data/" + ext);
      candidates.push({ url: u, headers: {}, label: "自定义镜像地址" });
    }
    if (cfg.defaultPagesUrl) {
      // Prioritize direct GitHub Pages first so fresh pushes don't get stuck behind jsDelivr CDN cache!
      candidates.push({ url: cfg.defaultPagesUrl.replace(/\/+$/, "") + "/data/" + ext, headers: {}, label: "GitHub Pages" });
    }
    if (repo) {
      candidates.push({ url: `https://ghfast.top/https://raw.githubusercontent.com/${repo}/${br}/data/${ext}`, headers: {}, label: "GHFast 镜像" });
      candidates.push({ url: `https://gcore.jsdelivr.net/gh/${repo}@${br}/data/${ext}`, headers: {}, label: "jsDelivr GCore" });
      candidates.push({ url: `https://testingcf.jsdelivr.net/gh/${repo}@${br}/data/${ext}`, headers: {}, label: "jsDelivr CF" });
      candidates.push({ url: `https://cdn.jsdelivr.net/gh/${repo}@${br}/data/${ext}`, headers: {}, label: "jsDelivr CDN" });
    }

    for (const c of candidates) {
      try {
        const sep = c.url.includes("?") ? "&" : "?";
        const txt = await fetchMaybeGzip(c.url + sep + "_t=" + Date.now(), c.headers, 15000);
        const parsed = JSON.parse(txt);
        const chk = isCandidateAcceptable(parsed, currentData);
        if (!chk.ok) {
          diag.push(`${c.label} 已拦截降级: ${chk.reason}`);
          rejectedStale = chk.reason;
          continue;
        }
        await idbSet(KEY_DASH, txt);
        await idbSet(KEY_META, {
          syncedAt: new Date().toISOString(),
          source: c.label,
          schemaVer: Number((parsed.meta && parsed.meta.schema_ver) || MIN_SCHEMA_VER),
        });
        return { ok: true, data: parsed, label: c.label, diag };
      } catch (e) {
        diag.push(`${c.label}: ${e && e.message ? e.message : "超时/失败"}`);
      }
    }

    return { ok: false, staleRemote: Boolean(rejectedStale), staleReason: rejectedStale || "", data: null, label: "", diag };
  }

  async function saveDrawings(drawingsObj) {
    saveJsonLS(LS.DRAWINGS, drawingsObj);
    const lanBase = (localStorage.getItem(LS.LAN) || "").trim().replace(/\/+$/, "");
    if (lanBase) {
      try {
        await fetch(lanBase + "/api/drawings", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(drawingsObj),
        });
      } catch {}
    }
  }

  function loadDrawings() {
    return loadJsonLS(LS.DRAWINGS, {});
  }

  global.QTStorage = {
    LS,
    KEY_META,
    idbGet,
    idbSet,
    idbClear,
    loadJsonLS,
    saveJsonLS,
    loadInitialDashboard,
    syncFromRemote,
    saveDrawings,
    loadDrawings,
  };
})(window);
