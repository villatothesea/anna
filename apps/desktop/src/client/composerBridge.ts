import fs from "fs/promises";
import { signal, Storage } from "nsh";
import { toFileUri } from "./localFs";
import type { ChatAttachment } from "./types";

/**
 * Cross-pane bridge into the active ChatView composer:
 * - `addPathToComposer` turns a local file/folder path into an attachment chip.
 * - an in-app file drag (FileTreePane row -> composer), hit-tested against the
 *   composer's measured page rect, since nsh has no view-to-view drag & drop API
 *   (only OS file drops via `onFileDrop`).
 */

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp|ico|heic)$/i;
const MD_EXT_RE = /\.(md|mdx|markdown)$/i;
const CODE_EXT_RE =
  /\.(ts|tsx|js|jsx|mjs|cjs|rs|py|go|json|toml|yaml|yml|css|scss|html|sql|sh|ps1|txt|log|c|cpp|h|java|kt|swift)$/i;

/** MIME type marking a folder attachment (sent as kind "file" + its full path). */
export const FOLDER_MIME = "inode/directory";

let seq = 1;

export function localPathToAttachment(fullPath: string, isDir: boolean): ChatAttachment {
  const trimmed = fullPath.replace(/[\\/]+$/, "") || fullPath;
  const name = trimmed.split(/[\\/]/).pop() || fullPath;
  const id = `att-fs-${Date.now()}-${seq++}`;
  if (isDir) {
    return { id, name, kind: "file", mimeType: FOLDER_MIME, path: fullPath };
  }
  if (IMAGE_EXT_RE.test(name)) {
    return { id, name, kind: "image", mimeType: "image/*", path: fullPath, previewUrl: toFileUri(fullPath) };
  }
  if (MD_EXT_RE.test(name)) {
    return { id, name, kind: "markdown", mimeType: "text/markdown", path: fullPath };
  }
  if (CODE_EXT_RE.test(name)) {
    return { id, name, kind: "code", mimeType: "text/plain", path: fullPath };
  }
  return { id, name, kind: "file", mimeType: "application/octet-stream", path: fullPath };
}

// ---------------------------------------------------------------------------
// Composer sink (the mounted ChatView registers itself)
// ---------------------------------------------------------------------------

type ComposerSink = (items: ChatAttachment[]) => void;
type ComposerMeasure = () => Promise<{ x: number; y: number; width: number; height: number } | null>;
type ComposerFocus = () => void;

let sink: ComposerSink | null = null;
let measureComposer: ComposerMeasure | null = null;
let focusComposer: ComposerFocus | null = null;
let queued: ChatAttachment[] = [];

export function registerComposer(target: {
  add: ComposerSink;
  measure: ComposerMeasure;
  focus?: ComposerFocus;
}): () => void {
  sink = target.add;
  measureComposer = target.measure;
  focusComposer = target.focus ?? null;
  if (queued.length > 0) {
    const pending = queued;
    queued = [];
    target.add(pending);
  }
  return () => {
    if (sink === target.add) sink = null;
    if (measureComposer === target.measure) measureComposer = null;
    if (focusComposer === (target.focus ?? null)) focusComposer = null;
  };
}

