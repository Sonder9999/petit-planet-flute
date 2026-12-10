"use strict";

(() => {
  const PERCUSSION_CHANNEL = 9;
  const MIN_TAP_MS = 20;
  const MAX_TAP_MS = 500;
  const MAJOR_SCALE = new Set([0, 2, 4, 5, 7, 9, 11]);

  const LANE_INFO = {
    A: { key: "A", code: "KeyA", pitch: "C5", degree: "1", index: 0 },
    S: { key: "S", code: "KeyS", pitch: "D5", degree: "2", index: 1 },
    D: { key: "D", code: "KeyD", pitch: "E5", degree: "3", index: 2 },
    F: { key: "F", code: "KeyF", pitch: "F5", degree: "4", index: 3 },
    J: { key: "J", code: "KeyJ", pitch: "G5", degree: "5", index: 4 },
    K: { key: "K", code: "KeyK", pitch: "A5", degree: "6", index: 5 },
    L: { key: "L", code: "KeyL", pitch: "B5", degree: "7", index: 6 },
  };

  const ALIAS_TO_LANE = {
    a: "A", s: "S", d: "D", f: "F", j: "J", k: "K", l: "L",
    keya: "A", keys: "S", keyd: "D", keyf: "F", keyj: "J", keyk: "K", keyl: "L",
    "1": "A", "2": "S", "3": "D", "4": "F", "5": "J", "6": "K", "7": "L",
    do: "A", re: "S", mi: "D", fa: "F", so: "J", sol: "J", la: "K", ti: "L", si: "L",
    c5: "A", d5: "S", e5: "D", f5: "F", g5: "J", a5: "K", b5: "L",
  };

  const WHITE_KEY_MAP = {
    0: "A", 2: "S", 4: "D", 5: "F", 7: "J", 9: "K", 11: "L",
  };

  const BLACK_KEY_SNAP = {
    1: 0, 3: 2, 6: 5, 8: 7, 10: 9,
  };

  const KEY_NAMES = ["C", "B", "Bb", "A", "Ab", "G", "Gb", "F", "E", "Eb", "D", "Db"];

  function mod12(n) {
    return ((n % 12) + 12) % 12;
  }

  function resolveLane(raw, keyMapping = null) {
    if (raw == null) return null;
    const token = String(raw).trim();
    if (!token) return null;
    if (keyMapping && Object.prototype.hasOwnProperty.call(keyMapping, token)) {
      const mapped = String(keyMapping[token]).trim().toUpperCase();
      if (LANE_INFO[mapped]) return LANE_INFO[mapped];
    }
    const normalized = token.toLowerCase();
    const laneKey = ALIAS_TO_LANE[normalized];
    return laneKey ? LANE_INFO[laneKey] : null;
  }

  function sanitizeEvents(events, { alignToZero = false } = {}) {
    if (!events.length) return [];
    const sorted = [...events].sort((a, b) => a.timeMs - b.timeMs || a.index - b.index);
    const offset = alignToZero ? sorted[0].timeMs : 0;

    // Deduplicate same-lane simultaneous events & clamp overlaps
    const lastByLane = new Map();
    const result = [];
    for (const raw of sorted) {
      const timeMs = Math.max(0, Math.round(raw.timeMs - offset));
      let durationMs = Math.max(MIN_TAP_MS, Math.round(raw.durationMs || 80));
      const prev = lastByLane.get(raw.key);
      if (prev) {
        if (timeMs === prev.timeMs) continue;
        if (prev.timeMs + prev.durationMs > timeMs - 8) {
          prev.durationMs = Math.max(MIN_TAP_MS, timeMs - prev.timeMs - 8);
        }
      }
      const item = {
        id: result.length,
        key: raw.key,
        code: raw.code,
        pitch: raw.pitch,
        degree: raw.degree,
        index: raw.index,
        timeMs,
        durationMs,
        kind: raw.kind === "hold" && durationMs >= 260 ? "hold" : "tap",
        lyric: raw.lyric ?? null,
      };
      lastByLane.set(raw.key, item);
      result.push(item);
    }
    return result;
  }

  function buildTimeline(metadata, rawEvents, options = {}) {
    const events = sanitizeEvents(rawEvents, options);
    const last = events[events.length - 1];
    const totalDurationMs = last ? last.timeMs + Math.max(last.durationMs, 350) : 0;
    return {
      metadata: {
        title: metadata.title || "未命名曲谱",
        artist: metadata.artist || "",
        bpm: Number.isFinite(Number(metadata.bpm)) && Number(metadata.bpm) > 0 ? Number(metadata.bpm) : 120,
        timeSignature: metadata.timeSignature || metadata.time_signature || "4/4",
        instrument: metadata.instrument || "recorder",
        key: metadata.key || "C",
        sourceFormat: metadata.sourceFormat || "json",
      },
      totalDurationMs,
      noteCount: events.length,
      events,
    };
  }

  /**
   * Parses BetterPetitPlanet JSON song files (`sequence` or `buttonSequence` / `notes`).
   */
  function parseJsonScore(input, fileName = "") {
    const data = typeof input === "string" ? JSON.parse(input) : input;
    if (!data || typeof data !== "object") {
      throw new Error("无效的 JSON 曲谱格式");
    }

    const meta = data.metadata || {};
    const keyMapping = data.key_mapping || data.keyMapping || null;
    const rawList = Array.isArray(data.sequence)
      ? data.sequence
      : Array.isArray(data.events)
        ? data.events
        : Array.isArray(data.notes)
          ? data.notes
          : Array.isArray(data.buttonSequence)
            ? data.buttonSequence
            : null;

    if (!rawList) {
      throw new Error("JSON 曲谱缺少 sequence / events / notes 字段");
    }

    const parsed = [];
    for (const entry of rawList) {
      if (!entry || typeof entry !== "object") continue;
      if (entry.action && String(entry.action).toLowerCase() === "release") continue;

      const lane =
        resolveLane(entry.key, keyMapping) ||
        resolveLane(entry.chord, keyMapping) ||
        resolveLane(entry.note, keyMapping) ||
        resolveLane(entry.button, keyMapping) ||
        resolveLane(entry.pitch, keyMapping);
      if (!lane) continue;

      const timeMs = Number(entry.time_ms ?? entry.timeMs ?? entry.time ?? 0);
      if (!Number.isFinite(timeMs) || timeMs < 0) continue;

      const rawDuration = Number(entry.duration_ms ?? entry.durationMs ?? entry.duration ?? 80);
      const durationMs = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : 80;
      const kind = entry.kind === "hold" || entry.type === "hold" || durationMs >= 320 ? "hold" : "tap";

      parsed.push({
        ...lane,
        timeMs,
        durationMs,
        kind,
        lyric: typeof entry.lyric === "string" && entry.lyric.trim() ? entry.lyric.trim() : null,
      });
    }

    if (!parsed.length) {
      throw new Error("曲谱中未找到可演奏的 7 键音符");
    }

    const fallbackTitle = fileName ? fileName.replace(/\.[^.]+$/, "") : "未命名曲谱";
    return buildTimeline(
      {
        title: meta.title || data.title || fallbackTitle,
        artist: meta.artist || data.artist || "",
        bpm: meta.bpm ?? data.bpm ?? 120,
        timeSignature: meta.time_signature || meta.timeSignature || "4/4",
        instrument: meta.instrument || "recorder",
        key: meta.key || "C",
        sourceFormat: "json",
      },
      parsed,
      { alignToZero: false }
    );
  }

  // ==================== Standard MIDI File (SMF) Parser ====================
  function readUint16(view, offset) {
    return view.getUint16(offset, false);
  }
  function readUint32(view, offset) {
    return view.getUint32(offset, false);
  }
  function readVarLen(bytes, state) {
    let value = 0;
    let count = 0;
    while (state.pos < bytes.length && count < 4) {
      const b = bytes[state.pos++];
      value = (value << 7) | (b & 0x7f);
      count++;
      if ((b & 0x80) === 0) break;
    }
    return value;
  }

  function findBestTransposeShiftToC(notes) {
    let bestShift = 0;
    let bestScore = -1;
    for (let shift = 0; shift < 12; shift++) {
      let score = 0;
      for (const n of notes) {
        if (MAJOR_SCALE.has(mod12(n.noteNumber + shift))) score++;
      }
      if (score > bestScore) {
        bestScore = score;
        bestShift = shift;
      }
    }
    return bestShift;
  }

  function extractSkylineMelody(timedNotes, chordWindowMs = 35, minIntervalMs = 25) {
    const sorted = [...timedNotes].sort((a, b) => a.startMs - b.startMs || b.noteNumber - a.noteNumber);
    const result = [];
    let i = 0;
    while (i < sorted.length) {
      const baseTime = sorted[i].startMs;
      let highest = sorted[i];
      let j = i + 1;
      while (j < sorted.length && sorted[j].startMs - baseTime <= chordWindowMs) {
        if (sorted[j].noteNumber > highest.noteNumber) highest = sorted[j];
        j++;
      }
      if (!result.length || highest.startMs - result[result.length - 1].startMs >= minIntervalMs) {
        result.push(highest);
      }
      i = j;
    }
    return result;
  }

  /**
   * Parses Standard MIDI File bytes (.mid / .midi) using the same 7-key mapping
   * rules as BetterPetitPlanet's MidiScoreParser.
   */
  function parseMidiBytes(buffer, fileName = "", options = {}) {
    const {
      ignorePercussion = true,
      autoTransposeToC = true,
      snapBlackKeys = true,
      melodyOnly = false,
      defaultTapMs = 85,
      minHoldMs = 320,
    } = options;

    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    if (bytes.length < 14) throw new Error("MIDI 文件过短或已损坏");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    const headerTag = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
    if (headerTag !== "MThd") throw new Error("不是有效的标准 MIDI 文件 (缺少 MThd 头)");

    const headerLength = readUint32(view, 4);
    const trackCount = readUint16(view, 10);
    const division = readUint16(view, 12);
    if (division & 0x8000) throw new Error("暂不支持 SMPTE 时间码格式的 MIDI");
    const ppq = division || 480;

    let offset = 8 + headerLength;
    const tempoChanges = [{ tick: 0, usPerBeat: 500000 }]; // default 120 BPM
    const rawNotes = [];
    let trackTitle = "";
    let timeSignature = "4/4";

    for (let t = 0; t < trackCount && offset + 8 <= bytes.length; t++) {
      const chunkTag = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
      const chunkLen = readUint32(view, offset + 4);
      const chunkStart = offset + 8;
      const chunkEnd = Math.min(bytes.length, chunkStart + chunkLen);
      offset = chunkEnd;
      if (chunkTag !== "MTrk") continue;

      const state = { pos: chunkStart };
      let tick = 0;
      let runningStatus = 0;
      const activeNotes = new Map();

      while (state.pos < chunkEnd) {
        tick += readVarLen(bytes, state);
        if (state.pos >= chunkEnd) break;

        let status = bytes[state.pos];
        if (status & 0x80) {
          state.pos++;
          if (status < 0xf0) runningStatus = status;
        } else {
          status = runningStatus;
        }

        if (status === 0xff) {
          if (state.pos >= chunkEnd) break;
          const metaType = bytes[state.pos++];
          const len = readVarLen(bytes, state);
          const dataEnd = Math.min(chunkEnd, state.pos + len);

          if (metaType === 0x51 && len === 3 && state.pos + 3 <= chunkEnd) {
            const usPerBeat = (bytes[state.pos] << 16) | (bytes[state.pos + 1] << 8) | bytes[state.pos + 2];
            if (usPerBeat > 0) tempoChanges.push({ tick, usPerBeat });
          } else if (metaType === 0x58 && len >= 2 && state.pos + 2 <= chunkEnd) {
            timeSignature = `${bytes[state.pos]}/${1 << bytes[state.pos + 1]}`;
          } else if (metaType === 0x03 && !trackTitle && len > 0) {
            try {
              const decoded = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(state.pos, dataEnd)).trim();
              if (decoded) trackTitle = decoded;
            } catch {}
          }
          state.pos = dataEnd;
        } else if (status === 0xf0 || status === 0xf7) {
          const len = readVarLen(bytes, state);
          state.pos = Math.min(chunkEnd, state.pos + len);
        } else {
          const type = status & 0xf0;
          const channel = status & 0x0f;
          if (type === 0xc0 || type === 0xd0) {
            state.pos = Math.min(chunkEnd, state.pos + 1);
          } else if (type === 0x80 || type === 0x90 || type === 0xa0 || type === 0xb0 || type === 0xe0) {
            const d1 = bytes[state.pos++] ?? 0;
            const d2 = bytes[state.pos++] ?? 0;
            if (ignorePercussion && channel === PERCUSSION_CHANNEL) continue;

            const noteKey = (channel << 8) | d1;
            if (type === 0x90 && d2 > 0) {
              const stack = activeNotes.get(noteKey) || [];
              stack.push({ startTick: tick, noteNumber: d1 });
              activeNotes.set(noteKey, stack);
            } else if (type === 0x80 || (type === 0x90 && d2 === 0)) {
              const stack = activeNotes.get(noteKey);
              if (stack && stack.length) {
                const start = stack.shift();
                rawNotes.push({
                  noteNumber: start.noteNumber,
                  startTick: start.startTick,
                  endTick: Math.max(start.startTick + 1, tick),
                });
              }
            }
          } else {
            break;
          }
        }
      }

      // Close any dangling notes at track end
      for (const stack of activeNotes.values()) {
        for (const start of stack) {
          rawNotes.push({
            noteNumber: start.noteNumber,
            startTick: start.startTick,
            endTick: Math.max(start.startTick + ppq / 4, tick),
          });
        }
      }
    }

    if (!rawNotes.length) {
      throw new Error("MIDI 文件中未包含可演奏的音符");
    }

    // Build piecewise-linear tick -> ms tempo map
    tempoChanges.sort((a, b) => a.tick - b.tick);
    const segments = [];
    let accMs = 0;
    let prevTick = 0;
    let prevUs = 500000;
    for (const tc of tempoChanges) {
      if (tc.tick > prevTick) {
        accMs += ((tc.tick - prevTick) * prevUs) / (ppq * 1000);
      }
      segments.push({ tick: tc.tick, ms: accMs, usPerBeat: tc.usPerBeat });
      prevTick = tc.tick;
      prevUs = tc.usPerBeat;
    }

    function tickToMs(t) {
      let seg = segments[0];
      for (let i = 1; i < segments.length; i++) {
        if (segments[i].tick <= t) seg = segments[i];
        else break;
      }
      return seg.ms + ((t - seg.tick) * seg.usPerBeat) / (ppq * 1000);
    }

    const transposeShift = autoTransposeToC ? findBestTransposeShiftToC(rawNotes) : 0;
    const timed = rawNotes.map(n => {
      const startMs = Math.max(0, Math.round(tickToMs(n.startTick)));
      const endMs = Math.max(startMs + 1, Math.round(tickToMs(n.endTick)));
      return { noteNumber: n.noteNumber, startMs, durationMs: endMs - startMs };
    });

    const chosen = melodyOnly ? extractSkylineMelody(timed) : timed;
    const mapped = [];
    for (const n of chosen) {
      const pc = mod12(n.noteNumber + transposeShift);
      let laneKey = WHITE_KEY_MAP[pc];
      if (!laneKey && snapBlackKeys && Object.prototype.hasOwnProperty.call(BLACK_KEY_SNAP, pc)) {
        laneKey = WHITE_KEY_MAP[BLACK_KEY_SNAP[pc]];
      }
      if (!laneKey) continue;
      const lane = LANE_INFO[laneKey];
      const isHold = n.durationMs >= minHoldMs;
      mapped.push({
        ...lane,
        timeMs: n.startMs,
        durationMs: isHold ? n.durationMs : Math.min(MAX_TAP_MS, Math.max(MIN_TAP_MS, defaultTapMs)),
        kind: isHold ? "hold" : "tap",
        lyric: null,
      });
    }

    if (!mapped.length) {
      throw new Error("MIDI 音符映射到 7 键后为空");
    }

    const initialBpm = Math.round((60_000_000 / (segments[0]?.usPerBeat || 500000)) * 10) / 10;
    const cleanFileName = fileName ? fileName.replace(/\.[^.]+$/, "") : "";
    const title = cleanFileName || trackTitle || "未命名 MIDI";

    return buildTimeline(
      {
        title,
        artist: "",
        bpm: initialBpm,
        timeSignature,
        instrument: "recorder",
        key: KEY_NAMES[mod12(transposeShift)] || "C",
        sourceFormat: "midi",
      },
      mapped,
      { alignToZero: true }
    );
  }

  const api = { parseJsonScore, parseMidiBytes, LANE_INFO };
  globalThis.ScoreParser = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})();
