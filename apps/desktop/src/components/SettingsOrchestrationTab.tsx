import {
  cleanup,
  computed,
  createAnimatedValue,
  effect,
  keymap,
  Overlay,
  PanResponder,
  Scroll,
  signal,
  Text,
  untracked,
  View,
} from "nsh";
import type { AnimatedValue, ContextMenuEvent, ScrollRef, ViewRef, WheelEvent } from "nsh";
import { Input, Tooltip } from "nsh/base";
import type { AnnaStore } from "../client/annaClient";
import { CLI_DISPLAY_NAME } from "../client/defaults";
import {
  ROLE_GROUP_UNGROUPED_ID,
  getBuiltinRoleProfileDefault,
  isBuiltinRoleProfileModified,
  isBuiltinSkillSource,
  isProjectSkillSource,
  normalizeBotToolPolicy,
  resolveRoleGroupIds,
  resolveRoleToolPolicy,
  sanitizeRoleAllowedPaths,
  type CliDriverId,
  type ContextWindow,
  type IsolationMode,
  type MergePolicy,
  type ModelCooldownEntryDTO,
  type Project,
  type ReleaseMode,
  type RoleGroupDTO,
  type RoleModelTargetDTO,
  type RoleProfileDTO,
  type SkillCatalogSnapshotDTO,
  type SkillItem,
  type SkillSource,
  type ThinkingLevel,
} from "../client/types";
import { RELEASE_AUTO_ARCHIVE_PRESET_HOURS } from "../../../../packages/shared/src/briefing-state";
import { t, type Locale } from "../i18n";
import { glideScroll } from "../theme/glideScroll";
import { HOVER_TRANSITION, isAppMotionReduced } from "../theme/motion";
import { floatingSurfaceStyle, FONT_MONO, FONT_SANS, fs, lh, TYPE_SCALE, type NordPalette } from "../theme/nord";
import { formatModelSelectionSummary } from "../../../../packages/shared/src/model-display";
import { AnnaSpinner } from "./AnnaSpinner";
import { resolveCardChrome } from "./BriefingBoard";
import { computeHorizontalWheelScrollTarget } from "./BriefingV2Board";
import { AnnaButton } from "./Button";
import { openContextMenu, type ContextMenuEntry } from "./ContextMenu";
import { SolarIcon } from "./Icons";
import { CompactModelPickerTrigger, resolveModelContextOptions } from "./ModelPicker";
import { SegmentedControl } from "./SlidingTabs";

export interface RoleSkillPickerItem {
  id: string;
  slug: string;
  name: string;
  description: string;
  source: SkillSource;
}

export interface RoleSkillPickerGroup {
  id: string;
  label: string;
  order: number;
  items: RoleSkillPickerItem[];
}

export type MatrixDrillView = "matrix" | "editor";
export type MatrixOrientation = "roles-by-projects" | "projects-by-roles";

export const ORCHESTRATION_PAGE_FLIP_OFFSET_PX = 20;
export const ORCHESTRATION_PAGE_FLIP_DURATION_MS = 220;
export const ORCHESTRATION_CONTENT_PAD_X = 16;
export const MATRIX_ROLE_COL_WIDTH = 196;
export const MATRIX_PROJECT_COL_WIDTH = 116;
export const MATRIX_TRANSPOSED_ROLE_COL_WIDTH = 124;
export const MATRIX_HEADER_HEIGHT = 46;
export const MATRIX_ROW_HEIGHT = 48;
export const MATRIX_TOP_BAR_HEIGHT = 30;
const ORCHESTRATION_PAGE_FLIP_EXIT_DURATION_MS = 170;
const ORCHESTRATION_PAGE_FLIP_EASING: [number, number, number, number] = [0.22, 1, 0.36, 1];

/**
 * Pure helper computing next `enabledRoles` when clicking a project column header
 * in the Team Matrix: toggles between selecting all visible roles and resetting to unlimited (`null`).
 */
export function computeProjectHeaderToggle(
  proj: Pick<Project, "enabledRoles">,
  visibleRoles: readonly Pick<RoleProfileDTO, "id" | "code">[],
): string[] | null {
  if (visibleRoles.length === 0) return null;
  const cur = Array.isArray(proj.enabledRoles) ? proj.enabledRoles : [];
  const curLower = new Set(cur.map((x) => x.trim().toLowerCase()));
  const allVisibleSelected = visibleRoles.every(
    (r) => curLower.has(r.id.toLowerCase()) || curLower.has(r.code.toLowerCase()),
  );
  if (allVisibleSelected) {
    return null;
  }
  const next = [...cur];
  for (const r of visibleRoles) {
    if (!curLower.has(r.id.toLowerCase()) && !curLower.has(r.code.toLowerCase())) {
      next.push(r.id);
      curLower.add(r.id.toLowerCase());
    }
  }
  return next.length > 0 ? next : null;
}

const ROLE_FALLBACK_TIMEOUT_PRESET_MINUTES = [0, 3, 5, 10, 15] as const;
const DRAG_TAB_SHIFT_TRANSITION = {
  transition: "transform 160ms cubic-bezier(0.2, 0, 0, 1)",
} as const;

/**
 * Pure helper computing target insertion index & neighbor horizontal yield offsets
 * for smooth drag-to-reorder of role group tabs.
 */
export function computeGroupTabDragPlan(opts: {
  orderedIds: readonly string[];
  tabRects: ReadonlyMap<string, { x: number; width: number }>;
  draggedId: string;
  dragDx: number;
}): { targetIndex: number; offsets: Record<string, number>; nextOrder: string[] } {
  const { orderedIds, tabRects, draggedId, dragDx } = opts;
  const fromIdx = orderedIds.indexOf(draggedId);
  if (fromIdx < 0) {
    return { targetIndex: -1, offsets: {}, nextOrder: [...orderedIds] };
  }
  const draggedRect = tabRects.get(draggedId);
  const draggedWidth = draggedRect?.width ?? 64;
  const draggedCenter = (draggedRect?.x ?? fromIdx * draggedWidth) + draggedWidth / 2 + dragDx;

  let targetIdx = fromIdx;
  if (dragDx > 0) {
    for (let i = fromIdx + 1; i < orderedIds.length; i++) {
      const r = tabRects.get(orderedIds[i]!);
      const mid = (r?.x ?? i * draggedWidth) + (r?.width ?? draggedWidth) / 2;
      if (draggedCenter > mid) {
        targetIdx = i;
      }
    }
  } else if (dragDx < 0) {
    for (let i = fromIdx - 1; i >= 0; i--) {
      const r = tabRects.get(orderedIds[i]!);
      const mid = (r?.x ?? i * draggedWidth) + (r?.width ?? draggedWidth) / 2;
      if (draggedCenter < mid) {
        targetIdx = i;
      }
    }
  }

  const offsets: Record<string, number> = {};
  if (targetIdx > fromIdx) {
    for (let i = fromIdx + 1; i <= targetIdx; i++) {
      offsets[orderedIds[i]!] = -draggedWidth;
    }
  } else if (targetIdx < fromIdx) {
    for (let i = targetIdx; i < fromIdx; i++) {
      offsets[orderedIds[i]!] = draggedWidth;
    }
  }

  const nextOrder = [...orderedIds];
  if (targetIdx !== fromIdx) {
    const [moved] = nextOrder.splice(fromIdx, 1);
    if (moved) nextOrder.splice(targetIdx, 0, moved);
  }

  return { targetIndex: targetIdx, offsets, nextOrder };
}

/**
 * Groups available skills into searchable categories for the Role Editor's Pinned Skills dropdown:
 * user-defined skill groups first (by sortOrder), followed by source categories
 * (ANNA Managed / Workspace Project / Built-in / Discovered).
 */
