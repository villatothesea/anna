import os from "os";
import { effect, Image, platform, Scroll, signal, Text, View } from "nsh";
import type { JSX, ScrollRef, WheelEvent } from "nsh";
import { Dialog, Input } from "nsh/base";
import { projectBotModelSelection, type AnnaStore } from "../client/annaClient";
import {
  detectLocalDrives,
  listLocalDirectory,
  normalizeWinPath,
  parentWinPath,
  type LocalDirEntry,
} from "../client/localFs";
import { BOT_KIND_DEFAULTS, CLI_DISPLAY_NAME } from "../client/defaults";
import {
  ROLE_GROUP_UNGROUPED_ID,
  resolveRoleGroupIds,
  resolveRoleToolPolicy,
  type BotAvatarId,
  type CliDriverId,
  type ContextWindow,
  type IsolationMode,
  type ModelSelection,
  type ProjectRoleOverrideDTO,
  type ReleaseProfileDTO,
  type ReleaseProfileMode,
  type RoleGroupDTO,
  type RoleModelTargetDTO,
  type RoleProfileDTO,
  type ThinkingLevel,
} from "../client/types";
import { formatModelSelectionSummary } from "../../../../packages/shared/src/model-display";
import { t } from "../i18n";
import { HOVER_TRANSITION, isAppMotionReduced } from "../theme/motion";
import { FONT_MONO, floatingSurfaceStyle, FONT_SANS, resolveProjectAccent, type NordPalette, type ThemeMode, fs, lh } from "../theme/nord";
import { computeHorizontalWheelScrollTarget } from "./BriefingV2Board";
import { BOT_AVATAR_IDS, BotAvatar, resolveProjectAvatarLogoUrl, SolarIcon } from "./Icons";
import { CompactModelPickerTrigger } from "./ModelPicker";
import { glideScroll } from "../theme/glideScroll";

/**
 * Strictly horizontally + vertically centered modal wrapper.
 * Ensures the Dialog popup layer spans 100% × 100% of the window and centers
 * the modal card dead-center (NEVER sticking to top-left!).
 */
function CenteredModal(props: {
  open: () => boolean;
  onCancel: () => void;
  palette: () => NordPalette;
  width: number;
  cardTestID?: string;
  children: JSX.Element;
}) {
  // The entrance is the Dialog's own native fade (configured at mount, starts at 0). No extra
  // card motion: an `effect`-driven `play()` re-faded the already-committed card (1 -> 0 -> 1).
  return (
    <If when={props.open()}>
      <Dialog
        animation="fade"
        onCancel={props.onCancel}
        backdropStyle={{ backgroundColor: props.palette().bgBackdrop }}
        style={{
          position: "absolute",
          top: 0,
          right: 0,
          bottom: 0,
          left: 0,
          width: "100%",
          height: "100%",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: "transparent",
          pointerEvents: "box-none",
        }}
      >
        <View
          testID={props.cardTestID}
          style={{
            width: props.width,
            maxWidth: "92%",
            maxHeight: "88%",
            ...floatingSurfaceStyle(props.palette(), "modal"),
            borderRadius: props.palette().radius.lg,
            overflow: "hidden",
            flexDirection: "column",
            pointerEvents: "auto",
          }}
        >
          {props.children}
        </View>
      </Dialog>
    </If>
  );
}

export function MergeModal(props: {
  open: () => boolean;
  store: AnnaStore;
  palette: () => NordPalette;
  onClose: () => void;
}) {
  const stepDone = signal(0);
  const running = signal(false);

  const proj = () => props.store.activeProject();
  const agent = () => props.store.activeAgent();
  const arena = () => props.store.activeArena();
  const loserCount = () =>
    arena()
      ? props.store.activeArenaCandidates().filter((c) => c.id !== agent().id).length
      : 0;

  const steps = () => {
    const loc = props.store.locale();
    return [
      t(loc, "modal.mergeStep1"),
      t(loc, "modal.mergeStep2"),
      t(loc, "modal.mergeStep3"),
      loserCount() > 0
        ? t(loc, "modal.mergeStep4Arena", { count: loserCount() })
        : t(loc, "modal.mergeStep4Normal"),
    ];
  };

  const runMerge = () => {
    if (running()) return;
    running.set(true);
    stepDone.set(1);
    setTimeout(() => stepDone.set(2), 120);
    setTimeout(() => stepDone.set(3), 240);
    setTimeout(() => {
      stepDone.set(4);
      props.store.completeMerge(proj().id, agent().id);
      setTimeout(() => {
        running.set(false);
        stepDone.set(0);
        props.onClose();
      }, 150);
    }, 360);
  };

  return (
    <CenteredModal
      open={props.open}
      palette={props.palette}
      width={480}
      cardTestID="modal-merge-card"
      onCancel={() => {
        if (!running()) {
          stepDone.set(0);
          props.onClose();
        }
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 16,
          paddingVertical: 11,
          borderBottomWidth: 1,
          borderBottomColor: props.palette().lineDefault,
          backgroundColor: props.palette().bgHeader,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
          <View style={{ width: 6, height: 6, backgroundColor: props.palette().green }} />
          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), fontWeight: "700", color: props.palette().textPrimary }}>
            {loserCount() > 0
              ? t(props.store.locale(), "modal.mergeArenaTitle", {
                  code: agent().code,
                  cli: agent().cli,
                })
              : t(props.store.locale(), "modal.mergeTitle", {
                  code: agent().code,
                  branch: agent().branch,
                })}
          </Text>
        </View>
        <View role="button" onPress={props.onClose} style={{ padding: 3, cursor: "pointer" }}>
          <SolarIcon name="close" size={14} color={props.palette().textSecondary} />
        </View>
      </View>

      <View style={{ padding: 16, gap: 10 }}>
        <View
          testID="merge-modal-summary"
          style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 4 }}
        >
          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: props.palette().textSecondary }}>
            {t(props.store.locale(), "modal.mergeSummaryPrefix")}
          </Text>
          <Text
            testID="merge-modal-stat-add"
            style={{
              fontFamily: FONT_MONO,
              fontSize: fs(12),
              fontWeight: "600",
              color: props.palette().greenText,
              fontVariant: ["tabular-nums"],
            }}
          >
            {`+${agent().stats.add}`}
          </Text>
          <Text
            testID="merge-modal-stat-del"
            style={{
              fontFamily: FONT_MONO,
              fontSize: fs(12),
              fontWeight: "600",
              color: props.palette().redText,
              fontVariant: ["tabular-nums"],
            }}
          >
            {`-${agent().stats.del}`}
          </Text>
          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: props.palette().textSecondary }}>
            {t(props.store.locale(), "modal.mergeSummarySuffix", {
              files: agent().files.length,
              paths: agent().allowedPaths.join(", "),
            })}
          </Text>
        </View>

        <View style={{ gap: 6 }}>
          <Each of={steps()} key="index">
            {(label, idx) => {
              const done = () => stepDone() > idx();
              return (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    backgroundColor: done()
                      ? props.palette().bgResolved
                      : props.palette().bgSurface,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1 }}>
                    <View
                      style={{
                        width: 6,
                        height: 6,
                        backgroundColor: done()
                          ? props.palette().green
                          : props.palette().lineStrong,
                      }}
                    />
                    <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: props.palette().textPrimary }}>
                      {label()}
                    </Text>
                  </View>
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(11),
                      fontWeight: "700",
                      color: done() ? props.palette().greenText : props.palette().textMuted,
                    }}
                  >
                    {done() ? "PASS" : "WAIT"}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>
      </View>

      <View
        style={{
          flexDirection: "row",
          justifyContent: "flex-end",
          gap: 10,
          paddingHorizontal: 16,
          paddingVertical: 12,
          borderTopWidth: 1,
          borderTopColor: props.palette().lineSubtle,
        }}
      >
        <View
          role="button"
          testID="modal-new-proj-cancel"
          onPress={props.onClose}
          hoverStyle={{ backgroundColor: props.palette().bgHover }}
          style={{ paddingHorizontal: 12, paddingVertical: 7, borderRadius: props.palette().radius.sm, cursor: "pointer" }}
        >
          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: props.palette().textSecondary }}>
            {t(props.store.locale(), "common.cancel")}
          </Text>
        </View>
        <View
          role="button"
          testID="modal-merge-confirm"
          onPress={runMerge}
          hoverStyle={{ opacity: 0.9 }}
          style={{
            backgroundColor: props.palette().greenSolid,
            borderRadius: props.palette().radius.sm,
            paddingHorizontal: 14,
            paddingVertical: 7,
            cursor: "pointer",
          }}
        >
          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), fontWeight: "600", color: "#FFFFFF" }}>
            {running()
              ? t(props.store.locale(), "modal.mergeRunning")
              : loserCount() > 0
                ? t(props.store.locale(), "modal.mergeConfirmWinner")
                : t(props.store.locale(), "modal.mergeConfirmNormal")}
          </Text>
        </View>
      </View>
    </CenteredModal>
  );
}

/**
 * Cleans a pasted or typed project directory path:
 * strips surrounding whitespace, matching/unmatched single or double quotes,
 * and redundant trailing slashes (while preserving filesystem roots like `/` or `C:\`).
 */
export function sanitizePastedProjectPath(raw: string): string {
  let s = raw.trim();
  while (s.length > 0 && (s.startsWith('"') || s.startsWith("'"))) {
    s = s.slice(1).trimStart();
  }
  while (s.length > 0 && (s.endsWith('"') || s.endsWith("'"))) {
    s = s.slice(0, -1).trimEnd();
  }
  if (!s) return "";
  if (/^[A-Za-z]:[\\/]+$/.test(s)) {
    return `${s.slice(0, 2)}${s[2]}`;
  }
  if (/^\/+$/.test(s)) {
    return "/";
  }
  return s.replace(/[\\/]+$/, "");
}

/** Extracts the leaf directory name from a Windows or POSIX project path (empty for roots). */
export function extractProjectFolderName(rawPath: string): string {
  const cleaned = sanitizePastedProjectPath(rawPath);
  if (!cleaned || cleaned === "/") return "";
  const seg = cleaned.split(/[\\/]/).filter(Boolean).pop() ?? "";
  if (!seg || /^[A-Za-z]:$/.test(seg)) return "";
  return seg;
}

function parentDirAnyOs(rawPath: string): string | null {
  const cleaned = sanitizePastedProjectPath(rawPath);
  if (!cleaned || cleaned === "/" || /^[A-Za-z]:[\\/]?$/.test(cleaned)) return null;
  const lastSep = Math.max(cleaned.lastIndexOf("\\"), cleaned.lastIndexOf("/"));
  if (lastSep < 0) return null;
  if (lastSep === 0) return "/";
  const up = cleaned.slice(0, lastSep);
  if (/^[A-Za-z]:$/.test(up)) return `${up}${cleaned[lastSep]}`;
  return up;
}

/**
 * Resolves a cross-platform default starting directory for the directory browser:
 * prefers the parent folder of the most recent active project, then user home directory,
 * then OS root (never hardcoding any user-specific path).
 */
export function resolveDefaultBrowseDir(
  projects: ReadonlyArray<{ path?: string | null }>,
  fallbackHome?: string,
): string {
  for (const proj of projects) {
    const p = proj.path?.trim();
    if (!p) continue;
    const parent = parentDirAnyOs(p);
    if (parent) return parent;
    const cleaned = sanitizePastedProjectPath(p);
    if (cleaned) return cleaned;
  }
  const explicitHome = fallbackHome?.trim();
  if (explicitHome) return sanitizePastedProjectPath(explicitHome);
  try {
    const home = os.homedir();
    if (home && home.trim()) return sanitizePastedProjectPath(home);
  } catch {
    // os.homedir may be unavailable in restricted sandboxes
  }
  try {
    const envHome = process.env?.USERPROFILE ?? process.env?.HOME;
    if (envHome && envHome.trim()) return sanitizePastedProjectPath(envHome);
  } catch {
    // process.env may be restricted
  }
  return platform.os === "windows" ? "C:\\" : "/";
}

