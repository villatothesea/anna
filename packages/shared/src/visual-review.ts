import { z } from "zod";

/**
 * Web / `nsh` Independent Visual Pin Annotator protocol (`visualReview.*`).
 *
 * Single source of truth for DTOs, Zod validation schemas, size budgets,
 * and structured Markdown summary formatting shared across Daemon, Desktop, and Mobile.
 */

export type VisualReviewTargetKind = "url" | "dir" | "nsh";

export type VisualReviewNshMode = "native" | "web";

export type VisualReviewBrowserMode = "default" | "app";

export type VisualReviewSessionStatus = "active" | "closed";

export type VisualReviewDiscoveredTargetKind = "live_url" | "nsh_app" | "nsh_web" | "dist" | "static";

export type VisualReviewLaunchMode = "browser_proxy" | "nsh_hot";

export interface VisualReviewDiscoveredTargetDTO {
  /** Human-readable label (e.g. `apps/website`, `apps/desktop`, `http://127.0.0.1:5173`). */
  label: string;
  /** POSIX-style path relative to the project root (`.` for project root, or live URL host:port). */
  relativePath: string;
  /** Canonical absolute directory path (empty string for `live_url` targets). */
  dirPath: string;
  /** Target flavor (`live_url`, `nsh_app`, `nsh_web`, `dist`, or `static`). */
  kind: VisualReviewDiscoveredTargetKind;
  /** Suggested preview window/session title. */
  suggestedTitle: string;
  /** Last modified timestamp (ms) of `index.html` / `nsh.json`, or discovery timestamp for live ports. */
  updatedAt: number;
  /** Recommended launch mode (`nsh_hot` for `nsh_app`, `browser_proxy` for web/static/live_url). */
  launchMode?: VisualReviewLaunchMode;
  /** Live loopback URL when `kind === "live_url"`. */
  targetUrl?: string | null;
  /** Resolved NSH entry module (e.g. `App.tsx`) when `kind === "nsh_app"`. */
  entryFile?: string | null;
  /** Display name from `nsh.json` when `kind === "nsh_app"`. */
  nshAppName?: string | null;
  /** Listening TCP port when `kind === "live_url"`. */
  port?: number | null;
  /** Listening process name when `kind === "live_url"`. */
  processName?: string | null;
  /** Optional Worker code when discovered from a Worker port or subdomain route. */
  subAgentCode?: string | null;
}

export const VISUAL_REVIEW_LIMITS = {
  maxActiveSessions: 12,
  maxRetainedClosedSessions: 16,
  maxPinsPerSubmission: 60,
  maxCommentChars: 2_000,
  maxSelectorChars: 512,
  maxTagNameChars: 64,
  maxTextSnippetChars: 320,
  maxStyleSummaryChars: 640,
  maxPageUrlChars: 1_024,
  maxNoteChars: 2_000,
  maxTitleChars: 120,
  maxTargetChars: 1_024,
  maxConversationKeyChars: 160,
  maxScreenshotDataUrlChars: 2_500_000,
  maxHtmlInjectBytes: 4 * 1024 * 1024,
  maxDiscoverDepth: 4,
  maxDiscoverResults: 24,
  maxDiscoverVisitedDirs: 600,
} as const;

export const VisualReviewViewportSchema = z.object({
  width: z.number().finite().min(1).max(20_000),
  height: z.number().finite().min(1).max(20_000),
  devicePixelRatio: z.number().finite().min(0.1).max(16).optional(),
  scrollX: z.number().finite().min(0).max(1_000_000).optional(),
  scrollY: z.number().finite().min(0).max(1_000_000).optional(),
});

export type VisualReviewViewportDTO = z.infer<typeof VisualReviewViewportSchema>;

export const VisualPinRectSchema = z.object({
  x: z.number().finite().min(-100_000).max(1_000_000),
  y: z.number().finite().min(-100_000).max(1_000_000),
  width: z.number().finite().min(0).max(100_000),
  height: z.number().finite().min(0).max(100_000),
});

export type VisualPinRectDTO = z.infer<typeof VisualPinRectSchema>;

const SCREENSHOT_DATA_URL_RE = /^data:image\/(?:png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\s]+$/i;

