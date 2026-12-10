import { Elysia } from "elysia";
import { readdir, readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import "../src/js/score-parser.js";

const ROOT_DIR = resolve(import.meta.dir, "..");
const SONGS_DIR = join(ROOT_DIR, "data", "songs");
const CONFIG_EXAMPLE_PATH = join(ROOT_DIR, "config.example.json");
const CONFIG_LOCAL_PATH = join(ROOT_DIR, "config.json");
const PORT = Number(process.env.PORT || 3000);

const FALLBACK_CONFIG = {
  defaultSource: "planet",
  defaultTheme: "system",
  defaultSpeed: 1.0,
  defaultSkin: "default",
  defaultMidiAlgorithm: "adaptive",
  showKeys: true,
};

async function readJsonSafe(filePath: string): Promise<Record<string, unknown> | null> {
  try {
    const raw = await readFile(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function loadAppConfig() {
  const base = (await readJsonSafe(CONFIG_EXAMPLE_PATH)) ?? {};
  const local = (await readJsonSafe(CONFIG_LOCAL_PATH)) ?? {};
  const merged = { ...FALLBACK_CONFIG, ...base, ...local };
  return {
    defaultSource: typeof merged.defaultSource === "string" ? merged.defaultSource : "planet",
    defaultTheme: typeof merged.defaultTheme === "string" ? merged.defaultTheme : "system",
    defaultSpeed: typeof merged.defaultSpeed === "number" && Number.isFinite(merged.defaultSpeed)
      ? Math.min(2.0, Math.max(0.25, merged.defaultSpeed))
      : 1.0,
    defaultSkin: typeof merged.defaultSkin === "string" ? merged.defaultSkin : "default",
    defaultMidiAlgorithm: parser.normalizeMidiAlgorithm(merged.defaultMidiAlgorithm, "adaptive"),
    showKeys: typeof merged.showKeys === "boolean" ? merged.showKeys : true,
    // Hidden feature flag: only enabled when explicitly set to true in config.json
    enableAzur: merged.enableAzur === true,
  };
}

type ScoreParserApi = {
  parseJsonScore: (input: string | object, fileName?: string) => any;
  parseMidiBytes: (buffer: Uint8Array, fileName?: string, options?: Record<string, unknown>) => any;
  MIDI_ALGORITHMS: Array<{ id: string; name: string; label: string; description: string }>;
  normalizeMidiAlgorithm: (raw: unknown, fallback?: string) => string;
};

const parser = (globalThis as unknown as { ScoreParser: ScoreParserApi }).ScoreParser;

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wav": "audio/wav",
  ".webp": "image/webp",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".mid": "audio/midi",
  ".midi": "audio/midi",
};

async function listBuiltInSongs(algorithm?: string) {
  let entries: string[] = [];
  try {
    entries = await readdir(SONGS_DIR);
  } catch {
    return [];
  }

  const resolvedAlgo = parser.normalizeMidiAlgorithm(algorithm, "adaptive");
  const songs = [];
  for (const name of entries.sort()) {
    if (name.toLowerCase() === "index.json") continue;
    const ext = extname(name).toLowerCase();
    if (![".json", ".mid", ".midi"].includes(ext)) continue;
    const id = name.slice(0, -ext.length);
    try {
      const fullPath = join(SONGS_DIR, name);
      let timeline;
      if (ext === ".json") {
        const text = await readFile(fullPath, "utf8");
        timeline = parser.parseJsonScore(text, name);
      } else {
        const bytes = new Uint8Array(await readFile(fullPath));
        timeline = parser.parseMidiBytes(bytes, name, { algorithm: resolvedAlgo });
      }
      songs.push({
        id,
        fileName: name,
        format: ext.slice(1),
        title: timeline.metadata.title,
        artist: timeline.metadata.artist,
        bpm: timeline.metadata.bpm,
        key: timeline.metadata.key,
        instrument: timeline.metadata.instrument,
        noteCount: timeline.noteCount,
        totalDurationMs: timeline.totalDurationMs,
        midiStats: timeline.metadata.midiStats ?? null,
      });
    } catch (error) {
      console.warn(`[songs] skipped ${name}:`, error);
    }
  }
  return songs;
}

async function loadSongById(rawId: string, algorithm?: string) {
  let id = rawId;
  try {
    id = decodeURIComponent(rawId);
  } catch {
    return null;
  }
  if (!id || id.includes("/") || id.includes("\\") || id.includes("..")) return null;
  const entries = await readdir(SONGS_DIR).catch(() => []);
  const matched = entries.find(name => {
    if (name.toLowerCase() === "index.json") return false;
    const ext = extname(name).toLowerCase();
    return [".json", ".mid", ".midi"].includes(ext) && name.slice(0, -ext.length) === id;
  });
  if (!matched) return null;

  const fullPath = join(SONGS_DIR, matched);
  const ext = extname(matched).toLowerCase();
  if (ext === ".json") {
    return parser.parseJsonScore(await readFile(fullPath, "utf8"), matched);
  }
  const resolvedAlgo = parser.normalizeMidiAlgorithm(algorithm, "adaptive");
  return parser.parseMidiBytes(new Uint8Array(await readFile(fullPath)), matched, { algorithm: resolvedAlgo });
}

function resolveStaticPath(reqPath: string) {
  const clean = decodeURIComponent(reqPath.split("?")[0]);
  const relative = clean === "/" ? "index.html" : clean.replace(/^\/+/, "");
  const full = resolve(ROOT_DIR, relative);
  if (!full.startsWith(ROOT_DIR)) return null;
  // Never expose server source or git metadata over HTTP
  if (relative.startsWith(".git") || relative.startsWith("server") || relative.startsWith("node_modules")) {
    return null;
  }
  return full;
}

const app = new Elysia()
  .get("/api/health", () => ({ ok: true, service: "petit-planet-music-play", runtime: "bun+elysia" }))
  .get("/api/config", async () => loadAppConfig())
  .get("/api/midi/algorithms", async () => {
    const cfg = await loadAppConfig();
    return {
      default: cfg.defaultMidiAlgorithm,
      algorithms: parser.MIDI_ALGORITHMS,
    };
  })
  .get("/api/songs", async ({ query, request }) => {
    const cfg = await loadAppConfig();
    const rawAlgo = query.algorithm ?? new URL(request.url).searchParams.get("algorithm");
    const algorithm = parser.normalizeMidiAlgorithm(rawAlgo, cfg.defaultMidiAlgorithm);
    const songs = await listBuiltInSongs(algorithm);
    return { algorithm, songs };
  })
  .get("/api/songs/:id", async ({ params, query, request, set }) => {
    const cfg = await loadAppConfig();
    const rawAlgo = query.algorithm ?? new URL(request.url).searchParams.get("algorithm");
    const algorithm = parser.normalizeMidiAlgorithm(rawAlgo, cfg.defaultMidiAlgorithm);
    const timeline = await loadSongById(params.id, algorithm);
    if (!timeline) {
      set.status = 404;
      return { error: "曲谱不存在" };
    }
    return timeline;
  })
  .post("/api/parse", async ({ request, query, set }) => {
    try {
      const form = await request.formData();
      const file = form.get("file");
      if (!(file instanceof File)) {
        set.status = 400;
        return { error: "请上传 .json / .mid / .midi 文件" };
      }
      const ext = extname(file.name).toLowerCase();
      if (ext === ".json") {
        return parser.parseJsonScore(await file.text(), file.name);
      }
      if (ext === ".mid" || ext === ".midi") {
        const cfg = await loadAppConfig();
        const rawAlgo = form.get("algorithm") ?? query.algorithm ?? new URL(request.url).searchParams.get("algorithm");
        const algorithm = parser.normalizeMidiAlgorithm(rawAlgo, cfg.defaultMidiAlgorithm);
        const bytes = new Uint8Array(await file.arrayBuffer());
        return parser.parseMidiBytes(bytes, file.name, { algorithm });
      }
      set.status = 400;
      return { error: "不支持的文件格式，仅支持 .json / .mid / .midi" };
    } catch (error) {
      set.status = 400;
      return { error: error instanceof Error ? error.message : "曲谱解析失败" };
    }
  })
  .get("/api/skins", () => ({
    active: "default",
    skins: [
      { id: "default", name: "默认水波纹", builtIn: true },
      { id: "dream", name: "静思浮梦", builtIn: true },
    ],
  }))
  .get("/*", async ({ path, set }) => {
    const full = resolveStaticPath(path);
    if (!full) {
      set.status = 403;
      return "Forbidden";
    }
    const file = Bun.file(full);
    if (!(await file.exists())) {
      set.status = 404;
      return "Not Found";
    }
    const ext = extname(full).toLowerCase();
    set.headers["content-type"] = MIME_TYPES[ext] || "application/octet-stream";
    if (path.startsWith("/assets/skins/")) {
      set.headers["cache-control"] = "public, max-age=86400";
    }
    return file;
  })
  .listen(PORT);

console.log(`Petit Planet Music Play (ElysiaJS) running at http://localhost:${app.server?.port}`);
