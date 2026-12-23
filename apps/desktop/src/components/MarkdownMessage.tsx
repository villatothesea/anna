import {
  cleanup,
  Clipboard,
  computed,
  createMotion,
  Easing,
  effect,
  Image,
  openUrl,
  platform,
  Scroll,
  signal,
  Text,
  untracked,
  Video,
  View,
} from "nsh";
import type { ContextMenuEvent, ImageAsset, JSX } from "nsh";
import { TextView, Tooltip } from "nsh/base";
import type {
  TextViewBlock,
  TextViewCodeBlock,
  TextViewCustomNode,
  TextViewDocument,
  TextViewImage,
  TextViewInline,
  TextViewListItem,
  TextViewRef,
  TextViewStyles,
} from "nsh/base";
import { isAppMotionReduced } from "../theme/motion";
import annaIconPng from "../assets/anna-icon.png";
import annaLogoDark from "../assets/anna-logo-dark.svg";
import annaLogoLight from "../assets/anna-logo-light.svg";
import annaWordmarkDark from "../assets/anna-wordmark-dark.svg";
import annaWordmarkLight from "../assets/anna-wordmark-light.svg";
import type { AnnaStore } from "../client/annaClient";
import type { ImageLightboxItem } from "../client/types";
import {
  formatFileVersionToken,
  getCachedWorkspaceBasenames,
  indexWorkspaceBasenames,
  isHtmlFilePath,
  isImageFilePath,
  isRightPanePreviewableFile,
  isSkillMdFileName,
  isVideoFilePath,
  readLocalImageAsDataUrl,
  resolveLocalImageSrc,
  statLocalFileSignature,
  stripFileUriPath,
  type LocalFileSignature,
} from "../client/localFs";
import {
  DEFAULT_STREAM_PACER_CONFIG,
  type StreamRevealSlice,
} from "../client/streamPacer";
import {
  findHexColorSpans,
  matchExactHexColor,
  resolveHexColorChipStyle,
} from "../../../../packages/shared/src/hex-color";
import {
  extractMarkdownFrontmatter,
  type FrontmatterEntry,
  type FrontmatterValue,
  type ParsedMarkdownFrontmatter,
} from "../../../../packages/shared/src/markdown-frontmatter";
import {
  composeHierarchicalListMarker,
  extractExplicitMultilevelNumber,
  extractHeadingNumberPrefix,
  inferHierarchicalAncestorMarkers,
  MARKDOWN_MARKER_GAP_PX,
  preprocessExplicitMultilevelListMarkdown,
  resolveDynamicHierarchicalIndentPx,
  resolveNumberedMarkerEmphasis,
  resolveUnorderedBulletForDepth,
} from "../../../../packages/shared/src/markdown-numbering";
import { t, type Locale } from "../i18n";
import { HOVER_TRANSITION } from "../theme/motion";
import { FONT_MONO, FONT_SANS, hexToRgba, type NordPalette, type ThemeMode, TYPE_SCALE, fs, lh } from "../theme/nord";
import { openContextMenu, type ContextMenuEntry } from "./ContextMenu";
import { addImageToComposer } from "../client/composerBridge";
import { FileTypeIcon, resolveFileTypeKind } from "./FileTypeIcon";
import { SolarIcon } from "./Icons";
import { InlineCanvasCard, resolveInlineCanvasLanguage } from "./canvas/InlineCanvasCard";
import { InlineAudioCard, isAudioFilePath } from "./InlineAudioCard";
import { glideScroll } from "../theme/glideScroll";

// ============================================================================
// Pure Path, URL, Image & AST Helpers (exported for unit testing)
// ============================================================================

export const INLINE_IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|svg|ico)$/i;
export const INLINE_VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v)$/i;
export const INLINE_AUDIO_EXT_RE = /\.(mp3|wav|m4a|ogg|flac|aac|opus)$/i;

const KNOWN_FILE_EXT_RE =
  /\.(html?|pdf|md|mdx|markdown|png|jpe?g|webp|gif|bmp|svg|ico|mp4|webm|mov|m4v|mp3|wav|m4a|ogg|flac|aac|opus|tsx?|jsx?|mjs|cjs|json|toml|ya?ml|css|scss|less|txt|log|csv|xml|sql|sh|ps1|bat|cmd|py|rs|go|java|kt|swift|c|cpp|h|hpp|cs|docx?|xlsx?|pptx?|zip|tar|gz)$/i;

/** Common code / script / config extensions eligible for bare filename auto-linking when matched in the workspace. */
export const BARE_CODE_FILENAME_RE =
  /^(?:\.[A-Za-z0-9][A-Za-z0-9._-]*|[A-Za-z0-9_][A-Za-z0-9._-]*)\.(?:tsx|ts|jsx|js|mjs|cjs|ps1|rs|py|go|json|toml|md|mdx|css|scss|html|htm|sql|yaml|yml|sh|cmd|bat)$/i;

const BARE_CODE_PROSE_TOKEN_RE =
  /(?:\.[A-Za-z0-9][A-Za-z0-9._-]*|[A-Za-z0-9_][A-Za-z0-9._-]*)\.(?:tsx|ts|jsx|js|mjs|cjs|ps1|rs|py|go|json|toml|md|mdx|css|scss|html|htm|sql|yaml|yml|sh|cmd|bat)(?![A-Za-z0-9_.-])/gi;

const HAS_BARE_CODE_EXT_HINT_RE =
  /\.(?:tsx|ts|jsx|js|mjs|cjs|ps1|rs|py|go|json|toml|md|mdx|css|scss|html|htm|sql|yaml|yml|sh|cmd|bat)\b/i;

export function isBareCodeFilename(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes(" ") || /[\\/:]/.test(trimmed) || trimmed.startsWith("..")) {
    return false;
  }
  return BARE_CODE_FILENAME_RE.test(trimmed);
}

export function hasBareCodeFilenameCandidate(markdown: string): boolean {
  return HAS_BARE_CODE_EXT_HINT_RE.test(markdown);
}

const WIN_ABS_PATH_RE = /^[A-Za-z]:(?:\\|\/(?!\/))/;
const POSIX_ABS_PATH_RE = /^\/(?:Users|home|tmp|var|opt|etc|mnt|Volumes)\//;
const REL_PATH_RE = /^(?:\.\.?[\\/])?(?:[A-Za-z0-9_.-]+[\\/])+[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,10}$/;
const SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const URL_SCHEME_PREFIX_RE = /[A-Za-z][A-Za-z0-9+.-]*:\/\//i;

const TRAILING_PUNCT_RE = /[.,;:!?)\]}>。，；：！？、）】》]+$/;

const BARE_FILE_TOKEN_RE =
  /(file:\/\/\/[^\s<>()"'`[\]，。；：！？、（）【】《》]+)|([A-Za-z]:(?:\\|\/(?!\/))(?:[^\s<>|"?*`'",;()\[\]{}:，。；：！？、（）【】《》]+[\\/])*[^\s<>|"?*`'",;()\[\]{}:，。；：！？、（）【】《》]+\.[A-Za-z0-9]{1,10}(?::\d+(?::\d+|-\d+)?|#L?\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?)?)|((?:\.\.?[\\/])?(?:[A-Za-z0-9_.-]+[\\/])+[A-Za-z0-9_.-]+\.(?:png|jpe?g|webp|gif|bmp|svg|ico|mp4|webm|mov|m4v|mp3|wav|m4a|ogg|flac|aac))/gi;

export interface ExtractedInlineImage {
  path: string;
  label: string;
  ext: string;
}

export interface ExtractedInlineVideo {
  path: string;
  label: string;
  ext: string;
}

export interface ExtractedInlineAudio {
  path: string;
  label: string;
  ext: string;
}

export function isWebUrl(raw: string): boolean {
  return /^https?:\/\//i.test(raw.trim());
}

/**
 * Client-side quick filter mirroring daemon SSRF rules: returns true only for public `http(s)://`
 * URLs (skips `localhost`, loopback, RFC1918 private IPs, link-local, and single-label hosts).
 */
export function isResolvablePublicWebUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 4096 || !isWebUrl(trimmed)) return false;
  const hostMatch = /^https?:\/\/(?:[^/@]+@)?(\[[^\]]+\]|[^/:?#]+)/i.exec(trimmed);
  if (!hostMatch) return false;
  const rawHost = hostMatch[1]!.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!rawHost) return false;
  if (
    rawHost === "localhost" ||
    rawHost.endsWith(".localhost") ||
    rawHost.endsWith(".local") ||
    rawHost.endsWith(".internal") ||
    rawHost === "::1" ||
    rawHost === "::" ||
    rawHost.startsWith("fc") ||
    rawHost.startsWith("fd") ||
    rawHost.startsWith("fe8") ||
    rawHost.startsWith("fe9") ||
    rawHost.startsWith("fea") ||
    rawHost.startsWith("feb") ||
    rawHost.startsWith("::ffff:")
  ) {
    return false;
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(rawHost);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    ) {
      return false;
    }
    return true;
  }
  return rawHost.includes(".");
}

function normalizeBareUrlCompare(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

/**
 * Returns true when a web link's visible label is just the bare URL itself (e.g. an autolinked
 * `https://www.bilibili.com/video/BV...?spm_id_from=...`), never hijacking intentional custom
 * Markdown labels such as `[官方文档](https://example.com/docs)`.
 */
export function isBareWebLinkLabel(url: string, label: string): boolean {
  const normUrl = normalizeBareUrlCompare(url);
  const normLabel = normalizeBareUrlCompare(label);
  if (!normUrl || !normLabel) return false;
  if (normLabel === normUrl) return true;
  // Also handle autolinks where label omits scheme (e.g. `www.bilibili.com/...`)
  const strippedUrl = normUrl.replace(/^https?:\/\//i, "");
  return normLabel === strippedUrl;
}

export function truncateWebLinkTitle(raw: string, maxChars = 48): string {
  const clean = raw.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(8, maxChars - 1)).trimEnd()}…`;
}

export function isDataImageUrl(raw: string): boolean {
  return /^data:image\//i.test(raw.trim());
}

export function isImagePath(raw: string): boolean {
  return isImageFilePath(raw);
}

export function isVideoPath(raw: string): boolean {
  return isVideoFilePath(raw);
}

export function isAudioPath(raw: string): boolean {
  return isAudioFilePath(raw);
}

export function extLabelOf(raw: string): string {
  const clean = raw.trim().split(/[?#]/)[0] ?? "";
  const dot = clean.lastIndexOf(".");
  if (dot < 0 || dot === clean.length - 1) return "FILE";
  return clean.slice(dot + 1).toUpperCase();
}

export function baseNameOf(raw: string): string {
  const trimmed = raw.trim();
  const clean = /^https?:\/\//i.test(trimmed) ? (trimmed.split(/[?#]/)[0] ?? trimmed) : trimmed;
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? clean;
}

export interface ParsedLocalFileRef {
  /** Normalized OS path without `file://` prefix, `#fragment`, or `:line` suffix. */
  path: string;
  /** 1-based start line number when present (e.g. `#L10`, `#L10-L20`, `:42`). */
  line?: number;
  /** 1-based inclusive end line number when a range is present (e.g. `#L10-L20`, `:42-50`). */
  endLine?: number;
  /** Optional 1-based column number (e.g. `:42:8` or `#L42C8`). */
  column?: number;
  /** Raw URI fragment without leading `#` (e.g. `L10-L20` or `section-heading`). */
  fragment?: string;
}

const LINE_FRAGMENT_RE = /^L?(\d+)(?:C(\d+))?(?:-L?(\d+)(?:C\d+)?)?$/i;
const TRAILING_COLON_LINE_RE = /^(.+?):(\d+)(?::(\d+)|-(\d+))?$/;

function parseLineAnchorFragment(fragment: string): {
  line?: number;
  endLine?: number;
  column?: number;
} {
  const m = LINE_FRAGMENT_RE.exec(fragment.trim());
  if (!m) return {};
  const start = Number.parseInt(m[1]!, 10);
  if (!Number.isFinite(start) || start <= 0) return {};
  const col = m[2] ? Number.parseInt(m[2], 10) : undefined;
  const rawEnd = m[3] ? Number.parseInt(m[3], 10) : undefined;
  const end =
    rawEnd !== undefined && Number.isFinite(rawEnd) && rawEnd > 0
      ? Math.max(start, rawEnd)
      : undefined;
  return {
    line: start,
    ...(end !== undefined ? { endLine: end } : {}),
    ...(col !== undefined && Number.isFinite(col) && col > 0 ? { column: col } : {}),
  };
}

/**
 * Splits `#fragment` and `:line[:col|-end]` suffixes from a local file path or `file://` URI
 * without truncating paths that contain `#` in directory names (e.g. `E:\C#\app.ts`).
 */
function splitPathAndAnchor(raw: string): {
  pathPart: string;
  line?: number;
  endLine?: number;
  column?: number;
  fragment?: string;
} {
  let working = raw.trim();
  let fragment: string | undefined;
  let line: number | undefined;
  let endLine: number | undefined;
  let column: number | undefined;

  if (/^file:\/\//i.test(working)) {
    const hashIdx = working.indexOf("#");
    if (hashIdx >= 0) {
      fragment = working.slice(hashIdx + 1).trim() || undefined;
      working = working.slice(0, hashIdx);
      if (fragment) {
        const parsed = parseLineAnchorFragment(fragment);
        line = parsed.line;
        endLine = parsed.endLine;
        column = parsed.column;
      }
    }
    // Strip query string on file:// URIs if present
    const qIdx = working.indexOf("?");
    if (qIdx >= 0) {
      working = working.slice(0, qIdx);
    }
  } else {
    // Only treat `#...` as a fragment when it appears after the final path separator
    // (so `E:\C#\file.ts` is never split at `#`).
    const lastSep = Math.max(working.lastIndexOf("/"), working.lastIndexOf("\\"));
    const hashIdx = working.indexOf("#", lastSep + 1);
    if (hashIdx > lastSep + 1) {
      const candidateFrag = working.slice(hashIdx + 1).trim();
      const parsed = parseLineAnchorFragment(candidateFrag);
      const beforeHash = working.slice(0, hashIdx);
      if (parsed.line !== undefined || /\.[A-Za-z0-9]{1,10}$/.test(beforeHash)) {
        fragment = candidateFrag || undefined;
        working = beforeHash;
        line = parsed.line;
        endLine = parsed.endLine;
        column = parsed.column;
      }
    }
  }

  // Extract trailing `:line`, `:line:col`, or `:line-end` when no line anchor was parsed from `#`
  if (line === undefined) {
    const colonMatch = TRAILING_COLON_LINE_RE.exec(working);
    if (colonMatch) {
      const candidatePath = colonMatch[1]!;
      // Guard against splitting a bare drive letter (`E:`) or URL scheme (`http:`)
      if (candidatePath.length > 2 && !/^[A-Za-z]:$/.test(candidatePath)) {
        const start = Number.parseInt(colonMatch[2]!, 10);
        if (Number.isFinite(start) && start > 0) {
          working = candidatePath;
          line = start;
          if (colonMatch[3]) {
            const col = Number.parseInt(colonMatch[3], 10);
            if (Number.isFinite(col) && col > 0) column = col;
          } else if (colonMatch[4]) {
            const end = Number.parseInt(colonMatch[4], 10);
            if (Number.isFinite(end) && end > 0) endLine = Math.max(start, end);
          }
        }
      }
    }
  }

  return {
    pathPart: working,
    ...(line !== undefined ? { line } : {}),
    ...(endLine !== undefined ? { endLine } : {}),
    ...(column !== undefined ? { column } : {}),
    ...(fragment !== undefined ? { fragment } : {}),
  };
}

