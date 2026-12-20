import { Image } from "nsh";

export type FileTypeKind =
  | "ts"
  | "js"
  | "json"
  | "markdown"
  | "html"
  | "css"
  | "svg"
  | "image"
  | "video"
  | "audio"
  | "shell"
  | "sql"
  | "rust"
  | "python"
  | "go"
  | "config"
  | "generic";

const EXT_TO_KIND: Record<string, FileTypeKind> = {
  ts: "ts",
  tsx: "ts",
  mts: "ts",
  cts: "ts",
  js: "js",
  jsx: "js",
  mjs: "js",
  cjs: "js",
  json: "json",
  jsonc: "json",
  json5: "json",
  md: "markdown",
  mdx: "markdown",
  markdown: "markdown",
  html: "html",
  htm: "html",
  xml: "html",
  css: "css",
  scss: "css",
  sass: "css",
  less: "css",
  svg: "svg",
  png: "image",
  jpg: "image",
  jpeg: "image",
  webp: "image",
  gif: "image",
  bmp: "image",
  ico: "image",
  heic: "image",
  mp4: "video",
  webm: "video",
  mov: "video",
  m4v: "video",
  mp3: "audio",
  wav: "audio",
  m4a: "audio",
  ogg: "audio",
  flac: "audio",
  aac: "audio",
  opus: "audio",
  wma: "audio",
  aif: "audio",
  aiff: "audio",
  ps1: "shell",
  psm1: "shell",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  cmd: "shell",
  bat: "shell",
  sql: "sql",
  sqlite: "sql",
  sqlite3: "sql",
  db: "sql",
  rs: "rust",
  py: "python",
  pyi: "python",
  go: "go",
  yml: "config",
  yaml: "config",
  toml: "config",
  ini: "config",
  env: "config",
  cfg: "config",
  conf: "config",
};

