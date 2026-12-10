"use strict";

(() => {
  const byId = id => document.getElementById(id);

  // Auto-play HUD controls
  const playBtn = byId("auto-play-btn");
  const stopBtn = byId("auto-stop-btn");
  const eqBars = byId("auto-eq-bars");
  const songWrap = byId("auto-song-wrap");
  const songBtn = byId("auto-song-btn");
  const songChevron = byId("auto-song-chevron");
  const songLabel = byId("auto-song-label");
  const songList = byId("auto-song-list");
  const progressBar = byId("auto-progress");
  const timeDisplay = byId("auto-time");
  const speedBtn = byId("auto-speed-btn");
  const speedVal = byId("auto-speed-val");
  const speedRange = byId("auto-speed-range");
  const speedPopVal = byId("auto-speed-pop-val");
  const autoModeBtn = byId("auto-play-mode-btn");
  const importBtn = byId("auto-import-btn");
  const scorePicker = byId("score-picker");
  const lyricBanner = byId("lyric-banner");

  // Skin selector controls
  const skinLabel = byId("effect-skin-label");
  const skinMenu = byId("effect-skin-menu");

  // MIDI algorithm selector controls
  const midiAlgoLabel = byId("midi-algo-label");
  const midiAlgoMenu = byId("midi-algo-menu");
  const MIDI_ALGO_STORAGE_KEY = "petit-planet-midi-algorithm";
  const AUTO_PLAY_MODE_STORAGE_KEY = "petit-planet-auto-play-enabled";

  const AUTO_OWNER = Symbol("auto-player");

  let songsCatalog = [];
  let staticCatalogMode = false;
  const preloadedTimelines = new Map(); // songId -> Promise<Timeline>
  let timeline = null;
  let currentSongId = null;
  let currentLocalMidi = null; // { bytes: Uint8Array, fileName: string }
  let autoPlayEnabled = (() => {
    try {
      const saved = localStorage.getItem(AUTO_PLAY_MODE_STORAGE_KEY);
      return saved === null ? true : saved !== "false";
    } catch {
      return true;
    }
  })();
  let midiAlgorithm = (() => {
    try {
      const saved = localStorage.getItem(MIDI_ALGO_STORAGE_KEY);
      return window.ScoreParser?.normalizeMidiAlgorithm?.(saved, "adaptive") || "adaptive";
    } catch {
      return "adaptive";
    }
  })();

  // Playback scheduler state
  let playing = false;
  let speed = 1.0;
  let positionMs = 0;
  let anchorPerfMs = 0;
  let anchorPosMs = 0;
  let nextEventIndex = 0;
  let rafId = 0;
  const activeReleases = new Map(); // key -> { releaseAtMs, token }
  let releaseTokenSeq = 0;

  function toast(text) {
    window.fluteInstrument?.showStatus(text);
  }

  function formatTime(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${min}:${String(sec).padStart(2, "0")}`;
  }

  function updateRangeProgress(input) {
    const min = Number(input.min) || 0;
    const max = Number(input.max) || 100;
    const val = Number(input.value) || 0;
    const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
    input.style.setProperty("--progress", pct.toFixed(2) + "%");
  }

  function showLyric(text) {
    if (!lyricBanner) return;
    if (text) {
      lyricBanner.textContent = text;
      lyricBanner.hidden = false;
    } else {
      lyricBanner.textContent = "";
      lyricBanner.hidden = true;
    }
  }

  function syncAutoModeUi() {
    if (!autoModeBtn) return;
    autoModeBtn.classList.toggle("active", autoPlayEnabled);
    autoModeBtn.setAttribute("aria-pressed", String(autoPlayEnabled));
    autoModeBtn.title = autoPlayEnabled
      ? "自动演奏：开启（点击关闭，可跟随下落谱面手动演奏）"
      : "自动演奏：关闭（当前为手动跟弹模式，点击开启自动演奏）";
  }

  function setAutoPlayEnabled(enabled, { silent = false, persist = true } = {}) {
    const next = Boolean(enabled);
    const changed = next !== autoPlayEnabled;
    autoPlayEnabled = next;
    if (persist) {
      try {
        localStorage.setItem(AUTO_PLAY_MODE_STORAGE_KEY, String(autoPlayEnabled));
      } catch {}
    }
    if (!autoPlayEnabled) {
      releaseAllHeld();
    } else if (playing && timeline) {
      nextEventIndex = findFirstEventIndex(positionMs);
    }
    syncAutoModeUi();
    syncUiState();
    if (changed && !silent) {
      toast(autoPlayEnabled ? "已开启自动演奏" : "已关闭自动演奏，可跟随落键手动演奏");
    }
  }

  function syncUiState() {
    playBtn.setAttribute("aria-pressed", String(playing));
    playBtn.title = playing
      ? "暂停演奏"
      : (autoPlayEnabled ? "开始自动演奏" : "开始跟弹（手动演奏）");
    eqBars.classList.toggle("playing", playing);

    const total = timeline?.totalDurationMs || 0;
    const clamped = Math.min(total, Math.max(0, positionMs));
    timeDisplay.textContent = `${formatTime(clamped)} / ${formatTime(total)}`;
    progressBar.max = String(Math.max(1, total));
    progressBar.value = String(Math.round(clamped));
    progressBar.disabled = !timeline;
    updateRangeProgress(progressBar);
  }

  function releaseAllHeld() {
    activeReleases.clear();
    window.fluteInstrument?.releaseAllExternal(AUTO_OWNER);
  }

  function findFirstEventIndex(ms) {
    if (!timeline?.events?.length) return 0;
    const events = timeline.events;
    let lo = 0;
    let hi = events.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (events[mid].timeMs < ms) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function tick() {
    if (!playing || !timeline) return;

    const nowPerf = performance.now();
    positionMs = anchorPosMs + (nowPerf - anchorPerfMs) * speed;

    // 1. Release any expired held notes
    for (const [key, entry] of activeReleases.entries()) {
      if (positionMs >= entry.releaseAtMs) {
        activeReleases.delete(key);
        window.fluteInstrument?.releaseExternal(key, AUTO_OWNER, true);
      }
    }

    // 2. Trigger all due notes (only auto-press keys when autoPlayEnabled is on)
    const events = timeline.events;
    while (nextEventIndex < events.length && events[nextEventIndex].timeMs <= positionMs) {
      const ev = events[nextEventIndex++];
      if (autoPlayEnabled) {
        // If same key is still held, release cleanly first so re-press fires attack
        if (activeReleases.has(ev.key)) {
          window.fluteInstrument?.releaseExternal(ev.key, AUTO_OWNER, false);
          activeReleases.delete(ev.key);
        }
        const isHold = ev.kind === "hold" || ev.durationMs >= 260;
        window.fluteInstrument?.pressExternal(ev.key, AUTO_OWNER, isHold);
        const holdMs = isHold
          ? Math.max(260, ev.durationMs)
          : Math.max(55, Math.min(ev.durationMs, 180));
        activeReleases.set(ev.key, {
          releaseAtMs: ev.timeMs + holdMs,
          token: ++releaseTokenSeq,
        });
      }
      if (ev.lyric) showLyric(ev.lyric);
    }

    syncUiState();

    if (positionMs >= timeline.totalDurationMs && activeReleases.size === 0) {
      stopPlayback(false);
      toast(`演奏完成：${timeline.metadata.title}`);
      return;
    }

    rafId = requestAnimationFrame(tick);
  }

  async function startPlayback() {
    if (!timeline) {
      if (songsCatalog.length) {
        await loadBuiltInSong(songsCatalog[0].id);
      } else {
        toast("请先导入 .json 或 .mid 曲谱文件");
        scorePicker.click();
        return;
      }
    }
    if (!timeline) return;

    try {
      await window.fluteInstrument?.enable();
    } catch (error) {
      console.error("Audio enable failed:", error);
      toast("音频初始化失败，请重试");
      return;
    }

    if (positionMs >= timeline.totalDurationMs) {
      positionMs = 0;
    }
    nextEventIndex = findFirstEventIndex(positionMs);
    anchorPosMs = positionMs;
    anchorPerfMs = performance.now();
    playing = true;
    syncUiState();
    window.dispatchEvent(new CustomEvent("flute:playback-state", { detail: { playing: true, positionMs } }));
    rafId = requestAnimationFrame(tick);
  }

  function pausePlayback() {
    if (!playing) return;
    playing = false;
    cancelAnimationFrame(rafId);
    releaseAllHeld();
    syncUiState();
    window.dispatchEvent(new CustomEvent("flute:playback-state", { detail: { playing: false, positionMs } }));
  }

  function stopPlayback(clearAudio = true) {
    playing = false;
    cancelAnimationFrame(rafId);
    releaseAllHeld();
    if (clearAudio) window.fluteInstrument?.stopAudio?.();
    positionMs = 0;
    nextEventIndex = 0;
    showLyric("");
    syncUiState();
    window.dispatchEvent(new CustomEvent("flute:playback-state", { detail: { playing: false, positionMs: 0 } }));
  }

  function seekTo(ms) {
    if (!timeline) return;
    const clamped = Math.min(timeline.totalDurationMs, Math.max(0, ms));
    releaseAllHeld();
    positionMs = clamped;
    nextEventIndex = findFirstEventIndex(clamped);
    anchorPosMs = clamped;
    anchorPerfMs = performance.now();
    syncUiState();
    window.dispatchEvent(new CustomEvent("flute:playback-state", { detail: { playing, positionMs: clamped } }));
  }

  function setSpeed(nextSpeed) {
    const clamped = Math.min(2.0, Math.max(0.25, Number(nextSpeed) || 1.0));
    if (playing) {
      const nowPerf = performance.now();
      positionMs = anchorPosMs + (nowPerf - anchorPerfMs) * speed;
      anchorPosMs = positionMs;
      anchorPerfMs = nowPerf;
    }
    speed = Math.round(clamped * 100) / 100;
    const label = speed.toFixed(2) + "x";
    speedVal.textContent = label;
    speedPopVal.textContent = label;
    speedRange.value = String(speed);
    updateRangeProgress(speedRange);
  }

  function setTimeline(nextTimeline, songId = null) {
    stopPlayback(true);
    timeline = nextTimeline;
    currentSongId = songId;
    const title = nextTimeline.metadata.title || "未命名曲谱";
    songLabel.textContent = title;
    renderSongMenu();
    syncUiState();
  }

  // ==================== Built-in Song Catalog & Local File Import ====================
  function renderSongMenu() {
    if (!songList) return;
    const hasSongs = songsCatalog.length > 0;

    if (songWrap) songWrap.dataset.empty = String(!hasSongs);
    if (songChevron) songChevron.hidden = !hasSongs;
    if (songBtn) {
      if (hasSongs) {
        songBtn.setAttribute("aria-haspopup", "listbox");
        songBtn.title = "选择曲谱或导入 JSON / MIDI";
      } else {
        songBtn.removeAttribute("aria-haspopup");
        songBtn.setAttribute("aria-expanded", "false");
        songBtn.title = "点击导入本地 JSON / MIDI 曲谱";
      }
    }

    if (!timeline) {
      songLabel.textContent = hasSongs ? "选择曲谱" : "导入曲谱";
    }

    if (!hasSongs) {
      songList.hidden = true;
      songList.replaceChildren();
      return;
    }

    const frag = document.createDocumentFragment();

    const importItem = document.createElement("button");
    importItem.type = "button";
    importItem.className = "dd-item dd-item-accent";
    importItem.dataset.action = "import-score";
    importItem.innerHTML = "<span>+ 导入本地 JSON / MIDI…</span>";
    frag.append(importItem);

    const divider = document.createElement("div");
    divider.className = "dd-menu-sep";
    frag.append(divider);

    for (const song of songsCatalog) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "dd-item";
      btn.setAttribute("role", "option");
      btn.dataset.songId = song.id;
      const selected = song.id === currentSongId;
      btn.classList.toggle("active", selected);
      btn.setAttribute("aria-selected", String(selected));

      const nameSpan = document.createElement("span");
      nameSpan.textContent = song.title;
      const metaSpan = document.createElement("small");
      metaSpan.className = "dd-meta";
      const fmt = (song.format || "").toUpperCase();
      metaSpan.textContent = fmt ? `${fmt} · ${formatTime(song.totalDurationMs)}` : formatTime(song.totalDurationMs);
      btn.append(nameSpan, metaSpan);
      frag.append(btn);
    }

    songList.replaceChildren(frag);
  }

  function formatMidiSummary(parsed) {
    const stats = parsed?.metadata?.midiStats;
    if (!stats) {
      return `${parsed.metadata.title}（${parsed.noteCount} 音符）`;
    }
    const parts = [
      `${stats.algorithmName}`,
      `${parsed.noteCount} 音符`,
      `${parsed.metadata.key} 调`,
    ];
    if (stats.melodyTrackName) {
      parts.push(`主轨 ${stats.melodyTrackName}`);
    }
    if (typeof stats.blackKeySnapRatio === "number") {
      parts.push(`黑键吸附 ${stats.blackKeySnapRatio}%`);
    }
    return `${parsed.metadata.title}（${parts.join(" · ")}）`;
  }

  async function fetchBuiltInTimeline(id) {
    let parsed = null;
    if (!staticCatalogMode) {
      try {
        const url = `/api/songs/${encodeURIComponent(id)}?algorithm=${encodeURIComponent(midiAlgorithm)}`;
        const res = await fetch(url, { cache: "no-cache" });
        if (res.ok) {
          parsed = await res.json();
        }
      } catch {}
    }
    if (!parsed) {
      parsed = await fetchStaticSong(id);
      staticCatalogMode = true;
    }
    return parsed;
  }

  function preloadCatalogJsonSongs() {
    if (location.protocol === "file:") return;
    for (const song of songsCatalog) {
      if ((song.format || "").toLowerCase() !== "json") continue;
      if (preloadedTimelines.has(song.id)) continue;
      const pending = fetchBuiltInTimeline(song.id);
      pending.catch(() => {
        if (preloadedTimelines.get(song.id) === pending) {
          preloadedTimelines.delete(song.id);
        }
      });
      preloadedTimelines.set(song.id, pending);
    }
  }

  async function fetchCatalog() {
    if (location.protocol === "file:") {
      renderSongMenu();
      return;
    }
    try {
      const res = await fetch(`/api/songs?algorithm=${encodeURIComponent(midiAlgorithm)}`, { cache: "no-cache" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      if (!Array.isArray(data?.songs)) throw new Error("Invalid API response");
      staticCatalogMode = false;
      songsCatalog = data.songs;
      renderSongMenu();
      preloadCatalogJsonSongs();
      return;
    } catch {}

    try {
      const res = await fetch("./data/songs/index.json", { cache: "no-cache" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      staticCatalogMode = true;
      songsCatalog = Array.isArray(data?.songs) ? data.songs : [];
      renderSongMenu();
      preloadCatalogJsonSongs();
    } catch {
      renderSongMenu();
    }
  }

  async function fetchStaticSong(id) {
    const entry = songsCatalog.find(song => song.id === id);
    const fileName = entry?.fileName || `${id}.json`;
    const res = await fetch(`./data/songs/${encodeURIComponent(fileName)}`, { cache: "no-cache" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const lower = fileName.toLowerCase();
    if (lower.endsWith(".json")) {
      return window.ScoreParser.parseJsonScore(await res.text(), fileName);
    }
    if (lower.endsWith(".mid") || lower.endsWith(".midi")) {
      const bytes = new Uint8Array(await res.arrayBuffer());
      return window.ScoreParser.parseMidiBytes(bytes, fileName, { algorithm: midiAlgorithm });
    }
    throw new Error("不支持的曲谱格式");
  }

  async function loadBuiltInSong(id, { preservePositionMs = null, resumePlayback = false } = {}) {
    try {
      const entry = songsCatalog.find(song => song.id === id);
      const isJson = !entry || (entry.format || "").toLowerCase() === "json";
      let parsed;
      if (isJson && preloadedTimelines.has(id)) {
        parsed = await preloadedTimelines.get(id);
      } else {
        const pending = fetchBuiltInTimeline(id);
        if (isJson) {
          pending.catch(() => {
            if (preloadedTimelines.get(id) === pending) preloadedTimelines.delete(id);
          });
          preloadedTimelines.set(id, pending);
        }
        parsed = await pending;
      }
      currentLocalMidi = null;
      setTimeline(parsed, id);
      if (typeof preservePositionMs === "number" && preservePositionMs > 0) {
        seekTo(Math.min(parsed.totalDurationMs, preservePositionMs));
      }
      if (resumePlayback) {
        await startPlayback();
      }
      toast(`已载入：${formatMidiSummary(parsed)}`);
    } catch (error) {
      console.error(error);
      toast("曲谱加载失败，请稍后重试或手动导入本地曲谱");
    }
  }

  async function importScoreFile(file) {
    if (!file) return;
    const name = file.name || "";
    const lower = name.toLowerCase();
    try {
      let parsed;
      if (lower.endsWith(".json")) {
        const text = await file.text();
        parsed = window.ScoreParser.parseJsonScore(text, name);
        currentLocalMidi = null;
      } else if (lower.endsWith(".mid") || lower.endsWith(".midi")) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        parsed = window.ScoreParser.parseMidiBytes(bytes, name, { algorithm: midiAlgorithm });
        currentLocalMidi = { bytes, fileName: name };
      } else {
        toast("仅支持 .json / .mid / .midi 曲谱文件");
        return;
      }
      setTimeline(parsed, null);
      toast(`已导入：${formatMidiSummary(parsed)}`);
    } catch (error) {
      console.error("Score parse failed:", error);
      toast(error?.message || "曲谱解析失败");
    }
  }

  // ==================== MIDI Algorithm Switcher ====================
  function renderMidiAlgoMenu() {
    const list = window.ScoreParser?.MIDI_ALGORITHMS || [];
    const active = list.find(item => item.id === midiAlgorithm) || list[0];
    if (midiAlgoLabel && active) {
      midiAlgoLabel.textContent = active.name;
    }
    if (!midiAlgoMenu || !list.length) return;

    const items = list.map(algo => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "dd-item";
      btn.dataset.midiAlgo = algo.id;
      btn.setAttribute("role", "option");
      const selected = algo.id === midiAlgorithm;
      btn.classList.toggle("active", selected);
      btn.setAttribute("aria-selected", String(selected));

      const titleSpan = document.createElement("span");
      titleSpan.textContent = algo.label;
      const metaSpan = document.createElement("small");
      metaSpan.className = "dd-meta";
      metaSpan.textContent = algo.description;
      btn.append(titleSpan, metaSpan);
      return btn;
    });
    midiAlgoMenu.replaceChildren(...items);
  }

  async function setMidiAlgorithm(nextAlgo, { silent = false, persist = true } = {}) {
    const normalized = window.ScoreParser?.normalizeMidiAlgorithm?.(nextAlgo, "adaptive") || "adaptive";
    const changed = normalized !== midiAlgorithm;
    midiAlgorithm = normalized;
    if (persist) {
      try {
        localStorage.setItem(MIDI_ALGO_STORAGE_KEY, midiAlgorithm);
      } catch {}
    }
    renderMidiAlgoMenu();
    if (!changed) return;

    fetchCatalog();

    // Re-parse active MIDI song immediately while preserving playback progress
    const isActiveMidi = timeline?.metadata?.sourceFormat === "midi";
    if (isActiveMidi) {
      const wasPlaying = playing;
      const savedPos = positionMs;
      if (currentSongId) {
        await loadBuiltInSong(currentSongId, { preservePositionMs: savedPos, resumePlayback: wasPlaying });
        return;
      }
      if (currentLocalMidi) {
        try {
          const parsed = window.ScoreParser.parseMidiBytes(
            currentLocalMidi.bytes,
            currentLocalMidi.fileName,
            { algorithm: midiAlgorithm }
          );
          setTimeline(parsed, null);
          if (savedPos > 0) seekTo(Math.min(parsed.totalDurationMs, savedPos));
          if (wasPlaying) await startPlayback();
          if (!silent) toast(`已切换算法：${formatMidiSummary(parsed)}`);
          return;
        } catch (error) {
          console.error("Re-parse MIDI failed:", error);
          toast(error?.message || "切换算法后重新解析失败");
          return;
        }
      }
    }

    if (!silent) {
      const info = (window.ScoreParser?.MIDI_ALGORITHMS || []).find(a => a.id === midiAlgorithm);
      toast(`MIDI 算法已切换为：${info?.label || midiAlgorithm}`);
    }
  }

  // ==================== Skin Selector Sync ====================
  function renderSkinMenu() {
    if (!skinMenu || !window.fluteEffects) return;
    const active = window.fluteEffects.getActiveSkin();
    const list = window.fluteEffects.listSkins();
    skinLabel.textContent = active?.name || "默认";

    const items = list.map(skin => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "dd-item";
      btn.dataset.skinId = skin.id;
      btn.setAttribute("role", "option");
      const selected = skin.id === active?.id;
      btn.classList.toggle("active", selected);
      btn.setAttribute("aria-selected", String(selected));
      btn.innerHTML = "<span></span>";
      btn.firstChild.textContent = skin.name;
      return btn;
    });
    skinMenu.replaceChildren(...items);
  }

  // ==================== Event Bindings ====================
  playBtn.addEventListener("click", () => {
    if (playing) pausePlayback();
    else startPlayback();
  });

  stopBtn.addEventListener("click", () => stopPlayback(true));

  progressBar.addEventListener("input", () => {
    seekTo(Number(progressBar.value));
  });

  if (songBtn) {
    songBtn.addEventListener("click", () => {
      // When no built-in songs exist, do not open an empty menu — jump straight to file import
      if (songsCatalog.length === 0) {
        scorePicker.click();
      }
    });
  }

  songList.addEventListener("click", event => {
    const item = event.target.closest("button.dd-item");
    if (!item) return;
    if (item.dataset.action === "import-score") {
      scorePicker.click();
    } else if (item.dataset.songId) {
      loadBuiltInSong(item.dataset.songId);
    }
    window.dispatchEvent(new CustomEvent("hud:close-popovers"));
  });

  if (autoModeBtn) {
    autoModeBtn.addEventListener("click", () => {
      setAutoPlayEnabled(!autoPlayEnabled);
    });
  }

  importBtn.addEventListener("click", () => scorePicker.click());
  scorePicker.addEventListener("change", () => {
    const file = scorePicker.files[0];
    if (file) importScoreFile(file);
    scorePicker.value = "";
  });

  speedRange.addEventListener("input", () => setSpeed(Number(speedRange.value)));
  speedBtn.addEventListener("wheel", event => {
    event.preventDefault();
    const delta = event.deltaY < 0 ? 0.05 : -0.05;
    setSpeed(speed + delta);
  }, { passive: false });

  skinMenu.addEventListener("click", event => {
    const item = event.target.closest("button.dd-item[data-skin-id]");
    if (!item) return;
    window.fluteEffects?.setSkin(item.dataset.skinId);
    renderSkinMenu();
    window.dispatchEvent(new CustomEvent("hud:close-popovers"));
  });

  if (midiAlgoMenu) {
    midiAlgoMenu.addEventListener("click", event => {
      const item = event.target.closest("button.dd-item[data-midi-algo]");
      if (!item) return;
      setMidiAlgorithm(item.dataset.midiAlgo);
      window.dispatchEvent(new CustomEvent("hud:close-popovers"));
    });
  }

  window.addEventListener("flute:skins-changed", renderSkinMenu);
  window.addEventListener("flute:skin-selected", renderSkinMenu);

  // Drag & drop .json / .mid / .midi anywhere on stage
  window.addEventListener("drop", event => {
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    const lower = file.name.toLowerCase();
    if (lower.endsWith(".json") || lower.endsWith(".mid") || lower.endsWith(".midi")) {
      event.preventDefault();
      event.stopImmediatePropagation();
      importScoreFile(file);
    }
  }, true);

  // Stop auto-play cleanly if page becomes hidden? Keep playing or pause on blur?
  // Let users keep listening even if switching tabs; stop only on explicit stop/pause.

  setSpeed(1.0);
  syncAutoModeUi();
  syncUiState();
  renderSkinMenu();
  renderMidiAlgoMenu();
  fetchCatalog();

  if (window.fluteConfigReady) {
    window.fluteConfigReady.then(config => {
      if (!config) return;
      if (typeof config.defaultSpeed === "number") setSpeed(config.defaultSpeed);
      if (config.defaultSkin && window.fluteEffects) {
        let hasSaved = false;
        try { hasSaved = Boolean(localStorage.getItem("petit-planet-effect-skin")); } catch {}
        if (!hasSaved) {
          window.fluteEffects.setSkin(config.defaultSkin, { persist: false });
          renderSkinMenu();
        }
      }
      if (config.defaultMidiAlgorithm) {
        let hasSaved = false;
        try {
          hasSaved = Boolean(localStorage.getItem(MIDI_ALGO_STORAGE_KEY));
        } catch {}
        if (!hasSaved) {
          setMidiAlgorithm(config.defaultMidiAlgorithm, { silent: true, persist: false });
        }
      }
    });
  }

  window.fluteAutoPlayer = {
    play: startPlayback,
    pause: pausePlayback,
    stop: stopPlayback,
    seek: seekTo,
    setSpeed,
    setAutoPlayEnabled,
    setMidiAlgorithm,
    getMidiAlgorithm: () => midiAlgorithm,
    importScoreFile,
    loadBuiltInSong,
    getState: () => ({ playing, autoPlayEnabled, speed, positionMs, midiAlgorithm, timeline }),
  };
})();
