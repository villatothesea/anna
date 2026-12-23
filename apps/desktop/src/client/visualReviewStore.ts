import { batch, computed, signal, untracked } from "nsh";
import {
  VISUAL_REVIEW_LIMITS,
  formatVisualReviewSummaryMd,
  normalizeVisualPins,
  type VisualPinCommentDTO,
  type VisualPinCommentInput,
  type VisualReviewBrowserMode,
  type VisualReviewDiscoveredTargetDTO,
  type VisualReviewDiscoveredTargetKind,
  type VisualReviewLaunchMode,
  type VisualReviewNshMode,
  type VisualReviewSessionDTO,
  type VisualReviewSubmissionDTO,
  type VisualReviewTargetKind,
} from "../../../../packages/shared/src/visual-review";
import type { ChatAttachment } from "./types";

export type {
  VisualPinCommentDTO,
  VisualPinCommentInput,
  VisualReviewBrowserMode,
  VisualReviewDiscoveredTargetDTO,
  VisualReviewDiscoveredTargetKind,
  VisualReviewLaunchMode,
  VisualReviewNshMode,
  VisualReviewSessionDTO,
  VisualReviewSubmissionDTO,
  VisualReviewTargetKind,
} from "../../../../packages/shared/src/visual-review";
export { VISUAL_REVIEW_LIMITS, formatVisualReviewSummaryMd, normalizeVisualPins };

export interface OpenVisualReviewInput {
  targetUrl?: string;
  targetDir?: string;
  targetNshDir?: string;
  nshEntry?: string;
  nshMode?: VisualReviewNshMode;
  browserMode?: VisualReviewBrowserMode;
  conversationKey?: string;
  projectId?: string | null;
  projectName?: string | null;
  subAgentId?: string | null;
  taskCardId?: string | null;
  taskCardCode?: string | null;
  taskCardTitle?: string | null;
  title?: string;
  openWindow?: boolean;
  openBrowserApp?: boolean;
  autoSendToConversation?: boolean;
}

export interface ComposerVisualReviewCapsuleItem {
  id: string;
  submissionId: string;
  sessionId: string;
  title: string;
  pinCount: number;
  summaryMd: string;
  targetKind: VisualReviewTargetKind;
  targetLabel: string;
  projectName?: string | null;
  taskCardCode?: string | null;
  createdAt: number;
}

export interface ListVisualReviewFilter {
  conversationKey?: string;
  projectId?: string;
  taskCardId?: string;
  includeClosed?: boolean;
}

export interface VisualReviewDiscoverResult {
  projectId: string;
  projectName: string | null;
  rootPath: string;
  targets: VisualReviewDiscoveredTargetDTO[];
}

export interface SubmitVisualReviewInput {
  sessionId: string;
  pins: readonly VisualPinCommentInput[];
  note?: string;
  pageUrl?: string;
  autoSend?: boolean;
  deliveryMode?: "queue" | "steer";
}

export interface VisualReviewProjectMeta {
  id: string;
  name: string;
  path: string;
}

export interface VisualReviewControllerDeps {
  callRpc: <T>(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs?: number,
  ) => Promise<T>;
  isDemoMode: () => boolean;
  activeConversationKey: () => string;
  activeProjectId: () => string | null;
  activeSubAgentId: () => string | null;
  resolveProjectMeta?: (projectId: string) => VisualReviewProjectMeta | null;
  onDemoRpc?: (method: string, params: Record<string, unknown>) => void;
}

const EMPTY_SESSIONS: VisualReviewSessionDTO[] = [];
const EMPTY_SUBMISSIONS: VisualReviewSubmissionDTO[] = [];
const MAX_STAGED_SCREENSHOTS = 6;
const LOOPBACK_SUBDOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const SCREENSHOT_DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\s]+$/i;

/**
 * Validates Visual Review modal target input before dispatching `visualReview.open`.
 * Mirrors daemon loopback & path checks so typos get immediate inline feedback.
 */
export function validateVisualReviewFormInput(
  kind: VisualReviewTargetKind,
  rawValue: string,
): { ok: true; normalized: string } | { ok: false; reason: "empty" | "invalid_url" | "non_loopback" } {
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return { ok: false, reason: "empty" };
  }
  if (kind === "dir" || kind === "nsh") {
    const cleaned = trimmed.replace(/^"(.*)"$/, "$1").trim();
    if (!cleaned) return { ok: false, reason: "empty" };
    return { ok: true, normalized: cleaned };
  }
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return { ok: false, reason: "invalid_url" };
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password) {
    return { ok: false, reason: "invalid_url" };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const isLoopback =
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    (host.endsWith(".localhost") &&
      host
        .slice(0, -".localhost".length)
        .split(".")
        .every((seg) => LOOPBACK_SUBDOMAIN_LABEL_RE.test(seg)));
  if (!isLoopback) {
    return { ok: false, reason: "non_loopback" };
  }
  return { ok: true, normalized: parsed.toString() };
}

