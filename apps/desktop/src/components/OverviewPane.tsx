import { computed, Scroll, signal, Text, View } from "nsh";
import type { AnnaStore, PendingDecisionRef } from "../client/annaClient";
import type { DecisionCard, DecisionOption } from "../client/types";
import { t } from "../i18n";
import {
  FONT_MONO,
  FONT_SANS,
  LAYOUT_SPACE,
  SPACE,
  type NordPalette,
  type ThemeMode,
  fs,
  lh,
} from "../theme/nord";
import {
  BRIEFING_ARCHIVE_PAGE_SIZE,
  dedupePendingDecisions,
  resolveCardChrome,
} from "./BriefingBoard";
import { BriefingProjectSlicer, BriefingV2Board } from "./BriefingV2Board";
import { statusBadgeBoxStyle, statusBadgeTextStyle } from "./Badge";
import { structuralActionButtonStyle } from "./Button";
import { DeliverablesPanel, partitionDeliverables } from "./DeliverablesPanel";
import { SolarIcon } from "./Icons";
import { glideScroll } from "../theme/glideScroll";

/** Resolves primary resume option for a `kind === "user_action"` external-blocker card (C-184). */
export function resolveUserActionPrimaryOption(
  card: Pick<DecisionCard, "options">,
): DecisionOption | null {
  if (!Array.isArray(card.options) || card.options.length === 0) return null;
  return (
    card.options.find((o) => o.rec) ??
    card.options.find((o) => o.id === "continue") ??
    card.options[0] ??
    null
  );
}

export interface OverviewPaneProps {
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  onRequestMerge: () => void;
}

/**
 * ANNA's Briefing V2 Overview Pane — displays:
 * 0. Sticky pinned Project Slicer (fixed at top, never scrolls away; globally filters all sections below)
 * 1. Pending Decisions (only when non-empty)
 * 2. Deliverables (below slicer when pending > 0)
 * 3. Active Round Cards -> Releases & Multi-Platform Sync -> Historical Archive
 * 4. Archived-only Deliverables (sunk below Historical Archive when pending === 0 && archived > 0)
 */