export function stripFileUri(raw: string): string {
  const { pathPart } = splitPathAndAnchor(raw);
  if (!/^file:\/\//i.test(pathPart)) return pathPart;
  let body = pathPart.replace(/^file:\/\/\/?/i, "");
  try {
    body = decodeURIComponent(body);
  } catch {
    // Keep raw path when percent-encoding is malformed
  }
  if (/^[A-Za-z]:[\\/]/.test(body)) {
    return body.replace(/\//g, "\\");
  }
  return body.startsWith("/") ? body : `/${body}`;
}

export function isLocalFileReference(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("#")) return false;
  if (/^file:\/\//i.test(trimmed)) return true;
  const { pathPart } = splitPathAndAnchor(trimmed);
  if (WIN_ABS_PATH_RE.test(pathPart)) return true;
  if (POSIX_ABS_PATH_RE.test(pathPart)) return true;
  if (SCHEME_RE.test(pathPart)) return false;
  if (REL_PATH_RE.test(pathPart)) return true;
  if (!pathPart.includes(" ") && KNOWN_FILE_EXT_RE.test(pathPart) && /[\\/]/.test(pathPart)) {
    return true;
  }
  return false;
}

export function parseLocalFileReference(raw: string, basePath?: string): ParsedLocalFileRef {
  const { pathPart, line, endLine, column, fragment } = splitPathAndAnchor(raw);
  const unuri = stripFileUri(pathPart);
  let resolvedPath: string;
  if (WIN_ABS_PATH_RE.test(unuri)) {
    resolvedPath = unuri.replace(/\//g, "\\").replace(/\\+$/, "");
  } else if (unuri.startsWith("/")) {
    resolvedPath = unuri;
  } else if (!basePath) {
    resolvedPath = unuri;
  } else {
    const useBackslash = WIN_ABS_PATH_RE.test(basePath) || basePath.includes("\\");
    const sep = useBackslash ? "\\" : "/";
    const baseParts = basePath.replace(/[\\/]+$/, "").split(/[\\/]/);
    const relParts = unuri.split(/[\\/]/);
    const stack = [...baseParts];
    for (const seg of relParts) {
      if (!seg || seg === ".") continue;
      if (seg === "..") {
        if (stack.length > 1) stack.pop();
      } else {
        stack.push(seg);
      }
    }
    resolvedPath = stack.join(sep);
  }
  return {
    path: resolvedPath,
    ...(line !== undefined ? { line } : {}),
    ...(endLine !== undefined ? { endLine } : {}),
    ...(column !== undefined ? { column } : {}),
    ...(fragment !== undefined ? { fragment } : {}),
  };
}

export function resolveLocalFilePath(raw: string, basePath?: string): string {
  return parseLocalFileReference(raw, basePath).path;
}

function normalizeImageDedupKey(pathOrUrl: string): string {
  return pathOrUrl.trim().replace(/\\/g, "/").toLowerCase();
}

function inlinePlainText(nodes: TextViewInline[]): string {
  let out = "";
  for (const n of nodes) {
    if (n.type === "text") out += n.text;
    else if (n.type === "code") out += n.code;
    else if (n.type === "keyboard") out += n.text;
    else if ("content" in n && Array.isArray(n.content)) {
      out += inlinePlainText(n.content);
    }
  }
  return out.trim();
}

export type MarkdownLinkClickAction =
  | { kind: "image"; path: string; label: string; preferredSrc?: string }
  | { kind: "video"; path: string; label: string }
  | { kind: "audio"; path: string; label: string }
  | { kind: "browser_file"; path: string }
  | { kind: "plugin_file"; path: string }
  | {
      kind: "right_pane";
      path: string;
      name: string;
      line?: number;
      endLine?: number;
      fragment?: string;
    }
  | { kind: "local_file"; path: string }
  | { kind: "external_url"; url: string }
  | { kind: "none" };

/**
 * Classifies the primary click action for a local file chip (`FileLinkChip`):
 * 1. Images -> borderless `ImageLightbox`
 * 2. Local videos (`.mp4` / `.webm` / `.mov` / `.m4v`) -> OS default video player (`fs.openPath` with `mode: "open"`)
 * 3. Local HTML pages (`.html` / `.htm`) -> OS default browser (`fs.openPath` with `mode: "browser"`)
 * 4. Plugin-associated files (e.g. `.amf` declared in plugin `fileAssociations`) -> open right-pane plugin + `openFile` command
 * 5. Code / Markdown / plain-text files -> RightPane reader
 * 6. All other local files (PDF, archives, binaries, etc.) -> configured `fileClickAction` (`reveal` | `open`)
 */
export function resolveFileChipClickAction(params: {
  path: string;
  label?: string;
  isImage?: boolean;
  isVideo?: boolean;
  isAudio?: boolean;
  line?: number;
  endLine?: number;
  fragment?: string;
  isPluginAssociated?: (path: string) => boolean;
}): MarkdownLinkClickAction {
  const path = params.path.trim();
  const target = path || (params.label ?? "").trim();
  if (!target) return { kind: "none" };
  const label = params.label?.trim() || baseNameOf(target);
  if (params.isImage || isImagePath(target)) {
    return { kind: "image", path: path || target, label };
  }
  if (params.isVideo || isVideoPath(target)) {
    return { kind: "video", path: path || target, label };
  }
  if (params.isAudio || isAudioPath(target)) {
    return { kind: "audio", path: path || target, label };
  }
  if (isHtmlFilePath(target)) {
    return { kind: "browser_file", path: path || target };
  }
  if (params.isPluginAssociated?.(path || target)) {
    return { kind: "plugin_file", path: path || target };
  }
  if (isRightPanePreviewableFile(target)) {
    return {
      kind: "right_pane",
      path: path || target,
      name: baseNameOf(path || target),
      ...(params.line !== undefined ? { line: params.line } : {}),
      ...(params.endLine !== undefined ? { endLine: params.endLine } : {}),
      ...(params.fragment ? { fragment: params.fragment } : {}),
    };
  }
  return { kind: "local_file", path: path || target };
}

/**
 * Classifies the primary click action for any link URL (`file:///...`, local path, `http(s)://`, `mailto:`, `data:image/`).
 */
export function resolveMarkdownLinkAction(
  rawUrl: string,
  basePath?: string,
  options?: { isPluginAssociated?: (path: string) => boolean },
): MarkdownLinkClickAction {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { kind: "none" };
  if (isLocalFileReference(trimmed)) {
    const parsedRef = parseLocalFileReference(trimmed, basePath);
    const resolved = parsedRef.path;
    return resolveFileChipClickAction({
      path: resolved,
      label: baseNameOf(resolved),
      line: parsedRef.line,
      endLine: parsedRef.endLine,
      fragment: parsedRef.fragment,
      isPluginAssociated: options?.isPluginAssociated,
    });
  }
  if (
    isDataImageUrl(trimmed) ||
    (/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//i.test(trimmed) && isImagePath(trimmed))
  ) {
    return {
      kind: "image",
      path: trimmed,
      label: baseNameOf(trimmed),
      preferredSrc: trimmed,
    };
  }
  if (isExternalWebLink(trimmed)) {
    return { kind: "external_url", url: trimmed };
  }
  return { kind: "none" };
}

export interface MarkdownLinkDispatchHandlers {
  openImage: (path: string, label: string, preferredSrc?: string) => void | Promise<unknown>;
  openVideo?: (path: string, label: string) => void | Promise<unknown>;
  openAudio?: (path: string, label: string) => void | Promise<unknown>;
  openHtmlInBrowser: (path: string) => void | Promise<unknown>;
  openPluginFile?: (path: string) => void | Promise<unknown>;
  openRightPane: (
    path: string,
    options: {
      name: string;
      line?: number;
      endLine?: number;
      fragment?: string;
    },
  ) => void | Promise<unknown>;
  openLocalFile: (path: string) => void | Promise<unknown>;
  openExternalUrl: (url: string) => void | Promise<unknown>;
}

/** Executes a resolved `MarkdownLinkClickAction` through injected handlers (also used by unit tests). */
export function dispatchMarkdownLinkAction(
  action: MarkdownLinkClickAction,
  handlers: MarkdownLinkDispatchHandlers,
): MarkdownLinkClickAction {
  switch (action.kind) {
    case "image":
      void handlers.openImage(action.path, action.label, action.preferredSrc);
      break;
    case "video":
      if (handlers.openVideo) {
        void handlers.openVideo(action.path, action.label);
      } else {
        void handlers.openLocalFile(action.path);
      }
      break;
    case "audio":
      if (handlers.openAudio) {
        void handlers.openAudio(action.path, action.label);
      } else {
        void handlers.openLocalFile(action.path);
      }
      break;
    case "browser_file":
      void handlers.openHtmlInBrowser(action.path);
      break;
    case "plugin_file":
      if (handlers.openPluginFile) {
        void handlers.openPluginFile(action.path);
      } else {
        void handlers.openLocalFile(action.path);
      }
      break;
    case "right_pane":
      void handlers.openRightPane(action.path, {
        name: action.name,
        ...(action.line !== undefined ? { line: action.line } : {}),
        ...(action.endLine !== undefined ? { endLine: action.endLine } : {}),
        ...(action.fragment ? { fragment: action.fragment } : {}),
      });
      break;
    case "local_file":
      void handlers.openLocalFile(action.path);
      break;
    case "external_url":
      void handlers.openExternalUrl(action.url);
      break;
    case "none":
      break;
  }
  return action;
}

export function isExternalWebLink(raw: string): boolean {
  const trimmed = raw.trim();
  return isWebUrl(trimmed) || /^mailto:/i.test(trimmed);
}

/**
 * Opens an external `http://`, `https://`, or `mailto:` URL in the OS default browser/handler
 * via `nsh`'s `openUrl` capability. Logs a warning if the platform rejects or reports `opened: false`.
 */
export async function openExternalWebUrl(
  rawUrl: string,
  opener: (url: string) => Promise<{ opened: boolean }> = openUrl,
): Promise<boolean> {
  const trimmed = rawUrl.trim();
  if (!trimmed || !isExternalWebLink(trimmed)) return false;
  try {
    const res = await opener(trimmed);
    if (!res?.opened) {
      console.warn(`[ANNA] Failed to open external URL in system browser: ${trimmed}`);
      return false;
    }
    return true;
  } catch (err) {
    console.warn(`[ANNA] openUrl error for ${trimmed}:`, err);
    return false;
  }
}

export interface BareFileSpan {
  start: number;
  end: number;
  raw: string;
  resolvedPath?: string;
}

function tokenPrefixBefore(text: string, index: number): string {
  let i = index;
  while (i > 0 && !/[\s<>()"'`[\],;，。；：！？、（）【】《》]/.test(text[i - 1]!)) {
    i -= 1;
  }
  return text.slice(i, index);
}

export function findBareFileSpans(
  text: string,
  resolveBareFile?: (name: string) => string | null,
): BareFileSpan[] {
  const spans: BareFileSpan[] = [];
  BARE_FILE_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = BARE_FILE_TOKEN_RE.exec(text)) !== null) {
    const start = match.index;
    const rawMatch = match[0];
    // Never match a Windows drive path or relative image path embedded inside a URL or identifier
    if (match[2] || match[3]) {
      const prev = start > 0 ? text[start - 1] : "";
      if (prev && /[A-Za-z0-9_/:@\\-]/.test(prev)) {
        continue;
      }
      // Also guard against earlier URL scheme (http://, https://, file://, ws://, etc.) in the same token
      const prefix = tokenPrefixBefore(text, start);
      if (URL_SCHEME_PREFIX_RE.test(prefix)) {
        continue;
      }
    }
    const cleaned = rawMatch.replace(TRAILING_PUNCT_RE, "");
    if (!cleaned) continue;
    spans.push({ start, end: start + cleaned.length, raw: cleaned });
  }

  if (resolveBareFile && HAS_BARE_CODE_EXT_HINT_RE.test(text)) {
    BARE_CODE_PROSE_TOKEN_RE.lastIndex = 0;
    let codeMatch: RegExpExecArray | null;
    while ((codeMatch = BARE_CODE_PROSE_TOKEN_RE.exec(text)) !== null) {
      const start = codeMatch.index;
      const rawToken = codeMatch[0];
      const end = start + rawToken.length;
      const prev = start > 0 ? text[start - 1] : "";
      if (prev && /[A-Za-z0-9_/:@\\.-]/.test(prev)) {
        continue;
      }
      const prefix = tokenPrefixBefore(text, start);
      if (URL_SCHEME_PREFIX_RE.test(prefix)) {
        continue;
      }
      if (spans.some((s) => start < s.end && end > s.start)) {
        continue;
      }
      if (!isBareCodeFilename(rawToken)) continue;
      const matchedPath = resolveBareFile(rawToken);
      if (matchedPath) {
        spans.push({ start, end, raw: rawToken, resolvedPath: matchedPath });
      }
    }
    if (spans.length > 1) {
      spans.sort((a, b) => a.start - b.start);
    }
  }

  return spans;
}

export {
  extractMarkdownFrontmatter,
  type FrontmatterEntry,
  type FrontmatterValue,
  type ParsedMarkdownFrontmatter,
};

export interface HierarchicalNumberedItem {
  marker: string;
  numericPrefix: string;
  level: number;
  ancestorMarkers: string[];
  indentPx: number;
  markerWidthPx: number;
  markerGapPx: number;
  startsWithBold: boolean;
  bodyBlocks: TextViewBlock[];
}

export interface HierarchicalUnorderedItem {
  bullet: string;
  depth: number;
  ancestorMarkers: string[];
  indentPx: number;
  markerGapPx: number;
  bodyBlocks: TextViewBlock[];
  children: HierarchicalListEntry[];
}

export type HierarchicalListEntry =
  | { kind: "ordered"; item: HierarchicalNumberedItem }
  | {
      kind: "unordered";
      indentPx: number;
      block: Extract<TextViewBlock, { type: "list" }>;
      items?: HierarchicalUnorderedItem[];
    };

function extractAndStripInlineMultilevel(inlines: TextViewInline[]): {
  explicitMarker: string | null;
  startsWithBold: boolean;
  inlines: TextViewInline[];
} {
  if (inlines.length === 0) {
    return { explicitMarker: null, startsWithBold: false, inlines };
  }
  const first = inlines[0]!;
  if (first.type === "text") {
    const m = extractExplicitMultilevelNumber(first.text);
    if (m) {
      const nextRest = m.rest;
      const tail = inlines.slice(1);
      const nextInlines: TextViewInline[] = nextRest
        ? [{ ...first, text: nextRest }, ...tail]
        : tail;
      const nextFirst = nextInlines[0];
      const startsWithBold = nextFirst?.type === "strong";
      return { explicitMarker: m.marker, startsWithBold, inlines: nextInlines };
    }
    return { explicitMarker: null, startsWithBold: false, inlines };
  }
  if (first.type === "strong" && first.content.length > 0 && first.content[0]!.type === "text") {
    const innerFirst = first.content[0]!;
    const m = extractExplicitMultilevelNumber(innerFirst.text);
    if (m) {
      const innerTail = first.content.slice(1);
      const nextStrongContent: TextViewInline[] = m.rest
        ? [{ ...innerFirst, text: m.rest }, ...innerTail]
        : innerTail;
      const outerTail = inlines.slice(1);
      let nextInlines: TextViewInline[];
      if (nextStrongContent.length > 0) {
        nextInlines = [{ ...first, content: nextStrongContent }, ...outerTail];
      } else if (outerTail.length > 0 && outerTail[0]!.type === "text") {
        const trimmedFirst = outerTail[0]!.text.replace(/^\s+/, "");
        nextInlines = trimmedFirst
          ? [{ ...outerTail[0]!, text: trimmedFirst }, ...outerTail.slice(1)]
          : outerTail.slice(1);
      } else {
        nextInlines = outerTail;
      }
      return { explicitMarker: m.marker, startsWithBold: true, inlines: nextInlines };
    }
    return { explicitMarker: null, startsWithBold: true, inlines };
  }
  return { explicitMarker: null, startsWithBold: first.type === "strong", inlines };
}

function isTaskListBlock(listBlock: Extract<TextViewBlock, { type: "list" }>): boolean {
  return listBlock.items.some((item) => typeof item.checked === "boolean");
}

function listBlockHasNestedList(listBlock: Extract<TextViewBlock, { type: "list" }>): boolean {
  return listBlock.items.some((item) => item.children.some((child) => child.type === "list"));
}

function flattenUnorderedListItems(
  listBlock: Extract<TextViewBlock, { type: "list" }>,
  depth: number,
  ancestorMarkers: readonly string[],
): HierarchicalUnorderedItem[] {
  const bullet = resolveUnorderedBulletForDepth(depth);
  const indentPx = resolveDynamicHierarchicalIndentPx(ancestorMarkers);
  const nextAncestors = [...ancestorMarkers, bullet];

  return listBlock.items.map((item) => {
    const bodyBlocks: TextViewBlock[] = [];
    const nestedLists: Extract<TextViewBlock, { type: "list" }>[] = [];
    for (const child of item.children) {
      if (child.type === "list") {
        nestedLists.push(child);
      } else {
        bodyBlocks.push(child);
      }
    }

    const children: HierarchicalListEntry[] = [];
    for (const nested of nestedLists) {
      if (nested.ordered) {
        children.push(...flattenOrderedListEntries(nested, null, nextAncestors));
      } else if (!isTaskListBlock(nested)) {
        children.push({
          kind: "unordered",
          indentPx: resolveDynamicHierarchicalIndentPx(nextAncestors),
          block: nested,
          items: flattenUnorderedListItems(nested, depth + 1, nextAncestors),
        });
      } else {
        children.push({
          kind: "unordered",
          indentPx: resolveDynamicHierarchicalIndentPx(nextAncestors),
          block: nested,
        });
      }
    }

    return {
      bullet,
      depth,
      ancestorMarkers: [...ancestorMarkers],
      indentPx,
      markerGapPx: MARKDOWN_MARKER_GAP_PX,
      bodyBlocks,
      children,
    };
  });
}

function flattenOrderedListEntries(
  listBlock: Extract<TextViewBlock, { type: "list" }>,
  parentPrefix: string | null,
  ancestorMarkers?: readonly string[],
): HierarchicalListEntry[] {
  const entries: HierarchicalListEntry[] = [];
  const startNum = listBlock.start ?? 1;
  const baseAncestors =
    ancestorMarkers !== undefined
      ? [...ancestorMarkers]
      : parentPrefix
        ? inferHierarchicalAncestorMarkers(`${parentPrefix}.${startNum}`)
        : [];

  listBlock.items.forEach((item, idx) => {
    const rawChildren = item.children;
    let explicitMarker: string | null = null;
    let startsWithBold = false;
    const bodyBlocks: TextViewBlock[] = [];
    const nestedLists: Extract<TextViewBlock, { type: "list" }>[] = [];

    rawChildren.forEach((child, cIdx) => {
      if (child.type === "list") {
        nestedLists.push(child);
        return;
      }
      if (cIdx === 0 && child.type === "paragraph") {
        const extracted = extractAndStripInlineMultilevel(child.content);
        explicitMarker = extracted.explicitMarker;
        startsWithBold = extracted.startsWithBold;
        bodyBlocks.push({ ...child, content: extracted.inlines });
      } else {
        bodyBlocks.push(child);
      }
    });

    const explicitStr = explicitMarker as string | null;
    const itemAncestors =
      explicitStr &&
      (!parentPrefix ||
        !explicitStr.startsWith(`${parentPrefix}.`) ||
        explicitStr.split(".").length !== baseAncestors.length + 1)
        ? inferHierarchicalAncestorMarkers(explicitStr)
        : baseAncestors;

    const composed = composeHierarchicalListMarker({
      parentPrefix,
      itemIndex: startNum + idx,
      explicitMultilevel: explicitMarker,
      ancestorMarkers: itemAncestors,
    });

    const nextAncestors = [...itemAncestors, composed.marker];

    entries.push({
      kind: "ordered",
      item: {
        marker: composed.marker,
        numericPrefix: composed.numericPrefix,
        level: composed.level,
        ancestorMarkers: itemAncestors,
        indentPx: composed.indentPx,
        markerWidthPx: composed.markerWidthPx,
        markerGapPx: composed.markerGapPx,
        startsWithBold,
        bodyBlocks,
      },
    });

    for (const nested of nestedLists) {
      if (nested.ordered) {
        entries.push(...flattenOrderedListEntries(nested, composed.numericPrefix, nextAncestors));
      } else if (!isTaskListBlock(nested)) {
        entries.push({
          kind: "unordered",
          indentPx: resolveDynamicHierarchicalIndentPx(nextAncestors),
          block: nested,
          items: flattenUnorderedListItems(nested, 0, nextAncestors),
        });
      } else {
        entries.push({
          kind: "unordered",
          indentPx: resolveDynamicHierarchicalIndentPx(nextAncestors),
          block: nested,
        });
      }
    }
  });

  return entries;
}

function summarizeUnorderedItemsPlainText(items: readonly HierarchicalUnorderedItem[]): string[] {
  const lines: string[] = [];
  for (const item of items) {
    const firstPara = item.bodyBlocks.find((b) => b.type === "paragraph");
    const text = firstPara && firstPara.type === "paragraph" ? inlinePlainText(firstPara.content) : "";
    lines.push(`${item.bullet} ${text}`.trim());
    if (item.children.length > 0) {
      const nestedText = summarizeHierarchicalEntriesPlainText(item.children);
      if (nestedText) lines.push(nestedText);
    }
  }
  return lines;
}

function summarizeHierarchicalEntriesPlainText(entries: readonly HierarchicalListEntry[]): string {
  const lines: string[] = [];
  for (const entry of entries) {
    if (entry.kind === "ordered") {
      const firstPara = entry.item.bodyBlocks.find((b) => b.type === "paragraph");
      const text = firstPara && firstPara.type === "paragraph" ? inlinePlainText(firstPara.content) : "";
      lines.push(`${entry.item.marker} ${text}`.trim());
    } else if (entry.items && entry.items.length > 0) {
      lines.push(...summarizeUnorderedItemsPlainText(entry.items));
    }
  }
  return lines.join("\n");
}

/**
 * Post-processes parsed Markdown blocks to enforce hierarchical multi-level numbering:
 * - Ordered lists immediately following a numbered heading (`### 2. xxx`) become `2.1`, `2.2`.
 * - Nested ordered lists concatenate parent prefixes (`1.1`, `1.2` -> `1.1.1`).
 * - Items/paragraphs that already carry explicit multi-level numbers (`1.1`, `2.1`) preserve them
 *   without duplicating prefixes (`2.2.1`), with stepped hanging indentation (`0px` / `28px` / `64px`).
 * - When `options.skipTrailingActive` is true (during live streaming), leaves the actively growing
 *   trailing ordered list / explicit-numbered paragraph as its native `TextViewBlock` so native
 *   `TextView` keeps 120fps incremental appending and `revealTail` soft character fade-in with
 *   zero per-chunk custom-view teardown/remount.
 */
export function normalizeHierarchicalOrderedBlocks(
  blocks: TextViewBlock[],
  options?: {
    skipTrailingActive?: boolean;
    initialHeadingPrefix?: string | null;
  },
): TextViewBlock[] {
  const out: TextViewBlock[] = [];
  let activeHeadingPrefix: string | null = options?.initialHeadingPrefix ?? null;
  const skipTail = Boolean(options?.skipTrailingActive);

  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i]!;
    const isTrailingActive = skipTail && i === blocks.length - 1;

    if (block.type === "heading") {
      activeHeadingPrefix = extractHeadingNumberPrefix(inlinePlainText(block.content));
      out.push(block);
      continue;
    }
    if (block.type === "rule") {
      activeHeadingPrefix = null;
      out.push(block);
      continue;
    }
    if (block.type === "blockquote") {
      const nextChildren = normalizeHierarchicalOrderedBlocks(block.children, {
        skipTrailingActive: isTrailingActive,
        initialHeadingPrefix: activeHeadingPrefix,
      });
      const changed =
        nextChildren.length !== block.children.length ||
        nextChildren.some((c, idx) => c !== block.children[idx]);
      out.push(changed ? { ...block, children: nextChildren } : block);
      continue;
    }
    if (block.type === "details") {
      const nextChildren = normalizeHierarchicalOrderedBlocks(block.children, {
        skipTrailingActive: isTrailingActive,
        initialHeadingPrefix: activeHeadingPrefix,
      });
      const changed =
        nextChildren.length !== block.children.length ||
        nextChildren.some((c, idx) => c !== block.children[idx]);
      out.push(changed ? { ...block, children: nextChildren } : block);
      continue;
    }
    if (block.type === "list" && block.ordered) {
      if (isTrailingActive) {
        out.push(block);
        continue;
      }
      const entries = flattenOrderedListEntries(block, activeHeadingPrefix);
      out.push({
        type: "custom",
        name: "anna-numbered-list",
        data: entries,
        text: summarizeHierarchicalEntriesPlainText(entries),
      });
      continue;
    }
    if (block.type === "list" && !block.ordered && !isTaskListBlock(block) && listBlockHasNestedList(block)) {
      if (isTrailingActive) {
        out.push(block);
        continue;
      }
      const entries: HierarchicalListEntry[] = [
        {
          kind: "unordered",
          indentPx: 0,
          block,
          items: flattenUnorderedListItems(block, 0, []),
        },
      ];
      out.push({
        type: "custom",
        name: "anna-numbered-list",
        data: entries,
        text: summarizeHierarchicalEntriesPlainText(entries),
      });
      continue;
    }
    if (block.type === "paragraph") {
      if (isTrailingActive) {
        out.push(block);
        continue;
      }
      const extracted = extractAndStripInlineMultilevel(block.content);
      if (extracted.explicitMarker) {
        const explicitAncestors = inferHierarchicalAncestorMarkers(extracted.explicitMarker);
        const composed = composeHierarchicalListMarker({
          parentPrefix: activeHeadingPrefix,
          itemIndex: 1,
          explicitMultilevel: extracted.explicitMarker,
          ancestorMarkers: explicitAncestors,
        });
        const entry: HierarchicalListEntry = {
          kind: "ordered",
          item: {
            marker: composed.marker,
            numericPrefix: composed.numericPrefix,
            level: composed.level,
            ancestorMarkers: explicitAncestors,
            indentPx: composed.indentPx,
            markerWidthPx: composed.markerWidthPx,
            markerGapPx: composed.markerGapPx,
            startsWithBold: extracted.startsWithBold,
            bodyBlocks: [{ ...block, content: extracted.inlines }],
          },
        };
        const prev = out[out.length - 1];
        if (prev && prev.type === "custom" && prev.name === "anna-numbered-list" && Array.isArray(prev.data)) {
          const merged = [...(prev.data as HierarchicalListEntry[]), entry];
          out[out.length - 1] = {
            ...prev,
            data: merged,
            text: summarizeHierarchicalEntriesPlainText(merged),
          };
        } else {
          out.push({
            type: "custom",
            name: "anna-numbered-list",
            data: [entry],
            text: summarizeHierarchicalEntriesPlainText([entry]),
          });
        }
        continue;
      }
    }
    out.push(block);
  }

  return out;
}

const ENRICHED_MD_CACHE_MAX = 120;
const enrichedMarkdownLruCache = new Map<
  string,
  {
    doc: TextViewDocument;
    extractedImages: ExtractedInlineImage[];
    extractedVideos: ExtractedInlineVideo[];
    extractedAudios: ExtractedInlineAudio[];
    extractedBareWebUrls: string[];
    frontmatter: ParsedMarkdownFrontmatter | null;
    trailingUnclosedCode: TrailingUnclosedCodeFence | null;
  }
>();
let enrichedMdCacheHits = 0;
let enrichedMdCacheMisses = 0;

let nextIndexMapId = 1;
const indexMapIds = new WeakMap<Map<string, string>, number>();

function getIndexMapId(map: Map<string, string> | null | undefined): number {
  if (!map || map.size === 0) return 0;
  let id = indexMapIds.get(map);
  if (id === undefined) {
    id = nextIndexMapId++;
    indexMapIds.set(map, id);
  }
  return id;
}

const PROJECT_AGENT_FILES_CACHE_MAX = 16;
const projectAgentFilesByBasePath = new Map<
  string,
  {
    fileRefs: readonly (readonly { path: string }[])[];
    map: Map<string, string>;
  }
>();
const EMPTY_STRING_MAP = new Map<string, string>();

function mapsHaveIdenticalEntries(a: Map<string, string>, b: Map<string, string>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    if (b.get(k) !== v) return false;
  }
  return true;
}

/**
 * Returns a content-stable basename -> path map for a project's agent files.
 * Keyed by `basePath` + each agent's `files` array reference (with content fallback), so
 * unrelated `projects`/`agents` array clones (`directMessages`, `selectedAgentId`, pruning,
 * status ticks) return the EXACT same `Map` instance and never bust `enrichedMarkdownLruCache`.
 */
export function getSharedProjectAgentFilesMap(
  agents: readonly { files: readonly { path: string }[] }[],
  basePath: string | undefined,
): Map<string, string> {
  const bp = basePath?.trim();
  if (!bp || agents.length === 0) return EMPTY_STRING_MAP;
  const cached = projectAgentFilesByBasePath.get(bp);
  if (cached && cached.fileRefs.length === agents.length) {
    let sameRefs = true;
    for (let i = 0; i < agents.length; i += 1) {
      if (cached.fileRefs[i] !== agents[i]!.files) {
        sameRefs = false;
        break;
      }
    }
    if (sameRefs) {
      return cached.map;
    }
  }
  const fileRefs = agents.map((ag) => ag.files);
  const out = new Map<string, string>();
  for (const ag of agents) {
    for (const f of ag.files) {
      const base = baseNameOf(f.path).toLowerCase();
      if (base && !out.has(base)) {
        out.set(base, resolveLocalFilePath(f.path, bp));
      }
    }
  }
  if (out.size === 0) {
    projectAgentFilesByBasePath.set(bp, { fileRefs, map: EMPTY_STRING_MAP });
    return EMPTY_STRING_MAP;
  }
  if (cached && mapsHaveIdenticalEntries(cached.map, out)) {
    cached.fileRefs = fileRefs;
    return cached.map;
  }
  if (projectAgentFilesByBasePath.size >= PROJECT_AGENT_FILES_CACHE_MAX) {
    const oldestKey = projectAgentFilesByBasePath.keys().next().value;
    if (oldestKey !== undefined) {
      projectAgentFilesByBasePath.delete(oldestKey);
    }
  }
  projectAgentFilesByBasePath.set(bp, { fileRefs, map: out });
  return out;
}

/** Clears the module-level enriched Markdown AST LRU cache (primarily for tests). */
export function clearEnrichedMarkdownCache(): void {
  enrichedMarkdownLruCache.clear();
  projectAgentFilesByBasePath.clear();
  enrichedMdCacheHits = 0;
  enrichedMdCacheMisses = 0;
}

/** Returns hit/miss/size statistics for the bounded enriched Markdown AST LRU cache. */
export function getEnrichedMarkdownCacheStats(): {
  size: number;
  maxEntries: number;
  hits: number;
  misses: number;
} {
  return {
    size: enrichedMarkdownLruCache.size,
    maxEntries: ENRICHED_MD_CACHE_MAX,
    hits: enrichedMdCacheHits,
    misses: enrichedMdCacheMisses,
  };
}