export function NewProjectModal(props: {
  open: () => boolean;
  store: AnnaStore;
  palette: () => NordPalette;
  onClose: () => void;
}) {
  const name = signal("");
  const nameManuallyEdited = signal(false);
  const path = signal("");

  const resolveAvailableModel = (preferred: ModelSelection): ModelSelection => {
    const enabled = props.store.enabledProviders();
    if (enabled.length === 0) return { ...preferred };
    const matchedProv =
      enabled.find((p) => p.id === preferred.cli && p.models.length > 0) ??
      enabled.find((p) => p.models.length > 0);
    if (!matchedProv) return { ...preferred };
    const exact = matchedProv.models.find((m) => m.id === preferred.modelId);
    const pickedModel =
      exact ??
      matchedProv.models.find((m) => m.id === matchedProv.defaultModelId) ??
      matchedProv.models[0];
    if (!pickedModel) return { ...preferred };
    return {
      ...preferred,
      cli: matchedProv.id,
      modelId: pickedModel.id,
    };
  };

  const defaultPreferredModel = (): ModelSelection =>
    props.store.settings().defaultCaptainModel ?? BOT_KIND_DEFAULTS.dev.model;

  const modelSel = signal<ModelSelection>(resolveAvailableModel(defaultPreferredModel()));
  const projectMode = signal<"dev" | "daily">("dev");
  const rolesSectionOpen = signal(false);
  const selectedRoleIds = signal<string[]>([]);

  // Non-reactive horizontal wheel-scroll tracking for the group quick-select slicer (0 signal commits).
  let roleGroupSlicerScrollRef: ScrollRef | null = null;
  let roleGroupSlicerViewportW = 0;
  let roleGroupSlicerContentW = 0;
  let roleGroupSlicerScrollX = 0;
  let roleGroupSlicerWheelTargetX = 0;
  let roleGroupSlicerWheelTargetAt = 0;

  const handleRoleGroupSlicerWheel = (e: WheelEvent) => {
    if (!roleGroupSlicerScrollRef) return;
    const maxScrollX = Math.max(0, roleGroupSlicerContentW - roleGroupSlicerViewportW);
    const now = Date.now();
    const baseX =
      now - roleGroupSlicerWheelTargetAt < 240
        ? roleGroupSlicerWheelTargetX
        : roleGroupSlicerScrollX;
    const next = computeHorizontalWheelScrollTarget({
      currentX: baseX,
      maxScrollX,
      deltaX: e.delta.x,
      deltaY: e.delta.y,
      deltaMode: e.deltaMode,
    });
    if (!next) return;
    roleGroupSlicerWheelTargetX = next.targetX;
    roleGroupSlicerWheelTargetAt = now;
    roleGroupSlicerScrollX = next.targetX;
    roleGroupSlicerScrollRef.scrollTo({
      x: next.targetX,
      animated: next.animated && !isAppMotionReduced(),
    });
  };

  const quickRoleGroups = (): RoleGroupDTO[] =>
    props.store
      .roleGroups()
      .filter((g) => g.id !== ROLE_GROUP_UNGROUPED_ID)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt)
      .filter((g) =>
        props.store.roleProfiles().some((r) => resolveRoleGroupIds(r).includes(g.id)),
      );

  const isRoleSelected = (role: RoleProfileDTO): boolean =>
    selectedRoleIds().some(
      (id) =>
        id.toLowerCase() === role.id.toLowerCase() ||
        id.toLowerCase() === role.code.toLowerCase(),
    );

  const toggleRole = (role: RoleProfileDTO) => {
    const cur = selectedRoleIds();
    const exists = cur.some(
      (id) =>
        id.toLowerCase() === role.id.toLowerCase() ||
        id.toLowerCase() === role.code.toLowerCase(),
    );
    if (exists) {
      selectedRoleIds.set(
        cur.filter(
          (id) =>
            id.toLowerCase() !== role.id.toLowerCase() &&
            id.toLowerCase() !== role.code.toLowerCase(),
        ),
      );
    } else {
      selectedRoleIds.set([...cur, role.id]);
    }
  };

  const toggleRoleGroup = (groupId: string) => {
    const groupRoles = props.store
      .roleProfiles()
      .filter((r) => resolveRoleGroupIds(r).includes(groupId));
    if (groupRoles.length === 0) return;
    const allSelected = groupRoles.every((r) => isRoleSelected(r));
    const cur = selectedRoleIds();
    if (allSelected) {
      const removeIds = new Set(groupRoles.map((r) => r.id.toLowerCase()));
      const removeCodes = new Set(groupRoles.map((r) => r.code.toLowerCase()));
      selectedRoleIds.set(
        cur.filter(
          (id) => !removeIds.has(id.toLowerCase()) && !removeCodes.has(id.toLowerCase()),
        ),
      );
    } else {
      const existing = new Set(cur.map((id) => id.toLowerCase()));
      const next = [...cur];
      for (const r of groupRoles) {
        if (!existing.has(r.id.toLowerCase()) && !existing.has(r.code.toLowerCase())) {
          next.push(r.id);
          existing.add(r.id.toLowerCase());
        }
      }
      selectedRoleIds.set(next);
    }
  };

  let wasModalOpen = false;
  effect(() => {
    const isOpen = props.open();
    if (isOpen && !wasModalOpen) {
      modelSel.set(resolveAvailableModel(defaultPreferredModel()));
      projectMode.set("dev");
      nameManuallyEdited.set(false);
      dirBrowserOpen.set(false);
      rolesSectionOpen.set(false);
      selectedRoleIds.set([]);
    }
    wasModalOpen = isOpen;
  });

  // Real local-disk inline directory browser state (cross-platform default dir)
  const dirBrowserOpen = signal(false);
  const browseDir = signal(resolveDefaultBrowseDir(props.store.activeProjects()));
  const browseDirs = signal<LocalDirEntry[]>([]);
  const detectedDrives = signal<string[]>([]);

  effect(() => {
    if (!dirBrowserOpen()) return;
    let cancelled = false;
    void (async () => {
      if (props.store.connectionState() === "connected") {
        try {
          const rpcRes = await props.store.client.callRpc<{ drives?: Array<{ path: string }> }>(
            "fs.listDrives",
            {},
          );
          if (!cancelled && Array.isArray(rpcRes?.drives) && rpcRes.drives.length > 0) {
            detectedDrives.set(rpcRes.drives.map((d) => d.path));
            return;
          }
        } catch {
          // fall through
        }
      }
      const res = await detectLocalDrives(props.store.isDemoMode);
      if (!cancelled) detectedDrives.set(res.drives);
    })();
    return () => {
      cancelled = true;
    };
  });

  effect(() => {
    if (!dirBrowserOpen()) return;
    const dir = browseDir();
    let cancelled = false;
    void (async () => {
      if (props.store.connectionState() === "connected") {
        try {
          const rpcRes = await props.store.client.callRpc<{
            entries?: Array<{ name: string; path: string; kind: string; ext?: string }>;
          }>("fs.listDir", { path: normalizeWinPath(dir) });
          if (!cancelled && Array.isArray(rpcRes?.entries)) {
            browseDirs.set(
              rpcRes.entries
                .filter((e) => e.kind === "dir")
                .map((e) => ({
                  name: e.name,
                  fullPath: e.path,
                  kind: "dir" as const,
                  ext: "",
                })),
            );
            return;
          }
        } catch {
          // fall through
        }
      }
      const res = await listLocalDirectory(dir, props.store.isDemoMode);
      if (cancelled) return;
      browseDirs.set(res.entries.filter((e) => e.kind === "dir"));
    })();
    return () => {
      cancelled = true;
    };
  });

  const openDirBrowser = () => {
    const cleaned = sanitizePastedProjectPath(path());
    const start = cleaned
      ? normalizeWinPath(cleaned)
      : resolveDefaultBrowseDir(props.store.activeProjects());
    browseDir.set(start);
    dirBrowserOpen.update((v) => !v);
  };

  const applySelectedDir = () => {
    const chosen = normalizeWinPath(browseDir());
    path.set(chosen);
    if (!nameManuallyEdited() || !name().trim()) {
      const folderName = extractProjectFolderName(chosen);
      if (folderName) {
        name.set(folderName);
      }
    }
    dirBrowserOpen.set(false);
  };

  const canSubmit = () => name().trim().length > 0;

  const submit = () => {
    if (!name().trim()) return;
    const cleanedPath = sanitizePastedProjectPath(path());
    const enabledRoles = selectedRoleIds().length > 0 ? [...selectedRoleIds()] : null;
    props.store.createProject(name().trim(), cleanedPath, modelSel(), {
      botKind: projectMode(),
      enabledRoles,
    });
    name.set("");
    nameManuallyEdited.set(false);
    path.set("");
    projectMode.set("dev");
    dirBrowserOpen.set(false);
    rolesSectionOpen.set(false);
    selectedRoleIds.set([]);
    props.onClose();
  };

  const handleClose = () => {
    dirBrowserOpen.set(false);
    rolesSectionOpen.set(false);
    props.onClose();
  };

  return (
    <CenteredModal
      open={props.open}
      palette={props.palette}
      width={480}
      cardTestID="modal-new-project-card"
      onCancel={handleClose}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 16,
          paddingVertical: 11,
          borderBottomWidth: 1,
          borderBottomColor: props.palette().lineDefault,
          backgroundColor: props.palette().bgHeader,
        }}
      >
        <Text
          testID="modal-new-project-title"
          style={{ fontFamily: FONT_SANS, fontSize: fs(13), fontWeight: "700", color: props.palette().textPrimary }}
        >
          {t(props.store.locale(), "modal.newProjectTitle")}
        </Text>
        <View
          role="button"
          onPress={handleClose}
          hoverStyle={{ backgroundColor: props.palette().bgHover }}
          style={{ padding: 4, borderRadius: props.palette().radius.sm, cursor: "pointer" }}
        >
          <SolarIcon name="close" size={14} color={props.palette().textSecondary} />
        </View>
      </View>

      <Scroll {...glideScroll()} style={{ flexShrink: 1 }} contentStyle={{ padding: 16, gap: 14 }}>
        {/* 1. Project Name (Required) */}
        <View style={{ gap: 5 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "600", color: props.palette().textSecondary }}>
            {t(props.store.locale(), "modal.newProjectName")}
          </Text>
          <View
            style={{
              backgroundColor: props.palette().bgInput,
              borderWidth: 1,
              borderColor: props.palette().lineSubtle,
              borderRadius: props.palette().radius.sm,
              paddingHorizontal: 10,
              paddingVertical: 6,
            }}
          >
            <Input
              testID="new-proj-name-input"
              value={name()}
              placeholder={t(props.store.locale(), "modal.newProjectNamePlaceholder")}
              onChange={(e) => {
                name.set(e.value);
                nameManuallyEdited.set(e.value.trim().length > 0);
              }}
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(13),
                color: props.palette().textPrimary,
                placeholderColor: props.palette().textFaint,
                minHeight: 20,
                backgroundColor: "transparent",
                borderWidth: 0,
              }}
            />
          </View>
        </View>

        {/* 1b. Project Mode (Code Dev with Git vs Daily Non-Code without Git) */}
        <View style={{ gap: 6 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "600", color: props.palette().textSecondary }}>
            {t(props.store.locale(), "modal.newProjectMode")}
          </Text>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <View
              role="button"
              testID="new-proj-mode-dev"
              accessibilityState={{ selected: projectMode() === "dev" }}
              onPress={() => projectMode.set("dev")}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                flex: 1,
                minWidth: 0,
                paddingHorizontal: 10,
                paddingVertical: 8,
                borderRadius: props.palette().radius.sm,
                borderWidth: 1,
                borderColor:
                  projectMode() === "dev" ? props.palette().accent : props.palette().lineSubtle,
                backgroundColor:
                  projectMode() === "dev" ? props.palette().accentTint : props.palette().bgSurface,
                cursor: "pointer",
                gap: 3,
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(12),
                  fontWeight: "600",
                  color:
                    projectMode() === "dev"
                      ? props.palette().accentText
                      : props.palette().textPrimary,
                }}
              >
                {t(props.store.locale(), "modal.newProjectModeDev")}
              </Text>
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  color: props.palette().textMuted,
                }}
              >
                {t(props.store.locale(), "modal.newProjectModeDevDesc")}
              </Text>
            </View>
            <View
              role="button"
              testID="new-proj-mode-daily"
              accessibilityState={{ selected: projectMode() === "daily" }}
              onPress={() => projectMode.set("daily")}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                flex: 1,
                minWidth: 0,
                paddingHorizontal: 10,
                paddingVertical: 8,
                borderRadius: props.palette().radius.sm,
                borderWidth: 1,
                borderColor:
                  projectMode() === "daily" ? props.palette().accent : props.palette().lineSubtle,
                backgroundColor:
                  projectMode() === "daily" ? props.palette().accentTint : props.palette().bgSurface,
                cursor: "pointer",
                gap: 3,
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(12),
                  fontWeight: "600",
                  color:
                    projectMode() === "daily"
                      ? props.palette().accentText
                      : props.palette().textPrimary,
                }}
              >
                {t(props.store.locale(), "modal.newProjectModeDaily")}
              </Text>
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  color: props.palette().textMuted,
                }}
              >
                {t(props.store.locale(), "modal.newProjectModeDailyDesc")}
              </Text>
            </View>
          </View>
        </View>

        {/* 2. Working Directory (Optional + Browse Button) */}
        <View style={{ gap: 5 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "600", color: props.palette().textSecondary }}>
            {t(props.store.locale(), "modal.newProjectPath")}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <View
              style={{
                flex: 1,
                minWidth: 0,
                backgroundColor: props.palette().bgInput,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
                borderRadius: props.palette().radius.sm,
                paddingHorizontal: 10,
                paddingVertical: 6,
              }}
            >
              <Input
                testID="new-proj-path-input"
                value={path()}
                placeholder={t(props.store.locale(), "modal.newProjectPathPlaceholder")}
                onChange={(e) => {
                  const raw = e.value;
                  const prev = path();
                  const isQuotedOrPasted =
                    raw !== raw.trim() ||
                    raw.startsWith('"') ||
                    raw.startsWith("'") ||
                    raw.endsWith('"') ||
                    raw.endsWith("'") ||
                    Math.abs(raw.length - prev.length) > 2;
                  const nextVal = isQuotedOrPasted ? sanitizePastedProjectPath(raw) : raw;
                  path.set(nextVal);
                  if (!nameManuallyEdited()) {
                    const folderName = extractProjectFolderName(nextVal);
                    if (folderName) name.set(folderName);
                  }
                }}
                onBlur={() => {
                  const cleaned = sanitizePastedProjectPath(path());
                  if (cleaned !== path()) path.set(cleaned);
                  if (!nameManuallyEdited()) {
                    const folderName = extractProjectFolderName(cleaned);
                    if (folderName) name.set(folderName);
                  }
                }}
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(12),
                  color: props.palette().textPrimary,
                  placeholderColor: props.palette().textFaint,
                  minHeight: 20,
                  backgroundColor: "transparent",
                  borderWidth: 0,
                }}
              />
            </View>
            <View
              role="button"
              testID="new-proj-browse-btn"
              onPress={openDirBrowser}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 10,
                paddingVertical: 7,
                borderRadius: props.palette().radius.sm,
                backgroundColor: dirBrowserOpen()
                  ? props.palette().bgActive
                  : props.palette().bgSurface,
                borderWidth: 1,
                borderColor: props.palette().lineDefault,
                cursor: "pointer",
                flexShrink: 0,
              }}
            >
              <SolarIcon name="folder" size={13} color={props.palette().textSecondary} />
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textPrimary }}>
                {t(props.store.locale(), "modal.browseDir")}
              </Text>
            </View>
          </View>

          {/* Inline Real-Disk Folder Browser */}
          <If when={dirBrowserOpen()}>
            <View
              testID="new-proj-dir-browser"
              style={{
                backgroundColor: props.palette().bgSidebar,
                borderWidth: 1,
                borderColor: props.palette().lineDefault,
                borderRadius: props.palette().radius.sm,
                overflow: "hidden",
                gap: 0,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingHorizontal: 8,
                  paddingVertical: 6,
                  backgroundColor: props.palette().bgHeader,
                  borderBottomWidth: 1,
                  borderBottomColor: props.palette().lineSubtle,
                  gap: 6,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                  <View
                    role="button"
                    testID="new-proj-dir-up"
                    onPress={() => {
                      const up = parentWinPath(browseDir());
                      if (up) browseDir.set(up);
                    }}
                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 2,
                      paddingHorizontal: 5,
                      paddingVertical: 2,
                      borderRadius: props.palette().radius.sm,
                      backgroundColor: props.palette().bgSurface,
                      cursor: "pointer",
                    }}
                  >
                    <SolarIcon name="chevron-up" size={11} color={props.palette().textSecondary} />
                    <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textSecondary }}>
                      ..
                    </Text>
                  </View>
                  <Each of={detectedDrives()} key={(d) => d}>
                    {(drv) => (
                      <View
                        role="button"
                        onPress={() => browseDir.set(drv())}
                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                        style={{
                          paddingHorizontal: 6,
                          paddingVertical: 2,
                          borderRadius: props.palette().radius.sm,
                          backgroundColor: props.palette().bgSurface,
                          cursor: "pointer",
                        }}
                      >
                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted }}>
                          {drv()}
                        </Text>
                      </View>
                    )}
                  </Each>
                </View>

                <View
                  role="button"
                  testID="new-proj-dir-select-btn"
                  onPress={applySelectedDir}
                  hoverStyle={{ opacity: 0.9 }}
                  style={{
                    backgroundColor: props.palette().accent,
                    borderRadius: props.palette().radius.sm,
                    paddingHorizontal: 8,
                    paddingVertical: 3,
                    cursor: "pointer",
                  }}
                >
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "600", color: props.palette().accentFg }}>
                    {t(props.store.locale(), "modal.selectCurrentDir")}
                  </Text>
                </View>
              </View>

              <Text
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(11),
                  color: props.palette().textMuted,
                  paddingHorizontal: 10,
                  paddingVertical: 4,
                  borderBottomWidth: 1,
                  borderBottomColor: props.palette().lineSubtle,
                  numberOfLines: 1,
                }}
              >
                {browseDir()}
              </Text>

              <Scroll {...glideScroll()} style={{ maxHeight: 130 }}>
                <Each of={browseDirs()} key={(d) => d.fullPath}>
                  {(d) => (
                    <View
                      role="button"
                      testID={`new-proj-dir-item-${d().name}`}
                      onPress={() => browseDir.set(d().fullPath)}
                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 7,
                        paddingHorizontal: 10,
                        paddingVertical: 5,
                        cursor: "pointer",
                      }}
                    >
                      <SolarIcon name="folder" size={12} color={props.palette().textSecondary} />
                      <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: props.palette().textPrimary }}>
                        {d().name}
                      </Text>
                    </View>
                  )}
                </Each>
              </Scroll>
            </View>
          </If>
        </View>

        {/* 3. Default Model — inline compact ModelPicker popover trigger */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            paddingVertical: 2,
          }}
        >
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "600", color: props.palette().textSecondary, flexShrink: 0 }}>
            {t(props.store.locale(), "modal.newProjectCli")}
          </Text>
          <CompactModelPickerTrigger
            store={props.store}
            palette={props.palette}
            testID="new-proj-model-toggle"
            summaryTestID="new-proj-model-summary"
            panelTestID="new-proj-model-picker-panel"
            idPrefix="newproj"
            hideContextAndFast={false}
            showContext
            closeOnModelSelect
            placement="top"
            selection={modelSel}
            onSelect={(next) => modelSel.set(next)}
          />
        </View>

        {/* 4. Project Roles (Optional, collapsed by default; unchecked => enabledRoles = null) */}
        <View testID="new-proj-roles-section" style={{ gap: 6 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <View
              role="button"
              testID="new-proj-roles-toggle"
              accessibilityState={{ expanded: rolesSectionOpen() }}
              onPress={() => rolesSectionOpen.update((v) => !v)}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                ...HOVER_TRANSITION,
                flex: 1,
                minWidth: 0,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                paddingHorizontal: 10,
                paddingVertical: 7,
                borderRadius: props.palette().radius.sm,
                borderWidth: 1,
                borderColor: rolesSectionOpen()
                  ? props.palette().lineDefault
                  : props.palette().lineSubtle,
                backgroundColor: rolesSectionOpen()
                  ? props.palette().bgHeader
                  : props.palette().bgSurface,
                cursor: "pointer",
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                <SolarIcon
                  name={rolesSectionOpen() ? "chevron-down" : "chevron-right"}
                  size={12}
                  color={props.palette().textSecondary}
                />
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(12),
                    fontWeight: "600",
                    color: props.palette().textSecondary,
                  }}
                >
                  {t(props.store.locale(), "modal.newProjectRoles")}
                </Text>
              </View>
              <Text
                testID="new-proj-roles-summary"
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  fontWeight: selectedRoleIds().length > 0 ? "600" : "400",
                  color:
                    selectedRoleIds().length > 0
                      ? props.palette().accentText
                      : props.palette().textMuted,
                  numberOfLines: 1,
                  flexShrink: 1,
                }}
              >
                {selectedRoleIds().length > 0
                  ? t(props.store.locale(), "modal.newProjectRolesSelected", {
                      count: selectedRoleIds().length,
                    })
                  : t(props.store.locale(), "modal.newProjectRolesUnlimited")}
              </Text>
            </View>

            <If when={selectedRoleIds().length > 0}>
              <View
                role="button"
                testID="new-proj-roles-clear"
                onPress={() => selectedRoleIds.set([])}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{
                  ...HOVER_TRANSITION,
                  paddingHorizontal: 8,
                  paddingVertical: 7,
                  borderRadius: props.palette().radius.sm,
                  borderWidth: 1,
                  borderColor: props.palette().lineSubtle,
                  backgroundColor: props.palette().bgSurface,
                  cursor: "pointer",
                  flexShrink: 0,
                }}
              >
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11),
                    fontWeight: "500",
                    color: props.palette().textSecondary,
                  }}
                >
                  {t(props.store.locale(), "modal.newProjectRolesClear")}
                </Text>
              </View>
            </If>
          </View>

          <If when={rolesSectionOpen()}>
            <View
              testID="new-proj-roles-panel"
              style={{
                backgroundColor: props.palette().bgSidebar,
                borderWidth: 1,
                borderColor: props.palette().lineDefault,
                borderRadius: props.palette().radius.sm,
                padding: 10,
                gap: 8,
              }}
            >
              {/* Top Row: Trackless Group Quick-Select Slicer (Briefing V2 / Role Group Slicer style) */}
              <If when={quickRoleGroups().length > 0}>
                <View
                  testID="new-proj-role-groups-bar"
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    minWidth: 0,
                  }}
                >
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(11),
                      color: props.palette().textFaint,
                      flexShrink: 0,
                    }}
                  >
                    {t(props.store.locale(), "modal.newProjectRolesGroupQuick")}
                  </Text>
                  <Scroll
                    {...glideScroll()}
                    horizontal
                    scrollbar={false}
                    testID="new-proj-role-groups-strip"
                    ref={(el) => {
                      roleGroupSlicerScrollRef = el;
                    }}
                    scrollEventThrottle={16}
                    onLayout={(e) => {
                      const w = e?.bounds?.size?.width ?? 0;
                      if (w > 0) roleGroupSlicerViewportW = w;
                    }}
                    onScroll={(e) => {
                      roleGroupSlicerScrollX = e.offset.x;
                      if (e.size.width > 0) roleGroupSlicerViewportW = e.size.width;
                      if (e.contentSize.width > 0) roleGroupSlicerContentW = e.contentSize.width;
                    }}
                    style={{ flex: 1, minWidth: 0, overflow: "hidden" }}
                    contentStyle={{
                      flexDirection: "row",
                      flexWrap: "nowrap",
                      alignItems: "center",
                      paddingVertical: 1,
                    }}
                  >
                    <View
                      onWheel={handleRoleGroupSlicerWheel}
                      onLayout={(e) => {
                        const w = e?.bounds?.size?.width ?? 0;
                        if (w > 0) roleGroupSlicerContentW = w;
                      }}
                      style={{
                        flexDirection: "row",
                        flexWrap: "nowrap",
                        alignItems: "center",
                        gap: 4,
                      }}
                    >
                      <Each of={quickRoleGroups()} key={(g: RoleGroupDTO) => g.id}>
                        {(grpAcc: () => RoleGroupDTO) => {
                          const allChecked = () => {
                            const grpRoles = props.store
                              .roleProfiles()
                              .filter((r) => resolveRoleGroupIds(r).includes(grpAcc().id));
                            return grpRoles.length > 0 && grpRoles.every((r) => isRoleSelected(r));
                          };
                          return (
                            <View
                              role="button"
                              testID={`new-proj-role-group-${grpAcc().id}`}
                              accessibilityState={{ selected: allChecked() }}
                              onPress={() => toggleRoleGroup(grpAcc().id)}
                              hoverStyle={
                                allChecked()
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
                                paddingVertical: 3.5,
                                borderRadius: props.palette().radius.pill,
                                backgroundColor: allChecked()
                                  ? props.palette().bgFloatingPane
                                  : "transparent",
                                borderWidth: 1,
                                borderColor: allChecked()
                                  ? props.palette().lineDefault
                                  : "transparent",
                                boxShadow: allChecked() ? props.palette().shadowCard : undefined,
                                cursor: "pointer",
                              }}
                            >
                              <Text
                                style={{
                                  fontFamily: FONT_SANS,
                                  fontSize: fs(11),
                                  fontWeight: allChecked() ? "700" : "500",
                                  color: allChecked()
                                    ? props.palette().textPrimary
                                    : props.palette().textSecondary,
                                  numberOfLines: 1,
                                  flexShrink: 0,
                                }}
                              >
                                {grpAcc().name}
                              </Text>
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  </Scroll>
                </View>
              </If>

              {/* Bottom Area: Individual Role Multi-Select Chips (height-capped scroll) */}
              <If when={props.store.roleProfiles().length === 0}>
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11),
                    color: props.palette().textMuted,
                  }}
                >
                  {t(props.store.locale(), "modal.newProjectRolesEmpty")}
                </Text>
              </If>
              <If when={props.store.roleProfiles().length > 0}>
                <Scroll
                  {...glideScroll()}
                  testID="new-proj-roles-list-scroll"
                  style={{ maxHeight: 156 }}
                  contentStyle={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}
                >
                  <Each of={props.store.roleProfiles()} key={(r: RoleProfileDTO) => r.id}>
                    {(roleAcc: () => RoleProfileDTO) => {
                      const checked = () => isRoleSelected(roleAcc());
                      const isRo = () =>
                        resolveRoleToolPolicy(roleAcc()).allowWriteFiles === false;
                      return (
                        <View
                          role="checkbox"
                          testID={`new-proj-role-${roleAcc().code}`}
                          accessibilityState={{ checked: checked() }}
                          onPress={() => toggleRole(roleAcc())}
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
                            borderColor: checked()
                              ? props.palette().accent
                              : props.palette().lineSubtle,
                            backgroundColor: checked()
                              ? props.palette().accentTint
                              : props.palette().bgSurface,
                            cursor: "pointer",
                          }}
                        >
                          <SolarIcon
                            name={checked() ? "check-square" : "square-outline"}
                            size={12}
                            color={
                              checked() ? props.palette().accentText : props.palette().textMuted
                            }
                          />
                          <Text
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(10),
                              fontWeight: "700",
                              color: checked()
                                ? props.palette().accentText
                                : props.palette().textSecondary,
                            }}
                          >
                            {roleAcc().code}
                          </Text>
                          <Text
                            style={{
                              fontFamily: FONT_SANS,
                              fontSize: fs(11),
                              color: props.palette().textPrimary,
                            }}
                          >
                            {roleAcc().name}
                          </Text>
                          <Text
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(9.5),
                              color: isRo()
                                ? props.palette().accentText
                                : props.palette().textFaint,
                            }}
                          >
                            {isRo() ? "ro" : "rw"}
                          </Text>
                        </View>
                      );
                    }}
                  </Each>
                </Scroll>
              </If>
            </View>
          </If>
        </View>
      </Scroll>

      <View
        style={{
          flexDirection: "row",
          justifyContent: "flex-end",
          gap: 10,
          paddingHorizontal: 16,
          paddingVertical: 12,
          borderTopWidth: 1,
          borderTopColor: props.palette().lineSubtle,
        }}
      >
        <View
          role="button"
          testID="modal-new-proj-cancel"
          onPress={handleClose}
          hoverStyle={{ backgroundColor: props.palette().bgHover }}
          style={{
            paddingHorizontal: 12,
            paddingVertical: 7,
            borderRadius: props.palette().radius.sm,
            cursor: "pointer",
          }}
        >
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textSecondary }}>
            {t(props.store.locale(), "common.cancel")}
          </Text>
        </View>
        <View
          role="button"
          testID="new-proj-confirm-btn"
          disabled={!canSubmit()}
          onPress={submit}
          hoverStyle={canSubmit() ? { opacity: 0.9 } : undefined}
          style={{
            backgroundColor: canSubmit() ? props.palette().accent : props.palette().bgSurface,
            borderRadius: props.palette().radius.sm,
            paddingHorizontal: 14,
            paddingVertical: 7,
            cursor: canSubmit() ? "pointer" : "default",
          }}
        >
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(12),
              fontWeight: "600",
              color: canSubmit() ? props.palette().accentFg : props.palette().textMuted,
            }}
          >
            {t(props.store.locale(), "modal.newProjectSubmit")}
          </Text>
        </View>
      </View>
    </CenteredModal>
  );
}