export const VisualPinCommentSchema = z.object({
  id: z.string().trim().min(1).max(120).optional(),
  /** 1-based visual pin marker index (`#1`, `#2`, `#3`...). */
  index: z.number().int().min(1).max(VISUAL_REVIEW_LIMITS.maxPinsPerSubmission),
  /** Relative horizontal coordinate within viewport (`0..1`). */
  x: z.number().finite().min(0).max(1),
  /** Relative vertical coordinate within viewport (`0..1`). */
  y: z.number().finite().min(0).max(1),
  /** Concise CSS selector path identifying the annotated DOM element. */
  selector: z.string().trim().min(1).max(VISUAL_REVIEW_LIMITS.maxSelectorChars),
  /** Lowercase HTML tag name (e.g. `button`, `h1`, `div`). */
  tagName: z.string().trim().min(1).max(VISUAL_REVIEW_LIMITS.maxTagNameChars),
  /** Short excerpt of visible element text / aria-label / alt text. */
  textSnippet: z.string().max(VISUAL_REVIEW_LIMITS.maxTextSnippetChars).default(""),
  /** Key computed style summary (dimensions, typography, colors, spacing, radius). */
  computedStyleSummary: z.string().max(VISUAL_REVIEW_LIMITS.maxStyleSummaryChars).default(""),
  /** User's actionable review comment / change request for this pin. */
  comment: z.string().trim().min(1).max(VISUAL_REVIEW_LIMITS.maxCommentChars),
  /** Viewport geometry at the time the pin was placed. */
  viewport: VisualReviewViewportSchema,
  /** Optional bounding rect of the targeted DOM element in viewport pixels. */
  rect: VisualPinRectSchema.optional(),
  /** Optional relative route/path on the preview page when the pin was placed. */
  pageUrl: z.string().trim().max(VISUAL_REVIEW_LIMITS.maxPageUrlChars).optional(),
  /** Optional base64 image data URL snapshot attached to this pin. */
  screenshotDataUrl: z
    .string()
    .max(VISUAL_REVIEW_LIMITS.maxScreenshotDataUrlChars)
    .refine((v) => SCREENSHOT_DATA_URL_RE.test(v), {
      message: "screenshotDataUrl must be a valid base64 image data URL (png/jpeg/webp)",
    })
    .optional(),
  createdAt: z.number().int().positive().optional(),
});

export type VisualPinCommentInput = z.input<typeof VisualPinCommentSchema>;

export interface VisualPinCommentDTO {
  id: string;
  index: number;
  x: number;
  y: number;
  selector: string;
  tagName: string;
  textSnippet: string;
  computedStyleSummary: string;
  comment: string;
  viewport: VisualReviewViewportDTO;
  rect?: VisualPinRectDTO;
  pageUrl?: string;
  screenshotDataUrl?: string;
  createdAt: number;
}

export interface VisualReviewSubmissionDTO {
  submissionId: string;
  sessionId: string;
  conversationKey: string;
  title?: string | null;
  projectId?: string | null;
  projectName?: string | null;
  taskCardId?: string | null;
  taskCardCode?: string | null;
  taskCardTitle?: string | null;
  targetKind: VisualReviewTargetKind;
  targetLabel: string;
  targetUrl: string | null;
  targetDir: string | null;
  targetNshDir?: string | null;
  pageUrl: string | null;
  pins: VisualPinCommentDTO[];
  /** Structured Markdown feedback ready for Agent consumption or Composer capsule preview. */
  summaryMd: string;
  note: string | null;
  /** True when the submission was immediately dispatched into the target conversation via `chat.send`. */
  autoSent: boolean;
  dispatchedMessageId: string | null;
  dispatchedTurnId: string | null;
  queued: boolean;
  submittedAt: number;
}

