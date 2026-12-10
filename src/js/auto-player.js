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
  const importBtn = byId("auto-import-btn");
  const scorePicker = byId("score-picker");
  const lyricBanner = byId("lyric-banner");

  // Skin selector controls
  const skinLabel = byId("effect-skin-label");
  const skinMenu = byId("effect-skin-menu");

  const AUTO_OWNER = Symbol("auto-player");

  let songsCatalog = [];
  let timeline = null;
  let currentSongId = null;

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

  function syncUiState() {
    playBtn.setAttribute("aria-pressed", String(playing));
    playBtn.title = playing ? "暂停自动演奏" : "开始自动演奏";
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

    // 2. Trigger all due notes
    const events = timeline.events;
    while (nextEventIndex < events.length && events[nextEventIndex].timeMs <= positionMs) {
      const ev = events[nextEventIndex++];
      // If same key is still held, release cleanly first so re-press fires attack
      if (activeReleases.has(ev.key)) {
        window.fluteInstrument?.releaseExternal(ev.key, AUTO_OWNER, false);
        activeReleases.delete(ev.key);
      }
      window.fluteInstrument?.pressExternal(ev.key, AUTO_OWNER);
      const visualHold = Math.max(55, Math.min(ev.durationMs, 1800));
      activeReleases.set(ev.key, {
        releaseAtMs: ev.timeMs + visualHold,
        token: ++releaseTokenSeq,
      });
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

  async function fetchCatalog() {
    if (location.protocol === "file:") {
      renderSongMenu();
      return;
    }
    try {
      const res = await fetch("/api/songs", { cache: "no-cache" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      songsCatalog = Array.isArray(data.songs) ? data.songs : [];
      renderSongMenu();
    } catch {
      renderSongMenu();
    }
  }

  async function loadBuiltInSong(id) {
    try {
      const res = await fetch(`/api/songs/${encodeURIComponent(id)}`, { cache: "no-cache" });
      if (!res.ok) throw new Error("加载曲谱失败");
      const parsed = await res.json();
      setTimeline(parsed, id);
      toast(`已载入：${parsed.metadata.title}（${parsed.noteCount} 音符）`);
    } catch (error) {
      console.error(error);
      toast("曲谱加载失败，请确认 ElysiaJS 服务已启动");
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
      } else if (lower.endsWith(".mid") || lower.endsWith(".midi")) {
        const buf = await file.arrayBuffer();
        parsed = window.ScoreParser.parseMidiBytes(new Uint8Array(buf), name);
      } else {
        toast("仅支持 .json / .mid / .midi 曲谱文件");
        return;
      }
      setTimeline(parsed, null);
      toast(`已导入：${parsed.metadata.title}（${parsed.noteCount} 音符 · ${parsed.metadata.key} 调）`);
    } catch (error) {
      console.error("Score parse failed:", error);
      toast(error?.message || "曲谱解析失败");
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
  syncUiState();
  renderSkinMenu();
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
    });
  }

  window.fluteAutoPlayer = {
    play: startPlayback,
    pause: pausePlayback,
    stop: stopPlayback,
    seek: seekTo,
    setSpeed,
    importScoreFile,
    loadBuiltInSong,
    getState: () => ({ playing, speed, positionMs, timeline }),
  };
})();