/** `file:` URL (or a plain path) -> local Windows/POSIX path. */
export function fileUriToPath(raw: string): string {
  if (!/^file:/i.test(raw)) return raw;
  let p = decodeURIComponent(raw.replace(/^file:\/\/\/?/i, ""));
  if (/^[A-Za-z]:[\\/]/.test(p)) return p.replace(/\//g, "\\");
  if (!p.startsWith("/")) p = `/${p}`;
  return p;
}

/** Files / folders dropped from the OS file manager -> attachments (folders detected via stat). */
export async function osDropToAttachments(uris: string[]): Promise<ChatAttachment[]> {
  return Promise.all(
    uris.map(async (u) => {
      const p = fileUriToPath(u);
      let isDir = false;
      try {
        isDir = (await fs.stat(p)).isDirectory();
      } catch {
        isDir = false;
      }
      return localPathToAttachment(p, isDir);
    }),
  );
}

/** Focuses the currently mounted ChatView composer input (no-op if unmounted). */
export function focusChatComposer(): void {
  focusComposer?.();
}

/** Adds a local file/folder to the active composer as an attachment chip. */
export function addPathToComposer(fullPath: string, isDir: boolean): void {
  const att = localPathToAttachment(fullPath, isDir);
  if (sink) sink([att]);
  else queued.push(att);
}

/**
 * Adds an image (local path, uploaded URL, or dataUrl attachment) to the active composer
 * as an attachment chip (deduplicated by path/URL inside ChatView) and focuses the input.
 */
export function addImageToComposer(input: {
  path?: string;
  src?: string;
  name?: string;
  mimeType?: string;
  sizeBytes?: number;
  dataUrl?: string;
  previewUrl?: string;
}): boolean {
  const cleanPath = input.path?.trim();
  let att: ChatAttachment;
  if (cleanPath) {
    const base = localPathToAttachment(cleanPath, false);
    att = {
      ...base,
      kind: "image",
      name: input.name?.trim() || base.name,
      mimeType: input.mimeType?.trim() || base.mimeType || "image/*",
      ...(input.previewUrl ? { previewUrl: input.previewUrl } : {}),
      ...(input.dataUrl ? { dataUrl: input.dataUrl } : {}),
      ...(typeof input.sizeBytes === "number" && input.sizeBytes > 0
        ? { sizeBytes: input.sizeBytes }
        : {}),
    };
  } else {
    const previewUrl = input.previewUrl?.trim() || input.src?.trim() || "";
    const dataUrl = input.dataUrl?.trim() || "";
    if (!previewUrl && !dataUrl) return false;
    const id = `att-img-${Date.now()}-${seq++}`;
    att = {
      id,
      name: input.name?.trim() || "image.png",
      kind: "image",
      mimeType: input.mimeType?.trim() || "image/*",
      ...(previewUrl ? { previewUrl } : {}),
      ...(dataUrl ? { dataUrl } : {}),
      ...(typeof input.sizeBytes === "number" && input.sizeBytes > 0
        ? { sizeBytes: input.sizeBytes }
        : {}),
    };
  }
  if (sink) sink([att]);
  else queued.push(att);
  focusComposer?.();
  return true;
}

// ---------------------------------------------------------------------------
// In-app file drag (FileTreePane -> composer)
// ---------------------------------------------------------------------------

export interface FileDragPayload {
  path: string;
  isDir: boolean;
}

let dragPayload: FileDragPayload | null = null;
let dropRect: { x: number; y: number; width: number; height: number } | null = null;
let lastPoint: { x: number; y: number } | null = null;

/** Whether a file drag is in flight. */
export const fileDragActive = signal(false);
/** Whether the in-flight file drag is over the composer (drives its accent outline). */
export const composerDropHover = signal(false);

const hits = (x: number, y: number) =>
  Boolean(
    dropRect &&
      x >= dropRect.x &&
      x <= dropRect.x + dropRect.width &&
      y >= dropRect.y &&
      y <= dropRect.y + dropRect.height,
  );

export function beginFileDrag(payload: FileDragPayload): void {
  dragPayload = payload;
  dropRect = null;
  lastPoint = null;
  fileDragActive.set(true);
  composerDropHover.set(false);
  const measure = measureComposer;
  if (!measure) return;
  void measure()
    .then((rect) => {
      if (dragPayload !== payload) return;
      dropRect = rect;
      if (lastPoint) composerDropHover.set(hits(lastPoint.x, lastPoint.y));
    })
    .catch(() => {});
}

export function moveFileDrag(x: number, y: number): void {
  if (!dragPayload) return;
  lastPoint = { x, y };
  const over = hits(x, y);
  if (over !== composerDropHover()) composerDropHover.set(over);
}

/** Ends the drag at (x, y); drops onto the composer when over it. Returns whether it dropped. */
export function endFileDrag(x?: number, y?: number): boolean {
  const payload = dragPayload;
  const over = payload !== null && x !== undefined && y !== undefined ? hits(x, y) : false;
  dragPayload = null;
  dropRect = null;
  lastPoint = null;
  fileDragActive.set(false);
  composerDropHover.set(false);
  if (payload && over) {
    addPathToComposer(payload.path, payload.isDir);
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Composer ordered-list Shift+Enter auto-numbering (pure text transform)
// ---------------------------------------------------------------------------

/** Matches an ordered list prefix on a line up to the caret, e.g. `1. `, `  10) `. */
const ORDERED_LIST_LINE_RE = /^(\s*)(\d+)([.)]\s+)(.*)$/;

export interface OrderedListNewlineResult {
  /** Updated full text after handling Shift+Enter. */
  value: string;
  /** Caret offset (UTF-16 units) after the edit. */
  selection: number;
  /** `"continue"` inserted the next list number; `"exit"` cleared an empty prefix and inserted a plain newline. */
  kind: "continue" | "exit";
}

/**
 * Computes the text and caret position when the user presses `Shift+Enter` inside a multiline
 * composer at `[selectionStart, selectionEnd]`.
 *
 * - Current line has a valid numbered prefix (`1. `, `2. `, `10. `, `  3) `) plus content:
 *   inserts `\n<indent><n+1><delim>` at the selection and places the caret right after it.
 * - Current line has only an empty numbered prefix (no content before or after the caret on that line):
 *   clears the empty prefix and inserts a plain `\n` so the user exits the numbered list cleanly.
 * - Otherwise returns `null` (caller keeps normal newline behavior).
 */
export function computeOrderedListNewline(
  text: string,
  selectionStart: number,
  selectionEnd: number = selectionStart,
): OrderedListNewlineResult | null {
  const start = Math.max(0, Math.min(selectionStart, text.length));
  const end = Math.max(start, Math.min(selectionEnd, text.length));

  const lineStart = start === 0 ? 0 : text.lastIndexOf("\n", start - 1) + 1;
  const beforeCaret = text.slice(lineStart, start);
  const match = ORDERED_LIST_LINE_RE.exec(beforeCaret);
  if (!match) return null;

  const indent = match[1] ?? "";
  const numStr = match[2] ?? "0";
  const delim = match[3] ?? ". ";
  const contentBeforeCaret = match[4] ?? "";

  const nextNl = text.indexOf("\n", end);
  const lineEnd = nextNl === -1 ? text.length : nextNl;
  const contentAfterCaret = text.slice(end, lineEnd);

  // Empty prefix (e.g. freshly auto-inserted `3. `) -> strip prefix & insert plain newline to exit list.
  if (contentBeforeCaret.trim().length === 0 && contentAfterCaret.trim().length === 0) {
    return {
      value: `${text.slice(0, lineStart)}\n${text.slice(lineEnd)}`,
      selection: lineStart + 1,
      kind: "exit",
    };
  }

  const nextNum = Number.parseInt(numStr, 10) + 1;
  const insertion = `\n${indent}${nextNum}${delim}`;
  return {
    value: `${text.slice(0, start)}${insertion}${text.slice(end)}`,
    selection: start + insertion.length,
    kind: "continue",
  };
}

/**
 * Infers the `[start, end]` range in `prev` that was replaced by a single newline (`\n` or `\r\n`)
 * to produce `next`, preferring `[hintStart, hintEnd]` when it matches exactly.
 * Returns `null` if the edit was not a single-newline insertion.
 */
export function detectSingleNewlineInsertion(
  prev: string,
  next: string,
  hintStart?: number,
  hintEnd?: number,
): { start: number; end: number } | null {
  const normNext = next.includes("\r\n") ? next.replace(/\r\n/g, "\n") : next;
  const normPrev = prev.includes("\r\n") ? prev.replace(/\r\n/g, "\n") : prev;

  if (hintStart !== undefined && hintEnd !== undefined) {
    const hs = Math.max(0, Math.min(hintStart, normPrev.length));
    const he = Math.max(hs, Math.min(hintEnd, normPrev.length));
    if (`${normPrev.slice(0, hs)}\n${normPrev.slice(he)}` === normNext) {
      return { start: hs, end: he };
    }
  }

  let prefix = 0;
  const minLen = Math.min(normPrev.length, normNext.length);
  while (prefix < minLen && normPrev.charCodeAt(prefix) === normNext.charCodeAt(prefix)) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < normPrev.length - prefix &&
    suffix < normNext.length - prefix &&
    normPrev.charCodeAt(normPrev.length - 1 - suffix) ===
      normNext.charCodeAt(normNext.length - 1 - suffix)
  ) {
    suffix += 1;
  }

  const inserted = normNext.slice(prefix, normNext.length - suffix);
  if (inserted !== "\n") return null;
  return { start: prefix, end: normPrev.length - suffix };
}

// ---------------------------------------------------------------------------
// Composer first/last line arrow-key boundary jump (macOS-style)
// ---------------------------------------------------------------------------

export type ComposerArrowDirection = "up" | "down";

export interface ComposerSelectionRange {
  start: number;
  end: number;
}

/**
 * Computes the next `[start, end]` selection for macOS-style boundary arrow navigation
 * inside a multiline composer:
 *
 * - `direction === "up"`: when the selection start is on the **first line** and not already at
 *   document start (`0`), jumps to `{ start: 0, end: 0 }` (or `{ start: 0, end }` when
 *   `extendSelection` is true, i.e. `Shift+ArrowUp`).
 * - `direction === "down"`: when the selection end is on the **last line** and not already at
 *   document end (`text.length`), jumps to `{ start: len, end: len }` (or `{ start, end: len }`
 *   when `extendSelection` is true, i.e. `Shift+ArrowDown`).
 * - Returns `null` when on an interior line, on empty text, or already at the target boundary
 *   so the caller leaves native arrow-key navigation untouched.
 */
export function computeComposerBoundaryArrowSelection(
  text: string,
  selectionStart: number,
  selectionEnd: number = selectionStart,
  direction: ComposerArrowDirection = "down",
  extendSelection = false,
): ComposerSelectionRange | null {
  const len = text.length;
  if (len === 0) return null;

  const clampedA = Math.max(0, Math.min(selectionStart, len));
  const clampedB = Math.max(0, Math.min(selectionEnd, len));
  const start = Math.min(clampedA, clampedB);
  const end = Math.max(clampedA, clampedB);

  if (direction === "up") {
    const firstNl = text.indexOf("\n");
    const onFirstLine = firstNl === -1 || start <= firstNl;
    if (!onFirstLine) return null;

    if (extendSelection) {
      if (start === 0) return null;
      return { start: 0, end };
    }
    if (start === 0 && end === 0) return null;
    return { start: 0, end: 0 };
  }

  const lastNl = text.lastIndexOf("\n");
  const lastLineStart = lastNl === -1 ? 0 : lastNl + 1;
  const onLastLine = end >= lastLineStart;
  if (!onLastLine) return null;

  if (extendSelection) {
    if (end === len) return null;
    return { start, end: len };
  }
  if (start === len && end === len) return null;
  return { start: len, end: len };
}

export interface ComposerBoundaryArrowTargets {
  up: ComposerSelectionRange | null;
  shiftUp: ComposerSelectionRange | null;
  down: ComposerSelectionRange | null;
  shiftDown: ComposerSelectionRange | null;
}

const NO_BOUNDARY_ARROW_TARGETS: ComposerBoundaryArrowTargets = {
  up: null,
  shiftUp: null,
  down: null,
  shiftDown: null,
};

/**
 * Resolves which boundary arrow shortcuts should be active for the Composer right now.
 * Returns all-null whenever the input is unfocused, in IME composition, or any popup/picker
 * (`/`, `@`, `>`, model/character drawer) is open so native/menu navigation is never disturbed.
 */
export function resolveComposerBoundaryArrowTargets(params: {
  text: string;
  selectionStart: number;
  selectionEnd: number;
  focused: boolean;
  composing: boolean;
  popupOpen: boolean;
}): ComposerBoundaryArrowTargets {
  if (!params.focused || params.composing || params.popupOpen) {
    return NO_BOUNDARY_ARROW_TARGETS;
  }
  return {
    up: computeComposerBoundaryArrowSelection(
      params.text,
      params.selectionStart,
      params.selectionEnd,
      "up",
      false,
    ),
    shiftUp: computeComposerBoundaryArrowSelection(
      params.text,
      params.selectionStart,
      params.selectionEnd,
      "up",
      true,
    ),
    down: computeComposerBoundaryArrowSelection(
      params.text,
      params.selectionStart,
      params.selectionEnd,
      "down",
      false,
    ),
    shiftDown: computeComposerBoundaryArrowSelection(
      params.text,
      params.selectionStart,
      params.selectionEnd,
      "down",
      true,
    ),
  };
}

// ---------------------------------------------------------------------------
// Composer unsent draft persistence (per-conversation across switches & restarts)
// ---------------------------------------------------------------------------

export const COMPOSER_DRAFTS_STORAGE_KEY = "anna.composer.drafts.v1";

export interface PersistedComposerQuote {
  id: string;
  text: string;
  sender?: string;
}

export interface PersistedComposerAttachmentPath {
  path: string;
  isDir?: boolean;
}

export interface PersistedComposerVisualReview {
  id: string;
  submissionId: string;
  sessionId: string;
  title: string;
  pinCount: number;
  summaryMd: string;
  targetKind: "url" | "dir" | "nsh";
  targetLabel: string;
  projectName?: string | null;
  taskCardCode?: string | null;
  createdAt: number;
}

export interface PersistedComposerDraft {
  text: string;
  quotes?: PersistedComposerQuote[];
  attachmentPaths?: PersistedComposerAttachmentPath[];
  visualReviews?: PersistedComposerVisualReview[];
  updatedAt: number;
}

export type PersistedComposerDraftMap = Record<string, PersistedComposerDraft>;

/**
 * Resolves the canonical per-conversation draft key (two-layer architecture):
 * - `"anna"` for ANNA global orchestrator console
 * - `"subagent:<id>"` for a project Worker / sub-agent
 */
export function resolveComposerDraftKey(params: {
  talkLevel: "global" | "agent" | "project";
  projectId?: string | null;
  agentId?: string | null;
}): string | null {
  if (params.talkLevel === "global") return "anna";
  if (params.talkLevel === "agent") {
    const aid = (params.agentId ?? "").trim();
    return aid ? `subagent:${aid}` : null;
  }
  // Legacy "project" falls back safely to ANNA global console
  return "anna";
}

export function normalizeComposerDraftEntry(
  text: string,
  quotes: readonly PersistedComposerQuote[] = [],
  attachments: readonly ChatAttachment[] = [],
  visualReviews: readonly PersistedComposerVisualReview[] = [],
): PersistedComposerDraft | null {
  const cleanQuotes = quotes
    .filter((q) => q && typeof q.text === "string" && q.text.trim().length > 0)
    .map((q) => ({
      id: q.id,
      text: q.text,
      ...(q.sender ? { sender: q.sender } : {}),
    }));
  const cleanPaths = attachments
    .filter((a) => typeof a.path === "string" && a.path.trim().length > 0)
    .map((a) => ({
      path: a.path!,
      ...(a.mimeType === FOLDER_MIME ? { isDir: true } : {}),
    }));
  const cleanVisualReviews = visualReviews
    .filter((v) => v && typeof v.summaryMd === "string" && v.summaryMd.trim().length > 0)
    .map((v) => ({
      id: v.id,
      submissionId: v.submissionId,
      sessionId: v.sessionId,
      title: v.title,
      pinCount: Math.max(1, Math.floor(v.pinCount || 1)),
      summaryMd: v.summaryMd,
      targetKind: v.targetKind,
      targetLabel: v.targetLabel,
      ...(v.projectName ? { projectName: v.projectName } : {}),
      ...(v.taskCardCode ? { taskCardCode: v.taskCardCode } : {}),
      createdAt: v.createdAt,
    }));
  if (
    text.length === 0 &&
    cleanQuotes.length === 0 &&
    cleanPaths.length === 0 &&
    cleanVisualReviews.length === 0
  ) {
    return null;
  }
  return {
    text,
    ...(cleanQuotes.length > 0 ? { quotes: cleanQuotes } : {}),
    ...(cleanPaths.length > 0 ? { attachmentPaths: cleanPaths } : {}),
    ...(cleanVisualReviews.length > 0 ? { visualReviews: cleanVisualReviews } : {}),
    updatedAt: Date.now(),
  };
}

export function parsePersistedComposerDrafts(raw: string | null | undefined): PersistedComposerDraftMap {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: PersistedComposerDraftMap = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (!k || !v || typeof v !== "object" || Array.isArray(v)) continue;
      const rec = v as Record<string, unknown>;
      const text = typeof rec.text === "string" ? rec.text : "";
      const quotes: PersistedComposerQuote[] = Array.isArray(rec.quotes)
        ? rec.quotes
            .filter(
              (q): q is Record<string, unknown> =>
                Boolean(q && typeof q === "object" && typeof (q as Record<string, unknown>).text === "string"),
            )
            .map((q, idx) => ({
              id: typeof q.id === "string" && q.id ? q.id : `qt-restored-${idx}`,
              text: String(q.text),
              ...(typeof q.sender === "string" && q.sender ? { sender: q.sender } : {}),
            }))
        : [];
      const attachmentPaths: PersistedComposerAttachmentPath[] = Array.isArray(rec.attachmentPaths)
        ? rec.attachmentPaths
            .filter(
              (a): a is Record<string, unknown> =>
                Boolean(a && typeof a === "object" && typeof (a as Record<string, unknown>).path === "string"),
            )
            .map((a) => ({
              path: String(a.path),
              ...(a.isDir === true ? { isDir: true } : {}),
            }))
        : [];
      const visualReviews: PersistedComposerVisualReview[] = Array.isArray(rec.visualReviews)
        ? rec.visualReviews
            .filter(
              (vr): vr is Record<string, unknown> =>
                Boolean(
                  vr &&
                    typeof vr === "object" &&
                    typeof (vr as Record<string, unknown>).summaryMd === "string" &&
                    String((vr as Record<string, unknown>).summaryMd).trim().length > 0,
                ),
            )
            .map((vr, idx) => ({
              id: typeof vr.id === "string" && vr.id ? vr.id : `vrcap-restored-${idx}`,
              submissionId:
                typeof vr.submissionId === "string" && vr.submissionId
                  ? vr.submissionId
                  : `vrsub-restored-${idx}`,
              sessionId: typeof vr.sessionId === "string" ? vr.sessionId : "",
              title: typeof vr.title === "string" && vr.title ? vr.title : "视觉批注",
              pinCount:
                typeof vr.pinCount === "number" && Number.isFinite(vr.pinCount)
                  ? Math.max(1, Math.floor(vr.pinCount))
                  : 1,
              summaryMd: String(vr.summaryMd),
              targetKind:
                vr.targetKind === "dir" ? "dir" : vr.targetKind === "nsh" ? "nsh" : "url",
              targetLabel: typeof vr.targetLabel === "string" ? vr.targetLabel : "",
              ...(typeof vr.projectName === "string" && vr.projectName
                ? { projectName: vr.projectName }
                : {}),
              ...(typeof vr.taskCardCode === "string" && vr.taskCardCode
                ? { taskCardCode: vr.taskCardCode }
                : {}),
              createdAt:
                typeof vr.createdAt === "number" && Number.isFinite(vr.createdAt)
                  ? vr.createdAt
                  : Date.now(),
            }))
        : [];
      if (
        text.length === 0 &&
        quotes.length === 0 &&
        attachmentPaths.length === 0 &&
        visualReviews.length === 0
      ) {
        continue;
      }
      out[k] = {
        text,
        ...(quotes.length > 0 ? { quotes } : {}),
        ...(attachmentPaths.length > 0 ? { attachmentPaths } : {}),
        ...(visualReviews.length > 0 ? { visualReviews } : {}),
        updatedAt: typeof rec.updatedAt === "number" ? rec.updatedAt : Date.now(),
      };
    }
    return out;
  } catch {
    return {};
  }
}