export function groupSkillsForRolePicker(opts: {
  skills: readonly SkillItem[];
  catalog: SkillCatalogSnapshotDTO | null;
  query: string;
  locale: Locale;
}): RoleSkillPickerGroup[] {
  const { skills, catalog, locale } = opts;
  const q = opts.query.trim().toLowerCase();

  const groupMetaById = new Map<string, { name: string; sortOrder: number }>();
  for (const g of catalog?.groups ?? []) {
    groupMetaById.set(g.id, { name: g.name, sortOrder: g.sortOrder });
  }

  const rawItems: Array<RoleSkillPickerItem & { groupId: string | null }> = [];
  const seenSlugs = new Set<string>();
  const catalogEntries = catalog?.entries ?? [];
  if (catalogEntries.length > 0) {
    for (const e of catalogEntries) {
      if (!e.enabled) continue;
      if (e.healthIssues.some((h) => h.code === "broken_junction")) continue;
      const slug = (e.slug || e.name).trim();
      if (!slug) continue;
      const key = slug.toLowerCase();
      if (seenSlugs.has(key)) continue;
      seenSlugs.add(key);
      rawItems.push({
        id: e.id,
        slug,
        name: e.displayName?.trim() || e.name,
        description: (e.shortDescription || e.description || "").trim(),
        source: e.source,
        groupId: e.groupId ?? null,
      });
    }
  }
  for (const sk of skills) {
    const slug = (sk.slug || sk.name).trim();
    if (!slug) continue;
    const key = slug.toLowerCase();
    if (seenSlugs.has(key)) continue;
    seenSlugs.add(key);
    rawItems.push({
      id: sk.id,
      slug,
      name: sk.name,
      description: (sk.description || "").trim(),
      source: sk.source,
      groupId: sk.groupId ?? null,
    });
  }

  const bucketMap = new Map<string, RoleSkillPickerGroup>();
  const ensureBucket = (id: string, label: string, order: number) => {
    let grp = bucketMap.get(id);
    if (!grp) {
      grp = { id, label, order, items: [] };
      bucketMap.set(id, grp);
    }
    return grp;
  };

  for (const item of rawItems) {
    let groupId: string;
    let groupLabel: string;
    let groupOrder: number;
    const customGroup = item.groupId ? groupMetaById.get(item.groupId) : undefined;
    if (customGroup) {
      groupId = `custom-${item.groupId}`;
      groupLabel = customGroup.name;
      groupOrder = customGroup.sortOrder;
    } else if (item.source === "anna-managed") {
      groupId = "cat-managed";
      groupLabel = t(locale, "orchestration.skillsGroupManaged");
      groupOrder = 1000;
    } else if (isProjectSkillSource(item.source)) {
      groupId = "cat-project";
      groupLabel = t(locale, "orchestration.skillsGroupProject");
      groupOrder = 1100;
    } else if (isBuiltinSkillSource(item.source)) {
      groupId = "cat-builtin";
      groupLabel = t(locale, "orchestration.skillsGroupBuiltin");
      groupOrder = 1200;
    } else {
      groupId = "cat-discovered";
      groupLabel = t(locale, "orchestration.skillsGroupDiscovered");
      groupOrder = 1300;
    }

    if (q) {
      const hay = `${item.slug} ${item.name} ${item.description} ${groupLabel}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }

    const bucket = ensureBucket(groupId, groupLabel, groupOrder);
    bucket.items.push({
      id: item.id,
      slug: item.slug,
      name: item.name,
      description: item.description,
      source: item.source,
    });
  }

  return Array.from(bucketMap.values())
    .filter((g) => g.items.length > 0)
    .map((g) => ({
      ...g,
      items: g.items.sort((a, b) => a.slug.localeCompare(b.slug)),
    }))
    .sort((a, b) => (a.order !== b.order ? a.order - b.order : a.label.localeCompare(b.label)));
}

function formatModelTarget(
  target: RoleModelTargetDTO | null | undefined,
  providers?: readonly {
    id: CliDriverId;
    models: readonly {
      id: string;
      label: string;
      contextWindows?: ContextWindow[];
      supports1M?: boolean;
    }[];
  }[],
): string {
  if (!target) return "—";
  const modelSpec = providers
    ?.find((p) => p.id === target.cli)
    ?.models.find((m) => m.id === target.modelId);
  const supportsMultiCtx = resolveModelContextOptions(modelSpec).length > 1;
  const includeContext = Boolean(target.context) && supportsMultiCtx;
  return (
    formatModelSelectionSummary({
      modelLabel: modelSpec?.label,
      modelId: target.modelId,
      fallbackName: CLI_DISPLAY_NAME[target.cli] ?? target.cli,
      thinking: target.thinking,
      context: includeContext ? target.context : undefined,
      includeContext,
    }) || "—"
  );
}

export interface SettingsOrchestrationTabProps {
  store: AnnaStore;
  palette: () => NordPalette;
}

export function SettingsOrchestrationTab(props: SettingsOrchestrationTabProps) {
  const { store } = props;
  const chrome = () => resolveCardChrome(props.palette());

  const fullFrameStyle = () => ({
    flex: 1,
    minHeight: 0,
    backgroundColor: props.palette().bgFloatingPane,
    borderWidth: 1,
    borderColor: props.palette().lineDefault,
    borderRadius: props.palette().radius.lg,
    boxShadow: props.palette().shadowCard,
    marginBottom: 8,
  });

  const renderSectionDivider = (testID?: string) => (
    <View
      testID={testID}
      style={{
        height: 1,
        backgroundColor: props.palette().lineSubtle,
        flexShrink: 0,
      }}
    />
  );

  /** Full-frame horizontal divider inset symmetrically on both sides (16px) to match content margins (never touches outer frame borders). */
  const renderInsetDivider = (testID?: string) => (
    <View
      testID={testID}
      style={{
        height: 1,
        marginLeft: ORCHESTRATION_CONTENT_PAD_X,
        marginRight: ORCHESTRATION_CONTENT_PAD_X,
        backgroundColor: props.palette().lineSubtle,
        flexShrink: 0,
      }}
    />
  );

  const cardStyle = () => ({
    paddingTop: 12,
    paddingRight: ORCHESTRATION_CONTENT_PAD_X,
    paddingBottom: 12,
    paddingLeft: ORCHESTRATION_CONTENT_PAD_X,
    gap: 10,
  });

  interface FlipSlotPlan {
    fromX: number;
    toX: number;
    fromOp: number;
    toOp: number;
    durationMs: number;
    opDurationMs: number;
  }

  const renderRailTooltip = (label: () => string) => (
    <Tooltip
      placement="bottom"
      offset={8}
      delay={200}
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
          fontSize: fs(11.5),
          fontWeight: "500",
          color: props.palette().textPrimary,
        }}
      >
        {label()}
      </Text>
    </Tooltip>
  );

  // ---- Global Orchestration Preferences: Concurrency Limit Add Row ----
  const newLimitModel = signal("");
  const newLimitCount = signal("2");
  const limitError = signal("");
  const concurrencyPickerOpen = signal(false);
  let concurrencyPickerTriggerEl: ViewRef | null = null;

  const enabledConcurrencyModelOptions = computed(() => {
    const out: Array<{ providerId: CliDriverId; providerLabel: string; modelId: string; modelLabel: string }> = [];
    const seen = new Set<string>();
    for (const prov of store.settings().providers) {
      if (!prov.enabled) continue;
      for (const m of prov.models) {
        const key = m.id.trim().toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push({
          providerId: prov.id,
          providerLabel: CLI_DISPLAY_NAME[prov.id] ?? prov.id,
          modelId: m.id,
          modelLabel: m.label || m.id,
        });
      }
    }
    return out;
  });

  const orchestration = () => store.settings().orchestrationSettings;
  const limitEntries = () =>
    Object.entries(orchestration().modelConcurrencyLimits).sort(([a], [b]) => a.localeCompare(b));

  const updateConcurrencyLimit = (modelId: string, count: number | null) => {
    const next: Record<string, number | null> = { ...orchestration().modelConcurrencyLimits };
    if (count === null || count < 1) {
      delete next[modelId];
    } else {
      next[modelId] = Math.min(64, Math.floor(count));
    }
    void store.updateOrchestrationSettings({ modelConcurrencyLimits: next });
  };

  const handleAddLimit = () => {
    const model = newLimitModel().trim().toLowerCase();
    const parsed = Number.parseInt(newLimitCount().trim(), 10);
    if (!model) {
      limitError.set(t(store.locale(), "orchestration.errModelIdRequired"));
      return;
    }
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 64) {
      limitError.set(t(store.locale(), "orchestration.errLimitRange"));
      return;
    }
    limitError.set("");
    updateConcurrencyLimit(model, parsed);
    newLimitModel.set("");
    newLimitCount.set("2");
    concurrencyPickerOpen.set(false);
  };

  // ---- Role Library Group Tabs (no Ungrouped tab; right-click menu + drag-to-reorder) ----
  const activeRoleGroupTab = signal<string>("all");
  const ungroupedOnly = signal(false);
  const addGroupOpen = signal(false);
  const newGroupName = signal("");
  const groupError = signal("");
  const renamingGroupId = signal<string | null>(null);
  const renameGroupDraft = signal("");
  const confirmDeleteGroupId = signal<string | null>(null);

  // Non-ungrouped groups sorted by sortOrder (displayed in top bar, editor multi-select, quick-group matrix)
  const manageableGroups = computed<RoleGroupDTO[]>(() =>
    store
      .roleGroups()
      .filter((g) => g.id !== ROLE_GROUP_UNGROUPED_ID)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt),
  );

  const effectiveRoleGroupTab = () => {
    const cur = activeRoleGroupTab();
    if (cur === "all") return "all";
    return manageableGroups().some((g) => g.id === cur) ? cur : "all";
  };

  const ungroupedRolesCount = computed(
    () => store.roleProfiles().filter((r) => resolveRoleGroupIds(r).length === 0).length,
  );

  const visibleRoleProfiles = computed(() => {
    const tab = effectiveRoleGroupTab();
    if (tab === "all") {
      if (ungroupedOnly()) {
        return store.roleProfiles().filter((r) => resolveRoleGroupIds(r).length === 0);
      }
      return store.roleProfiles();
    }
    return store.roleProfiles().filter((r) => resolveRoleGroupIds(r).includes(tab));
  });

  // Drag-to-reorder state for top group slicer chips
  const groupTabRects = new Map<string, { x: number; width: number }>();
  const draggingGroupId = signal<string | null>(null);
  const draggingGroupDx = signal(0);

  // Non-reactive horizontal wheel-scroll tracking for the single-row role group slicer (0 signal commits).
  let groupSlicerScrollRef: ScrollRef | null = null;
  let groupSlicerViewportW = 0;
  let groupSlicerContentW = 0;
  let groupSlicerScrollX = 0;
  let groupSlicerWheelTargetX = 0;
  let groupSlicerWheelTargetAt = 0;

  const handleGroupSlicerWheel = (e: WheelEvent) => {
    if (!groupSlicerScrollRef) return;
    const maxScrollX = Math.max(0, groupSlicerContentW - groupSlicerViewportW);
    const now = Date.now();
    const baseX = now - groupSlicerWheelTargetAt < 240 ? groupSlicerWheelTargetX : groupSlicerScrollX;
    const next = computeHorizontalWheelScrollTarget({
      currentX: baseX,
      maxScrollX,
      deltaX: e.delta.x,
      deltaY: e.delta.y,
      deltaMode: e.deltaMode,
    });
    if (!next) return;
    groupSlicerWheelTargetX = next.targetX;
    groupSlicerWheelTargetAt = now;
    groupSlicerScrollX = next.targetX;
    groupSlicerScrollRef.scrollTo({
      x: next.targetX,
      animated: next.animated && !isAppMotionReduced(),
    });
  };

  const groupDragPlan = computed(() => {
    const draggedId = draggingGroupId();
    if (!draggedId) {
      return { targetIndex: -1, offsets: {} as Record<string, number>, nextOrder: manageableGroups().map((g) => g.id) };
    }
    return computeGroupTabDragPlan({
      orderedIds: manageableGroups().map((g) => g.id),
      tabRects: groupTabRects,
      draggedId,
      dragDx: draggingGroupDx(),
    });
  });

  const cancelAddGroup = () => {
    addGroupOpen.set(false);
    newGroupName.set("");
    groupError.set("");
  };

  const cancelRenameGroup = () => {
    renamingGroupId.set(null);
    renameGroupDraft.set("");
    groupError.set("");
  };

  const handleCreateGroup = async () => {
    const name = newGroupName().trim();
    if (!name) {
      groupError.set(t(store.locale(), "orchestration.groupErrNameRequired"));
      return;
    }
    groupError.set("");
    const res = await store.createRoleGroup(name);
    if (!res.ok) {
      groupError.set(res.error || t(store.locale(), "orchestration.groupErrCreateFailed"));
      return;
    }
    newGroupName.set("");
    addGroupOpen.set(false);
    if (res.group) {
      ungroupedOnly.set(false);
      activeRoleGroupTab.set(res.group.id);
    }
  };

  const handleSaveRenameGroup = async (id: string) => {
    const name = renameGroupDraft().trim();
    if (!name) {
      groupError.set(t(store.locale(), "orchestration.groupErrNameRequired"));
      return;
    }
    groupError.set("");
    const res = await store.updateRoleGroup(id, name);
    if (!res.ok) {
      groupError.set(res.error || t(store.locale(), "orchestration.groupErrRenameFailed"));
      return;
    }
    renamingGroupId.set(null);
    renameGroupDraft.set("");
  };

  const handleDeleteGroup = async (id: string) => {
    groupError.set("");
    const res = await store.deleteRoleGroup(id);
    if (!res.ok) {
      groupError.set(res.error || t(store.locale(), "orchestration.groupErrDeleteFailed"));
      return;
    }
    if (activeRoleGroupTab() === id) {
      activeRoleGroupTab.set("all");
    }
    if (renamingGroupId() === id) {
      renamingGroupId.set(null);
      renameGroupDraft.set("");
    }
    if (confirmDeleteGroupId() === id) {
      confirmDeleteGroupId.set(null);
    }
  };

  const openGroupTabContextMenu = (grp: RoleGroupDTO, e: ContextMenuEvent) => {
    const entries: ContextMenuEntry[] = grp.builtin
      ? [
          {
            testID: `role-group-ctx-locked-${grp.id}`,
            label: t(store.locale(), "orchestration.groupBuiltinLocked"),
            disabled: true,
            onSelect: () => {},
          },
        ]
      : [
          {
            testID: `role-group-ctx-rename-${grp.id}`,
            label: t(store.locale(), "orchestration.groupRename"),
            icon: "edit",
            onSelect: () => {
              groupError.set("");
              addGroupOpen.set(false);
              confirmDeleteGroupId.set(null);
              renamingGroupId.set(grp.id);
              renameGroupDraft.set(grp.name);
            },
          },
          {
            testID: `role-group-ctx-delete-${grp.id}`,
            label: t(store.locale(), "orchestration.groupDelete"),
            icon: "trash",
            destructive: true,
            onSelect: () => {
              groupError.set("");
              addGroupOpen.set(false);
              renamingGroupId.set(null);
              confirmDeleteGroupId.set(grp.id);
            },
          },
        ];
    openContextMenu(entries, e.pagePosition);
  };

  // ---- Team Matrix: Batch Selection & Frozen-Column Horizontal/Vertical Scroll Sync ----
  const batchSelectMode = signal(false);
  const batchSelectedIds = signal<string[]>([]);
  const batchMoveOpen = signal(false);
  const batchDeleteConfirming = signal(false);
  let batchMoveTriggerEl: ViewRef | null = null;
  const batchCheckboxOp = createAnimatedValue(1);
  const batchCheckboxTx = createAnimatedValue(0);

  const selectedBatchCount = computed(() => {
    const valid = new Set(store.roleProfiles().map((r) => r.id));
    return batchSelectedIds().filter((id) => valid.has(id)).length;
  });

  const isRoleBatchSelected = (roleId: string): boolean => batchSelectedIds().includes(roleId);

  const exitBatchSelectMode = () => {
    batchMoveOpen.set(false);
    batchDeleteConfirming.set(false);
    batchSelectMode.set(false);
    batchSelectedIds.set([]);
    void batchCheckboxOp.stop();
    void batchCheckboxTx.stop();
    batchCheckboxOp.set(1);
    batchCheckboxTx.set(0);
  };

  const toggleBatchSelectMode = () => {
    if (batchSelectMode()) {
      exitBatchSelectMode();
      return;
    }
    batchSelectedIds.set([]);
    batchMoveOpen.set(false);
    batchSelectMode.set(true);
    if (isAppMotionReduced()) {
      batchCheckboxOp.set(1);
      batchCheckboxTx.set(0);
    } else {
      batchCheckboxOp.set(0);
      batchCheckboxTx.set(-8);
      void batchCheckboxOp.keyframes([0, 1], {
        duration: 180,
        easing: ORCHESTRATION_PAGE_FLIP_EASING,
      });
      void batchCheckboxTx.keyframes([-8, 0], {
        duration: 180,
        easing: ORCHESTRATION_PAGE_FLIP_EASING,
      });
    }
  };

  const toggleBatchRoleId = (roleId: string) => {
    batchDeleteConfirming.set(false);
    batchSelectedIds.update((prev) =>
      prev.includes(roleId) ? prev.filter((id) => id !== roleId) : [...prev, roleId],
    );
  };

  const handleBatchMoveToGroup = async (groupId: string | null) => {
    const validIds = new Set(store.roleProfiles().map((r) => r.id));
    const targets = batchSelectedIds().filter((id) => validIds.has(id));
    batchMoveOpen.set(false);
    if (targets.length === 0) return;
    const assignments: Record<string, string[]> = {};
    for (const id of targets) {
      assignments[id] = groupId ? [groupId] : [];
    }
    const res = await store.batchUpdateRoleProfileGroups(assignments);
    if (res.ok) {
      exitBatchSelectMode();
    }
  };

  const handleBatchDeleteSelected = async () => {
    const validIds = new Set(store.roleProfiles().map((r) => r.id));
    const targets = batchSelectedIds().filter((id) => validIds.has(id));
    if (targets.length === 0) return;
    batchMoveOpen.set(false);
    for (const id of targets) {
      await store.deleteRoleProfile(id);
    }
    exitBatchSelectMode();
  };

  // Team Matrix orientation toggle: default (Roles x Projects) vs transposed (Projects x Roles).
  const matrixOrientation = signal<MatrixOrientation>("roles-by-projects");
  const isTransposed = () => matrixOrientation() === "projects-by-roles";

  // Non-reactive scroll tracking for Team Matrix (single horizontal Scroll eliminates header/body sync jitter).
  let matrixVScrollRef: ScrollRef | null = null;
  let matrixHScrollRef: ScrollRef | null = null;
  let savedMatrixScrollY = 0;
  let savedMatrixScrollX = 0;
  let pendingRestoreScrollY: number | null = null;
  let pendingRestoreScrollX: number | null = null;
  let matrixHViewportW = 0;
  let matrixHContentW = 0;
  let matrixHScrollX = 0;
  let matrixHWheelTargetX = 0;
  let matrixHWheelTargetAt = 0;

  const scrollMatrixHorizontalTo = (targetX: number, animated: boolean) => {
    const maxScrollX = Math.max(0, matrixHContentW - matrixHViewportW);
    const clamped = Math.max(0, Math.min(maxScrollX, targetX));
    matrixHScrollX = clamped;
    savedMatrixScrollX = clamped;
    matrixHScrollRef?.scrollTo({ x: clamped, animated });
  };

  const toggleMatrixOrientation = () => {
    const next: MatrixOrientation = isTransposed() ? "roles-by-projects" : "projects-by-roles";
    matrixOrientation.set(next);
    matrixHScrollX = 0;
    savedMatrixScrollX = 0;
    matrixHWheelTargetX = 0;
    matrixHWheelTargetAt = 0;
    matrixHScrollRef?.scrollTo({ x: 0, animated: false });
  };

  const applyMatrixHorizontalWheel = (e: WheelEvent, isHeaderRow: boolean) => {
    // Let native `<Scroll horizontal>` handle trackpad horizontal swipes (`delta.x`) directly without JS interference.
    if (Math.abs(e.delta.x) > Math.abs(e.delta.y)) return;
    if (e.delta.y === 0) return;
    const hasShiftOrHeader = Boolean(e.modifiers?.shift) || isHeaderRow;
    if (!hasShiftOrHeader) return;
    const maxScrollX = Math.max(0, matrixHContentW - matrixHViewportW);
    if (maxScrollX <= 0) return;
    const now = Date.now();
    const baseX = now - matrixHWheelTargetAt < 240 ? matrixHWheelTargetX : matrixHScrollX;
    const next = computeHorizontalWheelScrollTarget({
      currentX: baseX,
      maxScrollX,
      deltaX: 0,
      deltaY: e.delta.y,
      deltaMode: e.deltaMode,
    });
    if (!next) return;
    matrixHWheelTargetX = next.targetX;
    matrixHWheelTargetAt = now;
    scrollMatrixHorizontalTo(next.targetX, next.animated && !isAppMotionReduced());
  };

  const flushPendingMatrixScrollRestore = () => {
    if (pendingRestoreScrollY !== null && matrixVScrollRef) {
      const y = pendingRestoreScrollY;
      pendingRestoreScrollY = null;
      if (y > 0) {
        matrixVScrollRef.scrollTo({ y, animated: false });
      }
    }
    if (pendingRestoreScrollX !== null && matrixHScrollRef) {
      const x = pendingRestoreScrollX;
      pendingRestoreScrollX = null;
      if (x > 0) {
        scrollMatrixHorizontalTo(x, false);
      }
    }
  };

  // ---- Global Role Profile Editor State (Drill-Down Page inside Team Matrix) ----
  const editorOpen = signal(false);
  const editingRoleId = signal<string | null>(null);
  const draftCode = signal("");
  const draftName = signal("");
  const draftDesc = signal("");
  const draftGroupIds = signal<string[]>([]);
  const draftIso = signal<IsolationMode>("worktree");
  const draftAllowWriteFiles = signal(true);
  const draftScopedMemory = signal(false);
  const draftAllowedPathsText = signal("");
  const draftPrimaryCli = signal<CliDriverId>("antigravity");
  const draftPrimaryModel = signal("gemini-4-neon");
  const draftPrimaryThinking = signal<ThinkingLevel>("high");
  const draftPrimaryContext = signal<ContextWindow>("1m");
  const draftHasFallback = signal(true);
  const draftFallbackCli = signal<CliDriverId>("antigravity");
  const draftFallbackModel = signal("gemini-helium");
  const draftFallbackThinking = signal<ThinkingLevel>("high");
  const draftFallbackContext = signal<ContextWindow>("1m");
  const draftPrompt = signal("");
  const draftSkills = signal<string[]>([]);
  const skillsPickerOpen = signal(false);
  const skillsSearchQuery = signal("");
  let skillsPickerTriggerEl: ViewRef | null = null;
  const editorError = signal("");
  const savingRole = signal(false);

  const groupedPickerSkills = computed(() =>
    groupSkillsForRolePicker({
      skills: store.skills(),
      catalog: store.skillsCatalog(),
      query: skillsSearchQuery(),
      locale: store.locale(),
    }),
  );

  const toggleDraftGroup = (groupId: string) => {
    draftGroupIds.update((prev) =>
      prev.includes(groupId) ? prev.filter((id) => id !== groupId) : [...prev, groupId],
    );
  };

  const isSkillSelected = (slug: string) => {
    const key = slug.trim().toLowerCase();
    return draftSkills().some((s) => s.toLowerCase() === key);
  };

  const toggleDraftSkill = (slug: string) => {
    const clean = slug.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    draftSkills.update((prev) =>
      prev.some((s) => s.toLowerCase() === key)
        ? prev.filter((s) => s.toLowerCase() !== key)
        : [...prev, clean],
    );
  };

  const removeDraftSkill = (slug: string) => {
    const key = slug.trim().toLowerCase();
    draftSkills.update((prev) => prev.filter((s) => s.toLowerCase() !== key));
  };

  const openSkillsPicker = () => {
    const next = !skillsPickerOpen();
    skillsPickerOpen.set(next);
    if (!next) {
      skillsSearchQuery.set("");
    } else if (!store.skillsCatalog() && !store.isDemoMode && store.connectionState() === "connected") {
      void store.refreshSkillsCatalog();
    }
  };

  const closeSkillsPicker = () => {
    skillsPickerOpen.set(false);
    skillsSearchQuery.set("");
  };

  // ---- Matrix <-> Role Editor Horizontal Push-Slide Drill-Down State ----
  const matrixDrillView = computed<MatrixDrillView>(() => (editorOpen() ? "editor" : "matrix"));
  const drillSettledSeq = signal<number>(0);
  const drillSlotMotions = new Map<MatrixDrillView, { tx: AnimatedValue; op: AnimatedValue }>();
  const drillSlotPlans = new Map<MatrixDrillView, FlipSlotPlan>();

  interface DrillTransitionState {
    seq: number;
    current: MatrixDrillView;
    previous: MatrixDrillView | null;
    direction: 1 | -1 | 0;
    directionLabel: "right" | "left" | "none";
    instant: boolean;
  }

  const isDrillFlipActive = (tr: DrillTransitionState): boolean =>
    !tr.instant && tr.previous !== null && drillSettledSeq() !== tr.seq;

  const armDrillSlot = (id: MatrixDrillView, plan: FlipSlotPlan) => {
    drillSlotPlans.set(id, plan);
    const m = drillSlotMotions.get(id);
    if (m) {
      void m.tx.stop();
      void m.op.stop();
      m.tx.set(plan.fromX);
      m.op.set(plan.fromOp);
    }
  };

  const restDrillSlot = (id: MatrixDrillView) => {
    drillSlotPlans.delete(id);
    const m = drillSlotMotions.get(id);
    if (m) {
      void m.tx.stop();
      void m.op.stop();
      m.tx.set(0);
      m.op.set(1);
    }
  };

  const drillTransition = computed<DrillTransitionState>((prev) => {
    const nextView = matrixDrillView();
    if (!prev) {
      return {
        seq: 0,
        current: nextView,
        previous: null,
        direction: 0,
        directionLabel: "none",
        instant: true,
      };
    }
    if (prev.current === nextView) return prev;
    return untracked(() => {
      const direction: 1 | -1 = nextView === "editor" ? 1 : -1;
      const offset = ORCHESTRATION_PAGE_FLIP_OFFSET_PX;
      const incomingFromX = direction * offset;
      const outgoingToX = -direction * Math.round(offset * 0.6);
      const instant = isAppMotionReduced();
      const next: DrillTransitionState = {
        seq: prev.seq + 1,
        current: nextView,
        previous: instant ? null : prev.current,
        direction,
        directionLabel: direction === 1 ? "right" : "left",
        instant,
      };
      if (instant) {
        restDrillSlot(nextView);
        restDrillSlot(prev.current);
      } else {
        armDrillSlot(prev.current, {
          fromX: 0,
          toX: outgoingToX,
          fromOp: 1,
          toOp: 0,
          durationMs: ORCHESTRATION_PAGE_FLIP_EXIT_DURATION_MS,
          opDurationMs: Math.max(120, ORCHESTRATION_PAGE_FLIP_EXIT_DURATION_MS - 20),
        });
        armDrillSlot(nextView, {
          fromX: incomingFromX,
          toX: 0,
          fromOp: 0,
          toOp: 1,
          durationMs: ORCHESTRATION_PAGE_FLIP_DURATION_MS,
          opDurationMs: Math.max(160, ORCHESTRATION_PAGE_FLIP_DURATION_MS - 20),
        });
      }
      return next;
    });
  });

  let drillToken = 0;
  cleanup(() => {
    drillToken += 1;
    void batchCheckboxOp.stop();
    void batchCheckboxTx.stop();
    for (const m of drillSlotMotions.values()) {
      void m.tx.stop();
      void m.op.stop();
    }
    drillSlotMotions.clear();
    drillSlotPlans.clear();
  });

  effect(() => {
    const tr = drillTransition();
    untracked(() => {
      const token = ++drillToken;
      if (tr.instant || tr.previous === null) return;
      const ids: MatrixDrillView[] = [tr.previous, tr.current];
      const plays: Promise<unknown>[] = [];
      for (const id of ids) {
        const plan = drillSlotPlans.get(id);
        const m = drillSlotMotions.get(id);
        if (!plan || !m) continue;
        plays.push(
          m.tx.keyframes([plan.fromX, plan.toX], {
            duration: plan.durationMs,
            easing: ORCHESTRATION_PAGE_FLIP_EASING,
          }),
        );
        plays.push(
          m.op.keyframes([plan.fromOp, plan.toOp], {
            duration: plan.opDurationMs,
            easing: ORCHESTRATION_PAGE_FLIP_EASING,
          }),
        );
      }
      const settle = () => {
        if (token !== drillToken) return;
        drillSettledSeq.set(tr.seq);
        drillSlotPlans.delete(tr.previous as MatrixDrillView);
        drillSlotPlans.delete(tr.current);
      };
      if (plays.length === 0) {
        setTimeout(settle, ORCHESTRATION_PAGE_FLIP_DURATION_MS);
      } else {
        void Promise.all(plays).then(settle, settle);
      }
    });
  });

  const drillSlots = computed<readonly MatrixDrillView[]>((prev) => {
    const tr = drillTransition();
    const list: MatrixDrillView[] =
      isDrillFlipActive(tr) && tr.previous !== null
        ? (["matrix", "editor"] as const)
        : [tr.current];
    if (prev && prev.length === list.length && prev.every((v, i) => v === list[i])) return prev;
    return list;
  });

  const drillMotionLabel = () => {
    const tr = drillTransition();
    const state = isDrillFlipActive(tr) ? "flipping" : "idle";
    return `${tr.current}:${tr.directionLabel}:${state}`;
  };

  const resolveDefaultNewRoleModels = () => {
    const agyProv = store.providerById("antigravity");
    const codexProv = store.providerById("codex");
    const opencodeProv = store.providerById("opencode");
    const preferredPrimary =
      agyProv.enabled !== false
        ? {
            cli: "antigravity" as CliDriverId,
            modelId:
              agyProv.models.some((m) => m.id === "gemini-4-neon")
                ? "gemini-4-neon"
                : agyProv.defaultModelId || "gemini-4-neon",
            context: agyProv.defaultContext,
          }
        : codexProv.enabled !== false
          ? {
              cli: "codex" as CliDriverId,
              modelId: codexProv.defaultModelId || "gpt-5.4",
              context: codexProv.defaultContext,
            }
          : {
              cli: "opencode" as CliDriverId,
              modelId: opencodeProv.defaultModelId || "opencode-default",
              context: opencodeProv.defaultContext,
            };
    const preferredFallback =
      agyProv.enabled !== false
        ? {
            cli: "antigravity" as CliDriverId,
            modelId:
              agyProv.models.some((m) => m.id === "gemini-helium")
                ? "gemini-helium"
                : preferredPrimary.modelId === "gemini-4-neon"
                  ? "gemini-helium"
                  : "gemini-4-neon",
            context: agyProv.defaultContext,
          }
        : codexProv.enabled !== false
          ? {
              cli: "codex" as CliDriverId,
              modelId: codexProv.defaultModelId || "gpt-5.4",
              context: codexProv.defaultContext,
            }
          : {
              cli: "opencode" as CliDriverId,
              modelId: opencodeProv.defaultModelId || "opencode-default",
              context: opencodeProv.defaultContext,
            };
    return { primary: preferredPrimary, fallback: preferredFallback };
  };

  const openCreateEditor = () => {
    exitBatchSelectMode();
    const defaults = resolveDefaultNewRoleModels();
    const curTab = effectiveRoleGroupTab();
    editingRoleId.set(null);
    draftCode.set("");
    draftName.set("");
    draftDesc.set("");
    draftGroupIds.set(curTab === "all" ? [] : [curTab]);
    draftIso.set("worktree");
    draftAllowWriteFiles.set(true);
    draftScopedMemory.set(false);
    draftAllowedPathsText.set("");
    draftPrimaryCli.set(defaults.primary.cli);
    draftPrimaryModel.set(defaults.primary.modelId);
    draftPrimaryThinking.set("high");
    draftPrimaryContext.set(defaults.primary.context);
    draftHasFallback.set(true);
    draftFallbackCli.set(defaults.fallback.cli);
    draftFallbackModel.set(defaults.fallback.modelId);
    draftFallbackThinking.set("high");
    draftFallbackContext.set(defaults.fallback.context);
    draftPrompt.set("");
    draftSkills.set([]);
    closeSkillsPicker();
    editorError.set("");
    editorOpen.set(true);
  };

  const openEditEditor = (role: RoleProfileDTO) => {
    exitBatchSelectMode();
    editingRoleId.set(role.id);
    draftCode.set(role.code);
    draftName.set(role.name);
    draftDesc.set(role.description);
    draftGroupIds.set([...resolveRoleGroupIds(role)]);
    const rolePolicy = resolveRoleToolPolicy(role);
    draftIso.set(role.isolationMode);
    draftAllowWriteFiles.set(rolePolicy.allowWriteFiles);
    draftScopedMemory.set(rolePolicy.scopedMemory);
    draftAllowedPathsText.set((role.allowedPaths ?? []).join("\n"));
    draftPrimaryCli.set(role.primaryModel.cli);
    draftPrimaryModel.set(role.primaryModel.modelId);
    draftPrimaryThinking.set(role.primaryModel.thinking);
    draftPrimaryContext.set(
      role.primaryModel.context ?? store.providerById(role.primaryModel.cli).defaultContext,
    );
    if (role.fallbackModel) {
      draftHasFallback.set(true);
      draftFallbackCli.set(role.fallbackModel.cli);
      draftFallbackModel.set(role.fallbackModel.modelId);
      draftFallbackThinking.set(role.fallbackModel.thinking);
      draftFallbackContext.set(
        role.fallbackModel.context ?? store.providerById(role.fallbackModel.cli).defaultContext,
      );
    } else {
      draftHasFallback.set(false);
      draftFallbackCli.set("antigravity");
      draftFallbackModel.set("gemini-4-neon");
      draftFallbackThinking.set("high");
      draftFallbackContext.set(store.providerById("antigravity").defaultContext);
    }
    draftPrompt.set(role.rolePrompt);
    draftSkills.set([...role.skills]);
    closeSkillsPicker();
    editorError.set("");
    editorOpen.set(true);
  };

  const closeEditor = () => {
    closeSkillsPicker();
    pendingRestoreScrollY = savedMatrixScrollY;
    pendingRestoreScrollX = savedMatrixScrollX;
    editorOpen.set(false);
    editingRoleId.set(null);
    editorError.set("");
  };

  // Scoped Escape shortcut: closes skills picker -> drill-down Role Editor -> inline group add/rename/delete confirmation
  effect(() => {
    const active =
      editorOpen() ||
      addGroupOpen() ||
      renamingGroupId() !== null ||
      confirmDeleteGroupId() !== null ||
      batchDeleteConfirming();
    if (!active) return;
    try {
      return keymap.bind(
        {
          escape: () => {
            if (skillsPickerOpen()) {
              closeSkillsPicker();
              return;
            }
            if (editorOpen()) {
              closeEditor();
              return;
            }
            if (addGroupOpen()) {
              cancelAddGroup();
              return;
            }
            if (renamingGroupId() !== null) {
              cancelRenameGroup();
              return;
            }
            if (confirmDeleteGroupId() !== null) {
              confirmDeleteGroupId.set(null);
              return;
            }
            if (batchDeleteConfirming()) {
              batchDeleteConfirming.set(false);
            }
          },
        },
        { when: "always", scope: "window" },
      );
    } catch {
      return undefined;
    }
  });

  const handleSaveRole = async () => {
    if (savingRole()) return;
    const code = draftCode().trim().toUpperCase();
    const name = draftName().trim();
    const primaryModelId = draftPrimaryModel().trim();
    if (!code || !name) {
      editorError.set(t(store.locale(), "orchestration.errRoleCodeAndNameRequired"));
      return;
    }
    if (!primaryModelId) {
      editorError.set(t(store.locale(), "orchestration.errPrimaryModelRequired"));
      return;
    }
    const primaryModelSpec = store
      .providerById(draftPrimaryCli())
      .models.find((m) => m.id === primaryModelId);
    const primaryCtxOpts = resolveModelContextOptions(primaryModelSpec);
    const resolvedPrimaryContext: ContextWindow = primaryCtxOpts.some(
      (opt) => opt.id === draftPrimaryContext(),
    )
      ? draftPrimaryContext()
      : (primaryCtxOpts[0]?.id ?? "200k");

    const fallbackModelId = draftFallbackModel().trim();
    const fallbackModelSpec = store
      .providerById(draftFallbackCli())
      .models.find((m) => m.id === fallbackModelId);
    const fallbackCtxOpts = resolveModelContextOptions(fallbackModelSpec);
    const resolvedFallbackContext: ContextWindow = fallbackCtxOpts.some(
      (opt) => opt.id === draftFallbackContext(),
    )
      ? draftFallbackContext()
      : (fallbackCtxOpts[0]?.id ?? "200k");

    const fallbackModel: RoleModelTargetDTO | null =
      draftHasFallback() && fallbackModelId
        ? {
            cli: draftFallbackCli(),
            modelId: fallbackModelId,
            thinking: draftFallbackThinking(),
            context: resolvedFallbackContext,
          }
        : null;
    const skills = draftSkills().map((s) => s.trim()).filter(Boolean);
    const parsedAllowedPaths = sanitizeRoleAllowedPaths(
      draftAllowedPathsText()
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    );

    savingRole.set(true);
    editorError.set("");
    try {
      const editId = editingRoleId();
      const existing = editId ? store.roleProfiles().find((r) => r.id === editId) : undefined;
      const existingPolicy = existing ? resolveRoleToolPolicy(existing) : normalizeBotToolPolicy(null);
      const selectedGroups = [...draftGroupIds()];
      const basePayload = {
        code,
        name,
        description: draftDesc().trim(),
        groupIds: selectedGroups,
        groupId: selectedGroups[0] ?? ROLE_GROUP_UNGROUPED_ID,
        isolationMode: draftIso(),
        primaryModel: {
          cli: draftPrimaryCli(),
          modelId: primaryModelId,
          thinking: draftPrimaryThinking(),
          context: resolvedPrimaryContext,
        },
        fallbackModel,
        rolePrompt: draftPrompt().trim(),
        skills,
        toolPolicy: {
          allowScopes: [...existingPolicy.allowScopes],
          denyScopes: [...existingPolicy.denyScopes],
          allowMcpTools: [...existingPolicy.allowMcpTools],
          denyMcpTools: [...existingPolicy.denyMcpTools],
          allowWriteFiles: draftAllowWriteFiles(),
          allowMerge: existingPolicy.allowMerge,
          allowGlobalMemoryWrite: false as const,
          scopedMemory: draftScopedMemory(),
        },
      };
      const res = editId
        ? await store.updateRoleProfile(editId, {
            ...basePayload,
            allowedPaths: parsedAllowedPaths.length > 0 ? parsedAllowedPaths : null,
          })
        : await store.createRoleProfile({
            ...basePayload,
            ...(parsedAllowedPaths.length > 0 ? { allowedPaths: parsedAllowedPaths } : {}),
          });
      if (!res.ok) {
        editorError.set(res.error || t(store.locale(), "orchestration.errSaveRoleFailed"));
        return;
      }
      closeEditor();
    } finally {
      savingRole.set(false);
    }
  };

  const handleResetBuiltinRole = async (roleId: string) => {
    const def = getBuiltinRoleProfileDefault(roleId);
    if (!def) return;
    const res = await store.updateRoleProfile(roleId, {
      code: def.code,
      name: def.name,
      description: def.description,
      groupIds: [...def.groupIds],
      groupId: def.groupId,
      isolationMode: def.isolationMode,
      primaryModel: { ...def.primaryModel },
      fallbackModel: def.fallbackModel ? { ...def.fallbackModel } : null,
      rolePrompt: def.rolePrompt,
      skills: [...def.skills],
      allowedPaths: def.allowedPaths && def.allowedPaths.length > 0 ? [...def.allowedPaths] : null,
      toolPolicy: normalizeBotToolPolicy(def.toolPolicy),
    });
    if (res.ok && editingRoleId() === roleId) {
      closeEditor();
    }
  };

  // ---- Projects Tab Helpers ----
  const activeProjects = computed<Project[]>(() =>
    store.projects().filter((p) => !p.archived),
  );

  const isRoleSelectedForProject = (proj: Project, role: RoleProfileDTO): boolean => {
    const list = proj.enabledRoles;
    if (!Array.isArray(list) || list.length === 0) return false;
    return list.some(
      (x) =>
        x.trim().toLowerCase() === role.id.toLowerCase() ||
        x.trim().toLowerCase() === role.code.toLowerCase(),
    );
  };

  const toggleProjectRole = (proj: Project, role: RoleProfileDTO) => {
    const cur = Array.isArray(proj.enabledRoles) ? [...proj.enabledRoles] : [];
    const exists = cur.some(
      (x) =>
        x.trim().toLowerCase() === role.id.toLowerCase() ||
        x.trim().toLowerCase() === role.code.toLowerCase(),
    );
    const next = exists
      ? cur.filter(
          (x) =>
            x.trim().toLowerCase() !== role.id.toLowerCase() &&
            x.trim().toLowerCase() !== role.code.toLowerCase(),
        )
      : [...cur, role.id];
    void store.updateBotProfile(proj.id, {
      enabledRoles: next.length > 0 ? next : null,
    });
  };

  const toggleProjectHeaderAllOrUnlimited = (proj: Project) => {
    const next = computeProjectHeaderToggle(proj, visibleRoleProfiles());
    void store.updateBotProfile(proj.id, { enabledRoles: next });
  };

  const editingRoleProfile = computed<RoleProfileDTO | undefined>(() => {
    const id = editingRoleId();
    return id ? store.roleProfiles().find((r) => r.id === id) : undefined;
  });

  const renderRoleEditorForm = (opts: {
    testID: string;
    roleAcc?: () => RoleProfileDTO | undefined;
  }) => {
    const showResetInEditor = () => {
      const r = opts.roleAcc?.();
      return Boolean(r && isBuiltinRoleProfileModified(r));
    };
    return (
      <View
        testID={opts.testID}
        style={{
          paddingTop: 12,
          paddingRight: ORCHESTRATION_CONTENT_PAD_X,
          paddingBottom: 16,
          paddingLeft: ORCHESTRATION_CONTENT_PAD_X,
          gap: 10,
        }}
      >

        {/* Code + Name */}
        <View style={{ flexDirection: "row", gap: 6 }}>
          <View style={{ flex: 1, gap: 3 }}>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
              {t(store.locale(), "orchestration.fieldCode")}
            </Text>
            <View
              style={{
                backgroundColor: props.palette().bgInput,
                borderWidth: 1,
                borderColor: props.palette().lineDefault,
                borderRadius: props.palette().radius.sm,
                paddingHorizontal: 8,
                paddingVertical: 4,
              }}
            >
              <Input
                testID="role-editor-code-input"
                value={draftCode()}
                placeholder="QA-WORKER"
                onChange={(e) => draftCode.set(e.value)}
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(11),
                  color: props.palette().textPrimary,
                  placeholderColor: props.palette().textFaint,
                  minHeight: 18,
                  borderWidth: 0,
                }}
              />
            </View>
          </View>
          <View style={{ flex: 1, gap: 3 }}>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
              {t(store.locale(), "orchestration.fieldName")}
            </Text>
            <View
              style={{
                backgroundColor: props.palette().bgInput,
                borderWidth: 1,
                borderColor: props.palette().lineDefault,
                borderRadius: props.palette().radius.sm,
                paddingHorizontal: 8,
                paddingVertical: 4,
              }}
            >
              <Input
                testID="role-editor-name-input"
                value={draftName()}
                placeholder={t(store.locale(), "orchestration.fieldNamePlaceholder")}
                onChange={(e) => draftName.set(e.value)}
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  color: props.palette().textPrimary,
                  placeholderColor: props.palette().textFaint,
                  minHeight: 18,
                  borderWidth: 0,
                }}
              />
            </View>
          </View>
        </View>

        {/* Description */}
        <View style={{ gap: 3 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
            {t(store.locale(), "orchestration.fieldDesc")}
          </Text>
          <View
            style={{
              backgroundColor: props.palette().bgInput,
              borderWidth: 1,
              borderColor: props.palette().lineDefault,
              borderRadius: props.palette().radius.sm,
              paddingHorizontal: 8,
              paddingVertical: 4,
            }}
          >
            <Input
              testID="role-editor-desc-input"
              value={draftDesc()}
              placeholder={t(store.locale(), "orchestration.fieldDescPlaceholder")}
              onChange={(e) => draftDesc.set(e.value)}
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(11),
                color: props.palette().textPrimary,
                placeholderColor: props.palette().textFaint,
                minHeight: 18,
                borderWidth: 0,
              }}
            />
          </View>
        </View>

        {/* Role Groups Multi-Selector (many-to-many; empty = Ungrouped) */}
        <View style={{ gap: 4 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
            {t(store.locale(), "orchestration.fieldGroup")}
          </Text>
          <View
            testID="role-editor-group-picker"
            style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}
          >
            <Each of={manageableGroups()} key={(g: RoleGroupDTO) => g.id}>
              {(grpAcc: () => RoleGroupDTO) => {
                const selected = () => draftGroupIds().includes(grpAcc().id);
                return (
                  <View
                    role="checkbox"
                    testID={`role-editor-group-opt-${grpAcc().id}`}
                    accessibilityState={{ checked: selected() }}
                    onPress={() => toggleDraftGroup(grpAcc().id)}
                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                    style={{
                      ...HOVER_TRANSITION,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                      paddingHorizontal: 8,
                      paddingVertical: 3,
                      borderRadius: props.palette().radius.sm,
                      borderWidth: 1,
                      borderColor: selected() ? props.palette().accent : props.palette().lineSubtle,
                      backgroundColor: selected() ? props.palette().accentTint : "transparent",
                      cursor: "pointer",
                    }}
                  >
                    <SolarIcon
                      name={selected() ? "check-square" : "square-outline"}
                      size={12}
                      color={selected() ? props.palette().accentText : props.palette().textMuted}
                    />
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(11),
                        fontWeight: selected() ? "600" : "400",
                        color: selected() ? props.palette().accentText : props.palette().textSecondary,
                      }}
                    >
                      {grpAcc().name}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
          <If when={draftGroupIds().length === 0}>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().textFaint }}>
              {t(store.locale(), "orchestration.fieldGroupUngroupedHint")}
            </Text>
          </If>
        </View>

        {/* Isolation Mode */}
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
            {t(store.locale(), "orchestration.fieldIsolationMode")}
          </Text>
          <SegmentedControl<IsolationMode>
            testID="role-editor-iso"
            palette={props.palette}
            value={draftIso}
            onChange={(v) => draftIso.set(v)}
            options={() => [
              { id: "worktree", label: "worktree", testID: "role-editor-iso-worktree" },
              { id: "direct", label: "direct", testID: "role-editor-iso-direct" },
            ]}
          />
        </View>

        {/* Execution Permission (Hard Sandbox Gate) */}
        <View style={{ gap: 3 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
              {t(store.locale(), "orchestration.fieldExecPermission")}
            </Text>
            <SegmentedControl<"rw" | "ro">
              testID="role-editor-permission"
              palette={props.palette}
              value={() => (draftAllowWriteFiles() ? "rw" : "ro")}
              onChange={(v) => draftAllowWriteFiles.set(v === "rw")}
              options={() => [
                { id: "rw", label: t(store.locale(), "orchestration.permWritable"), testID: "role-editor-perm-rw" },
                { id: "ro", label: t(store.locale(), "orchestration.permReadOnly"), testID: "role-editor-perm-ro" },
              ]}
            />
          </View>
          <Text
            testID="role-editor-permission-hint"
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(10.5),
              color: draftAllowWriteFiles() ? props.palette().textMuted : props.palette().accentText,
            }}
          >
            {draftAllowWriteFiles()
              ? t(store.locale(), "orchestration.permWritableHint")
              : t(store.locale(), "orchestration.permReadOnlyHint")}
          </Text>
        </View>

        {/* Private Experience Notes (Scoped Memory) */}
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
              {t(store.locale(), "orchestration.fieldScopedMemory")}
            </Text>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().textFaint }}>
              {t(store.locale(), "orchestration.fieldScopedMemoryDesc")}
            </Text>
          </View>
          <SegmentedControl<"on" | "off">
            testID="role-editor-scoped-memory"
            palette={props.palette}
            value={() => (draftScopedMemory() ? "on" : "off")}
            onChange={(v) => draftScopedMemory.set(v === "on")}
            options={() => [
              { id: "on", label: t(store.locale(), "settings.providersToggleOn"), testID: "role-editor-scoped-memory-on" },
              { id: "off", label: t(store.locale(), "settings.providersToggleOff"), testID: "role-editor-scoped-memory-off" },
            ]}
          />
        </View>

        {/* Allowed Directory Paths (allowedPaths) */}
        <View testID="role-editor-allowed-paths-section" style={{ gap: 3 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
            {t(store.locale(), "orchestration.fieldAllowedPaths")}
          </Text>
          <View
            style={{
              backgroundColor: props.palette().bgInput,
              borderWidth: 1,
              borderColor: props.palette().lineDefault,
              borderRadius: props.palette().radius.sm,
              paddingHorizontal: 8,
              paddingVertical: 5,
            }}
          >
            <Input
              testID="role-editor-allowed-paths-input"
              multiline
              value={draftAllowedPathsText()}
              placeholder={t(store.locale(), "orchestration.fieldAllowedPathsPlaceholder")}
              onChange={(e) => draftAllowedPathsText.set(e.value)}
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(10.5),
                lineHeight: lh(15),
                color: props.palette().textPrimary,
                placeholderColor: props.palette().textFaint,
                minHeight: 36,
                maxHeight: 84,
                borderWidth: 0,
              }}
            />
          </View>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().textFaint }}>
            {t(store.locale(), "orchestration.fieldAllowedPathsDesc")}
          </Text>
        </View>

        {/* Primary Model — inline compact ModelPicker trigger */}
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(11),
              fontWeight: "600",
              color: props.palette().textSecondary,
              flexShrink: 0,
            }}
          >
            {t(store.locale(), "orchestration.fieldPrimaryModel")}
          </Text>
          <CompactModelPickerTrigger
            store={store}
            palette={props.palette}
            testID="role-editor-primary-picker-btn"
            idPrefix="role-editor-primary"
            panelTestID="role-editor-primary-picker-panel"
            showContext
            selection={() => {
              const prov = store.providerById(draftPrimaryCli());
              return {
                cli: draftPrimaryCli(),
                modelId: draftPrimaryModel(),
                thinking: draftPrimaryThinking(),
                context: draftPrimaryContext(),
                fast: prov.defaultFast,
              };
            }}
            onSelect={(next) => {
              draftPrimaryCli.set(next.cli);
              draftPrimaryModel.set(next.modelId);
              draftPrimaryThinking.set(next.thinking);
              draftPrimaryContext.set(next.context);
            }}
          />
        </View>

        {/* Fallback Model — checkbox + inline compact ModelPicker trigger */}
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <View
            role="button"
            testID="role-editor-fallback-toggle"
            onPress={() => draftHasFallback.update((v) => !v)}
            style={{ flexDirection: "row", alignItems: "center", gap: 6, cursor: "pointer", flexShrink: 0 }}
          >
            <SolarIcon
              name={draftHasFallback() ? "check-square" : "square-outline"}
              size={14}
              color={draftHasFallback() ? props.palette().accentBar : props.palette().textMuted}
            />
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "600", color: props.palette().textSecondary }}>
              {t(store.locale(), "orchestration.fieldConfigureFallback")}
            </Text>
          </View>
          <If when={draftHasFallback()}>
            <CompactModelPickerTrigger
              store={store}
              palette={props.palette}
              testID="role-editor-fallback-picker-btn"
              idPrefix="role-editor-fallback"
              panelTestID="role-editor-fallback-picker-panel"
              showContext
              selection={() => {
                const prov = store.providerById(draftFallbackCli());
                return {
                  cli: draftFallbackCli(),
                  modelId: draftFallbackModel(),
                  thinking: draftFallbackThinking(),
                  context: draftFallbackContext(),
                  fast: prov.defaultFast,
                };
              }}
              onSelect={(next) => {
                draftFallbackCli.set(next.cli);
                draftFallbackModel.set(next.modelId);
                draftFallbackThinking.set(next.thinking);
                draftFallbackContext.set(next.context);
              }}
            />
          </If>
        </View>

        {/* Role Prompt */}
        <View style={{ gap: 3 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
            {t(store.locale(), "orchestration.fieldRolePrompt")}
          </Text>
          <View
            style={{
              backgroundColor: props.palette().bgInput,
              borderWidth: 1,
              borderColor: props.palette().lineDefault,
              borderRadius: props.palette().radius.sm,
              paddingHorizontal: 8,
              paddingVertical: 6,
            }}
          >
            <Input
              testID="role-editor-prompt-input"
              multiline
              value={draftPrompt()}
              placeholder={t(store.locale(), "orchestration.fieldRolePromptPlaceholder")}
              onChange={(e) => draftPrompt.set(e.value)}
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(11),
                lineHeight: lh(16),
                color: props.palette().textPrimary,
                placeholderColor: props.palette().textFaint,
                minHeight: 54,
                maxHeight: 120,
                borderWidth: 0,
              }}
            />
          </View>
        </View>

        {/* Pinned Skills — selected capsules with one-click remove + grouped searchable picker */}
        <View style={{ gap: 5 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
            {t(store.locale(), "orchestration.fieldPinnedSkills")}
          </Text>
          <View
            testID="role-editor-skills-selected"
            style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 5 }}
          >
            <Each of={draftSkills()} key={(slug) => slug.toLowerCase()}>
              {(slugAcc) => (
                <View
                  testID={`role-editor-skill-chip-${slugAcc()}`}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    paddingLeft: 8,
                    paddingRight: 4,
                    paddingVertical: 3,
                    borderRadius: props.palette().radius.pill,
                    borderWidth: 1,
                    borderColor: props.palette().lineSubtle,
                    backgroundColor: props.palette().accentTint,
                  }}
                >
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(10.5),
                      lineHeight: lh(14),
                      fontWeight: "600",
                      color: props.palette().accentText,
                      numberOfLines: 1,
                    }}
                  >
                    {slugAcc()}
                  </Text>
                  <View
                    role="button"
                    testID={`role-editor-skill-remove-${slugAcc()}`}
                    accessibilityLabel={`Remove ${slugAcc()}`}
                    onPress={() => removeDraftSkill(slugAcc())}
                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                    style={{
                      width: 15,
                      height: 15,
                      borderRadius: props.palette().radius.pill,
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: "pointer",
                    }}
                  >
                    <SolarIcon name="close" size={9} color={props.palette().accentText} />
                  </View>
                </View>
              )}
            </Each>

            <View
              ref={(el) => {
                skillsPickerTriggerEl = el;
              }}
              role="button"
              testID="role-editor-skills-picker-btn"
              accessibilityState={{ expanded: skillsPickerOpen() }}
              onPress={openSkillsPicker}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                ...HOVER_TRANSITION,
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 8,
                paddingVertical: 3,
                borderRadius: props.palette().radius.pill,
                borderWidth: 1,
                borderColor: skillsPickerOpen() ? props.palette().lineStrong : props.palette().lineDefault,
                backgroundColor: skillsPickerOpen() ? props.palette().bgActive : props.palette().bgSurface,
                cursor: "pointer",
              }}
            >
              <SolarIcon name="plus" size={11} color={props.palette().textSecondary} />
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  lineHeight: lh(15),
                  fontWeight: "500",
                  color: props.palette().textPrimary,
                }}
              >
                {t(store.locale(), "orchestration.selectSkillsBtn")}
              </Text>
            </View>
          </View>

          <If when={skillsPickerOpen()}>
            <Overlay
              anchor={skillsPickerTriggerEl}
              placement="top"
              align="start"
              offset={6}
              onPressOutside={closeSkillsPicker}
              onCancel={closeSkillsPicker}
            >
              {() => {
                const innerR = () => Math.max(0, props.palette().radius.md - 1);
                const trimmedQuery = () => skillsSearchQuery().trim();
                const hasExactCatalogMatch = () => {
                  const qLower = trimmedQuery().toLowerCase();
                  if (!qLower) return true;
                  return groupedPickerSkills().some((g) =>
                    g.items.some((it) => it.slug.toLowerCase() === qLower),
                  );
                };
                const showCustomAddRow = () =>
                  trimmedQuery().length > 0 &&
                  !hasExactCatalogMatch() &&
                  !isSkillSelected(trimmedQuery());

                return (
                  <View
                    testID="role-editor-skills-picker-panel"
                    style={{
                      width: 320,
                      maxWidth: 360,
                      ...floatingSurfaceStyle(props.palette(), "popover"),
                      borderRadius: props.palette().radius.md,
                      paddingVertical: 0,
                      flexDirection: "column",
                    }}
                  >
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 6,
                        paddingHorizontal: 10,
                        paddingVertical: 7,
                        borderBottomWidth: 1,
                        borderBottomColor: props.palette().lineSubtle,
                        backgroundColor: props.palette().bgHeader,
                        borderTopLeftRadius: innerR(),
                        borderTopRightRadius: innerR(),
                      }}
                    >
                      <SolarIcon name="skills" size={12} color={props.palette().textMuted} />
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Input
                          testID="role-editor-skills-search-input"
                          value={skillsSearchQuery()}
                          placeholder={t(store.locale(), "orchestration.skillsSearchPlaceholder")}
                          onChange={(e) => skillsSearchQuery.set(e.value)}
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(11),
                            color: props.palette().textPrimary,
                            placeholderColor: props.palette().textFaint,
                            minHeight: 16,
                            borderWidth: 0,
                            backgroundColor: "transparent",
                          }}
                        />
                      </View>
                      <If when={skillsSearchQuery().length > 0}>
                        <View
                          role="button"
                          testID="role-editor-skills-search-clear"
                          onPress={() => skillsSearchQuery.set("")}
                          hoverStyle={{ backgroundColor: props.palette().bgHover }}
                          style={{ padding: 2, borderRadius: props.palette().radius.sm, cursor: "pointer" }}
                        >
                          <SolarIcon name="close" size={11} color={props.palette().textMuted} />
                        </View>
                      </If>
                    </View>

                    <Scroll
                      {...glideScroll()}
                      testID="role-editor-skills-picker-scroll"
                      style={{ maxHeight: 240 }}
                      contentStyle={{ paddingVertical: 0 }}
                    >
                      <If
                        when={groupedPickerSkills().length > 0}
                        else={
                          <View style={{ paddingHorizontal: 12, paddingVertical: 14 }}>
                            <Text
                              testID="role-editor-skills-empty"
                              style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}
                            >
                              {trimmedQuery().length > 0
                                ? t(store.locale(), "orchestration.skillsEmptyMatch")
                                : t(store.locale(), "orchestration.skillsEmpty")}
                            </Text>
                          </View>
                        }
                      >
                        <Each of={groupedPickerSkills()} key={(g) => g.id}>
                          {(grpAcc, grpIdxAcc) => {
                            const isLastGroup = () => grpIdxAcc() === groupedPickerSkills().length - 1;
                            return (
                              <View testID={`role-editor-skill-group-${grpAcc().id}`}>
                                <View
                                  style={{
                                    flexDirection: "row",
                                    alignItems: "center",
                                    justifyContent: "space-between",
                                    paddingHorizontal: 10,
                                    paddingTop: grpIdxAcc() === 0 ? 6 : 8,
                                    paddingBottom: 4,
                                    borderTopWidth: grpIdxAcc() === 0 ? 0 : 1,
                                    borderTopColor: props.palette().lineSubtle,
                                  }}
                                >
                                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), fontWeight: "600", color: props.palette().textFaint }}>
                                    {grpAcc().label}
                                  </Text>
                                  <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: props.palette().textFaint }}>
                                    {grpAcc().items.length}
                                  </Text>
                                </View>

                                <Each of={grpAcc().items} key={(it) => it.id}>
                                  {(itemAcc, itemIdxAcc) => {
                                    const selected = () => isSkillSelected(itemAcc().slug);
                                    const isBottomEdge = () =>
                                      !showCustomAddRow() &&
                                      isLastGroup() &&
                                      itemIdxAcc() === grpAcc().items.length - 1;
                                    return (
                                      <View
                                        role="checkbox"
                                        testID={`role-editor-skill-opt-${itemAcc().slug}`}
                                        accessibilityState={{ checked: selected() }}
                                        onPress={() => toggleDraftSkill(itemAcc().slug)}
                                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                        style={{
                                          ...HOVER_TRANSITION,
                                          flexDirection: "row",
                                          alignItems: "center",
                                          gap: 8,
                                          paddingHorizontal: 10,
                                          paddingVertical: 6,
                                          backgroundColor: selected() ? props.palette().accentTint : "transparent",
                                          borderBottomLeftRadius: isBottomEdge() ? innerR() : 0,
                                          borderBottomRightRadius: isBottomEdge() ? innerR() : 0,
                                          cursor: "pointer",
                                        }}
                                      >
                                        <SolarIcon
                                          name={selected() ? "check-square" : "square-outline"}
                                          size={13}
                                          color={selected() ? props.palette().accentText : props.palette().textMuted}
                                        />
                                        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                                          <Text
                                            style={{
                                              fontFamily: FONT_MONO,
                                              fontSize: fs(11),
                                              lineHeight: lh(15),
                                              fontWeight: selected() ? "700" : "500",
                                              color: selected() ? props.palette().textPrimary : props.palette().textSecondary,
                                              numberOfLines: 1,
                                            }}
                                          >
                                            {itemAcc().slug}
                                          </Text>
                                          <If when={itemAcc().description.length > 0}>
                                            <Text
                                              style={{
                                                fontFamily: FONT_SANS,
                                                fontSize: fs(10),
                                                lineHeight: lh(14),
                                                color: props.palette().textMuted,
                                                numberOfLines: 1,
                                              }}
                                            >
                                              {itemAcc().description}
                                            </Text>
                                          </If>
                                        </View>
                                      </View>
                                    );
                                  }}
                                </Each>
                              </View>
                            );
                          }}
                        </Each>
                      </If>
                    </Scroll>

                    <If when={showCustomAddRow()}>
                      <View
                        role="button"
                        testID="role-editor-skills-add-custom"
                        onPress={() => {
                          toggleDraftSkill(trimmedQuery());
                          skillsSearchQuery.set("");
                        }}
                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                        style={{
                          ...HOVER_TRANSITION,
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 6,
                          paddingHorizontal: 10,
                          paddingVertical: 7,
                          borderTopWidth: 1,
                          borderTopColor: props.palette().lineSubtle,
                          borderBottomLeftRadius: innerR(),
                          borderBottomRightRadius: innerR(),
                          cursor: "pointer",
                        }}
                      >
                        <SolarIcon name="plus" size={12} color={props.palette().accentText} />
                        <Text
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(11),
                            fontWeight: "600",
                            color: props.palette().accentText,
                            numberOfLines: 1,
                          }}
                        >
                          {t(store.locale(), "orchestration.skillsAddCustom", { slug: trimmedQuery() })}
                        </Text>
                      </View>
                    </If>
                  </View>
                );
              }}
            </Overlay>
          </If>
        </View>

        <If when={editorError().length > 0}>
          <Text testID="role-editor-error" style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().red }}>
            {editorError()}
          </Text>
        </If>

        {/* Optional Reset Default (left) + Save / Cancel (right) */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: showResetInEditor() ? "space-between" : "flex-end",
            gap: 8,
          }}
        >
          <If when={showResetInEditor()}>
            <View
              role="button"
              testID={`role-profile-reset-${opts.roleAcc?.()?.code ?? ""}`}
              onPress={() => {
                const r = opts.roleAcc?.();
                if (r) void handleResetBuiltinRole(r.id);
              }}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                ...HOVER_TRANSITION,
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 8,
                paddingVertical: 5,
                borderRadius: props.palette().radius.sm,
                borderWidth: 1,
                borderColor: props.palette().lineDefault,
                cursor: "pointer",
              }}
            >
              <SolarIcon name="refresh" size={11} color={props.palette().textSecondary} />
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textSecondary }}>
                {t(store.locale(), "orchestration.resetDefault")}
              </Text>
            </View>
          </If>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <View
              role="button"
              testID="role-editor-cancel-btn"
              onPress={closeEditor}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 5,
                borderRadius: props.palette().radius.sm,
                borderWidth: 1,
                borderColor: props.palette().lineDefault,
                cursor: "pointer",
              }}
            >
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textSecondary }}>
                {t(store.locale(), "orchestration.cancel")}
              </Text>
            </View>
            <View
              role="button"
              testID="role-editor-save-btn"
              accessibilityState={{ disabled: savingRole() }}
              onPress={() => {
                if (!savingRole()) void handleSaveRole();
              }}
              hoverStyle={savingRole() ? undefined : { opacity: 0.9 }}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 12,
                paddingVertical: 5,
                borderRadius: props.palette().radius.sm,
                backgroundColor: props.palette().structuralActionBg,
                opacity: savingRole() ? 0.65 : 1,
                cursor: savingRole() ? "default" : "pointer",
              }}
            >
              <If
                when={savingRole()}
                else={<SolarIcon name="check" size={12} color={props.palette().structuralActionFg} />}
              >
                <AnnaSpinner size={12} testID="role-editor-saving-spinner" />
              </If>
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "600", color: props.palette().structuralActionFg }}>
                {savingRole()
                  ? t(store.locale(), "orchestration.savingRole")
                  : t(store.locale(), "orchestration.saveRole")}
              </Text>
            </View>
          </View>
        </View>
      </View>
    );
  };

  // ---- Draggable, Right-Clickable Role Group Tab Item (supports in-place inline rename & delete confirmation) ----
  const renderDraggableGroupTab = (grpAcc: () => RoleGroupDTO) => {
    const isActive = () => effectiveRoleGroupTab() === grpAcc().id;
    const isDragged = () => draggingGroupId() === grpAcc().id;
    const isRenaming = () => renamingGroupId() === grpAcc().id;
    const isConfirmingDelete = () => confirmDeleteGroupId() === grpAcc().id;
    const shiftX = () => {
      if (isDragged()) return draggingGroupDx();
      return groupDragPlan().offsets[grpAcc().id] ?? 0;
    };

    const panHandlers = PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_e, g) => !isRenaming() && !isConfirmingDelete() && Math.abs(g.dx) > 5,
      onPanResponderGrant: () => {
        draggingGroupId.set(grpAcc().id);
        draggingGroupDx.set(0);
      },
      onPanResponderMove: (_e, g) => {
        draggingGroupDx.set(g.dx);
      },
      onPanResponderRelease: () => {
        const plan = groupDragPlan();
        const curOrder = manageableGroups().map((g) => g.id);
        const changed =
          plan.nextOrder.length === curOrder.length &&
          plan.nextOrder.some((id, i) => id !== curOrder[i]);
        draggingGroupId.set(null);
        draggingGroupDx.set(0);
        if (changed) {
          void store.reorderRoleGroups(plan.nextOrder);
        }
      },
      onPanResponderTerminate: () => {
        draggingGroupId.set(null);
        draggingGroupDx.set(0);
      },
    }).panHandlers;

    return (
      <If
        when={isConfirmingDelete()}
        else={
      <If
        when={isRenaming()}
        else={
          <View
            {...panHandlers}
            role="tab"
            testID={`role-group-tab-${grpAcc().id}`}
            accessibilityState={{ selected: isActive() }}
            onLayout={(e) => {
              const x = e?.bounds?.origin?.x ?? 0;
              const width = e?.bounds?.size?.width ?? 0;
              if (width > 0) {
                groupTabRects.set(grpAcc().id, { x, width });
              }
            }}
            onPress={() => {
              if (draggingGroupId() !== null) return;
              ungroupedOnly.set(false);
              activeRoleGroupTab.set(grpAcc().id);
            }}
            onContextMenu={(e: ContextMenuEvent) => openGroupTabContextMenu(grpAcc(), e)}
            hoverStyle={isActive() ? undefined : { backgroundColor: props.palette().bgHover }}
            style={{
              ...(!isDragged() && draggingGroupId() !== null ? DRAG_TAB_SHIFT_TRANSITION : HOVER_TRANSITION),
              flexDirection: "row",
              flexShrink: 0,
              alignItems: "center",
              justifyContent: "center",
              paddingHorizontal: 10,
              paddingVertical: 4,
              borderRadius: props.palette().radius.pill,
              backgroundColor:
                isActive() || isDragged() ? props.palette().bgFloatingPane : "transparent",
              borderWidth: 1,
              borderColor:
                isActive() || isDragged() ? props.palette().lineDefault : "transparent",
              boxShadow: isActive() || isDragged() ? props.palette().shadowCard : undefined,
              zIndex: isDragged() ? 20 : 1,
              opacity: isDragged() ? 0.92 : 1,
              transform: [{ translateX: shiftX() }],
              cursor: isDragged() ? "grabbing" : "pointer",
            }}
          >
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(11),
                fontWeight: isActive() ? "700" : "500",
                color: isActive() ? props.palette().textPrimary : props.palette().textSecondary,
                numberOfLines: 1,
                flexShrink: 0,
              }}
            >
              {grpAcc().name}
            </Text>
          </View>
        }
      >
        <View
          testID={`role-group-tab-${grpAcc().id}`}
          style={{
            flexDirection: "row",
            flexShrink: 0,
            alignItems: "center",
            paddingHorizontal: 8,
            paddingVertical: 2,
            borderRadius: props.palette().radius.pill,
            backgroundColor: props.palette().bgInput,
            borderWidth: 1,
            borderColor: props.palette().accent,
          }}
        >
          <Input
            testID="role-group-rename-input"
            autoFocus
            value={renameGroupDraft()}
            onChange={(e) => {
              renameGroupDraft.set(e.value);
              groupError.set("");
            }}
            onSubmit={() => {
              void handleSaveRenameGroup(grpAcc().id);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                cancelRenameGroup();
              }
            }}
            style={{
              width: Math.max(60, Math.min(144, renameGroupDraft().length * 10 + 24)),
              fontFamily: FONT_SANS,
              fontSize: fs(11),
              color: props.palette().textPrimary,
              minHeight: 16,
              padding: 0,
              borderWidth: 0,
              backgroundColor: "transparent",
            }}
          />
        </View>
      </If>
        }
      >
        <View
          testID={`role-group-delete-confirm-chip-${grpAcc().id}`}
          style={{
            flexDirection: "row",
            flexShrink: 0,
            alignItems: "center",
            gap: 4,
            paddingHorizontal: 7,
            paddingVertical: 2,
            borderRadius: props.palette().radius.pill,
            backgroundColor: props.palette().redTint,
            borderWidth: 1,
            borderColor: props.palette().red,
          }}
        >
          <View
            role="button"
            testID="role-group-delete-confirm"
            onPress={() => {
              const id = grpAcc().id;
              confirmDeleteGroupId.set(null);
              void handleDeleteGroup(id);
            }}
            hoverStyle={{ opacity: 0.9 }}
            style={{
              paddingHorizontal: 5,
              paddingVertical: 1,
              borderRadius: props.palette().radius.sm,
              backgroundColor: props.palette().red,
              cursor: "pointer",
            }}
          >
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), fontWeight: "700", color: "#FFFFFF" }}>
              {t(store.locale(), "orchestration.groupDeleteConfirmBtn", { name: grpAcc().name })}
            </Text>
          </View>
          <View
            role="button"
            testID="role-group-delete-cancel"
            onPress={() => confirmDeleteGroupId.set(null)}
            hoverStyle={{ backgroundColor: props.palette().bgHover }}
            style={{
              paddingHorizontal: 4,
              paddingVertical: 1,
              borderRadius: props.palette().radius.sm,
              cursor: "pointer",
            }}
          >
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().textSecondary }}>
              {t(store.locale(), "orchestration.cancel")}
            </Text>
          </View>
        </View>
      </If>
    );
  };

  const renderGlobalOrchestrationSections = () => (
    <>
      <View
        testID="settings-orchestration-prefs-card"
        style={{
          ...cardStyle(),
          paddingTop: 14,
        }}
      >
            <View
              testID="orchestration-global-header"
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                paddingBottom: 8,
                borderBottomWidth: 1,
                borderBottomColor: props.palette().lineSubtle,
              }}
            >
              <SolarIcon name="bolt" size={14} color={props.palette().textPrimary} />
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(TYPE_SCALE.ui),
                  fontWeight: "700",
                  color: props.palette().textPrimary,
                }}
              >
                {t(store.locale(), "orchestration.globalPrefs")}
              </Text>
            </View>

            {/* Runtime 429 Cooldown Status Banner + 1-Click Recovery (shown only when models are cooling down) */}
            <If when={store.modelCooldowns().length > 0}>
              <View
                testID="orchestration-cooldown-banner"
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                  borderRadius: props.palette().radius.sm,
                  borderWidth: 1,
                  borderColor: props.palette().amberText,
                  backgroundColor: props.palette().amberTint,
                }}
              >
                <View style={{ flex: 1, minWidth: 180, gap: 4 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <SolarIcon name="clock" size={13} color={props.palette().amberText} />
                    <Text
                      testID="orchestration-cooldown-title"
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(11.5),
                        fontWeight: "600",
                        color: props.palette().amberText,
                      }}
                    >
                      {t(store.locale(), "orchestration.cooldownBannerTitle", {
                        count: store.modelCooldowns().length,
                      })}
                    </Text>
                  </View>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
                    <Each of={store.modelCooldowns()} key={(entry: ModelCooldownEntryDTO) => entry.key}>
                      {(entry) => {
                        const remainingLabel = () => {
                          const remMs = Math.max(0, entry().expiresAt - Date.now());
                          const mins = Math.ceil(remMs / 60_000);
                          return mins >= 1 ? `${mins}m` : `${Math.max(1, Math.ceil(remMs / 1000))}s`;
                        };
                        return (
                          <View
                            testID={`orchestration-cooldown-item-${entry().key}`}
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 4,
                              paddingHorizontal: 6,
                              paddingVertical: 2,
                              borderRadius: props.palette().radius.sm,
                              borderWidth: 1,
                              borderColor: props.palette().lineSubtle,
                              backgroundColor: props.palette().bgSurface,
                            }}
                          >
                            <Text
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(10.5),
                                color: props.palette().textPrimary,
                              }}
                            >
                              {`${entry().cli}:${entry().modelId || "default"} · ${remainingLabel()}`}
                            </Text>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                </View>
                <AnnaButton
                  testID="orchestration-cooldown-clear-btn"
                  variant="secondary"
                  size="sm"
                  icon={() => "refresh"}
                  label={() => t(store.locale(), "orchestration.cooldownClearAllBtn")}
                  onPress={() => void store.clearModelCooldowns()}
                  palette={props.palette}
                />
              </View>
            </If>

            {/* Release Mode A / B */}
            <View style={{ gap: 4 }}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: 8,
                }}
              >
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(TYPE_SCALE.label), color: props.palette().textSecondary }}>
                  {t(store.locale(), "orchestration.releaseMode")}
                </Text>
                <SegmentedControl<ReleaseMode>
                  testID="orchestration-release-mode"
                  palette={props.palette}
                  value={() => orchestration().releaseMode}
                  onChange={(mode) => void store.updateOrchestrationSettings({ releaseMode: mode })}
                  options={() => [
                    {
                      id: "batch_on_release",
                      label: t(store.locale(), "orchestration.releaseModeBatch"),
                      testID: "orchestration-release-batch",
                    },
                    {
                      id: "auto_on_merge",
                      label: t(store.locale(), "orchestration.releaseModeAuto"),
                      testID: "orchestration-release-auto",
                    },
                  ]}
                />
              </View>
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(TYPE_SCALE.meta), color: props.palette().textMuted }}>
                {orchestration().releaseMode === "auto_on_merge"
                  ? t(store.locale(), "orchestration.releaseModeAutoDesc")
                  : t(store.locale(), "orchestration.releaseModeBatchDesc")}
              </Text>
            </View>

            {renderSectionDivider("orchestration-global-divider-0")}

            {/* Release Auto-Archive Window */}
            <View style={{ gap: 4 }}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: 8,
                }}
              >
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(TYPE_SCALE.label), color: props.palette().textSecondary }}>
                  {t(store.locale(), "orchestration.releaseAutoArchiveLabel")}
                </Text>
                <SegmentedControl<string>
                  testID="orchestration-release-auto-archive"
                  palette={props.palette}
                  value={() => String(store.settings().releaseAutoArchiveHours)}
                  onChange={(raw) => {
                    const parsed = Number(raw);
                    if (Number.isFinite(parsed)) {
                      store.setReleaseAutoArchiveHours(parsed);
                    }
                  }}
                  options={() =>
                    RELEASE_AUTO_ARCHIVE_PRESET_HOURS.map((hours) => ({
                      id: String(hours),
                      label:
                        hours === 0
                          ? t(store.locale(), "orchestration.releaseAutoArchiveImmediate")
                          : t(store.locale(), "orchestration.releaseAutoArchiveHours", { hours }),
                      testID: `orchestration-release-auto-archive-${hours}`,
                    }))
                  }
                />
              </View>
              <Text
                testID="orchestration-release-auto-archive-desc"
                style={{ fontFamily: FONT_SANS, fontSize: fs(TYPE_SCALE.meta), color: props.palette().textMuted }}
              >
                {store.settings().releaseAutoArchiveHours === 0
                  ? t(store.locale(), "orchestration.releaseAutoArchiveDescImmediate")
                  : t(store.locale(), "orchestration.releaseAutoArchiveDescHours", {
                      hours: store.settings().releaseAutoArchiveHours,
                    })}
              </Text>
            </View>

            {renderSectionDivider()}

            {/* Merge Policy */}
            <View style={{ gap: 4 }}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: 8,
                }}
              >
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(TYPE_SCALE.label), color: props.palette().textSecondary }}>
                  {t(store.locale(), "orchestration.mergePolicy")}
                </Text>
                <SegmentedControl<MergePolicy>
                  testID="orchestration-merge-policy"
                  palette={props.palette}
                  value={() => orchestration().mergePolicy}
                  onChange={(policy) => void store.updateOrchestrationSettings({ mergePolicy: policy })}
                  options={() => [
                    {
                      id: "on_demand",
                      label: t(store.locale(), "orchestration.mergeOnDemand"),
                      testID: "orchestration-merge-on-demand",
                    },
                    {
                      id: "auto_small_fix",
                      label: t(store.locale(), "orchestration.mergeAutoSmallFix"),
                      testID: "orchestration-merge-auto-small",
                    },
                  ]}
                />
              </View>
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(TYPE_SCALE.meta), color: props.palette().textMuted }}>
                {orchestration().mergePolicy === "auto_small_fix"
                  ? t(store.locale(), "orchestration.mergeAutoSmallFixDesc")
                  : t(store.locale(), "orchestration.mergeOnDemandDesc")}
              </Text>
            </View>

            {renderSectionDivider()}

            {/* Headless UI Test Redline Toggle (flat borderless row) */}
            <View testID="orchestration-headless-ui-row" style={{ gap: 4 }}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: 8,
                }}
              >
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(TYPE_SCALE.label), color: props.palette().textSecondary }}>
                  {t(store.locale(), "orchestration.headlessUiRedline")}
                </Text>
                <SegmentedControl<"on" | "off">
                  testID="orchestration-headless-ui-toggle"
                  mono
                  value={() => (orchestration().headlessUiTestRedline ? "on" : "off")}
                  onChange={(v) => {
                    const next = v === "on";
                    if (next !== orchestration().headlessUiTestRedline) {
                      void store.updateOrchestrationSettings({ headlessUiTestRedline: next });
                    }
                  }}
                  palette={props.palette}
                  options={() => [
                    {
                      id: "on" as const,
                      label: t(store.locale(), "settings.providersToggleOn"),
                      testID: "orchestration-headless-ui-on",
                    },
                    {
                      id: "off" as const,
                      label: t(store.locale(), "settings.providersToggleOff"),
                      testID: "orchestration-headless-ui-off",
                    },
                  ]}
                />
              </View>
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(TYPE_SCALE.meta), color: props.palette().textMuted }}>
                {t(store.locale(), "orchestration.headlessUiRedlineDesc")}
              </Text>
            </View>

            {renderSectionDivider()}

            {/* Role Soft-Fallback Timeout (C-131) */}
            <View testID="orchestration-role-fallback-timeout-row" style={{ gap: 4 }}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: 8,
                }}
              >
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(TYPE_SCALE.label), color: props.palette().textSecondary }}>
                  {t(store.locale(), "orchestration.roleFallbackTimeoutLabel")}
                </Text>
                <SegmentedControl<string>
                  testID="orchestration-role-fallback-timeout"
                  palette={props.palette}
                  value={() => String(orchestration().roleFallbackTimeoutMinutes ?? 5)}
                  onChange={(raw) => {
                    const parsed = Number(raw);
                    if (Number.isFinite(parsed)) {
                      void store.updateOrchestrationSettings({ roleFallbackTimeoutMinutes: parsed });
                    }
                  }}
                  options={() =>
                    ROLE_FALLBACK_TIMEOUT_PRESET_MINUTES.map((mins) => ({
                      id: String(mins),
                      label:
                        mins === 0
                          ? t(store.locale(), "orchestration.roleFallbackTimeoutImmediate")
                          : t(store.locale(), "orchestration.roleFallbackTimeoutMinutes", { minutes: mins }),
                      testID: `orchestration-role-fallback-timeout-${mins}`,
                    }))
                  }
                />
              </View>
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(TYPE_SCALE.meta), color: props.palette().textMuted }}>
                {(orchestration().roleFallbackTimeoutMinutes ?? 5) === 0
                  ? t(store.locale(), "orchestration.roleFallbackTimeoutDescImmediate")
                  : t(store.locale(), "orchestration.roleFallbackTimeoutDescMinutes", {
                      minutes: orchestration().roleFallbackTimeoutMinutes ?? 5,
                    })}
              </Text>
            </View>

            {renderSectionDivider()}

            {/* Global Concurrent Workers Cap (`maxGlobalConcurrentWorkers`) */}
            <View testID="orchestration-global-concurrency-row" style={{ gap: 4 }}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: 8,
                }}
              >
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(TYPE_SCALE.label), color: props.palette().textSecondary }}>
                  {t(store.locale(), "orchestration.globalConcurrencyLabel")}
                </Text>
                <SegmentedControl<string>
                  testID="orchestration-global-concurrency"
                  palette={props.palette}
                  value={() =>
                    orchestration().maxGlobalConcurrentWorkers != null
                      ? String(orchestration().maxGlobalConcurrentWorkers)
                      : "unlimited"
                  }
                  onChange={(raw) => {
                    if (raw === "unlimited") {
                      void store.updateOrchestrationSettings({ maxGlobalConcurrentWorkers: null });
                      return;
                    }
                    const parsed = Number(raw);
                    if (Number.isFinite(parsed) && parsed >= 1) {
                      void store.updateOrchestrationSettings({ maxGlobalConcurrentWorkers: Math.floor(parsed) });
                    }
                  }}
                  options={() => {
                    const cur = orchestration().maxGlobalConcurrentWorkers ?? null;
                    const basePresets = [2, 4, 6, 8];
                    const nums =
                      cur !== null && !basePresets.includes(cur)
                        ? [...basePresets, cur].sort((a, b) => a - b)
                        : basePresets;
                    return [
                      {
                        id: "unlimited",
                        label: t(store.locale(), "orchestration.globalConcurrencyUnlimited"),
                        testID: "orchestration-global-concurrency-unlimited",
                      },
                      ...nums.map((n) => ({
                        id: String(n),
                        label: String(n),
                        testID: `orchestration-global-concurrency-${n}`,
                      })),
                    ];
                  }}
                />
              </View>
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(TYPE_SCALE.meta), color: props.palette().textMuted }}>
                {orchestration().maxGlobalConcurrentWorkers != null
                  ? t(store.locale(), "orchestration.globalConcurrencyDescCapped", {
                      limit: orchestration().maxGlobalConcurrentWorkers!,
                    })
                  : t(store.locale(), "orchestration.globalConcurrencyDescUnlimited")}
              </Text>
            </View>

            {renderSectionDivider()}

            {/* Model Concurrency Limits */}
            <View style={{ gap: 6 }}>
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(TYPE_SCALE.label), fontWeight: "600", color: props.palette().textSecondary }}>
                {t(store.locale(), "orchestration.concurrencyLimits")}
              </Text>

              <If when={limitEntries().length === 0}>
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textFaint }}>
                  {t(store.locale(), "orchestration.concurrencyLimitsEmpty")}
                </Text>
              </If>

              <Each of={limitEntries()} key={([m]) => m}>
                {(entry) => (
                  <View
                    testID={`concurrency-limit-row-${entry()[0]}`}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      paddingHorizontal: 8,
                      paddingVertical: 5,
                      borderRadius: props.palette().radius.sm,
                      borderWidth: 1,
                      borderColor: props.palette().lineSubtle,
                      backgroundColor: props.palette().bgSurface,
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(11),
                        color: props.palette().textPrimary,
                        flex: 1,
                        minWidth: 0,
                        numberOfLines: 1,
                      }}
                    >
                      {entry()[0]}
                    </Text>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                      <View
                        role="button"
                        testID={`concurrency-limit-dec-${entry()[0]}`}
                        onPress={() => updateConcurrencyLimit(entry()[0], Math.max(1, entry()[1] - 1))}
                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                        style={{
                          width: 24,
                          height: 24,
                          alignItems: "center",
                          justifyContent: "center",
                          borderRadius: props.palette().radius.sm,
                          borderWidth: 1,
                          borderColor: props.palette().lineSubtle,
                          cursor: "pointer",
                        }}
                      >
                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: props.palette().textPrimary }}>-</Text>
                      </View>
                      <Text
                        testID={`concurrency-limit-val-${entry()[0]}`}
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: fs(12),
                          fontWeight: "700",
                          color: props.palette().textPrimary,
                          minWidth: 20,
                          textAlign: "center",
                        }}
                      >
                        {String(entry()[1])}
                      </Text>
                      <View
                        role="button"
                        testID={`concurrency-limit-inc-${entry()[0]}`}
                        onPress={() => updateConcurrencyLimit(entry()[0], entry()[1] + 1)}
                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                        style={{
                          width: 24,
                          height: 24,
                          alignItems: "center",
                          justifyContent: "center",
                          borderRadius: props.palette().radius.sm,
                          borderWidth: 1,
                          borderColor: props.palette().lineSubtle,
                          cursor: "pointer",
                        }}
                      >
                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: props.palette().textPrimary }}>+</Text>
                      </View>
                      <View
                        role="button"
                        testID={`concurrency-limit-del-${entry()[0]}`}
                        onPress={() => updateConcurrencyLimit(entry()[0], null)}
                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                        style={{
                          width: 24,
                          height: 24,
                          alignItems: "center",
                          justifyContent: "center",
                          borderRadius: props.palette().radius.sm,
                          cursor: "pointer",
                        }}
                      >
                        <SolarIcon name="close" size={12} color={props.palette().textMuted} />
                      </View>
                    </View>
                  </View>
                )}
              </Each>

              {/* Inline Add Limit: Enabled-Provider Model Dropdown Picker + Custom Input Fallback (lowercase/trim normalized) */}
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <View
                  ref={(el) => {
                    concurrencyPickerTriggerEl = el;
                  }}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    backgroundColor: props.palette().bgInput,
                    borderWidth: 1,
                    borderColor: concurrencyPickerOpen()
                      ? props.palette().accent
                      : props.palette().lineSubtle,
                    borderRadius: props.palette().radius.sm,
                    paddingLeft: 8,
                    paddingRight: 4,
                    paddingVertical: 3,
                  }}
                >
                  <Input
                    testID="concurrency-limit-model-input"
                    value={newLimitModel()}
                    placeholder={t(store.locale(), "orchestration.concurrencyModelPlaceholder")}
                    onChange={(e) => {
                      newLimitModel.set(e.value);
                      limitError.set("");
                    }}
                    onSubmit={handleAddLimit}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      fontFamily: FONT_MONO,
                      fontSize: fs(11),
                      color: props.palette().textPrimary,
                      placeholderColor: props.palette().textFaint,
                      minHeight: 18,
                      borderWidth: 0,
                    }}
                  />
                  <View
                    role="button"
                    testID="concurrency-limit-model-picker-btn"
                    accessibilityState={{ expanded: concurrencyPickerOpen() }}
                    accessibilityLabel={t(store.locale(), "orchestration.concurrencyPickModel")}
                    onPress={() => concurrencyPickerOpen.update((v) => !v)}
                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                    style={{
                      width: 22,
                      height: 22,
                      alignItems: "center",
                      justifyContent: "center",
                      borderRadius: props.palette().radius.sm,
                      cursor: "pointer",
                      flexShrink: 0,
                    }}
                  >
                    <SolarIcon name="chevron-down" size={11} color={props.palette().textMuted} />
                  </View>
                </View>

                <If when={concurrencyPickerOpen()}>
                  <Overlay
                    anchor={concurrencyPickerTriggerEl}
                    placement="top"
                    align="start"
                    offset={6}
                    onPressOutside={() => concurrencyPickerOpen.set(false)}
                    onCancel={() => concurrencyPickerOpen.set(false)}
                  >
                    {() => (
                      <View
                        testID="concurrency-limit-model-picker-panel"
                        style={{
                          width: 280,
                          maxWidth: 320,
                          ...floatingSurfaceStyle(props.palette(), "popover"),
                          borderRadius: props.palette().radius.md,
                          paddingVertical: 4,
                        }}
                      >
                        <Scroll {...glideScroll()} style={{ maxHeight: 220 }}>
                          <Each of={enabledConcurrencyModelOptions()} key={(m) => m.modelId}>
                            {(optAcc) => (
                              <View
                                role="button"
                                testID={`concurrency-limit-opt-${optAcc().modelId}`}
                                onPress={() => {
                                  newLimitModel.set(optAcc().modelId.trim().toLowerCase());
                                  limitError.set("");
                                  concurrencyPickerOpen.set(false);
                                }}
                                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 8,
                                  paddingHorizontal: 10,
                                  paddingVertical: 6,
                                  cursor: "pointer",
                                }}
                              >
                                <Text
                                  style={{
                                    flex: 1,
                                    minWidth: 0,
                                    fontFamily: FONT_MONO,
                                    fontSize: fs(11),
                                    color: props.palette().textPrimary,
                                    numberOfLines: 1,
                                  }}
                                >
                                  {optAcc().modelId}
                                </Text>
                                <Text
                                  style={{
                                    fontFamily: FONT_SANS,
                                    fontSize: fs(10),
                                    color: props.palette().textMuted,
                                    flexShrink: 0,
                                  }}
                                >
                                  {optAcc().providerLabel}
                                </Text>
                              </View>
                            )}
                          </Each>
                        </Scroll>
                        <View
                          style={{
                            borderTopWidth: 1,
                            borderTopColor: props.palette().lineSubtle,
                            paddingHorizontal: 10,
                            paddingTop: 5,
                            paddingBottom: 3,
                          }}
                        >
                          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: props.palette().textFaint }}>
                            {t(store.locale(), "orchestration.concurrencyCustomHint")}
                          </Text>
                        </View>
                      </View>
                    )}
                  </Overlay>
                </If>
                <View
                  style={{
                    width: 48,
                    backgroundColor: props.palette().bgInput,
                    borderWidth: 1,
                    borderColor: props.palette().lineSubtle,
                    borderRadius: props.palette().radius.sm,
                    paddingHorizontal: 6,
                    paddingVertical: 4,
                  }}
                >
                  <Input
                    testID="concurrency-limit-count-input"
                    value={newLimitCount()}
                    maxLength={2}
                    onChange={(e) => newLimitCount.set(e.value)}
                    onSubmit={handleAddLimit}
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(11),
                      color: props.palette().textPrimary,
                      textAlign: "center",
                      minHeight: 18,
                      borderWidth: 0,
                    }}
                  />
                </View>
                <View
                  role="button"
                  testID="concurrency-limit-add-btn"
                  onPress={handleAddLimit}
                  hoverStyle={{ backgroundColor: props.palette().bgHover }}
                  style={{
                    ...HOVER_TRANSITION,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    paddingHorizontal: 9,
                    paddingVertical: 5,
                    borderRadius: props.palette().radius.sm,
                    borderWidth: 1,
                    borderColor: props.palette().lineSubtle,
                    backgroundColor: chrome().chipBg,
                    cursor: "pointer",
                  }}
                >
                  <SolarIcon name="plus" size={11} color={props.palette().textSecondary} />
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
                    {t(store.locale(), "orchestration.add")}
                  </Text>
                </View>
              </View>
              <If when={limitError().length > 0}>
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().red }}>
                  {limitError()}
                </Text>
              </If>
            </View>
          </View>

          {renderInsetDivider("orchestration-global-security-divider")}

          {/* Integrated Advanced Security Boundary Section (below Global Preferences & Concurrency Limits) */}
          <View
            testID="settings-advanced-security-card"
            style={{
              paddingTop: 12,
              paddingRight: ORCHESTRATION_CONTENT_PAD_X,
              paddingBottom: 14,
              paddingLeft: ORCHESTRATION_CONTENT_PAD_X,
              gap: 0,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                paddingBottom: 10,
                borderBottomWidth: 1,
                borderBottomColor: props.palette().lineSubtle,
              }}
            >
              <SolarIcon name="shield-check" size={15} color={props.palette().accent} />
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(TYPE_SCALE.ui), fontWeight: "700", color: props.palette().textPrimary }}>
                  {t(store.locale(), "orchestration.advancedSecurity.title")}
                </Text>
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(TYPE_SCALE.meta), color: props.palette().textMuted }}>
                  {t(store.locale(), "orchestration.advancedSecurity.subtitle")}
                </Text>
              </View>
            </View>

            <View testID="settings-advanced-security-body" style={{ gap: 0 }}>
              {/* 1. allowPrivateEndpointProbe */}
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  paddingVertical: 11,
                  borderBottomWidth: 1,
                  borderBottomColor: props.palette().lineSubtle,
                }}
              >
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(TYPE_SCALE.label), fontWeight: "600", color: props.palette().textPrimary }}>
                    {t(store.locale(), "orchestration.advancedSecurity.allowPrivateProbe")}
                  </Text>
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(TYPE_SCALE.meta), color: props.palette().textMuted }}>
                    {t(store.locale(), "orchestration.advancedSecurity.allowPrivateProbeDesc")}
                  </Text>
                </View>
                <SegmentedControl<"on" | "off">
                  testID="adv-sec-private-probe-toggle"
                  mono
                  value={() => (store.settings().allowPrivateEndpointProbe ? "on" : "off")}
                  onChange={(v) => {
                    store.updateAdvancedSecuritySettings({ allowPrivateEndpointProbe: v === "on" });
                  }}
                  palette={props.palette}
                  options={() => [
                    { id: "on" as const, label: t(store.locale(), "settings.providersToggleOn"), testID: "adv-sec-private-probe-on" },
                    { id: "off" as const, label: t(store.locale(), "settings.providersToggleOff"), testID: "adv-sec-private-probe-off" },
                  ]}
                />
              </View>

              {/* 2. strictMemoryInjectionGuard (shown only when v2Memory is enabled) */}
              <If when={store.featureFlags().v2Memory === true}>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    paddingVertical: 11,
                    borderBottomWidth: 1,
                    borderBottomColor: props.palette().lineSubtle,
                  }}
                >
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text style={{ fontFamily: FONT_SANS, fontSize: fs(TYPE_SCALE.label), fontWeight: "600", color: props.palette().textPrimary }}>
                      {t(store.locale(), "orchestration.advancedSecurity.strictMemoryGuard")}
                    </Text>
                    <Text style={{ fontFamily: FONT_SANS, fontSize: fs(TYPE_SCALE.meta), color: props.palette().textMuted }}>
                      {t(store.locale(), "orchestration.advancedSecurity.strictMemoryGuardDesc")}
                    </Text>
                  </View>
                  <SegmentedControl<"on" | "off">
                    testID="adv-sec-memory-guard-toggle"
                    mono
                    value={() => (store.settings().strictMemoryInjectionGuard !== false ? "on" : "off")}
                    onChange={(v) => {
                      store.updateAdvancedSecuritySettings({ strictMemoryInjectionGuard: v === "on" });
                    }}
                    palette={props.palette}
                    options={() => [
                      { id: "on" as const, label: t(store.locale(), "settings.providersToggleOn"), testID: "adv-sec-memory-guard-on" },
                      { id: "off" as const, label: t(store.locale(), "settings.providersToggleOff"), testID: "adv-sec-memory-guard-off" },
                    ]}
                  />
                </View>
              </If>

              {/* 3. allowProxyEnvInAnnaYaml */}
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  paddingVertical: 11,
                }}
              >
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(TYPE_SCALE.label), fontWeight: "600", color: props.palette().textPrimary }}>
                    {t(store.locale(), "orchestration.advancedSecurity.allowProxyEnv")}
                  </Text>
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(TYPE_SCALE.meta), color: props.palette().textMuted }}>
                    {t(store.locale(), "orchestration.advancedSecurity.allowProxyEnvDesc")}
                  </Text>
                </View>
                <SegmentedControl<"on" | "off">
                  testID="adv-sec-proxy-env-toggle"
                  mono
                  value={() => (store.settings().allowProxyEnvInAnnaYaml ? "on" : "off")}
                  onChange={(v) => {
                    store.updateAdvancedSecuritySettings({ allowProxyEnvInAnnaYaml: v === "on" });
                  }}
                  palette={props.palette}
                  options={() => [
                    { id: "on" as const, label: t(store.locale(), "settings.providersToggleOn"), testID: "adv-sec-proxy-env-on" },
                    { id: "off" as const, label: t(store.locale(), "settings.providersToggleOff"), testID: "adv-sec-proxy-env-off" },
                  ]}
                />
              </View>
            </View>
          </View>
    </>
  );

  return (
    <View
      testID="settings-orchestration-pane"
      style={{
        flex: 1,
        minHeight: 0,
        position: "relative",
      }}
    >
      {/* Unified Single-Page Orchestration Frame (Team Matrix + Global Preferences + Security Boundary; horizontal push-slide drill-down to Role Editor) */}
      <View testID="orchestration-full-frame" style={fullFrameStyle()}>
        <View
          testID="matrix-drill-stage"
          accessibilityValue={{ text: drillMotionLabel() }}
          style={{
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            position: "relative",
            overflow: "hidden",
          }}
        >
          <Each of={drillSlots()} key={(viewId: MatrixDrillView) => viewId}>
            {(viewIdAcc: () => MatrixDrillView) => {
              const viewId = untracked(viewIdAcc);
              const initialPlan = untracked(() => drillSlotPlans.get(viewId));
              const tx = createAnimatedValue(initialPlan ? initialPlan.fromX : 0);
              const op = createAnimatedValue(initialPlan ? initialPlan.fromOp : 1);
              drillSlotMotions.set(viewId, { tx, op });
              cleanup(() => {
                void tx.stop();
                void op.stop();
                drillSlotMotions.delete(viewId);
              });
              const isCurrentView = () => drillTransition().current === viewId;

              return (
                <View
                  testID={`matrix-drill-slot-${viewId}`}
                  accessibilityElementsHidden={!isCurrentView()}
                  importantForAccessibility={isCurrentView() ? "auto" : "no-hide-descendants"}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    right: 0,
                    bottom: 0,
                    flexDirection: "column",
                    opacity: op,
                    transform: [{ translateX: tx }],
                    zIndex: isCurrentView() ? 2 : 1,
                    pointerEvents: isCurrentView() ? "auto" : "none",
                  }}
                >
                  {viewId === "matrix" ? (
                    <Scroll
                      {...glideScroll()}
                      testID="team-matrix-vscroll"
                      ref={(el) => {
                        matrixVScrollRef = el;
                        flushPendingMatrixScrollRestore();
                      }}
                      scrollEventThrottle={16}
                      onLayout={() => {
                        flushPendingMatrixScrollRestore();
                      }}
                      onScroll={(e) => {
                        savedMatrixScrollY = e.offset.y;
                      }}
                      style={{ flex: 1, minHeight: 0 }}
                      contentStyle={{ paddingBottom: 16 }}
                    >
                      <View testID="settings-role-profiles-card">
                        {/* Fixed-Height Top Header: Group Slicer (with in-place inline add/rename chips) OR Compact Batch Bar */}
                        <View
                          testID="matrix-fullframe-header"
                          style={{
                            flexShrink: 0,
                            paddingTop: 14,
                            paddingRight: ORCHESTRATION_CONTENT_PAD_X,
                            paddingBottom: 10,
                            paddingLeft: ORCHESTRATION_CONTENT_PAD_X,
                            gap: 10,
                          }}
                        >
                        <View
                          testID="orchestration-matrix-header"
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 6,
                            paddingBottom: 8,
                            borderBottomWidth: 1,
                            borderBottomColor: props.palette().lineSubtle,
                          }}
                        >
                          <SolarIcon name="users-group" size={14} color={props.palette().textPrimary} />
                          <Text
                            style={{
                              fontFamily: FONT_SANS,
                              fontSize: fs(TYPE_SCALE.ui),
                              fontWeight: "700",
                              color: props.palette().textPrimary,
                            }}
                          >
                            {t(store.locale(), "orchestration.teamMatrix")}
                          </Text>
                        </View>
                        <View
                          testID="matrix-top-bar"
                          style={{
                            height: MATRIX_TOP_BAR_HEIGHT,
                            flexShrink: 0,
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 6,
                          }}
                        >
                          {batchSelectMode() ? (
                            <View
                              testID="matrix-batch-bar"
                              style={{
                                flex: 1,
                                minWidth: 0,
                                height: MATRIX_TOP_BAR_HEIGHT,
                                flexDirection: "row",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 6,
                              }}
                            >
                              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
                                <Text
                                  testID="matrix-batch-count"
                                  style={{
                                    fontFamily: FONT_SANS,
                                    fontSize: fs(11.5),
                                    fontWeight: "700",
                                    color: props.palette().accentText,
                                    numberOfLines: 1,
                                  }}
                                >
                                  {t(store.locale(), "orchestration.matrixBatchSelectedCount", {
                                    count: selectedBatchCount(),
                                  })}
                                </Text>
                              </View>

                              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                                <View
                                  ref={(el) => {
                                    batchMoveTriggerEl = el;
                                  }}
                                  role="button"
                                  testID="matrix-batch-move-group-btn"
                                  accessibilityState={{
                                    disabled: selectedBatchCount() === 0,
                                    expanded: batchMoveOpen(),
                                  }}
                                  onPress={() => {
                                    if (selectedBatchCount() === 0) return;
                                    batchMoveOpen.update((v) => !v);
                                  }}
                                  hoverStyle={
                                    selectedBatchCount() > 0
                                      ? { backgroundColor: props.palette().bgHover }
                                      : undefined
                                  }
                                  style={{
                                    ...HOVER_TRANSITION,
                                    flexDirection: "row",
                                    alignItems: "center",
                                    gap: 4,
                                    paddingHorizontal: 8,
                                    paddingVertical: 4,
                                    borderRadius: props.palette().radius.sm,
                                    borderWidth: 1,
                                    borderColor: batchMoveOpen()
                                      ? props.palette().accent
                                      : props.palette().lineDefault,
                                    backgroundColor: batchMoveOpen()
                                      ? props.palette().accentTint
                                      : props.palette().bgSurface,
                                    opacity: selectedBatchCount() > 0 ? 1 : 0.45,
                                    cursor: selectedBatchCount() > 0 ? "pointer" : "default",
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontFamily: FONT_SANS,
                                      fontSize: fs(11),
                                      fontWeight: "600",
                                      color: batchMoveOpen()
                                        ? props.palette().accentText
                                        : props.palette().textPrimary,
                                    }}
                                  >
                                    {t(store.locale(), "orchestration.matrixBatchMoveGroup")}
                                  </Text>
                                </View>

                                <If when={batchMoveOpen()}>
                                  <Overlay
                                    anchor={batchMoveTriggerEl}
                                    placement="bottom"
                                    align="end"
                                    offset={6}
                                    onPressOutside={() => batchMoveOpen.set(false)}
                                    onCancel={() => batchMoveOpen.set(false)}
                                  >
                                    {() => (
                                      <View
                                        testID="matrix-batch-move-popover"
                                        style={{
                                          minWidth: 168,
                                          maxWidth: 240,
                                          ...floatingSurfaceStyle(props.palette(), "popover"),
                                          borderRadius: props.palette().radius.md,
                                          paddingVertical: 4,
                                        }}
                                      >
                                        <Each of={manageableGroups()} key={(g: RoleGroupDTO) => g.id}>
                                          {(grpAcc: () => RoleGroupDTO) => (
                                            <View
                                              role="button"
                                              testID={`matrix-batch-move-opt-${grpAcc().id}`}
                                              onPress={() => void handleBatchMoveToGroup(grpAcc().id)}
                                              hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                              style={{
                                                ...HOVER_TRANSITION,
                                                paddingHorizontal: 10,
                                                paddingVertical: 6,
                                                cursor: "pointer",
                                              }}
                                            >
                                              <Text
                                                style={{
                                                  fontFamily: FONT_SANS,
                                                  fontSize: fs(11.5),
                                                  color: props.palette().textPrimary,
                                                  numberOfLines: 1,
                                                }}
                                              >
                                                {grpAcc().name}
                                              </Text>
                                            </View>
                                          )}
                                        </Each>
                                        <View
                                          style={{
                                            height: 1,
                                            marginVertical: 3,
                                            backgroundColor: props.palette().lineSubtle,
                                          }}
                                        />
                                        <View
                                          role="button"
                                          testID="matrix-batch-move-opt-ungrouped"
                                          onPress={() => void handleBatchMoveToGroup(null)}
                                          hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                          style={{
                                            ...HOVER_TRANSITION,
                                            paddingHorizontal: 10,
                                            paddingVertical: 6,
                                            cursor: "pointer",
                                          }}
                                        >
                                          <Text
                                            style={{
                                              fontFamily: FONT_SANS,
                                              fontSize: fs(11.5),
                                              color: props.palette().textMuted,
                                              numberOfLines: 1,
                                            }}
                                          >
                                            {t(store.locale(), "orchestration.matrixBatchMoveUngrouped")}
                                          </Text>
                                        </View>
                                      </View>
                                    )}
                                  </Overlay>
                                </If>

                                <View
                                  role="button"
                                  testID="matrix-batch-delete-btn"
                                  accessibilityState={{ disabled: selectedBatchCount() === 0 }}
                                  onPress={() => {
                                    if (selectedBatchCount() === 0) return;
                                    if (!batchDeleteConfirming()) {
                                      batchMoveOpen.set(false);
                                      batchDeleteConfirming.set(true);
                                      return;
                                    }
                                    batchDeleteConfirming.set(false);
                                    void handleBatchDeleteSelected();
                                  }}
                                  hoverStyle={
                                    selectedBatchCount() > 0
                                      ? { opacity: 0.9 }
                                      : undefined
                                  }
                                  style={{
                                    ...HOVER_TRANSITION,
                                    paddingHorizontal: 8,
                                    paddingVertical: 4,
                                    borderRadius: props.palette().radius.sm,
                                    borderWidth: 1,
                                    borderColor:
                                      selectedBatchCount() > 0
                                        ? props.palette().red
                                        : props.palette().lineDefault,
                                    backgroundColor:
                                      batchDeleteConfirming() && selectedBatchCount() > 0
                                        ? props.palette().red
                                        : props.palette().bgSurface,
                                    opacity: selectedBatchCount() > 0 ? 1 : 0.45,
                                    cursor: selectedBatchCount() > 0 ? "pointer" : "default",
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontFamily: FONT_SANS,
                                      fontSize: fs(11),
                                      fontWeight: batchDeleteConfirming() ? "700" : "600",
                                      color:
                                        batchDeleteConfirming() && selectedBatchCount() > 0
                                          ? "#FFFFFF"
                                          : selectedBatchCount() > 0
                                            ? props.palette().red
                                            : props.palette().textMuted,
                                    }}
                                  >
                                    {batchDeleteConfirming() && selectedBatchCount() > 0
                                      ? t(store.locale(), "orchestration.matrixBatchDeleteConfirm", {
                                          count: selectedBatchCount(),
                                        })
                                      : t(store.locale(), "orchestration.matrixBatchDelete")}
                                  </Text>
                                </View>

                                <View
                                  role="button"
                                  testID="matrix-batch-cancel-btn"
                                  onPress={exitBatchSelectMode}
                                  hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                  style={{
                                    ...HOVER_TRANSITION,
                                    paddingHorizontal: 8,
                                    paddingVertical: 4,
                                    borderRadius: props.palette().radius.sm,
                                    borderWidth: 1,
                                    borderColor: props.palette().lineDefault,
                                    cursor: "pointer",
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontFamily: FONT_SANS,
                                      fontSize: fs(11),
                                      color: props.palette().textSecondary,
                                    }}
                                  >
                                    {t(store.locale(), "orchestration.cancel")}
                                  </Text>
                                </View>
                              </View>
                            </View>
                          ) : (
                            <>
                              {/* Role Group Slicer Strip (trackless inline chips; right-click rename/delete + drag-to-reorder) */}
                              <View
                                testID="role-group-tabs-track"
                                style={{
                                  flex: 1,
                                  minWidth: 0,
                                  flexDirection: "row",
                                  alignItems: "center",
                                  overflow: "hidden",
                                }}
                              >
                                <Scroll
                                  {...glideScroll()}
                                  horizontal
                                  scrollbar={false}
                                  testID="role-group-tabs-strip"
                                  ref={(el) => {
                                    groupSlicerScrollRef = el;
                                  }}
                                  scrollEventThrottle={16}
                                  onLayout={(e) => {
                                    const w = e?.bounds?.size?.width ?? 0;
                                    if (w > 0) groupSlicerViewportW = w;
                                  }}
                                  onScroll={(e) => {
                                    groupSlicerScrollX = e.offset.x;
                                    if (e.size.width > 0) groupSlicerViewportW = e.size.width;
                                    if (e.contentSize.width > 0) groupSlicerContentW = e.contentSize.width;
                                  }}
                                  style={{ flex: 1, minWidth: 0, overflow: "hidden" }}
                                  contentStyle={{
                                    flexDirection: "row",
                                    flexWrap: "nowrap",
                                    alignItems: "center",
                                    paddingVertical: 2,
                                  }}
                                >
                                  <View
                                    testID="role-group-tabs-row"
                                    onWheel={handleGroupSlicerWheel}
                                    onLayout={(e) => {
                                      const w = e?.bounds?.size?.width ?? 0;
                                      if (w > 0) groupSlicerContentW = w;
                                    }}
                                    style={{
                                      flexDirection: "row",
                                      flexWrap: "nowrap",
                                      alignItems: "center",
                                      gap: 5,
                                    }}
                                  >
                                    {/* Pinned "全部" Slicer Chip */}
                                    <View
                                      role="tab"
                                      testID="role-group-tab-all"
                                      accessibilityState={{ selected: effectiveRoleGroupTab() === "all" }}
                                      onPress={() => {
                                        activeRoleGroupTab.set("all");
                                      }}
                                      hoverStyle={
                                        effectiveRoleGroupTab() === "all"
                                          ? undefined
                                          : { backgroundColor: props.palette().bgHover }
                                      }
                                      style={{
                                        ...HOVER_TRANSITION,
                                        flexDirection: "row",
                                        flexShrink: 0,
                                        alignItems: "center",
                                        justifyContent: "center",
                                        paddingHorizontal: 10,
                                        paddingVertical: 4,
                                        borderRadius: props.palette().radius.pill,
                                        backgroundColor:
                                          effectiveRoleGroupTab() === "all"
                                            ? props.palette().bgFloatingPane
                                            : "transparent",
                                        borderWidth: 1,
                                        borderColor:
                                          effectiveRoleGroupTab() === "all"
                                            ? props.palette().lineDefault
                                            : "transparent",
                                        boxShadow:
                                          effectiveRoleGroupTab() === "all"
                                            ? props.palette().shadowCard
                                            : undefined,
                                        cursor: "pointer",
                                      }}
                                    >
                                      <Text
                                        style={{
                                          fontFamily: FONT_SANS,
                                          fontSize: fs(11),
                                          fontWeight: effectiveRoleGroupTab() === "all" ? "700" : "500",
                                          color:
                                            effectiveRoleGroupTab() === "all"
                                              ? props.palette().textPrimary
                                              : props.palette().textSecondary,
                                          numberOfLines: 1,
                                          flexShrink: 0,
                                        }}
                                      >
                                        {t(store.locale(), "orchestration.groupAll")}
                                      </Text>
                                    </View>

                                    {/* Draggable & Right-Clickable Group Slicer Chips (inline rename inside chip) */}
                                    <Each of={manageableGroups()} key={(g: RoleGroupDTO) => g.id}>
                                      {(grpAcc: () => RoleGroupDTO) => renderDraggableGroupTab(grpAcc)}
                                    </Each>

                                    {/* In-Place Inline New Group Chip (auto-focused, Enter confirms, Esc cancels; no extra row) */}
                                    <If when={addGroupOpen()}>
                                      <View
                                        testID="role-group-new-chip"
                                        style={{
                                          flexDirection: "row",
                                          flexShrink: 0,
                                          alignItems: "center",
                                          paddingHorizontal: 8,
                                          paddingVertical: 2,
                                          borderRadius: props.palette().radius.pill,
                                          backgroundColor: props.palette().bgInput,
                                          borderWidth: 1,
                                          borderColor: props.palette().accent,
                                        }}
                                      >
                                        <Input
                                          testID="role-group-new-input"
                                          autoFocus
                                          value={newGroupName()}
                                          placeholder={t(store.locale(), "orchestration.groupNewPlaceholder")}
                                          onChange={(e) => {
                                            newGroupName.set(e.value);
                                            groupError.set("");
                                          }}
                                          onSubmit={() => void handleCreateGroup()}
                                          onKeyDown={(e) => {
                                            if (e.key === "Escape") {
                                              cancelAddGroup();
                                            }
                                          }}
                                          style={{
                                            width: Math.max(76, Math.min(148, newGroupName().length * 10 + 36)),
                                            fontFamily: FONT_SANS,
                                            fontSize: fs(11),
                                            color: props.palette().textPrimary,
                                            placeholderColor: props.palette().textFaint,
                                            minHeight: 16,
                                            padding: 0,
                                            borderWidth: 0,
                                            backgroundColor: "transparent",
                                          }}
                                        />
                                      </View>
                                    </If>
                                  </View>
                                </Scroll>
                              </View>

                              {/* Right Compact Controls (Ungrouped Filter + Transpose Toggle + Add Group) */}
                              <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 0 }}>
                                <If when={effectiveRoleGroupTab() === "all" && ungroupedRolesCount() > 0}>
                                  <View
                                    role="button"
                                    testID="role-ungrouped-filter-btn"
                                    accessibilityState={{ selected: ungroupedOnly() }}
                                    onPress={() => ungroupedOnly.update((v) => !v)}
                                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                    style={{
                                      ...HOVER_TRANSITION,
                                      paddingHorizontal: 7,
                                      paddingVertical: 3,
                                      borderRadius: props.palette().radius.sm,
                                      borderWidth: 1,
                                      borderColor: ungroupedOnly()
                                        ? props.palette().accent
                                        : props.palette().lineSubtle,
                                      backgroundColor: ungroupedOnly()
                                        ? props.palette().accentTint
                                        : "transparent",
                                      cursor: "pointer",
                                    }}
                                  >
                                    <Text
                                      style={{
                                        fontFamily: FONT_SANS,
                                        fontSize: fs(10.5),
                                        fontWeight: ungroupedOnly() ? "600" : "500",
                                        color: ungroupedOnly()
                                          ? props.palette().accentText
                                          : props.palette().textMuted,
                                      }}
                                    >
                                      {t(store.locale(), "orchestration.groupUngroupedFilter", {
                                        count: ungroupedRolesCount(),
                                      })}
                                    </Text>
                                  </View>
                                </If>

                                <View
                                  role="button"
                                  testID="matrix-transpose-btn"
                                  accessibilityState={{ selected: isTransposed() }}
                                  accessibilityLabel={t(store.locale(), "orchestration.matrixTransposeTooltip")}
                                  tooltip={renderRailTooltip(() =>
                                    t(store.locale(), "orchestration.matrixTransposeTooltip"),
                                  )}
                                  onPress={toggleMatrixOrientation}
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
                                    borderColor: isTransposed()
                                      ? props.palette().accent
                                      : props.palette().lineDefault,
                                    backgroundColor: isTransposed()
                                      ? props.palette().accentTint
                                      : props.palette().bgSurface,
                                    cursor: "pointer",
                                  }}
                                >
                                  <SolarIcon
                                    name="refresh"
                                    size={10}
                                    color={
                                      isTransposed()
                                        ? props.palette().accentText
                                        : props.palette().textSecondary
                                    }
                                  />
                                  <Text
                                    style={{
                                      fontFamily: FONT_SANS,
                                      fontSize: fs(10.5),
                                      fontWeight: "600",
                                      color: isTransposed()
                                        ? props.palette().accentText
                                        : props.palette().textPrimary,
                                      numberOfLines: 1,
                                    }}
                                  >
                                    {isTransposed()
                                      ? t(store.locale(), "orchestration.matrixTransposeProjectsFirst")
                                      : t(store.locale(), "orchestration.matrixTransposeRolesFirst")}
                                  </Text>
                                </View>

                                <View
                                  role="button"
                                  testID="role-group-add-toggle"
                                  accessibilityState={{ expanded: addGroupOpen() }}
                                  onPress={() => {
                                    groupError.set("");
                                    renamingGroupId.set(null);
                                    const nextOpen = !addGroupOpen();
                                    addGroupOpen.set(nextOpen);
                                    if (!nextOpen) {
                                      newGroupName.set("");
                                    } else {
                                      setTimeout(() => {
                                        const endX = Math.max(0, groupSlicerContentW - groupSlicerViewportW + 160);
                                        if (endX > 0) {
                                          groupSlicerScrollRef?.scrollTo({
                                            x: endX,
                                            animated: !isAppMotionReduced(),
                                          });
                                        }
                                      }, 0);
                                    }
                                  }}
                                  hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                  style={{
                                    ...HOVER_TRANSITION,
                                    flexDirection: "row",
                                    alignItems: "center",
                                    gap: 3,
                                    paddingHorizontal: 7,
                                    paddingVertical: 3,
                                    borderRadius: props.palette().radius.sm,
                                    borderWidth: 1,
                                    borderColor: addGroupOpen()
                                      ? props.palette().accent
                                      : props.palette().lineDefault,
                                    backgroundColor: addGroupOpen()
                                      ? props.palette().accentTint
                                      : props.palette().bgSurface,
                                    cursor: "pointer",
                                  }}
                                >
                                  <SolarIcon
                                    name="plus"
                                    size={10}
                                    color={
                                      addGroupOpen()
                                        ? props.palette().accentText
                                        : props.palette().textSecondary
                                    }
                                  />
                                  <Text
                                    style={{
                                      fontFamily: FONT_SANS,
                                      fontSize: fs(10.5),
                                      fontWeight: "600",
                                      color: addGroupOpen()
                                        ? props.palette().accentText
                                        : props.palette().textPrimary,
                                    }}
                                  >
                                    {t(store.locale(), "orchestration.groupAddBtn")}
                                  </Text>
                                </View>
                              </View>
                            </>
                          )}
                        </View>

                        <If when={groupError().length > 0}>
                          <Text
                            testID="role-group-error"
                            style={{
                              flexShrink: 0,
                              fontFamily: FONT_SANS,
                              fontSize: fs(TYPE_SCALE.meta),
                              color: props.palette().red,
                            }}
                          >
                            {groupError()}
                          </Text>
                        </If>

                        <If when={Boolean(store.roleProfilesError())}>
                          <Text
                            style={{
                              flexShrink: 0,
                              fontFamily: FONT_SANS,
                              fontSize: fs(TYPE_SCALE.meta),
                              color: props.palette().red,
                            }}
                          >
                            {store.roleProfilesError() ?? ""}
                          </Text>
                        </If>
                      </View>

                      {renderInsetDivider("matrix-header-divider")}

                      {/* Frozen First-Column Matrix (Single Horizontal Scroll — zero dual-scroll jitter, no edge arrows/scrollbar, supports Row/Col Transpose) */}
                      <View
                        testID="team-matrix-table"
                        style={{
                          paddingTop: 4,
                          paddingRight: ORCHESTRATION_CONTENT_PAD_X,
                          paddingBottom: 12,
                          paddingLeft: ORCHESTRATION_CONTENT_PAD_X,
                        }}
                      >
                          <View style={{ flexDirection: "row", alignItems: "flex-start" }}>
                            {/* Frozen First Column: Corner Header (46px) + Data Rows (48px each) */}
                            <View
                              testID="team-matrix-frozen-col"
                              style={{
                                width: MATRIX_ROLE_COL_WIDTH,
                                flexShrink: 0,
                                borderRightWidth: 1,
                                borderRightColor: props.palette().lineSubtle,
                              }}
                            >
                              {/* Frozen Corner Header: Title + New Role (+) + Batch Select Toggle */}
                              <View
                                testID={isTransposed() ? "matrix-proj-col-corner" : "matrix-role-col-header"}
                                style={{
                                  width: MATRIX_ROLE_COL_WIDTH,
                                  height: MATRIX_HEADER_HEIGHT,
                                  flexShrink: 0,
                                  flexDirection: "row",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  paddingHorizontal: 8,
                                  borderBottomWidth: 1,
                                  borderBottomColor: props.palette().lineDefault,
                                  gap: 4,
                                }}
                              >
                                <Text
                                  style={{
                                    fontFamily: FONT_SANS,
                                    fontSize: fs(11),
                                    fontWeight: "700",
                                    color: props.palette().textMuted,
                                  }}
                                >
                                  {isTransposed()
                                    ? t(store.locale(), "orchestration.matrixProjectCol")
                                    : t(store.locale(), "orchestration.matrixRoleCol")}
                                </Text>
                                <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                                  <View
                                    role="button"
                                    testID="role-profile-add-btn"
                                    accessibilityLabel={t(store.locale(), "orchestration.newRoleBtn")}
                                    tooltip={renderRailTooltip(() =>
                                      t(store.locale(), "orchestration.newRoleBtn"),
                                    )}
                                    onPress={openCreateEditor}
                                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                    style={{
                                      ...HOVER_TRANSITION,
                                      width: 22,
                                      height: 22,
                                      alignItems: "center",
                                      justifyContent: "center",
                                      borderRadius: props.palette().radius.sm,
                                      borderWidth: 1,
                                      borderColor: props.palette().lineDefault,
                                      backgroundColor: props.palette().bgSurface,
                                      cursor: "pointer",
                                    }}
                                  >
                                    <SolarIcon name="plus" size={11} color={props.palette().textPrimary} />
                                  </View>
                                  <View
                                    role="button"
                                    testID="matrix-batch-toggle-btn"
                                    accessibilityState={{ selected: batchSelectMode() }}
                                    onPress={toggleBatchSelectMode}
                                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                    style={{
                                      ...HOVER_TRANSITION,
                                      height: 22,
                                      paddingHorizontal: 6,
                                      alignItems: "center",
                                      justifyContent: "center",
                                      borderRadius: props.palette().radius.sm,
                                      borderWidth: 1,
                                      borderColor: batchSelectMode()
                                        ? props.palette().accent
                                        : props.palette().lineDefault,
                                      backgroundColor: batchSelectMode()
                                        ? props.palette().accentTint
                                        : props.palette().bgSurface,
                                      cursor: "pointer",
                                    }}
                                  >
                                    <Text
                                      style={{
                                        fontFamily: FONT_SANS,
                                        fontSize: fs(10.5),
                                        fontWeight: "600",
                                        color: batchSelectMode()
                                          ? props.palette().accentText
                                          : props.palette().textSecondary,
                                      }}
                                    >
                                      {t(store.locale(), "orchestration.matrixBatchSelect")}
                                    </Text>
                                  </View>
                                </View>
                              </View>

                              {/* Frozen Column Body Rows */}
                              {isTransposed() ? (
                                <If
                                  when={activeProjects().length > 0}
                                  else={
                                    <Text
                                      testID="matrix-projects-empty-msg"
                                      style={{
                                        fontFamily: FONT_SANS,
                                        fontSize: fs(TYPE_SCALE.meta),
                                        color: props.palette().textMuted,
                                        paddingVertical: 14,
                                        paddingHorizontal: 8,
                                      }}
                                    >
                                      {t(store.locale(), "orchestration.projectsEmpty")}
                                    </Text>
                                  }
                                >
                                  <Each of={activeProjects()} key={(p: Project) => p.id}>
                                    {(projAcc: () => Project) => {
                                      const isLast = () => {
                                        const list = activeProjects();
                                        return list.length > 0 && list[list.length - 1]?.id === projAcc().id;
                                      };
                                      const enabledCount = () => {
                                        const list = projAcc().enabledRoles;
                                        return Array.isArray(list) ? list.length : 0;
                                      };
                                      const isLimited = () => enabledCount() > 0;
                                      return (
                                        <View
                                          testID={`matrix-proj-row-${projAcc().id}`}
                                          style={{
                                            height: MATRIX_ROW_HEIGHT,
                                            flexDirection: "row",
                                            alignItems: "center",
                                            paddingHorizontal: 6,
                                            borderBottomWidth: isLast() ? 0 : 1,
                                            borderBottomColor: props.palette().lineSubtle,
                                          }}
                                        >
                                          <View
                                            role="button"
                                            testID={`matrix-proj-row-trigger-${projAcc().id}`}
                                            tooltip={renderRailTooltip(() =>
                                              t(store.locale(), "orchestration.matrixProjectColTooltip", {
                                                name: projAcc().name,
                                              }),
                                            )}
                                            onPress={() => toggleProjectHeaderAllOrUnlimited(projAcc())}
                                            hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                            style={{
                                              ...HOVER_TRANSITION,
                                              flex: 1,
                                              minWidth: 0,
                                              height: MATRIX_ROW_HEIGHT - 8,
                                              flexDirection: "row",
                                              alignItems: "center",
                                              justifyContent: "space-between",
                                              paddingHorizontal: 6,
                                              borderRadius: props.palette().radius.sm,
                                              gap: 6,
                                              cursor: "pointer",
                                            }}
                                          >
                                            <Text
                                              style={{
                                                flex: 1,
                                                minWidth: 0,
                                                fontFamily: FONT_SANS,
                                                fontSize: fs(11.5),
                                                fontWeight: "600",
                                                color: props.palette().textPrimary,
                                                numberOfLines: 1,
                                              }}
                                            >
                                              {projAcc().name}
                                            </Text>
                                            <View
                                              testID={`matrix-proj-badge-${projAcc().id}`}
                                              style={{
                                                flexShrink: 0,
                                                paddingHorizontal: 5,
                                                paddingVertical: 1,
                                                borderRadius: props.palette().radius.sm,
                                                borderWidth: 1,
                                                borderColor: isLimited()
                                                  ? props.palette().accent
                                                  : props.palette().lineSubtle,
                                                backgroundColor: isLimited()
                                                  ? props.palette().accentTint
                                                  : "transparent",
                                              }}
                                            >
                                              <Text
                                                style={{
                                                  fontFamily: FONT_SANS,
                                                  fontSize: fs(9.5),
                                                  fontWeight: isLimited() ? "600" : "500",
                                                  color: isLimited()
                                                    ? props.palette().accentText
                                                    : props.palette().textFaint,
                                                  numberOfLines: 1,
                                                }}
                                              >
                                                {isLimited()
                                                  ? t(store.locale(), "orchestration.matrixRoleCount", {
                                                      count: enabledCount(),
                                                    })
                                                  : t(store.locale(), "orchestration.matrixUnlimited")}
                                              </Text>
                                            </View>
                                          </View>
                                        </View>
                                      );
                                    }}
                                  </Each>
                                </If>
                              ) : (
                                <If
                                  when={visibleRoleProfiles().length > 0}
                                  else={
                                    <Text
                                      testID="role-group-empty-msg"
                                      style={{
                                        fontFamily: FONT_SANS,
                                        fontSize: fs(TYPE_SCALE.meta),
                                        color: props.palette().textMuted,
                                        paddingVertical: 16,
                                        paddingHorizontal: 8,
                                      }}
                                    >
                                      {effectiveRoleGroupTab() === "all" && ungroupedOnly()
                                        ? t(store.locale(), "orchestration.groupEmptyUngrouped")
                                        : t(store.locale(), "orchestration.groupEmptyRoles")}
                                    </Text>
                                  }
                                >
                                  <Each of={visibleRoleProfiles()} key={(r: RoleProfileDTO) => r.id}>
                                    {(roleAcc: () => RoleProfileDTO) => {
                                      const isLast = () => {
                                        const list = visibleRoleProfiles();
                                        return list.length > 0 && list[list.length - 1]?.id === roleAcc().id;
                                      };
                                      const batchChecked = () => isRoleBatchSelected(roleAcc().id);
                                      const primaryModelSummary = () =>
                                        formatModelTarget(
                                          roleAcc().primaryModel,
                                          store.settings().providers,
                                        );
                                      return (
                                        <View
                                          testID={`matrix-role-row-${roleAcc().code}`}
                                          style={{
                                            height: MATRIX_ROW_HEIGHT,
                                            flexDirection: "row",
                                            alignItems: "center",
                                            paddingHorizontal: 6,
                                            gap: 5,
                                            borderBottomWidth: isLast() ? 0 : 1,
                                            borderBottomColor: props.palette().lineSubtle,
                                            backgroundColor:
                                              batchSelectMode() && batchChecked()
                                                ? props.palette().accentTint
                                                : "transparent",
                                          }}
                                        >
                                          <If when={batchSelectMode()}>
                                            <View
                                              role="checkbox"
                                              testID={`matrix-batch-check-${roleAcc().code}`}
                                              accessibilityState={{ checked: batchChecked() }}
                                              onPress={() => toggleBatchRoleId(roleAcc().id)}
                                              style={{
                                                width: 18,
                                                height: 18,
                                                alignItems: "center",
                                                justifyContent: "center",
                                                flexShrink: 0,
                                                opacity: batchCheckboxOp,
                                                transform: [{ translateX: batchCheckboxTx }],
                                                cursor: "pointer",
                                              }}
                                            >
                                              <SolarIcon
                                                name={batchChecked() ? "check-square" : "square-outline"}
                                                size={14}
                                                color={
                                                  batchChecked()
                                                    ? props.palette().accentText
                                                    : props.palette().textMuted
                                                }
                                              />
                                            </View>
                                          </If>

                                          <View
                                            role="button"
                                            testID={`matrix-role-trigger-${roleAcc().code}`}
                                            onPress={() => {
                                              if (batchSelectMode()) {
                                                toggleBatchRoleId(roleAcc().id);
                                              } else {
                                                openEditEditor(roleAcc());
                                              }
                                            }}
                                            hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                            style={{
                                              ...HOVER_TRANSITION,
                                              flex: 1,
                                              minWidth: 0,
                                              height: MATRIX_ROW_HEIGHT - 8,
                                              flexDirection: "row",
                                              alignItems: "center",
                                              justifyContent: "space-between",
                                              paddingHorizontal: 4,
                                              borderRadius: props.palette().radius.sm,
                                              gap: 4,
                                              cursor: "pointer",
                                            }}
                                          >
                                            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                              <Text
                                                style={{
                                                  fontFamily: FONT_SANS,
                                                  fontSize: fs(11.5),
                                                  fontWeight: "600",
                                                  color: props.palette().textPrimary,
                                                  numberOfLines: 1,
                                                }}
                                              >
                                                {roleAcc().name}
                                              </Text>
                                              <Text
                                                testID={`matrix-role-model-${roleAcc().code}`}
                                                style={{
                                                  fontFamily: FONT_MONO,
                                                  fontSize: fs(9.5),
                                                  color: props.palette().textMuted,
                                                  numberOfLines: 1,
                                                }}
                                              >
                                                {primaryModelSummary()}
                                              </Text>
                                            </View>
                                            <If when={!batchSelectMode()}>
                                              <SolarIcon
                                                name="chevron-right"
                                                size={11}
                                                color={props.palette().textFaint}
                                              />
                                            </If>
                                          </View>
                                        </View>
                                      );
                                    }}
                                  </Each>
                                </If>
                              )}
                            </View>

                            {/* Right Unified Single Horizontal Scroll (Header Row + All Body Rows together -> 0 jitter, no scrollbar, no edge arrows) */}
                            <Scroll
                              horizontal
                              scrollbar={false}
                              {...glideScroll()}
                              testID="team-matrix-hscroll"
                              ref={(el) => {
                                matrixHScrollRef = el;
                                flushPendingMatrixScrollRestore();
                              }}
                              scrollEventThrottle={16}
                              onLayout={(e) => {
                                const w = e?.bounds?.size?.width ?? 0;
                                if (w > 0) matrixHViewportW = w;
                                flushPendingMatrixScrollRestore();
                              }}
                              onScroll={(e) => {
                                matrixHScrollX = e.offset.x;
                                savedMatrixScrollX = e.offset.x;
                                if (e.size.width > 0) matrixHViewportW = e.size.width;
                                if (e.contentSize.width > 0) matrixHContentW = e.contentSize.width;
                              }}
                              style={{ flex: 1, minWidth: 0 }}
                              contentStyle={{ flexGrow: 1, minWidth: "100%" }}
                            >
                              <View
                                testID="team-matrix-hcontent"
                                onLayout={(e) => {
                                  const w = e?.bounds?.size?.width ?? 0;
                                  if (w > 0) matrixHContentW = w;
                                }}
                                style={{
                                  flexDirection: "column",
                                  flexGrow: 1,
                                  minWidth: "100%",
                                }}
                              >
                                {isTransposed() ? (
                                  <>
                                    {/* Transposed Header Row: Horizontally Scrollable Role Columns (click to edit or batch-select) */}
                                    <View
                                      testID="team-matrix-header"
                                      onWheel={(e) => applyMatrixHorizontalWheel(e, true)}
                                      style={{
                                        height: MATRIX_HEADER_HEIGHT,
                                        flexDirection: "row",
                                        alignItems: "center",
                                        borderBottomWidth: 1,
                                        borderBottomColor: props.palette().lineDefault,
                                      }}
                                    >
                                      <If
                                        when={visibleRoleProfiles().length > 0}
                                        else={
                                          <View
                                            style={{
                                              flex: 1,
                                              height: MATRIX_HEADER_HEIGHT,
                                              justifyContent: "center",
                                              paddingHorizontal: 10,
                                            }}
                                          >
                                            <Text
                                              testID="role-group-empty-msg"
                                              style={{
                                                fontFamily: FONT_SANS,
                                                fontSize: fs(11),
                                                color: props.palette().textMuted,
                                              }}
                                            >
                                              {effectiveRoleGroupTab() === "all" && ungroupedOnly()
                                                ? t(store.locale(), "orchestration.groupEmptyUngrouped")
                                                : t(store.locale(), "orchestration.groupEmptyRoles")}
                                            </Text>
                                          </View>
                                        }
                                      >
                                        <Each of={visibleRoleProfiles()} key={(r: RoleProfileDTO) => r.id}>
                                          {(roleAcc: () => RoleProfileDTO) => {
                                            const batchChecked = () => isRoleBatchSelected(roleAcc().id);
                                            const primaryModelSummary = () =>
                                              formatModelTarget(
                                                roleAcc().primaryModel,
                                                store.settings().providers,
                                              );
                                            return (
                                              <View
                                                role="button"
                                                testID={`matrix-role-col-header-${roleAcc().code}`}
                                                tooltip={renderRailTooltip(() =>
                                                  t(store.locale(), "orchestration.matrixRoleColTooltip", {
                                                    name: roleAcc().name,
                                                  }),
                                                )}
                                                onPress={() => {
                                                  if (batchSelectMode()) {
                                                    toggleBatchRoleId(roleAcc().id);
                                                  } else {
                                                    openEditEditor(roleAcc());
                                                  }
                                                }}
                                                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                                style={{
                                                  ...HOVER_TRANSITION,
                                                  flexGrow: 1,
                                                  flexShrink: 0,
                                                  flexBasis: MATRIX_TRANSPOSED_ROLE_COL_WIDTH,
                                                  minWidth: MATRIX_TRANSPOSED_ROLE_COL_WIDTH,
                                                  height: MATRIX_HEADER_HEIGHT,
                                                  alignItems: "center",
                                                  justifyContent: "center",
                                                  paddingHorizontal: 6,
                                                  gap: 2,
                                                  backgroundColor:
                                                    batchSelectMode() && batchChecked()
                                                      ? props.palette().accentTint
                                                      : "transparent",
                                                  cursor: "pointer",
                                                }}
                                              >
                                                <View
                                                  style={{
                                                    flexDirection: "row",
                                                    alignItems: "center",
                                                    justifyContent: "center",
                                                    gap: 4,
                                                    maxWidth: "100%",
                                                  }}
                                                >
                                                  <If when={batchSelectMode()}>
                                                    <View
                                                      role="checkbox"
                                                      testID={`matrix-batch-check-${roleAcc().code}`}
                                                      accessibilityState={{ checked: batchChecked() }}
                                                      style={{
                                                        width: 14,
                                                        height: 14,
                                                        alignItems: "center",
                                                        justifyContent: "center",
                                                        flexShrink: 0,
                                                        opacity: batchCheckboxOp,
                                                      }}
                                                    >
                                                      <SolarIcon
                                                        name={batchChecked() ? "check-square" : "square-outline"}
                                                        size={13}
                                                        color={
                                                          batchChecked()
                                                            ? props.palette().accentText
                                                            : props.palette().textMuted
                                                        }
                                                      />
                                                    </View>
                                                  </If>
                                                  <Text
                                                    style={{
                                                      fontFamily: FONT_SANS,
                                                      fontSize: fs(11),
                                                      fontWeight: "600",
                                                      color: props.palette().textPrimary,
                                                      numberOfLines: 1,
                                                      flexShrink: 1,
                                                    }}
                                                  >
                                                    {roleAcc().name}
                                                  </Text>
                                                </View>
                                                <Text
                                                  testID={`matrix-role-model-${roleAcc().code}`}
                                                  style={{
                                                    fontFamily: FONT_MONO,
                                                    fontSize: fs(9.5),
                                                    color: props.palette().textMuted,
                                                    numberOfLines: 1,
                                                    maxWidth: "100%",
                                                  }}
                                                >
                                                  {primaryModelSummary()}
                                                </Text>
                                              </View>
                                            );
                                          }}
                                        </Each>
                                      </If>
                                    </View>

                                    {/* Transposed Body Rows: Projects x Roles */}
                                    <If when={activeProjects().length > 0 && visibleRoleProfiles().length > 0}>
                                      <View onWheel={(e) => applyMatrixHorizontalWheel(e, false)}>
                                        <Each of={activeProjects()} key={(p: Project) => p.id}>
                                          {(projAcc: () => Project) => {
                                            const isLast = () => {
                                              const list = activeProjects();
                                              return list.length > 0 && list[list.length - 1]?.id === projAcc().id;
                                            };
                                            const isUnlimited = () => {
                                              const list = projAcc().enabledRoles;
                                              return !Array.isArray(list) || list.length === 0;
                                            };
                                            return (
                                              <View
                                                testID={`matrix-cells-row-${projAcc().id}`}
                                                style={{
                                                  height: MATRIX_ROW_HEIGHT,
                                                  flexDirection: "row",
                                                  alignItems: "center",
                                                  borderBottomWidth: isLast() ? 0 : 1,
                                                  borderBottomColor: props.palette().lineSubtle,
                                                }}
                                              >
                                                <Each of={visibleRoleProfiles()} key={(r: RoleProfileDTO) => r.id}>
                                                  {(roleAcc: () => RoleProfileDTO) => {
                                                    const checked = () =>
                                                      isRoleSelectedForProject(projAcc(), roleAcc());
                                                    return (
                                                      <View
                                                        role="checkbox"
                                                        testID={`matrix-cell-${projAcc().id}-${roleAcc().code}`}
                                                        accessibilityState={{ checked: checked() }}
                                                        onPress={() => toggleProjectRole(projAcc(), roleAcc())}
                                                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                                        style={{
                                                          ...HOVER_TRANSITION,
                                                          flexGrow: 1,
                                                          flexShrink: 0,
                                                          flexBasis: MATRIX_TRANSPOSED_ROLE_COL_WIDTH,
                                                          minWidth: MATRIX_TRANSPOSED_ROLE_COL_WIDTH,
                                                          height: MATRIX_ROW_HEIGHT,
                                                          alignItems: "center",
                                                          justifyContent: "center",
                                                          cursor: "pointer",
                                                        }}
                                                      >
                                                        <SolarIcon
                                                          name={checked() ? "check-square" : "square-outline"}
                                                          size={15}
                                                          color={
                                                            checked()
                                                              ? props.palette().accentText
                                                              : isUnlimited()
                                                                ? props.palette().textFaint
                                                                : props.palette().textMuted
                                                          }
                                                        />
                                                      </View>
                                                    );
                                                  }}
                                                </Each>
                                              </View>
                                            );
                                          }}
                                        </Each>
                                      </View>
                                    </If>
                                  </>
                                ) : (
                                  <>
                                    {/* Default Header Row: Horizontally Scrollable Project Columns */}
                                    <View
                                      testID="team-matrix-header"
                                      onWheel={(e) => applyMatrixHorizontalWheel(e, true)}
                                      style={{
                                        height: MATRIX_HEADER_HEIGHT,
                                        flexDirection: "row",
                                        alignItems: "center",
                                        borderBottomWidth: 1,
                                        borderBottomColor: props.palette().lineDefault,
                                      }}
                                    >
                                      <If
                                        when={activeProjects().length > 0}
                                        else={
                                          <View
                                            style={{
                                              flex: 1,
                                              height: MATRIX_HEADER_HEIGHT,
                                              justifyContent: "center",
                                              paddingHorizontal: 10,
                                            }}
                                          >
                                            <Text
                                              style={{
                                                fontFamily: FONT_SANS,
                                                fontSize: fs(11),
                                                color: props.palette().textMuted,
                                              }}
                                            >
                                              {t(store.locale(), "orchestration.projectsEmpty")}
                                            </Text>
                                          </View>
                                        }
                                      >
                                        <Each of={activeProjects()} key={(p: Project) => p.id}>
                                          {(projAcc: () => Project) => {
                                            const enabledCount = () => {
                                              const list = projAcc().enabledRoles;
                                              return Array.isArray(list) ? list.length : 0;
                                            };
                                            const isLimited = () => enabledCount() > 0;
                                            return (
                                              <View
                                                role="button"
                                                testID={`matrix-proj-col-header-${projAcc().id}`}
                                                tooltip={renderRailTooltip(() =>
                                                  t(store.locale(), "orchestration.matrixProjectColTooltip", {
                                                    name: projAcc().name,
                                                  }),
                                                )}
                                                onPress={() => toggleProjectHeaderAllOrUnlimited(projAcc())}
                                                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                                style={{
                                                  ...HOVER_TRANSITION,
                                                  flexGrow: 1,
                                                  flexShrink: 0,
                                                  flexBasis: MATRIX_PROJECT_COL_WIDTH,
                                                  minWidth: MATRIX_PROJECT_COL_WIDTH,
                                                  height: MATRIX_HEADER_HEIGHT,
                                                  alignItems: "center",
                                                  justifyContent: "center",
                                                  paddingHorizontal: 6,
                                                  gap: 3,
                                                  cursor: "pointer",
                                                }}
                                              >
                                                <Text
                                                  style={{
                                                    fontFamily: FONT_SANS,
                                                    fontSize: fs(11),
                                                    fontWeight: "600",
                                                    color: props.palette().textPrimary,
                                                    numberOfLines: 1,
                                                  }}
                                                >
                                                  {projAcc().name}
                                                </Text>
                                                <View
                                                  testID={`matrix-proj-badge-${projAcc().id}`}
                                                  style={{
                                                    paddingHorizontal: 5,
                                                    paddingVertical: 1,
                                                    borderRadius: props.palette().radius.sm,
                                                    borderWidth: 1,
                                                    borderColor: isLimited()
                                                      ? props.palette().accent
                                                      : props.palette().lineSubtle,
                                                    backgroundColor: isLimited()
                                                      ? props.palette().accentTint
                                                      : "transparent",
                                                  }}
                                                >
                                                  <Text
                                                    style={{
                                                      fontFamily: FONT_SANS,
                                                      fontSize: fs(9.5),
                                                      fontWeight: isLimited() ? "600" : "500",
                                                      color: isLimited()
                                                        ? props.palette().accentText
                                                        : props.palette().textFaint,
                                                      numberOfLines: 1,
                                                    }}
                                                  >
                                                    {isLimited()
                                                      ? t(store.locale(), "orchestration.matrixRoleCount", {
                                                          count: enabledCount(),
                                                        })
                                                      : t(store.locale(), "orchestration.matrixUnlimited")}
                                                  </Text>
                                                </View>
                                              </View>
                                            );
                                          }}
                                        </Each>
                                      </If>
                                    </View>

                                    {/* Default Body Rows: Roles x Projects */}
                                    <If when={activeProjects().length > 0 && visibleRoleProfiles().length > 0}>
                                      <View onWheel={(e) => applyMatrixHorizontalWheel(e, false)}>
                                        <Each of={visibleRoleProfiles()} key={(r: RoleProfileDTO) => r.id}>
                                          {(roleAcc: () => RoleProfileDTO) => {
                                            const isLast = () => {
                                              const list = visibleRoleProfiles();
                                              return list.length > 0 && list[list.length - 1]?.id === roleAcc().id;
                                            };
                                            return (
                                              <View
                                                testID={`matrix-cells-row-${roleAcc().code}`}
                                                style={{
                                                  height: MATRIX_ROW_HEIGHT,
                                                  flexDirection: "row",
                                                  alignItems: "center",
                                                  borderBottomWidth: isLast() ? 0 : 1,
                                                  borderBottomColor: props.palette().lineSubtle,
                                                }}
                                              >
                                                <Each of={activeProjects()} key={(p: Project) => p.id}>
                                                  {(projAcc: () => Project) => {
                                                    const checked = () =>
                                                      isRoleSelectedForProject(projAcc(), roleAcc());
                                                    const isUnlimited = () => {
                                                      const list = projAcc().enabledRoles;
                                                      return !Array.isArray(list) || list.length === 0;
                                                    };
                                                    return (
                                                      <View
                                                        role="checkbox"
                                                        testID={`matrix-cell-${projAcc().id}-${roleAcc().code}`}
                                                        accessibilityState={{ checked: checked() }}
                                                        onPress={() => toggleProjectRole(projAcc(), roleAcc())}
                                                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                                        style={{
                                                          ...HOVER_TRANSITION,
                                                          flexGrow: 1,
                                                          flexShrink: 0,
                                                          flexBasis: MATRIX_PROJECT_COL_WIDTH,
                                                          minWidth: MATRIX_PROJECT_COL_WIDTH,
                                                          height: MATRIX_ROW_HEIGHT,
                                                          alignItems: "center",
                                                          justifyContent: "center",
                                                          cursor: "pointer",
                                                        }}
                                                      >
                                                        <SolarIcon
                                                          name={checked() ? "check-square" : "square-outline"}
                                                          size={15}
                                                          color={
                                                            checked()
                                                              ? props.palette().accentText
                                                              : isUnlimited()
                                                                ? props.palette().textFaint
                                                                : props.palette().textMuted
                                                          }
                                                        />
                                                      </View>
                                                    );
                                                  }}
                                                </Each>
                                              </View>
                                            );
                                          }}
                                        </Each>
                                      </View>
                                    </If>
                                  </>
                                )}
                              </View>
                            </Scroll>
                          </View>
                      </View>
                      </View>

                      {renderInsetDivider("orchestration-sections-divider")}

                      {/* Global Orchestration Preferences + Advanced Security Boundary (unified directly below Team Matrix) */}
                      {renderGlobalOrchestrationSections()}
                    </Scroll>
                  ) : (
                    /* Drill-Down Role Editor View (pushed horizontally from Team Matrix) */
                    <View testID="matrix-role-editor-view" style={{ flex: 1, minHeight: 0 }}>
                      <View
                        testID="role-editor-back-bar"
                        style={{
                          flexShrink: 0,
                          paddingTop: 14,
                          paddingRight: ORCHESTRATION_CONTENT_PAD_X,
                          paddingBottom: 10,
                          paddingLeft: ORCHESTRATION_CONTENT_PAD_X,
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                        }}
                      >
                        <View
                          role="button"
                          testID="role-editor-back-btn"
                          onPress={closeEditor}
                          hoverStyle={{ backgroundColor: props.palette().bgHover }}
                          style={{
                            ...HOVER_TRANSITION,
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 5,
                            paddingHorizontal: 8,
                            paddingVertical: 4,
                            borderRadius: props.palette().radius.sm,
                            borderWidth: 1,
                            borderColor: props.palette().lineDefault,
                            backgroundColor: props.palette().bgSurface,
                            cursor: "pointer",
                          }}
                        >
                          <SolarIcon name="arrow-left" size={12} color={props.palette().textPrimary} />
                          <Text
                            style={{
                              fontFamily: FONT_SANS,
                              fontSize: fs(11.5),
                              fontWeight: "600",
                              color: props.palette().textPrimary,
                            }}
                          >
                            {t(store.locale(), "orchestration.backToMatrix")}
                          </Text>
                        </View>

                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}>
                          <Text
                            testID="role-editor-page-title"
                            style={{
                              fontFamily: FONT_SANS,
                              fontSize: fs(12),
                              fontWeight: "700",
                              color: props.palette().textPrimary,
                              numberOfLines: 1,
                              flexShrink: 1,
                            }}
                          >
                            {editingRoleId()
                              ? t(store.locale(), "orchestration.editRoleTitle")
                              : t(store.locale(), "orchestration.newRoleTitle")}
                          </Text>

                          <If when={Boolean(editingRoleId())}>
                            <View
                              role="button"
                              testID="role-editor-delete-btn"
                              accessibilityLabel={t(store.locale(), "orchestration.deleteRole")}
                              onPress={() => {
                                const id = editingRoleId();
                                if (!id) return;
                                closeEditor();
                                void store.deleteRoleProfile(id);
                              }}
                              hoverStyle={{ backgroundColor: props.palette().bgHover }}
                              style={{
                                ...HOVER_TRANSITION,
                                padding: 5,
                                borderRadius: props.palette().radius.sm,
                                cursor: "pointer",
                                flexShrink: 0,
                              }}
                            >
                              <SolarIcon name="trash" size={13} color={props.palette().textMuted} />
                            </View>
                          </If>
                        </View>
                      </View>

                      {renderInsetDivider("role-editor-header-divider")}

                      <Scroll
                        {...glideScroll()}
                        testID="role-editor-scroll"
                        style={{ flex: 1, minHeight: 0 }}
                        contentStyle={{ paddingBottom: 16 }}
                      >
                        {renderRoleEditorForm({
                          testID: "role-profile-editor",
                          roleAcc: editingRoleProfile,
                        })}
                      </Scroll>
                    </View>
                  )}
                </View>
              );
            }}
          </Each>
        </View>
      </View>
    </View>
  );
}
