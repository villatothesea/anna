import { computed, effect, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { AnnaStore } from "../client/annaClient";
import { addPathToComposer, fileUriToPath } from "../client/composerBridge";
import {
  ACTIVE_SKILL_CLI_TARGETS,
  filterSkillCatalogEntries,
  isBuiltinSkillSource,
  isProjectSkillSource,
  type SkillBindingsDTO,
  type SkillCatalogEntryDTO,
  type SkillCategoryFilter,
  type SkillCliTarget,
  type SkillDetailDTO,
  type SkillGroupDTO,
  type SkillImportPreviewResultDTO,
  type SkillImportSourceKind,
  type SkillScope,
} from "../client/types";
import { t, type Locale } from "../i18n";
import { HOVER_TRANSITION } from "../theme/motion";
import { FONT_MONO, FONT_SANS, fs, lh, type NordPalette } from "../theme/nord";
import { resolveCardChrome } from "./BriefingBoard";
import { statusBadgeBoxStyle, statusBadgeTextStyle } from "./Badge";
import { structuralActionButtonStyle } from "./Button";
import { ProviderLogo, SolarIcon } from "./Icons";
import { LazyCollapsible } from "./MeasuredReveal";
import { resolveMcpBindableAgents } from "./SettingsMcpTab";
import { SegmentedControl } from "./SlidingTabs";

export interface SettingsSkillsTabProps {
  store: AnnaStore;
  palette: () => NordPalette;
}

const CLI_LABELS: Record<SkillCliTarget, string> = {
  antigravity: "Agy",
  codex: "Codex",
  opencode: "OC",
};

function formatBytesCompact(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${bytes} B`;
}

function toggleId(list: readonly string[], id: string): string[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}

function toggleCliTarget(list: readonly SkillCliTarget[], cli: SkillCliTarget): SkillCliTarget[] {
  if (list.includes(cli)) {
    const next = list.filter((c) => c !== cli);
    return next.length > 0 ? next : [...list];
  }
  return [...list, cli];
}

export function SettingsSkillsTab(props: SettingsSkillsTabProps) {
  const { store } = props;
  const loc = (): Locale => store.locale();
  const chrome = () => resolveCardChrome(props.palette());

  // Filters
  const searchQuery = signal("");
  const categoryFilter = signal<SkillCategoryFilter>("all");
  const groupFilter = signal<string | null>(null);
  const tagFilter = signal<string | null>(null);

  // Inline drawer mode: none | import | create | groups
  const panelMode = signal<"none" | "import" | "create" | "groups">("none");

  // Feedback banner
  const statusNotice = signal<{ kind: "ok" | "err"; text: string } | null>(null);

  // Expanded card + on-demand inspect cache (R-4: 0 heavy detail mounts while collapsed)
  const expandedId = signal<string | null>(null);
  const previewMdSkillId = signal<string | null>(null);
  const inspectCache = signal<Record<string, SkillDetailDTO>>({});
  const inspectingId = signal<string | null>(null);
  const tagDraftBySkill = signal<Record<string, string>>({});

  // Import drawer state
  const importMode = signal<"local" | "git">("local");
  const importSource = signal("");
  const importRef = signal("");
  const importGroupId = signal<string | null>(null);
  const importTagsInput = signal("");
  const importDedupe = signal(true);
  const importPreview = signal<SkillImportPreviewResultDTO | null>(null);
  const importSelectedSubpaths = signal<string[]>([]);
  const importBusy = signal(false);

  // Create drawer state
  const createName = signal("");
  const createSlug = signal("");
  const createDesc = signal("");
  const createBody = signal("");
  const createCliTargets = signal<SkillCliTarget[]>([...ACTIVE_SKILL_CLI_TARGETS]);
  const createScope = signal<SkillScope>("global");
  const createGroupId = signal<string | null>(null);
  const createTagsInput = signal("");
  const createBusy = signal(false);

  // Groups drawer state
  const newGroupName = signal("");
  const editingGroupId = signal<string | null>(null);
  const editingGroupName = signal("");
  const groupBusy = signal(false);

  // 30s SWR catalog load on first mount ONLY (0 RPC on subsequent hot tab switches!)
  let mountedFetchRan = false;
  effect(() => {
    if (mountedFetchRan) return;
    mountedFetchRan = true;
    void store
      .refreshSkillsCatalog({
        projectId: store.activeProjectId() || undefined,
        staleTimeMs: 30_000,
      })
      .catch(() => {});
  });

  const catalog = () => store.skillsCatalog();
  const entries = () => catalog()?.entries ?? [];
  const groups = () => catalog()?.groups ?? [];
  const allTags = () => catalog()?.allTags ?? [];

  const categoryCounts = computed(() => {
    const list = entries();
    let managed = 0;
    let project = 0;
    let discovered = 0;
    let issues = 0;
    let builtin = 0;
    for (const e of list) {
      if (e.managed) managed++;
      if (isProjectSkillSource(e.source)) project++;
      else if (!e.managed && !isBuiltinSkillSource(e.source)) discovered++;
      if (e.healthIssues.length > 0 || e.updateAvailable) issues++;
      if (isBuiltinSkillSource(e.source)) builtin++;
    }
    return { total: list.length, managed, project, discovered, issues, builtin };
  });

  const filteredEntries = computed<SkillCatalogEntryDTO[]>(() =>
    filterSkillCatalogEntries(entries(), {
      query: searchQuery(),
      category: categoryFilter(),
      groupId: groupFilter(),
      tag: tagFilter(),
    }),
  );

  const showNotice = (kind: "ok" | "err", text: string) => {
    statusNotice.set({ kind, text });
  };

  const handleToggleExpand = (entry: SkillCatalogEntryDTO) => {
    if (expandedId() === entry.id) {
      expandedId.set(null);
      return;
    }
    expandedId.set(entry.id);
    if (!inspectCache()[entry.id]) {
      inspectingId.set(entry.id);
      void store
        .inspectSkill(entry.id, store.activeProjectId() || undefined)
        .then((detail) => {
          inspectCache.update((prev) => ({ ...prev, [entry.id]: detail }));
        })
        .catch(() => {})
        .finally(() => {
          if (inspectingId() === entry.id) inspectingId.set(null);
        });
    }
  };

  const handleHotReload = async (skillId?: string) => {
    try {
      const res = await store.reloadSkills({ skillId, forceRefresh: true });
      inspectCache.set({});
      showNotice(
        "ok",
        t(loc(), "settings.skillsReloadDone", {
          repaired: res.repairedLinks,
          reloaded: res.reloadedScopeKeys.length,
        }),
      );
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : String(err));
    }
  };

  const handleCheckUpdates = async () => {
    try {
      const res = await store.checkSkillUpdates();
      const avail = res.updates.filter((u) => u.hasUpdate).length;
      showNotice("ok", `${t(loc(), "settings.skillsCheckUpdates")}: ${res.checked} (${avail} ↑)`);
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : String(err));
    }
  };

  const handleSyncAll = async () => {
    try {
      const res = await store.syncSkills();
      showNotice("ok", `${t(loc(), "settings.skillsSyncBtn")}: +${res.repairedLinks} / -${res.removedDangling}`);
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleEnabled = async (entry: SkillCatalogEntryDTO) => {
    try {
      await store.updateSkill({ skillId: entry.id, enabled: !entry.enabled });
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleCliTarget = async (entry: SkillCatalogEntryDTO, cli: SkillCliTarget) => {
    if (!entry.managed) return;
    try {
      const nextTargets = toggleCliTarget(entry.cliTargets, cli);
      await store.updateSkill({ skillId: entry.id, cliTargets: nextTargets });
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : String(err));
    }
  };

  const handleChangeScope = async (entry: SkillCatalogEntryDTO, nextScope: SkillScope) => {
    if (!entry.managed) return;
    try {
      await store.updateSkill({ skillId: entry.id, scope: nextScope });
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleBinding = async (
    entry: SkillCatalogEntryDTO,
    kind: keyof SkillBindingsDTO,
    targetId: string,
  ) => {
    if (!entry.managed) return;
    const nextBindings: SkillBindingsDTO = {
      ...entry.bindings,
      [kind]: toggleId(entry.bindings[kind], targetId),
    };
    try {
      await store.updateSkill({ skillId: entry.id, bindings: nextBindings });
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : String(err));
    }
  };

  const handleAssignGroup = async (entry: SkillCatalogEntryDTO, nextGroupId: string | null) => {
    try {
      await store.updateSkill({ skillId: entry.id, groupId: nextGroupId });
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : String(err));
    }
  };

  const handleAddTag = async (entry: SkillCatalogEntryDTO) => {
    const raw = (tagDraftBySkill()[entry.id] ?? "").trim();
    if (!raw) return;
    const next = Array.from(new Set([...entry.tags, raw]));
    tagDraftBySkill.update((prev) => ({ ...prev, [entry.id]: "" }));
    try {
      await store.setSkillTags(entry.id, next);
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : String(err));
    }
  };

  const handleRemoveTag = async (entry: SkillCatalogEntryDTO, tag: string) => {
    const next = entry.tags.filter((x) => x !== tag);
    try {
      await store.setSkillTags(entry.id, next);
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : String(err));
    }
  };

  const handleAdopt = async (entry: SkillCatalogEntryDTO) => {
    try {
      const res = await store.adoptExternalSkill({
        skillId: entry.id,
        dedupeDuplicates: true,
      });
      showNotice(
        "ok",
        t(loc(), "settings.skillsAdoptDone", {
          slug: res.adopted.slug,
          kb: Math.max(0, Math.round(res.reclaimedBytes / 1024)),
        }),
      );
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : String(err));
    }
  };

  const handleUpgrade = async (entry: SkillCatalogEntryDTO) => {
    try {
      await store.upgradeSkill(entry.id);
      inspectCache.update((prev) => {
        const next = { ...prev };
        delete next[entry.id];
        return next;
      });
      showNotice("ok", `${entry.slug} ↑`);
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : String(err));
    }
  };

  const handleDelete = async (entry: SkillCatalogEntryDTO) => {
    if (entry.readOnly || !entry.managed) return;
    try {
      await store.deleteSkill(entry.id);
      if (expandedId() === entry.id) expandedId.set(null);
      showNotice("ok", `${entry.slug} -> .trash`);
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : String(err));
    }
  };

  const handleAskAnna = (entry?: SkillCatalogEntryDTO) => {
    store.selectGlobalAnna();
    if (entry) {
      addPathToComposer(entry.skillMdPath, false);
      showNotice(
        "ok",
        t(loc(), "settings.skillsAskAnnaSinglePrompt", {
          slug: entry.slug,
          path: entry.skillMdPath,
        }),
      );
    } else {
      showNotice("ok", t(loc(), "settings.skillsAskAnnaPrompt"));
    }
  };

  const inferImportKind = (): SkillImportSourceKind => {
    const src = importSource().trim();
    if (importMode() === "git") {
      return /github\.com/i.test(src) || /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/.test(src)
        ? "github"
        : "git_url";
    }
    const lower = src.toLowerCase();
    if (lower.endsWith(".zip")) return "zip";
    if (lower.endsWith(".md")) return "skill_md";
    return "local_path";
  };

  const handlePreviewImport = async () => {
    const src = importSource().trim();
    if (!src || importBusy()) return;
    importBusy.set(true);
    try {
      const res = await store.previewSkillImport({
        sourceKind: inferImportKind(),
        source: src,
        ref: importRef().trim() || undefined,
      });
      importPreview.set(res);
      importSelectedSubpaths.set(res.candidates.map((c) => c.subpath));
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : String(err));
    } finally {
      importBusy.set(false);
    }
  };

  const handleConfirmImport = async () => {
    const src = importSource().trim();
    const selected = importSelectedSubpaths();
    if (!src || importBusy()) return;
    importBusy.set(true);
    try {
      const tags = importTagsInput()
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await store.importSkills({
        sourceKind: inferImportKind(),
        source: src,
        ref: importRef().trim() || undefined,
        selectedSubpaths: selected.length > 0 ? selected : undefined,
        groupId: importGroupId(),
        tags: tags.length > 0 ? tags : undefined,
        dedupeExisting: importDedupe(),
      });
      panelMode.set("none");
      importSource.set("");
      importRef.set("");
      importPreview.set(null);
      importSelectedSubpaths.set([]);
      showNotice("ok", `+${res.imported.length} Skill(s)`);
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : String(err));
    } finally {
      importBusy.set(false);
    }
  };

  const handleCreateSkill = async () => {
    const name = createName().trim();
    const desc = createDesc().trim();
    if (!name || !desc || createBusy()) return;
    createBusy.set(true);
    try {
      const tags = createTagsInput()
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      await store.createSkill({
        slug: createSlug().trim() || undefined,
        name,
        description: desc,
        bodyMd: createBody(),
        scope: createScope(),
        groupId: createGroupId(),
        tags,
        cliTargets: createCliTargets(),
      });
      panelMode.set("none");
      createName.set("");
      createSlug.set("");
      createDesc.set("");
      createBody.set("");
      createTagsInput.set("");
      showNotice("ok", `+${name}`);
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : String(err));
    } finally {
      createBusy.set(false);
    }
  };

  const handleCreateGroup = async () => {
    const name = newGroupName().trim();
    if (!name || groupBusy()) return;
    groupBusy.set(true);
    try {
      await store.createSkillGroup({ name });
      newGroupName.set("");
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : String(err));
    } finally {
      groupBusy.set(false);
    }
  };

  const handleRenameGroup = async (groupId: string) => {
    const name = editingGroupName().trim();
    if (!name || groupBusy()) return;
    groupBusy.set(true);
    try {
      await store.updateSkillGroup({ groupId, name });
      editingGroupId.set(null);
      editingGroupName.set("");
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : String(err));
    } finally {
      groupBusy.set(false);
    }
  };

  const handleDeleteGroup = async (groupId: string) => {
    if (groupBusy()) return;
    groupBusy.set(true);
    try {
      await store.deleteSkillGroup(groupId);
      if (groupFilter() === groupId) groupFilter.set(null);
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : String(err));
    } finally {
      groupBusy.set(false);
    }
  };

  const bindableAgentsFor = (selectedSubAgentIds: readonly string[]) =>
    resolveMcpBindableAgents({
      activeProjects: store.activeProjects(),
      allProjects: store.projects(),
      botGroups: store.botGroups(),
      isSubAgentActive: (a) => store.isSubAgentActive(a),
      pendingCount: (pid) => store.projectPendingCount(pid),
      selectedSubAgentIds,
    });

  const pillBtnStyle = (active: boolean) => ({
    ...HOVER_TRANSITION,
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: props.palette().radius.pill,
    borderWidth: 1,
    borderColor: active ? props.palette().lineDefault : props.palette().lineSubtle,
    backgroundColor: active ? props.palette().bgFloatingPane : chrome().chipBg,
    boxShadow: active ? props.palette().shadowCard : undefined,
    cursor: "pointer" as const,
  });

  /** 1:1 Briefing V2 slicer pill for category / group / tag filters (pure floating white active, transparent idle). */
  const slicerChipStyle = (active: boolean) => ({
    ...HOVER_TRANSITION,
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: props.palette().radius.pill,
    borderWidth: 1,
    borderColor: active ? props.palette().lineDefault : "transparent",
    backgroundColor: active ? props.palette().bgFloatingPane : "transparent",
    boxShadow: active ? props.palette().shadowCard : undefined,
    cursor: "pointer" as const,
  });

  const actionBtnStyle = (primary = false) =>
    primary
      ? structuralActionButtonStyle(props.palette(), { paddingHorizontal: 10, paddingVertical: 5 })
      : {
          ...HOVER_TRANSITION,
          flexDirection: "row" as const,
          alignItems: "center" as const,
          gap: 5,
          paddingHorizontal: 10,
          paddingVertical: 5,
          borderRadius: props.palette().radius.pill,
          borderWidth: 1,
          borderColor: props.palette().lineSubtle,
          backgroundColor: chrome().chipBg,
          cursor: "pointer" as const,
        };

  const categoryDefs: readonly {
    id: SkillCategoryFilter;
    key:
      | "settings.skillsFilterAll"
      | "settings.skillsFilterManaged"
      | "settings.skillsFilterProject"
      | "settings.skillsFilterDiscovered"
      | "settings.skillsFilterIssues"
      | "settings.skillsFilterBuiltin";
    countFn: () => number;
  }[] = [
    { id: "all", key: "settings.skillsFilterAll", countFn: () => categoryCounts().total },
    { id: "managed", key: "settings.skillsFilterManaged", countFn: () => categoryCounts().managed },
    { id: "project", key: "settings.skillsFilterProject", countFn: () => categoryCounts().project },
    {
      id: "discovered",
      key: "settings.skillsFilterDiscovered",
      countFn: () => categoryCounts().discovered,
    },
    { id: "issues", key: "settings.skillsFilterIssues", countFn: () => categoryCounts().issues },
    { id: "builtin", key: "settings.skillsFilterBuiltin", countFn: () => categoryCounts().builtin },
  ];

  return (
    <View
      testID="settings-skills-tab"
      onFileDrop={(e) => {
        const paths = (e.uris ?? []).map(fileUriToPath).filter(Boolean);
        if (paths.length > 0) {
          importMode.set("local");
          importSource.set(paths[0]!);
          panelMode.set("import");
          void handlePreviewImport();
        }
      }}
      style={{
        flexDirection: "column",
        gap: 12,
        paddingBottom: 18,
      }}
    >
      {/* Header Card */}
      <View
        style={{
          flexDirection: "column",
          gap: 10,
          padding: 14,
          borderRadius: props.palette().radius.md,
          borderWidth: 1,
          borderColor: chrome().borderColor,
          backgroundColor: chrome().surfaceBg,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 8,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 }}>
            <SolarIcon name="skills" size={18} color={props.palette().textPrimary} />
            <View style={{ flexDirection: "column", gap: 2, flexShrink: 1 }}>
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(14),
                  fontWeight: "600",
                  color: props.palette().textPrimary,
                }}
              >
                {t(loc(), "settings.skillsTitle")}
              </Text>
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  color: props.palette().textMuted,
                }}
              >
                {t(loc(), "settings.skillsSub")}
              </Text>
            </View>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <View
              testID="skills-hot-reload-btn"
              onPress={() => void handleHotReload()}
              hoverStyle={{ backgroundColor: props.palette().structuralActionHoverBg }}
              style={actionBtnStyle(true)}
            >
              <SolarIcon name="bolt" size={13} color={props.palette().structuralActionFg} />
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  fontWeight: "600",
                  color: props.palette().structuralActionFg,
                }}
              >
                {store.skillsReloading()
                  ? t(loc(), "settings.skillsReloading")
                  : t(loc(), "settings.skillsReloadBtn")}
              </Text>
            </View>
            <View
              testID="skills-check-updates-btn"
              onPress={() => void handleCheckUpdates()}
              style={actionBtnStyle()}
            >
              <SolarIcon name="download" size={13} color={props.palette().textSecondary} />
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
                {t(loc(), "settings.skillsCheckUpdates")}
              </Text>
            </View>
            <View
              testID="skills-sync-all-btn"
              onPress={() => void handleSyncAll()}
              style={actionBtnStyle()}
            >
              <SolarIcon name="refresh" size={13} color={props.palette().textSecondary} />
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
                {t(loc(), "settings.skillsSyncBtn")}
              </Text>
            </View>
          </View>
        </View>

        {/* Duplicate Reclaimable Space Banner */}
        <If when={(catalog()?.summary.reclaimableDuplicateBytes ?? 0) > 0}>
          <View
            testID="skills-reclaim-banner"
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: props.palette().radius.sm,
              backgroundColor: props.palette().bgElevated,
              borderWidth: 1,
              borderColor: props.palette().amber,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 }}>
              <SolarIcon name="danger-triangle" size={13} color={props.palette().amber} />
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
                {t(loc(), "settings.skillsReclaimBanner", {
                  mb: ((catalog()?.summary.reclaimableDuplicateBytes ?? 0) / (1024 * 1024)).toFixed(1),
                })}
              </Text>
            </View>
            <View
              onPress={() => categoryFilter.set("issues")}
              style={{ cursor: "pointer", paddingHorizontal: 8, paddingVertical: 3 }}
            >
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().accent }}>
                {t(loc(), "settings.skillsFilterIssues")}
              </Text>
            </View>
          </View>
        </If>

        {/* Status / Error Notice */}
        <If when={statusNotice() !== null || store.skillsCatalogError() !== null}>
          <View
            testID="skills-status-notice"
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: props.palette().radius.sm,
              backgroundColor: props.palette().bgElevated,
              borderWidth: 1,
              borderColor:
                statusNotice()?.kind === "err" || store.skillsCatalogError()
                  ? props.palette().red
                  : props.palette().green,
            }}
          >
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary, flexShrink: 1 }}>
              {statusNotice()?.text ?? store.skillsCatalogError() ?? ""}
            </Text>
            <View onPress={() => statusNotice.set(null)} style={{ cursor: "pointer" }}>
              <SolarIcon name="close" size={12} color={props.palette().textMuted} />
            </View>
          </View>
        </If>

        {/* Search & Action Toolbar */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <View style={{ flex: 1, minWidth: 180 }}>
            <Input
              testID="skills-search-input"
              value={searchQuery()}
              placeholder={t(loc(), "settings.skillsSearchPlaceholder")}
              onChange={(e) => searchQuery.set(e.value)}
              style={{
                width: "100%",
                paddingHorizontal: 10,
                paddingVertical: 6,
                borderRadius: props.palette().radius.sm,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
                backgroundColor: props.palette().bgInput,
                color: props.palette().textPrimary,
                fontFamily: FONT_SANS,
                fontSize: fs(12),
              }}
            />
          </View>
          <View
            testID="skills-open-import-btn"
            onPress={() => panelMode.set(panelMode() === "import" ? "none" : "import")}
            style={pillBtnStyle(panelMode() === "import")}
          >
            <SolarIcon name="download" size={12} color={props.palette().textSecondary} />
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
              {t(loc(), "settings.skillsImportBtn")}
            </Text>
          </View>
          <View
            testID="skills-open-create-btn"
            onPress={() => panelMode.set(panelMode() === "create" ? "none" : "create")}
            hoverStyle={{ backgroundColor: props.palette().structuralActionHoverBg }}
            style={actionBtnStyle(true)}
          >
            <SolarIcon name="plus" size={12} color={props.palette().structuralActionFg} />
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "600", color: props.palette().structuralActionFg }}>
              {t(loc(), "settings.skillsCreateBtn")}
            </Text>
          </View>
          <View
            testID="skills-open-groups-btn"
            onPress={() => panelMode.set(panelMode() === "groups" ? "none" : "groups")}
            style={pillBtnStyle(panelMode() === "groups")}
          >
            <SolarIcon name="folder" size={12} color={props.palette().textPrimary} />
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
              {t(loc(), "settings.skillsGroupsBtn")}
            </Text>
          </View>
          <View
            testID="skills-ask-anna-btn"
            onPress={() => handleAskAnna()}
            style={pillBtnStyle(false)}
          >
            <SolarIcon name="chat" size={12} color={props.palette().textPrimary} />
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
              {t(loc(), "settings.skillsAskAnnaBtn")}
            </Text>
          </View>
        </View>

        {/* Category Filter Chips */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <Each of={categoryDefs} key={(c) => c.id}>
            {(catAcc) => (
              <View
                testID={`skills-cat-${catAcc().id}`}
                onPress={() => categoryFilter.set(catAcc().id)}
                hoverStyle={categoryFilter() === catAcc().id ? undefined : { backgroundColor: props.palette().bgHover }}
                style={slicerChipStyle(categoryFilter() === catAcc().id)}
              >
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11),
                    color:
                      categoryFilter() === catAcc().id
                        ? props.palette().textPrimary
                        : props.palette().textSecondary,
                  }}
                >
                  {`${t(loc(), catAcc().key)} (${catAcc().countFn()})`}
                </Text>
              </View>
            )}
          </Each>
        </View>

        {/* Custom Groups Filter Row */}
        <If when={groups().length > 0}>
          <View
            testID="skills-groups-filter-row"
            style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}
          >
            <View
              onPress={() => groupFilter.set(null)}
              hoverStyle={groupFilter() === null ? undefined : { backgroundColor: props.palette().bgHover }}
              style={slicerChipStyle(groupFilter() === null)}
            >
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textSecondary }}>
                {t(loc(), "settings.skillsGroupAll")}
              </Text>
            </View>
            <Each of={groups()} key={(g: SkillGroupDTO) => g.id}>
              {(gAcc) => (
                <View
                  testID={`skills-group-chip-${gAcc().id}`}
                  onPress={() =>
                    groupFilter.set(groupFilter() === gAcc().id ? null : gAcc().id)
                  }
                  hoverStyle={groupFilter() === gAcc().id ? undefined : { backgroundColor: props.palette().bgHover }}
                  style={slicerChipStyle(groupFilter() === gAcc().id)}
                >
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
                    {`#${gAcc().name}`}
                  </Text>
                </View>
              )}
            </Each>
            <View
              onPress={() =>
                groupFilter.set(groupFilter() === "__ungrouped__" ? null : "__ungrouped__")
              }
              hoverStyle={groupFilter() === "__ungrouped__" ? undefined : { backgroundColor: props.palette().bgHover }}
              style={slicerChipStyle(groupFilter() === "__ungrouped__")}
            >
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
                {t(loc(), "settings.skillsGroupUngrouped")}
              </Text>
            </View>
          </View>
        </If>

        {/* Multi-Tag Filter Row */}
        <If when={allTags().length > 0}>
          <View
            testID="skills-tags-filter-row"
            style={{ flexDirection: "row", alignItems: "center", gap: 5, flexWrap: "wrap" }}
          >
            <View
              onPress={() => tagFilter.set(null)}
              hoverStyle={tagFilter() === null ? undefined : { backgroundColor: props.palette().bgHover }}
              style={slicerChipStyle(tagFilter() === null)}
            >
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: props.palette().textMuted }}>
                {t(loc(), "settings.skillsTagAll")}
              </Text>
            </View>
            <Each of={allTags()} key={(tag: string) => tag}>
              {(tagAcc) => (
                <View
                  testID={`skills-tag-chip-${tagAcc()}`}
                  onPress={() => tagFilter.set(tagFilter() === tagAcc() ? null : tagAcc())}
                  hoverStyle={tagFilter() === tagAcc() ? undefined : { backgroundColor: props.palette().bgHover }}
                  style={slicerChipStyle(tagFilter() === tagAcc())}
                >
                  <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: props.palette().textSecondary }}>
                    {tagAcc()}
                  </Text>
                </View>
              )}
            </Each>
          </View>
        </If>
      </View>

      {/* Inline Drawer: Import */}
      <If when={panelMode() === "import"}>
        <View
          testID="skills-import-drawer"
          style={{
            flexDirection: "column",
            gap: 10,
            padding: 14,
            borderRadius: props.palette().radius.md,
            borderWidth: 1,
            borderColor: props.palette().accent,
            backgroundColor: chrome().surfaceBg,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(13), fontWeight: "600", color: props.palette().textPrimary }}>
              {t(loc(), "settings.skillsImportTitle")}
            </Text>
            <View onPress={() => panelMode.set("none")} style={{ cursor: "pointer" }}>
              <SolarIcon name="close" size={14} color={props.palette().textMuted} />
            </View>
          </View>

          <SegmentedControl
            options={() => [
              { id: "local" as const, label: t(loc(), "settings.skillsImportModeLocal"), testID: "skills-import-mode-local" },
              { id: "git" as const, label: t(loc(), "settings.skillsImportModeGit"), testID: "skills-import-mode-git" },
            ]}
            value={() => importMode()}
            onChange={(v) => {
              importMode.set(v);
              importPreview.set(null);
            }}
            palette={props.palette}
          />

          <Input
            testID="skills-import-source-input"
            value={importSource()}
            placeholder={
              importMode() === "git"
                ? t(loc(), "settings.skillsImportSourcePlaceholderGit")
                : t(loc(), "settings.skillsImportSourcePlaceholderLocal")
            }
            onChange={(e) => importSource.set(e.value)}
            style={{
              width: "100%",
              paddingHorizontal: 10,
              paddingVertical: 7,
              borderRadius: props.palette().radius.sm,
              borderWidth: 1,
              borderColor: props.palette().lineSubtle,
              backgroundColor: props.palette().bgInput,
              color: props.palette().textPrimary,
              fontFamily: FONT_MONO,
              fontSize: fs(12),
            }}
          />

          <If when={importMode() === "git"}>
            <Input
              testID="skills-import-ref-input"
              value={importRef()}
              placeholder={t(loc(), "settings.skillsImportRefPlaceholder")}
              onChange={(e) => importRef.set(e.value)}
              style={{
                width: "100%",
                paddingHorizontal: 10,
                paddingVertical: 6,
                borderRadius: props.palette().radius.sm,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
                backgroundColor: props.palette().bgInput,
                color: props.palette().textPrimary,
                fontFamily: FONT_MONO,
                fontSize: fs(11),
              }}
            />
          </If>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <View
              onPress={() => importDedupe.set(!importDedupe())}
              style={{ flexDirection: "row", alignItems: "center", gap: 5, cursor: "pointer" }}
            >
              <SolarIcon
                name={importDedupe() ? "check-square" : "square-outline"}
                size={14}
                color={importDedupe() ? props.palette().accent : props.palette().textMuted}
              />
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textSecondary }}>
                {t(loc(), "settings.skillsImportDedupeLabel")}
              </Text>
            </View>

            <View
              testID="skills-import-preview-btn"
              onPress={() => void handlePreviewImport()}
              style={actionBtnStyle()}
            >
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
                {t(loc(), "settings.skillsImportPreviewBtn")}
              </Text>
            </View>
          </View>

          <If when={importPreview() !== null}>
            <View style={{ flexDirection: "column", gap: 8 }}>
              <If when={(importPreview()?.securityScan.risks.length ?? 0) > 0}>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    padding: 8,
                    borderRadius: props.palette().radius.sm,
                    borderWidth: 1,
                    borderColor: props.palette().amber,
                    backgroundColor: props.palette().bgElevated,
                  }}
                >
                  <SolarIcon name="danger-triangle" size={14} color={props.palette().amber} />
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary, flexShrink: 1 }}>
                    {t(loc(), "settings.skillsImportRiskWarn", {
                      level: importPreview()?.securityScan.highestRisk ?? "medium",
                      count: importPreview()?.securityScan.risks.length ?? 0,
                    })}
                  </Text>
                </View>
              </If>

              <View style={{ flexDirection: "column", gap: 4 }}>
                <Each of={importPreview()?.candidates ?? []} key={(c) => c.subpath}>
                  {(candAcc) => {
                    const selected = () => importSelectedSubpaths().includes(candAcc().subpath);
                    return (
                      <View
                        onPress={() =>
                          importSelectedSubpaths.set(
                            toggleId(importSelectedSubpaths(), candAcc().subpath),
                          )
                        }
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          paddingHorizontal: 8,
                          paddingVertical: 6,
                          borderRadius: props.palette().radius.sm,
                          borderWidth: 1,
                          borderColor: selected()
                            ? props.palette().accent
                            : props.palette().lineSubtle,
                          backgroundColor: props.palette().bgElevated,
                          cursor: "pointer",
                        }}
                      >
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 }}>
                          <SolarIcon
                            name={selected() ? "check-square" : "square-outline"}
                            size={13}
                            color={selected() ? props.palette().accent : props.palette().textMuted}
                          />
                          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textPrimary }}>
                            {candAcc().slug}
                          </Text>
                          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted, flexShrink: 1 }}>
                            {candAcc().description.slice(0, 80)}
                          </Text>
                        </View>
                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: props.palette().textMuted }}>
                          {`${candAcc().fileCount}f${candAcc().hasScripts ? " · scripts" : ""}`}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>

              <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
                <View
                  testID="skills-import-confirm-btn"
                  onPress={() => void handleConfirmImport()}
                  hoverStyle={{ backgroundColor: props.palette().structuralActionHoverBg }}
                  style={actionBtnStyle(true)}
                >
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "600", color: props.palette().structuralActionFg }}>
                    {t(loc(), "settings.skillsImportConfirmBtn", {
                      count: importSelectedSubpaths().length,
                    })}
                  </Text>
                </View>
              </View>
            </View>
          </If>
        </View>
      </If>

      {/* Inline Drawer: Create */}
      <If when={panelMode() === "create"}>
        <View
          testID="skills-create-drawer"
          style={{
            flexDirection: "column",
            gap: 8,
            padding: 14,
            borderRadius: props.palette().radius.md,
            borderWidth: 1,
            borderColor: props.palette().accent,
            backgroundColor: chrome().surfaceBg,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(13), fontWeight: "600", color: props.palette().textPrimary }}>
              {t(loc(), "settings.skillsCreateTitle")}
            </Text>
            <View onPress={() => panelMode.set("none")} style={{ cursor: "pointer" }}>
              <SolarIcon name="close" size={14} color={props.palette().textMuted} />
            </View>
          </View>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <View style={{ flex: 1 }}>
              <Input
                testID="skills-create-name-input"
                value={createName()}
                placeholder={t(loc(), "settings.skillsCreateNamePlaceholder")}
                onChange={(e) => createName.set(e.value)}
                style={{
                  width: "100%",
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: props.palette().radius.sm,
                  borderWidth: 1,
                  borderColor: props.palette().lineSubtle,
                  backgroundColor: props.palette().bgInput,
                  color: props.palette().textPrimary,
                  fontFamily: FONT_SANS,
                  fontSize: fs(12),
                }}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Input
                testID="skills-create-slug-input"
                value={createSlug()}
                placeholder={t(loc(), "settings.skillsCreateSlugPlaceholder")}
                onChange={(e) => createSlug.set(e.value)}
                style={{
                  width: "100%",
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: props.palette().radius.sm,
                  borderWidth: 1,
                  borderColor: props.palette().lineSubtle,
                  backgroundColor: props.palette().bgInput,
                  color: props.palette().textPrimary,
                  fontFamily: FONT_MONO,
                  fontSize: fs(12),
                }}
              />
            </View>
          </View>
          <Input
            testID="skills-create-desc-input"
            value={createDesc()}
            placeholder={t(loc(), "settings.skillsCreateDescPlaceholder")}
            onChange={(e) => createDesc.set(e.value)}
            style={{
              width: "100%",
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: props.palette().radius.sm,
              borderWidth: 1,
              borderColor: props.palette().lineSubtle,
              backgroundColor: props.palette().bgInput,
              color: props.palette().textPrimary,
              fontFamily: FONT_SANS,
              fontSize: fs(12),
            }}
          />
          <Input
            testID="skills-create-body-input"
            multiline
            value={createBody()}
            placeholder={t(loc(), "settings.skillsCreateBodyPlaceholder")}
            onChange={(e) => createBody.set(e.value)}
            style={{
              width: "100%",
              minHeight: 84,
              paddingHorizontal: 10,
              paddingVertical: 8,
              borderRadius: props.palette().radius.sm,
              borderWidth: 1,
              borderColor: props.palette().lineSubtle,
              backgroundColor: props.palette().bgInput,
              color: props.palette().textPrimary,
              fontFamily: FONT_MONO,
              fontSize: fs(11),
            }}
          />
          <Input
            testID="skills-create-tags-input"
            value={createTagsInput()}
            placeholder={t(loc(), "settings.skillsTagAddPlaceholder")}
            onChange={(e) => createTagsInput.set(e.value)}
            style={{
              width: "100%",
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: props.palette().radius.sm,
              borderWidth: 1,
              borderColor: props.palette().lineSubtle,
              backgroundColor: props.palette().bgInput,
              color: props.palette().textPrimary,
              fontFamily: FONT_SANS,
              fontSize: fs(11),
            }}
          />
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Each of={ACTIVE_SKILL_CLI_TARGETS} key={(cli) => cli}>
                {(cliAcc) => (
                  <View
                    onPress={() => createCliTargets.set(toggleCliTarget(createCliTargets(), cliAcc()))}
                    style={pillBtnStyle(createCliTargets().includes(cliAcc()))}
                  >
                    <ProviderLogo id={cliAcc()} size={12} />
                    <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
                      {CLI_LABELS[cliAcc()]}
                    </Text>
                  </View>
                )}
              </Each>
            </View>
            <View
              testID="skills-create-submit-btn"
              onPress={() => void handleCreateSkill()}
              hoverStyle={{ backgroundColor: props.palette().structuralActionHoverBg }}
              style={actionBtnStyle(true)}
            >
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "600", color: props.palette().structuralActionFg }}>
                {t(loc(), "settings.skillsCreateSubmit")}
              </Text>
            </View>
          </View>
        </View>
      </If>

      {/* Inline Drawer: Custom Groups CRUD */}
      <If when={panelMode() === "groups"}>
        <View
          testID="skills-groups-drawer"
          style={{
            flexDirection: "column",
            gap: 8,
            padding: 14,
            borderRadius: props.palette().radius.md,
            borderWidth: 1,
            borderColor: props.palette().accent,
            backgroundColor: chrome().surfaceBg,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(13), fontWeight: "600", color: props.palette().textPrimary }}>
              {t(loc(), "settings.skillsGroupsManageTitle")}
            </Text>
            <View onPress={() => panelMode.set("none")} style={{ cursor: "pointer" }}>
              <SolarIcon name="close" size={14} color={props.palette().textMuted} />
            </View>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <View style={{ flex: 1 }}>
              <Input
                testID="skills-group-new-input"
                value={newGroupName()}
                placeholder={t(loc(), "settings.skillsGroupNewPlaceholder")}
                onChange={(e) => newGroupName.set(e.value)}
                style={{
                  width: "100%",
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: props.palette().radius.sm,
                  borderWidth: 1,
                  borderColor: props.palette().lineSubtle,
                  backgroundColor: props.palette().bgInput,
                  color: props.palette().textPrimary,
                  fontFamily: FONT_SANS,
                  fontSize: fs(12),
                }}
              />
            </View>
            <View
              testID="skills-group-create-btn"
              onPress={() => void handleCreateGroup()}
              hoverStyle={{ backgroundColor: props.palette().structuralActionHoverBg }}
              style={actionBtnStyle(true)}
            >
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "600", color: props.palette().structuralActionFg }}>
                {t(loc(), "settings.skillsGroupCreate")}
              </Text>
            </View>
          </View>
          <Each of={groups()} key={(g: SkillGroupDTO) => g.id}>
            {(gAcc) => (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: props.palette().radius.sm,
                  backgroundColor: props.palette().bgElevated,
                  borderWidth: 1,
                  borderColor: props.palette().lineSubtle,
                }}
              >
                <If
                  when={editingGroupId() === gAcc().id}
                  else={
                    <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textPrimary }}>
                      {gAcc().name}
                    </Text>
                  }
                >
                  <View style={{ flex: 1 }}>
                    <Input
                      value={editingGroupName()}
                      onChange={(e) => editingGroupName.set(e.value)}
                      style={{
                        width: "100%",
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        borderRadius: props.palette().radius.sm,
                        borderWidth: 1,
                        borderColor: props.palette().accent,
                        backgroundColor: props.palette().bgInput,
                        color: props.palette().textPrimary,
                        fontFamily: FONT_SANS,
                        fontSize: fs(12),
                      }}
                    />
                  </View>
                </If>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <View
                    onPress={() => {
                      if (editingGroupId() === gAcc().id) {
                        void handleRenameGroup(gAcc().id);
                      } else {
                        editingGroupId.set(gAcc().id);
                        editingGroupName.set(gAcc().name);
                      }
                    }}
                    style={pillBtnStyle(false)}
                  >
                    <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
                      {editingGroupId() === gAcc().id
                        ? t(loc(), "common.save")
                        : t(loc(), "settings.skillsGroupRename")}
                    </Text>
                  </View>
                  <View
                    onPress={() => void handleDeleteGroup(gAcc().id)}
                    style={pillBtnStyle(false)}
                  >
                    <SolarIcon name="trash" size={12} color={props.palette().red} />
                  </View>
                </View>
              </View>
            )}
          </Each>
        </View>
      </If>

      {/* Empty State */}
      <If when={filteredEntries().length === 0}>
        <View
          testID="skills-empty-state"
          style={{
            padding: 24,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: props.palette().radius.md,
            borderWidth: 1,
            borderColor: chrome().borderColor,
            backgroundColor: chrome().surfaceBg,
          }}
        >
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textMuted }}>
            {t(loc(), "settings.skillsEmpty")}
          </Text>
        </View>
      </If>

      {/* Skills Card List (Fine-grained <Each> + R-4 <LazyCollapsible>) */}
      <View style={{ flexDirection: "column", gap: 8 }}>
        <Each of={filteredEntries()} key={(item) => item.id}>
          {(itemAcc) => {
            const isExpanded = () => expandedId() === itemAcc().id;
            const groupName = () => {
              const gid = itemAcc().groupId;
              if (!gid) return null;
              return groups().find((g) => g.id === gid)?.name ?? null;
            };
            const hasLegacyClaude = () =>
              itemAcc().healthIssues.some((h) => h.code === "legacy_claude_only");
            const hasDupOrConflict = () =>
              itemAcc().healthIssues.some(
                (h) =>
                  h.code === "duplicate_redundant" ||
                  h.code === "duplicate_drift" ||
                  h.code === "unmanaged_conflict",
              );

            return (
              <View
                testID={`skill-card-${itemAcc().slug}`}
                style={{
                  flexDirection: "column",
                  borderRadius: props.palette().radius.md,
                  borderWidth: 1,
                  borderColor: isExpanded() ? props.palette().accent : chrome().borderColor,
                  backgroundColor: chrome().surfaceBg,
                  // C-050: no rounded clip (PushLayer per card); the detail below rounds its own corners.
                }}
              >
                {/* Collapsed Compact Header Row */}
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "flex-start",
                    justifyContent: "space-between",
                    gap: 10,
                    paddingHorizontal: 12,
                    paddingVertical: 10,
                  }}
                >
                  {/* Enable Switch */}
                  <View
                    testID={`skill-toggle-${itemAcc().slug}`}
                    onPress={() => void handleToggleEnabled(itemAcc())}
                    style={{
                      width: 30,
                      height: 17,
                      borderRadius: 9,
                      marginTop: 2,
                      padding: 2,
                      justifyContent: "center",
                      alignItems: itemAcc().enabled ? "flex-end" : "flex-start",
                      backgroundColor: itemAcc().enabled
                        ? props.palette().accent
                        : props.palette().bgHover,
                      cursor: "pointer",
                      flexShrink: 0,
                    }}
                  >
                    <View
                      style={{
                        width: 13,
                        height: 13,
                        borderRadius: 7,
                        backgroundColor: props.palette().bgBase,
                      }}
                    />
                  </View>

                  {/* Title, badges, description */}
                  <View
                    testID={`skill-expand-${itemAcc().slug}`}
                    onPress={() => handleToggleExpand(itemAcc())}
                    style={{ flex: 1, minWidth: 0, flexDirection: "column", gap: 4, cursor: "pointer" }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(13),
                          fontWeight: "600",
                          color: itemAcc().enabled
                            ? props.palette().textPrimary
                            : props.palette().textMuted,
                        }}
                      >
                        {itemAcc().displayName || itemAcc().name}
                      </Text>
                      <Text
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: fs(10),
                          color: props.palette().textMuted,
                        }}
                      >
                        {itemAcc().slug}
                      </Text>
                      <If when={itemAcc().managed}>
                        <View style={statusBadgeBoxStyle(props.palette(), "neutral", { compact: true })}>
                          <Text style={statusBadgeTextStyle(props.palette(), "neutral", { compact: true })}>
                            {t(loc(), "settings.skillsManagedBadge")}
                          </Text>
                        </View>
                      </If>
                      <If when={itemAcc().readOnly}>
                        <View style={statusBadgeBoxStyle(props.palette(), "neutral", { compact: true })}>
                          <Text style={statusBadgeTextStyle(props.palette(), "neutral", { compact: true })}>
                            {t(loc(), "settings.skillsReadOnlyBadge")}
                          </Text>
                        </View>
                      </If>
                      <If when={itemAcc().hasScripts}>
                        <View style={statusBadgeBoxStyle(props.palette(), "warn", { compact: true })}>
                          <Text style={statusBadgeTextStyle(props.palette(), "warn", { compact: true })}>
                            {t(loc(), "settings.skillsHasScriptsBadge")}
                          </Text>
                        </View>
                      </If>
                      <If when={hasLegacyClaude()}>
                        <View style={statusBadgeBoxStyle(props.palette(), "warn", { compact: true })}>
                          <Text style={statusBadgeTextStyle(props.palette(), "warn", { compact: true })}>
                            {t(loc(), "settings.skillsLegacyClaudeBadge")}
                          </Text>
                        </View>
                      </If>
                      <If when={groupName() !== null}>
                        <View style={statusBadgeBoxStyle(props.palette(), "neutral", { compact: true })}>
                          <Text style={statusBadgeTextStyle(props.palette(), "neutral", { compact: true })}>
                            {`#${groupName()}`}
                          </Text>
                        </View>
                      </If>
                    </View>

                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(11),
                        lineHeight: lh(11, 1.45),
                        color: props.palette().textSecondary,
                      }}
                    >
                      {itemAcc().description}
                    </Text>

                    <If when={itemAcc().tags.length > 0}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
                        <Each of={itemAcc().tags} key={(tg) => tg}>
                          {(tgAcc) => (
                            <View
                              style={{
                                paddingHorizontal: 6,
                                paddingVertical: 1,
                                borderRadius: 4,
                                backgroundColor: props.palette().bgElevated,
                              }}
                            >
                              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: props.palette().textMuted }}>
                                {tgAcc()}
                              </Text>
                            </View>
                          )}
                        </Each>
                      </View>
                    </If>
                  </View>

                  {/* Right side: CLI sync pills + update indicator + expand chevron */}
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                      <Each of={itemAcc().cliSyncStates} key={(st) => st.cli}>
                        {(stAcc) => (
                          <View
                            style={{
                              paddingHorizontal: 5,
                              paddingVertical: 2,
                              borderRadius: 4,
                              borderWidth: 1,
                              borderColor: stAcc().active
                                ? props.palette().accent
                                : stAcc().linkMode === "conflict"
                                  ? props.palette().red
                                  : props.palette().lineSubtle,
                              opacity: stAcc().active ? 1 : 0.4,
                            }}
                          >
                            <Text style={{ fontFamily: FONT_MONO, fontSize: fs(9), color: props.palette().textPrimary }}>
                              {CLI_LABELS[stAcc().cli]}
                            </Text>
                          </View>
                        )}
                      </Each>
                    </View>

                    <If when={itemAcc().updateAvailable}>
                      <View
                        onPress={() => void handleUpgrade(itemAcc())}
                        style={{
                          paddingHorizontal: 6,
                          paddingVertical: 2,
                          borderRadius: 4,
                          backgroundColor: props.palette().green,
                          cursor: "pointer",
                        }}
                      >
                        <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), fontWeight: "600", color: props.palette().bgBase }}>
                          {t(loc(), "settings.skillsUpgradeBtn")}
                        </Text>
                      </View>
                    </If>

                    <View
                      onPress={() => handleToggleExpand(itemAcc())}
                      style={{ padding: 2, cursor: "pointer" }}
                    >
                      <SolarIcon
                        name={isExpanded() ? "chevron-up" : "chevron-down"}
                        size={14}
                        color={props.palette().textMuted}
                      />
                    </View>
                  </View>
                </View>

                {/* R-4 LazyCollapsible Detail Section (0 mounts while collapsed!) */}
                <LazyCollapsible
                  open={isExpanded}
                  content={() => {
                    const detail = () => inspectCache()[itemAcc().id] ?? null;
                    return (
                      <View
                        testID={`skill-detail-${itemAcc().slug}`}
                        style={{
                          flexDirection: "column",
                          gap: 10,
                          paddingHorizontal: 14,
                          paddingVertical: 12,
                          borderTopWidth: 1,
                          borderTopColor: props.palette().lineSubtle,
                          backgroundColor: props.palette().bgElevated,
                          borderBottomLeftRadius: Math.max(0, props.palette().radius.md - 1),
                          borderBottomRightRadius: Math.max(0, props.palette().radius.md - 1),
                        }}
                      >
                        {/* Source path & SHA */}
                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: props.palette().textMuted }}>
                          {`${itemAcc().source} · ${itemAcc().canonicalPath} · SHA256:${itemAcc().skillMdSha256.slice(0, 8)}`}
                        </Text>

                        {/* Health issues & One-Click Adopt/Dedupe */}
                        <If when={itemAcc().healthIssues.length > 0}>
                          <View style={{ flexDirection: "column", gap: 4 }}>
                            <Each of={itemAcc().healthIssues} key={(iss, idx) => `${iss.code}-${idx}`}>
                              {(issAcc) => (
                                <View
                                  style={{
                                    flexDirection: "row",
                                    alignItems: "center",
                                    gap: 6,
                                    padding: 6,
                                    borderRadius: props.palette().radius.sm,
                                    borderWidth: 1,
                                    borderColor:
                                      issAcc().severity === "error"
                                        ? props.palette().red
                                        : props.palette().amber,
                                  }}
                                >
                                  <SolarIcon
                                    name="danger-triangle"
                                    size={12}
                                    color={
                                      issAcc().severity === "error"
                                        ? props.palette().red
                                        : props.palette().amber
                                    }
                                  />
                                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary, flexShrink: 1 }}>
                                    {issAcc().message}
                                  </Text>
                                </View>
                              )}
                            </Each>
                          </View>
                        </If>

                        <If when={(!itemAcc().managed && !itemAcc().readOnly) || hasDupOrConflict()}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                            <View
                              testID={`skill-adopt-${itemAcc().slug}`}
                              onPress={() => void handleAdopt(itemAcc())}
                              hoverStyle={{ backgroundColor: props.palette().structuralActionHoverBg }}
                              style={actionBtnStyle(true)}
                            >
                              <SolarIcon name="check-circle" size={12} color={props.palette().structuralActionFg} />
                              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "600", color: props.palette().structuralActionFg }}>
                                {t(loc(), "settings.skillsAdoptBtn")}
                              </Text>
                            </View>
                          </View>
                        </If>

                        {/* Managed CLI Targets & Scope */}
                        <If when={itemAcc().managed}>
                          <View style={{ flexDirection: "column", gap: 8 }}>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textSecondary }}>
                                {t(loc(), "settings.skillsSyncTargetsLabel")}:
                              </Text>
                              <Each of={ACTIVE_SKILL_CLI_TARGETS} key={(cli) => cli}>
                                {(cliAcc) => (
                                  <View
                                    testID={`skill-cli-${itemAcc().slug}-${cliAcc()}`}
                                    onPress={() => void handleToggleCliTarget(itemAcc(), cliAcc())}
                                    style={pillBtnStyle(itemAcc().cliTargets.includes(cliAcc()))}
                                  >
                                    <ProviderLogo id={cliAcc()} size={12} />
                                    <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
                                      {CLI_LABELS[cliAcc()]}
                                    </Text>
                                  </View>
                                )}
                              </Each>
                            </View>

                            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textSecondary }}>
                                {t(loc(), "settings.skillsScopeLabel")}:
                              </Text>
                              <SegmentedControl
                                options={() => [
                                  { id: "global" as const, label: t(loc(), "settings.skillsScopeGlobal") },
                                  { id: "targeted" as const, label: t(loc(), "settings.skillsScopeTargeted") },
                                ]}
                                value={() => itemAcc().scope}
                                onChange={(v) => void handleChangeScope(itemAcc(), v)}
                                palette={props.palette}
                              />
                            </View>

                            {/* Project / Worker Binding Chips when scope === "targeted" */}
                            <If when={itemAcc().scope === "targeted"}>
                              <View style={{ flexDirection: "column", gap: 6, paddingLeft: 4 }}>
                                <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
                                  <Each of={store.activeProjects()} key={(p) => p.id}>
                                    {(projAcc) => (
                                      <View
                                        onPress={() =>
                                          void handleToggleBinding(itemAcc(), "projectIds", projAcc().id)
                                        }
                                        style={pillBtnStyle(
                                          itemAcc().bindings.projectIds.includes(projAcc().id),
                                        )}
                                      >
                                        <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: props.palette().textPrimary }}>
                                          {projAcc().name}
                                        </Text>
                                      </View>
                                    )}
                                  </Each>
                                </View>
                                <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
                                  <Each
                                    of={bindableAgentsFor(itemAcc().bindings.subAgentIds)}
                                    key={(ag) => ag.id}
                                  >
                                    {(agAcc) => (
                                      <View
                                        onPress={() =>
                                          void handleToggleBinding(itemAcc(), "subAgentIds", agAcc().id)
                                        }
                                        style={pillBtnStyle(
                                          itemAcc().bindings.subAgentIds.includes(agAcc().id),
                                        )}
                                      >
                                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: props.palette().textPrimary }}>
                                          {agAcc().projectName
                                            ? `${agAcc().code} · ${agAcc().projectName}`
                                            : agAcc().code}
                                        </Text>
                                      </View>
                                    )}
                                  </Each>
                                </View>
                              </View>
                            </If>
                          </View>
                        </If>

                        {/* Group Assignment */}
                        <If when={groups().length > 0}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textSecondary }}>
                              {t(loc(), "settings.skillsGroupLabel")}:
                            </Text>
                            <View
                              onPress={() => void handleAssignGroup(itemAcc(), null)}
                              style={pillBtnStyle(itemAcc().groupId === null)}
                            >
                              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: props.palette().textMuted }}>
                                {t(loc(), "settings.skillsGroupUngrouped")}
                              </Text>
                            </View>
                            <Each of={groups()} key={(g: SkillGroupDTO) => g.id}>
                              {(gAcc) => (
                                <View
                                  onPress={() => void handleAssignGroup(itemAcc(), gAcc().id)}
                                  style={pillBtnStyle(itemAcc().groupId === gAcc().id)}
                                >
                                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: props.palette().textPrimary }}>
                                    {`#${gAcc().name}`}
                                  </Text>
                                </View>
                              )}
                            </Each>
                          </View>
                        </If>

                        {/* Tags Editor */}
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textSecondary }}>
                            {t(loc(), "settings.skillsTagsLabel")}:
                          </Text>
                          <Each of={itemAcc().tags} key={(tg) => tg}>
                            {(tgAcc) => (
                              <View
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: 4,
                                  paddingHorizontal: 6,
                                  paddingVertical: 2,
                                  borderRadius: 4,
                                  borderWidth: 1,
                                  borderColor: props.palette().lineSubtle,
                                  backgroundColor: chrome().surfaceBg,
                                }}
                              >
                                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: props.palette().textPrimary }}>
                                  {tgAcc()}
                                </Text>
                                <View
                                  onPress={() => void handleRemoveTag(itemAcc(), tgAcc())}
                                  style={{ cursor: "pointer" }}
                                >
                                  <SolarIcon name="close" size={10} color={props.palette().textMuted} />
                                </View>
                              </View>
                            )}
                          </Each>
                          <View style={{ width: 140 }}>
                            <Input
                              testID={`skill-tag-input-${itemAcc().slug}`}
                              value={tagDraftBySkill()[itemAcc().id] ?? ""}
                              placeholder={t(loc(), "settings.skillsTagAddPlaceholder")}
                              onChange={(e) =>
                                tagDraftBySkill.update((prev) => ({
                                  ...prev,
                                  [itemAcc().id]: e.value,
                                }))
                              }
                              onSubmit={() => void handleAddTag(itemAcc())}
                              style={{
                                width: "100%",
                                paddingHorizontal: 6,
                                paddingVertical: 3,
                                borderRadius: 4,
                                borderWidth: 1,
                                borderColor: props.palette().lineSubtle,
                                backgroundColor: props.palette().bgInput,
                                color: props.palette().textPrimary,
                                fontFamily: FONT_MONO,
                                fontSize: fs(10),
                              }}
                            />
                          </View>
                        </View>

                        {/* On-demand Inspect File Inventory */}
                        <If
                          when={detail() !== null}
                          else={
                            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: props.palette().textMuted }}>
                              {inspectingId() === itemAcc().id
                                ? t(loc(), "settings.skillsLoadingInspect")
                                : ""}
                            </Text>
                          }
                        >
                          <View style={{ flexDirection: "column", gap: 6 }}>
                            <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: props.palette().textSecondary }}>
                              {`${t(loc(), "settings.skillsFilesLabel")}: ${detail()?.files.length ?? 0} (${formatBytesCompact(detail()?.totalFolderBytes ?? 0)})`}
                            </Text>
                            <If when={previewMdSkillId() === itemAcc().id}>
                              <View
                                style={{
                                  padding: 10,
                                  borderRadius: props.palette().radius.sm,
                                  borderWidth: 1,
                                  borderColor: props.palette().lineSubtle,
                                  backgroundColor: props.palette().bgBase,
                                }}
                              >
                                <Text
                                  style={{
                                    fontFamily: FONT_MONO,
                                    fontSize: fs(10),
                                    lineHeight: lh(10, 1.45),
                                    color: props.palette().textPrimary,
                                  }}
                                >
                                  {(detail()?.bodyMd ?? "").slice(0, 6000)}
                                </Text>
                              </View>
                            </If>
                          </View>
                        </If>

                        {/* Action Footer */}
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          <View
                            testID={`skill-preview-md-${itemAcc().slug}`}
                            onPress={() =>
                              previewMdSkillId.set(
                                previewMdSkillId() === itemAcc().id ? null : itemAcc().id,
                              )
                            }
                            style={pillBtnStyle(previewMdSkillId() === itemAcc().id)}
                          >
                            <SolarIcon name="file-text" size={12} color={props.palette().textPrimary} />
                            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
                              {previewMdSkillId() === itemAcc().id
                                ? t(loc(), "settings.skillsHideMd")
                                : t(loc(), "settings.skillsPreviewMd")}
                            </Text>
                          </View>

                          <View
                            onPress={() => void handleHotReload(itemAcc().id)}
                            style={pillBtnStyle(false)}
                          >
                            <SolarIcon name="bolt" size={12} color={props.palette().textPrimary} />
                            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
                              {t(loc(), "settings.skillsReloadBtn")}
                            </Text>
                          </View>

                          <View
                            onPress={() => void store.openSkillInIde(itemAcc().canonicalPath)}
                            style={pillBtnStyle(false)}
                          >
                            <SolarIcon name="external-link" size={12} color={props.palette().textPrimary} />
                            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
                              {t(loc(), "settings.skillsOpenIde")}
                            </Text>
                          </View>

                          <View
                            onPress={() => void store.revealSkillFolder(itemAcc().canonicalPath)}
                            style={pillBtnStyle(false)}
                          >
                            <SolarIcon name="folder" size={12} color={props.palette().textPrimary} />
                            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
                              {t(loc(), "settings.skillsOpenDir")}
                            </Text>
                          </View>

                          <View
                            onPress={() => handleAskAnna(itemAcc())}
                            style={pillBtnStyle(false)}
                          >
                            <SolarIcon name="chat" size={12} color={props.palette().textPrimary} />
                            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
                              {t(loc(), "settings.skillsAskAnnaBtn")}
                            </Text>
                          </View>

                          <If when={itemAcc().managed && !itemAcc().readOnly}>
                            <View
                              testID={`skill-delete-${itemAcc().slug}`}
                              onPress={() => void handleDelete(itemAcc())}
                              style={pillBtnStyle(false)}
                            >
                              <SolarIcon name="trash" size={12} color={props.palette().red} />
                              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().red }}>
                                {t(loc(), "settings.skillsMoveTrash")}
                              </Text>
                            </View>
                          </If>
                        </View>
                      </View>
                    );
                  }}
                />
              </View>
            );
          }}
        </Each>
      </View>
    </View>
  );
}