/**
 * Per-instance prefix cache for streaming Markdown documents:
 * Keeps referentially identical transformed `TextViewBlock` objects for already-settled leading
 * blocks (`0 .. blocks.length - 2`) so `TextView` never re-transforms or flickers historical
 * paragraphs, lists, tables, or code blocks while the tail block grows.
 */
export interface StreamingBlockReuseCache {
  contextKey: string;
  rawBlockKeys: string[];
  transformedBlocks: TextViewBlock[];
  /** Post-normalized settled prefix (`0 .. settledLimit - 1`) kept referentially identical across frames. */
  settledNormalizedPrefix: TextViewBlock[];
  /** Number of raw settled blocks represented by `settledNormalizedPrefix`. */
  settledNormalizedRawCount: number;
  /** Heading number prefix active immediately after `settledNormalizedPrefix`. */
  settledHeadingPrefix: string | null;
  blockImages: ExtractedInlineImage[][];
  blockVideos: ExtractedInlineVideo[][];
  blockAudios: ExtractedInlineAudio[][];
}

export function createStreamingBlockReuseCache(): StreamingBlockReuseCache {
  return {
    contextKey: "",
    rawBlockKeys: [],
    transformedBlocks: [],
    settledNormalizedPrefix: [],
    settledNormalizedRawCount: 0,
    settledHeadingPrefix: null,
    blockImages: [],
    blockVideos: [],
    blockAudios: [],
  };
}

/**
 * Applies soft-reveal alpha blending ONLY to the trailing characters of the active last block
 * using native `TextView` `textStyle` inline nodes — zero layout shift, zero historical flicker.
 */
export function applySoftRevealToInlines(
  inlines: TextViewInline[],
  revealTail: readonly StreamRevealSlice[],
  baseColor: string,
): TextViewInline[] {
  if (inlines.length === 0 || revealTail.length === 0 || !baseColor) return inlines;
  const totalRevealChars = revealTail.reduce((acc, s) => acc + Math.max(0, s.length), 0);
  if (totalRevealChars <= 0) return inlines;

  // Locate the last plain-text-bearing inline (walk backwards from the tail)
  const out = [...inlines];
  let remainingToTint = totalRevealChars;

  // Expand slices from newest -> oldest into a stack of { len, opacity } for backwards consumption
  const sliceStack: Array<{ remaining: number; opacity: number }> = [];
  for (let i = revealTail.length - 1; i >= 0; i -= 1) {
    const s = revealTail[i]!;
    if (s.length > 0 && s.opacity < 0.995) {
      sliceStack.push({ remaining: s.length, opacity: s.opacity });
    } else if (s.length > 0) {
      // Already settled slice; consume budget without tinting
      sliceStack.push({ remaining: s.length, opacity: 1 });
    }
  }
  let stackIdx = 0;

  const tintTextFromRight = (text: string): TextViewInline[] => {
    if (!text || stackIdx >= sliceStack.length || remainingToTint <= 0) {
      return [{ type: "text", text }];
    }
    const segments: TextViewInline[] = [];
    let end = text.length;

    while (end > 0 && stackIdx < sliceStack.length && remainingToTint > 0) {
      const cur = sliceStack[stackIdx]!;
      const take = Math.min(end, cur.remaining, remainingToTint);
      let start = end - take;
      // Never split a UTF-16 surrogate pair
      if (start > 0) {
        const prevCode = text.charCodeAt(start - 1);
        if (prevCode >= 0xd800 && prevCode <= 0xdbff) {
          start = Math.max(0, start - 1);
        }
      }
      const consumed = end - start;
      const chunk = text.slice(start, end);
      if (cur.opacity >= 0.995) {
        segments.unshift({ type: "text", text: chunk });
      } else {
        segments.unshift({
          type: "textStyle",
          color: hexToRgba(baseColor, cur.opacity),
          content: [{ type: "text", text: chunk }],
        });
      }
      end = start;
      cur.remaining -= consumed;
      remainingToTint -= consumed;
      if (cur.remaining <= 0) {
        stackIdx += 1;
      }
    }

    if (end > 0) {
      segments.unshift({ type: "text", text: text.slice(0, end) });
    }
    return segments;
  };

  for (let i = out.length - 1; i >= 0 && remainingToTint > 0 && stackIdx < sliceStack.length; i -= 1) {
    const node = out[i]!;
    if (node.type === "text") {
      const replaced = tintTextFromRight(node.text);
      out.splice(i, 1, ...replaced);
    } else if (
      node.type === "strong" ||
      node.type === "emphasis" ||
      node.type === "strikethrough" ||
      node.type === "underline" ||
      node.type === "small"
    ) {
      // Recurse into trailing inline formatting without disturbing its style wrapper
      const nestedSlices: StreamRevealSlice[] = [];
      for (let j = sliceStack.length - 1; j >= stackIdx; j -= 1) {
        const s = sliceStack[j]!;
        if (s.remaining > 0) nestedSlices.push({ length: s.remaining, opacity: s.opacity });
      }
      const nestedLen = inlinePlainText(node.content).length;
      out[i] = {
        ...node,
        content: applySoftRevealToInlines(node.content, nestedSlices, baseColor),
      };
      // Consume budget corresponding to the nested text length
      let toDrop = nestedLen;
      while (toDrop > 0 && stackIdx < sliceStack.length) {
        const cur = sliceStack[stackIdx]!;
        const d = Math.min(toDrop, cur.remaining);
        cur.remaining -= d;
        remainingToTint -= d;
        toDrop -= d;
        if (cur.remaining <= 0) stackIdx += 1;
      }
    } else {
      // Stop before non-text nodes (code chips, links, custom nodes) to keep them crisp
      break;
    }
  }

  return out;
}

export function applySoftRevealToLastBlock(
  block: TextViewBlock,
  revealTail: readonly StreamRevealSlice[],
  baseColor: string,
): TextViewBlock {
  if (revealTail.length === 0 || !baseColor) return block;
  if (block.type === "paragraph") {
    return {
      ...block,
      content: applySoftRevealToInlines(block.content, revealTail, baseColor),
    };
  }
  if (block.type === "heading") {
    return {
      ...block,
      content: applySoftRevealToInlines(block.content, revealTail, baseColor),
    };
  }
  if (block.type === "blockquote" && block.children.length > 0) {
    const children = [...block.children];
    const lastIdx = children.length - 1;
    children[lastIdx] = applySoftRevealToLastBlock(children[lastIdx]!, revealTail, baseColor);
    return { ...block, children };
  }
  if (block.type === "list" && block.items.length > 0) {
    const items = [...block.items];
    const lastItemIdx = items.length - 1;
    const lastItem = items[lastItemIdx]!;
    if (lastItem.children.length > 0) {
      const children = [...lastItem.children];
      const lastChildIdx = children.length - 1;
      children[lastChildIdx] = applySoftRevealToLastBlock(
        children[lastChildIdx]!,
        revealTail,
        baseColor,
      );
      items[lastItemIdx] = { ...lastItem, children };
      return { ...block, items };
    }
  }
  return block;
}

export interface TrailingUnclosedCodeFence {
  language: string;
  code: string;
}

export const STREAMING_UNCLOSED_CODE_BLOCK_ID = "__anna_streaming_unclosed__";

/**
 * Scans CommonMark fenced code blocks (``` or ~~~, >= 3 chars, up to 3 leading spaces) and
 * returns the trailing unclosed fence's normalized language & body if the Markdown ends inside
 * an open code block. Returns `null` as soon as the closing fence arrives.
 */
export function detectTrailingUnclosedCodeFence(markdown: string): TrailingUnclosedCodeFence | null {
  if (!markdown) return null;
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let openFence: { char: "`" | "~"; len: number; language: string; bodyLines: string[] } | null =
    null;

  for (const line of lines) {
    if (!openFence) {
      const openMatch = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/.exec(line);
      if (openMatch) {
        const fence = openMatch[1]!;
        const info = openMatch[2] ?? "";
        if (fence[0] === "`" && info.includes("`")) continue;
        const lang = info.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
        openFence = {
          char: fence[0] as "`" | "~",
          len: fence.length,
          language: lang,
          bodyLines: [],
        };
      }
      continue;
    }

    const closeRe =
      openFence.char === "`"
        ? new RegExp(`^ {0,3}\`{${openFence.len},}[ \\t]*$`)
        : new RegExp(`^ {0,3}~{${openFence.len},}[ \\t]*$`);
    if (closeRe.test(line)) {
      openFence = null;
    } else {
      openFence.bodyLines.push(line);
    }
  }

  if (!openFence) return null;
  return {
    language: openFence.language,
    code: openFence.bodyLines.join("\n"),
  };
}

/**
 * Parses Markdown via native `nsh/base` `TextView.parse` and enriches the AST so:
 * 1. Local file links `[name.html](file:///...)` / `[name.html](E:/...)` become interactive `fileLink` chips.
 * 2. Bare absolute file paths (`E:\...\demo.html`), local image paths (`assets/anna-icon.ico`), and
 *    workspace-matched bare code/script filenames (`App.test.tsx`, `package-portable.ps1`) become clickable `fileLink` chips.
 * 3. Referenced local image paths (`.png/.jpg/.webp/.gif/.bmp/.svg/.ico`) are collected for inline preview cards.
 * 4. In streaming mode, reuses already-settled leading blocks via `streamingBlockCache`, defers
 *    incomplete trailing bare-file chips until a token boundary arrives, and optionally applies
 *    native `textStyle` soft-reveal alpha to the freshly revealed tail characters.
 */
export function buildEnrichedMarkdownDocument(
  markdown: string,
  options: {
    streaming?: boolean;
    basePath?: string;
    resolveBareFile?: (name: string) => string | null;
    /** Optional stable identity for `resolveBareFile` so the module-level LRU cache can safely hit. */
    cacheIdentity?: string;
    /** Optional per-instance cache to reuse settled leading blocks across streaming frames. */
    streamingBlockCache?: StreamingBlockReuseCache;
    /** Optional trailing soft-reveal slices from `createStreamPacer` (applied only to the last block). */
    revealTail?: readonly StreamRevealSlice[];
    /** Base ink color (hex) used to interpolate soft-reveal tail alpha. */
    revealBaseColor?: string;
    /** Optional resolved webpage titles map (`url -> title`) for collapsing bare long web URLs into pills. */
    resolvedWebTitles?: ReadonlyMap<string, string>;
    /** Stable signature of `resolvedWebTitles` for module-level LRU cache keying. */
    webTitlesKey?: string;
  } = {},
): {
  doc: TextViewDocument;
  extractedImages: ExtractedInlineImage[];
  extractedVideos: ExtractedInlineVideo[];
  extractedAudios: ExtractedInlineAudio[];
  extractedBareWebUrls: string[];
  frontmatter: ParsedMarkdownFrontmatter | null;
  trailingUnclosedCode: TrailingUnclosedCodeFence | null;
} {
  const canUseLru =
    !options.streaming &&
    (!options.resolveBareFile || options.cacheIdentity !== undefined) &&
    (!options.resolvedWebTitles || options.resolvedWebTitles.size === 0 || options.webTitlesKey !== undefined);
  const lruKey = canUseLru
    ? `${options.basePath ?? ""}\u0000${options.cacheIdentity ?? ""}\u0000${options.webTitlesKey ?? ""}\u0000${markdown}`
    : null;
  if (lruKey !== null) {
    const cached = enrichedMarkdownLruCache.get(lruKey);
    if (cached) {
      enrichedMdCacheHits += 1;
      // Refresh recency in insertion-ordered Map
      enrichedMarkdownLruCache.delete(lruKey);
      enrichedMarkdownLruCache.set(lruKey, cached);
      return cached;
    }
    enrichedMdCacheMisses += 1;
  }

  const { frontmatter, body: rawMarkdownBody } = extractMarkdownFrontmatter(markdown);
  const markdownBody = preprocessExplicitMultilevelListMarkdown(rawMarkdownBody);

  const parsed: TextViewDocument =
    markdownBody.trim().length > 0
      ? TextView.parse(markdownBody, {
          streaming: Boolean(options.streaming),
          alerts: true,
          links: true,
          images: true,
          math: true,
          html: true,
        })
      : { blocks: [] };

  const seenImages = new Set<string>();
  const extractedImages: ExtractedInlineImage[] = [];
  let currentBlockImages: ExtractedInlineImage[] | null = null;

  const seenVideos = new Set<string>();
  const extractedVideos: ExtractedInlineVideo[] = [];
  let currentBlockVideos: ExtractedInlineVideo[] | null = null;

  const seenAudios = new Set<string>();
  const extractedAudios: ExtractedInlineAudio[] = [];
  let currentBlockAudios: ExtractedInlineAudio[] | null = null;

  const seenBareWebUrls = new Set<string>();
  const extractedBareWebUrls: string[] = [];

  const recordBareWebUrl = (url: string) => {
    const clean = url.trim();
    if (!clean || seenBareWebUrls.has(clean)) return;
    seenBareWebUrls.add(clean);
    extractedBareWebUrls.push(clean);
  };

  const recordImage = (rawOrResolved: string, label?: string) => {
    const resolved =
      isWebUrl(rawOrResolved) || isDataImageUrl(rawOrResolved)
        ? rawOrResolved.trim()
        : resolveLocalFilePath(rawOrResolved, options.basePath);
    const key = normalizeImageDedupKey(resolved);
    if (seenImages.has(key)) return resolved;
    seenImages.add(key);
    const entry: ExtractedInlineImage = {
      path: resolved,
      label: label?.trim() || baseNameOf(resolved),
      ext: extLabelOf(resolved),
    };
    extractedImages.push(entry);
    currentBlockImages?.push(entry);
    return resolved;
  };

  const recordVideo = (rawOrResolved: string, label?: string) => {
    const resolved = resolveLocalFilePath(rawOrResolved, options.basePath);
    const key = normalizeImageDedupKey(resolved);
    if (seenVideos.has(key)) return resolved;
    seenVideos.add(key);
    const entry: ExtractedInlineVideo = {
      path: resolved,
      label: label?.trim() || baseNameOf(resolved),
      ext: extLabelOf(resolved),
    };
    extractedVideos.push(entry);
    currentBlockVideos?.push(entry);
    return resolved;
  };

  const recordAudio = (rawOrResolved: string, label?: string) => {
    const resolved = resolveLocalFilePath(rawOrResolved, options.basePath);
    const key = normalizeImageDedupKey(resolved);
    if (seenAudios.has(key)) return resolved;
    seenAudios.add(key);
    const entry: ExtractedInlineAudio = {
      path: resolved,
      label: label?.trim() || baseNameOf(resolved),
      ext: extLabelOf(resolved),
    };
    extractedAudios.push(entry);
    currentBlockAudios?.push(entry);
    return resolved;
  };

  const makeFileLinkNode = (
    raw: string,
    explicitLabel?: string,
    monospace?: boolean,
    inTable?: boolean,
  ): TextViewInline => {
    const parsedRef = parseLocalFileReference(raw, options.basePath);
    const resolved = parsedRef.path;
    const img = isImagePath(resolved);
    const vid = !img && isVideoPath(resolved);
    const aud = !img && !vid && isAudioPath(resolved);
    const label = explicitLabel?.trim() || baseNameOf(resolved);
    if (img) {
      recordImage(resolved, label);
    } else if (vid) {
      recordVideo(resolved, label);
    } else if (aud) {
      recordAudio(resolved, label);
    }
    return {
      type: "custom",
      name: "fileLink",
      text: label,
      attributes: {
        path: resolved,
        label,
        kind: img ? "image" : vid ? "video" : aud ? "audio" : "file",
        ...(parsedRef.line !== undefined ? { line: String(parsedRef.line) } : {}),
        ...(parsedRef.endLine !== undefined ? { endLine: String(parsedRef.endLine) } : {}),
        ...(parsedRef.fragment ? { fragment: parsedRef.fragment } : {}),
        ...(monospace ? { monospace: "true" } : {}),
        ...(inTable ? { inTable: "true" } : {}),
      },
    };
  };

  const makeHexColorNode = (raw: string, hex: string): TextViewInline => ({
    type: "custom",
    name: "hexColor",
    text: raw,
    attributes: { hex, raw },
  });

  const pushTextWithHexColors = (
    target: TextViewInline[],
    segment: string,
    deferTrailingToken: boolean,
  ) => {
    if (!segment) return;
    if (!segment.includes("#")) {
      target.push({ type: "text", text: segment });
      return;
    }
    const rawHexSpans = findHexColorSpans(segment);
    const hexSpans = deferTrailingToken
      ? rawHexSpans.filter((s) => s.end < segment.length)
      : rawHexSpans;
    if (hexSpans.length === 0) {
      target.push({ type: "text", text: segment });
      return;
    }
    let cursor = 0;
    for (const hs of hexSpans) {
      if (hs.start > cursor) {
        target.push({ type: "text", text: segment.slice(cursor, hs.start) });
      }
      target.push(makeHexColorNode(hs.raw, hs.hex));
      cursor = hs.end;
    }
    if (cursor < segment.length) {
      target.push({ type: "text", text: segment.slice(cursor) });
    }
  };

  const transformInlines = (
    inlines: TextViewInline[],
    deferIncompleteTailToken = false,
    insideExternalLink = false,
    inTable = false,
  ): TextViewInline[] => {
    const out: TextViewInline[] = [];
    for (let idx = 0; idx < inlines.length; idx += 1) {
      const node = inlines[idx]!;
      const isTrailingNode = deferIncompleteTailToken && idx === inlines.length - 1;
      if (node.type === "image") {
        const resolved =
          isWebUrl(node.src) || isDataImageUrl(node.src)
            ? node.src
            : resolveLocalFilePath(node.src, options.basePath);
        // Mark as seen so we don't duplicate Markdown `![alt](src)` in the bare-path gallery
        seenImages.add(normalizeImageDedupKey(resolved));
        out.push({ ...node, src: resolved });
        continue;
      }

      if (node.type === "link") {
        if (isLocalFileReference(node.url)) {
          const label = inlinePlainText(node.content) || baseNameOf(stripFileUri(node.url));
          out.push(makeFileLinkNode(node.url, label, false, inTable));
        } else if (isWebUrl(node.url)) {
          const label = inlinePlainText(node.content);
          if (isBareWebLinkLabel(node.url, label) && isResolvablePublicWebUrl(node.url)) {
            recordBareWebUrl(node.url);
            const resolvedTitle = options.resolvedWebTitles?.get(node.url)?.trim();
            if (resolvedTitle) {
              out.push({
                type: "custom",
                name: "webLink",
                text: resolvedTitle,
                attributes: {
                  url: node.url,
                  title: resolvedTitle,
                },
              });
              continue;
            }
          }
          // Keep web link labels intact (never hijack `[index.html](https://...)` with a local fileLink chip)
          out.push({ ...node, content: transformInlines(node.content, false, true, inTable) });
        } else {
          out.push({ ...node, content: transformInlines(node.content, false, true, inTable) });
        }
        continue;
      }

      if (node.type === "code") {
        if (insideExternalLink) {
          out.push(node);
          continue;
        }
        const trimmed = node.code.trim();
        if (isLocalFileReference(trimmed)) {
          out.push(makeFileLinkNode(trimmed, trimmed, true, inTable));
        } else if (options.resolveBareFile && isBareCodeFilename(trimmed)) {
          const matchedPath = options.resolveBareFile(trimmed);
          if (matchedPath) {
            out.push(makeFileLinkNode(matchedPath, trimmed, true, inTable));
          } else {
            out.push(node);
          }
        } else {
          const hexMatch = matchExactHexColor(trimmed);
          if (hexMatch) {
            out.push(makeHexColorNode(hexMatch.raw, hexMatch.hex));
          } else {
            out.push(node);
          }
        }
        continue;
      }

      if (node.type === "text") {
        if (insideExternalLink) {
          out.push(node);
          continue;
        }
        const rawSpans = findBareFileSpans(node.text, options.resolveBareFile);
        // While streaming, don't promote an actively-typed trailing file path into a chip until
        // a delimiter (space/punctuation/newline) follows it — prevents inline chip width jitter.
        const spans = isTrailingNode
          ? rawSpans.filter((s) => s.end < node.text.length)
          : rawSpans;
        if (spans.length === 0) {
          pushTextWithHexColors(out, node.text, isTrailingNode);
          continue;
        }
        let cursor = 0;
        for (const span of spans) {
          if (span.start > cursor) {
            pushTextWithHexColors(out, node.text.slice(cursor, span.start), false);
          }
          out.push(makeFileLinkNode(span.resolvedPath ?? span.raw, span.raw, false, inTable));
          cursor = span.end;
        }
        if (cursor < node.text.length) {
          pushTextWithHexColors(out, node.text.slice(cursor), isTrailingNode);
        }
        continue;
      }

      if (
        node.type === "strong" ||
        node.type === "emphasis" ||
        node.type === "strikethrough" ||
        node.type === "underline" ||
        node.type === "superscript" ||
        node.type === "subscript" ||
        node.type === "small" ||
        node.type === "highlight" ||
        node.type === "textStyle"
      ) {
        out.push({
          ...node,
          content: transformInlines(node.content, isTrailingNode, insideExternalLink, inTable),
        });
        continue;
      }

      out.push(node);
    }
    return out;
  };

  const transformSingleBlock = (
    block: TextViewBlock,
    deferIncompleteTailToken = false,
  ): TextViewBlock => {
    if (block.type === "paragraph") {
      return { ...block, content: transformInlines(block.content, deferIncompleteTailToken) };
    }
    if (block.type === "heading") {
      return { ...block, content: transformInlines(block.content, deferIncompleteTailToken) };
    }
    if (block.type === "blockquote") {
      return { ...block, children: transformBlocks(block.children, deferIncompleteTailToken) };
    }
    if (block.type === "list") {
      return {
        ...block,
        items: block.items.map(
          (item: TextViewListItem, idx): TextViewListItem => ({
            ...item,
            children: transformBlocks(
              item.children,
              deferIncompleteTailToken && idx === block.items.length - 1,
            ),
          }),
        ),
      };
    }
    if (block.type === "table") {
      return {
        ...block,
        head: block.head.map((c) => ({ ...c, content: transformInlines(c.content, false, false, true) })),
        rows: block.rows?.map((r) =>
          r.map((c) => ({ ...c, content: transformInlines(c.content, false, false, true) })),
        ),
      };
    }
    if (block.type === "details") {
      return {
        ...block,
        summary: transformInlines(block.summary, false),
        children: transformBlocks(block.children, deferIncompleteTailToken),
      };
    }
    return block;
  };

  const transformBlocks = (
    blocks: TextViewBlock[],
    deferIncompleteTailToken = false,
  ): TextViewBlock[] => {
    return blocks.map((block, idx): TextViewBlock =>
      transformSingleBlock(block, deferIncompleteTailToken && idx === blocks.length - 1),
    );
  };

  let finalBlocks: TextViewBlock[];
  const streamCache = options.streaming ? options.streamingBlockCache : undefined;
  if (streamCache) {
    const fmSig = frontmatter ? String(frontmatter.rawFrontmatter.length) : "0";
    const contextKey = `${options.basePath ?? ""}\u0000${options.cacheIdentity ?? ""}\u0000${fmSig}`;
    if (streamCache.contextKey !== contextKey) {
      streamCache.contextKey = contextKey;
      streamCache.rawBlockKeys = [];
      streamCache.transformedBlocks = [];
      streamCache.settledNormalizedPrefix = [];
      streamCache.settledNormalizedRawCount = 0;
      streamCache.settledHeadingPrefix = null;
      streamCache.blockImages = [];
      streamCache.blockVideos = [];
      streamCache.blockAudios = [];
    }

    const nextRawKeys: string[] = [];
    const nextTransformed: TextViewBlock[] = [];
    const nextBlockImages: ExtractedInlineImage[][] = [];
    const nextBlockVideos: ExtractedInlineVideo[][] = [];
    const nextBlockAudios: ExtractedInlineAudio[][] = [];
    const settledLimit = Math.max(0, parsed.blocks.length - 1);
    let reusableSettledCount = 0;
    let prefixStillIntact = true;

    for (let i = 0; i < parsed.blocks.length; i += 1) {
      const rawBlock = parsed.blocks[i]!;
      const isSettled = i < settledLimit;
      const rawKey = isSettled ? JSON.stringify(rawBlock) : "";
      if (isSettled && streamCache.rawBlockKeys[i] === rawKey && streamCache.transformedBlocks[i]) {
        const reusedBlock = streamCache.transformedBlocks[i]!;
        const reusedImages = streamCache.blockImages[i] ?? [];
        const reusedVideos = streamCache.blockVideos[i] ?? [];
        const reusedAudios = streamCache.blockAudios[i] ?? [];
        nextRawKeys.push(rawKey);
        nextTransformed.push(reusedBlock);
        nextBlockImages.push(reusedImages);
        nextBlockVideos.push(reusedVideos);
        nextBlockAudios.push(reusedAudios);
        if (prefixStillIntact && i < streamCache.settledNormalizedRawCount) {
          reusableSettledCount = i + 1;
        } else {
          prefixStillIntact = false;
        }
        for (const img of reusedImages) {
          const dedup = normalizeImageDedupKey(img.path);
          if (!seenImages.has(dedup)) {
            seenImages.add(dedup);
            extractedImages.push(img);
          }
        }
        for (const vid of reusedVideos) {
          const dedup = normalizeImageDedupKey(vid.path);
          if (!seenVideos.has(dedup)) {
            seenVideos.add(dedup);
            extractedVideos.push(vid);
          }
        }
        for (const aud of reusedAudios) {
          const dedup = normalizeImageDedupKey(aud.path);
          if (!seenAudios.has(dedup)) {
            seenAudios.add(dedup);
            extractedAudios.push(aud);
          }
        }
      } else {
        if (isSettled) prefixStillIntact = false;
        const perBlockImgs: ExtractedInlineImage[] = [];
        const perBlockVids: ExtractedInlineVideo[] = [];
        const perBlockAuds: ExtractedInlineAudio[] = [];
        currentBlockImages = perBlockImgs;
        currentBlockVideos = perBlockVids;
        currentBlockAudios = perBlockAuds;
        const transformed = transformSingleBlock(rawBlock, !isSettled);
        currentBlockImages = null;
        currentBlockVideos = null;
        currentBlockAudios = null;
        nextRawKeys.push(rawKey);
        nextTransformed.push(transformed);
        nextBlockImages.push(perBlockImgs);
        nextBlockVideos.push(perBlockVids);
        nextBlockAudios.push(perBlockAuds);
      }
    }

    streamCache.rawBlockKeys = nextRawKeys.slice(0, settledLimit);
    streamCache.transformedBlocks = nextTransformed.slice(0, settledLimit);
    streamCache.blockImages = nextBlockImages.slice(0, settledLimit);
    streamCache.blockVideos = nextBlockVideos.slice(0, settledLimit);
    streamCache.blockAudios = nextBlockAudios.slice(0, settledLimit);

    // Maintain referentially stable normalized settled prefix across streaming frames:
    // - When all settled blocks hit cache, reuse the EXACT settledNormalizedPrefix block references (`===`).
    // - When newly settled blocks arrive at the end, normalize ONLY the newly settled slice while
    //   preserving earlier settled block references verbatim.
    let settledNormalized: TextViewBlock[];
    let headingPrefixAfterSettled: string | null;
    if (
      reusableSettledCount === settledLimit &&
      streamCache.settledNormalizedRawCount === settledLimit
    ) {
      settledNormalized = streamCache.settledNormalizedPrefix;
      headingPrefixAfterSettled = streamCache.settledHeadingPrefix;
    } else if (
      reusableSettledCount > 0 &&
      reusableSettledCount === streamCache.settledNormalizedRawCount &&
      settledLimit > reusableSettledCount
    ) {
      const newlySettledRaw = nextTransformed.slice(reusableSettledCount, settledLimit);
      let nextHeadingPrefix = streamCache.settledHeadingPrefix;
      for (const b of newlySettledRaw) {
        if (b.type === "heading") {
          nextHeadingPrefix = extractHeadingNumberPrefix(inlinePlainText(b.content));
        } else if (b.type === "rule") {
          nextHeadingPrefix = null;
        }
      }
      const newlyNormalized = normalizeHierarchicalOrderedBlocks(newlySettledRaw, {
        initialHeadingPrefix: streamCache.settledHeadingPrefix,
      });
      // Preserve exact references of earlier settled blocks; only merge if first new block is a
      // standalone explicit-numbered paragraph continuing an immediately preceding `anna-numbered-list`.
      const prevPrefix = streamCache.settledNormalizedPrefix;
      const lastPrev = prevPrefix[prevPrefix.length - 1];
      const firstNew = newlyNormalized[0];
      if (
        lastPrev &&
        lastPrev.type === "custom" &&
        lastPrev.name === "anna-numbered-list" &&
        Array.isArray(lastPrev.data) &&
        firstNew &&
        firstNew.type === "custom" &&
        firstNew.name === "anna-numbered-list" &&
        Array.isArray(firstNew.data) &&
        newlySettledRaw[0]?.type === "paragraph"
      ) {
        const mergedEntries = [
          ...(lastPrev.data as HierarchicalListEntry[]),
          ...(firstNew.data as HierarchicalListEntry[]),
        ];
        settledNormalized = [
          ...prevPrefix.slice(0, -1),
          {
            ...lastPrev,
            data: mergedEntries,
            text: summarizeHierarchicalEntriesPlainText(mergedEntries),
          },
          ...newlyNormalized.slice(1),
        ];
      } else {
        settledNormalized = [...prevPrefix, ...newlyNormalized];
      }
      headingPrefixAfterSettled = nextHeadingPrefix;
      streamCache.settledNormalizedPrefix = settledNormalized;
      streamCache.settledNormalizedRawCount = settledLimit;
      streamCache.settledHeadingPrefix = headingPrefixAfterSettled;
    } else {
      const settledRaw = nextTransformed.slice(0, settledLimit);
      settledNormalized = normalizeHierarchicalOrderedBlocks(settledRaw);
      let nextHeadingPrefix: string | null = null;
      for (const b of settledRaw) {
        if (b.type === "heading") {
          nextHeadingPrefix = extractHeadingNumberPrefix(inlinePlainText(b.content));
        } else if (b.type === "rule") {
          nextHeadingPrefix = null;
        }
      }
      headingPrefixAfterSettled = nextHeadingPrefix;
      streamCache.settledNormalizedPrefix = settledNormalized;
      streamCache.settledNormalizedRawCount = settledLimit;
      streamCache.settledHeadingPrefix = headingPrefixAfterSettled;
    }

    if (nextTransformed.length > settledLimit) {
      // Keep actively streaming trailing ordered list / paragraph native (`skipTrailingActive: true`)
      // so TextView performs 120fps incremental appending + revealTail fade without per-frame custom remount.
      const tailBlock = nextTransformed[nextTransformed.length - 1]!;
      const normalizedTail = normalizeHierarchicalOrderedBlocks([tailBlock], {
        skipTrailingActive: true,
        initialHeadingPrefix: headingPrefixAfterSettled,
      });
      finalBlocks = [...settledNormalized, ...normalizedTail];
    } else {
      finalBlocks = [...settledNormalized];
    }
  } else {
    finalBlocks = transformBlocks(parsed.blocks, Boolean(options.streaming));
    finalBlocks = normalizeHierarchicalOrderedBlocks(finalBlocks, {
      skipTrailingActive: Boolean(options.streaming),
    });
  }

  // Apply soft-reveal alpha strictly to the active tail block (never historical blocks)
  if (
    options.streaming &&
    options.revealTail &&
    options.revealTail.length > 0 &&
    options.revealBaseColor &&
    finalBlocks.length > 0
  ) {
    const lastIdx = finalBlocks.length - 1;
    finalBlocks = [...finalBlocks];
    finalBlocks[lastIdx] = applySoftRevealToLastBlock(
      finalBlocks[lastIdx]!,
      options.revealTail,
      options.revealBaseColor,
    );
  }

  const trailingUnclosedCode = options.streaming
    ? detectTrailingUnclosedCodeFence(markdownBody)
    : null;
  if (trailingUnclosedCode && finalBlocks.length > 0) {
    const lastIdx = finalBlocks.length - 1;
    const tail = finalBlocks[lastIdx];
    if (tail && tail.type === "codeBlock" && !tail.id) {
      finalBlocks = [...finalBlocks];
      finalBlocks[lastIdx] = { ...tail, id: STREAMING_UNCLOSED_CODE_BLOCK_ID };
    }
  }

  const doc: TextViewDocument = {
    blocks: finalBlocks,
    ...(parsed.footnotes
      ? {
          footnotes: parsed.footnotes.map((fn) => ({
            ...fn,
            children: transformBlocks(fn.children, false),
          })),
        }
      : {}),
  };

  const result = {
    doc,
    extractedImages,
    extractedVideos,
    extractedAudios,
    extractedBareWebUrls,
    frontmatter,
    trailingUnclosedCode,
  };
  if (lruKey !== null) {
    if (enrichedMarkdownLruCache.size >= ENRICHED_MD_CACHE_MAX) {
      const oldestKey = enrichedMarkdownLruCache.keys().next().value;
      if (oldestKey !== undefined) {
        enrichedMarkdownLruCache.delete(oldestKey);
      }
    }
    enrichedMarkdownLruCache.set(lruKey, result);
  }

  return result;
}

