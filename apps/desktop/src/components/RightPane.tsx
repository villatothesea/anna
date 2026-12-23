import { cleanup, Clipboard, effect, Image, platform, Scroll, signal, Text, View } from "nsh";
import type { ContextMenuEvent, ImageAsset, WheelEvent } from "nsh";
import { Editor, Tooltip, type EditorDecoration, type EditorRef, type EditorSelection } from "nsh/base";
import annaIconPng from "../assets/anna-icon.png";
import annaLogoDark from "../assets/anna-logo-dark.svg";
import annaLogoLight from "../assets/anna-logo-light.svg";
import annaWordmarkDark from "../assets/anna-wordmark-dark.svg";
import annaWordmarkLight from "../assets/anna-wordmark-light.svg";
import type { AnnaStore } from "../client/annaClient";
import { formatShortTargetLabel } from "../client/documentTarget";
import {
  isHtmlFilePath,
  parentWinPath,
  resolveFileViewerDisplayName,
  resolveLocalImageSrc,
} from "../client/localFs";
import { IDE_DISPLAY_NAME } from "../client/defaults";
import type { RightPaneViewState } from "../client/types";
import { t } from "../i18n";
import { PluginPanelHost, pluginDisplayName, pluginWindowText } from "../plugins/host/PluginPanelHost";
import type { PluginHost } from "../plugins/host";
import { HOVER_TRANSITION } from "../theme/motion";
import {
  floatingPaneStyle,
  floatingSurfaceStyle,
  FONT_MONO,
  FONT_SANS,
  hexToRgba,
  LAYOUT_SPACE,
  SHELL_METRICS,
  SPACE,
  type NordPalette,
  type ThemeMode,
  fs,
} from "../theme/nord";
import { CalendarPane } from "./CalendarPane";
import { openContextMenu, type ContextMenuEntry } from "./ContextMenu";
import { DiffReviewPane } from "./DiffReviewPane";
import { FileTreePane } from "./FileTreePane";
import { SolarIcon, type SolarIconName } from "./Icons";
import { MarkdownMessage } from "./MarkdownMessage";
import { OverviewPane } from "./OverviewPane";
import { ReleaseMatrixPane } from "./ReleaseMatrixPane";
import { ReleaseTimelinePane } from "./ReleaseTimelinePane";
import { RemotePeerPane, resolveRemotePeerDisplayName } from "./RemotePeerPane";
import { SettingsAuditTab } from "./SettingsAuditTab";
import { SettingsPane } from "./SettingsPane";
import { resolveSideCollapseA11yKey, SideChatPane } from "./SideChatPane";
import { createSlidingTabs, SegmentedControl, SlidingTabContent, type SlidingTabDef } from "./SlidingTabs";
import { glideScroll } from "../theme/glideScroll";

/**
 * Visual left-to-right order matching TopBar's right-pane toolbar buttons:
 * `files (文件树) → calendar (日历) → audit (审计) → plugin (插件) → overview (简报) → settings (设置)`,
 * with file previews (`code`/`md`/`img`) nested right after `files` and `diff` right after `overview`.
 */
export type RightPaneViewKind = RightPaneViewState["kind"];

export const RIGHT_PANE_VIEW_ORDER: readonly SlidingTabDef<RightPaneViewKind>[] = [
  { id: "files" },
  { id: "code" },
  { id: "md" },
  { id: "img" },
  { id: "calendar" },
  { id: "audit" },
  { id: "plugin" },
  { id: "side_chat" },
  { id: "overview" },
  { id: "release_timeline" },
  { id: "release_matrix" },
  { id: "diff" },
  { id: "settings" },
  { id: "remote_peer" },
];

const ZOOM_PRESETS = [0.5, 1, 1.5, 2] as const;

/** Steps the RightPane image preview zoom across ZOOM_PRESETS on Ctrl/⌘ + wheel. */
export function stepImageZoom(current: number, deltaY: number): number {
  if (!Number.isFinite(deltaY) || deltaY === 0) return current;
  let nearestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < ZOOM_PRESETS.length; i += 1) {
    const d = Math.abs(ZOOM_PRESETS[i]! - current);
    if (d < bestDist) {
      bestDist = d;
      nearestIdx = i;
    }
  }
  const nextIdx = deltaY < 0
    ? Math.min(ZOOM_PRESETS.length - 1, nearestIdx + 1)
    : Math.max(0, nearestIdx - 1);
  return ZOOM_PRESETS[nextIdx]!;
}

const BUNDLED_IMG_MAP: Record<
  "wordmark-dark" | "wordmark-light" | "logo-dark" | "logo-light" | "icon-png",
  { src: ImageAsset; baseW: number; baseH: number }
> = {
  "wordmark-dark": { src: annaWordmarkDark, baseW: 236, baseH: 58 },
  "wordmark-light": { src: annaWordmarkLight, baseW: 236, baseH: 58 },
  "logo-dark": { src: annaLogoDark, baseW: 128, baseH: 128 },
  "logo-light": { src: annaLogoLight, baseW: 128, baseH: 128 },
  "icon-png": { src: annaIconPng, baseW: 140, baseH: 140 },
};

export function formatLineAnchorBadge(line?: number, endLine?: number): string | null {
  if (typeof line !== "number" || !Number.isFinite(line) || line <= 0) return null;
  const start = Math.floor(line);
  if (typeof endLine === "number" && Number.isFinite(endLine) && Math.floor(endLine) > start) {
    return `L${start}–L${Math.floor(endLine)}`;
  }
  return `L${start}`;
}

export function buildLineHighlightDecorations(
  content: string,
  line: number | undefined,
  endLine: number | undefined,
  colors: { accentTint: string; accentBar: string },
): EditorDecoration[] {
  if (typeof line !== "number" || !Number.isFinite(line) || line <= 0) {
    return [];
  }
  const lines = content.split(/\r?\n/);
  const totalLines = Math.max(1, lines.length);
  const startIdx = Math.min(totalLines - 1, Math.max(0, Math.floor(line) - 1));
  const rawEnd =
    typeof endLine === "number" && Number.isFinite(endLine) && endLine > 0
      ? Math.floor(endLine) - 1
      : startIdx;
  const endIdx = Math.min(totalLines - 1, Math.max(startIdx, rawEnd));
  const endCol = Math.max(1, (lines[endIdx] ?? "").length);
  return [
    {
      range: {
        start: { line: startIdx, column: 0 },
        end: { line: endIdx, column: endCol },
      },
      lineStyle: {
        backgroundColor: colors.accentTint,
      },
      gutter: {
        placement: "lines",
        style: {
          backgroundColor: colors.accentBar,
        },
      },
      overviewRuler: {
        style: {
          backgroundColor: colors.accentBar,
        },
      },
    },
  ];
}

