import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readdirSync, realpathSync, statSync, type Dirent } from "node:fs";
import { basename, extname, isAbsolute, join, relative, resolve } from "node:path";
import { z } from "zod";
import {
  AnnaRpcError,
  formatVisualReviewSummaryMd,
  JSON_RPC_ERRORS,
  normalizeVisualPins,
  VISUAL_REVIEW_LIMITS,
  VisualPinCommentSchema,
  type RpcPrincipal,
  type VisualPinCommentDTO,
  type VisualPinCommentInput,
  type VisualReviewBrowserMode,
  type VisualReviewDiscoveredTargetDTO,
  type VisualReviewDiscoveredTargetKind,
  type VisualReviewNshMode,
  type VisualReviewSessionDTO,
  type VisualReviewSubmissionDTO,
  type VisualReviewTargetKind,
} from "@anna/shared";
import type { EventJournal } from "../db/event-journal.ts";
import type { ProcessTreeRegistry } from "../harness/win32-job.ts";
import { parseConversationKey } from "../orchestrator/chat-queue.ts";
import { uuidv7 } from "../utils/id.ts";
import {
  launchVisualReviewBrowserApp,
  type VisualReviewBrowserLauncher,
} from "./visual-review-browser.ts";
import {
  allocateFreeLoopbackPort,
  launchNshHotPreview,
  readNshManifestInfo,
  type VisualReviewNshLauncher,
} from "./visual-review-nsh.ts";
import {
  buildVisualReviewOverlayScript,
  injectVisualReviewOverlayIntoHtml,
  VISUAL_REVIEW_API_PINS_PATH,
  VISUAL_REVIEW_API_STATE_PATH,
  VISUAL_REVIEW_API_SUBMIT_PATH,
  VISUAL_REVIEW_OVERLAY_SCRIPT_PATH,
  VISUAL_REVIEW_ROUTE_PREFIX,
  VISUAL_REVIEW_TOKEN_HEADER,
} from "./visual-review-overlay.ts";

export const ANNA_VISUAL_REVIEW_HOP_HEADER = "x-anna-vr-hop";

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
]);

const SUBDOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const MIME_BY_EXT: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".xhtml": "application/xhtml+xml; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".cjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
};

const OverlayPinsUpdateSchema = z.object({
  pins: z.array(VisualPinCommentSchema).max(VISUAL_REVIEW_LIMITS.maxPinsPerSubmission),
});

const OverlaySubmitBodySchema = z.object({
  pins: z
    .array(VisualPinCommentSchema)
    .min(1)
    .max(VISUAL_REVIEW_LIMITS.maxPinsPerSubmission)
    .optional(),
  note: z.string().max(VISUAL_REVIEW_LIMITS.maxNoteChars).optional(),
  pageUrl: z.string().trim().max(VISUAL_REVIEW_LIMITS.maxPageUrlChars).optional(),
  autoSend: z.boolean().optional(),
  deliveryMode: z.enum(["queue", "steer"]).optional(),
});

export interface VisualReviewDispatchInput {
  conversationKey: string;
  text: string;
  deliveryMode?: "queue" | "steer";
  principal?: RpcPrincipal;
}

export interface VisualReviewDispatchResult {
  messageId: string | null;
  turnId: string | null;
  queued: boolean;
}

export interface VisualReviewServiceOptions {
  browserLauncher?: VisualReviewBrowserLauncher;
  nshLauncher?: VisualReviewNshLauncher;
  getGatewayPort?: () => number;
  discoverLiveUrlsForProject?: (
    projectId: string,
    excludePorts: ReadonlySet<number>,
  ) => Promise<VisualReviewDiscoveredTargetDTO[]> | VisualReviewDiscoveredTargetDTO[];
}

export interface VisualReviewProjectInfo {
  id: string;
  name: string;
  rootPath: string;
}

export interface VisualReviewTaskCardInfo {
  id: string;
  projectId: string;
  code: string;
  title: string;
  subAgentId?: string | null;
}

export interface VisualReviewServiceDeps extends VisualReviewServiceOptions {
  journal: EventJournal;
  processRegistry?: ProcessTreeRegistry;
  dispatchToConversation?: (input: VisualReviewDispatchInput) => Promise<VisualReviewDispatchResult>;
  resolveSubAgentProjectId?: (subAgentId: string) => string | null;
  resolveProject?: (projectIdOrRef: string) => VisualReviewProjectInfo | null;
  resolveTaskCard?: (taskCardIdOrCode: string, projectId?: string | null) => VisualReviewTaskCardInfo | null;
  resolveActiveTaskCardBySubAgent?: (subAgentId: string) => VisualReviewTaskCardInfo | null;
}

interface VisualReviewSessionRecord {
  id: string;
  sessionToken: string;
  conversationKey: string;
  projectId: string | null;
  projectName: string | null;
  subAgentId: string | null;
  taskCardId: string | null;
  taskCardCode: string | null;
  taskCardTitle: string | null;
  title: string;
  targetKind: VisualReviewTargetKind;
  targetUrl: string | null;
  targetOrigin: string | null;
  targetDir: string | null;
  realTargetDir: string | null;
  targetNshDir: string | null;
  realTargetNshDir: string | null;
  nshMode: VisualReviewNshMode | null;
  nshEntry: string | null;
  nshPort: number | null;
  nshPid: number | null;
  nshRunning: boolean;
  nshCommand: string | null;
  nshLastError: string | null;
  nshStop: (() => void | Promise<void>) | null;
  normalizedTarget: string;
  proxyUrl: string;
  proxyPort: number;
  status: "active" | "closed";
  autoSendToConversation: boolean;
  browserAppLaunched: boolean;
  browserCommand: string | null;
  pins: VisualPinCommentDTO[];
  lastSubmission: VisualReviewSubmissionDTO | null;
  createdAt: number;
  updatedAt: number;
  server: ReturnType<typeof Bun.serve> | null;
}

/**
 * Validates that a target URL for Visual Review points strictly to loopback (`localhost`,
 * `127.0.0.1`, `::1`, or `*.localhost`) over `http:`/`https:`, preventing SSRF.
 */
export function validateVisualReviewTargetUrl(rawUrl: string, gatewayPort = 0): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new AnnaRpcError(
      "INVALID_PARAMS",
      `Invalid targetUrl '${rawUrl}'`,
      JSON_RPC_ERRORS.INVALID_PARAMS,
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new AnnaRpcError(
      "INVALID_PARAMS",
      `Unsupported targetUrl protocol '${parsed.protocol}' (only http/https allowed)`,
      JSON_RPC_ERRORS.INVALID_PARAMS,
    );
  }
  if (parsed.username || parsed.password) {
    throw new AnnaRpcError(
      "INVALID_PARAMS",
      "targetUrl must not embed credentials",
      JSON_RPC_ERRORS.INVALID_PARAMS,
    );
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const isLoopbackHost =
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    (host.endsWith(".localhost") &&
      host.slice(0, -".localhost".length).split(".").every((l) => SUBDOMAIN_LABEL_RE.test(l)));

  if (!isLoopbackHost) {
    throw new AnnaRpcError(
      "INVALID_PARAMS",
      `Blocked non-loopback targetUrl host '${parsed.hostname}' (SSRF guard: only localhost / 127.0.0.1 / ::1 allowed)`,
      JSON_RPC_ERRORS.INVALID_PARAMS,
    );
  }

  const effectivePort = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
  if (gatewayPort > 0 && effectivePort === gatewayPort && (host === "localhost" || host === "127.0.0.1" || host === "::1")) {
    throw new AnnaRpcError(
      "INVALID_PARAMS",
      `targetUrl port (${effectivePort}) cannot target annad's own listening port`,
      JSON_RPC_ERRORS.INVALID_PARAMS,
    );
  }

  return parsed;
}