export function parseVisualPinComment(raw: unknown): VisualPinCommentDTO | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" && r.id.trim() ? r.id.trim() : "";
  const index = typeof r.index === "number" && Number.isFinite(r.index) ? Math.max(1, Math.floor(r.index)) : 0;
  const x = typeof r.x === "number" && Number.isFinite(r.x) ? r.x : -1;
  const y = typeof r.y === "number" && Number.isFinite(r.y) ? r.y : -1;
  const selector = typeof r.selector === "string" ? r.selector.trim() : "";
  const tagName = typeof r.tagName === "string" ? r.tagName.trim().toLowerCase() : "";
  const comment = typeof r.comment === "string" ? r.comment.trim() : "";
  const vpRaw = r.viewport && typeof r.viewport === "object" ? (r.viewport as Record<string, unknown>) : null;
  const vpW = vpRaw && typeof vpRaw.width === "number" && Number.isFinite(vpRaw.width) ? vpRaw.width : 0;
  const vpH = vpRaw && typeof vpRaw.height === "number" && Number.isFinite(vpRaw.height) ? vpRaw.height : 0;
  if (!id || index < 1 || x < 0 || y < 0 || !selector || !tagName || !comment || vpW <= 0 || vpH <= 0) {
    return null;
  }
  const rectRaw = r.rect && typeof r.rect === "object" ? (r.rect as Record<string, unknown>) : null;
  const rect =
    rectRaw &&
    typeof rectRaw.x === "number" &&
    typeof rectRaw.y === "number" &&
    typeof rectRaw.width === "number" &&
    typeof rectRaw.height === "number"
      ? {
          x: rectRaw.x,
          y: rectRaw.y,
          width: rectRaw.width,
          height: rectRaw.height,
        }
      : undefined;

  return {
    id,
    index,
    x,
    y,
    selector,
    tagName,
    textSnippet: typeof r.textSnippet === "string" ? r.textSnippet : "",
    computedStyleSummary: typeof r.computedStyleSummary === "string" ? r.computedStyleSummary : "",
    comment,
    viewport: {
      width: vpW,
      height: vpH,
      ...(typeof vpRaw?.devicePixelRatio === "number" ? { devicePixelRatio: vpRaw.devicePixelRatio } : {}),
      ...(typeof vpRaw?.scrollX === "number" ? { scrollX: vpRaw.scrollX } : {}),
      ...(typeof vpRaw?.scrollY === "number" ? { scrollY: vpRaw.scrollY } : {}),
    },
    ...(rect ? { rect } : {}),
    ...(typeof r.pageUrl === "string" && r.pageUrl.trim() ? { pageUrl: r.pageUrl.trim() } : {}),
    ...(typeof r.screenshotDataUrl === "string" && SCREENSHOT_DATA_URL_RE.test(r.screenshotDataUrl)
      ? { screenshotDataUrl: r.screenshotDataUrl }
      : {}),
    createdAt: typeof r.createdAt === "number" && Number.isFinite(r.createdAt) ? r.createdAt : Date.now(),
  };
}

export function parseVisualReviewSubmission(raw: unknown): VisualReviewSubmissionDTO | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const submissionId = typeof r.submissionId === "string" ? r.submissionId.trim() : "";
  const sessionId = typeof r.sessionId === "string" ? r.sessionId.trim() : "";
  const conversationKey = typeof r.conversationKey === "string" ? r.conversationKey.trim() : "";
  const targetKind: VisualReviewTargetKind =
    r.targetKind === "dir" ? "dir" : r.targetKind === "nsh" ? "nsh" : "url";
  const summaryMd = typeof r.summaryMd === "string" ? r.summaryMd.trim() : "";
  if (!submissionId || !sessionId || !conversationKey || !summaryMd) return null;
  const pins = Array.isArray(r.pins)
    ? r.pins.map(parseVisualPinComment).filter((p): p is VisualPinCommentDTO => p !== null)
    : [];
  return {
    submissionId,
    sessionId,
    conversationKey,
    ...(typeof r.title === "string" && r.title.trim() ? { title: r.title.trim() } : {}),
    ...(typeof r.projectId === "string" ? { projectId: r.projectId } : r.projectId === null ? { projectId: null } : {}),
    ...(typeof r.projectName === "string" ? { projectName: r.projectName } : r.projectName === null ? { projectName: null } : {}),
    ...(typeof r.taskCardId === "string" ? { taskCardId: r.taskCardId } : r.taskCardId === null ? { taskCardId: null } : {}),
    ...(typeof r.taskCardCode === "string" ? { taskCardCode: r.taskCardCode } : r.taskCardCode === null ? { taskCardCode: null } : {}),
    ...(typeof r.taskCardTitle === "string" ? { taskCardTitle: r.taskCardTitle } : r.taskCardTitle === null ? { taskCardTitle: null } : {}),
    targetKind,
    targetLabel: typeof r.targetLabel === "string" ? r.targetLabel : "",
    targetUrl: typeof r.targetUrl === "string" ? r.targetUrl : null,
    targetDir: typeof r.targetDir === "string" ? r.targetDir : null,
    ...(typeof r.targetNshDir === "string" ? { targetNshDir: r.targetNshDir } : {}),
    pageUrl: typeof r.pageUrl === "string" ? r.pageUrl : null,
    pins,
    summaryMd,
    note: typeof r.note === "string" ? r.note : null,
    autoSent: r.autoSent === true,
    dispatchedMessageId: typeof r.dispatchedMessageId === "string" ? r.dispatchedMessageId : null,
    dispatchedTurnId: typeof r.dispatchedTurnId === "string" ? r.dispatchedTurnId : null,
    queued: r.queued === true,
    submittedAt: typeof r.submittedAt === "number" && Number.isFinite(r.submittedAt) ? r.submittedAt : Date.now(),
  };
}

