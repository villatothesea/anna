import { batch, cleanup, Clipboard, computed, createAnimatedValue, createMotion, Easing, effect, Image, keymap, Overlay, PanResponder, platform, Scroll, signal, Text, untracked, View, windowSize } from "nsh";
import type { PressEvent, ViewRef } from "nsh";
import { Dialog, Input, Tooltip } from "nsh/base";
import { LazyCollapsible, MeasuredReveal } from "./MeasuredReveal";
import type { AnnaStore } from "../client/annaClient";
import {
  normalizeRemotePeerDisplayPrefs,
  type BotGroup,
  type BotKind,
  type CliDriverId,
  type LocalProviderUsage,
  type Project,
  type QuotaDisplayConfigDTO,
  type RemotePeerDTO,
  type SubAgent,
  type TaskCardRecord,
} from "../client/types";
import { t, type Locale } from "../i18n";
import {
  animateNextLayout,
  easePanel,
  HOVER_TRANSITION,
  isAppMotionReduced,
  LAYOUT_FAST_TRANSITION,
} from "../theme/motion";
import {
  elevatedCardStyle as themeElevatedCardStyle,
  FONT_MONO,
  FONT_SANS,
  hexToRgba,
  LAYOUT_SPACE,
  resolveProjectAccent,
  SHELL_METRICS,
  SPACE,
  type NordPalette,
  type ThemeMode,
  fs,
  lh,
  floatingSurfaceStyle,
} from "../theme/nord";
import {
  collectForkHandedOffParentIds,
  isForkHandoffSettled,
  resolveWorkerDisplayStatus,
} from "../../../../packages/shared/src/briefing-state";
import {
  formatModelSelectionSummary,
} from "../../../../packages/shared/src/model-display";
import {
  resolveProjectDiffStats,
  resolveWorkerDiffStats,
} from "../../../../packages/shared/src/diff-stat-display";
import {
  filterQuotaUsage,
  isQuotaProviderHidden,
  QUOTA_PROVIDER_ORDER,
} from "../../../../packages/shared/src/quota";
import { AnnaBrandLogo } from "./AnnaBrandLogo";
import { AnnaSpinner } from "./AnnaSpinner";
import { DevModeBadge } from "./DevModeBadge";
import {
  resolveWorkerErrorBadgeLabel,
  resolveWorkerErrorSummary,
} from "./WorkerErrorBanner";
import {
  cliTierOf,
  DARK_RAIL_QUOTA_COLORS,
  DARK_RAIL_QUOTA_TRACK,
  formatRemaining,
  QuotaCardHeader,
  QuotaPoolsDetail,
  remainingBarColor,
  remainingFromUsed,
  RemainingBar,
  resolveCliAccountView,
  resolveLatestQuotaCheckedAt,
  resolveQuotaRefreshForeground,
  type CliAccountView,
} from "./quota";
import {
  closeContextMenu,
  openContextMenu,
  type ContextMenuAnchorRect,
  type ContextMenuEntry,
  type ContextMenuOptions,
} from "./ContextMenu";
import { ProviderLogo, resolveProjectAvatarLogoUrl, SolarIcon, type SolarIconName } from "./Icons";
import {
  buildDesktopProjectSortOpts,
  buildProjectReorderPatch,
  buildRunningStartedAtByAgentId,
  COLLAPSED_PROJECT_CARD_FALLBACK_HEIGHT,
  computeCardDisplacements,
  computeDragDropTarget,
  DRAG_SHIFT_TRANSITION,
  exceedsDragThreshold,
  partitionProjectsByGroups,
  SIDEBAR_CARD_GAP,
  sortProjectsInSection,
  UNGROUPED_SECTION_ID,
  type MeasuredCardRect,
  type MeasuredGroupZone,
  type SidebarProjectSortOpts,
} from "./sidebarGroupsAndDrag";
import {
  canFoldStandbyWorkers,
  isStandbyTierFolded,
  orderSidebarAgentsByTier,
  partitionSidebarAgentTiers,
  reconcileProjectOpenOverrides,
  resolveAgentRole,
  resolveProjectExpandedState,
} from "./sidebarAgentTiers";
import { glideScroll } from "../theme/glideScroll";
import { TopBarGlobalControls } from "./TopBar";
import {
  formatRemotePeerSidebarMeta,
  resolveRemotePeerDisplayName,
  resolveRemotePeerStatusKind,
} from "./RemotePeerPane";

export { reconcileProjectOpenOverrides, resolveProjectExpandedState };

export interface LeftSidebarProps {
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  onToggleTheme?: () => void;
  onOpenNewProject: () => void;
  onOpenNewAgent?: (projectId: string) => void;
}

export function botKindIcon(kind: BotKind): SolarIconName {
  if (kind === "ops") return "terminal";
  if (kind === "daily") return "file-text";
  return "file-code";
}

/** Native brand neutral color for AnnaSpinner (Dark `#ECEFF4` / Light `#2E3440`). */
export function resolveAnnaSpinnerBrandColor(mode: ThemeMode): string {
  return mode === "dark" ? "#ECEFF4" : "#2E3440";
}

/** Visual state for the ANNA card's Briefing toggle button (theme-neutral shading, zero accent). */
export function resolveBriefingToggleAppearance(
  active: boolean,
  palette: Pick<NordPalette, "textPrimary" | "textSecondary">,
  themeMode: ThemeMode,
): {
  iconName: SolarIconName;
  iconColor: string;
  backgroundColor: string;
  borderColor: string;
  hoverBackgroundColor: string;
} {
  const isDark = themeMode === "dark";
  const hoverBg = hexToRgba(palette.textPrimary, isDark ? 0.1 : 0.08);
  if (active) {
    return {
      iconName: "briefing-filled",
      iconColor: palette.textPrimary,
      backgroundColor: "transparent",
      borderColor: "transparent",
      hoverBackgroundColor: hoverBg,
    };
  }
  return {
    iconName: "briefing",
    iconColor: palette.textSecondary,
    backgroundColor: "transparent",
    borderColor: "transparent",
    hoverBackgroundColor: hoverBg,
  };
}

export type SidebarSemanticTone = "danger" | "warn" | "success" | "accent";

export interface SidebarSemanticColors {
  /** High-contrast foreground for text, badges, and semantic icons. */
  fg: string;
  /** Translucent capsule fill for status pills / alert banners. */
  pillBg: string;
  /** Subtle luminous hairline border on dark surfaces (or semantic border for alert banners). */
  pillBorder: string;
  /** Solid indicator dot / accent bar fill. */
  dot: string;
}

/**
 * Luminous WCAG-AA semantic tokens calibrated for dark structural sidebars
 * across all 8 ANNA natural themes (Forest `#3B564D`, Ocean `#324354`, Canyon `#594238`,
 * Stone `#383C42`, Glacier `#315159`, Autumn `#57363D`, Twilight `#443A59`, Dune `#544B34`,
 * and every dark mode variant). Even over the brightest dark rail and composited translucent
 * capsule fills, every `fg` meets >= 4.5:1 WCAG AA and every `dot` meets >= 3.0:1.
 */
export const DARK_SIDEBAR_SEMANTIC_COLORS: Readonly<Record<SidebarSemanticTone, SidebarSemanticColors>> = {
  danger: {
    fg: "#FECACA",
    pillBg: "rgba(239, 68, 68, 0.22)",
    pillBorder: "rgba(252, 165, 165, 0.38)",
    dot: "#FCA5A5",
  },
  warn: {
    fg: "#FDE68A",
    pillBg: "rgba(245, 158, 11, 0.20)",
    pillBorder: "rgba(251, 191, 36, 0.45)",
    dot: "#FCD34D",
  },
  success: {
    fg: "#A7F3D0",
    pillBg: "rgba(16, 185, 129, 0.20)",
    pillBorder: "rgba(110, 231, 183, 0.36)",
    dot: "#6EE7B7",
  },
  accent: {
    fg: "#E0F2FE",
    pillBg: "rgba(14, 165, 233, 0.22)",
    pillBorder: "rgba(125, 211, 252, 0.38)",
    dot: "#7DD3FC",
  },
};

/**
 * Resolves surface-aware semantic colors inside `LeftSidebar`:
 * - On dark sidebars (`palette.sidebarIsDark === true`) unless the row sits on a light-mode
 *   selected cutout (`onLightCutout === true`), returns luminous `DARK_SIDEBAR_SEMANTIC_COLORS`.
 * - On light sidebars (`sidebarIsDark === false`) or a light-mode selected cutout, preserves the
 *   active palette's crisp light-canvas semantic tokens (`redText` / `amberText` / `greenText` / `accentText`).
 */
export function resolveSidebarSemanticColors(
  palette: NordPalette,
  tone: SidebarSemanticTone,
  opts?: { onLightCutout?: boolean },
): SidebarSemanticColors {
  const onDarkSurface = palette.sidebarIsDark && !opts?.onLightCutout;
  if (onDarkSurface) {
    return DARK_SIDEBAR_SEMANTIC_COLORS[tone];
  }
  switch (tone) {
    case "danger":
      return {
        fg: palette.redText,
        pillBg: palette.redTint,
        pillBorder: "transparent",
        dot: palette.red,
      };
    case "warn":
      return {
        fg: palette.amberText,
        pillBg: palette.amberTint,
        pillBorder: palette.amber,
        dot: palette.amber,
      };
    case "success":
      return {
        fg: palette.greenText,
        pillBg: palette.greenTint,
        pillBorder: "transparent",
        dot: palette.green,
      };
    case "accent":
      return {
        fg: palette.accentText,
        pillBg: palette.accentTint,
        pillBorder: "transparent",
        dot: palette.accentBar,
      };
  }
}

export type SubAgentCardStatusKind =
  | "running"
  | "review"
  | "error"
  | "waiting"
  | "queued"
  | "done";

/** Classifies a SubAgent into a distinct visual status state for LeftSidebar cards. */
export function resolveSubAgentCardStatus(
  agent: Pick<SubAgent, "status" | "merged" | "verifyPassed" | "isolationMode"> &
    Partial<Pick<SubAgent, "checklist" | "archived" | "lastErrorCategory" | "lastError">>,
  isRunning: boolean,
  options?: { hasForkHandoff?: boolean },
): SubAgentCardStatusKind {
  if (isRunning) return "running";
  const forkSettled = isForkHandoffSettled({
    ...agent,
    hasForkHandoff: options?.hasForkHandoff,
  });
  const hasUnclearedError = Boolean((agent.lastError?.category ?? agent.lastErrorCategory ?? "").trim());
  if (
    !forkSettled &&
    (agent.status === "failed" ||
      hasUnclearedError ||
      (agent.verifyPassed === false && agent.isolationMode !== "direct"))
  ) {
    return "error";
  }
  // Same checklist-derived status as the right-side overview counts & Task Checklist rows.
  const displayStatus = resolveWorkerDisplayStatus({
    ...agent,
    hasForkHandoff: options?.hasForkHandoff,
  });
  if (displayStatus === "review") return "review";
  if (displayStatus === "waiting") return "waiting";
  if (agent.merged || agent.status === "ok") return "done";
  return "queued";
}

/** Formats concise single-line `ModelName THINKING` metadata (no context) for LeftSidebar sub-agent cards. */
export function formatSubAgentModelMeta(
  agent: Pick<SubAgent, "modelId" | "thinking" | "cli">,
  modelLabel?: string | null,
): string {
  return formatModelSelectionSummary({
    modelLabel,
    modelId: agent.modelId,
    fallbackName: agent.cli,
    thinking: agent.thinking,
    includeContext: false,
  });
}

/**
 * Whether a sub-agent should be excluded from the left sidebar's active agent list.
 * Agents (people) and tasks (checklists) are decoupled: the active sidebar only renders
 * live agent states (running / waiting / review / failed / queued). Explicitly archived,
 * discarded, or historical terminal `ok` / `merged` records are excluded so un-wakeable
 * "已完成" zombie cards never linger in the left sidebar.
 */
export function isSubAgentAutoArchived(
  a: Pick<SubAgent, "archived" | "archivedAt" | "merged" | "status" | "discarded">,
): boolean {
  return Boolean(
    a.archived ||
      a.archivedAt != null ||
      a.discarded ||
      a.status === "discarded" ||
      a.status === "ok" ||
      a.merged,
  );
}

/**
 * Returns the exact list of sub-agents rendered under a project in the left sidebar,
 * excluding discarded and auto-archived/historical agents. Companions are pinned on top,
 * followed by active workers and then standby workers; each tier keeps live-priority order.
 */
export function getSidebarVisibleAgents(
  agents: readonly SubAgent[],
  isSubAgentActive: (a: SubAgent) => boolean,
): SubAgent[] {
  const forkHandedOffIds = collectForkHandedOffParentIds(agents);
  const rank = (a: SubAgent): number => {
    if (isSubAgentActive(a)) return 0;
    const hasForkHandoff = forkHandedOffIds.has(a.id);
    const forkSettled = isForkHandoffSettled({ ...a, hasForkHandoff });
    if (
      !forkSettled &&
      (a.status === "failed" ||
        Boolean((a.lastError?.category ?? a.lastErrorCategory ?? "").trim()) ||
        (a.verifyPassed === false && a.isolationMode !== "direct"))
    ) {
      return 1;
    }
    const displayStatus = resolveWorkerDisplayStatus({ ...a, hasForkHandoff });
    if (displayStatus === "review") return 2;
    if (displayStatus === "waiting") return 3;
    return 4;
  };
  const sorted = agents
    .filter((a) => !a.discarded && !isSubAgentAutoArchived(a))
    .sort((a, b) => rank(a) - rank(b));
  return orderSidebarAgentsByTier(
    partitionSidebarAgentTiers(sorted, isSubAgentActive, { forkHandedOffIds }),
  );
}

export const QUOTA_TICKER_INTERVAL_MS = 5000;
export const QUOTA_TICKER_DURATION_MS = 260;
/** Inner clip height of the 36px elevated quota card (excluding its 1px top & bottom borders). */
export const QUOTA_TICKER_HEIGHT = SHELL_METRICS.quotaCardHeight - 2;

/**
 * Pure whole-pixel vertical offsets for the stock-ticker quota carousel.
 * At `p = 0`: outgoing sits centered (`0`), incoming starts directly below (`+height`, clipped).
 * Over `0..1` (`easePanel`): outgoing glides upward (`0 -> -height`) while incoming rises (`+height -> 0`).
 */
export function computeQuotaTickerOffsets(
  p: number,
  height: number = QUOTA_TICKER_HEIGHT,
): { outgoingY: number; incomingY: number } {
  if (p <= 0) return { outgoingY: 0, incomingY: height };
  if (p >= 1) return { outgoingY: -height, incomingY: 0 };
  const eased = easePanel(p);
  const moved = Math.round(height * eased);
  return {
    outgoingY: -moved,
    incomingY: height - moved,
  };
}

/**
 * Determines whether a local CLI should be shown inside the "Local CLI Quota & Usage" popover:
 * - Strictly filters out disabled, signed-out, or user-hidden CLIs (and CLIs whose every bucket is hidden).
 * - Shows only CLIs that are signed in or have valid available usage telemetry.
 */
export function shouldDisplayCliInQuotaPopover(params: {
  id: CliDriverId;
  acct: CliAccountView;
  usage: LocalProviderUsage | undefined;
  enabled: boolean;
  quotaDisplay?: QuotaDisplayConfigDTO | null;
}): boolean {
  if (!params.enabled) return false;
  if (params.acct?.state === "signedOut") return false;
  if (isQuotaProviderHidden(params.quotaDisplay, params.id)) return false;
  if (params.usage && params.usage.available !== false) {
    const filtered = filterQuotaUsage(params.id, params.usage, params.quotaDisplay);
    if (filtered.allEntriesHidden) return false;
  }
  const hasUsage = Boolean(params.usage && params.usage.available !== false);
  const isSignedIn = params.acct?.state === "signedIn";
  return isSignedIn || hasUsage;
}

/**
 * Computes a project's live running count strictly from its visible, active running sub-agents
 * (excluding archived, `archivedAt`-stamped, discarded, merged, and completed `"ok"` sub-agents).
 * Project-level `project:<id>` conversation streaming is intentionally excluded so a project card
 * with zero active sub-agents ("暂无活跃任务") never renders a ghost spinner.
 */
export function computeProjectRunningCount(
  proj: Pick<Project, "id" | "agents">,
  _isProjectStreaming: boolean,
  isSubAgentActive: (agent: SubAgent) => boolean,
): number {
  let count = 0;
  for (const a of proj.agents) {
    if (!a.discarded && !isSubAgentAutoArchived(a) && !a.merged && a.status !== "ok" && isSubAgentActive(a)) {
      count += 1;
    }
  }
  return count;
}

/**
 * Computes the total number of running sub-agents (Workers) across all active projects,
 * strictly excluding ANNA global orchestrator itself and excluding archived / discarded /
 * merged / completed sub-agents.
 */
export function computeRunningWorkersCount(
  projects: readonly Pick<Project, "id" | "agents">[],
  isSubAgentActive: (agent: SubAgent) => boolean,
): number {
  let count = 0;
  for (const proj of projects) {
    count += computeProjectRunningCount(proj, false, isSubAgentActive);
  }
  return count;
}

export interface AnnaCardRunningVisualState {
  /** Whether ANNA itself is running/thinking/streaming -> plays 4-letter 1s wave spin on the Λ N И Λ wordmark. */
  annaWordmarkSpinning: boolean;
  /** Number of running Workers/SubAgents across active projects (strictly excluding ANNA itself). */
  runningWorkersCount: number;
  /** Whether the right-side single-letter spinner + worker count badge should be shown. */
  showWorkersPulse: boolean;
}

/**
 * Strictly separates ANNA self-running state from Worker/SubAgent running count for the top ANNA card:
 * - Left `Λ N И Λ` wordmark spins iff ANNA itself is running/thinking/streaming.
 * - Right single-letter spinner + count renders iff at least 1 Worker/SubAgent is running, and never counts ANNA.
 */
export function resolveAnnaCardRunningState(
  isAnnaSelfRunning: boolean,
  runningWorkersCount: number,
): AnnaCardRunningVisualState {
  const safeWorkers = Math.max(0, Math.floor(runningWorkersCount));
  return {
    annaWordmarkSpinning: Boolean(isAnnaSelfRunning),
    runningWorkersCount: safeWorkers,
    showWorkersPulse: safeWorkers > 0,
  };
}

/**
 * Whether a project currently has any attention-requiring active work in LeftSidebar:
 * - At least one pending decision card (`pendingCount > 0`), OR
 * - At least one visible agent in a non-standby working state (`running` / `review` / `error` / `queued`).
 * Projects with zero visible agents OR where every visible agent is idle/standby (`waiting` / `done`)
 * return `false` so they collapse by default and keep the sidebar compact.
 */
export function isProjectAttentionActive(params: {
  visibleAgents: readonly SubAgent[];
  allAgents: readonly SubAgent[];
  isSubAgentActive: (agent: SubAgent) => boolean;
  pendingCount: number;
}): boolean {
  if (params.pendingCount > 0) return true;
  if (params.visibleAgents.length === 0) return false;
  const forkHandedOffIds = collectForkHandedOffParentIds(params.allAgents);
  return params.visibleAgents.some((agent) => {
    const kind = resolveSubAgentCardStatus(agent, params.isSubAgentActive(agent), {
      hasForkHandoff: forkHandedOffIds.has(agent.id),
    });
    return kind === "running" || kind === "review" || kind === "error" || kind === "queued";
  });
}

/**
 * Orders LeftSidebar projects via the unified `sortProjectsForDisplay` truth source:
 * running projects pinned at the top (ascending earliest running start time), followed by
 * non-running projects preserving existing order (manual drag `sortOrder` or pinned/active/idle).
 */
export function sortSidebarProjects(
  list: readonly Project[],
  opts: SidebarProjectSortOpts,
): Project[] {
  return sortProjectsInSection(list, opts);
}

export const GLOBAL_SESSION_ORDER_KEY = "global" as const;

export function makeAgentSessionOrderKey(projectId: string, agentId: string): string {
  return `agent:${projectId}:${agentId}`;
}

/**
 * Computes the linear top-to-bottom session order map matching LeftSidebar's rendered order:
 * - `"global"` (ANNA) is always `0`.
 * - Each active project in `sortSidebarProjects(...)` order contributes its visible agents in
 *   `getSidebarVisibleAgents(...)` order (`1, 2, 3, ...`), followed by any non-visible/archived
 *   agents in that project so even deep-linked historical agents get a deterministic order.
 */
export function buildSidebarSessionOrderMap(params: {
  projects: readonly Project[];
  isSubAgentActive: (agent: SubAgent) => boolean;
  pendingCount: (projectId: string) => number;
  runningStartedAtByAgentId?: ReadonlyMap<string, number>;
}): Map<string, number> {
  const order = new Map<string, number>();
  order.set(GLOBAL_SESSION_ORDER_KEY, 0);

  const visibleByProject = new Map<string, SubAgent[]>();
  const getVisible = (p: Project): SubAgent[] => {
    let list = visibleByProject.get(p.id);
    if (!list) {
      list = getSidebarVisibleAgents(p.agents, params.isSubAgentActive);
      visibleByProject.set(p.id, list);
    }
    return list;
  };

  const sortedProjects = sortSidebarProjects(
    params.projects,
    buildDesktopProjectSortOpts({
      isSubAgentActive: params.isSubAgentActive,
      pendingCount: params.pendingCount,
      runningStartedAtByAgentId: params.runningStartedAtByAgentId,
    }),
  );

  let idx = 1;
  for (const proj of sortedProjects) {
    const visible = getVisible(proj);
    const seen = new Set<string>();
    for (const ag of visible) {
      order.set(makeAgentSessionOrderKey(proj.id, ag.id), idx++);
      seen.add(ag.id);
    }
    for (const ag of proj.agents) {
      if (!seen.has(ag.id)) {
        order.set(makeAgentSessionOrderKey(proj.id, ag.id), idx++);
      }
    }
  }
  return order;
}

