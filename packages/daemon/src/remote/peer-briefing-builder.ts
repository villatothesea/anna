import {
  formatRemotePeerBriefingGroupLabel,
  type ProjectSummaryDTO,
  type ReleaseDTO,
  type RemotePeerBriefingCardDTO,
  type RemotePeerBriefingCountsDTO,
  type RemotePeerBriefingDTO,
  type RemotePeerMainChatDTO,
  type RemotePeerPendingReleaseChannelDTO,
  type RemotePeerPendingReleaseDTO,
  type RemotePeerStatus,
  type TaskCardDTO,
  type TaskCardStatus,
} from "@anna/shared";

export const REMOTE_BRIEFING_ACTIVE_STATUSES: readonly TaskCardStatus[] = [
  "todo",
  "running",
  "blocked",
  "waiting",
  "review",
  "failed",
];

export const REMOTE_BRIEFING_FETCH_STATUSES: readonly TaskCardStatus[] = [
  "todo",
  "running",
  "blocked",
  "waiting",
  "review",
  "failed",
  "merged_unreleased",
  "releasing",
];

const ACTIVE_STATUS_SET = new Set<TaskCardStatus>(REMOTE_BRIEFING_ACTIVE_STATUSES);
const MAX_ACTIVE_CARDS = 50;
const MAX_PENDING_CARDS_PER_PROJECT = 30;
const MAX_FEEDBACK_CHARS = 400;
const MAX_GOAL_CHARS = 200;

function statusSortRank(status: TaskCardStatus): number {
  switch (status) {
    case "failed":
      return 0;
    case "blocked":
      return 1;
    case "review":
      return 2;
    case "running":
      return 3;
    case "waiting":
      return 4;
    case "todo":
      return 5;
    default:
      return 6;
  }
}