export function parseVisualReviewDiscoveredTarget(raw: unknown): VisualReviewDiscoveredTargetDTO | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const rawKind = r.kind;
  const kind: VisualReviewDiscoveredTargetKind =
    rawKind === "live_url" ||
    rawKind === "nsh_app" ||
    rawKind === "nsh_web" ||
    rawKind === "dist" ||
    rawKind === "static"
      ? rawKind
      : "static";
  const dirPath = typeof r.dirPath === "string" ? r.dirPath.trim() : "";
  const targetUrl = typeof r.targetUrl === "string" && r.targetUrl.trim() ? r.targetUrl.trim() : null;
  const relativePath = typeof r.relativePath === "string" ? r.relativePath.trim() : "";
  if (kind === "live_url") {
    if (!targetUrl) return null;
  } else if (!dirPath || !relativePath) {
    return null;
  }
  const label =
    typeof r.label === "string" && r.label.trim()
      ? r.label.trim()
      : relativePath || targetUrl || dirPath;
  const suggestedTitle =
    typeof r.suggestedTitle === "string" && r.suggestedTitle.trim()
      ? r.suggestedTitle.trim()
      : label;
  const updatedAt = typeof r.updatedAt === "number" && Number.isFinite(r.updatedAt) ? r.updatedAt : 0;
  const launchMode: VisualReviewLaunchMode =
    r.launchMode === "nsh_hot" || (r.launchMode === undefined && kind === "nsh_app")
      ? "nsh_hot"
      : "browser_proxy";
  return {
    label,
    relativePath: relativePath || label,
    dirPath,
    kind,
    launchMode,
    ...(targetUrl ? { targetUrl } : {}),
    ...(typeof r.entryFile === "string" && r.entryFile.trim() ? { entryFile: r.entryFile.trim() } : {}),
    ...(typeof r.nshAppName === "string" && r.nshAppName.trim() ? { nshAppName: r.nshAppName.trim() } : {}),
    ...(typeof r.port === "number" && Number.isFinite(r.port) ? { port: r.port } : {}),
    ...(typeof r.processName === "string" && r.processName.trim() ? { processName: r.processName.trim() } : {}),
    ...(typeof r.subAgentCode === "string" && r.subAgentCode.trim() ? { subAgentCode: r.subAgentCode.trim() } : {}),
    suggestedTitle,
    updatedAt,
  };
}

export function parseVisualReviewSession(raw: unknown): VisualReviewSessionDTO | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" ? r.id.trim() : "";
  const conversationKey = typeof r.conversationKey === "string" ? r.conversationKey.trim() : "";
  const proxyUrl = typeof r.proxyUrl === "string" ? r.proxyUrl.trim() : "";
  if (!id || !conversationKey || !proxyUrl) return null;
  const pins = Array.isArray(r.pins)
    ? r.pins.map(parseVisualPinComment).filter((p): p is VisualPinCommentDTO => p !== null)
    : [];
  const lastSubmission = parseVisualReviewSubmission(r.lastSubmission);
  const targetKind: VisualReviewTargetKind =
    r.targetKind === "dir" ? "dir" : r.targetKind === "nsh" ? "nsh" : "url";
  const nshMode: VisualReviewNshMode | null =
    r.nshMode === "native" || r.nshMode === "web" ? r.nshMode : null;
  return {
    id,
    conversationKey,
    projectId: typeof r.projectId === "string" ? r.projectId : null,
    projectName: typeof r.projectName === "string" ? r.projectName : null,
    subAgentId: typeof r.subAgentId === "string" ? r.subAgentId : null,
    taskCardId: typeof r.taskCardId === "string" ? r.taskCardId : null,
    taskCardCode: typeof r.taskCardCode === "string" ? r.taskCardCode : null,
    taskCardTitle: typeof r.taskCardTitle === "string" ? r.taskCardTitle : null,
    title: typeof r.title === "string" && r.title.trim() ? r.title.trim() : proxyUrl,
    targetKind,
    targetUrl: typeof r.targetUrl === "string" ? r.targetUrl : null,
    targetDir: typeof r.targetDir === "string" ? r.targetDir : null,
    ...(typeof r.targetNshDir === "string" ? { targetNshDir: r.targetNshDir } : {}),
    ...(nshMode ? { nshMode } : {}),
    ...(typeof r.nshEntry === "string" ? { nshEntry: r.nshEntry } : {}),
    ...(typeof r.nshPort === "number" && Number.isFinite(r.nshPort) ? { nshPort: r.nshPort } : {}),
    ...(typeof r.nshPid === "number" && Number.isFinite(r.nshPid) ? { nshPid: r.nshPid } : {}),
    ...(typeof r.nshRunning === "boolean" ? { nshRunning: r.nshRunning } : {}),
    ...(typeof r.nshCommand === "string" ? { nshCommand: r.nshCommand } : {}),
    ...(typeof r.nshLastError === "string" ? { nshLastError: r.nshLastError } : {}),
    proxyUrl,
    proxyPort: typeof r.proxyPort === "number" && Number.isFinite(r.proxyPort) ? r.proxyPort : 0,
    status: r.status === "closed" ? "closed" : "active",
    autoSendToConversation: r.autoSendToConversation === true,
    browserAppLaunched: r.browserAppLaunched === true,
    browserCommand: typeof r.browserCommand === "string" ? r.browserCommand : null,
    pinCount: typeof r.pinCount === "number" && Number.isFinite(r.pinCount) ? r.pinCount : pins.length,
    pins,
    lastSubmission,
    createdAt: typeof r.createdAt === "number" && Number.isFinite(r.createdAt) ? r.createdAt : Date.now(),
    updatedAt: typeof r.updatedAt === "number" && Number.isFinite(r.updatedAt) ? r.updatedAt : Date.now(),
  };
}

