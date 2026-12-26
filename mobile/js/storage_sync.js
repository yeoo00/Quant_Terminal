/* ==================== Storage, Preferences & Multi-Mirror Cloud Sync ==================== */
(function (global) {
  "use strict";

  const IDB_NAME = "qt_mobile_db_v54"; // Keep same IDB name for seamless v5.4 -> v5.5 upgrade
  const IDB_STORE = "kv";
  const KEY_DASH = "dashboard_json_text";
  const KEY_META = "dashboard_sync_meta";

  const LS = {
    CLOUD: "qt_mobile_cloud_url",
    LAN: "qt_mobile_lan_url",
    TOKEN: "qt_mobile_gh_token",
    PREFS: "qt_mobile_prefs_v56",
    UI: "qt_mobile_ui_v56",
    DRAWINGS: "qt_drawings_v55",
    LIVE_CAP: "qt_live_cap_v56",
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

  async function loadInitialDashboard(cfg) {
    const lanBase = (localStorage.getItem(LS.LAN) || "").trim().replace(/\/+$/, "");
    if (lanBase) {
      try {
        const txt = await fetchMaybeGzip(lanBase + "/api/dashboard", {}, 10000);
        return { data: JSON.parse(txt), notice: null };
      } catch {
        // Fallback to local cache
      }
    }

    const meta = await idbGet(KEY_META);
    if (meta && (!cfg.buildTime || (meta.syncedAt || "") >= cfg.buildTime)) {
      const cached = await idbGet(KEY_DASH);
      if (cached) return { data: JSON.parse(cached), notice: null };
    }

    if (HAS_GZIP) {
      try {
        const txt = await fetchMaybeGzip("./data/dashboard.json.gz", {}, 15000);
        return { data: JSON.parse(txt), notice: null };
      } catch {}
    }

    try {
      const txt = await fetchMaybeGzip("./data/dashboard.json", {}, 15000);
      return { data: JSON.parse(txt), notice: null };
    } catch {
      // Try live local app.py /api/dashboard when served directly by Python
      const txt = await fetchMaybeGzip("/api/dashboard", {}, 15000);
      return { data: JSON.parse(txt), notice: null };
    }
  }

  async function syncFromRemote(cfg) {
    const diag = [];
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
        await idbSet(KEY_DASH, txt);
        await idbSet(KEY_META, { syncedAt: new Date().toISOString(), source: "局域网 PC" });
        return { ok: true, data: parsed, label: "局域网 PC", diag };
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
    if (repo) {
      candidates.push({ url: `https://gcore.jsdelivr.net/gh/${repo}@${br}/data/${ext}`, headers: {}, label: "jsDelivr GCore" });
      candidates.push({ url: `https://testingcf.jsdelivr.net/gh/${repo}@${br}/data/${ext}`, headers: {}, label: "jsDelivr CF" });
      candidates.push({ url: `https://cdn.jsdelivr.net/gh/${repo}@${br}/data/${ext}`, headers: {}, label: "jsDelivr CDN" });
      candidates.push({ url: `https://ghfast.top/https://raw.githubusercontent.com/${repo}/${br}/data/${ext}`, headers: {}, label: "GHFast 镜像" });
    }
    if (cfg.defaultPagesUrl) {
      candidates.push({ url: cfg.defaultPagesUrl.replace(/\/+$/, "") + "/data/" + ext, headers: {}, label: "GitHub Pages" });
    }

    for (const c of candidates) {
      try {
        const sep = c.url.includes("?") ? "&" : "?";
        const txt = await fetchMaybeGzip(c.url + sep + "_t=" + Date.now(), c.headers, 15000);
        const parsed = JSON.parse(txt);
        if (!parsed || !parsed.assets) continue;
        await idbSet(KEY_DASH, txt);
        await idbSet(KEY_META, { syncedAt: new Date().toISOString(), source: c.label });
        return { ok: true, data: parsed, label: c.label, diag };
      } catch (e) {
        diag.push(`${c.label}: ${e && e.message ? e.message : "超时/失败"}`);
      }
    }

    return { ok: false, data: null, label: "", diag };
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
