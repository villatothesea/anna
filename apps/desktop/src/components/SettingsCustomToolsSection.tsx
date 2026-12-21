import { cleanup, effect, Overlay, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { AnnaStore } from "../client/annaClient";
import {
  validateCustomToolManifest,
  type CustomToolEntryDTO,
  type CustomToolFieldSchema,
  type CustomToolManifestDTO,
  type CustomToolManifestValidationResult,
} from "../client/types";
import { t, type Locale } from "../i18n";
import { glideScroll } from "../theme/glideScroll";
import { HOVER_TRANSITION, isAppMotionReduced } from "../theme/motion";
import { floatingSurfaceStyle, FONT_MONO, FONT_SANS, fs, type NordPalette } from "../theme/nord";
import { statusBadgeBoxStyle, statusBadgeTextStyle, type StatusBadgeTone } from "./Badge";
import { resolveCardChrome } from "./BriefingBoard";
import { structuralActionButtonStyle } from "./Button";
import { SolarIcon } from "./Icons";
import { openExternalWebUrl } from "./MarkdownMessage";
import { LazyCollapsible } from "./MeasuredReveal";
import {
  SettingsExpandChevron,
  settingsCollapsibleBodyStyle,
  settingsCollapsibleCardStyle,
  settingsCollapsibleIconBoxStyle,
} from "./SettingsCollapsibleCard";
import { SegmentedControl } from "./SlidingTabs";

export interface SettingsCustomToolsSectionProps {
  store: AnnaStore;
  palette: () => NordPalette;
}

export interface CustomToolFormDraft {
  id: string;
  name: string;
  description: string;
  homepage: string;
  detectCmd: string;
  versionRegex: string;
  applyCmd: string;
  agentHint: string;
  envText: string;
  fieldsJson: string;
  enabled: boolean;
}

const SAMPLE_SCHEMA_JSON = JSON.stringify(
  [
    {
      key: "preset",
      label: "Mirror Preset",
      type: "select",
      defaultValue: "default",
      options: [
        { value: "default", label: "Default", description: "Use upstream registry" },
        {
          value: "cn",
          label: "CN Mirror",
          description: "Use mainland China mirror",
          env: { TOOL_MIRROR: "https://mirror.example.com" },
        },
      ],
    },
    {
      key: "verbose",
      label: "Verbose Logs",
      type: "toggle",
      defaultValue: false,
    },
    {
      key: "cacheDir",
      label: "Cache Path",
      type: "text",
      placeholder: "Optional custom cache path",
    },
  ],
  null,
  2,
);

/** Parses `KEY=VALUE` lines (or a JSON object string) into an env template record. */
export function parseEnvLines(
  raw: string,
): { ok: true; env: Record<string, string> } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, env: {} };
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { ok: false, error: "env: JSON must be a key/value object" };
      }
      const env: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        env[k.trim()] = String(v ?? "");
      }
      return { ok: true, env };
    } catch (err) {
      return {
        ok: false,
        error: `env: invalid JSON (${err instanceof Error ? err.message : String(err)})`,
      };
    }
  }
  const env: Record<string, string> = {};
  const lines = trimmed.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) {
      return { ok: false, error: `env line ${i + 1}: expected KEY=VALUE` };
    }
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    env[key] = val;
  }
  return { ok: true, env };
}

/** Formats an env template map into `KEY=VALUE` lines for editor display. */
export function formatEnvLines(env?: Record<string, string>): string {
  if (!env) return "";
  return Object.entries(env)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
}

/** Parses optional JSON array of `CustomToolFieldSchema` entries for the dynamic config form. */
export function parseCustomToolFieldsJson(
  raw: string,
): { ok: true; fields: CustomToolFieldSchema[] } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, fields: [] };
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!Array.isArray(parsed)) {
      return { ok: false, error: "fields: must be a JSON array of field schemas" };
    }
    return { ok: true, fields: parsed as CustomToolFieldSchema[] };
  } catch (err) {
    return {
      ok: false,
      error: `fields: invalid JSON (${err instanceof Error ? err.message : String(err)})`,
    };
  }
}

/** Builds and validates a `CustomToolManifestDTO` from the editor modal draft using shared Zod rules. */
export function buildManifestFromCustomToolForm(
  draft: CustomToolFormDraft,
  existing?: CustomToolManifestDTO,
): CustomToolManifestValidationResult {
  const envRes = parseEnvLines(draft.envText);
  if (!envRes.ok) return { ok: false, errors: [envRes.error] };

  const fieldsRes = parseCustomToolFieldsJson(draft.fieldsJson);
  if (!fieldsRes.ok) return { ok: false, errors: [fieldsRes.error] };

  const candidate: Record<string, unknown> = {
    id: draft.id.trim(),
    name: draft.name.trim(),
    enabled: draft.enabled,
    ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
    ...(draft.homepage.trim() ? { homepage: draft.homepage.trim() } : {}),
    ...(draft.detectCmd.trim() ? { detectCmd: draft.detectCmd.trim() } : {}),
    ...(draft.versionRegex.trim() ? { versionRegex: draft.versionRegex.trim() } : {}),
    ...(draft.applyCmd.trim() ? { applyCmd: draft.applyCmd.trim() } : {}),
    ...(draft.agentHint.trim() ? { agentHint: draft.agentHint.trim() } : {}),
    ...(existing?.installCmd ? { installCmd: existing.installCmd } : {}),
    ...(fieldsRes.fields.length > 0 ? { fields: fieldsRes.fields } : {}),
    ...(existing?.values ? { values: existing.values } : {}),
    ...(Object.keys(envRes.env).length > 0 ? { env: envRes.env } : {}),
  };

  return validateCustomToolManifest(candidate);
}

