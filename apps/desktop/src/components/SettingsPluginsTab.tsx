import { cleanup, effect, keymap, signal, Text, untracked, View, type KeyEvent, type ViewRef } from "nsh";
import { Input, Tooltip } from "nsh/base";
import { LazyCollapsible } from "./MeasuredReveal";
import type { AnnaStore } from "../client/annaClient";
import { hasAnnaPluginDrop } from "../client/pluginPackageBridge";
import { t, type Locale } from "../i18n";
import {
  formatPluginShortcutDisplay,
  pluginShortcutFromKeyEvent,
  RESERVED_PLUGIN_SHORTCUTS,
  type AnnaPluginManifest,
  type AnnaPluginSettingSchema,
  type PluginDefaultOpenMode,
} from "../../../../packages/shared/src/plugin-protocol";
import type { PluginManager } from "../plugins/host/manager";
import { PluginIcon, pluginDescription, pluginDisplayName } from "../plugins/host/PluginPanelHost";
import type { RegisteredPlugin } from "../plugins/host/registry";
import { HOVER_TRANSITION, isAppMotionReduced } from "../theme/motion";
import { floatingSurfaceStyle, FONT_MONO, FONT_SANS, fs, type NordPalette } from "../theme/nord";
import { resolveCardChrome } from "./BriefingBoard";
import { statusBadgeBoxStyle, statusBadgeTextStyle } from "./Badge";
import { structuralActionButtonStyle } from "./Button";
import { SolarIcon } from "./Icons";
import { SegmentedControl } from "./SlidingTabs";

export interface SettingsPluginsTabProps {
  store: AnnaStore;
  palette: () => NordPalette;
  manager: PluginManager;
}

function i18nText(base: string, map: Partial<Record<Locale, string>> | undefined, loc: Locale): string {
  return map?.[loc] ?? base;
}

/** Ordered option entries for a plugin card: built-in "default open mode" first, excluding internal theme settings. */
export type PluginOptionEntry =
  | { kind: "openMode"; key: "__host_openMode" }
  | { kind: "plugin"; key: string; schema: AnnaPluginSettingSchema };

export const THEME_SETTING_KEYS = new Set(["theme", "themeMode", "colorScheme", "appearance"]);

export function buildPluginOptionEntries(settings: readonly AnnaPluginSettingSchema[] | undefined): PluginOptionEntry[] {
  const list = (settings ?? []).filter((s) => !THEME_SETTING_KEYS.has(s.key));
  const openModeEntry: PluginOptionEntry = { kind: "openMode", key: "__host_openMode" };
  const pluginEntries: PluginOptionEntry[] = list.map((schema) => ({ kind: "plugin", key: schema.key, schema }));
  return [openModeEntry, ...pluginEntries];
}

/** Resolves the single-line plain-text install hint key below the Settings → Plugins heading. */
export function resolvePluginInstallHintKey(
  assoc: { supported: boolean; registered: boolean } | null | undefined,
  dropOver: boolean,
): "settings.pluginsDropActive" | "settings.pluginsDropHintAssoc" | "settings.pluginsDropHint" {
  if (dropOver) return "settings.pluginsDropActive";
  return assoc?.supported && assoc.registered
    ? "settings.pluginsDropHintAssoc"
    : "settings.pluginsDropHint";
}

/** Number stepper arithmetic (clamped, step-aligned, float noise removed). */
export function stepPluginNumber(schema: Extract<AnnaPluginSettingSchema, { type: "number" }>, current: number, dir: 1 | -1): number {
  const step = schema.step ?? 1;
  let next = Math.round((current + dir * step) / step) * step;
  next = Number(next.toFixed(6));
  if (typeof schema.min === "number") next = Math.max(schema.min, next);
  if (typeof schema.max === "number") next = Math.min(schema.max, next);
  return next;
}

