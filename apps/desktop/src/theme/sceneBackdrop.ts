import { Storage } from "nsh";
import {
  clampSceneBackdropScrimOpacity,
  SCENE_BACKDROP_SCRIM_DEFAULT,
  SCENE_BACKDROP_SCRIM_MAX,
  SCENE_BACKDROP_SCRIM_MIN,
} from "../../../../packages/shared/src/theme-tokens";
import { resolveLocalImageSrc } from "../client/localFs";
import type { NordPalette, ThemeMode } from "./nord";

export {
  clampSceneBackdropScrimOpacity,
  SCENE_BACKDROP_SCRIM_DEFAULT,
  SCENE_BACKDROP_SCRIM_MAX,
  SCENE_BACKDROP_SCRIM_MIN,
};

export type SceneBackdropMode = "home" | "chat";

export interface SceneBackdropConfig {
  /** Master switch. Strictly `false` by default for fresh installs and upgrades. */
  enabled: boolean;
  /** Home / empty welcome state image (local file path, `file:///`, URL, or data URI). */
  homeImage: string;
  /** Chat message stream image (optional; falls back to `homeImage` when empty). */
  chatImage: string;
  /** Adaptive overlay scrim opacity in `[0.3, 0.9]`. */
  scrimOpacity: number;
}

export const SCENE_BACKDROP_STORAGE_KEY = "anna.theme.sceneBackdrop.v1";
export const SCENE_BACKDROP_SCRIM_PERCENT_MIN = 35;
export const SCENE_BACKDROP_SCRIM_PERCENT_MAX = 85;
export const SCENE_BACKDROP_SCRIM_PRESETS = [35, 50, 68, 85] as const;

export const DEFAULT_SCENE_BACKDROP_CONFIG: Readonly<SceneBackdropConfig> = Object.freeze({
  enabled: false,
  homeImage: "",
  chatImage: "",
  scrimOpacity: SCENE_BACKDROP_SCRIM_DEFAULT,
});

// ============================================================================
// Built-in Minimalist Ambient SVG Presets (zero external files, instant preview)
// ============================================================================

function svgToDataUri(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.trim())}`;
}

const PRESET_MIST_HOME_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#2E3440"/>
      <stop offset="52%" stop-color="#3B4252"/>
      <stop offset="100%" stop-color="#434C5E"/>
    </linearGradient>
    <radialGradient id="g1" cx="22%" cy="28%" r="48%">
      <stop offset="0%" stop-color="#88C0D0" stop-opacity="0.34"/>
      <stop offset="100%" stop-color="#88C0D0" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="g2" cx="78%" cy="72%" r="52%">
      <stop offset="0%" stop-color="#81A1C1" stop-opacity="0.28"/>
      <stop offset="100%" stop-color="#81A1C1" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1600" height="900" fill="url(#bg)"/>
  <rect width="1600" height="900" fill="url(#g1)"/>
  <rect width="1600" height="900" fill="url(#g2)"/>
  <path d="M0 640 C 320 560, 560 720, 920 620 C 1220 536, 1410 610, 1600 570 L 1600 900 L 0 900 Z" fill="#272C36" fill-opacity="0.48"/>
  <path d="M0 730 C 360 660, 700 790, 1080 695 C 1320 635, 1480 690, 1600 665 L 1600 900 L 0 900 Z" fill="#242933" fill-opacity="0.62"/>
</svg>`;

