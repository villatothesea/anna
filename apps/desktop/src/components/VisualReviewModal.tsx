/**
 * Independent Web / `nsh` Visual Pin Annotator launcher modal (`visualReview.*`).
 *
 * Guardrails:
 * - Mounted lazily ONLY when open (0 hidden nodes when closed).
 * - Zero `borderRadius` + `overflow: "hidden"` on the same style object (0 PushLayer).
 * - Zero JS `requestAnimationFrame`; uses `glideScroll()` on active sessions list.
 * - Never unwraps `<Each>` item accessors at the top of callback bodies.
 */
import { Clipboard, computed, effect, keymap, openUrl, Scroll, signal, Text, untracked, View } from "nsh";
import { Input } from "nsh/base";
import type { AnnaStore } from "../client/annaClient";
import type { TaskCardRecord } from "../client/types";
import {
  validateVisualReviewFormInput,
  type VisualReviewDiscoveredTargetDTO,
  type VisualReviewDiscoveredTargetKind,
  type VisualReviewSessionDTO,
  type VisualReviewTargetKind,
} from "../client/visualReviewStore";
import { t, type Locale } from "../i18n";
import { glideScroll } from "../theme/glideScroll";
import { HOVER_TRANSITION } from "../theme/motion";
import { FONT_MONO, FONT_SANS, fs, lh, type NordPalette } from "../theme/nord";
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
  if (kind === "nsh_web") return "visualReview.targetKindNshWeb" as const;
  if (kind === "dist") return "visualReview.targetKindDist" as const;
  return "visualReview.targetKindStatic" as const;
}

function sanitizeTestIdPart(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "root";
}