export function SettingsPluginsTab(props: SettingsPluginsTabProps) {
  const { store, manager } = props;
  const pal = props.palette;
  const loc = () => store.locale();
  const chrome = () => resolveCardChrome(pal());
  const status = signal<{ ok: boolean; text: string } | null>(null);
  const busy = signal(false);
  const dropOver = signal(false);
  // Plugin cards are collapsed by default; click card header or chevron button to smoothly reveal details & options.
  const expandedPlugins = signal<Record<string, boolean>>({});
  const isExpanded = (pluginId: string) => Boolean(expandedPlugins()[pluginId]);
  const toggleExpanded = (pluginId: string) => {
    expandedPlugins.update((cur) => ({ ...cur, [pluginId]: !cur[pluginId] }));
  };

  effect(() => {
    const notice = manager.lastInstallNotice();
    if (!notice) return;
    untracked(() => {
      // Per-plugin update notices already display inline on each plugin card; avoid duplicate green banner at top.
      if (notice.kind === "update") return;
      status.set({
        ok: notice.ok,
        text: notice.id ? t(loc(), "settings.pluginsInstalled", { id: notice.id }) : notice.text,
      });
    });
  });

  // Query Windows HKCU .annaplugin association status & detect local `.annaplugin` updates on mount (30s SWR)
  void manager.refreshAssociationStatus(undefined, { staleTimeMs: 30_000 }).catch(() => {});
  void manager.checkUpdates(undefined, { staleTimeMs: 30_000 }).catch(() => {});

  const cardStyle = () => ({
    backgroundColor: chrome().cardBg,
    borderWidth: 1,
    borderColor: chrome().borderColor,
    borderRadius: chrome().radius,
    boxShadow: chrome().cardShadow,
    paddingHorizontal: 12,
    paddingVertical: 11,
    gap: 10,
  });
  const pluginCardStyle = () => ({
    backgroundColor: chrome().cardBg,
    borderWidth: 1,
    borderColor: chrome().borderColor,
    borderRadius: chrome().radius,
    boxShadow: chrome().cardShadow,
    paddingHorizontal: 12,
    paddingVertical: 10,
  });
  const btnStyle = (disabled = false) => ({
    ...HOVER_TRANSITION,
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: pal().radius.pill,
    borderWidth: 1,
    borderColor: pal().lineDefault,
    backgroundColor: pal().bgFloatingPane,
    opacity: disabled ? 0.45 : 1,
    cursor: disabled ? ("default" as const) : ("pointer" as const),
    flexShrink: 0,
  });
  const btnText = () => ({ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "600" as const, color: pal().textPrimary });

  const run = async (fn: () => Promise<void>) => {
    if (busy()) return;
    busy.set(true);
    try {
      await fn();
    } catch (err) {
      status.set({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      busy.set(false);
    }
  };

  const install = () =>
    run(async () => {
      await manager.pickPackageForInstall();
    });
  const rescan = () =>
    run(async () => {
      const res = await manager.rescan();
      await manager.checkUpdates(undefined, { force: true });
      status.set({ ok: res.rejected.length === 0, text: t(loc(), "settings.pluginsRescanned", { count: res.added.length }) });
    });
  const checkUpdates = () =>
    run(async () => {
      const res = await manager.checkUpdates(undefined, { force: true });
      const count = res.updates.filter((u) => u.hasUpdate).length;
      status.set({
        ok: true,
        text:
          count > 0
            ? t(loc(), "settings.pluginsUpdatesFound", { count })
            : t(loc(), "settings.pluginsUpToDate"),
      });
    });

  return (
    <View
      testID="settings-plugins-tab"
      onFileDragEnter={(e) => {
        if (hasAnnaPluginDrop(e)) dropOver.set(true);
      }}
      onFileDragLeave={() => dropOver.set(false)}
      onFileDrop={(e) => {
        dropOver.set(false);
        void manager.handleDroppedFiles(e);
      }}
      style={{ gap: 10 }}
    >
      <View
        style={{
          ...cardStyle(),
          borderColor: dropOver() ? pal().accentBar : chrome().borderColor,
        }}
      >
        <View style={{ gap: 4 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", rowGap: 6, columnGap: 6, flexWrap: "wrap" }}>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12.5), fontWeight: "700", color: pal().textPrimary, flexShrink: 0 }}>
              {t(loc(), "settings.pluginsTitle")}
            </Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap", minWidth: 0 }}>
              <View
                role="button"
                testID="settings-plugins-check-updates"
                onPress={() => void checkUpdates()}
                hoverStyle={{ backgroundColor: pal().bgHover }}
                style={btnStyle(busy() || manager.checkingUpdates())}
              >
                <SolarIcon
                  name="download"
                  size={12}
                  color={pal().textPrimary}
                />
                <Text style={btnText()}>
                  {manager.checkingUpdates() ? t(loc(), "settings.pluginsCheckingUpdates") : t(loc(), "settings.pluginsCheckUpdates")}
                </Text>
              </View>
              <View role="button" testID="settings-plugins-rescan" onPress={() => void rescan()} hoverStyle={{ backgroundColor: pal().bgHover }} style={btnStyle(busy())}>
                <SolarIcon name="refresh" size={12} color={pal().textPrimary} />
                <Text style={btnText()}>{t(loc(), "settings.pluginsRescan")}</Text>
              </View>
              <View
                role="button"
                testID="settings-plugins-install"
                onPress={() => void install()}
                hoverStyle={{ backgroundColor: pal().structuralActionHoverBg }}
                style={structuralActionButtonStyle(pal(), { disabled: busy(), paddingHorizontal: 10, paddingVertical: 5 })}
              >
                <SolarIcon name="plus" size={12} color={pal().structuralActionFg} />
                <Text style={{ ...btnText(), fontWeight: "600", color: pal().structuralActionFg }}>
                  {t(loc(), "settings.pluginsInstall")}
                </Text>
              </View>
            </View>
          </View>

          <Text
            testID="settings-plugins-install-hint"
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(12),
              color: dropOver() ? pal().accentText : pal().textMuted,
            }}
          >
            {t(loc(), resolvePluginInstallHintKey(manager.associationStatus(), dropOver()))}
          </Text>
        </View>

        <If when={status()}>
          {(st) => (
            <Text testID="settings-plugins-status" style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: st().ok ? pal().greenText : pal().redText }}>
              {st().text}
            </Text>
          )}
        </If>
      </View>

      <If when={manager.all().length === 0}>
        <View testID="settings-plugins-empty" style={{ ...cardStyle(), alignItems: "flex-start", gap: 5 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "700", color: pal().textPrimary }}>
            {t(loc(), "settings.pluginsEmptyTitle")}
          </Text>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: pal().textMuted }}>
            {t(loc(), "settings.pluginsEmptyHint")}
          </Text>
        </View>
      </If>

      <Each of={manager.all()} key={(e) => e.manifest.id}>
        {(entry) => (
          <PluginCard
            entry={entry}
            props={props}
            cardStyle={pluginCardStyle}
            btnStyle={btnStyle}
            btnText={btnText}
            run={run}
            status={status}
            expanded={() => isExpanded(entry().manifest.id)}
            onToggleExpand={() => toggleExpanded(entry().manifest.id)}
          />
        )}
      </Each>
    </View>
  );
}