export function OverviewPane(props: OverviewPaneProps) {
  const { store } = props;
  const chrome = () => resolveCardChrome(props.palette());

  const activeFilterProjectId = () => store.briefingProjectFilter();
  const hasMultiProjectSlicer = () => store.activeProjects().length > 1;

  const pendingDecisions = computed(() => {
    const all = dedupePendingDecisions(store.allPendingDecisions());
    const pid = activeFilterProjectId();
    return pid ? all.filter((item) => item.project.id === pid) : all;
  });

  const partitionedDeliverables = computed(() =>
    partitionDeliverables(store.deliverables(), activeFilterProjectId()),
  );
  const hasPendingDeliverables = () => partitionedDeliverables().pending.length > 0;
  const hasArchivedOnlyDeliverables = () =>
    partitionedDeliverables().pending.length === 0 &&
    partitionedDeliverables().archived.length > 0;
  const deliverablesHistoryOpen = signal(false);
  const deliverablesHistoryLimit = signal(BRIEFING_ARCHIVE_PAGE_SIZE);

  const isFollowupBound = (item: PendingDecisionRef) => {
    const rt = store.annaRouteTarget();
    return (
      rt !== null &&
      rt.kind === "followup" &&
      rt.projectId === item.project.id &&
      rt.context?.title === item.card.title
    );
  };

  const followUpDecision = (item: PendingDecisionRef) => {
    store.selectGlobalAnna();
    store.setAnnaRouteTarget({
      kind: "followup",
      projectId: item.project.id,
      botName: item.project.name,
      context: {
        title: item.card.title,
        time: item.card.resolvedAt || "—",
        summary: item.card.desc,
      },
    });
    store.centerTab.set("chat");
  };

  const sectionCardStyle = () => ({
    backgroundColor: chrome().cardBg,
    borderWidth: 1,
    borderColor: chrome().borderColor,
    borderRadius: chrome().radius,
    boxShadow: chrome().cardShadow,
    paddingHorizontal: LAYOUT_SPACE.cardPadX,
    paddingVertical: LAYOUT_SPACE.cardPadY,
    gap: LAYOUT_SPACE.inlineGroup,
  });

  return (
    <View
      testID="right-overview-pane"
      style={{ flex: 1, minHeight: 0, flexDirection: "column", backgroundColor: "transparent" }}
    >
      {/* 0. Sticky pinned Project Slicer — fixed above Scroll, globally filters Deliverables + Active + Release + Archive */}
      <If when={hasMultiProjectSlicer()}>
        <View
          testID="briefing-v2-project-filter-sticky"
          style={{
            flexShrink: 0,
            paddingHorizontal: LAYOUT_SPACE.paneScrollPad,
            paddingTop: LAYOUT_SPACE.paneScrollPad - 4,
            paddingBottom: 6,
            backgroundColor: "transparent",
          }}
        >
          <BriefingProjectSlicer
            store={store}
            palette={props.palette}
            projectIdFilter={activeFilterProjectId}
          />
        </View>
      </If>

      <Scroll {...glideScroll()}
        testID="briefing-tasks-scroll"
        style={{ flex: 1, minHeight: 0, backgroundColor: "transparent" }}
        contentStyle={{
          paddingHorizontal: LAYOUT_SPACE.paneScrollPad,
          paddingTop: hasMultiProjectSlicer() ? 4 : LAYOUT_SPACE.paneScrollPad,
          paddingBottom: LAYOUT_SPACE.paneScrollPad,
          gap: LAYOUT_SPACE.paneSectionGap,
        }}
      >
        {/* 1. Pending Decisions (only when non-empty) */}
        <If when={pendingDecisions().length > 0}>
          <View testID="overview-section-needs-you" style={sectionCardStyle()}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: LAYOUT_SPACE.inlineGroup,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: LAYOUT_SPACE.inlineGroup }}>
                <SolarIcon name="danger-triangle" size={12} color={props.palette().textSecondary} />
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(12),
                    fontWeight: "700",
                    color: props.palette().textPrimary,
                  }}
                >
                  {t(store.locale(), "overview.needsYouSection")}
                </Text>
              </View>
              <View
                style={{
                  backgroundColor: props.palette().accentTint,
                  borderRadius: props.palette().radius.pill,
                  paddingHorizontal: 8,
                  paddingVertical: 2,
                }}
              >
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(11),
                    fontWeight: "700",
                    color: props.palette().textPrimary,
                  }}
                >
                  {String(pendingDecisions().length)}
                </Text>
              </View>
            </View>

            <View style={{ gap: LAYOUT_SPACE.inlineGroup }}>
              <Each of={pendingDecisions()} key={(item) => item.card.id}>
                {(itemAccessor) => {
                  const item = () => itemAccessor();
                  const bound = () => isFollowupBound(item());
                  const isUserAction = () => item().card.kind === "user_action";
                  const userActionPrimary = () => resolveUserActionPrimaryOption(item().card);
                  const userActionHintText = () =>
                    item().card.actionHint?.trim() ||
                    item().card.actionInstructions?.trim() ||
                    "";
                  return (
                    <View
                      testID={`overview-pending-${item().card.id}`}
                      style={{
                        backgroundColor: bound()
                          ? props.palette().bgActive
                          : isUserAction()
                            ? chrome().cardBg
                            : chrome().surfaceBg,
                        borderWidth: 1,
                        borderColor: isUserAction()
                          ? props.palette().amber
                          : props.palette().lineSubtle,
                        borderRadius: props.palette().radius.sm,
                        paddingHorizontal: LAYOUT_SPACE.cardPadX,
                        paddingVertical: LAYOUT_SPACE.cardPadY,
                        gap: LAYOUT_SPACE.inlineTight,
                      }}
                    >
                      <If
                        when={isUserAction()}
                        else={
                          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                              <View style={statusBadgeBoxStyle(props.palette(), "neutral", { compact: true })}>
                                <Text style={statusBadgeTextStyle(props.palette(), "neutral", { mono: true, compact: true })}>
                                  {item().project.name}
                                </Text>
                              </View>
                              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), fontWeight: "600", color: props.palette().textPrimary, numberOfLines: 1, flexShrink: 1 }}>
                                {item().card.title}
                              </Text>
                            </View>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 0 }}>
                              <View
                                role="button"
                                testID={`overview-followup-decision-${item().card.id}`}
                                accessibilityLabel={t(store.locale(), "briefing.followupA11y", {
                                  name: item().project.name,
                                })}
                                onPress={() => followUpDecision(item())}
                                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: 4,
                                  backgroundColor: bound() ? props.palette().bgActive : props.palette().bgFloatingPane,
                                  borderWidth: 1,
                                  borderColor: props.palette().lineDefault,
                                  borderRadius: props.palette().radius.pill,
                                  paddingHorizontal: 9,
                                  paddingVertical: 3,
                                  cursor: "pointer",
                                }}
                              >
                                <SolarIcon
                                  name="chat"
                                  size={10}
                                  color={bound() ? props.palette().textPrimary : props.palette().textSecondary}
                                />
                                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: bound() ? props.palette().textPrimary : props.palette().textSecondary }}>
                                  {t(store.locale(), "briefing.followup")}
                                </Text>
                              </View>
                              <View
                                role="button"
                                testID={`overview-jump-decision-${item().card.id}`}
                                onPress={() => {
                                  store.selectGlobalAnna();
                                  store.centerTab.set("chat");
                                }}
                                hoverStyle={{ backgroundColor: props.palette().structuralActionHoverBg }}
                                style={structuralActionButtonStyle(props.palette(), { compact: true, paddingHorizontal: 10, paddingVertical: 3 })}
                              >
                                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), fontWeight: "700", color: props.palette().structuralActionFg }}>
                                  {t(store.locale(), "overview.needsYouResolveBtn")}
                                </Text>
                              </View>
                            </View>
                          </View>
                        }
                      >
                        {/* User-action card top row: project pill + 需人工介入 badge + title only (zero overlap with buttons) */}
                        <View
                          testID={`overview-user-action-header-${item().card.id}`}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            flexWrap: "wrap",
                            gap: 6,
                          }}
                        >
                          <View style={{ ...statusBadgeBoxStyle(props.palette(), "neutral", { compact: true }), flexShrink: 0 }}>
                            <Text style={statusBadgeTextStyle(props.palette(), "neutral", { mono: true, compact: true })}>
                              {item().project.name}
                            </Text>
                          </View>
                          <View
                            testID={`overview-pending-user-action-badge-${item().card.id}`}
                            style={{
                              ...statusBadgeBoxStyle(props.palette(), "warn", { compact: true }),
                              gap: 3,
                              borderWidth: 1,
                              borderColor: props.palette().amber,
                              flexShrink: 0,
                            }}
                          >
                            <SolarIcon name="danger-triangle" size={10} color={props.palette().amberText} />
                            <Text
                              style={statusBadgeTextStyle(props.palette(), "warn", {
                                compact: true,
                              })}
                            >
                              {t(store.locale(), "overview.userActionBadge")}
                            </Text>
                          </View>
                          <Text
                            testID={`overview-user-action-title-${item().card.id}`}
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(12),
                              fontWeight: "600",
                              color: props.palette().textPrimary,
                              flexShrink: 1,
                              minWidth: 0,
                            }}
                          >
                            {item().card.title}
                          </Text>
                        </View>
                      </If>
                      <If when={isUserAction() && Boolean(userActionHintText())}>
                        <View
                          testID={`overview-pending-action-hint-${item().card.id}`}
                          style={{
                            flexDirection: "row",
                            alignItems: "flex-start",
                            gap: 6,
                            paddingHorizontal: 8,
                            paddingVertical: 5,
                            borderRadius: props.palette().radius.sm,
                            backgroundColor: props.palette().amberTint,
                          }}
                        >
                          <SolarIcon name="danger-triangle" size={12} color={props.palette().amberText} />
                          <Text
                            style={{
                              fontFamily: FONT_SANS,
                              fontSize: fs(11.5),
                              lineHeight: lh(16),
                              fontWeight: "600",
                              color: props.palette().amberText,
                              flex: 1,
                              minWidth: 0,
                            }}
                          >
                            {userActionHintText()}
                          </Text>
                        </View>
                      </If>
                      <If when={Boolean(item().card.desc && item().card.desc.trim() !== userActionHintText())}>
                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: props.palette().textMuted, numberOfLines: 2 }}>
                          {item().card.desc}
                        </Text>
                      </If>
                      {/* User-action card bottom row: right-aligned wrapping action buttons */}
                      <If when={isUserAction()}>
                        <View
                          testID={`overview-user-action-footer-${item().card.id}`}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "flex-end",
                            flexWrap: "wrap",
                            gap: 6,
                            paddingTop: 2,
                          }}
                        >
                          <View
                            role="button"
                            testID={`overview-followup-decision-${item().card.id}`}
                            accessibilityLabel={t(store.locale(), "briefing.followupA11y", {
                              name: item().project.name,
                            })}
                            onPress={() => followUpDecision(item())}
                            hoverStyle={{ backgroundColor: props.palette().bgHover }}
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 4,
                              backgroundColor: bound() ? props.palette().bgActive : props.palette().bgFloatingPane,
                              borderWidth: 1,
                              borderColor: props.palette().lineDefault,
                              borderRadius: props.palette().radius.pill,
                              paddingHorizontal: 9,
                              paddingVertical: 4,
                              cursor: "pointer",
                              flexShrink: 0,
                            }}
                          >
                            <SolarIcon
                              name="chat"
                              size={10}
                              color={bound() ? props.palette().textPrimary : props.palette().textSecondary}
                            />
                            <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: bound() ? props.palette().textPrimary : props.palette().textSecondary }}>
                              {t(store.locale(), "briefing.followup")}
                            </Text>
                          </View>
                          <View
                            role="button"
                            testID={`overview-resolve-user-action-${item().card.id}`}
                            onPress={() => {
                              const opt = userActionPrimary();
                              store.resolveDecision(
                                item().project.id,
                                item().card.id,
                                opt?.id ?? "continue",
                              );
                            }}
                            hoverStyle={{ opacity: 0.9 }}
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 4,
                              backgroundColor: props.palette().amberTint,
                              borderWidth: 1,
                              borderColor: props.palette().amber,
                              borderRadius: props.palette().radius.pill,
                              paddingHorizontal: 10,
                              paddingVertical: 4,
                              cursor: "pointer",
                              maxWidth: "100%",
                            }}
                          >
                            <SolarIcon name="check" size={10} color={props.palette().amberText} />
                            <Text
                              style={{
                                fontFamily: FONT_SANS,
                                fontSize: fs(11),
                                fontWeight: "700",
                                color: props.palette().amberText,
                                flexShrink: 1,
                              }}
                            >
                              {userActionPrimary()?.label ||
                                t(store.locale(), "overview.userActionContinueBtn")}
                            </Text>
                          </View>
                        </View>
                      </If>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>
        </If>

        {/* 2. Pending Deliverables Panel (top position only when pending > 0) */}
        <If when={hasPendingDeliverables()}>
          <DeliverablesPanel
            store={store}
            palette={props.palette}
            themeMode={props.themeMode}
            projectIdFilter={activeFilterProjectId}
            historyOpenState={deliverablesHistoryOpen}
            historyLimitState={deliverablesHistoryLimit}
          />
        </If>

        {/* 3. Briefing V2: Independent Round Cards + Pending Release + Chronological Archive */}
        <BriefingV2Board
          store={store}
          palette={props.palette}
          themeMode={props.themeMode}
          projectIdFilter={activeFilterProjectId}
          hideProjectSlicer
        />

        {/* 4. Archived-only Deliverables Panel (sunk below Historical Archive when pending === 0 && archived > 0) */}
        <If when={hasArchivedOnlyDeliverables()}>
          <View testID="overview-archived-deliverables-slot">
            <DeliverablesPanel
              store={store}
              palette={props.palette}
              themeMode={props.themeMode}
              projectIdFilter={activeFilterProjectId}
              historyOpenState={deliverablesHistoryOpen}
              historyLimitState={deliverablesHistoryLimit}
            />
          </View>
        </If>
      </Scroll>
    </View>
  );
}