export interface VisualReviewSessionDTO {
  id: string;
  conversationKey: string;
  projectId: string | null;
  projectName?: string | null;
  subAgentId: string | null;
  taskCardId?: string | null;
  taskCardCode?: string | null;
  taskCardTitle?: string | null;
  title: string;
  targetKind: VisualReviewTargetKind;
  targetUrl: string | null;
  targetDir: string | null;
  /** Canonical NSH app directory when `targetKind === "nsh"`. */
  targetNshDir?: string | null;
  /** NSH hot preview mode (`native` independent desktop window or `web` browser-proxied dev server). */
  nshMode?: VisualReviewNshMode | null;
  /** Resolved NSH entry file relative to `targetNshDir` (e.g. `App.tsx`). */
  nshEntry?: string | null;
  /** Allocated loopback dev-server port for NSH hot reload. */
  nshPort?: number | null;
  /** OS process ID of the managed `nsh dev` hot-reload process. */
  nshPid?: number | null;
  /** Whether the managed `nsh dev` hot-reload process is currently alive. */
  nshRunning?: boolean;
  /** Command line used to spawn the NSH hot-reload process. */
  nshCommand?: string | null;
  /** Last non-fatal launch or exit error from NSH hot preview. */
  nshLastError?: string | null;
  proxyUrl: string;
  proxyPort: number;
  status: VisualReviewSessionStatus;
  autoSendToConversation: boolean;
  browserAppLaunched: boolean;
  browserCommand: string | null;
  pinCount: number;
  /** Currently staged pins synced from the overlay (cleared on submit or explicit clear). */
  pins: VisualPinCommentDTO[];
  lastSubmission: VisualReviewSubmissionDTO | null;
  createdAt: number;
  updatedAt: number;
}

function clampSingleLine(raw: string | undefined | null, maxChars: number): string {
  if (typeof raw !== "string") return "";
  const compact = raw.replace(/\s+/g, " ").trim();
  if (!compact) return "";
  return compact.length <= maxChars ? compact : `${compact.slice(0, Math.max(1, maxChars - 1))}…`;
}

function clampMultiline(raw: string | undefined | null, maxChars: number): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  return trimmed.length <= maxChars ? trimmed : `${trimmed.slice(0, Math.max(1, maxChars - 1))}…`;
}

/**
 * Normalizes and deterministically re-indexes a list of visual pin comments (`#1`, `#2`, `#3`...).
 */
export function normalizeVisualPins(
  pins: readonly VisualPinCommentInput[],
  now = Date.now(),
): VisualPinCommentDTO[] {
  const sorted = [...pins]
    .slice(0, VISUAL_REVIEW_LIMITS.maxPinsPerSubmission)
    .sort((a, b) => a.index - b.index);

  return sorted.map((pin, idx) => {
    const x = Math.min(1, Math.max(0, Number(pin.x)));
    const y = Math.min(1, Math.max(0, Number(pin.y)));
    return {
      id: pin.id?.trim() || `pin_${idx + 1}_${now}`,
      index: idx + 1,
      x: Math.round(x * 10_000) / 10_000,
      y: Math.round(y * 10_000) / 10_000,
      selector: clampSingleLine(pin.selector, VISUAL_REVIEW_LIMITS.maxSelectorChars) || "body",
      tagName: clampSingleLine(pin.tagName, VISUAL_REVIEW_LIMITS.maxTagNameChars).toLowerCase() || "div",
      textSnippet: clampSingleLine(pin.textSnippet, VISUAL_REVIEW_LIMITS.maxTextSnippetChars),
      computedStyleSummary: clampSingleLine(
        pin.computedStyleSummary,
        VISUAL_REVIEW_LIMITS.maxStyleSummaryChars,
      ),
      comment: clampMultiline(pin.comment, VISUAL_REVIEW_LIMITS.maxCommentChars),
      viewport: {
        width: Math.round(pin.viewport.width),
        height: Math.round(pin.viewport.height),
        ...(typeof pin.viewport.devicePixelRatio === "number"
          ? { devicePixelRatio: Math.round(pin.viewport.devicePixelRatio * 100) / 100 }
          : {}),
        ...(typeof pin.viewport.scrollX === "number" ? { scrollX: Math.round(pin.viewport.scrollX) } : {}),
        ...(typeof pin.viewport.scrollY === "number" ? { scrollY: Math.round(pin.viewport.scrollY) } : {}),
      },
      ...(pin.rect
        ? {
            rect: {
              x: Math.round(pin.rect.x),
              y: Math.round(pin.rect.y),
              width: Math.round(pin.rect.width),
              height: Math.round(pin.rect.height),
            },
          }
        : {}),
      ...(pin.pageUrl?.trim()
        ? { pageUrl: clampSingleLine(pin.pageUrl, VISUAL_REVIEW_LIMITS.maxPageUrlChars) }
        : {}),
      ...(pin.screenshotDataUrl ? { screenshotDataUrl: pin.screenshotDataUrl } : {}),
      createdAt: pin.createdAt ?? now,
    };
  });
}