function PluginCard(p: {
  entry: () => RegisteredPlugin;
  props: SettingsPluginsTabProps;
  cardStyle: () => Record<string, unknown>;
  btnStyle: (disabled?: boolean) => Record<string, unknown>;
  btnText: () => Record<string, unknown>;
  run: (fn: () => Promise<void>) => Promise<void>;
  status: { set: (v: { ok: boolean; text: string } | null) => void };
  expanded: () => boolean;
  onToggleExpand: () => void;
}) {
  const { store, manager } = p.props;
  const pal = p.props.palette;
  const loc = () => store.locale();
  const m = () => p.entry().manifest;
  const id = () => m().id;
  const enabled = () => manager.isEnabled(id()) && Boolean(manager.enabledPlugins().find((e) => e.manifest.id === id()));
  const isExpanded = () => p.expanded();
  const optionEntries = () => buildPluginOptionEntries(m().settings);
  const updateInfo = () => manager.updateInfo(id());
  const hasUpdate = () => Boolean(updateInfo()?.hasUpdate);
  const cardNotice = signal<{ kind: "updated" | "up_to_date" | "error"; text: string } | null>(null);
  const shortcutError = signal<string | null>(null);
  effect(() => {
    if (hasUpdate()) {
      untracked(() => cardNotice.set(null));
    }
  });
  const shortcutInfo = () => manager.shortcutOf(id());
  const defaultShortcutConflictMsg = () => {
    const info = shortcutInfo();
    if (info.source !== "conflict_default" || !info.conflictWith) return null;
    const conflictEntry = manager.all().find((e) => e.manifest.id === info.conflictWith);
    const conflictName = conflictEntry ? pluginDisplayName(conflictEntry.manifest, loc()) : info.conflictWith;
    return t(loc(), "settings.pluginShortcutDefaultConflict", { plugin: conflictName });
  };
  const visibleShortcutNotice = () => shortcutError() ?? defaultShortcutConflictMsg();
  const updateBadgeLabel = () => {
    const info = updateInfo();
    if (info?.candidateVersion && info.candidateVersion !== m().version) {
      return t(loc(), "settings.pluginUpdateAvailableVer", { version: info.candidateVersion });
    }
    return t(loc(), "settings.pluginUpdateAvailable");
  };
  const updatePlugin = () =>
    void p.run(async () => {
      const res = await manager.updatePlugin(id());
      if (res.status === "updated") {
        cardNotice.set({ kind: "updated", text: t(loc(), "settings.pluginUpdateDoneBadge") });
        p.status.set(null);
      } else if (res.status === "up_to_date") {
        cardNotice.set({ kind: "up_to_date", text: t(loc(), "settings.pluginUpToDateBadge") });
        p.status.set(null);
      } else if (res.status === "error") {
        cardNotice.set({ kind: "error", text: res.errors.join("; ") });
        p.status.set({ ok: false, text: res.errors.join("; ") });
      }
    });
  const openPlugin = () => {
    const pid = id();
    void manager.launchPlugin(pid, {
      workspaceId: store.activeProjectId() || "anna",
      openInSidebar: () => store.openPluginView(pid),
    });
  };
  const sourceLabel = () =>
    p.entry().source === "builtin"
      ? t(loc(), "plugins.builtinBadge")
      : p.entry().status === "error"
        ? t(loc(), "plugins.errorBadge")
        : p.entry().status === "unloaded"
          ? t(loc(), "plugins.unloadedBadge")
          : t(loc(), "plugins.directoryBadge");

  return (
    <View testID={`settings-plugin-card-${id()}`} style={p.cardStyle()}>
      {/* Compact card header (wraps cleanly so narrow panes never overflow) */}
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", rowGap: 6, columnGap: 8 }}>
        <View
          role="button"
          testID={`settings-plugin-header-${id()}`}
          accessibilityState={{ expanded: isExpanded() }}
          onPress={p.onToggleExpand}
          hoverStyle={{ opacity: 0.88 }}
          style={{
            ...HOVER_TRANSITION,
            flexGrow: 1,
            flexShrink: 1,
            minWidth: 120,
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            cursor: "pointer",
          }}
        >
          <View
            style={{
              width: 28,
              height: 28,
              borderRadius: pal().radius.sm,
              backgroundColor: m().icon.kind === "svg" ? "transparent" : pal().bgHeader,
              borderWidth: m().icon.kind === "svg" ? 0 : 1,
              borderColor: pal().lineSubtle,
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <PluginIcon
              icon={m().icon}
              size={m().icon.kind === "svg" ? 24 : 15}
              color={
                m().icon.kind === "svg"
                  ? enabled()
                    ? pal().textPrimary
                    : pal().textMuted
                  : enabled()
                    ? pal().accent
                    : pal().textSecondary
              }
              themeMode={pal().mode}
              directory={p.entry().directory}
            />
          </View>
          <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12.5), fontWeight: "700", color: pal().textPrimary, numberOfLines: 1 }}>
              {pluginDisplayName(m(), loc())}
            </Text>
            <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: pal().textFaint, flexShrink: 0 }}>
              {`v${m().version}`}
            </Text>
            <If when={hasUpdate()}>
              <View
                testID={`settings-plugin-update-badge-${id()}`}
                style={statusBadgeBoxStyle(pal(), "accent", { compact: true })}
              >
                <Text style={statusBadgeTextStyle(pal(), "accent", { compact: true })}>
                  {updateBadgeLabel()}
                </Text>
              </View>
            </If>
            <If when={!hasUpdate() && Boolean(cardNotice())}>
              {() => (
                <View
                  testID={`settings-plugin-update-status-${id()}`}
                  style={statusBadgeBoxStyle(
                    pal(),
                    cardNotice()?.kind === "error" ? "danger" : "neutral",
                    { compact: true },
                  )}
                >
                  <Text
                    style={statusBadgeTextStyle(
                      pal(),
                      cardNotice()?.kind === "error" ? "danger" : "neutral",
                      { compact: true },
                    )}
                  >
                    {cardNotice()?.text ?? ""}
                  </Text>
                </View>
              )}
            </If>
          </View>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0, flexWrap: "wrap" }}>
          <PluginShortcutControl
            pluginId={id}
            manager={manager}
            palette={pal}
            locale={loc}
            onError={(msg) => shortcutError.set(msg)}
          />
          <If
            when={p.entry().source === "directory" && Boolean(p.entry().directory)}
            else={
              <View
                testID={`settings-plugin-source-${id()}`}
                style={statusBadgeBoxStyle(pal(), "neutral", { compact: true })}
              >
                <Text style={statusBadgeTextStyle(pal(), "neutral", { compact: true })}>
                  {sourceLabel()}
                </Text>
              </View>
            }
          >
            <View
              role="button"
              testID={`settings-plugin-open-dir-${id()}`}
              onPress={() => {
                const dir = p.entry().directory;
                if (dir) void store.openLocalFilePath(dir, "open");
              }}
              hoverStyle={{ backgroundColor: pal().bgHover }}
              style={{
                ...HOVER_TRANSITION,
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 7,
                paddingVertical: 4,
                borderWidth: 1,
                borderColor: pal().lineSubtle,
                borderRadius: pal().radius.sm,
                backgroundColor: pal().bgInput,
                cursor: "pointer",
                flexShrink: 0,
              }}
            >
              <SolarIcon name="folder" size={11} color={pal().textSecondary} />
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), fontWeight: "500", color: pal().textSecondary }}>
                {sourceLabel()}
              </Text>
            </View>
          </If>

          <SegmentedControl<"on" | "off">
            testID={`settings-plugin-toggle-${id()}`}
            value={() => (enabled() ? "on" : "off")}
            onChange={(v) => {
              const next = v === "on";
              if (next !== enabled()) {
                void p.run(() => manager.setEnabled(id(), next));
              }
            }}
            palette={pal}
            options={() => [
              { id: "on" as const, label: t(loc(), "settings.pluginEnabled"), testID: `settings-plugin-toggle-${id()}-on` },
              { id: "off" as const, label: t(loc(), "settings.pluginDisabled"), testID: `settings-plugin-toggle-${id()}-off` },
            ]}
          />

          <View
            role="button"
            testID={`settings-plugin-expand-${id()}`}
            accessibilityState={{ expanded: isExpanded() }}
            onPress={p.onToggleExpand}
            hoverStyle={{ backgroundColor: pal().bgHover }}
            style={{
              ...HOVER_TRANSITION,
              width: 22,
              height: 22,
              borderRadius: pal().radius.pill,
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
              cursor: "pointer",
            }}
          >
            <SolarIcon
              name={isExpanded() ? "chevron-down" : "chevron-right"}
              size={12}
              color={pal().textMuted}
            />
          </View>
        </View>
      </View>

      <If when={visibleShortcutNotice()}>
        {(msg) => (
          <Text
            testID={`settings-plugin-shortcut-error-${id()}`}
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(10.5),
              color: shortcutError() ? pal().redText : pal().amberText,
              marginTop: 6,
            }}
          >
            {msg()}
          </Text>
        )}
      </If>

      {/* Smoothly revealed detail, general plugin settings & actions */}
      <LazyCollapsible
        open={isExpanded}
        reveal={() => !isAppMotionReduced()}
        content={() => (
          <View
            testID={`settings-plugin-body-${id()}`}
            style={{
              marginTop: 10,
              paddingTop: 10,
              borderTopWidth: 1,
              borderTopColor: pal().lineSubtle,
              gap: 10,
            }}
          >
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: pal().textSecondary }}>
              {pluginDescription(m(), loc())}
            </Text>

            <If when={p.entry().source === "directory" ? ((hasUpdate() ? updateInfo()?.candidatePath : p.entry().sourcePath) ?? null) : null}>
              {(pathText) => (
                <Text
                  testID={`settings-plugin-source-path-${id()}`}
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(10),
                    color: hasUpdate() ? pal().accentText : pal().textFaint,
                    numberOfLines: 1,
                  }}
                >
                  {hasUpdate()
                    ? t(loc(), "settings.pluginCandidateLabel", { path: pathText() })
                    : t(loc(), "settings.pluginSourceLabel", { path: pathText() })}
                </Text>
              )}
            </If>

            <View testID={`settings-plugin-options-${id()}`} style={{ gap: 8 }}>
              <Each of={optionEntries()} key={(o) => o.key}>
                {(opt) => (
                  <If
                    when={opt().kind === "openMode"}
                    else={
                      <SettingRow
                        manifest={m}
                        schema={() => (opt() as Extract<PluginOptionEntry, { kind: "plugin" }>).schema}
                        props={p.props}
                      />
                    }
                  >
                    <DefaultOpenModeRow pluginId={id} props={p.props} />
                  </If>
                )}
              </Each>
            </View>

            <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
              <If when={enabled()}>
                <View
                  role="button"
                  testID={`settings-plugin-open-${id()}`}
                  onPress={openPlugin}
                  hoverStyle={{ backgroundColor: pal().bgHover }}
                  style={p.btnStyle()}
                >
                  <SolarIcon name="external-link" size={12} color={pal().textSecondary} />
                  <Text style={p.btnText()}>{t(loc(), "settings.pluginOpen")}</Text>
                </View>
              </If>
              <If when={p.entry().source === "directory"}>
                <View
                  role="button"
                  testID={`settings-plugin-update-${id()}`}
                  onPress={updatePlugin}
                  hoverStyle={{ backgroundColor: hasUpdate() ? pal().structuralActionHoverBg : pal().bgHover }}
                  style={
                    hasUpdate()
                      ? structuralActionButtonStyle(pal(), { paddingHorizontal: 10, paddingVertical: 5 })
                      : p.btnStyle()
                  }
                >
                  <SolarIcon name="download" size={12} color={hasUpdate() ? pal().structuralActionFg : pal().textSecondary} />
                  <Text style={{ ...p.btnText(), ...(hasUpdate() ? { fontWeight: "600", color: pal().structuralActionFg } : {}) }}>
                    {t(loc(), "settings.pluginUpdate")}
                  </Text>
                </View>
              </If>
              <View
                role="button"
                testID={`settings-plugin-reset-${id()}`}
                onPress={() => {
                  shortcutError.set(null);
                  void p.run(() => manager.resetSettings(id()));
                }}
                hoverStyle={{ backgroundColor: pal().bgHover }}
                style={p.btnStyle()}
              >
                <SolarIcon name="refresh" size={12} color={pal().textSecondary} />
                <Text style={p.btnText()}>{t(loc(), "settings.pluginReset")}</Text>
              </View>
              <If when={p.entry().source === "directory"}>
                <View
                  role="button"
                  testID={`settings-plugin-uninstall-${id()}`}
                  onPress={() =>
                    void p.run(async () => {
                      const pid = id();
                      await manager.uninstall(pid);
                      p.status.set({ ok: true, text: t(loc(), "settings.pluginsUninstalled", { id: pid }) });
                    })
                  }
                  hoverStyle={{ backgroundColor: pal().bgHover }}
                  style={p.btnStyle()}
                >
                  <SolarIcon name="trash" size={12} color={pal().redText} />
                  <Text style={{ ...p.btnText(), color: pal().redText }}>{t(loc(), "settings.pluginUninstall")}</Text>
                </View>
              </If>
            </View>
          </View>
        )}
      />
    </View>
  );
}

