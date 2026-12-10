"use strict";

// Extensible hit/click visual effects & skin registry.
// Custom skins can register via:
//   window.fluteEffects.registerSkin({ id, name, onActivate, onDeactivate, onHit, onRelease })
(() => {
  const STORAGE_KEY = "petit-planet-effect-skin";
  const skins = new Map();
  let activeSkinId = "default";
  let pendingPreferredSkinId = null;

  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) pendingPreferredSkinId = saved;
  } catch {
    // Ignore storage restriction in private/file mode
  }

  function defaultRipple(noteEl) {
    if (!noteEl) return;
    const ring = document.createElement("span");
    ring.className = "wave";
    ring.setAttribute("aria-hidden", "true");
    noteEl.append(ring);
    ring.addEventListener("animationend", () => ring.remove(), { once: true });
  }

  const DEFAULT_HOLD_DELAY_MS = 200;
  const DEFAULT_HOLD_INTERVAL_MS = 280;
  const defaultHoldTimers = new Map();

  function stopDefaultHold(noteEl) {
    const entry = defaultHoldTimers.get(noteEl);
    if (!entry) return;
    clearTimeout(entry.delayId);
    if (entry.intervalId) clearInterval(entry.intervalId);
    defaultHoldTimers.delete(noteEl);
  }

  function stopAllDefaultHolds() {
    for (const noteEl of [...defaultHoldTimers.keys()]) {
      stopDefaultHold(noteEl);
    }
  }

  skins.set("default", {
    id: "default",
    name: "默认水波纹",
    onActivate() {},
    onDeactivate() {
      stopAllDefaultHolds();
    },
    onHit(ctx) {
      const button = ctx?.button;
      if (!button) return;
      defaultRipple(button);
      stopDefaultHold(button);
      const entry = { delayId: 0, intervalId: 0 };
      entry.delayId = setTimeout(() => {
        if (defaultHoldTimers.get(button) !== entry) return;
        defaultRipple(button);
        entry.intervalId = setInterval(() => {
          if (defaultHoldTimers.get(button) !== entry) return;
          defaultRipple(button);
        }, DEFAULT_HOLD_INTERVAL_MS);
      }, DEFAULT_HOLD_DELAY_MS);
      defaultHoldTimers.set(button, entry);
    },
    onRelease(ctx) {
      if (ctx?.button) stopDefaultHold(ctx.button);
    },
  });

  function applySkin(id, { persist = false } = {}) {
    if (!skins.has(id)) return false;
    const prevId = activeSkinId;
    if (prevId !== id) {
      try {
        skins.get(prevId)?.onDeactivate?.();
      } catch (error) {
        console.error("[fluteEffects] onDeactivate error:", error);
      }
      activeSkinId = id;
      document.documentElement.dataset.effectSkin = id;
      try {
        skins.get(id)?.onActivate?.();
      } catch (error) {
        console.error("[fluteEffects] onActivate error:", error);
      }
    } else {
      document.documentElement.dataset.effectSkin = id;
    }

    if (persist) {
      pendingPreferredSkinId = id;
      try {
        localStorage.setItem(STORAGE_KEY, id);
      } catch {
        // Ignore storage failure
      }
    }

    window.dispatchEvent(new CustomEvent("flute:skin-selected", { detail: { id } }));
    return true;
  }

  function registerSkin(skin) {
    if (!skin?.id || !skin?.name) return;
    skins.set(skin.id, skin);
    window.dispatchEvent(new CustomEvent("flute:skins-changed"));

    if (pendingPreferredSkinId && pendingPreferredSkinId === skin.id && activeSkinId !== skin.id) {
      applySkin(skin.id, { persist: false });
    }
  }

  function setSkin(id, options = { persist: true }) {
    if (!skins.has(id)) {
      pendingPreferredSkinId = id;
      return false;
    }
    return applySkin(id, options);
  }

  function getActiveSkin() {
    return skins.get(activeSkinId) || skins.get("default");
  }

  function listSkins() {
    return [...skins.values()].map(({ id, name }) => ({ id, name }));
  }

  function emitHit(ctx) {
    try {
      getActiveSkin()?.onHit?.(ctx);
    } catch (error) {
      console.error("[fluteEffects] onHit error:", error);
    }
  }

  function emitRelease(ctx) {
    try {
      getActiveSkin()?.onRelease?.(ctx);
    } catch (error) {
      console.error("[fluteEffects] onRelease error:", error);
    }
  }

  document.documentElement.dataset.effectSkin = activeSkinId;

  window.fluteEffects = {
    registerSkin,
    setSkin,
    getActiveSkin,
    listSkins,
    emitHit,
    emitRelease,
    spawnRipple: defaultRipple,
  };
})();