/** Resolves effective value for a dynamic field (`manifest.values[key]` -> `field.defaultValue` -> type fallback). */
export function resolveCustomToolFieldValue(
  manifest: CustomToolManifestDTO,
  field: CustomToolFieldSchema,
): string | boolean {
  const explicit = manifest.values?.[field.key];
  if (explicit !== undefined) return explicit;
  if (field.defaultValue !== undefined) return field.defaultValue;
  if (field.type === "toggle") return false;
  if (field.type === "select") return field.options?.[0]?.value ?? "";
  return "";
}

/** Resolves badge label & semantic tone for a custom CLI tool card. */
export function resolveCustomToolBadgeState(
  entry: CustomToolEntryDTO,
  detecting: boolean,
  locale: Locale,
): { label: string; tone: StatusBadgeTone } {
  if (detecting) {
    return { label: t(locale, "settings.customToolsBadgeDetecting"), tone: "accent" };
  }
  const st = entry.status;
  const ver = st.version?.trim() ? ` v${st.version.trim().replace(/^v/i, "")}` : "";
  if (st.installed && entry.manifest.enabled) {
    return { label: `${t(locale, "settings.customToolsBadgeActive")}${ver}`, tone: "success" };
  }
  if (st.installed) {
    return { label: `${t(locale, "settings.customToolsBadgeInstalled")}${ver}`, tone: "accent" };
  }
  if (st.error?.trim()) {
    return { label: t(locale, "settings.customToolsBadgeError"), tone: "danger" };
  }
  return { label: t(locale, "settings.customToolsBadgeNotInstalled"), tone: "neutral" };
}

function emptyDraft(): CustomToolFormDraft {
  return {
    id: "",
    name: "",
    description: "",
    homepage: "",
    detectCmd: "",
    versionRegex: "",
    applyCmd: "",
    agentHint: "",
    envText: "",
    fieldsJson: "",
    enabled: true,
  };
}

function manifestToDraft(m: CustomToolManifestDTO): CustomToolFormDraft {
  return {
    id: m.id,
    name: m.name,
    description: m.description ?? "",
    homepage: m.homepage ?? "",
    detectCmd: m.detectCmd ?? "",
    versionRegex: m.versionRegex ?? "",
    applyCmd: m.applyCmd ?? "",
    agentHint: m.agentHint ?? "",
    envText: formatEnvLines(m.env),
    fieldsJson: m.fields && m.fields.length > 0 ? JSON.stringify(m.fields, null, 2) : "",
    enabled: m.enabled,
  };
}

function FormTextField(props: {
  palette: () => NordPalette;
  label: string;
  value: () => string;
  onChange: (v: string) => void;
  placeholder?: string;
  testID: string;
  mono?: boolean;
  multiline?: boolean;
  disabled?: boolean;
}) {
  const p = props.palette;
  return (
    <View style={{ gap: 4 }}>
      <Text
        style={{
          fontFamily: FONT_SANS,
          fontSize: fs(11),
          fontWeight: "600",
          color: p().textSecondary,
        }}
      >
        {props.label}
      </Text>
      <View
        style={{
          backgroundColor: props.disabled ? p().bgSurface : p().bgInput,
          borderWidth: 1,
          borderColor: p().lineSubtle,
          borderRadius: p().radius.sm,
          paddingHorizontal: 8,
          paddingVertical: props.multiline ? 6 : 0,
          minHeight: props.multiline ? 62 : 28,
          justifyContent: "center",
          opacity: props.disabled ? 0.65 : 1,
        }}
      >
        <Input
          testID={props.testID}
          value={props.value()}
          placeholder={props.placeholder}
          multiline={props.multiline}
          disabled={props.disabled}
          onChange={(e) => {
            if (!props.disabled) props.onChange(e.value);
          }}
          style={{
            fontFamily: props.mono ? FONT_MONO : FONT_SANS,
            fontSize: fs(11.5),
            color: p().textPrimary,
            placeholderColor: p().textFaint,
            minHeight: props.multiline ? 50 : 16,
            borderWidth: 0,
          }}
        />
      </View>
    </View>
  );
}