const RECORDER_ALNUM_KEYS = "abcdefghijklmnopqrstuvwxyz0123456789".split("");
const RECORDER_FN_KEYS = ["f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "f10", "f12"];
const RECORDER_MOD_PREFIXES = ["ctrl+shift", "alt+shift", "ctrl+alt", "ctrl", "alt"] as const;

let cachedRecorderCombos: readonly string[] | null = null;
function getRecorderKeymapCombos(): readonly string[] {
  if (cachedRecorderCombos) return cachedRecorderCombos;
  const list: string[] = [];
  for (const mod of RECORDER_MOD_PREFIXES) {
    for (const k of RECORDER_ALNUM_KEYS) {
      const combo = `${mod}+${k}`;
      if (!RESERVED_PLUGIN_SHORTCUTS.has(combo)) list.push(combo);
    }
  }
  for (const fn of RECORDER_FN_KEYS) {
    if (!RESERVED_PLUGIN_SHORTCUTS.has(fn)) list.push(fn);
    list.push(`ctrl+shift+${fn}`, `alt+shift+${fn}`);
  }
  cachedRecorderCombos = list;
  return list;
}

function PluginShortcutControl(p: {
  pluginId: () => string;
  manager: PluginManager;
  palette: () => NordPalette;
  locale: () => Locale;
  onError: (msg: string | null) => void;
}) {
  const pal = p.palette;
  const loc = p.locale;
  const recording = signal(false);
  // Plain ref (not a signal!) so mounting plugin cards never schedules an extra reactive commit.
  let recorderEl: ViewRef | null = null;

  const stopRecording = () => {
    if (!untracked(recording)) return;
    recording.set(false);
    p.manager.setRecordingShortcut(false);
  };

  cleanup(() => {
    if (untracked(recording)) {
      p.manager.setRecordingShortcut(false);
    }
  });

  const resolved = () => p.manager.shortcutOf(p.pluginId());
  const displayLabel = () => formatPluginShortcutDisplay(resolved().shortcut);

  const reportValidationReason = (reason: "modifier_required" | "invalid_key" | "reserved") => {
    if (reason === "reserved") {
      p.onError(t(loc(), "settings.pluginShortcutReserved"));
    } else if (reason === "modifier_required") {
      p.onError(t(loc(), "settings.pluginShortcutModifierRequired"));
    } else {
      p.onError(t(loc(), "settings.pluginShortcutInvalid"));
    }
  };

  const applyRecordedShortcut = (canonical: string) => {
    if (!untracked(recording)) return;
    stopRecording();
    const pid = p.pluginId();
    void p.manager.setShortcut(pid, canonical).then((res) => {
      if (res.ok) {
        p.onError(null);
      } else if (res.reason === "conflict") {
        const conflictEntry = p.manager.all().find((e) => e.manifest.id === res.conflictPluginId);
        const pluginName = conflictEntry
          ? pluginDisplayName(conflictEntry.manifest, loc())
          : (res.conflictPluginId ?? "");
        p.onError(
          t(loc(), "settings.pluginShortcutConflict", {
            shortcut: formatPluginShortcutDisplay(canonical),
            plugin: pluginName,
          }),
        );
      } else {
        reportValidationReason(res.reason);
      }
    });
  };

  const clearShortcut = () => {
    stopRecording();
    p.onError(null);
    void p.manager.setShortcut(p.pluginId(), null);
  };

  const startRecording = () => {
    p.onError(null);
    recording.set(true);
    p.manager.setRecordingShortcut(true);
    recorderEl?.focus();
  };

  const handleKeyDown = (e: KeyEvent) => {
    if (!untracked(recording) || e.repeat) return;
    const outcome = pluginShortcutFromKeyEvent(e);
    if (outcome.kind === "modifier_only") return;
    if (outcome.kind === "cancel") {
      stopRecording();
      return;
    }
    if (outcome.kind === "clear") {
      clearShortcut();
      return;
    }
    if (outcome.kind === "invalid") {
      reportValidationReason(outcome.reason);
      return;
    }
    applyRecordedShortcut(outcome.shortcut);
  };

  // Bind temporary recording keymap ONLY while actively recording (zero idle overhead;
  // ensures both real desktop keystrokes and headless `app.keyboard.press(...)` work identically).
  effect(() => {
    if (!recording()) return;
    const bindings: Record<string, () => void> = {
      escape: () => stopRecording(),
      backspace: () => clearShortcut(),
      delete: () => clearShortcut(),
    };
    for (const combo of getRecorderKeymapCombos()) {
      bindings[combo] = () => applyRecordedShortcut(combo);
    }
    try {
      return keymap.bind(bindings, { when: "always", overFocused: true });
    } catch {
      return undefined;
    }
  });

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 0 }}>
      <View
        ref={(el) => {
          recorderEl = el;
        }}
        role="button"
        focusable
        captureKeys={recording() ? "all" : "none"}
        testID={`settings-plugin-shortcut-${p.pluginId()}`}
        accessibilityLabel={
          recording()
            ? t(loc(), "settings.pluginShortcutRecording")
            : displayLabel() || t(loc(), "settings.pluginShortcutPlaceholder")
        }
        accessibilityState={{ selected: recording() }}
        tooltip={
          <Tooltip
            placement="top"
            offset={6}
            delay={320}
            style={{
              ...floatingSurfaceStyle(pal()),
              borderRadius: pal().radius.sm,
              paddingHorizontal: 8,
              paddingVertical: 4,
            }}
          >
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: pal().textPrimary }}>
              {t(loc(), "settings.pluginShortcutTooltip")}
            </Text>
          </Tooltip>
        }
        onPress={() => {
          if (recording()) stopRecording();
          else startRecording();
        }}
        onBlur={() => {
          if (recording()) stopRecording();
        }}
        onKeyDown={handleKeyDown}
        hoverStyle={{ backgroundColor: recording() ? pal().accentTint : pal().bgHover }}
        style={{
          ...HOVER_TRANSITION,
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          paddingHorizontal: 7,
          paddingVertical: 3.5,
          borderRadius: pal().radius.sm,
          borderWidth: 1,
          borderColor: recording()
            ? pal().accentBar
            : displayLabel()
              ? pal().lineDefault
              : pal().lineSubtle,
          backgroundColor: recording() ? pal().accentTint : pal().bgInput,
          cursor: "pointer",
          flexShrink: 0,
        }}
      >
        <Text
          testID={`settings-plugin-shortcut-label-${p.pluginId()}`}
          style={{
            fontFamily: displayLabel() && !recording() ? FONT_MONO : FONT_SANS,
            fontSize: fs(10.5),
            fontWeight: recording() || displayLabel() ? "600" : "400",
            color: recording()
              ? pal().accentText
              : displayLabel()
                ? pal().textPrimary
                : pal().textFaint,
          }}
        >
          {recording()
            ? t(loc(), "settings.pluginShortcutRecording")
            : displayLabel() || t(loc(), "settings.pluginShortcutPlaceholder")}
        </Text>
      </View>

      <If when={!recording() && Boolean(resolved().shortcut)}>
        <View
          role="button"
          testID={`settings-plugin-shortcut-clear-${p.pluginId()}`}
          accessibilityLabel={t(loc(), "settings.pluginShortcutClearA11y")}
          onPress={clearShortcut}
          hoverStyle={{ backgroundColor: pal().bgHover }}
          style={{
            ...HOVER_TRANSITION,
            width: 20,
            height: 20,
            borderRadius: pal().radius.sm,
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
            flexShrink: 0,
          }}
        >
          <SolarIcon name="close" size={11} color={pal().textMuted} />
        </View>
      </If>
    </View>
  );
}

