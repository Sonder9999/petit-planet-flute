"use strict";

(() => {
  const ALL_SOURCES = [
    {
      id: "planet",
      name: "星布谷地官网",
      shortName: "星布谷地",
      type: "video",
      url: "https://planet.mihoyo.com/home",
      provider: "planet",
    },
    {
      id: "azur",
      name: "Azur 动态壁纸",
      shortName: "Azur",
      type: "page",
      url: "https://azur-wallpaper.hodaru.com/",
      provider: "azur",
      requiresFlag: "enableAzur",
    },
  ];

  const DEFAULT_CONFIG = {
    defaultSource: "planet",
    defaultTheme: "system",
    defaultSpeed: 1.0,
    defaultSkin: "default",
    showKeys: true,
    enableAzur: false,
  };

  function buildSources(config) {
    return ALL_SOURCES.filter(src => !src.requiresFlag || config[src.requiresFlag] === true);
  }

  function normalizeConfig(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    return {
      defaultSource: typeof src.defaultSource === "string" ? src.defaultSource : DEFAULT_CONFIG.defaultSource,
      defaultTheme: typeof src.defaultTheme === "string" ? src.defaultTheme : DEFAULT_CONFIG.defaultTheme,
      defaultSpeed: typeof src.defaultSpeed === "number" && Number.isFinite(src.defaultSpeed)
        ? Math.min(2.0, Math.max(0.25, src.defaultSpeed))
        : DEFAULT_CONFIG.defaultSpeed,
      defaultSkin: typeof src.defaultSkin === "string" ? src.defaultSkin : DEFAULT_CONFIG.defaultSkin,
      showKeys: typeof src.showKeys === "boolean" ? src.showKeys : DEFAULT_CONFIG.showKeys,
      enableAzur: src.enableAzur === true,
    };
  }

  async function loadConfig() {
    if (location.protocol === "file:") {
      return { ...DEFAULT_CONFIG };
    }
    const candidates = ["/api/config", "./config.json", "./config.example.json"];
    for (const url of candidates) {
      try {
        const res = await fetch(url, { cache: "no-cache" });
        if (!res.ok) continue;
        const json = await res.json();
        return normalizeConfig(json);
      } catch {}
    }
    return { ...DEFAULT_CONFIG };
  }

  window.fluteConfig = { ...DEFAULT_CONFIG };
  window.fluteBackgrounds = {
    defaultSource: DEFAULT_CONFIG.defaultSource,
    allSources: ALL_SOURCES,
    sources: buildSources(DEFAULT_CONFIG),
  };

  window.fluteConfigReady = loadConfig().then(config => {
    window.fluteConfig = config;
    const activeSources = buildSources(config);
    window.fluteBackgrounds.sources = activeSources;
    window.fluteBackgrounds.defaultSource = activeSources.some(s => s.id === config.defaultSource)
      ? config.defaultSource
      : "planet";
    return config;
  });
})();