// ============================================================================
// SVG / ICO / Local Image Preview Resolution Cache (Bounded LRU, Zero Flicker)
// ============================================================================

export const RESOLVED_IMAGE_CACHE_MAX_ENTRIES = 64;
export const RESOLVED_IMAGE_CACHE_MAX_BYTES = 3 * 1024 * 1024; // 3 MiB JS heap cap

/** Local raster formats natively supported by `<Image src="file://..." />` without daemon Base64 transcoding. */
const DIRECT_FILE_URI_IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif)$/i;

export function estimateResolvedImageEntryBytes(value: string | ImageAsset): number {
  if (typeof value === "string") {
    // JS strings are UTF-16 (~2 bytes per code unit); file:// URIs are ~200B vs multi-MB Base64 dataUrls.
    return Math.max(64, value.length * 2);
  }
  return 256;
}

export interface ResolvedImageCacheEntry {
  value: string | ImageAsset;
  bytes: number;
  /** Optional disk signature (`"${Math.floor(mtimeMs)}-${size}"`) captured when the entry was resolved. */
  signature?: string;
}

export class ResolvedImageLruCache {
  private readonly map = new Map<string, ResolvedImageCacheEntry>();
  private totalBytes = 0;

  constructor(
    private readonly maxEntries = RESOLVED_IMAGE_CACHE_MAX_ENTRIES,
    private readonly maxBytes = RESOLVED_IMAGE_CACHE_MAX_BYTES,
  ) {}

  /**
   * Returns the cached value when present and matching `expectedSignature` (if provided).
   * When `expectedSignature` differs from the stored signature (e.g. file overwritten in place),
   * the stale entry is evicted immediately and `undefined` is returned.
   */
  get(key: string, expectedSignature?: string | null): string | ImageAsset | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (expectedSignature !== undefined && expectedSignature !== null) {
      if (entry.signature !== expectedSignature) {
        this.delete(key);
        return undefined;
      }
    }
    // Promote to MRU
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  /** Returns the cached value and stored signature without evicting, promoting to MRU on hit. */
  getEntry(key: string): { value: string | ImageAsset; signature?: string } | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    this.map.delete(key);
    this.map.set(key, entry);
    return {
      value: entry.value,
      ...(entry.signature !== undefined ? { signature: entry.signature } : {}),
    };
  }

  set(key: string, value: string | ImageAsset, signature?: string | null): void {
    const bytes = estimateResolvedImageEntryBytes(value);
    const existing = this.map.get(key);
    if (existing) {
      this.totalBytes -= existing.bytes;
      this.map.delete(key);
    }
    // Never pin a single oversized Base64 payload (>50% of budget) that would flush all other cached entries.
    if (bytes > Math.floor(this.maxBytes / 2) && typeof value === "string" && value.startsWith("data:")) {
      return;
    }
    this.map.set(key, {
      value,
      bytes,
      ...(signature ? { signature } : {}),
    });
    this.totalBytes += bytes;
    this.evictIfNeeded();
  }

  delete(key: string): void {
    const existing = this.map.get(key);
    if (!existing) return;
    this.totalBytes -= existing.bytes;
    this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
    this.totalBytes = 0;
  }

  stats(): { entries: number; bytes: number; maxEntries: number; maxBytes: number } {
    return {
      entries: this.map.size,
      bytes: this.totalBytes,
      maxEntries: this.maxEntries,
      maxBytes: this.maxBytes,
    };
  }

  private evictIfNeeded(): void {
    while (this.map.size > this.maxEntries || (this.totalBytes > this.maxBytes && this.map.size > 1)) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.map.get(oldestKey);
      if (oldest) {
        this.totalBytes -= oldest.bytes;
      }
      this.map.delete(oldestKey);
    }
  }
}

const resolvedImageCache = new ResolvedImageLruCache();

export function getResolvedImageCacheStats() {
  return resolvedImageCache.stats();
}

export function clearResolvedImageCache() {
  resolvedImageCache.clear();
}

export function buildResolvedImageCacheKey(raw: string, mode: ThemeMode): string {
  const trimmed = raw.trim();
  const canonical = /^file:\/\//i.test(trimmed) ? stripFileUriPath(trimmed) : trimmed;
  return `${normalizeImageDedupKey(canonical)}::${mode}`;
}

export interface InlineImagePreviewPayload {
  dataUrl?: string;
  content?: string;
  mimeType?: string;
  mtimeMs?: number;
  sizeBytes?: number;
}

export interface ResolveInlineImagePreviewDeps {
  cache?: ResolvedImageLruCache;
  statFile?: (path: string) => Promise<LocalFileSignature | null>;
  readLocalImagePreview: (path: string) => Promise<InlineImagePreviewPayload | null>;
  isDemoMode?: boolean;
}

export interface ResolveInlineImagePreviewResult {
  src: string | ImageAsset | null;
  signature: string | null;
  fromCache: boolean;
}

/**
 * Resolves a local Markdown image card source with `mtimeMs + size` cache validation:
 * - Unchanged files hit `cache` with zero RPC / file-body reads and keep stable URIs.
 * - Overwritten same-name files (`mtimeMs` or `size` changed) evict stale cache entries and
 *   produce a fresh versioned `file:///?v=<mtime>-<size>` URI or refreshed RPC `data:` URL.
 */
export async function resolveInlineImagePreview(
  params: {
    raw: string;
    mode: ThemeMode;
    fgColor: string;
  },
  deps: ResolveInlineImagePreviewDeps,
): Promise<ResolveInlineImagePreviewResult> {
  const raw = params.raw.trim();
  if (!raw) return { src: null, signature: null, fromCache: false };
  if (isDataImageUrl(raw) || isWebUrl(raw)) {
    return { src: raw, signature: null, fromCache: false };
  }

  const cache = deps.cache ?? resolvedImageCache;
  const statFile = deps.statFile ?? statLocalFileSignature;
  const cacheKey = buildResolvedImageCacheKey(raw, params.mode);

  if (deps.isDemoMode) {
    const cachedEntry = cache.getEntry(cacheKey);
    if (cachedEntry) {
      return { src: cachedEntry.value, signature: cachedEntry.signature ?? null, fromCache: true };
    }
    const bundled = resolveBundledImageFallback(raw, params.mode);
    if (bundled) {
      cache.set(cacheKey, bundled);
      return { src: bundled, signature: null, fromCache: false };
    }
    return { src: null, signature: null, fromCache: false };
  }

  const diskSig = await statFile(raw);
  if (diskSig) {
    const cached = cache.get(cacheKey, diskSig.token);
    if (cached !== undefined) {
      return { src: cached, signature: diskSig.token, fromCache: true };
    }

    // Prefer direct local `file:///?v=<mtime>-<size>` URI for native raster formats (PNG/JPG/WEBP/GIF)
    // to avoid Base64 IPC transfer and multi-MB JS heap retention while busting native bitmap caches on overwrite.
    if (canPreferDirectFileImageUri(raw)) {
      const directUri = resolveLocalImageSrc(raw, diskSig.token);
      if (directUri && /^file:\/\//i.test(directUri)) {
        cache.set(cacheKey, directUri, diskSig.token);
        return { src: directUri, signature: diskSig.token, fromCache: false };
      }
    }

    const res = await deps.readLocalImagePreview(raw);
    if (res) {
      let finalUrl: string | null = res.dataUrl ?? null;
      if (res.content && (res.mimeType === "image/svg+xml" || /\.svg$/i.test(raw))) {
        finalUrl = tintCurrentColorSvgToDataUrl(res.content, params.fgColor);
      }
      if (finalUrl) {
        cache.set(cacheKey, finalUrl, diskSig.token);
        return { src: finalUrl, signature: diskSig.token, fromCache: false };
      }
    }

    const bundled = resolveBundledImageFallback(raw, params.mode);
    if (bundled) {
      cache.set(cacheKey, bundled);
      return { src: bundled, signature: null, fromCache: false };
    }

    // Direct local file:// fallback when file exists on disk (e.g. >5MB image or daemon offline)
    const directUri = resolveLocalImageSrc(raw, diskSig.token);
    if (directUri) {
      cache.set(cacheKey, directUri, diskSig.token);
      return { src: directUri, signature: diskSig.token, fromCache: false };
    }
    return { src: null, signature: null, fromCache: false };
  }

  // `statFile` returned null (file deleted, mock path, or desktop fs cannot stat it).
  const cachedEntry = cache.getEntry(cacheKey);
  if (cachedEntry && !cachedEntry.signature) {
    return { src: cachedEntry.value, signature: null, fromCache: true };
  }

  const res = await deps.readLocalImagePreview(raw);
  if (res) {
    const rpcSig =
      typeof res.mtimeMs === "number" &&
      Number.isFinite(res.mtimeMs) &&
      typeof res.sizeBytes === "number" &&
      Number.isFinite(res.sizeBytes)
        ? formatFileVersionToken(res.mtimeMs, res.sizeBytes)
        : null;
    if (cachedEntry && rpcSig && cachedEntry.signature === rpcSig) {
      return { src: cachedEntry.value, signature: rpcSig, fromCache: true };
    }
    let finalUrl: string | null = res.dataUrl ?? null;
    if (res.content && (res.mimeType === "image/svg+xml" || /\.svg$/i.test(raw))) {
      finalUrl = tintCurrentColorSvgToDataUrl(res.content, params.fgColor);
    }
    if (finalUrl) {
      cache.set(cacheKey, finalUrl, rpcSig);
      return { src: finalUrl, signature: rpcSig, fromCache: false };
    }
  }

  if (cachedEntry) {
    cache.delete(cacheKey);
  }

  const bundled = resolveBundledImageFallback(raw, params.mode);
  if (bundled) {
    cache.set(cacheKey, bundled);
    return { src: bundled, signature: null, fromCache: false };
  }

  return { src: null, signature: null, fromCache: false };
}

/** True when a local image path can safely load directly via `file://` URI without Base64 RPC round-trip. */
export function canPreferDirectFileImageUri(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || isDataImageUrl(trimmed) || isWebUrl(trimmed)) return false;
  return DIRECT_FILE_URI_IMAGE_EXT_RE.test(trimmed.split(/[?#]/)[0] ?? trimmed);
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

/**
 * When an SVG uses `currentColor` (like ANNA's official `anna-logo.svg`), standalone `<Image>`
 * renderers default `currentColor` to black (`#000000`). Replacing `currentColor` with the
 * active Nord foreground ensures crisp readability in both Dark and Light themes.
 */
export function tintCurrentColorSvgToDataUrl(svgXml: string, fgColor: string): string {
  const normalized = svgXml.includes("currentColor")
    ? svgXml.replace(/currentColor/g, fgColor)
    : svgXml;
  return `data:image/svg+xml;base64,${utf8ToBase64(normalized)}`;
}

function resolveBundledImageFallback(
  pathOrName: string,
  themeMode: ThemeMode,
): ImageAsset | null {
  const lower = baseNameOf(pathOrName).toLowerCase();
  if (lower === "anna-icon.png" || lower === "anna-icon.ico" || lower === "icon.ico") {
    return annaIconPng;
  }
  if (lower === "anna-logo-dark.svg") return annaLogoDark;
  if (lower === "anna-logo-light.svg") return annaLogoLight;
  if (lower === "anna-logo.svg") return themeMode === "dark" ? annaLogoDark : annaLogoLight;
  if (lower === "anna-wordmark-dark.svg") return annaWordmarkDark;
  if (lower === "anna-wordmark-light.svg") return annaWordmarkLight;
  if (lower === "anna-wordmark.svg") {
    return themeMode === "dark" ? annaWordmarkDark : annaWordmarkLight;
  }
  return null;
}

// ============================================================================
// Subcomponents: FrontmatterCard, CodeBlockCard, FileLinkChip, InlineImageCard
// ============================================================================

const FRONTMATTER_INLINE_CODE_RE = /\x60([^\x60\r\n]+)\x60/g;

/**
 * Builds a minimal `TextViewDocument` for a frontmatter scalar containing backtick inline code
 * spans (e.g. ``Pair with `ace-studio-features` for details.``). Returns `null` when no backtick
 * code spans exist so plain values render as a lightweight `<Text>`.
 */
export function buildFrontmatterInlineDocument(value: string): TextViewDocument | null {
  if (!value.includes("`")) return null;
  FRONTMATTER_INLINE_CODE_RE.lastIndex = 0;
  if (!FRONTMATTER_INLINE_CODE_RE.test(value)) return null;

  const lines = value.split(/\r?\n/);
  const blocks: TextViewBlock[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const content: TextViewInline[] = [];
    FRONTMATTER_INLINE_CODE_RE.lastIndex = 0;
    let cursor = 0;
    let match: RegExpExecArray | null;
    while ((match = FRONTMATTER_INLINE_CODE_RE.exec(line)) !== null) {
      if (match.index > cursor) {
        content.push({ type: "text", text: line.slice(cursor, match.index) });
      }
      content.push({ type: "code", code: match[1]! });
      cursor = match.index + match[0].length;
    }
    if (cursor < line.length) {
      content.push({ type: "text", text: line.slice(cursor) });
    }
    if (content.length > 0) {
      blocks.push({ type: "paragraph", content });
    }
  }
  return blocks.length > 0 ? { blocks } : null;
}

const frontmatterInlineTvStylesCache = new WeakMap<
  NordPalette,
  Map<string, TextViewStyles>
>();

function getFrontmatterInlineTvStyles(p: NordPalette, compact: boolean): TextViewStyles {
  let bucket = frontmatterInlineTvStylesCache.get(p);
  if (!bucket) {
    bucket = new Map<string, TextViewStyles>();
    frontmatterInlineTvStylesCache.set(p, bucket);
  }
  const key = `${compact ? "compact" : "default"}:${fs(100)}`;
  const cached = bucket.get(key);
  if (cached) return cached;

  const fontSize = compact ? 11.5 : 12.5;
  const lineHeight = compact ? lh(16.5, 11.5) : lh(19, 12.5);
  const codeSize = compact ? 10.5 : 11.5;
  const built: TextViewStyles = {
    root: {
      fontFamily: FONT_SANS,
      fontSize: fs(fontSize),
      lineHeight,
      color: p.textBody,
    },
    paragraph: {
      fontFamily: FONT_SANS,
      fontSize: fs(fontSize),
      lineHeight,
      color: p.textBody,
      marginVertical: 0,
    },
    code: {
      fontFamily: FONT_MONO,
      fontSize: fs(codeSize),
      backgroundColor: p.bgInput,
      color: p.accentText,
      borderWidth: 1,
      borderColor: p.lineDefault,
      borderRadius: p.radius.sm,
      paddingHorizontal: compact ? 3 : 4,
      paddingVertical: 0.5,
    },
  };
  bucket.set(key, built);
  return built;
}

function safeFrontmatterTestIdSegment(key: string): string {
  return key.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 48) || "field";
}

function computeFrontmatterKeyWidth(entries: readonly FrontmatterEntry[], compact: boolean): number {
  let maxLen = 4;
  for (const e of entries) {
    if (e.value.kind !== "map" && e.key.length > maxLen) {
      maxLen = e.key.length;
    }
  }
  const charPx = compact ? 6.6 : 7.2;
  const minW = compact ? 68 : 76;
  const maxW = compact ? 116 : 132;
  return Math.round(Math.min(maxW, Math.max(minW, maxLen * charPx + 12)));
}

function FrontmatterScalarValue(props: {
  fieldKey: () => string;
  value: () => string;
  compact: boolean;
  palette: () => NordPalette;
}) {
  const trimmed = () => props.value().trim();
  const isEmpty = () => trimmed().length === 0;
  const isUrl = () => isWebUrl(trimmed()) && !/\s/.test(trimmed());
  const isIdentityKey = () => {
    const k = props.fieldKey().toLowerCase();
    return k === "name" || k === "title" || k === "slug" || k === "id";
  };
  const inlineDoc = () => (isEmpty() || isUrl() ? null : buildFrontmatterInlineDocument(props.value()));
  const fontSize = props.compact ? 11.5 : 12.5;
  const lineHeight = props.compact ? lh(16.5, 11.5) : lh(19, 12.5);

  return (
    <If
      when={!isEmpty()}
      else={
        <Text
          style={{
            fontFamily: FONT_MONO,
            fontSize: fs(fontSize),
            lineHeight,
            color: props.palette().textFaint,
          }}
        >
          —
        </Text>
      }
    >
      <If
        when={!isUrl()}
        else={
          <Text
            role="button"
            onPress={() => void openExternalWebUrl(trimmed())}
            style={{
              fontFamily: FONT_MONO,
              fontSize: fs(props.compact ? 11 : 12),
              lineHeight,
              color: props.palette().accentText,
              textDecorationLine: "underline",
              cursor: "pointer",
              userSelect: "text",
            }}
          >
            {trimmed()}
          </Text>
        }
      >
        <If
          when={inlineDoc()}
          else={
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(fontSize),
                lineHeight,
                fontWeight: isIdentityKey() ? "500" : "400",
                color: isIdentityKey() ? props.palette().textPrimary : props.palette().textBody,
                userSelect: "text",
              }}
            >
              {props.value()}
            </Text>
          }
        >
          {(docAcc) => (
            <TextView
              document={docAcc()}
              selectable
              contextMenu={[]}
              styles={getFrontmatterInlineTvStyles(props.palette(), props.compact)}
            />
          )}
        </If>
      </If>
    </If>
  );
}