const PROJECT_ACCENT_INDICES = [0, 1, 2, 3, 4, 5] as const;

/**
 * Clean standalone Project Settings Modal (replaces legacy Settings → Bots).
 * Edits: project name, project icon & accent color, working directory, and project system prompt.
 */
export function ProjectSettingsModal(props: {
  projectId: () => string | null;
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  onClose: () => void;
}) {
  const project = () => {
    const pid = props.projectId();
    if (!pid) return null;
    return props.store.projects().find((p) => p.id === pid) ?? null;
  };

  const name = signal("");
  const path = signal("");
  const systemPrompt = signal("");
  const avatarId = signal<BotAvatarId>("bot-01");
  const logoMode = signal<"auto" | "monogram">("auto");
  const accentIndex = signal<number>(0);
  // Project Role Roster state (`null` = unrestricted global role library; string[] = preferred roles)
  const enabledRolesDraft = signal<string[] | null>(null);
  const roleOverridesDraft = signal<Record<string, ProjectRoleOverrideDTO>>({});
  const expandedOverrideRoleId = signal<string | null>(null);
  const overridePrimaryCli = signal<CliDriverId>("claude");
  const overridePrimaryModel = signal("");
  const overridePrimaryThinking = signal<ThinkingLevel>("high");
  const overridePrimaryContext = signal<ContextWindow>("1m");
  const overrideFallbackCli = signal<CliDriverId>("antigravity");
  const overrideFallbackModel = signal("");
  const overrideFallbackThinking = signal<ThinkingLevel>("high");
  const overrideFallbackContext = signal<ContextWindow>("1m");
  const overridePrompt = signal("");
  // Project Release Profiles draft
  const releaseProfilesDraft = signal<ReleaseProfileDTO[]>([]);
  const detectingProfiles = signal(false);
  const detectProfilesMsg = signal<string | null>(null);
  const editingProfileId = signal<string | null>(null);
  const profileIdInput = signal("");
  const profileNameInput = signal("");
  const profileModeInput = signal<ReleaseProfileMode>("agent");
  const profilePreviewOnly = signal(false);
  const profileCmdInput = signal("");
  const profilePromptInput = signal("");

  const dirBrowserOpen = signal(false);
  const browseDir = signal(resolveDefaultBrowseDir(props.store.activeProjects()));
  const browseDirs = signal<LocalDirEntry[]>([]);
  const detectedDrives = signal<string[]>([]);
  const browseLoading = signal(false);
  const browseError = signal("");
  const saving = signal(false);
  const saveError = signal("");

  // Only hydrate form state when the modal opens or switches to a different project.
  // Otherwise, any background `store.projects()` event (agent status/message tick) would
  // wipe out in-progress edits and slam the inline directory browser shut.
  let hydratedProjectId: string | null = null;
  effect(() => {
    const pid = props.projectId();
    if (!pid) {
      hydratedProjectId = null;
      dirBrowserOpen.set(false);
      browseError.set("");
      saveError.set("");
      saving.set(false);
      return;
    }
    if (hydratedProjectId === pid) return;
    const proj = props.store.projects().find((p) => p.id === pid) ?? null;
    if (!proj) return;
    hydratedProjectId = pid;
    name.set(proj.name);
    path.set(proj.path);
    systemPrompt.set(proj.systemPrompt ?? "");
    avatarId.set(proj.avatarId);
    logoMode.set(proj.logoMode ?? "auto");
    accentIndex.set(proj.accentIndex);
    enabledRolesDraft.set(
      Array.isArray(proj.enabledRoles) ? [...proj.enabledRoles] : null,
    );
    roleOverridesDraft.set({ ...(proj.roleOverrides ?? {}) });
    expandedOverrideRoleId.set(null);
    releaseProfilesDraft.set(
      Array.isArray(proj.releaseProfiles) ? proj.releaseProfiles.map((p) => ({ ...p })) : [],
    );
    editingProfileId.set(null);
    dirBrowserOpen.set(false);
    browseError.set("");
    saveError.set("");
    saving.set(false);
  });

  effect(() => {
    if (!dirBrowserOpen()) return;
    let cancelled = false;
    void (async () => {
      if (props.store.connectionState() === "connected") {
        try {
          const rpcRes = await props.store.client.callRpc<{ drives?: Array<{ path: string }> }>(
            "fs.listDrives",
            {},
          );
          if (!cancelled && Array.isArray(rpcRes?.drives) && rpcRes.drives.length > 0) {
            detectedDrives.set(rpcRes.drives.map((d) => d.path));
            return;
          }
        } catch {
          // fall through to local probe
        }
      }
      const res = await detectLocalDrives(props.store.isDemoMode);
      if (!cancelled) detectedDrives.set(res.drives);
    })();
    return () => {
      cancelled = true;
    };
  });

  effect(() => {
    if (!dirBrowserOpen()) return;
    const dir = browseDir();
    let cancelled = false;
    browseLoading.set(true);
    browseError.set("");
    void (async () => {
      const normalized = normalizeWinPath(dir);
      if (props.store.connectionState() === "connected") {
        try {
          const rpcRes = await props.store.client.callRpc<{
            entries?: Array<{ name: string; path: string; kind: string; ext?: string }>;
          }>("fs.listDir", { path: normalized });
          if (!cancelled && Array.isArray(rpcRes?.entries)) {
            browseDirs.set(
              rpcRes.entries
                .filter((e) => e.kind === "dir")
                .map((e) => ({
                  name: e.name,
                  fullPath: e.path,
                  kind: "dir" as const,
                  ext: "",
                })),
            );
            browseLoading.set(false);
            return;
          }
        } catch {
          // fall through to local fs
        }
      }
      const res = await listLocalDirectory(normalized, props.store.isDemoMode);
      if (cancelled) return;
      browseDirs.set(res.entries.filter((e) => e.kind === "dir"));
      if (!res.live && !props.store.isDemoMode && res.entries.length === 0) {
        browseError.set(
          props.store.locale() === "zh"
            ? "无法读取该目录，请切换盘符或返回上级目录"
            : "Unable to read directory. Switch drive or go up.",
        );
      }
      browseLoading.set(false);
    })();
    return () => {
      cancelled = true;
    };
  });

  const openDirBrowser = () => {
    const p = sanitizePastedProjectPath(path());
    const fallback =
      detectedDrives()[0] ?? resolveDefaultBrowseDir(props.store.activeProjects());
    browseDir.set(p ? normalizeWinPath(p) : fallback);
    dirBrowserOpen.update((v) => !v);
  };

  const applySelectedDir = () => {
    const chosen = normalizeWinPath(browseDir());
    path.set(chosen);
    saveError.set("");
    dirBrowserOpen.set(false);
  };

  const previewLogoUrl = () => {
    const proj = project();
    if (!proj || logoMode() === "monogram") return null;
    return proj.logoUrl?.trim() || null;
  };

  const accentColor = () => resolveProjectAccent(accentIndex(), props.themeMode()).color;

  const canSave = () => Boolean(project() && name().trim().length > 0 && !saving());

  const handleSave = async () => {
    const proj = project();
    if (!proj || !name().trim() || saving()) return;
    saving.set(true);
    saveError.set("");
    try {
      const res = await props.store.updateBotProfile(proj.id, {
        name: name().trim(),
        path: path().trim(),
        systemPrompt: systemPrompt(),
        avatarId: avatarId(),
        logoMode: logoMode(),
        accentIndex: accentIndex(),
        enabledRoles: enabledRolesDraft(),
        roleOverrides: roleOverridesDraft(),
        releaseProfiles: releaseProfilesDraft(),
      });
      if (!res.ok) {
        saveError.set(
          res.error ||
            (props.store.locale() === "zh" ? "保存项目设置失败" : "Failed to save project settings"),
        );
        return;
      }
      props.onClose();
    } finally {
      saving.set(false);
    }
  };

  return (
    <CenteredModal
      open={() => Boolean(project())}
      palette={props.palette}
      width={540}
      cardTestID="modal-project-settings-card"
      onCancel={props.onClose}
    >
      {/* Header */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 16,
          paddingVertical: 11,
          borderBottomWidth: 1,
          borderBottomColor: props.palette().lineDefault,
          backgroundColor: props.palette().bgHeader,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
          <SolarIcon name="settings" size={16} color={props.palette().textSecondary} />
          <Text
            testID="modal-project-settings-title"
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(13),
              fontWeight: "700",
              color: props.palette().textPrimary,
              numberOfLines: 1,
            }}
          >
            {t(props.store.locale(), "projectSettings.modalTitle")}
          </Text>
          <If when={project()}>
            {(p) => (
              <Text
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(11),
                  color: props.palette().textMuted,
                  numberOfLines: 1,
                }}
              >
                @{p().handle}
              </Text>
            )}
          </If>
        </View>
        <View
          role="button"
          testID="modal-project-settings-close"
          onPress={props.onClose}
          hoverStyle={{ backgroundColor: props.palette().bgHover }}
          style={{ padding: 4, borderRadius: props.palette().radius.sm, cursor: "pointer" }}
        >
          <SolarIcon name="close" size={14} color={props.palette().textSecondary} />
        </View>
      </View>

      {/* Body */}
      <Scroll {...glideScroll()} style={{ flexShrink: 1, maxHeight: 540 }} contentStyle={{ padding: 16, gap: 14 }}>
        {/* 1. Project Name */}
        <View style={{ gap: 5 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "600", color: props.palette().textSecondary }}>
            {t(props.store.locale(), "projectSettings.nameLabel")}
          </Text>
          <View
            style={{
              backgroundColor: props.palette().bgInput,
              borderWidth: 1,
              borderColor: props.palette().lineSubtle,
              borderRadius: props.palette().radius.sm,
              paddingHorizontal: 10,
              paddingVertical: 6,
            }}
          >
            <Input
              testID="project-settings-name-input"
              value={name()}
              placeholder={t(props.store.locale(), "modal.newProjectNamePlaceholder")}
              onChange={(e) => name.set(e.value)}
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(13),
                color: props.palette().textPrimary,
                placeholderColor: props.palette().textFaint,
                minHeight: 20,
                backgroundColor: "transparent",
                borderWidth: 0,
              }}
            />
          </View>
        </View>

        {/* 2. Icon & Accent Color */}
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "600", color: props.palette().textSecondary }}>
              {t(props.store.locale(), "projectSettings.iconLabel")}
            </Text>
            <If when={Boolean(project()?.logoUrl)}>
              <View
                role="button"
                testID="project-settings-use-auto-logo"
                onPress={() => logoMode.set(logoMode() === "auto" ? "monogram" : "auto")}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 3,
                  borderRadius: props.palette().radius.sm,
                  borderWidth: 1,
                  borderColor: props.palette().lineSubtle,
                  backgroundColor: logoMode() === "auto" ? props.palette().bgActive : props.palette().bgSurface,
                  cursor: "pointer",
                }}
              >
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
                  {logoMode() === "auto"
                    ? t(props.store.locale(), "projectSettings.logoAutoActive")
                    : t(props.store.locale(), "projectSettings.logoUseAuto")}
                </Text>
              </View>
            </If>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
            <View
              style={{
                width: 40,
                height: 40,
                borderRadius: props.palette().radius.md,
                backgroundColor: props.palette().bgSurface,
                borderWidth: 1,
                borderColor: props.palette().lineDefault,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <BotAvatar
                id={avatarId()}
                logoUrl={previewLogoUrl()}
                size={28}
                color={accentColor()}
              />
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              {PROJECT_ACCENT_INDICES.map((idx) => {
                const c = () => resolveProjectAccent(idx, props.themeMode()).color;
                const active = () => accentIndex() === idx;
                return (
                  <View
                    role="button"
                    testID={`project-settings-accent-${idx}`}
                    onPress={() => accentIndex.set(idx)}
                    style={{
                      width: 22,
                      height: 22,
                      borderRadius: props.palette().radius.pill,
                      backgroundColor: c(),
                      borderWidth: active() ? 2 : 1,
                      borderColor: active() ? props.palette().textPrimary : props.palette().lineSubtle,
                      cursor: "pointer",
                    }}
                  />
                );
              })}
            </View>
          </View>

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {BOT_AVATAR_IDS.map((aid) => {
              const active = () => logoMode() === "monogram" && avatarId() === aid;
              return (
                <View
                  role="button"
                  testID={`project-settings-avatar-${aid}`}
                  onPress={() => {
                    avatarId.set(aid);
                    logoMode.set("monogram");
                  }}
                  hoverStyle={{ backgroundColor: props.palette().bgHover }}
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: props.palette().radius.sm,
                    alignItems: "center",
                    justifyContent: "center",
                    borderWidth: 1,
                    borderColor: props.palette().lineSubtle,
                    backgroundColor: active() ? props.palette().bgActive : props.palette().bgSurface,
                    cursor: "pointer",
                  }}
                >
                  <BotAvatar id={aid} size={20} color={accentColor()} />
                </View>
              );
            })}
          </View>
        </View>

        {/* 3. Working Directory */}
        <View style={{ gap: 5 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "600", color: props.palette().textSecondary }}>
            {t(props.store.locale(), "projectSettings.pathLabel")}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <View
              style={{
                flex: 1,
                minWidth: 0,
                backgroundColor: props.palette().bgInput,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
                borderRadius: props.palette().radius.sm,
                paddingHorizontal: 10,
                paddingVertical: 6,
              }}
            >
              <Input
                testID="project-settings-path-input"
                value={path()}
                placeholder={t(props.store.locale(), "modal.newProjectPathPlaceholder")}
                onChange={(e) => {
                  path.set(e.value);
                  saveError.set("");
                }}
                onSubmit={() => {
                  const p = path().trim();
                  if (p && dirBrowserOpen()) {
                    browseDir.set(normalizeWinPath(p));
                  }
                }}
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(12),
                  color: props.palette().textPrimary,
                  placeholderColor: props.palette().textFaint,
                  minHeight: 20,
                  backgroundColor: "transparent",
                  borderWidth: 0,
                }}
              />
            </View>
            <View
              role="button"
              testID="project-settings-browse-dir"
              onPress={openDirBrowser}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 10,
                paddingVertical: 7,
                borderRadius: props.palette().radius.sm,
                backgroundColor: dirBrowserOpen()
                  ? props.palette().bgActive
                  : props.palette().bgSurface,
                borderWidth: 1,
                borderColor: props.palette().lineDefault,
                cursor: "pointer",
                flexShrink: 0,
              }}
            >
              <SolarIcon name="folder" size={14} color={props.palette().textSecondary} />
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textPrimary }}>
                {t(props.store.locale(), "modal.browseDir")}
              </Text>
            </View>
          </View>

          <If when={dirBrowserOpen()}>
            <View
              testID="project-settings-dir-browser"
              style={{
                backgroundColor: props.palette().bgSidebar,
                borderWidth: 1,
                borderColor: props.palette().lineDefault,
                borderRadius: props.palette().radius.sm,
                overflow: "hidden",
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingHorizontal: 8,
                  paddingVertical: 6,
                  backgroundColor: props.palette().bgHeader,
                  borderBottomWidth: 1,
                  borderBottomColor: props.palette().lineSubtle,
                  gap: 6,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 4, flex: 1, minWidth: 0 }}>
                  <View
                    role="button"
                    testID="project-settings-dir-up"
                    disabled={parentWinPath(browseDir()) === null}
                    onPress={() => {
                      const up = parentWinPath(browseDir());
                      if (up) browseDir.set(up);
                    }}
                    hoverStyle={parentWinPath(browseDir()) ? { backgroundColor: props.palette().bgHover } : undefined}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 2,
                      paddingHorizontal: 6,
                      paddingVertical: 2,
                      borderRadius: props.palette().radius.sm,
                      backgroundColor: props.palette().bgSurface,
                      opacity: parentWinPath(browseDir()) ? 1 : 0.45,
                      cursor: parentWinPath(browseDir()) ? "pointer" : "default",
                      flexShrink: 0,
                    }}
                  >
                    <SolarIcon name="chevron-up" size={11} color={props.palette().textSecondary} />
                    <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textSecondary }}>
                      ..
                    </Text>
                  </View>
                  <Each of={detectedDrives()} key={(d) => d}>
                    {(drv) => {
                      const activeDrive = () =>
                        normalizeWinPath(browseDir()).toLowerCase().startsWith(normalizeWinPath(drv()).toLowerCase());
                      return (
                        <View
                          role="button"
                          testID={`project-settings-dir-drive-${drv()[0]?.toLowerCase() ?? drv()}`}
                          onPress={() => browseDir.set(drv())}
                          hoverStyle={{ backgroundColor: props.palette().bgHover }}
                          style={{
                            paddingHorizontal: 6,
                            paddingVertical: 2,
                            borderRadius: props.palette().radius.sm,
                            borderWidth: 1,
                            borderColor: "transparent",
                            backgroundColor: activeDrive()
                              ? props.palette().bgActive
                              : props.palette().bgSurface,
                            cursor: "pointer",
                            flexShrink: 0,
                          }}
                        >
                          <Text
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(11),
                              color: activeDrive()
                                ? props.palette().textPrimary
                                : props.palette().textMuted,
                            }}
                          >
                            {drv()}
                          </Text>
                        </View>
                      );
                    }}
                  </Each>
                </View>
                <View
                  role="button"
                  testID="project-settings-dir-select-btn"
                  onPress={applySelectedDir}
                  hoverStyle={{ opacity: 0.9 }}
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 3,
                    borderRadius: props.palette().radius.sm,
                    backgroundColor: props.palette().accent,
                    cursor: "pointer",
                    flexShrink: 0,
                  }}
                >
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "600", color: props.palette().accentFg }}>
                    {t(props.store.locale(), "modal.selectCurrentDir")}
                  </Text>
                </View>
              </View>

              <Text
                testID="project-settings-dir-current"
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(11),
                  color: props.palette().textMuted,
                  paddingHorizontal: 10,
                  paddingVertical: 4,
                  borderBottomWidth: 1,
                  borderBottomColor: props.palette().lineSubtle,
                  numberOfLines: 1,
                }}
              >
                {browseDir()}
              </Text>

              <Scroll {...glideScroll()} style={{ maxHeight: 140 }} contentStyle={{ paddingVertical: 3 }}>
                <If when={browseError().length > 0}>
                  <Text
                    testID="project-settings-dir-error"
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(11),
                      color: props.palette().red,
                      paddingHorizontal: 10,
                      paddingVertical: 6,
                    }}
                  >
                    {browseError()}
                  </Text>
                </If>
                <If when={!browseLoading() && browseError().length === 0 && browseDirs().length === 0}>
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(11),
                      color: props.palette().textFaint,
                      paddingHorizontal: 10,
                      paddingVertical: 6,
                    }}
                  >
                    {props.store.locale() === "zh" ? "当前目录下无子文件夹" : "No subdirectories"}
                  </Text>
                </If>
                <Each of={browseDirs()} key={(d) => d.fullPath}>
                  {(entry) => (
                    <View
                      role="button"
                      testID={`project-settings-dir-item-${entry().name}`}
                      onPress={() => browseDir.set(entry().fullPath)}
                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 6,
                        paddingHorizontal: 10,
                        paddingVertical: 5,
                        cursor: "pointer",
                      }}
                    >
                      <SolarIcon name="folder" size={12} color={props.palette().textSecondary} />
                      <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textPrimary }}>
                        {entry().name}
                      </Text>
                    </View>
                  )}
                </Each>
              </Scroll>
            </View>
          </If>
          <If when={saveError().length > 0}>
            <Text
              testID="project-settings-save-error"
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(11),
                color: props.palette().red,
              }}
            >
              {saveError()}
            </Text>
          </If>
        </View>

        {/* 4. Project-Specific Prompt */}
        <View style={{ gap: 5 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "600", color: props.palette().textSecondary }}>
            {t(props.store.locale(), "projectSettings.promptLabel")}
          </Text>
          <View
            style={{
              backgroundColor: props.palette().bgInput,
              borderWidth: 1,
              borderColor: props.palette().lineSubtle,
              borderRadius: props.palette().radius.sm,
              paddingHorizontal: 10,
              paddingVertical: 8,
            }}
          >
            <Input
              testID="project-settings-prompt-input"
              multiline
              value={systemPrompt()}
              placeholder={t(props.store.locale(), "projectSettings.promptPlaceholder")}
              onChange={(e) => systemPrompt.set(e.value)}
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(12),
                lineHeight: lh(18),
                color: props.palette().textPrimary,
                placeholderColor: props.palette().textFaint,
                minHeight: 72,
                maxHeight: 160,
                backgroundColor: "transparent",
                borderWidth: 0,
              }}
            />
          </View>
        </View>

        {/* 5. Project Role Roster & Per-Role Overrides */}
        <View testID="project-settings-roster-section" style={{ gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <SolarIcon name="widget" size={13} color={props.palette().accentBar} />
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "600", color: props.palette().textSecondary }}>
                {props.store.locale() === "zh" ? "项目角色装配" : "Project Role Roster"}
              </Text>
            </View>
            <If when={enabledRolesDraft() !== null}>
              <View
                role="button"
                testID="project-roster-reset-all"
                onPress={() => enabledRolesDraft.set(null)}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{
                  paddingHorizontal: 7,
                  paddingVertical: 2,
                  borderRadius: props.palette().radius.sm,
                  borderWidth: 1,
                  borderColor: props.palette().lineSubtle,
                  cursor: "pointer",
                }}
              >
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: props.palette().textMuted }}>
                  {props.store.locale() === "zh" ? "恢复全部启用" : "Enable All"}
                </Text>
              </View>
            </If>
          </View>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
            {props.store.locale() === "zh"
              ? "勾选该项目可派发的角色模板，支持按项目单独覆写首选/备选模型或角色提示词。"
              : "Enable roles for this project and optionally override models or role prompt."}
          </Text>

          <View style={{ gap: 6 }}>
            <Each of={props.store.roleProfiles()} key={(r) => r.id}>
              {(roleAcc) => {
                const isRoleEnabled = () => {
                  const list = enabledRolesDraft();
                  if (list === null) return true;
                  const r = roleAcc();
                  return list.some(
                    (x) => x.toLowerCase() === r.id.toLowerCase() || x.toLowerCase() === r.code.toLowerCase(),
                  );
                };
                const currentOverride = () => roleOverridesDraft()[roleAcc().id] ?? null;
                const isOverridden = () => Boolean(currentOverride());
                const isExpanded = () => expandedOverrideRoleId() === roleAcc().id;

                const toggleRole = () => {
                  const allIds = props.store.roleProfiles().map((p) => p.id);
                  const r = roleAcc();
                  const cur = enabledRolesDraft();
                  if (cur === null) {
                    enabledRolesDraft.set(allIds.filter((id) => id !== r.id));
                  } else if (isRoleEnabled()) {
                    enabledRolesDraft.set(
                      cur.filter(
                        (x) =>
                          x.toLowerCase() !== r.id.toLowerCase() &&
                          x.toLowerCase() !== r.code.toLowerCase(),
                      ),
                    );
                  } else {
                    enabledRolesDraft.set([...cur, r.id]);
                  }
                };

                const openOverridePanel = () => {
                  const r: RoleProfileDTO = roleAcc();
                  if (expandedOverrideRoleId() === r.id) {
                    expandedOverrideRoleId.set(null);
                    return;
                  }
                  const ov = roleOverridesDraft()[r.id];
                  const pmCli = ov?.primaryModel?.cli ?? r.primaryModel.cli;
                  const fmCli = ov?.fallbackModel?.cli ?? r.fallbackModel?.cli ?? "antigravity";
                  overridePrimaryCli.set(pmCli);
                  overridePrimaryModel.set(ov?.primaryModel?.modelId ?? "");
                  overridePrimaryThinking.set(ov?.primaryModel?.thinking ?? r.primaryModel.thinking);
                  overridePrimaryContext.set(
                    ov?.primaryModel?.context ??
                      r.primaryModel.context ??
                      props.store.providerById(pmCli).defaultContext,
                  );
                  overrideFallbackCli.set(fmCli);
                  overrideFallbackModel.set(ov?.fallbackModel?.modelId ?? "");
                  overrideFallbackThinking.set(
                    ov?.fallbackModel?.thinking ?? r.fallbackModel?.thinking ?? "high",
                  );
                  overrideFallbackContext.set(
                    ov?.fallbackModel?.context ??
                      r.fallbackModel?.context ??
                      props.store.providerById(fmCli).defaultContext,
                  );
                  overridePrompt.set(ov?.rolePrompt ?? "");
                  expandedOverrideRoleId.set(r.id);
                };

                const applyOverride = () => {
                  const r = roleAcc();
                  const pmId = overridePrimaryModel().trim();
                  const fmId = overrideFallbackModel().trim();
                  const pr = overridePrompt().trim();
                  const nextOv: ProjectRoleOverrideDTO = {};
                  if (pmId) {
                    const pm: RoleModelTargetDTO = {
                      cli: overridePrimaryCli(),
                      modelId: pmId,
                      thinking: overridePrimaryThinking(),
                      context: overridePrimaryContext(),
                    };
                    nextOv.primaryModel = pm;
                  }
                  if (fmId) {
                    const fm: RoleModelTargetDTO = {
                      cli: overrideFallbackCli(),
                      modelId: fmId,
                      thinking: overrideFallbackThinking(),
                      context: overrideFallbackContext(),
                    };
                    nextOv.fallbackModel = fm;
                  }
                  if (pr) {
                    nextOv.rolePrompt = pr;
                  }
                  roleOverridesDraft.update((prev) => {
                    const copy = { ...prev };
                    if (Object.keys(nextOv).length === 0) {
                      delete copy[r.id];
                    } else {
                      copy[r.id] = nextOv;
                    }
                    return copy;
                  });
                  expandedOverrideRoleId.set(null);
                };

                const clearOverride = () => {
                  const r = roleAcc();
                  roleOverridesDraft.update((prev) => {
                    const copy = { ...prev };
                    delete copy[r.id];
                    return copy;
                  });
                  expandedOverrideRoleId.set(null);
                };

                return (
                  <View
                    testID={`project-roster-item-${roleAcc().code}`}
                    style={{
                      borderRadius: props.palette().radius.sm,
                      borderWidth: 1,
                      borderColor: isOverridden()
                        ? props.palette().accentBar
                        : props.palette().lineSubtle,
                      backgroundColor: props.palette().bgSurface,
                      padding: 8,
                      gap: 6,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <View
                        role="button"
                        testID={`project-role-toggle-${roleAcc().code}`}
                        onPress={toggleRole}
                        style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0, cursor: "pointer" }}
                      >
                        <SolarIcon
                          name={isRoleEnabled() ? "check-square" : "square-outline"}
                          size={15}
                          color={
                            isRoleEnabled()
                              ? props.palette().accentBar
                              : props.palette().textMuted
                          }
                        />
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(11),
                            fontWeight: "700",
                            color: isRoleEnabled()
                              ? props.palette().textPrimary
                              : props.palette().textMuted,
                          }}
                        >
                          {roleAcc().code}
                        </Text>
                        <Text
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(11),
                            color: props.palette().textSecondary,
                            numberOfLines: 1,
                            flexShrink: 1,
                          }}
                        >
                          {roleAcc().name}
                        </Text>
                        <Text
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(10),
                            color: props.palette().textFaint,
                          }}
                        >
                          {(() => {
                            const gids = resolveRoleGroupIds(roleAcc());
                            if (gids.length === 0) return t(props.store.locale(), "orchestration.groupUngrouped");
                            return gids
                              .map((gid) => props.store.roleGroups().find((g) => g.id === gid)?.name ?? gid)
                              .join(" / ");
                          })()}
                        </Text>
                        <If when={isOverridden()}>
                          <View
                            style={{
                              paddingHorizontal: 5,
                              paddingVertical: 1,
                              borderRadius: props.palette().radius.sm,
                              backgroundColor: props.palette().accentTint,
                            }}
                          >
                            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: props.palette().textPrimary }}>
                              {props.store.locale() === "zh" ? "已覆写" : "Override"}
                            </Text>
                          </View>
                        </If>
                      </View>
                      <View
                        role="button"
                        testID={`project-role-override-btn-${roleAcc().code}`}
                        onPress={openOverridePanel}
                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 3,
                          paddingHorizontal: 6,
                          paddingVertical: 2,
                          borderRadius: props.palette().radius.sm,
                          borderWidth: 1,
                          borderColor: props.palette().lineSubtle,
                          cursor: "pointer",
                        }}
                      >
                        <SolarIcon name="settings" size={11} color={props.palette().textSecondary} />
                        <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: props.palette().textSecondary }}>
                          {props.store.locale() === "zh" ? "覆写" : "Override"}
                        </Text>
                      </View>
                    </View>

                    <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: props.palette().textMuted }}>
                      {(() => {
                        const ov = currentOverride();
                        const pm = ov?.primaryModel ?? roleAcc().primaryModel;
                        const fm = ov?.fallbackModel !== undefined ? ov.fallbackModel : roleAcc().fallbackModel;
                        const fmt = (target: RoleModelTargetDTO) => {
                          const prov = props.store.settings().providers.find((p) => p.id === target.cli);
                          const label = prov?.models.find((m) => m.id === target.modelId)?.label;
                          return formatModelSelectionSummary({
                            modelLabel: label,
                            modelId: target.modelId,
                            fallbackName: CLI_DISPLAY_NAME[target.cli] ?? target.cli,
                            thinking: target.thinking,
                            context: target.context,
                            includeContext: Boolean(target.context),
                          });
                        };
                        return `${fmt(pm)}${fm ? ` → ${fmt(fm)}` : ""}`;
                      })()}
                    </Text>

                    <If when={isExpanded()}>
                      <View
                        testID={`project-role-override-panel-${roleAcc().code}`}
                        style={{
                          paddingTop: 6,
                          borderTopWidth: 1,
                          borderTopColor: props.palette().lineSubtle,
                          gap: 6,
                        }}
                      >
                        {/* Primary Model Override — inline compact ModelPicker trigger */}
                        <View
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                          }}
                        >
                          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted, flexShrink: 0 }}>
                            {props.store.locale() === "zh" ? "首选模型" : "Primary model"}
                          </Text>
                          <CompactModelPickerTrigger
                            store={props.store}
                            palette={props.palette}
                            testID={`project-role-override-primary-${roleAcc().code}`}
                            idPrefix={`proj-ov-primary-${roleAcc().code}`}
                            panelTestID={`project-role-override-primary-panel-${roleAcc().code}`}
                            muted={() => !overridePrimaryModel().trim()}
                            prefixTag={() =>
                              !overridePrimaryModel().trim()
                                ? props.store.locale() === "zh"
                                  ? "继承"
                                  : "Inherit"
                                : null
                            }
                            showClear={() => Boolean(overridePrimaryModel().trim())}
                            onClear={() => {
                              overridePrimaryModel.set("");
                              overridePrimaryCli.set(roleAcc().primaryModel.cli);
                              overridePrimaryThinking.set(roleAcc().primaryModel.thinking);
                              overridePrimaryContext.set(
                                roleAcc().primaryModel.context ??
                                  props.store.providerById(roleAcc().primaryModel.cli).defaultContext,
                              );
                            }}
                            clearTestID={`project-role-override-primary-clear-${roleAcc().code}`}
                            clearA11y={() =>
                              props.store.locale() === "zh" ? "恢复继承全局首选模型" : "Reset primary model override"
                            }
                            selection={() => {
                              const hasCustom = Boolean(overridePrimaryModel().trim());
                              const cli = hasCustom ? overridePrimaryCli() : roleAcc().primaryModel.cli;
                              const modelId = hasCustom
                                ? overridePrimaryModel().trim()
                                : roleAcc().primaryModel.modelId;
                              const thinking = hasCustom
                                ? overridePrimaryThinking()
                                : roleAcc().primaryModel.thinking;
                              const prov = props.store.providerById(cli);
                              const context = hasCustom
                                ? overridePrimaryContext()
                                : (roleAcc().primaryModel.context ?? prov.defaultContext);
                              return {
                                cli,
                                modelId,
                                thinking,
                                context,
                                fast: prov.defaultFast,
                              };
                            }}
                            onSelect={(next) => {
                              overridePrimaryCli.set(next.cli);
                              overridePrimaryModel.set(next.modelId);
                              overridePrimaryThinking.set(next.thinking);
                              overridePrimaryContext.set(next.context);
                            }}
                          />
                        </View>

                        {/* Fallback Model Override — inline compact ModelPicker trigger */}
                        <View
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                          }}
                        >
                          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted, flexShrink: 0 }}>
                            {props.store.locale() === "zh" ? "备选模型" : "Fallback model"}
                          </Text>
                          <CompactModelPickerTrigger
                            store={props.store}
                            palette={props.palette}
                            testID={`project-role-override-fallback-${roleAcc().code}`}
                            idPrefix={`proj-ov-fallback-${roleAcc().code}`}
                            panelTestID={`project-role-override-fallback-panel-${roleAcc().code}`}
                            muted={() => !overrideFallbackModel().trim()}
                            prefixTag={() =>
                              !overrideFallbackModel().trim()
                                ? props.store.locale() === "zh"
                                  ? "继承"
                                  : "Inherit"
                                : null
                            }
                            showClear={() => Boolean(overrideFallbackModel().trim())}
                            onClear={() => {
                              const fbCli = roleAcc().fallbackModel?.cli ?? "antigravity";
                              overrideFallbackModel.set("");
                              overrideFallbackCli.set(fbCli);
                              overrideFallbackThinking.set(roleAcc().fallbackModel?.thinking ?? "high");
                              overrideFallbackContext.set(
                                roleAcc().fallbackModel?.context ??
                                  props.store.providerById(fbCli).defaultContext,
                              );
                            }}
                            clearTestID={`project-role-override-fallback-clear-${roleAcc().code}`}
                            clearA11y={() =>
                              props.store.locale() === "zh" ? "恢复继承全局备选模型" : "Reset fallback model override"
                            }
                            selection={() => {
                              const hasCustom = Boolean(overrideFallbackModel().trim());
                              const cli = hasCustom
                                ? overrideFallbackCli()
                                : (roleAcc().fallbackModel?.cli ?? "antigravity");
                              const prov = props.store.providerById(cli);
                              const modelId = hasCustom
                                ? overrideFallbackModel().trim()
                                : (roleAcc().fallbackModel?.modelId ?? prov.defaultModelId);
                              const thinking = hasCustom
                                ? overrideFallbackThinking()
                                : (roleAcc().fallbackModel?.thinking ?? prov.defaultThinking);
                              const context = hasCustom
                                ? overrideFallbackContext()
                                : (roleAcc().fallbackModel?.context ?? prov.defaultContext);
                              return {
                                cli,
                                modelId,
                                thinking,
                                context,
                                fast: prov.defaultFast,
                              };
                            }}
                            onSelect={(next) => {
                              overrideFallbackCli.set(next.cli);
                              overrideFallbackModel.set(next.modelId);
                              overrideFallbackThinking.set(next.thinking);
                              overrideFallbackContext.set(next.context);
                            }}
                          />
                        </View>

                        {/* Role Prompt Override */}
                        <View style={{ gap: 3 }}>
                          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: props.palette().textMuted }}>
                            {props.store.locale() === "zh"
                              ? "覆写角色提示词（留空继承全局）"
                              : "Override role prompt (blank = inherit global)"}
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
                              testID={`project-role-override-prompt-${roleAcc().code}`}
                              multiline
                              value={overridePrompt()}
                              placeholder={roleAcc().rolePrompt}
                              onChange={(e) => overridePrompt.set(e.value)}
                              style={{
                                fontFamily: FONT_SANS,
                                fontSize: fs(11),
                                color: props.palette().textPrimary,
                                placeholderColor: props.palette().textFaint,
                                minHeight: 40,
                                maxHeight: 90,
                                borderWidth: 0,
                              }}
                            />
                          </View>
                        </View>

                        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 6 }}>
                          <If when={isOverridden()}>
                            <View
                              role="button"
                              testID={`project-role-clear-override-${roleAcc().code}`}
                              onPress={clearOverride}
                              style={{
                                paddingHorizontal: 8,
                                paddingVertical: 3,
                                borderRadius: props.palette().radius.sm,
                                borderWidth: 1,
                                borderColor: props.palette().lineSubtle,
                                cursor: "pointer",
                              }}
                            >
                              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: props.palette().red }}>
                                {props.store.locale() === "zh" ? "清除覆写" : "Clear"}
                              </Text>
                            </View>
                          </If>
                          <View
                            role="button"
                            testID={`project-role-apply-override-${roleAcc().code}`}
                            onPress={applyOverride}
                            style={{
                              paddingHorizontal: 10,
                              paddingVertical: 3,
                              borderRadius: props.palette().radius.sm,
                              backgroundColor: props.palette().accent,
                              cursor: "pointer",
                            }}
                          >
                            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), fontWeight: "600", color: props.palette().accentFg }}>
                              {props.store.locale() === "zh" ? "应用覆写" : "Apply"}
                            </Text>
                          </View>
                        </View>
                      </View>
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        </View>

        {/* 6. Project Release Profiles / Channels */}
        <View testID="project-settings-release-profiles-section" style={{ gap: 7 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <SolarIcon name="box" size={13} color={props.palette().accentBar} />
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "600", color: props.palette().textSecondary }}>
                {props.store.locale() === "zh" ? "项目发版方案" : "Release Profiles"}
              </Text>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <View
                role="button"
                testID="project-release-profile-detect-btn"
                onPress={() => {
                  const proj = project();
                  if (!proj || detectingProfiles()) return;
                  detectingProfiles.set(true);
                  detectProfilesMsg.set(null);
                  void props.store
                    .detectProjectReleaseProfiles(proj.id)
                    .then((res) => {
                      if (res.profiles.length > 0) {
                        releaseProfilesDraft.set(res.profiles.map((p) => ({ ...p })));
                      }
                      const loc = props.store.locale();
                      if (res.created) {
                        detectProfilesMsg.set(
                          t(loc, "projectSettings.detectProfilesCreated", { count: res.profiles.length }),
                        );
                      } else if (res.existed) {
                        detectProfilesMsg.set(
                          t(loc, "projectSettings.detectProfilesExisted", { count: res.profiles.length }),
                        );
                      } else {
                        detectProfilesMsg.set(t(loc, "projectSettings.detectProfilesNone"));
                      }
                    })
                    .catch((err) => {
                      detectProfilesMsg.set(err instanceof Error ? err.message : String(err));
                    })
                    .finally(() => {
                      detectingProfiles.set(false);
                    });
                }}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 3,
                  paddingHorizontal: 7,
                  paddingVertical: 2,
                  borderRadius: props.palette().radius.sm,
                  borderWidth: 1,
                  borderColor: props.palette().lineSubtle,
                  opacity: detectingProfiles() ? 0.6 : 1,
                  cursor: detectingProfiles() ? "default" : "pointer",
                }}
              >
                <SolarIcon name="refresh" size={11} color={props.palette().textSecondary} />
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: props.palette().textSecondary }}>
                  {t(props.store.locale(), "projectSettings.detectProfiles")}
                </Text>
              </View>
              <View
                role="button"
                testID="project-release-profile-add-btn"
                onPress={() => {
                  const idx = releaseProfilesDraft().length + 1;
                  editingProfileId.set("__new__");
                  profileIdInput.set(`channel-${idx}`);
                  profileNameInput.set(props.store.locale() === "zh" ? `通道 ${idx}` : `Channel ${idx}`);
                  profileModeInput.set("agent");
                  profilePreviewOnly.set(false);
                  profileCmdInput.set("");
                  profilePromptInput.set("");
                }}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 3,
                  paddingHorizontal: 7,
                  paddingVertical: 2,
                  borderRadius: props.palette().radius.sm,
                  borderWidth: 1,
                  borderColor: props.palette().lineSubtle,
                  cursor: "pointer",
                }}
              >
                <SolarIcon name="plus" size={11} color={props.palette().accentText} />
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: props.palette().accentText }}>
                  {props.store.locale() === "zh" ? "新增通道" : "Add Profile"}
                </Text>
              </View>
            </View>
          </View>
          <If when={Boolean(detectProfilesMsg())}>
            <Text
              testID="project-release-profile-detect-msg"
              style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().accentText }}
            >
              {detectProfilesMsg()!}
            </Text>
          </If>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
            {props.store.locale() === "zh"
              ? "配置 Agent 驱动、后台脚本或里程碑归档通道（按通道独立记录水位线）；留空且无便携脚本时待发版按钮显示「里程碑归档」。"
              : "Configure agent-driven, script, or milestone release channels with per-channel watermarks."}
          </Text>

          <If when={releaseProfilesDraft().length === 0}>
            <View
              testID="project-release-profiles-empty"
              style={{
                borderRadius: props.palette().radius.sm,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
                backgroundColor: props.palette().bgSurface,
                paddingHorizontal: 9,
                paddingVertical: 7,
              }}
            >
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
                {project()?.hasPortablePackager
                  ? props.store.locale() === "zh"
                    ? "当前使用默认便携版通道（检测到 scripts/package-portable.ps1），也可新增自定义通道覆盖。"
                    : "Using default portable packager channel (scripts/package-portable.ps1 detected)."
                  : props.store.locale() === "zh"
                    ? "未配置发版通道 — 待发版区将显示「里程碑归档」。"
                    : "No release profiles — Pending Release shows Milestone Archive."}
              </Text>
            </View>
          </If>

          <View style={{ gap: 6 }}>
            <Each of={releaseProfilesDraft()} key={(p) => p.id}>
              {(profAcc) => {
                const prof = () => profAcc();
                const modeLabel = () => {
                  const m = prof().mode;
                  if (m === "agent") return "Agent 驱动";
                  if (m === "milestone") return "里程碑归档";
                  return "脚本打包";
                };
                return (
                  <View
                    testID={`project-release-profile-item-${prof().id}`}
                    style={{
                      borderRadius: props.palette().radius.sm,
                      borderWidth: 1,
                      borderColor: props.palette().lineSubtle,
                      backgroundColor: props.palette().bgSurface,
                      padding: 8,
                      gap: 4,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                        <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: props.palette().textPrimary }}>
                          {prof().name}
                        </Text>
                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: props.palette().textMuted }}>
                          {prof().id}
                        </Text>
                        <View
                          style={{
                            paddingHorizontal: 5,
                            paddingVertical: 1,
                            borderRadius: props.palette().radius.sm,
                            backgroundColor: props.palette().accentTint,
                          }}
                        >
                          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(9.5), color: props.palette().accentText }}>
                            {modeLabel()}
                          </Text>
                        </View>
                        <If when={Boolean(prof().lastReleaseCommit)}>
                          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(9.5), color: props.palette().textFaint }}>
                            {`@${prof().lastReleaseCommit!.slice(0, 7)}`}
                          </Text>
                        </If>
                      </View>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                        <View
                          role="button"
                          testID={`project-release-profile-edit-${prof().id}`}
                          onPress={() => {
                            const p = prof();
                            editingProfileId.set(p.id);
                            profileIdInput.set(p.id);
                            profileNameInput.set(p.name);
                            profileModeInput.set(p.mode);
                            profilePreviewOnly.set(p.settlesCards === false || p.kind === "preview");
                            profileCmdInput.set(p.packageCmd ?? "");
                            profilePromptInput.set(p.releasePrompt ?? "");
                          }}
                          hoverStyle={{ backgroundColor: props.palette().bgHover }}
                          style={{
                            paddingHorizontal: 6,
                            paddingVertical: 2,
                            borderRadius: props.palette().radius.sm,
                            borderWidth: 1,
                            borderColor: props.palette().lineSubtle,
                            cursor: "pointer",
                          }}
                        >
                          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: props.palette().textSecondary }}>
                            {props.store.locale() === "zh" ? "编辑" : "Edit"}
                          </Text>
                        </View>
                        <View
                          role="button"
                          testID={`project-release-profile-delete-${prof().id}`}
                          onPress={() => {
                            const targetId = prof().id;
                            releaseProfilesDraft.update((list) => list.filter((x) => x.id !== targetId));
                            if (editingProfileId() === targetId) editingProfileId.set(null);
                          }}
                          hoverStyle={{ backgroundColor: props.palette().bgHover }}
                          style={{
                            paddingHorizontal: 5,
                            paddingVertical: 2,
                            borderRadius: props.palette().radius.sm,
                            cursor: "pointer",
                          }}
                        >
                          <SolarIcon name="trash" size={12} color={props.palette().redText} />
                        </View>
                      </View>
                    </View>
                  </View>
                );
              }}
            </Each>
          </View>

          <If when={editingProfileId() !== null}>
            <View
              testID="project-release-profile-editor"
              style={{
                borderRadius: props.palette().radius.sm,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
                backgroundColor: props.palette().bgSurface,
                boxShadow: props.palette().shadowCard,
                padding: 9,
                gap: 7,
              }}
            >
              <View style={{ flexDirection: "row", gap: 6 }}>
                <View style={{ flex: 1, gap: 3 }}>
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: props.palette().textMuted }}>
                    通道 ID
                  </Text>
                  <View style={{ backgroundColor: props.palette().bgInput, borderWidth: 1, borderColor: props.palette().lineSubtle, borderRadius: props.palette().radius.sm, paddingHorizontal: 7, paddingVertical: 4 }}>
                    <Input
                      testID="project-release-profile-id-input"
                      value={profileIdInput()}
                      placeholder="local / public / portable"
                      onChange={(e) => profileIdInput.set(e.value)}
                      style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textPrimary, placeholderColor: props.palette().textFaint, minHeight: 16, borderWidth: 0 }}
                    />
                  </View>
                </View>
                <View style={{ flex: 1, gap: 3 }}>
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: props.palette().textMuted }}>
                    通道名称
                  </Text>
                  <View style={{ backgroundColor: props.palette().bgInput, borderWidth: 1, borderColor: props.palette().lineSubtle, borderRadius: props.palette().radius.sm, paddingHorizontal: 7, paddingVertical: 4 }}>
                    <Input
                      testID="project-release-profile-name-input"
                      value={profileNameInput()}
                      placeholder="本地便携版 / 公开版"
                      onChange={(e) => profileNameInput.set(e.value)}
                      style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary, placeholderColor: props.palette().textFaint, minHeight: 16, borderWidth: 0 }}
                    />
                  </View>
                </View>
              </View>

              <View style={{ gap: 3 }}>
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: props.palette().textMuted }}>
                  发版模式
                </Text>
                <View style={{ flexDirection: "row", gap: 5 }}>
                  {(
                    [
                      { id: "agent", label: "Agent 驱动 (RELEASE)" },
                      { id: "script", label: "后台脚本打包" },
                      { id: "milestone", label: "里程碑归档" },
                    ] as const
                  ).map((opt) => (
                    <View
                      role="button"
                      testID={`project-release-profile-mode-${opt.id}`}
                      onPress={() => profileModeInput.set(opt.id)}
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 3,
                        borderRadius: props.palette().radius.sm,
                        borderWidth: 1,
                        borderColor:
                          profileModeInput() === opt.id
                            ? props.palette().accentBar
                            : props.palette().lineSubtle,
                        backgroundColor:
                          profileModeInput() === opt.id
                            ? props.palette().accentTint
                            : "transparent",
                        cursor: "pointer",
                      }}
                    >
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(10.5),
                          color:
                            profileModeInput() === opt.id
                              ? props.palette().textPrimary
                              : props.palette().textSecondary,
                        }}
                      >
                        {opt.label}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>

              <If when={profileModeInput() !== "milestone"}>
                <View style={{ gap: 3 }}>
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: props.palette().textMuted }}>
                    通道性质
                  </Text>
                  <View style={{ flexDirection: "row", gap: 5 }}>
                    {(
                      [
                        { preview: false, label: "正式发布（核销待发版卡）" },
                        { preview: true, label: "DEV 预览打包（不核销）" },
                      ] as const
                    ).map((opt) => (
                      <View
                        role="button"
                        testID={`project-release-profile-kind-${opt.preview ? "preview" : "release"}`}
                        onPress={() => profilePreviewOnly.set(opt.preview)}
                        style={{
                          paddingHorizontal: 8,
                          paddingVertical: 3,
                          borderRadius: props.palette().radius.sm,
                          borderWidth: 1,
                          borderColor:
                            profilePreviewOnly() === opt.preview
                              ? props.palette().accentBar
                              : props.palette().lineSubtle,
                          backgroundColor:
                            profilePreviewOnly() === opt.preview
                              ? props.palette().accentTint
                              : "transparent",
                          cursor: "pointer",
                        }}
                      >
                        <Text
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(10.5),
                            color:
                              profilePreviewOnly() === opt.preview
                                ? props.palette().textPrimary
                                : props.palette().textSecondary,
                          }}
                        >
                          {opt.label}
                        </Text>
                      </View>
                    ))}
                  </View>
                </View>

                <View style={{ gap: 3 }}>
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: props.palette().textMuted }}>
                    打包命令（可选）
                  </Text>
                  <View style={{ backgroundColor: props.palette().bgInput, borderWidth: 1, borderColor: props.palette().lineSubtle, borderRadius: props.palette().radius.sm, paddingHorizontal: 7, paddingVertical: 4 }}>
                    <Input
                      testID="project-release-profile-cmd-input"
                      value={profileCmdInput()}
                      placeholder="& './scripts/package-portable.ps1' -Ready"
                      onChange={(e) => profileCmdInput.set(e.value)}
                      style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textPrimary, placeholderColor: props.palette().textFaint, minHeight: 16, borderWidth: 0 }}
                    />
                  </View>
                </View>
              </If>

              <If when={profileModeInput() === "agent"}>
                <View style={{ gap: 3 }}>
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: props.palette().textMuted }}>
                    RELEASE Agent 发版流程指令（可选）
                  </Text>
                  <View style={{ backgroundColor: props.palette().bgInput, borderWidth: 1, borderColor: props.palette().lineSubtle, borderRadius: props.palette().radius.sm, paddingHorizontal: 7, paddingVertical: 4 }}>
                    <Input
                      testID="project-release-profile-prompt-input"
                      multiline
                      value={profilePromptInput()}
                      placeholder="例如：运行无头构建脚本、校验产物与版本号并汇报发版摘要"
                      onChange={(e) => profilePromptInput.set(e.value)}
                      style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary, placeholderColor: props.palette().textFaint, minHeight: 36, maxHeight: 80, borderWidth: 0 }}
                    />
                  </View>
                </View>
              </If>

              <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 6 }}>
                <View
                  role="button"
                  testID="project-release-profile-cancel-btn"
                  onPress={() => editingProfileId.set(null)}
                  style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: props.palette().radius.sm, borderWidth: 1, borderColor: props.palette().lineSubtle, cursor: "pointer" }}
                >
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: props.palette().textSecondary }}>
                    取消
                  </Text>
                </View>
                <View
                  role="button"
                  testID="project-release-profile-apply-btn"
                  onPress={() => {
                    const cleanName = profileNameInput().trim();
                    const cleanId =
                      profileIdInput()
                        .trim()
                        .toLowerCase()
                        .replace(/[^a-z0-9_-]+/g, "-")
                        .replace(/^-+|-+$/g, "") ||
                      `channel-${releaseProfilesDraft().length + 1}`;
                    if (!cleanName) return;
                    const editingKey = editingProfileId();
                    releaseProfilesDraft.update((list) => {
                      const prevItem =
                        editingKey && editingKey !== "__new__"
                          ? list.find((x) => x.id === editingKey)
                          : null;
                      const isPrev = profileModeInput() !== "milestone" && profilePreviewOnly();
                      const nextItem: ReleaseProfileDTO = {
                        id: cleanId,
                        name: cleanName,
                        mode: profileModeInput(),
                        kind: isPrev ? "preview" : "release",
                        settlesCards: !isPrev,
                        packageCmd: profileCmdInput().trim() || null,
                        releasePrompt: profilePromptInput().trim() || null,
                        lastReleaseCommit: prevItem?.lastReleaseCommit ?? null,
                      };
                      const withoutOld = list.filter(
                        (x) => x.id !== editingKey && x.id.toLowerCase() !== cleanId.toLowerCase(),
                      );
                      return [...withoutOld, nextItem];
                    });
                    editingProfileId.set(null);
                  }}
                  style={{ paddingHorizontal: 10, paddingVertical: 3, borderRadius: props.palette().radius.sm, backgroundColor: props.palette().accent, cursor: "pointer" }}
                >
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), fontWeight: "600", color: props.palette().accentFg }}>
                    确认
                  </Text>
                </View>
              </View>
            </View>
          </If>
        </View>
      </Scroll>

      {/* Footer */}
      <View
        style={{
          flexDirection: "row",
          justifyContent: "flex-end",
          gap: 10,
          paddingHorizontal: 16,
          paddingVertical: 12,
          borderTopWidth: 1,
          borderTopColor: props.palette().lineSubtle,
        }}
      >
        <View
          role="button"
          testID="modal-project-settings-cancel"
          onPress={props.onClose}
          hoverStyle={{ backgroundColor: props.palette().bgHover }}
          style={{
            paddingHorizontal: 12,
            paddingVertical: 7,
            borderRadius: props.palette().radius.sm,
            cursor: "pointer",
          }}
        >
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textSecondary }}>
            {t(props.store.locale(), "common.cancel")}
          </Text>
        </View>
        <View
          role="button"
          testID="modal-project-settings-save"
          disabled={!canSave()}
          onPress={() => void handleSave()}
          hoverStyle={canSave() ? { opacity: 0.9 } : undefined}
          style={{
            backgroundColor: canSave() ? props.palette().accent : props.palette().bgSurface,
            borderRadius: props.palette().radius.sm,
            paddingHorizontal: 14,
            paddingVertical: 7,
            cursor: canSave() ? "pointer" : "default",
          }}
        >
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(12),
              fontWeight: "600",
              color: canSave() ? props.palette().accentFg : props.palette().textMuted,
            }}
          >
            {t(props.store.locale(), "common.save")}
          </Text>
        </View>
      </View>
    </CenteredModal>
  );
}

