# 星布谷地 · 竖笛 (Petit Planet Flute)

基于 Web Audio API 的《星布谷地》七音竖笛网页演奏器，集成 **ElysiaJS (Bun)** 后端、**JSON / MIDI 自动演奏引擎**（与 `better-petit-planet` 主项目乐谱格式完全兼容）、毛玻璃悬浮 HUD 以及可扩展的按键特效皮肤架构。

## 功能特性

- **七音竖笛演奏**：支持键盘（`A` `S` `D` `F` `J` `K` `L`）及鼠标/触控滑奏，`R` 键一键回放示例旋律。
- **JSON / MIDI 自动演奏**：
  - 内置 11 首与 `better-petit-planet` 同步的竖笛 JSON 曲库，开箱即播。
  - 支持导入或直接拖入本地 `.json` / `.mid` / `.midi` 乐谱文件；MIDI 解析对齐主项目 `MidiScoreParser` 规则（忽略打击乐通道 9、自动移调至 C 大调、黑键就近吸附、7 键映射与多拍速处理）。
  - 顶部控制岛提供播放/暂停、停止与动态频谱条；底部控制栏提供曲库选择、导入谱子、进度条拖拽跳转、倍速调节（`0.25x`–`2.00x`）以及实时歌词横幅。
- **可扩展按键特效皮肤架构**：
  - 内置 `window.fluteEffects` 皮肤注册表（默认启用「默认波纹」皮肤），自动响应手动演奏与自动演奏的按下/松开事件。
  - 后续可直接通过 `window.fluteEffects.registerSkin({ id, name, onHit, onRelease })` 接入自定义点击/落键皮肤（如静思浮梦点击特效皮肤等），无需改动演奏核心代码。
- **背景与 HUD 体验**：
  - 默认加载《星布谷地》官网动态背景，同时支持自定义图片/视频/网页背景（拖拽导入、缩放、实时模糊）。
  - Azur 动态壁纸前端入口已在代码与配置中注释保留，按需可随时恢复。
  - 鼠标长时间未悬停在控制栏上时自动淡出隐藏，移动鼠标即可重新呼出。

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
├── package.json
├── server/
│   └── index.ts          # ElysiaJS 后端（静态托管 + 曲库/解析/皮肤 API）
├── data/
│   └── songs/            # 内置 11 首竖笛 JSON 曲谱
├── assets/
│   ├── C5.wav ... B5.wav
│   └── note-bank.js
└── src/
    ├── styles/
    │   ├── instrument.css
    │   └── hud.css
    └── js/
        ├── config.js
        ├── providers.js
        ├── score-parser.js   # JSON / MIDI 通用解析器（浏览器 & Bun 双端）
        ├── effects.js        # 可扩展按键特效皮肤注册表
        ├── instrument.js     # Web Audio 竖笛发声引擎
        ├── auto-player.js    # 自动演奏调度器与 HUD 联动
        └── app.js            # 背景切换与 HUD 状态管理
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
| `GET /api/songs` | 获取内置曲库列表 |
| `GET /api/songs/:id` | 获取并解析指定内置曲谱 |
| `POST /api/parse` | 解析上传的 `.json` / `.mid` / `.midi` 文件 |
| `GET /api/skins` | 获取已注册的特效皮肤清单（预留扩展接口） |