function FrontmatterEntryRows(props: {
  entries: () => readonly FrontmatterEntry[];
  compact: boolean;
  nested?: boolean;
  palette: () => NordPalette;
}) {
  const keyWidth = () => computeFrontmatterKeyWidth(props.entries(), props.compact);
  const keyedRows = () =>
    props.entries().map((entry, index) => ({
      id: `${entry.key}#${index}`,
      index,
      entry,
    }));

  const keyFontSize = props.compact ? 10.5 : 11.5;
  const keyLineHeight = props.compact ? lh(16.5, 10.5) : lh(19, 11.5);

  return (
    <View style={{ width: "100%", flexDirection: "column" }}>
      <Each of={keyedRows()} key={(row) => row.id}>
        {(rowAcc) => {
          const safeKey = () => safeFrontmatterTestIdSegment(rowAcc().entry.key);
          const isMap = () => rowAcc().entry.value.kind === "map";
          const listItems = () => {
            const v = rowAcc().entry.value;
            return v.kind === "list"
              ? v.items.map((text, idx) => ({ id: `${idx}:${text}`, idx, text }))
              : [];
          };
          return (
            <View
              testID={`md-frontmatter-row-${safeKey()}`}
              style={{
                width: "100%",
                paddingVertical: props.nested ? (props.compact ? 2.5 : 3) : props.compact ? 4 : 5,
                borderTopWidth: !props.nested && rowAcc().index > 0 ? 1 : 0,
                borderTopColor: props.palette().lineSubtle,
                flexDirection: isMap() ? "column" : "row",
                alignItems: isMap() ? "stretch" : "flex-start",
                gap: isMap() ? (props.compact ? 3 : 4) : props.compact ? 8 : 10,
              }}
            >
              <View
                style={
                  isMap()
                    ? { flexDirection: "row", alignItems: "center" }
                    : { width: keyWidth(), flexShrink: 0 }
                }
              >
                <Text
                  testID={`md-frontmatter-key-${safeKey()}`}
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(keyFontSize),
                    lineHeight: keyLineHeight,
                    fontWeight: "500",
                    color: props.palette().textMuted,
                    userSelect: "text",
                  }}
                >
                  {rowAcc().entry.key}
                </Text>
              </View>

              {rowAcc().entry.value.kind === "scalar" ? (
                <View testID={`md-frontmatter-val-${safeKey()}`} style={{ flex: 1, minWidth: 0 }}>
                  <FrontmatterScalarValue
                    fieldKey={() => rowAcc().entry.key}
                    value={() => {
                      const v = rowAcc().entry.value;
                      return v.kind === "scalar" ? v.value : "";
                    }}
                    compact={props.compact}
                    palette={props.palette}
                  />
                </View>
              ) : rowAcc().entry.value.kind === "list" ? (
                <View
                  testID={`md-frontmatter-val-${safeKey()}`}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    flexDirection: "row",
                    flexWrap: "wrap",
                    alignItems: "center",
                    gap: 4,
                  }}
                >
                  <If
                    when={listItems().length > 0}
                    else={
                      <Text
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: fs(props.compact ? 11 : 12),
                          lineHeight: keyLineHeight,
                          color: props.palette().textFaint,
                        }}
                      >
                        —
                      </Text>
                    }
                  >
                    <Each of={listItems()} key={(item) => item.id}>
                      {(itemAcc) => (
                        <View
                          testID={`md-frontmatter-tag-${safeKey()}-${itemAcc().idx}`}
                          style={{
                            paddingHorizontal: props.compact ? 5 : 6,
                            paddingVertical: 1,
                            backgroundColor: props.palette().bgHeader,
                            borderWidth: 1,
                            borderColor: props.palette().lineSubtle,
                            borderRadius: props.palette().radius.sm,
                          }}
                        >
                          <Text
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(props.compact ? 10.5 : 11.5),
                              lineHeight: props.compact ? lh(15, 10.5) : lh(17, 11.5),
                              color: props.palette().textSecondary,
                              userSelect: "text",
                            }}
                          >
                            {itemAcc().text}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </If>
                </View>
              ) : (
                <View
                  testID={`md-frontmatter-val-${safeKey()}`}
                  style={{
                    width: "100%",
                    paddingLeft: 10,
                    borderLeftWidth: 2,
                    borderLeftColor: props.palette().lineSubtle,
                  }}
                >
                  <FrontmatterEntryRows
                    entries={() => {
                      const v = rowAcc().entry.value;
                      return v.kind === "map" ? v.entries : [];
                    }}
                    compact={props.compact}
                    nested
                    palette={props.palette}
                  />
                </View>
              )}
            </View>
          );
        }}
      </Each>
    </View>
  );
}

/**
 * Restrained YAML Frontmatter properties card (Obsidian / GitHub style):
 * light tinted surface + subtle 1px border, aligned mono keys & clean wrapped values.
 * Keeps rounded corners clip-free (C-050 zero-PushLayer rule).
 */
function FrontmatterCard(props: {
  frontmatter: () => ParsedMarkdownFrontmatter;
  surface: MarkdownSurface;
  hasBody: () => boolean;
  palette: () => NordPalette;
}) {
  const isCompact = props.surface === "compact";
  const isBubble = props.surface === "bubble";

  return (
    <View
      testID="md-frontmatter-card"
      style={{
        width: "100%",
        backgroundColor: isBubble || isCompact ? props.palette().bgInput : props.palette().bgSurface,
        borderWidth: 1,
        borderColor: props.palette().lineSubtle,
        borderRadius: props.palette().radius.md,
        paddingHorizontal: isCompact ? 10 : 12,
        paddingVertical: isCompact ? 3 : 4,
        marginBottom: props.hasBody() ? (isCompact ? 4 : 8) : 0,
        flexDirection: "column",
      }}
    >
      <FrontmatterEntryRows
        entries={() => props.frontmatter().entries}
        compact={isCompact}
        palette={props.palette}
      />
    </View>
  );
}

function CodeBlockCard(props: {
  block: TextViewCodeBlock;
  palette: () => NordPalette;
  locale: () => Locale;
}) {
  const copied = signal(false);
  let copyTimer: ReturnType<typeof setTimeout> | null = null;
  cleanup(() => {
    if (copyTimer) clearTimeout(copyTimer);
  });

  const handleCopy = () => {
    void Clipboard.writeText(props.block.code);
    copied.set(true);
    if (copyTimer) clearTimeout(copyTimer);
    copyTimer = setTimeout(() => copied.set(false), 1200);
  };

  const langLabel = () => (props.block.language?.trim() || "code").toUpperCase();

  return (
    <View
      testID="md-code-block"
      style={{
        width: "100%",
        backgroundColor: props.palette().bgInput,
        borderWidth: 1,
        borderColor: props.palette().lineDefault,
        borderRadius: props.palette().radius.md,
        // C-050: no rounded clip (a Direct2D PushLayer per code block); the header rounds its own top
        // corners and the code scrolls inside its own rectangular (hardware-scissored) viewport.
        marginVertical: 4,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 10,
          paddingVertical: 4,
          borderTopLeftRadius: Math.max(0, props.palette().radius.md - 1),
          borderTopRightRadius: Math.max(0, props.palette().radius.md - 1),
          backgroundColor: props.palette().bgHeader,
          borderBottomWidth: 1,
          borderBottomColor: props.palette().lineSubtle,
        }}
      >
        <Text
          testID="md-code-lang"
          style={{
            fontFamily: FONT_MONO,
            fontSize: fs(11),
            fontWeight: "700",
            letterSpacing: 0.4,
            color: props.palette().textMuted,
          }}
        >
          {langLabel()}
        </Text>
        <View
          role="button"
          testID="md-code-copy-btn"
          onPress={handleCopy}
          hoverStyle={{ backgroundColor: props.palette().bgHover }}
          style={{
            ...HOVER_TRANSITION,
            paddingHorizontal: 6,
            paddingVertical: 2,
            borderRadius: props.palette().radius.sm,
            backgroundColor: copied() ? props.palette().bgActive : "transparent",
            cursor: "pointer",
          }}
        >
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(12),
              fontWeight: copied() ? "700" : "400",
              color: copied() ? props.palette().greenText : props.palette().textSecondary,
            }}
          >
            {copied() ? t(props.locale(), "md.copied") : t(props.locale(), "md.copyCode")}
          </Text>
        </View>
      </View>

      <Scroll {...glideScroll()} horizontal style={{ width: "100%" }} contentStyle={{ paddingHorizontal: 10, paddingVertical: 8 }}>
        <Text
          style={{
            fontFamily: FONT_MONO,
            fontSize: fs(12),
            lineHeight: lh(18),
            color: props.palette().textPrimary,
            userSelect: "text",
          }}
        >
          {props.block.code}
        </Text>
      </Scroll>
    </View>
  );
}

export function buildFileLinkStyles(
  palette: NordPalette,
  compact = false,
  options?: { inTable?: boolean },
) {
  const inTable = Boolean(options?.inTable);
  return {
    container: {
      ...HOVER_TRANSITION,
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: compact ? 3 : 4,
      minWidth: 0,
      maxWidth: "100%" as const,
      flexShrink: 1,
      ...(inTable ? { overflow: "hidden" as const } : {}),
      backgroundColor: "transparent",
      cursor: "pointer" as const,
    },
    text: {
      fontFamily: FONT_MONO,
      fontSize: fs(compact ? 11 : 12),
      lineHeight: lh(compact ? 16 : 20),
      color: palette.textBody,
      textDecorationLine: "underline" as const,
      minWidth: 0,
      flexShrink: 1,
      ...(inTable ? { numberOfLines: 1 } : {}),
      cursor: "pointer" as const,
    },
  };
}

function HexColorChip(props: {
  hex: string;
  raw: string;
  compact?: boolean;
  palette: () => NordPalette;
}) {
  const chipStyle = () => resolveHexColorChipStyle(props.hex);
  const safeId = () => props.hex.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  return (
    <View
      role="button"
      testID={`md-hex-color-${safeId()}`}
      accessibilityLabel={props.raw}
      copyText={props.raw}
      onPress={() => void Clipboard.writeText(props.raw)}
      hoverStyle={{ opacity: 0.88 }}
      style={{
        ...HOVER_TRANSITION,
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: props.compact ? 4 : 5,
        paddingVertical: 1,
        borderRadius: props.palette().radius.sm > 0 ? 4 : 0,
        borderWidth: 1,
        borderColor: chipStyle().borderColor,
        backgroundColor: chipStyle().backgroundColor,
        cursor: "pointer",
      }}
    >
      <Text
        style={{
          fontFamily: FONT_MONO,
          fontSize: fs(props.compact ? 10.5 : 11.5),
          lineHeight: lh(props.compact ? 14 : 16),
          fontWeight: "600",
          color: chipStyle().textColor,
          fontVariant: ["tabular-nums"],
        }}
      >
        {props.raw}
      </Text>
    </View>
  );
}

function FileLinkChip(props: {
  path: string;
  label: string;
  isImage: boolean;
  isVideo?: boolean;
  compact?: boolean;
  inTable?: boolean;
  line?: number;
  endLine?: number;
  fragment?: string;
  sourceProjectId?: string;
  sourceAgentId?: string;
  shouldSuppressPress?: () => boolean;
  onFallbackContextMenu?: (e: ContextMenuEvent) => void;
  conversationImages?: () => readonly ImageLightboxItem[];
  store: AnnaStore;
  palette: () => NordPalette;
  locale: () => Locale;
}) {
  const safeId = () =>
    props.label.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 48);
  const fileKind = () => resolveFileTypeKind(props.path || props.label);
  const isImageLink = () => props.isImage || isImagePath(props.path || props.label);
  const isVideoLink = () => !isImageLink() && (Boolean(props.isVideo) || isVideoPath(props.path || props.label));
  const isHtmlLink = () => !isImageLink() && !isVideoLink() && isHtmlFilePath(props.path || props.label);
  const isPreviewable = () =>
    !isImageLink() && !isVideoLink() && !isHtmlLink() && isRightPanePreviewableFile(props.path || props.label);

  const openInRightPane = () => {
    const labelTrimmed = props.label.trim();
    const skillExplicitTitle =
      isSkillMdFileName(props.path) &&
      labelTrimmed &&
      !isSkillMdFileName(labelTrimmed) &&
      !/[\\/]/.test(labelTrimmed)
        ? labelTrimmed
        : undefined;
    void props.store.openLocalFilePreview(props.path, {
      name: baseNameOf(props.path),
      ...(skillExplicitTitle ? { title: skillExplicitTitle } : {}),
      ...(props.line !== undefined ? { line: props.line } : {}),
      ...(props.endLine !== undefined ? { endLine: props.endLine } : {}),
      ...(props.fragment ? { fragment: props.fragment } : {}),
      ...(props.sourceProjectId ? { sourceProjectId: props.sourceProjectId } : {}),
      ...(props.sourceAgentId ? { sourceAgentId: props.sourceAgentId } : {}),
    });
  };

  const handlePress = () => {
    if (props.shouldSuppressPress?.()) return;
    const action = resolveFileChipClickAction({
      path: props.path,
      label: props.label,
      isImage: props.isImage,
      isVideo: props.isVideo,
      line: props.line,
      endLine: props.endLine,
      fragment: props.fragment,
      isPluginAssociated: (p) => props.store.hasPluginFileAssociation(p),
    });
    dispatchMarkdownLinkAction(action, {
      openImage: (path, label) =>
        props.store.openLocalImageLightbox(
          path,
          label,
          undefined,
          props.conversationImages ? { gallery: props.conversationImages() } : undefined,
        ),
      openVideo: (path) => props.store.openLocalFilePath(path, "open"),
      openHtmlInBrowser: (path) => props.store.openLocalFilePath(path, "browser"),
      openPluginFile: (path) => props.store.tryOpenFileWithPlugin(path),
      openRightPane: () => openInRightPane(),
      openLocalFile: (path) => props.store.openLocalFilePath(path),
      openExternalUrl: (url) => openExternalWebUrl(url),
    });
  };

  const openFileMenu = (e: ContextMenuEvent) => {
    if (props.shouldSuppressPress?.() && props.onFallbackContextMenu) {
      props.onFallbackContextMenu(e);
      return;
    }
    const loc = props.locale();
    openContextMenu(
      [
        ...(isImageLink()
          ? [
              {
                testID: "ctx-img-preview",
                label: t(loc, "md.ctxPreviewImage"),
                icon: "image" as const,
                onSelect: () =>
                  void props.store.openLocalImageLightbox(
                    props.path,
                    props.label,
                    undefined,
                    props.conversationImages ? { gallery: props.conversationImages() } : undefined,
                  ),
              },
              {
                testID: "ctx-img-send-to-chat",
                label: t(loc, "md.ctxSendImageToChat"),
                icon: "send" as const,
                onSelect: () => {
                  addImageToComposer({ path: props.path, name: props.label });
                },
              },
            ]
          : isVideoLink()
            ? [
                {
                  testID: "ctx-video-play",
                  label: t(loc, "md.ctxPlayVideo"),
                  icon: "play" as const,
                  onSelect: () => void props.store.openLocalFilePath(props.path, "open"),
                },
              ]
          : isHtmlLink()
            ? [
                {
                  testID: "ctx-file-open-browser",
                  label: t(loc, "md.ctxOpenInBrowser"),
                  icon: "external-link" as const,
                  onSelect: () => void props.store.openLocalFilePath(props.path, "browser"),
                },
                {
                  testID: "ctx-file-preview-right",
                  label: t(loc, "md.ctxPreviewRight"),
                  icon: "file-text" as const,
                  onSelect: openInRightPane,
                },
              ]
          : isPreviewable()
            ? [
                {
                  testID: "ctx-file-preview-right",
                  label: t(loc, "md.ctxPreviewRight"),
                  icon: "file-text" as const,
                  onSelect: openInRightPane,
                },
              ]
            : []),
        {
          testID: "ctx-file-reveal",
          label: t(loc, "md.ctxRevealInFolder"),
          icon: "folder",
          onSelect: () => void props.store.openLocalFilePath(props.path, "reveal"),
        },
        {
          testID: "ctx-file-open",
          label: t(loc, "md.ctxOpenDefault"),
          icon: "external-link",
          onSelect: () => void props.store.openLocalFilePath(props.path, "open"),
        },
        { type: "separator", id: "sep-copy" },
        {
          testID: "ctx-file-copy-path",
          label: t(loc, "md.ctxCopyPath"),
          icon: "file-text",
          onSelect: () => void Clipboard.writeText(props.path),
        },
      ],
      { x: e.pagePosition.x, y: e.pagePosition.y },
    );
  };

  return (
    <View
      role="button"
      testID={`md-file-link-${safeId()}`}
      accessibilityLabel={props.path}
      copyText={props.label}
      onPress={handlePress}
      onContextMenu={openFileMenu}
      hoverStyle={{ opacity: 0.78 }}
      style={buildFileLinkStyles(props.palette(), Boolean(props.compact), { inTable: props.inTable }).container}
    >
      <View style={{ flexShrink: 0, alignItems: "center", justifyContent: "center" }}>
        <FileTypeIcon
          path={props.path || props.label}
          size={props.compact ? 12 : 16}
          color={props.palette().textSecondary}
          testID={`md-file-link-icon-${fileKind()}-${safeId()}`}
        />
      </View>
      <Text
        testID={`md-file-link-text-${safeId()}`}
        style={buildFileLinkStyles(props.palette(), Boolean(props.compact), { inTable: props.inTable }).text}
      >
        {props.label}
      </Text>
    </View>
  );
}

export function buildWebLinkChipStyles(palette: NordPalette, surface: MarkdownSurface) {
  const isCompact = surface === "compact";
  const isBubble = surface === "bubble";
  return {
    container: {
      ...HOVER_TRANSITION,
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 5,
      paddingHorizontal: isCompact ? 5 : 7,
      paddingVertical: isCompact ? 1 : 2,
      borderRadius: palette.radius.sm,
      backgroundColor: isBubble || isCompact ? palette.bgInput : palette.bgSurface,
      borderWidth: 1,
      borderColor: palette.lineDefault,
      maxWidth: isCompact ? 240 : 340,
      cursor: "pointer" as const,
    },
    text: {
      fontFamily: FONT_SANS,
      fontSize: fs(isCompact ? 11.5 : 12.5),
      lineHeight: isCompact ? lh(15, 11.5) : lh(18, 12.5),
      fontWeight: "500" as const,
      color: palette.textPrimary,
      numberOfLines: 1,
      flexShrink: 1,
      cursor: "pointer" as const,
    },
  };
}

/**
 * Compact inline webpage title capsule replacing a bare long `http(s)://...` URL once
 * `web.resolveLinkTitle` resolves a clean page title. Shows a `globe` icon + truncated title,
 * displays the full raw URL in a hover Tooltip, and opens in the OS default browser on press.
 */