export interface RightPaneProps {
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  onSetTheme: (mode: ThemeMode) => void;
  onRequestMerge: () => void;
  /** Right-panel plugin host (omitted in isolated component tests -> plugin view stays empty). */
  pluginHost?: PluginHost;
}

export function RightPane(props: RightPaneProps) {
  const { store } = props;

  const imgZoom = signal<number>(1);
  const imgBgMode = signal<"dark" | "light" | "neutral">("dark");
  const mdShowSource = signal<boolean>(false);
  const codeHasSelection = signal<boolean>(false);
  const mdSourceHasSelection = signal<boolean>(false);
  let codeEditorRef: EditorRef | null = null;
  let mdSourceEditorRef: EditorRef | null = null;

  const hasNonEmptyEditorSelection = (selections: readonly EditorSelection[]): boolean =>
    selections.some(
      (s) => s.anchor.line !== s.head.line || s.anchor.column !== s.head.column,
    );

  const openRightDocumentContextMenu = (req: {
    path: string;
    name: string;
    line?: number;
    endLine?: number;
    sourceProjectId?: string;
    sourceAgentId?: string;
    selectedSnapshot?: string;
    hasSelectionHint?: boolean;
    getSelectedText?: () => Promise<string>;
    at: { x: number; y: number };
  }) => {
    const loc = store.locale();
    const target = store.resolveDocumentTarget({
      path: req.path,
      name: req.name,
      sourceProjectId: req.sourceProjectId,
      sourceAgentId: req.sourceAgentId,
    });
    const shortTarget = formatShortTargetLabel(target.label);
    const sendLabel = shortTarget
      ? t(loc, "rightPane.ctxSendToChatTarget", { target: shortTarget })
      : t(loc, "rightPane.ctxSendToChat");
    const initialSnap = req.selectedSnapshot?.trim() ?? "";
    const hasSelHint = Boolean(req.hasSelectionHint || initialSnap);
    // Capture live selection eagerly when the context menu opens, before clicking a menu item clears focus/selection.
    const capturedSelectionPromise: Promise<string> = initialSnap
      ? Promise.resolve(initialSnap)
      : req.getSelectedText
        ? req
            .getSelectedText()
            .then((live) => live.trim())
            .catch(() => "")
        : Promise.resolve("");

    const readSelection = (): Promise<string> => capturedSelectionPromise;

    const entries: ContextMenuEntry[] = [
      {
        testID: "ctx-right-copy",
        label: hasSelHint ? t(loc, "common.copy") : t(loc, "rightPane.ctxCopyPath"),
        icon: "file-text",
        ...(hasSelHint ? { shortcut: platform.os === "macos" ? "⌘C" : "Ctrl+C" } : {}),
        disabled: !hasSelHint && !req.path.trim(),
        onSelect: () => {
          void readSelection().then((sel) => {
            const payload = sel || req.path.trim();
            if (payload) void Clipboard.writeText(payload);
          });
        },
      },
      {
        testID: "ctx-right-send-to-chat",
        label: sendLabel,
        icon: "chat",
        disabled: !req.path.trim() && !hasSelHint,
        onSelect: () => {
          void readSelection().then((sel) => {
            store.sendDocumentToSession({
              path: req.path,
              name: req.name,
              line: req.line,
              endLine: req.endLine,
              selectedText: sel || undefined,
              sourceProjectId: req.sourceProjectId,
              sourceAgentId: req.sourceAgentId,
            });
          });
        },
      },
    ];
    openContextMenu(entries, req.at);
  };

  const view = () => store.rightView();

  // Cache last payload for parameterized file-preview views so outgoing slots keep rendering while sliding out.
  const lastCodeView = signal<Extract<RightPaneViewState, { kind: "code" }> | null>(null);
  const lastMdView = signal<Extract<RightPaneViewState, { kind: "md" }> | null>(null);
  const lastImgView = signal<Extract<RightPaneViewState, { kind: "img" }> | null>(null);
  // Plugin view keeps showing its last plugin while sliding out (no launcher flash).
  const lastPluginViewId = signal<string | null>(null);
  const lastRemotePeerId = signal<string | null>(null);
  const lastReleaseTimelineTarget = signal<{
    projectId: string;
    initialChannel?: string | null;
  } | null>(null);
  const lastReleaseMatrixTarget = signal<{
    projectId: string;
    initialChannel?: string | null;
  } | null>(null);
  const pluginWorkspaceId = () => store.activeProjectId() || "anna";
  effect(() => {
    const v = view();
    if (v.kind === "plugin") lastPluginViewId.set(v.pluginId);
    if (v.kind === "remote_peer") lastRemotePeerId.set(v.peerId);
    if (v.kind === "release_timeline") {
      lastReleaseTimelineTarget.set({
        projectId: v.projectId,
        initialChannel: v.initialChannel ?? null,
      });
    }
    if (v.kind === "release_matrix") {
      lastReleaseMatrixTarget.set({
        projectId: v.projectId,
        initialChannel: v.initialChannel ?? null,
      });
    }
  });
  // Host 2.0: header "detach / dock" button for the shown plugin (available whenever desktop windows work).
  const pluginWindowTarget = () => {
    const v = view();
    const host = props.pluginHost;
    if (v.kind !== "plugin" || !v.pluginId || !host || !host.runtime.windowAvailable()) return null;
    const li = host.runtime.getInstance(`${v.pluginId}@${pluginWorkspaceId()}`);
    if (!li || li.status() !== "ready") return null;
    return { li, windowed: li.windowMode() === "window" };
  };

  effect(() => {
    const v = view();
    if (v.kind === "code") {
      const prev = lastCodeView();
      if (!prev || prev.path !== v.path || prev.navSeq !== v.navSeq) {
        codeHasSelection.set(false);
      }
      lastCodeView.set(v);
      if (v.line && !v.error && codeEditorRef) {
        const totalLines = Math.max(1, v.content.split(/\r?\n/).length);
        const targetIdx = Math.min(totalLines - 1, Math.max(0, Math.floor(v.line) - 1));
        codeEditorRef.goToLine(targetIdx);
      }
    } else if (v.kind === "md") {
      const prev = lastMdView();
      if (!prev || prev.path !== v.path || prev.navSeq !== v.navSeq) {
        mdShowSource.set(false);
        mdSourceHasSelection.set(false);
      }
      lastMdView.set(v);
    } else if (v.kind === "img") {
      lastImgView.set(v);
    }
  });

  effect(() => {
    const v = view();
    if (v.kind === "md" && mdShowSource() && v.line && !v.error && mdSourceEditorRef) {
      const totalLines = Math.max(1, v.markdown.split(/\r?\n/).length);
      const targetIdx = Math.min(totalLines - 1, Math.max(0, Math.floor(v.line) - 1));
      mdSourceEditorRef.goToLine(targetIdx);
    }
  });

  // Directional horizontal slide controller matching TopBar button order (`files → calendar → audit → overview → settings`).
  // C-050: only the high-frequency Briefing (overview) stays alive for good; the heavy low-frequency
  // views (calendar / audit / files / settings) stay hot for 15s after they slide out, then unmount
  // (their data lives in the Store, so a later visit rebuilds them without refetching history).
  const viewTabs = createSlidingTabs<SlidingTabDef<RightPaneViewKind>>({
    tabs: () => RIGHT_PANE_VIEW_ORDER,
    active: () => view().kind,
    onChange: () => {},
    keepAliveIds: ["overview"],
    ttlKeepAliveIds: ["calendar", "audit", "files", "settings", "side_chat"],
  });

  const activeDiffFileShort = () => {
    const ag = store.activeAgent();
    const idx = Math.min(store.activeProject().selectedFileIdx, Math.max(0, ag.files.length - 1));
    const f = ag.files[idx];
    if (!f) return ag.code;
    return f.path.split("/").pop() ?? f.path;
  };

  const headerIcon = (): SolarIconName => {
    const v = view();
    if (v.kind === "overview") return "briefing";
    if (v.kind === "calendar") return "calendar";
    if (v.kind === "audit") return "audit";
    if (v.kind === "files") return "folder-tree";
    if (v.kind === "diff") return "diff";
    if (v.kind === "code") return "file-code";
    if (v.kind === "md") return "file-text";
    if (v.kind === "img") return "image";
    if (v.kind === "plugin") return "widget";
    if (v.kind === "side_chat") return "chat";
    if (v.kind === "remote_peer") return "globe";
    if (v.kind === "release_timeline") return "clock";
    if (v.kind === "release_matrix") return "box";
    return "settings";
  };

  const headerTitle = () => {
    const v = view();
    if (v.kind === "overview") {
      return t(store.locale(), "rightPane.overviewHeader");
    }
    if (v.kind === "calendar") {
      return t(store.locale(), "rightPane.calendarHeader");
    }
    if (v.kind === "audit") {
      return t(store.locale(), "rightPane.auditHeader");
    }
    if (v.kind === "files") {
      return t(store.locale(), "rightPane.filesHeader", { name: store.activeProject().name });
    }
    if (v.kind === "diff") return `DIFF · ${activeDiffFileShort()}`;
    if (v.kind === "code") {
      return `CODE · ${resolveFileViewerDisplayName({ path: v.path, explicitTitle: v.name })}`;
    }
    if (v.kind === "md") {
      return `MD · ${resolveFileViewerDisplayName({
        path: v.path,
        explicitTitle: v.name,
        content: v.markdown,
      })}`;
    }
    if (v.kind === "img") return `IMG · ${v.name}`;
    if (v.kind === "plugin") {
      const entry = v.pluginId ? props.pluginHost?.registry.get(v.pluginId) : undefined;
      if (!entry) return t(store.locale(), "rightPane.pluginsHeader");
      const live = props.pluginHost?.runtime.getInstance(`${entry.manifest.id}@${pluginWorkspaceId()}`);
      const sub = live?.title();
      const name = pluginDisplayName(entry.manifest, store.locale());
      return t(store.locale(), "rightPane.pluginHeader", { name: sub ? `${name} · ${sub}` : name });
    }
    if (v.kind === "side_chat") {
      return t(store.locale(), "sideThread.paneHeader");
    }
    if (v.kind === "remote_peer") {
      const peer = store.remotePeers().find((p) => p.id === v.peerId);
      return peer
        ? resolveRemotePeerDisplayName(peer)
        : t(store.locale(), "remoteNodes.panelHeaderFallback");
    }
    if (v.kind === "release_timeline") {
      const proj =
        store.activeProjects().find((p) => p.id === v.projectId) ??
        store.archivedProjects().find((p) => p.id === v.projectId) ??
        null;
      const suffix = t(store.locale(), "releaseTimeline.headerSuffix");
      return proj?.name ? `${proj.name} · ${suffix}` : t(store.locale(), "releaseTimeline.headerFallback");
    }
    if (v.kind === "release_matrix") {
      const proj =
        store.activeProjects().find((p) => p.id === v.projectId) ??
        store.archivedProjects().find((p) => p.id === v.projectId) ??
        null;
      const suffix = t(store.locale(), "releaseMatrix.headerSuffix");
      return proj?.name ? `${proj.name} · ${suffix}` : t(store.locale(), "releaseMatrix.headerFallback");
    }
    return t(store.locale(), "rightPane.tabSettings");
  };

  const filePreviewPath = (): string | undefined => {
    const v = view();
    if (v.kind === "code" || v.kind === "md" || v.kind === "img") {
      return v.path?.trim() || undefined;
    }
    return undefined;
  };

  const backButtonMeta = () => {
    const v = view();
    const loc = store.locale();
    if (v.kind === "diff" && v.returnTo?.kind === "release_timeline") {
      return {
        label: t(loc, "rightPane.backToTimeline"),
        a11y: t(loc, "rightPane.backToTimelineA11y"),
        showLabel: true,
      };
    }
    if (v.kind === "diff" && v.returnTo?.kind === "release_matrix") {
      return {
        label: t(loc, "rightPane.backToMatrix"),
        a11y: t(loc, "rightPane.backToMatrixA11y"),
        showLabel: true,
      };
    }
    if (v.kind === "side_chat") {
      const key = resolveSideCollapseA11yKey(store.allSideThreads());
      return {
        label: t(loc, key),
        a11y: t(loc, key),
        showLabel: false,
      };
    }
    return {
      label: t(loc, "rightPane.backToBriefing"),
      a11y: t(loc, "rightPane.backToBriefingA11y"),
      showLabel: false,
    };
  };

  const imgStageBg = () => {
    const m = imgBgMode();
    if (m === "dark") return "#20252E";
    if (m === "light") return "#ECEFF4";
    return "#434C5E";
  };

  return (
    <View
      testID="right-pane"
      style={{
        flex: 1,
        minWidth: 0,
        flexDirection: "column",
        ...floatingPaneStyle(props.palette()),
      }}
    >
      {/* =================================================================
          MINIMAL SINGLE HEADER ("Show Whatever You Open" — Exclusive View)
          ================================================================= */}
      {/* Single 40px borderless floating-card header */}
      <View
        testID="right-pane-header"
        style={{
          height: SHELL_METRICS.rightPaneHeaderHeight,
          minHeight: SHELL_METRICS.rightPaneHeaderHeight,
          flexShrink: 0,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          backgroundColor: props.palette().bgFloatingPane,
          paddingHorizontal: LAYOUT_SPACE.paneHeaderPadX,
          gap: LAYOUT_SPACE.inlineGroup,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: LAYOUT_SPACE.inlineGroup, flex: 1, minWidth: 0 }}>
          {/* Back button: returns to parent view (Timeline / Matrix) when inspecting Diff from there, else ANNA's Debrief */}
          <View
            role="button"
            testID="right-back-overview-btn"
            accessibilityLabel={backButtonMeta().a11y}
            tooltip={
              <Tooltip
                placement="bottom"
                offset={6}
                delay={180}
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
                    fontSize: fs(12),
                    color: props.palette().textPrimary,
                  }}
                >
                  {backButtonMeta().label}
                </Text>
              </Tooltip>
            }
            onPress={() => store.returnFromDiffView()}
            hoverStyle={{ backgroundColor: props.palette().bgHover }}
            style={{
              ...HOVER_TRANSITION,
              display: view().kind !== "overview" ? "flex" : "none",
              ...(backButtonMeta().showLabel
                ? { paddingHorizontal: 9, height: 28, flexDirection: "row" as const, gap: 4 }
                : { width: 28, height: 28 }),
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: props.palette().bgSurface,
              borderWidth: 1,
              borderColor: props.palette().lineSubtle,
              borderRadius: 999,
              flexShrink: 0,
              cursor: "pointer",
            }}
          >
            <SolarIcon name="arrow-left" size={14} color={props.palette().textPrimary} />
            <If when={backButtonMeta().showLabel}>
              <Text
                testID="right-back-label"
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11.5),
                  fontWeight: "600",
                  color: props.palette().textPrimary,
                  numberOfLines: 1,
                }}
              >
                {backButtonMeta().label}
              </Text>
            </If>
          </View>

          <View style={{ display: view().kind !== "overview" ? "flex" : "none", flexShrink: 0 }}>
            <SolarIcon
              name={headerIcon()}
              size={16}
              color={props.palette().textPrimary}
            />
          </View>
          <View
            testID="right-pane-title-wrap"
            accessibilityLabel={filePreviewPath()}
            tooltip={filePreviewPath()}
            style={{ flex: 1, minWidth: 0 }}
          >
            <Text
              testID="right-pane-title"
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(12),
                fontWeight: "700",
                letterSpacing: 0.4,
                color: props.palette().textPrimary,
                numberOfLines: 1,
              }}
            >
              {headerTitle()}
            </Text>
          </View>
        </View>
        <If when={view().kind === "side_chat"}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <Text
              testID="side-pane-ephemeral-badge"
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(10.5),
                color: props.palette().textFaint,
                flexShrink: 0,
              }}
            >
              {t(store.locale(), "sideThread.burnTag")}
            </Text>
            <View
              role="button"
              testID="side-pane-minimize-btn"
              accessibilityLabel={t(store.locale(), resolveSideCollapseA11yKey(store.allSideThreads()))}
              tooltip={
                <Tooltip
                  placement="bottom"
                  offset={6}
                  delay={180}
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
                      fontSize: fs(12),
                      color: props.palette().textPrimary,
                    }}
                  >
                    {t(store.locale(), resolveSideCollapseA11yKey(store.allSideThreads()))}
                  </Text>
                </Tooltip>
              }
              onPress={() => store.collapseSideChatPane()}
              hoverStyle={{
                backgroundColor: props.palette().bgHover,
                borderColor: props.palette().lineDefault,
              }}
              style={{
                ...HOVER_TRANSITION,
                width: 26,
                height: 26,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: props.palette().radius.md,
                backgroundColor: props.palette().bgSurface,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
                cursor: "pointer",
              }}
            >
              <SolarIcon name="fold-all" size={14} color={props.palette().textSecondary} />
            </View>
            <View
              role="button"
              testID="side-pane-close-btn"
              accessibilityLabel={t(store.locale(), "sideThread.closeAndDestroyA11y")}
              tooltip={
                <Tooltip
                  placement="bottom"
                  offset={6}
                  delay={180}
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
                      fontSize: fs(12),
                      color: props.palette().redText,
                    }}
                  >
                    {t(store.locale(), "sideThread.closeAndDestroyA11y")}
                  </Text>
                </Tooltip>
              }
              onPress={() => void store.closeAndDestroySideChat()}
              hoverStyle={{
                backgroundColor: props.palette().redTint,
                borderColor: hexToRgba(props.palette().red, 0.35),
              }}
              style={{
                ...HOVER_TRANSITION,
                width: 26,
                height: 26,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: props.palette().radius.md,
                backgroundColor: props.palette().bgSurface,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
                cursor: "pointer",
              }}
            >
              <SolarIcon name="close" size={13} color={props.palette().textSecondary} />
            </View>
          </View>
        </If>
        <If when={pluginWindowTarget()}>
          {(target) => (
            <View
              role="button"
              testID="right-plugin-window-btn"
              accessibilityLabel={target().windowed ? pluginWindowText(store.locale()).dock : pluginWindowText(store.locale()).detach}
              tooltip={target().windowed ? pluginWindowText(store.locale()).dock : pluginWindowText(store.locale()).detach}
              accessibilityState={{ selected: target().windowed }}
              onPress={() => {
                const li = target().li;
                props.pluginHost?.runtime.setWindowMode(li.key, li.windowMode() === "window" ? "docked" : "window", { byHost: true });
              }}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                ...HOVER_TRANSITION,
                width: 24,
                height: 24,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: props.palette().radius.sm,
                flexShrink: 0,
                cursor: "pointer",
              }}
            >
              <SolarIcon name={target().windowed ? "sidebar-right" : "external-link"} size={14} color={props.palette().textSecondary} />
            </View>
          )}
        </If>
        <If when={view().kind === "plugin" && (view() as { pluginId: string | null }).pluginId !== null}>
          <View
            role="button"
            testID="right-plugin-launcher-btn"
            accessibilityLabel={t(store.locale(), "plugins.backToLauncher")}
            tooltip={t(store.locale(), "plugins.backToLauncher")}
            onPress={() => store.openPluginView(null)}
            hoverStyle={{ backgroundColor: props.palette().bgHover }}
            style={{
              ...HOVER_TRANSITION,
              width: 24,
              height: 24,
              alignItems: "center",
              justifyContent: "center",
              borderRadius: props.palette().radius.sm,
              flexShrink: 0,
              cursor: "pointer",
            }}
          >
            <SolarIcon name="widget" size={14} color={props.palette().textSecondary} />
          </View>
        </If>
      </View>

      {/* =================================================================
          MAIN BODY: Directional Sliding View (follows TopBar left-to-right button order)
          Memory is unified inside ANNA CenterStage's Memory tab (no duplicate right memory sidebar).
          ================================================================= */}
      <SlidingTabContent
        controller={viewTabs}
        slotBackgroundColor={() => props.palette().bgFloatingPane}
        testID="right-pane-view-body"
        slotTestID={(kind) => `right-pane-slot-${kind}`}
        renderContent={(slotKind) => {
          if (slotKind === "overview") {
            return (
              <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
                <OverviewPane
                  store={store}
                  palette={props.palette}
                  themeMode={props.themeMode}
                  onRequestMerge={props.onRequestMerge}
                />
              </View>
            );
          }
          if (slotKind === "calendar") {
            return (
              <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
                <CalendarPane store={store} palette={props.palette} />
              </View>
            );
          }
          if (slotKind === "audit") {
            return (
              <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
                <SettingsAuditTab store={store} palette={props.palette} />
              </View>
            );
          }
          if (slotKind === "files") {
            return (
              <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
                <FileTreePane store={store} palette={props.palette} />
              </View>
            );
          }
          if (slotKind === "release_timeline") {
            const activeTarget = () => {
              const v = view();
              if (v.kind === "release_timeline") {
                return { projectId: v.projectId, initialChannel: v.initialChannel ?? null };
              }
              return lastReleaseTimelineTarget();
            };
            const activeProjectId = () => activeTarget()?.projectId ?? "";
            const activeInitialChannel = () => activeTarget()?.initialChannel ?? null;
            return (
              <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
                <If when={Boolean(activeProjectId())}>
                  <ReleaseTimelinePane
                    store={store}
                    palette={props.palette}
                    themeMode={props.themeMode}
                    projectId={activeProjectId}
                    initialChannel={activeInitialChannel}
                  />
                </If>
              </View>
            );
          }
          if (slotKind === "release_matrix") {
            const activeTarget = () => {
              const v = view();
              if (v.kind === "release_matrix") {
                return { projectId: v.projectId, initialChannel: v.initialChannel ?? null };
              }
              return lastReleaseMatrixTarget();
            };
            const activeProjectId = () => activeTarget()?.projectId ?? "";
            const activeInitialChannel = () => activeTarget()?.initialChannel ?? null;
            return (
              <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
                <If when={Boolean(activeProjectId())}>
                  <ReleaseMatrixPane
                    store={store}
                    palette={props.palette}
                    themeMode={props.themeMode}
                    projectId={activeProjectId}
                    initialChannel={activeInitialChannel}
                  />
                </If>
              </View>
            );
          }
          if (slotKind === "side_chat") {
            return (
              <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
                <SideChatPane
                  store={store}
                  palette={props.palette}
                  themeMode={props.themeMode}
                />
              </View>
            );
          }
          if (slotKind === "diff") {
            return (
              <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
                <DiffReviewPane
                  store={store}
                  palette={props.palette}
                  themeMode={props.themeMode}
                  onRequestMerge={props.onRequestMerge}
                />
              </View>
            );
          }
          if (slotKind === "settings") {
            return (
              <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
                <SettingsPane
                  store={store}
                  palette={props.palette}
                  themeMode={props.themeMode}
                  onSetTheme={props.onSetTheme}
                  pluginManager={props.pluginHost?.manager}
                />
              </View>
            );
          }
          if (slotKind === "remote_peer") {
            const activePeerId = () => {
              const v = view();
              return v.kind === "remote_peer" ? v.peerId : (lastRemotePeerId() ?? "");
            };
            return (
              <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
                <If when={Boolean(activePeerId())}>
                  <RemotePeerPane
                    store={store}
                    palette={props.palette}
                    themeMode={props.themeMode}
                    peerId={activePeerId}
                  />
                </If>
              </View>
            );
          }
          return (
          <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
            {/* VIEW: PLUGIN (Right-panel plugin host: launcher or a live self-drawn plugin instance) */}
            <If when={slotKind === "plugin" ? props.pluginHost : undefined}>
              {(host) => (
                <PluginPanelHost
                  runtime={host().runtime}
                  manager={host().manager}
                  pluginId={() => {
                    const v = view();
                    return v.kind === "plugin" ? v.pluginId : lastPluginViewId();
                  }}
                  workspaceId={pluginWorkspaceId}
                  locale={store.locale}
                  palette={props.palette}
                  onOpenPlugin={(id) => {
                    if (!id) {
                      store.openPluginView(null);
                      return;
                    }
                    void host().manager.launchPlugin(id, {
                      workspaceId: pluginWorkspaceId(),
                      openInSidebar: () => store.openPluginView(id),
                    });
                  }}
                />
              )}
            </If>

            {/* VIEW: CODE (Pure Read-Only Native Editor with Line Anchor Highlight & External Open) */}
            <If when={slotKind === "code"}>
              {() => {
                const codeView = () => {
                  const v = view();
                  return v.kind === "code" ? v : lastCodeView();
                };
                return (
                  <If when={codeView()}>
                    {(cv) => {
                      const lineBadge = () => formatLineAnchorBadge(cv().line, cv().endLine);
                      const decorations = () =>
                        buildLineHighlightDecorations(cv().content, cv().line, cv().endLine, {
                          accentTint: props.palette().accentTint,
                          accentBar: props.palette().accentBar,
                        });
                      return (
                        <View testID="right-code-pane" style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                              paddingHorizontal: LAYOUT_SPACE.paneHeaderPadX,
                              paddingVertical: SPACE[1],
                              backgroundColor: props.palette().bgFloatingPane,
                              gap: LAYOUT_SPACE.inlineGroup,
                            }}
                          >
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                              <Text
                                style={{
                                  fontFamily: FONT_MONO,
                                  fontSize: fs(11),
                                  color: props.palette().textMuted,
                                  numberOfLines: 1,
                                  flexShrink: 1,
                                }}
                              >
                                {cv().path} · {t(store.locale(), "rightPane.badgeReadOnly")}
                              </Text>
                              <If when={lineBadge()}>
                                {(badge) => (
                                  <View
                                    testID="right-code-line-badge"
                                    style={{
                                      paddingHorizontal: 6,
                                      paddingVertical: 1,
                                      backgroundColor: props.palette().accentTint,
                                      borderRadius: props.palette().radius.sm,
                                      flexShrink: 0,
                                    }}
                                  >
                                    <Text
                                      style={{
                                        fontFamily: FONT_MONO,
                                        fontSize: fs(10),
                                        fontWeight: "700",
                                        color: props.palette().accentText,
                                      }}
                                    >
                                      {badge()}
                                    </Text>
                                  </View>
                                )}
                              </If>
                            </View>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                              <View
                                role="button"
                                testID="right-code-open-external-btn"
                                onPress={() =>
                                  void store.openLocalFilePath(
                                    cv().path,
                                    isHtmlFilePath(cv().path) ? "browser" : "open",
                                  )
                                }
                                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                style={{
                                  ...HOVER_TRANSITION,
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: 5,
                                  paddingHorizontal: 10,
                                  paddingVertical: 4,
                                  backgroundColor: props.palette().bgSurface,
                                  borderWidth: 1,
                                  borderColor: props.palette().lineSubtle,
                                  borderRadius: props.palette().radius.pill,
                                  cursor: "pointer",
                                }}
                              >
                                <SolarIcon name="external-link" size={12} color={props.palette().textPrimary} />
                                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textPrimary }}>
                                  {t(store.locale(), "rightPane.openExternal")}
                                </Text>
                              </View>
                              <View
                                role="button"
                                testID="right-code-open-ide-btn"
                                onPress={() =>
                                  void store.openFileInPreferredIde(
                                    store.activeProject().path,
                                    cv().path,
                                    cv().line,
                                  )
                                }
                                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                style={{
                                  ...HOVER_TRANSITION,
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: 5,
                                  paddingHorizontal: 10,
                                  paddingVertical: 4,
                                  backgroundColor: props.palette().bgSurface,
                                  borderWidth: 1,
                                  borderColor: props.palette().lineSubtle,
                                  borderRadius: props.palette().radius.pill,
                                  cursor: "pointer",
                                }}
                              >
                                <SolarIcon name="file-code" size={12} color={props.palette().textPrimary} />
                                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textPrimary }}>
                                  {IDE_DISPLAY_NAME[store.settings().guardrails.preferredIde]}
                                </Text>
                              </View>
                            </View>
                          </View>

                          <If
                            when={!cv().error}
                            else={
                              <View
                                testID="right-code-error"
                                style={{
                                  flex: 1,
                                  padding: 20,
                                  gap: 10,
                                  justifyContent: "center",
                                  alignItems: "flex-start",
                                }}
                              >
                                <Text
                                  style={{
                                    fontFamily: FONT_MONO,
                                    fontSize: fs(13),
                                    fontWeight: "700",
                                    color: props.palette().textPrimary,
                                  }}
                                >
                                  {t(store.locale(), "rightPane.previewUnavailable")}
                                </Text>
                                <Text
                                  style={{
                                    fontFamily: FONT_MONO,
                                    fontSize: fs(12),
                                    color: props.palette().textMuted,
                                  }}
                                >
                                  {cv().error}
                                </Text>
                              </View>
                            }
                          >
                            <View
                              testID="right-code-viewer-wrap"
                              style={{ flex: 1, minHeight: 0 }}
                              onContextMenu={(e: ContextMenuEvent) => {
                                const cur = cv();
                                openRightDocumentContextMenu({
                                  path: cur.path,
                                  name: cur.name,
                                  line: cur.line,
                                  endLine: cur.endLine,
                                  sourceProjectId: cur.sourceProjectId,
                                  sourceAgentId: cur.sourceAgentId,
                                  hasSelectionHint: codeHasSelection(),
                                  getSelectedText: () =>
                                    codeEditorRef ? codeEditorRef.selectedText() : Promise.resolve(""),
                                  at: { x: e.pagePosition.x, y: e.pagePosition.y },
                                });
                              }}
                            >
                              <Editor
                                ref={(el) => {
                                  codeEditorRef = el;
                                  const cur = cv();
                                  if (el && cur.line && !cur.error) {
                                    const totalLines = Math.max(1, cur.content.split(/\r?\n/).length);
                                    const targetIdx = Math.min(
                                      totalLines - 1,
                                      Math.max(0, Math.floor(cur.line) - 1),
                                    );
                                    el.goToLine(targetIdx);
                                  }
                                }}
                                testID="native-readonly-code-viewer"
                                value={cv().content}
                                language={cv().language}
                                decorations={decorations()}
                                readOnly
                                lineNumbers
                                activeLine={false}
                                folding
                                fontFamily={FONT_MONO}
                                fontSize={fs(12)}
                                lineHeight={20}
                                onSelectionChange={(e) => {
                                  codeHasSelection.set(hasNonEmptyEditorSelection(e.selections));
                                }}
                                onContextMenu={(e) => {
                                  const cur = cv();
                                  openRightDocumentContextMenu({
                                    path: cur.path,
                                    name: cur.name,
                                    line: cur.line,
                                    endLine: cur.endLine,
                                    sourceProjectId: cur.sourceProjectId,
                                    sourceAgentId: cur.sourceAgentId,
                                    hasSelectionHint: codeHasSelection(),
                                    getSelectedText: () =>
                                      codeEditorRef ? codeEditorRef.selectedText() : Promise.resolve(""),
                                    at: { x: e.x, y: e.y },
                                  });
                                }}
                                style={{ flex: 1, backgroundColor: props.palette().bgDiff }}
                              />
                            </View>
                          </If>
                        </View>
                      );
                    }}
                  </If>
                );
              }}
            </If>

            {/* VIEW: MD (Native Markdown Reader via nsh/base TextView + Source Toggle & External Open) */}
            <If when={slotKind === "md"}>
              {() => {
                const mdView = () => {
                  const v = view();
                  return v.kind === "md" ? v : lastMdView();
                };
                return (
                  <If when={mdView()}>
                    {(mv) => {
                      const lineBadge = () => formatLineAnchorBadge(mv().line, mv().endLine);
                      const sourceDecorations = () =>
                        buildLineHighlightDecorations(mv().markdown, mv().line, mv().endLine, {
                          accentTint: props.palette().accentTint,
                          accentBar: props.palette().accentBar,
                        });
                      return (
                        <View testID="right-md-pane" style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                              paddingHorizontal: LAYOUT_SPACE.paneHeaderPadX,
                              paddingVertical: SPACE[1],
                              backgroundColor: props.palette().bgFloatingPane,
                              gap: LAYOUT_SPACE.inlineGroup,
                            }}
                          >
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                              <Text
                                style={{
                                  fontFamily: FONT_MONO,
                                  fontSize: fs(11),
                                  color: props.palette().textMuted,
                                  numberOfLines: 1,
                                  flexShrink: 1,
                                }}
                              >
                                {mv().path}
                              </Text>
                              <If when={lineBadge()}>
                                {(badge) => (
                                  <View
                                    testID="right-md-line-badge"
                                    style={{
                                      paddingHorizontal: 6,
                                      paddingVertical: 1,
                                      backgroundColor: props.palette().accentTint,
                                      borderRadius: props.palette().radius.sm,
                                      flexShrink: 0,
                                    }}
                                  >
                                    <Text
                                      style={{
                                        fontFamily: FONT_MONO,
                                        fontSize: fs(10),
                                        fontWeight: "700",
                                        color: props.palette().accentText,
                                      }}
                                    >
                                      {badge()}
                                    </Text>
                                  </View>
                                )}
                              </If>
                            </View>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                              <View
                                role="button"
                                testID="right-md-toggle-source-btn"
                                onPress={() => mdShowSource.set(!mdShowSource())}
                                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                style={{
                                  ...HOVER_TRANSITION,
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: 4,
                                  paddingHorizontal: 8,
                                  paddingVertical: 4,
                                  backgroundColor: mdShowSource()
                                    ? props.palette().bgActive
                                    : props.palette().bgSurface,
                                  borderWidth: 1,
                                  borderColor: props.palette().lineSubtle,
                                  borderRadius: props.palette().radius.sm,
                                  cursor: "pointer",
                                }}
                              >
                                <SolarIcon
                                  name={mdShowSource() ? "file-text" : "file-code"}
                                  size={12}
                                  color={props.palette().textSecondary}
                                />
                                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textPrimary }}>
                                  {mdShowSource()
                                    ? t(store.locale(), "rightPane.mdViewRendered")
                                    : t(store.locale(), "rightPane.mdViewSource")}
                                </Text>
                              </View>
                              <View
                                role="button"
                                testID="right-md-open-external-btn"
                                onPress={() => void store.openLocalFilePath(mv().path, "open")}
                                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                style={{
                                  ...HOVER_TRANSITION,
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: 5,
                                  paddingHorizontal: 10,
                                  paddingVertical: 4,
                                  backgroundColor: props.palette().bgSurface,
                                  borderWidth: 1,
                                  borderColor: props.palette().lineSubtle,
                                  borderRadius: props.palette().radius.pill,
                                  cursor: "pointer",
                                }}
                              >
                                <SolarIcon name="external-link" size={12} color={props.palette().textPrimary} />
                                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textPrimary }}>
                                  {t(store.locale(), "rightPane.openExternal")}
                                </Text>
                              </View>
                            </View>
                          </View>

                          <If
                            when={!mv().error}
                            else={
                              <View
                                testID="right-md-error"
                                style={{
                                  flex: 1,
                                  padding: 20,
                                  gap: 10,
                                  justifyContent: "center",
                                  alignItems: "flex-start",
                                }}
                              >
                                <Text
                                  style={{
                                    fontFamily: FONT_MONO,
                                    fontSize: fs(13),
                                    fontWeight: "700",
                                    color: props.palette().textPrimary,
                                  }}
                                >
                                  {t(store.locale(), "rightPane.previewUnavailable")}
                                </Text>
                                <Text
                                  style={{
                                    fontFamily: FONT_MONO,
                                    fontSize: fs(12),
                                    color: props.palette().textMuted,
                                  }}
                                >
                                  {mv().error}
                                </Text>
                              </View>
                            }
                          >
                            <If
                              when={!mdShowSource()}
                              else={
                                <View
                                  testID="right-md-source-viewer-wrap"
                                  style={{ flex: 1, minHeight: 0 }}
                                  onContextMenu={(e: ContextMenuEvent) => {
                                    const cur = mv();
                                    openRightDocumentContextMenu({
                                      path: cur.path,
                                      name: cur.name,
                                      line: cur.line,
                                      endLine: cur.endLine,
                                      sourceProjectId: cur.sourceProjectId,
                                      sourceAgentId: cur.sourceAgentId,
                                      hasSelectionHint: mdSourceHasSelection(),
                                      getSelectedText: () =>
                                        mdSourceEditorRef
                                          ? mdSourceEditorRef.selectedText()
                                          : Promise.resolve(""),
                                      at: { x: e.pagePosition.x, y: e.pagePosition.y },
                                    });
                                  }}
                                >
                                  <Editor
                                    ref={(el) => {
                                      mdSourceEditorRef = el;
                                      const cur = mv();
                                      if (el && cur.line && !cur.error) {
                                        const totalLines = Math.max(
                                          1,
                                          cur.markdown.split(/\r?\n/).length,
                                        );
                                        const targetIdx = Math.min(
                                          totalLines - 1,
                                          Math.max(0, Math.floor(cur.line) - 1),
                                        );
                                        el.goToLine(targetIdx);
                                      }
                                    }}
                                    testID="native-md-source-viewer"
                                    value={mv().markdown}
                                    language="markdown"
                                    decorations={sourceDecorations()}
                                    readOnly
                                    lineNumbers
                                    activeLine={false}
                                    folding
                                    fontFamily={FONT_MONO}
                                    fontSize={fs(12)}
                                    lineHeight={20}
                                    onSelectionChange={(e) => {
                                      mdSourceHasSelection.set(hasNonEmptyEditorSelection(e.selections));
                                    }}
                                    onContextMenu={(e) => {
                                      const cur = mv();
                                      openRightDocumentContextMenu({
                                        path: cur.path,
                                        name: cur.name,
                                        line: cur.line,
                                        endLine: cur.endLine,
                                        sourceProjectId: cur.sourceProjectId,
                                        sourceAgentId: cur.sourceAgentId,
                                        hasSelectionHint: mdSourceHasSelection(),
                                        getSelectedText: () =>
                                          mdSourceEditorRef
                                            ? mdSourceEditorRef.selectedText()
                                            : Promise.resolve(""),
                                        at: { x: e.x, y: e.y },
                                      });
                                    }}
                                    style={{ flex: 1, backgroundColor: props.palette().bgDiff }}
                                  />
                                </View>
                              }
                            >
                              <Scroll {...glideScroll()}
                                style={{ flex: 1 }}
                                contentStyle={{ padding: 16 }}
                                onContextMenu={(e: ContextMenuEvent) => {
                                  const cur = mv();
                                  openRightDocumentContextMenu({
                                    path: cur.path,
                                    name: cur.name,
                                    line: cur.line,
                                    endLine: cur.endLine,
                                    sourceProjectId: cur.sourceProjectId,
                                    sourceAgentId: cur.sourceAgentId,
                                    at: { x: e.pagePosition.x, y: e.pagePosition.y },
                                  });
                                }}
                              >
                                <MarkdownMessage
                                  testID="native-md-viewer"
                                  markdown={() => mv().markdown}
                                  store={store}
                                  palette={props.palette}
                                  themeMode={props.themeMode}
                                  locale={store.locale}
                                  basePath={() => parentWinPath(mv().path) ?? store.activeProject().path}
                                  sourceProjectId={() => mv().sourceProjectId}
                                  sourceAgentId={() => mv().sourceAgentId}
                                  onContextMenuRequest={(e, helpers) => {
                                    const cur = mv();
                                    const snap = helpers.selectedSnapshot();
                                    openRightDocumentContextMenu({
                                      path: cur.path,
                                      name: cur.name,
                                      line: cur.line,
                                      endLine: cur.endLine,
                                      sourceProjectId: cur.sourceProjectId,
                                      sourceAgentId: cur.sourceAgentId,
                                      selectedSnapshot: snap,
                                      hasSelectionHint: snap.length > 0,
                                      getSelectedText: helpers.getSelectedText,
                                      at: { x: e.pagePosition.x, y: e.pagePosition.y },
                                    });
                                  }}
                                />
                              </Scroll>
                            </If>
                          </If>
                        </View>
                      );
                    }}
                  </If>
                );
              }}
            </If>

            {/* VIEW: IMG (Image Previewer with Zoom & Canvas Background Toggle) */}
            <If when={slotKind === "img"}>
              {() => {
                const imgView = () => {
                  const v = view();
                  return v.kind === "img" ? v : lastImgView();
                };
                return (
                  <If when={imgView()}>
                    {(iv) => {
                      const bundled = () =>
                        iv().bundledId ? BUNDLED_IMG_MAP[iv().bundledId!] : null;
                      const baseW = () => bundled()?.baseW ?? 260;
                      const baseH = () => bundled()?.baseH ?? 200;
                      let lastImgClickAt = 0;
                      let singleClickTimer: ReturnType<typeof setTimeout> | null = null;
                      cleanup(() => {
                        if (singleClickTimer !== null) {
                          clearTimeout(singleClickTimer);
                          singleClickTimer = null;
                        }
                      });
                      const handleImgCanvasWheel = (e: WheelEvent) => {
                        if (!e.modifiers.control && !e.modifiers.platform) return;
                        const next = stepImageZoom(imgZoom(), e.delta.y);
                        if (next !== imgZoom()) imgZoom.set(next);
                      };
                      const handleImgPress = () => {
                        const now = Date.now();
                        if (now - lastImgClickAt <= 300) {
                          lastImgClickAt = 0;
                          if (singleClickTimer !== null) {
                            clearTimeout(singleClickTimer);
                            singleClickTimer = null;
                          }
                          imgZoom.set(1);
                          return;
                        }
                        lastImgClickAt = now;
                        const snap = iv();
                        const b = bundled();
                        singleClickTimer = setTimeout(() => {
                          singleClickTimer = null;
                          void store.openLocalImageLightbox(
                            snap.path,
                            snap.name,
                            b ? b.src : (snap.previewUrl ?? resolveLocalImageSrc(snap.path)),
                          );
                        }, 260);
                      };
                      return (
                        <View testID="right-img-pane" style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
                          <View
                            testID="right-img-toolbar"
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                              paddingHorizontal: LAYOUT_SPACE.paneHeaderPadX,
                              paddingVertical: SPACE[1],
                              backgroundColor: props.palette().bgFloatingPane,
                              gap: LAYOUT_SPACE.inlineGroup,
                            }}
                          >
                            <SegmentedControl<string>
                              testID="img-zoom-seg"
                              mono
                              value={() => String(Math.round(imgZoom() * 100))}
                              onChange={(pct) => {
                                const parsed = Number(pct) / 100;
                                if (Number.isFinite(parsed) && parsed > 0) imgZoom.set(parsed);
                              }}
                              palette={props.palette}
                              options={() =>
                                ZOOM_PRESETS.map((z) => {
                                  const pct = String(Math.round(z * 100));
                                  return {
                                    id: pct,
                                    label: `${pct}%`,
                                    testID: `img-zoom-${pct}`,
                                  };
                                })
                              }
                            />

                            <SegmentedControl<"dark" | "light" | "neutral">
                              testID="img-bg-seg"
                              mono
                              value={imgBgMode}
                              onChange={(bg) => imgBgMode.set(bg)}
                              palette={props.palette}
                              options={() =>
                                (["dark", "light", "neutral"] as const).map((bg) => ({
                                  id: bg,
                                  label: t(
                                    store.locale(),
                                    bg === "dark"
                                      ? "rightPane.imgBgDark"
                                      : bg === "light"
                                        ? "rightPane.imgBgLight"
                                        : "rightPane.imgBgNeutral",
                                  ),
                                  testID: `img-bg-${bg}`,
                                }))
                              }
                            />
                          </View>

                          <Scroll
                            testID="right-img-canvas"
                            onWheel={handleImgCanvasWheel}
                            {...glideScroll()}
                            style={{ flex: 1, backgroundColor: imgStageBg() }}
                            contentStyle={{
                              flexGrow: 1,
                              alignItems: "center",
                              justifyContent: "center",
                              padding: 24,
                            }}
                          >
                            <View
                              role="button"
                              testID="right-img-stage"
                              onPress={handleImgPress}
                              style={{ cursor: "pointer" }}
                            >
                              <Image
                                testID="right-img-preview-el"
                                src={
                                  bundled()
                                    ? bundled()!.src
                                    : resolveLocalImageSrc(iv().previewUrl ?? iv().path)
                                }
                                style={{
                                  width: Math.round(baseW() * imgZoom()),
                                  height: Math.round(baseH() * imgZoom()),
                                  objectFit: "contain",
                                }}
                              />
                            </View>
                          </Scroll>

                          <View
                            style={{
                              paddingHorizontal: 12,
                              paddingVertical: 6,
                              backgroundColor: props.palette().bgHeader,
                              borderTopWidth: 1,
                              borderTopColor: props.palette().lineDefault,
                            }}
                          >
                            <Text
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(11),
                                color: props.palette().textMuted,
                                numberOfLines: 1,
                              }}
                            >
                              {iv().path}
                            </Text>
                          </View>
                        </View>
                      );
                    }}
                  </If>
                );
              }}
            </If>
          </View>
          );
        }}
      />
    </View>
  );
}