function clipText(raw: string | null | undefined, maxChars: number): string | null {
  if (raw == null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(0, maxChars - 1))}…`;
}

export interface LocalBriefingPayload {
  activeCards: RemotePeerBriefingCardDTO[];
  pendingReleases: RemotePeerPendingReleaseDTO[];
  counts: RemotePeerBriefingCountsDTO;
}

export function buildLocalRemoteBriefingPayload(input: {
  projects: Array<Pick<ProjectSummaryDTO, "id" | "name" | "color" | "status" | "releaseSync">>;
  cards: TaskCardDTO[];
  releases?: ReleaseDTO[];
}): LocalBriefingPayload {
  const projectById = new Map<
    string,
    Pick<ProjectSummaryDTO, "id" | "name" | "color" | "status" | "releaseSync">
  >();
  for (const p of input.projects) {
    projectById.set(p.id, p);
  }

  const latestReleaseByProject = new Map<string, ReleaseDTO>();
  for (const rel of input.releases ?? []) {
    const existing = latestReleaseByProject.get(rel.projectId);
    if (!existing || rel.createdAt > existing.createdAt) {
      latestReleaseByProject.set(rel.projectId, rel);
    }
  }

  const activeRaw: TaskCardDTO[] = [];
  const pendingByProject = new Map<string, TaskCardDTO[]>();

  for (const card of input.cards) {
    if (ACTIVE_STATUS_SET.has(card.status)) {
      activeRaw.push(card);
    } else if (card.status === "merged_unreleased" || card.status === "releasing") {
      const list = pendingByProject.get(card.projectId) ?? [];
      list.push(card);
      pendingByProject.set(card.projectId, list);
    }
  }

  activeRaw.sort(
    (a, b) =>
      statusSortRank(a.status) - statusSortRank(b.status) ||
      b.updatedAt - a.updatedAt ||
      b.seq - a.seq,
  );

  let todoCount = 0;
  const counts: RemotePeerBriefingCountsDTO = {
    running: 0,
    review: 0,
    failed: 0,
    blocked: 0,
    waiting: 0,
    pendingReleaseProjects: 0,
    pendingReleaseCards: 0,
  };

  for (const card of activeRaw) {
    if (card.status === "todo") todoCount++;
    else if (card.status === "running") counts.running++;
    else if (card.status === "review") counts.review++;
    else if (card.status === "failed") counts.failed++;
    else if (card.status === "blocked") counts.blocked++;
    else if (card.status === "waiting") counts.waiting++;
  }
  if (todoCount > 0) {
    counts.todo = todoCount;
  }

  const activeCards: RemotePeerBriefingCardDTO[] = activeRaw.slice(0, MAX_ACTIVE_CARDS).map((c) => {
    const proj = projectById.get(c.projectId);
    const items = Array.isArray(c.items) ? c.items : [];
    const checkedCount = items.filter((it) => Boolean(it.checked)).length;
    return {
      id: c.id,
      projectId: c.projectId,
      projectName: proj?.name ?? c.projectId,
      projectColor: proj?.color ?? null,
      code: c.code,
      workerCode: c.workerCode,
      title: c.title,
      goalSummary: clipText(c.goalSummary, MAX_GOAL_CHARS),
      status: c.status,
      livePhase: c.livePhase ?? null,
      liveSummary: clipText(c.liveSummary, MAX_GOAL_CHARS),
      feedbackMd: clipText(c.feedbackMd, MAX_FEEDBACK_CHARS),
      checkedCount,
      totalItems: items.length,
      diffAdd: typeof c.cardDiffAdd === "number" ? c.cardDiffAdd : c.diffAdd,
      diffDel: typeof c.cardDiffDel === "number" ? c.cardDiffDel : c.diffDel,
      verifyPassed: c.verifyPassed ?? null,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    };
  });

  const pendingReleases: RemotePeerPendingReleaseDTO[] = [];
  const seenProjectIds = new Set<string>();

  for (const proj of input.projects) {
    if (proj.status === "archived") continue;
    const pCards = (pendingByProject.get(proj.id) ?? []).slice().sort((a, b) => a.seq - b.seq);
    const syncChannels = proj.releaseSync?.channels ?? [];
    const mappedChannels: RemotePeerPendingReleaseChannelDTO[] = syncChannels.map((ch) => ({
      id: ch.id,
      name: ch.name,
      state: ch.state,
      version: ch.version ?? null,
      currentVersion: ch.currentVersion ?? ch.version ?? null,
      nextVersion: ch.nextVersion ?? null,
      behindCards: ch.behindCards,
      behindCommits: ch.behindCommits ?? null,
      lastReleaseCode: ch.lastReleaseCode ?? null,
      lastReleasedAt: ch.lastReleasedAt ?? null,
    }));
    const hasPendingChannel = mappedChannels.some(
      (ch) =>
        ch.state === "behind" ||
        ch.state === "packaging" ||
        (ch.state === "never_released" && ch.behindCards > 0),
    );
    if (pCards.length === 0 && !hasPendingChannel) continue;

    seenProjectIds.add(proj.id);
    const latestRel = latestReleaseByProject.get(proj.id);
    const releasing =
      pCards.some((c) => c.status === "releasing") ||
      mappedChannels.some((ch) => ch.state === "packaging");

    pendingReleases.push({
      projectId: proj.id,
      projectName: proj.name,
      projectColor: proj.color ?? null,
      pendingCardCount: pCards.length,
      pendingCards: pCards.slice(0, MAX_PENDING_CARDS_PER_PROJECT).map((c) => ({
        id: c.id,
        code: c.code,
        title: c.title,
        status: c.status,
        affectedChannels: Array.isArray(c.affectedChannels) ? c.affectedChannels : [],
        updatedAt: c.updatedAt,
      })),
      releasing,
      channels: mappedChannels,
      latestReleaseCode: latestRel?.code ?? mappedChannels.find((c) => c.lastReleaseCode)?.lastReleaseCode ?? null,
      latestReleaseVersion:
        latestRel?.version ?? mappedChannels.find((c) => c.currentVersion || c.version)?.currentVersion ?? null,
    });
  }

  // Fallback for pending cards whose project was not returned in `projects`
  for (const [projectId, pCards] of pendingByProject.entries()) {
    if (seenProjectIds.has(projectId) || pCards.length === 0) continue;
    const sorted = pCards.slice().sort((a, b) => a.seq - b.seq);
    const latestRel = latestReleaseByProject.get(projectId);
    pendingReleases.push({
      projectId,
      projectName: projectId,
      projectColor: null,
      pendingCardCount: sorted.length,
      pendingCards: sorted.slice(0, MAX_PENDING_CARDS_PER_PROJECT).map((c) => ({
        id: c.id,
        code: c.code,
        title: c.title,
        status: c.status,
        affectedChannels: Array.isArray(c.affectedChannels) ? c.affectedChannels : [],
        updatedAt: c.updatedAt,
      })),
      releasing: sorted.some((c) => c.status === "releasing"),
      channels: [],
      latestReleaseCode: latestRel?.code ?? null,
      latestReleaseVersion: latestRel?.version ?? null,
    });
  }

  counts.pendingReleaseProjects = pendingReleases.length;
  counts.pendingReleaseCards = pendingReleases.reduce((sum, item) => sum + item.pendingCardCount, 0);

  return { activeCards, pendingReleases, counts };
}

export function buildDegradedPeerBriefing(
  peer: { id: string; hostId: string; hostName: string; customName?: string | null },
  status: RemotePeerStatus,
  error: string,
): RemotePeerBriefingDTO {
  const customName = peer.customName?.trim() || null;
  const displayName = customName || peer.hostName;
  return {
    peerId: peer.id,
    hostId: peer.hostId,
    hostName: peer.hostName,
    customName,
    displayName,
    groupLabel: formatRemotePeerBriefingGroupLabel(displayName),
    status,
    activeTransport: null,
    ok: false,
    degraded: true,
    error,
    fetchedAt: Date.now(),
    latencyMs: null,
    activeCards: [],
    pendingReleases: [],
    counts: {
      running: 0,
      review: 0,
      failed: 0,
      blocked: 0,
      waiting: 0,
      pendingReleaseProjects: 0,
      pendingReleaseCards: 0,
    },
  };
}

export function buildDegradedPeerMainChat(
  peer: { id: string; hostId: string; hostName: string; customName?: string | null },
  status: RemotePeerStatus,
  error: string,
): RemotePeerMainChatDTO {
  return {
    peerId: peer.id,
    hostId: peer.hostId,
    hostName: peer.hostName,
    customName: peer.customName?.trim() || null,
    status,
    activeTransport: null,
    ok: false,
    degraded: true,
    error,
    fetchedAt: Date.now(),
    latencyMs: null,
    annaStatus: "idle",
    busy: false,
    queuedCount: 0,
    messages: [],
    hasMore: false,
  };
}