/**
 * Resolves the horizontal session slide direction from LeftSidebar's top-to-bottom linear order:
 * - Moving downward (`nextOrder > prevOrder`, e.g. ANNA -> Agent 1 or Agent 1 -> Agent 2): `+1`
 *   (new session enters from right, previous exits to left).
 * - Moving upward (`nextOrder < prevOrder`, e.g. Agent 2 -> Agent 1 or Agent 1 -> ANNA): `-1`
 *   (new session enters from left, previous exits to right).
 */
export function resolveSidebarSessionSlideDirection(
  orderMap: ReadonlyMap<string, number>,
  prevKey: string,
  nextKey: string,
): 1 | -1 {
  const prevIdx = orderMap.get(prevKey);
  const nextIdx = orderMap.get(nextKey);
  if (prevIdx !== undefined && nextIdx !== undefined && prevIdx !== nextIdx) {
    return nextIdx > prevIdx ? 1 : -1;
  }
  if (prevKey === GLOBAL_SESSION_ORDER_KEY && nextKey !== GLOBAL_SESSION_ORDER_KEY) return 1;
  if (nextKey === GLOBAL_SESSION_ORDER_KEY && prevKey !== GLOBAL_SESSION_ORDER_KEY) return -1;
  return nextKey >= prevKey ? 1 : -1;
}

const CUTOUT_ARC_SIZE = 14;
/** 1px inward overlap between concave SVG arcs and the cutout backdrop body to eliminate 125%/150% DPI subpixel seams. */
const CUTOUT_ARC_OVERLAP = 1;
/** Width (px) of the subtle theme-tinted light-mode micro-shadow cast rightward from LeftSidebar's right edge. */
const SIDEBAR_RIGHT_EDGE_SHADOW_W = 6;
/** Vertical overhang (px) extending the cutout shadow mask past each arc tip so the edge shadow feathers smoothly without a hard step. */
const SIDEBAR_SHADOW_MASK_OVERHANG = 8;
/** Height (px) of each vertical feathered gradient end-cap on the cutout shadow mask (8px beyond arc tip + 4px into tangent). */
const SIDEBAR_SHADOW_MASK_FEATHER_H = 12;
const CUTOUT_GLIDE_MS = 220;
const CUTOUT_GLIDE_EASING = Easing.bezier(0.22, 1, 0.36, 1);
/** Primary vertical content axis X in LeftSidebar: aligns `项目` heading & project row icons strictly to `ANNA` Logo / `TALK TO ME.` text left edge (12 + 16 = 28px). */
export const SIDEBAR_CONTENT_AXIS_X = LAYOUT_SPACE.sidebarInset + LAYOUT_SPACE.heroCardPadLeft;
/** X offset of the 1px vertical tree guide line inside each project group (centered under the 14px project icon). */
export const SIDEBAR_TREE_LINE_X = 7;
/** Horizontal indentation of Agent rows & their shared sliding cutout relative to the project content axis. */
export const SIDEBAR_AGENT_INDENT = 18;

export interface SlidingCutoutGeometry {
  visible: boolean;
  top: number;
  height: number;
  opacity: number;
  showTopArc: boolean;
  showBottomArc: boolean;
}

/**
 * Pure geometry solver for LeftSidebar's single shared sliding concave cutout.
 * - For `anna`: occupies exact ANNA card rect with both concave arcs when rounded.
 * - For `agent`: clamps & fades smoothly at the project `<Scroll>` viewport bounds so
 *   scrolling an active Agent out of view never bleeds over the ANNA card or bottom quota bar.
 */
export function computeSlidingCutoutGeometry(input: {
  kind: "anna" | "agent";
  rawTop: number;
  rawHeight: number;
  scrollTop: number;
  scrollBottom: number;
  arcSize?: number;
  /** @deprecated Outer right-edge concave arcs are always preserved even when cornerRadius=0. */
  hasRadius?: boolean;
}): SlidingCutoutGeometry {
  const arc = input.arcSize ?? CUTOUT_ARC_SIZE;
  if (input.rawHeight <= 0) {
    return {
      visible: false,
      top: input.rawTop,
      height: 0,
      opacity: 0,
      showTopArc: false,
      showBottomArc: false,
    };
  }
  if (input.kind === "anna" || input.scrollBottom <= input.scrollTop) {
    return {
      visible: true,
      top: input.rawTop,
      height: input.rawHeight,
      opacity: 1,
      showTopArc: true,
      showBottomArc: true,
    };
  }
  const clampedTop = Math.max(input.rawTop, input.scrollTop);
  const clampedBottom = Math.min(input.rawTop + input.rawHeight, input.scrollBottom);
  const visibleHeight = Math.max(0, clampedBottom - clampedTop);
  if (visibleHeight <= 1) {
    return {
      visible: false,
      top: input.rawTop < input.scrollTop ? input.scrollTop : input.scrollBottom,
      height: 0,
      opacity: 0,
      showTopArc: false,
      showBottomArc: false,
    };
  }
  const visibleRatio = visibleHeight / input.rawHeight;
  return {
    visible: true,
    top: clampedTop,
    height: visibleHeight,
    opacity: Math.min(1, visibleRatio * 1.4),
    showTopArc: input.rawTop >= input.scrollTop + arc - 2,
    showBottomArc: input.rawTop + input.rawHeight <= input.scrollBottom - arc + 2,
  };
}

/** Builds a crisp 14x15 concave SVG corner arc (14px curve + 1px inward overlap + 0.5px straight-seam bleed) for zero high-DPI seams. */
export function buildCutoutArcUri(fillHex: string, corner: "top" | "bottom"): string {
  const color = encodeURIComponent(fillHex);
  const d =
    corner === "top"
      ? "M14 0 A14 14 0 0 1 0 14 L0 15.5 L14.5 15.5 L14.5 0 Z"
      : "M0 -0.5 L0 1 A14 14 0 0 1 14 15 L14.5 15 L14.5 -0.5 Z";
  return `data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 14 15"><path d="${d}" fill="${color}"/></svg>`;
}