function settingChipStyle(pal: () => NordPalette, active: boolean) {
  return {
    ...HOVER_TRANSITION,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: pal().radius.sm,
    borderWidth: 1,
    borderColor: pal().lineDefault,
    backgroundColor: active ? pal().bgActive : pal().bgInput,
    cursor: "pointer" as const,
  };
}

function DefaultOpenModeRow(p: { pluginId: () => string; props: SettingsPluginsTabProps }) {
  const { store, manager } = p.props;
  const pal = p.props.palette;
  const loc = () => store.locale();
  const mode = () => manager.defaultOpenMode(p.pluginId());
  const setMode = (next: PluginDefaultOpenMode) => void manager.setDefaultOpenMode(p.pluginId(), next);
  const tid = () => `settings-plugin-${p.pluginId()}-openMode`;
  const options: ReadonlyArray<{ value: PluginDefaultOpenMode; labelKey: "settings.pluginOpenModeDocked" | "settings.pluginOpenModeWindow" }> = [
    { value: "docked", labelKey: "settings.pluginOpenModeDocked" },
    { value: "window", labelKey: "settings.pluginOpenModeWindow" },
  ];

  return (
    <View testID={tid()} style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
      <View style={{ flex: 1, minWidth: 140, gap: 2 }}>
        <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: pal().textPrimary }}>
          {t(loc(), "settings.pluginDefaultOpenMode")}
        </Text>
        <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: pal().textMuted }}>
          {t(loc(), "settings.pluginDefaultOpenModeDesc")}
        </Text>
      </View>
      <SegmentedControl<PluginDefaultOpenMode>
        testID={`${tid()}-seg`}
        palette={pal}
        value={mode}
        onChange={setMode}
        options={() =>
          options.map((opt) => ({
            id: opt.value,
            label: t(loc(), opt.labelKey),
            testID: `${tid()}-${opt.value}`,
          }))
        }
      />
    </View>
  );
}

