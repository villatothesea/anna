import { computed, Image, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { LazyCollapsible } from "./MeasuredReveal";
import type { AnnaStore } from "../client/annaClient";
import type { HookActionType, HookEventType, HookRule, Project } from "../client/types";
import { t, type NoParamTranslationKey } from "../i18n";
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

const HOOK_EVENTS: readonly { id: HookEventType; label: string }[] = [
  { id: "worktree.setup", label: "worktree.setup" },
  { id: "worktree.teardown", label: "worktree.teardown" },
  { id: "subagent.done", label: "subagent.done" },
  { id: "worktree.merged", label: "worktree.merged" },
  { id: "decision.created", label: "decision.created" },
];

const HOOK_ACTIONS: readonly {
  id: HookActionType;
  labelKey: NoParamTranslationKey;
  placeholderKey: NoParamTranslationKey;
}[] = [
  { id: "powershell", labelKey: "hooks.actionPowershell", placeholderKey: "hooks.placeholderPowershell" },
  { id: "webhook", labelKey: "hooks.actionWebhook", placeholderKey: "hooks.placeholderWebhook" },
  { id: "notification", labelKey: "hooks.actionNotification", placeholderKey: "hooks.placeholderNotification" },
];

export const GLOBAL_HOOK_GROUP_KEY = GLOBAL_ARCHIVE_GROUP_KEY;

export interface HookProjectGroup {
  groupKey: string;
  project: Project | null;
  items: HookRule[];
}

/**
 * Groups hooks by their owning project (`scope === project.id`),
 * placing global (`"global"`) or unattributed hooks into a dedicated fallback group at the end.
 */
export function groupHooksByProject(
  hooks: readonly HookRule[],
  projects: readonly Project[],
): HookProjectGroup[] {
  const projectById = new Map<string, Project>();
  for (const p of projects) {
    if (p && p.id) projectById.set(p.id, p);
  }

  const byKey = new Map<string, HookProjectGroup>();
  const projectOrder: HookProjectGroup[] = [];
  let globalGroup: HookProjectGroup | null = null;

  for (const h of hooks) {
    const matchedProject =
      h.scope && h.scope !== "global" ? (projectById.get(h.scope) ?? null) : null;
    if (matchedProject) {
      let grp = byKey.get(matchedProject.id);
      if (!grp) {
        grp = { groupKey: matchedProject.id, project: matchedProject, items: [] };
        byKey.set(matchedProject.id, grp);
        projectOrder.push(grp);
      }
      grp.items.push(h);
    } else {
      if (!globalGroup) {
        globalGroup = { groupKey: GLOBAL_HOOK_GROUP_KEY, project: null, items: [] };
      }
      globalGroup.items.push(h);
    }
  }

  return globalGroup ? [...projectOrder, globalGroup] : projectOrder;
}

export interface HooksViewProps {
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
}

export function HooksView(props: HooksViewProps) {
  const { store } = props;
  const loc = () => store.locale();
  const chrome = () => resolveCardChrome(props.palette());

  const scopeFilter = signal<string>("all");
  const formOpen = signal(false);
  const editingId = signal<string | null>(null);
  const hookName = signal("");
  const hookScope = signal<string>("global");
  const hookEvent = signal<HookEventType>("subagent.done");
  const hookAction = signal<HookActionType>("powershell");
  const hookTarget = signal("");

  const collapsedGroupKeys = signal<Record<string, boolean>>({});
  const isGroupExpanded = (groupKey: string) => !collapsedGroupKeys()[groupKey];
  const toggleGroup = (groupKey: string) => {
    collapsedGroupKeys.update((cur) => ({ ...cur, [groupKey]: !cur[groupKey] }));
  };

  const allHooks = () => store.settings().hooks;
  const enabledCount = computed(() => allHooks().filter((h) => h.enabled).length);
  const filteredHooks = computed(() => {
    const f = scopeFilter();
    const all = allHooks();
    if (f === "all") return all;
    return all.filter((h) => h.scope === f);
  });
  const hookGroups = computed<HookProjectGroup[]>(() =>
    groupHooksByProject(filteredHooks(), store.projects()),
  );

  const actionLabel = (actionType: HookActionType) => {
    const found = HOOK_ACTIONS.find((a) => a.id === actionType);
    return found ? t(loc(), found.labelKey) : actionType;
  };

  const currentPlaceholder = () => {
    const found = HOOK_ACTIONS.find((a) => a.id === hookAction());
    return found ? t(loc(), found.placeholderKey) : "";
  };

  const openNewForm = () => {
    if (formOpen() && editingId() === null) {
      formOpen.set(false);
      return;
    }
    editingId.set(null);
    hookName.set("");
    hookScope.set(scopeFilter() === "all" ? "global" : scopeFilter());
    hookEvent.set("subagent.done");
    hookAction.set("powershell");
    hookTarget.set("");
    formOpen.set(true);
  };

  const openEditForm = (h: HookRule) => {
    editingId.set(h.id);
    hookName.set(h.name);
    hookScope.set(h.scope || "global");
    hookEvent.set(h.event);
    hookAction.set(h.actionType);
    hookTarget.set(h.target);
    formOpen.set(true);
  };

  const saveHook = () => {
    const target = hookTarget().trim();
    if (!target) return;
    const existing = editingId() ? allHooks().find((h) => h.id === editingId()) : undefined;
    const name = hookName().trim() || `${hookEvent()} · ${actionLabel(hookAction())}`;
    store.upsertHook({
      id: existing?.id ?? `hook-${Date.now()}`,
      name,
      scope: hookScope(),
      event: hookEvent(),
      actionType: hookAction(),
      target,
      enabled: existing?.enabled ?? true,
      lastTriggeredAt: existing?.lastTriggeredAt ?? null,
      lastStatus: existing?.lastStatus ?? "idle",
    });
    editingId.set(null);
    formOpen.set(false);
  };

  const projectAccentColor = (p: Project) =>
    resolveProjectAccent(p.accentIndex, props.themeMode()).color;

  return (
    <Scroll {...glideScroll()}
      testID="center-hooks-pane"
      style={{ flex: 1, backgroundColor: props.palette().bgBase }}
      contentStyle={{ padding: 16, alignItems: "center" }}
    >
      <View testID="hooks-panel" style={{ width: "100%", maxWidth: 800, gap: 12 }}>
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
              <SolarIcon name="bolt" size={14} color={props.palette().textSecondary} />
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(13), fontWeight: "700", color: props.palette().textPrimary }}>
                {t(loc(), "hooks.title")}
              </Text>
              <Text
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(11),
                  color: props.palette().textMuted,
                  fontVariant: ["tabular-nums"],
                }}
              >
                {`${enabledCount()}/${allHooks().length}`}
              </Text>
            </View>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textMuted }}>
              {t(loc(), "hooks.subtitle")}
            </Text>
            <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().accentText, marginTop: 2 }}>
              {t(loc(), "hooks.endpointHint")}
            </Text>
          </View>

          <View
            role="button"
            testID="hooks-new-btn"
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
              {formOpen() && editingId() === null ? t(loc(), "common.cancel") : t(loc(), "hooks.newBtn")}
            </Text>
          </View>
        </View>

        {/* Scope Filter Strip */}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
          <View
            role="button"
            testID="hooks-filter-all"
            onPress={() => scopeFilter.set("all")}
            style={{
              paddingHorizontal: 9,
              paddingVertical: 4,
              borderRadius: props.palette().radius.sm,
              borderWidth: 1,
              borderColor: scopeFilter() === "all" ? props.palette().lineStrong : props.palette().lineSubtle,
              backgroundColor: scopeFilter() === "all" ? props.palette().bgActive : chrome().chipBg,
              cursor: "pointer",
            }}
          >
            <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), fontWeight: scopeFilter() === "all" ? "700" : "400", color: scopeFilter() === "all" ? props.palette().textPrimary : props.palette().textMuted }}>
              {t(loc(), "hooks.filterAll", { count: allHooks().length })}
            </Text>
          </View>
          <View
            role="button"
            testID="hooks-filter-global"
            onPress={() => scopeFilter.set("global")}
            style={{
              paddingHorizontal: 9,
              paddingVertical: 4,
              borderRadius: props.palette().radius.sm,
              borderWidth: 1,
              borderColor: scopeFilter() === "global" ? props.palette().lineStrong : props.palette().lineSubtle,
              backgroundColor: scopeFilter() === "global" ? props.palette().bgActive : chrome().chipBg,
              cursor: "pointer",
            }}
          >
            <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), fontWeight: scopeFilter() === "global" ? "700" : "400", color: scopeFilter() === "global" ? props.palette().textPrimary : props.palette().textMuted }}>
              {t(loc(), "hooks.filterGlobal")}
            </Text>
          </View>
          <Each of={store.projects()} key={(p) => p.id}>
            {(p) => {
              const active = () => scopeFilter() === p().id;
              return (
                <View
                  role="button"
                  testID={`hooks-filter-${p().id}`}
                  onPress={() => scopeFilter.set(p().id)}
                  style={{
                    paddingHorizontal: 9,
                    paddingVertical: 4,
                    borderRadius: props.palette().radius.sm,
                    borderWidth: 1,
                    borderColor: active() ? props.palette().lineStrong : props.palette().lineSubtle,
                    backgroundColor: active() ? props.palette().bgActive : chrome().chipBg,
                    cursor: "pointer",
                  }}
                >
                  <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), fontWeight: active() ? "700" : "400", color: active() ? props.palette().textPrimary : props.palette().textMuted }}>
                    {p().name}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>

        {/* Inline Create / Edit Hook Form */}
        <If when={formOpen()}>
          <View
            testID="hook-editor-form"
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
              {editingId() ? t(loc(), "hooks.formEditTitle") : t(loc(), "hooks.formTitle")}
            </Text>

            <View style={{ backgroundColor: props.palette().bgInput, borderWidth: 1, borderColor: props.palette().lineSubtle, borderRadius: props.palette().radius.sm, paddingHorizontal: 8, paddingVertical: 5 }}>
              <Input
                testID="hook-form-name"
                value={hookName()}
                placeholder={t(loc(), "hooks.formNamePlaceholder")}
                onChange={(e) => hookName.set(e.value)}
                style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: props.palette().textPrimary, placeholderColor: props.palette().textFaint, minHeight: 18, borderWidth: 0 }}
              />
            </View>

            {/* Scope Picker */}
            <View style={{ gap: 4 }}>
              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted }}>
                {t(loc(), "hooks.formScope")}
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
                <View
                  role="button"
                  testID="hook-scope-global"
                  onPress={() => hookScope.set("global")}
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 3,
                    borderRadius: props.palette().radius.sm,
                    backgroundColor: hookScope() === "global" ? props.palette().bgActive : props.palette().bgHeader,
                    cursor: "pointer",
                  }}
                >
                  <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), fontWeight: hookScope() === "global" ? "700" : "400", color: hookScope() === "global" ? props.palette().textPrimary : props.palette().textSecondary }}>
                    {t(loc(), "hooks.filterGlobal")}
                  </Text>
                </View>
                <Each of={store.projects()} key={(p) => p.id}>
                  {(p) => {
                    const active = () => hookScope() === p().id;
                    return (
                      <View
                        role="button"
                        testID={`hook-scope-${p().id}`}
                        onPress={() => hookScope.set(p().id)}
                        style={{
                          paddingHorizontal: 8,
                          paddingVertical: 3,
                          borderRadius: props.palette().radius.sm,
                          backgroundColor: active() ? props.palette().bgActive : props.palette().bgHeader,
                          cursor: "pointer",
                        }}
                      >
                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), fontWeight: active() ? "700" : "400", color: active() ? props.palette().textPrimary : props.palette().textSecondary }}>
                          {p().name}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </View>

            {/* Event Type Picker */}
            <View style={{ gap: 4 }}>
              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted }}>
                {t(loc(), "hooks.formEvent")}
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
                <Each of={HOOK_EVENTS} key={(e) => e.id}>
                  {(ev) => {
                    const active = () => hookEvent() === ev().id;
                    return (
                      <View
                        role="button"
                        testID={`hook-event-${ev().id}`}
                        onPress={() => hookEvent.set(ev().id)}
                        style={{
                          paddingHorizontal: 7,
                          paddingVertical: 3,
                          borderRadius: props.palette().radius.sm,
                          backgroundColor: active() ? props.palette().bgActive : props.palette().bgHeader,
                          cursor: "pointer",
                        }}
                      >
                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), fontWeight: active() ? "700" : "400", color: active() ? props.palette().textPrimary : props.palette().textSecondary }}>
                          {ev().label}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </View>

            {/* Action Type Picker */}
            <View style={{ gap: 4 }}>
              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted }}>
                {t(loc(), "hooks.formAction")}
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
                <Each of={HOOK_ACTIONS} key={(a) => a.id}>
                  {(act) => {
                    const active = () => hookAction() === act().id;
                    return (
                      <View
                        role="button"
                        testID={`hook-action-${act().id}`}
                        onPress={() => hookAction.set(act().id)}
                        style={{
                          paddingHorizontal: 8,
                          paddingVertical: 4,
                          borderRadius: props.palette().radius.sm,
                          backgroundColor: active() ? props.palette().bgActive : props.palette().bgHeader,
                          cursor: "pointer",
                        }}
                      >
                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), fontWeight: active() ? "700" : "400", color: active() ? props.palette().textPrimary : props.palette().textSecondary }}>
                          {t(loc(), act().labelKey)}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </View>

            {/* Target Command / URL / Message */}
            <View style={{ backgroundColor: props.palette().bgInput, borderWidth: 1, borderColor: props.palette().lineSubtle, borderRadius: props.palette().radius.sm, paddingHorizontal: 8, paddingVertical: 5 }}>
              <Input
                testID="hook-form-target"
                value={hookTarget()}
                placeholder={currentPlaceholder()}
                onChange={(e) => hookTarget.set(e.value)}
                style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: props.palette().textPrimary, placeholderColor: props.palette().textFaint, minHeight: 20, borderWidth: 0 }}
              />
            </View>

            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
              <View
                role="button"
                testID="hook-form-cancel"
                onPress={() => {
                  editingId.set(null);
                  formOpen.set(false);
                }}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{ paddingHorizontal: 9, paddingVertical: 4, borderRadius: props.palette().radius.sm, cursor: "pointer" }}
              >
                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: props.palette().textMuted }}>
                  {t(loc(), "common.cancel")}
                </Text>
              </View>
              <View
                role="button"
                testID="hook-form-save"
                onPress={saveHook}
                hoverStyle={{ opacity: 0.9 }}
                style={{ backgroundColor: props.palette().greenSolid, borderRadius: props.palette().radius.sm, paddingHorizontal: 11, paddingVertical: 4, cursor: "pointer" }}
              >
                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), fontWeight: "600", color: props.palette().accentFg }}>
                  {t(loc(), "hooks.saveBtn")}
                </Text>
              </View>
            </View>
          </View>
        </If>

        {/* Project / Global Grouped Hooks List */}
        <View testID="hooks-project-groups" style={{ gap: 10 }}>
          <Each of={hookGroups()} key={(g) => g.groupKey}>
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
                  testID={`hooks-project-group-${grp().groupKey}`}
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
                    testID={`hooks-project-header-${grp().groupKey}`}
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
                      <View testID={`hooks-project-items-${grp().groupKey}`} style={{ gap: 6, paddingTop: 2 }}>
                        <Each of={grp().items} key={(h) => h.id}>
                          {(hookAccessor) => {
                            const h = () => hookAccessor();
                            const dotColor = () => {
                              if (!h().enabled) return props.palette().textFaint;
                              if (h().lastStatus === "error") return props.palette().red;
                              if (h().lastStatus === "ok") return props.palette().green;
                              return props.palette().accentBar;
                            };
                            return (
                              <View
                                testID={`hook-card-${h().id}`}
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
                                        color: h().enabled ? props.palette().textPrimary : props.palette().textMuted,
                                        numberOfLines: 1,
                                        flexShrink: 1,
                                      }}
                                    >
                                      {h().name}
                                    </Text>
                                  </View>

                                  <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
                                    <View
                                      role="button"
                                      testID={`hook-test-${h().id}`}
                                      onPress={() => store.testHook(h().id)}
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
                                        {t(loc(), "hooks.testBtn")}
                                      </Text>
                                    </View>

                                    <View
                                      role="button"
                                      testID={`hook-edit-${h().id}`}
                                      onPress={() => openEditForm(h())}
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
                                        {t(loc(), "hooks.editBtn")}
                                      </Text>
                                    </View>

                                    <View
                                      role="button"
                                      testID={`hook-toggle-${h().id}`}
                                      onPress={() => store.toggleHook(h().id)}
                                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                      style={{
                                        paddingHorizontal: 7,
                                        paddingVertical: 3,
                                        borderRadius: props.palette().radius.sm,
                                        backgroundColor: h().enabled ? props.palette().bgActive : props.palette().bgHeader,
                                        cursor: "pointer",
                                      }}
                                    >
                                      <Text
                                        style={{
                                          fontFamily: FONT_MONO,
                                          fontSize: fs(11),
                                          fontWeight: "700",
                                          color: h().enabled ? props.palette().greenText : props.palette().textMuted,
                                        }}
                                      >
                                        {h().enabled ? t(loc(), "hooks.enabled") : t(loc(), "hooks.disabled")}
                                      </Text>
                                    </View>

                                    <View
                                      role="button"
                                      testID={`hook-delete-${h().id}`}
                                      onPress={() => store.deleteHook(h().id)}
                                      hoverStyle={{ backgroundColor: props.palette().redTint }}
                                      style={{ padding: 4, borderRadius: props.palette().radius.sm, cursor: "pointer" }}
                                    >
                                      <SolarIcon name="trash" size={12} color={props.palette().textSecondary} />
                                    </View>
                                  </View>
                                </View>

                                <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", height: 20, backgroundColor: props.palette().bgHeader, borderRadius: props.palette().radius.sm, paddingHorizontal: 6 }}>
                                    <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), lineHeight: lh(14), fontWeight: "700", color: props.palette().accentText, numberOfLines: 1 }}>
                                      {h().event}
                                    </Text>
                                  </View>
                                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", height: 20, backgroundColor: props.palette().bgHeader, borderRadius: props.palette().radius.sm, paddingHorizontal: 6 }}>
                                    <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), lineHeight: lh(14), color: props.palette().textMuted, numberOfLines: 1 }}>
                                      {actionLabel(h().actionType)}
                                    </Text>
                                  </View>
                                </View>

                                <Text
                                  style={{
                                    fontFamily: FONT_MONO,
                                    fontSize: fs(11),
                                    color: props.palette().textSecondary,
                                    backgroundColor: props.palette().bgHeader,
                                    borderRadius: props.palette().radius.sm,
                                    paddingHorizontal: 7,
                                    paddingVertical: 4,
                                  }}
                                >
                                  {h().target}
                                </Text>

                                <Text
                                  style={{
                                    fontFamily: FONT_MONO,
                                    fontSize: fs(11),
                                    color:
                                      h().lastStatus === "ok"
                                        ? props.palette().greenText
                                        : h().lastStatus === "error"
                                          ? props.palette().redText
                                          : props.palette().textMuted,
                                  }}
                                >
                                  {h().lastTriggeredAt
                                    ? t(loc(), "schedules.lastRun", {
                                        time: h().lastTriggeredAt ?? "",
                                        status: h().lastStatus.toUpperCase(),
                                      })
                                    : t(loc(), "hooks.neverTriggered")}
                                </Text>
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
      </View>
    </Scroll>
  );
}