let preloadedComposerDrafts: PersistedComposerDraftMap | null = null;

export async function loadPersistedComposerDrafts(): Promise<PersistedComposerDraftMap> {
  try {
    const raw = await Storage.getItem(COMPOSER_DRAFTS_STORAGE_KEY);
    return parsePersistedComposerDrafts(raw);
  } catch {
    return {};
  }
}

/** Preloads drafts during app boot so ChatView can restore immediately on first frame. */
export async function preloadComposerDrafts(): Promise<PersistedComposerDraftMap> {
  const loaded = await loadPersistedComposerDrafts();
  preloadedComposerDrafts = loaded;
  return loaded;
}

/** One-shot read of boot-preloaded drafts (returns null if not preloaded). */
export function consumePreloadedComposerDrafts(): PersistedComposerDraftMap | null {
  const data = preloadedComposerDrafts;
  preloadedComposerDrafts = null;
  return data;
}

export async function savePersistedComposerDrafts(map: PersistedComposerDraftMap): Promise<void> {
  try {
    const keys = Object.keys(map);
    if (keys.length === 0) {
      await Storage.removeItem(COMPOSER_DRAFTS_STORAGE_KEY);
    } else {
      await Storage.setItem(COMPOSER_DRAFTS_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // Ignore storage errors in restricted environments
  }
}