/**
 * Validates that a local static directory exists and returns its canonical realpath.
 */
export function validateVisualReviewTargetDir(rawDir: string): { resolvedDir: string; realDir: string } {
  const trimmed = rawDir.trim();
  if (!trimmed || trimmed.includes("\0")) {
    throw new AnnaRpcError("INVALID_PARAMS", "Invalid targetDir", JSON_RPC_ERRORS.INVALID_PARAMS);
  }
  const resolvedDir = resolve(trimmed);
  if (!existsSync(resolvedDir)) {
    throw new AnnaRpcError(
      "NOT_FOUND",
      `targetDir does not exist: ${resolvedDir}`,
      JSON_RPC_ERRORS.NOT_FOUND,
    );
  }
  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(resolvedDir);
  } catch {
    throw new AnnaRpcError(
      "INVALID_PARAMS",
      `Cannot inspect targetDir: ${resolvedDir}`,
      JSON_RPC_ERRORS.INVALID_PARAMS,
    );
  }
  if (!stat.isDirectory()) {
    throw new AnnaRpcError(
      "INVALID_PARAMS",
      `targetDir is not a directory: ${resolvedDir}`,
      JSON_RPC_ERRORS.INVALID_PARAMS,
    );
  }
  return {
    resolvedDir,
    realDir: realpathSync(resolvedDir),
  };
}

export function isPathInsideRoot(realRoot: string, candidate: string): boolean {
  const rel = relative(realRoot, candidate);
  if (rel === "") return true;
  if (rel === ".." || rel.startsWith("..\\") || rel.startsWith("../")) return false;
  if (isAbsolute(rel)) return false;
  return true;
}

const DISCOVER_IGNORED_DIRS = new Set([
  ".git",
  ".hg",
  ".svn",
  ".worktrees",
  ".anna",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  ".parcel-cache",
  ".vite",
  ".idea",
  ".vscode",
  "node_modules",
  "target",
  "vendor",
  "__pycache__",
  ".venv",
  "venv",
  "coverage",
  "test",
  "tests",
  "__tests__",
  "fixtures",
  "tmp",
  "temp",
  "logs",
]);

const DISCOVER_PRIORITY_CHILD_DIRS = new Set([
  "apps",
  "dist",
  "website",
  "web",
  "build",
  "out",
  "public",
  "packages",
]);

const DISCOVER_DIST_SEGMENTS = new Set(["dist", "build", "out", "www", "bundle", "web"]);

function canonicalFsKey(p: string): string {
  return process.platform === "win32" ? p.toLowerCase() : p;
}

function classifyDiscoveredTarget(
  relativePath: string,
  entries: readonly Dirent[],
): VisualReviewDiscoveredTargetKind {
  const hasWasm = entries.some((e) => e.isFile() && /\.wasm$/i.test(e.name));
  const lowerRel = relativePath.toLowerCase();
  if (hasWasm || (lowerRel.includes("nsh") && lowerRel.includes("web"))) {
    return "nsh_web";
  }
  const segments = lowerRel.split("/").filter(Boolean);
  if (segments.some((seg) => DISCOVER_DIST_SEGMENTS.has(seg))) {
    return "dist";
  }
  return "static";
}

function scoreDiscoveredTarget(relativePath: string, kind: VisualReviewDiscoveredTargetKind): number {
  const lower = relativePath.toLowerCase();
  if (kind === "live_url") return 0;
  if (kind === "nsh_app") return 1;
  if (kind === "nsh_web") return 2;
  if (lower === "apps/website" || lower === "website") return 3;
  if (
    lower === "dist" ||
    lower.startsWith("dist/") ||
    /^apps\/[^/]+\/dist(?:\/|$)/.test(lower) ||
    lower === "build" ||
    lower === "out"
  ) {
    return 4;
  }
  if (lower.startsWith("apps/") || lower === "public" || lower === ".") return 5;
  return 6;
}

export interface DiscoverVisualReviewTargetsOptions {
  projectName?: string | null;
  maxDepth?: number;
  maxResults?: number;
  maxVisitedDirs?: number;
}

/**
 * Bounded BFS discovery of static / `nsh --target web` directories containing `index.html`
 * inside `rootPath`. Enforces depth/dir/result caps and blocks symlink escapes & cycles.
 */
