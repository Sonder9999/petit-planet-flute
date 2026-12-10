"use strict";

// Background source catalog.
// Default source is set to "planet" (星布谷地官网).
window.fluteBackgrounds = {
  defaultSource: "planet",
  sources: [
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
      name: "AZUR 动态壁纸",
      shortName: "AZUR",
      type: "page",
      url: "https://azur-wallpaper.hodaru.com/",
      provider: "azur",
    },
  ],
};
