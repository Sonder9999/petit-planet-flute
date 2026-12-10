"use strict";

// Dream ("静思浮梦") music playfield & effects renderer.
// Faithfully ported from BetterPetitPlanet C# rendering pipeline:
//   - MusicPlayfieldGeometry (1920 design canvas proportions & 7-lane anchors)
//   - MusicBackgroundRenderer & PlayfieldTrackRenderer (cached Dream arches, guides, judgement line, points, keycaps)
//   - MusicPlayfieldDrawing & MusicHoldBeamTexture & MusicSyncRibbon (hold beams, chord sync ribbons, tap/hold sprites)
//   - MusicEffectTimeline (chart-driven head + hold-tail triggers; free-play wall-clock fallback)
//   - HoldEffectRenderer & DreamHoldParticles (10-layer normal + additive hold particles)
//   - HitBurstEffectRenderer (64-frame 60fps WebP sprite atlas)
(() => {
  if (!window.fluteEffects) return;

  const SKIN_ID = "dream";
  const SKIN_NAME = "静思浮梦";
  const ASSET_BASE = "assets/skins/dream/";

  const LANE_KEYS = ["A", "S", "D", "F", "J", "K", "L"];
  const CODE_TO_LANE = new Map(LANE_KEYS.map((k, i) => [`Key${k}`, i]));
  const KEY_TO_LANE = new Map(LANE_KEYS.map((k, i) => [k, i]));

  // Exact MusicPlayfieldGeometry.DefaultAnchorX (normalized to 2560 design width)
  const DEFAULT_ANCHOR_X = [
    598 / 2560,
    826 / 2560,
    1052 / 2560,
    1280 / 2560,
    1508 / 2560,
    1734 / 2560,
    1960 / 2560,
  ];

  // Exact HitBurstEffectRenderer & Dream atlas constants
  const ATLAS_COLS = 8;
  const ATLAS_FRAME_COUNT = 64;
  const ATLAS_FPS = 60;
  const ATLAS_DURATION_MS = (ATLAS_FRAME_COUNT / ATLAS_FPS) * 1000; // 1066.67ms
  const ATLAS_DISPLAY_SIZE = 576; // @ 1920 design canvas
  const FALLBACK_BURST_MS = 380;

  const FALL_DURATION_MS = 1450;
  const CHORD_WINDOW_MS = 12;
  const BG_OPACITY = 0.44; // Translucent Dream stage veil preserving user wallpaper

  // Exact DreamHoldParticles.cs 10-layer schedule
  const HOLD_STYLES = [
    { texture: "glow",   size: 210, lifeMs: 1500, intervalMs: 0,   opacity: 0.15, color: 0x164d3b, motion: "ambient", additive: false },
    { texture: "glow",   size: 170, lifeMs: 1500, intervalMs: 0,   opacity: 0.12, color: 0x78e3c5, motion: "ambient", additive: false },
    { texture: "glow",   size: 125, lifeMs: 1000, intervalMs: 0,   opacity: 0.22, color: 0xffe5a0, motion: "ambient", additive: true  },
    { texture: "clover", size: 154, lifeMs: 300,  intervalMs: 250, opacity: 0.42, color: 0xfff0c0, motion: "expand",  additive: true  },
    { texture: "ring",   size: 190, lifeMs: 350,  intervalMs: 250, opacity: 0.20, color: 0xffecbb, motion: "expand",  additive: true  },
    { texture: "ring",   size: 202, lifeMs: 500,  intervalMs: 250, opacity: 0.19, color: 0x78e3c5, motion: "expand",  additive: false },
    { texture: "ring",   size: 148, lifeMs: 500,  intervalMs: 200, opacity: 0.12, color: 0x78e3c5, motion: "expand",  additive: true  },
    { texture: "clover", size: 183, lifeMs: 600,  intervalMs: 400, opacity: 0.16, color: 0xffffff, motion: "expand",  additive: false },
    { texture: "dot",    size: 16,  lifeMs: 380,  intervalMs: 100, opacity: 0.88, color: 0x78e3c5, motion: "drift",   additive: true  },
    { texture: "star",   size: 34,  lifeMs: 500,  intervalMs: 200, opacity: 0.86, color: 0xffedac, motion: "drift",   additive: true  },
  ].map(s => ({
    ...s,
    slots: s.intervalMs > 0 ? Math.ceil(s.lifeMs / s.intervalMs) : 1,
    tintKey: `${s.texture}:${s.color.toString(16)}`,
  }));

  // ==================== MusicEffectTimeline (Exact C# Port) ====================
  class MusicEffectTimeline {
    hits = []; // { key, laneIdx, startMs, note, isTail }
    previousKeys = new Set();
    begunHolds = new Set();
    lastTime = NaN;
    lastHasChart = null;

    clear() {
      this.hits.length = 0;
      this.previousKeys.clear();
      this.begunHolds.clear();
      this.lastTime = NaN;
    }

    update(activeKeys, visibleNotes, hasChart, time, duration) {
      if (this.lastHasChart !== null && this.lastHasChart !== hasChart) {
        this.clear();
      }
      this.lastHasChart = hasChart;
      if (Number.isFinite(this.lastTime) && time < this.lastTime) {
        this.clear();
      }

      if (hasChart) {
        for (let i = 0; i < visibleNotes.length; i++) {
          const note = visibleNotes[i];
          const isActive = activeKeys.has(note.key);
          this._tryAdd(note, false, note.timeMs, isActive && time - note.timeMs < 160, time, duration);

          const holdDuration = getNoteDuration(note);
          if (holdDuration > 0) {
            const tailStart = note.timeMs + holdDuration;
            const tailEligible =
              this.begunHolds.has(note) &&
              this.previousKeys.has(note.key) &&
              Number.isFinite(this.lastTime) &&
              this.lastTime < tailStart;
            this._tryAdd(note, true, tailStart, tailEligible, time, duration);
          }
        }
      } else {
        // Free-play uncharted keyboard/pointer feedback uses wall clock
        for (const key of activeKeys) {
          if (!this.previousKeys.has(key)) {
            const laneIdx = KEY_TO_LANE.get(key);
            if (laneIdx !== undefined) {
              this.hits.push({ key, laneIdx, startMs: time, note: null, isTail: false });
            }
          }
        }
      }

      for (const note of [...this.begunHolds]) {
        if (!activeKeys.has(note.key) || time >= note.timeMs + getNoteDuration(note)) {
          this.begunHolds.delete(note);
        }
      }

      let write = 0;
      for (let i = 0; i < this.hits.length; i++) {
        const hit = this.hits[i];
        if (time >= hit.startMs && time - hit.startMs < duration) {
          this.hits[write++] = hit;
        }
      }
      this.hits.length = write;

      this.previousKeys.clear();
      for (const k of activeKeys) this.previousKeys.add(k);
      this.lastTime = time;
    }

    _tryAdd(note, isTail, startMs, eligible, time, duration) {
      if (!eligible || time < startMs || time - startMs >= duration) return;
      for (let i = 0; i < this.hits.length; i++) {
        const h = this.hits[i];
        if (h.note === note && h.isTail === isTail) return;
      }
      const laneIdx = KEY_TO_LANE.get(note.key);
      if (laneIdx === undefined) return;
      this.hits.push({ key: note.key, laneIdx, startMs, note, isTail });
      if (!isTail && getNoteDuration(note) > 0) {
        this.begunHolds.add(note);
      }
    }
  }

  // Exact MusicChartIndex.GetNoteDuration semantics
  function getNoteDuration(note) {
    if (!note) return 0;
    if (note.kind === "hold") return Math.max(0, note.durationMs || 0);
    if (note.kind === "tap") return 0;
    return (note.durationMs || 0) >= 260 ? note.durationMs : 0;
  }

  // ==================== Renderer State ====================
  let active = false;
  let canvas = null;
  let ctx = null;
  let staticCanvas = null;
  let staticCtx = null;
  let staticDirty = true;

  let stageEl = null;
  let keyboardEl = null;
  let discEls = [];

  let cssWidth = 0;
  let cssHeight = 0;
  let dpr = 1;
  let rafId = 0;
  let layoutDirty = true;
  let lastLayoutMeasureMs = 0;

  // Playfield geometry (aligned with BetterPetitPlanet 1920x1080 design canvas)
  const laneX = new Float64Array(7);
  let judgeY = 600;
  let spawnY = 0;
  let designScale = 1;

  // Input & effect state
  const effectTimeline = new MusicEffectTimeline();
  const activeAutoKeys = new Set();
  const activeManualKeys = new Set();
  const activeKeysUnion = new Set();
  const freeHoldStartMs = new Map(); // key -> perfNowMs (only used in free-play mode)
  const visibleBuf = [];
  const holdingNotesBuf = [];
  const chordBuf = [];

  // Asset cache
  let assetsStarted = false;
  let atlasSource = null;
  let atlasCellSize = 256;
  let noteTapImg = null;
  let noteHoldImg = null;
  let beamCanvas = null;
  let bgLightImg = null;
  let bgGradientImg = null;
  let bgArchImg = null;
  let bgWingImg = null;
  let bgBottomImg = null;
  const tintedHoldMap = new Map();

  function loadImageDecoded(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = "async";
      img.onload = async () => {
        try {
          if (typeof createImageBitmap === "function") {
            resolve(await createImageBitmap(img));
            return;
          }
        } catch {
          // Fallback to HTMLImageElement
        }
        resolve(img);
      };
      img.onerror = reject;
      img.src = url;
    });
  }

  function hexToRgb(hex) {
    return [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
  }

  function createTintedCanvas(source, hexColor) {
    const w = source.width || 128;
    const h = source.height || 128;
    const off = document.createElement("canvas");
    off.width = w;
    off.height = h;
    const octx = off.getContext("2d");
    octx.drawImage(source, 0, 0, w, h);
    if (hexColor !== 0xffffff) {
      const [r, g, b] = hexToRgb(hexColor);
      octx.globalCompositeOperation = "source-atop";
      octx.fillStyle = `rgb(${r},${g},${b})`;
      octx.fillRect(0, 0, w, h);
    }
    return off;
  }

  // Exact MusicHoldBeamTexture.Create(0x78e3c5) (144 x 512, edges at 10 / 134)
  function createHoldBeamCanvas(colorHex = 0x78e3c5) {
    const [r, g, b] = hexToRgb(colorHex);
    const rb = Math.min(255, r + 55);
    const gb = Math.min(255, g + 55);
    const bb = Math.min(255, b + 55);

    const off = document.createElement("canvas");
    off.width = 144;
    off.height = 512;
    const octx = off.getContext("2d");

    const bodyGrad = octx.createLinearGradient(0, 0, 0, 512);
    bodyGrad.addColorStop(0.00, `rgba(${r},${g},${b},0.00)`);
    bodyGrad.addColorStop(0.12, `rgba(${r},${g},${b},0.12)`);
    bodyGrad.addColorStop(0.40, `rgba(${r},${g},${b},0.24)`);
    bodyGrad.addColorStop(0.75, `rgba(${r},${g},${b},0.34)`);
    bodyGrad.addColorStop(0.95, `rgba(${rb},${gb},${bb},0.40)`);
    bodyGrad.addColorStop(1.00, `rgba(${rb},${gb},${bb},0.44)`);
    octx.fillStyle = bodyGrad;
    octx.fillRect(10, 0, 124, 512);

    const glowGrad = octx.createLinearGradient(0, 0, 0, 512);
    glowGrad.addColorStop(0.00, `rgba(${r},${g},${b},0.00)`);
    glowGrad.addColorStop(0.30, `rgba(${r},${g},${b},0.18)`);
    glowGrad.addColorStop(0.80, `rgba(${rb},${gb},${bb},0.50)`);
    glowGrad.addColorStop(1.00, `rgba(${rb},${gb},${bb},0.70)`);
    octx.strokeStyle = glowGrad;
    octx.lineWidth = 8;
    for (const x of [10, 134]) {
      octx.beginPath();
      octx.moveTo(x, 0);
      octx.lineTo(x, 512);
      octx.stroke();
    }

    const edgeGrad = octx.createLinearGradient(0, 0, 0, 512);
    edgeGrad.addColorStop(0.00, "rgba(255,255,255,0.02)");
    edgeGrad.addColorStop(0.20, `rgba(${rb},${gb},${bb},0.45)`);
    edgeGrad.addColorStop(0.65, "rgba(235,248,255,0.85)");
    edgeGrad.addColorStop(1.00, "rgba(255,255,255,0.98)");
    octx.strokeStyle = edgeGrad;
    octx.lineWidth = 2.4;
    for (const x of [10, 134]) {
      octx.beginPath();
      octx.moveTo(x, 0);
      octx.lineTo(x, 512);
      octx.stroke();
    }

    return off;
  }

  function markStaticDirty() {
    staticDirty = true;
    if (active) wakeLoop();
  }

  function ensureAssetsLoaded() {
    if (assetsStarted) return;
    assetsStarted = true;
    beamCanvas = createHoldBeamCanvas(0x78e3c5);

    loadImageDecoded(`${ASSET_BASE}hit-atlas.webp`)
      .then(bmp => {
        atlasSource = bmp;
        atlasCellSize = Math.round((bmp.width || 2048) / ATLAS_COLS);
      })
      .catch(err => console.warn("[dream-skin] hit-atlas load failed:", err));

    loadImageDecoded(`${ASSET_BASE}note-tap.png`)
      .then(bmp => { noteTapImg = bmp; })
      .catch(err => console.warn("[dream-skin] note-tap load failed:", err));

    loadImageDecoded(`${ASSET_BASE}note-hold.png`)
      .then(bmp => { noteHoldImg = bmp; })
      .catch(err => console.warn("[dream-skin] note-hold load failed:", err));

    // Dream stage background arches & glow
    loadImageDecoded(`${ASSET_BASE}bg/bg-light.png`).then(b => { bgLightImg = b; markStaticDirty(); }).catch(() => {});
    loadImageDecoded(`${ASSET_BASE}bg/bg-gradient.png`).then(b => { bgGradientImg = b; markStaticDirty(); }).catch(() => {});
    loadImageDecoded(`${ASSET_BASE}bg/bg-arch.webp`).then(b => { bgArchImg = b; markStaticDirty(); }).catch(() => {});
    loadImageDecoded(`${ASSET_BASE}bg/bg-wing.webp`).then(b => { bgWingImg = b; markStaticDirty(); }).catch(() => {});
    loadImageDecoded(`${ASSET_BASE}bg/bg-bottom.png`).then(b => { bgBottomImg = b; markStaticDirty(); }).catch(() => {});

    for (const name of ["glow", "clover", "ring", "dot", "star"]) {
      loadImageDecoded(`${ASSET_BASE}hold/${name}.png`)
        .then(bmp => {
          for (const style of HOLD_STYLES) {
            if (style.texture === name && !tintedHoldMap.has(style.tintKey)) {
              tintedHoldMap.set(style.tintKey, createTintedCanvas(bmp, style.color));
            }
          }
        })
        .catch(err => console.warn(`[dream-skin] hold/${name} load failed:`, err));
    }
  }

  function ensureCanvas() {
    if (canvas) return true;
    stageEl = document.getElementById("stage");
    if (!stageEl) return false;
    keyboardEl = stageEl.querySelector(".keyboard");
    discEls = [...stageEl.querySelectorAll(".note .disc")];

    canvas = document.createElement("canvas");
    canvas.id = "dream-fx-canvas";
    canvas.className = "fx-canvas";
    canvas.setAttribute("aria-hidden", "true");
    stageEl.append(canvas);
    ctx = canvas.getContext("2d", { alpha: true });

    staticCanvas = document.createElement("canvas");
    staticCtx = staticCanvas.getContext("2d", { alpha: true });

    window.addEventListener("resize", markLayoutDirty, { passive: true });
    if (keyboardEl) {
      keyboardEl.addEventListener("transitionend", markLayoutDirty);
    }
    return true;
  }

  function markLayoutDirty() {
    layoutDirty = true;
    staticDirty = true;
    if (active) wakeLoop();
  }

  function measureLayout(force = false) {
    if (!stageEl || !canvas) return;
    const now = performance.now();
    if (!force && !layoutDirty && now - lastLayoutMeasureMs < 240) return;
    layoutDirty = false;
    lastLayoutMeasureMs = now;

    const stageRect = stageEl.getBoundingClientRect();
    if (stageRect.width <= 0 || stageRect.height <= 0) return;

    const nextDpr = Math.min(window.devicePixelRatio || 1, 2);
    const nextW = Math.round(stageRect.width);
    const nextH = Math.round(stageRect.height);

    if (nextW !== cssWidth || nextH !== cssHeight || nextDpr !== dpr) {
      cssWidth = nextW;
      cssHeight = nextH;
      dpr = nextDpr;
      canvas.width = Math.round(cssWidth * dpr);
      canvas.height = Math.round(cssHeight * dpr);
      staticCanvas.width = canvas.width;
      staticCanvas.height = canvas.height;
      staticDirty = true;
    }

    // Align lanes with the 7 interactive .note discs when visible so mouse/touch hits match 1:1
    if (discEls.length === 7 && keyboardEl && !keyboardEl.hidden) {
      let sumY = 0;
      for (let i = 0; i < 7; i++) {
        const r = discEls[i].getBoundingClientRect();
        laneX[i] = r.left - stageRect.left + r.width / 2;
        sumY += r.top - stageRect.top + r.height / 2;
      }
      const nextJudgeY = sumY / 7;
      if (Math.abs(nextJudgeY - judgeY) > 0.5) staticDirty = true;
      judgeY = nextJudgeY;
      // Match BetterPetitPlanet 1920 design scale based on actual lane spacing (~169.5px @ 1920)
      const laneSpacing = (laneX[6] - laneX[0]) / 6;
      designScale = Math.max(0.45, Math.min(1.15, laneSpacing / 169.5));
    } else {
      for (let i = 0; i < 7; i++) {
        laneX[i] = DEFAULT_ANCHOR_X[i] * cssWidth;
      }
      judgeY = cssHeight * 0.78;
      designScale = Math.max(0.45, Math.min(1.15, cssWidth / 1920));
    }

    spawnY = 0;
  }

  // ==================== Static Layer (MusicBackgroundRenderer + PlayfieldTrackRenderer) ====================
  function rebuildStaticLayer() {
    if (!staticCtx || cssWidth <= 0 || cssHeight <= 0) return;
    staticDirty = false;
    const s = staticCtx;
    s.setTransform(dpr, 0, 0, dpr, 0, 0);
    s.clearRect(0, 0, cssWidth, cssHeight);

    const scale = designScale;

    // 1. Translucent Dream arch & light veil (MusicBackgroundRenderer.Draw)
    s.save();
    s.globalAlpha = BG_OPACITY;
    if (bgLightImg) {
      s.drawImage(bgLightImg, 0, 0, cssWidth, cssHeight);
    }
    if (bgGradientImg) {
      s.save();
      s.globalAlpha = BG_OPACITY * 0.85;
      s.drawImage(bgGradientImg, 0, 0, cssWidth, cssHeight);
      s.restore();
    }
    if (bgArchImg) {
      const archScale = 0.78 * scale;
      const midW = bgArchImg.width * archScale;
      const midH = bgArchImg.height * archScale;
      const wingW = bgWingImg ? bgWingImg.width * archScale : 0;
      const wingH = bgWingImg ? bgWingImg.height * archScale : 0;
      const bottom = cssHeight + 48 * scale;
      const center = cssWidth / 2;

      // Left half
      s.drawImage(bgArchImg, center - midW, bottom - midH, midW, midH);
      if (bgWingImg && wingW > 1) {
        for (let x = center - midW; x > -wingW; x -= wingW) {
          s.drawImage(bgWingImg, x - wingW, bottom - wingH, wingW, wingH);
        }
      }
      // Mirrored right half
      s.save();
      s.translate(center, 0);
      s.scale(-1, 1);
      s.translate(-center, 0);
      s.drawImage(bgArchImg, center - midW, bottom - midH, midW, midH);
      if (bgWingImg && wingW > 1) {
        for (let x = center - midW; x > -wingW; x -= wingW) {
          s.drawImage(bgWingImg, x - wingW, bottom - wingH, wingW, wingH);
        }
      }
      s.restore();
    }
    if (bgBottomImg) {
      s.save();
      s.globalCompositeOperation = "lighter";
      s.globalAlpha = BG_OPACITY * 0.42;
      s.drawImage(bgBottomImg, 0, cssHeight * 0.45, cssWidth, cssHeight * 0.55);
      s.restore();
    }
    s.restore();

    // 2. Vertical lane guides (PlayfieldTrackRenderer.DrawTracks)
    for (let i = 0; i < 7; i++) {
      const x = laneX[i];
      const isCenter = i === 3;
      const grad = s.createLinearGradient(0, spawnY, 0, judgeY);
      grad.addColorStop(0.0, "rgba(180, 245, 224, 0.0)");
      grad.addColorStop(0.25, isCenter ? "rgba(180, 245, 224, 0.28)" : "rgba(180, 245, 224, 0.16)");
      grad.addColorStop(1.0, isCenter ? "rgba(215, 255, 242, 0.48)" : "rgba(215, 255, 242, 0.30)");
      s.strokeStyle = grad;
      s.lineWidth = Math.max(1, (isCenter ? 2.2 : 1.5) * scale);
      s.beginPath();
      s.moveTo(x, spawnY);
      s.lineTo(x, judgeY);
      s.stroke();
    }

    // 3. Continuous luminous horizontal judgement line (PlayfieldTrackRenderer)
    const minX = laneX[0] - 90 * scale;
    const maxX = laneX[6] + 90 * scale;
    const barGrad = s.createLinearGradient(minX, 0, maxX, 0);
    barGrad.addColorStop(0.0, "rgba(255, 255, 255, 0.0)");
    barGrad.addColorStop(0.06, "rgba(255, 255, 255, 0.90)");
    barGrad.addColorStop(0.94, "rgba(255, 255, 255, 0.90)");
    barGrad.addColorStop(1.0, "rgba(255, 255, 255, 0.0)");
    s.strokeStyle = barGrad;
    s.lineWidth = Math.max(2, 3 * scale);
    s.beginPath();
    s.moveTo(minX, judgeY);
    s.lineTo(maxX, judgeY);
    s.stroke();
  }

  // Exact PlayfieldTrackRenderer.DrawJudgePoints
  function drawJudgePoints() {
    const scale = designScale;
    const outerR = 18 * scale;
    const innerR = 13 * scale;

    ctx.save();
    for (let i = 0; i < 7; i++) {
      const x = laneX[i];
      ctx.strokeStyle = "rgba(255, 255, 255, 0.46)";
      ctx.lineWidth = Math.max(1, 1.5 * scale);
      ctx.beginPath();
      ctx.arc(x, judgeY, outerR, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = "rgba(255, 255, 255, 0.96)";
      ctx.beginPath();
      ctx.arc(x, judgeY, innerR, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // Exact PlayfieldTrackRenderer.DrawLabels (clean Genshin keycaps + auto/manual halo)
  function drawKeyLabels() {
    if (keyboardEl && keyboardEl.hidden) return;
    const scale = designScale;
    const fontSize = Math.max(13, Math.round(28 * scale));
    const centerY = judgeY + 56 * scale;
    const boxW = Math.max(28, 46 * scale);
    const boxH = Math.max(24, 38 * scale);
    const radius = Math.max(5, 8 * scale);

    ctx.save();
    ctx.font = `700 ${fontSize}px Nunito, "Segoe UI", "Microsoft YaHei UI", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    for (let i = 0; i < 7; i++) {
      const key = LANE_KEYS[i];
      const x = laneX[i];
      const rx = x - boxW / 2;
      const ry = centerY - boxH / 2;
      const isActive = activeKeysUnion.has(key);
      const isManual = activeManualKeys.has(key);

      if (isActive) {
        const inflate = 3.5 * scale;
        ctx.fillStyle = isManual ? "rgba(120, 210, 255, 0.36)" : "rgba(126, 227, 196, 0.42)";
        roundRectPath(rx - inflate, ry - inflate, boxW + inflate * 2, boxH + inflate * 2, radius + 2 * scale);
        ctx.fill();

        ctx.fillStyle = "rgba(255, 255, 255, 0.96)";
        ctx.strokeStyle = isManual ? "rgba(120, 210, 255, 0.72)" : "rgba(126, 227, 196, 0.78)";
        ctx.lineWidth = Math.max(1.2, 1.6 * scale);
        roundRectPath(rx, ry, boxW, boxH, radius);
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.fillStyle = "rgba(255, 255, 255, 0.82)";
        roundRectPath(rx, ry, boxW, boxH, radius);
        ctx.fill();
      }

      ctx.fillStyle = "#2b3b36";
      ctx.fillText(key, x, centerY + 0.5);
    }
    ctx.restore();
  }

  function roundRectPath(x, y, w, h, r) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
  }

  // ==================== Notes, Hold Beams, Sync Ribbons (MusicPlayfieldDrawing) ====================
  function timeToY(noteTimeMs, displayTimeMs) {
    const remaining = noteTimeMs - displayTimeMs;
    const progress = 1 - remaining / FALL_DURATION_MS;
    return spawnY + progress * (judgeY - spawnY);
  }

  function collectVisibleNotes(events, minTimeMs, maxTimeMs) {
    visibleBuf.length = 0;
    if (!events?.length) return visibleBuf;

    // Monotonic binary search with 8s lookback for long hold notes
    const searchTime = minTimeMs - 8000;
    let lo = 0;
    let hi = events.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (events[mid].timeMs < searchTime) lo = mid + 1;
      else hi = mid;
    }

    for (let i = lo; i < events.length; i++) {
      const ev = events[i];
      if (ev.timeMs > maxTimeMs) break;
      const dur = getNoteDuration(ev);
      if (ev.timeMs + dur < minTimeMs) continue;
      if (!KEY_TO_LANE.has(ev.key)) continue;
      visibleBuf.push(ev);
    }
    return visibleBuf;
  }

  // Exact MusicSyncRibbon.Draw
  function drawSyncRibbon(leftX, rightX, y, scale) {
    const middle = 18 * scale;
    const end = 36 * scale;
    const flare = Math.min(42 * scale, (rightX - leftX) * 0.35);

    ctx.save();
    ctx.strokeStyle = "rgba(255, 255, 209, 0.18)";
    ctx.lineWidth = 24 * scale;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(leftX, y);
    ctx.lineTo(rightX, y);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(leftX, y - end / 2);
    ctx.lineTo(leftX + flare * 0.45, y - middle * 0.58);
    ctx.lineTo(leftX + flare, y - middle / 2);
    ctx.lineTo(rightX - flare, y - middle / 2);
    ctx.lineTo(rightX - flare * 0.45, y - middle * 0.58);
    ctx.lineTo(rightX, y - end / 2);
    ctx.lineTo(rightX, y + end / 2);
    ctx.lineTo(rightX - flare * 0.45, y + middle * 0.58);
    ctx.lineTo(rightX - flare, y + middle / 2);
    ctx.lineTo(leftX + flare, y + middle / 2);
    ctx.lineTo(leftX + flare * 0.45, y + middle * 0.58);
    ctx.lineTo(leftX, y + end / 2);
    ctx.closePath();

    ctx.fillStyle = "rgba(255, 255, 209, 0.95)";
    ctx.fill();
    ctx.strokeStyle = "rgba(200, 196, 148, 0.40)";
    ctx.lineWidth = Math.max(1, 1.5 * scale);
    ctx.stroke();

    ctx.strokeStyle = "rgba(255, 255, 255, 0.98)";
    ctx.lineWidth = Math.max(1.5, 2.8 * scale);
    ctx.beginPath();
    ctx.moveTo(leftX + 6 * scale, y);
    ctx.lineTo(rightX - 6 * scale, y);
    ctx.stroke();
    ctx.restore();
  }

  function drawBeamsAndSyncRibbons(visibleNotes, displayTimeMs) {
    if (!visibleNotes.length) return;
    const scale = designScale;
    const beamW = 144 * scale;
    const tailExt = 20 * scale;

    // 1. Hold beams
    if (beamCanvas) {
      for (let i = 0; i < visibleNotes.length; i++) {
        const note = visibleNotes[i];
        const dur = getNoteDuration(note);
        if (dur <= 0) continue;

        const laneIdx = KEY_TO_LANE.get(note.key);
        const x = laneX[laneIdx];
        const headY = Math.min(judgeY, timeToY(note.timeMs, displayTimeMs));
        const tailY = timeToY(note.timeMs + dur, displayTimeMs);
        if (tailY >= judgeY) continue;

        const topY = Math.max(spawnY, tailY - tailExt);
        const h = headY - topY;
        if (h <= 2) continue;

        const isHeld = activeKeysUnion.has(note.key) && displayTimeMs >= note.timeMs;
        ctx.save();
        ctx.globalAlpha = isHeld ? 1.0 : 0.90;
        ctx.drawImage(beamCanvas, x - beamW / 2, topY, beamW, h);
        ctx.restore();
      }
    }

    // 2. Chord sync ribbons
    if (visibleNotes.length >= 2) {
      chordBuf.length = 0;
      for (let i = 0; i < visibleNotes.length; i++) {
        if (visibleNotes[i].timeMs > displayTimeMs) chordBuf.push(visibleNotes[i]);
      }
      chordBuf.sort((a, b) =>
        a.timeMs !== b.timeMs
          ? a.timeMs - b.timeMs
          : KEY_TO_LANE.get(a.key) - KEY_TO_LANE.get(b.key)
      );

      let s = 0;
      while (s < chordBuf.length) {
        let e = s + 1;
        while (e < chordBuf.length && Math.abs(chordBuf[e].timeMs - chordBuf[s].timeMs) <= CHORD_WINDOW_MS) {
          e++;
        }
        if (e - s >= 2) {
          const y = Math.min(judgeY, timeToY(chordBuf[s].timeMs, displayTimeMs));
          if (y >= spawnY) {
            for (let k = s; k < e - 1; k++) {
              const x1 = laneX[KEY_TO_LANE.get(chordBuf[k].key)];
              const x2 = laneX[KEY_TO_LANE.get(chordBuf[k + 1].key)];
              if (x2 > x1 + 4) drawSyncRibbon(x1, x2, y, scale);
            }
          }
        }
        s = e;
      }
    }
  }

  function drawNoteSprites(visibleNotes, displayTimeMs) {
    if (!visibleNotes.length) return;
    const scale = designScale;
    const noteSize = Math.max(36, 120 * scale);

    for (let i = 0; i < visibleNotes.length; i++) {
      const note = visibleNotes[i];
      const dur = getNoteDuration(note);
      const x = laneX[KEY_TO_LANE.get(note.key)];
      const natY = timeToY(note.timeMs, displayTimeMs);

      if (dur > 0) {
        const natTailY = timeToY(note.timeMs + dur, displayTimeMs);
        if (natTailY >= judgeY) continue;
        const headY = Math.min(judgeY, natY);
        drawNoteIcon(noteHoldImg, x, headY, noteSize, true);
        if (natTailY >= spawnY - noteSize * 0.5) {
          drawNoteIcon(noteHoldImg, x, natTailY, noteSize, true);
        }
      } else {
        if (displayTimeMs >= note.timeMs) continue;
        const headY = Math.min(judgeY, natY);
        drawNoteIcon(noteTapImg, x, headY, noteSize, false);
      }
    }
  }

  function drawNoteIcon(img, x, y, size, isHold) {
    if (img) {
      ctx.drawImage(img, x - size / 2, y - size / 2, size, size);
    } else {
      ctx.save();
      ctx.fillStyle = isHold ? "#c6e86b" : "#7fe3c4";
      ctx.strokeStyle = "#fffcdc";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(x, y, size * 0.36, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }

  // ==================== HoldEffectRenderer.DrawHoldingEffectDirect ====================
  function drawHoldingEffectAt(laneIdx, ageMs) {
    if (!Number.isFinite(ageMs) || ageMs < 0) return;
    const x = laneX[laneIdx];
    const scale = designScale;

    for (let layerIdx = 0; layerIdx < HOLD_STYLES.length; layerIdx++) {
      const style = HOLD_STYLES[layerIdx];
      const tex = tintedHoldMap.get(style.tintKey);
      if (!tex) continue;

      ctx.save();
      if (style.additive) ctx.globalCompositeOperation = "lighter";

      for (let slot = 0; slot < style.slots; slot++) {
        let px = 0;
        let py = 0;
        let pSize = 0;
        let rot = 0;
        let alpha = 0;

        if (style.motion === "ambient") {
          pSize = style.size * scale;
          alpha = style.opacity * Math.min(1, ageMs / 100 + 0.3);
        } else {
          const serial = Math.floor(ageMs / style.intervalMs) - slot;
          const progress = (ageMs - serial * style.intervalMs) / style.lifeMs;
          if (serial < 0 || progress < 0 || progress >= 1) continue;
          alpha = style.opacity * Math.min(1, progress * 8) * (1 - progress);
          if (style.motion === "expand") {
            pSize = style.size * (0.65 + progress * 0.45) * scale;
          } else {
            const angle = ((laneIdx * 41 + layerIdx * 73 + serial * 137.508) * Math.PI) / 180;
            const radius = (48 + progress * 52) * scale;
            px = Math.cos(angle) * radius;
            py = Math.sin(angle) * radius - progress * 12 * scale;
            pSize = style.size * (1 - progress * 0.45) * scale;
            rot = angle * 0.2;
          }
        }

        if (alpha <= 0.005 || pSize <= 1) continue;
        ctx.globalAlpha = Math.min(1, alpha);
        if (rot !== 0) {
          ctx.save();
          ctx.translate(x + px, judgeY + py);
          ctx.rotate(rot);
          ctx.drawImage(tex, -pSize / 2, -pSize / 2, pSize, pSize);
          ctx.restore();
        } else {
          ctx.drawImage(tex, x + px - pSize / 2, judgeY + py - pSize / 2, pSize, pSize);
        }
      }
      ctx.restore();
    }
  }

  // ==================== HitBurstEffectRenderer.DrawHitBurst ====================
  function drawHitBursts(effectTime) {
    const hits = effectTimeline.hits;
    if (!hits.length) return;
    const scale = designScale;
    const displaySize = ATLAS_DISPLAY_SIZE * scale;

    for (let i = 0; i < hits.length; i++) {
      const hit = hits[i];
      const elapsed = effectTime - hit.startMs;
      if (elapsed < 0) continue;
      const x = laneX[hit.laneIdx];

      if (atlasSource) {
        if (elapsed >= ATLAS_DURATION_MS) continue;
        const frame = Math.min(ATLAS_FRAME_COUNT - 1, Math.floor((elapsed / 1000) * ATLAS_FPS));
        const col = frame % ATLAS_COLS;
        const row = (frame / ATLAS_COLS) | 0;
        ctx.drawImage(
          atlasSource,
          col * atlasCellSize,
          row * atlasCellSize,
          atlasCellSize,
          atlasCellSize,
          x - displaySize / 2,
          judgeY - displaySize / 2,
          displaySize,
          displaySize
        );
      } else if (elapsed < FALLBACK_BURST_MS) {
        const t = elapsed / FALLBACK_BURST_MS;
        const ease = 1 - Math.pow(1 - t, 3);
        const ringR = (25 + ease * 55) * scale;
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.strokeStyle = `rgba(172, 255, 241, ${(0.85 * (1 - t)).toFixed(3)})`;
        ctx.lineWidth = Math.max(2, 4 * (1 - t) * scale);
        ctx.beginPath();
        ctx.arc(x, judgeY, ringR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  // ==================== Main Frame (Exact MusicPlayfieldControl.RenderSnapshotCore) ====================
  function syncActiveKeyUnion() {
    activeKeysUnion.clear();
    for (const k of activeAutoKeys) activeKeysUnion.add(k);
    for (const k of activeManualKeys) activeKeysUnion.add(k);
  }

  function renderFrame(nowMs) {
    rafId = 0;
    if (!active || !ctx) return;

    measureLayout(false);
    if (cssWidth <= 0 || cssHeight <= 0) return;
    if (staticDirty) rebuildStaticLayer();

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    // Layer 1: Static Dream arches, lane guides, judgement bar
    ctx.drawImage(staticCanvas, 0, 0, cssWidth, cssHeight);

    const state = window.fluteAutoPlayer?.getState?.();
    const isPlaying = Boolean(state?.playing);
    const events = state?.timeline?.events || null;
    const hasChart = Boolean(events?.length);
    const useSongClock = hasChart && isPlaying;
    const displayTime = state?.positionMs || 0;
    const effectTime = useSongClock ? displayTime : nowMs;

    syncActiveKeyUnion();

    const visibleNotes = hasChart && (isPlaying || displayTime > 0)
      ? collectVisibleNotes(events, displayTime - ATLAS_DURATION_MS, displayTime + FALL_DURATION_MS)
      : [];

    // Update exact MusicEffectTimeline (chart-driven when playing; wall-clock only in free-play)
    effectTimeline.update(
      activeKeysUnion,
      useSongClock ? visibleNotes : [],
      useSongClock,
      effectTime,
      ATLAS_DURATION_MS
    );

    // Layer 2: Hold beams & chord sync ribbons
    if (visibleNotes.length > 0) {
      drawBeamsAndSyncRibbons(visibleNotes, displayTime);
    }

    // Layer 3: Judgement points
    drawJudgePoints();

    // Layer 4: Continuous 10-layer hold particles (BELOW note sprites, ABOVE hold beams)
    if (useSongClock) {
      holdingNotesBuf.length = 0;
      for (let i = 0; i < visibleNotes.length; i++) {
        const note = visibleNotes[i];
        const dur = getNoteDuration(note);
        if (dur > 0 && activeKeysUnion.has(note.key) && displayTime >= note.timeMs && displayTime < note.timeMs + dur) {
          holdingNotesBuf.push(note);
        }
      }
      for (let i = 0; i < holdingNotesBuf.length; i++) {
        const note = holdingNotesBuf[i];
        drawHoldingEffectAt(KEY_TO_LANE.get(note.key), displayTime - note.timeMs);
      }
    } else if (freeHoldStartMs.size > 0) {
      // Free-play mode: sustain hold particles while user holds a key
      for (const [key, startMs] of freeHoldStartMs.entries()) {
        const laneIdx = KEY_TO_LANE.get(key);
        if (laneIdx !== undefined) {
          drawHoldingEffectAt(laneIdx, nowMs - startMs);
        }
      }
    }

    // Layer 5: Tap & hold note sprites (ABOVE hold particles)
    if (visibleNotes.length > 0) {
      drawNoteSprites(visibleNotes, displayTime);
    }

    // Layer 6: 64-frame 60fps hit burst atlas + Genshin keycaps
    drawHitBursts(effectTime);
    drawKeyLabels();

    if (isPlaying || effectTimeline.hits.length > 0 || activeKeysUnion.size > 0) {
      rafId = requestAnimationFrame(renderFrame);
    }
  }

  function wakeLoop() {
    if (!active) return;
    if (!rafId) rafId = requestAnimationFrame(renderFrame);
  }

  function resolveKeyFromCtx(hitCtx) {
    if (typeof hitCtx?.note?.index === "number") return LANE_KEYS[hitCtx.note.index] || null;
    if (hitCtx?.code && CODE_TO_LANE.has(hitCtx.code)) return LANE_KEYS[CODE_TO_LANE.get(hitCtx.code)];
    return null;
  }

  window.addEventListener("flute:playback-state", event => {
    if (!active) return;
    if (!event?.detail?.playing) {
      activeAutoKeys.clear();
      if (event?.detail?.positionMs === 0) effectTimeline.clear();
    }
    markLayoutDirty();
    wakeLoop();
  });

  window.fluteEffects.registerSkin({
    id: SKIN_ID,
    name: SKIN_NAME,

    onActivate() {
      active = true;
      ensureAssetsLoaded();
      if (ensureCanvas()) {
        canvas.hidden = false;
        effectTimeline.clear();
        measureLayout(true);
        staticDirty = true;
        wakeLoop();
      }
    },

    onDeactivate() {
      active = false;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      effectTimeline.clear();
      activeAutoKeys.clear();
      activeManualKeys.clear();
      activeKeysUnion.clear();
      freeHoldStartMs.clear();
      if (ctx && canvas) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        canvas.hidden = true;
      }
    },

    onHit(hitCtx) {
      if (!active) return;
      const key = resolveKeyFromCtx(hitCtx);
      if (!key) return;
      if (hitCtx?.source === "auto") {
        activeAutoKeys.add(key);
      } else {
        activeManualKeys.add(key);
        if (!freeHoldStartMs.has(key)) {
          freeHoldStartMs.set(key, performance.now());
        }
      }
      wakeLoop();
    },

    onRelease(relCtx) {
      if (!active) return;
      const key = resolveKeyFromCtx(relCtx);
      if (!key) return;
      if (relCtx?.source === "auto") {
        activeAutoKeys.delete(key);
      } else {
        activeManualKeys.delete(key);
        freeHoldStartMs.delete(key);
      }
      wakeLoop();
    },
  });
})();