/** Maps a local file path or filename to a canonical file type icon category. */
export function resolveFileTypeKind(pathOrName: string): FileTypeKind {
  const clean = pathOrName.trim().split(/[?#]/)[0] ?? "";
  const base = clean.split(/[\\/]/).pop() ?? clean;
  const lower = base.toLowerCase();
  if (lower === ".env" || lower.startsWith(".env.")) return "config";
  const dot = lower.lastIndexOf(".");
  if (dot < 0 || dot === lower.length - 1) return "generic";
  const ext = lower.slice(dot + 1);
  return EXT_TO_KIND[ext] ?? "generic";
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin);
}

// Every icon is drawn on a 16-unit grid and shown at 16px, so one unit is one device pixel at
// 100% scale. The TS / JS badges keep edges on whole units and 1-unit strokes on half-unit
// centres; shown at any other size (13px before) their edges and letters fall between pixels.
function buildFileTypeSvg(kind: FileTypeKind, fallbackColor: string): string {
  switch (kind) {
    case "ts":
      return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none"><rect x="1" y="1" width="14" height="14" rx="2" fill="#3178C6"/><path d="M3 6.5H8M5.5 7V13" stroke="#FFFFFF" stroke-width="1"/><path d="M13 6.5H10.5Q9.5 6.5 9.5 7.5V8.5Q9.5 9.5 10.5 9.5H11.5Q12.5 9.5 12.5 10.5V11.5Q12.5 12.5 11.5 12.5H9" stroke="#FFFFFF" stroke-width="1"/></svg>`;
    case "js":
      return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none"><rect x="1" y="1" width="14" height="14" rx="2" fill="#E0B42B"/><path d="M6.5 6V11.5Q6.5 12.5 5.5 12.5H4.5Q3.5 12.5 3.5 11.5V11" stroke="#1E232C" stroke-width="1"/><path d="M13 6.5H10.5Q9.5 6.5 9.5 7.5V8.5Q9.5 9.5 10.5 9.5H11.5Q12.5 9.5 12.5 10.5V11.5Q12.5 12.5 11.5 12.5H9" stroke="#1E232C" stroke-width="1"/></svg>`;
    case "json":
      return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M5.6 3.2C4.4 3.2 4 3.8 4 4.8V6.4C4 7.3 3.4 7.8 2.6 8C3.4 8.2 4 8.7 4 9.6V11.2C4 12.2 4.4 12.8 5.6 12.8" stroke="#D99452" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M10.4 3.2C11.6 3.2 12 3.8 12 4.8V6.4C12 7.3 12.6 7.8 13.4 8C12.6 8.2 12 8.7 12 9.6V11.2C12 12.2 11.6 12.8 10.4 12.8" stroke="#D99452" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><circle cx="8" cy="6.2" r="0.9" fill="#D99452"/><circle cx="8" cy="9.8" r="0.9" fill="#D99452"/></svg>`;
    case "markdown":
      return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none"><rect x="1.5" y="3" width="13" height="10" rx="1.2" stroke="#6BB0C9" stroke-width="1.35"/><path d="M3.8 10.4V5.6L5.8 8L7.8 5.6V10.4" stroke="#6BB0C9" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/><path d="M11.2 5.7V10.2M9.6 8.7L11.2 10.3L12.8 8.7" stroke="#6BB0C9" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    case "html":
      return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M5.4 4.8L2.2 8L5.4 11.2" stroke="#D86B43" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M10.6 4.8L13.8 8L10.6 11.2" stroke="#D86B43" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M9.1 3.6L6.9 12.4" stroke="#D86B43" stroke-width="1.4" stroke-linecap="round"/></svg>`;
    case "css":
      return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M6.2 2.8L4.8 13.2M11.2 2.8L9.8 13.2M3 6H13.2M2.6 10H12.8" stroke="#5396D4" stroke-width="1.45" stroke-linecap="round"/></svg>`;
    case "svg":
      return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M8 2.4L13.2 8L8 13.6L2.8 8L8 2.4Z" stroke="#C07FA8" stroke-width="1.35" stroke-linejoin="round"/><circle cx="8" cy="8" r="1.7" fill="#C07FA8"/></svg>`;
    case "image":
      return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none"><rect x="2" y="2.5" width="12" height="11" rx="1.2" stroke="#A682B8" stroke-width="1.35"/><circle cx="5.6" cy="6" r="1.15" fill="#A682B8"/><path d="M2.6 11.8L6.2 8.4L8.8 10.8L10.9 8.9L13.4 11.8" stroke="#A682B8" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    case "video":
      return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none"><rect x="1.8" y="3" width="12.4" height="10" rx="1.5" stroke="#5E81AC" stroke-width="1.35"/><polygon points="6.6,5.6 11.2,8 6.6,10.4" fill="#5E81AC"/></svg>`;
    case "audio":
      return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M3 9.5V6.5M5.5 11.5V4.5M8 13V3M10.5 11V5M13 9.5V6.5" stroke="#88C0D0" stroke-width="1.5" stroke-linecap="round"/></svg>`;
    case "shell":
      return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none"><rect x="1.8" y="2.6" width="12.4" height="10.8" rx="1.2" stroke="#6EB47A" stroke-width="1.35"/><path d="M4.4 6.1L6.9 8.2L4.4 10.3" stroke="#6EB47A" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/><path d="M8.3 10.4H11.6" stroke="#6EB47A" stroke-width="1.4" stroke-linecap="round"/></svg>`;
    case "sql":
      return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none"><ellipse cx="8" cy="4.2" rx="5" ry="2" stroke="#5EA9A9" stroke-width="1.35"/><path d="M3 4.2V11.8C3 12.9 5.2 13.8 8 13.8C10.8 13.8 13 12.9 13 11.8V4.2" stroke="#5EA9A9" stroke-width="1.35"/><path d="M3 8C3 9.1 5.2 10 8 10C10.8 10 13 9.1 13 8" stroke="#5EA9A9" stroke-width="1.25"/></svg>`;
    case "rust":
      return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="4.2" stroke="#CE6A44" stroke-width="1.5"/><circle cx="8" cy="8" r="1.4" fill="#CE6A44"/><path d="M8 1.8V3.4M8 12.6V14.2M1.8 8H3.4M12.6 8H14.2M3.6 3.6L4.8 4.8M11.2 11.2L12.4 12.4M12.4 3.6L11.2 4.8M4.8 11.2L3.6 12.4" stroke="#CE6A44" stroke-width="1.4" stroke-linecap="round"/></svg>`;
    case "python":
      return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M8 2.2C5.4 2.2 5.4 3.3 5.4 4.5V6H8.2V6.8H4.2C3 6.8 2.2 7.6 2.2 9.1C2.2 10.6 3 11.2 4.2 11.2H5.2V9.6C5.2 8.4 6.1 7.6 7.4 7.6H9.8C10.8 7.6 11.4 7 11.4 6V4.2C11.4 3 10.4 2.2 8 2.2Z" fill="#4B8BBE"/><path d="M8 13.8C10.6 13.8 10.6 12.7 10.6 11.5V10H7.8V9.2H11.8C13 9.2 13.8 8.4 13.8 6.9C13.8 5.4 13 4.8 11.8 4.8H10.8V6.4C10.8 7.6 9.9 8.4 8.6 8.4H6.2C5.2 8.4 4.6 9 4.6 10V11.8C4.6 13 5.6 13.8 8 13.8Z" fill="#E5B842"/><circle cx="6.8" cy="4.1" r="0.65" fill="#FFFFFF"/><circle cx="9.2" cy="11.9" r="0.65" fill="#1E232C"/></svg>`;
    case "go":
      return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M7.6 6.2C7.2 5.2 6.3 4.6 5.1 4.6C3.4 4.6 2.2 6 2.2 8C2.2 10 3.4 11.4 5.2 11.4C6.7 11.4 7.8 10.4 7.8 8.9V8.2H5.4" stroke="#00ADD8" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/><circle cx="11.6" cy="8" r="2.7" stroke="#00ADD8" stroke-width="1.45"/></svg>`;
    case "config":
      return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M2.5 4.5H13.5M2.5 8H13.5M2.5 11.5H13.5" stroke="#9488C4" stroke-width="1.35" stroke-linecap="round"/><circle cx="5.5" cy="4.5" r="1.4" fill="#9488C4"/><circle cx="10.5" cy="8" r="1.4" fill="#9488C4"/><circle cx="6.5" cy="11.5" r="1.4" fill="#9488C4"/></svg>`;
    case "generic":
    default:
      return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M3.5 2.2H9.6L12.6 5.2V13.8H3.5V2.2Z" stroke="${fallbackColor}" stroke-width="1.35" stroke-linejoin="round"/><path d="M9.4 2.2V5.4H12.6" stroke="${fallbackColor}" stroke-width="1.35" stroke-linejoin="round"/><path d="M5.6 8.3H10.4M5.6 10.9H9.1" stroke="${fallbackColor}" stroke-width="1.25" stroke-linecap="round"/></svg>`;
  }
}

const iconDataUrlCache = new Map<string, string>();

/** Returns a cached `data:image/svg+xml;base64,...` URI for the given file type kind. */
export function getFileTypeIconDataUrl(kind: FileTypeKind, fallbackColor = "#8C96A8"): string {
  const key = kind === "generic" ? `generic:${fallbackColor}` : kind;
  const cached = iconDataUrlCache.get(key);
  if (cached) return cached;
  const url = `data:image/svg+xml;base64,${utf8ToBase64(buildFileTypeSvg(kind, fallbackColor))}`;
  iconDataUrlCache.set(key, url);
  return url;
}

export interface FileTypeIconProps {
  path: string;
  size?: number;
  color?: string;
  testID?: string;
}

/** Minimalist 16px (pixel-grid) extension-aware file type icon for inline chat links. */
export function FileTypeIcon(props: FileTypeIconProps) {
  const size = () => Math.round(props.size ?? 16);
  const kind = () => resolveFileTypeKind(props.path);
  const src = () => getFileTypeIconDataUrl(kind(), props.color ?? "#8C96A8");
  return (
    <Image
      testID={props.testID ?? `file-type-icon-${kind()}`}
      src={src()}
      style={{
        width: size(),
        height: size(),
        objectFit: "contain",
        flexShrink: 0,
      }}
    />
  );
}