/**
 * Modal for freely adding a new Agent (Worker) under a locked project, triggered from
 * each project card header's `+` button in LeftSidebar.
 */
export function NewAgentModal(props: {
  projectId: () => string | null;
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  onClose: () => void;
}) {
  const code = signal("");
  const instruction = signal("");
  const isolationMode = signal<IsolationMode>("direct");
  const bypassOrchestrator = signal(true);
  let userPickedIsolation = false;
  const useCustomModel = signal(false);
  const modelSel = signal<ModelSelection>({ ...BOT_KIND_DEFAULTS.dev.model });
  const submitting = signal(false);
  const errorMsg = signal<string | null>(null);

  const project = () => {
    const pid = props.projectId();
    if (!pid) return null;
    return props.store.projects().find((p) => p.id === pid) ?? null;
  };

  const isNonGitProject = (p: ReturnType<typeof project>): boolean =>
    Boolean(p && (p.botKind !== "dev" || p.isGitRepo === false));

  const resolveDefaultIsolation = (
    p: ReturnType<typeof project>,
    directChatOn: boolean,
  ): IsolationMode => (isNonGitProject(p) || directChatOn ? "direct" : "worktree");

  let lastOpenedProjectId: string | null = null;
  effect(() => {
    const pid = props.projectId();
    if (pid && pid !== lastOpenedProjectId) {
      const p = props.store.projects().find((item) => item.id === pid) ?? null;
      code.set("");
      instruction.set("");
      userPickedIsolation = false;
      bypassOrchestrator.set(true);
      isolationMode.set(resolveDefaultIsolation(p, true));
      useCustomModel.set(false);
      modelSel.set(p ? projectBotModelSelection(p) : { ...BOT_KIND_DEFAULTS.dev.model });
      submitting.set(false);
      errorMsg.set(null);
    }
    lastOpenedProjectId = pid;
  });

  const handleClose = () => {
    if (submitting()) return;
    errorMsg.set(null);
    props.onClose();
  };

  const handleSubmit = async () => {
    const p = project();
    if (!p || submitting()) return;
    submitting.set(true);
    errorMsg.set(null);
    const res = await props.store.createProjectAgent({
      projectId: p.id,
      code: code().trim() || undefined,
      instruction: instruction().trim() || undefined,
      modelSelection: useCustomModel() ? modelSel() : undefined,
      isolationMode: isolationMode(),
      bypassOrchestrator: bypassOrchestrator(),
    });
    submitting.set(false);
    if (res.ok) {
      errorMsg.set(null);
      props.onClose();
    } else {
      errorMsg.set(res.error);
    }
  };

  const routingOptions: Array<{
    id: "orchestrator" | "direct";
    bypass: boolean;
    labelKey: "modal.newAgentRouteOrchestrator" | "modal.newAgentRouteDirect";
    subKey: "modal.newAgentRouteOrchestratorSub" | "modal.newAgentRouteDirectSub";
  }> = [
    {
      id: "orchestrator",
      bypass: false,
      labelKey: "modal.newAgentRouteOrchestrator",
      subKey: "modal.newAgentRouteOrchestratorSub",
    },
    {
      id: "direct",
      bypass: true,
      labelKey: "modal.newAgentRouteDirect",
      subKey: "modal.newAgentRouteDirectSub",
    },
  ];

  const isolationOptions: Array<{ id: IsolationMode; labelKey: "modal.newAgentIsolationWorktree" | "modal.newAgentIsolationDirect" }> = [
    { id: "worktree", labelKey: "modal.newAgentIsolationWorktree" },
    { id: "direct", labelKey: "modal.newAgentIsolationDirect" },
  ];

  return (
    <CenteredModal
      open={() => project() !== null}
      palette={props.palette}
      width={480}
      cardTestID="modal-new-agent-card"
      onCancel={handleClose}
    >
      {/* Header */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 16,
          paddingVertical: 11,
          borderBottomWidth: 1,
          borderBottomColor: props.palette().lineDefault,
          backgroundColor: props.palette().bgHeader,
        }}
      >
        <Text
          testID="modal-new-agent-title"
          style={{ fontFamily: FONT_SANS, fontSize: fs(13), fontWeight: "700", color: props.palette().textPrimary }}
        >
          {t(props.store.locale(), "modal.newAgentTitle")}
        </Text>
        <View
          role="button"
          testID="modal-new-agent-close"
          onPress={handleClose}
          hoverStyle={{ backgroundColor: props.palette().bgHover }}
          style={{ padding: 4, borderRadius: props.palette().radius.sm, cursor: "pointer" }}
        >
          <SolarIcon name="close" size={14} color={props.palette().textSecondary} />
        </View>
      </View>

      <Scroll {...glideScroll()} style={{ flexShrink: 1 }} contentStyle={{ padding: 16, gap: 13 }}>
        {/* Locked Project Display */}
        <If when={project()}>
          {(projAccessor) => {
            const p = () => projAccessor();
            const logoUrl = () => resolveProjectAvatarLogoUrl(p());
            const accent = () => resolveProjectAccent(p().accentIndex, props.themeMode()).color;
            return (
              <View style={{ gap: 5 }}>
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "600", color: props.palette().textSecondary }}>
                  {t(props.store.locale(), "modal.newAgentProject")}
                </Text>
                <View
                  testID="new-agent-locked-project"
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    backgroundColor: props.palette().bgSurface,
                    borderWidth: 1,
                    borderColor: props.palette().lineSubtle,
                    borderRadius: props.palette().radius.sm,
                  }}
                >
                  <If
                    when={logoUrl()}
                    else={
                      <View
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: props.palette().radius.pill,
                          backgroundColor: accent(),
                          flexShrink: 0,
                        }}
                      />
                    }
                  >
                    {(url) => (
                      <Image
                        src={url()}
                        style={{ width: 14, height: 14, objectFit: "contain", flexShrink: 0 }}
                      />
                    )}
                  </If>
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(12),
                      fontWeight: "600",
                      color: props.palette().textPrimary,
                      flex: 1,
                      numberOfLines: 1,
                    }}
                  >
                    {p().name}
                  </Text>
                  <If when={Boolean(p().path)}>
                    <Text
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(10),
                        color: props.palette().textFaint,
                        maxWidth: 200,
                        numberOfLines: 1,
                      }}
                    >
                      {p().path}
                    </Text>
                  </If>
                </View>
              </View>
            );
          }}
        </If>

        {/* Agent Code / Name (Optional) */}
        <View style={{ gap: 5 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "600", color: props.palette().textSecondary }}>
            {t(props.store.locale(), "modal.newAgentCode")}
          </Text>
          <View
            style={{
              backgroundColor: props.palette().bgInput,
              borderWidth: 1,
              borderColor: props.palette().lineSubtle,
              borderRadius: props.palette().radius.sm,
              paddingHorizontal: 10,
              paddingVertical: 6,
            }}
          >
            <Input
              testID="new-agent-code-input"
              value={code()}
              placeholder={t(props.store.locale(), "modal.newAgentCodePlaceholder")}
              onChange={(e) => code.set(e.value)}
              onSubmit={() => void handleSubmit()}
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(12),
                color: props.palette().textPrimary,
                placeholderColor: props.palette().textFaint,
                minHeight: 20,
                backgroundColor: "transparent",
                borderWidth: 0,
              }}
            />
          </View>
        </View>

        {/* Collaboration Routing Mode: Via Orchestrator vs Direct (maps to bypassOrchestrator) */}
        <View style={{ gap: 5 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "600", color: props.palette().textSecondary }}>
            {t(props.store.locale(), "modal.newAgentRoutingMode")}
          </Text>
          <View style={{ flexDirection: "row", gap: 6 }}>
            <Each of={routingOptions} key={(opt) => opt.id}>
              {(optAccessor) => {
                const active = () => bypassOrchestrator() === optAccessor().bypass;
                return (
                  <View
                    role="button"
                    testID={`new-agent-route-${optAccessor().id}`}
                    accessibilityState={{ selected: active() }}
                    onPress={() => {
                      const next = optAccessor().bypass;
                      bypassOrchestrator.set(next);
                      if (!userPickedIsolation) {
                        isolationMode.set(resolveDefaultIsolation(project(), next));
                      }
                    }}
                    hoverStyle={{ backgroundColor: active() ? props.palette().bgActive : props.palette().bgHover }}
                    style={{
                      flex: 1,
                      paddingVertical: 7,
                      paddingHorizontal: 10,
                      gap: 2,
                      borderRadius: props.palette().radius.sm,
                      borderWidth: 1,
                      borderColor: active() ? props.palette().accent : props.palette().lineSubtle,
                      backgroundColor: active() ? props.palette().bgActive : props.palette().bgSurface,
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: "pointer",
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(12),
                        fontWeight: active() ? "700" : "600",
                        color: active() ? props.palette().accentText : props.palette().textPrimary,
                      }}
                    >
                      {t(props.store.locale(), optAccessor().labelKey)}
                    </Text>
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(10.5),
                        color: active() ? props.palette().textSecondary : props.palette().textMuted,
                      }}
                    >
                      {t(props.store.locale(), optAccessor().subKey)}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
          <Text
            testID="new-agent-routing-hint"
            style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}
          >
            {bypassOrchestrator()
              ? t(props.store.locale(), "modal.newAgentRouteDirectHint")
              : t(props.store.locale(), "modal.newAgentRouteOrchestratorHint")}
          </Text>
        </View>

        {/* Initial Instruction / Role (Optional — empty creates standby Agent) */}
        <View style={{ gap: 5 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "600", color: props.palette().textSecondary }}>
            {t(props.store.locale(), "modal.newAgentInstruction")}
          </Text>
          <View
            style={{
              backgroundColor: props.palette().bgInput,
              borderWidth: 1,
              borderColor: props.palette().lineSubtle,
              borderRadius: props.palette().radius.sm,
              paddingHorizontal: 10,
              paddingVertical: 7,
            }}
          >
            <Input
              testID="new-agent-instruction-input"
              multiline
              value={instruction()}
              placeholder={t(props.store.locale(), "modal.newAgentInstructionPlaceholder")}
              onChange={(e) => instruction.set(e.value)}
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(12),
                lineHeight: lh(18),
                color: props.palette().textPrimary,
                placeholderColor: props.palette().textFaint,
                minHeight: 54,
                maxHeight: 110,
                backgroundColor: "transparent",
                borderWidth: 0,
              }}
            />
          </View>
        </View>

        {/* Isolation Mode Segmented Selector */}
        <View style={{ gap: 5 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "600", color: props.palette().textSecondary }}>
            {t(props.store.locale(), "modal.newAgentIsolation")}
          </Text>
          <View style={{ flexDirection: "row", gap: 6 }}>
            <Each of={isolationOptions} key={(opt) => opt.id}>
              {(optAccessor) => {
                const active = () => isolationMode() === optAccessor().id;
                return (
                  <View
                    role="button"
                    testID={`new-agent-isolation-${optAccessor().id}`}
                    accessibilityState={{ selected: active() }}
                    onPress={() => {
                      userPickedIsolation = true;
                      isolationMode.set(optAccessor().id);
                    }}
                    hoverStyle={{ backgroundColor: active() ? props.palette().bgActive : props.palette().bgHover }}
                    style={{
                      flex: 1,
                      paddingVertical: 6,
                      paddingHorizontal: 8,
                      borderRadius: props.palette().radius.sm,
                      borderWidth: 1,
                      borderColor: props.palette().lineSubtle,
                      backgroundColor: active() ? props.palette().bgActive : props.palette().bgSurface,
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: "pointer",
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(11),
                        fontWeight: active() ? "600" : "500",
                        color: active() ? props.palette().accentText : props.palette().textSecondary,
                      }}
                    >
                      {t(props.store.locale(), optAccessor().labelKey)}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
        </View>

        {/* Model / CLI Selector — inline compact ModelPicker popover trigger */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            paddingVertical: 2,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "600", color: props.palette().textSecondary }}>
              {t(props.store.locale(), "modal.newAgentModel")}
            </Text>
            <If when={!useCustomModel()}>
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: props.palette().textFaint }}>
                ({t(props.store.locale(), "modal.newAgentModelInherit")})
              </Text>
            </If>
          </View>
          <CompactModelPickerTrigger
            store={props.store}
            palette={props.palette}
            testID="new-agent-model-toggle"
            panelTestID="new-agent-model-picker-panel"
            idPrefix="newagent"
            hideContextAndFast={false}
            showContext
            closeOnModelSelect
            placement="top"
            selection={() => {
              const p = project();
              return useCustomModel()
                ? modelSel()
                : p
                  ? projectBotModelSelection(p)
                  : modelSel();
            }}
            onSelect={(next) => {
              useCustomModel.set(true);
              modelSel.set(next);
            }}
          />
        </View>

        {/* Inline Error Message */}
        <If when={errorMsg()}>
          {(err) => (
            <Text
              testID="new-agent-error"
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(11),
                color: props.palette().red,
              }}
            >
              {err()}
            </Text>
          )}
        </If>
      </Scroll>

      {/* Footer */}
      <View
        style={{
          flexDirection: "row",
          justifyContent: "flex-end",
          gap: 10,
          paddingHorizontal: 16,
          paddingVertical: 12,
          borderTopWidth: 1,
          borderTopColor: props.palette().lineSubtle,
        }}
      >
        <View
          role="button"
          testID="modal-new-agent-cancel"
          onPress={handleClose}
          hoverStyle={{ backgroundColor: props.palette().bgHover }}
          style={{
            paddingHorizontal: 12,
            paddingVertical: 7,
            borderRadius: props.palette().radius.sm,
            cursor: "pointer",
          }}
        >
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textSecondary }}>
            {t(props.store.locale(), "common.cancel")}
          </Text>
        </View>
        <View
          role="button"
          testID="new-agent-confirm-btn"
          disabled={submitting()}
          onPress={() => void handleSubmit()}
          hoverStyle={!submitting() ? { opacity: 0.9 } : undefined}
          style={{
            backgroundColor: !submitting() ? props.palette().accent : props.palette().bgSurface,
            borderRadius: props.palette().radius.sm,
            paddingHorizontal: 14,
            paddingVertical: 7,
            cursor: !submitting() ? "pointer" : "default",
          }}
        >
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(12),
              fontWeight: "600",
              color: !submitting() ? props.palette().accentFg : props.palette().textMuted,
            }}
          >
            {submitting()
              ? t(props.store.locale(), "modal.newAgentCreating")
              : t(props.store.locale(), "modal.newAgentSubmit")}
          </Text>
        </View>
      </View>
    </CenteredModal>
  );
}
