/**
 * Visual Review V2 Launcher Modal (`visualReview.*`).
 *
 * V2 Highlights:
 * - Project-first auto-discovery right on open (live local dev servers, NSH apps with `nsh.json`,
 *   and static / `nsh --target web` / `dist` directories) with interactive project switcher.
 * - One-click local browser launch (with draggable edge-snapping pin capsule) AND one-click
 *   NSH independent hot-reload preview (`native` desktop window or `web` browser-proxied dev server).
 * - Clean manual target entry supporting Local Web URL, Static Folder, and NSH Hot Preview.
 *
 * Guardrails:
 * - Mounted lazily ONLY when open (0 hidden nodes when closed).
 * - Zero `borderRadius` + `overflow: "hidden"` on the same style object (0 PushLayer).
 * - Zero JS `requestAnimationFrame`; uses `glideScroll()` on scrollable lists.
 * - Never unwraps `<Each>` item accessors at the top of callback bodies.
 */
import {
  Clipboard,
  computed,
  effect,
  keymap,
  openUrl,
  Scroll,
  signal,
  Text,
  untracked,
  View,
  type ScrollRef,
  type WheelEvent,
} from "nsh";
import { Input } from "nsh/base";
import type { AnnaStore } from "../client/annaClient";
import type { Project, TaskCardRecord } from "../client/types";
import {
  validateVisualReviewFormInput,
  type VisualReviewDiscoveredTargetDTO,
  type VisualReviewDiscoveredTargetKind,
  type VisualReviewNshMode,
  type VisualReviewSessionDTO,
  type VisualReviewTargetKind,
} from "../client/visualReviewStore";
import { t, type Locale } from "../i18n";
import { glideScroll } from "../theme/glideScroll";
import { HOVER_TRANSITION, isAppMotionReduced } from "../theme/motion";
import { FONT_MONO, FONT_SANS, fs, lh, type NordPalette } from "../theme/nord";
import { statusBadgeBoxStyle, statusBadgeTextStyle } from "./Badge";
import { computeHorizontalWheelScrollTarget } from "./BriefingV2Board";
import { structuralActionButtonStyle } from "./Button";
import { SolarIcon } from "./Icons";

export interface VisualReviewModalProps {
  store: AnnaStore;
  palette: () => NordPalette;
  locale: () => Locale;
  onClose: () => void;
}

const ACTIVE_TASK_CARD_STATUSES = new Set<TaskCardRecord["status"]>([
  "running",
  "blocked",
  "waiting",
  "review",
]);

function targetKindBadgeKey(kind: VisualReviewDiscoveredTargetKind) {
  if (kind === "live_url") return "visualReview.targetKindLiveUrl" as const;
  if (kind === "nsh_app") return "visualReview.targetKindNshApp" as const;
  if (kind === "nsh_web") return "visualReview.targetKindNshWeb" as const;
  if (kind === "dist") return "visualReview.targetKindDist" as const;
  return "visualReview.targetKindStatic" as const;
}

function targetKindIcon(kind: VisualReviewDiscoveredTargetKind) {
  if (kind === "live_url") return "globe" as const;
  if (kind === "nsh_app") return "bolt" as const;
  return "folder" as const;
}

function sanitizeTestIdPart(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "root";
}

function targetUniqueKey(item: VisualReviewDiscoveredTargetDTO): string {
  return `${item.kind}:${item.targetUrl ?? item.dirPath}:${item.relativePath}`;
}