/**
 * Resolves the newest active Visual Review session bound to a Briefing V2 task card.
 * Matches strictly by `taskCardId` first, then falls back to `(projectId, taskCardCode)` when
 * `taskCardId` is absent on the session.
 */
export function findActiveVisualReviewSessionForCard(
  sessions: readonly VisualReviewSessionDTO[],
  card: { id: string; code: string; projectId: string },
): VisualReviewSessionDTO | null {
  let bestById: VisualReviewSessionDTO | null = null;
  let bestByCode: VisualReviewSessionDTO | null = null;
  for (const s of sessions) {
    if (s.status !== "active") continue;
    if (s.taskCardId && s.taskCardId === card.id) {
      if (!bestById || s.updatedAt > bestById.updatedAt) bestById = s;
      continue;
    }
    if (
      !s.taskCardId &&
      s.taskCardCode &&
      s.taskCardCode === card.code &&
      (!s.projectId || s.projectId === card.projectId)
    ) {
      if (!bestByCode || s.updatedAt > bestByCode.updatedAt) bestByCode = s;
    }
  }
  return bestById ?? bestByCode;
}

function sortSessions(list: readonly VisualReviewSessionDTO[]): VisualReviewSessionDTO[] {
  return [...list].sort((a, b) => b.updatedAt - a.updatedAt);
}

/**
 * Extracts pin screenshot data URLs from a `VisualReviewSubmissionDTO` into Composer attachments
 * without clobbering existing attachments.
 */
export function extractVisualReviewAttachments(
  submission: Pick<VisualReviewSubmissionDTO, "submissionId" | "pins">,
  existingAttachments: readonly ChatAttachment[],
): ChatAttachment[] {
  const seenIds = new Set(existingAttachments.map((a) => a.id));
  const attachments: ChatAttachment[] = [...existingAttachments];
  let addedShots = 0;

  for (const pin of submission.pins ?? []) {
    if (addedShots >= MAX_STAGED_SCREENSHOTS) break;
    const dataUrl = pin.screenshotDataUrl;
    if (!dataUrl) continue;
    const match = SCREENSHOT_DATA_URL_RE.exec(dataUrl);
    if (!match) continue;
    const extRaw = (match[1] ?? "png").toLowerCase();
    const ext = extRaw === "jpeg" ? "jpg" : extRaw;
    const mimeType = `image/${extRaw === "jpg" ? "jpeg" : extRaw}`;
    const attId = `vr-shot-${submission.submissionId}-${pin.index}`;
    if (seenIds.has(attId)) continue;
    seenIds.add(attId);
    attachments.push({
      id: attId,
      name: `visual-pin-#${pin.index}.${ext}`,
      kind: "image",
      mimeType,
      sizeBytes: Math.round((dataUrl.length * 3) / 4),
      dataUrl,
      previewUrl: dataUrl,
    });
    addedShots += 1;
  }

  return attachments;
}

/**
 * Converts a `VisualReviewSubmissionDTO` into a compact Composer Visual Review Capsule item
 * so staged annotations live cleanly above the textarea instead of flooding raw Markdown into input.
 */
