import type {
  MessageDTO,
  ProjectSummaryDTO,
  ReleaseDTO,
  SubAgentDTO,
  TaskCardDTO,
  TaskCardStatus,
  WorkspaceSnapshotDTO,
} from "@anna/shared";

/** `system.hello` clientName sent by the native ANNA mobile app. */
export const MOBILE_APP_CLIENT_NAME = "anna-mobile-app";

/**
 * Target size for the mobile `system.hello` full snapshot. Relay frames go through a Cloudflare
 * Durable Object WebSocket (hard 1 MiB per frame, and E2EE base64 adds ~33%), so a 2 MB desktop
 * snapshot silently kills the 5G relay handshake.
 */
export const MOBILE_SNAPSHOT_TARGET_BYTES = 200 * 1024;

/** Messages kept / per-message body cap used only when the slim snapshot still exceeds the target. */
const OVERFLOW_KEEP_MESSAGES = 20;
const OVERFLOW_CONTENT_MAX_CHARS = 4000;

/** Briefing V2 mobile/relay budget caps. */
const MOBILE_MAX_HISTORICAL_TASK_CARDS = 15;
const MOBILE_MAX_TASK_CARD_FILES = 5;
const MOBILE_MAX_TASK_CARD_FEEDBACK_CHARS = 300;
const MOBILE_MAX_RELEASES = 10;
const MOBILE_MAX_RELEASE_SUMMARY_CHARS = 300;
const MOBILE_MAX_RELEASE_UNTRACKED_COMMITS = 10;

const MOBILE_PRIORITY_CARD_STATUSES = new Set<TaskCardStatus>([
  "todo",
  "running",
  "blocked",
  "waiting",
  "review",
  "failed",
  "releasing",
  "merged_unreleased",
]);

/** True when the hello must get the slim snapshot: the mobile app, or ANY call through the relay. */
export function shouldSlimHelloSnapshot(input: { clientName?: string; clientId?: string }): boolean {
  return input.clientName === MOBILE_APP_CLIENT_NAME || Boolean(input.clientId?.startsWith("relay:"));
}

function slimSubAgent(a: SubAgentDTO): SubAgentDTO {
  // Large markdown bodies are loaded on demand (`project.get`).
  return { ...a, taskSpecMd: "", handoffSummaryMd: null };
}

function slimReleaseSync(
  sync: ProjectSummaryDTO["releaseSync"],
): ProjectSummaryDTO["releaseSync"] {
  if (!sync) return undefined;
  return {
    headCommit: sync.headCommit ? sync.headCommit.slice(0, 8) : null,
    hasManifest: sync.hasManifest,
    sniffAvailable: sync.sniffAvailable,
    ...(sync.sniffChannelNames && sync.sniffChannelNames.length > 0
      ? { sniffChannelNames: sync.sniffChannelNames.slice(0, 6) }
      : {}),
    channels: sync.channels.slice(0, 8).map((ch) => ({
      ...ch,
      lastReleaseCommit: ch.lastReleaseCommit ? ch.lastReleaseCommit.slice(0, 8) : null,
    })),
  };
}

function slimProject(p: ProjectSummaryDTO): ProjectSummaryDTO {
  return {
    ...p,
    subAgents: p.subAgents.filter((a) => a.archivedAt == null).map(slimSubAgent),
    ...(p.releaseSync ? { releaseSync: slimReleaseSync(p.releaseSync) } : {}),
  };
}

function stripTrace(m: MessageDTO): MessageDTO {
  if (!m.meta || !("trace" in m.meta)) return m;
  const { trace: _trace, ...meta } = m.meta;
  return { ...m, meta };
}

function clipStr(text: string | null | undefined, max: number): string | null {
  if (text == null) return null;
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
}

function clipContent(m: MessageDTO, maxChars = OVERFLOW_CONTENT_MAX_CHARS): MessageDTO {
  if (m.contentMd.length <= maxChars) return m;
  return { ...m, contentMd: `${m.contentMd.slice(0, maxChars)}…` };
}

function slimTaskCard(card: TaskCardDTO, opts?: { aggressive?: boolean }): TaskCardDTO {
  const aggressive = opts?.aggressive === true;
  const maxFeedback = aggressive ? 120 : MOBILE_MAX_TASK_CARD_FEEDBACK_CHARS;
  const maxFiles = aggressive ? 0 : MOBILE_MAX_TASK_CARD_FILES;
  return {
    ...card,
    feedbackMd: clipStr(card.feedbackMd, maxFeedback),
    goalSummary: clipStr(card.goalSummary, 160),
    changedFiles: maxFiles > 0 ? card.changedFiles.slice(0, maxFiles) : [],
    commits: aggressive ? [] : card.commits.slice(0, 5),
  };
}

