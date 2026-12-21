import { effect, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { AnnaStore } from "../client/annaClient";
import { RESERVED_MCP_NAMES } from "../client/externalMcpHelper";
import type {
  BotGroup,
  ExternalMcpBindingsDTO,
  ExternalMcpJsonValidationResultDTO,
  ExternalMcpScope,
  ExternalMcpServerDTO,
  ExternalMcpTransport,
  Project,
  SubAgent,
} from "../client/types";
import { t, type Locale } from "../i18n";
import { HOVER_TRANSITION, isAppMotionReduced } from "../theme/motion";
import { FONT_MONO, FONT_SANS, fs, lh, type NordPalette } from "../theme/nord";
import { resolveCardChrome } from "./BriefingBoard";
import { statusBadgeBoxStyle, statusBadgeTextStyle } from "./Badge";
import { structuralActionButtonStyle } from "./Button";
import { SolarIcon } from "./Icons";
import { getSidebarVisibleAgents } from "./LeftSidebar";
import { LazyCollapsible } from "./MeasuredReveal";
import {
  SettingsExpandChevron,
  settingsCollapsibleBodyStyle,
  settingsCollapsibleCardStyle,
  settingsCollapsibleIconBoxStyle,
} from "./SettingsCollapsibleCard";
import { partitionProjectsByGroups } from "./sidebarGroupsAndDrag";
import { SegmentedControl } from "./SlidingTabs";

export interface BindableAgentOption {
  id: string;
  code: string;
  projectName: string;
  /** True when this option is an already-bound historical agent not currently shown in the left sidebar. */
  historical?: boolean;
}

/**
 * Collects the exact set of agents currently visible in the left sidebar (matching the
 * sidebar's project grouping/order and per-project agent filter & priority order), plus
 * any already-selected historical subAgentIds so existing bindings remain visible and
 * removable without crashing or polluting unselected options.
 */
export function resolveMcpBindableAgents(params: {
  activeProjects: readonly Project[];
  allProjects: readonly Project[];
  botGroups: readonly BotGroup[];
  isSubAgentActive: (a: SubAgent) => boolean;
  pendingCount: (projectId: string) => number;
  selectedSubAgentIds?: readonly string[];
}): BindableAgentOption[] {
  const projectVisibleAgents = (p: Project): SubAgent[] =>
    getSidebarVisibleAgents(p.agents, params.isSubAgentActive);

  const partitioned = partitionProjectsByGroups(params.activeProjects, params.botGroups, {
    isBusyOrActive: (p) =>
      projectVisibleAgents(p).length > 0 || params.pendingCount(p.id) > 0,
    runningSubAgentCount: (p) =>
      projectVisibleAgents(p).filter((x) => params.isSubAgentActive(x)).length,
    pendingCount: (p) => params.pendingCount(p.id),
  });
  const orderedProjects: Project[] = [
    ...partitioned.groups.flatMap((g) => g.projects),
    ...partitioned.ungrouped,
  ];

  const out: BindableAgentOption[] = [];
  const seen = new Set<string>();
  for (const proj of orderedProjects) {
    for (const ag of projectVisibleAgents(proj)) {
      if (seen.has(ag.id)) continue;
      seen.add(ag.id);
      out.push({ id: ag.id, code: ag.code, projectName: proj.name });
    }
  }

  for (const rawId of params.selectedSubAgentIds ?? []) {
    const aid = typeof rawId === "string" ? rawId.trim() : "";
    if (!aid || seen.has(aid)) continue;
    seen.add(aid);
    let matched: BindableAgentOption | null = null;
    for (const p of params.allProjects) {
      const ag = p.agents.find((a) => a.id === aid);
      if (ag) {
        matched = { id: ag.id, code: ag.code, projectName: p.name, historical: true };
        break;
      }
    }
    out.push(matched ?? { id: aid, code: aid, projectName: "", historical: true });
  }

  return out;
}

export interface SettingsMcpTabProps {
  store: AnnaStore;
  palette: () => NordPalette;
}

interface KvRow {
  id: string;
  key: string;
  value: string;
}

const TRANSPORT_OPTIONS: readonly { id: ExternalMcpTransport; label: string; testID: string }[] = [
  { id: "stdio", label: "stdio", testID: "mcp-form-transport-stdio" },
  { id: "http", label: "http", testID: "mcp-form-transport-http" },
  { id: "sse", label: "sse", testID: "mcp-form-transport-sse" },
];

let kvSeq = 1;
function makeKvRow(key = "", value = ""): KvRow {
  return { id: `kv_${kvSeq++}`, key, value };
}

function recordToKvRows(rec: Record<string, string>): KvRow[] {
  const entries = Object.entries(rec);
  return entries.map(([k, v]) => makeKvRow(k, v));
}

function kvRowsToRecord(rows: readonly KvRow[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const row of rows) {
    const k = row.key.trim();
    if (!k) continue;
    out[k] = row.value;
  }
  return out;
}

function parseArgsInput(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.includes("\n")) {
    return trimmed
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(trimmed)) !== null) {
    const token = m[1] ?? m[2] ?? m[3] ?? "";
    if (token.length > 0) out.push(token);
  }
  return out;
}

function formatArgsInput(args: readonly string[]): string {
  if (args.length === 0) return "";
  if (args.some((a) => /\s/.test(a))) {
    return args.join("\n");
  }
  return args.join(" ");
}

function formatServerEndpointSummary(server: ExternalMcpServerDTO): string {
  if (server.transport === "stdio") {
    const cmd = server.command ?? "";
    const args = server.args.length > 0 ? ` ${server.args.join(" ")}` : "";
    return `${cmd}${args}`.trim() || "—";
  }
  return server.url ?? "—";
}

function formatScopeSummary(server: ExternalMcpServerDTO, locale: Locale): string {
  if (server.scope === "global") {
    return t(locale, "settings.mcpScopeGlobal");
  }
  const parts: string[] = [];
  if (server.bindings.groupIds.length > 0) {
    parts.push(t(locale, "settings.mcpBindSummaryGroups", { count: server.bindings.groupIds.length }));
  }
  if (server.bindings.projectIds.length > 0) {
    parts.push(t(locale, "settings.mcpBindSummaryProjects", { count: server.bindings.projectIds.length }));
  }
  if (server.bindings.subAgentIds.length > 0) {
    parts.push(t(locale, "settings.mcpBindSummaryAgents", { count: server.bindings.subAgentIds.length }));
  }
  if (parts.length === 0) {
    return t(locale, "settings.mcpScopeUnbound");
  }
  return parts.join(" · ");
}