export function submissionToComposerVisualReviewCapsule(
  submission: VisualReviewSubmissionDTO,
): ComposerVisualReviewCapsuleItem {
  const headingMatch = /^###\s+视觉批注汇总（\d+\s*条）\s*·\s*(.+)$/m.exec(submission.summaryMd ?? "");
  const title =
    submission.title?.trim() ||
    headingMatch?.[1]?.trim() ||
    submission.taskCardTitle?.trim() ||
    submission.projectName?.trim() ||
    submission.targetLabel ||
    "视觉批注";
  return {
    id: `vrcap-${submission.submissionId}`,
    submissionId: submission.submissionId,
    sessionId: submission.sessionId,
    title,
    pinCount: Math.max(1, submission.pins?.length ?? 0),
    summaryMd: submission.summaryMd.trim(),
    targetKind: submission.targetKind,
    targetLabel: submission.targetLabel,
    ...(submission.projectName ? { projectName: submission.projectName } : {}),
    ...(submission.taskCardCode ? { taskCardCode: submission.taskCardCode } : {}),
    createdAt: submission.submittedAt || Date.now(),
  };
}

/**
 * Composes staged Composer visual review capsules with the base user message text right at Send time.
 */
export function composeMessageWithVisualReviews(
  capsules: readonly Pick<ComposerVisualReviewCapsuleItem, "summaryMd">[],
  baseMessageText: string,
): string {
  const blocks = capsules
    .map((c) => c.summaryMd.trim())
    .filter((s) => s.length > 0);
  if (blocks.length === 0) return baseMessageText;
  const joinedBlocks = blocks.join("\n\n");
  const trimmedBase = baseMessageText.trim();
  if (!trimmedBase) return joinedBlocks;
  return `${baseMessageText.trimEnd()}\n\n${joinedBlocks}`;
}

/**
 * Merges a `visualReview.submitted` summary (and any pin screenshot data URLs) into the
 * Composer draft without ever overwriting existing unsent user text or attachments.
 */
export function buildVisualReviewComposerPayload(
  submission: Pick<VisualReviewSubmissionDTO, "submissionId" | "summaryMd" | "pins">,
  existingDraft: string,
  existingAttachments: readonly ChatAttachment[],
): { text: string; attachments: ChatAttachment[] } {
  const incoming = (submission.summaryMd ?? "").trim();
  let nextText: string;
  if (!incoming) {
    nextText = existingDraft;
  } else if (existingDraft.trim().length === 0) {
    nextText = incoming;
  } else {
    nextText = `${existingDraft.trimEnd()}\n\n${incoming}`;
  }

  return {
    text: nextText,
    attachments: extractVisualReviewAttachments(submission, existingAttachments),
  };
}

/**
 * Reactive store for Web / `nsh` Independent Visual Pin Annotator (`visualReview.*`).
 */