export function VisualReviewModal(props: VisualReviewModalProps) {
  const { store } = props;

  // Resolve current project context (agent's project > briefing project filter > sidebar active project)
  const currentProject = computed(() => {
    const allProjects = store.projects();
    if (store.talkLevel() === "agent") {
      const p = store.activeProject();
      return p.id.trim() ? p : null;
    }
    const filterPid = store.briefingProjectFilter()?.trim();
    if (filterPid) {
      const hit = allProjects.find((p) => p.id === filterPid);
      if (hit) return hit;
    }
    const p = store.activeProject();
    return p.id.trim() ? p : null;
  });

  const currentProjectId = computed(() => currentProject()?.id?.trim() || null);
  const currentProjectName = computed(() => currentProject()?.name?.trim() || null);
  const currentProjectPath = computed(() => currentProject()?.path?.trim() || "");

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
  let lastDiscoveredPid: string | null = null;

  // Sync active sessions when modal opens (project-scoped first when a project is active)
  const initialPid = untracked(currentProjectId);
  if (initialPid) {
    void store.listVisualReviewSessions({ projectId: initialPid });
  } else {
    void store.listVisualReviewSessions();
  }
  store.clearVisualReviewError();

  const runDiscoverTargets = async (pid: string) => {
    const res = await store.discoverVisualReviewTargets(pid);
    if (!dirManuallyEdited && res.targets.length > 0) {
      const curDir = untracked(dirInput).trim();
      const rootPath = untracked(currentProjectPath).trim();
      if (!curDir || (rootPath && curDir === rootPath)) {
        dirInput.set(res.targets[0]!.dirPath);
      }
    }
  };

  // Auto-discover index.html targets whenever switching to Dir mode
  effect(() => {
    const kind = targetKind();
    const pid = currentProjectId();
    if (kind !== "dir" || !pid) return;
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

  const handleOpenAnnotator = async (override?: { targetDir?: string; title?: string }) => {
    validationError.set(null);
    store.clearVisualReviewError();
    const kind: VisualReviewTargetKind = override?.targetDir ? "dir" : untracked(targetKind);
    const rawVal =
      override?.targetDir ?? (kind === "url" ? untracked(urlInput) : untracked(dirInput));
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
    const session = await store.openVisualReview({
      ...(kind === "url" ? { targetUrl: checked.normalized } : { targetDir: checked.normalized }),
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

  const handleSelectDiscoveredTarget = (target: VisualReviewDiscoveredTargetDTO, launchNow: boolean) => {
    dirManuallyEdited = true;
    dirInput.set(target.dirPath);
    if (!untracked(titleInput).trim() && target.suggestedTitle) {
      titleInput.set(target.suggestedTitle);
    }
    validationError.set(null);
    if (launchNow && !untracked(store.visualReviewLoading)) {
      void handleOpenAnnotator({
        targetDir: target.dirPath,
        title: untracked(titleInput).trim() || target.suggestedTitle,
      });
    }
  };

  const handleReopenSession = async (sess: VisualReviewSessionDTO) => {
    const hasTarget = Boolean(sess.targetUrl || sess.targetDir);
    if (!hasTarget) {
      void openUrl(sess.proxyUrl);
      return;
    }
    const reopened = await store.openVisualReview({
      ...(sess.targetKind === "dir" && sess.targetDir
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
    if (!reopened || !reopened.browserAppLaunched) {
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
          maxWidth: 560,
          backgroundColor: props.palette().bgElevated,
          borderWidth: 1,
          borderColor: props.palette().lineDefault,
          borderRadius: props.palette().radius.lg,
          boxShadow: props.palette().shadowCard,
          padding: 18,
          gap: 13,
        }}
      >
        {/* Header */}
        <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
          <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
              <SolarIcon name="pin" size={16} color={props.palette().accentText} />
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
                  style={{
                    paddingHorizontal: 7,
                    paddingVertical: 2,
                    borderRadius: props.palette().radius.sm,
                    backgroundColor: props.palette().bgSurface,
                    borderWidth: 1,
                    borderColor: props.palette().lineSubtle,
                  }}
                >
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(10.5),
                      fontWeight: "600",
                      color: props.palette().textSecondary,
                      numberOfLines: 1,
                    }}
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
            hoverStyle={{ backgroundColor: props.palette().bgHover }}
            style={{
              ...HOVER_TRANSITION,
              width: 26,
              height: 26,
              borderRadius: props.palette().radius.sm,
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            <SolarIcon name="close" size={13} color={props.palette().textSecondary} />
          </View>
        </View>

        {/* Mode Segmented Toggle: Web URL vs Static / nsh Dir */}
        <View
          style={{
            flexDirection: "row",
            gap: 6,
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
              gap: 6,
              paddingVertical: 6,
              paddingHorizontal: 10,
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
              color={targetKind() === "url" ? props.palette().accentText : props.palette().textMuted}
            />
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(12),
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
              gap: 6,
              paddingVertical: 6,
              paddingHorizontal: 10,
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
              color={targetKind() === "dir" ? props.palette().accentText : props.palette().textMuted}
            />
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(12),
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
        </View>

        {/* Target Input (URL or Static Dir) */}
        <View style={{ gap: 6 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "600", color: props.palette().textSecondary }}>
            {targetKind() === "url"
              ? t(props.locale(), "visualReview.urlLabel")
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
              paddingVertical: 6,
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
                  fontSize: fs(13),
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
                  fontSize: fs(13),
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

          {/* Auto-discovered index.html directory shortcuts in Dir mode */}
          <If when={targetKind() === "dir" && Boolean(currentProjectId())}>
            <View testID="visual-review-discovered-section" style={{ gap: 5, paddingTop: 2 }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11),
                    fontWeight: "600",
                    color: props.palette().textMuted,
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
                    paddingHorizontal: 6,
                    paddingVertical: 2,
                    borderRadius: props.palette().radius.sm,
                    cursor: "pointer",
                  }}
                >
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().accentText }}>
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
                          fontSize: fs(11),
                          color: props.palette().textFaint,
                        }}
                      >
                        {t(props.locale(), "visualReview.discoverEmpty")}
                      </Text>
                    }
                  >
                    <View
                      testID="visual-review-discovered-list"
                      style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}
                    >
                      <Each of={discoveredTargets()} key={(item) => item.dirPath}>
                        {(targetAcc) => {
                          const isSelected = () => dirInput().trim() === targetAcc().dirPath;
                          const slug = () => sanitizeTestIdPart(targetAcc().relativePath);
                          return (
                            <View
                              testID={`visual-review-discovered-chip-${slug()}`}
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: 4,
                                paddingLeft: 8,
                                paddingRight: 4,
                                paddingVertical: 3,
                                borderRadius: props.palette().radius.sm,
                                borderWidth: 1,
                                borderColor: isSelected()
                                  ? props.palette().accentBar
                                  : props.palette().lineDefault,
                                backgroundColor: isSelected()
                                  ? props.palette().accentTint
                                  : props.palette().bgSurface,
                              }}
                            >
                              <View
                                role="button"
                                testID={`visual-review-discovered-fill-${slug()}`}
                                onPress={() => handleSelectDiscoveredTarget(targetAcc(), false)}
                                hoverStyle={{ opacity: 0.85 }}
                                style={{
                                  ...HOVER_TRANSITION,
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: 5,
                                  cursor: "pointer",
                                }}
                              >
                                <SolarIcon
                                  name="folder"
                                  size={11}
                                  color={isSelected() ? props.palette().accentText : props.palette().textMuted}
                                />
                                <Text
                                  style={{
                                    fontFamily: FONT_MONO,
                                    fontSize: fs(11),
                                    fontWeight: isSelected() ? "600" : "500",
                                    color: isSelected()
                                      ? props.palette().textPrimary
                                      : props.palette().textSecondary,
                                  }}
                                >
                                  {targetAcc().label}
                                </Text>
                                <Text
                                  style={{
                                    fontFamily: FONT_MONO,
                                    fontSize: fs(9.5),
                                    color:
                                      targetAcc().kind === "nsh_web"
                                        ? props.palette().accentText
                                        : props.palette().textFaint,
                                  }}
                                >
                                  {t(props.locale(), targetKindBadgeKey(targetAcc().kind))}
                                </Text>
                              </View>
                              <View
                                role="button"
                                testID={`visual-review-discovered-open-${slug()}`}
                                accessibilityLabel={t(props.locale(), "visualReview.discoverLaunchTooltip")}
                                onPress={() => handleSelectDiscoveredTarget(targetAcc(), true)}
                                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                style={{
                                  ...HOVER_TRANSITION,
                                  width: 20,
                                  height: 20,
                                  alignItems: "center",
                                  justifyContent: "center",
                                  borderRadius: props.palette().radius.sm,
                                  cursor: "pointer",
                                }}
                              >
                                <SolarIcon name="external-link" size={11} color={props.palette().accentText} />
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
        </View>

        {/* Optional Title Input */}
        <View style={{ gap: 6 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "600", color: props.palette().textSecondary }}>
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
                fontSize: fs(13),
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

        {/* Options: Optional Active TaskCard Binding + Auto-Send Toggle */}
        <View style={{ gap: 4 }}>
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
                  paddingVertical: 5,
                  borderRadius: props.palette().radius.sm,
                  cursor: "pointer",
                }}
              >
                <SolarIcon
                  name={bindTaskCard() ? "check-square" : "square-outline"}
                  size={15}
                  color={bindTaskCard() ? props.palette().accentText : props.palette().textMuted}
                />
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(12),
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
              paddingVertical: 5,
              borderRadius: props.palette().radius.sm,
              cursor: "pointer",
            }}
          >
            <SolarIcon
              name={autoSend() ? "check-square" : "square-outline"}
              size={15}
              color={autoSend() ? props.palette().accentText : props.palette().textMuted}
            />
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(12),
                color: props.palette().textSecondary,
                flex: 1,
                minWidth: 0,
              }}
            >
              {t(props.locale(), "visualReview.autoSendLabel")}
            </Text>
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
                {sessAcc().browserAppLaunched
                  ? t(props.locale(), "visualReview.launchedBanner", { url: sessAcc().proxyUrl })
                  : t(props.locale(), "visualReview.manualOpenBanner", { url: sessAcc().proxyUrl })}
              </Text>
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
            </View>
          )}
        </If>

        {/* Primary Launch Action Row */}
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 8 }}>
          <View
            role="button"
            testID="visual-review-cancel-btn"
            onPress={() => props.onClose()}
            hoverStyle={{ backgroundColor: props.palette().bgHover }}
            style={{
              ...HOVER_TRANSITION,
              paddingHorizontal: 12,
              paddingVertical: 7,
              borderRadius: props.palette().radius.sm,
              borderWidth: 1,
              borderColor: props.palette().lineDefault,
              backgroundColor: props.palette().bgSurface,
              cursor: "pointer",
            }}
          >
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textSecondary }}>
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
              ...HOVER_TRANSITION,
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 14,
              paddingVertical: 7,
              borderRadius: props.palette().radius.sm,
              backgroundColor: props.palette().accentBar,
              opacity: store.visualReviewLoading() ? 0.6 : 1,
              cursor: store.visualReviewLoading() ? "default" : "pointer",
            }}
          >
            <SolarIcon name="external-link" size={13} color={props.palette().accentFg} />
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "600", color: props.palette().accentFg }}>
              {store.visualReviewLoading()
                ? t(props.locale(), "visualReview.opening")
                : t(props.locale(), "visualReview.openBtn")}
            </Text>
          </View>
        </View>

        {/* Active Preview Proxies List (Project-scoped by default with toggle to All Projects) */}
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
              <Scroll {...glideScroll()} style={{ maxHeight: 176 }}>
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
                            <If when={Boolean(sessAcc().taskCardCode)}>
                              <View
                                testID={`visual-review-session-card-${sessAcc().id}`}
                                style={{
                                  paddingHorizontal: 5,
                                  paddingVertical: 1,
                                  borderRadius: props.palette().radius.sm,
                                  backgroundColor: props.palette().accentTint,
                                  borderWidth: 1,
                                  borderColor: props.palette().accentBar,
                                  flexShrink: 0,
                                }}
                              >
                                <Text
                                  style={{
                                    fontFamily: FONT_MONO,
                                    fontSize: fs(10),
                                    fontWeight: "700",
                                    color: props.palette().accentText,
                                  }}
                                >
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
                          <If
                            when={Boolean(
                              sessAcc().taskCardTitle &&
                                sessAcc().taskCardTitle!.trim() !== sessAcc().title.trim(),
                            )}
                          >
                            <Text
                              style={{
                                fontFamily: FONT_SANS,
                                fontSize: fs(11),
                                color: props.palette().textSecondary,
                                numberOfLines: 1,
                              }}
                            >
                              {sessAcc().taskCardTitle}
                            </Text>
                          </If>
                          <Text
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(11),
                              color: props.palette().textFaint,
                              numberOfLines: 1,
                            }}
                          >
                            {sessAcc().targetUrl || sessAcc().targetDir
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
                              {t(props.locale(), "visualReview.openInBrowser")}
                            </Text>
                          </View>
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
              </Scroll>
            </If>
          </View>
        </If>
      </View>
    </View>
  );
}