function toggleIdInList(list: readonly string[], id: string): string[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}

function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function SettingsMcpTab(props: SettingsMcpTabProps) {
  const { store } = props;
  const loc = (): Locale => store.locale();

  // Panel mode: none | form | import
  const panelMode = signal<"none" | "form" | "import">("none");
  // MCP server cards are collapsed by default (Settings -> Plugins single-row collapsible standard)
  const expandedServers = signal<Record<string, boolean>>({});
  const isServerExpanded = (id: string) => Boolean(expandedServers()[id]);
  const toggleServerExpanded = (id: string) => {
    expandedServers.update((cur) => ({ ...cur, [id]: !cur[id] }));
  };

  // Create / Edit Form state
  const editingId = signal<string | null>(null);
  const formName = signal("");
  const formDesc = signal("");
  const formTransport = signal<ExternalMcpTransport>("stdio");
  const formCommand = signal("");
  const formArgs = signal("");
  const formEnvRows = signal<KvRow[]>([]);
  const formUrl = signal("");
  const formHeaderRows = signal<KvRow[]>([]);
  const formScope = signal<ExternalMcpScope>("global");
  const formBindings = signal<ExternalMcpBindingsDTO>({
    groupIds: [],
    projectIds: [],
    subAgentIds: [],
  });
  const formError = signal<string | null>(null);
  const formBusy = signal(false);

  // JSON Import state
  const importJson = signal("");
  const importValidation = signal<ExternalMcpJsonValidationResultDTO | null>(null);
  const importValidating = signal(false);
  const importBusy = signal(false);
  const importScope = signal<ExternalMcpScope>("global");
  const importBindings = signal<ExternalMcpBindingsDTO>({
    groupIds: [],
    projectIds: [],
    subAgentIds: [],
  });
  const importOverwrite = signal(false);
  const importNotice = signal<string | null>(null);

  // Load MCP servers on mount
  effect(() => {
    void store.listMcpServers().catch(() => {});
  });

  // Available binding targets derived from store (aligned with LeftSidebar visibility & ordering)
  const availableGroups = () => store.botGroups();
  const availableProjects = () => store.activeProjects();
  const availableAgentsFor = (selectedSubAgentIds: readonly string[]) =>
    resolveMcpBindableAgents({
      activeProjects: store.activeProjects(),
      allProjects: store.projects(),
      botGroups: store.botGroups(),
      isSubAgentActive: (a) => store.isSubAgentActive(a),
      pendingCount: (pid) => store.projectPendingCount(pid),
      selectedSubAgentIds,
    });

  const resolveBindingLabels = (bindings: ExternalMcpBindingsDTO): string[] => {
    const labels: string[] = [];
    const groups = availableGroups();
    const projects = store.projects();
    for (const gid of bindings.groupIds) {
      const g = groups.find((x) => x.id === gid);
      labels.push(g ? `#${g.name}` : `#${gid}`);
    }
    for (const pid of bindings.projectIds) {
      const p = projects.find((x) => x.id === pid);
      labels.push(p ? p.name : pid);
    }
    for (const aid of bindings.subAgentIds) {
      let found: string | null = null;
      for (const p of projects) {
        const ag = p.agents.find((a) => a.id === aid);
        if (ag) {
          found = `${p.name}/${ag.code}`;
          break;
        }
      }
      labels.push(found ?? aid);
    }
    return labels;
  };

  // Styling helpers (strictly aligned with SettingsRemoteTab / SettingsFastshCard)
  const chrome = () => resolveCardChrome(props.palette());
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

  const inputBoxStyle = () => ({
    backgroundColor: props.palette().bgInput,
    borderWidth: 1,
    borderColor: props.palette().lineDefault,
    borderRadius: props.palette().radius.sm,
    paddingHorizontal: 8,
    paddingVertical: 4,
  });

  const inputTextStyle = () => ({
    fontFamily: FONT_MONO,
    fontSize: fs(11.5),
    color: props.palette().textPrimary,
    placeholderColor: props.palette().textFaint,
    minHeight: 18,
    borderWidth: 0,
    paddingHorizontal: 0,
    paddingVertical: 0,
  });

  const subtleBtnStyle = (disabled = false) => ({
    ...HOVER_TRANSITION,
    flexDirection: "row" as const,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: props.palette().radius.sm,
    borderWidth: 1,
    borderColor: props.palette().lineDefault,
    backgroundColor: props.palette().bgHeader,
    opacity: disabled ? 0.45 : 1,
    cursor: disabled ? ("default" as const) : ("pointer" as const),
  });

  const primaryBtnStyle = (disabled = false) =>
    structuralActionButtonStyle(props.palette(), { disabled, paddingHorizontal: 10, paddingVertical: 5 });

  // ---- Form handlers ----
  const openCreateForm = () => {
    editingId.set(null);
    formName.set("");
    formDesc.set("");
    formTransport.set("stdio");
    formCommand.set("");
    formArgs.set("");
    formEnvRows.set([]);
    formUrl.set("");
    formHeaderRows.set([]);
    formScope.set("global");
    formBindings.set({ groupIds: [], projectIds: [], subAgentIds: [] });
    formError.set(null);
    panelMode.set("form");
  };

  const openEditForm = (srv: ExternalMcpServerDTO) => {
    editingId.set(srv.id);
    formName.set(srv.name);
    formDesc.set(srv.description);
    formTransport.set(srv.transport);
    formCommand.set(srv.command ?? "");
    formArgs.set(formatArgsInput(srv.args));
    formEnvRows.set(recordToKvRows(srv.env));
    formUrl.set(srv.url ?? "");
    formHeaderRows.set(recordToKvRows(srv.headers));
    formScope.set(srv.scope);
    formBindings.set({
      groupIds: [...srv.bindings.groupIds],
      projectIds: [...srv.bindings.projectIds],
      subAgentIds: [...srv.bindings.subAgentIds],
    });
    formError.set(null);
    panelMode.set("form");
  };

  const openImportPanel = () => {
    importJson.set("");
    importValidation.set(null);
    importScope.set("global");
    importBindings.set({ groupIds: [], projectIds: [], subAgentIds: [] });
    importOverwrite.set(false);
    importNotice.set(null);
    panelMode.set("import");
  };

  const closePanel = () => {
    panelMode.set("none");
    formError.set(null);
  };

  const handleSaveForm = async () => {
    if (formBusy()) return;
    formError.set(null);
    const name = formName().trim();
    if (!name) {
      formError.set(t(loc(), "settings.mcpFormErrNameRequired"));
      return;
    }
    if (RESERVED_MCP_NAMES.has(name.toLowerCase())) {
      formError.set(t(loc(), "settings.mcpFormErrNameReserved"));
      return;
    }
    const transport = formTransport();
    const command = formCommand().trim();
    const url = formUrl().trim();
    if (transport === "stdio" && !command) {
      formError.set(t(loc(), "settings.mcpFormErrCommandRequired"));
      return;
    }
    if (transport !== "stdio" && (!url || !isValidHttpUrl(url))) {
      formError.set(t(loc(), "settings.mcpFormErrUrlRequired"));
      return;
    }

    const scope = formScope();
    const bindings =
      scope === "targeted"
        ? formBindings()
        : { groupIds: [], projectIds: [], subAgentIds: [] };

    formBusy.set(true);
    try {
      const id = editingId();
      if (id) {
        await store.updateMcpServer({
          id,
          name,
          description: formDesc().trim(),
          transport,
          command: transport === "stdio" ? command : null,
          args: transport === "stdio" ? parseArgsInput(formArgs()) : [],
          env: transport === "stdio" ? kvRowsToRecord(formEnvRows()) : {},
          url: transport !== "stdio" ? url : null,
          headers: transport !== "stdio" ? kvRowsToRecord(formHeaderRows()) : {},
          scope,
          bindings,
        });
      } else {
        await store.createMcpServer({
          name,
          description: formDesc().trim(),
          enabled: true,
          transport,
          command: transport === "stdio" ? command : null,
          args: transport === "stdio" ? parseArgsInput(formArgs()) : [],
          env: transport === "stdio" ? kvRowsToRecord(formEnvRows()) : {},
          url: transport !== "stdio" ? url : null,
          headers: transport !== "stdio" ? kvRowsToRecord(formHeaderRows()) : {},
          scope,
          bindings,
        });
      }
      panelMode.set("none");
    } catch (err) {
      formError.set(err instanceof Error ? err.message : String(err));
    } finally {
      formBusy.set(false);
    }
  };

  // ---- JSON Import handlers ----
  const handleValidateImport = async () => {
    if (importValidating()) return;
    const raw = importJson().trim();
    if (!raw) {
      importValidation.set({
        valid: false,
        servers: [],
        errors: ["JSON input is empty."],
        warnings: [],
      });
      return;
    }
    importValidating.set(true);
    importNotice.set(null);
    try {
      const res = await store.validateMcpJson(raw);
      importValidation.set(res);
    } finally {
      importValidating.set(false);
    }
  };

  const handleSubmitImport = async () => {
    if (importBusy()) return;
    const raw = importJson().trim();
    if (!raw) return;
    importBusy.set(true);
    importNotice.set(null);
    try {
      const scope = importScope();
      const bindings =
        scope === "targeted"
          ? importBindings()
          : { groupIds: [], projectIds: [], subAgentIds: [] };
      const res = await store.importMcpJson({
        json: raw,
        scope,
        bindings,
        overwriteExisting: importOverwrite(),
      });
      if (res.errors.length > 0 && res.imported.length === 0) {
        importValidation.set({
          valid: false,
          servers: [],
          errors: res.errors,
          warnings: [],
        });
      } else {
        importNotice.set(
          t(loc(), "settings.mcpImportResultSummary", {
            imported: res.imported.length,
            skipped: res.skipped.length,
          }),
        );
        if (res.imported.length > 0) {
          panelMode.set("none");
        }
      }
    } catch (err) {
      importValidation.set({
        valid: false,
        servers: [],
        errors: [err instanceof Error ? err.message : String(err)],
        warnings: [],
      });
    } finally {
      importBusy.set(false);
    }
  };

  // ---- Reusable Key-Value Editor ----
  const renderKvEditor = (opts: {
    prefix: string;
    label: () => string;
    rows: () => KvRow[];
    setRows: (fn: (prev: KvRow[]) => KvRow[]) => void;
  }) => (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: props.palette().textSecondary }}>
          {opts.label()}
        </Text>
        <View
          role="button"
          testID={`${opts.prefix}-add`}
          onPress={() => opts.setRows((prev) => [...prev, makeKvRow()])}
          hoverStyle={{ backgroundColor: props.palette().bgHover }}
          style={{
            ...HOVER_TRANSITION,
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
            paddingHorizontal: 7,
            paddingVertical: 3,
            borderRadius: props.palette().radius.sm,
            borderWidth: 1,
            borderColor: props.palette().lineDefault,
            backgroundColor: props.palette().bgHeader,
            cursor: "pointer",
          }}
        >
          <SolarIcon name="plus" size={10} color={props.palette().textPrimary} />
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
            {t(loc(), "settings.mcpKvAdd")}
          </Text>
        </View>
      </View>

      <Each of={opts.rows()} key={(r) => r.id}>
        {(rowAccessor, idx) => {
          const row = () => rowAccessor();
          return (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <View style={{ ...inputBoxStyle(), flex: 1, minWidth: 0 }}>
                <Input
                  testID={`${opts.prefix}-key-${idx()}`}
                  value={row().key}
                  placeholder={t(loc(), "settings.mcpKvKeyPlaceholder")}
                  onChange={(e) =>
                    opts.setRows((prev) =>
                      prev.map((r) => (r.id === row().id ? { ...r, key: e.value } : r)),
                    )
                  }
                  style={inputTextStyle()}
                />
              </View>
              <View style={{ ...inputBoxStyle(), flex: 1.5, minWidth: 0 }}>
                <Input
                  testID={`${opts.prefix}-val-${idx()}`}
                  value={row().value}
                  placeholder={t(loc(), "settings.mcpKvValuePlaceholder")}
                  onChange={(e) =>
                    opts.setRows((prev) =>
                      prev.map((r) => (r.id === row().id ? { ...r, value: e.value } : r)),
                    )
                  }
                  style={inputTextStyle()}
                />
              </View>
              <View
                role="button"
                testID={`${opts.prefix}-del-${idx()}`}
                onPress={() => opts.setRows((prev) => prev.filter((r) => r.id !== row().id))}
                hoverStyle={{ backgroundColor: props.palette().redTint }}
                style={{
                  ...HOVER_TRANSITION,
                  width: 24,
                  height: 24,
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: props.palette().radius.sm,
                  cursor: "pointer",
                  flexShrink: 0,
                }}
              >
                <SolarIcon name="close" size={11} color={props.palette().textMuted} />
              </View>
            </View>
          );
        }}
      </Each>
    </View>
  );

  // ---- Reusable Targeted Binding Picker ----
  const renderBindingPicker = (opts: {
    prefix: string;
    bindings: () => ExternalMcpBindingsDTO;
    setBindings: (fn: (prev: ExternalMcpBindingsDTO) => ExternalMcpBindingsDTO) => void;
  }) => (
    <View
      testID={`${opts.prefix}-bindings-picker`}
      style={{
        gap: 8,
        padding: 9,
        borderRadius: props.palette().radius.sm,
        borderWidth: 1,
        borderColor: props.palette().lineSubtle,
        backgroundColor: props.palette().bgHeader,
      }}
    >
      {/* Groups */}
      <View style={{ gap: 5 }}>
        <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "600", color: props.palette().textSecondary }}>
          {t(loc(), "settings.mcpBindGroups")}
        </Text>
        <If
          when={availableGroups().length > 0}
          else={
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textFaint }}>
              {t(loc(), "settings.mcpBindEmpty")}
            </Text>
          }
        >
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
            <Each of={availableGroups()} key={(g) => g.id}>
              {(gAccessor) => {
                const g = () => gAccessor();
                const active = () => opts.bindings().groupIds.includes(g().id);
                return (
                  <View
                    role="button"
                    testID={`${opts.prefix}-group-${g().id}`}
                    accessibilityState={{ selected: active() }}
                    onPress={() =>
                      opts.setBindings((prev) => ({
                        ...prev,
                        groupIds: toggleIdInList(prev.groupIds, g().id),
                      }))
                    }
                    style={{
                      ...HOVER_TRANSITION,
                      paddingHorizontal: 8,
                      paddingVertical: 3,
                      borderRadius: props.palette().radius.sm,
                      borderWidth: 1,
                      borderColor: props.palette().lineDefault,
                      backgroundColor: active() ? props.palette().bgActive : props.palette().bgSurface,
                      cursor: "pointer",
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(11),
                        fontWeight: active() ? "700" : "400",
                        color: active() ? props.palette().accentText : props.palette().textSecondary,
                      }}
                    >
                      #{g().name}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
      </View>

      {/* Projects */}
      <View style={{ gap: 5 }}>
        <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "600", color: props.palette().textSecondary }}>
          {t(loc(), "settings.mcpBindProjects")}
        </Text>
        <If
          when={availableProjects().length > 0}
          else={
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textFaint }}>
              {t(loc(), "settings.mcpBindEmpty")}
            </Text>
          }
        >
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
            <Each of={availableProjects()} key={(p) => p.id}>
              {(pAccessor) => {
                const p = () => pAccessor();
                const active = () => opts.bindings().projectIds.includes(p().id);
                return (
                  <View
                    role="button"
                    testID={`${opts.prefix}-project-${p().id}`}
                    accessibilityState={{ selected: active() }}
                    onPress={() =>
                      opts.setBindings((prev) => ({
                        ...prev,
                        projectIds: toggleIdInList(prev.projectIds, p().id),
                      }))
                    }
                    style={{
                      ...HOVER_TRANSITION,
                      paddingHorizontal: 8,
                      paddingVertical: 3,
                      borderRadius: props.palette().radius.sm,
                      borderWidth: 1,
                      borderColor: props.palette().lineDefault,
                      backgroundColor: active() ? props.palette().bgActive : props.palette().bgSurface,
                      cursor: "pointer",
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(11),
                        fontWeight: active() ? "700" : "400",
                        color: active() ? props.palette().accentText : props.palette().textSecondary,
                      }}
                    >
                      {p().name}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
      </View>

      {/* Agents */}
      <View style={{ gap: 5 }}>
        <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "600", color: props.palette().textSecondary }}>
          {t(loc(), "settings.mcpBindAgents")}
        </Text>
        <If
          when={availableAgentsFor(opts.bindings().subAgentIds).length > 0}
          else={
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textFaint }}>
              {t(loc(), "settings.mcpBindEmpty")}
            </Text>
          }
        >
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
            <Each of={availableAgentsFor(opts.bindings().subAgentIds)} key={(a) => a.id}>
              {(aAccessor) => {
                const a = () => aAccessor();
                const active = () => opts.bindings().subAgentIds.includes(a().id);
                return (
                  <View
                    role="button"
                    testID={`${opts.prefix}-agent-${a().id}`}
                    accessibilityState={{ selected: active() }}
                    onPress={() =>
                      opts.setBindings((prev) => ({
                        ...prev,
                        subAgentIds: toggleIdInList(prev.subAgentIds, a().id),
                      }))
                    }
                    style={{
                      ...HOVER_TRANSITION,
                      paddingHorizontal: 8,
                      paddingVertical: 3,
                      borderRadius: props.palette().radius.sm,
                      borderWidth: 1,
                      borderColor: props.palette().lineDefault,
                      backgroundColor: active() ? props.palette().bgActive : props.palette().bgSurface,
                      cursor: "pointer",
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(11),
                        fontWeight: active() ? "700" : "400",
                        color: active() ? props.palette().accentText : props.palette().textSecondary,
                      }}
                    >
                      {a().projectName ? `${a().projectName} / ${a().code}` : a().code}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
      </View>
    </View>
  );

  return (
    <View testID="settings-mcp-panel" style={{ gap: 12 }}>
      {/* Header Row */}
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <View style={{ flex: 1, minWidth: 160, gap: 2 }}>
          <Text
            testID="settings-mcp-title"
            style={{ fontFamily: FONT_SANS, fontSize: fs(14), fontWeight: "700", color: props.palette().textPrimary }}
          >
            {t(loc(), "settings.mcpTitle")}
          </Text>
          <Text
            style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), lineHeight: lh(16), color: props.palette().textMuted }}
          >
            {t(loc(), "settings.mcpSub")}
          </Text>
        </View>

        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <View
            role="button"
            testID="mcp-refresh-btn"
            onPress={() => void store.listMcpServers(undefined, { force: true }).catch(() => {})}
            hoverStyle={{ backgroundColor: props.palette().bgHover }}
            style={subtleBtnStyle(store.mcpLoading())}
          >
            <SolarIcon name="refresh" size={12} color={props.palette().textSecondary} />
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textPrimary }}>
              {t(loc(), "settings.mcpRefreshBtn")}
            </Text>
          </View>
          <View
            role="button"
            testID="mcp-open-import-btn"
            onPress={openImportPanel}
            hoverStyle={{ backgroundColor: props.palette().bgHover }}
            style={subtleBtnStyle()}
          >
            <SolarIcon name="file-code" size={12} color={props.palette().textSecondary} />
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textPrimary }}>
              {t(loc(), "settings.mcpImportBtn")}
            </Text>
          </View>
          <View
            role="button"
            testID="mcp-open-add-btn"
            onPress={openCreateForm}
            hoverStyle={{ backgroundColor: props.palette().structuralActionHoverBg }}
            style={primaryBtnStyle()}
          >
            <SolarIcon name="plus" size={12} color={props.palette().structuralActionFg} />
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: props.palette().structuralActionFg }}>
              {t(loc(), "settings.mcpAddBtn")}
            </Text>
          </View>
        </View>
      </View>

      {/* Built-in anna MCP notice */}
      <View
        testID="mcp-builtin-anna-notice"
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 7,
          paddingHorizontal: 10,
          paddingVertical: 7,
          borderRadius: props.palette().radius.sm,
          borderWidth: 1,
          borderColor: props.palette().lineSubtle,
          backgroundColor: props.palette().bgSurface,
        }}
      >
        <SolarIcon name="settings" size={12} color={props.palette().textMuted} />
        <Text
          style={{
            flex: 1,
            minWidth: 0,
            fontFamily: FONT_SANS,
            fontSize: fs(11.5),
            lineHeight: lh(16),
            color: props.palette().textSecondary,
          }}
        >
          {t(loc(), "settings.mcpBuiltinNotice")}
        </Text>
      </View>

      {/* Store Error Banner */}
      <If when={store.mcpError()}>
        <View
          testID="mcp-store-error"
          style={{
            paddingHorizontal: 10,
            paddingVertical: 7,
            borderRadius: props.palette().radius.sm,
            borderWidth: 1,
            borderColor: props.palette().redText,
            backgroundColor: props.palette().redTint,
          }}
        >
          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11.5), color: props.palette().redText }}>
            {store.mcpError()}
          </Text>
        </View>
      </If>

      {/* Import Result Banner */}
      <If when={importNotice()}>
        <View
          testID="mcp-import-result"
          style={{
            paddingHorizontal: 10,
            paddingVertical: 7,
            borderRadius: props.palette().radius.sm,
            borderWidth: 1,
            borderColor: "transparent",
            backgroundColor: props.palette().greenTint,
          }}
        >
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().greenText }}>
            {importNotice()}
          </Text>
        </View>
      </If>

      {/* =================================================================
          CREATE / EDIT FORM CARD
          ================================================================= */}
      <If when={panelMode() === "form"}>
        <View testID="mcp-form-card" style={cardStyle()}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12.5), fontWeight: "700", color: props.palette().textPrimary }}>
              {editingId() ? t(loc(), "settings.mcpFormTitleEdit") : t(loc(), "settings.mcpFormTitleNew")}
            </Text>
            <View
              role="button"
              testID="mcp-form-close"
              onPress={closePanel}
              style={{ padding: 4, cursor: "pointer" }}
            >
              <SolarIcon name="close" size={12} color={props.palette().textMuted} />
            </View>
          </View>

          {/* Name */}
          <View style={{ gap: 4 }}>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: props.palette().textSecondary }}>
              {t(loc(), "settings.mcpFieldName")}
            </Text>
            <View style={inputBoxStyle()}>
              <Input
                testID="mcp-form-name"
                value={formName()}
                placeholder={t(loc(), "settings.mcpFieldNamePlaceholder")}
                onChange={(e) => formName.set(e.value)}
                style={inputTextStyle()}
              />
            </View>
          </View>

          {/* Description */}
          <View style={{ gap: 4 }}>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: props.palette().textSecondary }}>
              {t(loc(), "settings.mcpFieldDesc")}
            </Text>
            <View style={inputBoxStyle()}>
              <Input
                testID="mcp-form-desc"
                value={formDesc()}
                placeholder={t(loc(), "settings.mcpFieldDescPlaceholder")}
                onChange={(e) => formDesc.set(e.value)}
                style={inputTextStyle()}
              />
            </View>
          </View>

          {/* Transport */}
          <View style={{ gap: 5 }}>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: props.palette().textSecondary }}>
              {t(loc(), "settings.mcpFieldTransport")}
            </Text>
            <SegmentedControl
              options={() => TRANSPORT_OPTIONS}
              value={formTransport}
              onChange={(v) => formTransport.set(v)}
              palette={props.palette}
              testID="mcp-form-transport"
              mono
            />
          </View>

          {/* stdio fields */}
          <If when={formTransport() === "stdio"}>
            <View style={{ gap: 8 }}>
              <View style={{ gap: 4 }}>
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: props.palette().textSecondary }}>
                  {t(loc(), "settings.mcpFieldCommand")}
                </Text>
                <View style={inputBoxStyle()}>
                  <Input
                    testID="mcp-form-command"
                    value={formCommand()}
                    placeholder={t(loc(), "settings.mcpFieldCommandPlaceholder")}
                    onChange={(e) => formCommand.set(e.value)}
                    style={inputTextStyle()}
                  />
                </View>
              </View>

              <View style={{ gap: 4 }}>
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: props.palette().textSecondary }}>
                  {t(loc(), "settings.mcpFieldArgs")}
                </Text>
                <View style={inputBoxStyle()}>
                  <Input
                    testID="mcp-form-args"
                    multiline
                    value={formArgs()}
                    placeholder={t(loc(), "settings.mcpFieldArgsPlaceholder")}
                    onChange={(e) => formArgs.set(e.value)}
                    style={{ ...inputTextStyle(), minHeight: 36, lineHeight: lh(16) }}
                  />
                </View>
              </View>

              {renderKvEditor({
                prefix: "mcp-form-env",
                label: () => t(loc(), "settings.mcpFieldEnv"),
                rows: () => formEnvRows(),
                setRows: (fn) => formEnvRows.update(fn),
              })}
            </View>
          </If>

          {/* http / sse fields */}
          <If when={formTransport() !== "stdio"}>
            <View style={{ gap: 8 }}>
              <View style={{ gap: 4 }}>
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: props.palette().textSecondary }}>
                  {t(loc(), "settings.mcpFieldUrl")}
                </Text>
                <View style={inputBoxStyle()}>
                  <Input
                    testID="mcp-form-url"
                    value={formUrl()}
                    placeholder={t(loc(), "settings.mcpFieldUrlPlaceholder")}
                    onChange={(e) => formUrl.set(e.value)}
                    style={inputTextStyle()}
                  />
                </View>
              </View>

              {renderKvEditor({
                prefix: "mcp-form-header",
                label: () => t(loc(), "settings.mcpFieldHeaders"),
                rows: () => formHeaderRows(),
                setRows: (fn) => formHeaderRows.update(fn),
              })}
            </View>
          </If>

          {/* Scope & Bindings */}
          <View style={{ gap: 6 }}>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: props.palette().textSecondary }}>
              {t(loc(), "settings.mcpFieldScope")}
            </Text>
            <SegmentedControl
              options={() => [
                { id: "global" as ExternalMcpScope, label: t(loc(), "settings.mcpScopeGlobal"), testID: "mcp-form-scope-global" },
                { id: "targeted" as ExternalMcpScope, label: t(loc(), "settings.mcpScopeTargeted"), testID: "mcp-form-scope-targeted" },
              ]}
              value={formScope}
              onChange={(v) => formScope.set(v)}
              palette={props.palette}
              testID="mcp-form-scope"
            />
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
              {formScope() === "global"
                ? t(loc(), "settings.mcpFieldScopeGlobalHint")
                : t(loc(), "settings.mcpFieldScopeTargetedHint")}
            </Text>
            <If when={formScope() === "targeted"}>
              {renderBindingPicker({
                prefix: "mcp-form-bind",
                bindings: () => formBindings(),
                setBindings: (fn) => formBindings.update(fn),
              })}
            </If>
          </View>

          <If when={formError()}>
            <Text testID="mcp-form-error" style={{ fontFamily: FONT_MONO, fontSize: fs(11.5), color: props.palette().redText }}>
              {formError()}
            </Text>
          </If>

          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
            <View
              role="button"
              testID="mcp-form-cancel"
              onPress={closePanel}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={subtleBtnStyle()}
            >
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textSecondary }}>
                {t(loc(), "settings.mcpFormCancel")}
              </Text>
            </View>
            <View
              role="button"
              testID="mcp-form-save"
              disabled={formBusy()}
              onPress={() => void handleSaveForm()}
              hoverStyle={{ opacity: 0.9 }}
              style={primaryBtnStyle(formBusy())}
            >
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: props.palette().structuralActionFg }}>
                {t(loc(), "settings.mcpFormSave")}
              </Text>
            </View>
          </View>
        </View>
      </If>

      {/* =================================================================
          JSON PASTE IMPORT CARD
          ================================================================= */}
      <If when={panelMode() === "import"}>
        <View testID="mcp-import-card" style={cardStyle()}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12.5), fontWeight: "700", color: props.palette().textPrimary }}>
              {t(loc(), "settings.mcpImportTitle")}
            </Text>
            <View
              role="button"
              testID="mcp-import-close"
              onPress={closePanel}
              style={{ padding: 4, cursor: "pointer" }}
            >
              <SolarIcon name="close" size={12} color={props.palette().textMuted} />
            </View>
          </View>

          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), lineHeight: lh(16), color: props.palette().textMuted }}>
            {t(loc(), "settings.mcpImportHint")}
          </Text>

          <View style={{ ...inputBoxStyle(), paddingVertical: 6 }}>
            <Input
              testID="mcp-import-json-input"
              multiline
              value={importJson()}
              placeholder={t(loc(), "settings.mcpImportPlaceholder")}
              onChange={(e) => importJson.set(e.value)}
              style={{ ...inputTextStyle(), minHeight: 110, lineHeight: lh(16) }}
            />
          </View>

          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <View
              role="button"
              testID="mcp-import-validate-btn"
              disabled={importValidating()}
              onPress={() => void handleValidateImport()}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={subtleBtnStyle(importValidating())}
            >
              <SolarIcon name="check" size={12} color={props.palette().textSecondary} />
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textPrimary }}>
                {importValidating()
                  ? t(loc(), "settings.mcpImportValidating")
                  : t(loc(), "settings.mcpImportValidateBtn")}
              </Text>
            </View>

            <View
              role="button"
              testID="mcp-import-overwrite-toggle"
              accessibilityState={{ checked: importOverwrite() }}
              onPress={() => importOverwrite.update((v) => !v)}
              style={{ flexDirection: "row", alignItems: "center", gap: 6, cursor: "pointer" }}
            >
              <View
                style={{
                  width: 14,
                  height: 14,
                  borderRadius: 3,
                  borderWidth: 1,
                  borderColor: importOverwrite() ? props.palette().accent : props.palette().lineStrong,
                  backgroundColor: importOverwrite() ? props.palette().accent : "transparent",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <If when={importOverwrite()}>
                  <SolarIcon name="check" size={10} color={props.palette().accentFg} />
                </If>
              </View>
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textSecondary }}>
                {t(loc(), "settings.mcpImportOverwrite")}
              </Text>
            </View>
          </View>

          {/* Validation Preview */}
          <If when={importValidation()}>
            <View testID="mcp-import-preview" style={{ gap: 8 }}>
              <If when={(importValidation()?.errors.length ?? 0) > 0}>
                <View
                  testID="mcp-import-errors"
                  style={{
                    gap: 4,
                    padding: 8,
                    borderRadius: props.palette().radius.sm,
                    borderWidth: 1,
                    borderColor: props.palette().redText,
                    backgroundColor: props.palette().redTint,
                  }}
                >
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "700", color: props.palette().redText }}>
                    {t(loc(), "settings.mcpImportErrorsTitle")}
                  </Text>
                  <Each of={importValidation()?.errors ?? []} key={(e, i) => `${i}_${e}`}>
                    {(errAccessor) => (
                      <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().redText }}>
                        • {errAccessor()}
                      </Text>
                    )}
                  </Each>
                </View>
              </If>

              <If when={(importValidation()?.warnings.length ?? 0) > 0}>
                <View
                  testID="mcp-import-warnings"
                  style={{
                    gap: 4,
                    padding: 8,
                    borderRadius: props.palette().radius.sm,
                    borderWidth: 1,
                    borderColor: props.palette().amberText,
                    backgroundColor: props.palette().amberTint,
                  }}
                >
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "700", color: props.palette().amberText }}>
                    {t(loc(), "settings.mcpImportWarningsTitle")}
                  </Text>
                  <Each of={importValidation()?.warnings ?? []} key={(w, i) => `${i}_${w}`}>
                    {(warnAccessor) => (
                      <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().amberText }}>
                        • {warnAccessor()}
                      </Text>
                    )}
                  </Each>
                </View>
              </If>

              <If when={(importValidation()?.servers.length ?? 0) > 0}>
                <View
                  style={{
                    gap: 5,
                    padding: 8,
                    borderRadius: props.palette().radius.sm,
                    borderWidth: 1,
                    borderColor: props.palette().lineSubtle,
                    backgroundColor: props.palette().bgHeader,
                  }}
                >
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "700", color: props.palette().textSecondary }}>
                    {t(loc(), "settings.mcpImportPreviewTitle", {
                      count: importValidation()?.servers.length ?? 0,
                    })}
                  </Text>
                  <Each of={importValidation()?.servers ?? []} key={(s) => s.name}>
                    {(srvAccessor) => {
                      const srv = () => srvAccessor();
                      const endpoint = () =>
                        srv().transport === "stdio"
                          ? [srv().command ?? "", ...(srv().args ?? [])].join(" ").trim()
                          : (srv().url ?? "");
                      return (
                        <View
                          testID={`mcp-import-preview-row-${srv().name}`}
                          style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}
                        >
                          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11.5), fontWeight: "700", color: props.palette().textPrimary }}>
                            {srv().name}
                          </Text>
                          <View style={statusBadgeBoxStyle(props.palette(), "neutral", { compact: true })}>
                            <Text style={statusBadgeTextStyle(props.palette(), "neutral", { mono: true, compact: true })}>
                              {srv().transport}
                            </Text>
                          </View>
                          <Text
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(11),
                              color: props.palette().textMuted,
                              flexShrink: 1,
                              minWidth: 0,
                            }}
                          >
                            {endpoint()}
                          </Text>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </If>
            </View>
          </If>

          {/* Scope for Imported Servers */}
          <View style={{ gap: 6 }}>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: props.palette().textSecondary }}>
              {t(loc(), "settings.mcpFieldScope")}
            </Text>
            <SegmentedControl
              options={() => [
                { id: "global" as ExternalMcpScope, label: t(loc(), "settings.mcpScopeGlobal"), testID: "mcp-import-scope-global" },
                { id: "targeted" as ExternalMcpScope, label: t(loc(), "settings.mcpScopeTargeted"), testID: "mcp-import-scope-targeted" },
              ]}
              value={importScope}
              onChange={(v) => importScope.set(v)}
              palette={props.palette}
              testID="mcp-import-scope"
            />
            <If when={importScope() === "targeted"}>
              {renderBindingPicker({
                prefix: "mcp-import-bind",
                bindings: () => importBindings(),
                setBindings: (fn) => importBindings.update(fn),
              })}
            </If>
          </View>

          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
            <View
              role="button"
              testID="mcp-import-cancel"
              onPress={closePanel}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={subtleBtnStyle()}
            >
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textSecondary }}>
                {t(loc(), "settings.mcpFormCancel")}
              </Text>
            </View>
            <View
              role="button"
              testID="mcp-import-submit-btn"
              disabled={importBusy() || !importJson().trim()}
              onPress={() => void handleSubmitImport()}
              hoverStyle={{ opacity: 0.9 }}
              style={primaryBtnStyle(importBusy() || !importJson().trim())}
            >
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: props.palette().structuralActionFg }}>
                {importBusy()
                  ? t(loc(), "settings.mcpImportImporting")
                  : t(loc(), "settings.mcpImportSubmitBtn")}
              </Text>
            </View>
          </View>
        </View>
      </If>

      {/* =================================================================
          EXTERNAL MCP SERVER LIST
          ================================================================= */}
      <View testID="mcp-server-list" style={{ gap: 8 }}>
        <If
          when={store.mcpServers().length > 0}
          else={
            <View
              testID="mcp-empty-state"
              style={{
                ...cardStyle(),
                alignItems: "center",
                paddingVertical: 20,
                gap: 6,
              }}
            >
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12.5), fontWeight: "600", color: props.palette().textSecondary }}>
                {t(loc(), "settings.mcpEmptyTitle")}
              </Text>
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11.5),
                  lineHeight: lh(16),
                  color: props.palette().textMuted,
                  textAlign: "center",
                }}
              >
                {t(loc(), "settings.mcpEmptyHint")}
              </Text>
            </View>
          }
        >
          <Each of={store.mcpServers()} key={(s) => s.id}>
            {(srvAccessor) => {
              const srv = () => srvAccessor();
              const targetLabels = () =>
                srv().scope === "targeted" ? resolveBindingLabels(srv().bindings) : [];
              const expanded = () => isServerExpanded(srv().id);
              return (
                <View
                  testID={`mcp-server-row-${srv().id}`}
                  style={{
                    ...settingsCollapsibleCardStyle(props.palette()),
                    opacity: srv().enabled ? 1 : 0.72,
                  }}
                >
                  {/* Compact Plugin-style single-row collapsible header */}
                  <View
                    style={{
                      flexDirection: "row",
                      flexWrap: "wrap",
                      alignItems: "center",
                      justifyContent: "space-between",
                      rowGap: 6,
                      columnGap: 8,
                    }}
                  >
                    <View
                      role="button"
                      testID={`mcp-server-header-${srv().id}`}
                      accessibilityState={{ expanded: expanded() }}
                      onPress={() => toggleServerExpanded(srv().id)}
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
                      <View style={settingsCollapsibleIconBoxStyle(props.palette())}>
                        <SolarIcon
                          name={srv().transport === "stdio" ? "terminal" : "globe"}
                          size={15}
                          color={srv().enabled ? props.palette().textPrimary : props.palette().textMuted}
                        />
                      </View>
                      <View style={{ flex: 1, minWidth: 0, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                        <Text
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(12.5),
                            fontWeight: "700",
                            color: props.palette().textPrimary,
                            numberOfLines: 1,
                          }}
                        >
                          {srv().name}
                        </Text>

                        {/* Transport badge */}
                        <View
                          testID={`mcp-transport-badge-${srv().id}`}
                          style={statusBadgeBoxStyle(props.palette(), "neutral", { compact: true })}
                        >
                          <Text style={statusBadgeTextStyle(props.palette(), "neutral", { mono: true, compact: true })}>
                            {srv().transport}
                          </Text>
                        </View>

                        {/* Scope badge */}
                        <View
                          testID={`mcp-scope-badge-${srv().id}`}
                          style={statusBadgeBoxStyle(
                            props.palette(),
                            srv().scope === "global" ? "success" : "neutral",
                            { compact: true },
                          )}
                        >
                          <Text
                            style={statusBadgeTextStyle(
                              props.palette(),
                              srv().scope === "global" ? "success" : "neutral",
                              { compact: true },
                            )}
                          >
                            {formatScopeSummary(srv(), loc())}
                          </Text>
                        </View>
                      </View>
                    </View>

                    {/* Right Header Controls: Toggle + Chevron */}
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0, flexWrap: "wrap" }}>
                      <SegmentedControl<"on" | "off">
                        testID={`mcp-toggle-${srv().id}`}
                        value={() => (srv().enabled ? "on" : "off")}
                        onChange={(v) => {
                          const next = v === "on";
                          if (next !== srv().enabled) {
                            void store.toggleMcpServer(srv().id, next).catch(() => {});
                          }
                        }}
                        palette={props.palette}
                        options={() => [
                          { id: "on" as const, label: t(loc(), "settings.mcpEnabled"), testID: `mcp-toggle-${srv().id}-on` },
                          { id: "off" as const, label: t(loc(), "settings.mcpDisabled"), testID: `mcp-toggle-${srv().id}-off` },
                        ]}
                      />

                      <SettingsExpandChevron
                        testID={`mcp-server-expand-${srv().id}`}
                        expanded={expanded}
                        onPress={() => toggleServerExpanded(srv().id)}
                        palette={props.palette}
                      />
                    </View>
                  </View>

                  {/* Smoothly revealed server details & edit/delete actions */}
                  <LazyCollapsible
                    open={expanded}
                    reveal={() => !isAppMotionReduced()}
                    testID={`mcp-server-reveal-${srv().id}`}
                    content={() => (
                      <View testID={`mcp-server-body-${srv().id}`} style={settingsCollapsibleBodyStyle(props.palette())}>
                        {/* Description */}
                        <If when={srv().description.trim().length > 0}>
                          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), lineHeight: lh(16), color: props.palette().textSecondary }}>
                            {srv().description}
                          </Text>
                        </If>

                        {/* Endpoint summary (command/args or URL) */}
                        <View
                          style={{
                            paddingHorizontal: 8,
                            paddingVertical: 5,
                            borderRadius: props.palette().radius.sm,
                            borderWidth: 1,
                            borderColor: props.palette().lineSubtle,
                            backgroundColor: props.palette().bgInput,
                          }}
                        >
                          <Text
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(11),
                              lineHeight: lh(15),
                              color: props.palette().textMuted,
                            }}
                          >
                            {formatServerEndpointSummary(srv())}
                          </Text>
                        </View>

                        {/* Targeted binding target chips */}
                        <If when={targetLabels().length > 0}>
                          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
                            <Each of={targetLabels()} key={(lbl, idx) => `${idx}_${lbl}`}>
                              {(lblAccessor) => (
                                <View
                                  style={{
                                    paddingHorizontal: 6,
                                    paddingVertical: 1,
                                    borderRadius: 3,
                                    backgroundColor: props.palette().bgHeader,
                                    borderWidth: 1,
                                    borderColor: props.palette().lineSubtle,
                                  }}
                                >
                                  <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: props.palette().textSecondary }}>
                                    {lblAccessor()}
                                  </Text>
                                </View>
                              )}
                            </Each>
                          </View>
                        </If>

                        {/* Footer Actions: Edit & Delete */}
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          <View
                            role="button"
                            testID={`mcp-edit-${srv().id}`}
                            onPress={() => openEditForm(srv())}
                            hoverStyle={{ backgroundColor: props.palette().bgHover }}
                            style={subtleBtnStyle()}
                          >
                            <SolarIcon name="edit" size={11} color={props.palette().textSecondary} />
                            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
                              {t(loc(), "settings.mcpEdit")}
                            </Text>
                          </View>

                          <View style={{ flex: 1 }} />

                          <View
                            role="button"
                            testID={`mcp-delete-${srv().id}`}
                            onPress={() => void store.deleteMcpServer(srv().id).catch(() => {})}
                            hoverStyle={{ backgroundColor: props.palette().redTint }}
                            style={subtleBtnStyle()}
                          >
                            <SolarIcon name="trash" size={11} color={props.palette().redText} />
                            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().redText }}>
                              {t(loc(), "common.delete")}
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
        </If>
      </View>
    </View>
  );
}
