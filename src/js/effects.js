"use strict";

// Extensible hit/click visual effects & skin registry.
// Future custom skins (e.g. Dream click/hold particle skin) can register via:
//   window.fluteEffects.registerSkin({ id, name, onHit, onRelease })
(() => {
  const skins = new Map();
  let activeSkinId = "default";

  function defaultRipple(noteEl) {
    if (!noteEl) return;
    const ring = document.createElement("span");
    ring.className = "wave";
    ring.setAttribute("aria-hidden", "true");
    noteEl.append(ring);
    ring.addEventListener("animationend", () => ring.remove(), { once: true });
  }

  skins.set("default", {
    id: "default",
    name: "默认水波纹",
    onHit() {},
    onRelease(ctx) {
      if (ctx.ripple) defaultRipple(ctx.button);
    },
  });

  function registerSkin(skin) {
    if (!skin?.id || !skin?.name) return;
    skins.set(skin.id, skin);
    window.dispatchEvent(new CustomEvent("flute:skins-changed"));
  }

  function setSkin(id) {
    if (!skins.has(id)) return false;
    activeSkinId = id;
    document.documentElement.dataset.effectSkin = id;
    window.dispatchEvent(new CustomEvent("flute:skin-selected", { detail: { id } }));
    return true;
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
  };
})();
