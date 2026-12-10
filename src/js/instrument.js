"use strict";

(() => {
  const buttons = [...document.querySelectorAll(".note")];
  const playbackGains = [1.63, 1.28, 1.23, 1.32, 1.27, 1.33, 1.21];
  const notes = buttons.map((button, index) => ({
    button,
    index,
    code: button.dataset.code,
    pitch: button.dataset.pitch,
    gain: playbackGains[index],
    heldBy: new Set(),
  }));
  const noteByKey = new Map(notes.map(note => [note.code, note]));

  const recording = [
    { at: 0, hold: 0.100 },
    { at: 1.207, hold: 0.100 },
    { at: 2.157, hold: 0.100 },
    { at: 3.307, hold: 0.067 },
    { at: 4.377, hold: 0.100 },
    { at: 5.391, hold: 0.067 },
    { at: 6.208, hold: 0.067 },
  ];

  function buildSustainBuffer(context, rawBuffer) {
    const sr = rawBuffer.sampleRate;
    const len = rawBuffer.length;
    const src = rawBuffer.getChannelData(0);

    // Steady-state body of the flute sample (past attack, before decay)
    const loopStart = Math.floor(len * 0.24);
    const targetEnd = Math.floor(len * 0.62);
    const fadeLen = Math.min(Math.floor(sr * 0.032), Math.floor((targetEnd - loopStart) * 0.4));
    const baseLoopLen = targetEnd - loopStart;
    if (baseLoopLen <= fadeLen + 64) {
      return { buffer: rawBuffer, loopStart: loopStart / sr, loopEnd: targetEnd / sr };
    }

    // Phase-align loop length via autocorrelation (+/- 120 samples covers >1 full period at C5=523Hz)
    const searchRadius = Math.min(120, Math.floor(baseLoopLen * 0.25));
    const corrWin = Math.min(256, fadeLen);
    let bestLoopLen = baseLoopLen;
    let bestScore = -Infinity;
    for (let delta = -searchRadius; delta <= searchRadius; delta++) {
      const cand = baseLoopLen + delta;
      if (loopStart + cand + corrWin >= len) continue;
      let dot = 0;
      let normA = 0;
      let normB = 0;
      for (let i = 0; i < corrWin; i++) {
        const a = src[loopStart + i];
        const b = src[loopStart + cand + i];
        dot += a * b;
        normA += a * a;
        normB += b * b;
      }
      const denom = Math.sqrt(normA * normB) || 1;
      const score = dot / denom;
      if (score > bestScore) {
        bestScore = score;
        bestLoopLen = cand;
      }
    }

    const outLen = loopStart + bestLoopLen;
    const outBuffer = context.createBuffer(rawBuffer.numberOfChannels, outLen, sr);
    for (let ch = 0; ch < rawBuffer.numberOfChannels; ch++) {
      const inData = rawBuffer.getChannelData(ch);
      const outData = outBuffer.getChannelData(ch);
      const blendStart = outLen - fadeLen;
      for (let i = 0; i < blendStart; i++) {
        outData[i] = inData[i];
      }
      for (let i = 0; i < fadeLen; i++) {
        const t = i / fadeLen;
        const wOut = Math.cos(t * Math.PI * 0.5);
        const wIn = Math.sin(t * Math.PI * 0.5);
        outData[blendStart + i] = inData[blendStart + i] * wOut + inData[loopStart - fadeLen + i] * wIn;
      }
    }

    return {
      buffer: outBuffer,
      loopStart: loopStart / sr,
      loopEnd: outLen / sr,
    };
  }

  class FluteAudio {
    voices = new Set();
    activeByNote = new Map();
    latest = null;

    async enable() {
      if (!this.context) {
        const AudioContextCtor = window.AudioContext ?? window.webkitAudioContext;
        this.context = new AudioContextCtor({ latencyHint: "interactive" });

        const limiter = this.context.createDynamicsCompressor();
        limiter.threshold.value = -6;
        limiter.knee.value = 4;
        limiter.ratio.value = 7;
        limiter.attack.value = 0.003;
        limiter.release.value = 0.084;
        const master = this.context.createGain();
        master.gain.value = 0.90;
        master.connect(limiter).connect(this.context.destination);
        this.output = master;

        this.ready = Promise.all(notes.map(async note => {
          const encoded = window.petitPlanetNotes[note.pitch];
          const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
          note.buffer = await this.context.decodeAudioData(bytes.buffer);
          const sustain = buildSustainBuffer(this.context, note.buffer);
          note.sustainBuffer = sustain.buffer;
          note.loopStart = sustain.loopStart;
          note.loopEnd = sustain.loopEnd;
        }));
      }

      if (!this.activating) {
        const resumed = this.context.state === "running" ? undefined : this.context.resume();
        this.activating = Promise.all([this.ready, resumed]).finally(() => {
          this.activating = null;
        });
      }
      await this.activating;
    }

    play(note, when = this.context.currentTime, { sustain = true } = {}) {
      const at = Math.max(when, this.context.currentTime);

      if (sustain) {
        // Re-attack same note cleanly without cutting simultaneous chord notes
        const prevSame = this.activeByNote.get(note);
        if (prevSame) {
          this.activeByNote.delete(note);
          this.fade(prevSame, at, 0.035);
        }
      } else {
        this.fade(this.latest, at, 0.100);
      }

      const source = this.context.createBufferSource();
      const useLoop = Boolean(sustain && note.sustainBuffer);
      source.buffer = useLoop ? note.sustainBuffer : note.buffer;
      if (useLoop) {
        source.loop = true;
        source.loopStart = note.loopStart;
        source.loopEnd = note.loopEnd;
      }

      const volume = this.context.createGain();
      volume.gain.setValueAtTime(note.gain, at);
      source.connect(volume).connect(this.output);

      const voice = {
        note,
        source,
        volume,
        at,
        end: useLoop ? Infinity : at + source.buffer.duration,
        fadeAt: Infinity,
        amplitude: note.gain,
        sustained: useLoop,
      };
      this.voices.add(voice);
      this.latest = voice;
      if (useLoop) {
        this.activeByNote.set(note, voice);
      }

      source.onended = () => {
        source.disconnect();
        volume.disconnect();
        this.voices.delete(voice);
        if (this.activeByNote.get(note) === voice) this.activeByNote.delete(note);
        if (this.latest === voice) this.latest = null;
      };
      source.start(at);
      return voice.end;
    }

    releaseNote(note, fadeSeconds = 0.095) {
      if (!this.context) return;
      const voice = this.activeByNote.get(note);
      if (!voice) return;
      this.activeByNote.delete(note);
      // Ensure short taps still have a natural minimum ring (~135ms) before fading
      const releaseAt = Math.max(this.context.currentTime, voice.at + 0.135);
      this.fade(voice, releaseAt, fadeSeconds);
    }

    fade(voice, at, seconds) {
      if (!voice || voice.end <= at) return;
      if (at < voice.at) {
        try { voice.source.stop(at); } catch {}
        voice.end = at;
        return;
      }

      const gain = (voice.fadeAt === Infinity || at < voice.fadeAt)
        ? voice.amplitude
        : voice.amplitude * Math.max(0, (voice.end - at) / Math.max(0.001, voice.end - voice.fadeAt));
      const end = Math.min(voice.end, at + seconds);
      voice.volume.gain.cancelScheduledValues(at);
      voice.volume.gain.setValueAtTime(gain, at);
      voice.volume.gain.linearRampToValueAtTime(0, end);
      try { voice.source.stop(end + 0.005); } catch {}
      voice.fadeAt = at;
      voice.amplitude = gain;
      voice.end = end;
    }

    stop() {
      if (!this.context) return;
      this.activeByNote.clear();
      for (const voice of this.voices) this.fade(voice, this.context.currentTime, 0.03);
      this.latest = null;
    }
  }

  const audio = new FluteAudio();
  const keyboard = document.querySelector(".keyboard");
  const message = document.getElementById("hud-toast");
  const noteByButton = new Map(notes.map(note => [note.button, note]));
  const pointerNotes = new Map();
  const replayOwner = Symbol("replay");
  const sweepInterval = 34;
  let replay = null;
  let inputGeneration = 0;
  let statusTimeout;
  let sweepTimeout;

  function showStatus(text) {
    clearTimeout(statusTimeout);
    if (!message) return;
    message.textContent = text;
    message.classList.toggle("visible", Boolean(text));
    if (text) {
      statusTimeout = setTimeout(() => {
        message.textContent = "";
        message.classList.remove("visible");
      }, 3600);
    }
  }

  function press(note, owner, source = "manual") {
    if (note.heldBy.has(owner)) return false;
    note.heldBy.add(owner);
    note.button.setAttribute("aria-pressed", "true");
    window.fluteEffects?.emitHit({ note, button: note.button, pitch: note.pitch, code: note.code, source });
    return true;
  }

  function release(note, owner, ripple = true, source = "manual") {
    if (!note.heldBy.delete(owner) || note.heldBy.size > 0) return;
    note.button.setAttribute("aria-pressed", "false");
    audio.releaseNote(note);
    window.fluteEffects?.emitRelease({ note, button: note.button, pitch: note.pitch, code: note.code, ripple, source });
  }

  function releaseInputs() {
    clearTimeout(sweepTimeout);
    pointerNotes.clear();
    for (const note of notes) {
      for (const owner of note.heldBy) {
        if (owner !== replayOwner) release(note, owner, false);
      }
    }
  }

  function finishReplay(stopAudio) {
    if (!replay) return;
    cancelAnimationFrame(replay.frame);
    replay = null;
    for (const note of notes) release(note, replayOwner, false);
    if (stopAudio) audio.stop();
  }

  function showAudioError(error) {
    console.error("Flute audio could not start", error);
    showStatus("音符加载失败，请确认 assets 文件夹与网页放在一起。");
  }

  function playLive(note) {
    finishReplay(true);

    if (!audio.activating && audio.context?.state === "running" && note.buffer) {
      audio.play(note, audio.context.currentTime, { sustain: note.heldBy.size > 0 });
      return;
    }

    const generation = inputGeneration;
    audio.enable().then(() => {
      if (generation === inputGeneration) {
        audio.play(note, audio.context.currentTime, { sustain: note.heldBy.size > 0 });
      }
    }).catch(showAudioError);
  }

  function playerInput(note, owner) {
    if (press(note, owner)) playLive(note);
  }

  function tap(note) {
    const owner = Symbol("tap");
    playerInput(note, owner);
    setTimeout(() => release(note, owner), 75);
  }

  async function toggleReplay() {
    if (replay) {
      finishReplay(true);
      return;
    }

    releaseInputs();
    inputGeneration++;
    audio.stop();
    const session = { frame: 0 };
    replay = session;

    try {
      await audio.enable();
      if (replay !== session) return;
      const start = audio.context.currentTime + 0.045;
      let end = start;
      recording.forEach((event, index) => {
        end = audio.play(notes[index], start + event.at, { sustain: false });
      });

      function draw() {
        const now = audio.context.currentTime;
        const elapsed = now - start;
        for (let index = 0; index < recording.length; index++) {
          const event = recording[index];
          if (elapsed >= event.at && elapsed < event.at + event.hold) {
            press(notes[index], replayOwner);
          } else {
            release(notes[index], replayOwner);
          }
        }

        if (now >= end) finishReplay(false);
        else session.frame = requestAnimationFrame(draw);
      }

      session.frame = requestAnimationFrame(draw);
    } catch (error) {
      if (replay === session) {
        finishReplay(true);
        showAudioError(error);
      }
    }
  }

  function movePointer(event) {
    const id = event.pointerId;
    const mouse = event.pointerType === "mouse";
    if (mouse && !(event.buttons & 1)) {
      if (pointerNotes.has(id)) stopPointer(event);
      return;
    }
    if (!mouse && !pointerNotes.has(id)) return;

    const hit = document.elementFromPoint(event.clientX, event.clientY);
    const next = noteByButton.get(hit?.closest(".note"));
    const previous = pointerNotes.get(id);
    if (previous === next) return;
    if (previous) release(previous, id);
    if (mouse) clearTimeout(sweepTimeout);
    if (mouse && !next) pointerNotes.delete(id);
    else pointerNotes.set(id, next);
    if (!next) return;

    if (!mouse || !previous || Math.abs(next.index - previous.index) === 1) {
      playerInput(next, id);
      return;
    }

    const step = Math.sign(next.index - previous.index);
    let index = previous.index + step;
    function continueSweep() {
      if (pointerNotes.get(id) !== next) return;
      if (index === next.index) {
        playerInput(next, id);
        return;
      }
      tap(notes[index]);
      index += step;
      sweepTimeout = setTimeout(continueSweep, sweepInterval);
    }
    continueSweep();
  }

  function stopPointer(event) {
    const note = pointerNotes.get(event.pointerId);
    if (note) release(note, event.pointerId);
    pointerNotes.delete(event.pointerId);
    if (event.pointerType === "mouse") clearTimeout(sweepTimeout);
  }

  document.addEventListener("keydown", event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.target instanceof Element && event.target.closest("input, select, textarea, [contenteditable=true]")) return;
    if (event.code === "KeyR") {
      event.preventDefault();
      if (!event.repeat) toggleReplay();
      return;
    }

    const note = noteByKey.get(event.code);
    if (!note) return;
    event.preventDefault();
    if (event.repeat) return;
    clearTimeout(sweepTimeout);
    playerInput(note, event.code);
  });

  document.addEventListener("keyup", event => {
    const note = noteByKey.get(event.code);
    if (note) release(note, event.code);
  });

  window.addEventListener("blur", releaseInputs);
  window.addEventListener("pointermove", movePointer, { passive: true });
  window.addEventListener("pointerup", stopPointer);
  window.addEventListener("pointercancel", stopPointer);

  keyboard.addEventListener("pointerleave", event => {
    if (event.pointerType === "mouse") stopPointer(event);
  });
  keyboard.addEventListener("lostpointercapture", stopPointer);

  keyboard.addEventListener("pointerdown", event => {
    const note = noteByButton.get(event.target.closest(".note"));
    if (!note || event.button !== 0) return;
    event.preventDefault();
    clearTimeout(sweepTimeout);
    const previous = pointerNotes.get(event.pointerId);
    if (previous && previous !== note) release(previous, event.pointerId);
    pointerNotes.set(event.pointerId, note);
    if (event.pointerType !== "mouse") keyboard.setPointerCapture(event.pointerId);
    press(note, event.pointerId);
    playLive(note);
  });

  keyboard.addEventListener("click", event => {
    const note = noteByButton.get(event.target.closest(".note"));
    if (note && event.detail === 0) {
      clearTimeout(sweepTimeout);
      tap(note);
    }
  });

  function resolveNote(codeOrKey) {
    if (!codeOrKey) return null;
    const raw = String(codeOrKey).trim();
    if (noteByKey.has(raw)) return noteByKey.get(raw);
    const keyCode = raw.length === 1 ? "Key" + raw.toUpperCase() : raw;
    if (noteByKey.has(keyCode)) return noteByKey.get(keyCode);
    return notes.find(n => n.pitch === raw) || null;
  }

  function pressExternal(codeOrKey, owner) {
    const note = resolveNote(codeOrKey);
    if (!note) return false;
    finishReplay(true);
    if (!press(note, owner, "auto")) return false;
    if (!audio.activating && audio.context?.state === "running" && note.buffer) {
      audio.play(note, audio.context.currentTime, { sustain: note.heldBy.size > 0 });
    } else {
      audio.enable().then(() => {
        audio.play(note, audio.context.currentTime, { sustain: note.heldBy.size > 0 });
      }).catch(showAudioError);
    }
    return true;
  }

  function releaseExternal(codeOrKey, owner, ripple = true) {
    const note = resolveNote(codeOrKey);
    if (!note) return;
    release(note, owner, ripple, "auto");
  }

  function releaseAllExternal(owner) {
    for (const note of notes) {
      if (note.heldBy.has(owner)) release(note, owner, false, "auto");
    }
  }

  window.fluteInstrument = {
    enable: () => audio.enable(),
    releaseInputs,
    showStatus,
    toggleReplay,
    pressExternal,
    releaseExternal,
    releaseAllExternal,
    stopAudio: () => audio.stop(),
  };
})();
