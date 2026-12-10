"use strict";

// Dream ("静思浮梦") music skin renderer — ported & web-optimized from BetterPetitPlanet.
// Renders falling notes (tap/hold + Dream hold beams + chord sync ribbons),
// continuous hold particles (DreamHoldParticles), and 64-frame 60fps hit burst atlas.
(() => {
  if (!window.fluteEffects) return;

  const SKIN_ID = "dream";
  const SKIN_NAME = "静思浮梦";
  const ASSET_BASE = "assets/skins/dream/";

  const LANE_KEYS = ["A", "S", "D", "F", "J", "K", "L"];
  const CODE_TO_LANE = new Map(LANE_KEYS.map((k, i) => [`Key${k}`, i]));
  const KEY_TO_LANE = new Map(LANE_KEYS.map((k, i) => [k, i]));

  // Atlas & timing constants matching BetterPetitPlanet
  const ATLAS_COLS = 8;
  const ATLAS_ROWS = 8;
  const ATLAS_FRAME_COUNT = 64;
  const ATLAS_FPS = 60;
  const ATLAS_DURATION_MS = (ATLAS_FRAME_COUNT / ATLAS_FPS) * 1000; // 1066.67ms
  const FALLBACK_BURST_MS = 380;

  const FALL_DURATION_MS = 1450;
  const HOLD_THRESHOLD_MS = 260;
  const CHORD_WINDOW_MS = 12;

  // Exact DreamHoldParticles.cs layer definitions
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

  let active = false;
  let canvas = null;
  let ctx = null;
  let stageEl = null;
  let keyboardEl = null;
  let discEls = [];

  let cssWidth = 0;
  let cssHeight = 0;
  let dpr = 1;
  let rafId = 0;
  let layoutDirty = true;
  let lastLayoutMeasureMs = 0;

  // Measured lane geometry in stage CSS coordinates
  const lanes = LANE_KEYS.map(() => ({ x: 0, y: 0, discSize: 80 }));
  let avgDiscSize = 80;
  let judgeY = 600;
  let spawnY = 0;

  // Runtime effect state
  const bursts = []; // { lane, startMs }
  const heldLanes = new Map(); // lane -> { startMs }
  const visibleBuf = [];
  const chordBuf = [];

  // Asset cache
  let assetsStarted = false;
  let atlasSource = null;
  let atlasCellSize = 256;
  let noteTapImg = null;
  let noteHoldImg = null;
  let beamCanvas = null;
  const tintedHoldMap = new Map(); // tintKey -> HTMLCanvasElement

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

  // Pre-bake exact MusicHoldBeamTexture.Create(0x78e3c5) (144 x 512, edges at 10 / 134)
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
    bodyGrad.addColorStop(0.12, `rgba(${r},${g},${b},0.14)`);
    bodyGrad.addColorStop(0.40, `rgba(${r},${g},${b},0.26)`);
    bodyGrad.addColorStop(0.75, `rgba(${r},${g},${b},0.36)`);
    bodyGrad.addColorStop(0.95, `rgba(${rb},${gb},${bb},0.42)`);
    bodyGrad.addColorStop(1.00, `rgba(${rb},${gb},${bb},0.46)`);
    octx.fillStyle = bodyGrad;
    octx.fillRect(10, 0, 124, 512);

    const glowGrad = octx.createLinearGradient(0, 0, 0, 512);
    glowGrad.addColorStop(0.00, `rgba(${r},${g},${b},0.00)`);
    glowGrad.addColorStop(0.30, `rgba(${r},${g},${b},0.20)`);
    glowGrad.addColorStop(0.80, `rgba(${rb},${gb},${bb},0.52)`);
    glowGrad.addColorStop(1.00, `rgba(${rb},${gb},${bb},0.72)`);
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
    edgeGrad.addColorStop(0.20, `rgba(${rb},${gb},${bb},0.48)`);
    edgeGrad.addColorStop(0.65, "rgba(235,248,255,0.86)");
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

    const holdNames = ["glow", "clover", "ring", "dot", "star"];
    for (const name of holdNames) {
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

    window.addEventListener("resize", markLayoutDirty, { passive: true });
    if (keyboardEl) {
      keyboardEl.addEventListener("transitionend", markLayoutDirty);
    }
    return true;
  }

  function markLayoutDirty() {
    layoutDirty = true;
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
    }

    if (discEls.length === 7 && keyboardEl && !keyboardEl.hidden) {
      let sumSize = 0;
      let sumY = 0;
      for (let i = 0; i < 7; i++) {
        const r = discEls[i].getBoundingClientRect();
        const size = Math.max(36, r.width);
        lanes[i].x = r.left - stageRect.left + r.width / 2;
        lanes[i].y = r.top - stageRect.top + r.height / 2;
        lanes[i].discSize = size;
        sumSize += size;
        sumY += lanes[i].y;
      }
      avgDiscSize = sumSize / 7;
      judgeY = sumY / 7;
    } else {
      // Fallback geometry when keyboard is hidden
      const span = cssWidth * 0.62;
      const startX = (cssWidth - span) / 2;
      const step = span / 6;
      avgDiscSize = Math.max(48, Math.min(108, step * 0.72));
      judgeY = cssHeight * 0.78;
      for (let i = 0; i < 7; i++) {
        lanes[i].x = startX + i * step;
        lanes[i].y = judgeY;
        lanes[i].discSize = avgDiscSize;
      }
    }

    spawnY = Math.max(0, judgeY - Math.max(cssHeight * 0.78, 320));
  }

  function resolveLane(ctxObj) {
    if (typeof ctxObj?.note?.index === "number") return ctxObj.note.index;
    if (ctxObj?.code && CODE_TO_LANE.has(ctxObj.code)) return CODE_TO_LANE.get(ctxObj.code);
    return -1;
  }

  function timeToY(noteTimeMs, displayTimeMs) {
    const remaining = noteTimeMs - displayTimeMs;
    const progress = 1 - remaining / FALL_DURATION_MS;
    return spawnY + progress * (judgeY - spawnY);
  }

  function findFirstVisibleIndex(events, minTimeMs) {
    // Binary search on monotonic timeMs with 6s lookback for long hold notes
    const searchTime = minTimeMs - 6000;
    let lo = 0;
    let hi = events.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (events[mid].timeMs < searchTime) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo;
  }

  function drawLaneGuides(playing) {
    const topY = spawnY;
    const bottomY = judgeY;
    const baseAlpha = playing ? 0.22 : 0.10;

    for (let i = 0; i < 7; i++) {
      const lane = lanes[i];
      const isHeld = heldLanes.has(i);
      const grad = ctx.createLinearGradient(0, topY, 0, bottomY);
      grad.addColorStop(0.0, "rgba(127, 227, 196, 0)");
      grad.addColorStop(0.45, `rgba(127, 227, 196, ${(baseAlpha * (isHeld ? 1.4 : 0.65)).toFixed(3)})`);
      grad.addColorStop(1.0, `rgba(172, 255, 241, ${(isHeld ? 0.52 : baseAlpha).toFixed(3)})`);

      ctx.strokeStyle = grad;
      ctx.lineWidth = isHeld ? 2.2 : 1.25;
      ctx.beginPath();
      ctx.moveTo(lane.x, topY);
      ctx.lineTo(lane.x, bottomY - lane.discSize * 0.42);
      ctx.stroke();

      // Subtle emerald-aqua halo ring on active lane
      if (isHeld) {
        const ringR = lane.discSize * 0.53;
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.strokeStyle = "rgba(172, 255, 241, 0.72)";
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.arc(lane.x, lane.y, ringR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  // Exact MusicSyncRibbon.cs flared ivory-gold chord connector
  function drawSyncRibbon(leftX, rightX, y, scale) {
    const middle = 15 * scale;
    const end = 30 * scale;
    const flare = Math.min(36 * scale, (rightX - leftX) * 0.35);

    ctx.save();
    // Outer soft glow
    ctx.strokeStyle = "rgba(255, 255, 209, 0.20)";
    ctx.lineWidth = 20 * scale;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(leftX, y);
    ctx.lineTo(rightX, y);
    ctx.stroke();

    // Flared body polygon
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

    ctx.fillStyle = "rgba(255, 255, 209, 0.92)";
    ctx.fill();
    ctx.strokeStyle = "rgba(200, 196, 148, 0.45)";
    ctx.lineWidth = Math.max(1, 1.4 * scale);
    ctx.stroke();

    // Luminous white center core
    ctx.strokeStyle = "rgba(255, 255, 255, 0.96)";
    ctx.lineWidth = Math.max(1.5, 2.5 * scale);
    ctx.beginPath();
    ctx.moveTo(leftX + 5 * scale, y);
    ctx.lineTo(rightX - 5 * scale, y);
    ctx.stroke();
    ctx.restore();
  }

  function drawFallingNotes(state) {
    const timeline = state?.timeline;
    const events = timeline?.events;
    if (!events?.length) return;

    const displayTimeMs = state.positionMs;
    const maxTimeMs = displayTimeMs + FALL_DURATION_MS + 60;
    const minTimeMs = displayTimeMs - 100;

    visibleBuf.length = 0;
    const startIdx = findFirstVisibleIndex(events, minTimeMs);
    for (let i = startIdx; i < events.length; i++) {
      const ev = events[i];
      if (ev.timeMs > maxTimeMs) break;
      const laneIdx = KEY_TO_LANE.get(ev.key);
      if (laneIdx === undefined) continue;
      const isHold = (ev.durationMs || 0) >= HOLD_THRESHOLD_MS;
      const endMs = isHold ? ev.timeMs + ev.durationMs : ev.timeMs;
      if (endMs < displayTimeMs - 20) continue;
      visibleBuf.push({ ev, laneIdx, isHold });
    }
    if (visibleBuf.length === 0) return;

    const fallDist = Math.max(1, judgeY - spawnY);
    const noteSize = avgDiscSize * 0.92;
    const beamWidth = avgDiscSize * 0.94;
    const tailExt = avgDiscSize * 0.15;
    const ribbonScale = Math.max(0.45, avgDiscSize / 108);

    // 1. Hold beams (drawn first, behind chord ribbons & note icons)
    if (beamCanvas) {
      for (let i = 0; i < visibleBuf.length; i++) {
        const item = visibleBuf[i];
        if (!item.isHold) continue;
        const lane = lanes[item.laneIdx];
        const headY = Math.min(judgeY, timeToY(item.ev.timeMs, displayTimeMs));
        const tailY = timeToY(item.ev.timeMs + item.ev.durationMs, displayTimeMs);
        if (tailY >= judgeY) continue;

        const topY = Math.max(spawnY, tailY - tailExt);
        const beamH = headY - topY;
        if (beamH <= 2) continue;

        const isHeld = heldLanes.has(item.laneIdx) && displayTimeMs >= item.ev.timeMs;
        ctx.save();
        ctx.globalAlpha = isHeld ? 1.0 : 0.88;
        ctx.drawImage(beamCanvas, lane.x - beamWidth / 2, topY, beamWidth, beamH);
        ctx.restore();
      }
    }

    // 2. Chord sync ribbons connecting simultaneous notes
    if (visibleBuf.length >= 2) {
      chordBuf.length = 0;
      for (let i = 0; i < visibleBuf.length; i++) {
        if (visibleBuf[i].ev.timeMs > displayTimeMs) chordBuf.push(visibleBuf[i]);
      }
      chordBuf.sort((a, b) => a.ev.timeMs !== b.ev.timeMs ? a.ev.timeMs - b.ev.timeMs : a.laneIdx - b.laneIdx);

      let s = 0;
      while (s < chordBuf.length) {
        let e = s + 1;
        while (e < chordBuf.length && Math.abs(chordBuf[e].ev.timeMs - chordBuf[s].ev.timeMs) <= CHORD_WINDOW_MS) {
          e++;
        }
        if (e - s >= 2) {
          const y = Math.min(judgeY, timeToY(chordBuf[s].ev.timeMs, displayTimeMs));
          const fade = Math.min(1, Math.max(0, (y - spawnY) / (fallDist * 0.12)));
          if (fade > 0.02) {
            ctx.save();
            ctx.globalAlpha = fade;
            for (let k = s; k < e - 1; k++) {
              const x1 = lanes[chordBuf[k].laneIdx].x;
              const x2 = lanes[chordBuf[k + 1].laneIdx].x;
              if (x2 > x1 + 4) drawSyncRibbon(x1, x2, y, ribbonScale);
            }
            ctx.restore();
          }
        }
        s = e;
      }
    }

    // 3. Note icons (tap & hold head/tail)
    for (let i = 0; i < visibleBuf.length; i++) {
      const { ev, laneIdx, isHold } = visibleBuf[i];
      const lane = lanes[laneIdx];
      const natHeadY = timeToY(ev.timeMs, displayTimeMs);

      if (isHold) {
        const natTailY = timeToY(ev.timeMs + ev.durationMs, displayTimeMs);
        if (natTailY >= judgeY) continue;
        const headY = Math.min(judgeY, natHeadY);
        const headFade = Math.min(1, Math.max(0, (headY - spawnY) / (fallDist * 0.12)));

        // Hold head icon
        if (headFade > 0.02) {
          drawNoteSprite(noteHoldImg, lane.x, headY, noteSize, headFade, true);
        }
        // Hold tail icon (visible once inside spawn region)
        if (natTailY >= spawnY - noteSize * 0.4) {
          const tailFade = Math.min(1, Math.max(0, (natTailY - spawnY) / (fallDist * 0.12)));
          if (tailFade > 0.02) {
            drawNoteSprite(noteHoldImg, lane.x, natTailY, noteSize * 0.92, tailFade, true);
          }
        }
      } else {
        if (displayTimeMs >= ev.timeMs) continue;
        const headY = Math.min(judgeY, natHeadY);
        const fade = Math.min(1, Math.max(0, (headY - spawnY) / (fallDist * 0.12)));
        if (fade > 0.02) {
          drawNoteSprite(noteTapImg, lane.x, headY, noteSize, fade, false);
        }
      }
    }
  }

  function drawNoteSprite(img, x, y, size, alpha, isHold) {
    ctx.save();
    ctx.globalAlpha = alpha;
    if (img) {
      ctx.drawImage(img, x - size / 2, y - size / 2, size, size);
    } else {
      // Crisp Dream vector fallback while PNG loads
      ctx.fillStyle = isHold ? "#c6e86b" : "#7fe3c4";
      ctx.strokeStyle = "#fffcdc";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(x, y, size * 0.36, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  // Exact DreamHoldParticles.cs 10-layer particle evaluation
  function drawHoldParticles(nowMs) {
    if (heldLanes.size === 0) return;
    const scale = avgDiscSize / 120;

    for (const [laneIdx, entry] of heldLanes.entries()) {
      const ageMs = nowMs - entry.startMs;
      if (ageMs < 0) continue;
      const lane = lanes[laneIdx];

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
          ctx.globalAlpha = alpha;
          if (rot !== 0) {
            ctx.save();
            ctx.translate(lane.x + px, lane.y + py);
            ctx.rotate(rot);
            ctx.drawImage(tex, -pSize / 2, -pSize / 2, pSize, pSize);
            ctx.restore();
          } else {
            ctx.drawImage(tex, lane.x + px - pSize / 2, lane.y + py - pSize / 2, pSize, pSize);
          }
        }
        ctx.restore();
      }
    }
  }

  // Exact 64-frame 60fps Dream hit burst atlas (with cubic ease-out fallback)
  function drawHitBursts(nowMs) {
    if (bursts.length === 0) return;
    let writeIdx = 0;

    for (let i = 0; i < bursts.length; i++) {
      const b = bursts[i];
      const elapsed = nowMs - b.startMs;
      const lane = lanes[b.lane];
      if (!lane) continue;

      if (atlasSource) {
        if (elapsed >= ATLAS_DURATION_MS) continue;
        const frame = Math.min(ATLAS_FRAME_COUNT - 1, Math.max(0, Math.floor((elapsed / 1000) * ATLAS_FPS)));
        const col = frame % ATLAS_COLS;
        const row = (frame / ATLAS_COLS) | 0;
        const displaySize = lane.discSize * 3.35;

        ctx.drawImage(
          atlasSource,
          col * atlasCellSize,
          row * atlasCellSize,
          atlasCellSize,
          atlasCellSize,
          lane.x - displaySize / 2,
          lane.y - displaySize / 2,
          displaySize,
          displaySize
        );
        bursts[writeIdx++] = b;
      } else {
        if (elapsed >= FALLBACK_BURST_MS) continue;
        const t = elapsed / FALLBACK_BURST_MS;
        const ease = 1 - Math.pow(1 - t, 3);
        const ringR = lane.discSize * (0.28 + ease * 0.72);
        const alpha = 0.85 * (1 - t);

        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.strokeStyle = `rgba(172, 255, 241, ${alpha.toFixed(3)})`;
        ctx.lineWidth = Math.max(2, 4 * (1 - t));
        ctx.beginPath();
        ctx.arc(lane.x, lane.y, ringR, 0, Math.PI * 2);
        ctx.stroke();

        const bloomR = lane.discSize * (0.32 + ease * 0.35);
        const bloomGrad = ctx.createRadialGradient(lane.x, lane.y, 0, lane.x, lane.y, bloomR);
        bloomGrad.addColorStop(0, `rgba(255, 252, 220, ${(0.75 * (1 - t)).toFixed(3)})`);
        bloomGrad.addColorStop(0.55, `rgba(127, 227, 196, ${(0.45 * (1 - t)).toFixed(3)})`);
        bloomGrad.addColorStop(1, "rgba(127, 227, 196, 0)");
        ctx.fillStyle = bloomGrad;
        ctx.beginPath();
        ctx.arc(lane.x, lane.y, bloomR, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        bursts[writeIdx++] = b;
      }
    }
    bursts.length = writeIdx;
  }

  function renderFrame(nowMs) {
    rafId = 0;
    if (!active || !ctx) return;

    measureLayout(false);
    if (cssWidth <= 0 || cssHeight <= 0) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    const state = window.fluteAutoPlayer?.getState?.();
    const isPlaying = Boolean(state?.playing);
    const hasTimeline = Boolean(state?.timeline?.events?.length);

    if (isPlaying || hasTimeline || heldLanes.size > 0) {
      drawLaneGuides(isPlaying);
    }
    if (hasTimeline && (isPlaying || state.positionMs > 0)) {
      drawFallingNotes(state);
    }
    drawHoldParticles(nowMs);
    drawHitBursts(nowMs);

    // Sleep automatically when idle to save CPU/GPU
    if (isPlaying || bursts.length > 0 || heldLanes.size > 0) {
      rafId = requestAnimationFrame(renderFrame);
    }
  }

  function wakeLoop() {
    if (!active) return;
    if (!rafId) {
      rafId = requestAnimationFrame(renderFrame);
    }
  }

  function onPlaybackState() {
    if (!active) return;
    markLayoutDirty();
    wakeLoop();
  }

  window.addEventListener("flute:playback-state", onPlaybackState);

  window.fluteEffects.registerSkin({
    id: SKIN_ID,
    name: SKIN_NAME,

    onActivate() {
      active = true;
      ensureAssetsLoaded();
      if (ensureCanvas()) {
        canvas.hidden = false;
        measureLayout(true);
        wakeLoop();
      }
    },

    onDeactivate() {
      active = false;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      bursts.length = 0;
      heldLanes.clear();
      if (ctx && canvas) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        canvas.hidden = true;
      }
    },

    onHit(hitCtx) {
      if (!active) return;
      const lane = resolveLane(hitCtx);
      if (lane < 0 || lane > 6) return;
      const now = performance.now();
      bursts.push({ lane, startMs: now });
      heldLanes.set(lane, { startMs: now });
      wakeLoop();
    },

    onRelease(relCtx) {
      if (!active) return;
      const lane = resolveLane(relCtx);
      if (lane >= 0) heldLanes.delete(lane);
      wakeLoop();
    },
  });
})();
