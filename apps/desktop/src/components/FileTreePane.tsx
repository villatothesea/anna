import os from "os";
import { cleanup, Clipboard, computed, effect, List, PanResponder, signal, Text, untracked, View } from "nsh";
import type { AnnaStore } from "../client/annaClient";
import {
  addPathToComposer,
  beginFileDrag,
  endFileDrag,
  moveFileDrag,
} from "../client/composerBridge";
import {
  detectLocalDrives,
  listLocalDirectory,
  normalizeWinPath,
  type LocalDirEntry,
} from "../client/localFs";
import { t } from "../i18n";
import {
  animateNextLayout,
  CHEVRON_TRANSITION,
  HOVER_TRANSITION,
  LAYOUT_FAST_TRANSITION,
} from "../theme/motion";
import { FONT_MONO, type NordPalette, fs } from "../theme/nord";
import { openContextMenu } from "./ContextMenu";
import { SolarIcon } from "./Icons";
import { SlidingSlotActiveContext } from "./SlidingTabs";
import { glideScroll } from "../theme/glideScroll";

export interface FileTreePaneProps {
  store: AnnaStore;
  palette: () => NordPalette;
}

/** A tree row's height (26px: 12px mono label + vertical padding). */
const FILE_TREE_ROW_ESTIMATE = 26;

interface FlatTreeRow {
  entry: LocalDirEntry;
  depth: number;
  expanded: boolean;
}

let treeMemo: {
  projectId: string;
  root: string;
  expanded: Record<string, boolean>;
  selected: string;
} | null = null;