function WebLinkTitleChip(props: {
  url: string;
  title: string;
  surface: MarkdownSurface;
  shouldSuppressPress?: () => boolean;
  onFallbackContextMenu?: (e: ContextMenuEvent) => void;
  palette: () => NordPalette;
  locale: () => Locale;
}) {
  const isCompact = props.surface === "compact";
  const displayTitle = () => truncateWebLinkTitle(props.title, isCompact ? 34 : 48);
  const chipStyles = () => buildWebLinkChipStyles(props.palette(), props.surface);
  const safeId = () =>
    props.url
      .replace(/^https?:\/\//i, "")
      .replace(/[^A-Za-z0-9._-]+/g, "_")
      .slice(0, 48) || "web";

  const handlePress = () => {
    if (props.shouldSuppressPress?.()) return;
    void openExternalWebUrl(props.url);
  };

  const handleContextMenu = (e: ContextMenuEvent) => {
    const loc = props.locale();
    openContextMenu(
      [
        {
          testID: "ctx-web-link-open",
          label: t(loc, "md.ctxOpenInBrowser"),
          icon: "external-link",
          onSelect: () => void openExternalWebUrl(props.url),
        },
        {
          testID: "ctx-web-link-copy",
          label: t(loc, "md.ctxCopyLink"),
          icon: "file-text",
          onSelect: () => void Clipboard.writeText(props.url),
        },
      ],
      { x: e.pagePosition.x, y: e.pagePosition.y },
    );
  };

  return (
    <View
      role="button"
      testID={`md-web-link-${safeId()}`}
      accessibilityLabel={`${props.title} (${props.url})`}
      copyText={props.url}
      tooltip={
        <Tooltip
          placement="top"
          offset={6}
          style={{
            backgroundColor: props.palette().bgModal,
            borderWidth: 1,
            borderColor: props.palette().lineFloat,
            borderRadius: props.palette().radius.sm,
            paddingHorizontal: 8,
            paddingVertical: 4,
            maxWidth: 420,
            boxShadow: props.palette().shadowFloatingPane,
          }}
        >
          <Text
            style={{
              fontFamily: FONT_MONO,
              fontSize: fs(11),
              color: props.palette().textPrimary,
              numberOfLines: 2,
            }}
          >
            {props.url}
          </Text>
        </Tooltip>
      }
      onPress={handlePress}
      onContextMenu={handleContextMenu}
      hoverStyle={{
        borderColor: props.palette().lineStrong,
        backgroundColor: props.palette().bgHover,
      }}
      style={chipStyles().container}
    >
      <SolarIcon
        name="globe"
        size={isCompact ? 11 : 12.5}
        color={props.palette().accentText}
      />
      <Text
        testID={`md-web-link-title-${safeId()}`}
        style={chipStyles().text}
      >
        {displayTitle()}
      </Text>
    </View>
  );
}

/**
 * Determines whether `InlineImageCard` should render visibly:
 * - Explicit Markdown images (`![alt](src)`) always render (showing loading / error feedback).
 * - Auto-sniffed prose/code image tokens (e.g. `anna-wordmark-dark/light.svg`) ONLY render once
 *   actually resolved & loaded — if resolution or image decoding fails, they hide silently with
 *   zero empty "图片无法加载" box.
 */
export function shouldRenderInlineImageCard(params: {
  explicit: boolean;
  resolved: boolean;
  loadFailed: boolean;
}): boolean {
  if (params.explicit) return true;
  return params.resolved && !params.loadFailed;
}

function InlineImageCard(props: {
  src: string;
  alt?: string;
  explicit?: boolean;
  conversationImages?: () => readonly ImageLightboxItem[];
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  locale: () => Locale;
}) {
  const resolvedSrc = signal<string | ImageAsset | null>(null);
  const loadFailed = signal(false);
  let resolvedSignature: string | null = null;
  let directFileFallbackTried = false;
  let activeEffectGen = 0;

  const fileName = () => props.alt?.trim() || baseNameOf(props.src);
  const formatTag = () => {
    if (isDataImageUrl(props.src)) {
      const m = props.src.match(/^data:image\/([a-z0-9+.-]+)/i);
      return (m?.[1] ?? "IMG").replace("+xml", "").toUpperCase();
    }
    return extLabelOf(props.src);
  };
  const safeId = () => baseNameOf(props.src).replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 48);

  effect(() => {
    const raw = props.src.trim();
    const mode = props.themeMode();
    const fg = props.palette().textPrimary;
    const gen = ++activeEffectGen;
    resolvedSignature = null;
    directFileFallbackTried = false;
    loadFailed.set(false);

    if (!raw) {
      resolvedSrc.set(null);
      return;
    }

    if (isDataImageUrl(raw) || isWebUrl(raw)) {
      resolvedSrc.set(raw);
      return;
    }

    const cacheKey = buildResolvedImageCacheKey(raw, mode);
    const cachedEntry = resolvedImageCache.getEntry(cacheKey);
    if (props.store.isDemoMode && cachedEntry) {
      resolvedSignature = cachedEntry.signature ?? null;
      resolvedSrc.set(cachedEntry.value);
      return;
    }
    if (cachedEntry) {
      // Zero-flicker optimistic paint for unchanged images; validated right below via lightweight fs.stat.
      resolvedSignature = cachedEntry.signature ?? null;
      resolvedSrc.set(cachedEntry.value);
    }

    let cancelled = false;
    void (async () => {
      const result = await resolveInlineImagePreview(
        { raw, mode, fgColor: fg },
        {
          cache: resolvedImageCache,
          statFile: statLocalFileSignature,
          readLocalImagePreview: (p) => props.store.readLocalImagePreview(p),
          isDemoMode: props.store.isDemoMode,
        },
      );
      if (cancelled || gen !== activeEffectGen) return;

      resolvedSignature = result.signature;
      if (result.src) {
        if (resolvedSrc() !== result.src) {
          directFileFallbackTried = false;
          loadFailed.set(false);
          resolvedSrc.set(result.src);
        }
        return;
      }

      resolvedSrc.set(null);
      loadFailed.set(true);
    })();

    cleanup(() => {
      cancelled = true;
    });
  });

  const handleImageError = () => {
    const cur = resolvedSrc();
    const raw = props.src.trim();
    const mode = props.themeMode();
    const fg = props.palette().textPrimary;
    const gen = activeEffectGen;
    if (
      !directFileFallbackTried &&
      typeof cur === "string" &&
      /^file:\/\//i.test(cur) &&
      raw &&
      !props.store.isDemoMode
    ) {
      directFileFallbackTried = true;
      const cacheKey = buildResolvedImageCacheKey(raw, mode);
      resolvedImageCache.delete(cacheKey);
      void (async () => {
        const diskSig = await statLocalFileSignature(raw);
        if (gen !== activeEffectGen) return;

        let finalUrl: string | null = null;
        let finalSig: string | null = diskSig?.token ?? null;
        const res = await props.store.readLocalImagePreview(raw);
        if (gen !== activeEffectGen) return;
        if (res) {
          finalUrl = res.dataUrl ?? null;
          if (res.content && (res.mimeType === "image/svg+xml" || /\.svg$/i.test(raw))) {
            finalUrl = tintCurrentColorSvgToDataUrl(res.content, fg);
          }
          if (
            !finalSig &&
            typeof res.mtimeMs === "number" &&
            Number.isFinite(res.mtimeMs) &&
            typeof res.sizeBytes === "number" &&
            Number.isFinite(res.sizeBytes)
          ) {
            finalSig = formatFileVersionToken(res.mtimeMs, res.sizeBytes);
          }
        }
        if (!finalUrl) {
          finalUrl = await readLocalImageAsDataUrl(raw);
          if (gen !== activeEffectGen) return;
        }
        if (finalUrl) {
          resolvedImageCache.set(cacheKey, finalUrl, finalSig);
          resolvedSignature = finalSig;
          resolvedSrc.set(finalUrl);
          return;
        }
        loadFailed.set(true);
      })();
      return;
    }
    loadFailed.set(true);
  };

  const handleOpenLightbox = () => {
    const cur = resolvedSrc();
    void props.store.openLocalImageLightbox(props.src, fileName(), cur ?? undefined, {
      signature: resolvedSignature,
      ...(props.conversationImages ? { gallery: props.conversationImages() } : {}),
    });
  };

  const handleContextMenu = (e: ContextMenuEvent) => {
    const isLocal = !isDataImageUrl(props.src) && !isWebUrl(props.src);
    const loc = props.locale();
    const entries: ContextMenuEntry[] = [
      {
        testID: "ctx-img-preview",
        label: t(loc, "md.ctxPreviewImage"),
        icon: "image",
        onSelect: handleOpenLightbox,
      },
      {
        testID: "ctx-img-send-to-chat",
        label: t(loc, "md.ctxSendImageToChat"),
        icon: "send",
        onSelect: () => {
          const cur = resolvedSrc();
          addImageToComposer({
            ...(isLocal ? { path: props.src } : {}),
            src: typeof cur === "string" ? cur : props.src,
            name: fileName(),
          });
        },
      },
    ];
    if (isLocal) {
      entries.push(
        {
          testID: "ctx-file-reveal",
          label: t(loc, "md.ctxRevealInFolder"),
          icon: "folder",
          onSelect: () => void props.store.openLocalFilePath(props.src, "reveal"),
        },
        {
          testID: "ctx-file-open",
          label: t(loc, "md.ctxOpenDefault"),
          icon: "external-link",
          onSelect: () => void props.store.openLocalFilePath(props.src, "open"),
        },
        { type: "separator", id: "sep-img-copy" },
        {
          testID: "ctx-file-copy-path",
          label: t(loc, "md.ctxCopyPath"),
          icon: "file-text",
          onSelect: () => void Clipboard.writeText(props.src),
        },
      );
    }
    openContextMenu(entries, { x: e.pagePosition.x, y: e.pagePosition.y });
  };

  const visible = () =>
    shouldRenderInlineImageCard({
      explicit: Boolean(props.explicit),
      resolved: Boolean(resolvedSrc()),
      loadFailed: loadFailed(),
    });

  return (
    <If when={visible()}>
      <View
        role="button"
        testID={`md-inline-image-${safeId()}`}
        accessibilityLabel={fileName()}
        onPress={handleOpenLightbox}
        onContextMenu={handleContextMenu}
        hoverStyle={{ borderColor: props.palette().lineStrong }}
        style={{
          ...HOVER_TRANSITION,
          width: 248,
          maxWidth: "100%",
          backgroundColor: props.palette().bgSurface,
          borderWidth: 1,
          borderColor: props.palette().lineDefault,
          borderRadius: props.palette().radius.md,
          overflow: "hidden",
          flexDirection: "column",
          marginVertical: 4,
          cursor: "pointer",
        }}
      >
        {/* 0px filename & format title strip */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 6,
            paddingHorizontal: 8,
            paddingVertical: 4,
            backgroundColor: props.palette().bgHeader,
            borderBottomWidth: 1,
            borderBottomColor: props.palette().lineSubtle,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flex: 1, minWidth: 0 }}>
            <SolarIcon name="image" size={11} color={props.palette().textSecondary} />
            <Text
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(11),
                color: props.palette().textPrimary,
                numberOfLines: 1,
                flexShrink: 1,
              }}
            >
              {fileName()}
            </Text>
          </View>
          <Text
            testID={`md-inline-image-fmt-${safeId()}`}
            style={{
              fontFamily: FONT_MONO,
              fontSize: fs(11),
              fontWeight: "700",
              color: props.palette().textMuted,
              flexShrink: 0,
            }}
          >
            {formatTag()}
          </Text>
        </View>

        {/* Thumbnail Stage */}
        <View
          style={{
            width: "100%",
            height: 128,
            backgroundColor: props.palette().bgInput,
            alignItems: "center",
            justifyContent: "center",
            padding: 8,
          }}
        >
          <If
            when={resolvedSrc() && !loadFailed()}
            else={
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(12),
                  color: props.palette().textMuted,
                }}
              >
                {loadFailed() ? t(props.locale(), "md.imageLoadError") : t(props.locale(), "md.imageLoading")}
              </Text>
            }
          >
            <Image
              testID={`md-inline-image-el-${safeId()}`}
              src={resolvedSrc()!}
              onError={handleImageError}
              style={{
                width: 220,
                height: 110,
                objectFit: "contain",
              }}
            />
          </If>
        </View>
      </View>
    </If>
  );
}

/**
 * Converts a local Windows or POSIX file path into a properly escaped `file:///` URI
 * accepted by `nsh`'s native `<Video>` (`MediaFoundation` / `AVPlayer`).
 */
export function localPathToFileUri(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return "";
  if (/^file:\/\//i.test(trimmed)) return trimmed;
  const unc = trimmed.startsWith("\\\\");
  const body = unc ? trimmed.slice(2) : trimmed;
  let encoded = unc ? "file://" : "file:///";
  for (const ch of body) {
    if (ch === "\\") encoded += "/";
    else if (ch === " ") encoded += "%20";
    else if (ch === "#") encoded += "%23";
    else if (ch === "%") encoded += "%25";
    else if (ch === "?") encoded += "%3F";
    else encoded += ch;
  }
  return encoded;
}

/**
 * Resolves primary & fallback playback URLs for `<Video>`:
 * - Prefers authenticated Daemon HTTP Range 206 `/api/media/stream` when connected, with
 *   local `file:///` URI as automatic fallback on playback error.
 * - Uses local `file:///` directly when offline or in demo mode.
 */
export function resolveInlineVideoPlaybackSources(
  localPath: string,
  daemonStreamUrl?: string | null,
): { primarySrc: string; fallbackSrc: string | null } {
  const fileUri = localPathToFileUri(localPath);
  const stream = daemonStreamUrl?.trim() || "";
  if (stream && /^https?:\/\//i.test(stream)) {
    return {
      primarySrc: stream,
      fallbackSrc: fileUri && fileUri !== stream ? fileUri : null,
    };
  }
  return {
    primarySrc: fileUri,
    fallbackSrc: null,
  };
}

/**
 * Expandable zero-WebView native `<Video>` card for desktop chat messages (`.mp4` / `.webm` / `.mov` / `.m4v`).
 * - Default compact state: mounts ZERO `<Video>` nodes (0 MediaFoundation/AVPlayer decoder or GPU texture cost).
 * - Click "Play" (`▷ 播放`): expands inline 16:9 hardware-decoded `<Video controls paused={false} />` backed by
 *   Daemon `/api/media/stream` (Range 206) with automatic `file:///` fallback.
 * - Click "Collapse" (`收起`): unmounts `<Video>` immediately to release hardware decoder resources.
 * - Preserves direct "Open in external player" (`fs.openPath(..., "open")`) button & context menu.
 * - Strictly avoids `borderRadius` + `overflow: "hidden"` on the same View (0 Direct2D `PushLayer` surfaces).
 */
function InlineVideoCard(props: {
  path: string;
  label?: string;
  store: AnnaStore;
  palette: () => NordPalette;
  locale: () => Locale;
}) {
  const expanded = signal(false);
  const usedFallback = signal(false);
  const loadError = signal<string | null>(null);
  const naturalAspect = signal<number | null>(null);

  const fileName = () => props.label?.trim() || baseNameOf(props.path);
  const formatTag = () => extLabelOf(props.path);
  const safeId = () => baseNameOf(props.path).replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 48);

  const playbackSources = () =>
    resolveInlineVideoPlaybackSources(
      props.path,
      props.store.resolveLocalMediaStreamUrl?.(props.path),
    );

  const activeSrc = () => {
    const sources = playbackSources();
    if (usedFallback() && sources.fallbackSrc) {
      return sources.fallbackSrc;
    }
    return sources.primarySrc;
  };

  const handleOpenExternal = () => {
    void props.store.openLocalFilePath(props.path, "open");
  };

  const handleExpand = () => {
    usedFallback.set(false);
    loadError.set(null);
    expanded.set(true);
  };

  const handleCollapse = () => {
    expanded.set(false);
    loadError.set(null);
    usedFallback.set(false);
  };

  const handleContextMenu = (e: ContextMenuEvent) => {
    const loc = props.locale();
    openContextMenu(
      [
        {
          testID: "ctx-video-play",
          label: t(loc, "md.ctxPlayVideo"),
          icon: "play",
          onSelect: handleOpenExternal,
        },
        {
          testID: "ctx-file-reveal",
          label: t(loc, "md.ctxRevealInFolder"),
          icon: "folder",
          onSelect: () => void props.store.openLocalFilePath(props.path, "reveal"),
        },
        { type: "separator", id: "sep-vid-copy" },
        {
          testID: "ctx-file-copy-path",
          label: t(loc, "md.ctxCopyPath"),
          icon: "file-text",
          onSelect: () => void Clipboard.writeText(props.path),
        },
      ],
      { x: e.pagePosition.x, y: e.pagePosition.y },
    );
  };

  const stageHeight = () => {
    const ratio = naturalAspect();
    if (ratio && Number.isFinite(ratio) && ratio > 0.25) {
      // Adaptive height for a ~540px wide chat player, clamped cleanly to [180, 340]
      return Math.round(Math.max(180, Math.min(340, 540 / ratio)));
    }
    return 304; // 540 * 9 / 16
  };

  return (
    <If
      when={expanded()}
      else={
        <View
          role="button"
          testID={`md-inline-video-${safeId()}`}
          accessibilityLabel={fileName()}
          onPress={handleExpand}
          onContextMenu={handleContextMenu}
          hoverStyle={{
            borderColor: props.palette().lineStrong,
            backgroundColor: props.palette().bgElevated,
          }}
          style={{
            ...HOVER_TRANSITION,
            width: 348,
            maxWidth: "100%",
            backgroundColor: props.palette().bgSurface,
            borderWidth: 1,
            borderColor: props.palette().lineDefault,
            borderRadius: props.palette().radius.md,
            paddingHorizontal: 10,
            paddingVertical: 8,
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            marginVertical: 2,
            cursor: "pointer",
          }}
        >
          {/* Video glyph tile (no overflow: hidden -> zero PushLayer) */}
          <View
            style={{
              width: 32,
              height: 32,
              borderRadius: props.palette().radius.sm,
              backgroundColor: props.palette().accentTint,
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <FileTypeIcon
              path={props.path}
              size={16}
              color={props.palette().accentText}
              testID={`md-inline-video-icon-${safeId()}`}
            />
          </View>

          {/* Filename + format badge + subtitle */}
          <View style={{ flex: 1, minWidth: 0, flexDirection: "column", gap: 2 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
              <Text
                testID={`md-inline-video-name-${safeId()}`}
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(12),
                  color: props.palette().textPrimary,
                  numberOfLines: 1,
                  flexShrink: 1,
                }}
              >
                {fileName()}
              </Text>
              <View
                testID={`md-inline-video-badge-${safeId()}`}
                style={{
                  backgroundColor: props.palette().accentTint,
                  borderRadius: props.palette().radius.sm,
                  paddingHorizontal: 5,
                  paddingVertical: 1,
                  flexShrink: 0,
                }}
              >
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(10),
                    fontWeight: "600",
                    color: props.palette().accentText,
                  }}
                >
                  {formatTag()}
                </Text>
              </View>
            </View>
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(11),
                color: props.palette().textMuted,
                numberOfLines: 1,
              }}
            >
              {t(props.locale(), "md.videoInlinePreview")}
            </Text>
          </View>

          {/* Play inline action pill */}
          <View
            role="button"
            testID={`md-inline-video-play-${safeId()}`}
            onPress={handleExpand}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: 8,
              paddingVertical: 5,
              borderRadius: props.palette().radius.sm,
              backgroundColor: props.palette().accentTint,
              flexShrink: 0,
              cursor: "pointer",
            }}
          >
            <SolarIcon name="play" size={12} color={props.palette().accentText} />
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(11.5),
                fontWeight: "600",
                color: props.palette().accentText,
              }}
            >
              {t(props.locale(), "md.videoPlay")}
            </Text>
          </View>

          {/* Direct external player shortcut */}
          <View
            role="button"
            testID={`md-inline-video-external-${safeId()}`}
            accessibilityLabel={t(props.locale(), "md.videoOpenExternal")}
            tooltip={
              <Tooltip
                placement="top"
                offset={6}
                style={{
                  backgroundColor: props.palette().bgModal,
                  borderWidth: 1,
                  borderColor: props.palette().lineFloat,
                  borderRadius: props.palette().radius.sm,
                  paddingHorizontal: 7,
                  paddingVertical: 3,
                  boxShadow: props.palette().shadowFloatingPane,
                }}
              >
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11),
                    color: props.palette().textPrimary,
                  }}
                >
                  {t(props.locale(), "md.videoOpenExternal")}
                </Text>
              </Tooltip>
            }
            onPress={handleOpenExternal}
            hoverStyle={{ backgroundColor: props.palette().bgHover }}
            style={{
              ...HOVER_TRANSITION,
              padding: 5,
              borderRadius: props.palette().radius.sm,
              flexShrink: 0,
              cursor: "pointer",
            }}
          >
            <SolarIcon name="external-link" size={13} color={props.palette().textSecondary} />
          </View>
        </View>
      }
    >
      {/* Expanded inline native hardware-decoded <Video> player */}
      <View
        testID={`md-inline-video-player-${safeId()}`}
        onContextMenu={handleContextMenu}
        style={{
          width: "100%",
          maxWidth: 560,
          backgroundColor:
            props.palette().mode === "light"
              ? props.palette().bgFloatingPane
              : props.palette().bgInput,
          borderWidth: 1,
          borderColor:
            props.palette().mode === "light"
              ? props.palette().lineStrong
              : props.palette().lineDefault,
          borderRadius: props.palette().radius.md,
          boxShadow:
            props.palette().mode === "light" ? props.palette().shadowCard : undefined,
          marginVertical: 4,
        }}
      >
        {/* Player Header Bar */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderTopLeftRadius: Math.max(0, props.palette().radius.md - 1),
            borderTopRightRadius: Math.max(0, props.palette().radius.md - 1),
            backgroundColor: props.palette().bgHeader,
            borderBottomWidth: 1,
            borderBottomColor: props.palette().lineSubtle,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
            <FileTypeIcon
              path={props.path}
              size={14}
              color={props.palette().accentText}
              testID={`md-inline-video-player-icon-${safeId()}`}
            />
            <Text
              testID={`md-inline-video-name-${safeId()}`}
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(12),
                fontWeight: "600",
                color: props.palette().textPrimary,
                numberOfLines: 1,
                flexShrink: 1,
              }}
            >
              {fileName()}
            </Text>
            <View
              testID={`md-inline-video-badge-${safeId()}`}
              style={{
                backgroundColor: props.palette().accentTint,
                borderRadius: props.palette().radius.sm,
                paddingHorizontal: 5,
                paddingVertical: 1,
                flexShrink: 0,
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(10),
                  fontWeight: "600",
                  color: props.palette().accentText,
                }}
              >
                {formatTag()}
              </Text>
            </View>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
            <View
              role="button"
              testID={`md-inline-video-external-${safeId()}`}
              accessibilityLabel={t(props.locale(), "md.videoOpenExternal")}
              tooltip={
                <Tooltip
                  placement="top"
                  offset={6}
                  style={{
                    backgroundColor: props.palette().bgModal,
                    borderWidth: 1,
                    borderColor: props.palette().lineFloat,
                    borderRadius: props.palette().radius.sm,
                    paddingHorizontal: 7,
                    paddingVertical: 3,
                    boxShadow: props.palette().shadowFloatingPane,
                  }}
                >
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(11),
                      color: props.palette().textPrimary,
                    }}
                  >
                    {t(props.locale(), "md.videoOpenExternal")}
                  </Text>
                </Tooltip>
              }
              onPress={handleOpenExternal}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                ...HOVER_TRANSITION,
                paddingHorizontal: 6,
                paddingVertical: 3,
                borderRadius: props.palette().radius.sm,
                cursor: "pointer",
              }}
            >
              <SolarIcon name="external-link" size={13} color={props.palette().textSecondary} />
            </View>

            <View
              role="button"
              testID={`md-inline-video-collapse-${safeId()}`}
              accessibilityLabel={t(props.locale(), "md.videoCollapse")}
              onPress={handleCollapse}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                ...HOVER_TRANSITION,
                flexDirection: "row",
                alignItems: "center",
                gap: 3,
                paddingHorizontal: 7,
                paddingVertical: 3,
                borderRadius: props.palette().radius.sm,
                backgroundColor: props.palette().bgSurface,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
                cursor: "pointer",
              }}
            >
              <SolarIcon name="chevron-up" size={12} color={props.palette().textSecondary} />
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  fontWeight: "500",
                  color: props.palette().textSecondary,
                }}
              >
                {t(props.locale(), "md.videoCollapse")}
              </Text>
            </View>
          </View>
        </View>

        {/* Native 16:9 <Video> Stage (or graceful error fallback with external-open action) */}
        <If
          when={loadError() === null}
          else={
            <View
              testID={`md-inline-video-error-${safeId()}`}
              style={{
                width: "100%",
                padding: 16,
                gap: 10,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: props.palette().bgBase,
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(12),
                  color: props.palette().textSecondary,
                  textAlign: "center",
                }}
              >
                {loadError() ?? t(props.locale(), "md.videoPlaybackError")}
              </Text>
              <View
                role="button"
                testID={`md-inline-video-error-external-${safeId()}`}
                onPress={handleOpenExternal}
                hoverStyle={{ opacity: 0.9 }}
                style={{
                  ...HOVER_TRANSITION,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: props.palette().radius.sm,
                  backgroundColor: props.palette().accent,
                  cursor: "pointer",
                }}
              >
                <SolarIcon name="external-link" size={12} color={props.palette().accentFg} />
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11.5),
                    fontWeight: "600",
                    color: props.palette().accentFg,
                  }}
                >
                  {t(props.locale(), "md.videoOpenExternal")}
                </Text>
              </View>
            </View>
          }
        >
          <View
            testID={`md-inline-video-stage-${safeId()}`}
            style={{
              width: "100%",
              height: stageHeight(),
              backgroundColor: "#0B0E12",
            }}
          >
            <Video
              testID={`md-inline-video-native-${safeId()}`}
              src={activeSrc()}
              controls
              paused={false}
              onLoad={(e) => {
                loadError.set(null);
                if (e.size.width > 0 && e.size.height > 0) {
                  naturalAspect.set(e.size.width / e.size.height);
                }
              }}
              onError={(e) => {
                if (!usedFallback() && playbackSources().fallbackSrc) {
                  usedFallback.set(true);
                  return;
                }
                loadError.set(e.message || t(props.locale(), "md.videoPlaybackError"));
              }}
              style={{
                width: "100%",
                height: "100%",
              }}
            />
          </View>
        </If>
      </View>
    </If>
  );
}