function SettingRow(p: { manifest: () => AnnaPluginManifest; schema: () => AnnaPluginSettingSchema; props: SettingsPluginsTabProps }) {
  const { store, manager } = p.props;
  const pal = p.props.palette;
  const loc = () => store.locale();
  const s = () => p.schema();
  const value = () => manager.settingsValues(p.manifest().id)[s().key];
  const set = (v: unknown) => void manager.setSetting(p.manifest().id, s().key, v);
  const tid = () => `settings-plugin-${p.manifest().id}-${s().key}`;
  const chip = (active: boolean) => settingChipStyle(pal, active);

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
      <View style={{ flex: 1, minWidth: 140, gap: 2 }}>
        <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: pal().textPrimary }}>
          {i18nText(s().label, s().labelI18n, loc())}
        </Text>
        <If when={s().description}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: pal().textMuted }}>
            {i18nText(s().description ?? "", s().descriptionI18n, loc())}
          </Text>
        </If>
      </View>

      <If when={s().type === "boolean"}>
        <View role="button" testID={tid()} accessibilityState={{ checked: value() === true }} onPress={() => set(value() !== true)} style={chip(value() === true)}>
          <Text style={{ fontSize: fs(11), fontWeight: "600", color: value() === true ? pal().accentText : pal().textSecondary }}>
            {value() === true ? "ON" : "OFF"}
          </Text>
        </View>
      </If>

      <If when={s().type === "number" ? (s() as Extract<AnnaPluginSettingSchema, { type: "number" }>) : null}>
        {(num) => (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <View role="button" testID={`${tid()}-dec`} onPress={() => set(stepPluginNumber(num(), Number(value()), -1))} style={chip(false)}>
              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: pal().textPrimary }}>−</Text>
            </View>
            <Text testID={`${tid()}-value`} style={{ fontFamily: FONT_MONO, fontSize: fs(11), minWidth: 36, textAlign: "center", color: pal().textPrimary }}>
              {String(value())}
            </Text>
            <View role="button" testID={`${tid()}-inc`} onPress={() => set(stepPluginNumber(num(), Number(value()), 1))} style={chip(false)}>
              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: pal().textPrimary }}>+</Text>
            </View>
          </View>
        )}
      </If>

      <If when={s().type === "string" ? (s() as Extract<AnnaPluginSettingSchema, { type: "string" }>) : null}>
        {(str) => (
          <Input
            testID={tid()}
            value={String(value() ?? "")}
            placeholder={str().placeholder}
            onChange={(e) => set(e.value)}
            style={{
              minWidth: 160,
              paddingHorizontal: 8,
              paddingVertical: 4,
              fontSize: fs(11),
              color: pal().textPrimary,
              backgroundColor: pal().bgInput,
              borderWidth: 1,
              borderColor: pal().lineDefault,
              borderRadius: pal().radius.sm,
            }}
          />
        )}
      </If>

      <If when={s().type === "select" ? (s() as Extract<AnnaPluginSettingSchema, { type: "select" }>) : null}>
        {(sel) => (
          <SegmentedControl<string>
            testID={`${tid()}-seg`}
            palette={pal}
            value={() => String(value() ?? "")}
            onChange={(next) => set(next)}
            options={() =>
              sel().options.map((opt) => ({
                id: opt.value,
                label: i18nText(opt.label, opt.labelI18n, loc()),
                testID: `${tid()}-${opt.value}`,
              }))
            }
          />
        )}
      </If>
    </View>
  );
}