export function SettingsCustomToolsSection(props: SettingsCustomToolsSectionProps) {
  const { store } = props;
  const p = props.palette;
  const loc = (): Locale => store.locale();

  const editorOpen = signal(false);
  const editingManifest = signal<CustomToolManifestDTO | null>(null);
  const draft = signal<CustomToolFormDraft>(emptyDraft());
  const formErrors = signal<string[]>([]);
  const saving = signal(false);
  const deleteTarget = signal<CustomToolEntryDTO | null>(null);
  const deleting = signal(false);
  const textFieldDrafts = signal<Record<string, string>>({});
  const expandedTools = signal<Record<string, boolean>>({});
  const isToolExpanded = (toolId: string) => Boolean(expandedTools()[toolId]);
  const toggleToolExpanded = (toolId: string) => {
    expandedTools.update((cur) => ({ ...cur, [toolId]: !cur[toolId] }));
  };
  const notice = signal<{ text: string; tone: "ok" | "error" } | null>(null);
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;

  const showNotice = (text: string, tone: "ok" | "error" = "ok", durationMs = 4000) => {
    notice.set({ text, tone });
    if (noticeTimer !== null) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      notice.set(null);
      noticeTimer = null;
    }, durationMs);
  };

  effect(() => {
    void store.listCustomTools({ silent: true });
  });

  cleanup(() => {
    if (noticeTimer !== null) clearTimeout(noticeTimer);
  });

  const chrome = () => resolveCardChrome(p());
  const tools = () => store.customTools();
  const detectingId = () => store.customToolsDetectingId();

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

  const subtleBtnStyle = (disabled = false) => ({
    ...HOVER_TRANSITION,
    flexDirection: "row" as const,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: p().radius.pill,
    borderWidth: 1,
    borderColor: p().lineDefault,
    backgroundColor: p().bgFloatingPane,
    opacity: disabled ? 0.45 : 1,
    cursor: disabled ? ("default" as const) : ("pointer" as const),
  });

  const primaryBtnStyle = (disabled = false) => ({
    ...HOVER_TRANSITION,
    ...structuralActionButtonStyle(p(), { compact: true, disabled }),
    paddingHorizontal: 11,
    paddingVertical: 5,
  });

  const openCreateModal = () => {
    editingManifest.set(null);
    draft.set(emptyDraft());
    formErrors.set([]);
    editorOpen.set(true);
  };

  const openEditModal = (manifest: CustomToolManifestDTO) => {
    editingManifest.set(manifest);
    draft.set(manifestToDraft(manifest));
    formErrors.set([]);
    editorOpen.set(true);
  };

  const closeEditorModal = () => {
    editorOpen.set(false);
    formErrors.set([]);
  };

  const updateDraft = <K extends keyof CustomToolFormDraft>(key: K, val: CustomToolFormDraft[K]) => {
    draft.update((prev) => ({ ...prev, [key]: val }));
    if (formErrors().length > 0) formErrors.set([]);
  };

  const reportUpsertNotice = (
    name: string,
    res: { applyResult?: { ran: boolean; ok: boolean; error?: string; stderr?: string } },
  ) => {
    if (res.applyResult?.ran) {
      if (res.applyResult.ok) {
        showNotice(t(loc(), "settings.customToolsSavedAppliedNotice", { name }), "ok");
      } else {
        const err = res.applyResult.error || res.applyResult.stderr || "exit != 0";
        showNotice(t(loc(), "settings.customToolsApplyFailedNotice", { name, error: err }), "error", 6000);
      }
      return;
    }
    showNotice(t(loc(), "settings.customToolsSavedNotice", { name }), "ok");
  };

  const handleSaveEditor = async () => {
    if (saving()) return;
    const validated = buildManifestFromCustomToolForm(draft(), editingManifest() ?? undefined);
    if (!validated.ok) {
      formErrors.set(validated.errors);
      return;
    }
    saving.set(true);
    formErrors.set([]);
    try {
      const res = await store.upsertCustomTool({
        manifest: validated.manifest,
        runApply: true,
        detect: true,
      });
      editorOpen.set(false);
      reportUpsertNotice(validated.manifest.name, res);
    } catch (err) {
      formErrors.set([err instanceof Error ? err.message : String(err)]);
    } finally {
      saving.set(false);
    }
  };

  const handlePersistManifestUpdate = async (
    manifest: CustomToolManifestDTO,
    opts?: { detect?: boolean },
  ) => {
    try {
      const res = await store.upsertCustomTool({
        manifest,
        runApply: true,
        detect: opts?.detect ?? false,
      });
      reportUpsertNotice(manifest.name, res);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : String(err), "error", 5000);
    }
  };

  const handleFieldValueChange = async (
    manifest: CustomToolManifestDTO,
    fieldKey: string,
    nextVal: string | boolean,
  ) => {
    const nextManifest: CustomToolManifestDTO = {
      ...manifest,
      values: {
        ...(manifest.values ?? {}),
        [fieldKey]: nextVal,
      },
    };
    await handlePersistManifestUpdate(nextManifest, { detect: false });
  };

  const handleDetect = async (id?: string) => {
    if (detectingId() !== null) return;
    try {
      await store.detectCustomTools(id);
      showNotice(t(loc(), "settings.customToolsDetectedNotice"), "ok");
    } catch (err) {
      showNotice(err instanceof Error ? err.message : String(err), "error", 5000);
    }
  };

  const handleConfirmDelete = async () => {
    const target = deleteTarget();
    if (!target || deleting()) return;
    deleting.set(true);
    try {
      await store.deleteCustomTool(target.manifest.id);
      deleteTarget.set(null);
      showNotice(
        t(loc(), "settings.customToolsDeletedNotice", { name: target.manifest.name }),
        "ok",
      );
    } catch (err) {
      showNotice(err instanceof Error ? err.message : String(err), "error", 5000);
    } finally {
      deleting.set(false);
    }
  };

  return (
    <View testID="settings-custom-tools-section" style={{ gap: 10 }}>
      {/* Section Header */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          flexWrap: "wrap",
          paddingTop: 4,
        }}
      >
        <View style={{ flex: 1, minWidth: 180, gap: 2 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <Text
              testID="custom-tools-section-title"
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(12.5),
                fontWeight: "700",
                color: p().textPrimary,
              }}
            >
              {t(loc(), "settings.customToolsSectionTitle")}
            </Text>
            <View style={statusBadgeBoxStyle(p(), "neutral", { compact: true })}>
              <Text style={statusBadgeTextStyle(p(), "neutral", { compact: true })}>
                {String(tools().length)}
              </Text>
            </View>
          </View>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: p().textMuted }}>
            {t(loc(), "settings.customToolsSectionSub")}
          </Text>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <If when={tools().length > 0}>
            <View
              role="button"
              testID="custom-tools-detect-all-btn"
              accessibilityState={{ disabled: detectingId() !== null }}
              onPress={() => void handleDetect(undefined)}
              hoverStyle={detectingId() !== null ? undefined : { backgroundColor: p().bgHover }}
              style={subtleBtnStyle(detectingId() !== null)}
            >
              <SolarIcon name="refresh" size={11} color={p().textSecondary} />
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: p().textPrimary }}>
                {detectingId() === "__all__"
                  ? t(loc(), "settings.customToolsDetecting")
                  : t(loc(), "settings.customToolsDetectAllBtn")}
              </Text>
            </View>
          </If>

          <View
            role="button"
            testID="custom-tools-add-btn"
            onPress={openCreateModal}
            hoverStyle={{ backgroundColor: p().structuralActionHoverBg }}
            style={primaryBtnStyle(false)}
          >
            <SolarIcon name="plus" size={12} color={p().structuralActionFg} />
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(11.5),
                fontWeight: "600",
                color: p().structuralActionFg,
              }}
            >
              {t(loc(), "settings.customToolsAddBtn")}
            </Text>
          </View>
        </View>
      </View>

      {/* Store Error Banner */}
      <If when={Boolean(store.customToolsError())}>
        <View
          testID="custom-tools-error-banner"
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 10,
            paddingVertical: 7,
            borderRadius: p().radius.sm,
            backgroundColor: p().redTint,
          }}
        >
          <SolarIcon name="danger-triangle" size={12} color={p().redText} />
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: p().redText, flex: 1 }}>
            {store.customToolsError() ?? ""}
          </Text>
        </View>
      </If>

      {/* Transient Save / Apply / Detect Feedback Banner */}
      <If when={Boolean(notice())}>
        <View
          testID="custom-tools-notice-banner"
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 10,
            paddingVertical: 7,
            borderRadius: p().radius.sm,
            backgroundColor: notice()?.tone === "error" ? p().redTint : p().greenTint,
          }}
        >
          <SolarIcon
            name={notice()?.tone === "error" ? "danger-triangle" : "check-circle"}
            size={12}
            color={notice()?.tone === "error" ? p().redText : p().greenText}
          />
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(11),
              color: notice()?.tone === "error" ? p().redText : p().greenText,
              flex: 1,
            }}
          >
            {notice()?.text ?? ""}
          </Text>
        </View>
      </If>

      {/* Empty State or Declarative Custom Tool Cards */}
      <If
        when={tools().length > 0}
        else={
          <View
            testID="custom-tools-empty"
            style={{
              ...cardStyle(),
              alignItems: "center",
              paddingVertical: 18,
              gap: 8,
            }}
          >
            <View
              style={{
                width: 32,
                height: 32,
                borderRadius: p().radius.sm,
                backgroundColor: p().bgHeader,
                borderWidth: 1,
                borderColor: p().lineSubtle,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <SolarIcon name="terminal" size={16} color={p().textSecondary} />
            </View>
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(12.5),
                fontWeight: "600",
                color: p().textPrimary,
              }}
            >
              {t(loc(), "settings.customToolsEmptyTitle")}
            </Text>
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(11),
                color: p().textMuted,
                textAlign: "center",
                maxWidth: 440,
              }}
            >
              {t(loc(), "settings.customToolsEmptyDesc")}
            </Text>
            <View
              role="button"
              testID="custom-tools-empty-add-btn"
              onPress={openCreateModal}
              hoverStyle={{ backgroundColor: p().structuralActionHoverBg }}
              style={primaryBtnStyle(false)}
            >
              <SolarIcon name="plus" size={12} color={p().structuralActionFg} />
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11.5),
                  fontWeight: "600",
                  color: p().structuralActionFg,
                }}
              >
                {t(loc(), "settings.customToolsEmptyCta")}
              </Text>
            </View>
          </View>
        }
      >
        <View testID="custom-tools-list" style={{ gap: 10 }}>
          <Each of={tools()} key={(entry) => entry.manifest.id}>
            {(entryAcc) => {
              const entry = () => entryAcc();
              const manifest = () => entry().manifest;
              const status = () => entry().status;
              const id = () => manifest().id;
              const isDetecting = () => detectingId() === id() || detectingId() === "__all__";
              const badge = () => resolveCustomToolBadgeState(entry(), isDetecting(), loc());
              const envCount = () => Object.keys(status().resolvedEnv ?? {}).length;
              const fields = () => manifest().fields ?? [];
              const expanded = () => isToolExpanded(id());

              return (
                <View testID={`custom-tool-card-${id()}`} style={settingsCollapsibleCardStyle(p())}>
                  {/* Compact Plugin-style single-row collapsible header */}
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      flexWrap: "wrap",
                      rowGap: 6,
                      columnGap: 8,
                    }}
                  >
                    <View
                      role="button"
                      testID={`custom-tool-header-${id()}`}
                      accessibilityState={{ expanded: expanded() }}
                      onPress={() => toggleToolExpanded(id())}
                      hoverStyle={{ opacity: 0.88 }}
                      style={{
                        ...HOVER_TRANSITION,
                        flexGrow: 1,
                        flexShrink: 1,
                        minWidth: 140,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 8,
                        cursor: "pointer",
                      }}
                    >
                      <View style={settingsCollapsibleIconBoxStyle(p())}>
                        <SolarIcon name="terminal" size={15} color={p().textPrimary} />
                      </View>
                      <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <Text
                          testID={`custom-tool-name-${id()}`}
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(12.5),
                            fontWeight: "700",
                            color: p().textPrimary,
                            numberOfLines: 1,
                          }}
                        >
                          {manifest().name}
                        </Text>
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(10.5),
                            color: p().textFaint,
                            flexShrink: 0,
                          }}
                        >
                          {id()}
                        </Text>
                        <View
                          testID={`custom-tool-status-${id()}`}
                          style={statusBadgeBoxStyle(p(), badge().tone, { compact: true })}
                        >
                          <Text style={statusBadgeTextStyle(p(), badge().tone, { compact: true })}>
                            {badge().label}
                          </Text>
                        </View>
                      </View>
                    </View>

                    {/* Right Header Controls: Enable Switch + Chevron */}
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0, flexWrap: "wrap" }}>
                      <SegmentedControl<"off" | "on">
                        testID={`custom-tool-toggle-${id()}`}
                        mono
                        value={() => (manifest().enabled ? "on" : "off")}
                        onChange={(v) => {
                          const nextEnabled = v === "on";
                          if (nextEnabled === manifest().enabled) return;
                          void handlePersistManifestUpdate({ ...manifest(), enabled: nextEnabled });
                        }}
                        palette={p}
                        options={() => [
                          {
                            id: "off" as const,
                            label: t(loc(), "settings.fastshToggleOff"),
                            testID: `custom-tool-toggle-off-${id()}`,
                          },
                          {
                            id: "on" as const,
                            label: t(loc(), "settings.fastshToggleOn"),
                            testID: `custom-tool-toggle-on-${id()}`,
                          },
                        ]}
                      />

                      <SettingsExpandChevron
                        testID={`custom-tool-expand-${id()}`}
                        expanded={expanded}
                        onPress={() => toggleToolExpanded(id())}
                        palette={p}
                      />
                    </View>
                  </View>

                  <LazyCollapsible
                    open={expanded}
                    reveal={() => !isAppMotionReduced()}
                    testID={`custom-tool-reveal-${id()}`}
                    content={() => (
                      <View testID={`custom-tool-body-${id()}`} style={settingsCollapsibleBodyStyle(p())}>
                        <If when={Boolean(manifest().description?.trim() || manifest().homepage?.trim())}>
                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 8,
                              flexWrap: "wrap",
                            }}
                          >
                            <If when={Boolean(manifest().description?.trim())}>
                              <Text
                                style={{
                                  fontFamily: FONT_SANS,
                                  fontSize: fs(11),
                                  color: p().textSecondary,
                                  flex: 1,
                                  minWidth: 140,
                                }}
                              >
                                {manifest().description}
                              </Text>
                            </If>
                            <If when={Boolean(manifest().homepage?.trim())}>
                              <View
                                role="button"
                                testID={`custom-tool-homepage-${id()}`}
                                accessibilityLabel={manifest().homepage ?? ""}
                                onPress={() => void openExternalWebUrl(manifest().homepage!)}
                                hoverStyle={{ backgroundColor: p().bgHover }}
                                style={{
                                  ...HOVER_TRANSITION,
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: 4,
                                  paddingHorizontal: 7,
                                  paddingVertical: 4,
                                  borderRadius: p().radius.sm,
                                  borderWidth: 1,
                                  borderColor: p().lineSubtle,
                                  backgroundColor: p().bgHeader,
                                  cursor: "pointer",
                                  flexShrink: 0,
                                }}
                              >
                                <SolarIcon name="external-link" size={11} color={p().textSecondary} />
                                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: p().textSecondary }}>
                                  {t(loc(), "settings.toolsRepoLink")}
                                </Text>
                              </View>
                            </If>
                          </View>
                        </If>

                  {/* Metadata Strip: detectCmd / resolvedEnv count / agentHint / detect error */}
                  <If
                    when={Boolean(
                      manifest().detectCmd?.trim() ||
                        manifest().agentHint?.trim() ||
                        envCount() > 0 ||
                        status().error?.trim(),
                    )}
                  >
                    <View
                      testID={`custom-tool-meta-${id()}`}
                      style={{
                        backgroundColor: p().bgInput,
                        borderWidth: 1,
                        borderColor: p().lineSubtle,
                        borderRadius: p().radius.sm,
                        paddingHorizontal: 10,
                        paddingVertical: 7,
                        gap: 4,
                      }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                        <If when={Boolean(manifest().detectCmd?.trim())}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: p().textMuted }}>
                              {t(loc(), "settings.customToolsDetectCmdLabel")}
                            </Text>
                            <Text
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(10.5),
                                color: p().textSecondary,
                              }}
                            >
                              {manifest().detectCmd}
                            </Text>
                          </View>
                        </If>
                        <If when={envCount() > 0}>
                          <Text
                            testID={`custom-tool-env-count-${id()}`}
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(10.5),
                              color: p().accentText,
                            }}
                          >
                            {t(loc(), "settings.customToolsEnvCount", { count: envCount() })}
                          </Text>
                        </If>
                      </View>
                      <If when={Boolean(manifest().agentHint?.trim())}>
                        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 5 }}>
                          <Text
                            style={{
                              fontFamily: FONT_SANS,
                              fontSize: fs(10.5),
                              color: p().textMuted,
                              flexShrink: 0,
                            }}
                          >
                            {t(loc(), "settings.customToolsAgentHintLabel")}
                          </Text>
                          <Text
                            style={{
                              fontFamily: FONT_SANS,
                              fontSize: fs(10.5),
                              color: p().textSecondary,
                              flex: 1,
                              minWidth: 0,
                            }}
                          >
                            {manifest().agentHint}
                          </Text>
                        </View>
                      </If>
                      <If when={Boolean(status().error?.trim())}>
                        <Text
                          testID={`custom-tool-detect-error-${id()}`}
                          style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: p().redText }}
                        >
                          {status().error}
                        </Text>
                      </If>
                    </View>
                  </If>

                  {/* Dynamic Form Fields (select / toggle / text / dir) */}
                  <If when={fields().length > 0}>
                    <View
                      testID={`custom-tool-fields-${id()}`}
                      style={{
                        backgroundColor: p().bgInput,
                        borderWidth: 1,
                        borderColor: p().lineSubtle,
                        borderRadius: p().radius.sm,
                        paddingHorizontal: 10,
                        paddingVertical: 8,
                        gap: 8,
                      }}
                    >
                      <Each of={fields()} key={(f) => f.key}>
                        {(fieldAcc) => {
                          const field = () => fieldAcc();
                          const fKey = () => field().key;
                          const draftKey = () => `${id()}::${fKey()}`;
                          const currentVal = () => resolveCustomToolFieldValue(manifest(), field());

                          return (
                            <View testID={`custom-tool-field-row-${id()}-${fKey()}`} style={{ gap: 4 }}>
                              <If when={field().type === "select"}>
                                <View style={{ gap: 5 }}>
                                  <Text
                                    style={{
                                      fontFamily: FONT_SANS,
                                      fontSize: fs(11),
                                      fontWeight: "600",
                                      color: p().textSecondary,
                                    }}
                                  >
                                    {field().label}
                                  </Text>
                                  <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                                    <Each of={field().options ?? []} key={(opt) => opt.value}>
                                      {(optAcc) => {
                                        const opt = () => optAcc();
                                        const active = () => String(currentVal()) === opt().value;
                                        return (
                                          <View
                                            role="button"
                                            testID={`custom-tool-field-${id()}-${fKey()}-opt-${opt().value}`}
                                            accessibilityState={{ selected: active() }}
                                            onPress={() => {
                                              if (active()) return;
                                              void handleFieldValueChange(manifest(), fKey(), opt().value);
                                            }}
                                            hoverStyle={active() ? undefined : { backgroundColor: p().bgHover }}
                                            style={{
                                              ...HOVER_TRANSITION,
                                              paddingHorizontal: 9,
                                              paddingVertical: 4,
                                              borderRadius: p().radius.sm,
                                              borderWidth: 1,
                                              borderColor: active() ? p().accent : p().lineDefault,
                                              backgroundColor: active() ? p().accentTint : p().bgSurface,
                                              cursor: "pointer",
                                            }}
                                          >
                                            <Text
                                              style={{
                                                fontFamily: FONT_SANS,
                                                fontSize: fs(11),
                                                fontWeight: active() ? "600" : "500",
                                                color: active() ? p().accentText : p().textPrimary,
                                              }}
                                            >
                                              {opt().label}
                                            </Text>
                                          </View>
                                        );
                                      }}
                                    </Each>
                                  </View>
                                  <If
                                    when={Boolean(
                                      field().options?.find((o) => o.value === String(currentVal()))?.description,
                                    )}
                                  >
                                    <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: p().textMuted }}>
                                      {field().options?.find((o) => o.value === String(currentVal()))?.description ?? ""}
                                    </Text>
                                  </If>
                                </View>
                              </If>

                              <If when={field().type === "toggle"}>
                                <View
                                  style={{
                                    flexDirection: "row",
                                    alignItems: "center",
                                    justifyContent: "space-between",
                                    gap: 8,
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontFamily: FONT_SANS,
                                      fontSize: fs(11),
                                      fontWeight: "600",
                                      color: p().textSecondary,
                                    }}
                                  >
                                    {field().label}
                                  </Text>
                                  <SegmentedControl<"off" | "on">
                                    testID={`custom-tool-field-${id()}-${fKey()}`}
                                    mono
                                    value={() => (Boolean(currentVal()) ? "on" : "off")}
                                    onChange={(v) => {
                                      const nextBool = v === "on";
                                      if (nextBool === Boolean(currentVal())) return;
                                      void handleFieldValueChange(manifest(), fKey(), nextBool);
                                    }}
                                    palette={p}
                                    options={() => [
                                      {
                                        id: "off" as const,
                                        label: t(loc(), "settings.fastshToggleOff"),
                                        testID: `custom-tool-field-${id()}-${fKey()}-off`,
                                      },
                                      {
                                        id: "on" as const,
                                        label: t(loc(), "settings.fastshToggleOn"),
                                        testID: `custom-tool-field-${id()}-${fKey()}-on`,
                                      },
                                    ]}
                                  />
                                </View>
                              </If>

                              <If when={field().type === "text" || field().type === "dir"}>
                                {() => {
                                  const displayText = () => {
                                    const drafts = textFieldDrafts();
                                    return draftKey() in drafts ? drafts[draftKey()]! : String(currentVal() ?? "");
                                  };
                                  const isDirty = () =>
                                    draftKey() in textFieldDrafts() &&
                                    textFieldDrafts()[draftKey()] !== String(currentVal() ?? "");

                                  return (
                                    <View style={{ gap: 4 }}>
                                      <Text
                                        style={{
                                          fontFamily: FONT_SANS,
                                          fontSize: fs(11),
                                          fontWeight: "600",
                                          color: p().textSecondary,
                                        }}
                                      >
                                        {field().label}
                                      </Text>
                                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                                        <View
                                          style={{
                                            flex: 1,
                                            minWidth: 0,
                                            backgroundColor: p().bgSurface,
                                            borderWidth: 1,
                                            borderColor: p().lineSubtle,
                                            borderRadius: p().radius.sm,
                                            paddingHorizontal: 8,
                                            minHeight: 28,
                                            justifyContent: "center",
                                          }}
                                        >
                                          <Input
                                            testID={`custom-tool-field-${id()}-${fKey()}`}
                                            value={displayText()}
                                            placeholder={field().placeholder}
                                            onChange={(e) => {
                                              const k = draftKey();
                                              textFieldDrafts.update((prev) => ({ ...prev, [k]: e.value }));
                                            }}
                                            onSubmit={() => {
                                              const val = displayText();
                                              const k = draftKey();
                                              textFieldDrafts.update((prev) => {
                                                const next = { ...prev };
                                                delete next[k];
                                                return next;
                                              });
                                              void handleFieldValueChange(manifest(), fKey(), val);
                                            }}
                                            style={{
                                              fontFamily: FONT_MONO,
                                              fontSize: fs(11),
                                              color: p().textPrimary,
                                              placeholderColor: p().textFaint,
                                              borderWidth: 0,
                                            }}
                                          />
                                        </View>
                                        <If when={isDirty()}>
                                          <View
                                            role="button"
                                            testID={`custom-tool-field-${id()}-${fKey()}-save`}
                                            onPress={() => {
                                              const val = displayText();
                                              const k = draftKey();
                                              textFieldDrafts.update((prev) => {
                                                const next = { ...prev };
                                                delete next[k];
                                                return next;
                                              });
                                              void handleFieldValueChange(manifest(), fKey(), val);
                                            }}
                                            hoverStyle={{ backgroundColor: p().structuralActionHoverBg }}
                                            style={primaryBtnStyle(false)}
                                          >
                                            <Text
                                              style={{
                                                fontFamily: FONT_SANS,
                                                fontSize: fs(11),
                                                fontWeight: "600",
                                                color: p().structuralActionFg,
                                              }}
                                            >
                                              {t(loc(), "settings.customToolsSaveBtn")}
                                            </Text>
                                          </View>
                                        </If>
                                      </View>
                                    </View>
                                  );
                                }}
                              </If>
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  </If>

                  {/* Card Footer Actions */}
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <View
                      role="button"
                      testID={`custom-tool-detect-${id()}`}
                      accessibilityState={{ disabled: isDetecting() }}
                      onPress={() => void handleDetect(id())}
                      hoverStyle={isDetecting() ? undefined : { backgroundColor: p().bgHover }}
                      style={subtleBtnStyle(isDetecting())}
                    >
                      <SolarIcon name="refresh" size={11} color={p().textSecondary} />
                      <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: p().textPrimary }}>
                        {isDetecting()
                          ? t(loc(), "settings.customToolsDetecting")
                          : t(loc(), "settings.customToolsDetectBtn")}
                      </Text>
                    </View>

                    <View
                      role="button"
                      testID={`custom-tool-edit-${id()}`}
                      onPress={() => openEditModal(manifest())}
                      hoverStyle={{ backgroundColor: p().bgHover }}
                      style={subtleBtnStyle(false)}
                    >
                      <SolarIcon name="edit" size={11} color={p().textSecondary} />
                      <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: p().textPrimary }}>
                        {t(loc(), "settings.customToolsEditBtn")}
                      </Text>
                    </View>

                    <View style={{ flex: 1 }} />

                    <View
                      role="button"
                      testID={`custom-tool-delete-${id()}`}
                      onPress={() => deleteTarget.set(entry())}
                      hoverStyle={{ backgroundColor: p().redTint }}
                      style={subtleBtnStyle(false)}
                    >
                      <SolarIcon name="trash" size={11} color={p().redText} />
                      <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: p().redText }}>
                        {t(loc(), "settings.customToolsDeleteBtn")}
                      </Text>
                    </View>
                  </View>
                      </View>
                    )}
                  />
                </View>
              );
            }}
          </Each>
        </View>
      </If>

      {/* Add / Edit Custom CLI Tool Modal */}
      <If when={editorOpen()}>
        <Overlay
          onCancel={closeEditorModal}
          onPressOutside={closeEditorModal}
          style={{
            flex: 1,
            backgroundColor: "rgba(15, 19, 26, 0.56)",
            alignItems: "center",
            justifyContent: "center",
            padding: 20,
          }}
        >
          <View
            testID="custom-tool-editor-modal"
            style={{
              ...floatingSurfaceStyle(p(), "modal"),
              width: 560,
              maxWidth: "100%",
              maxHeight: "90%",
              borderRadius: p().radius.md,
              padding: 16,
              gap: 12,
            }}
          >
            {/* Modal Header */}
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <SolarIcon name="terminal" size={15} color={p().accentText} />
                <Text
                  testID="custom-tool-editor-title"
                  style={{ fontFamily: FONT_SANS, fontSize: fs(14), fontWeight: "700", color: p().textPrimary }}
                >
                  {editingManifest()
                    ? t(loc(), "settings.customToolsModalEditTitle")
                    : t(loc(), "settings.customToolsModalCreateTitle")}
                </Text>
              </View>
              <View
                role="button"
                testID="custom-tool-editor-close"
                onPress={closeEditorModal}
                hoverStyle={{ backgroundColor: p().bgHover }}
                style={{
                  ...HOVER_TRANSITION,
                  width: 24,
                  height: 24,
                  borderRadius: p().radius.sm,
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                }}
              >
                <SolarIcon name="close" size={12} color={p().textSecondary} />
              </View>
            </View>

            {/* Scrollable Form Fields */}
            <Scroll {...glideScroll()} style={{ maxHeight: 460 }} contentStyle={{ gap: 9, paddingRight: 4 }}>
              <View style={{ flexDirection: "row", gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <FormTextField
                    palette={p}
                    testID="custom-tool-form-id"
                    label={t(loc(), "settings.customToolsFieldId")}
                    placeholder={t(loc(), "settings.customToolsFieldIdPlaceholder")}
                    value={() => draft().id}
                    onChange={(v) => updateDraft("id", v)}
                    mono
                    disabled={Boolean(editingManifest())}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <FormTextField
                    palette={p}
                    testID="custom-tool-form-name"
                    label={t(loc(), "settings.customToolsFieldName")}
                    placeholder={t(loc(), "settings.customToolsFieldNamePlaceholder")}
                    value={() => draft().name}
                    onChange={(v) => updateDraft("name", v)}
                  />
                </View>
              </View>

              <FormTextField
                palette={p}
                testID="custom-tool-form-desc"
                label={t(loc(), "settings.customToolsFieldDesc")}
                placeholder={t(loc(), "settings.customToolsFieldDescPlaceholder")}
                value={() => draft().description}
                onChange={(v) => updateDraft("description", v)}
              />

              <View style={{ flexDirection: "row", gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <FormTextField
                    palette={p}
                    testID="custom-tool-form-detect-cmd"
                    label={t(loc(), "settings.customToolsFieldDetectCmd")}
                    placeholder={t(loc(), "settings.customToolsFieldDetectCmdPlaceholder")}
                    value={() => draft().detectCmd}
                    onChange={(v) => updateDraft("detectCmd", v)}
                    mono
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <FormTextField
                    palette={p}
                    testID="custom-tool-form-version-regex"
                    label={t(loc(), "settings.customToolsFieldVersionRegex")}
                    placeholder={t(loc(), "settings.customToolsFieldVersionRegexPlaceholder")}
                    value={() => draft().versionRegex}
                    onChange={(v) => updateDraft("versionRegex", v)}
                    mono
                  />
                </View>
              </View>

              <FormTextField
                palette={p}
                testID="custom-tool-form-apply-cmd"
                label={t(loc(), "settings.customToolsFieldApplyCmd")}
                placeholder={t(loc(), "settings.customToolsFieldApplyCmdPlaceholder")}
                value={() => draft().applyCmd}
                onChange={(v) => updateDraft("applyCmd", v)}
                mono
              />

              <FormTextField
                palette={p}
                testID="custom-tool-form-agent-hint"
                label={t(loc(), "settings.customToolsFieldAgentHint")}
                placeholder={t(loc(), "settings.customToolsFieldAgentHintPlaceholder")}
                value={() => draft().agentHint}
                onChange={(v) => updateDraft("agentHint", v)}
              />

              <FormTextField
                palette={p}
                testID="custom-tool-form-homepage"
                label={t(loc(), "settings.customToolsFieldHomepage")}
                placeholder="https://..."
                value={() => draft().homepage}
                onChange={(v) => updateDraft("homepage", v)}
                mono
              />

              <FormTextField
                palette={p}
                testID="custom-tool-form-env"
                label={t(loc(), "settings.customToolsFieldEnv")}
                placeholder={t(loc(), "settings.customToolsFieldEnvPlaceholder")}
                value={() => draft().envText}
                onChange={(v) => updateDraft("envText", v)}
                mono
                multiline
              />

              <View style={{ gap: 4 }}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "600", color: p().textSecondary }}>
                    {t(loc(), "settings.customToolsFieldSchema")}
                  </Text>
                  <View
                    role="button"
                    testID="custom-tool-form-insert-template"
                    onPress={() => updateDraft("fieldsJson", SAMPLE_SCHEMA_JSON)}
                    hoverStyle={{ backgroundColor: p().bgHover }}
                    style={{
                      ...HOVER_TRANSITION,
                      paddingHorizontal: 7,
                      paddingVertical: 2,
                      borderRadius: p().radius.sm,
                      backgroundColor: p().bgSurface,
                      cursor: "pointer",
                    }}
                  >
                    <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: p().accentText }}>
                      {t(loc(), "settings.customToolsInsertTemplate")}
                    </Text>
                  </View>
                </View>
                <View
                  style={{
                    backgroundColor: p().bgInput,
                    borderWidth: 1,
                    borderColor: p().lineSubtle,
                    borderRadius: p().radius.sm,
                    paddingHorizontal: 8,
                    paddingVertical: 6,
                    minHeight: 74,
                  }}
                >
                  <Input
                    testID="custom-tool-form-schema"
                    value={draft().fieldsJson}
                    placeholder={t(loc(), "settings.customToolsFieldSchemaPlaceholder")}
                    multiline
                    onChange={(e) => updateDraft("fieldsJson", e.value)}
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(11),
                      color: p().textPrimary,
                      placeholderColor: p().textFaint,
                      minHeight: 62,
                      borderWidth: 0,
                    }}
                  />
                </View>
              </View>
            </Scroll>

            {/* Validation Errors */}
            <If when={formErrors().length > 0}>
              <View
                testID="custom-tool-form-error"
                style={{
                  backgroundColor: p().redTint,
                  borderRadius: p().radius.sm,
                  paddingHorizontal: 10,
                  paddingVertical: 7,
                  gap: 3,
                }}
              >
                <Each of={formErrors()} key="index">
                  {(errAcc) => (
                    <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: p().redText }}>
                      {errAcc()}
                    </Text>
                  )}
                </Each>
              </View>
            </If>

            {/* Modal Footer */}
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 8 }}>
              <View
                role="button"
                testID="custom-tool-form-cancel-btn"
                onPress={closeEditorModal}
                hoverStyle={{ backgroundColor: p().bgHover }}
                style={subtleBtnStyle(false)}
              >
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: p().textPrimary }}>
                  {t(loc(), "settings.customToolsCancelBtn")}
                </Text>
              </View>
              <View
                role="button"
                testID="custom-tool-form-save-btn"
                accessibilityState={{ disabled: saving() }}
                onPress={() => void handleSaveEditor()}
                hoverStyle={saving() ? undefined : { backgroundColor: p().structuralActionHoverBg }}
                style={primaryBtnStyle(saving())}
              >
                <SolarIcon name="check" size={12} color={p().structuralActionFg} />
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11.5),
                    fontWeight: "600",
                    color: p().structuralActionFg,
                  }}
                >
                  {t(loc(), "settings.customToolsSaveBtn")}
                </Text>
              </View>
            </View>
          </View>
        </Overlay>
      </If>

      {/* Delete Confirmation Modal */}
      <If when={Boolean(deleteTarget())}>
        <Overlay
          onCancel={() => deleteTarget.set(null)}
          onPressOutside={() => deleteTarget.set(null)}
          style={{
            flex: 1,
            backgroundColor: "rgba(15, 19, 26, 0.56)",
            alignItems: "center",
            justifyContent: "center",
            padding: 20,
          }}
        >
          <View
            testID="custom-tool-delete-modal"
            style={{
              ...floatingSurfaceStyle(p(), "modal"),
              width: 420,
              maxWidth: "100%",
              borderRadius: p().radius.md,
              padding: 16,
              gap: 12,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <SolarIcon name="danger-triangle" size={15} color={p().redText} />
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(13.5), fontWeight: "700", color: p().textPrimary }}>
                {t(loc(), "settings.customToolsDeleteTitle")}
              </Text>
            </View>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: p().textSecondary }}>
              {t(loc(), "settings.customToolsDeleteDesc", {
                name: deleteTarget()?.manifest.name ?? "",
                id: deleteTarget()?.manifest.id ?? "",
              })}
            </Text>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 8 }}>
              <View
                role="button"
                testID="custom-tool-delete-cancel-btn"
                onPress={() => deleteTarget.set(null)}
                hoverStyle={{ backgroundColor: p().bgHover }}
                style={subtleBtnStyle(false)}
              >
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: p().textPrimary }}>
                  {t(loc(), "settings.customToolsCancelBtn")}
                </Text>
              </View>
              <View
                role="button"
                testID="custom-tool-delete-confirm-btn"
                accessibilityState={{ disabled: deleting() }}
                onPress={() => void handleConfirmDelete()}
                hoverStyle={{ backgroundColor: p().redTint }}
                style={{
                  ...subtleBtnStyle(deleting()),
                  borderColor: p().red,
                  backgroundColor: p().redTint,
                }}
              >
                <SolarIcon name="trash" size={11} color={p().redText} />
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: p().redText }}>
                  {t(loc(), "settings.customToolsDeleteConfirmBtn")}
                </Text>
              </View>
            </View>
          </View>
        </Overlay>
      </If>
    </View>
  );
}