const PRESET_MIST_CHAT_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#2E3440"/>
      <stop offset="100%" stop-color="#353B48"/>
    </linearGradient>
    <radialGradient id="g1" cx="85%" cy="18%" r="55%">
      <stop offset="0%" stop-color="#88C0D0" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="#88C0D0" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="g2" cx="15%" cy="88%" r="50%">
      <stop offset="0%" stop-color="#5E81AC" stop-opacity="0.2"/>
      <stop offset="100%" stop-color="#5E81AC" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1600" height="900" fill="url(#bg)"/>
  <rect width="1600" height="900" fill="url(#g1)"/>
  <rect width="1600" height="900" fill="url(#g2)"/>
</svg>`;

const PRESET_CONTOUR_HOME_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#2A3038"/>
      <stop offset="55%" stop-color="#343D46"/>
      <stop offset="100%" stop-color="#2B3635"/>
    </linearGradient>
    <radialGradient id="glow" cx="72%" cy="32%" r="52%">
      <stop offset="0%" stop-color="#A3BE8C" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="#A3BE8C" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1600" height="900" fill="url(#bg)"/>
  <rect width="1600" height="900" fill="url(#glow)"/>
  <g fill="none" stroke="#D8DEE9" stroke-opacity="0.11" stroke-width="1.5">
    <path d="M-80 260 C 260 120, 560 400, 920 210 C 1220 55, 1460 180, 1680 120"/>
    <path d="M-80 350 C 280 200, 580 490, 950 290 C 1250 130, 1470 250, 1680 200"/>
    <path d="M-80 440 C 300 280, 610 570, 980 380 C 1270 220, 1480 340, 1680 290"/>
    <path d="M-80 540 C 320 370, 640 660, 1010 470 C 1290 315, 1490 430, 1680 390"/>
    <path d="M-80 650 C 340 470, 680 750, 1040 570 C 1320 425, 1500 530, 1680 490"/>
  </g>
</svg>`;

const PRESET_CONTOUR_CHAT_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#292F36"/>
      <stop offset="100%" stop-color="#2E3739"/>
    </linearGradient>
    <radialGradient id="glow" cx="20%" cy="22%" r="48%">
      <stop offset="0%" stop-color="#A3BE8C" stop-opacity="0.16"/>
      <stop offset="100%" stop-color="#A3BE8C" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1600" height="900" fill="url(#bg)"/>
  <rect width="1600" height="900" fill="url(#glow)"/>
  <g fill="none" stroke="#D8DEE9" stroke-opacity="0.06" stroke-width="1.2">
    <path d="M-60 690 C 320 560, 740 790, 1180 620 C 1400 535, 1540 590, 1660 560"/>
    <path d="M-60 760 C 340 630, 760 850, 1200 690 C 1420 605, 1560 660, 1660 630"/>
  </g>
</svg>`;

export interface SceneBackdropPreset {
  id: "mist" | "contour";
  homeImage: string;
  chatImage: string;
  scrimOpacity: number;
}

export const SCENE_BACKDROP_PRESETS: readonly SceneBackdropPreset[] = Object.freeze([
  Object.freeze({
    id: "mist",
    homeImage: svgToDataUri(PRESET_MIST_HOME_SVG),
    chatImage: svgToDataUri(PRESET_MIST_CHAT_SVG),
    scrimOpacity: 0.68,
  }),
  Object.freeze({
    id: "contour",
    homeImage: svgToDataUri(PRESET_CONTOUR_HOME_SVG),
    chatImage: svgToDataUri(PRESET_CONTOUR_CHAT_SVG),
    scrimOpacity: 0.72,
  }),
]);

export function sanitizeSceneBackdropImage(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/[\r\n\t\0]/.test(trimmed)) return "";
  if (/^(?:javascript|vbscript):/i.test(trimmed)) return "";
  return trimmed;
}

export function normalizeSceneBackdropConfig(
  input?: Partial<SceneBackdropConfig> | null,
): SceneBackdropConfig {
  return {
    enabled: Boolean(input?.enabled ?? DEFAULT_SCENE_BACKDROP_CONFIG.enabled),
    homeImage: sanitizeSceneBackdropImage(input?.homeImage),
    chatImage: sanitizeSceneBackdropImage(input?.chatImage),
    scrimOpacity:
      typeof input?.scrimOpacity === "number"
        ? clampSceneBackdropScrimOpacity(input.scrimOpacity)
        : DEFAULT_SCENE_BACKDROP_CONFIG.scrimOpacity,
  };
}

export function parseSceneBackdropConfig(raw: string | null | undefined): SceneBackdropConfig {
  if (typeof raw !== "string" || !raw.trim()) {
    return { ...DEFAULT_SCENE_BACKDROP_CONFIG };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<SceneBackdropConfig> | null;
    if (!parsed || typeof parsed !== "object") {
      return { ...DEFAULT_SCENE_BACKDROP_CONFIG };
    }
    return normalizeSceneBackdropConfig(parsed);
  } catch {
    return { ...DEFAULT_SCENE_BACKDROP_CONFIG };
  }
}

export function serializeSceneBackdropConfig(cfg: SceneBackdropConfig): string {
  return JSON.stringify(normalizeSceneBackdropConfig(cfg));
}

export function formatSceneBackdropScrimPercent(opacity: number): string {
  return `${Math.round(clampSceneBackdropScrimOpacity(opacity) * 100)}%`;
}

export function clampSceneBackdropScrimPercent(percent: number): number {
  if (!Number.isFinite(percent)) return Math.round(SCENE_BACKDROP_SCRIM_DEFAULT * 100);
  return Math.max(
    SCENE_BACKDROP_SCRIM_PERCENT_MIN,
    Math.min(SCENE_BACKDROP_SCRIM_PERCENT_MAX, Math.round(percent)),
  );
}

export function parseSceneBackdropScrimPercentInput(raw: string, fallbackPercent: number): number {
  const cleaned = raw.trim().replace(/%$/g, "").trim();
  if (!cleaned) return clampSceneBackdropScrimPercent(fallbackPercent);
  const parsed = Number.parseInt(cleaned, 10);
  if (!Number.isFinite(parsed)) return clampSceneBackdropScrimPercent(fallbackPercent);
  return clampSceneBackdropScrimPercent(parsed);
}

/**
 * Resolves the raw configured image string for the given scene (`"home"` or `"chat"`).
 * When disabled returns `""`. For `"chat"`, falls back to `homeImage` if `chatImage` is empty.
 */
export function resolveSceneBackdropImage(
  cfg: SceneBackdropConfig,
  mode: SceneBackdropMode,
): string {
  if (!cfg.enabled) return "";
  const home = sanitizeSceneBackdropImage(cfg.homeImage);
  if (mode === "home") return home;
  const chat = sanitizeSceneBackdropImage(cfg.chatImage);
  return chat || home;
}

export function isSceneBackdropActive(
  cfg: SceneBackdropConfig,
  mode: SceneBackdropMode,
): boolean {
  return resolveSceneBackdropImage(cfg, mode).length > 0;
}

/**
 * Resolves a local file path, `file:///` URI, HTTPS URL, or `data:` URI into a native `<Image src>`.
 */
export function resolveSceneBackdropSrc(raw: string): string {
  const cleaned = sanitizeSceneBackdropImage(raw);
  if (!cleaned) return "";
  return resolveLocalImageSrc(cleaned);
}

/**
 * Computes the adaptive scrim overlay color keeping text crisp across both light & dark themes.
 * - Dark mode: `rgba(18, 21, 24, scrimOpacity)`
 * - Light mode: `rgba(244, 246, 248, scrimOpacity)`
 */
export function resolveSceneBackdropScrimColor(
  themeMode: ThemeMode,
  scrimOpacity: number,
): string {
  const alpha = clampSceneBackdropScrimOpacity(scrimOpacity);
  return themeMode === "light"
    ? `rgba(244, 246, 248, ${alpha})`
    : `rgba(18, 21, 24, ${alpha})`;
}

/**
 * Returns a gently translucent surface fill for floating composer cards when scene backdrop is active.
 */
export function resolveSceneBackdropComposerBg(palette: NordPalette): string {
  const hex = (palette.mode === "light" ? palette.bgFloatingPane : palette.bgElevated)
    .trim()
    .replace(/^#/, "");
  const alpha = palette.mode === "light" ? 0.84 : 0.8;
  if (/^[0-9a-fA-F]{6}$/.test(hex)) {
    const r = Number.parseInt(hex.slice(0, 2), 16);
    const g = Number.parseInt(hex.slice(2, 4), 16);
    const b = Number.parseInt(hex.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  return palette.mode === "light"
    ? `rgba(255, 255, 255, ${alpha})`
    : `rgba(46, 52, 64, ${alpha})`;
}

export function matchSceneBackdropPreset(
  cfg: SceneBackdropConfig,
): SceneBackdropPreset["id"] | null {
  for (const preset of SCENE_BACKDROP_PRESETS) {
    if (cfg.homeImage === preset.homeImage && (cfg.chatImage === preset.chatImage || !cfg.chatImage)) {
      return preset.id;
    }
  }
  return null;
}

export function summarizeSceneBackdropPath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("data:image/svg+xml")) {
    const preset = SCENE_BACKDROP_PRESETS.find(
      (p) => p.homeImage === trimmed || p.chatImage === trimmed,
    );
    if (preset) return `preset:${preset.id}`;
    return "data:image/svg+xml";
  }
  if (trimmed.startsWith("data:")) {
    return trimmed.slice(0, 40) + "…";
  }
  return trimmed;
}

function getLocalStorageSafe(): {
  getItem?: (k: string) => string | null;
  setItem?: (k: string, v: string) => void;
} | null {
  try {
    const ls = (
      globalThis as unknown as {
        localStorage?: {
          getItem?: (k: string) => string | null;
          setItem?: (k: string, v: string) => void;
        };
      }
    ).localStorage;
    return ls ?? null;
  } catch {
    return null;
  }
}

export function readCachedSceneBackdropConfig(): SceneBackdropConfig {
  try {
    const raw = getLocalStorageSafe()?.getItem?.(SCENE_BACKDROP_STORAGE_KEY);
    return parseSceneBackdropConfig(raw);
  } catch {
    return { ...DEFAULT_SCENE_BACKDROP_CONFIG };
  }
}

export async function hydrateSceneBackdropConfig(): Promise<SceneBackdropConfig> {
  try {
    const saved = await Storage.getItem(SCENE_BACKDROP_STORAGE_KEY);
    if (typeof saved === "string" && saved.trim()) {
      const parsed = parseSceneBackdropConfig(saved);
      try {
        // Skip mirroring very large inline data URIs into localStorage.
        const serialized = serializeSceneBackdropConfig(parsed);
        if (serialized.length <= 256 * 1024) {
          getLocalStorageSafe()?.setItem?.(SCENE_BACKDROP_STORAGE_KEY, serialized);
        }
      } catch {
        // ignore
      }
      return parsed;
    }
  } catch {
    // ignore storage read errors in non-persistent test runtimes
  }
  return readCachedSceneBackdropConfig();
}

export function persistSceneBackdropConfig(cfg: SceneBackdropConfig): void {
  const serialized = serializeSceneBackdropConfig(cfg);
  try {
    if (serialized.length <= 256 * 1024) {
      getLocalStorageSafe()?.setItem?.(SCENE_BACKDROP_STORAGE_KEY, serialized);
    }
  } catch {
    // ignore
  }
  try {
    void Storage.setItem(SCENE_BACKDROP_STORAGE_KEY, serialized).catch(() => {});
  } catch {
    // ignore
  }
}

const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Converts raw image bytes into a persistent `data:<mime>;base64,...` URI (QuickJS/nsh safe). */
export function encodeImageBytesToDataUrl(bytes: Uint8Array, mimeType: string): string {
  const parts: string[] = [];
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i]!;
    const b1 = i + 1 < len ? bytes[i + 1]! : 0;
    const b2 = i + 2 < len ? bytes[i + 2]! : 0;
    const tri = (b0 << 16) | (b1 << 8) | b2;
    parts.push(
      BASE64_CHARS[(tri >>> 18) & 63]! +
        BASE64_CHARS[(tri >>> 12) & 63]! +
        (i + 1 < len ? BASE64_CHARS[(tri >>> 6) & 63]! : "=") +
        (i + 2 < len ? BASE64_CHARS[tri & 63]! : "="),
    );
  }
  const safeMime = mimeType.trim() || "image/png";
  return `data:${safeMime};base64,${parts.join("")}`;
}

export const SCENE_BACKDROP_MAX_PICK_BYTES = 4 * 1024 * 1024;