/**
 * Formats visual pin annotations into structured Markdown suitable for direct Agent instructions
 * or desktop/mobile Composer staging previews.
 */
export function formatVisualReviewSummaryMd(input: {
  title?: string | null;
  projectName?: string | null;
  taskCardCode?: string | null;
  taskCardTitle?: string | null;
  targetKind: VisualReviewTargetKind;
  targetUrl?: string | null;
  targetDir?: string | null;
  targetNshDir?: string | null;
  pageUrl?: string | null;
  pins: readonly VisualPinCommentDTO[];
  note?: string | null;
}): string {
  const targetLabel =
    input.targetKind === "url"
      ? (input.targetUrl?.trim() || "(unknown url)")
      : input.targetKind === "nsh"
        ? (input.targetNshDir?.trim() || input.targetDir?.trim() || "(nsh app)")
        : (input.targetDir?.trim() || "(local directory)");
  const targetKindLabel =
    input.targetKind === "url"
      ? "Web URL"
      : input.targetKind === "nsh"
        ? "NSH 独立热预览"
        : "本地静态目录";
  const headingSuffix = input.title?.trim() ? ` · ${input.title.trim()}` : "";
  const lines: string[] = [
    `### 视觉批注汇总（${input.pins.length} 条）${headingSuffix}`,
  ];

  const projectName = clampSingleLine(input.projectName, 120);
  if (projectName) {
    lines.push(`- **关联项目**：${projectName}`);
  }
  const taskCardCode = clampSingleLine(input.taskCardCode, 40);
  const taskCardTitle = clampSingleLine(input.taskCardTitle, 160);
  if (taskCardCode) {
    lines.push(`- **关联任务卡**：\`${taskCardCode}\`${taskCardTitle ? ` · ${taskCardTitle}` : ""}`);
  } else if (taskCardTitle) {
    lines.push(`- **关联任务卡**：${taskCardTitle}`);
  }

  lines.push(`- **目标来源**（${targetKindLabel}）：\`${targetLabel}\``);

  const pageUrl = input.pageUrl?.trim();
  if (pageUrl) {
    lines.push(`- **当前页面路径**：\`${pageUrl}\``);
  }

  const firstVp = input.pins[0]?.viewport;
  if (firstVp) {
    const dpr = firstVp.devicePixelRatio ? ` @${firstVp.devicePixelRatio}x` : "";
    lines.push(`- **视口尺寸**：${Math.round(firstVp.width)}×${Math.round(firstVp.height)}px${dpr}`);
  }

  const note = clampMultiline(input.note, VISUAL_REVIEW_LIMITS.maxNoteChars);
  if (note) {
    lines.push(`- **总体补充说明**：${note}`);
  }

  lines.push("");

  for (const pin of input.pins) {
    const pctX = (pin.x * 100).toFixed(1);
    const pctY = (pin.y * 100).toFixed(1);
    const pxX = Math.round(pin.x * pin.viewport.width);
    const pxY = Math.round(pin.y * pin.viewport.height);
    lines.push(`#### #${pin.index} \`<${pin.tagName}>\` · 坐标 (${pctX}%, ${pctY}%) / (${pxX}px, ${pxY}px)`);
    lines.push(`- **修改意见**：${pin.comment}`);
    lines.push(`- **选择器**：\`${pin.selector}\``);
    if (pin.pageUrl && pin.pageUrl !== pageUrl) {
      lines.push(`- **页面路径**：\`${pin.pageUrl}\``);
    }
    if (pin.rect) {
      lines.push(
        `- **元素框**：${Math.round(pin.rect.width)}×${Math.round(pin.rect.height)}px @ (${Math.round(pin.rect.x)}, ${Math.round(pin.rect.y)})`,
      );
    }
    if (pin.textSnippet) {
      lines.push(`- **文本片段**：“${pin.textSnippet}”`);
    }
    if (pin.computedStyleSummary) {
      lines.push(`- **样式摘要**：${pin.computedStyleSummary}`);
    }
    if (pin.screenshotDataUrl) {
      lines.push(`- **附带截图**：已采集局部/视口截图（${Math.round(pin.screenshotDataUrl.length / 1024)} KB）`);
    }
    lines.push("");
  }

  return lines.join("\n").trim();
}