export function discoverVisualReviewTargets(
  rootPath: string,
  options?: DiscoverVisualReviewTargetsOptions,
): VisualReviewDiscoveredTargetDTO[] {
  const trimmed = rootPath.trim();
  if (!trimmed || trimmed.includes("\0") || !existsSync(trimmed)) {
    return [];
  }

  let realRoot: string;
  try {
    const rootStat = statSync(trimmed);
    if (!rootStat.isDirectory()) return [];
    realRoot = realpathSync(trimmed);
  } catch {
    return [];
  }

  const maxDepth = Math.max(0, options?.maxDepth ?? VISUAL_REVIEW_LIMITS.maxDiscoverDepth);
  const maxResults = Math.max(1, options?.maxResults ?? VISUAL_REVIEW_LIMITS.maxDiscoverResults);
  const maxVisitedDirs = Math.max(
    1,
    options?.maxVisitedDirs ?? VISUAL_REVIEW_LIMITS.maxDiscoverVisitedDirs,
  );
  const projectName = options?.projectName?.trim() || null;

  const visitedRealDirs = new Set<string>([canonicalFsKey(realRoot)]);
  const foundRealDirs = new Set<string>();
  const candidates: Array<{ dto: VisualReviewDiscoveredTargetDTO; depth: number; score: number }> = [];

  const queue: Array<{ realDir: string; depth: number; relativePath: string }> = [
    { realDir: realRoot, depth: 0, relativePath: "." },
  ];

  while (queue.length > 0) {
    const node = queue.shift()!;
    let entries: Dirent[];
    try {
      entries = readdirSync(node.realDir, { withFileTypes: true });
    } catch {
      continue;
    }

    const indexEntry = entries.find((e) => e.name.toLowerCase() === "index.html");
    if (indexEntry) {
      const indexPath = join(node.realDir, indexEntry.name);
      try {
        const realIndex = realpathSync(indexPath);
        if (
          isPathInsideRoot(realRoot, realIndex) &&
          isPathInsideRoot(node.realDir, realIndex)
        ) {
          const st = statSync(realIndex);
          if (st.isFile()) {
            const dirKey = `html:${canonicalFsKey(node.realDir)}`;
            if (!foundRealDirs.has(dirKey)) {
              foundRealDirs.add(dirKey);
              const kind = classifyDiscoveredTarget(node.relativePath, entries);
              const label =
                node.relativePath === "."
                  ? projectName || basename(realRoot) || "."
                  : node.relativePath;
              const rawTitle = projectName
                ? `${projectName} · ${node.relativePath === "." ? "首页" : node.relativePath}`
                : `预览 ${label}`;
              candidates.push({
                dto: {
                  label,
                  relativePath: node.relativePath,
                  dirPath: node.realDir,
                  kind,
                  launchMode: "browser_proxy",
                  suggestedTitle: rawTitle.slice(0, VISUAL_REVIEW_LIMITS.maxTitleChars),
                  updatedAt: Math.round(st.mtimeMs),
                },
                depth: node.depth,
                score: scoreDiscoveredTarget(node.relativePath, kind),
              });
            }
          }
        }
      } catch {
        // Broken symlink or unreadable index.html: skip safely
      }
    }

    const nshManifestEntry = entries.find((e) => e.name.toLowerCase() === "nsh.json");
    if (nshManifestEntry) {
      const manifestPath = join(node.realDir, nshManifestEntry.name);
      try {
        const realManifest = realpathSync(manifestPath);
        if (
          isPathInsideRoot(realRoot, realManifest) &&
          isPathInsideRoot(node.realDir, realManifest)
        ) {
          const st = statSync(realManifest);
          if (st.isFile()) {
            const dirKey = `nsh:${canonicalFsKey(node.realDir)}`;
            if (!foundRealDirs.has(dirKey)) {
              foundRealDirs.add(dirKey);
              const manifestInfo = readNshManifestInfo(node.realDir);
              const label =
                node.relativePath === "."
                  ? manifestInfo.name || projectName || basename(realRoot) || "."
                  : node.relativePath;
              const displayTarget =
                manifestInfo.name && node.relativePath !== "."
                  ? `${manifestInfo.name} (${node.relativePath})`
                  : manifestInfo.name || (node.relativePath === "." ? "NSH 热预览" : node.relativePath);
              const rawTitle = projectName
                ? `${projectName} · ${displayTarget}`
                : `NSH 热预览 · ${displayTarget}`;
              candidates.push({
                dto: {
                  label,
                  relativePath: node.relativePath,
                  dirPath: node.realDir,
                  kind: "nsh_app",
                  launchMode: "nsh_hot",
                  entryFile: manifestInfo.entry,
                  nshAppName: manifestInfo.name,
                  suggestedTitle: rawTitle.slice(0, VISUAL_REVIEW_LIMITS.maxTitleChars),
                  updatedAt: Math.round(st.mtimeMs),
                },
                depth: node.depth,
                score: scoreDiscoveredTarget(node.relativePath, "nsh_app"),
              });
            }
          }
        }
      } catch {
        // Broken symlink or unreadable nsh.json: skip safely
      }
    }

    if (node.depth >= maxDepth) continue;
    if (candidates.length >= maxResults * 2) continue;

    const childEntries = entries
      .filter((entry) => {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) return false;
        if (entry.name.startsWith(".")) return false;
        if (DISCOVER_IGNORED_DIRS.has(entry.name.toLowerCase())) return false;
        return true;
      })
      .sort((a, b) => {
        const aPrio = DISCOVER_PRIORITY_CHILD_DIRS.has(a.name.toLowerCase()) ? 0 : 1;
        const bPrio = DISCOVER_PRIORITY_CHILD_DIRS.has(b.name.toLowerCase()) ? 0 : 1;
        if (aPrio !== bPrio) return aPrio - bPrio;
        return a.name.localeCompare(b.name);
      });

    for (const entry of childEntries) {
      if (visitedRealDirs.size >= maxVisitedDirs) break;
      const childPath = join(node.realDir, entry.name);
      let realChild: string;
      try {
        realChild = realpathSync(childPath);
        if (!isPathInsideRoot(realRoot, realChild)) {
          // Symlink / junction escapes project root: strictly skip
          continue;
        }
        const st = statSync(realChild);
        if (!st.isDirectory()) continue;
      } catch {
        continue;
      }

      const childKey = canonicalFsKey(realChild);
      if (visitedRealDirs.has(childKey)) continue;
      visitedRealDirs.add(childKey);

      const childRel = node.relativePath === "." ? entry.name : `${node.relativePath}/${entry.name}`;
      queue.push({
        realDir: realChild,
        depth: node.depth + 1,
        relativePath: childRel,
      });
    }
  }

  candidates.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    if (a.depth !== b.depth) return a.depth - b.depth;
    if (a.dto.updatedAt !== b.dto.updatedAt) return b.dto.updatedAt - a.dto.updatedAt;
    return a.dto.relativePath.localeCompare(b.dto.relativePath);
  });

  return candidates.slice(0, maxResults).map((c) => c.dto);
}

export type StaticFileResolveResult =
  | { ok: true; filePath: string; mimeType: string }
  | { ok: false; status: number; error: string };

/**
 * Resolves a request pathname within `realRoot`, blocking traversal (`..`, encoded `%2e%2e`,
 * backslashes, null bytes) and symlink escapes outside `realRoot`.
 */
export function resolveSafeStaticFile(
  realRoot: string,
  rawPathname: string,
  acceptHeader = "",
): StaticFileResolveResult {
  // 1. Block raw traversal / backslash / null-byte encodings before decoding
  if (
    rawPathname.includes("\0") ||
    rawPathname.includes("\\") ||
    /%00/i.test(rawPathname) ||
    /%5c/i.test(rawPathname) ||
    /%2e%2e/i.test(rawPathname) ||
    /(?:^|\/)\.\.(?:\/|$)/.test(rawPathname)
  ) {
    return { ok: false, status: 403, error: "Forbidden: path traversal blocked" };
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPathname);
  } catch {
    return { ok: false, status: 400, error: "Bad Request: malformed URI path" };
  }

  if (
    decoded.includes("\0") ||
    decoded.includes("\\") ||
    decoded.split("/").some((seg) => seg === "..")
  ) {
    return { ok: false, status: 403, error: "Forbidden: path traversal blocked" };
  }

  const relClean = decoded.replace(/^\/+/, "");
  const candidate = resolve(realRoot, relClean);
  if (!isPathInsideRoot(realRoot, candidate)) {
    return { ok: false, status: 403, error: "Forbidden: path escapes target directory" };
  }

  const tryFile = (pathToCheck: string): StaticFileResolveResult | null => {
    if (!existsSync(pathToCheck)) return null;
    let realPath: string;
    try {
      realPath = realpathSync(pathToCheck);
    } catch {
      return null;
    }
    if (!isPathInsideRoot(realRoot, realPath)) {
      return { ok: false, status: 403, error: "Forbidden: symlink escapes target directory" };
    }
    let st: ReturnType<typeof statSync>;
    try {
      st = statSync(realPath);
    } catch {
      return null;
    }
    if (!st.isFile()) return null;
    const ext = extname(realPath).toLowerCase();
    return {
      ok: true,
      filePath: realPath,
      mimeType: MIME_BY_EXT[ext] ?? "application/octet-stream",
    };
  };

  if (existsSync(candidate)) {
    let realCand: string;
    try {
      realCand = realpathSync(candidate);
    } catch {
      return { ok: false, status: 404, error: "Not Found" };
    }
    if (!isPathInsideRoot(realRoot, realCand)) {
      return { ok: false, status: 403, error: "Forbidden: symlink escapes target directory" };
    }
    const st = statSync(realCand);
    if (st.isFile()) {
      const ext = extname(realCand).toLowerCase();
      return {
        ok: true,
        filePath: realCand,
        mimeType: MIME_BY_EXT[ext] ?? "application/octet-stream",
      };
    }
    if (st.isDirectory()) {
      const dirIndex = tryFile(join(realCand, "index.html"));
      if (dirIndex) return dirIndex;
      return { ok: false, status: 404, error: "Not Found" };
    }
  }

  // SPA fallback: only for extensionless routes when caller accepts HTML
  const hasExt = extname(decoded).length > 0;
  const acceptsHtml = !acceptHeader || acceptHeader.includes("text/html") || acceptHeader.includes("*/*");
  if (!hasExt && acceptsHtml) {
    const rootIndex = tryFile(join(realRoot, "index.html"));
    if (rootIndex) return rootIndex;
  }

  return { ok: false, status: 404, error: "Not Found" };
}