export function VisualReviewModal(props: VisualReviewModalProps) {
  const { store } = props;

  // Initial project context (agent's project > briefing filter > active project > first project)
  const resolveDefaultProjectId = (): string | null => {
    const allProjects = store.projects();
    if (store.talkLevel() === "agent") {
      const p = store.activeProject();
      if (p.id.trim()) return p.id.trim();
    }
    const filterPid = store.briefingProjectFilter()?.trim();
    if (filterPid && allProjects.some((p) => p.id === filterPid)) {
      return filterPid;
    }
    const active = store.activeProject();
    if (active.id.trim()) return active.id.trim();
    return allProjects[0]?.id?.trim() || null;
  };

  const selectedProjectId = signal<string | null>(untracked(resolveDefaultProjectId));

  const currentProject = computed<Project | null>(() => {
    const pid = selectedProjectId();
    const all = store.projects();
    if (pid) {
      const hit = all.find((p) => p.id === pid);
      if (hit) return hit;
    }
    const fallback = store.activeProject();
    return fallback.id.trim() ? fallback : null;
  });

  const currentProjectId = computed(() => currentProject()?.id?.trim() || null);
  const currentProjectName = computed(() => currentProject()?.name?.trim() || null);

  // Resolve optional active task card for binding
  const activeTaskCard = computed<TaskCardRecord | null>(() => {
    const cards = store.taskCards();
    if (cards.length === 0) return null;
    if (store.talkLevel() === "agent") {
      const aid = store.activeAgent().id.trim();
      if (aid) {
        const agentCards = cards
          .filter((c) => c.subAgentId === aid && ACTIVE_TASK_CARD_STATUSES.has(c.status))
          .sort((a, b) => b.updatedAt - a.updatedAt);
        if (agentCards[0]) return agentCards[0];
      }
    }
    const pid = currentProjectId();
    if (!pid) return null;
    const projCards = cards
      .filter((c) => c.projectId === pid && ACTIVE_TASK_CARD_STATUSES.has(c.status))
      .sort((a, b) => b.updatedAt - a.updatedAt);
    return projCards[0] ?? null;
  });

  const targetKind = signal<VisualReviewTargetKind>("url");
  const urlInput = signal("http://127.0.0.1:4179");
  const dirInput = signal("");
  const nshDirInput = signal("");
  const nshMode = signal<VisualReviewNshMode>("native");
  const titleInput = signal("");
  const autoSend = signal(false);
  const bindTaskCard = signal<boolean>(
    untracked(() => store.talkLevel() === "agent" && Boolean(activeTaskCard())),
  );
  const sessionScope = signal<"project" | "all">(
    untracked(() => (currentProjectId() ? "project" : "all")),
  );
  const validationError = signal<string | null>(null);
  const lastOpenedSession = signal<VisualReviewSessionDTO | null>(null);
  const copiedSessionId = signal<string | null>(null);

  let dirManuallyEdited = false;
  let nshManuallyEdited = false;
  let lastDiscoveredPid: string | null = null;

  // Non-reactive horizontal wheel-scroll tracking for single-row project pills (0 signal commits).
  let projectScrollRef: ScrollRef | null = null;
  let projectViewportW = 0;
  let projectContentW = 0;
  let projectScrollX = 0;
  let projectWheelTargetX = 0;
  let projectWheelTargetAt = 0;

  const handleProjectSwitcherWheel = (e: WheelEvent) => {
    if (!projectScrollRef) return;
    const maxScrollX = Math.max(0, projectContentW - projectViewportW);
    const now = Date.now();
    const baseX = now - projectWheelTargetAt < 240 ? projectWheelTargetX : projectScrollX;
    const next = computeHorizontalWheelScrollTarget({
      currentX: baseX,
      maxScrollX,
      deltaX: e.delta.x,
      deltaY: e.delta.y,
      deltaMode: e.deltaMode,
    });
    if (!next) return;
    projectWheelTargetX = next.targetX;
    projectWheelTargetAt = now;
    projectScrollX = next.targetX;
    projectScrollRef.scrollTo({
      x: next.targetX,
      animated: next.animated && !isAppMotionReduced(),
    });
  };

  store.clearVisualReviewError();

  const runDiscoverTargets = async (pid: string) => {
    const res = await store.discoverVisualReviewTargets(pid);
    if (!dirManuallyEdited) {
      const firstStatic = res.targets.find(
        (item) => item.kind === "static" || item.kind === "dist" || item.kind === "nsh_web",
      );
      if (firstStatic && !untracked(dirInput).trim()) {
        dirInput.set(firstStatic.dirPath);
      }
    }
    if (!nshManuallyEdited) {
      const firstNsh = res.targets.find((item) => item.kind === "nsh_app");
      if (firstNsh && !untracked(nshDirInput).trim()) {
        nshDirInput.set(firstNsh.dirPath);
      }
    }
  };

  // V2: Immediately auto-discover project targets AND sync project-scoped sessions on open & project switch
  effect(() => {
    const pid = currentProjectId();
    if (!pid) {
      void store.listVisualReviewSessions();
      return;
    }
    void store.listVisualReviewSessions({ projectId: pid });
    if (lastDiscoveredPid === pid) return;
    lastDiscoveredPid = pid;
    void runDiscoverTargets(pid);
  });

  // Escape closes the modal cleanly
  effect(() =>
    keymap.bind(
      {
        escape: () => {
          props.onClose();
        },
      },
      { when: "always", overFocused: true },
    ),
  );

  const discoveredTargets = computed<VisualReviewDiscoveredTargetDTO[]>(() => {
    const pid = currentProjectId();
    if (!pid) return [];
    return store.visualReviewDiscoveredByProject()[pid] ?? [];
  });

  const allActiveSessions = computed(() => store.visualReviewSessions());

  const projectActiveSessions = computed(() => {
    const pid = currentProjectId();
    const all = allActiveSessions();
    if (!pid) return all;
    return all.filter((s) => s.projectId === pid);
  });

  const visibleSessions = computed(() => {
    if (sessionScope() === "project" && currentProjectId()) {
      return projectActiveSessions();
    }
    return allActiveSessions();
  });

  const otherProjectsSessionCount = computed(() =>
    Math.max(0, allActiveSessions().length - projectActiveSessions().length),
  );

  const combinedError = computed(() => validationError() || store.visualReviewError());

  const resolveTaskCardBinding = () => {
    const card = untracked(activeTaskCard);
    if (!card || !untracked(bindTaskCard)) return {};
    return {
      taskCardId: card.id,
      taskCardCode: card.code,
      taskCardTitle: card.title,
    };
  };

  const handleOpenAnnotator = async (override?: {
    targetUrl?: string;
    targetDir?: string;
    targetNshDir?: string;
    nshEntry?: string | null;
    nshMode?: VisualReviewNshMode;
    title?: string;
  }) => {
    validationError.set(null);
    store.clearVisualReviewError();

    const kind: VisualReviewTargetKind = override?.targetNshDir
      ? "nsh"
      : override?.targetDir
        ? "dir"
        : override?.targetUrl
          ? "url"
          : untracked(targetKind);
    const rawVal =
      override?.targetNshDir ??
      override?.targetDir ??
      override?.targetUrl ??
      (kind === "url"
        ? untracked(urlInput)
        : kind === "nsh"
          ? untracked(nshDirInput)
          : untracked(dirInput));

    const checked = validateVisualReviewFormInput(kind, rawVal);
    if (!checked.ok) {
      const loc = untracked(props.locale);
      if (checked.reason === "empty") {
        validationError.set(
          t(loc, kind === "url" ? "visualReview.errEmptyUrl" : "visualReview.errEmptyDir"),
        );
      } else if (checked.reason === "non_loopback") {
        validationError.set(t(loc, "visualReview.errNonLoopback"));
      } else {
        validationError.set(t(loc, "visualReview.errInvalidUrl"));
      }
      return;
    }

    const pid = untracked(currentProjectId);
    const pName = untracked(currentProjectName);
    const effectiveTitle = (override?.title ?? untracked(titleInput)).trim();
    const effectiveNshMode = override?.nshMode ?? untracked(nshMode);

    const session = await store.openVisualReview({
      ...(kind === "url"
        ? { targetUrl: checked.normalized, browserMode: "default" as const }
        : kind === "nsh"
          ? {
              targetNshDir: checked.normalized,
              ...(override?.nshEntry ? { nshEntry: override.nshEntry } : {}),
              nshMode: effectiveNshMode,
              ...(effectiveNshMode === "web" ? { browserMode: "default" as const } : {}),
            }
          : { targetDir: checked.normalized, browserMode: "default" as const }),
      ...(pid ? { projectId: pid } : {}),
      ...(pName ? { projectName: pName } : {}),
      ...resolveTaskCardBinding(),
      ...(effectiveTitle ? { title: effectiveTitle } : {}),
      openWindow: true,
      openBrowserApp: true,
      autoSendToConversation: untracked(autoSend),
    });
    if (session) {
      lastOpenedSession.set(session);
    }
  };

  const handleSelectDiscoveredTarget = (
    target: VisualReviewDiscoveredTargetDTO,
    launchModeOverride?: "fill" | "default" | "nsh_web",
  ) => {
    validationError.set(null);
    if (target.kind === "live_url" && target.targetUrl) {
      targetKind.set("url");
      urlInput.set(target.targetUrl);
    } else if (target.kind === "nsh_app") {
      nshManuallyEdited = true;
      targetKind.set("nsh");
      nshDirInput.set(target.dirPath);
      nshMode.set(launchModeOverride === "nsh_web" ? "web" : "native");
    } else {
      dirManuallyEdited = true;
      targetKind.set("dir");
      dirInput.set(target.dirPath);
    }
    if (!untracked(titleInput).trim() && target.suggestedTitle) {
      titleInput.set(target.suggestedTitle);
    }

    if (launchModeOverride === "fill" || untracked(store.visualReviewLoading)) {
      return;
    }

    const chosenTitle = untracked(titleInput).trim() || target.suggestedTitle;
    if (target.kind === "live_url" && target.targetUrl) {
      void handleOpenAnnotator({ targetUrl: target.targetUrl, title: chosenTitle });
    } else if (target.kind === "nsh_app") {
      void handleOpenAnnotator({
        targetNshDir: target.dirPath,
        nshEntry: target.entryFile ?? null,
        nshMode: launchModeOverride === "nsh_web" ? "web" : "native",
        title: chosenTitle,
      });
    } else {
      void handleOpenAnnotator({ targetDir: target.dirPath, title: chosenTitle });
    }
  };

  const handleReopenSession = async (sess: VisualReviewSessionDTO) => {
    const hasTarget = Boolean(sess.targetUrl || sess.targetDir || sess.targetNshDir);
    if (!hasTarget) {
      void openUrl(sess.proxyUrl);
      return;
    }
    const reopened = await store.openVisualReview({
      ...(sess.targetKind === "nsh" && sess.targetNshDir
        ? {
            targetNshDir: sess.targetNshDir,
            ...(sess.nshEntry ? { nshEntry: sess.nshEntry } : {}),
            ...(sess.nshMode ? { nshMode: sess.nshMode } : {}),
          }
        : sess.targetKind === "dir" && sess.targetDir
          ? { targetDir: sess.targetDir }
          : sess.targetUrl
            ? { targetUrl: sess.targetUrl }
            : {}),
      conversationKey: sess.conversationKey,
      ...(sess.projectId ? { projectId: sess.projectId } : {}),
      ...(sess.projectName ? { projectName: sess.projectName } : {}),
      ...(sess.subAgentId ? { subAgentId: sess.subAgentId } : {}),
      ...(sess.taskCardId ? { taskCardId: sess.taskCardId } : {}),
      ...(sess.taskCardCode ? { taskCardCode: sess.taskCardCode } : {}),
      ...(sess.taskCardTitle ? { taskCardTitle: sess.taskCardTitle } : {}),
      title: sess.title,
      openWindow: true,
      openBrowserApp: true,
      autoSendToConversation: sess.autoSendToConversation,
    });
    if (
      (sess.targetKind !== "nsh" || sess.nshMode === "web") &&
      (!reopened || !reopened.browserAppLaunched)
    ) {
      void openUrl(reopened?.proxyUrl ?? sess.proxyUrl);
    }
  };

  const handleCopyUrl = (sessionId: string, url: string) => {
    try {
      void Clipboard.write({ text: url });
      copiedSessionId.set(sessionId);
      setTimeout(() => {
        if (untracked(copiedSessionId) === sessionId) copiedSessionId.set(null);
      }, 1500);
    } catch {
      // ignore clipboard errors in headless mode
    }
  };

  return (
    <View
      testID="visual-review-modal-backdrop"
      onPress={() => props.onClose()}
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: "rgba(15, 18, 25, 0.52)",
        alignItems: "center",
        justifyContent: "center",
        padding: 20,
        zIndex: 40,
      }}
    >
      <View
        testID="visual-review-modal"
        onPress={() => {}}
        style={{
          width: "100%",
          maxWidth: 636,
          maxHeight: 740,
          backgroundColor: props.palette().bgFloatingPane,
          borderWidth: 1,
          borderColor: props.palette().lineDefault,
          borderRadius: props.palette().radius.lg,
          boxShadow: props.palette().shadowCard,
          padding: 0,
          gap: 0,
        }}
      >
        {/* Fixed Top Chrome: Header + Single-Row Horizontal Project Switcher */}
        <View
          testID="visual-review-top-chrome"
          style={{
            flexShrink: 0,
            paddingHorizontal: 20,
            paddingTop: 18,
            paddingBottom: 12,
            gap: 10,
            borderBottomWidth: 1,
            borderBottomColor: props.palette().lineSubtle,
          }}
        >
          {/* Header */}
          <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
            <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                <SolarIcon name="pin" size={16} color={props.palette().textSecondary} />
                <Text
                  testID="visual-review-modal-title"
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(15),
                    fontWeight: "700",
                    color: props.palette().textPrimary,
                  }}
                >
                  {t(props.locale(), "visualReview.modalTitle")}
                </Text>
                <If when={Boolean(currentProjectName())}>
                  <View
                    testID="visual-review-project-badge"
                    style={statusBadgeBoxStyle(props.palette(), "neutral", { compact: true })}
                  >
                    <Text
                      style={statusBadgeTextStyle(props.palette(), "neutral", { mono: true, compact: true })}
                    >
                      {t(props.locale(), "visualReview.currentProjectContext", {
                        name: currentProjectName() ?? "",
                      })}
                    </Text>
                  </View>
                </If>
              </View>
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(12),
                  lineHeight: lh(18),
                  color: props.palette().textMuted,
                }}
              >
                {t(props.locale(), "visualReview.modalSubtitle")}
              </Text>
            </View>
            <View
              role="button"
              testID="visual-review-modal-close"
              accessibilityLabel={t(props.locale(), "visualReview.closeModal")}
              onPress={() => props.onClose()}
              hoverStyle={{ backgroundColor: props.palette().bgHover, borderColor: props.palette().lineDefault }}
              style={{
                ...HOVER_TRANSITION,
                width: 28,
                height: 28,
                borderRadius: props.palette().radius.md,
                backgroundColor: props.palette().bgSurface,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
                flexShrink: 0,
              }}
            >
              <SolarIcon name="close" size={14} color={props.palette().textSecondary} />
            </View>
          </View>

          {/* Single-Row Horizontal Scrollable Project Switcher (never expands to multi-row or overlaps list) */}
          <If when={store.projects().length > 1}>
            <View
              testID="visual-review-project-switcher"
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                flexShrink: 0,
                height: 28,
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  fontWeight: "600",
                  color: props.palette().textMuted,
                  flexShrink: 0,
                }}
              >
                {t(props.locale(), "visualReview.projectSelectorLabel")}
              </Text>
              <View
                style={{
                  flex: 1,
                  minWidth: 0,
                  height: 28,
                  overflow: "hidden",
                  justifyContent: "center",
                }}
              >
                <Scroll
                  {...glideScroll()}
                  horizontal
                  scrollbar={false}
                  testID="visual-review-project-scroll"
                  ref={(el) => {
                    projectScrollRef = el;
                  }}
                  scrollEventThrottle={16}
                  onLayout={(ev) => {
                    const w = ev?.bounds?.size?.width ?? 0;
                    if (w > 0) projectViewportW = w;
                  }}
                  onScroll={(ev) => {
                    projectScrollX = ev.offset.x;
                    if (ev.size.width > 0) projectViewportW = ev.size.width;
                    if (ev.contentSize.width > 0) projectContentW = ev.contentSize.width;
                  }}
                  style={{ width: "100%", height: 28 }}
                  contentStyle={{
                    flexDirection: "row",
                    flexWrap: "nowrap",
                    alignItems: "center",
                    gap: 6,
                    paddingVertical: 1,
                    paddingRight: 4,
                  }}
                >
                  <View
                    onWheel={handleProjectSwitcherWheel}
                    onLayout={(ev) => {
                      const w = ev?.bounds?.size?.width ?? 0;
                      if (w > 0) projectContentW = w;
                    }}
                    style={{ flexDirection: "row", flexWrap: "nowrap", alignItems: "center", gap: 6 }}
                  >
                    <Each of={store.projects()} key={(p) => p.id}>
                      {(projAcc) => {
                        const isSelected = () => currentProjectId() === projAcc().id;
                        return (
                          <View
                            role="button"
                            testID={`visual-review-project-pill-${projAcc().id}`}
                            onPress={() => {
                              if (untracked(currentProjectId) === projAcc().id) return;
                              dirManuallyEdited = false;
                              nshManuallyEdited = false;
                              dirInput.set("");
                              nshDirInput.set("");
                              selectedProjectId.set(projAcc().id);
                            }}
                            hoverStyle={isSelected() ? undefined : { backgroundColor: props.palette().bgHover }}
                            style={{
                              ...HOVER_TRANSITION,
                              paddingHorizontal: 9,
                              paddingVertical: 3,
                              borderRadius: props.palette().radius.pill,
                              borderWidth: 1,
                              borderColor: isSelected()
                                ? props.palette().lineStrong
                                : props.palette().lineSubtle,
                              backgroundColor: isSelected()
                                ? props.palette().bgActive
                                : props.palette().bgSurface,
                              cursor: "pointer",
                              flexShrink: 0,
                            }}
                          >
                            <Text
                              style={{
                                fontFamily: FONT_SANS,
                                fontSize: fs(11),
                                fontWeight: isSelected() ? "600" : "400",
                                color: isSelected()
                                  ? props.palette().textPrimary
                                  : props.palette().textSecondary,
                                numberOfLines: 1,
                              }}
                            >
                              {projAcc().name}
                            </Text>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                </Scroll>
              </View>
            </View>
          </If>
        </View>

        {/* Scrollable Middle Body (flexShrink: 1 + minHeight: 0 guarantees zero top-row clipping) */}
        <Scroll
          {...glideScroll()}
          testID="visual-review-body-scroll"
          style={{ flexShrink: 1, minHeight: 0, maxHeight: 540 }}
          contentStyle={{ paddingHorizontal: 20, paddingTop: 14, paddingBottom: 16, gap: 14 }}
        >
          {/* V2 Project Auto-Discovery Section (immediately visible unclipped from first row) */}
          <If when={Boolean(currentProjectId())}>
            <View
              testID="visual-review-discovered-section"
              style={{
                gap: 8,
                padding: 12,
                borderRadius: props.palette().radius.md,
                backgroundColor: props.palette().bgSurface,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
              }}
            >
              <View
                testID="visual-review-discovered-header"
                style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}
              >
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(11.5),
                      fontWeight: "700",
                      color: props.palette().textSecondary,
                    }}
                  >
                    {t(props.locale(), "visualReview.discoveredTitle")}
                  </Text>
                  <View
                    role="button"
                    testID="visual-review-discover-refresh"
                    onPress={() => {
                      const pid = untracked(currentProjectId);
                      if (pid && !untracked(store.visualReviewDiscoverLoading)) {
                        void runDiscoverTargets(pid);
                      }
                    }}
                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                    style={{
                      ...HOVER_TRANSITION,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                      paddingHorizontal: 6,
                      paddingVertical: 2,
                      borderRadius: props.palette().radius.sm,
                      cursor: "pointer",
                    }}
                  >
                    <SolarIcon name="refresh" size={12} color={props.palette().textSecondary} />
                    <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "500", color: props.palette().textSecondary }}>
                      {t(props.locale(), "visualReview.discoverRefresh")}
                    </Text>
                  </View>
                </View>

                <If
                  when={store.visualReviewDiscoverLoading() && discoveredTargets().length === 0}
                  else={
                    <If
                      when={discoveredTargets().length > 0}
                      else={
                        <Text
                          testID="visual-review-discover-empty"
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(11.5),
                            color: props.palette().textFaint,
                          }}
                        >
                          {t(props.locale(), "visualReview.discoverEmpty")}
                        </Text>
                      }
                    >
                      <View testID="visual-review-discovered-list" style={{ gap: 6 }}>
                        <Each of={discoveredTargets()} key={targetUniqueKey}>
                          {(targetAcc) => {
                            const slug = () => sanitizeTestIdPart(targetAcc().relativePath);
                            const isNshApp = () => targetAcc().kind === "nsh_app";
                            const isLiveUrl = () => targetAcc().kind === "live_url";
                            const isSelected = () =>
                              (isLiveUrl() && urlInput().trim() === (targetAcc().targetUrl ?? "")) ||
                              (isNshApp() && nshDirInput().trim() === targetAcc().dirPath) ||
                              (!isLiveUrl() && !isNshApp() && dirInput().trim() === targetAcc().dirPath);
                            return (
                              <View
                                testID={`visual-review-discovered-chip-${slug()}`}
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 8,
                                  paddingHorizontal: 9,
                                  paddingVertical: 6,
                                  borderRadius: props.palette().radius.sm,
                                  borderWidth: 1,
                                  borderColor: isSelected()
                                    ? props.palette().lineStrong
                                    : props.palette().lineSubtle,
                                  backgroundColor: isSelected()
                                    ? props.palette().bgActive
                                    : props.palette().bgFloatingPane,
                                }}
                              >
                                <View
                                  role="button"
                                  testID={`visual-review-discovered-fill-${slug()}`}
                                  onPress={() => handleSelectDiscoveredTarget(targetAcc(), "fill")}
                                  hoverStyle={{ opacity: 0.88 }}
                                  style={{
                                    ...HOVER_TRANSITION,
                                    flex: 1,
                                    minWidth: 0,
                                    flexDirection: "row",
                                    alignItems: "center",
                                    gap: 7,
                                    cursor: "pointer",
                                  }}
                                >
                                  <SolarIcon
                                    name={targetKindIcon(targetAcc().kind)}
                                    size={14}
                                    color={
                                      isSelected()
                                        ? props.palette().textPrimary
                                        : props.palette().textSecondary
                                    }
                                  />
                                  <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                                      <Text
                                        style={{
                                          fontFamily: FONT_MONO,
                                          fontSize: fs(11.5),
                                          fontWeight: "600",
                                          color: props.palette().textPrimary,
                                          numberOfLines: 1,
                                          flexShrink: 1,
                                        }}
                                      >
                                        {targetAcc().label}
                                      </Text>
                                      <View
                                        style={statusBadgeBoxStyle(
                                          props.palette(),
                                          isLiveUrl() ? "success" : "neutral",
                                          { compact: true },
                                        )}
                                      >
                                        <Text
                                          style={statusBadgeTextStyle(
                                            props.palette(),
                                            isLiveUrl() ? "success" : "neutral",
                                            { mono: true, compact: true },
                                          )}
                                        >
                                          {t(props.locale(), targetKindBadgeKey(targetAcc().kind))}
                                        </Text>
                                      </View>
                                    </View>
                                    <If when={Boolean(targetAcc().entryFile || targetAcc().targetUrl)}>
                                      <Text
                                        style={{
                                          fontFamily: FONT_MONO,
                                          fontSize: fs(10),
                                          color: props.palette().textFaint,
                                          numberOfLines: 1,
                                        }}
                                      >
                                        {targetAcc().targetUrl ?? targetAcc().entryFile ?? ""}
                                      </Text>
                                    </If>
                                  </View>
                                </View>

                                <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
                                  <If when={isNshApp()}>
                                    <View
                                      role="button"
                                      testID={`visual-review-discovered-open-web-${slug()}`}
                                      accessibilityLabel={t(props.locale(), "visualReview.discoverLaunchNshWebTooltip")}
                                      onPress={() => handleSelectDiscoveredTarget(targetAcc(), "nsh_web")}
                                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                      style={{
                                        ...HOVER_TRANSITION,
                                        paddingHorizontal: 7,
                                        paddingVertical: 4,
                                        borderRadius: props.palette().radius.sm,
                                        borderWidth: 1,
                                        borderColor: props.palette().lineDefault,
                                        backgroundColor: props.palette().bgSurface,
                                        cursor: "pointer",
                                      }}
                                    >
                                      <Text
                                        style={{
                                          fontFamily: FONT_SANS,
                                          fontSize: fs(10.5),
                                          color: props.palette().textSecondary,
                                        }}
                                      >
                                        {t(props.locale(), "visualReview.webAnnotateAction")}
                                      </Text>
                                    </View>
                                  </If>
                                  <View
                                    role="button"
                                    testID={`visual-review-discovered-open-${slug()}`}
                                    accessibilityLabel={t(
                                      props.locale(),
                                      isNshApp()
                                        ? "visualReview.discoverLaunchNshTooltip"
                                        : "visualReview.discoverLaunchTooltip",
                                    )}
                                    onPress={() => handleSelectDiscoveredTarget(targetAcc(), "default")}
                                    hoverStyle={{ opacity: 0.9 }}
                                    style={{
                                      ...structuralActionButtonStyle(props.palette(), {
                                        compact: true,
                                        paddingHorizontal: 9,
                                        paddingVertical: 4,
                                      }),
                                    }}
                                  >
                                    <SolarIcon
                                      name={isNshApp() ? "bolt" : "external-link"}
                                      size={11}
                                      color={props.palette().structuralActionFg}
                                    />
                                    <Text
                                      style={{
                                        fontFamily: FONT_SANS,
                                        fontSize: fs(11),
                                        fontWeight: "600",
                                        color: props.palette().structuralActionFg,
                                      }}
                                    >
                                      {t(
                                        props.locale(),
                                        isNshApp()
                                          ? "visualReview.launchNshAction"
                                          : "visualReview.openInBrowser",
                                      )}
                                    </Text>
                                  </View>
                                </View>
                              </View>
                            );
                          }}
                        </Each>
                      </View>
                    </If>
                  }
                >
                  <Text
                    testID="visual-review-discover-loading"
                    style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}
                  >
                    {t(props.locale(), "visualReview.discovering")}
                  </Text>
                </If>
              </View>
            </If>

            {/* Manual Custom Target Section: Web URL / Static Dir / NSH Hot Preview */}
            <View style={{ gap: 9 }}>
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  fontWeight: "700",
                  color: props.palette().textMuted,
                }}
              >
                {t(props.locale(), "visualReview.manualSectionTitle")}
              </Text>

              {/* 3-way Mode Segmented Toggle */}
              <View
                style={{
                  flexDirection: "row",
                  gap: 5,
                  padding: 3,
                  backgroundColor: props.palette().bgSurface,
                  borderWidth: 1,
                  borderColor: props.palette().lineSubtle,
                  borderRadius: props.palette().radius.md,
                }}
              >
                <View
                  role="button"
                  testID="visual-review-mode-url"
                  onPress={() => {
                    targetKind.set("url");
                    validationError.set(null);
                  }}
                  hoverStyle={targetKind() === "url" ? undefined : { backgroundColor: props.palette().bgHover }}
                  style={{
                    ...HOVER_TRANSITION,
                    flex: 1,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 5,
                    paddingVertical: 6,
                    paddingHorizontal: 8,
                    borderRadius: props.palette().radius.sm,
                    backgroundColor:
                      targetKind() === "url" ? props.palette().bgElevated : "transparent",
                    borderWidth: 1,
                    borderColor:
                      targetKind() === "url" ? props.palette().lineDefault : "transparent",
                    cursor: "pointer",
                  }}
                >
                  <SolarIcon
                    name="globe"
                    size={13}
                    color={targetKind() === "url" ? props.palette().textPrimary : props.palette().textMuted}
                  />
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(11.5),
                      fontWeight: targetKind() === "url" ? "600" : "400",
                      color:
                        targetKind() === "url"
                          ? props.palette().textPrimary
                          : props.palette().textSecondary,
                    }}
                  >
                    {t(props.locale(), "visualReview.modeUrl")}
                  </Text>
                </View>

                <View
                  role="button"
                  testID="visual-review-mode-dir"
                  onPress={() => {
                    targetKind.set("dir");
                    validationError.set(null);
                  }}
                  hoverStyle={targetKind() === "dir" ? undefined : { backgroundColor: props.palette().bgHover }}
                  style={{
                    ...HOVER_TRANSITION,
                    flex: 1,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 5,
                    paddingVertical: 6,
                    paddingHorizontal: 8,
                    borderRadius: props.palette().radius.sm,
                    backgroundColor:
                      targetKind() === "dir" ? props.palette().bgElevated : "transparent",
                    borderWidth: 1,
                    borderColor:
                      targetKind() === "dir" ? props.palette().lineDefault : "transparent",
                    cursor: "pointer",
                  }}
                >
                  <SolarIcon
                    name="folder"
                    size={13}
                    color={targetKind() === "dir" ? props.palette().textPrimary : props.palette().textMuted}
                  />
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(11.5),
                      fontWeight: targetKind() === "dir" ? "600" : "400",
                      color:
                        targetKind() === "dir"
                          ? props.palette().textPrimary
                          : props.palette().textSecondary,
                    }}
                  >
                    {t(props.locale(), "visualReview.modeDir")}
                  </Text>
                </View>

                <View
                  role="button"
                  testID="visual-review-mode-nsh"
                  onPress={() => {
                    targetKind.set("nsh");
                    validationError.set(null);
                  }}
                  hoverStyle={targetKind() === "nsh" ? undefined : { backgroundColor: props.palette().bgHover }}
                  style={{
                    ...HOVER_TRANSITION,
                    flex: 1,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 5,
                    paddingVertical: 6,
                    paddingHorizontal: 8,
                    borderRadius: props.palette().radius.sm,
                    backgroundColor:
                      targetKind() === "nsh" ? props.palette().bgElevated : "transparent",
                    borderWidth: 1,
                    borderColor:
                      targetKind() === "nsh" ? props.palette().lineDefault : "transparent",
                    cursor: "pointer",
                  }}
                >
                  <SolarIcon
                    name="bolt"
                    size={13}
                    color={targetKind() === "nsh" ? props.palette().textPrimary : props.palette().textMuted}
                  />
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(11.5),
                      fontWeight: targetKind() === "nsh" ? "600" : "400",
                      color:
                        targetKind() === "nsh"
                          ? props.palette().textPrimary
                          : props.palette().textSecondary,
                    }}
                  >
                    {t(props.locale(), "visualReview.modeNsh")}
                  </Text>
                </View>
              </View>

              {/* Target Input */}
              <View style={{ gap: 5 }}>
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: props.palette().textSecondary }}>
                  {targetKind() === "url"
                    ? t(props.locale(), "visualReview.urlLabel")
                    : targetKind() === "nsh"
                      ? t(props.locale(), "visualReview.nshLabel")
                      : t(props.locale(), "visualReview.dirLabel")}
                </Text>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    backgroundColor: props.palette().bgSurface,
                    borderWidth: 1,
                    borderColor: props.palette().lineDefault,
                    borderRadius: props.palette().radius.sm,
                    paddingHorizontal: 10,
                    paddingVertical: 5,
                  }}
                >
                  {targetKind() === "url" ? (
                    <Input
                      testID="visual-review-url-input"
                      value={urlInput()}
                      placeholder={t(props.locale(), "visualReview.urlPlaceholder")}
                      submitBehavior="submit"
                      onChange={(e) => {
                        urlInput.set(e.value);
                        validationError.set(null);
                      }}
                      onSubmit={() => void handleOpenAnnotator()}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        fontFamily: FONT_MONO,
                        fontSize: fs(12.5),
                        lineHeight: lh(20),
                        color: props.palette().textPrimary,
                        placeholderColor: props.palette().textFaint,
                        caretColor: props.palette().accentBar,
                        backgroundColor: "transparent",
                        borderWidth: 0,
                      }}
                    />
                  ) : targetKind() === "nsh" ? (
                    <Input
                      testID="visual-review-nsh-input"
                      value={nshDirInput()}
                      placeholder={t(props.locale(), "visualReview.nshPlaceholder")}
                      submitBehavior="submit"
                      onChange={(e) => {
                        nshManuallyEdited = true;
                        nshDirInput.set(e.value);
                        validationError.set(null);
                      }}
                      onSubmit={() => void handleOpenAnnotator()}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        fontFamily: FONT_MONO,
                        fontSize: fs(12.5),
                        lineHeight: lh(20),
                        color: props.palette().textPrimary,
                        placeholderColor: props.palette().textFaint,
                        caretColor: props.palette().accentBar,
                        backgroundColor: "transparent",
                        borderWidth: 0,
                      }}
                    />
                  ) : (
                    <Input
                      testID="visual-review-dir-input"
                      value={dirInput()}
                      placeholder={t(props.locale(), "visualReview.dirPlaceholder")}
                      submitBehavior="submit"
                      onChange={(e) => {
                        dirManuallyEdited = true;
                        dirInput.set(e.value);
                        validationError.set(null);
                      }}
                      onSubmit={() => void handleOpenAnnotator()}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        fontFamily: FONT_MONO,
                        fontSize: fs(12.5),
                        lineHeight: lh(20),
                        color: props.palette().textPrimary,
                        placeholderColor: props.palette().textFaint,
                        caretColor: props.palette().accentBar,
                        backgroundColor: "transparent",
                        borderWidth: 0,
                      }}
                    />
                  )}
                </View>

                {/* NSH flavor toggle: Native Independent Hot Window vs NSH Web Proxy */}
                <If when={targetKind() === "nsh"}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingTop: 2 }}>
                    <View
                      role="button"
                      testID="visual-review-nsh-mode-native"
                      onPress={() => nshMode.set("native")}
                      hoverStyle={nshMode() === "native" ? undefined : { backgroundColor: props.palette().bgHover }}
                      style={{
                        ...HOVER_TRANSITION,
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        borderRadius: props.palette().radius.sm,
                        borderWidth: 1,
                        borderColor:
                          nshMode() === "native"
                            ? props.palette().accentBar
                            : props.palette().lineSubtle,
                        backgroundColor:
                          nshMode() === "native"
                            ? props.palette().accentTint
                            : props.palette().bgSurface,
                        cursor: "pointer",
                      }}
                    >
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(11),
                          fontWeight: nshMode() === "native" ? "600" : "400",
                          color:
                            nshMode() === "native"
                              ? props.palette().accentText
                              : props.palette().textSecondary,
                        }}
                      >
                        {t(props.locale(), "visualReview.nshModeNative")}
                      </Text>
                    </View>
                    <View
                      role="button"
                      testID="visual-review-nsh-mode-web"
                      onPress={() => nshMode.set("web")}
                      hoverStyle={nshMode() === "web" ? undefined : { backgroundColor: props.palette().bgHover }}
                      style={{
                        ...HOVER_TRANSITION,
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        borderRadius: props.palette().radius.sm,
                        borderWidth: 1,
                        borderColor:
                          nshMode() === "web"
                            ? props.palette().accentBar
                            : props.palette().lineSubtle,
                        backgroundColor:
                          nshMode() === "web"
                            ? props.palette().accentTint
                            : props.palette().bgSurface,
                        cursor: "pointer",
                      }}
                    >
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(11),
                          fontWeight: nshMode() === "web" ? "600" : "400",
                          color:
                            nshMode() === "web"
                              ? props.palette().accentText
                              : props.palette().textSecondary,
                        }}
                      >
                        {t(props.locale(), "visualReview.nshModeWeb")}
                      </Text>
                    </View>
                  </View>
                </If>
              </View>

              {/* Optional Title Input */}
              <View style={{ gap: 5 }}>
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: props.palette().textSecondary }}>
                  {t(props.locale(), "visualReview.titleLabel")}
                </Text>
                <View
                  style={{
                    backgroundColor: props.palette().bgSurface,
                    borderWidth: 1,
                    borderColor: props.palette().lineSubtle,
                    borderRadius: props.palette().radius.sm,
                    paddingHorizontal: 10,
                    paddingVertical: 5,
                  }}
                >
                  <Input
                    testID="visual-review-title-input"
                    value={titleInput()}
                    placeholder={t(props.locale(), "visualReview.titlePlaceholder")}
                    submitBehavior="submit"
                    onChange={(e) => titleInput.set(e.value)}
                    onSubmit={() => void handleOpenAnnotator()}
                    style={{
                      width: "100%",
                      fontFamily: FONT_SANS,
                      fontSize: fs(12.5),
                      lineHeight: lh(20),
                      color: props.palette().textPrimary,
                      placeholderColor: props.palette().textFaint,
                      caretColor: props.palette().accentBar,
                      backgroundColor: "transparent",
                      borderWidth: 0,
                    }}
                  />
                </View>
              </View>

              {/* Options: TaskCard Binding + Auto-Send Toggle */}
              <View style={{ gap: 3 }}>
                <If when={activeTaskCard()}>
                  {(cardAcc) => (
                    <View
                      role="button"
                      testID="visual-review-bind-card-toggle"
                      onPress={() => bindTaskCard.update((v) => !v)}
                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                      style={{
                        ...HOVER_TRANSITION,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 8,
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        borderRadius: props.palette().radius.sm,
                        cursor: "pointer",
                      }}
                    >
                      <SolarIcon
                        name={bindTaskCard() ? "check-square" : "square-outline"}
                        size={14}
                        color={bindTaskCard() ? props.palette().accent : props.palette().textMuted}
                      />
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(11.5),
                          color: props.palette().textSecondary,
                          flex: 1,
                          minWidth: 0,
                          numberOfLines: 1,
                        }}
                      >
                        {t(props.locale(), "visualReview.bindTaskCardLabel", {
                          code: cardAcc().code,
                          title: cardAcc().title,
                        })}
                      </Text>
                    </View>
                  )}
                </If>

                <View
                  role="button"
                  testID="visual-review-autosend-toggle"
                  onPress={() => autoSend.update((v) => !v)}
                  hoverStyle={{ backgroundColor: props.palette().bgHover }}
                  style={{
                    ...HOVER_TRANSITION,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    borderRadius: props.palette().radius.sm,
                    cursor: "pointer",
                  }}
                >
                  <SolarIcon
                    name={autoSend() ? "check-square" : "square-outline"}
                    size={14}
                    color={autoSend() ? props.palette().accent : props.palette().textMuted}
                  />
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(11.5),
                      color: props.palette().textSecondary,
                      flex: 1,
                      minWidth: 0,
                    }}
                  >
                    {t(props.locale(), "visualReview.autoSendLabel")}
                  </Text>
                </View>
              </View>
            </View>

            {/* Inline Validation / RPC Error Banner */}
            <If when={combinedError()}>
              {(errAcc) => (
                <View
                  testID="visual-review-error"
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    borderRadius: props.palette().radius.sm,
                    backgroundColor: props.palette().redTint,
                    borderWidth: 1,
                    borderColor: props.palette().red,
                  }}
                >
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().redText }}>
                    {errAcc()}
                  </Text>
                </View>
              )}
            </If>

            {/* Launched Session Success Banner */}
            <If when={lastOpenedSession()}>
              {(sessAcc) => (
                <View
                  testID="visual-review-launched-banner"
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    borderRadius: props.palette().radius.sm,
                    backgroundColor: props.palette().accentTint,
                    borderWidth: 1,
                    borderColor: props.palette().accentBar,
                    gap: 6,
                  }}
                >
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textPrimary }}>
                    {sessAcc().targetKind === "nsh" && sessAcc().nshMode !== "web"
                      ? t(props.locale(), "visualReview.launchedNshBanner", {
                          port: sessAcc().nshPort ?? sessAcc().proxyPort,
                        })
                      : sessAcc().browserAppLaunched
                        ? t(props.locale(), "visualReview.launchedBanner", { url: sessAcc().proxyUrl })
                        : t(props.locale(), "visualReview.manualOpenBanner", { url: sessAcc().proxyUrl })}
                  </Text>
                  <If when={sessAcc().targetKind !== "nsh" || sessAcc().nshMode === "web"}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <View
                        role="button"
                        testID="visual-review-banner-open-browser"
                        onPress={() => void openUrl(sessAcc().proxyUrl)}
                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                        style={{
                          ...HOVER_TRANSITION,
                          paddingHorizontal: 8,
                          paddingVertical: 3,
                          borderRadius: props.palette().radius.sm,
                          backgroundColor: props.palette().bgElevated,
                          borderWidth: 1,
                          borderColor: props.palette().lineDefault,
                          cursor: "pointer",
                        }}
                      >
                        <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "600", color: props.palette().accentText }}>
                          {t(props.locale(), "visualReview.openInBrowser")}
                        </Text>
                      </View>
                      <View
                        role="button"
                        testID="visual-review-banner-copy-url"
                        onPress={() => handleCopyUrl(sessAcc().id, sessAcc().proxyUrl)}
                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                        style={{
                          ...HOVER_TRANSITION,
                          paddingHorizontal: 8,
                          paddingVertical: 3,
                          borderRadius: props.palette().radius.sm,
                          backgroundColor: props.palette().bgElevated,
                          borderWidth: 1,
                          borderColor: props.palette().lineDefault,
                          cursor: "pointer",
                        }}
                      >
                        <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textSecondary }}>
                          {copiedSessionId() === sessAcc().id
                            ? t(props.locale(), "visualReview.copied")
                            : t(props.locale(), "visualReview.copyUrl")}
                        </Text>
                      </View>
                    </View>
                  </If>
                </View>
              )}
            </If>

            {/* Primary Launch Action Row moved to fixed bottom footer below */}

            {/* Active Preview Sessions List (Project-scoped by default with toggle to All Projects) */}
            <If when={allActiveSessions().length > 0}>
              <View
                testID="visual-review-active-list"
                style={{
                  borderTopWidth: 1,
                  borderTopColor: props.palette().lineSubtle,
                  paddingTop: 10,
                  gap: 7,
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "700", color: props.palette().textMuted }}>
                    {t(props.locale(), "visualReview.activeSessionsTitle", { count: visibleSessions().length })}
                  </Text>
                  <If when={Boolean(currentProjectId())}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                      <View
                        role="button"
                        testID="visual-review-scope-project"
                        onPress={() => {
                          sessionScope.set("project");
                          const pid = untracked(currentProjectId);
                          if (pid) void store.listVisualReviewSessions({ projectId: pid });
                        }}
                        hoverStyle={sessionScope() === "project" ? undefined : { backgroundColor: props.palette().bgHover }}
                        style={{
                          ...HOVER_TRANSITION,
                          paddingHorizontal: 7,
                          paddingVertical: 2,
                          borderRadius: props.palette().radius.sm,
                          borderWidth: 1,
                          borderColor:
                            sessionScope() === "project"
                              ? props.palette().accentBar
                              : props.palette().lineSubtle,
                          backgroundColor:
                            sessionScope() === "project"
                              ? props.palette().accentTint
                              : props.palette().bgSurface,
                          cursor: "pointer",
                        }}
                      >
                        <Text
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(10.5),
                            fontWeight: sessionScope() === "project" ? "600" : "400",
                            color:
                              sessionScope() === "project"
                                ? props.palette().accentText
                                : props.palette().textSecondary,
                          }}
                        >
                          {t(props.locale(), "visualReview.scopeCurrentProject", {
                            count: projectActiveSessions().length,
                          })}
                        </Text>
                      </View>
                      <View
                        role="button"
                        testID="visual-review-scope-all"
                        onPress={() => {
                          sessionScope.set("all");
                          void store.listVisualReviewSessions();
                        }}
                        hoverStyle={sessionScope() === "all" ? undefined : { backgroundColor: props.palette().bgHover }}
                        style={{
                          ...HOVER_TRANSITION,
                          paddingHorizontal: 7,
                          paddingVertical: 2,
                          borderRadius: props.palette().radius.sm,
                          borderWidth: 1,
                          borderColor:
                            sessionScope() === "all"
                              ? props.palette().accentBar
                              : props.palette().lineSubtle,
                          backgroundColor:
                            sessionScope() === "all"
                              ? props.palette().accentTint
                              : props.palette().bgSurface,
                          cursor: "pointer",
                        }}
                      >
                        <Text
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(10.5),
                            fontWeight: sessionScope() === "all" ? "600" : "400",
                            color:
                              sessionScope() === "all"
                                ? props.palette().accentText
                                : props.palette().textSecondary,
                          }}
                        >
                          {t(props.locale(), "visualReview.scopeAllProjects", {
                            count: allActiveSessions().length,
                          })}
                        </Text>
                      </View>
                    </View>
                  </If>
                </View>

                <If
                  when={visibleSessions().length > 0}
                  else={
                    <View
                      testID="visual-review-project-empty"
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        paddingHorizontal: 10,
                        paddingVertical: 8,
                        borderRadius: props.palette().radius.sm,
                        backgroundColor: props.palette().bgSurface,
                        borderWidth: 1,
                        borderColor: props.palette().lineSubtle,
                      }}
                    >
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(11.5),
                          color: props.palette().textMuted,
                          flex: 1,
                          minWidth: 0,
                        }}
                      >
                        {t(props.locale(), "visualReview.noProjectSessionsHint", {
                          count: otherProjectsSessionCount(),
                        })}
                      </Text>
                      <View
                        role="button"
                        testID="visual-review-switch-all-btn"
                        onPress={() => {
                          sessionScope.set("all");
                          void store.listVisualReviewSessions();
                        }}
                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                        style={{
                          ...HOVER_TRANSITION,
                          paddingHorizontal: 7,
                          paddingVertical: 3,
                          borderRadius: props.palette().radius.sm,
                          borderWidth: 1,
                          borderColor: props.palette().lineDefault,
                          cursor: "pointer",
                          flexShrink: 0,
                        }}
                      >
                        <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "600", color: props.palette().accentText }}>
                          {t(props.locale(), "visualReview.switchToAllProjects")}
                        </Text>
                      </View>
                    </View>
                  }
                >
                  <View style={{ gap: 6 }}>
                    <Each of={visibleSessions()} key={(s) => s.id}>
                      {(sessAcc) => (
                        <View
                          testID={`visual-review-session-${sessAcc().id}`}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                            paddingHorizontal: 10,
                            paddingVertical: 7,
                            borderRadius: props.palette().radius.sm,
                            backgroundColor: props.palette().bgSurface,
                            borderWidth: 1,
                            borderColor: props.palette().lineSubtle,
                          }}
                        >
                          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                              <If when={sessAcc().targetKind === "nsh"}>
                                <View style={statusBadgeBoxStyle(props.palette(), "neutral", { compact: true })}>
                                  <Text style={statusBadgeTextStyle(props.palette(), "neutral", { mono: true, compact: true })}>
                                    {sessAcc().nshMode === "web"
                                      ? t(props.locale(), "visualReview.nshWebBadge")
                                      : t(props.locale(), "visualReview.nshHotBadge")}
                                  </Text>
                                </View>
                              </If>
                              <If when={Boolean(sessAcc().taskCardCode)}>
                                <View
                                  testID={`visual-review-session-card-${sessAcc().id}`}
                                  style={statusBadgeBoxStyle(props.palette(), "neutral", { compact: true })}
                                >
                                  <Text style={statusBadgeTextStyle(props.palette(), "neutral", { mono: true, compact: true })}>
                                    {sessAcc().taskCardCode}
                                  </Text>
                                </View>
                              </If>
                              <Text
                                style={{
                                  fontFamily: FONT_SANS,
                                  fontSize: fs(12),
                                  fontWeight: "600",
                                  color: props.palette().textPrimary,
                                  numberOfLines: 1,
                                  flexShrink: 1,
                                }}
                              >
                                {sessAcc().title}
                              </Text>
                              <If when={sessionScope() === "all" && Boolean(sessAcc().projectName)}>
                                <View
                                  testID={`visual-review-session-project-${sessAcc().id}`}
                                  style={{
                                    paddingHorizontal: 5,
                                    paddingVertical: 1,
                                    borderRadius: props.palette().radius.sm,
                                    backgroundColor: props.palette().bgElevated,
                                    borderWidth: 1,
                                    borderColor: props.palette().lineSubtle,
                                    flexShrink: 0,
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontFamily: FONT_SANS,
                                      fontSize: fs(10),
                                      color: props.palette().textMuted,
                                      numberOfLines: 1,
                                    }}
                                  >
                                    {sessAcc().projectName}
                                  </Text>
                                </View>
                              </If>
                              <If when={sessAcc().pinCount > 0}>
                                <Text
                                  testID={`visual-review-session-pins-${sessAcc().id}`}
                                  style={{
                                    fontFamily: FONT_MONO,
                                    fontSize: fs(11),
                                    fontWeight: "600",
                                    color: props.palette().accentText,
                                    flexShrink: 0,
                                  }}
                                >
                                  {t(props.locale(), "visualReview.pinCount", { count: sessAcc().pinCount })}
                                </Text>
                              </If>
                            </View>
                            <Text
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(10.5),
                                color: props.palette().textFaint,
                                numberOfLines: 1,
                              }}
                            >
                              {sessAcc().targetKind === "nsh"
                                ? `${
                                    sessAcc().nshRunning
                                      ? t(props.locale(), "visualReview.nshRunningStatus", {
                                          port: sessAcc().nshPort ?? sessAcc().proxyPort,
                                        })
                                      : t(props.locale(), "visualReview.nshStoppedStatus")
                                  } · ${sessAcc().targetNshDir ?? sessAcc().proxyUrl}`
                                : sessAcc().targetUrl || sessAcc().targetDir
                                  ? `${sessAcc().proxyUrl} · ${sessAcc().targetUrl ?? sessAcc().targetDir}`
                                  : sessAcc().proxyUrl}
                            </Text>
                          </View>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
                            <View
                              role="button"
                              testID={`visual-review-open-${sessAcc().id}`}
                              onPress={() => void handleReopenSession(sessAcc())}
                              hoverStyle={{ backgroundColor: props.palette().bgHover }}
                              style={{
                                ...HOVER_TRANSITION,
                                paddingHorizontal: 6,
                                paddingVertical: 3,
                                borderRadius: props.palette().radius.sm,
                                cursor: "pointer",
                              }}
                            >
                              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().accentText }}>
                                {sessAcc().targetKind === "nsh" && sessAcc().nshMode !== "web"
                                  ? t(props.locale(), "visualReview.launchNshAction")
                                  : t(props.locale(), "visualReview.openInBrowser")}
                              </Text>
                            </View>
                            <If when={sessAcc().targetKind !== "nsh" || sessAcc().nshMode === "web"}>
                              <View
                                role="button"
                                testID={`visual-review-copy-${sessAcc().id}`}
                                onPress={() => handleCopyUrl(sessAcc().id, sessAcc().proxyUrl)}
                                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                style={{
                                  ...HOVER_TRANSITION,
                                  paddingHorizontal: 6,
                                  paddingVertical: 3,
                                  borderRadius: props.palette().radius.sm,
                                  cursor: "pointer",
                                }}
                              >
                                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textSecondary }}>
                                  {copiedSessionId() === sessAcc().id
                                    ? t(props.locale(), "visualReview.copied")
                                    : t(props.locale(), "visualReview.copyUrl")}
                                </Text>
                              </View>
                            </If>
                            <View
                              role="button"
                              testID={`visual-review-close-${sessAcc().id}`}
                              onPress={() => {
                                if (untracked(lastOpenedSession)?.id === sessAcc().id) {
                                  lastOpenedSession.set(null);
                                }
                                void store.closeVisualReview(sessAcc().id);
                              }}
                              hoverStyle={{ backgroundColor: props.palette().bgHover }}
                              style={{
                                ...HOVER_TRANSITION,
                                paddingHorizontal: 6,
                                paddingVertical: 3,
                                borderRadius: props.palette().radius.sm,
                                cursor: "pointer",
                              }}
                            >
                              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().redText }}>
                                {t(props.locale(), "visualReview.closeSession")}
                              </Text>
                            </View>
                          </View>
                        </View>
                      )}
                    </Each>
                  </View>
                </If>
              </View>
            </If>
        </Scroll>

        {/* Fixed Bottom Action Footer (clear divider + generous breathing room) */}
        <View
          testID="visual-review-footer"
          style={{
            flexShrink: 0,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "flex-end",
            gap: 10,
            paddingHorizontal: 20,
            paddingTop: 12,
            paddingBottom: 16,
            borderTopWidth: 1,
            borderTopColor: props.palette().lineSubtle,
          }}
        >
          <View
            role="button"
            testID="visual-review-cancel-btn"
            onPress={() => props.onClose()}
            hoverStyle={{ backgroundColor: props.palette().bgHover }}
            style={{
              ...HOVER_TRANSITION,
              height: 32,
              paddingHorizontal: 16,
              alignItems: "center",
              justifyContent: "center",
              borderRadius: props.palette().radius.pill,
              borderWidth: 1,
              borderColor: props.palette().lineDefault,
              backgroundColor: props.palette().bgFloatingPane,
              cursor: "pointer",
            }}
          >
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "500", color: props.palette().textPrimary }}>
              {t(props.locale(), "visualReview.closeSession")}
            </Text>
          </View>
          <View
            role="button"
            testID="visual-review-launch-btn"
            accessibilityState={{ disabled: store.visualReviewLoading() }}
            onPress={() => {
              if (!store.visualReviewLoading()) void handleOpenAnnotator();
            }}
            hoverStyle={{ opacity: 0.92 }}
            style={{
              ...structuralActionButtonStyle(props.palette(), {
                disabled: store.visualReviewLoading(),
                paddingHorizontal: 16,
                paddingVertical: 0,
              }),
              height: 32,
              gap: 6,
            }}
          >
            <SolarIcon
              name={targetKind() === "nsh" ? "bolt" : "external-link"}
              size={13}
              color={props.palette().structuralActionFg}
            />
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "600", color: props.palette().structuralActionFg }}>
              {store.visualReviewLoading()
                ? t(props.locale(), "visualReview.opening")
                : targetKind() === "nsh"
                  ? t(props.locale(), "visualReview.openNshBtn")
                  : t(props.locale(), "visualReview.openBtn")}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}
