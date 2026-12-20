import { computed, Image, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { LazyCollapsible } from "./MeasuredReveal";
import type { AnnaStore } from "../client/annaClient";
import type {
  Project,
  ScheduleResultsTo,
  ScheduleSessionMode,
  ScheduleTask,
  ScheduleTriggerKind,
} from "../client/types";
import { t } from "../i18n";
import { HOVER_TRANSITION, isAppMotionReduced } from "../theme/motion";
import {
  FONT_MONO,
  FONT_SANS,
  resolveProjectAccent,
  type NordPalette,
  type ThemeMode,
  fs,
  lh,
} from "../theme/nord";
import { GLOBAL_ARCHIVE_GROUP_KEY, resolveCardChrome } from "./BriefingBoard";
import { resolveProjectAvatarLogoUrl, SolarIcon } from "./Icons";
import { glideScroll } from "../theme/glideScroll";

const CRON_PRESETS = ["0 9 * * *", "0 18 * * 1-5", "0 */4 * * *"] as const;
const INTERVAL_PRESETS = ["15m", "30m", "1h", "2h"] as const;
const GRACE_PRESETS = [15, 30, 60] as const;

export const GLOBAL_SCHEDULE_GROUP_KEY = GLOBAL_ARCHIVE_GROUP_KEY;

export interface ScheduleProjectGroup {
  groupKey: string;
  project: Project | null;
  items: ScheduleTask[];
}

/**
 * Groups scheduled automations by their owning project (`targetBot === project.id`),
 * placing global (`"anna"`) or unattributed schedules into a dedicated fallback group at the end.
 */
export function groupSchedulesByProject(
  schedules: readonly ScheduleTask[],
  projects: readonly Project[],
): ScheduleProjectGroup[] {
  const projectById = new Map<string, Project>();
  for (const p of projects) {
    if (p && p.id) projectById.set(p.id, p);
  }

  const byKey = new Map<string, ScheduleProjectGroup>();
  const projectOrder: ScheduleProjectGroup[] = [];
  let globalGroup: ScheduleProjectGroup | null = null;

  for (const sc of schedules) {
    const matchedProject =
      sc.targetBot && sc.targetBot !== "anna" ? (projectById.get(sc.targetBot) ?? null) : null;
    if (matchedProject) {
      let grp = byKey.get(matchedProject.id);
      if (!grp) {
        grp = { groupKey: matchedProject.id, project: matchedProject, items: [] };
        byKey.set(matchedProject.id, grp);
        projectOrder.push(grp);
      }
      grp.items.push(sc);
    } else {
      if (!globalGroup) {
        globalGroup = { groupKey: GLOBAL_SCHEDULE_GROUP_KEY, project: null, items: [] };
      }
      globalGroup.items.push(sc);
    }
  }

  return globalGroup ? [...projectOrder, globalGroup] : projectOrder;
}

export interface AutomationsViewProps {
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
}

export function AutomationsView(props: AutomationsViewProps) {
  const { store } = props;
  const loc = () => store.locale();
  const chrome = () => resolveCardChrome(props.palette());

  const allSchedules = () => store.settings().schedules;
  const enabledCount = computed(() => allSchedules().filter((s) => s.enabled).length);
  const scheduleGroups = computed<ScheduleProjectGroup[]>(() =>
    groupSchedulesByProject(allSchedules(), store.projects()),
  );

  // Per-project group collapse state (default expanded)
  const collapsedGroupKeys = signal<Record<string, boolean>>({});
  const isGroupExpanded = (groupKey: string) => !collapsedGroupKeys()[groupKey];
  const toggleGroup = (groupKey: string) => {
    collapsedGroupKeys.update((cur) => ({ ...cur, [groupKey]: !cur[groupKey] }));
  };

  // Inline create / edit form state
  const formOpen = signal(false);
  const editingId = signal<string | null>(null);
  const taskName = signal("");
  const targetBot = signal<string>("anna");
  const triggerKind = signal<ScheduleTriggerKind>("cron");
  const expression = signal("0 9 * * *");
  const precheckCmd = signal("");
  const graceMinutes = signal(30);
  const once = signal(false);
  const sessionMode = signal<ScheduleSessionMode>("fresh");
  const resultsTo = signal<ScheduleResultsTo>("bot");
  const prompt = signal("");

  const resolveDefaultTargetBot = (): string => {
    if (store.talkLevel() !== "global") {
      const active = store.activeProject();
      if (active?.id && store.projects().some((p) => p.id === active.id)) {
        return active.id;
      }
    }
    return "anna";
  };

  const botLabel = (id: string) => {
    if (id === "anna") return t(loc(), "common.annaGlobal");
    const p = store.projects().find((x) => x.id === id);
    return p ? p.name : id;
  };

  const openNewForm = () => {
    if (formOpen() && editingId() === null) {
      formOpen.set(false);
      return;
    }
    editingId.set(null);
    taskName.set("");
    targetBot.set(resolveDefaultTargetBot());
    triggerKind.set("cron");
    expression.set("0 9 * * *");
    precheckCmd.set("");
    graceMinutes.set(30);
    once.set(false);
    sessionMode.set("fresh");
    resultsTo.set("bot");
    prompt.set("");
    formOpen.set(true);
  };

  const openEditForm = (sc: ScheduleTask) => {
    editingId.set(sc.id);
    taskName.set(sc.name);
    targetBot.set(sc.targetBot || "anna");
    triggerKind.set(sc.triggerKind);
    expression.set(sc.expression);
    precheckCmd.set(sc.precheckCmd ?? "");
    graceMinutes.set(sc.missedRunGraceMinutes ?? 30);
    once.set(Boolean(sc.once));
    sessionMode.set(sc.sessionMode ?? "fresh");
    resultsTo.set(sc.resultsTo ?? "bot");
    prompt.set(sc.prompt);
    formOpen.set(true);
  };

  const switchTriggerKind = (kind: ScheduleTriggerKind) => {
    triggerKind.set(kind);
    expression.set(kind === "cron" ? "0 9 * * *" : "30m");
  };

  const saveSchedule = () => {
    const pText = prompt().trim();
    const expr = expression().trim();
    if (!pText || !expr) return;
    const existing = editingId()
      ? allSchedules().find((s) => s.id === editingId())
      : undefined;
    const name = taskName().trim() || `${botLabel(targetBot())} · ${expr}`;
    const cleanPrecheck = precheckCmd().trim();
    store.upsertSchedule({
      id: existing?.id ?? `sched-${Date.now()}`,
      name,
      targetBot: targetBot(),
      triggerKind: triggerKind(),
      expression: expr,
      prompt: pText,
      enabled: existing?.enabled ?? true,
      precheckCmd: cleanPrecheck || null,
      precheckTimeoutSec: existing?.precheckTimeoutSec ?? 60,
      missedRunGraceMinutes: graceMinutes(),
      once: once(),
      sessionMode: sessionMode(),
      resultsTo: resultsTo(),
      lastRunAt: existing?.lastRunAt ?? null,
      lastStatus: existing?.lastStatus ?? "idle",
      nextRunAt:
        triggerKind() === "interval"
          ? t(loc(), "schedules.nextRunInterval", { expr })
          : t(loc(), "schedules.nextRunCron"),
      runCount: existing?.runCount ?? 0,
    });
    editingId.set(null);
    formOpen.set(false);
  };

  const projectAccentColor = (p: Project) =>
    resolveProjectAccent(p.accentIndex, props.themeMode()).color;

  return (
    <Scroll {...glideScroll()}
      testID="center-automations-pane"
      style={{ flex: 1, backgroundColor: props.palette().bgBase }}
      contentStyle={{ padding: 16, alignItems: "center" }}
    >
      <View style={{ width: "100%", maxWidth: 800, gap: 12 }}>
        {/* Header Card */}
        <View
          style={{
            backgroundColor: chrome().cardBg,
            borderWidth: 1,
            borderColor: chrome().borderColor,
            borderRadius: chrome().radius,
            boxShadow: chrome().cardShadow,
            paddingHorizontal: 14,
            paddingVertical: 11,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <SolarIcon name="clock" size={14} color={props.palette().textSecondary} />
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(13), fontWeight: "700", color: props.palette().textPrimary }}>
                {t(loc(), "schedules.title")}
              </Text>
              <Text
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(11),
                  color: props.palette().textMuted,
                  fontVariant: ["tabular-nums"],
                }}
              >
                {`${enabledCount()}/${allSchedules().length}`}
              </Text>
            </View>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textMuted }}>
              {t(loc(), "schedules.subtitle")}
            </Text>
          </View>

          <View
            role="button"
            testID="automations-new-schedule-btn"
            onPress={openNewForm}
            hoverStyle={{ opacity: 0.9 }}
            style={{
              ...HOVER_TRANSITION,
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              backgroundColor: formOpen() && editingId() === null ? props.palette().bgActive : props.palette().accent,
              borderRadius: props.palette().radius.sm,
              paddingHorizontal: 10,
              paddingVertical: 5,
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            <SolarIcon
              name={formOpen() && editingId() === null ? "close" : "plus"}
              size={12}
              color={formOpen() && editingId() === null ? props.palette().textPrimary : props.palette().accentFg}
            />
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(12),
                fontWeight: "600",
                color: formOpen() && editingId() === null ? props.palette().textPrimary : props.palette().accentFg,
              }}
            >
              {formOpen() && editingId() === null ? t(loc(), "common.cancel") : t(loc(), "schedules.newBtn")}
            </Text>
          </View>
        </View>

        {/* Inline Create / Edit Schedule Form */}
        <If when={formOpen()}>
          <View
            testID="schedule-editor-form"
            style={{
              backgroundColor: chrome().cardBg,
              borderWidth: 1,
              borderColor: props.palette().lineDefault,
              borderRadius: chrome().radius,
              boxShadow: chrome().cardShadow,
              padding: 14,
              gap: 10,
            }}
          >
            <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), fontWeight: "700", color: props.palette().textPrimary }}>
              {editingId() ? t(loc(), "schedules.formEditTitle") : t(loc(), "schedules.formTitle")}
            </Text>

            <View
              style={{
                backgroundColor: props.palette().bgInput,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
                borderRadius: props.palette().radius.sm,
                paddingHorizontal: 8,
                paddingVertical: 5,
              }}
            >
              <Input
                testID="schedule-form-name"
                value={taskName()}
                placeholder={t(loc(), "schedules.formNamePlaceholder")}
                onChange={(e) => taskName.set(e.value)}
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(12),
                  color: props.palette().textPrimary,
                  placeholderColor: props.palette().textFaint,
                  minHeight: 18,
                  borderWidth: 0,
                }}
              />
            </View>

            {/* Target Project / Global Selector */}
            <View style={{ gap: 4 }}>
              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted }}>
                {t(loc(), "schedules.formTargetBot")}
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
                <View
                  role="button"
                  testID="schedule-bot-anna"
                  onPress={() => targetBot.set("anna")}
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    borderRadius: props.palette().radius.sm,
                    backgroundColor: targetBot() === "anna" ? props.palette().bgActive : props.palette().bgHeader,
                    cursor: "pointer",
                  }}
                >
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(11),
                      fontWeight: targetBot() === "anna" ? "700" : "400",
                      color: targetBot() === "anna" ? props.palette().textPrimary : props.palette().textSecondary,
                    }}
                  >
                    {t(loc(), "common.annaGlobal")}
                  </Text>
                </View>
                <Each of={store.projects()} key={(p) => p.id}>
                  {(p) => {
                    const active = () => targetBot() === p().id;
                    return (
                      <View
                        role="button"
                        testID={`schedule-bot-${p().id}`}
                        onPress={() => targetBot.set(p().id)}
                        style={{
                          paddingHorizontal: 8,
                          paddingVertical: 4,
                          borderRadius: props.palette().radius.sm,
                          backgroundColor: active() ? props.palette().bgActive : props.palette().bgHeader,
                          cursor: "pointer",
                        }}
                      >
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(11),
                            fontWeight: active() ? "700" : "400",
                            color: active() ? props.palette().textPrimary : props.palette().textSecondary,
                          }}
                        >
                          {p().name}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </View>

            {/* Trigger Kind + Expression + Presets */}
            <View style={{ gap: 5 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <View
                  role="button"
                  testID="schedule-kind-cron"
                  onPress={() => switchTriggerKind("cron")}
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    borderRadius: props.palette().radius.sm,
                    backgroundColor: triggerKind() === "cron" ? props.palette().bgActive : props.palette().bgHeader,
                    cursor: "pointer",
                  }}
                >
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(11),
                      fontWeight: triggerKind() === "cron" ? "700" : "400",
                      color: triggerKind() === "cron" ? props.palette().textPrimary : props.palette().textSecondary,
                    }}
                  >
                    {t(loc(), "schedules.kindCron")}
                  </Text>
                </View>
                <View
                  role="button"
                  testID="schedule-kind-interval"
                  onPress={() => switchTriggerKind("interval")}
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    borderRadius: props.palette().radius.sm,
                    backgroundColor: triggerKind() === "interval" ? props.palette().bgActive : props.palette().bgHeader,
                    cursor: "pointer",
                  }}
                >
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(11),
                      fontWeight: triggerKind() === "interval" ? "700" : "400",
                      color: triggerKind() === "interval" ? props.palette().textPrimary : props.palette().textSecondary,
                    }}
                  >
                    {t(loc(), "schedules.kindInterval")}
                  </Text>
                </View>
              </View>

              <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                <View
                  style={{
                    flex: 1,
                    minWidth: 160,
                    backgroundColor: props.palette().bgInput,
                    borderWidth: 1,
                    borderColor: props.palette().lineSubtle,
                    borderRadius: props.palette().radius.sm,
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                  }}
                >
                  <Input
                    testID="schedule-form-expr"
                    value={expression()}
                    placeholder={triggerKind() === "cron" ? "0 9 * * *" : "30m"}
                    onChange={(e) => expression.set(e.value)}
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(12),
                      color: props.palette().textPrimary,
                      placeholderColor: props.palette().textFaint,
                      minHeight: 18,
                      borderWidth: 0,
                    }}
                  />
                </View>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
                  <Each of={triggerKind() === "cron" ? CRON_PRESETS : INTERVAL_PRESETS} key={(p) => p}>
                    {(preset) => (
                      <View
                        role="button"
                        testID={`schedule-preset-${preset()}`}
                        onPress={() => expression.set(preset())}
                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                        style={{
                          paddingHorizontal: 6,
                          paddingVertical: 4,
                          borderRadius: props.palette().radius.sm,
                          backgroundColor: props.palette().bgHeader,
                          cursor: "pointer",
                        }}
                      >
                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted }}>
                          {preset()}
                        </Text>
                      </View>
                    )}
                  </Each>
                </View>
              </View>
            </View>

            {/* Optional Precheck Command */}
            <View style={{ gap: 4 }}>
              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted }}>
                {t(loc(), "schedules.formPrecheck")}
              </Text>
              <View
                style={{
                  backgroundColor: props.palette().bgInput,
                  borderWidth: 1,
                  borderColor: props.palette().lineSubtle,
                  borderRadius: props.palette().radius.sm,
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                }}
              >
                <Input
                  testID="schedule-form-precheck"
                  value={precheckCmd()}
                  placeholder={t(loc(), "schedules.formPrecheckPlaceholder")}
                  onChange={(e) => precheckCmd.set(e.value)}
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(12),
                    color: props.palette().textPrimary,
                    placeholderColor: props.palette().textFaint,
                    minHeight: 18,
                    borderWidth: 0,
                  }}
                />
              </View>
            </View>

            {/* Options: Mode / Session / Grace / Route */}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
              <View style={{ gap: 4 }}>
                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted }}>
                  {t(loc(), "schedules.formOnce")}
                </Text>
                <View style={{ flexDirection: "row", gap: 4 }}>
                  <View
                    role="button"
                    testID="schedule-mode-recurring"
                    onPress={() => once.set(false)}
                    style={{
                      paddingHorizontal: 7,
                      paddingVertical: 4,
                      borderRadius: props.palette().radius.sm,
                      backgroundColor: !once() ? props.palette().bgActive : props.palette().bgHeader,
                      cursor: "pointer",
                    }}
                  >
                    <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: !once() ? props.palette().textPrimary : props.palette().textSecondary }}>
                      {t(loc(), "schedules.modeRecurring")}
                    </Text>
                  </View>
                  <View
                    role="button"
                    testID="schedule-mode-once"
                    onPress={() => once.set(true)}
                    style={{
                      paddingHorizontal: 7,
                      paddingVertical: 4,
                      borderRadius: props.palette().radius.sm,
                      backgroundColor: once() ? props.palette().bgActive : props.palette().bgHeader,
                      cursor: "pointer",
                    }}
                  >
                    <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: once() ? props.palette().amberText : props.palette().textSecondary }}>
                      {t(loc(), "schedules.modeOnce")}
                    </Text>
                  </View>
                </View>
              </View>

              <View style={{ gap: 4 }}>
                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted }}>
                  {t(loc(), "schedules.formSessionMode")}
                </Text>
                <View style={{ flexDirection: "row", gap: 4 }}>
                  <View
                    role="button"
                    testID="schedule-session-fresh"
                    onPress={() => sessionMode.set("fresh")}
                    style={{
                      paddingHorizontal: 7,
                      paddingVertical: 4,
                      borderRadius: props.palette().radius.sm,
                      backgroundColor: sessionMode() === "fresh" ? props.palette().bgActive : props.palette().bgHeader,
                      cursor: "pointer",
                    }}
                  >
                    <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: sessionMode() === "fresh" ? props.palette().textPrimary : props.palette().textSecondary }}>
                      {t(loc(), "schedules.sessionFresh")}
                    </Text>
                  </View>
                  <View
                    role="button"
                    testID="schedule-session-reuse"
                    onPress={() => sessionMode.set("reuse")}
                    style={{
                      paddingHorizontal: 7,
                      paddingVertical: 4,
                      borderRadius: props.palette().radius.sm,
                      backgroundColor: sessionMode() === "reuse" ? props.palette().bgActive : props.palette().bgHeader,
                      cursor: "pointer",
                    }}
                  >
                    <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: sessionMode() === "reuse" ? props.palette().textPrimary : props.palette().textSecondary }}>
                      {t(loc(), "schedules.sessionReuse")}
                    </Text>
                  </View>
                </View>
              </View>

              <View style={{ gap: 4 }}>
                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted }}>
                  {t(loc(), "schedules.formGrace")}
                </Text>
                <View style={{ flexDirection: "row", gap: 4 }}>
                  <Each of={GRACE_PRESETS} key={(m) => m}>
                    {(m) => {
                      const active = () => graceMinutes() === m();
                      return (
                        <View
                          role="button"
                          testID={`schedule-grace-${m()}`}
                          onPress={() => graceMinutes.set(m())}
                          style={{
                            paddingHorizontal: 7,
                            paddingVertical: 4,
                            borderRadius: props.palette().radius.sm,
                            backgroundColor: active() ? props.palette().bgActive : props.palette().bgHeader,
                            cursor: "pointer",
                          }}
                        >
                          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: active() ? props.palette().textPrimary : props.palette().textSecondary }}>
                            {`${m()}m`}
                          </Text>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </View>

              <View style={{ gap: 4 }}>
                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted }}>
                  {t(loc(), "schedules.formResultsTo")}
                </Text>
                <View style={{ flexDirection: "row", gap: 4 }}>
                  <View
                    role="button"
                    testID="schedule-route-bot"
                    onPress={() => resultsTo.set("bot")}
                    style={{
                      paddingHorizontal: 7,
                      paddingVertical: 4,
                      borderRadius: props.palette().radius.sm,
                      backgroundColor: resultsTo() === "bot" ? props.palette().bgActive : props.palette().bgHeader,
                      cursor: "pointer",
                    }}
                  >
                    <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: resultsTo() === "bot" ? props.palette().textPrimary : props.palette().textSecondary }}>
                      {t(loc(), "schedules.resultsBot")}
                    </Text>
                  </View>
                  <View
                    role="button"
                    testID="schedule-route-debrief"
                    onPress={() => resultsTo.set("debrief")}
                    style={{
                      paddingHorizontal: 7,
                      paddingVertical: 4,
                      borderRadius: props.palette().radius.sm,
                      backgroundColor: resultsTo() === "debrief" ? props.palette().bgActive : props.palette().bgHeader,
                      cursor: "pointer",
                    }}
                  >
                    <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: resultsTo() === "debrief" ? props.palette().accentText : props.palette().textSecondary }}>
                      {t(loc(), "schedules.resultsDebrief")}
                    </Text>
                  </View>
                </View>
              </View>
            </View>

            {/* Execution Prompt */}
            <View
              style={{
                backgroundColor: props.palette().bgInput,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
                borderRadius: props.palette().radius.sm,
                paddingHorizontal: 8,
                paddingVertical: 6,
              }}
            >
              <Input
                testID="schedule-form-prompt"
                multiline
                value={prompt()}
                placeholder={t(loc(), "schedules.formPromptPlaceholder")}
                onChange={(e) => prompt.set(e.value)}
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(12),
                  color: props.palette().textPrimary,
                  placeholderColor: props.palette().textFaint,
                  minHeight: 44,
                  borderWidth: 0,
                }}
              />
            </View>

            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
              <View
                role="button"
                testID="schedule-form-cancel"
                onPress={() => {
                  editingId.set(null);
                  formOpen.set(false);
                }}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{
                  paddingHorizontal: 9,
                  paddingVertical: 4,
                  borderRadius: props.palette().radius.sm,
                  cursor: "pointer",
                }}
              >
                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: props.palette().textMuted }}>
                  {t(loc(), "common.cancel")}
                </Text>
              </View>
              <View
                role="button"
                testID="schedule-form-save"
                onPress={saveSchedule}
                hoverStyle={{ opacity: 0.9 }}
                style={{
                  backgroundColor: props.palette().greenSolid,
                  borderRadius: props.palette().radius.sm,
                  paddingHorizontal: 11,
                  paddingVertical: 4,
                  cursor: "pointer",
                }}
              >
                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), fontWeight: "600", color: props.palette().accentFg }}>
                  {t(loc(), "schedules.saveBtn")}
                </Text>
              </View>
            </View>
          </View>
        </If>

        {/* Project-Grouped Schedules List */}
        <If
          when={allSchedules().length > 0}
          else={
            <View
              style={{
                backgroundColor: chrome().cardBg,
                borderWidth: 1,
                borderColor: chrome().borderColor,
                borderRadius: chrome().radius,
                padding: 16,
              }}
            >
              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: props.palette().textMuted }}>
                {t(loc(), "overview.automationsEmpty")}
              </Text>
            </View>
          }
        >
          <View testID="automations-project-groups" style={{ gap: 10 }}>
            <Each of={scheduleGroups()} key={(g) => g.groupKey}>
              {(groupAccessor) => {
                const grp = () => groupAccessor();
                const proj = () => grp().project;
                const pColor = () =>
                  proj() ? projectAccentColor(proj()!) : props.palette().accentBar;
                const logoUrl = () =>
                  proj() ? resolveProjectAvatarLogoUrl(proj()!) : null;
                const groupLabel = () =>
                  proj()?.name || t(loc(), "briefingBoard.globalAnnaGroup");
                const expanded = () => isGroupExpanded(grp().groupKey);
                return (
                  <View
                    testID={`automations-project-group-${grp().groupKey}`}
                    style={{
                      backgroundColor: chrome().cardBg,
                      borderWidth: 1,
                      borderColor: chrome().borderColor,
                      borderRadius: chrome().radius,
                      boxShadow: chrome().cardShadow,
                      paddingHorizontal: 12,
                      paddingVertical: 10,
                      gap: 6,
                    }}
                  >
                    <View
                      role="button"
                      testID={`automations-project-header-${grp().groupKey}`}
                      accessibilityState={{ expanded: expanded() }}
                      onPress={() => toggleGroup(grp().groupKey)}
                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                      style={{
                        ...HOVER_TRANSITION,
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 6,
                        paddingHorizontal: 4,
                        paddingVertical: 3,
                        borderRadius: props.palette().radius.sm,
                        cursor: "pointer",
                      }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                        <If
                          when={Boolean(logoUrl())}
                          else={
                            <View
                              style={{
                                width: 7,
                                height: 7,
                                borderRadius: props.palette().radius.pill,
                                backgroundColor: pColor(),
                                flexShrink: 0,
                              }}
                            />
                          }
                        >
                          <Image
                            src={logoUrl()!}
                            style={{
                              width: 14,
                              height: 14,
                              borderRadius: props.palette().radius.sm > 0 ? 2 : 0,
                              objectFit: "cover",
                              flexShrink: 0,
                            }}
                          />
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
                          {groupLabel()}
                        </Text>
                      </View>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 0 }}>
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(11),
                            color: props.palette().textMuted,
                            fontVariant: ["tabular-nums"],
                          }}
                        >
                          {grp().items.length}
                        </Text>
                      </View>
                    </View>

                    <LazyCollapsible
                      open={expanded}
                      reveal={() => !isAppMotionReduced()}
                      content={() => (
                        <View
                          testID={`automations-project-items-${grp().groupKey}`}
                          style={{ gap: 6, paddingTop: 2 }}
                        >
                          <Each of={grp().items} key={(s) => s.id}>
                            {(scAccessor) => {
                              const sc = () => scAccessor();
                              const dotColor = () => {
                                if (!sc().enabled) return props.palette().textFaint;
                                if (sc().lastStatus === "error") return props.palette().red;
                                if (sc().lastStatus === "skipped_precheck") return props.palette().amber;
                                if (sc().lastStatus === "ok") return props.palette().green;
                                return props.palette().accentBar;
                              };
                              return (
                                <View
                                  testID={`schedule-card-${sc().id}`}
                                  style={{
                                    backgroundColor: chrome().surfaceBg,
                                    borderWidth: 1,
                                    borderColor: props.palette().lineSubtle,
                                    borderRadius: props.palette().radius.sm,
                                    paddingHorizontal: 11,
                                    paddingVertical: 9,
                                    gap: 6,
                                  }}
                                >
                                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                                      <View style={{ width: 6, height: 6, borderRadius: props.palette().radius.pill, backgroundColor: dotColor(), flexShrink: 0 }} />
                                      <Text
                                        style={{
                                          fontFamily: FONT_MONO,
                                          fontSize: fs(12),
                                          fontWeight: "600",
                                          color: sc().enabled ? props.palette().textPrimary : props.palette().textMuted,
                                          numberOfLines: 1,
                                          flexShrink: 1,
                                        }}
                                      >
                                        {sc().name}
                                      </Text>
                                    </View>

                                    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
                                      <View
                                        role="button"
                                        testID={`schedule-run-${sc().id}`}
                                        onPress={() => store.runScheduleNow(sc().id)}
                                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                        style={{
                                          flexDirection: "row",
                                          alignItems: "center",
                                          gap: 4,
                                          paddingHorizontal: 7,
                                          paddingVertical: 3,
                                          borderRadius: props.palette().radius.sm,
                                          backgroundColor: props.palette().bgHeader,
                                          cursor: "pointer",
                                        }}
                                      >
                                        <SolarIcon name="play" size={10} color={props.palette().textSecondary} />
                                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textPrimary }}>
                                          {t(loc(), "schedules.runNowBtn")}
                                        </Text>
                                      </View>

                                      <View
                                        role="button"
                                        testID={`schedule-edit-${sc().id}`}
                                        onPress={() => openEditForm(sc())}
                                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                        style={{
                                          paddingHorizontal: 7,
                                          paddingVertical: 3,
                                          borderRadius: props.palette().radius.sm,
                                          backgroundColor: props.palette().bgHeader,
                                          cursor: "pointer",
                                        }}
                                      >
                                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textSecondary }}>
                                          {t(loc(), "schedules.editBtn")}
                                        </Text>
                                      </View>

                                      <View
                                        role="button"
                                        testID={`schedule-toggle-${sc().id}`}
                                        onPress={() => store.toggleSchedule(sc().id)}
                                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                        style={{
                                          paddingHorizontal: 7,
                                          paddingVertical: 3,
                                          borderRadius: props.palette().radius.sm,
                                          backgroundColor: sc().enabled ? props.palette().bgActive : props.palette().bgHeader,
                                          cursor: "pointer",
                                        }}
                                      >
                                        <Text
                                          style={{
                                            fontFamily: FONT_MONO,
                                            fontSize: fs(11),
                                            fontWeight: "700",
                                            color: sc().enabled ? props.palette().greenText : props.palette().textMuted,
                                          }}
                                        >
                                          {sc().enabled ? t(loc(), "schedules.enabled") : t(loc(), "schedules.paused")}
                                        </Text>
                                      </View>

                                      <View
                                        role="button"
                                        testID={`schedule-delete-${sc().id}`}
                                        onPress={() => store.deleteSchedule(sc().id)}
                                        hoverStyle={{ backgroundColor: props.palette().redTint }}
                                        style={{ padding: 4, borderRadius: props.palette().radius.sm, cursor: "pointer" }}
                                      >
                                        <SolarIcon name="trash" size={12} color={props.palette().textSecondary} />
                                      </View>
                                    </View>
                                  </View>

                                  <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 5 }}>
                                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", height: 20, backgroundColor: props.palette().bgHeader, borderRadius: props.palette().radius.sm, paddingHorizontal: 6 }}>
                                      <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), lineHeight: lh(14), color: props.palette().accentText, numberOfLines: 1 }}>
                                        {sc().triggerKind === "cron"
                                          ? `CRON · ${sc().expression}`
                                          : t(loc(), "schedules.everyInterval", { expr: sc().expression })}
                                      </Text>
                                    </View>
                                    <If when={sc().once}>
                                      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", height: 20, backgroundColor: props.palette().amberTint, borderRadius: props.palette().radius.sm, paddingHorizontal: 5 }}>
                                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), lineHeight: lh(14), fontWeight: "700", color: props.palette().amberText, numberOfLines: 1 }}>
                                          {t(loc(), "schedules.badgeOnce")}
                                        </Text>
                                      </View>
                                    </If>
                                    <If when={Boolean(sc().precheckCmd)}>
                                      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", height: 20, backgroundColor: props.palette().bgHeader, borderRadius: props.palette().radius.sm, paddingHorizontal: 5 }}>
                                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), lineHeight: lh(14), color: props.palette().textSecondary, numberOfLines: 1 }}>
                                          {t(loc(), "schedules.badgePrecheck")}
                                        </Text>
                                      </View>
                                    </If>
                                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", height: 20, backgroundColor: props.palette().bgHeader, borderRadius: props.palette().radius.sm, paddingHorizontal: 5 }}>
                                      <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), lineHeight: lh(14), color: props.palette().textMuted, numberOfLines: 1 }}>
                                        {sc().sessionMode === "reuse"
                                          ? t(loc(), "schedules.badgeReuse")
                                          : t(loc(), "schedules.badgeFresh")}
                                      </Text>
                                    </View>
                                    <If when={sc().resultsTo === "debrief"}>
                                      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", height: 20, backgroundColor: props.palette().bgHeader, borderRadius: props.palette().radius.sm, paddingHorizontal: 5 }}>
                                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), lineHeight: lh(14), color: props.palette().accentText, numberOfLines: 1 }}>
                                          {t(loc(), "schedules.badgeRouteDebrief")}
                                        </Text>
                                      </View>
                                    </If>
                                    <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), lineHeight: lh(14), color: props.palette().textMuted }}>
                                      {t(loc(), "schedules.nextRun", { next: sc().nextRunAt ?? "" })}
                                    </Text>
                                  </View>

                                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textSecondary, lineHeight: lh(17) }}>
                                    {sc().prompt}
                                  </Text>

                                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                                      <If when={sc().lastStatus === "skipped_precheck"}>
                                        <View
                                          testID={`schedule-skipped-badge-${sc().id}`}
                                          style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", height: 20, backgroundColor: props.palette().amberTint, borderRadius: props.palette().radius.sm, paddingHorizontal: 6 }}
                                        >
                                          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), lineHeight: lh(14), fontWeight: "700", color: props.palette().amberText, numberOfLines: 1 }}>
                                            {t(loc(), "schedules.statusSkippedPrecheck")}
                                          </Text>
                                        </View>
                                      </If>
                                      <Text
                                        style={{
                                          fontFamily: FONT_MONO,
                                          fontSize: fs(11),
                                          color:
                                            sc().lastStatus === "ok"
                                              ? props.palette().greenText
                                              : sc().lastStatus === "error"
                                                ? props.palette().redText
                                                : props.palette().textMuted,
                                        }}
                                      >
                                        {sc().lastRunAt
                                          ? t(loc(), "schedules.lastRun", {
                                              time: sc().lastRunAt ?? "",
                                              status: sc().lastStatus.toUpperCase(),
                                            })
                                          : t(loc(), "schedules.neverRun")}
                                      </Text>
                                    </View>
                                    <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textFaint, fontVariant: ["tabular-nums"] }}>
                                      {t(loc(), "schedules.runCount", { count: sc().runCount })}
                                    </Text>
                                  </View>
                                </View>
                              );
                            }}
                          </Each>
                        </View>
                      )}
                    />
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
      </View>
    </Scroll>
  );
}