function isHtmlContentType(contentType: string | null | undefined): boolean {
  if (!contentType) return false;
  const lower = contentType.toLowerCase();
  return lower.includes("text/html") || lower.includes("application/xhtml+xml");
}

function tokenEquals(actual: string | null | undefined, expected: string): boolean {
  if (!actual) return false;
  const a = Buffer.from(actual, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function isLoopbackIp(ip: string | null | undefined): boolean {
  if (!ip) return true;
  const norm = ip.trim().toLowerCase();
  return norm === "127.0.0.1" || norm === "::1" || norm === "::ffff:127.0.0.1" || norm === "localhost";
}

export class VisualReviewService {
  private readonly deps: VisualReviewServiceDeps;
  private readonly sessions = new Map<string, VisualReviewSessionRecord>();
  private readonly browserLauncher: VisualReviewBrowserLauncher;
  private readonly nshLauncher: VisualReviewNshLauncher;

  constructor(deps: VisualReviewServiceDeps) {
    this.deps = deps;
    this.browserLauncher = deps.browserLauncher ?? launchVisualReviewBrowserApp;
    this.nshLauncher = deps.nshLauncher ?? launchNshHotPreview;
  }

  private toDto(rec: VisualReviewSessionRecord): VisualReviewSessionDTO {
    return {
      id: rec.id,
      conversationKey: rec.conversationKey,
      projectId: rec.projectId,
      projectName: rec.projectName,
      subAgentId: rec.subAgentId,
      taskCardId: rec.taskCardId,
      taskCardCode: rec.taskCardCode,
      taskCardTitle: rec.taskCardTitle,
      title: rec.title,
      targetKind: rec.targetKind,
      targetUrl: rec.targetUrl,
      targetDir: rec.targetDir,
      ...(rec.targetNshDir !== null ? { targetNshDir: rec.targetNshDir } : {}),
      ...(rec.nshMode !== null ? { nshMode: rec.nshMode } : {}),
      ...(rec.nshEntry !== null ? { nshEntry: rec.nshEntry } : {}),
      ...(rec.nshPort !== null ? { nshPort: rec.nshPort } : {}),
      ...(rec.nshPid !== null ? { nshPid: rec.nshPid } : {}),
      ...(rec.targetKind === "nsh" ? { nshRunning: rec.nshRunning } : {}),
      ...(rec.nshCommand !== null ? { nshCommand: rec.nshCommand } : {}),
      ...(rec.nshLastError !== null ? { nshLastError: rec.nshLastError } : {}),
      proxyUrl: rec.proxyUrl,
      proxyPort: rec.proxyPort,
      status: rec.status,
      autoSendToConversation: rec.autoSendToConversation,
      browserAppLaunched: rec.browserAppLaunched,
      browserCommand: rec.browserCommand,
      pinCount: rec.pins.length,
      pins: rec.pins.map((p) => ({ ...p, viewport: { ...p.viewport }, ...(p.rect ? { rect: { ...p.rect } } : {}) })),
      lastSubmission: rec.lastSubmission
        ? {
            ...rec.lastSubmission,
            pins: rec.lastSubmission.pins.map((p) => ({
              ...p,
              viewport: { ...p.viewport },
              ...(p.rect ? { rect: { ...p.rect } } : {}),
            })),
          }
        : null,
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
    };
  }

  private emitSessionUpdated(rec: VisualReviewSessionRecord): VisualReviewSessionDTO {
    const dto = this.toDto(rec);
    this.deps.journal.emitTransient({
      type: "visualReview.sessionUpdated",
      ...(rec.projectId ? { projectId: rec.projectId } : {}),
      ...(rec.subAgentId ? { subAgentId: rec.subAgentId } : {}),
      payload: { session: dto },
    });
    return dto;
  }

  private countActiveSessions(): number {
    let count = 0;
    for (const s of this.sessions.values()) {
      if (s.status === "active") count += 1;
    }
    return count;
  }

  private trimClosedSessions(): void {
    const closed = Array.from(this.sessions.values())
      .filter((s) => s.status === "closed")
      .sort((a, b) => a.updatedAt - b.updatedAt);
    while (closed.length > VISUAL_REVIEW_LIMITS.maxRetainedClosedSessions) {
      const oldest = closed.shift();
      if (oldest) this.sessions.delete(oldest.id);
    }
  }

  private findReusableSession(params: {
    projectId: string | null;
    taskCardId: string | null;
    targetKind: VisualReviewTargetKind;
    normalizedTarget: string;
  }): VisualReviewSessionRecord | null {
    for (const rec of this.sessions.values()) {
      if (rec.status !== "active") continue;
      if (
        rec.projectId === params.projectId &&
        rec.taskCardId === params.taskCardId &&
        rec.targetKind === params.targetKind &&
        rec.normalizedTarget === params.normalizedTarget
      ) {
        return rec;
      }
    }
    return null;
  }

  private async startNshHotProcess(rec: VisualReviewSessionRecord): Promise<void> {
    if (rec.targetKind !== "nsh" || !rec.realTargetNshDir || !rec.nshPort || !rec.nshMode) return;
    if (rec.nshRunning) return;
    rec.nshLastError = null;
    const launchRes = await this.nshLauncher({
      sessionId: rec.id,
      dirPath: rec.realTargetNshDir,
      entryFile: rec.nshEntry,
      port: rec.nshPort,
      mode: rec.nshMode,
      processRegistry: this.deps.processRegistry,
      onExit: ({ exitCode, stderrTail }) => {
        rec.nshRunning = false;
        rec.nshPid = null;
        rec.nshStop = null;
        if (rec.status === "active") {
          rec.nshLastError =
            stderrTail ||
            (exitCode !== null && exitCode !== 0
              ? `nsh dev exited with code ${exitCode}`
              : null);
          rec.updatedAt = Date.now();
          this.emitSessionUpdated(rec);
        }
      },
    });
    rec.nshRunning = launchRes.launched;
    rec.nshPid = launchRes.pid;
    rec.nshCommand = launchRes.command;
    rec.nshStop = launchRes.launched ? launchRes.stop : null;
    rec.nshLastError = launchRes.launched ? null : (launchRes.reason ?? null);
  }

  public async open(input: {
    targetUrl?: string;
    targetDir?: string;
    targetNshDir?: string;
    nshEntry?: string;
    nshMode?: VisualReviewNshMode;
    browserMode?: VisualReviewBrowserMode;
    conversationKey?: string;
    projectId?: string;
    projectName?: string;
    subAgentId?: string;
    taskCardId?: string;
    taskCardCode?: string;
    taskCardTitle?: string;
    title?: string;
    openWindow?: boolean;
    openBrowserApp?: boolean;
    autoSendToConversation?: boolean;
  }): Promise<{ session: VisualReviewSessionDTO; reused: boolean }> {
    const rawConversationKey = input.conversationKey?.trim();
    const conversationKey = rawConversationKey || "anna:global";
    const parsedKey = parseConversationKey(conversationKey);
    let projectId = input.projectId?.trim() || null;
    let projectName = input.projectName?.trim() || null;
    let subAgentId = input.subAgentId?.trim() || null;
    let taskCardId = input.taskCardId?.trim() || null;
    let taskCardCode = input.taskCardCode?.trim() || null;
    let taskCardTitle = input.taskCardTitle?.trim() || null;

    if (parsedKey) {
      if (parsedKey.channel === "project" && !projectId) {
        projectId = parsedKey.id;
      } else if (parsedKey.channel === "sub_agent") {
        if (!subAgentId) subAgentId = parsedKey.id;
        if (!projectId && subAgentId && this.deps.resolveSubAgentProjectId) {
          projectId = this.deps.resolveSubAgentProjectId(subAgentId);
        }
      }
    }

    // Resolve project early so taskCardCode lookup has canonical projectId when available
    if (projectId && this.deps.resolveProject) {
      const proj = this.deps.resolveProject(projectId);
      if (proj) {
        projectId = proj.id;
        if (!projectName) projectName = proj.name;
      }
    }

    // Resolve task card from store (by taskCardId, taskCardCode, or active worker card)
    const cardRef = taskCardId || taskCardCode;
    if (cardRef && this.deps.resolveTaskCard) {
      const card = this.deps.resolveTaskCard(cardRef, projectId);
      if (card) {
        taskCardId = card.id;
        if (!taskCardCode) taskCardCode = card.code;
        if (!taskCardTitle) taskCardTitle = card.title;
        if (!projectId) projectId = card.projectId;
        if (!subAgentId && card.subAgentId) subAgentId = card.subAgentId;
      }
    } else if (!taskCardId && !taskCardCode && subAgentId && this.deps.resolveActiveTaskCardBySubAgent) {
      const activeCard = this.deps.resolveActiveTaskCardBySubAgent(subAgentId);
      if (activeCard) {
        taskCardId = activeCard.id;
        taskCardCode = activeCard.code;
        taskCardTitle = activeCard.title;
        if (!projectId) projectId = activeCard.projectId;
      }
    }

    // Re-check projectName in case projectId was inferred from taskCard
    if (projectId && !projectName && this.deps.resolveProject) {
      const proj = this.deps.resolveProject(projectId);
      if (proj) {
        projectId = proj.id;
        projectName = proj.name;
      }
    }

    let targetKind: VisualReviewTargetKind;
    let targetUrl: string | null = null;
    let targetOrigin: string | null = null;
    let targetDir: string | null = null;
    let realTargetDir: string | null = null;
    let targetNshDir: string | null = null;
    let realTargetNshDir: string | null = null;
    let nshMode: VisualReviewNshMode | null = null;
    let nshEntry: string | null = null;
    let normalizedTarget: string;
    let defaultTitle: string;

    if (input.targetUrl) {
      const gwPort = this.deps.getGatewayPort?.() ?? 0;
      const parsedUrl = validateVisualReviewTargetUrl(input.targetUrl, gwPort);
      targetKind = "url";
      targetUrl = parsedUrl.toString();
      targetOrigin = parsedUrl.origin;
      normalizedTarget = parsedUrl.toString();
      defaultTitle = `预览 ${parsedUrl.host}`;
    } else if (input.targetDir) {
      const dirInfo = validateVisualReviewTargetDir(input.targetDir);
      targetKind = "dir";
      targetDir = dirInfo.resolvedDir;
      realTargetDir = dirInfo.realDir;
      normalizedTarget = canonicalFsKey(dirInfo.realDir);
      defaultTitle = `预览 ${basename(dirInfo.resolvedDir) || dirInfo.resolvedDir}`;
    } else if (input.targetNshDir) {
      const dirInfo = validateVisualReviewTargetDir(input.targetNshDir);
      const manifest = readNshManifestInfo(dirInfo.realDir);
      const requestedEntry = input.nshEntry?.trim() || manifest.entry || null;
      if (requestedEntry) {
        if (requestedEntry.includes("\0") || requestedEntry.includes("..")) {
          throw new AnnaRpcError("INVALID_PARAMS", "Invalid nshEntry path", JSON_RPC_ERRORS.INVALID_PARAMS);
        }
        const resolvedEntry = resolve(dirInfo.realDir, requestedEntry);
        if (!isPathInsideRoot(dirInfo.realDir, resolvedEntry)) {
          throw new AnnaRpcError(
            "INVALID_PARAMS",
            "nshEntry escapes targetNshDir",
            JSON_RPC_ERRORS.INVALID_PARAMS,
          );
        }
      }
      targetKind = "nsh";
      targetNshDir = dirInfo.resolvedDir;
      realTargetNshDir = dirInfo.realDir;
      nshMode = input.nshMode === "web" ? "web" : "native";
      nshEntry = requestedEntry;
      normalizedTarget = `${nshMode}:${canonicalFsKey(dirInfo.realDir)}${nshEntry ? `:${nshEntry.toLowerCase()}` : ""}`;
      const appLabel = manifest.name || basename(dirInfo.resolvedDir) || dirInfo.resolvedDir;
      defaultTitle = nshMode === "web" ? `NSH Web 热预览 · ${appLabel}` : `NSH 热预览 · ${appLabel}`;
    } else {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        "One of targetUrl, targetDir, or targetNshDir must be provided",
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }

    const shouldOpenWindow =
      input.openWindow !== undefined
        ? input.openWindow
        : input.openBrowserApp !== undefined
          ? input.openBrowserApp
          : true;
    const browserLaunchOpts = input.browserMode ? { mode: input.browserMode } : undefined;

    // Idempotent reuse: same (projectId, taskCardId, targetKind, normalizedTarget) reuses live session & port
    const existing = this.findReusableSession({
      projectId,
      taskCardId,
      targetKind,
      normalizedTarget,
    });
    if (existing) {
      if (input.title?.trim()) {
        existing.title = input.title.trim().slice(0, VISUAL_REVIEW_LIMITS.maxTitleChars);
      }
      if (projectName) existing.projectName = projectName;
      if (taskCardCode) existing.taskCardCode = taskCardCode;
      if (taskCardTitle) existing.taskCardTitle = taskCardTitle;
      if (subAgentId && !existing.subAgentId) existing.subAgentId = subAgentId;
      if (rawConversationKey && (rawConversationKey !== "anna:global" || existing.conversationKey === "anna:global")) {
        existing.conversationKey = rawConversationKey;
      }
      if (input.autoSendToConversation !== undefined) {
        existing.autoSendToConversation = Boolean(input.autoSendToConversation);
      }
      if (existing.targetKind === "nsh") {
        if (shouldOpenWindow && !existing.nshRunning) {
          await this.startNshHotProcess(existing);
        }
        if (shouldOpenWindow && existing.nshMode === "web") {
          const launched = this.browserLauncher(existing.proxyUrl, browserLaunchOpts);
          existing.browserAppLaunched = launched.launched;
          existing.browserCommand = launched.command;
        }
      } else if (shouldOpenWindow) {
        const launched = this.browserLauncher(existing.proxyUrl, browserLaunchOpts);
        existing.browserAppLaunched = launched.launched;
        existing.browserCommand = launched.command;
      }
      existing.updatedAt = Date.now();
      const dto = this.emitSessionUpdated(existing);
      return { session: dto, reused: true };
    }

    if (this.countActiveSessions() >= VISUAL_REVIEW_LIMITS.maxActiveSessions) {
      throw new AnnaRpcError(
        "CONFLICT",
        `Maximum active visual review sessions (${VISUAL_REVIEW_LIMITS.maxActiveSessions}) reached; close an existing session first`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }

    const now = Date.now();
    const id = uuidv7("vrev");
    const sessionToken = randomBytes(24).toString("hex");
    const title = (input.title?.trim() || defaultTitle).slice(0, VISUAL_REVIEW_LIMITS.maxTitleChars);
    const autoSendToConversation = Boolean(input.autoSendToConversation);
    const allocatedNshPort = targetKind === "nsh" ? allocateFreeLoopbackPort() : null;
    if (targetKind === "nsh" && nshMode === "web" && allocatedNshPort) {
      targetOrigin = `http://127.0.0.1:${allocatedNshPort}`;
      targetUrl = `${targetOrigin}/`;
    }

    const rec: VisualReviewSessionRecord = {
      id,
      sessionToken,
      conversationKey,
      projectId,
      projectName,
      subAgentId,
      taskCardId,
      taskCardCode,
      taskCardTitle,
      title,
      targetKind,
      targetUrl,
      targetOrigin,
      targetDir,
      realTargetDir,
      targetNshDir,
      realTargetNshDir,
      nshMode,
      nshEntry,
      nshPort: allocatedNshPort,
      nshPid: null,
      nshRunning: false,
      nshCommand: null,
      nshLastError: null,
      nshStop: null,
      normalizedTarget,
      proxyUrl: "",
      proxyPort: 0,
      status: "active",
      autoSendToConversation,
      browserAppLaunched: false,
      browserCommand: null,
      pins: [],
      lastSubmission: null,
      createdAt: now,
      updatedAt: now,
      server: null,
    };

    if (targetKind === "nsh" && nshMode === "native") {
      rec.proxyPort = allocatedNshPort ?? 0;
      rec.proxyUrl = `http://127.0.0.1:${rec.proxyPort}/`;
      if (shouldOpenWindow) {
        await this.startNshHotProcess(rec);
      }
    } else {
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (req, srv) => this.handleProxyRequest(rec, req, srv),
      });

      const proxyPort = server.port ?? 0;
      const initialPath =
        targetKind === "url" && targetUrl
          ? (() => {
              const u = new URL(targetUrl);
              return `${u.pathname}${u.search}${u.hash}`;
            })()
          : "/";
      rec.server = server;
      rec.proxyPort = proxyPort;
      rec.proxyUrl = `http://127.0.0.1:${proxyPort}${initialPath.startsWith("/") ? initialPath : `/${initialPath}`}`;

      if (targetKind === "nsh" && nshMode === "web") {
        await this.startNshHotProcess(rec);
      }

      if (shouldOpenWindow) {
        const launched = this.browserLauncher(rec.proxyUrl, browserLaunchOpts);
        rec.browserAppLaunched = launched.launched;
        rec.browserCommand = launched.command;
      }
    }

    this.sessions.set(id, rec);
    const dto = this.emitSessionUpdated(rec);
    return { session: dto, reused: false };
  }

  public list(filter?: {
    conversationKey?: string;
    projectId?: string;
    taskCardId?: string;
    includeClosed?: boolean;
  }): {
    sessions: VisualReviewSessionDTO[];
  } {
    const includeClosed = Boolean(filter?.includeClosed);
    const convKey = filter?.conversationKey?.trim();
    const rawProjectId = filter?.projectId?.trim();
    const resolvedProjectId =
      rawProjectId && this.deps.resolveProject
        ? (this.deps.resolveProject(rawProjectId)?.id ?? rawProjectId)
        : rawProjectId;
    const rawTaskCardId = filter?.taskCardId?.trim();
    const resolvedTaskCard =
      rawTaskCardId && this.deps.resolveTaskCard
        ? this.deps.resolveTaskCard(rawTaskCardId, resolvedProjectId ?? null)
        : null;

    const out: VisualReviewSessionDTO[] = [];
    for (const rec of this.sessions.values()) {
      if (!includeClosed && rec.status !== "active") continue;
      if (convKey && rec.conversationKey !== convKey) continue;
      if (resolvedProjectId && rec.projectId !== resolvedProjectId) continue;
      if (rawTaskCardId) {
        const matchesId =
          rec.taskCardId === rawTaskCardId ||
          (resolvedTaskCard !== null && rec.taskCardId === resolvedTaskCard.id);
        const matchesCode =
          Boolean(rec.taskCardCode) &&
          rec.taskCardCode!.toUpperCase() === rawTaskCardId.toUpperCase();
        if (!matchesId && !matchesCode) continue;
      }
      out.push(this.toDto(rec));
    }
    out.sort((a, b) => b.updatedAt - a.updatedAt);
    return { sessions: out };
  }

  public async discoverTargets(projectId: string): Promise<{
    projectId: string;
    projectName: string | null;
    rootPath: string;
    targets: VisualReviewDiscoveredTargetDTO[];
  }> {
    const ref = projectId.trim();
    if (!ref) {
      throw new AnnaRpcError("INVALID_PARAMS", "projectId is required", JSON_RPC_ERRORS.INVALID_PARAMS);
    }
    const proj = this.deps.resolveProject?.(ref) ?? null;
    if (!proj) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `Project not found: ${ref}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }

    const excludePorts = new Set<number>();
    const gwPort = this.deps.getGatewayPort?.() ?? 0;
    if (gwPort > 0) excludePorts.add(gwPort);
    for (const sess of this.sessions.values()) {
      if (sess.status !== "active") continue;
      if (sess.proxyPort > 0) excludePorts.add(sess.proxyPort);
      if (sess.nshPort && sess.nshPort > 0) excludePorts.add(sess.nshPort);
    }

    let liveTargets: VisualReviewDiscoveredTargetDTO[] = [];
    if (this.deps.discoverLiveUrlsForProject) {
      try {
        const res = await Promise.race([
          Promise.resolve(this.deps.discoverLiveUrlsForProject(proj.id, excludePorts)),
          new Promise<VisualReviewDiscoveredTargetDTO[]>((resolve) => setTimeout(() => resolve([]), 2500)),
        ]);
        if (Array.isArray(res)) {
          liveTargets = res;
        }
      } catch {
        // Non-fatal: continue with filesystem discovery even if live port inspection fails
      }
    }

    const fsTargets = discoverVisualReviewTargets(proj.rootPath, {
      projectName: proj.name,
    });
    const combined = [...liveTargets, ...fsTargets].slice(0, VISUAL_REVIEW_LIMITS.maxDiscoverResults);
    return {
      projectId: proj.id,
      projectName: proj.name,
      rootPath: proj.rootPath,
      targets: combined,
    };
  }

  public async submit(
    input: {
      sessionId: string;
      pins?: readonly VisualPinCommentInput[];
      note?: string;
      pageUrl?: string;
      autoSend?: boolean;
      deliveryMode?: "queue" | "steer";
    },
    principal?: RpcPrincipal,
  ): Promise<{ session: VisualReviewSessionDTO; submission: VisualReviewSubmissionDTO }> {
    const rec = this.sessions.get(input.sessionId);
    if (!rec) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `Visual review session not found: ${input.sessionId}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }
    if (rec.status !== "active") {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `Visual review session '${input.sessionId}' is already closed`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }

    const rawPins = input.pins && input.pins.length > 0 ? input.pins : rec.pins;
    if (!rawPins || rawPins.length === 0) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        "At least one visual pin comment is required to submit",
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }

    const now = Date.now();
    const pins = normalizeVisualPins(rawPins, now);
    const pageUrl = input.pageUrl?.trim() || pins[0]?.pageUrl || null;
    const note = input.note?.trim() || null;
    const targetLabel =
      rec.targetKind === "url"
        ? (rec.targetUrl ?? rec.proxyUrl)
        : rec.targetKind === "nsh"
          ? (rec.targetNshDir ?? rec.proxyUrl)
          : (rec.targetDir ?? "");
    const summaryMd = formatVisualReviewSummaryMd({
      title: rec.title,
      projectName: rec.projectName,
      taskCardCode: rec.taskCardCode,
      taskCardTitle: rec.taskCardTitle,
      targetKind: rec.targetKind,
      targetUrl: rec.targetUrl,
      targetDir: rec.targetDir,
      targetNshDir: rec.targetNshDir,
      pageUrl,
      pins,
      note,
    });

    const shouldAutoSend = input.autoSend ?? rec.autoSendToConversation;
    let autoSent = false;
    let dispatchedMessageId: string | null = null;
    let dispatchedTurnId: string | null = null;
    let queued = false;

    if (shouldAutoSend && this.deps.dispatchToConversation) {
      const dispatchRes = await this.deps.dispatchToConversation({
        conversationKey: rec.conversationKey,
        text: summaryMd,
        deliveryMode: input.deliveryMode,
        principal,
      });
      autoSent = true;
      dispatchedMessageId = dispatchRes.messageId;
      dispatchedTurnId = dispatchRes.turnId;
      queued = dispatchRes.queued;
    }

    const submission: VisualReviewSubmissionDTO = {
      submissionId: uuidv7("vrsub"),
      sessionId: rec.id,
      conversationKey: rec.conversationKey,
      title: rec.title,
      projectId: rec.projectId,
      projectName: rec.projectName,
      taskCardId: rec.taskCardId,
      taskCardCode: rec.taskCardCode,
      taskCardTitle: rec.taskCardTitle,
      targetKind: rec.targetKind,
      targetLabel,
      targetUrl: rec.targetUrl,
      targetDir: rec.targetDir,
      targetNshDir: rec.targetNshDir,
      pageUrl,
      pins,
      summaryMd,
      note,
      autoSent,
      dispatchedMessageId,
      dispatchedTurnId,
      queued,
      submittedAt: now,
    };

    rec.pins = [];
    rec.lastSubmission = submission;
    rec.updatedAt = now;

    const sessionDto = this.toDto(rec);
    this.deps.journal.emitTransient({
      type: "visualReview.submitted",
      ...(rec.projectId ? { projectId: rec.projectId } : {}),
      ...(rec.subAgentId ? { subAgentId: rec.subAgentId } : {}),
      payload: {
        session: sessionDto,
        submission,
      },
    });
    this.emitSessionUpdated(rec);

    return { session: sessionDto, submission };
  }

  public close(sessionId: string): { closed: boolean; sessionId: string } {
    const rec = this.sessions.get(sessionId);
    if (!rec) {
      return { closed: false, sessionId };
    }
    const wasActive = rec.status === "active";
    if (rec.server) {
      try {
        rec.server.stop(true);
      } catch {
        // ignore stop errors
      }
      rec.server = null;
    }
    if (rec.nshStop) {
      const stopFn = rec.nshStop;
      rec.nshStop = null;
      try {
        void Promise.resolve(stopFn()).catch(() => {});
      } catch {
        // ignore process stop errors
      }
    }
    rec.nshRunning = false;
    rec.nshPid = null;
    rec.status = "closed";
    rec.updatedAt = Date.now();
    if (wasActive) {
      this.emitSessionUpdated(rec);
    }
    this.trimClosedSessions();
    return { closed: wasActive, sessionId };
  }

  public closeAll(): void {
    for (const rec of this.sessions.values()) {
      if (rec.server) {
        try {
          rec.server.stop(true);
        } catch {
          // ignore shutdown errors
        }
        rec.server = null;
      }
      if (rec.nshStop) {
        const stopFn = rec.nshStop;
        rec.nshStop = null;
        try {
          void Promise.resolve(stopFn()).catch(() => {});
        } catch {
          // ignore shutdown errors
        }
      }
      rec.nshRunning = false;
      rec.nshPid = null;
      if (rec.status === "active") {
        rec.status = "closed";
        rec.updatedAt = Date.now();
      }
    }
  }

  private async handleProxyRequest(
    rec: VisualReviewSessionRecord,
    req: Request,
    srv: ReturnType<typeof Bun.serve>,
  ): Promise<Response> {
    const clientIp = srv.requestIP?.(req)?.address;
    if (!isLoopbackIp(clientIp)) {
      return Response.json({ error: "Forbidden: loopback only" }, { status: 403 });
    }

    const url = new URL(req.url);
    // Extract raw pathname from req.url (preserving percent-encodings like %2e%2e before URL normalization)
    const rawPathMatch = /^https?:\/\/[^/?#]+([^?#]*)/i.exec(req.url);
    const rawPathname = rawPathMatch?.[1] ?? url.pathname;

    // 1. Internal Visual Review Overlay & API routes
    if (url.pathname === VISUAL_REVIEW_OVERLAY_SCRIPT_PATH && req.method === "GET") {
      const targetLabel =
        rec.targetKind === "url" ? (rec.targetUrl ?? rec.proxyUrl) : (rec.targetDir ?? "");
      const script = buildVisualReviewOverlayScript({
        sessionId: rec.id,
        sessionToken: rec.sessionToken,
        title: rec.title,
        targetLabel,
        conversationKey: rec.conversationKey,
        autoSendToConversation: rec.autoSendToConversation,
      });
      return new Response(script, {
        status: 200,
        headers: {
          "content-type": "application/javascript; charset=utf-8",
          "cache-control": "no-store",
        },
      });
    }

    if (url.pathname.startsWith(`${VISUAL_REVIEW_ROUTE_PREFIX}/api/`)) {
      if (!tokenEquals(req.headers.get(VISUAL_REVIEW_TOKEN_HEADER), rec.sessionToken)) {
        return Response.json({ error: "Forbidden: invalid visual review token" }, { status: 403 });
      }
      return this.handleInternalApi(rec, req, url.pathname);
    }

    // 2. Local static directory mode (e.g. apps/website or `nsh package --target web`)
    if (rec.targetKind === "dir" && rec.realTargetDir) {
      return this.handleStaticDirRequest(rec, req, rawPathname);
    }

    // 3. Reverse proxy mode for local Web URL or NSH Web hot-reload dev server
    if (
      (rec.targetKind === "url" || (rec.targetKind === "nsh" && rec.nshMode === "web")) &&
      rec.targetOrigin
    ) {
      return this.handleReverseProxyRequest(rec, req, url);
    }

    return Response.json({ error: "Invalid visual review session configuration" }, { status: 500 });
  }

  private async handleInternalApi(
    rec: VisualReviewSessionRecord,
    req: Request,
    pathname: string,
  ): Promise<Response> {
    if (pathname === VISUAL_REVIEW_API_STATE_PATH && req.method === "GET") {
      return Response.json(
        {
          sessionId: rec.id,
          title: rec.title,
          conversationKey: rec.conversationKey,
          projectId: rec.projectId,
          projectName: rec.projectName,
          taskCardId: rec.taskCardId,
          taskCardCode: rec.taskCardCode,
          taskCardTitle: rec.taskCardTitle,
          targetKind: rec.targetKind,
          targetLabel: rec.targetKind === "url" ? rec.targetUrl : rec.targetDir,
          autoSendToConversation: rec.autoSendToConversation,
          pins: rec.pins,
        },
        { headers: { "cache-control": "no-store" } },
      );
    }

    if (pathname === VISUAL_REVIEW_API_PINS_PATH && req.method === "PUT") {
      let body: unknown;
      try {
        body = await req.json();
      } catch {
        return Response.json({ error: "Invalid JSON body" }, { status: 400 });
      }
      const parsed = OverlayPinsUpdateSchema.safeParse(body);
      if (!parsed.success) {
        return Response.json(
          { error: parsed.error.issues[0]?.message ?? "Invalid pins payload" },
          { status: 400 },
        );
      }
      rec.pins = normalizeVisualPins(parsed.data.pins);
      rec.updatedAt = Date.now();
      this.emitSessionUpdated(rec);
      return Response.json({ ok: true, pins: rec.pins });
    }

    if (pathname === VISUAL_REVIEW_API_SUBMIT_PATH && req.method === "POST") {
      let body: unknown;
      try {
        body = await req.json();
      } catch {
        return Response.json({ error: "Invalid JSON body" }, { status: 400 });
      }
      const parsed = OverlaySubmitBodySchema.safeParse(body);
      if (!parsed.success) {
        return Response.json(
          { error: parsed.error.issues[0]?.message ?? "Invalid submission payload" },
          { status: 400 },
        );
      }
      try {
        const res = await this.submit({
          sessionId: rec.id,
          pins: parsed.data.pins,
          note: parsed.data.note,
          pageUrl: parsed.data.pageUrl,
          autoSend: parsed.data.autoSend,
          deliveryMode: parsed.data.deliveryMode,
        });
        return Response.json({ ok: true, session: res.session, submission: res.submission });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return Response.json({ error: msg }, { status: 400 });
      }
    }

    return Response.json({ error: "Method or route not allowed" }, { status: 405 });
  }

  private async handleStaticDirRequest(
    rec: VisualReviewSessionRecord,
    req: Request,
    rawPathname: string,
  ): Promise<Response> {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return Response.json({ error: "Method not allowed for static directory preview" }, { status: 405 });
    }
    const resolved = resolveSafeStaticFile(
      rec.realTargetDir!,
      rawPathname,
      req.headers.get("accept") ?? "",
    );
    if (!resolved.ok) {
      return new Response(resolved.error, {
        status: resolved.status,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }

    const file = Bun.file(resolved.filePath);
    if (isHtmlContentType(resolved.mimeType)) {
      if (req.method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: {
            "content-type": resolved.mimeType,
            "cache-control": "no-store",
            "x-anna-visual-review": "1",
          },
        });
      }
      const html = await file.text();
      const injected =
        Buffer.byteLength(html, "utf8") <= VISUAL_REVIEW_LIMITS.maxHtmlInjectBytes
          ? injectVisualReviewOverlayIntoHtml(html)
          : html;
      return new Response(injected, {
        status: 200,
        headers: {
          "content-type": resolved.mimeType,
          "cache-control": "no-store",
          "x-anna-visual-review": "1",
        },
      });
    }

    return new Response(req.method === "HEAD" ? null : file, {
      status: 200,
      headers: {
        "content-type": resolved.mimeType,
        "cache-control": "no-cache",
      },
    });
  }

  private async handleReverseProxyRequest(
    rec: VisualReviewSessionRecord,
    req: Request,
    incomingUrl: URL,
  ): Promise<Response> {
    if (req.headers.get(ANNA_VISUAL_REVIEW_HOP_HEADER)) {
      return Response.json(
        { error: "Visual review proxy loop detected", code: "PROXY_LOOP" },
        { status: 508 },
      );
    }

    const upstreamUrl = `${rec.targetOrigin}${incomingUrl.pathname}${incomingUrl.search}`;
    const headers = new Headers();
    req.headers.forEach((val, key) => {
      const lower = key.toLowerCase();
      if (!HOP_BY_HOP_HEADERS.has(lower) && lower !== "accept-encoding") {
        headers.set(key, val);
      }
    });
    headers.set("accept-encoding", "identity");
    headers.set("x-forwarded-host", incomingUrl.host);
    headers.set("x-forwarded-proto", "http");
    headers.set(ANNA_VISUAL_REVIEW_HOP_HEADER, "1");

    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    let upstreamRes: Response;
    try {
      upstreamRes = await fetch(upstreamUrl, {
        method: req.method,
        headers,
        body: hasBody ? req.body : undefined,
        redirect: "manual",
      });
    } catch (err) {
      return Response.json(
        {
          error: `Upstream preview server (${rec.targetOrigin}) is not reachable`,
          detail: err instanceof Error ? err.message : String(err),
        },
        { status: 502 },
      );
    }

    const resHeaders = new Headers();
    const proxyOrigin = `http://127.0.0.1:${rec.proxyPort}`;
    upstreamRes.headers.forEach((val, key) => {
      const lower = key.toLowerCase();
      if (HOP_BY_HOP_HEADERS.has(lower) || lower === "content-encoding" || lower === "content-length") {
        return;
      }
      if (lower === "location" && rec.targetOrigin && val.startsWith(rec.targetOrigin)) {
        resHeaders.append(key, proxyOrigin + val.slice(rec.targetOrigin.length));
        return;
      }
      resHeaders.append(key, val);
    });

    const contentType = upstreamRes.headers.get("content-type");
    if (isHtmlContentType(contentType) && req.method !== "HEAD") {
      resHeaders.delete("content-security-policy");
      resHeaders.delete("content-security-policy-report-only");
      resHeaders.delete("etag");
      resHeaders.set("cache-control", "no-store");
      resHeaders.set("x-anna-visual-review", "1");

      const html = await upstreamRes.text();
      const injected =
        Buffer.byteLength(html, "utf8") <= VISUAL_REVIEW_LIMITS.maxHtmlInjectBytes
          ? injectVisualReviewOverlayIntoHtml(html)
          : html;
      return new Response(injected, {
        status: upstreamRes.status,
        statusText: upstreamRes.statusText,
        headers: resHeaders,
      });
    }

    return new Response(req.method === "HEAD" ? null : upstreamRes.body, {
      status: upstreamRes.status,
      statusText: upstreamRes.statusText,
      headers: resHeaders,
    });
  }
}