export function createVisualReviewController(deps: VisualReviewControllerDeps) {
  const sessions = signal<VisualReviewSessionDTO[]>(EMPTY_SESSIONS);
  const pendingSubmissionsByConv = signal<Record<string, VisualReviewSubmissionDTO[]>>({});
  const discoveredByProject = signal<Record<string, VisualReviewDiscoveredTargetDTO[]>>({});
  const discoverLoading = signal(false);
  const loading = signal(false);
  const error = signal<string | null>(null);
  let demoSeq = 1;

  const activeConversationSessions = computed<VisualReviewSessionDTO[]>(() => {
    const key = deps.activeConversationKey();
    const list = sessions();
    if (list.length === 0) return EMPTY_SESSIONS;
    return list.filter((s) => s.status === "active" && s.conversationKey === key);
  });

  function upsertSession(session: VisualReviewSessionDTO) {
    sessions.update((cur) => {
      if (session.status === "closed") {
        const filtered = cur.filter((s) => s.id !== session.id);
        return filtered.length === cur.length ? cur : filtered;
      }
      const rest = cur.filter((s) => s.id !== session.id);
      return sortSessions([session, ...rest]);
    });
  }

  function removeSession(sessionId: string) {
    sessions.update((cur) => {
      const filtered = cur.filter((s) => s.id !== sessionId);
      return filtered.length === cur.length ? cur : filtered;
    });
  }

  function enqueuePendingSubmission(submission: VisualReviewSubmissionDTO) {
    if (submission.autoSent) return;
    pendingSubmissionsByConv.update((cur) => {
      const list = cur[submission.conversationKey] ?? EMPTY_SUBMISSIONS;
      if (list.some((item) => item.submissionId === submission.submissionId)) {
        return cur;
      }
      return {
        ...cur,
        [submission.conversationKey]: [...list, submission],
      };
    });
  }

  function consumePendingSubmissions(conversationKey: string): VisualReviewSubmissionDTO[] {
    const cur = untracked(pendingSubmissionsByConv);
    const list = cur[conversationKey];
    if (!list || list.length === 0) return [];
    pendingSubmissionsByConv.update((prev) => {
      if (!prev[conversationKey]) return prev;
      const next = { ...prev };
      delete next[conversationKey];
      return next;
    });
    return list;
  }

  function ingestServerEvent(type: string, payload: unknown): boolean {
    if (type !== "visualReview.sessionUpdated" && type !== "visualReview.submitted") {
      return false;
    }
    const p = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
    const session = parseVisualReviewSession(p.session);
    if (type === "visualReview.sessionUpdated") {
      if (session) upsertSession(session);
      return true;
    }
    const submission = parseVisualReviewSubmission(p.submission);
    batch(() => {
      if (session) upsertSession(session);
      if (submission) enqueuePendingSubmission(submission);
    });
    return true;
  }

  async function listSessions(filter?: ListVisualReviewFilter): Promise<VisualReviewSessionDTO[]> {
    const params: Record<string, unknown> = {
      ...(filter?.conversationKey ? { conversationKey: filter.conversationKey } : {}),
      ...(filter?.projectId ? { projectId: filter.projectId } : {}),
      ...(filter?.taskCardId ? { taskCardId: filter.taskCardId } : {}),
      includeClosed: Boolean(filter?.includeClosed),
    };
    if (deps.isDemoMode()) {
      deps.onDemoRpc?.("visualReview.list", params);
      const all = untracked(sessions);
      return all.filter((s) => {
        if (filter?.conversationKey && s.conversationKey !== filter.conversationKey) return false;
        if (filter?.projectId && s.projectId !== filter.projectId) return false;
        if (filter?.taskCardId && s.taskCardId !== filter.taskCardId) return false;
        return true;
      });
    }
    try {
      const res = await deps.callRpc<{ sessions?: unknown[] }>(
        "visualReview.list",
        params,
        10_000,
      );
      const parsed = Array.isArray(res?.sessions)
        ? res.sessions.map(parseVisualReviewSession).filter((s): s is VisualReviewSessionDTO => s !== null)
        : [];
      const activeOnly = sortSessions(parsed.filter((s) => s.status === "active"));
      const isFiltered = Boolean(filter?.conversationKey || filter?.projectId || filter?.taskCardId);
      if (!isFiltered) {
        sessions.set(activeOnly);
      } else {
        sessions.update((cur) => {
          const retained = cur.filter((s) => {
            if (filter?.conversationKey && s.conversationKey !== filter.conversationKey) return true;
            if (filter?.projectId && s.projectId !== filter.projectId) return true;
            if (filter?.taskCardId && s.taskCardId !== filter.taskCardId) return true;
            return false;
          });
          const seen = new Set(activeOnly.map((s) => s.id));
          return sortSessions([...activeOnly, ...retained.filter((s) => !seen.has(s.id))]);
        });
      }
      return activeOnly;
    } catch {
      return untracked(sessions);
    }
  }

  async function discoverTargets(projectId: string): Promise<VisualReviewDiscoverResult> {
    const pid = projectId.trim();
    if (!pid) {
      return { projectId: "", projectName: null, rootPath: "", targets: [] };
    }
    const meta = deps.resolveProjectMeta?.(pid) ?? null;
    if (deps.isDemoMode()) {
      deps.onDemoRpc?.("visualReview.discoverTargets", { projectId: pid });
      const rootPath = meta?.path?.trim() || "";
      const sep = rootPath.includes("\\") ? "\\" : "/";
      const cleanRoot = rootPath.replace(/[\\/]+$/, "");
      const projLabel = meta?.name?.trim() || pid;
      const now = Date.now();
      const demoTargets: VisualReviewDiscoveredTargetDTO[] = cleanRoot
        ? [
            {
              label: "apps/desktop",
              relativePath: "apps/desktop",
              dirPath: `${cleanRoot}${sep}apps${sep}desktop`,
              kind: "nsh_app",
              launchMode: "nsh_hot",
              entryFile: "App.tsx",
              nshAppName: projLabel,
              suggestedTitle: `${projLabel} · apps/desktop`,
              updatedAt: now + 500,
            },
            {
              label: "apps/website",
              relativePath: "apps/website",
              dirPath: `${cleanRoot}${sep}apps${sep}website`,
              kind: "static",
              launchMode: "browser_proxy",
              suggestedTitle: `${projLabel} · apps/website`,
              updatedAt: now,
            },
            {
              label: "dist/web",
              relativePath: "dist/web",
              dirPath: `${cleanRoot}${sep}dist${sep}web`,
              kind: "nsh_web",
              launchMode: "browser_proxy",
              suggestedTitle: `${projLabel} · dist/web`,
              updatedAt: now - 1000,
            },
          ]
        : [];
      discoveredByProject.update((cur) => ({ ...cur, [pid]: demoTargets }));
      return {
        projectId: pid,
        projectName: meta?.name ?? null,
        rootPath,
        targets: demoTargets,
      };
    }

    discoverLoading.set(true);
    try {
      const res = await deps.callRpc<{
        projectId?: string;
        projectName?: string | null;
        rootPath?: string;
        targets?: unknown[];
      }>("visualReview.discoverTargets", { projectId: pid }, 10_000);
      const targets = Array.isArray(res?.targets)
        ? res.targets
            .map(parseVisualReviewDiscoveredTarget)
            .filter((item): item is VisualReviewDiscoveredTargetDTO => item !== null)
        : [];
      discoveredByProject.update((cur) => ({ ...cur, [pid]: targets }));
      return {
        projectId: typeof res?.projectId === "string" && res.projectId ? res.projectId : pid,
        projectName: typeof res?.projectName === "string" ? res.projectName : (meta?.name ?? null),
        rootPath: typeof res?.rootPath === "string" ? res.rootPath : (meta?.path ?? ""),
        targets,
      };
    } catch {
      return {
        projectId: pid,
        projectName: meta?.name ?? null,
        rootPath: meta?.path ?? "",
        targets: untracked(discoveredByProject)[pid] ?? [],
      };
    } finally {
      discoverLoading.set(false);
    }
  }

  async function openSession(input: OpenVisualReviewInput): Promise<VisualReviewSessionDTO | null> {
    error.set(null);
    const conversationKey = (input.conversationKey ?? untracked(deps.activeConversationKey) ?? "anna:global").trim() || "anna:global";
    const projectId = input.projectId !== undefined ? input.projectId : untracked(deps.activeProjectId);
    const meta = projectId ? (deps.resolveProjectMeta?.(projectId) ?? null) : null;
    const projectName =
      input.projectName !== undefined ? input.projectName : (meta?.name ?? null);
    const subAgentId = input.subAgentId !== undefined ? input.subAgentId : untracked(deps.activeSubAgentId);
    const taskCardId = input.taskCardId?.trim() || null;
    const taskCardCode = input.taskCardCode?.trim() || null;
    const taskCardTitle = input.taskCardTitle?.trim() || null;
    const shouldOpenWindow =
      input.openWindow !== undefined
        ? input.openWindow
        : input.openBrowserApp !== undefined
          ? input.openBrowserApp
          : true;

    const params: Record<string, unknown> = {
      ...(input.targetUrl?.trim() ? { targetUrl: input.targetUrl.trim() } : {}),
      ...(input.targetDir?.trim() ? { targetDir: input.targetDir.trim() } : {}),
      ...(input.targetNshDir?.trim() ? { targetNshDir: input.targetNshDir.trim() } : {}),
      ...(input.nshEntry?.trim() ? { nshEntry: input.nshEntry.trim() } : {}),
      ...(input.nshMode ? { nshMode: input.nshMode } : {}),
      ...(input.browserMode ? { browserMode: input.browserMode } : {}),
      conversationKey,
      ...(projectId ? { projectId } : {}),
      ...(projectName ? { projectName } : {}),
      ...(subAgentId ? { subAgentId } : {}),
      ...(taskCardId ? { taskCardId } : {}),
      ...(taskCardCode ? { taskCardCode } : {}),
      ...(taskCardTitle ? { taskCardTitle } : {}),
      ...(input.title?.trim() ? { title: input.title.trim() } : {}),
      openWindow: shouldOpenWindow,
      openBrowserApp: shouldOpenWindow,
      autoSendToConversation: Boolean(input.autoSendToConversation),
    };

    if (deps.isDemoMode()) {
      deps.onDemoRpc?.("visualReview.open", params);
      const now = Date.now();
      const targetKind: VisualReviewTargetKind = input.targetNshDir?.trim()
        ? "nsh"
        : input.targetDir?.trim()
          ? "dir"
          : "url";
      const targetUrl = targetKind === "url" ? (input.targetUrl?.trim() ?? null) : null;
      const targetDir = targetKind === "dir" ? (input.targetDir?.trim() ?? null) : null;
      const targetNshDir = targetKind === "nsh" ? (input.targetNshDir?.trim() ?? null) : null;
      const nshMode: VisualReviewNshMode | null =
        targetKind === "nsh" ? (input.nshMode === "web" ? "web" : "native") : null;
      const existing = untracked(sessions).find(
        (s) =>
          s.status === "active" &&
          (s.projectId ?? null) === (projectId ?? null) &&
          (s.taskCardId ?? null) === taskCardId &&
          s.targetKind === targetKind &&
          (targetKind === "url"
            ? s.targetUrl === targetUrl
            : targetKind === "nsh"
              ? s.targetNshDir === targetNshDir && (s.nshMode ?? "native") === nshMode
              : s.targetDir === targetDir),
      );
      if (existing) {
        const refreshed: VisualReviewSessionDTO = {
          ...existing,
          title: input.title?.trim() || existing.title,
          projectName: projectName ?? existing.projectName ?? null,
          taskCardCode: taskCardCode ?? existing.taskCardCode ?? null,
          taskCardTitle: taskCardTitle ?? existing.taskCardTitle ?? null,
          browserAppLaunched:
            shouldOpenWindow && targetKind !== "nsh" ? true : existing.browserAppLaunched,
          ...(targetKind === "nsh" && shouldOpenWindow ? { nshRunning: true } : {}),
          updatedAt: now,
        };
        upsertSession(refreshed);
        return refreshed;
      }
      const port = 45000 + demoSeq;
      const demoSession: VisualReviewSessionDTO = {
        id: `demo-vrev-${demoSeq++}`,
        conversationKey,
        projectId: projectId ?? null,
        projectName: projectName ?? null,
        subAgentId: subAgentId ?? null,
        taskCardId,
        taskCardCode,
        taskCardTitle,
        title:
          input.title?.trim() ||
          (targetKind === "url"
            ? `预览 ${targetUrl ?? "localhost"}`
            : targetKind === "nsh"
              ? `NSH 热预览 · ${targetNshDir ?? "app"}`
              : `预览 ${targetDir ?? "dist"}`),
        targetKind,
        targetUrl,
        targetDir,
        ...(targetNshDir ? { targetNshDir } : {}),
        ...(nshMode ? { nshMode } : {}),
        ...(input.nshEntry?.trim() ? { nshEntry: input.nshEntry.trim() } : {}),
        ...(targetKind === "nsh"
          ? {
              nshPort: port,
              nshPid: shouldOpenWindow ? 12000 + demoSeq : null,
              nshRunning: shouldOpenWindow || nshMode === "web",
              nshCommand: `nsh dev --target ${nshMode === "web" ? "web" : "windows"} --port ${port} --auto-reload`,
            }
          : {}),
        proxyUrl: `http://127.0.0.1:${port}/`,
        proxyPort: port,
        status: "active",
        autoSendToConversation: Boolean(input.autoSendToConversation),
        browserAppLaunched: shouldOpenWindow && (targetKind !== "nsh" || nshMode === "web"),
        browserCommand:
          shouldOpenWindow && (targetKind !== "nsh" || nshMode === "web")
            ? `start "" http://127.0.0.1:${port}/`
            : null,
        pinCount: 0,
        pins: [],
        lastSubmission: null,
        createdAt: now,
        updatedAt: now,
      };
      upsertSession(demoSession);
      return demoSession;
    }

    loading.set(true);
    try {
      const res = await deps.callRpc<{ session?: unknown }>("visualReview.open", params, 15_000);
      const session = parseVisualReviewSession(res?.session);
      if (session) upsertSession(session);
      return session;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      error.set(msg);
      return null;
    } finally {
      loading.set(false);
    }
  }

  async function submitSession(input: SubmitVisualReviewInput): Promise<VisualReviewSubmissionDTO | null> {
    error.set(null);
    const params: Record<string, unknown> = {
      sessionId: input.sessionId,
      pins: input.pins,
      ...(input.note?.trim() ? { note: input.note.trim() } : {}),
      ...(input.pageUrl?.trim() ? { pageUrl: input.pageUrl.trim() } : {}),
      ...(typeof input.autoSend === "boolean" ? { autoSend: input.autoSend } : {}),
      ...(input.deliveryMode ? { deliveryMode: input.deliveryMode } : {}),
    };

    if (deps.isDemoMode()) {
      deps.onDemoRpc?.("visualReview.submit", params);
      const existing = untracked(sessions).find((s) => s.id === input.sessionId);
      if (!existing) return null;
      const now = Date.now();
      const pins = normalizeVisualPins(input.pins, now);
      const summaryMd = formatVisualReviewSummaryMd({
        title: existing.title,
        targetKind: existing.targetKind,
        targetUrl: existing.targetUrl,
        targetDir: existing.targetDir,
        pageUrl: input.pageUrl ?? pins[0]?.pageUrl ?? null,
        pins,
        note: input.note ?? null,
      });
      const submission: VisualReviewSubmissionDTO = {
        submissionId: `demo-vrsub-${demoSeq++}`,
        sessionId: existing.id,
        conversationKey: existing.conversationKey,
        targetKind: existing.targetKind,
        targetLabel: existing.targetUrl ?? existing.targetDir ?? existing.proxyUrl,
        targetUrl: existing.targetUrl,
        targetDir: existing.targetDir,
        pageUrl: input.pageUrl ?? pins[0]?.pageUrl ?? null,
        pins,
        summaryMd,
        note: input.note?.trim() || null,
        autoSent: Boolean(input.autoSend ?? existing.autoSendToConversation),
        dispatchedMessageId: null,
        dispatchedTurnId: null,
        queued: false,
        submittedAt: now,
      };
      enqueuePendingSubmission(submission);
      return submission;
    }

    try {
      const res = await deps.callRpc<{ session?: unknown; submission?: unknown }>(
        "visualReview.submit",
        params,
        15_000,
      );
      const session = parseVisualReviewSession(res?.session);
      const submission = parseVisualReviewSubmission(res?.submission);
      batch(() => {
        if (session) upsertSession(session);
        if (submission) enqueuePendingSubmission(submission);
      });
      return submission;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      error.set(msg);
      return null;
    }
  }

  async function closeSession(sessionId: string): Promise<boolean> {
    error.set(null);
    if (deps.isDemoMode()) {
      deps.onDemoRpc?.("visualReview.close", { sessionId });
      removeSession(sessionId);
      return true;
    }
    try {
      const res = await deps.callRpc<{ closed?: boolean }>("visualReview.close", { sessionId }, 10_000);
      removeSession(sessionId);
      return res?.closed !== false;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      error.set(msg);
      return false;
    }
  }

  return {
    sessions,
    activeConversationSessions,
    pendingSubmissionsByConv,
    discoveredByProject,
    discoverLoading,
    loading,
    error,
    listSessions,
    discoverTargets,
    openSession,
    submitSession,
    closeSession,
    consumePendingSubmissions,
    clearError: () => error.set(null),
    ingestServerEvent,
  };
}
