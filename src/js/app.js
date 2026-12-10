"use strict";

(() => {
  const byId = id => document.getElementById(id);

  // Stage & wallpaper
  const stage = byId("stage");
  const wallpaper = byId("wallpaper");
  const picker = byId("background-picker");

  // HUD root, top wrap, island & rail
  const hud = byId("hud");
  const hudTopWrap = byId("hud-top-wrap");
  const hudIsland = hud.querySelector(".hud-island");
  const hudRail = byId("hud-rail");
  const hudActions = byId("hud-actions");
  const hudRestoreBtn = byId("hud-restore-btn");
  const azurSourceBtn = byId("azur-source-btn");
  const sourceButtons = [...document.querySelectorAll("#source-segments .seg-btn")];
  const islandAzurGroup = byId("island-azur-group");
  const azurPlayOrb = byId("azur-play-orb");
  const azurEqBars = byId("azur-eq-bars");
  const azurBgmBtn = byId("azur-bgm-btn");
  const azurBgmVal = byId("azur-bgm-val");
  const azurBgmRange = byId("azur-bgm-range");
  const azurBgmPopVal = byId("azur-bgm-pop-val");
  const keysToggle = byId("keys-toggle");
  const keysSection = byId("instrument-keys");

  // Loading toast
  const loadingToast = byId("loading-toast");
  const loadingTitle = byId("loading-title");
  const loadingSub = byId("loading-sub");
  const loadingRetry = byId("loading-retry");
  const loadingCancel = byId("loading-cancel");

  // Top bar source-specific sections
  const azurTopControls = byId("azur-top-controls");
  const customTopControls = byId("custom-top-controls");
  const azurResetBtn = byId("azur-reset-btn");

  // Azur rail widgets
  const azurSpeedWrap = byId("azur-speed-wrap");
  const azurSpeedBtn = byId("azur-speed-btn");
  const azurSpeedVal = byId("azur-speed-val");
  const azurSpeedRange = byId("azur-speed-range");
  const azurSpeedPopVal = byId("azur-speed-pop-val");

  // Custom rail widgets
  const pickMediaBtn = byId("pick-media");
  const customUrlForm = byId("custom-url-form");
  const customType = byId("custom-type");
  const customUrlInput = byId("custom-url-input");
  const customFitWrap = byId("custom-fit-wrap");
  const customFitVal = byId("custom-fit-val");
  const customFitMenu = byId("custom-fit-menu");
  const customBlurWrap = byId("custom-blur-wrap");
  const customBlurBtn = byId("custom-blur-btn");
  const customBlurVal = byId("custom-blur-val");
  const customBlurRange = byId("custom-blur-range");
  const customBlurPopVal = byId("custom-blur-pop-val");

  // Shared right-side action buttons
  const themeToggleBtn = byId("theme-toggle");
  const fullscreenBtn = byId("fullscreen-btn");
  const hudHideBtn = byId("hud-hide-btn");

  const { resolvePlanetVideo, mountAzurBackground } = window.backgroundProviders;
  const catalog = window.fluteBackgrounds;
  const validTypes = ["page", "image", "video"];
  const validThemes = ["system", "light", "dark"];
  const systemDarkQuery = window.matchMedia("(prefers-color-scheme: dark)");

  function publicUrl(value) {
    try {
      const url = new URL(value);
      if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) return url;
    } catch {}
    return null;
  }

  let sources = new Map();
  let defaultSource = "planet";

  function refreshSourcesFromCatalog() {
    sources = new Map(
      catalog.sources
        .filter(s => s.id && s.id !== "custom" && validTypes.includes(s.type) && publicUrl(s.url))
        .map(s => [s.id, s])
    );
    defaultSource = sources.has(catalog.defaultSource) ? catalog.defaultSource : "planet";
    if (azurSourceBtn) {
      azurSourceBtn.hidden = !sources.has("azur");
    }
  }
  refreshSourcesFromCatalog();

  const state = {
    source: defaultSource,
    theme: "system",
    keysVisible: true,
    hudVisible: true,
    fit: "cover",
    blur: 0,
    custom: null,
  };

  // Runtime state & keep-alive layer caches (instant switching after first load)
  let activeSource = null;       // Currently visible source id ("planet" | "azur" | "custom")
  let activeLayer = null;        // Currently visible .wallpaper-layer DOM node
  let activeObjectUrl = null;    // Blob URL owned by active custom layer
  let activeAzurSend = null;     // Command bridge for active Azur iframe
  let activeAzurCamera = null;   // Tracks parallax mode for pointer forwarding
  let pendingJob = null;         // { sourceId, controller, layer }
  let cachedAzur = null;         // { layer, send, view, controller }
  let cachedPlanet = null;       // { layer, video }
  let fileRevision = 0;
  let userMutated = false;

  // Loading toast auto-hide timer
  let loadingToastTimer = null;

  // HUD idle auto-hide state (mirrors Azur site behavior)
  let pointerOverHud = false;
  let hudIdleTimer = null;
  const HUD_IDLE_MS = 2800;

  // ==================== IndexedDB Persistence ====================
  const database = new Promise(resolve => {
    let request;
    try {
      request = indexedDB.open("petit-planet-flute-v2", 1);
    } catch {
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => request.result.createObjectStore("settings");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
  });

  async function readSetting(key) {
    const db = await database;
    if (!db) return null;
    return new Promise(resolve => {
      const req = db.transaction("settings").objectStore("settings").get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    });
  }

  function saveSettings() {
    userMutated = true;
    const snapshot = { ...state };
    database.then(db => {
      if (!db) return;
      const tx = db.transaction("settings", "readwrite");
      tx.objectStore("settings").put(snapshot, "scene");
    });
  }

  function toast(text) {
    window.fluteInstrument?.showStatus(text);
  }

  // ==================== HUD Auto-Hide on Idle ====================
  function hasOpenPopover() {
    return Boolean(hud.querySelector(".popover-wrap > button[aria-expanded='true']"));
  }

  function isHudFocusedInput() {
    const el = document.activeElement;
    return el instanceof Element && hud.contains(el) && Boolean(el.closest("input, select, textarea"));
  }

  function scheduleHudIdle(delay = HUD_IDLE_MS) {
    clearTimeout(hudIdleTimer);
    if (!state.hudVisible) return;
    if (pointerOverHud || hasOpenPopover() || isHudFocusedInput()) {
      hud.classList.remove("is-idle");
      return;
    }
    hudIdleTimer = setTimeout(() => {
      if (!state.hudVisible || pointerOverHud || hasOpenPopover() || isHudFocusedInput()) return;
      hud.classList.add("is-idle");
    }, delay);
  }

  function wakeHud(delay = HUD_IDLE_MS) {
    if (!state.hudVisible) return;
    hud.classList.remove("is-idle");
    scheduleHudIdle(delay);
  }

  for (const bar of [hudTopWrap, hudIsland, hudRail].filter(Boolean)) {
    bar.addEventListener("pointerenter", () => {
      pointerOverHud = true;
      clearTimeout(hudIdleTimer);
      hud.classList.remove("is-idle");
    });
    bar.addEventListener("pointerleave", () => {
      pointerOverHud = false;
      scheduleHudIdle(2200);
    });
  }

  window.addEventListener("pointermove", event => {
    if (event.pointerType === "mouse" && state.hudVisible) {
      wakeHud();
    }
  }, { passive: true });

  window.addEventListener("pointerdown", () => {
    if (state.hudVisible) wakeHud();
  }, { passive: true });

  // ==================== Theme & Preferences ====================
  function resolvedTheme() {
    if (state.theme === "system") return systemDarkQuery.matches ? "dark" : "light";
    return state.theme;
  }

  function applyTheme() {
    const actual = resolvedTheme();
    hud.dataset.theme = actual;
    document.documentElement.dataset.theme = state.theme;
    themeToggleBtn.dataset.mode = state.theme;
    const labelMap = { system: "跟随系统", light: "浅色", dark: "深色" };
    themeToggleBtn.title = "控制栏主题：" + labelMap[state.theme];
  }

  function applyBlur() {
    const px = activeSource === "custom" ? state.blur : 0;
    const scale = px > 0 ? (1 + px * 0.0045).toFixed(4) : "1";
    wallpaper.style.setProperty("--bg-blur", px + "px");
    wallpaper.style.setProperty("--bg-blur-scale", scale);
    customBlurVal.textContent = state.blur + "px";
    customBlurPopVal.textContent = state.blur + "px";
    customBlurRange.value = String(state.blur);
    updateRangeProgress(customBlurRange);
  }

  function applyFit() {
    stage.dataset.fit = activeSource === "custom" ? state.fit : "cover";
    customFitVal.textContent = state.fit === "contain" ? "完整显示" : "铺满";
    for (const item of customFitMenu.querySelectorAll(".dd-item")) {
      const selected = item.dataset.fit === state.fit;
      item.classList.toggle("active", selected);
      item.setAttribute("aria-selected", String(selected));
    }
  }

  function applyHudVisibility() {
    hud.classList.toggle("is-hidden", !state.hudVisible);
    stage.classList.toggle("hud-hidden", !state.hudVisible);
    hudRestoreBtn.hidden = state.hudVisible;
    if (!state.hudVisible) {
      clearTimeout(hudIdleTimer);
      hud.classList.remove("is-idle");
      closeAllPopovers();
    } else {
      wakeHud();
    }
  }

  function applyKeysVisibility() {
    keysSection.hidden = !state.keysVisible;
    keysToggle.classList.toggle("active", state.keysVisible);
    keysToggle.setAttribute("aria-pressed", String(state.keysVisible));
    if (!state.keysVisible) window.fluteInstrument?.releaseInputs();
  }

  function updateRangeProgress(input) {
    const min = Number(input.min) || 0;
    const max = Number(input.max) || 100;
    const val = Number(input.value) || 0;
    const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
    input.style.setProperty("--progress", pct.toFixed(2) + "%");
  }

  function updateSourceButtons(selectedId) {
    for (const btn of sourceButtons) {
      const active = btn.dataset.source === selectedId;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-checked", String(active));
    }
  }

  // Strictly show only the controls that belong to the active background source.
  function syncControlsForActiveSource() {
    const isAzur = activeSource === "azur" && sources.has("azur");
    const isCustom = activeSource === "custom";

    if (islandAzurGroup) islandAzurGroup.hidden = !isAzur;
    if (azurTopControls) azurTopControls.hidden = !isAzur;
    if (azurResetBtn) azurResetBtn.hidden = !isAzur;
    if (customTopControls) customTopControls.hidden = !isCustom;

    if (isCustom) {
      const isPage = state.custom?.type === "page";
      customFitWrap.hidden = isPage;
      customBlurWrap.hidden = isPage;
      if (state.custom?.url) {
        customType.value = state.custom.type ?? "image";
        customUrlInput.value = state.custom.url;
      }
    }

    updateSourceButtons(pendingJob ? pendingJob.sourceId : (activeSource ?? state.source));
    applyFit();
    applyBlur();
  }

  // ==================== Popover Management ====================
  function closeAllPopovers(exceptWrap = null) {
    for (const wrap of hud.querySelectorAll(".popover-wrap")) {
      if (wrap === exceptWrap) continue;
      const trigger = wrap.querySelector(":scope > button");
      const panel = wrap.querySelector(":scope > .dd-menu, :scope > .hud-popover");
      if (trigger) trigger.setAttribute("aria-expanded", "false");
      if (panel) panel.hidden = true;
    }
    scheduleHudIdle();
  }

  hud.addEventListener("click", event => {
    const wrap = event.target.closest(".popover-wrap");
    if (!wrap || wrap.dataset.empty === "true") return;
    const trigger = event.target.closest(".popover-wrap > button");
    if (!trigger) return;
    const panel = wrap.querySelector(":scope > .dd-menu, :scope > .hud-popover");
    if (!panel) return;

    const willOpen = panel.hidden;
    closeAllPopovers(wrap);
    panel.hidden = !willOpen;
    trigger.setAttribute("aria-expanded", String(willOpen));
    if (willOpen) {
      clearTimeout(hudIdleTimer);
      hud.classList.remove("is-idle");
      if (wrap.dataset.popover === "custom-url") {
        setTimeout(() => customUrlInput.focus(), 20);
      }
    } else {
      scheduleHudIdle();
    }
  });

  document.addEventListener("pointerdown", event => {
    if (!event.target.closest(".popover-wrap")) closeAllPopovers();
  });

  window.addEventListener("hud:close-popovers", () => closeAllPopovers());

  // ==================== Brief Non-blocking Loading Toast ====================
  function showLoadingToast(title, sub, { error = false, retryFn = null, autoHideMs = 2800 } = {}) {
    clearTimeout(loadingToastTimer);
    loadingTitle.textContent = title;
    loadingSub.textContent = sub;
    loadingToast.classList.toggle("is-error", error);
    loadingRetry.hidden = !retryFn;
    loadingRetry.onclick = retryFn ? () => retryFn() : null;
    loadingToast.hidden = false;

    if (!error && autoHideMs > 0) {
      loadingToastTimer = setTimeout(() => {
        loadingToast.hidden = true;
      }, autoHideMs);
    }
  }

  function hideLoadingToast() {
    clearTimeout(loadingToastTimer);
    loadingToast.hidden = true;
    loadingToast.classList.remove("is-error");
    loadingRetry.hidden = true;
    loadingRetry.onclick = null;
  }

  function cancelPendingJob() {
    if (!pendingJob) return;
    pendingJob.controller.abort();
    pendingJob.layer?.remove();
    pendingJob = null;
    hideLoadingToast();
    updateSourceButtons(activeSource ?? state.source);
  }

  loadingCancel.addEventListener("click", () => {
    if (pendingJob) {
      cancelPendingJob();
      toast("已取消背景切换");
    } else {
      hideLoadingToast();
    }
  });

  // ==================== Keep-Alive Layer Swapping ====================
  function isCachedLayer(layer) {
    return layer && (layer === cachedAzur?.layer || layer === cachedPlanet?.layer);
  }

  function commitLayer(newLayer, sourceId, { objectUrl = null, azurSend = null } = {}) {
    const previousLayer = activeLayer;
    const previousSource = activeSource;
    const previousObjectUrl = activeObjectUrl;

    // Pause Azur BGM when leaving Azur so background music doesn't leak
    if (previousSource === "azur" && sourceId !== "azur" && cachedAzur?.view?.bgm?.playing) {
      cachedAzur.send?.("bgmToggle");
    }
    // Pause Planet video when leaving Planet
    if (previousSource === "planet" && sourceId !== "planet" && cachedPlanet?.video) {
      cachedPlanet.video.pause();
    }

    newLayer.classList.remove("is-pending", "is-parked");
    activeLayer = newLayer;
    activeObjectUrl = objectUrl;
    activeSource = sourceId;
    activeAzurSend = azurSend;
    if (sourceId !== "azur") activeAzurCamera = null;

    if (previousLayer && previousLayer !== newLayer) {
      if (isCachedLayer(previousLayer)) {
        // Park keep-alive layer in background for instant future switching
        previousLayer.classList.add("is-parked");
      } else {
        previousLayer.style.opacity = "0";
        setTimeout(() => {
          if (previousLayer !== activeLayer && !isCachedLayer(previousLayer)) {
            previousLayer.remove();
          }
          if (previousObjectUrl && previousObjectUrl !== activeObjectUrl) {
            URL.revokeObjectURL(previousObjectUrl);
          }
        }, 380);
      }
    } else if (previousObjectUrl && previousObjectUrl !== activeObjectUrl) {
      URL.revokeObjectURL(previousObjectUrl);
    }

    syncControlsForActiveSource();
  }

  function ensureFallbackLayer() {
    if (activeLayer) return;
    const layer = document.createElement("div");
    layer.className = "wallpaper-layer wallpaper-fallback";
    wallpaper.append(layer);
    activeLayer = layer;
  }

  function createMediaElement(type, url, poster = "") {
    const media = document.createElement(type === "video" ? "video" : "img");
    if (type === "video") {
      media.autoplay = true;
      media.loop = true;
      media.defaultMuted = true;
      media.muted = true;
      media.playsInline = true;
      if (poster) media.poster = poster;
    } else {
      media.alt = "";
      media.referrerPolicy = "no-referrer";
    }
    media.src = url;
    return media;
  }

  // ==================== Azur Controls Sync ====================
  function renderAzurSegmented(container, groupId, group) {
    const options = group?.options ?? [];
    container.hidden = !options.length;
    if (!options.length) return;

    const sig = JSON.stringify(options);
    if (container.dataset.sig !== sig) {
      container.dataset.sig = sig;
      const buttons = options.map(opt => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "seg-btn";
        btn.setAttribute("role", "radio");
        btn.dataset.azurGroup = groupId;
        btn.dataset.value = opt.value;
        btn.textContent = opt.label;
        return btn;
      });
      container.replaceChildren(...buttons);
    }

    for (const btn of container.children) {
      const selected = btn.dataset.value === group.value;
      btn.classList.toggle("active", selected);
      btn.setAttribute("aria-checked", String(selected));
    }
  }

  function renderAzurDropdown(groupId, group) {
    const wrap = hud.querySelector('[data-azur-dropdown="' + groupId + '"]');
    if (!wrap) return;
    const options = group?.options ?? [];
    wrap.hidden = !options.length;
    if (!options.length) return;

    const labelEl = wrap.querySelector('[data-azur-label="' + groupId + '"]');
    if (labelEl) {
      const current = options.find(o => o.value === group.value);
      labelEl.textContent = current?.label ?? group.label ?? options[0]?.label ?? "—";
    }

    if (groupId === "animation") {
      const loopList = wrap.querySelector('[data-azur-list="animation-loop"]');
      const actionList = wrap.querySelector('[data-azur-list="animation-action"]');
      const sig = JSON.stringify(options);
      if (wrap.dataset.sig !== sig) {
        wrap.dataset.sig = sig;
        const loops = [];
        const actions = [];
        for (const opt of options) {
          const item = document.createElement("button");
          item.type = "button";
          item.className = "dd-item";
          item.dataset.azurGroup = "animation";
          item.dataset.value = opt.value;
          item.setAttribute("role", opt.action ? "menuitem" : "option");
          item.innerHTML = "<span></span>";
          item.firstChild.textContent = opt.label;
          (opt.action ? actions : loops).push(item);
        }
        loopList.replaceChildren(...loops);
        actionList.replaceChildren(...actions);
      }
      for (const item of loopList.children) {
        const selected = item.dataset.value === group.value;
        item.classList.toggle("active", selected);
        item.setAttribute("aria-selected", String(selected));
      }
      return;
    }

    const list = wrap.querySelector('[data-azur-list="' + groupId + '"]');
    const sig = JSON.stringify(options);
    if (wrap.dataset.sig !== sig) {
      wrap.dataset.sig = sig;
      const items = options.map(opt => {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "dd-item";
        item.dataset.azurGroup = groupId;
        item.dataset.value = opt.value;
        item.setAttribute("role", "option");
        item.innerHTML = "<span></span>";
        item.firstChild.textContent = opt.label;
        return item;
      });
      list.replaceChildren(...items);
    }
    for (const item of list.children) {
      const selected = item.dataset.value === group.value;
      item.classList.toggle("active", selected);
      item.setAttribute("aria-selected", String(selected));
    }
  }

  function syncAzurView(view) {
    if (!view?.groups) return;

    const modeSeg = hud.querySelector('[data-azur-group="mode"]');
    const framingSeg = hud.querySelector('[data-azur-group="framing"]');
    if (modeSeg) renderAzurSegmented(modeSeg, "mode", view.groups.mode);
    if (framingSeg) renderAzurSegmented(framingSeg, "framing", view.groups.framing);

    for (const id of ["animation", "camera", "atmosphere", "lighting"]) {
      renderAzurDropdown(id, view.groups[id]);
    }

    activeAzurCamera = view.groups.camera?.value ?? null;

    if (view.bgm && azurPlayOrb && azurEqBars && azurBgmRange) {
      azurPlayOrb.setAttribute("aria-pressed", String(Boolean(view.bgm.playing)));
      azurEqBars.classList.toggle("playing", Boolean(view.bgm.playing));
      const vol = Math.round(Number(view.bgm.volume ?? 45));
      if (azurBgmVal) azurBgmVal.textContent = vol + "%";
      if (azurBgmPopVal) azurBgmPopVal.textContent = vol + "%";
      azurBgmRange.value = String(vol);
      updateRangeProgress(azurBgmRange);
    }

    if (azurSpeedWrap) azurSpeedWrap.hidden = !view.speed;
    if (view.speed && azurSpeedRange) {
      azurSpeedRange.min = view.speed.min;
      azurSpeedRange.max = view.speed.max;
      azurSpeedRange.step = view.speed.step;
      azurSpeedRange.value = view.speed.value;
      updateRangeProgress(azurSpeedRange);
      const formatted = Number(view.speed.value).toFixed(2) + "x";
      if (azurSpeedVal) azurSpeedVal.textContent = formatted;
      if (azurSpeedPopVal) azurSpeedPopVal.textContent = formatted;
    }

    if (azurResetBtn) azurResetBtn.hidden = activeSource !== "azur" || !view.reset;
  }

  // ==================== Source Loaders (With Keep-Alive Reuse) ====================
  function loadPlanetSource({ silentIfInitial = false } = {}) {
    const source = sources.get("planet");
    if (!source) return;

    cancelPendingJob();
    closeAllPopovers();

    // Instant switch if Planet video is already cached in memory
    if (cachedPlanet?.layer?.isConnected) {
      hideLoadingToast();
      state.source = "planet";
      commitLayer(cachedPlanet.layer, "planet");
      cachedPlanet.video?.play?.().catch(() => {});
      if (!silentIfInitial) saveSettings();
      return;
    }

    ensureFallbackLayer();

    const controller = new AbortController();
    const { signal } = controller;
    const layer = document.createElement("div");
    layer.className = "wallpaper-layer is-pending";
    wallpaper.append(layer);

    const job = { sourceId: "planet", controller, layer };
    pendingJob = job;
    updateSourceButtons("planet");

    const hasExistingDifferent = activeSource && activeSource !== "planet";
    showLoadingToast(
      hasExistingDifferent ? "正在后台加载星布谷地场景…" : "正在加载星布谷地场景…",
      hasExistingDifferent ? "加载完成后将自动切换" : "连接官网获取动态视频中"
    );

    const deadline = AbortSignal.any([signal, AbortSignal.timeout(25000)]);
    resolvePlanetVideo(source.url, deadline)
      .then(videoInfo => {
        if (signal.aborted) return;
        const video = createMediaElement("video", videoInfo.url, videoInfo.poster);
        let settled = false;

        const finish = () => {
          if (settled || signal.aborted) return;
          settled = true;
          if (pendingJob === job) pendingJob = null;
          hideLoadingToast();
          cachedPlanet = { layer, video };
          state.source = "planet";
          commitLayer(layer, "planet");
          if (hasExistingDifferent) toast("已切换至星布谷地场景");
          if (!silentIfInitial) saveSettings();
        };

        video.addEventListener("loadeddata", finish, { once: true });
        video.addEventListener("canplay", finish, { once: true });
        video.addEventListener("error", () => {
          if (settled || signal.aborted) return;
          settled = true;
          fail(new Error("Planet video failed to play"));
        }, { once: true });

        layer.append(video);
        setTimeout(finish, 3500);
      })
      .catch(fail);

    function fail(error) {
      if (signal.aborted) return;
      console.error("Planet background failed:", error);
      layer.remove();
      if (pendingJob === job) pendingJob = null;
      if (!activeSource) {
        activeSource = "planet";
        syncControlsForActiveSource();
      } else {
        updateSourceButtons(activeSource);
      }
      showLoadingToast("星布谷地背景加载失败", "请检查网络或稍后重试", {
        error: true,
        retryFn: () => loadPlanetSource(),
      });
    }
  }

  function loadAzurSource({ silentIfInitial = false } = {}) {
    const source = sources.get("azur");
    if (!source) return;

    cancelPendingJob();
    closeAllPopovers();

    // Instant switch if Azur is already loaded and parked in background!
    if (cachedAzur?.layer?.isConnected) {
      hideLoadingToast();
      state.source = "azur";
      commitLayer(cachedAzur.layer, "azur", { azurSend: cachedAzur.send });
      if (cachedAzur.view) syncAzurView(cachedAzur.view);
      if (!silentIfInitial) saveSettings();
      return;
    }

    ensureFallbackLayer();

    const controller = new AbortController();
    const { signal } = controller;
    const layer = document.createElement("div");
    layer.className = "wallpaper-layer is-pending";
    wallpaper.append(layer);

    const job = { sourceId: "azur", controller, layer };
    pendingJob = job;
    updateSourceButtons("azur");

    const hasExistingDifferent = activeSource && activeSource !== "azur";
    showLoadingToast(
      "正在后台加载 Azur 动态壁纸…",
      hasExistingDifferent ? "当前画面保持不变，加载完成后自动切换" : "首次加载资源较大，请稍候",
      { autoHideMs: 2800 }
    );

    let committed = false;
    const send = mountAzurBackground(
      source.url,
      layer,
      signal,
      view => {
        if (signal.aborted) return;
        if (!committed) {
          committed = true;
          if (pendingJob === job) pendingJob = null;
          hideLoadingToast();
          cachedAzur = { layer, send, view, controller };
          state.source = "azur";
          commitLayer(layer, "azur", { azurSend: send });
          if (hasExistingDifferent) toast("已切换至 Azur 动态壁纸");
          if (!silentIfInitial) saveSettings();
        } else if (cachedAzur && cachedAzur.layer === layer) {
          cachedAzur.view = view;
        }
        if (activeSource === "azur") syncAzurView(view);
      },
      error => {
        if (signal.aborted) return;
        console.error("Azur background failed:", error);
        layer.remove();
        if (pendingJob === job) pendingJob = null;
        if (!activeSource) {
          activeSource = "planet";
          syncControlsForActiveSource();
        } else {
          updateSourceButtons(activeSource);
        }
        showLoadingToast("Azur 动态壁纸加载失败", "网络较慢或站点不可达，当前背景已保留", {
          error: true,
          retryFn: () => loadAzurSource(),
        });
      }
    );
  }

  function renderCustomSource({ promptIfEmpty = false, persist = true } = {}) {
    cancelPendingJob();
    closeAllPopovers();

    const custom = state.custom;
    if (!custom) {
      activeSource = "custom";
      state.source = "custom";
      ensureFallbackLayer();
      if (activeLayer && isCachedLayer(activeLayer)) {
        const fallback = document.createElement("div");
        fallback.className = "wallpaper-layer wallpaper-fallback";
        wallpaper.append(fallback);
        commitLayer(fallback, "custom");
      } else {
        syncControlsForActiveSource();
      }
      if (persist) saveSettings();
      if (promptIfEmpty) {
        toast("请点击下方「背景图」选择本地文件，或直接拖入图片/视频");
      }
      return;
    }

    const layer = document.createElement("div");
    layer.className = "wallpaper-layer";
    let objUrl = null;
    const url = custom.file ? (objUrl = URL.createObjectURL(custom.file)) : custom.url;

    if (custom.type === "page") {
      const frame = document.createElement("iframe");
      frame.title = "自定义背景网站";
      frame.referrerPolicy = "no-referrer";
      frame.setAttribute("allow", "autoplay");
      frame.setAttribute(
        "sandbox",
        new URL(url).origin === location.origin ? "allow-scripts" : "allow-scripts allow-same-origin"
      );
      frame.inert = true;
      frame.tabIndex = -1;
      frame.src = url;
      layer.append(frame);
    } else {
      const media = createMediaElement(custom.type, url);
      media.addEventListener("error", () => {
        if (media.isConnected) toast("自定义背景加载失败，请更换文件或网址");
      });
      layer.append(media);
    }

    wallpaper.append(layer);
    state.source = "custom";
    commitLayer(layer, "custom", { objectUrl: objUrl });
    if (persist) saveSettings();
  }

  function switchSource(targetId) {
    if (targetId === activeSource && !pendingJob) return;
    if (pendingJob?.sourceId === targetId) return;

    if (targetId === "planet") {
      loadPlanetSource();
    } else if (targetId === "azur") {
      loadAzurSource();
    } else if (targetId === "custom") {
      renderCustomSource({ promptIfEmpty: true, persist: true });
    }
  }

  async function chooseLocalFile(file) {
    const rev = ++fileRevision;
    const type = file.type.startsWith("video/") ? "video" : "image";
    const preview = URL.createObjectURL(file);

    try {
      if (type === "image") {
        const img = new Image();
        img.src = preview;
        await img.decode();
      } else {
        await new Promise((resolve, reject) => {
          const video = document.createElement("video");
          video.preload = "metadata";
          video.onloadedmetadata = resolve;
          video.onerror = reject;
          video.src = preview;
        });
      }
      if (rev === fileRevision) {
        state.custom = { type, file };
        renderCustomSource({ persist: true });
        toast("已应用本地" + (type === "video" ? "视频" : "图片") + "背景");
      }
    } catch {
      if (rev === fileRevision) toast("无法打开这个文件，请选择图片或视频。");
    } finally {
      URL.revokeObjectURL(preview);
    }
  }

  // ==================== Event Bindings ====================
  for (const btn of sourceButtons) {
    btn.addEventListener("click", () => switchSource(btn.dataset.source));
  }

  keysToggle.addEventListener("click", () => {
    state.keysVisible = !state.keysVisible;
    applyKeysVisibility();
    saveSettings();
  });

  // Azur BGM play/pause & volume (guarded while Azur UI is commented out)
  if (azurPlayOrb) {
    azurPlayOrb.addEventListener("click", () => activeAzurSend?.("bgmToggle"));
  }
  if (azurBgmRange) {
    azurBgmRange.addEventListener("input", () => {
      const v = Number(azurBgmRange.value);
      if (azurBgmVal) azurBgmVal.textContent = v + "%";
      if (azurBgmPopVal) azurBgmPopVal.textContent = v + "%";
      updateRangeProgress(azurBgmRange);
      activeAzurSend?.("bgmVolume", v);
    });
  }
  if (azurBgmBtn && azurBgmRange) {
    azurBgmBtn.addEventListener("wheel", event => {
      event.preventDefault();
      const delta = event.deltaY < 0 ? 5 : -5;
      const next = Math.min(100, Math.max(0, Number(azurBgmRange.value) + delta));
      azurBgmRange.value = String(next);
      azurBgmRange.dispatchEvent(new Event("input"));
    }, { passive: false });
  }

  // Azur segmented buttons & dropdown items
  hud.addEventListener("click", event => {
    const segBtn = event.target.closest("button.seg-btn[data-azur-group]");
    if (segBtn) {
      activeAzurSend?.(segBtn.dataset.azurGroup, segBtn.dataset.value);
      return;
    }
    const ddItem = event.target.closest("button.dd-item[data-azur-group]");
    if (ddItem) {
      activeAzurSend?.(ddItem.dataset.azurGroup, ddItem.dataset.value);
      closeAllPopovers();
    }
  });

  // Azur speed slider + wheel
  if (azurSpeedRange) {
    azurSpeedRange.addEventListener("input", () => {
      const val = Number(azurSpeedRange.value);
      const label = val.toFixed(2) + "x";
      if (azurSpeedVal) azurSpeedVal.textContent = label;
      if (azurSpeedPopVal) azurSpeedPopVal.textContent = label;
      updateRangeProgress(azurSpeedRange);
      activeAzurSend?.("speed", val);
    });
  }
  if (azurSpeedBtn && azurSpeedRange) {
    azurSpeedBtn.addEventListener("wheel", event => {
      event.preventDefault();
      const step = Number(azurSpeedRange.step) || 0.05;
      const min = Number(azurSpeedRange.min) || 0.5;
      const max = Number(azurSpeedRange.max) || 1.5;
      const delta = event.deltaY < 0 ? step : -step;
      const next = Math.min(max, Math.max(min, Number(azurSpeedRange.value) + delta));
      azurSpeedRange.value = next.toFixed(2);
      azurSpeedRange.dispatchEvent(new Event("input"));
    }, { passive: false });
  }

  if (azurResetBtn) {
    azurResetBtn.addEventListener("click", () => activeAzurSend?.("reset"));
  }

  // Azur parallax mouse forwarding
  stage.addEventListener("pointermove", event => {
    if (activeSource !== "azur" || activeAzurCamera !== "parallax") return;
    if (event.pointerType !== "mouse" || hud.contains(event.target)) return;
    activeAzurSend?.("pointer", [event.clientX, event.clientY]);
  }, { passive: true });

  // Custom local file picker
  pickMediaBtn.addEventListener("click", () => picker.click());
  picker.addEventListener("change", () => {
    const file = picker.files[0];
    if (file) chooseLocalFile(file);
    picker.value = "";
  });

  // Custom URL form
  customUrlForm.addEventListener("submit", event => {
    event.preventDefault();
    const parsed = publicUrl(customUrlInput.value.trim());
    if (!parsed) {
      toast("请输入有效的 HTTP 或 HTTPS 网址");
      return;
    }
    fileRevision++;
    state.custom = { type: customType.value, url: parsed.href };
    closeAllPopovers();
    renderCustomSource({ persist: true });
    toast("已应用网址背景");
  });

  // Custom fit dropdown
  customFitMenu.addEventListener("click", event => {
    const item = event.target.closest(".dd-item[data-fit]");
    if (!item) return;
    state.fit = item.dataset.fit;
    applyFit();
    saveSettings();
    closeAllPopovers();
  });

  // Custom blur slider + wheel
  customBlurRange.addEventListener("input", () => {
    state.blur = Number(customBlurRange.value);
    applyBlur();
    saveSettings();
  });
  customBlurBtn.addEventListener("wheel", event => {
    event.preventDefault();
    const delta = event.deltaY < 0 ? 2 : -2;
    state.blur = Math.min(24, Math.max(0, state.blur + delta));
    applyBlur();
    saveSettings();
  }, { passive: false });

  // Theme cycle: system -> light -> dark -> system
  themeToggleBtn.addEventListener("click", () => {
    const idx = validThemes.indexOf(state.theme);
    state.theme = validThemes[(idx + 1) % validThemes.length];
    applyTheme();
    saveSettings();
  });
  systemDarkQuery.addEventListener("change", () => {
    if (state.theme === "system") applyTheme();
  });

  // Fullscreen toggle
  function syncFullscreenState() {
    fullscreenBtn.classList.toggle("is-fullscreen", Boolean(document.fullscreenElement));
  }
  fullscreenBtn.addEventListener("click", () => {
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    } else {
      document.documentElement.requestFullscreen?.().catch(() => {});
    }
  });
  document.addEventListener("fullscreenchange", syncFullscreenState);

  // HUD hide / restore
  hudHideBtn.addEventListener("click", () => {
    state.hudVisible = false;
    applyHudVisibility();
    saveSettings();
  });
  hudRestoreBtn.addEventListener("click", () => {
    state.hudVisible = true;
    applyHudVisibility();
    saveSettings();
  });
  byId("change-background").addEventListener("click", () => {
    state.hudVisible = !state.hudVisible;
    applyHudVisibility();
    saveSettings();
  });

  // Safe keyboard shortcuts (never conflicting with flute keys A,S,D,F,J,K,L,R)
  function isTypingTarget(event) {
    return event.target instanceof Element && event.target.closest("input, select, textarea, [contenteditable=true]");
  }
  document.addEventListener("keydown", event => {
    if (event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.code === "Escape") {
      closeAllPopovers();
      return;
    }
    if (isTypingTarget(event)) return;
    if (event.code === "KeyH") {
      event.preventDefault();
      state.hudVisible = !state.hudVisible;
      applyHudVisibility();
      saveSettings();
    } else if (event.code === "KeyB") {
      event.preventDefault();
      picker.click();
    }
  });

  // Double-click blank stage or drag-and-drop to pick local media
  stage.addEventListener("dblclick", event => {
    if (event.target === stage) picker.click();
  });
  window.addEventListener("dragover", event => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  });
  window.addEventListener("drop", event => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    const file = event.dataTransfer.files[0];
    if (!file) return;
    // Let auto-player.js handle .json / .mid / .midi score files
    if (/\.(json|mid|midi)$/i.test(file.name)) return;
    chooseLocalFile(file);
  });

  // ==================== Boot ====================
  applyTheme();
  applyKeysVisibility();
  applyHudVisibility();
  applyBlur();
  applyFit();
  syncFullscreenState();

  Promise.all([
    window.fluteConfigReady ?? Promise.resolve(window.fluteConfig),
    readSetting("scene"),
  ]).then(([config, saved]) => {
    refreshSourcesFromCatalog();
    if (userMutated) return;

    // Apply config.json / config.example.json defaults first
    if (config) {
      if (sources.has(config.defaultSource)) state.source = config.defaultSource;
      if (validThemes.includes(config.defaultTheme)) state.theme = config.defaultTheme;
      if (typeof config.showKeys === "boolean") state.keysVisible = config.showKeys;
    }

    // Then apply persisted user settings from IndexedDB
    if (saved) {
      if (sources.has(saved.source) || saved.source === "custom") {
        state.source = saved.source;
      } else {
        state.source = defaultSource;
      }
      if (validThemes.includes(saved.theme)) state.theme = saved.theme;
      if (typeof saved.keysVisible === "boolean") state.keysVisible = saved.keysVisible;
      if (typeof saved.hudVisible === "boolean") state.hudVisible = saved.hudVisible;
      if (saved.fit === "contain") state.fit = "contain";
      if (typeof saved.blur === "number" && Number.isFinite(saved.blur)) {
        state.blur = Math.min(24, Math.max(0, Math.round(saved.blur)));
      }
      if (
        validTypes.includes(saved.custom?.type) &&
        (publicUrl(saved.custom.url) || (saved.custom.type !== "page" && saved.custom.file instanceof Blob))
      ) {
        state.custom = saved.custom;
      }
    }

    applyTheme();
    applyKeysVisibility();
    applyHudVisibility();
    applyBlur();
    applyFit();

    if (state.source === "azur" && sources.has("azur")) {
      loadAzurSource({ silentIfInitial: true });
    } else if (state.source === "custom" && state.custom) {
      renderCustomSource({ persist: false });
    } else {
      loadPlanetSource({ silentIfInitial: true });
    }
  });
})();