// ============================================================================
// Main MarkdownMessage Component (Zero Flicker, Clear CJK Sans + Helix Mono Code)
// ============================================================================

/**
 * Code / inline-code / keyboard spans: Helix Mono with the shared CJK fallback, so Chinese
 * comments or identifiers inside code render in Microsoft YaHei UI instead of a hairline
 * system fallback face (the old bare `"Helix Mono"` left CJK to DirectWrite's guess).
 * `MARKDOWN_SANS_FONT_FAMILY` is the prose / heading / table family.
 */
export { FONT_MONO as MARKDOWN_FONT_FAMILY, FONT_SANS as MARKDOWN_SANS_FONT_FAMILY };

export type MarkdownSurface = "default" | "bubble" | "compact";

export function buildMarkdownTextViewStyles(
  p: NordPalette,
  surface: MarkdownSurface = "default",
): TextViewStyles {
  const isBubble = surface === "bubble";
  const isCompact = surface === "compact";
  const bodySize = isCompact ? 11.5 : TYPE_SCALE.body;
  const bodyLineHeight = isCompact ? lh(16, 11.5) : lh(22, TYPE_SCALE.body);
  const codeSize = isCompact ? 11 : 12;
  const rSm = p.radius.sm;
  const rMd = p.radius.md;
  return {
    root: {
      fontFamily: FONT_SANS,
      fontSize: fs(bodySize),
      lineHeight: bodyLineHeight,
      color: p.textBody,
    },
    paragraph: {
      fontFamily: FONT_SANS,
      fontSize: fs(bodySize),
      lineHeight: bodyLineHeight,
      color: p.textBody,
      marginVertical: isCompact ? 1.5 : isBubble ? 2 : 3,
    },
    heading: {
      fontFamily: FONT_SANS,
      fontWeight: "700",
      color: p.textPrimary,
    },
    heading1: {
      fontFamily: FONT_SANS,
      fontSize: fs(isCompact ? 13 : 18),
      lineHeight: isCompact ? lh(18, 13) : lh(26, 18),
      fontWeight: "700",
      color: p.textPrimary,
      marginTop: isCompact ? 5 : 8,
      marginBottom: isCompact ? 2 : 4,
    },
    heading2: {
      fontFamily: FONT_SANS,
      fontSize: fs(isCompact ? 12.5 : 16),
      lineHeight: isCompact ? lh(17.5, 12.5) : lh(24, 16),
      fontWeight: "700",
      color: p.textPrimary,
      marginTop: isCompact ? 4 : 7,
      marginBottom: isCompact ? 2 : 3,
    },
    heading3: {
      fontFamily: FONT_SANS,
      fontSize: fs(isCompact ? 12 : 15),
      lineHeight: isCompact ? lh(17, 12) : lh(22, 15),
      fontWeight: "700",
      color: p.textPrimary,
      marginTop: isCompact ? 4 : 6,
      marginBottom: 2,
    },
    heading4: {
      fontFamily: FONT_SANS,
      fontSize: fs(isCompact ? 11.5 : 14),
      lineHeight: isCompact ? lh(16, 11.5) : lh(20, 14),
      fontWeight: "700",
      color: p.textPrimary,
      marginTop: isCompact ? 3 : 5,
      marginBottom: 2,
    },
    heading5: {
      fontFamily: FONT_SANS,
      fontSize: fs(isCompact ? 11.5 : 13),
      lineHeight: isCompact ? lh(16, 11.5) : lh(19, 13),
      fontWeight: "700",
      color: p.textSecondary,
      marginTop: isCompact ? 3 : 4,
      marginBottom: 2,
    },
    heading6: {
      fontFamily: FONT_SANS,
      fontSize: fs(isCompact ? 11 : 12),
      lineHeight: isCompact ? lh(15.5, 11) : lh(18, 12),
      fontWeight: "700",
      color: p.textMuted,
      marginTop: isCompact ? 3 : 4,
      marginBottom: 2,
    },
    strong: {
      fontFamily: FONT_SANS,
      fontWeight: "700",
      color: p.textPrimary,
    },
    emphasis: {
      fontFamily: FONT_SANS,
      fontStyle: "italic",
      color: p.textBody,
    },
    strikethrough: {
      fontFamily: FONT_SANS,
      color: p.textMuted,
    },
    code: {
      fontFamily: FONT_MONO,
      fontSize: fs(codeSize),
      backgroundColor: isBubble || isCompact ? p.bgInput : p.bgSurface,
      color: p.accentText,
      borderWidth: 1,
      borderColor: isBubble || isCompact ? p.lineDefault : p.lineSubtle,
      borderRadius: rSm,
      paddingHorizontal: isCompact ? 3 : 4,
      paddingVertical: isCompact ? 0.5 : 1,
    },
    codeBlockCode: {
      fontFamily: FONT_MONO,
      fontSize: fs(codeSize),
      lineHeight: isCompact ? lh(15.5, 11) : lh(18, 12),
      color: p.textPrimary,
    },
    keyboard: {
      fontFamily: FONT_MONO,
      fontSize: fs(codeSize),
      backgroundColor: isBubble || isCompact ? p.bgInput : p.bgSurface,
      color: p.textPrimary,
      borderWidth: 1,
      borderColor: p.lineDefault,
      borderRadius: rSm,
      paddingHorizontal: isCompact ? 3 : 4,
      paddingVertical: isCompact ? 0.5 : 1,
    },
    // Classic quotation: a single 3px neutral bar on the left, indented text, no
    // box. The other three edges, the radius and the fill stay off so a quote never
    // reads like an alert card or a code block. The bar is the neutral `lineStrong`
    // rather than the accent, so it isn't a neon highlight in any theme.
    blockquote: {
      fontFamily: FONT_SANS,
      backgroundColor: "transparent",
      borderWidth: 0,
      borderLeftWidth: 3,
      borderLeftColor: p.lineStrong,
      borderRadius: 0,
      paddingLeft: isCompact ? 9 : 12,
      paddingRight: 0,
      paddingVertical: 2,
      marginVertical: isCompact ? 2 : 4,
    },
    // Alerts (`> [!NOTE]`) layer on top of `blockquote`, so they restate the full
    // box: all four 1px edges, the radius and their own padding.
    alert: {
      fontFamily: FONT_SANS,
      backgroundColor: isBubble || isCompact ? p.bgBase : p.bgSurface,
      borderWidth: 1,
      borderLeftWidth: 1,
      borderColor: p.lineDefault,
      borderLeftColor: p.lineDefault,
      borderRadius: rMd,
      paddingLeft: isCompact ? 8 : 10,
      paddingRight: isCompact ? 8 : 10,
      paddingVertical: isCompact ? 4 : 6,
      marginVertical: isCompact ? 2 : 4,
    },
    list: {
      marginVertical: isCompact ? 1.5 : isBubble ? 2 : 3,
      paddingLeft: 16,
    },
    listItem: {
      alignItems: "flex-start",
    },
    listMarker: {
      fontFamily: FONT_MONO,
      fontSize: fs(isCompact ? 11.5 : 13.5),
      lineHeight: isCompact ? lh(16, 11.5) : lh(22, 13.5),
      fontWeight: "600",
      marginTop: isCompact ? 1.5 : isBubble ? 2 : 3,
      color: p.textSecondary,
    },
    taskMarker: {
      borderRadius: rSm,
      borderColor: p.lineStrong,
      backgroundColor: p.bgInput,
    },
    taskMarkerChecked: {
      borderRadius: rSm,
      borderColor: p.accentBar,
      backgroundColor: p.accent,
    },
    link: {
      fontFamily: FONT_SANS,
      color: p.accentText,
      textDecorationLine: "underline",
      cursor: "pointer",
    },
    table: {
      marginVertical: isCompact ? 3 : 5,
      width: "100%",
      minWidth: 0,
    },
    tableScroll: {
      width: "100%",
      minWidth: 0,
    },
    // Keep Markdown tables strictly square (`borderRadius: 0`) regardless of the
    // global corner-radius setting: header fills & inner cell gridlines are sharp
    // rectangles, so a rounded outer grid frame collides at the four corners and
    // would also add a PushLayer clip pass.
    tableGrid: {
      borderColor: p.lineDefault,
      borderRadius: 0,
    },
    tableHead: {
      backgroundColor: p.bgHeader,
    },
    tableHeaderCell: {
      fontFamily: FONT_SANS,
      fontSize: fs(isCompact ? 11 : 12),
      fontWeight: "700",
      color: p.textPrimary,
      borderColor: p.lineDefault,
      paddingHorizontal: isCompact ? 6 : 8,
      paddingVertical: isCompact ? 3 : 5,
      minWidth: 0,
      flexShrink: 1,
      overflow: "hidden",
    },
    tableRow: {
      backgroundColor: "transparent",
    },
    tableCell: {
      fontFamily: FONT_SANS,
      fontSize: fs(isCompact ? 11 : 12),
      color: p.textBody,
      borderColor: p.lineDefault,
      paddingHorizontal: isCompact ? 6 : 8,
      paddingVertical: isCompact ? 3 : 5,
      minWidth: 0,
      flexShrink: 1,
      overflow: "hidden",
    },
    rule: {
      borderTopWidth: 1,
      borderColor: p.lineDefault,
      marginVertical: 8,
    },
    image: {
      borderRadius: rMd,
    },
  };
}

export interface MarkdownMessageProps {
  markdown: () => string;
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  locale: () => Locale;
  surface?: MarkdownSurface;
  streaming?: boolean;
  /** Optional trailing soft-reveal slices from `createStreamPacer` for subtle tail fade-in. */
  streamingRevealTail?: () => readonly StreamRevealSlice[];
  /** Controls visibility of the inline breathing streaming caret (defaults to `Boolean(streaming)`). */
  showStreamingCaret?: () => boolean;
  basePath?: () => string | undefined;
  sourceProjectId?: () => string | undefined;
  sourceAgentId?: () => string | undefined;
  onQuoteText?: (snippet: string) => void;
  onSelectionChange?: (selectedText: string) => void;
  /** Optional custom context-menu override (used by RightPane document preview). */
  onContextMenuRequest?: (
    event: ContextMenuEvent,
    helpers: {
      getSelectedText: () => Promise<string>;
      selectedSnapshot: () => string;
    },
  ) => void;
  /** Optional override to verify local video file existence on disk (defaults to `statLocalFileSignature`). */
  checkVideoFileExists?: (path: string) => Promise<boolean>;
  /** Optional override to verify local audio file existence on disk (defaults to `statLocalFileSignature`). */
  checkAudioFileExists?: (path: string) => Promise<boolean>;
  /** Optional override to resolve bare web URL titles (defaults to `store.resolveWebLinkTitle`). */
  resolveWebLinkTitle?: (url: string) => Promise<string | null>;
  /** Optional same-conversation gallery accessor for multi-image Lightbox navigation. */
  conversationImages?: () => readonly ImageLightboxItem[];
  testID?: string;
}

/** Grace window (ms) to preserve the last non-empty selection if right-mousedown clears it just before `onContextMenu`. */
export const SELECTION_CLEAR_GRACE_MS = 350;
/** Short window (ms) after finishing a drag selection during which a trailing click on a link is suppressed. */
export const DRAG_SELECTION_SUPPRESS_MS = 250;

/**
 * Normalizes a text selection snippet across multi-line / formatted Markdown nodes:
 * converts CRLF/CR to LF, trims trailing spaces per line, collapses 3+ consecutive
 * newlines to a single blank line, and trims outer whitespace while keeping internal line breaks.
 */