export function FileTreePane(props: FileTreePaneProps) {
  const { store } = props;

  const initialRoot = (() => {
    const p = normalizeWinPath(store.activeProject().path);
    if (p) return p;
    try {
      const home = os.homedir();
      if (home) return normalizeWinPath(home);
    } catch {
      // ignore
    }
    return "C:\\";
  })();
  // Opening a preview replaces the tree (RightPane shows one view); `←` remounts it at the
  // same root / expanded folders / selection as long as the active Bot is unchanged.
  const memoProjectId = store.activeProject().id;
  const memo = treeMemo && treeMemo.projectId === memoProjectId ? treeMemo : null;
  const rootDir = signal<string>(memo?.root ?? initialRoot);
  const detectedDrives = signal<string[]>([]);
  const expandedDirs = signal<Record<string, boolean>>(memo?.expanded ?? {});
  // The row (file or folder) last pressed / right-clicked: the path bar shows its full path.
  const selectedPath = signal<string>(memo?.selected ?? "");
  cleanup(() => {
    treeMemo = {
      projectId: memoProjectId,
      root: rootDir(),
      expanded: expandedDirs(),
      selected: selectedPath(),
    };
  });
  const dirCache = signal<Record<string, LocalDirEntry[]>>({});
  const isLiveFs = signal(false);
  const reloadTick = signal(0);

  // C-050 visibility gate: a kept-alive / TTL-hidden tree never lists directories in the background
  // (a cross-project Worker switch used to fire `fs.listDir` + remount rows behind the scenes), and
  // replies that land while the pane glides in are applied the moment it settles, so the gliding
  // slot stays one cached bitmap (zero JS commits mid-glide).
  const slot = SlidingSlotActiveContext();
  const pendingApply: Array<() => void> = [];
  const applyWhenSettled = (fn: () => void) => {
    if (untracked(slot.isSlotGliding)) pendingApply.push(fn);
    else fn();
  };
  effect(() => {
    if (slot.isSlotGliding() || pendingApply.length === 0) return;
    untracked(() => {
      for (const fn of pendingApply.splice(0)) fn();
    });
  });

  // Sync file tree root when the active project's working directory is updated (e.g. via ProjectSettingsModal)
  let lastTrackedProjectId = memoProjectId;
  let lastTrackedProjectPath = normalizeWinPath(store.activeProject().path);
  effect(() => {
    const active = store.activeProject();
    const nextPath = normalizeWinPath(active.path);
    if (active.id !== lastTrackedProjectId) {
      lastTrackedProjectId = active.id;
      lastTrackedProjectPath = nextPath;
      if (nextPath) {
        rootDir.set(nextPath);
        expandedDirs.set({});
        selectedPath.set("");
      }
      return;
    }
    if (nextPath && nextPath !== lastTrackedProjectPath) {
      lastTrackedProjectPath = nextPath;
      rootDir.set(nextPath);
      expandedDirs.set({});
      selectedPath.set("");
    }
  });

  // Dynamically probe real mounted Windows drives (A:\..Z:\) — prefer live annad RPC when connected!
  let probedConnState: string | null = null;
  effect(() => {
    const connState = store.connectionState();
    if (slot.isSlotHidden() || probedConnState === connState) return;
    probedConnState = connState;
    let cancelled = false;
    const probe = async () => {
      if (connState === "connected") {
        try {
          const rpcRes = await store.client.callRpc<{ drives?: Array<{ path: string }> }>(
            "fs.listDrives",
            {},
          );
          if (!cancelled && Array.isArray(rpcRes?.drives) && rpcRes.drives.length > 0) {
            const drivePaths = rpcRes.drives.map((d) => d.path);
            applyWhenSettled(() => {
              detectedDrives.set(drivePaths);
              if (!rootDir() && drivePaths[0]) {
                rootDir.set(normalizeWinPath(drivePaths[0]));
              }
            });
            return;
          }
        } catch {
          // fall back to local fs probe
        }
      }
      const res = await detectLocalDrives(store.isDemoMode);
      if (!cancelled) {
        applyWhenSettled(() => {
          detectedDrives.set(res.drives);
          if (!rootDir() && res.drives[0]) {
            rootDir.set(normalizeWinPath(res.drives[0]));
          }
        });
      }
    };
    void probe();
    return () => {
      cancelled = true;
    };
  });

  const loadDir = async (dirPath: string) => {
    const clean = normalizeWinPath(dirPath);
    if (!clean) return;
    if (store.connectionState() === "connected") {
      try {
        const rpcRes = await store.client.callRpc<{
          entries?: Array<{ name: string; path: string; kind: string; ext?: string }>;
        }>("fs.listDir", { path: clean });
        if (Array.isArray(rpcRes?.entries)) {
          const entries: LocalDirEntry[] = rpcRes.entries.map((e) => ({
            name: e.name,
            fullPath: e.path,
            kind:
              e.kind === "dir" || e.kind === "md" || e.kind === "img" ? e.kind : "code",
            ext: (e.ext ?? "").replace(/^\./, ""),
          }));
          applyWhenSettled(() => {
            isLiveFs.set(true);
            dirCache.update((prev) => ({ ...prev, [clean]: entries }));
          });
          return;
        }
      } catch {
        // fall back to local fs
      }
    }
    const res = await listLocalDirectory(clean, store.isDemoMode);
    applyWhenSettled(() => {
      isLiveFs.set(res.live);
      dirCache.update((prev) => ({ ...prev, [clean]: res.entries }));
    });
  };

  // Lists the root only while the pane is shown; a change made while hidden (project switch,
  // reload) is listed once, when the pane comes back.
  let listedKey = "";
  let restoredExpanded = false;
  effect(() => {
    const root = rootDir();
    const tick = reloadTick();
    if (slot.isSlotHidden()) return;
    const key = `${root}\u0000${tick}`;
    if (key === listedKey) return;
    listedKey = key;
    void loadDir(root);
    if (!restoredExpanded) {
      // Restored expanded folders need their listings again (the cache is per mount).
      restoredExpanded = true;
      for (const dir of Object.keys(untracked(expandedDirs))) void loadDir(dir);
    }
  });

  const switchRoot = (nextRoot: string) => {
    const clean = normalizeWinPath(nextRoot);
    // Instant root/drive switch: the whole tree is replaced, so no layout cross-fade.
    rootDir.set(clean);
    expandedDirs.set({});
    selectedPath.set("");
    void loadDir(clean);
  };

  const pathBarText = () => selectedPath() || rootDir();
  const pathCopied = signal(false);
  let pathCopiedTimer: ReturnType<typeof setTimeout> | null = null;
  cleanup(() => {
    if (pathCopiedTimer) clearTimeout(pathCopiedTimer);
  });

  const copyPath = (fullPath: string) => {
    if (!fullPath) return;
    void Clipboard.writeText(fullPath)
      .then(() => {
        pathCopied.set(true);
        if (pathCopiedTimer) clearTimeout(pathCopiedTimer);
        pathCopiedTimer = setTimeout(() => pathCopied.set(false), 900);
      })
      .catch(() => {});
  };

  const openEntryMenu = (entry: LocalDirEntry, at: { x: number; y: number }) => {
    const loc = store.locale();
    const isDir = entry.kind === "dir";
    selectedPath.set(entry.fullPath);
    openContextMenu(
      [
        {
          testID: "ft-ctx-add-to-chat",
          label: t(loc, "fileTree.ctxAddToChat"),
          icon: "paperclip",
          onSelect: () => addPathToComposer(entry.fullPath, isDir),
        },
        {
          testID: "ft-ctx-copy-path",
          label: t(loc, "fileTree.ctxCopyPath"),
          icon: "folder-tree",
          onSelect: () => copyPath(entry.fullPath),
        },
        ...(isDir
          ? []
          : [
              {
                testID: "ft-ctx-preview",
                label: t(loc, "fileTree.ctxPreview"),
                icon: entry.kind === "md" ? ("file-text" as const) : entry.kind === "img" ? ("image" as const) : ("file-code" as const),
                onSelect: () => void store.openLocalFileEntry(entry),
              },
            ]),
      ],
      at,
    );
  };

  const toggleFolder = (dirPath: string) => {
    const clean = normalizeWinPath(dirPath);
    const currentlyExpanded = Boolean(expandedDirs()[clean]);
    animateNextLayout(LAYOUT_FAST_TRANSITION);
    if (currentlyExpanded) {
      expandedDirs.update((prev) => {
        const next = { ...prev };
        delete next[clean];
        return next;
      });
    } else {
      expandedDirs.update((prev) => ({ ...prev, [clean]: true }));
      if (!dirCache()[clean]) {
        void loadDir(clean);
      }
    }
  };

  // Flatten the expanded folder tree in-place with proper nesting depth
  const visibleRows = computed<FlatTreeRow[]>(() => {
    const root = normalizeWinPath(rootDir());
    const cache = dirCache();
    const expanded = expandedDirs();
    const out: FlatTreeRow[] = [];

    const walk = (dirPath: string, depth: number) => {
      const children = cache[dirPath] ?? [];
      for (const entry of children) {
        const key = normalizeWinPath(entry.fullPath);
        const isExp = entry.kind === "dir" && Boolean(expanded[key]);
        out.push({ entry, depth, expanded: isExp });
        if (isExp) {
          walk(key, depth + 1);
        }
      }
    };

    walk(root, 0);
    return out;
  });

  // Dynamic shortcut strip: Active Bot Workspace Root (when a project exists) + all real detected Windows drives
  const rootShortcuts = computed(() => {
    const activeProj = store.activeProject();
    const items: { id: string; label: string; path: string }[] = [];
    const projPath = normalizeWinPath(activeProj.path);
    if (activeProj.id && projPath) {
      items.push({ id: "workspace", label: activeProj.name, path: projPath });
    }
    for (const d of detectedDrives()) {
      items.push({ id: `drive-${d[0].toLowerCase()}`, label: d, path: d });
    }
    return items;
  });

  const activeFilePath = () => {
    const v = store.rightView();
    if (v.kind === "code" || v.kind === "md" || v.kind === "img") return v.path;
    return "";
  };

  return (
    <View
      testID="local-file-tree"
      style={{
        flex: 1,
        minWidth: 0,
        flexDirection: "column",
        backgroundColor: "transparent",
      }}
    >
      {/* Dynamic Drives + Active Project Root Strip (borderless, unified with floating RightPane surface) */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 12,
          paddingVertical: 8,
          backgroundColor: "transparent",
          gap: 8,
        }}
      >
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, flex: 1 }}>
          <Each of={rootShortcuts()} key={(b) => b.id}>
            {(bmAccessor) => {
              const bm = () => bmAccessor();
              const isCurrent = () =>
                normalizeWinPath(rootDir()).toLowerCase() ===
                normalizeWinPath(bm().path).toLowerCase();
              return (
                <View
                  role="button"
                  testID={`ft-bookmark-${bm().id}`}
                  onPress={() => switchRoot(bm().path)}
                  hoverStyle={{ backgroundColor: props.palette().bgHover }}
                  style={{
                    ...HOVER_TRANSITION,
                    paddingHorizontal: 7,
                    paddingVertical: 3,
                    borderRadius: props.palette().radius.sm,
                    backgroundColor: isCurrent()
                      ? props.palette().bgActive
                      : props.palette().bgSurface,
                    cursor: "pointer",
                  }}
                >
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(11),
                      fontWeight: isCurrent() ? "700" : "400",
                      color: isCurrent()
                        ? props.palette().textPrimary
                        : props.palette().textMuted,
                    }}
                  >
                    {bm().label}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>

        <View
          role="button"
          testID="ft-refresh-btn"
          onPress={() => {
            dirCache.set({});
            reloadTick.update((n) => n + 1);
          }}
          hoverStyle={{ backgroundColor: props.palette().bgHover }}
          style={{ width: 22, height: 22, alignItems: "center", justifyContent: "center", cursor: "pointer" }}
        >
          <SolarIcon name="refresh" size={12} color={props.palette().textSecondary} />
        </View>
      </View>

      {/* Full path of the selected file / folder (root when nothing is selected).
          One line, middle-ellipsized (drive + name stay visible); click or right-click copies it. */}
      <View
        role="button"
        testID="ft-path-bar"
        accessibilityLabel={t(store.locale(), "fileTree.pathCopyA11y")}
        onPress={() => copyPath(pathBarText())}
        onContextMenu={() => copyPath(pathBarText())}
        hoverStyle={{ backgroundColor: props.palette().bgHover }}
        style={{
          ...HOVER_TRANSITION,
          minWidth: 0,
          paddingHorizontal: 12,
          paddingVertical: 5,
          borderBottomWidth: 1,
          borderBottomColor: props.palette().lineSubtle,
          backgroundColor: props.palette().bgSidebar,
          cursor: "pointer",
        }}
      >
        <Text
          testID="ft-path-text"
          style={{
            fontFamily: FONT_MONO,
            fontSize: fs(11),
            color: pathCopied() ? props.palette().textPrimary : props.palette().textMuted,
            numberOfLines: 1,
            textOverflow: "ellipsis-middle",
            minWidth: 0,
          }}
        >
          {pathBarText()}
        </Text>
      </View>

      {/* True In-Place Expandable Tree View (▸ / ▾ with nested indentation) */}
      {/* C-050: a native virtualized list (only the rows near the viewport exist, cells recycle as it
          scrolls); deep expanded folders no longer mount every row. */}
      <List
        {...glideScroll()}
        testID="local-file-tree-list"
        style={{ flex: 1 }}
        contentStyle={{ paddingVertical: 6 }}
        each={visibleRows()}
        keyExtractor={(r) => r.entry.fullPath}
        estimatedItemSize={FILE_TREE_ROW_ESTIMATE}
      >
          {(rowAccessor) => {
            const row = () => rowAccessor();
            const entry = () => row().entry;
            const isDir = () => entry().kind === "dir";
            const isSelected = () => {
              const p = entry().fullPath.toLowerCase();
              if (selectedPath() !== "" && selectedPath().toLowerCase() === p) return true;
              return !isDir() && activeFilePath() !== "" && activeFilePath().toLowerCase() === p;
            };

            // Drag the row onto the Composer (in-app pointer drag hit-tested against the
            // composer's measured rect; nsh has no view-to-view drag & drop).
            const dragging = signal(false);
            const dragResponder = PanResponder.create({
              onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dx) + Math.abs(g.dy) > 6,
              onPanResponderGrant: () => {
                dragging.set(true);
                selectedPath.set(entry().fullPath);
                beginFileDrag({ path: entry().fullPath, isDir: isDir() });
              },
              onPanResponderMove: (_e, g) => moveFileDrag(g.x0 + g.dx, g.y0 + g.dy),
              // On release no finger is down (moveX/moveY read 0): the drop point is x0+dx, y0+dy.
              onPanResponderRelease: (_e, g) => {
                dragging.set(false);
                endFileDrag(g.x0 + g.dx, g.y0 + g.dy);
              },
              onPanResponderTerminate: () => {
                dragging.set(false);
                endFileDrag();
              },
            });

            const iconName = () => {
              const k = entry().kind;
              if (k === "dir") return "folder" as const;
              if (k === "md") return "file-text" as const;
              if (k === "img") return "image" as const;
              return "file-code" as const;
            };

            return (
              <View
                role="button"
                testID={`ft-entry-${entry().name}`}
                {...dragResponder.panHandlers}
                onPress={() => {
                  selectedPath.set(entry().fullPath);
                  if (isDir()) {
                    toggleFolder(entry().fullPath);
                  } else {
                    void store.openLocalFileEntry(entry());
                  }
                }}
                onContextMenu={(e) => openEntryMenu(entry(), e.pagePosition)}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{
                  ...HOVER_TRANSITION,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  paddingLeft: 10 + row().depth * 16,
                  paddingRight: 12,
                  paddingVertical: 6,
                  backgroundColor:
                    isSelected() || dragging() ? props.palette().bgActive : "transparent",
                  cursor: dragging() ? "grabbing" : "pointer",
                }}
              >
                <View style={{ width: 12, alignItems: "center", justifyContent: "center" }}>
                  <If when={isDir()}>
                    <View
                      style={{
                        ...CHEVRON_TRANSITION,
                        rotate: row().expanded ? "90deg" : "0deg",
                      }}
                    >
                      <SolarIcon
                        name="chevron-right"
                        size={11}
                        color={props.palette().textSecondary}
                      />
                    </View>
                  </If>
                </View>

                <SolarIcon name={iconName()} size={13} color={isSelected() ? props.palette().textPrimary : props.palette().textSecondary} />

                <Text
                  style={{
                    flex: 1,
                    fontFamily: FONT_MONO,
                    fontSize: fs(12),
                    fontWeight: isSelected() || isDir() ? "600" : "400",
                    color: isSelected()
                      ? props.palette().textPrimary
                      : isDir()
                        ? props.palette().textPrimary
                        : props.palette().textSecondary,
                    numberOfLines: 1,
                  }}
                >
                  {entry().name}
                </Text>
              </View>
            );
          }}
      </List>

      {/* Quiet Footer Status */}
      <View
        style={{
          paddingHorizontal: 12,
          paddingVertical: 6,
          borderTopWidth: 1,
          borderTopColor: props.palette().lineSubtle,
          backgroundColor: props.palette().bgHeader,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textFaint }}>
          {t(store.locale(), "fileTree.itemsCount", { count: visibleRows().length })}
        </Text>
        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textFaint }}>
          {isLiveFs()
            ? `${t(store.locale(), "fileTree.sourceLocal")} (${detectedDrives().length} drives)`
            : t(store.locale(), "fileTree.sourceWorkspace")}
        </Text>
      </View>
    </View>
  );
}