function slimTaskCardsForMobile(
  cards: TaskCardDTO[] | undefined,
  opts?: { keepHistorical?: boolean; aggressive?: boolean },
): TaskCardDTO[] | undefined {
  if (!cards) return undefined;
  const priority: TaskCardDTO[] = [];
  const historical: TaskCardDTO[] = [];
  for (const card of cards) {
    if (MOBILE_PRIORITY_CARD_STATUSES.has(card.status)) {
      priority.push(slimTaskCard(card, opts));
    } else if (opts?.keepHistorical !== false) {
      historical.push(card);
    }
  }
  if (opts?.keepHistorical === false) {
    return priority;
  }
  historical.sort((a, b) => (b.updatedAt - a.updatedAt) || (b.seq - a.seq));
  const keptHistorical = historical
    .slice(0, MOBILE_MAX_HISTORICAL_TASK_CARDS)
    .map((c) => slimTaskCard(c, opts));
  return [...priority, ...keptHistorical];
}

function slimRelease(rel: ReleaseDTO, opts?: { aggressive?: boolean }): ReleaseDTO {
  const aggressive = opts?.aggressive === true;
  return {
    ...rel,
    summaryMd: clipStr(rel.summaryMd, aggressive ? 120 : MOBILE_MAX_RELEASE_SUMMARY_CHARS),
    untrackedCommits: aggressive
      ? []
      : rel.untrackedCommits.slice(0, MOBILE_MAX_RELEASE_UNTRACKED_COMMITS),
    artifacts: aggressive ? [] : rel.artifacts.slice(0, 8),
  };
}

function slimReleasesForMobile(
  releases: ReleaseDTO[] | undefined,
  opts?: { maxCount?: number; aggressive?: boolean },
): ReleaseDTO[] | undefined {
  if (!releases) return undefined;
  const limit = opts?.maxCount ?? MOBILE_MAX_RELEASES;
  return [...releases]
    .sort((a, b) => (b.seq - a.seq) || (b.createdAt - a.createdAt))
    .slice(0, limit)
    .map((r) => slimRelease(r, opts));
}

export function snapshotByteSize(snapshot: unknown): number {
  return Buffer.byteLength(JSON.stringify(snapshot), "utf8");
}

/**
 * Remote-control (mobile / relay) view of the workspace snapshot:
 * - drops archived Workers and strips `taskSpecMd` / `handoffSummaryMd` (on demand via `project.get`);
 * - omits data the mobile remote never renders (`projectRecentMessages`, `globalMemory`, `skills`,
 *   `calendarEvents`);
 * - removes `meta.trace` from `recentAnnaMessages`;
 * - slims Briefing V2 `taskCards` (all active unsealed + all `merged_unreleased` + newest <=15
 *   archived/released; `changedFiles` capped, `feedbackMd` <=300 chars) and `releases` (newest <=10);
 * - if still above {@link MOBILE_SNAPSHOT_TARGET_BYTES} (200 KiB), trims messages and drops
 *   historical archived `taskCards` (loadable on demand via `taskCard.list` / `release.list`).
 */
export function slimWorkspaceSnapshotForMobile(snapshot: WorkspaceSnapshotDTO): WorkspaceSnapshotDTO {
  const {
    projectRecentMessages: _projectRecentMessages,
    skills: _skills,
    calendarEvents: _calendarEvents,
    ...rest
  } = snapshot;
  let slim: WorkspaceSnapshotDTO = {
    ...rest,
    globalMemory: [],
    projects: snapshot.projects.map(slimProject),
    recentAnnaMessages: snapshot.recentAnnaMessages.map(stripTrace),
    ...(snapshot.taskCards ? { taskCards: slimTaskCardsForMobile(snapshot.taskCards) } : {}),
    ...(snapshot.releases ? { releases: slimReleasesForMobile(snapshot.releases) } : {}),
    snapshotProfile: "mobile",
  };
  if (snapshotByteSize(slim) <= MOBILE_SNAPSHOT_TARGET_BYTES) return slim;

  // Overflow Stage 1: trim ANNA messages & drop historical archived/released task cards (keep active + merged_unreleased).
  slim = {
    ...slim,
    recentAnnaMessages: slim.recentAnnaMessages.slice(-OVERFLOW_KEEP_MESSAGES).map((m) => clipContent(m)),
    ...(snapshot.taskCards
      ? { taskCards: slimTaskCardsForMobile(snapshot.taskCards, { keepHistorical: false, aggressive: true }) }
      : {}),
    ...(snapshot.releases
      ? { releases: slimReleasesForMobile(snapshot.releases, { maxCount: 5, aggressive: true }) }
      : {}),
  };
  if (snapshotByteSize(slim) <= MOBILE_SNAPSHOT_TARGET_BYTES) return slim;

  // Overflow Stage 2: aggressively cap remaining message bodies & release history so Relay never blows 200KB.
  return {
    ...slim,
    recentAnnaMessages: slim.recentAnnaMessages.slice(-10).map((m) => clipContent(m, 1200)),
    ...(slim.releases ? { releases: slim.releases.slice(0, 3) } : {}),
  };
}
