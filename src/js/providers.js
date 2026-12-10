"use strict";

(() => {
  async function fetchPublic(url, signal, cache = "default") {
    const response = await fetch(url, { signal, cache, credentials: "omit", referrerPolicy: "no-referrer" });
    if (!response.ok) throw new Error("HTTP " + response.status + " from " + new URL(url).hostname);
    return response;
  }

  function planetMediaUrl(value) {
    if (typeof value !== "string" || !value) return "";
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.endsWith(".mihoyo.com") ? url.href : "";
  }

  async function resolvePlanetVideo(url, signal) {
    const page = await fetchPublic(url, signal, "no-cache");
    const html = new DOMParser().parseFromString(await page.text(), "text/html");
    const home = new URL(page.url);
    const bundles = [...html.querySelectorAll("script[src]")]
      .map(script => new URL(script.getAttribute("src"), home))
      .filter(bundle => bundle.origin === home.origin && /^\/_nuxt\/[^/]+\.js$/.test(bundle.pathname));

    for (const bundle of bundles.reverse()) {
      const script = await fetchPublic(bundle, signal);
      const packageId = (await script.text()).match(/["'](m\d{8}[a-z\d]+)["']\s*,\s*[\w$]+\s*=\s*["']hyg_cn["']/i)?.[1];
      if (!packageId) continue;
      const manifest = "https://fastcdn.mihoyo.com/mi18n/hyg_cn/" + packageId + "/" + packageId + "-zh-cn.json";
      const response = await fetchPublic(manifest, signal, "no-cache");
      const published = await response.json();
      const video = planetMediaUrl(published["kv-background-video"]);
      if (video) return { url: video, poster: planetMediaUrl(published["kv-poster"]) };
    }
    throw new Error("The official homepage did not provide a background video");
  }

  // Injected inside the sandboxed AZUR document so the host HUD can mirror and
  // control every published AZUR control without exposing inner DOM directly.
  function installAzurControls() {
    const channel = "azur-wallpaper";
    const publish = (kind, state) => parent.postMessage({ channel, kind, state }, "*");

    addEventListener("DOMContentLoaded", () => {
      const hud = document.querySelector(".hud");
      const scene = document.querySelector("[data-azur-scene]");
      if (!hud || !scene || !window.wallpaperPropertyListener) {
        publish("error");
        return;
      }

      const findControl = label => [...hud.querySelectorAll("button")].find(button =>
        button.querySelector(".chip-label")?.textContent.trim() === label ||
        button.getAttribute("aria-label") === label);

      const playOrb = hud.querySelector(".play-orb");
      const bgmChip = hud.querySelector(".bgm-chip");
      const bgmRange = bgmChip?.parentElement?.querySelector("input[type=range]");
      const speed = findControl("速度")?.parentElement?.querySelector("input[type=range]");
      const reset = findControl("重置视角");
      const dropdowns = { animation: "动画", camera: "运镜", atmosphere: "氛围", lighting: "光影" };

      function readChoices(id) {
        let buttons;
        if (id === "mode" || id === "framing") {
          buttons = hud.querySelector(".seg-" + id)?.querySelectorAll("button[data-" + id + "]");
        } else {
          const trigger = findControl(dropdowns[id]);
          if (id === "lighting" && trigger?.disabled) return [];
          buttons = trigger?.parentElement?.querySelectorAll("button[data-value]");
        }
        return [...(buttons ?? [])].map(button => ({
          value: button.dataset[id] ?? button.dataset.value,
          label: button.textContent.trim(),
          selected: (button.getAttribute("aria-checked") ?? button.getAttribute("aria-selected")) === "true",
          action: button.classList.contains("dd-action-item"),
          button,
        }));
      }

      const loading = scene.nextElementSibling;
      let lastState = "";

      function report() {
        if (loading?.textContent.includes("加载失败")) {
          observer.disconnect();
          publish("error");
          return;
        }
        if (!lastState && !loading?.classList.contains("done") && hud.classList.contains("hidden")) return;

        const groups = {};
        for (const id of ["mode", "framing", ...Object.keys(dropdowns)]) {
          const choices = readChoices(id);
          if (!choices.length) continue;
          const selected = choices.find(choice => choice.selected);
          groups[id] = {
            value: selected?.value ?? choices[0]?.value ?? "",
            label: selected?.label ?? choices[0]?.label ?? "",
            options: choices.map(({ value, label, action }) => ({ value, label, action })),
          };
        }

        const next = {
          groups,
          bgm: playOrb ? {
            playing: playOrb.getAttribute("aria-pressed") === "true",
            volume: bgmRange ? Number(bgmRange.value) : 45,
          } : null,
          speed: speed ? {
            min: speed.min,
            max: speed.max,
            step: speed.step,
            value: speed.value,
          } : null,
          reset: Boolean(reset),
        };

        const snapshot = JSON.stringify(next);
        if (lastState !== snapshot) {
          lastState = snapshot;
          publish("state", next);
        }
      }

      function enableManual() {
        const mode = readChoices("mode").find(choice => choice.value === "manual");
        if (mode && !mode.selected) mode.button.click();
      }

      addEventListener("message", event => {
        const command = event.data;
        if (event.source !== parent || command?.channel !== channel || !lastState) return;
        const { id, value } = command;

        if (id === "pointer") {
          if (Array.isArray(value) && value.length === 2 && value.every(Number.isFinite)) {
            dispatchEvent(new PointerEvent("pointermove", { pointerType: "mouse", clientX: value[0], clientY: value[1] }));
          }
          return;
        }

        if (id === "bgmToggle" && playOrb) {
          playOrb.click();
        } else if (id === "bgmVolume" && bgmRange && Number.isFinite(Number(value))) {
          bgmRange.value = String(value);
          bgmRange.dispatchEvent(new Event("input", { bubbles: true }));
        } else if (id === "speed" && speed && Number.isFinite(Number(value))) {
          speed.value = String(value);
          speed.dispatchEvent(new Event("input", { bubbles: true }));
        } else if (id === "reset" && reset) {
          enableManual();
          reset.click();
        } else if (id === "mode" || id === "framing" || Object.hasOwn(dropdowns, id)) {
          if (["framing", "animation", "camera"].includes(id)) enableManual();
          readChoices(id).find(choice => choice.value === value)?.button.click();
        }
        report();
      });

      const observer = new MutationObserver(report);
      observer.observe(hud, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["class", "aria-checked", "aria-selected", "aria-pressed", "disabled"],
      });
      if (loading) observer.observe(loading, { subtree: true, childList: true, characterData: true, attributes: true });
      if (matchMedia("(orientation: portrait)").matches) document.querySelector(".rotate-btn-ghost")?.click();
      report();
    });
  }

  async function azurDocument(url, signal) {
    const response = await fetchPublic(url, signal, "no-cache");
    const remote = new URL(response.url);
    if (remote.origin !== new URL(url).origin) throw new Error("Unexpected AZUR site origin");
    const page = new DOMParser().parseFromString(await response.text(), "text/html");
    const scene = page.querySelector("canvas")?.closest("body > div");
    if (!scene) throw new Error("AZUR scene markup is missing");
    scene.setAttribute("data-azur-scene", "");

    for (const element of page.querySelectorAll("base, meta[http-equiv], iframe, object, embed")) element.remove();
    for (const script of page.querySelectorAll("script")) {
      const src = script.getAttribute("src");
      if (!src || new URL(src, remote).origin !== remote.origin) script.remove();
      else script.setAttribute("crossorigin", "anonymous");
    }

    const nonce = Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(36)).join("-");
    const rules = [
      "default-src 'none'",
      "script-src 'wasm-unsafe-eval' 'nonce-" + nonce + "' " + remote.origin,
      "style-src 'unsafe-inline' " + remote.origin,
      "connect-src " + remote.origin,
      "img-src data: blob: " + remote.origin,
      "font-src data: " + remote.origin,
      "media-src data: blob: " + remote.origin,
      "base-uri " + remote.origin,
    ];
    const csp = page.createElement("meta");
    csp.httpEquiv = "Content-Security-Policy";
    csp.content = rules.join("; ");
    const base = page.createElement("base");
    base.href = remote.href;
    const referrer = page.createElement("meta");
    referrer.name = "referrer";
    referrer.content = "no-referrer";
    const style = page.createElement("style");
    style.textContent = "body > :not([data-azur-scene]) { display: none !important; }";
    const bridge = page.createElement("script");
    bridge.setAttribute("nonce", nonce);
    bridge.textContent = "(" + installAzurControls.toString() + ")();";
    page.head.prepend(csp, referrer, base, style, bridge);
    return "<!doctype html>" + page.documentElement.outerHTML;
  }

  /**
   * Mounts AZUR into a target layer element. Calls `onState(view, frame)` on
   * every state update (the first call signals that the scene is rendered and
   * ready to swap into view).
   */
  function mountAzurBackground(url, layer, signal, onState, onFail) {
    const frame = document.createElement("iframe");
    frame.title = "AZUR 动态背景";
    frame.referrerPolicy = "no-referrer";
    frame.setAttribute("allow", "autoplay");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.tabIndex = -1;
    frame.inert = true;
    let ready = false;
    let failed = false;

    function reportError(error) {
      if (signal.aborted || failed) return;
      failed = true;
      clearTimeout(timeout);
      frame.remove();
      onFail(error);
    }

    const timeout = setTimeout(() => reportError(new Error("AZUR initialization timed out")), 65000);
    signal.addEventListener("abort", () => {
      clearTimeout(timeout);
      frame.remove();
    }, { once: true });

    addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.origin !== "null" || failed) return;
      const message = event.data;
      if (message?.channel !== "azur-wallpaper") return;
      if (message.kind === "error") {
        reportError(new Error("The published AZUR controls did not load"));
      } else if (message.kind === "state" && message.state?.groups) {
        clearTimeout(timeout);
        ready = true;
        onState(message.state, frame);
      }
    }, { signal });

    azurDocument(url, AbortSignal.any([signal, AbortSignal.timeout(25000)])).then(html => {
      if (signal.aborted || failed) return;
      frame.srcdoc = html;
      layer.append(frame);
    }).catch(reportError);

    return (id, value) => {
      if (ready && !failed) frame.contentWindow?.postMessage({ channel: "azur-wallpaper", id, value }, "*");
    };
  }

  window.backgroundProviders = { resolvePlanetVideo, mountAzurBackground };
})();