export function normalizeSelectedSnippet(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export interface SelectionSnapshotTracker {
  /** Updates tracked selection from `onSelectionChange` and returns the normalized active selection. */
  update(rawText: string, now?: number, dragging?: boolean): string;
  /** Returns the active selection, or the last non-empty selection if cleared within `graceMs`. */
  snapshot(now?: number): string;
  /** True when a non-empty text selection is currently active or a drag selection just completed. */
  shouldSuppressLinkPress(now?: number): boolean;
  /** Clears only an already-dismissed grace-window cache so a consumed selection isn't reused after deselection. */
  consumeGrace(): void;
  /** Resets active and cached selection state. */
  clear(): void;
}

/**
 * Tracks a TextView's selection across focus/pointer transitions so right-clicking and
 * pressing a self-drawn ContextMenu item never loses a partial selection and falls back to full text,
 * while also distinguishing drag-selection from ordinary clicks on inline links.
 */
export function createSelectionSnapshotTracker(
  graceMs = SELECTION_CLEAR_GRACE_MS,
  dragSuppressMs = DRAG_SELECTION_SUPPRESS_MS,
): SelectionSnapshotTracker {
  let active = "";
  let lastNonEmpty = "";
  let clearedAt = 0;
  let isDragging = false;
  let lastDragEndedAt = 0;

  return {
    update(rawText: string, now = Date.now(), dragging = false): string {
      const normalized = normalizeSelectedSnippet(rawText);
      const wasDragging = isDragging;
      isDragging = Boolean(dragging);
      if (wasDragging && !isDragging && normalized) {
        lastDragEndedAt = now;
      }
      if (normalized) {
        active = normalized;
        lastNonEmpty = normalized;
        clearedAt = 0;
        return normalized;
      }
      if (active) {
        active = "";
        clearedAt = now;
      }
      return "";
    },
    snapshot(now = Date.now()): string {
      if (active) return active;
      if (lastNonEmpty && clearedAt > 0 && now - clearedAt <= graceMs) {
        return lastNonEmpty;
      }
      return "";
    },
    shouldSuppressLinkPress(now = Date.now()): boolean {
      if (isDragging || active.length > 0) return true;
      if (lastDragEndedAt > 0 && now - lastDragEndedAt <= dragSuppressMs) {
        return true;
      }
      return false;
    },
    consumeGrace(): void {
      if (!active) {
        lastNonEmpty = "";
        clearedAt = 0;
      }
    },
    clear(): void {
      active = "";
      lastNonEmpty = "";
      clearedAt = 0;
      isDragging = false;
      lastDragEndedAt = 0;
    },
  };
}

/**
 * Captures the current text selection eagerly at context-menu open time, before clicking
 * a menu item can blur the TextView and clear its selection.
 */
export function captureContextMenuSelection(
  tracker: SelectionSnapshotTracker,
  queryNativeSelection?: () => Promise<string>,
  now?: number,
): { snapped: string; getSelectedText: () => Promise<string> } {
  const snapped = tracker.snapshot(now);
  const livePromise: Promise<string> = snapped
    ? Promise.resolve(snapped)
    : queryNativeSelection
      ? queryNativeSelection()
          .then((sel) => normalizeSelectedSnippet(sel))
          .catch(() => "")
      : Promise.resolve("");
  return {
    snapped,
    getSelectedText: (): Promise<string> => livePromise,
  };
}

/**
 * Restrained, GPUI-thread breathing caret rendered inline at the end of a streaming `TextView`.
 * Runs natively on GPUI's render thread (zero JS timer) and honors OS Reduce Motion.
 */
function StreamingCaret(props: { palette: () => NordPalette }) {
  const reduced = isAppMotionReduced();

  const pulseMotion = createMotion(
    reduced
      ? { initial: { opacity: 0.72 } }
      : {
          initial: { opacity: 0.88 },
          enter: {
            keyframes: {
              opacity: [
                { offset: 0, value: 0.9, easing: Easing.inOut(Easing.sin) },
                { offset: 0.5, value: 0.24, easing: Easing.inOut(Easing.sin) },
                { offset: 1, value: 0.9 },
              ],
            },
            duration: DEFAULT_STREAM_PACER_CONFIG.cursorPulseDurationMs,
            iterations: "infinite",
          },
        },
  );
  cleanup(() => pulseMotion.stop());

  return (
    <View
      testID="chat-streaming-caret"
      style={{
        ...pulseMotion.style,
        width: 2.5,
        height: 15,
        borderRadius: 1.5,
        marginLeft: 2,
        backgroundColor: props.palette().accentText,
      }}
    />
  );
}

const markdownTextViewStylesCache = new WeakMap<
  NordPalette,
  Map<string, TextViewStyles>
>();

function getMemoizedMarkdownTextViewStyles(
  p: NordPalette,
  surface: MarkdownSurface = "default",
): TextViewStyles {
  let byKey = markdownTextViewStylesCache.get(p);
  if (!byKey) {
    byKey = new Map<string, TextViewStyles>();
    markdownTextViewStylesCache.set(p, byKey);
  }
  const cacheKey = `${surface}:${fs(100)}`;
  const cached = byKey.get(cacheKey);
  if (cached) return cached;
  const built = buildMarkdownTextViewStyles(p, surface);
  byKey.set(cacheKey, built);
  return built;
}

interface RenderOrderedListNode {
  kind: "ordered";
  item: HierarchicalNumberedItem;
  /** Unrendered virtual ancestors (e.g., heading `### 2.` above root `2.1`). */
  rootVirtualAncestors: readonly string[];
  children: RenderHierarchicalListNode[];
}

interface RenderUnorderedGroupNode {
  kind: "unordered_group";
  items: readonly HierarchicalUnorderedItem[];
  groupPrefix: string;
  nestedUnderOrdered: boolean;
}

interface RenderFallbackUlNode {
  kind: "fallback_ul";
  block: Extract<TextViewBlock, { type: "list" }>;
  indentPx: number;
}

type RenderHierarchicalListNode =
  | RenderOrderedListNode
  | RenderUnorderedGroupNode
  | RenderFallbackUlNode;

function buildHierarchicalRenderTree(
  entries: readonly HierarchicalListEntry[],
  prefix = "",
): RenderHierarchicalListNode[] {
  const roots: RenderHierarchicalListNode[] = [];
  const stack: RenderOrderedListNode[] = [];
  let ulGroupIdx = 0;

  for (const entry of entries) {
    if (entry.kind === "ordered") {
      while (stack.length > 0 && stack[stack.length - 1]!.item.level >= entry.item.level) {
        stack.pop();
      }
      const parent = stack.length > 0 ? stack[stack.length - 1]! : null;
      const node: RenderOrderedListNode = {
        kind: "ordered",
        item: entry.item,
        rootVirtualAncestors: parent ? [] : entry.item.ancestorMarkers,
        children: [],
      };
      if (parent) {
        parent.children.push(node);
      } else {
        roots.push(node);
      }
      stack.push(node);
    } else if (entry.items && entry.items.length > 0) {
      const parent = stack.length > 0 ? stack[stack.length - 1]! : null;
      const groupNode: RenderUnorderedGroupNode = {
        kind: "unordered_group",
        items: entry.items,
        groupPrefix: parent
          ? `${parent.item.numericPrefix}-u${ulGroupIdx}`
          : `${prefix}u${ulGroupIdx}`,
        nestedUnderOrdered: Boolean(parent),
      };
      ulGroupIdx += 1;
      if (parent) {
        parent.children.push(groupNode);
      } else {
        roots.push(groupNode);
      }
    } else {
      const parent = stack.length > 0 ? stack[stack.length - 1]! : null;
      const fallback: RenderFallbackUlNode = {
        kind: "fallback_ul",
        block: entry.block,
        indentPx: parent ? 0 : entry.indentPx,
      };
      if (parent) {
        parent.children.push(fallback);
      } else {
        roots.push(fallback);
      }
    }
  }

  return roots;
}

function HierarchicalNumberedListBlock(props: {
  entries: readonly HierarchicalListEntry[];
  surface: MarkdownSurface;
  palette: () => NordPalette;
  tvStyles: () => TextViewStyles;
  itemTvStyles: () => TextViewStyles;
  onLinkPress: (url: string) => void;
  onContextMenu: (e: ContextMenuEvent) => void;
  renderCustom: (node: TextViewCustomNode) => JSX.Element;
  renderCodeBlock: (block: TextViewCodeBlock) => JSX.Element;
  renderImage: (img: TextViewImage) => JSX.Element;
}) {
  const isCompact = props.surface === "compact";
  const bodySize = isCompact ? 11.5 : TYPE_SCALE.body;
  const rowGap = isCompact ? 3 : 4;
  const tree = buildHierarchicalRenderTree(props.entries);

  const renderUnorderedItem = (ulItem: HierarchicalUnorderedItem, keyId: string): JSX.Element => {
    const childTree =
      ulItem.children.length > 0 ? buildHierarchicalRenderTree(ulItem.children, `${keyId}-`) : [];
    return (
      <View
        testID={`md-ul-item-${keyId}`}
        style={{
          width: "100%",
          flexDirection: "row",
          alignItems: "flex-start",
          gap: ulItem.markerGapPx,
        }}
      >
        <Text
          testID={`md-ul-marker-${keyId}`}
          style={{
            fontFamily: FONT_MONO,
            fontSize: fs(bodySize),
            lineHeight: isCompact ? lh(16, 11.5) : lh(22, TYPE_SCALE.body),
            fontWeight: "600",
            color: props.palette().textSecondary,
            flexShrink: 0,
          }}
        >
          {ulItem.bullet}
        </Text>
        <View
          style={{
            flex: 1,
            minWidth: 0,
            flexDirection: "column",
            gap: rowGap,
          }}
        >
          <View testID={`md-ul-body-${keyId}`} style={{ width: "100%" }}>
            <TextView
              document={{ blocks: ulItem.bodyBlocks }}
              selectable
              links="report"
              contextMenu={[]}
              styles={props.itemTvStyles()}
              onLinkPress={(e) => props.onLinkPress(e.url)}
              onContextMenu={props.onContextMenu}
              renderCustom={props.renderCustom}
              renderCodeBlock={props.renderCodeBlock}
              renderImage={props.renderImage}
            />
          </View>
          {childTree.length > 0 ? (
            <View style={{ width: "100%", flexDirection: "column", gap: rowGap }}>
              {childTree.map((childNode) => renderNode(childNode))}
            </View>
          ) : null}
        </View>
      </View>
    );
  };

  const renderNode = (node: RenderHierarchicalListNode): JSX.Element => {
    if (node.kind === "fallback_ul") {
      return (
        <View
          testID="md-numbered-nested-ul"
          style={{
            width: "100%",
            paddingLeft: node.indentPx,
          }}
        >
          <TextView
            document={{ blocks: [node.block] }}
            selectable
            links="report"
            contextMenu={[]}
            styles={props.tvStyles()}
            onLinkPress={(e) => props.onLinkPress(e.url)}
            onContextMenu={props.onContextMenu}
            renderCustom={props.renderCustom}
            renderCodeBlock={props.renderCodeBlock}
            renderImage={props.renderImage}
          />
        </View>
      );
    }

    if (node.kind === "unordered_group") {
      return (
        <View
          testID={node.nestedUnderOrdered ? "md-numbered-nested-ul" : `md-ul-group-${node.groupPrefix}`}
          style={{
            width: "100%",
            flexDirection: "column",
            gap: rowGap,
          }}
        >
          {node.items.map((ulItem, idx) => renderUnorderedItem(ulItem, `${node.groupPrefix}-${idx}`))}
        </View>
      );
    }

    const { item } = node;
    const emphasis = resolveNumberedMarkerEmphasis(item.startsWithBold);
    const rootIndentPx =
      node.rootVirtualAncestors.length > 0
        ? resolveDynamicHierarchicalIndentPx(
            node.rootVirtualAncestors,
            fs(bodySize),
            item.markerGapPx,
          )
        : 0;

    return (
      <View
        testID={`md-numbered-item-${item.numericPrefix}`}
        style={{
          width: "100%",
          flexDirection: "row",
          alignItems: "flex-start",
          paddingLeft: rootIndentPx,
          gap: item.markerGapPx,
        }}
      >
        <Text
          testID={`md-numbered-marker-${item.numericPrefix}`}
          style={{
            fontFamily: FONT_MONO,
            fontSize: fs(bodySize),
            lineHeight: isCompact ? lh(16, 11.5) : lh(22, TYPE_SCALE.body),
            fontWeight: emphasis.fontWeight,
            color:
              emphasis.tone === "primary"
                ? props.palette().textPrimary
                : props.palette().textSecondary,
            flexShrink: 0,
          }}
        >
          {item.marker}
        </Text>
        <View
          style={{
            flex: 1,
            minWidth: 0,
            flexDirection: "column",
            gap: rowGap,
          }}
        >
          <View testID={`md-numbered-body-${item.numericPrefix}`} style={{ width: "100%" }}>
            <TextView
              document={{ blocks: item.bodyBlocks }}
              selectable
              links="report"
              contextMenu={[]}
              styles={props.itemTvStyles()}
              onLinkPress={(e) => props.onLinkPress(e.url)}
              onContextMenu={props.onContextMenu}
              renderCustom={props.renderCustom}
              renderCodeBlock={props.renderCodeBlock}
              renderImage={props.renderImage}
            />
          </View>
          {node.children.length > 0 ? (
            <View style={{ width: "100%", flexDirection: "column", gap: rowGap }}>
              {node.children.map((childNode) => renderNode(childNode))}
            </View>
          ) : null}
        </View>
      </View>
    );
  };

  return (
    <View
      testID="md-numbered-list"
      style={{
        width: "100%",
        flexDirection: "column",
        gap: rowGap,
        marginVertical: isCompact ? 2 : 3,
      }}
    >
      {tree.map((node) => renderNode(node))}
    </View>
  );
}

export function MarkdownMessage(props: MarkdownMessageProps) {
  let textViewRef: TextViewRef | null = null;
  const selectionTracker = createSelectionSnapshotTracker();
  const streamingBlockCache = props.streaming ? createStreamingBlockReuseCache() : undefined;
  const initialMd = props.markdown();
  const initialHasBareCode = hasBareCodeFilenameCandidate(initialMd);
  const initialBasePath = initialHasBareCode ? props.basePath?.()?.trim() : undefined;
  const initialWsIndex =
    initialBasePath && initialHasBareCode
      ? getCachedWorkspaceBasenames(initialBasePath, props.store.isDemoMode)
      : null;
  const workspaceBasenameIndex = signal<Map<string, string> | null>(initialWsIndex);

  effect(() => {
    const md = props.markdown();
    if (!hasBareCodeFilenameCandidate(md)) {
      return;
    }
    const bp = props.basePath?.()?.trim();
    if (!bp) {
      return;
    }
    const cached = getCachedWorkspaceBasenames(bp, props.store.isDemoMode);
    if (cached) {
      if (workspaceBasenameIndex() !== cached) {
        workspaceBasenameIndex.set(cached);
      }
      return;
    }
    let cancelled = false;
    void indexWorkspaceBasenames(bp, props.store.isDemoMode).then((map) => {
      if (!cancelled && workspaceBasenameIndex() !== map) {
        workspaceBasenameIndex.set(map);
      }
    });
    cleanup(() => {
      cancelled = true;
    });
  });

  const projectAgentFilesMap = computed<Map<string, string>>(() => {
    const bp = props.basePath?.()?.trim();
    if (!bp) return EMPTY_STRING_MAP;
    const allProjs = props.store.projects();
    const matched = allProjs.find((p) => p.path.trim() === bp) ?? props.store.activeProject();
    return getSharedProjectAgentFilesMap(matched.agents, bp);
  });

  // Resolved titles for bare public HTTP(S) URLs (pre-seeded from store cache for zero-flash re-renders)
  const resolvedWebTitles = signal<Map<string, string>>(new Map());
  const webTitlesVersion = signal(0);
  const attemptedWebUrls = new Set<string>();

  const enriched = computed(() => {
    const md = props.markdown();
    const needsBareCode = hasBareCodeFilenameCandidate(md);
    const needsBasePath =
      needsBareCode || md.includes("](") || md.includes("/") || md.includes("\\");
    const bp = needsBasePath ? props.basePath?.() : undefined;
    const wsIdx = needsBareCode ? workspaceBasenameIndex() : null;
    const agIdx = needsBareCode ? projectAgentFilesMap() : EMPTY_STRING_MAP;
    const hasIndex = Boolean((wsIdx && wsIdx.size > 0) || agIdx.size > 0);
    const resolveBareFile =
      bp && hasIndex
        ? (name: string): string | null => {
            const key = name.trim().toLowerCase();
            if (!key) return null;
            return wsIdx?.get(key) ?? agIdx.get(key) ?? null;
          }
        : undefined;
    const cacheIdentity = resolveBareFile
      ? `${getIndexMapId(wsIdx)}:${getIndexMapId(agIdx)}`
      : "";
    const titlesMap = resolvedWebTitles();
    const titleVer = webTitlesVersion();
    const webTitlesKey =
      titlesMap.size > 0
        ? `${titleVer}:${Array.from(titlesMap.entries())
            .map(([u, ttl]) => `${u}=${ttl}`)
            .join("|")}`
        : "";
    return buildEnrichedMarkdownDocument(md, {
      streaming: props.streaming,
      basePath: bp,
      resolveBareFile,
      cacheIdentity,
      streamingBlockCache,
      revealTail: props.streaming ? props.streamingRevealTail?.() : undefined,
      revealBaseColor: props.streaming ? props.palette().textBody : undefined,
      resolvedWebTitles: titlesMap.size > 0 ? titlesMap : undefined,
      webTitlesKey,
    });
  });

  // Silently resolve bare public HTTP(S) URLs via `web.resolveLinkTitle` once message settles
  effect(() => {
    if (props.streaming) return;
    const bareUrls = enriched().extractedBareWebUrls;
    if (bareUrls.length === 0) return;
    const resolver = props.resolveWebLinkTitle ?? props.store.resolveWebLinkTitle;
    if (!resolver) return;

    let cancelled = false;
    const immediateUpdates: Array<[string, string]> = [];
    const toFetch: string[] = [];

    const currentResolved = untracked(resolvedWebTitles);
    for (const url of bareUrls) {
      if (currentResolved.has(url)) continue;
      if (!props.resolveWebLinkTitle) {
        const cached = props.store.getCachedWebLinkTitle?.(url);
        if (typeof cached === "string" && cached.trim()) {
          immediateUpdates.push([url, cached.trim()]);
          continue;
        }
        if (cached === null) continue;
      }
      if (attemptedWebUrls.has(url)) continue;
      attemptedWebUrls.add(url);
      toFetch.push(url);
    }

    if (immediateUpdates.length > 0) {
      resolvedWebTitles.update((prev) => {
        const next = new Map(prev);
        for (const [u, title] of immediateUpdates) next.set(u, title);
        return next;
      });
      webTitlesVersion.update((v) => v + 1);
    }

    for (const url of toFetch) {
      void resolver(url).then((title) => {
        if (cancelled) return;
        const clean = typeof title === "string" ? title.trim() : "";
        if (!clean) return;
        resolvedWebTitles.update((prev) => {
          if (prev.get(url) === clean) return prev;
          const next = new Map(prev);
          next.set(url, clean);
          return next;
        });
        webTitlesVersion.update((v) => v + 1);
      });
    }

    cleanup(() => {
      cancelled = true;
    });
  });

  // Verify local video files exist on disk before rendering bottom playback cards
  const verifiedVideoPaths = signal<Set<string>>(new Set());

  effect(() => {
    const videos = enriched().extractedVideos;
    if (videos.length === 0) return;

    // Preserve demo-mode fixture previews unless an explicit verifier override is passed
    if (props.store.isDemoMode && !props.checkVideoFileExists) {
      const next = new Set(videos.map((v) => normalizeImageDedupKey(v.path)));
      verifiedVideoPaths.set(next);
      return;
    }

    let cancelled = false;
    const checkExists =
      props.checkVideoFileExists ??
      (async (p: string) => (await statLocalFileSignature(p)) !== null);

    for (const vid of videos) {
      const key = normalizeImageDedupKey(vid.path);
      void checkExists(vid.path)
        .then((exists) => {
          if (cancelled) return;
          verifiedVideoPaths.update((prev) => {
            const has = prev.has(key);
            if (exists && !has) {
              const next = new Set(prev);
              next.add(key);
              return next;
            }
            if (!exists && has) {
              const next = new Set(prev);
              next.delete(key);
              return next;
            }
            return prev;
          });
        })
        .catch(() => {
          // Non-existent or inaccessible file stays hidden
        });
    }

    cleanup(() => {
      cancelled = true;
    });
  });

  const visibleExtractedVideos = computed(() => {
    const all = enriched().extractedVideos;
    if (all.length === 0) return all;
    if (props.store.isDemoMode && !props.checkVideoFileExists) return all;
    const verified = verifiedVideoPaths();
    if (verified.size === 0) return [];
    return all.filter((v) => verified.has(normalizeImageDedupKey(v.path)));
  });

  // Verify local audio files exist on disk before rendering inline audio player cards
  const verifiedAudioPaths = signal<Set<string>>(new Set());

  effect(() => {
    const audios = enriched().extractedAudios;
    if (audios.length === 0) return;

    if (props.store.isDemoMode && !props.checkAudioFileExists) {
      const next = new Set(audios.map((a) => normalizeImageDedupKey(a.path)));
      verifiedAudioPaths.set(next);
      return;
    }

    let cancelled = false;
    const checkExists =
      props.checkAudioFileExists ??
      (async (p: string) => (await statLocalFileSignature(p)) !== null);

    for (const aud of audios) {
      const key = normalizeImageDedupKey(aud.path);
      void checkExists(aud.path)
        .then((exists) => {
          if (cancelled) return;
          verifiedAudioPaths.update((prev) => {
            const has = prev.has(key);
            if (exists && !has) {
              const next = new Set(prev);
              next.add(key);
              return next;
            }
            if (!exists && has) {
              const next = new Set(prev);
              next.delete(key);
              return next;
            }
            return prev;
          });
        })
        .catch(() => {
          // Non-existent or inaccessible audio file stays hidden
        });
    }

    cleanup(() => {
      cancelled = true;
    });
  });

  const visibleExtractedAudios = computed(() => {
    const all = enriched().extractedAudios;
    if (all.length === 0) return all;
    if (props.store.isDemoMode && !props.checkAudioFileExists) return all;
    const verified = verifiedAudioPaths();
    if (verified.size === 0) return [];
    return all.filter((a) => verified.has(normalizeImageDedupKey(a.path)));
  });

  const tvStyles = computed<TextViewStyles>(() =>
    getMemoizedMarkdownTextViewStyles(props.palette(), props.surface ?? "default"),
  );

  const numberedItemTvStyles = computed<TextViewStyles>(() => {
    const base = tvStyles();
    return {
      ...base,
      paragraph: {
        ...(base.paragraph as Record<string, unknown>),
        marginVertical: 0,
      },
    };
  });

  const captureSelectionAtMenuOpen = () =>
    captureContextMenuSelection(
      selectionTracker,
      textViewRef ? () => textViewRef!.selectedText({ format: "plain" }) : undefined,
    );

  const handleTextViewContextMenu = (e: ContextMenuEvent) => {
    const captured = captureSelectionAtMenuOpen();
    if (props.onContextMenuRequest) {
      props.onContextMenuRequest(e, {
        getSelectedText: captured.getSelectedText,
        selectedSnapshot: () => captured.snapped,
      });
      return;
    }
    const loc = props.locale();
    const fallbackFullText = normalizeSelectedSnippet(props.markdown());
    const resolveCapturedTarget = async (): Promise<string> => {
      const selected = await captured.getSelectedText();
      selectionTracker.consumeGrace();
      return selected || fallbackFullText;
    };
    const hasContent = Boolean(captured.snapped || fallbackFullText);
    const entries: ContextMenuEntry[] = [
      {
        testID: "ctx-msg-copy",
        label: t(loc, "common.copy"),
        icon: "file-text",
        shortcut: platform.os === "macos" ? "⌘C" : "Ctrl+C",
        disabled: !hasContent,
        onSelect: () => {
          void resolveCapturedTarget().then((text) => {
            if (text) void Clipboard.writeText(text);
          });
        },
      },
    ];
    if (props.onQuoteText) {
      const onQuote = props.onQuoteText;
      entries.push({
        testID: "ctx-msg-quote",
        label: t(loc, "chat.quoteToChat"),
        icon: "chat",
        disabled: !hasContent,
        onSelect: () => {
          void resolveCapturedTarget().then((text) => {
            if (text) onQuote(text);
          });
        },
      });
    }
    openContextMenu(entries, { x: e.pagePosition.x, y: e.pagePosition.y });
  };

  const shouldSuppressLinkPress = () => selectionTracker.shouldSuppressLinkPress();

  const handleLinkPress = (url: string) => {
    if (shouldSuppressLinkPress()) return;
    const action = resolveMarkdownLinkAction(url, props.basePath?.(), {
      isPluginAssociated: (p) => props.store.hasPluginFileAssociation(p),
    });
    dispatchMarkdownLinkAction(action, {
      openImage: (path, label, preferredSrc) =>
        props.store.openLocalImageLightbox(
          path,
          label,
          preferredSrc,
          props.conversationImages ? { gallery: props.conversationImages() } : undefined,
        ),
      openVideo: (path) => props.store.openLocalFilePath(path, "open"),
      openHtmlInBrowser: (path) => props.store.openLocalFilePath(path, "browser"),
      openPluginFile: (path) => props.store.tryOpenFileWithPlugin(path),
      openRightPane: (path, options) => {
        const srcProj = props.sourceProjectId?.();
        const srcAg = props.sourceAgentId?.();
        return props.store.openLocalFilePreview(path, {
          ...options,
          ...(srcProj ? { sourceProjectId: srcProj } : {}),
          ...(srcAg ? { sourceAgentId: srcAg } : {}),
        });
      },
      openLocalFile: (path) => props.store.openLocalFilePath(path),
      openExternalUrl: (targetUrl) => openExternalWebUrl(targetUrl),
    });
  };

  const renderCustom = (node: TextViewCustomNode) => {
    if (node.name === "hexColor" && node.attributes?.hex) {
      return (
        <HexColorChip
          hex={node.attributes.hex}
          raw={node.attributes.raw ?? node.attributes.hex}
          compact={props.surface === "compact"}
          palette={props.palette}
        />
      );
    }
    if (node.name === "webLink" && node.attributes?.url && node.attributes?.title) {
      return (
        <WebLinkTitleChip
          url={node.attributes.url}
          title={node.attributes.title}
          surface={props.surface ?? "default"}
          shouldSuppressPress={shouldSuppressLinkPress}
          onFallbackContextMenu={handleTextViewContextMenu}
          palette={props.palette}
          locale={props.locale}
        />
      );
    }
    if (node.name === "fileLink" && node.attributes?.path) {
      const parsedLine = node.attributes.line ? Number.parseInt(node.attributes.line, 10) : undefined;
      const parsedEndLine = node.attributes.endLine
        ? Number.parseInt(node.attributes.endLine, 10)
        : undefined;
      return (
        <FileLinkChip
          path={node.attributes.path}
          label={node.attributes.label ?? baseNameOf(node.attributes.path)}
          isImage={node.attributes.kind === "image"}
          isVideo={node.attributes.kind === "video"}
          compact={props.surface === "compact"}
          inTable={node.attributes.inTable === "true"}
          line={parsedLine && Number.isFinite(parsedLine) ? parsedLine : undefined}
          endLine={parsedEndLine && Number.isFinite(parsedEndLine) ? parsedEndLine : undefined}
          fragment={node.attributes.fragment}
          sourceProjectId={props.sourceProjectId?.()}
          sourceAgentId={props.sourceAgentId?.()}
          shouldSuppressPress={shouldSuppressLinkPress}
          onFallbackContextMenu={handleTextViewContextMenu}
          conversationImages={props.conversationImages}
          store={props.store}
          palette={props.palette}
          locale={props.locale}
        />
      );
    }
    if (node.name === "anna-numbered-list" && Array.isArray(node.data)) {
      return (
        <HierarchicalNumberedListBlock
          entries={node.data as HierarchicalListEntry[]}
          surface={props.surface ?? "default"}
          palette={props.palette}
          tvStyles={tvStyles}
          itemTvStyles={numberedItemTvStyles}
          onLinkPress={handleLinkPress}
          onContextMenu={handleTextViewContextMenu}
          renderCustom={renderCustom}
          renderCodeBlock={renderCodeBlock}
          renderImage={renderImage}
        />
      );
    }
    return (
      <Text style={{ fontFamily: FONT_MONO, fontSize: fs(13), color: props.palette().textBody }}>
        {node.text ?? ""}
      </Text>
    );
  };

  const renderCodeBlock = (block: TextViewCodeBlock) => {
    const canvasKind = resolveInlineCanvasLanguage(block.language);
    if (canvasKind) {
      const trailingUnclosed = props.streaming ? enriched().trailingUnclosedCode : null;
      const isUnclosed =
        Boolean(props.streaming) &&
        (block.id === STREAMING_UNCLOSED_CODE_BLOCK_ID ||
          (trailingUnclosed !== null &&
            (block.language ?? "").trim().toLowerCase() === trailingUnclosed.language &&
            block.code.replace(/\n$/, "") === trailingUnclosed.code.replace(/\n$/, "")));
      return (
        <InlineCanvasCard
          kind={canvasKind}
          code={block.code}
          language={block.language ?? canvasKind}
          streaming={Boolean(props.streaming)}
          unclosed={isUnclosed}
          palette={props.palette}
          locale={props.locale}
        />
      );
    }
    return <CodeBlockCard block={block} palette={props.palette} locale={props.locale} />;
  };

  const renderImage = (img: TextViewImage) => (
    <InlineImageCard
      src={img.src}
      alt={img.alt}
      explicit
      conversationImages={props.conversationImages}
      store={props.store}
      palette={props.palette}
      themeMode={props.themeMode}
      locale={props.locale}
    />
  );

  const showCaret = () =>
    props.showStreamingCaret ? props.showStreamingCaret() : Boolean(props.streaming);
  const hasFrontmatter = () => enriched().frontmatter !== null;
  const hasBodyBlocks = () => enriched().doc.blocks.length > 0;

  return (
    <View testID={props.testID ?? "md-message-root"} style={{ width: "100%", minWidth: 0, flexDirection: "column", gap: 4 }}>
      <If when={enriched().frontmatter}>
        {(fmAcc) => (
          <FrontmatterCard
            frontmatter={fmAcc}
            surface={props.surface ?? "default"}
            hasBody={hasBodyBlocks}
            palette={props.palette}
          />
        )}
      </If>

      <If when={!hasFrontmatter() || hasBodyBlocks() || showCaret()}>
        <TextView
          ref={(el) => {
            textViewRef = el;
          }}
          document={enriched().doc}
          streamingCaret={showCaret() ? <StreamingCaret palette={props.palette} /> : undefined}
          selectable
          links="report"
          contextMenu={[]}
          tableScrollbar
          styles={tvStyles()}
          onLinkPress={(e) => handleLinkPress(e.url)}
          onSelectionChange={(e) => {
            const sel = selectionTracker.update(e.text ?? "", Date.now(), e.dragging);
            props.onSelectionChange?.(sel);
          }}
          onContextMenu={handleTextViewContextMenu}
          renderCustom={renderCustom}
          renderCodeBlock={renderCodeBlock}
          renderImage={renderImage}
        />
      </If>

      {/* Bare/linked local image references (PNG / JPG / WEBP / GIF / BMP / SVG / ICO) previewed inline */}
      <If when={enriched().extractedImages.length > 0}>
        <View
          testID="md-extracted-images-row"
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            gap: 8,
            marginTop: 2,
          }}
        >
          <Each of={enriched().extractedImages} key={(img) => img.path}>
            {(imgAccessor) => {
              const img = () => imgAccessor();
              return (
                <InlineImageCard
                  src={img().path}
                  alt={img().label}
                  explicit={false}
                  conversationImages={props.conversationImages}
                  store={props.store}
                  palette={props.palette}
                  themeMode={props.themeMode}
                  locale={props.locale}
                />
              );
            }}
          </Each>
        </View>
      </If>

      {/* Bare/linked local video references (.mp4 / .webm / .mov / .m4v) rendered only after disk existence check */}
      <If when={visibleExtractedVideos().length > 0}>
        <View
          testID="md-extracted-videos-row"
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            gap: 8,
            marginTop: 2,
          }}
        >
          <Each of={visibleExtractedVideos()} key={(vid) => vid.path}>
            {(vidAccessor) => {
              const vid = () => vidAccessor();
              return (
                <InlineVideoCard
                  path={vid().path}
                  label={vid().label}
                  store={props.store}
                  palette={props.palette}
                  locale={props.locale}
                />
              );
            }}
          </Each>
        </View>
      </If>

      {/* Bare/linked local audio references (.mp3 / .wav / .m4a / .ogg / .flac / .aac) rendered as native AudioPlayer cards */}
      <If when={visibleExtractedAudios().length > 0}>
        <View
          testID="md-extracted-audios-row"
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            gap: 8,
            marginTop: 2,
          }}
        >
          <Each of={visibleExtractedAudios()} key={(aud) => aud.path}>
            {(audAccessor) => {
              const aud = () => audAccessor();
              return (
                <InlineAudioCard
                  path={aud().path}
                  label={aud().label}
                  store={props.store}
                  palette={props.palette}
                  locale={props.locale}
                />
              );
            }}
          </Each>
        </View>
      </If>
    </View>
  );
}