export function LeftSidebar(props: LeftSidebarProps) {
  const { store } = props;

  // Inline Rename Sub-Agent state
  const renamingSubAgentId = signal<string | null>(null);
  const renameSubAgentDraft = signal("");
  const renameSubAgentSaving = signal(false);
  const renameSubAgentError = signal<{ id: string; message: string } | null>(null);
  const confirmDiscardAgent = signal<{ projectId: string; agentId: string; code: string } | null>(null);

  const startRenameSubAgent = (agent: SubAgent) => {
    closeContextMenu();
    renameSubAgentError.set(null);
    renamingSubAgentId.set(agent.id);
    renameSubAgentDraft.set(agent.code);
  };

  const cancelRenameSubAgent = () => {
    renamingSubAgentId.set(null);
    renameSubAgentDraft.set("");
    renameSubAgentSaving.set(false);
    renameSubAgentError.set(null);
  };

  const commitRenameSubAgent = async (agentId: string) => {
    if (renameSubAgentSaving()) return;
    const nextCode = renameSubAgentDraft().trim();
    if (!nextCode) {
      cancelRenameSubAgent();
      return;
    }
    const curAgent = store.activeProject().agents.find((a) => a.id === agentId);
    if (curAgent && curAgent.code === nextCode) {
      cancelRenameSubAgent();
      return;
    }
    renameSubAgentSaving.set(true);
    renameSubAgentError.set(null);
    const res = await store.renameSubAgent(agentId, { code: nextCode });
    renameSubAgentSaving.set(false);
    if (res.ok) {
      renamingSubAgentId.set(null);
      renameSubAgentDraft.set("");
      renameSubAgentError.set(null);
    } else {
      renameSubAgentError.set({
        id: agentId,
        message: t(store.locale(), "sidebar.subAgentRenameFailed"),
      });
    }
  };

  effect(() => {
    if (!renamingSubAgentId() && !confirmDiscardAgent()) return;
    return keymap.bind(
      "escape",
      () => {
        if (renamingSubAgentId()) cancelRenameSubAgent();
        if (confirmDiscardAgent()) confirmDiscardAgent.set(null);
      },
      { when: "always", overFocused: true },
    );
  });

  // V2 collapsible project cards (briefing, task checklists & historical archive live in BriefingBoard)
  // Explicit user overrides per projectId; attention-active projects default to OPEN while all-standby
  // or empty projects default to COLLAPSED.
  const projectOpenOverride = signal<Record<string, boolean>>({});
  let prevProjectAttentionActive = new Map<string, boolean>();
  let prevSelectedAgentKey = "";

  const brandSpinnerColor = () =>
    props.palette().sidebarIsDark ? "#F5F8F7" : resolveAnnaSpinnerBrandColor(props.themeMode());
  const activeRowSpinnerColor = () => props.palette().textPrimary;
  const annaCardHovered = signal(false);
  const briefingHovered = signal(false);
  const plusHovered = signal(false);
  const cutoutArcTopSrc = computed(() => buildCutoutArcUri(props.palette().bgBase, "top"));
  const cutoutArcBottomSrc = computed(() => buildCutoutArcUri(props.palette().bgBase, "bottom"));
  const cutoutLeftRadius = () => props.palette().cornerRadius;

  // =========================================================================
  // Single Shared Sliding Cutout Controller (native GPUI `createMotion` + `animateLayout`)
  // - Zero JS rAF loops, zero per-row static cutouts, strictly 1 commit on hot switches.
  // - Vertical-only onLayout tracking (ignores width-only horizontal drag resizes).
  // =========================================================================
  // Keep the drag strip outside the clickable row and align the cutout before the first layout.
  const dragHeight = platform.os === "macos" ? SHELL_METRICS.macTrafficLightSafeHeight : 0;
  const cardPaddingTop = dragHeight ? 0 : LAYOUT_SPACE.sidebarInset;
  const initialCardTop = dragHeight + cardPaddingTop;
  const cutoutMotion = createMotion({
    initial: { translateY: initialCardTop - CUTOUT_ARC_SIZE, opacity: 1 },
  });
  const cutoutLeft = signal<number>(LAYOUT_SPACE.sidebarInset);
  const cutoutHeight = signal<number>(SHELL_METRICS.annaCardMinHeight);
  const cutoutTargetTop = signal<number>(initialCardTop);
  const cutoutVisible = signal<boolean>(true);
  const cutoutShowTopArc = signal<boolean>(true);
  const cutoutShowBottomArc = signal<boolean>(true);

  let annaOuterY: number = dragHeight;
  let annaCardY: number = cardPaddingTop;
  let annaCardH: number = SHELL_METRICS.annaCardMinHeight;
  let briefingPanelY: number = 0;
  let scrollViewportOffsetY: number = 0;
  let scrollViewportH: number = 0;
  let scrollOffsetY: number = 0;
  let projectsListY: number = SPACE[3];
  const projGroupY = new Map<string, number>();
  const projHeaderH = new Map<string, number>();
  const projStandbyY = new Map<string, number>();
  const agentBranchRects = new Map<
    string,
    { projectId: string; y: number; height: number; inStandby: boolean }
  >();
  let lastCutoutKey: string | null = null;
  let lastCutoutTop: number = initialCardTop;
  let lastCutoutOpacity: number = 1;
  let cutoutLayoutReady = false;

  const projectActiveAgents = (p: Project): SubAgent[] =>
    getSidebarVisibleAgents(p.agents, (a) => store.isSubAgentActive(a));

  const isProjectBusyOrActive = (p: Project): boolean =>
    isProjectAttentionActive({
      visibleAgents: projectActiveAgents(p),
      allAgents: p.agents,
      isSubAgentActive: (a) => store.isSubAgentActive(a),
      pendingCount: store.projectPendingCount(p.id),
    });

  const isViewingProjectAgent = (p: Project): boolean => {
    if (store.talkLevel() !== "agent" || store.activeProjectId() !== p.id) return false;
    const activeId = store.activeAgent().id;
    return Boolean(activeId && projectActiveAgents(p).some((a) => a.id === activeId));
  };

  const isProjectExpanded = (p: Project): boolean =>
    resolveProjectExpandedState({
      override: projectOpenOverride()[p.id],
      isAttentionActive: isProjectBusyOrActive(p),
      isViewingProjectAgent: isViewingProjectAgent(p),
    });

  const toggleProjectExpanded = (p: Project) => {
    const cur = isProjectExpanded(p);
    projectOpenOverride.update((prev) => ({ ...prev, [p.id]: !cur }));
  };

  // Auto-expand collapsed projects whenever an agent enters a non-standby working state
  // (running / review / error / queued) or a pending decision arrives.
  effect(() => {
    const nextActiveById = new Map<string, boolean>();
    for (const p of store.activeProjects()) {
      nextActiveById.set(p.id, isProjectBusyOrActive(p));
    }
    const prevMap = prevProjectAttentionActive;
    prevProjectAttentionActive = nextActiveById;
    untracked(() => {
      const curOverrides = projectOpenOverride();
      const nextOverrides = reconcileProjectOpenOverrides({
        overrides: curOverrides,
        prevActiveById: prevMap,
        nextActiveById,
      });
      if (nextOverrides !== curOverrides) {
        projectOpenOverride.set(nextOverrides);
      }
    });
  });

  // When the user navigates to a specific agent inside a manually-collapsed project (e.g. from BriefingBoard),
  // reveal that project once while still allowing subsequent manual collapse.
  effect(() => {
    const isAgentLevel = store.talkLevel() === "agent";
    const pid = isAgentLevel ? store.activeProjectId() : "";
    const aid = isAgentLevel ? store.activeAgent().id : "";
    const nextKey = pid && aid ? `${pid}:${aid}` : "";
    if (nextKey === prevSelectedAgentKey) return;
    prevSelectedAgentKey = nextKey;
    if (!pid || !aid) return;
    untracked(() => {
      const curOverrides = projectOpenOverride();
      if (curOverrides[pid] === false) {
        const copy = { ...curOverrides };
        delete copy[pid];
        projectOpenOverride.set(copy);
      }
    });
  });

  // Companion / active-worker / standby-worker tiers per project; standby tier folds behind a toggle.
  const standbyTierOpenOverride = signal<Record<string, boolean>>({});
  const projectAgentTiers = (p: Project) =>
    partitionSidebarAgentTiers(projectActiveAgents(p), (a) => store.isSubAgentActive(a), {
      forkHandedOffIds: collectForkHandedOffParentIds(p.agents),
    });
  const isProjectStandbyFolded = (p: Project): boolean =>
    isStandbyTierFolded(projectAgentTiers(p), {
      override: standbyTierOpenOverride()[p.id],
      selectedAgentId:
        store.talkLevel() === "agent" && store.activeProjectId() === p.id
          ? store.activeAgent().id
          : null,
    });
  const toggleProjectStandbyTier = (p: Project) => {
    const folded = isProjectStandbyFolded(p);
    standbyTierOpenOverride.update((prev) => ({ ...prev, [p.id]: folded }));
  };

  const runningStartedAtByAgentId = computed(() =>
    buildRunningStartedAtByAgentId({
      runningTurns: store.auditStats().runningTurns,
      taskCards: store.taskCards(),
    }),
  );

  // P1 #6: O(1) derived lookup Maps for task cards (eliminates O(N*M) .find() scans across sidebar rows)
  const EMPTY_TASK_CARDS: readonly TaskCardRecord[] = [];
  const activeTaskCardByAgentId = computed<ReadonlyMap<string, TaskCardRecord>>(() => {
    const map = new Map<string, TaskCardRecord>();
    for (const c of store.taskCards()) {
      if (
        c.subAgentId &&
        !map.has(c.subAgentId) &&
        (c.status === "running" ||
          c.status === "blocked" ||
          c.status === "waiting" ||
          c.status === "review" ||
          c.status === "failed")
      ) {
        map.set(c.subAgentId, c);
      }
    }
    return map;
  });

  const taskCardsByProjectId = computed<ReadonlyMap<string, readonly TaskCardRecord[]>>(() => {
    const map = new Map<string, TaskCardRecord[]>();
    for (const c of store.taskCards()) {
      if (!c.projectId) continue;
      let list = map.get(c.projectId);
      if (!list) {
        list = [];
        map.set(c.projectId, list);
      }
      list.push(c);
    }
    return map;
  });

  const projectSortOpts = () =>
    buildDesktopProjectSortOpts({
      isSubAgentActive: (a) => store.isSubAgentActive(a),
      pendingCount: (pid) => store.projectPendingCount(pid),
      runningStartedAtByAgentId: runningStartedAtByAgentId(),
    });

  // Custom group management state (create / inline rename / delete confirmation)
  const annaAddBtnRef = signal<ViewRef | null>(null);
  const addMenuOpen = signal(false);
  const creatingGroup = signal(false);
  const newGroupDraft = signal("");
  const renamingGroupId = signal<string | null>(null);
  const renameGroupDraft = signal("");
  const pendingDeleteGroup = signal<{ group: BotGroup; projectCount: number } | null>(null);
  const ungroupedCollapsed = signal(false);

  const isAnyGroupProjectExpanded = (projectsInGroup: readonly Project[]): boolean =>
    projectsInGroup.some(
      (p) => projectActiveAgents(p).length > 0 && isProjectExpanded(p),
    );

  const toggleGroupProjectsExpanded = (
    group: BotGroup,
    projectsInGroup: readonly Project[],
  ) => {
    closeContextMenu();
    const shouldCollapse = !group.collapsed && isAnyGroupProjectExpanded(projectsInGroup);
    if (group.collapsed && !shouldCollapse) {
      store.toggleBotGroup(group.id);
    }
    projectOpenOverride.update((prev) => {
      const next = { ...prev };
      for (const p of projectsInGroup) {
        next[p.id] = !shouldCollapse;
      }
      return next;
    });
  };

  const requestDeleteGroup = (group: BotGroup, projectCount: number) => {
    closeContextMenu();
    addMenuOpen.set(false);
    pendingDeleteGroup.set({ group, projectCount });
  };

  const confirmPendingDeleteGroup = () => {
    const pending = pendingDeleteGroup();
    if (!pending) return;
    pendingDeleteGroup.set(null);
    animateNextLayout(LAYOUT_FAST_TRANSITION);
    store.deleteBotGroup(pending.group.id);
  };

  // Agent ID copy feedback state (restrained inline badge, zero toast)
  const copiedAgentId = signal<string | null>(null);
  let copyAgentIdTimer: ReturnType<typeof setTimeout> | null = null;
  const clearCopyAgentIdTimer = () => {
    if (copyAgentIdTimer !== null) {
      clearTimeout(copyAgentIdTimer);
      copyAgentIdTimer = null;
    }
  };
  cleanup(clearCopyAgentIdTimer);

  const copyAgentId = (agentId: string) => {
    try {
      void Clipboard.writeText(agentId);
    } catch {
      // Headless environments may not expose OS clipboard
    }
    copiedAgentId.set(agentId);
    clearCopyAgentIdTimer();
    copyAgentIdTimer = setTimeout(() => {
      if (copiedAgentId() === agentId) {
        copiedAgentId.set(null);
      }
      copyAgentIdTimer = null;
    }, 1800);
  };

  const startCreateGroup = () => {
    closeContextMenu();
    renamingGroupId.set(null);
    newGroupDraft.set("");
    creatingGroup.set(true);
  };

  const cancelCreateGroup = () => {
    creatingGroup.set(false);
    newGroupDraft.set("");
  };

  const commitCreateGroup = () => {
    const name = newGroupDraft().trim();
    if (!name) {
      cancelCreateGroup();
      return;
    }
    animateNextLayout(LAYOUT_FAST_TRANSITION);
    store.createBotGroup(name);
    creatingGroup.set(false);
    newGroupDraft.set("");
  };

  const startRenameGroup = (group: BotGroup) => {
    closeContextMenu();
    creatingGroup.set(false);
    renamingGroupId.set(group.id);
    renameGroupDraft.set(group.name);
  };

  const cancelRenameGroup = () => {
    renamingGroupId.set(null);
    renameGroupDraft.set("");
  };

  const commitRenameGroup = (groupId: string) => {
    const name = renameGroupDraft().trim();
    if (name) {
      store.renameBotGroup(groupId, name);
    }
    renamingGroupId.set(null);
    renameGroupDraft.set("");
  };

  const popupGroupMenu = (group: BotGroup, at?: { x: number; y: number }) => {
    const loc = store.locale();
    openContextMenu(
      [
        {
          testID: `sidebar-group-menu-rename-${group.id}`,
          label: t(loc, "sidebar.groupRename"),
          icon: "file-text",
          onSelect: () => startRenameGroup(group),
        },
        {
          testID: `sidebar-group-menu-toggle-${group.id}`,
          label: group.collapsed
            ? t(loc, "sidebar.groupExpand")
            : t(loc, "sidebar.groupCollapse"),
          icon: group.collapsed ? "chevron-down" : "chevron-up",
          onSelect: () => {
            store.toggleBotGroup(group.id);
          },
        },
        { type: "separator", id: `grp-sep-${group.id}` },
        {
          testID: `sidebar-group-menu-delete-${group.id}`,
          label: t(loc, "sidebar.groupDelete"),
          icon: "trash",
          destructive: true,
          onSelect: () => {
            const count =
              groupedPartition().groups.find((e) => e.group.id === group.id)?.projects.length ?? 0;
            requestDeleteGroup(group, count);
          },
        },
      ],
      at,
    );
  };

  effect(() => {
    if (!creatingGroup() && !renamingGroupId()) return;
    return keymap.bind(
      "escape",
      () => {
        if (creatingGroup()) cancelCreateGroup();
        if (renamingGroupId()) cancelRenameGroup();
      },
      { when: "always", overFocused: true },
    );
  });

  // Partitioned projects by user-created custom groups (DB data untouched) + flat list for ungrouped sidebar experiment
  const groupedPartition = computed(() =>
    partitionProjectsByGroups(store.activeProjects(), store.botGroups(), projectSortOpts()),
  );
  const flatSidebarProjects = computed<Project[]>(() =>
    sortProjectsInSection(store.activeProjects(), projectSortOpts()),
  );

  const sectionProjectIds = computed<Record<string, string[]>>(() => ({
    [UNGROUPED_SECTION_ID]: flatSidebarProjects().map((p) => p.id),
  }));

  // Precision Project Drag-and-Drop state (whole project + all its sub-agents move together)
  interface SidebarDragSession {
    projectId: string;
    sourceGroupId: string;
    wasExpanded: boolean;
    grabOffsetX: number;
    grabOffsetY: number;
    ghostWidth: number;
    ghostHeight: number;
    ghostX: number;
    ghostY: number;
    targetGroupId: string;
    targetIndex: number;
    cardRects: Record<string, MeasuredCardRect>;
    groupZones: Record<string, MeasuredGroupZone>;
  }

  const dragSession = signal<SidebarDragSession | null>(null);
  const cancelGlideActive = signal(false);
  const projectCardRefs = new Map<string, ViewRef>();
  const groupZoneRefs = new Map<string, ViewRef>();
  let dragMeasureGen = 0;
  let dragFollowupTimer: ReturnType<typeof setTimeout> | null = null;
  let cancelGlideTimer: ReturnType<typeof setTimeout> | null = null;

  const clearDragFollowupTimer = () => {
    if (dragFollowupTimer !== null) {
      clearTimeout(dragFollowupTimer);
      dragFollowupTimer = null;
    }
  };
  const clearCancelGlideTimer = () => {
    if (cancelGlideTimer !== null) {
      clearTimeout(cancelGlideTimer);
      cancelGlideTimer = null;
    }
  };
  cleanup(() => {
    clearDragFollowupTimer();
    clearCancelGlideTimer();
  });

  const visibleGroupOrder = computed<string[]>(() => {
    const part = groupedPartition();
    const ids = part.groups.map((g) => g.group.id);
    if (part.groups.length === 0 || part.ungrouped.length > 0 || dragSession() !== null) {
      ids.push(UNGROUPED_SECTION_ID);
    }
    return ids;
  });

  const dragDisplacementPlan = computed(() => {
    const session = dragSession();
    if (!session) {
      return { displacements: {} as Record<string, number>, crossGroupTargetPadding: {} as Record<string, number> };
    }
    return computeCardDisplacements({
      draggingProjectId: session.projectId,
      sourceGroupId: session.sourceGroupId,
      targetGroupId: session.targetGroupId,
      targetIndex: session.targetIndex,
      slotPitch: session.ghostHeight + SIDEBAR_CARD_GAP,
      sectionProjectIds: sectionProjectIds(),
    });
  });

  const measureDragSnapshot = async (
    gen: number,
    draggingProjectId: string,
    x0: number,
    y0: number,
    currentMoveX: number,
    currentMoveY: number,
    preserveGrabOffset: boolean,
  ) => {
    const part = untracked(groupedPartition);
    const groupCollapsedMap = new Map<string, boolean>();
    for (const entry of part.groups) {
      groupCollapsedMap.set(entry.group.id, entry.group.collapsed);
    }
    groupCollapsedMap.set(UNGROUPED_SECTION_ID, false);

    const projectGroupMap = new Map<string, string>();
    for (const entry of part.groups) {
      for (const p of entry.projects) projectGroupMap.set(p.id, entry.group.id);
    }
    for (const p of part.ungrouped) projectGroupMap.set(p.id, UNGROUPED_SECTION_ID);

    const cardEntries = Array.from(projectCardRefs.entries());
    const zoneEntries = Array.from(groupZoneRefs.entries());

    const [cardResults, zoneResults] = await Promise.all([
      Promise.all(
        cardEntries.map(async ([id, ref]) => {
          try {
            const m = await ref.measure();
            return [id, m] as const;
          } catch {
            return [id, null] as const;
          }
        }),
      ),
      Promise.all(
        zoneEntries.map(async ([id, ref]) => {
          try {
            const m = await ref.measure();
            return [id, m] as const;
          } catch {
            return [id, null] as const;
          }
        }),
      ),
    ]);

    if (gen !== dragMeasureGen) return;
    const cur = untracked(dragSession);
    if (!cur || cur.projectId !== draggingProjectId) return;

    const cardRects: Record<string, MeasuredCardRect> = {};
    for (const [id, m] of cardResults) {
      if (!m) continue;
      cardRects[id] = {
        x: m.pagePosition.x,
        y: m.pagePosition.y,
        width: m.bounds.size.width,
        height: m.bounds.size.height,
        groupId: projectGroupMap.get(id) ?? UNGROUPED_SECTION_ID,
      };
    }

    const groupZones: Record<string, MeasuredGroupZone> = {};
    for (const [id, m] of zoneResults) {
      if (!m) continue;
      groupZones[id] = {
        x: m.pagePosition.x,
        y: m.pagePosition.y,
        width: m.bounds.size.width,
        height: m.bounds.size.height,
        collapsed: Boolean(groupCollapsedMap.get(id)),
      };
    }

    const draggedRect = cardRects[draggingProjectId];
    const ghostWidth =
      draggedRect && draggedRect.width > 40 ? Math.round(draggedRect.width) : cur.ghostWidth;
    const ghostHeight =
      draggedRect && draggedRect.height > 16
        ? Math.min(Math.round(draggedRect.height), 48)
        : cur.ghostHeight;
    const grabOffsetX = preserveGrabOffset
      ? cur.grabOffsetX
      : draggedRect
        ? Math.max(8, Math.min(ghostWidth - 8, x0 - draggedRect.x))
        : cur.grabOffsetX;
    const grabOffsetY = preserveGrabOffset
      ? cur.grabOffsetY
      : draggedRect
        ? Math.max(6, Math.min(ghostHeight - 6, y0 - draggedRect.y))
        : Math.round(ghostHeight / 2);

    const ghostX = Math.round(currentMoveX - grabOffsetX);
    const ghostY = Math.round(currentMoveY - grabOffsetY);
    const drop = computeDragDropTarget({
      draggingProjectId,
      sourceGroupId: cur.sourceGroupId,
      cursorY: ghostY + ghostHeight / 2,
      groupOrder: untracked(visibleGroupOrder),
      groupZones,
      cardRects,
      sectionProjectIds: untracked(sectionProjectIds),
    });

    dragSession.set({
      ...cur,
      grabOffsetX,
      grabOffsetY,
      ghostWidth,
      ghostHeight,
      ghostX,
      ghostY,
      targetGroupId: drop.targetGroupId,
      targetIndex: drop.targetIndex,
      cardRects,
      groupZones,
    });
  };

  let latestPointerPos = { x: 0, y: 0 };

  const beginProjectDrag = (
    proj: Project,
    sourceGroupId: string,
    gesture: { x0: number; y0: number; moveX: number; moveY: number },
  ) => {
    closeContextMenu();
    clearDragFollowupTimer();
    const gen = ++dragMeasureGen;
    const wasExpanded = isProjectExpanded(proj);
    if (wasExpanded) {
      // Collapse immediately when drag starts so the user moves the whole project as one compact card
      projectOpenOverride.update((prev) => ({ ...prev, [proj.id]: false }));
    }

    const moveX = gesture.moveX || gesture.x0;
    const moveY = gesture.moveY || gesture.y0;
    latestPointerPos = { x: moveX, y: moveY };

    const sourceList = untracked(sectionProjectIds)[sourceGroupId] ?? [];
    const sourceIdx = Math.max(0, sourceList.indexOf(proj.id));
    const fallbackHeight = COLLAPSED_PROJECT_CARD_FALLBACK_HEIGHT;
    const fallbackGrabX = 56;
    const fallbackGrabY = Math.round(fallbackHeight / 2);

    dragSession.set({
      projectId: proj.id,
      sourceGroupId,
      wasExpanded,
      grabOffsetX: fallbackGrabX,
      grabOffsetY: fallbackGrabY,
      ghostWidth: 224,
      ghostHeight: fallbackHeight,
      ghostX: Math.round(moveX - fallbackGrabX),
      ghostY: Math.round(moveY - fallbackGrabY),
      targetGroupId: sourceGroupId,
      targetIndex: sourceIdx,
      cardRects: {},
      groupZones: {},
    });

    void measureDragSnapshot(gen, proj.id, gesture.x0, gesture.y0, moveX, moveY, false);
    if (wasExpanded) {
      // Re-measure once after the collapsed body finishes laying out so cards below have exact post-collapse rects
      dragFollowupTimer = setTimeout(() => {
        void measureDragSnapshot(
          gen,
          proj.id,
          gesture.x0,
          gesture.y0,
          latestPointerPos.x,
          latestPointerPos.y,
          true,
        );
      }, 24);
    }
  };

  const updateProjectDrag = (gesture: { moveX: number; moveY: number }) => {
    const cur = untracked(dragSession);
    if (!cur) return;
    latestPointerPos = { x: gesture.moveX, y: gesture.moveY };
    const ghostX = Math.round(gesture.moveX - cur.grabOffsetX);
    const ghostY = Math.round(gesture.moveY - cur.grabOffsetY);
    const drop = computeDragDropTarget({
      draggingProjectId: cur.projectId,
      sourceGroupId: cur.sourceGroupId,
      cursorY: ghostY + cur.ghostHeight / 2,
      groupOrder: untracked(visibleGroupOrder),
      groupZones: cur.groupZones,
      cardRects: cur.cardRects,
      sectionProjectIds: untracked(sectionProjectIds),
    });
    dragSession.set({
      ...cur,
      ghostX,
      ghostY,
      targetGroupId: drop.targetGroupId,
      targetIndex: drop.targetIndex,
    });
  };

  const finishProjectDrag = (commit: boolean) => {
    clearDragFollowupTimer();
    clearCancelGlideTimer();
    dragMeasureGen += 1;
    const cur = untracked(dragSession);
    if (!cur) return;

    const patch = commit
      ? buildProjectReorderPatch({
          draggingProjectId: cur.projectId,
          sourceGroupId: cur.sourceGroupId,
          targetGroupId: cur.targetGroupId,
          targetIndex: cur.targetIndex,
          sectionProjectIds: untracked(sectionProjectIds),
        })
      : [];

    if (!commit) {
      // Keep transform transition alive for 230ms so displaced sibling cards smoothly glide back to 0
      cancelGlideActive.set(true);
      cancelGlideTimer = setTimeout(() => {
        cancelGlideActive.set(false);
        cancelGlideTimer = null;
      }, 230);
    } else {
      cancelGlideActive.set(false);
    }

    dragSession.set(null);

    if (cur.wasExpanded) {
      projectOpenOverride.update((prev) => ({ ...prev, [cur.projectId]: true }));
    }

    if (commit && patch.length > 0) {
      store.reorderProjects(patch);
      if (cur.targetGroupId !== UNGROUPED_SECTION_ID) {
        store.setBotGroupCollapsed(cur.targetGroupId, false);
      } else {
        ungroupedCollapsed.set(false);
      }
    }
  };

  const cancelProjectDrag = () => finishProjectDrag(false);

  effect(() => {
    if (!dragSession()) return;
    return keymap.bind(
      "escape",
      () => {
        cancelProjectDrag();
      },
      { when: "always", overFocused: true },
    );
  });

  const isAnnaSelfRunning = () => store.isConversationStreaming("anna");
  const runningWorkersCount = computed<number>(() =>
    computeRunningWorkersCount(store.activeProjects(), (a) => store.isSubAgentActive(a)),
  );
  const annaCardRunningState = () =>
    resolveAnnaCardRunningState(isAnnaSelfRunning(), runningWorkersCount());
  const isAnnaGlobalSelected = () => store.talkLevel() === "global";
  const annaCardSurfaceColor = computed<string>(() => {
    const pal = props.palette();
    return isAnnaGlobalSelected() ? pal.bgBase : pal.sidebarBg;
  });
  const annaWordmarkThemeMode = computed<ThemeMode>(() => {
    const pal = props.palette();
    if (isAnnaGlobalSelected()) {
      return props.themeMode();
    }
    return pal.sidebarIsDark ? "dark" : "light";
  });

  const activeCutoutTarget = ():
    | { key: "anna"; kind: "anna"; projectId: null; agentId: null }
    | { key: string; kind: "agent"; projectId: string; agentId: string }
    | null => {
    if (isAnnaGlobalSelected()) {
      return { key: "anna", kind: "anna", projectId: null, agentId: null };
    }
    if (store.talkLevel() === "agent") {
      const pid = store.activeProjectId();
      const aid = store.activeAgent().id;
      if (pid && aid) {
        return { key: `agent:${aid}`, kind: "agent", projectId: pid, agentId: aid };
      }
    }
    return null;
  };

  const resolveRawCutoutRect = (
    target: ReturnType<typeof activeCutoutTarget>,
  ): { rawTop: number; rawHeight: number } | null => {
    if (!target) return null;
    if (target.kind === "anna") {
      if (annaCardH <= 0) return null;
      return { rawTop: annaOuterY + annaCardY, rawHeight: annaCardH };
    }
    const proj = store.activeProjects().find((p) => p.id === target.projectId);
    if (!proj || !isProjectExpanded(proj)) return null;
    if (isProjectStandbyFolded(proj)) {
      const tiers = projectAgentTiers(proj);
      if (tiers.standbyWorkers.some((a) => a.id === target.agentId)) {
        return null;
      }
    }
    const rec = agentBranchRects.get(target.agentId);
    if (!rec || rec.height <= 0 || scrollViewportH <= 0) return null;
    const pY = projGroupY.get(rec.projectId);
    const hH = projHeaderH.get(rec.projectId);
    if (pY === undefined || hH === undefined) return null;
    const scrollTop = briefingPanelY + scrollViewportOffsetY;
    const standbyOffset = rec.inStandby ? (projStandbyY.get(rec.projectId) ?? 0) : 0;
    const contentTop = projectsListY + pY + hH + standbyOffset + rec.y;
    return {
      rawTop: scrollTop + contentTop - scrollOffsetY,
      rawHeight: rec.height,
    };
  };

  const applyCutoutLayout = (mode: "selection" | "scroll" | "relayout") => {
    const target = untracked(activeCutoutTarget);
    const reduced = isAppMotionReduced();
    const scrollTop = briefingPanelY + scrollViewportOffsetY;
    const scrollBottom = scrollTop + scrollViewportH;
    const raw = untracked(() => resolveRawCutoutRect(target));

    if (!target || !raw) {
      const shouldFadeOut = mode !== "scroll" && cutoutLayoutReady && !reduced;
      if (lastCutoutOpacity > 0.005) {
        if (shouldFadeOut) {
          void cutoutMotion.opacity.timing(0, { duration: 140, easing: CUTOUT_GLIDE_EASING });
        } else {
          cutoutMotion.opacity.set(0);
        }
        lastCutoutOpacity = 0;
      }
      batch(() => {
        if (untracked(cutoutVisible)) cutoutVisible.set(false);
        if (untracked(cutoutShowTopArc)) cutoutShowTopArc.set(false);
        if (untracked(cutoutShowBottomArc)) cutoutShowBottomArc.set(false);
      });
      if (target) lastCutoutKey = target.key;
      return;
    }

    const geom = computeSlidingCutoutGeometry({
      kind: target.kind,
      rawTop: raw.rawTop,
      rawHeight: raw.rawHeight,
      scrollTop,
      scrollBottom,
      arcSize: CUTOUT_ARC_SIZE,
    });

    const keyChanged = lastCutoutKey !== null && lastCutoutKey !== target.key;
    const shouldAnimate =
      mode !== "scroll" &&
      cutoutLayoutReady &&
      !reduced &&
      (mode === "selection" || keyChanged || Math.abs(geom.top - lastCutoutTop) > 1);

    const targetTranslateY = geom.top - CUTOUT_ARC_SIZE;
    if (shouldAnimate && lastCutoutOpacity > 0.05 && geom.visible) {
      if (Math.abs(geom.top - lastCutoutTop) > 0.5) {
        void cutoutMotion.translateY.timing(targetTranslateY, {
          duration: CUTOUT_GLIDE_MS,
          easing: CUTOUT_GLIDE_EASING,
        });
      }
    } else {
      cutoutMotion.translateY.set(targetTranslateY);
    }

    if (Math.abs(geom.opacity - lastCutoutOpacity) > 0.005) {
      if (shouldAnimate) {
        void cutoutMotion.opacity.timing(geom.opacity, {
          duration: 150,
          easing: CUTOUT_GLIDE_EASING,
        });
      } else {
        cutoutMotion.opacity.set(geom.opacity);
      }
    }

    const nextLeft =
      target.kind === "agent"
        ? SIDEBAR_CONTENT_AXIS_X + SIDEBAR_AGENT_INDENT
        : LAYOUT_SPACE.sidebarInset;
    const prevLeft = untracked(cutoutLeft);
    const leftChanged = Math.abs(nextLeft - prevLeft) > 0.5;
    const prevHeight = untracked(cutoutHeight);
    const heightChanged = geom.visible && Math.abs(geom.height - prevHeight) > 0.5;

    // C-158: Height & left snap in 1 frame; only native compositor translateY/opacity glide runs
    // (no per-frame `animateLayout` height animation across the 3-segment gradient cutout layers).
    batch(() => {
      if (leftChanged) cutoutLeft.set(nextLeft);
      if (heightChanged) cutoutHeight.set(geom.height);
      if (Math.abs(geom.top - untracked(cutoutTargetTop)) > 0.5) cutoutTargetTop.set(geom.top);
      if (untracked(cutoutVisible) !== geom.visible) cutoutVisible.set(geom.visible);
      if (untracked(cutoutShowTopArc) !== geom.showTopArc) cutoutShowTopArc.set(geom.showTopArc);
      if (untracked(cutoutShowBottomArc) !== geom.showBottomArc) {
        cutoutShowBottomArc.set(geom.showBottomArc);
      }
    });

    lastCutoutKey = target.key;
    lastCutoutTop = geom.top;
    lastCutoutOpacity = geom.opacity;
    cutoutLayoutReady = true;
  };

  effect(() => {
    const target = activeCutoutTarget();
    void cutoutLeftRadius();
    void projectOpenOverride();
    void standbyTierOpenOverride();
    void store.activeProjects();
    const keyChanged = lastCutoutKey !== null && target?.key !== lastCutoutKey;
    untracked(() => {
      applyCutoutLayout(keyChanged ? "selection" : "relayout");
    });
  });

  const cutoutAccessibilityValue = () =>
    `${cutoutVisible() ? "visible" : "hidden"}:${Math.round(cutoutTargetTop())}:${Math.round(cutoutHeight())}:${Math.round(cutoutLeft())}:${cutoutShowTopArc() ? 1 : 0}:${cutoutShowBottomArc() ? 1 : 0}`;

  // Bottom Full-Width Quota Capsule + Vertical Stock-Ticker 5s Carousel + In-Place Upward Expansion
  const quotaOpen = signal(false);
  const quotaRefreshHovered = signal(false);
  const quotaBarRef = signal<ViewRef | null>(null);
  const quotaCapsuleRef = signal<ViewRef | null>(null);
  const quotaCarouselIdx = signal(0);
  const quotaPrevCli = signal<CliDriverId | null>(null);
  const quotaSliding = signal(false);
  const quotaOutgoingY = createAnimatedValue(0);
  const quotaIncomingY = createAnimatedValue(0);

  const isSidebarMotionReduced = (): boolean => isAppMotionReduced();

  effect(() => {
    if (quotaOpen()) {
      untracked(() => {
        void store.refreshLocalUsageIfStale();
      });
    }
  });

  const safeQuotaProviders = computed<CliDriverId[]>(() => {
    const usage = store.localUsage();
    const agyEnabled = store.settings().antigravityUsageQuotaEnabled !== false;
    const quotaDisplay = store.settings().quotaDisplay;
    const list: CliDriverId[] = [];
    for (const id of QUOTA_PROVIDER_ORDER) {
      if (id === "antigravity" && !agyEnabled) continue;
      const prov = store.settings().providers.find((p) => p.id === id);
      const acct = resolveCliAccountView(prov);
      if (acct?.state === "signedOut") continue;
      const enabled = Boolean(prov?.enabled);
      const u = usage[id];
      if (!enabled || !u || u.available === false) continue;
      const filtered = filterQuotaUsage(id, u, quotaDisplay);
      if (!filtered.hasVisibleTickerMetric) continue;
      list.push(id);
    }
    return list;
  });

  // Native compositor vertical stock-ticker animation (zero JS rAF loops, zero mid-glide JS commits)
  const QUOTA_TICKER_EASING: [number, number, number, number] = [0.22, 1, 0.36, 1];
  let quotaSlideToken = 0;
  const stopQuotaMotion = () => {
    quotaSlideToken += 1;
    void quotaOutgoingY.stop();
    void quotaIncomingY.stop();
  };
  const isQuotaMotionReduced = () => isAppMotionReduced();
  const settleQuotaTicker = () => {
    stopQuotaMotion();
    quotaOutgoingY.set(0);
    quotaIncomingY.set(0);
    quotaPrevCli.set(null);
    quotaSliding.set(false);
  };
  cleanup(stopQuotaMotion);

  effect(() => {
    const providers = safeQuotaProviders();
    const winVisible = typeof store.windowVisible === "function" ? store.windowVisible() : true;
    if (providers.length <= 1 || quotaOpen() || !winVisible) {
      untracked(settleQuotaTicker);
      return;
    }
    const timer = setInterval(() => {
      const curIdx = untracked(quotaCarouselIdx);
      const prevCli = providers[curIdx % providers.length] ?? "claude";
      const nextIdx = (curIdx + 1) % providers.length;
      const nextCli = providers[nextIdx] ?? prevCli;
      if (prevCli === nextCli || isQuotaMotionReduced()) {
        quotaCarouselIdx.set(nextIdx);
        settleQuotaTicker();
        return;
      }
      stopQuotaMotion();
      const token = ++quotaSlideToken;
      // Single synchronous commit: outgoing starts at y=0, incoming starts at y=+height (clipped).
      quotaOutgoingY.set(0);
      quotaIncomingY.set(QUOTA_TICKER_HEIGHT);
      quotaPrevCli.set(prevCli);
      quotaSliding.set(true);
      quotaCarouselIdx.set(nextIdx);

      const finish = () => {
        if (token !== quotaSlideToken) return;
        settleQuotaTicker();
      };
      void Promise.all([
        quotaOutgoingY.keyframes([0, -QUOTA_TICKER_HEIGHT], {
          duration: QUOTA_TICKER_DURATION_MS,
          easing: QUOTA_TICKER_EASING,
        }),
        quotaIncomingY.keyframes([QUOTA_TICKER_HEIGHT, 0], {
          duration: QUOTA_TICKER_DURATION_MS,
          easing: QUOTA_TICKER_EASING,
        }),
      ]).then(finish, finish);
    }, QUOTA_TICKER_INTERVAL_MS);
    return () => {
      clearInterval(timer);
      stopQuotaMotion();
    };
  });

  const openTerminalForAgent = (projId: string, agentId: string) => {
    store.selectSubAgent(projId, agentId);
    store.centerTab.set("terminal");
  };

  const openIdeForAgent = (proj: Project, agent: SubAgent) => {
    const firstFile = agent.files[0]?.path ?? "";
    void store.openFileInPreferredIde(proj.path, firstFile);
  };

  const popupBotMenu = (botId: "anna" | string, at?: { x: number; y: number }) => {
    const loc = store.locale();

    // Strict permission boundary: ANNA Global Orchestrator is NEVER archivable or deletable!
    if (botId === "anna") {
      openContextMenu(
        [
          {
            testID: "bot-menu-settings-anna",
            label: t(loc, "topbar.settings"),
            icon: "settings",
            onSelect: () => store.openSettingsTab("providers"),
          },
          { type: "separator", id: "anna-sep" },
          {
            testID: "bot-menu-stop-anna",
            label: t(loc, "sidebar.projectStopAction"),
            icon: "stop",
            destructive: true,
            onSelect: () => store.stopBot("anna"),
          },
        ],
        at,
      );
      return;
    }

    const targetProj = store.projects().find((p) => p.id === botId);
    const isPinned = Boolean(targetProj?.pinned);
    const canDelete = store.projects().length > 1;
    const entries: ContextMenuEntry[] = [
      {
        testID: `project-menu-pin-${botId}`,
        label: isPinned
          ? t(loc, "sidebar.projectUnpinAction")
          : t(loc, "sidebar.projectPinAction"),
        icon: isPinned ? "pin-filled" : "pin",
        onSelect: () => {
          animateNextLayout(LAYOUT_FAST_TRANSITION);
          store.togglePinProject(botId);
        },
      },
      {
        testID: `project-menu-settings-${botId}`,
        label: t(loc, "sidebar.projectSettingsAction"),
        icon: "settings",
        onSelect: () => store.openProjectSettings(botId),
      },
      {
        testID: `project-menu-board-${botId}`,
        label: t(loc, "sidebar.projectBoardAction"),
        icon: "briefing",
        onSelect: () => store.selectProjectWorkspace(botId),
      },
      {
        testID: `project-menu-archive-${botId}`,
        label: t(loc, "sidebar.projectArchiveAction"),
        icon: "folder",
        onSelect: () => store.archiveProjectBot(botId),
      },
      { type: "separator", id: `project-sep-${botId}` },
      {
        testID: `project-menu-stop-${botId}`,
        label: t(loc, "sidebar.projectStopAction"),
        icon: "stop",
        destructive: true,
        onSelect: () => store.stopBot(botId),
      },
      ...(canDelete
        ? [
            {
              testID: `project-menu-delete-${botId}`,
              label: t(loc, "sidebar.projectDeleteAction"),
              icon: "trash" as SolarIconName,
              destructive: true,
              onSelect: () => store.deleteProjectBot(botId),
            },
          ]
        : []),
    ];

    openContextMenu(entries, at);
  };

  const elevatedCardStyle = () => {
    const pal = props.palette();
    if (pal.sidebarIsDark) {
      return {
        backgroundColor: pal.sidebarSurface,
        borderWidth: 1,
        borderColor: pal.sidebarLine,
        borderRadius: pal.radius.lg,
      };
    }
    const base = themeElevatedCardStyle(pal);
    return {
      backgroundColor: base.backgroundColor,
      borderWidth: base.borderWidth,
      borderColor: base.borderColor,
      borderRadius: base.borderRadius,
      boxShadow: base.boxShadow,
    };
  };

  /** Adapts inner quota typography/tracks/bars to the left rail surface (dark structural rail vs light rail). */
  const quotaSurfacePalette = (): NordPalette => {
    const pal = props.palette();
    if (!pal.sidebarIsDark) {
      return {
        ...pal,
        bgInput: pal.lineDefault,
      };
    }
    return {
      ...pal,
      textPrimary: pal.sidebarTextPrimary,
      textBody: pal.sidebarTextPrimary,
      textSecondary: pal.sidebarTextSecondary,
      textMuted: pal.sidebarTextMuted,
      textFaint: pal.sidebarTextMuted,
      bgActive: pal.sidebarHover,
      bgInput: DARK_RAIL_QUOTA_TRACK,
      bgHover: pal.sidebarHover,
      bgHeader: pal.sidebarSurface,
      lineSubtle: pal.sidebarLine,
      lineDefault: DARK_RAIL_QUOTA_TRACK,
      lineStrong: "rgba(255, 255, 255, 0.22)",
      accentText: pal.sidebarTextPrimary,
      green: DARK_RAIL_QUOTA_COLORS.green,
      amber: DARK_RAIL_QUOTA_COLORS.amber,
      red: DARK_RAIL_QUOTA_COLORS.red,
      greenText: DARK_SIDEBAR_SEMANTIC_COLORS.success.fg,
      amberText: DARK_SIDEBAR_SEMANTIC_COLORS.warn.fg,
      redText: DARK_SIDEBAR_SEMANTIC_COLORS.danger.fg,
      greenTint: DARK_SIDEBAR_SEMANTIC_COLORS.success.pillBg,
      amberTint: DARK_SIDEBAR_SEMANTIC_COLORS.warn.pillBg,
      redTint: DARK_SIDEBAR_SEMANTIC_COLORS.danger.pillBg,
    };
  };

  const popupDesktopAgentMenuFor = (proj: Project, agent: SubAgent, at?: { x: number; y: number }) => {
    const loc = store.locale();
    const isDirectBypass = Boolean(agent.bypassOrchestrator);
    openContextMenu(
      [
        {
          testID: `agent-menu-rename-${agent.id}`,
          label: t(loc, "sidebar.actionRename"),
          icon: "file-text",
          onSelect: () => startRenameSubAgent(agent),
        },
        {
          testID: `agent-menu-copy-id-${agent.id}`,
          label: t(loc, "sidebar.actionCopyAgentId"),
          icon: "file-text",
          onSelect: () => copyAgentId(agent.id),
        },
        {
          testID: `agent-menu-bypass-orchestrator-${agent.id}`,
          label: isDirectBypass
            ? t(loc, "sidebar.actionBypassOrchestratorOff")
            : t(loc, "sidebar.actionBypassOrchestratorOn"),
          icon: isDirectBypass ? "refresh" : "bolt",
          onSelect: () => store.toggleSubAgentBypassOrchestrator(proj.id, agent.id),
        },
        { type: "separator", id: `ag-sep0-${agent.id}` },
        {
          testID: `agent-menu-diff-${agent.id}`,
          label: t(loc, "overview.viewDiff"),
          icon: "diff",
          onSelect: () => {
            store.selectSubAgent(proj.id, agent.id);
            store.showDiffView();
          },
        },
        {
          testID: `agent-menu-fork-${agent.id}`,
          label: t(loc, "sidebar.actionFork"),
          icon: "fork",
          onSelect: () => store.forkSubAgent(proj.id, agent.id),
        },
        {
          testID: `agent-menu-retry-${agent.id}`,
          label: t(loc, "sidebar.actionRetry"),
          icon: "refresh",
          onSelect: () => store.retrySubAgent(proj.id, agent.id),
        },
        { type: "separator", id: `ag-sep1-${agent.id}` },
        {
          testID: `agent-menu-terminal-${agent.id}`,
          label: t(loc, "sidebar.actionTerminal"),
          icon: "terminal",
          onSelect: () => openTerminalForAgent(proj.id, agent.id),
        },
        {
          testID: `agent-menu-ide-${agent.id}`,
          label: t(loc, "sidebar.actionOpenIde"),
          icon: "external-link",
          onSelect: () => openIdeForAgent(proj, agent),
        },
        { type: "separator", id: `ag-sep2-${agent.id}` },
        {
          testID: `agent-menu-archive-${agent.id}`,
          label: t(loc, "sidebar.actionArchive"),
          icon: "folder",
          onSelect: () => store.archiveSubAgent(proj.id, agent.id),
        },
        {
          testID: `agent-menu-stop-${agent.id}`,
          label: t(loc, "sidebar.actionStop"),
          icon: "stop",
          destructive: true,
          onSelect: () => store.stopSubAgent(proj.id, agent.id),
        },
        {
          testID: `agent-menu-discard-${agent.id}`,
          label: t(loc, "sidebar.actionDiscard"),
          icon: "trash",
          destructive: true,
          onSelect: () => {
            confirmDiscardAgent.set({ projectId: proj.id, agentId: agent.id, code: agent.code });
          },
        },
      ],
      at,
    );
  };

  const renderSubAgentCard = (
    projAccessor: () => Project,
    agentAccessor: () => SubAgent,
    isLastRow: () => boolean = () => false,
    inStandbySection = false,
  ) => {
    const proj = () => projAccessor();
    const agent = () => agentAccessor();
    const isSelected = () =>
      store.talkLevel() === "agent" &&
      store.activeProjectId() === proj().id &&
      store.activeAgent().id === agent().id;
    const isRenaming = () => renamingSubAgentId() === agent().id;
    const isRunning = () => store.isSubAgentActive(agent());
    const hasForkHandoff = () => collectForkHandedOffParentIds(proj().agents).has(agent().id);
    const statusKind = () =>
      resolveSubAgentCardStatus(agent(), isRunning(), { hasForkHandoff: hasForkHandoff() });
    const modelMetaText = () => {
      const ag = agent();
      const label = store
        .providerById(ag.cliId)
        ?.models.find((m) => m.id === ag.modelId)?.label;
      return formatSubAgentModelMeta(ag, label);
    };
    // Companions read as a conversation partner (sans name, chat mark, no model/tech row, no idle pill);
    // standby workers collapse to a single compact row.
    const isCompanion = () => resolveAgentRole(agent()) === "companion";
    const isQuietStatus = () => statusKind() === "waiting" || statusKind() === "queued";
    const isCompactStandby = () => !isCompanion() && statusKind() === "waiting";
    const showStatusPill = () => !(isCompanion() && isQuietStatus());

    const isDarkCutoutSelected = () =>
      props.palette().sidebarIsDark && props.palette().mode === "light" && isSelected();

    const statusVisual = () => {
      const pal = props.palette();
      const loc = store.locale();
      const sel = pal.sidebarIsDark && pal.mode === "light" && isSelected();
      const monoBg = sel
        ? pal.bgSurface
        : pal.sidebarIsDark
          ? "rgba(255, 255, 255, 0.09)"
          : pal.bgSurface;
      const monoFg = sel ? pal.textMuted : pal.sidebarTextSecondary;
      switch (statusKind()) {
        case "running":
          return {
            label: t(loc, "v2.agentStatusRunning"),
            glyph: "",
            iconColor: sel ? activeRowSpinnerColor() : brandSpinnerColor(),
            pillBg: sel ? pal.accentTint : pal.sidebarIsDark ? "rgba(255, 255, 255, 0.14)" : pal.accentTint,
            pillFg: sel ? pal.textPrimary : pal.sidebarTextPrimary,
            pillBorder: "transparent",
            dotColor: pal.accentBar,
            accentBar: pal.accentBar,
          };
        case "review":
          return {
            label: t(loc, "v2.agentStatusReview"),
            glyph: "◉",
            iconColor: monoFg,
            pillBg: monoBg,
            pillFg: sel ? pal.textPrimary : pal.sidebarTextPrimary,
            pillBorder: "transparent",
            dotColor: monoFg,
            accentBar: pal.accentBar,
          };
        case "error": {
          const ag = agent();
          const errCat = ag.lastError?.category ?? ag.lastErrorCategory ?? null;
          const errCode = ag.lastError?.code ?? null;
          const danger = resolveSidebarSemanticColors(pal, "danger", { onLightCutout: sel });
          return {
            label: errCat
              ? resolveWorkerErrorBadgeLabel(errCat, errCode, loc)
              : t(loc, "v2.agentStatusError"),
            glyph: "!",
            iconColor: danger.fg,
            pillBg: danger.pillBg,
            pillFg: danger.fg,
            pillBorder: danger.pillBorder,
            dotColor: danger.dot,
            accentBar: danger.dot,
          };
        }
        case "waiting":
          return {
            label: t(loc, "v2.agentStatusWaiting"),
            glyph: "○",
            iconColor: monoFg,
            pillBg: monoBg,
            pillFg: monoFg,
            pillBorder: "transparent",
            dotColor: monoFg,
            accentBar: pal.sidebarLine,
          };
        case "done":
          return {
            label: t(loc, "v2.agentStatusDone"),
            glyph: "✓",
            iconColor: monoFg,
            pillBg: monoBg,
            pillFg: monoFg,
            pillBorder: "transparent",
            dotColor: monoFg,
            accentBar: pal.sidebarLine,
          };
        default:
          return {
            label: t(loc, "v2.agentStatusQueued"),
            glyph: "○",
            iconColor: monoFg,
            pillBg: monoBg,
            pillFg: monoFg,
            pillBorder: "transparent",
            dotColor: monoFg,
            accentBar: pal.sidebarLine,
          };
      }
    };

    const errorSummary = () =>
      statusKind() === "error" ? resolveWorkerErrorSummary(agent()) : "";

    const workerDiff = () => {
      const mode = store.settings().diffStatDisplay;
      if (mode === "hidden") return null;
      const ag = agent();
      const activeCard = activeTaskCardByAgentId().get(ag.id) ?? null;
      return resolveWorkerDiffStats({ mode, worker: ag, activeCard });
    };

    const rowHovered = signal(false);
    const isRowHovered = () => rowHovered();
    const agentIdStatic = untracked(() => agent().id);
    const projectIdStatic = untracked(() => proj().id);
    cleanup(() => {
      if (agentBranchRects.delete(agentIdStatic)) {
        const cur = untracked(activeCutoutTarget);
        if (cur?.kind === "agent" && cur.agentId === agentIdStatic) {
          applyCutoutLayout("relayout");
        }
      }
    });

    return (
      <View
        testID={`sidebar-agent-branch-${agent().id}`}
        onLayout={(e) => {
          const y = e?.bounds?.origin?.y ?? 0;
          const h = e?.bounds?.size?.height ?? 0;
          const prev = agentBranchRects.get(agentIdStatic);
          if (
            !prev ||
            prev.projectId !== projectIdStatic ||
            prev.inStandby !== inStandbySection ||
            Math.abs(prev.y - y) > 0.5 ||
            Math.abs(prev.height - h) > 0.5
          ) {
            agentBranchRects.set(agentIdStatic, {
              projectId: projectIdStatic,
              y,
              height: h,
              inStandby: inStandbySection,
            });
            const cur = untracked(activeCutoutTarget);
            if (cur?.kind === "agent" && cur.agentId === agentIdStatic) {
              applyCutoutLayout("relayout");
            }
          }
        }}
        style={{
          backgroundColor: "transparent",
          position: "relative",
        }}
      >
        <If
          when={isRenaming()}
          else={
            <View
              role="button"
              testID={`subagent-${agent().id}`}
              onPress={() => {
                closeContextMenu();
                store.selectSubAgent(proj().id, agent().id);
              }}
              onContextMenu={(e) => popupDesktopAgentMenuFor(proj(), agent(), e.pagePosition)}
              onMouseEnter={() => rowHovered.set(true)}
              onMouseLeave={() => rowHovered.set(false)}
              style={{
                ...HOVER_TRANSITION,
                position: "relative",
                paddingLeft: SPACE[3],
                paddingRight: SPACE[3] + LAYOUT_SPACE.sidebarInset,
                paddingVertical: isCompactStandby() ? 6 : SPACE[2],
                gap: LAYOUT_SPACE.itemStack,
                backgroundColor: "transparent",
                borderTopLeftRadius: cutoutLeftRadius(),
                borderBottomLeftRadius: cutoutLeftRadius(),
                cursor: "pointer",
              }}
            >
              {/* Row 1: Running spinner / companion chat mark + Agent Name + Right Status Pill */}
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: LAYOUT_SPACE.inlineGroup,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: LAYOUT_SPACE.inlineTight, flex: 1, minWidth: 0 }}>
                  <If
                    when={statusKind() === "running"}
                    else={
                      <If
                        when={statusKind() === "error"}
                        else={
                          <If when={isCompanion()}>
                            <View
                              testID={`sidebar-agent-companion-mark-${agent().id}`}
                              style={{ flexShrink: 0, alignItems: "center", justifyContent: "center" }}
                            >
                              <SolarIcon
                                name="chat"
                                size={12}
                                color={
                                  isDarkCutoutSelected()
                                    ? props.palette().textPrimary
                                    : isRowHovered()
                                      ? props.palette().sidebarTextPrimary
                                      : props.palette().sidebarTextSecondary
                                }
                              />
                            </View>
                          </If>
                        }
                      >
                        <View
                          testID={`sidebar-agent-error-dot-${agent().id}`}
                          style={{
                            width: 6,
                            height: 6,
                            borderRadius: 999,
                            backgroundColor: statusVisual().dotColor,
                            flexShrink: 0,
                          }}
                        />
                      </If>
                    }
                  >
                    <AnnaSpinner
                      size={12}
                      color={isDarkCutoutSelected() ? activeRowSpinnerColor() : brandSpinnerColor()}
                      testID={`subagent-spinner-${agent().id}`}
                    />
                  </If>

                  <Text
                    testID={`sidebar-agent-name-${agent().id}`}
                    style={{
                      fontFamily: isCompanion() ? FONT_SANS : FONT_MONO,
                      fontSize: isCompanion() ? fs(12) : fs(11),
                      fontWeight: isCompanion() ? "600" : isCompactStandby() ? "600" : "700",
                      color: isDarkCutoutSelected()
                        ? props.palette().textPrimary
                        : isRowHovered()
                          ? props.palette().sidebarIsDark
                            ? "#FFFFFF"
                            : props.palette().textPrimary
                          : isCompactStandby()
                            ? props.palette().sidebarTextSecondary
                            : props.palette().sidebarTextPrimary,
                      numberOfLines: 1,
                      flexShrink: 1,
                    }}
                  >
                    {agent().code}
                  </Text>

                  <If when={isCompanion()}>
                    <Text
                      testID={`sidebar-agent-companion-badge-${agent().id}`}
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(10),
                        fontWeight: "500",
                        color: isDarkCutoutSelected()
                          ? props.palette().textMuted
                          : isRowHovered()
                            ? props.palette().sidebarTextSecondary
                            : props.palette().sidebarTextMuted,
                        flexShrink: 0,
                      }}
                    >
                      {t(store.locale(), "sidebar.agentCompanionBadge")}
                    </Text>
                  </If>
                  <If when={!isCompanion() && Boolean(agent().bypassOrchestrator)}>
                    <View
                      testID={`sidebar-agent-direct-badge-${agent().id}`}
                      style={{
                        paddingHorizontal: 6,
                        paddingVertical: 1,
                        backgroundColor: isDarkCutoutSelected()
                          ? props.palette().bgSurface
                          : props.palette().sidebarHover,
                        borderRadius: props.palette().radius.pill,
                        flexShrink: 0,
                      }}
                    >
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(10),
                          fontWeight: "600",
                          color: isDarkCutoutSelected()
                            ? props.palette().textSecondary
                            : props.palette().sidebarTextSecondary,
                        }}
                      >
                        {t(store.locale(), "sidebar.agentDirectBadge")}
                      </Text>
                    </View>
                  </If>
                </View>

                {/* Distinct Status Pill (or transient 'ID Copied' confirmation) */}
                <If
                  when={copiedAgentId() === agent().id}
                  else={
                    <If when={showStatusPill()}>
                      <View
                        testID={`sidebar-agent-status-${agent().id}`}
                        style={{
                          paddingHorizontal: 6,
                          paddingVertical: 1,
                          borderRadius: props.palette().radius.pill,
                          backgroundColor: statusVisual().pillBg,
                          borderWidth: statusVisual().pillBorder !== "transparent" ? 1 : 0,
                          borderColor: statusVisual().pillBorder,
                          flexShrink: 0,
                        }}
                      >
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: isCompactStandby() ? fs(10) : fs(10.5),
                            fontWeight: "600",
                            color: statusVisual().pillFg,
                          }}
                        >
                          {statusVisual().label}
                        </Text>
                      </View>
                    </If>
                  }
                >
                  <View
                    testID={`sidebar-agent-copied-${agent().id}`}
                    style={{
                      paddingHorizontal: 6,
                      paddingVertical: 1,
                      borderRadius: props.palette().radius.pill,
                      backgroundColor: props.palette().sidebarHover,
                      flexShrink: 0,
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(10),
                        fontWeight: "600",
                        color: props.palette().sidebarTextPrimary,
                      }}
                    >
                      {t(store.locale(), "sidebar.agentIdCopied")}
                    </Text>
                  </View>
                </If>
              </View>

              {/* Row 2 (active workers only): CLI Logo + Model Name + Thinking Level (+ optional diff stat when enabled) */}
              <If when={!isCompanion() && !isCompactStandby()}>
                <View
                  testID={`sidebar-agent-model-row-${agent().id}`}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: LAYOUT_SPACE.inlineTight,
                    minWidth: 0,
                  }}
                >
                  <ProviderLogo id={agent().cliId} size={11} />
                  <Text
                    testID={`sidebar-agent-model-meta-${agent().id}`}
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(11),
                      color: isDarkCutoutSelected()
                        ? props.palette().textMuted
                        : isRowHovered()
                          ? props.palette().sidebarTextSecondary
                          : props.palette().sidebarTextMuted,
                      numberOfLines: 1,
                      flex: 1,
                      minWidth: 0,
                    }}
                  >
                    {modelMetaText()}
                  </Text>
                  <If when={workerDiff()}>
                    {(diffAcc) => (
                      <View
                        testID={`sidebar-agent-diff-stat-${agent().id}`}
                        style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 0 }}
                      >
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(10),
                            color: resolveSidebarSemanticColors(props.palette(), "success", {
                              onLightCutout: isDarkCutoutSelected(),
                            }).fg,
                            fontVariant: ["tabular-nums"],
                          }}
                        >
                          {`+${diffAcc().add}`}
                        </Text>
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(10),
                            color: resolveSidebarSemanticColors(props.palette(), "danger", {
                              onLightCutout: isDarkCutoutSelected(),
                            }).fg,
                            fontVariant: ["tabular-nums"],
                          }}
                        >
                          {`-${diffAcc().del}`}
                        </Text>
                      </View>
                    )}
                  </If>
                </View>
              </If>
              {/* Row 3 (error state only): concise 1-line error summary */}
              <If when={errorSummary().length > 0}>
                <Text
                  testID={`sidebar-agent-error-summary-${agent().id}`}
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(10),
                    color: resolveSidebarSemanticColors(props.palette(), "danger", {
                      onLightCutout: isDarkCutoutSelected(),
                    }).fg,
                    numberOfLines: 1,
                  }}
                >
                  {errorSummary()}
                </Text>
              </If>
            </View>
          }
        >
          <View style={{ paddingHorizontal: SPACE[3], paddingVertical: 5, gap: 2 }}>
            <Input
              testID={`sidebar-agent-rename-input-${agent().id}`}
              autoFocus
              value={renameSubAgentDraft()}
              onChange={(e) => renameSubAgentDraft.set(e.value)}
              onSubmit={() => void commitRenameSubAgent(agent().id)}
              onBlur={() => void commitRenameSubAgent(agent().id)}
              onKeyDown={(e) => {
                if (e.key === "Escape") cancelRenameSubAgent();
              }}
              style={{
                height: 24,
                fontFamily: FONT_MONO,
                fontSize: fs(12),
                color: props.palette().textPrimary,
                backgroundColor: props.palette().bgInput,
                borderWidth: 1,
                borderColor: props.palette().lineStrong,
                borderRadius: props.palette().radius.sm,
                paddingHorizontal: 6,
              }}
            />
            <If when={renameSubAgentError()?.id === agent().id}>
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  color: resolveSidebarSemanticColors(props.palette(), "danger", {
                    onLightCutout: isDarkCutoutSelected(),
                  }).fg,
                }}
              >
                {renameSubAgentError()?.message}
              </Text>
            </If>
          </View>
        </If>
        <If when={confirmDiscardAgent()?.agentId === agent().id}>
          <View
            testID={`sidebar-agent-discard-bar-${agent().id}`}
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 6,
              paddingHorizontal: SPACE[3],
              paddingVertical: 5,
              borderTopWidth: 1,
              borderTopColor: props.palette().lineSubtle,
              backgroundColor: props.palette().redTint,
            }}
          >
            <Text
              style={{
                flex: 1,
                minWidth: 0,
                fontFamily: FONT_SANS,
                fontSize: fs(11),
                fontWeight: "600",
                color: props.palette().redText,
                numberOfLines: 1,
              }}
            >
              {t(store.locale(), "sidebar.confirmDiscardWorker", { code: agent().code })}
            </Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
              <View
                role="button"
                testID={`sidebar-agent-discard-confirm-${agent().id}`}
                onPress={() => {
                  const target = confirmDiscardAgent();
                  confirmDiscardAgent.set(null);
                  if (target) store.discardSubAgent(target.projectId, target.agentId);
                }}
                hoverStyle={{ opacity: 0.9 }}
                style={{
                  paddingHorizontal: 7,
                  paddingVertical: 3,
                  borderRadius: props.palette().radius.sm,
                  backgroundColor: props.palette().red,
                  cursor: "pointer",
                }}
              >
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), fontWeight: "700", color: "#FFFFFF" }}>
                  {t(store.locale(), "sidebar.confirmDiscardBtn")}
                </Text>
              </View>
              <View
                role="button"
                testID={`sidebar-agent-discard-cancel-${agent().id}`}
                onPress={() => confirmDiscardAgent.set(null)}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{
                  paddingHorizontal: 6,
                  paddingVertical: 3,
                  borderRadius: props.palette().radius.sm,
                  borderWidth: 1,
                  borderColor: props.palette().lineDefault,
                  cursor: "pointer",
                }}
              >
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().textSecondary }}>
                  {t(store.locale(), "common.cancel")}
                </Text>
              </View>
            </View>
          </View>
        </If>
      </View>
    );
  };

  /**
   * Project body agent list in role tiers: companions pinned on top, active workers directly below,
   * then standby workers (compact; folded behind a one-click `N 个空闲待命` toggle whenever >=1
   * standby worker shares the project with companions / active workers).
   */
  const renderProjectAgentTiers = (projAccessor: () => Project) => {
    const proj = () => projAccessor();
    const tiers = () => projectAgentTiers(proj());
    const foldable = () => canFoldStandbyWorkers(tiers());
    const folded = () => isProjectStandbyFolded(proj());
    const lastVisibleAgentId = (): string | null => {
      const tr = tiers();
      if (!folded() && tr.standbyWorkers.length > 0) {
        return tr.standbyWorkers[tr.standbyWorkers.length - 1]?.id ?? null;
      }
      if (foldable() && folded()) {
        return null; // standby toggle row is the last visible row
      }
      if (tr.activeWorkers.length > 0) {
        return tr.activeWorkers[tr.activeWorkers.length - 1]?.id ?? null;
      }
      if (tr.companions.length > 0) {
        return tr.companions[tr.companions.length - 1]?.id ?? null;
      }
      return null;
    };
    const toggleBottomRadius = () => (foldable() && folded() ? Math.max(0, props.palette().radius.lg - 1) : 0);

    return (
      <View
        testID={`sidebar-project-agents-${proj().id}`}
        style={{ position: "relative", paddingLeft: SIDEBAR_AGENT_INDENT, gap: 0 }}
      >
        {/* Ultra-thin 1px vertical tree guide line spanning all Agents under this project */}
        <View
          testID={`sidebar-project-tree-line-${proj().id}`}
          style={{
            position: "absolute",
            left: SIDEBAR_TREE_LINE_X,
            top: 4,
            bottom: 6,
            width: 1,
            backgroundColor: props.palette().sidebarIsDark
              ? "rgba(255, 255, 255, 0.14)"
              : props.palette().lineSubtle,
            pointerEvents: "none",
          }}
        />
        <Each of={tiers().companions} key={(a) => a.id}>
          {(agAccessor) => renderSubAgentCard(proj, agAccessor, () => lastVisibleAgentId() === agAccessor().id)}
        </Each>

        <Each of={tiers().activeWorkers} key={(a) => a.id}>
          {(agAccessor) => renderSubAgentCard(proj, agAccessor, () => lastVisibleAgentId() === agAccessor().id)}
        </Each>

        <If when={foldable()}>
          {(() => {
            const standbyHovered = signal(false);
            const isStandbyHovered = () => standbyHovered();
            return (
              <View
                role="button"
                testID={`sidebar-project-standby-toggle-${proj().id}`}
                onPress={() => {
                  closeContextMenu();
                  toggleProjectStandbyTier(proj());
                }}
                onMouseEnter={() => standbyHovered.set(true)}
                onMouseLeave={() => standbyHovered.set(false)}
                style={{
                  ...HOVER_TRANSITION,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: LAYOUT_SPACE.inlineTight,
                  height: SHELL_METRICS.microButtonSize,
                  paddingLeft: SPACE[3],
                  paddingRight: SPACE[3] + LAYOUT_SPACE.sidebarInset,
                  cursor: "pointer",
                }}
              >
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11),
                    color: isStandbyHovered()
                      ? props.palette().sidebarIsDark
                        ? "#FFFFFF"
                        : props.palette().textPrimary
                      : props.palette().sidebarTextMuted,
                    numberOfLines: 1,
                  }}
                >
                  {t(store.locale(), "sidebar.idleWorkersToggle", {
                    count: String(tiers().standbyWorkers.length),
                  })}
                </Text>
              </View>
            );
          })()}
        </If>

        <If when={tiers().standbyWorkers.length > 0}>
          {(() => {
            const standbyProjId = untracked(() => proj().id);
            return (
              <View
                onLayout={(e) => {
                  const y = e?.bounds?.origin?.y ?? 0;
                  const prev = projStandbyY.get(standbyProjId);
                  if (prev === undefined || Math.abs(prev - y) > 0.5) {
                    projStandbyY.set(standbyProjId, y);
                    const cur = untracked(activeCutoutTarget);
                    if (cur?.kind === "agent" && cur.projectId === standbyProjId) {
                      applyCutoutLayout("relayout");
                    }
                  }
                }}
              >
                <LazyCollapsible
                  open={() => !folded()}
                  overflowVisibleWhenOpen
                  testID={`sidebar-project-standby-reveal-${proj().id}`}
                  content={() => (
                    <View style={{ gap: 0 }}>
                      <Each of={tiers().standbyWorkers} key={(a) => a.id}>
                        {(agAccessor) =>
                          renderSubAgentCard(
                            proj,
                            agAccessor,
                            () => lastVisibleAgentId() === agAccessor().id,
                            true,
                          )
                        }
                      </Each>
                    </View>
                  )}
                />
              </View>
            );
          })()}
        </If>
      </View>
    );
  };

  /**
   * Shared project card header content — rendered identically inside both the live project card
   * and the floating collapsed-state Drag Ghost so visual parity is 100%.
   */
  const renderProjectCardHeaderInner = (
    projAccessor: () => Project,
    opts: { forceCollapsed?: boolean; isGhost?: boolean; isHovered?: () => boolean } = {},
  ) => {
    const proj = () => projAccessor();
    const logoUrl = () => resolveProjectAvatarLogoUrl(proj());
    const agents = () => projectActiveAgents(proj());
    const runningCount = () =>
      computeProjectRunningCount(proj(), false, (a) => store.isSubAgentActive(a));
    const isIdle = () => !isProjectBusyOrActive(proj());
    const pending = () => store.projectPendingCount(proj().id);
    const isProjHovered = () => !opts.isGhost && Boolean(opts.isHovered?.());
    const projDiff = () => {
      const mode = store.settings().diffStatDisplay;
      if (mode === "hidden") return null;
      return resolveProjectDiffStats({
        mode,
        projectId: proj().id,
        agents: proj().agents,
        taskCards: taskCardsByProjectId().get(proj().id) ?? EMPTY_TASK_CARDS,
      });
    };

    return (
      <View
        style={{
          flex: 1,
          minWidth: 0,
          height: SHELL_METRICS.compactIconButtonSize,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: LAYOUT_SPACE.inlineGroup,
          paddingLeft: opts.isGhost ? SPACE[2] : 0,
          paddingRight: SPACE[2],
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: LAYOUT_SPACE.inlineGroup, flex: 1, minWidth: 0 }}>
          <If
            when={logoUrl()}
            else={
              <SolarIcon
                name={botKindIcon(proj().botKind)}
                size={13}
                color={
                  isProjHovered()
                    ? props.palette().sidebarIsDark
                      ? "#FFFFFF"
                      : props.palette().textPrimary
                    : isIdle()
                      ? props.palette().sidebarTextMuted
                      : props.palette().sidebarTextSecondary
                }
              />
            }
          >
            {(url) => (
              <Image
                src={url()}
                style={{ width: 14, height: 14, objectFit: "contain", flexShrink: 0 }}
              />
            )}
          </If>
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(12),
              fontWeight: isIdle() ? "500" : "600",
              color: isProjHovered()
                ? props.palette().sidebarIsDark
                  ? "#FFFFFF"
                  : props.palette().textPrimary
                : isIdle()
                  ? props.palette().sidebarTextSecondary
                  : props.palette().sidebarTextPrimary,
              numberOfLines: 1,
              flexShrink: 1,
            }}
          >
            {proj().name}
          </Text>
          <If when={Boolean(proj().pinned)}>
            <View
              testID={opts.isGhost ? undefined : `sidebar-project-pinned-${proj().id}`}
              style={{ flexShrink: 0, alignItems: "center", justifyContent: "center" }}
            >
              <SolarIcon name="pin-filled" size={11} color={props.palette().sidebarTextMuted} />
            </View>
          </If>
        </View>

        {/* Right Status Group: optional project diff summary + [AnnaSpinner 12px + bold tabular count] */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: LAYOUT_SPACE.inlineTight, flexShrink: 0 }}>
          <If when={projDiff()}>
            {(diffAcc) => (
              <View
                testID={opts.isGhost ? undefined : `sidebar-project-diff-stat-${proj().id}`}
                style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 0 }}
              >
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(10),
                    color: resolveSidebarSemanticColors(props.palette(), "success").fg,
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {`+${diffAcc().add}`}
                </Text>
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(10),
                    color: resolveSidebarSemanticColors(props.palette(), "danger").fg,
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {`-${diffAcc().del}`}
                </Text>
              </View>
            )}
          </If>
          <If
            when={runningCount() > 0}
            else={
              <If
                when={pending() > 0}
                else={
                  <If when={agents().length > 0}>
                    <Text
                      testID={opts.isGhost ? undefined : `sidebar-project-agent-count-${proj().id}`}
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(11),
                        fontWeight: "600",
                        color: props.palette().sidebarTextMuted,
                        fontVariant: ["tabular-nums"],
                      }}
                    >
                      {agents().length}
                    </Text>
                  </If>
                }
              >
                <Text
                  testID={opts.isGhost ? undefined : `sidebar-project-pending-count-${proj().id}`}
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(11),
                    fontWeight: "700",
                    color: props.palette().sidebarIsDark
                      ? resolveSidebarSemanticColors(props.palette(), "warn").fg
                      : props.palette().accentBar,
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {pending()}
                </Text>
              </If>
            }
          >
            <View
              testID={opts.isGhost ? undefined : `sidebar-project-pulse-${proj().id}`}
              style={{ flexDirection: "row", alignItems: "center", gap: LAYOUT_SPACE.inlineTight, flexShrink: 0 }}
            >
              <AnnaSpinner
                size={12}
                color={brandSpinnerColor()}
                testID={opts.isGhost ? undefined : `sidebar-project-spinner-${proj().id}`}
              />
              <Text
                testID={opts.isGhost ? undefined : `sidebar-project-running-count-${proj().id}`}
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(11),
                  fontWeight: "700",
                  color: props.palette().sidebarTextPrimary,
                  fontVariant: ["tabular-nums"],
                }}
              >
                {runningCount()}
              </Text>
            </View>
          </If>
        </View>
      </View>
    );
  };

  const renderProjectCard = (projAccessor: () => Project, sectionGroupId: string) => {
    const proj = () => projAccessor();
    const agents = () => projectActiveAgents(proj());
    const isBeingDragged = () => dragSession()?.projectId === proj().id;
    const expanded = () => !isBeingDragged() && isProjectExpanded(proj());
    const displacementY = () => dragDisplacementPlan().displacements[proj().id] ?? 0;

    const panHandlers = PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_e, g) => exceedsDragThreshold(g.dx, g.dy),
      onPanResponderGrant: (_e, g) => {
        beginProjectDrag(proj(), sectionGroupId, {
          x0: g.x0,
          y0: g.y0,
          moveX: g.moveX || g.x0,
          moveY: g.moveY || g.y0,
        });
      },
      onPanResponderMove: (_e, g) => {
        updateProjectDrag({ moveX: g.moveX, moveY: g.moveY });
      },
      onPanResponderRelease: () => {
        finishProjectDrag(true);
      },
      onPanResponderTerminate: () => {
        finishProjectDrag(false);
      },
    }).panHandlers;

    const projIdStatic = untracked(() => proj().id);
    const projHovered = signal(false);
    const projAddHovered = signal(false);
    cleanup(() => {
      projGroupY.delete(projIdStatic);
      projHeaderH.delete(projIdStatic);
      projStandbyY.delete(projIdStatic);
    });

    return (
      <View
        ref={(el) => {
          const id = untracked(() => proj().id);
          if (el) projectCardRefs.set(id, el);
          else projectCardRefs.delete(id);
        }}
        testID={`sidebar-project-group-${proj().id}`}
        onLayout={(e) => {
          const y = e?.bounds?.origin?.y ?? 0;
          const prev = projGroupY.get(projIdStatic);
          if (prev === undefined || Math.abs(prev - y) > 0.5) {
            projGroupY.set(projIdStatic, y);
            const cur = untracked(activeCutoutTarget);
            if (cur?.kind === "agent" && cur.projectId === projIdStatic) {
              applyCutoutLayout("relayout");
            }
          }
        }}
        style={{
          backgroundColor: "transparent",
          ...(dragSession() !== null || cancelGlideActive() ? DRAG_SHIFT_TRANSITION : {}),
          transform: [{ translateY: displacementY() }],
          ...(isBeingDragged()
            ? {
                opacity: 0.28,
              }
            : {}),
        }}
      >
        {/* Project Card Header: pure text/icon hover brightening (NEVER uses cutout, zero hover box) */}
        <View
          {...panHandlers}
          onLayout={(e) => {
            const h = e?.bounds?.size?.height ?? 0;
            const prev = projHeaderH.get(projIdStatic);
            if (prev === undefined || Math.abs(prev - h) > 0.5) {
              projHeaderH.set(projIdStatic, h);
              const cur = untracked(activeCutoutTarget);
              if (cur?.kind === "agent" && cur.projectId === projIdStatic) {
                applyCutoutLayout("relayout");
              }
            }
          }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: LAYOUT_SPACE.inlineTight,
            paddingLeft: 0,
            paddingRight: SPACE[1] + LAYOUT_SPACE.sidebarInset,
            paddingVertical: SPACE[1],
          }}
        >
          <View
            role="button"
            testID={`sidebar-project-collapse-${proj().id}`}
            onPress={() => {
              if (dragSession()) return;
              closeContextMenu();
              toggleProjectExpanded(proj());
            }}
            onContextMenu={(e) => popupBotMenu(proj().id, e.pagePosition)}
            onMouseEnter={() => projHovered.set(true)}
            onMouseLeave={() => projHovered.set(false)}
            style={{
              ...HOVER_TRANSITION,
              flex: 1,
              minWidth: 0,
              flexDirection: "row",
              alignItems: "center",
              cursor: "pointer",
            }}
          >
            {renderProjectCardHeaderInner(proj, { isHovered: projHovered })}
          </View>

          <View
            role="button"
            testID={`sidebar-project-add-agent-${proj().id}`}
            accessibilityLabel={t(store.locale(), "sidebar.addAgentTooltip")}
            tooltip={
              <Tooltip
                placement="bottom"
                offset={6}
                delay={180}
                style={{
                  ...floatingSurfaceStyle(props.palette()),
                  borderRadius: props.palette().radius.sm,
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                }}
              >
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(12),
                    color: props.palette().textPrimary,
                  }}
                >
                  {t(store.locale(), "sidebar.addAgentTooltip")}
                </Text>
              </Tooltip>
            }
            onPress={(e) => {
              (e as unknown as { stopPropagation?: () => void })?.stopPropagation?.();
              closeContextMenu();
              props.onOpenNewAgent?.(proj().id);
            }}
            onMouseEnter={() => projAddHovered.set(true)}
            onMouseLeave={() => projAddHovered.set(false)}
            style={{
              ...HOVER_TRANSITION,
              width: SHELL_METRICS.microButtonSize,
              height: SHELL_METRICS.microButtonSize,
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            <SolarIcon
              name="plus"
              size={12}
              color={
                projAddHovered()
                  ? props.palette().sidebarIsDark
                    ? "#FFFFFF"
                    : props.palette().textPrimary
                  : props.palette().sidebarTextMuted
              }
            />
          </View>
        </View>

        {/* Project Card Body: Sub-Agent Cards */}
        <LazyCollapsible
          open={() => expanded()}
          overflowVisibleWhenOpen
          content={() => (
            <View
              testID={`sidebar-project-body-${proj().id}`}
              style={{
                paddingHorizontal: 0,
                paddingTop: 0,
                paddingBottom: 0,
                gap: 0,
              }}
            >
              <If
                when={agents().length > 0}
                else={
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(11),
                      color: props.palette().sidebarTextMuted,
                      paddingHorizontal: SPACE[3],
                      paddingVertical: SPACE[2],
                    }}
                  >
                    {t(store.locale(), "v2.briefingIdleProjectHint")}
                  </Text>
                }
              >
                {renderProjectAgentTiers(proj)}
              </If>
            </View>
          )}
        />
      </View>
    );
  };

  return (
    <View
      testID="left-sidebar-v2"
      style={{
        flex: 1,
        position: "relative",
        backgroundColor: props.palette().sidebarBg,
        flexDirection: "column",
      }}
    >
      {/* Light-mode right-edge theme-tinted 6px micro-shadow cast onto CenterStage (zero PushLayer);
          3-stop nonlinear decay prevents a harsh band, and the feathered cutout mask blends it smoothly at arc tips. */}
      <If when={props.palette().mode === "light"}>
        <View
          testID="sidebar-right-edge-shadow"
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            right: -SIDEBAR_RIGHT_EDGE_SHADOW_W,
            width: SIDEBAR_RIGHT_EDGE_SHADOW_W,
            backgroundImage: `linear-gradient(to right, ${hexToRgba(
              props.palette().sidebarBg,
              props.palette().sidebarIsDark ? 0.09 : 0.05,
            )} 0%, ${hexToRgba(props.palette().sidebarBg, 0.025)} 45%, ${hexToRgba(
              props.palette().sidebarBg,
              0,
            )} 100%)`,
            pointerEvents: "none",
          }}
        />
      </If>

      {/* =================================================================
          SHARED SLIDING CONCAVE CUTOUT BACKDROP (single floating layer)
          - Sits strictly beneath ANNA card & project list text/icons (`pointerEvents: "none"`).
          - Glides natively via `createMotion` (`translateY` + `opacity`), height snaps in 1 frame.
          - Clamps & fades cleanly at `<Scroll>` viewport bounds; never bleeds over ANNA or quota bar.
          ================================================================= */}
      <View
        testID="sidebar-active-cutout-backdrop"
        accessibilityLabel="sidebar-active-cutout-backdrop"
        accessibilityValue={{ text: cutoutAccessibilityValue() }}
        style={{
          position: "absolute",
          top: CUTOUT_ARC_SIZE,
          left: cutoutLeft(),
          right: 0,
          height: cutoutHeight(),
          borderTopLeftRadius: cutoutLeftRadius(),
          borderBottomLeftRadius: cutoutLeftRadius(),
          backgroundColor: props.palette().bgBase,
          opacity: cutoutMotion.opacity,
          transform: [{ translateY: cutoutMotion.translateY }],
          pointerEvents: "none",
        }}
      >
        {/* Light-mode feathered shadow eraser bridge: glides in 120FPS hardware lockstep with the cutout.
            Extends 8px past each arc tip with 12px top/bottom gradient end-caps so the right-edge shadow
            feathers softly out/in around the concave arcs instead of cutting off in a hard step (zero PushLayer). */}
        <If when={props.palette().mode === "light"}>
          <View
            testID="sidebar-active-cutout-shadow-mask"
            style={{
              position: "absolute",
              top: (cutoutShowTopArc() ? -CUTOUT_ARC_SIZE : 0) - SIDEBAR_SHADOW_MASK_OVERHANG,
              bottom: (cutoutShowBottomArc() ? -CUTOUT_ARC_SIZE : 0) - SIDEBAR_SHADOW_MASK_OVERHANG,
              right: -SIDEBAR_RIGHT_EDGE_SHADOW_W,
              width: SIDEBAR_RIGHT_EDGE_SHADOW_W,
              flexDirection: "column",
              pointerEvents: "none",
            }}
          >
            <View
              testID="sidebar-active-cutout-shadow-mask-top"
              style={{
                width: "100%",
                height: SIDEBAR_SHADOW_MASK_FEATHER_H,
                flexShrink: 1,
                backgroundImage: `linear-gradient(to bottom, ${hexToRgba(
                  props.palette().bgBase,
                  0,
                )} 0%, ${hexToRgba(props.palette().bgBase, 0.55)} 50%, ${hexToRgba(
                  props.palette().bgBase,
                  1,
                )} 100%)`,
                pointerEvents: "none",
              }}
            />
            <View
              testID="sidebar-active-cutout-shadow-mask-core"
              style={{
                flex: 1,
                width: "100%",
                backgroundColor: props.palette().bgBase,
                pointerEvents: "none",
              }}
            />
            <View
              testID="sidebar-active-cutout-shadow-mask-bottom"
              style={{
                width: "100%",
                height: SIDEBAR_SHADOW_MASK_FEATHER_H,
                flexShrink: 1,
                backgroundImage: `linear-gradient(to bottom, ${hexToRgba(
                  props.palette().bgBase,
                  1,
                )} 0%, ${hexToRgba(props.palette().bgBase, 0.55)} 50%, ${hexToRgba(
                  props.palette().bgBase,
                  0,
                )} 100%)`,
                pointerEvents: "none",
              }}
            />
          </View>
        </If>
        <Image
          testID="sidebar-active-cutout-top"
          src={cutoutArcTopSrc()}
          style={{
            position: "absolute",
            top: -CUTOUT_ARC_SIZE,
            right: 0,
            width: CUTOUT_ARC_SIZE,
            height: CUTOUT_ARC_SIZE + CUTOUT_ARC_OVERLAP,
            visibility: cutoutShowTopArc() ? "visible" : "hidden",
            pointerEvents: "none",
          }}
        />
        <Image
          testID="sidebar-active-cutout-bottom"
          src={cutoutArcBottomSrc()}
          style={{
            position: "absolute",
            bottom: -CUTOUT_ARC_SIZE,
            right: 0,
            width: CUTOUT_ARC_SIZE,
            height: CUTOUT_ARC_SIZE + CUTOUT_ARC_OVERLAP,
            visibility: cutoutShowBottomArc() ? "visible" : "hidden",
            pointerEvents: "none",
          }}
        />
      </View>

      {dragHeight > 0 ? (
        <View
          testID="sidebar-titlebar-drag"
          desktop={{ windowDrag: true }}
          style={{
            height: dragHeight,
            flexShrink: 0,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "flex-end",
            paddingLeft: SHELL_METRICS.macTrafficLightLeftInset,
            paddingRight: LAYOUT_SPACE.sidebarInset,
          }}
        >
          {props.onToggleTheme ? (
            <TopBarGlobalControls
              store={store}
              palette={props.palette}
              themeMode={props.themeMode}
              onToggleTheme={props.onToggleTheme}
              surface="sidebar"
            />
          ) : null}
        </View>
      ) : null}

      {/* =================================================================
          V2 SECTION 1: STREAMLINED PINNED ANNA MASTER CARD
          - Unselected: completely borderless & box-free directly on the rail background; pure text/icon hover brightening
          - Selected: shared sliding inverted corner cutout glides beneath this row seamlessly into CenterStage bgBase
          ================================================================= */}
      {(() => {
        const isAnnaHovered = () => annaCardHovered();
        const isAnnaDarkCutout = () =>
          props.palette().sidebarIsDark && props.palette().mode === "light" && isAnnaGlobalSelected();
        const isBriefingHovered = () => briefingHovered();
        const isPlusHovered = () => plusHovered();
        const annaActionIconColor = () =>
          isAnnaGlobalSelected()
            ? props.palette().textPrimary
            : props.palette().sidebarIsDark
              ? "#FFFFFF"
              : props.palette().textPrimary;
        return (
          <View
            role="button"
            testID="bot-global-anna"
            onLayout={(e) => {
              const y = e?.bounds?.origin?.y ?? dragHeight;
              if (Math.abs(y - annaOuterY) > 0.5) {
                annaOuterY = y;
                if (untracked(isAnnaGlobalSelected)) applyCutoutLayout("relayout");
              }
            }}
            onPress={() => {
              closeContextMenu();
              store.selectGlobalAnna();
            }}
            onContextMenu={(e) => popupBotMenu("anna", e.pagePosition)}
            style={{
              flexShrink: 0,
              paddingLeft: LAYOUT_SPACE.sidebarInset,
              paddingRight: 0,
              paddingTop: cardPaddingTop,
              paddingBottom: LAYOUT_SPACE.sidebarBlockGap,
              cursor: "pointer",
            }}
          >
            <View
              testID="sidebar-card-anna"
              onLayout={(e) => {
                const y = e?.bounds?.origin?.y ?? cardPaddingTop;
                const h = e?.bounds?.size?.height ?? SHELL_METRICS.annaCardMinHeight;
                if (Math.abs(y - annaCardY) > 0.5 || Math.abs(h - annaCardH) > 0.5) {
                  annaCardY = y;
                  annaCardH = h;
                  if (untracked(isAnnaGlobalSelected)) applyCutoutLayout("relayout");
                }
              }}
              onMouseEnter={() => annaCardHovered.set(true)}
              onMouseLeave={() => annaCardHovered.set(false)}
              style={{
                ...HOVER_TRANSITION,
                position: "relative",
                minHeight: SHELL_METRICS.annaCardMinHeight,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: LAYOUT_SPACE.inlineGroup,
                paddingLeft: LAYOUT_SPACE.heroCardPadLeft,
                paddingRight: LAYOUT_SPACE.heroCardPadRight + LAYOUT_SPACE.sidebarInset,
                paddingVertical: LAYOUT_SPACE.heroCardPadY,
                borderTopLeftRadius: cutoutLeftRadius(),
                borderBottomLeftRadius: cutoutLeftRadius(),
                borderWidth: 0,
                backgroundColor: "transparent",
              }}
            >
              {/* Left/Main ANNA Brand Lockup: Row 1 = enlarged ΛNИΛ (91×16) Blind Deboss + DEV Pill, Row 2 = TALK TO ME. (4px gap) */}
              <View
                style={{
                  flexDirection: "column",
                  alignItems: "flex-start",
                  justifyContent: "center",
                  gap: 4,
                  flex: 1,
                  minWidth: 0,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: LAYOUT_SPACE.inlineGroup }}>
                  <View
                    testID="sidebar-anna-wordmark-wrap"
                    style={{
                      ...HOVER_TRANSITION,
                      opacity: isAnnaGlobalSelected() || isAnnaHovered() ? 1 : 0.68,
                    }}
                  >
                    <AnnaBrandLogo
                      testID="sidebar-anna-wordmark"
                      active={() => annaCardRunningState().annaWordmarkSpinning}
                      themeMode={annaWordmarkThemeMode}
                      width={91}
                      height={16}
                      variant="deboss"
                      debossSurfaceColor={annaCardSurfaceColor}
                      debossFallbackColor={() => props.palette().sidebarBg}
                    />
                  </View>
                  <DevModeBadge store={store} palette={props.palette} testID="sidebar-dev-badge" />
                </View>
                <Text
                  testID="sidebar-anna-subtitle"
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11),
                    lineHeight: lh(12),
                    fontWeight: "500",
                    letterSpacing: 0.5,
                    color: isAnnaGlobalSelected()
                      ? props.palette().textMuted
                      : isAnnaHovered()
                        ? props.palette().sidebarIsDark
                          ? "#FFFFFF"
                          : props.palette().textPrimary
                        : props.palette().sidebarTextMuted,
                    numberOfLines: 1,
                  }}
                >
                  TALK TO ME.
                </Text>
              </View>

              {/* Right Group: Conditional Active Pulse + Sole RightPane Briefing Toggle + '+' Add Project */}
              <View style={{ flexDirection: "row", alignItems: "center", gap: LAYOUT_SPACE.inlineTight, flexShrink: 0 }}>
                <If when={annaCardRunningState().showWorkersPulse}>
                  <View
                    testID="sidebar-anna-pulse"
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: LAYOUT_SPACE.inlineTight,
                      flexShrink: 0,
                      marginRight: LAYOUT_SPACE.inlineGroup,
                    }}
                  >
                    <AnnaSpinner
                      size={12}
                      color={isAnnaDarkCutout() ? activeRowSpinnerColor() : brandSpinnerColor()}
                      testID="sidebar-anna-spinner"
                    />
                    <Text
                      testID="sidebar-anna-worker-count"
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(12),
                        fontWeight: "700",
                        color: isAnnaDarkCutout()
                          ? props.palette().textPrimary
                          : props.palette().sidebarTextPrimary,
                        fontVariant: ["tabular-nums"],
                      }}
                    >
                      {annaCardRunningState().runningWorkersCount}
                    </Text>
                  </View>
                </If>

                <View
                  role="button"
                  testID="sidebar-anna-briefing-toggle"
                  accessibilityLabel={
                    store.rightPaneOpen()
                      ? t(store.locale(), "v2.briefingCollapseTooltip")
                      : t(store.locale(), "v2.briefingExpandTooltip")
                  }
                  accessibilityState={{ selected: store.rightPaneOpen() }}
                  tooltip={
                    <Tooltip
                      placement="bottom"
                      offset={6}
                      delay={180}
                      style={{
                        ...floatingSurfaceStyle(props.palette()),
                        borderRadius: props.palette().radius.sm,
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                      }}
                    >
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(12),
                          color: props.palette().textPrimary,
                        }}
                      >
                        {store.rightPaneOpen()
                          ? t(store.locale(), "v2.briefingCollapseTooltip")
                          : t(store.locale(), "v2.briefingExpandTooltip")}
                      </Text>
                    </Tooltip>
                  }
                  onPress={() => {
                    closeContextMenu();
                    store.toggleOverviewPane();
                  }}
                  onMouseEnter={() => briefingHovered.set(true)}
                  onMouseLeave={() => briefingHovered.set(false)}
                  style={{
                    ...HOVER_TRANSITION,
                    width: 28,
                    height: 28,
                    borderRadius: props.palette().radius.md,
                    backgroundColor: "transparent",
                    opacity: isBriefingHovered() ? 1 : 0.62,
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                    flexShrink: 0,
                  }}
                >
                  <SolarIcon
                    name={store.rightPaneOpen() ? "briefing-filled" : "briefing"}
                    size={15}
                    color={annaActionIconColor()}
                  />
                </View>

                <View
                  ref={(el) => annaAddBtnRef.set(el)}
                  role="button"
                  testID="sidebar-new-project"
                  accessibilityLabel={t(store.locale(), "v2.addProjectTooltip")}
                  accessibilityState={{ expanded: addMenuOpen() }}
                  tooltip={
                    <Tooltip
                      placement="bottom"
                      offset={6}
                      delay={180}
                      style={{
                        ...floatingSurfaceStyle(props.palette()),
                        borderRadius: props.palette().radius.sm,
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                      }}
                    >
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(12),
                          color: props.palette().textPrimary,
                        }}
                      >
                        {t(store.locale(), "v2.addProjectTooltip")}
                      </Text>
                    </Tooltip>
                  }
                  onPress={() => {
                    closeContextMenu();
                    addMenuOpen.update((v) => !v);
                  }}
                  onMouseEnter={() => plusHovered.set(true)}
                  onMouseLeave={() => plusHovered.set(false)}
                  style={{
                    ...HOVER_TRANSITION,
                    width: 28,
                    height: 28,
                    borderRadius: props.palette().radius.md,
                    backgroundColor: "transparent",
                    opacity: isPlusHovered() ? 1 : 0.62,
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                    flexShrink: 0,
                  }}
                >
                  <SolarIcon
                    name="plus"
                    size={15}
                    color={annaActionIconColor()}
                  />
                </View>
              </View>
            </View>
          </View>
        );
      })()}

      {/* =================================================================
          V2 SECTION 2: CONDITIONAL PENDING DECISIONS PILL (0px when 0 pending!)
          ================================================================= */}
      <If when={store.allPendingDecisions().length > 0}>
        <View
          style={{
            flexShrink: 0,
            paddingHorizontal: LAYOUT_SPACE.sidebarInset,
            paddingBottom: LAYOUT_SPACE.sidebarBlockGap,
          }}
        >
          <View
            role="button"
            testID="sidebar-pending-decisions-pill"
            onPress={() => {
              closeContextMenu();
              store.selectGlobalAnna();
            }}
            hoverStyle={{ opacity: 0.9 }}
            style={{
              ...HOVER_TRANSITION,
              height: SHELL_METRICS.pendingPillHeight,
              minHeight: SHELL_METRICS.pendingPillHeight,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: LAYOUT_SPACE.cardPadX,
              backgroundColor: resolveSidebarSemanticColors(props.palette(), "warn").pillBg,
              borderWidth: 1,
              borderColor: resolveSidebarSemanticColors(props.palette(), "warn").pillBorder,
              borderRadius: props.palette().radius.md,
              cursor: "pointer",
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: LAYOUT_SPACE.inlineGroup, flex: 1, minWidth: 0 }}>
              <SolarIcon name="danger-triangle" size={14} color={resolveSidebarSemanticColors(props.palette(), "warn").fg} />
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(12),
                  fontWeight: "600",
                  color: resolveSidebarSemanticColors(props.palette(), "warn").fg,
                  numberOfLines: 1,
                }}
              >
                {t(store.locale(), "v2.pendingDecisionsPill", {
                  count: store.allPendingDecisions().length,
                })}
              </Text>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: LAYOUT_SPACE.inlineTight, flexShrink: 0 }}>
              <Text
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(11),
                  fontWeight: "700",
                  color: resolveSidebarSemanticColors(props.palette(), "warn").fg,
                }}
              >
                {t(store.locale(), "v2.pendingDecisionsAction")}
              </Text>
              <SolarIcon name="arrow-right" size={12} color={resolveSidebarSemanticColors(props.palette(), "warn").fg} />
            </View>
          </View>
        </View>
      </If>

      {/* =================================================================
          V2 SECTION 3: CLEAN PER-PROJECT & SUB-AGENT CARDS
          (Global task status & checklists live cleanly in the restored RightPane Briefing)
          ================================================================= */}
      <View
        testID="sidebar-briefing-panel"
        onLayout={(e) => {
          const y = e?.bounds?.origin?.y ?? 0;
          if (Math.abs(y - briefingPanelY) > 0.5) {
            briefingPanelY = y;
            if (untracked(activeCutoutTarget)?.kind === "agent") applyCutoutLayout("relayout");
          }
        }}
        style={{
          flex: 1,
          minHeight: 0,
          flexDirection: "column",
        }}
      >
        <Scroll {...glideScroll()}
          testID="sidebar-briefing-waterfall"
          onLayout={(e) => {
            const y = e?.bounds?.origin?.y ?? 0;
            const h = e?.bounds?.size?.height ?? 0;
            if (Math.abs(y - scrollViewportOffsetY) > 0.5 || Math.abs(h - scrollViewportH) > 0.5) {
              scrollViewportOffsetY = y;
              scrollViewportH = h;
              if (untracked(activeCutoutTarget)?.kind === "agent") applyCutoutLayout("relayout");
            }
          }}
          onScroll={(e) => {
            const nextY = Math.max(0, e?.offset?.y ?? 0);
            if (Math.abs(nextY - scrollOffsetY) > 0.25) {
              scrollOffsetY = nextY;
              if (untracked(activeCutoutTarget)?.kind === "agent") {
                applyCutoutLayout("scroll");
              }
            }
          }}
          style={{ flex: 1 }}
          contentStyle={{
            paddingLeft: SIDEBAR_CONTENT_AXIS_X,
            paddingRight: 0,
            paddingTop: SPACE[3],
            paddingBottom: SPACE[2],
            gap: LAYOUT_SPACE.cardStack,
          }}
        >
          {/* Flat Per-Project List (no redundant heading text; clean breathing gap below ANNA card) */}
          <View
            ref={(el) => {
              if (el) groupZoneRefs.set(UNGROUPED_SECTION_ID, el);
              else groupZoneRefs.delete(UNGROUPED_SECTION_ID);
            }}
            testID="sidebar-waterfall-projects"
            onLayout={(e) => {
              const y = e?.bounds?.origin?.y ?? SPACE[3];
              if (Math.abs(y - projectsListY) > 0.5) {
                projectsListY = y;
                if (untracked(activeCutoutTarget)?.kind === "agent") applyCutoutLayout("relayout");
              }
            }}
            style={{ gap: SIDEBAR_CARD_GAP }}
          >
            <Each of={flatSidebarProjects()} key={(p) => p.id}>
              {(projAccessor) => renderProjectCard(projAccessor, UNGROUPED_SECTION_ID)}
            </Each>
          </View>
        </Scroll>

        {/* Floating Collapsed-State Drag Ghost (100% visual parity with collapsed Project Card) */}
        <If when={dragSession()}>
          {(session) => {
            const ghostProj = () =>
              store.activeProjects().find((p) => p.id === session().projectId) ?? null;
            return (
              <If when={ghostProj()}>
                {(projAccessor) => (
                  <Overlay
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      right: 0,
                      bottom: 0,
                      pointerEvents: "none",
                    }}
                  >
                    <View
                      testID="sidebar-drag-ghost"
                      style={{
                        position: "absolute",
                        left: session().ghostX,
                        top: session().ghostY,
                        width: session().ghostWidth,
                        ...elevatedCardStyle(),
                        borderColor: props.palette().accent,
                        opacity: 0.94,
                        transform: [{ scale: 1.015 }],
                        boxShadow: props.palette().shadowPopover,
                        pointerEvents: "none",
                      }}
                    >
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          paddingHorizontal: 4,
                          paddingVertical: 4,
                        }}
                      >
                        {renderProjectCardHeaderInner(projAccessor, {
                          forceCollapsed: true,
                          isGhost: true,
                        })}
                      </View>
                    </View>
                  </Overlay>
                )}
              </If>
            );
          }}
        </If>
      </View>

      {/* =================================================================
          REMOTE NODES: Paired Cross-Machine Hosts (zero-footprint when unpaired)
          ================================================================= */}
      {(() => {
        const selectedRemotePeerId = computed<string | null>(() => {
          const centerId = store.activeRemotePeerCenterId();
          if (centerId) return centerId;
          if (!store.rightPaneOpen()) return null;
          const rv = store.rightView();
          return rv.kind === "remote_peer" ? rv.peerId : null;
        });
        const remotePeerPrefsBtnRefs = new Map<string, ViewRef>();
        const openRemotePeerPrefsMenu = (
          peer: RemotePeerDTO,
          at?: { x: number; y: number },
          options?: ContextMenuOptions,
        ) => {
          const loc = store.locale();
          const prefs = normalizeRemotePeerDisplayPrefs(peer.displayPrefs);
          const fallbackAnchor = {
            x: 12,
            y: Math.max(120, (windowSize().height || 900) - 96),
          };
          openContextMenu(
            [
              {
                testID: `sidebar-remote-peer-menu-only-main-${peer.id}`,
                label: t(loc, "remoteNodes.prefOnlyMainChatMenu"),
                icon: prefs.onlyMainChat ? "check" : "chat",
                onSelect: () => {
                  void store.updateRemotePeerPrefs(peer.id, {
                    onlyMainChat: !prefs.onlyMainChat,
                  });
                },
              },
              {
                testID: `sidebar-remote-peer-menu-merge-briefing-${peer.id}`,
                label: t(loc, "remoteNodes.prefMergeBriefingMenu"),
                icon: prefs.mergeBriefing ? "check" : "briefing",
                onSelect: () => {
                  void store.updateRemotePeerPrefs(peer.id, {
                    mergeBriefing: !prefs.mergeBriefing,
                  });
                },
              },
              { type: "separator", id: `remote-peer-sep-target-${peer.id}` },
              {
                testID: `sidebar-remote-peer-menu-target-right-${peer.id}`,
                label: t(loc, "remoteNodes.prefOpenInRightMenu"),
                icon: prefs.displayTarget === "right" ? "check" : "circle-outline",
                onSelect: () => {
                  void store.updateRemotePeerPrefs(peer.id, {
                    displayTarget: "right",
                  });
                },
              },
              {
                testID: `sidebar-remote-peer-menu-target-center-${peer.id}`,
                label: t(loc, "remoteNodes.prefOpenInCenterMenu"),
                icon: prefs.displayTarget === "center" ? "check" : "circle-outline",
                onSelect: () => {
                  void store.updateRemotePeerPrefs(peer.id, {
                    displayTarget: "center",
                  });
                },
              },
              { type: "separator", id: `remote-peer-sep-ping-${peer.id}` },
              {
                testID: `sidebar-remote-peer-menu-ping-${peer.id}`,
                label: t(loc, "remoteNodes.pingReconnectBtn"),
                icon: "refresh",
                onSelect: () => {
                  void store.pingRemotePeer(peer.id);
                },
              },
            ],
            at ?? fallbackAnchor,
            options,
          );
        };
        const openRemotePeerPrefsMenuFromButton = (peer: RemotePeerDTO, e?: PressEvent) => {
          const hasPointer = Boolean(
            e &&
              e.pagePosition &&
              Number.isFinite(e.pagePosition.x) &&
              Number.isFinite(e.pagePosition.y) &&
              (e.clickCount > 0 || e.pagePosition.x > 0 || e.pagePosition.y > 0),
          );
          if (hasPointer && e) {
            const localX = Number.isFinite(e.position?.x) ? e.position.x : 9;
            const localY = Number.isFinite(e.position?.y) ? e.position.y : 9;
            const anchorRect: ContextMenuAnchorRect = {
              x: e.pagePosition.x - localX,
              y: e.pagePosition.y - localY,
              width: 18,
              height: 18,
            };
            openRemotePeerPrefsMenu(peer, e.pagePosition, {
              anchorRect,
              placement: "top",
              align: "end",
            });
            return;
          }
          const btnRef = remotePeerPrefsBtnRefs.get(peer.id);
          if (btnRef) {
            void btnRef.measure().then((m) => {
              if (m) {
                const anchorRect: ContextMenuAnchorRect = {
                  x: m.pagePosition.x,
                  y: m.pagePosition.y,
                  width: m.bounds.size.width || 18,
                  height: m.bounds.size.height || 18,
                };
                openRemotePeerPrefsMenu(
                  peer,
                  { x: anchorRect.x + anchorRect.width, y: anchorRect.y },
                  { anchorRect, placement: "top", align: "end" },
                );
              } else {
                openRemotePeerPrefsMenu(peer, undefined, { placement: "top" });
              }
            });
            return;
          }
          openRemotePeerPrefsMenu(peer, undefined, { placement: "top" });
        };
        return (
          <If when={store.remotePeers().length > 0}>
            <View
              testID="sidebar-remote-nodes-section"
              style={{
                flexShrink: 0,
                paddingHorizontal: LAYOUT_SPACE.sidebarInset,
                paddingTop: 6,
                paddingBottom: 2,
                gap: 3,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingHorizontal: 6,
                  paddingBottom: 2,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                  <SolarIcon name="globe" size={11} color={props.palette().sidebarTextMuted} />
                  <Text
                    testID="sidebar-remote-nodes-title"
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(10.5),
                      fontWeight: "600",
                      color: props.palette().sidebarTextMuted,
                    }}
                  >
                    {t(store.locale(), "remoteNodes.sectionTitle")}
                  </Text>
                </View>
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(10),
                    color: props.palette().sidebarTextMuted,
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {String(store.remotePeers().length)}
                </Text>
              </View>

              <View style={{ gap: 2 }}>
                <Each of={store.remotePeers()} key={(p) => p.id}>
                  {(peerAcc) => {
                    const statusKind = () => resolveRemotePeerStatusKind(peerAcc().status);
                    const isSelected = () => selectedRemotePeerId() === peerAcc().id;
                    const dotColor = () => {
                      const kind = statusKind();
                      if (kind === "online") {
                        return resolveSidebarSemanticColors(props.palette(), "success").dot;
                      }
                      if (kind === "reconnecting") {
                        return resolveSidebarSemanticColors(props.palette(), "warn").dot;
                      }
                      return props.palette().sidebarTextMuted;
                    };
                    return (
                      <View
                        onContextMenu={(e) => {
                          openRemotePeerPrefsMenu(
                            peerAcc(),
                            {
                              x: e.pagePosition.x,
                              y: e.pagePosition.y,
                            },
                            { placement: "top" },
                          );
                        }}
                        hoverStyle={{ backgroundColor: props.palette().sidebarHover }}
                        style={{
                          ...HOVER_TRANSITION,
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 4,
                          paddingLeft: 8,
                          paddingRight: 4,
                          paddingVertical: 3,
                          borderRadius: props.palette().radius.sm,
                          backgroundColor: isSelected()
                            ? props.palette().sidebarHover
                            : "transparent",
                        }}
                      >
                        <View
                          role="button"
                          testID={`sidebar-remote-peer-${peerAcc().id}`}
                          accessibilityState={{ selected: isSelected() }}
                          onPress={() => store.openRemotePeerView(peerAcc().id)}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 6,
                            flex: 1,
                            minWidth: 0,
                            paddingVertical: 2,
                            cursor: "pointer",
                          }}
                        >
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                            <View
                              testID={`sidebar-remote-peer-dot-${peerAcc().id}`}
                              accessibilityValue={{ text: statusKind() }}
                              style={{
                                width: 7,
                                height: 7,
                                borderRadius: 3.5,
                                backgroundColor: dotColor(),
                                flexShrink: 0,
                              }}
                            />
                            <Text
                              testID={`sidebar-remote-peer-name-${peerAcc().id}`}
                              style={{
                                fontFamily: FONT_SANS,
                                fontSize: fs(11.5),
                                fontWeight: isSelected() ? "600" : "500",
                                color: isSelected()
                                  ? props.palette().sidebarTextPrimary
                                  : props.palette().sidebarTextSecondary,
                                numberOfLines: 1,
                                flex: 1,
                                minWidth: 0,
                              }}
                            >
                              {resolveRemotePeerDisplayName(peerAcc())}
                            </Text>
                          </View>
                          <Text
                            testID={`sidebar-remote-peer-meta-${peerAcc().id}`}
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(10),
                              color:
                                statusKind() === "reconnecting"
                                  ? resolveSidebarSemanticColors(props.palette(), "warn").fg
                                  : props.palette().sidebarTextMuted,
                              fontVariant: ["tabular-nums"],
                              flexShrink: 0,
                            }}
                          >
                            {formatRemotePeerSidebarMeta(peerAcc(), store.locale())}
                          </Text>
                        </View>
                        <View
                          ref={(el) => {
                            if (el) remotePeerPrefsBtnRefs.set(peerAcc().id, el);
                            else remotePeerPrefsBtnRefs.delete(peerAcc().id);
                          }}
                          role="button"
                          testID={`sidebar-remote-peer-prefs-btn-${peerAcc().id}`}
                          accessibilityLabel={t(store.locale(), "remoteNodes.prefsBtnA11y")}
                          onPress={(e) => openRemotePeerPrefsMenuFromButton(peerAcc(), e)}
                          hoverStyle={{ backgroundColor: props.palette().sidebarHover }}
                          style={{
                            ...HOVER_TRANSITION,
                            width: 18,
                            height: 18,
                            borderRadius: props.palette().radius.sm,
                            alignItems: "center",
                            justifyContent: "center",
                            cursor: "pointer",
                            flexShrink: 0,
                          }}
                        >
                          <SolarIcon name="more-horizontal" size={11} color={props.palette().sidebarTextMuted} />
                        </View>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </View>
          </If>
        );
      })()}

      {/* =================================================================
          FOOTER: FULL-WIDTH SINGLE-PROVIDER QUOTA BAR + AUTO 5s CAROUSEL
          - Fills 100% width with 1 active signed-in provider (Antigravity / Claude / Codex)
          - Auto-rotates every 5s when multiple signed-in providers are enabled
          - Clicking opens full anchored Overlay detail popover (filters out signed-out CLIs)
          ================================================================= */}
      {(() => {
        const claudeUsage = () => {
          const u = store.localUsage().claude;
          return u && u.available !== false ? u : undefined;
        };
        const codexUsage = () => {
          const u = store.localUsage().codex;
          return u && u.available !== false ? u : undefined;
        };
        const agyUsage = () => {
          if (store.settings().antigravityUsageQuotaEnabled === false) return undefined;
          const u = store.localUsage().antigravity;
          return u && u.available !== false ? u : undefined;
        };
        // Logged-in account (email) + subscription tier per CLI, from the provider's active account slot
        const acctView = (id: CliDriverId) =>
          resolveCliAccountView(store.settings().providers.find((p) => p.id === id));
        const claudeAcct = () => acctView("claude");
        const codexAcct = () => acctView("codex");
        const agyAcct = () => acctView("antigravity");
        const isCliInstalled = (id: CliDriverId) =>
          store.settings().providers.some((p) => p.id === id && p.enabled);
        const quotaDisplay = () => store.settings().quotaDisplay;
        const showClaudeInQuota = () =>
          shouldDisplayCliInQuotaPopover({
            id: "claude",
            acct: claudeAcct(),
            usage: claudeUsage(),
            enabled: isCliInstalled("claude"),
            quotaDisplay: quotaDisplay(),
          });
        const showCodexInQuota = () =>
          shouldDisplayCliInQuotaPopover({
            id: "codex",
            acct: codexAcct(),
            usage: codexUsage(),
            enabled: isCliInstalled("codex"),
            quotaDisplay: quotaDisplay(),
          });
        const showAgyInQuota = () =>
          shouldDisplayCliInQuotaPopover({
            id: "antigravity",
            acct: agyAcct(),
            usage: agyUsage(),
            enabled: isCliInstalled("antigravity"),
            quotaDisplay: quotaDisplay(),
          });
        const hasAnySignedInQuota = () =>
          showClaudeInQuota() || showCodexInQuota() || showAgyInQuota();
        const hasAnyUnfilteredQuota = () =>
          shouldDisplayCliInQuotaPopover({
            id: "claude",
            acct: claudeAcct(),
            usage: claudeUsage(),
            enabled: isCliInstalled("claude"),
          }) ||
          shouldDisplayCliInQuotaPopover({
            id: "codex",
            acct: codexAcct(),
            usage: codexUsage(),
            enabled: isCliInstalled("codex"),
          }) ||
          shouldDisplayCliInQuotaPopover({
            id: "antigravity",
            acct: agyAcct(),
            usage: agyUsage(),
            enabled: isCliInstalled("antigravity"),
          });
        const allQuotasHiddenByUser = () => !hasAnySignedInQuota() && hasAnyUnfilteredQuota();
        const activeQuotaCli = (): CliDriverId | null => {
          const list = safeQuotaProviders();
          if (list.length === 0) return null;
          return list[quotaCarouselIdx() % list.length] ?? null;
        };
        const isSliding = () => quotaSliding() && quotaPrevCli() !== null;

        const renderEmptyQuotaBarRow = () => (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: LAYOUT_SPACE.inlineGroup,
              flex: 1,
              minWidth: 0,
            }}
          >
            <If
              when={allQuotasHiddenByUser()}
              else={
                <View style={{ flexDirection: "row", alignItems: "center", gap: LAYOUT_SPACE.inlineGroup, flex: 1, minWidth: 0 }}>
                  <ProviderLogo id="claude" size={14} />
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(11),
                      color: props.palette().sidebarTextMuted,
                      numberOfLines: 1,
                    }}
                  >
                    {t(store.locale(), "quota.cliReadyCount", { count: store.enabledProviders().length })}
                  </Text>
                </View>
              }
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: LAYOUT_SPACE.inlineGroup, flex: 1, minWidth: 0 }}>
                <SolarIcon name="widget" size={13} color={props.palette().sidebarTextMuted} />
                <Text
                  testID="sidebar-quota-all-hidden-label"
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(11),
                    color: props.palette().sidebarTextMuted,
                    numberOfLines: 1,
                  }}
                >
                  {t(store.locale(), "quota.allHiddenBar")}
                </Text>
              </View>
            </If>
          </View>
        );

        const renderQuotaBarRow = (cliAccessor: () => CliDriverId, isCurrent = false) => {
          const filtered = () => {
            const cli = cliAccessor();
            const raw = store.localUsage()[cli];
            const usable = raw && raw.available !== false ? raw : undefined;
            return filterQuotaUsage(cli, usable, quotaDisplay());
          };
          const trackBg = () =>
            props.palette().sidebarIsDark ? DARK_RAIL_QUOTA_TRACK : props.palette().lineDefault;
          const barFillBg = (pct: number) =>
            remainingBarColor(pct, props.palette(), { onDarkRail: props.palette().sidebarIsDark });
          return (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: LAYOUT_SPACE.inlineGroup,
                flex: 1,
                minWidth: 0,
              }}
            >
              <ProviderLogo id={cliAccessor()} size={14} />
              <If
                when={filtered().hasVisibleTickerMetric}
                else={
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(11),
                      color: props.palette().sidebarTextMuted,
                      numberOfLines: 1,
                    }}
                  >
                    {t(store.locale(), "quota.cliReadyCount", { count: store.enabledProviders().length })}
                  </Text>
                }
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: LAYOUT_SPACE.inlineGroup, flex: 1, minWidth: 0 }}>
                  <If when={filtered().fiveHourRemainingPct !== null}>
                    <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: LAYOUT_SPACE.inlineTight, minWidth: 0 }}>
                      <View
                        testID={isCurrent ? "sidebar-quota-mini-track-5h" : undefined}
                        style={{
                          flex: 1,
                          height: 4,
                          backgroundColor: trackBg(),
                          borderRadius: props.palette().radius.pill,
                        }}
                      >
                        <View
                          testID={isCurrent ? "sidebar-quota-mini-fill-5h" : undefined}
                          style={{
                            borderRadius: props.palette().radius.pill,
                            width: `${filtered().fiveHourRemainingPct ?? 0}%`,
                            height: 4,
                            backgroundColor: barFillBg(filtered().fiveHourRemainingPct ?? 0),
                          }}
                        />
                      </View>
                      <Text
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: fs(11),
                          color: props.palette().sidebarTextSecondary,
                          fontVariant: ["tabular-nums"],
                        }}
                      >
                        {formatRemaining(filtered().fiveHourRemainingPct)} 5h
                      </Text>
                    </View>
                  </If>

                  <If when={filtered().weeklyRemainingPct !== null}>
                    <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: LAYOUT_SPACE.inlineTight, minWidth: 0 }}>
                      <View
                        testID={isCurrent ? "sidebar-quota-mini-track-wk" : undefined}
                        style={{
                          flex: 1,
                          height: 4,
                          backgroundColor: trackBg(),
                          borderRadius: props.palette().radius.pill,
                        }}
                      >
                        <View
                          testID={isCurrent ? "sidebar-quota-mini-fill-wk" : undefined}
                          style={{
                            borderRadius: props.palette().radius.pill,
                            width: `${filtered().weeklyRemainingPct ?? 0}%`,
                            height: 4,
                            backgroundColor: barFillBg(filtered().weeklyRemainingPct ?? 0),
                          }}
                        />
                      </View>
                      <Text
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: fs(11),
                          color: props.palette().sidebarTextMuted,
                          fontVariant: ["tabular-nums"],
                        }}
                      >
                        {formatRemaining(filtered().weeklyRemainingPct)} wk
                      </Text>
                    </View>
                  </If>

                  <If when={filtered().fallbackPrimaryBucket !== null}>
                    <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: LAYOUT_SPACE.inlineTight, minWidth: 0 }}>
                      <View
                        testID={isCurrent ? "sidebar-quota-mini-track-fallback" : undefined}
                        style={{
                          flex: 1,
                          height: 4,
                          backgroundColor: trackBg(),
                          borderRadius: props.palette().radius.pill,
                        }}
                      >
                        <View
                          testID={isCurrent ? "sidebar-quota-mini-fill-fallback" : undefined}
                          style={{
                            borderRadius: props.palette().radius.pill,
                            width: `${Math.max(0, Math.min(100, Math.round(filtered().fallbackPrimaryBucket?.remainingPct ?? 0)))}%`,
                            height: 4,
                            backgroundColor: barFillBg(
                              Math.max(0, Math.min(100, Math.round(filtered().fallbackPrimaryBucket?.remainingPct ?? 0))),
                            ),
                          }}
                        />
                      </View>
                      <Text
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: fs(11),
                          color: props.palette().sidebarTextSecondary,
                          fontVariant: ["tabular-nums"],
                          numberOfLines: 1,
                        }}
                      >
                        {formatRemaining(
                          filtered().fallbackPrimaryBucket
                            ? Math.max(0, Math.min(100, Math.round(filtered().fallbackPrimaryBucket!.remainingPct)))
                            : null,
                        )}
                      </Text>
                    </View>
                  </If>
                </View>
              </If>
            </View>
          );
        };

        const globalCheckedAt = () =>
          resolveLatestQuotaCheckedAt([
            showAgyInQuota() ? agyUsage() : undefined,
            showClaudeInQuota() ? claudeUsage() : undefined,
            showCodexInQuota() ? codexUsage() : undefined,
          ]);

        return (
          <View
            testID="sidebar-quota-footer"
            style={{
              flexShrink: 0,
              backgroundColor: props.palette().sidebarBg,
              paddingHorizontal: LAYOUT_SPACE.sidebarInset,
              paddingTop: LAYOUT_SPACE.sidebarBlockGap,
              paddingBottom: LAYOUT_SPACE.sidebarInset,
            }}
          >
            {/* Unified In-Place Expanding Quota Capsule (same width, upward native MeasuredReveal, zero PushLayer) */}
            <View
              ref={(el) => quotaCapsuleRef.set(el)}
              testID="sidebar-quota-capsule"
              style={{
                borderRadius: props.palette().radius.lg,
                boxShadow: props.palette().shadowCard,
                flexDirection: "column",
              }}
            >
              {/* Zero-paint outside-press sentinel mounted ONLY while expanded (0 idle listeners/layers when closed) */}
              <If when={quotaOpen() && Boolean(quotaCapsuleRef())}>
                <Overlay
                  anchor={quotaCapsuleRef()}
                  placement="top"
                  onPressOutside={() => quotaOpen.set(false)}
                  onCancel={() => quotaOpen.set(false)}
                  style={{ width: 0, height: 0, pointerEvents: "none" }}
                />
              </If>
              <MeasuredReveal open={quotaOpen} durationMs={220}>
                <View
                  testID="sidebar-quota-popover"
                  style={{
                    flexDirection: "column",
                    backgroundColor: props.palette().sidebarIsDark
                      ? "rgba(255, 255, 255, 0.06)"
                      : props.palette().bgSurface,
                    borderWidth: 1,
                    borderBottomWidth: 0,
                    borderColor: props.palette().sidebarIsDark
                      ? "rgba(255, 255, 255, 0.22)"
                      : props.palette().lineStrong,
                    borderTopLeftRadius: props.palette().radius.lg,
                    borderTopRightRadius: props.palette().radius.lg,
                    paddingHorizontal: SPACE[3],
                    paddingTop: SPACE[3],
                    paddingBottom: SPACE[2],
                    gap: SPACE[3],
                  }}
                >
                  {/* Antigravity Usage Detail — same-line CLI name + tier badge, NO personal email */}
                  <If when={showAgyInQuota()}>
                    <If
                      when={agyUsage()}
                      else={
                        <View
                          testID="quota-antigravity-notice"
                          style={{
                            flexDirection: "column",
                            gap: SPACE[2],
                          }}
                        >
                          <QuotaCardHeader
                            testID="quota-header-antigravity"
                            providerId="antigravity"
                            logoSize={14}
                            title="Antigravity"
                            titleFontSize={11.5}
                            tier={() => cliTierOf(agyAcct())}
                            tierTestID="quota-tier-antigravity"
                            palette={quotaSurfacePalette}
                          />
                          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: quotaSurfacePalette().textMuted, numberOfLines: 1 }}>
                            {store.settings().antigravityUsageQuotaEnabled === false
                              ? t(store.locale(), "settings.providersAntigravityQuotaOffHint")
                              : t(store.locale(), "settings.providersAntigravityNoPoll")}
                          </Text>
                        </View>
                      }
                    >
                      {(u) => {
                        const filtered = () => filterQuotaUsage("antigravity", u(), quotaDisplay());
                        return (
                          <View testID="quota-detail-antigravity" style={{ gap: SPACE[2] }}>
                            <QuotaCardHeader
                              testID="quota-header-antigravity"
                              providerId="antigravity"
                              logoSize={14}
                              title="Antigravity"
                              titleFontSize={11.5}
                              tier={() => cliTierOf(agyAcct())}
                              tierTestID="quota-tier-antigravity"
                              palette={quotaSurfacePalette}
                            />

                            <If
                              when={(u().buckets?.length ?? 0) > 0}
                              else={
                                <View style={{ gap: SPACE[3] }}>
                                  <If when={filtered().showFallback5h}>
                                    <View testID="quota-fallback-antigravity-5h" style={{ gap: SPACE[2] }}>
                                      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                                          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: quotaSurfacePalette().textSecondary, numberOfLines: 1, flexShrink: 0 }}>
                                            {t(store.locale(), "settings.providersUsage5h")}
                                          </Text>
                                          <If when={Boolean(u().fiveHourReset && u().fiveHourReset !== "—")}>
                                            <Text testID="quota-fallback-antigravity-5h-reset" style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: quotaSurfacePalette().textFaint, numberOfLines: 1, flexShrink: 1, minWidth: 0 }}>
                                              {t(store.locale(), "quota.resetIn", { reset: u().fiveHourReset })}
                                            </Text>
                                          </If>
                                        </View>
                                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: quotaSurfacePalette().textPrimary, fontVariant: ["tabular-nums"], flexShrink: 0 }}>
                                          {u().fiveHourSummary}
                                        </Text>
                                      </View>
                                      <RemainingBar remainingPct={() => remainingFromUsed(u().fiveHourPct)} palette={quotaSurfacePalette} />
                                    </View>
                                  </If>
                                  <If when={filtered().showFallbackWeekly}>
                                    <View testID="quota-fallback-antigravity-weekly" style={{ gap: SPACE[2] }}>
                                      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                                          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: quotaSurfacePalette().textSecondary, numberOfLines: 1, flexShrink: 0 }}>
                                            {t(store.locale(), "settings.providersUsageWeekly")}
                                          </Text>
                                          <If when={Boolean(u().weeklyReset && u().weeklyReset !== "—")}>
                                            <Text testID="quota-fallback-antigravity-weekly-reset" style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: quotaSurfacePalette().textFaint, numberOfLines: 1, flexShrink: 1, minWidth: 0 }}>
                                              {t(store.locale(), "quota.resetIn", { reset: u().weeklyReset })}
                                            </Text>
                                          </If>
                                        </View>
                                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: quotaSurfacePalette().textMuted, fontVariant: ["tabular-nums"], flexShrink: 0 }}>
                                          {u().weeklySummary}
                                        </Text>
                                      </View>
                                      <RemainingBar remainingPct={() => remainingFromUsed(u().weeklyPct)} palette={quotaSurfacePalette} />
                                    </View>
                                  </If>
                                </View>
                              }
                            >
                              <QuotaPoolsDetail
                                usage={u}
                                buckets={() => filtered().visibleBuckets}
                                palette={quotaSurfacePalette}
                                locale={store.locale}
                                testIDPrefix="quota-pool-antigravity"
                              />
                            </If>
                          </View>
                        );
                      }}
                    </If>
                  </If>

                  {/* Inset hairline divider */}
                  <If when={showAgyInQuota() && (showClaudeInQuota() || showCodexInQuota())}>
                    <View testID="quota-divider-antigravity" style={{ height: 1, backgroundColor: props.palette().sidebarLine }} />
                  </If>

                  {/* Claude Code Usage Detail */}
                  <If when={showClaudeInQuota()}>
                    <If
                      when={claudeUsage()}
                      else={
                        <View testID="quota-placeholder-claude" style={{ gap: SPACE[2] }}>
                          <QuotaCardHeader
                            testID="quota-header-claude"
                            providerId="claude"
                            logoSize={14}
                            title="Claude Code"
                            titleFontSize={11.5}
                            tier={() => cliTierOf(claudeAcct())}
                            tierTestID="quota-tier-claude"
                            palette={quotaSurfacePalette}
                          />
                          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: quotaSurfacePalette().textMuted }}>
                            {t(store.locale(), "quota.pendingPlaceholder")}
                          </Text>
                        </View>
                      }
                    >
                      {(u) => {
                        const filtered = () => filterQuotaUsage("claude", u(), quotaDisplay());
                        return (
                          <View testID="quota-detail-claude" style={{ gap: SPACE[2] }}>
                            <QuotaCardHeader
                              testID="quota-header-claude"
                              providerId="claude"
                              logoSize={14}
                              title="Claude Code"
                              titleFontSize={11.5}
                              tier={() => cliTierOf(claudeAcct())}
                              tierTestID="quota-tier-claude"
                              palette={quotaSurfacePalette}
                            />

                            <If
                              when={(u().buckets?.length ?? 0) > 0}
                              else={
                                <View style={{ gap: SPACE[3] }}>
                                  <If when={filtered().showFallback5h}>
                                    <View testID="quota-fallback-claude-5h" style={{ gap: SPACE[2] }}>
                                      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                                          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: quotaSurfacePalette().textSecondary, numberOfLines: 1, flexShrink: 0 }}>
                                            {t(store.locale(), "settings.providersUsage5h")}
                                          </Text>
                                          <If when={Boolean(u().fiveHourReset && u().fiveHourReset !== "—")}>
                                            <Text testID="quota-fallback-claude-5h-reset" style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: quotaSurfacePalette().textFaint, numberOfLines: 1, flexShrink: 1, minWidth: 0 }}>
                                              {t(store.locale(), "quota.resetIn", { reset: u().fiveHourReset })}
                                            </Text>
                                          </If>
                                        </View>
                                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: quotaSurfacePalette().textPrimary, fontVariant: ["tabular-nums"], flexShrink: 0 }}>
                                          {u().fiveHourSummary}
                                        </Text>
                                      </View>
                                      <RemainingBar remainingPct={() => remainingFromUsed(u().fiveHourPct)} palette={quotaSurfacePalette} />
                                    </View>
                                  </If>
                                  <If when={filtered().showFallbackWeekly}>
                                    <View testID="quota-fallback-claude-weekly" style={{ gap: SPACE[2] }}>
                                      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                                          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: quotaSurfacePalette().textSecondary, numberOfLines: 1, flexShrink: 0 }}>
                                            {t(store.locale(), "settings.providersUsageWeekly")}
                                          </Text>
                                          <If when={Boolean(u().weeklyReset && u().weeklyReset !== "—")}>
                                            <Text testID="quota-fallback-claude-weekly-reset" style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: quotaSurfacePalette().textFaint, numberOfLines: 1, flexShrink: 1, minWidth: 0 }}>
                                              {t(store.locale(), "quota.resetIn", { reset: u().weeklyReset })}
                                            </Text>
                                          </If>
                                        </View>
                                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: quotaSurfacePalette().textMuted, fontVariant: ["tabular-nums"], flexShrink: 0 }}>
                                          {u().weeklySummary}
                                        </Text>
                                      </View>
                                      <RemainingBar remainingPct={() => remainingFromUsed(u().weeklyPct)} palette={quotaSurfacePalette} />
                                    </View>
                                  </If>
                                </View>
                              }
                            >
                              <QuotaPoolsDetail
                                usage={u}
                                buckets={() => filtered().visibleBuckets}
                                palette={quotaSurfacePalette}
                                locale={store.locale}
                                testIDPrefix="quota-pool-claude"
                              />
                            </If>
                          </View>
                        );
                      }}
                    </If>
                  </If>

                  {/* Inset hairline divider between Claude and Codex */}
                  <If when={showClaudeInQuota() && showCodexInQuota()}>
                    <View testID="quota-divider-claude" style={{ height: 1, backgroundColor: props.palette().sidebarLine }} />
                  </If>

                  {/* Codex Usage Detail */}
                  <If when={showCodexInQuota()}>
                    <If
                      when={codexUsage()}
                      else={
                        <View testID="quota-placeholder-codex" style={{ gap: SPACE[2] }}>
                          <QuotaCardHeader
                            testID="quota-header-codex"
                            providerId="codex"
                            logoSize={14}
                            title="Codex"
                            titleFontSize={11.5}
                            tier={() => cliTierOf(codexAcct())}
                            tierTestID="quota-tier-codex"
                            palette={quotaSurfacePalette}
                          />
                          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: quotaSurfacePalette().textMuted }}>
                            {t(store.locale(), "quota.pendingPlaceholder")}
                          </Text>
                        </View>
                      }
                    >
                      {(u) => {
                        const filtered = () => filterQuotaUsage("codex", u(), quotaDisplay());
                        return (
                          <View testID="quota-detail-codex" style={{ gap: SPACE[2] }}>
                            <QuotaCardHeader
                              testID="quota-header-codex"
                              providerId="codex"
                              logoSize={14}
                              title="Codex"
                              titleFontSize={11.5}
                              tier={() => cliTierOf(codexAcct())}
                              tierTestID="quota-tier-codex"
                              palette={quotaSurfacePalette}
                            />

                            <If
                              when={(u().buckets?.length ?? 0) > 0}
                              else={
                                <View style={{ gap: SPACE[3] }}>
                                  <If when={filtered().showFallback5h}>
                                    <View testID="quota-fallback-codex-5h" style={{ gap: SPACE[2] }}>
                                      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                                          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: quotaSurfacePalette().textSecondary, numberOfLines: 1, flexShrink: 0 }}>
                                            {t(store.locale(), "settings.providersUsage5h")}
                                          </Text>
                                          <If when={Boolean(u().fiveHourReset && u().fiveHourReset !== "—")}>
                                            <Text testID="quota-fallback-codex-5h-reset" style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: quotaSurfacePalette().textFaint, numberOfLines: 1, flexShrink: 1, minWidth: 0 }}>
                                              {t(store.locale(), "quota.resetIn", { reset: u().fiveHourReset })}
                                            </Text>
                                          </If>
                                        </View>
                                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: quotaSurfacePalette().textPrimary, fontVariant: ["tabular-nums"], flexShrink: 0 }}>
                                          {u().fiveHourSummary}
                                        </Text>
                                      </View>
                                      <RemainingBar remainingPct={() => remainingFromUsed(u().fiveHourPct)} palette={quotaSurfacePalette} />
                                    </View>
                                  </If>
                                  <If when={filtered().showFallbackWeekly}>
                                    <View testID="quota-fallback-codex-weekly" style={{ gap: SPACE[2] }}>
                                      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                                          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: quotaSurfacePalette().textSecondary, numberOfLines: 1, flexShrink: 0 }}>
                                            {t(store.locale(), "settings.providersUsageWeekly")}
                                          </Text>
                                          <If when={Boolean(u().weeklyReset && u().weeklyReset !== "—")}>
                                            <Text testID="quota-fallback-codex-weekly-reset" style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: quotaSurfacePalette().textFaint, numberOfLines: 1, flexShrink: 1, minWidth: 0 }}>
                                              {t(store.locale(), "quota.resetIn", { reset: u().weeklyReset })}
                                            </Text>
                                          </If>
                                        </View>
                                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: quotaSurfacePalette().textMuted, fontVariant: ["tabular-nums"], flexShrink: 0 }}>
                                          {u().weeklySummary}
                                        </Text>
                                      </View>
                                      <RemainingBar remainingPct={() => remainingFromUsed(u().weeklyPct)} palette={quotaSurfacePalette} />
                                    </View>
                                  </If>
                                </View>
                              }
                            >
                              <QuotaPoolsDetail
                                usage={u}
                                buckets={() => filtered().visibleBuckets}
                                palette={quotaSurfacePalette}
                                locale={store.locale}
                                testIDPrefix="quota-pool-codex"
                              />
                            </If>
                          </View>
                        );
                      }}
                    </If>
                  </If>

                  <If when={!hasAnySignedInQuota()}>
                    <If
                      when={allQuotasHiddenByUser()}
                      else={
                        <View
                          testID="quota-empty-signed-in"
                          style={{
                            paddingVertical: SPACE[2],
                            alignItems: "center",
                          }}
                        >
                          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: quotaSurfacePalette().textMuted }}>
                            {t(store.locale(), "quota.emptySignedIn")}
                          </Text>
                        </View>
                      }
                    >
                      <View
                        testID="quota-empty-all-hidden"
                        style={{
                          paddingVertical: SPACE[2],
                          alignItems: "center",
                          gap: SPACE[2],
                        }}
                      >
                        <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: quotaSurfacePalette().textMuted }}>
                          {t(store.locale(), "quota.allHiddenTitle")}
                        </Text>
                        <View
                          role="button"
                          testID="quota-open-settings-btn"
                          onPress={() => {
                            quotaOpen.set(false);
                            store.openSettingsTab("providers");
                          }}
                          hoverStyle={{ backgroundColor: props.palette().sidebarHover }}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 5,
                            paddingHorizontal: 10,
                            paddingVertical: 4,
                            borderRadius: props.palette().radius.pill,
                            backgroundColor: props.palette().sidebarHover,
                            cursor: "pointer",
                          }}
                        >
                          <SolarIcon name="settings" size={12} color={quotaSurfacePalette().textPrimary} />
                          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: quotaSurfacePalette().textPrimary }}>
                            {t(store.locale(), "quota.allHiddenAction")}
                          </Text>
                        </View>
                      </View>
                    </If>
                  </If>

                  {/* Bottom-most Global Timestamp + Global Refresh Row (single row: `22:25:46  ↻ 刷新`) */}
                  <If when={hasAnySignedInQuota()}>
                    <View
                      testID="quota-global-footer"
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "flex-end",
                        gap: SPACE[2],
                        paddingTop: SPACE[2],
                        borderTopWidth: 1,
                        borderTopColor: props.palette().sidebarLine,
                      }}
                    >
                      <If when={globalCheckedAt()}>
                        {(ts) => (
                          <Text
                            testID="quota-global-checked-at"
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(10.5),
                              lineHeight: lh(14),
                              color: quotaSurfacePalette().textMuted,
                              fontVariant: ["tabular-nums"],
                            }}
                          >
                            {ts()}
                          </Text>
                        )}
                      </If>
                      {(() => {
                        const refreshFg = () =>
                          resolveQuotaRefreshForeground(props.palette(), {
                            hovered: quotaRefreshHovered(),
                            refreshing: store.usageRefreshing(),
                          });
                        return (
                          <View
                            role="button"
                            testID="quota-refresh-btn"
                            accessibilityLabel={t(store.locale(), "quota.refreshBtn")}
                            onMouseEnter={() => quotaRefreshHovered.set(true)}
                            onMouseLeave={() => quotaRefreshHovered.set(false)}
                            onPress={() => store.refreshLocalUsage(undefined, true)}
                            hoverStyle={{ backgroundColor: props.palette().sidebarHover }}
                            style={{
                              ...HOVER_TRANSITION,
                              flexDirection: "row",
                              alignItems: "center",
                              gap: SPACE[1],
                              paddingHorizontal: 8,
                              paddingVertical: 3,
                              borderRadius: props.palette().radius.pill,
                              cursor: "pointer",
                              opacity: store.usageRefreshing()
                                ? props.palette().sidebarIsDark
                                  ? 0.88
                                  : 0.72
                                : 1,
                            }}
                          >
                            <SolarIcon name="refresh" size={11} color={refreshFg()} />
                            <Text
                              testID="quota-refresh-btn-label"
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(10.5),
                                lineHeight: lh(14),
                                color: refreshFg(),
                              }}
                            >
                              {t(store.locale(), "quota.refreshBtn")}
                            </Text>
                          </View>
                        );
                      })()}
                    </View>
                  </If>
                </View>
              </MeasuredReveal>

              {/* Compact Bottom Ticker Trigger Row (clicking smoothly expands/collapses upward in place) */}
              <View
                ref={(el) => quotaBarRef.set(el)}
                role="button"
                testID="sidebar-quota-bar"
                accessibilityLabel={t(store.locale(), "quota.barA11y")}
                accessibilityValue={{ text: activeQuotaCli() ?? "none" }}
                accessibilityState={{ expanded: quotaOpen() }}
                onPress={() => quotaOpen.update((v) => !v)}
                hoverStyle={{ backgroundColor: props.palette().sidebarHover }}
                style={{
                  ...HOVER_TRANSITION,
                  height: SHELL_METRICS.quotaCardHeight,
                  minHeight: SHELL_METRICS.quotaCardHeight,
                  backgroundColor: props.palette().sidebarIsDark
                    ? "rgba(255, 255, 255, 0.06)"
                    : props.palette().bgSurface,
                  borderWidth: 1,
                  borderColor: quotaOpen()
                    ? props.palette().sidebarIsDark
                      ? "rgba(255, 255, 255, 0.22)"
                      : props.palette().lineStrong
                    : props.palette().sidebarLine,
                  borderTopColor: props.palette().sidebarLine,
                  borderTopLeftRadius: quotaOpen() ? 0 : props.palette().radius.lg,
                  borderTopRightRadius: quotaOpen() ? 0 : props.palette().radius.lg,
                  borderBottomLeftRadius: props.palette().radius.lg,
                  borderBottomRightRadius: props.palette().radius.lg,
                  paddingHorizontal: LAYOUT_SPACE.cardPadX,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: SPACE[1],
                  cursor: "pointer",
                }}
              >
                <View
                  testID="sidebar-quota-ticker-viewport"
                  style={{
                    position: "relative",
                    flex: 1,
                    minWidth: 0,
                    height: QUOTA_TICKER_HEIGHT,
                    overflow: "hidden",
                  }}
                >
                  <If when={isSliding() ? quotaPrevCli() : null}>
                    {(prevCli) => (
                      <View
                        testID="sidebar-quota-ticker-outgoing"
                        style={{
                          position: "absolute",
                          top: 0,
                          left: 0,
                          right: 0,
                          height: QUOTA_TICKER_HEIGHT,
                          flexDirection: "row",
                          alignItems: "center",
                          transform: [{ translateY: quotaOutgoingY }],
                        }}
                      >
                        {renderQuotaBarRow(prevCli)}
                      </View>
                    )}
                  </If>
                  <View
                    testID="sidebar-quota-ticker-current"
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      right: 0,
                      height: QUOTA_TICKER_HEIGHT,
                      flexDirection: "row",
                      alignItems: "center",
                      transform: [{ translateY: quotaIncomingY }],
                    }}
                  >
                    <If when={activeQuotaCli()} else={renderEmptyQuotaBarRow()}>
                      {(cli) => renderQuotaBarRow(cli, true)}
                    </If>
                  </View>
                </View>
                <SolarIcon
                  name={quotaOpen() ? "chevron-down" : "chevron-up"}
                  size={12}
                  color={props.palette().sidebarTextMuted}
                />
              </View>
            </View>
          </View>
        );
      })()}

      {/* ANNA Card '+' Anchored Dropdown Menu (New Project + New Group) */}
      <If when={addMenuOpen()}>
        <Overlay
          anchor={annaAddBtnRef()}
          placement="bottom"
          align="end"
          offset={6}
          onPressOutside={() => addMenuOpen.set(false)}
          onCancel={() => addMenuOpen.set(false)}
        >
          <View
            testID="sidebar-add-menu"
            style={{
              ...floatingSurfaceStyle(props.palette()),
              minWidth: 152,
              borderRadius: props.palette().radius.md,
              paddingVertical: 0,
              paddingHorizontal: 0,
              gap: 0,
            }}
          >
            <View
              role="button"
              testID="sidebar-add-menu-new-project"
              onPress={() => {
                addMenuOpen.set(false);
                props.onOpenNewProject();
              }}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                ...HOVER_TRANSITION,
                flexDirection: "row",
                alignItems: "center",
                gap: SPACE[2],
                paddingHorizontal: 12,
                paddingVertical: 8,
                borderTopLeftRadius: Math.max(0, props.palette().radius.md - 1),
                borderTopRightRadius: Math.max(0, props.palette().radius.md - 1),
                cursor: "pointer",
              }}
            >
              <SolarIcon name="folder" size={14} color={props.palette().textPrimary} />
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(12),
                  fontWeight: "500",
                  color: props.palette().textPrimary,
                }}
              >
                {t(store.locale(), "v2.addMenuNewProject")}
              </Text>
            </View>

            <View
              role="button"
              testID="sidebar-add-menu-new-group"
              onPress={() => {
                addMenuOpen.set(false);
                startCreateGroup();
              }}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                ...HOVER_TRANSITION,
                flexDirection: "row",
                alignItems: "center",
                gap: SPACE[2],
                paddingHorizontal: 12,
                paddingVertical: 8,
                borderBottomLeftRadius: Math.max(0, props.palette().radius.md - 1),
                borderBottomRightRadius: Math.max(0, props.palette().radius.md - 1),
                cursor: "pointer",
              }}
            >
              <SolarIcon name="folder-tree" size={14} color={props.palette().textPrimary} />
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(12),
                  fontWeight: "500",
                  color: props.palette().textPrimary,
                }}
              >
                {t(store.locale(), "v2.addMenuNewGroup")}
              </Text>
            </View>
          </View>
        </Overlay>
      </If>

      {/* Delete Group Confirmation Dialog (safely moves contained projects to bottom Ungrouped) */}
      <If when={pendingDeleteGroup() !== null}>
        {() => {
          const pending = () => pendingDeleteGroup()!;
          return (
            <Dialog
              animation="fade"
              onCancel={() => pendingDeleteGroup.set(null)}
              backdropStyle={{ backgroundColor: props.palette().bgBackdrop }}
              style={{
                position: "absolute",
                top: 0,
                right: 0,
                bottom: 0,
                left: 0,
                width: "100%",
                height: "100%",
                alignItems: "center",
                justifyContent: "center",
                padding: SPACE[4],
              }}
            >
              <View
                testID="sidebar-delete-group-dialog"
                style={{
                  ...floatingSurfaceStyle(props.palette()),
                  width: 340,
                  maxWidth: "100%",
                  borderRadius: props.palette().radius.lg,
                  padding: SPACE[4],
                  gap: SPACE[3],
                }}
              >
                <View style={{ gap: SPACE[1] }}>
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(14),
                      fontWeight: "700",
                      color: props.palette().textPrimary,
                    }}
                  >
                    {t(store.locale(), "sidebar.groupDeleteConfirmTitle", {
                      name: pending().group.name,
                    })}
                  </Text>
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(12),
                      lineHeight: lh(18),
                      color: props.palette().textSecondary,
                    }}
                  >
                    {pending().projectCount > 0
                      ? t(store.locale(), "sidebar.groupDeleteConfirmDesc", {
                          count: pending().projectCount,
                        })
                      : t(store.locale(), "sidebar.groupDeleteConfirmEmptyDesc")}
                  </Text>
                </View>

                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "flex-end",
                    gap: SPACE[2],
                  }}
                >
                  <View
                    role="button"
                    testID="sidebar-delete-group-cancel"
                    onPress={() => pendingDeleteGroup.set(null)}
                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                    style={{
                      ...HOVER_TRANSITION,
                      height: 30,
                      paddingHorizontal: SPACE[3],
                      borderRadius: props.palette().radius.sm,
                      borderWidth: 1,
                      borderColor: props.palette().lineDefault,
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: "pointer",
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(12),
                        fontWeight: "500",
                        color: props.palette().textSecondary,
                      }}
                    >
                      {t(store.locale(), "common.cancel")}
                    </Text>
                  </View>

                  <View
                    role="button"
                    testID="sidebar-delete-group-confirm"
                    onPress={confirmPendingDeleteGroup}
                    hoverStyle={{ opacity: 0.9 }}
                    style={{
                      ...HOVER_TRANSITION,
                      height: 30,
                      paddingHorizontal: SPACE[3],
                      borderRadius: props.palette().radius.sm,
                      backgroundColor: props.palette().red,
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: "pointer",
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(12),
                        fontWeight: "600",
                        color: "#FFFFFF",
                      }}
                    >
                      {t(store.locale(), "sidebar.groupDeleteConfirmBtn")}
                    </Text>
                  </View>
                </View>
              </View>
            </Dialog>
          );
        }}
      </If>
    </View>
  );
}
