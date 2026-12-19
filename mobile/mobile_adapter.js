/* ==================== Quant Terminal v5.4 Mobile / HarmonyOS Adapter ==================== */
(function () {
  "use strict";

  const CFG = window.__QT_MOBILE_CONFIG__ || {
    buildTime: "",
    defaultPagesUrl: "",
    defaultRepo: "",
    defaultBranch: "gh-pages"
  };

  const IS_LOCAL_PY_SERVER =
    (location.hostname === "127.0.0.1" || location.hostname === "localhost") &&
    location.port === "8765" &&
    !window.Capacitor;

  if (IS_LOCAL_PY_SERVER) {
    return;
  }

  const IDB_NAME = "qt_mobile_db_v54";
  const IDB_STORE = "kv";
  const KEY_DASHBOARD = "dashboard_json_text";
  const KEY_SYNC_META = "dashboard_sync_meta";
  const LS_CLOUD_URL = "qt_mobile_cloud_url";
  const LS_LAN_URL = "qt_mobile_lan_url";
  const LS_DRAWINGS = "qt_drawings_v4";

  const origFetch = window.fetch.bind(window);
  const HAS_GZIP_STREAM = typeof DecompressionStream !== "undefined";

  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbGet(key) {
    try {
      const db = await openDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, "readonly");
        const req = tx.objectStore(IDB_STORE).get(key);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return null;
    }
  }

  async function idbSet(key, val) {
    try {
      const db = await openDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).put(val, key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      return false;
    }
  }

  async function idbClear() {
    try {
      const db = await openDB();
      return await new Promise((resolve) => {
        const tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).clear();
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      });
    } catch {
      return false;
    }
  }

  async function fetchMaybeGzip(url, timeoutMs) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs || 22000);
    try {
      const res = await origFetch(url, { cache: "no-store", signal: ctrl.signal });
      if (!res.ok) throw new Error("HTTP " + res.status);
      if (url.split("?")[0].endsWith(".gz")) {
        const buf = await res.arrayBuffer();
        const bytes = new Uint8Array(buf);
        // Transparent HTTP decompression already decoded JSON
        if (bytes.length > 0 && bytes[0] === 0x7b) {
          return new TextDecoder("utf-8").decode(bytes);
        }
        if (!HAS_GZIP_STREAM) {
          throw new Error("LEGACY_WEBVIEW_NO_GZIP");
        }
        const ds = new DecompressionStream("gzip");
        const stream = new Blob([bytes]).stream().pipeThrough(ds);
        return await new Response(stream).text();
      }
      return await res.text();
    } finally {
      clearTimeout(timer);
    }
  }

  function getCloudCandidates() {
    const custom = (localStorage.getItem(LS_CLOUD_URL) || "").trim();
    const list = [];
    const preferExt = HAS_GZIP_STREAM ? "dashboard.json.gz" : "dashboard.json";
    const fallbackExt = HAS_GZIP_STREAM ? "dashboard.json" : "dashboard.json.gz";

    if (custom) {
      if (custom.endsWith(".gz") || custom.endsWith(".json")) {
        list.push(custom);
      } else {
        const base = custom.replace(/\/+$/, "");
        list.push(base + "/data/" + preferExt);
        list.push(base + "/" + preferExt);
        list.push(base + "/data/" + fallbackExt);
      }
    }
    if (CFG.defaultPagesUrl) {
      const base = CFG.defaultPagesUrl.replace(/\/+$/, "");
      list.push(base + "/data/" + preferExt);
      list.push(base + "/data/" + fallbackExt);
    }
    if (CFG.defaultRepo) {
      const br = CFG.defaultBranch || "gh-pages";
      list.push(`https://cdn.jsdelivr.net/gh/${CFG.defaultRepo}@${br}/data/${preferExt}`);
      list.push(`https://fastly.jsdelivr.net/gh/${CFG.defaultRepo}@${br}/data/${preferExt}`);
      list.push(`https://raw.githubusercontent.com/${CFG.defaultRepo}/${br}/data/${preferExt}`);
    }
    return [...new Set(list.filter(Boolean))];
  }

  async function loadBundledDashboardText() {
    if (HAS_GZIP_STREAM) {
      try {
        return await fetchMaybeGzip("./data/dashboard.json.gz", 15000);
      } catch {}
    }
    try {
      return await fetchMaybeGzip("./data/dashboard.json", 15000);
    } catch {
      // Legacy WebView (< Chrome 80) fallback: pull HTTP-compressed plain JSON from cloud
      const syncRes = await syncFromCloud();
      if (syncRes.ok) {
        const cached = await idbGet(KEY_DASHBOARD);
        if (cached) return cached;
      }
      throw new Error("当前系统 WebView 版本较旧，请联网同步一次数据或在应用商店更新 Android System WebView。");
    }
  }

  async function syncFromCloud() {
    const urls = getCloudCandidates();
    const logs = [];
    if (!urls.length) {
      return {
        ok: false,
        message: "尚未配置云端数据源地址",
        logs: [
          "请点击右上角「📱 数据源」按钮配置 GitHub Pages 地址或局域网 PC 地址。",
          "通过本仓库 GitHub Actions 构建的 APK 会自动写入默认云端地址。"
        ]
      };
    }
    for (const u of urls) {
      try {
        logs.push("[TRY] " + u);
        const txt = await fetchMaybeGzip(u + (u.includes("?") ? "&" : "?") + "_t=" + Date.now(), 25000);
        const parsed = JSON.parse(txt);
        if (!parsed || !parsed.assets) throw new Error("JSON 缺少 assets 字段");
        await idbSet(KEY_DASHBOARD, txt);
        await idbSet(KEY_SYNC_META, { syncedAt: new Date().toISOString(), source: u, buildTime: CFG.buildTime });
        logs.push("[OK] 云端同步成功，数据包大小 " + (txt.length / 1024 / 1024).toFixed(2) + " MB");
        return {
          ok: true,
          message: "☁️ 已从云端同步最新跨市场数据！",
          logs
        };
      } catch (err) {
        logs.push("[SKIP] " + u + " -> " + (err && err.message ? err.message : String(err)));
      }
    }
    return {
      ok: false,
      message: "云端同步失败（所有镜像均不可达）",
      logs
    };
  }

  window.fetch = async function (input, init) {
    const urlStr = typeof input === "string" ? input : (input && input.url ? input.url : "");
    const lanBase = (localStorage.getItem(LS_LAN_URL) || "").trim().replace(/\/+$/, "");

    if (urlStr === "/api/dashboard" || urlStr.startsWith("/api/dashboard?")) {
      if (lanBase) {
        return origFetch(lanBase + "/api/dashboard", init);
      }
      const cachedMeta = await idbGet(KEY_SYNC_META);
      let txt = null;
      if (cachedMeta && (!CFG.buildTime || (cachedMeta.syncedAt || "") >= CFG.buildTime)) {
        txt = await idbGet(KEY_DASHBOARD);
      }
      if (!txt) {
        txt = await loadBundledDashboardText();
      }
      return new Response(txt, {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8" }
      });
    }

    if (urlStr === "/api/drawings") {
      if (lanBase) {
        return origFetch(lanBase + "/api/drawings", init);
      }
      const method = (init && init.method ? init.method : "GET").toUpperCase();
      if (method === "POST") {
        try {
          localStorage.setItem(LS_DRAWINGS, String((init && init.body) || "{}"));
        } catch {}
        return new Response('{"ok":true}', { status: 200, headers: { "Content-Type": "application/json" } });
      }
      const saved = localStorage.getItem(LS_DRAWINGS) || "{}";
      return new Response(saved, { status: 200, headers: { "Content-Type": "application/json" } });
    }

    if (urlStr.startsWith("/api/update/")) {
      if (lanBase) {
        return origFetch(lanBase + urlStr, init);
      }
      const result = await syncFromCloud();
      return new Response(JSON.stringify(result), {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8" }
      });
    }

    return origFetch(input, init);
  };

  function bindCanvasTouch(canvas) {
    if (!canvas || canvas.__qtTouchBound) return;
    canvas.__qtTouchBound = true;
    let pinching = false;
    let lastDist = 0;

    function emitMouse(type, touch) {
      const ev = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: touch.clientX,
        clientY: touch.clientY,
        buttons: type === "mouseup" || type === "mouseleave" ? 0 : 1
      });
      canvas.dispatchEvent(ev);
    }

    canvas.addEventListener("touchstart", (e) => {
      if (e.touches.length === 1) {
        pinching = false;
        emitMouse("mousedown", e.touches[0]);
      } else if (e.touches.length === 2) {
        pinching = true;
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        lastDist = Math.hypot(dx, dy);
      }
    }, { passive: true });

    canvas.addEventListener("touchmove", (e) => {
      if (e.touches.length === 1 && !pinching) {
        e.preventDefault();
        emitMouse("mousemove", e.touches[0]);
      } else if (e.touches.length === 2) {
        e.preventDefault();
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        const dist = Math.hypot(dx, dy);
        if (lastDist > 0 && Math.abs(dist - lastDist) > 6) {
          const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
          const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
          const deltaY = dist > lastDist ? -120 : 120;
          canvas.dispatchEvent(new WheelEvent("wheel", {
            bubbles: true,
            cancelable: true,
            clientX: midX,
            clientY: midY,
            deltaY
          }));
          lastDist = dist;
        }
      }
    }, { passive: false });

    canvas.addEventListener("touchend", (e) => {
      if (e.changedTouches.length > 0 && !pinching) {
        emitMouse("mouseup", e.changedTouches[0]);
      }
      if (e.touches.length < 2) {
        pinching = false;
        lastDist = 0;
      }
    }, { passive: true });
  }

  function injectMobileUI() {
    const lanBase = (localStorage.getItem(LS_LAN_URL) || "").trim();
    if (!lanBase) {
      document.body.classList.add("qt-mobile-cloud");
    }

    const actions = document.querySelector(".topbar .actions");
    if (actions && !document.getElementById("btnMobileCfg")) {
      const btn = document.createElement("button");
      btn.id = "btnMobileCfg";
      btn.className = "btn";
      btn.textContent = lanBase ? "🖥️ 局域网" : "📱 数据源";
      btn.title = "配置云端同步镜像或局域网 PC 服务地址";
      btn.onclick = openMobileModal;
      actions.appendChild(btn);
    }

    if (!document.getElementById("qtMobileModal")) {
      const modal = document.createElement("div");
      modal.id = "qtMobileModal";
      modal.innerHTML = `
        <div class="qt-m-card">
          <div class="qt-m-title">
            <span>📱 安卓 / 鸿蒙数据源设置</span>
            <button class="qt-m-btn" id="qtMClose">✕</button>
          </div>
          <div class="qt-m-field">
            <label>云端同步地址（GitHub Pages / 自定义地址）</label>
            <input id="qtMCloudUrl" type="text" placeholder="留空则使用构建时内置的 GitHub Pages 与国内 CDN 镜像" />
            <div class="qt-m-hint">点击「更新国内 / 更新国外」时，App 自动拉取 GitHub Actions 每日计算好的最新数据包（支持 jsDelivr 国内加速，无需代理）。</div>
          </div>
          <div class="qt-m-field">
            <label>局域网 PC 终端地址（可选，填了则直连电脑端 app.py）</label>
            <input id="qtMLanUrl" type="text" placeholder="例如 http://192.168.1.100:8765" />
            <div class="qt-m-hint">同一 Wi-Fi 下，电脑运行 <code>python app.py --host 0.0.0.0</code> 即可由手机直连触发实时爬虫（已内置 CORS 支持）。</div>
          </div>
          <div class="qt-m-hint" id="qtMStatus"></div>
          <div class="qt-m-actions">
            <button class="qt-m-btn danger" id="qtMClearCache">重置为内置离线包</button>
            <button class="qt-m-btn primary" id="qtMSave">保存并刷新</button>
          </div>
        </div>
      `;
      document.body.appendChild(modal);
      document.getElementById("qtMClose").onclick = () => modal.classList.remove("open");
      modal.addEventListener("click", (e) => { if (e.target === modal) modal.classList.remove("open"); });
      document.getElementById("qtMSave").onclick = () => {
        localStorage.setItem(LS_CLOUD_URL, document.getElementById("qtMCloudUrl").value.trim());
        localStorage.setItem(LS_LAN_URL, document.getElementById("qtMLanUrl").value.trim());
        modal.classList.remove("open");
        location.reload();
      };
      document.getElementById("qtMClearCache").onclick = async () => {
        await idbClear();
        localStorage.removeItem(LS_LAN_URL);
        modal.classList.remove("open");
        location.reload();
      };
    }

    ["mainCanvas", "scoreCanvas", "posCanvas", "obsCanvas"].forEach((id) => bindCanvasTouch(document.getElementById(id)));

    // Redraw canvases cleanly after portrait/landscape or foldable screen rotation
    window.addEventListener("orientationchange", () => {
      setTimeout(() => window.dispatchEvent(new Event("resize")), 260);
    });

    if (!window.Capacitor && "serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }

    if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App) {
      let lastBack = 0;
      window.Capacitor.Plugins.App.addListener("backButton", () => {
        const modal = document.getElementById("qtMobileModal");
        if (modal && modal.classList.contains("open")) {
          modal.classList.remove("open");
          return;
        }
        const now = Date.now();
        if (now - lastBack < 1800) {
          window.Capacitor.Plugins.App.exitApp();
        } else {
          lastBack = now;
          if (typeof window.showToast === "function") {
            window.showToast("再按一次返回键退出量化终端", [], false);
          }
        }
      });
    }
  }

  async function openMobileModal() {
    const modal = document.getElementById("qtMobileModal");
    if (!modal) return;
    document.getElementById("qtMCloudUrl").value = localStorage.getItem(LS_CLOUD_URL) || "";
    document.getElementById("qtMLanUrl").value = localStorage.getItem(LS_LAN_URL) || "";
    const meta = await idbGet(KEY_SYNC_META);
    const st = document.getElementById("qtMStatus");
    st.textContent = meta
      ? `最近云端同步：${meta.syncedAt}（来源：${meta.source}）`
      : `当前使用内置离线包（构建时间：${CFG.buildTime || "本地"}）`;
    modal.classList.add("open");
  }

  window.addEventListener("DOMContentLoaded", injectMobileUI);
})();
