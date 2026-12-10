# 星布谷地 · 竖笛 (Petit Planet Flute)

在线体验：**[https://petit-flute.hodaru.com](https://petit-flute.hodaru.com)**

基于 Web Audio API 的《星布谷地》七音竖笛网页演奏器，支持纯静态部署（Cloudflare Pages / GitHub Pages）与 **ElysiaJS (Bun)** 本地服务双模式运行，集成 **JSON / MIDI 自动演奏引擎**（与 `better-petit-planet` 主项目乐谱格式完全兼容）、毛玻璃悬浮 HUD 以及可扩展的按键特效皮肤架构。

## 功能特性

- **七音竖笛演奏**：支持键盘（`A` `S` `D` `F` `J` `K` `L`）及鼠标/触控滑奏，`R` 键一键回放示例旋律。
- **上下分区的悬浮 HUD**：
  - **顶部控制栏（场景与视图）**：背景来源切换（默认星布谷地 / 自定义背景）、当前背景专属参数（本地背景图、网址、缩放、模糊），右侧集成琴键显隐、主题切换（自动 / 浅色 / 深色）、全屏与隐藏控制栏。
  - **底部控制栏（曲谱与演奏）**：播放/暂停、停止、频谱条、曲谱选择（向上展开；无曲库时直接触发本地导入）、进度条与时间、倍速调节（`0.25x`–`2.00x`）、导入谱面与按键特效皮肤切换，上方附带实时歌词横幅。
  - 鼠标长时间未悬停在控制栏上时自动淡出隐藏，移动鼠标即可重新呼出。
- **JSON / MIDI 自动演奏（双算法可切换）**：
  - 将 `.json` / `.mid` / `.midi` 乐谱放入 `data/songs/` 即可自动被曲库扫描加载，也支持在网页中点击导入或直接拖入窗口。
  - 底部控制栏支持实时切换 **智能人声（推荐）**（主旋律识别、人声优先/空窗伴奏、分段移调）与 **经典全局**（全轨合并 Skyline、全曲单一全局移调）两种 MIDI 转谱算法，切换后自动按当前进度重解析。
- **按键特效皮肤与下落谱面（内置静思浮梦）**：
  - 内置「默认水波纹」与「静思浮梦」双皮肤，可在底部控制栏一键切换并自动记忆选择，也可通过 `config.json` 的 `defaultSkin` 指定默认皮肤。
  - **静思浮梦皮肤**完整移植并针对 Web 优化自 `better-petit-planet` 主项目：包含七轨下落音符（单键 / 长按双贴图）、翠绿长按光柱、和弦同步丝带、10 层长按持续粒子以及 64 帧 60fps 点击炸开序列帧图集（WebP 压缩优化 + `ImageBitmap` 预解码 + 空闲自动休眠）。
  - 可通过 `window.fluteEffects.registerSkin({ id, name, onActivate, onDeactivate, onHit, onRelease })` 继续扩展更多自定义皮肤。
- **配置文件自定义**：
  - 可复制 `config.example.json` 为 `config.json` 自定义默认背景、主题、演奏倍速、默认特效皮肤与琴键显隐；`config.json` 已加入 `.gitignore`，不会提交到仓库。

## 快捷键

| 按键 | 功能 |
| --- | --- |
| `A` `S` `D` `F` `J` `K` `L` | 演奏 Do – Ti（C5 – B5） |
| `R` | 播放 / 停止示例旋律 |
| `B` | 选择本地背景图片或视频 |
| `H` | 显示 / 隐藏悬浮控制栏 |
| `Esc` | 关闭当前展开的弹出菜单 |

## 目录结构

```text
music_play/
├── index.html
├── favicon.svg
├── LICENSE
├── config.example.json   # 标准配置模板（复制为 config.json 自定义）
├── package.json
├── server/
│   └── index.ts          # ElysiaJS 后端（可选；静态托管 + 配置/曲库/解析/皮肤 API）
├── data/
│   └── songs/            # 曲谱目录（内置 3 首公开示例 JSON + index.json 静态清单）
├── assets/
│   ├── C5.wav ... B5.wav # 竖笛短音采样
│   ├── sustain/          # 竖笛长按延音循环采样
│   └── skins/dream/     # 静思浮梦皮肤贴图与 64 帧 WebP 击打炸开图集
└── src/
    ├── styles/
    │   ├── instrument.css
    │   └── hud.css
    └── js/
        ├── config.js
        ├── providers.js
        ├── score-parser.js   # JSON / MIDI 通用解析器（浏览器 & Bun 双端）
        ├── effects.js        # 可扩展按键特效皮肤注册表
        ├── dream-skin.js    # 静思浮梦皮肤 Canvas 2D 渲染器（下落音符/光柱/粒子/击打炸开）
        ├── instrument.js     # Web Audio 竖笛发声引擎
        ├── auto-player.js    # 自动演奏调度器与底部控制栏联动
        └── app.js            # 背景切换、配置加载与顶部控制栏管理
```

## 本地运行（ElysiaJS + Bun）

```bash
bun install
bun run dev     # 开发模式（热重载）
# 或
bun run start   # 生产启动，默认监听 http://localhost:3000（支持 PORT 环境变量）
```

## 后端 API

| 路由 | 说明 |
| --- | --- |
| `GET /api/health` | 服务健康检查 |
| `GET /api/config` | 读取合并后的运行时配置（`config.example.json` + 本地 `config.json`） |
| `GET /api/songs` | 扫描并返回 `data/songs/` 中的曲谱列表 |
| `GET /api/songs/:id` | 获取并解析指定曲谱（支持 JSON 与 MIDI） |
| `POST /api/parse` | 解析上传的 `.json` / `.mid` / `.midi` 文件 |
| `GET /api/midi/algorithms` | 获取可用的 MIDI 转谱算法列表（`adaptive` / `classic`） |
| `GET /api/skins` | 获取已注册的特效皮肤清单（`default` / `dream`） |

## 开源协议与免责声明

本项目代码基于 [MIT License](LICENSE) 开源，仅供个人学习与非商业粉丝二创交流使用。游戏相关音画素材及示例曲谱原曲版权归各自版权方所有。
