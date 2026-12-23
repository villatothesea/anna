import { effect, Scroll, signal, Text, View } from "nsh";
import { DiffView, Input, type DiffAnnotation, type DiffSide } from "nsh/base";
import type { AnnaStore } from "../client/annaClient";
import { IDE_DISPLAY_NAME } from "../client/defaults";
import type { DiffFileModel, InlineReviewComment } from "../client/types";
import { t } from "../i18n";
import {
  FONT_MONO,
  resolveProjectAccent,
  type NordPalette,
  type ThemeMode,
  fs,
} from "../theme/nord";
import { formatModelWithThinking } from "./BriefingBoard";
import { ProviderLogo, SolarIcon } from "./Icons";
import { createSlidingTabs, SlidingTabStrip } from "./SlidingTabs";
import { glideScroll } from "../theme/glideScroll";

interface RpcDiffAnnotation {
  id: string;
  filePath: string;
  lineIndex: number;
  oldLine: number | null;
  newLine: number | null;
  commentText: string;
  status: string;
  createdAt?: number;
}

interface RpcDiffLine {
  type: "add" | "del" | "ctx";
  content: string;
}

interface RpcDiffHunk {
  header: string;
  lines: RpcDiffLine[];
}

interface RpcDiffFile {
  filePath: string;
  oldPath?: string;
  flag: "A" | "M" | "D" | "R";
  add: number;
  del: number;
  hunks: RpcDiffHunk[];
}

interface RpcWorktreeDiffResult {
  subAgentId: string;
  branch: string;
  baseCommit: string;
  rawPatch: string;
  stats: { add: number; del: number };
  files: RpcDiffFile[];
  annotations?: RpcDiffAnnotation[];
}

function inferLanguageFromPath(filePath: string): string {
  const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "ts" || ext === "tsx" || ext === "mts" || ext === "cts") return "typescript";
  if (ext === "js" || ext === "jsx" || ext === "mjs" || ext === "cjs") return "javascript";
  if (ext === "rs") return "rust";
  if (ext === "json") return "json";
  if (ext === "md" || ext === "markdown") return "markdown";
  if (ext === "css" || ext === "scss") return "css";
  if (ext === "html" || ext === "htm") return "html";
  if (ext === "py") return "python";
  if (ext === "sql") return "sql";
  if (ext === "toml") return "toml";
  if (ext === "yaml" || ext === "yml") return "yaml";
  if (ext === "sh" || ext === "bash" || ext === "ps1") return "bash";
  return "text";
}

function splitRawPatchByFile(rawPatch: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!rawPatch || !rawPatch.trim()) return map;
  const normalized = rawPatch.replace(/\r\n/g, "\n");
  const chunks = normalized.split(/(?=^diff --git )/m).filter((c) => c.trim().length > 0);
  for (const chunk of chunks) {
    const plusMatch = chunk.match(/^\+\+\+ b\/(.+)$/m);
    const minusMatch = chunk.match(/^--- a\/(.+)$/m);
    const headerMatch = chunk.match(/^diff --git a\/(.+?) b\/(.+)$/m);
    const key = (plusMatch?.[1] ?? headerMatch?.[2] ?? minusMatch?.[1] ?? headerMatch?.[1] ?? "").trim();
    if (key) {
      map.set(key.replace(/\\/g, "/"), chunk.endsWith("\n") ? chunk : `${chunk}\n`);
    }
  }
  return map;
}

function synthesizePatchFromFileDto(file: RpcDiffFile): string {
  const normPath = file.filePath.replace(/\\/g, "/");
  const oldP = (file.oldPath ?? normPath).replace(/\\/g, "/");
  const lines: string[] = [
    `diff --git a/${oldP} b/${normPath}`,
    `--- ${file.flag === "A" ? "/dev/null" : `a/${oldP}`}`,
    `+++ ${file.flag === "D" ? "/dev/null" : `b/${normPath}`}`,
  ];
  for (const hunk of file.hunks ?? []) {
    if (hunk.header) lines.push(hunk.header);
    for (const ln of hunk.lines ?? []) {
      const content = ln.content ?? "";
      if (content.startsWith("+") || content.startsWith("-") || content.startsWith(" ")) {
        lines.push(content);
      } else if (ln.type === "add") {
        lines.push(`+${content}`);
      } else if (ln.type === "del") {
        lines.push(`-${content}`);
      } else {
        lines.push(` ${content}`);
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

export function mapWorktreeDiffResultToFiles(res: RpcWorktreeDiffResult): DiffFileModel[] {
  const rawByPath = splitRawPatchByFile(res.rawPatch ?? "");
  const annotations = Array.isArray(res.annotations) ? res.annotations : [];
  return (res.files ?? []).map((f) => {
    const normPath = f.filePath.replace(/\\/g, "/");
    const patch = rawByPath.get(normPath) ?? synthesizePatchFromFileDto(f);
    const flag: DiffFileModel["flag"] = f.flag === "A" ? "A" : f.flag === "D" ? "D" : "M";
    const fileComments: InlineReviewComment[] = annotations
      .filter((a) => a.filePath.replace(/\\/g, "/") === normPath)
      .map((a) => ({
        id: a.id,
        side: a.newLine !== null ? "new" : "old",
        line: Math.max(0, (a.newLine ?? a.oldLine ?? a.lineIndex + 1) - 1),
        author: "YOU",
        time: "",
        body: a.commentText,
        status: a.status === "fixed" ? "resolved" : "sent",
      }));
    return {
      path: normPath,
      flag,
      language: inferLanguageFromPath(normPath),
      add: f.add ?? 0,
      del: f.del ?? 0,
      patch,
      comments: fileComments,
    };
  });
}

export interface DiffReviewPaneProps {
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  onRequestMerge: () => void;
}

export function DiffReviewPane(props: DiffReviewPaneProps) {
  const { store } = props;

  const pendingTarget = signal<{ side: DiffSide; line: number } | null>(null);
  const commentDraft = signal("");
  const fetchedDiff = signal<{
    agentId: string;
    commitSha: string | null;
    files: DiffFileModel[];
    stats: { add: number; del: number };
  } | null>(null);
  const diffLoading = signal(false);
  const diffError = signal<string | null>(null);
  const diffMode = signal<"base" | "uncommitted">("base");
  const batchSendNoticeCount = signal<number | null>(null);
  let fetchSeq = 0;

  const proj = () => store.activeProject();
  const agent = () => store.activeAgent();
  const arena = () => store.activeArena();
  const arenaCandidates = () => store.activeArenaCandidates();
  const accent = () => resolveProjectAccent(proj().accentIndex, props.themeMode());
  const ideLabel = () => IDE_DISPLAY_NAME[store.settings().guardrails.preferredIde];

  // Fetch real diff from annad (including merged sub-agents whose worktree was reclaimed
  // or historical sealed Briefing V2 cards targeting a specific mergedCommit SHA).
  effect(() => {
    const ag = agent();
    const conn = store.connectionState();
    const commitSha = store.diffCommitSha();
    const mode = diffMode();
    // Subscribe to stat / merged / commitSha / mode transitions so diff refreshes cleanly
    const _versionKey = `${ag.id}:${ag.merged ? 1 : 0}:${ag.stats.add}:${ag.stats.del}:${conn}:${commitSha ?? ""}:${mode}`;
    void _versionKey;

    if ((!ag.id || ag.id === "empty") && !commitSha) {
      fetchedDiff.set(null);
      diffLoading.set(false);
      diffError.set(null);
      return;
    }

    // In pure demo mode where mock files are already bundled locally, skip live RPC unless a specific commitSha is requested
    if (store.isDemoMode && ag.files.length > 0 && conn !== "connected" && !commitSha) {
      fetchedDiff.set(null);
      diffLoading.set(false);
      diffError.set(null);
      return;
    }

    const reqId = ++fetchSeq;
    diffLoading.set(true);
    diffError.set(null);

    const rpcParams: Record<string, unknown> = {
      subAgentId: ag.id,
      mode,
      ...(commitSha ? { commitSha } : {}),
    };

    void store.client
      .callRpc<RpcWorktreeDiffResult>("worktree.diff", rpcParams)
      .then((res) => {
        if (reqId !== fetchSeq) return;
        diffLoading.set(false);
        if (!res || !Array.isArray(res.files)) return;
        const mapped = mapWorktreeDiffResultToFiles(res);
        fetchedDiff.set({
          agentId: ag.id,
          commitSha,
          files: mapped,
          stats: {
            add: typeof res.stats?.add === "number" ? res.stats.add : ag.stats.add,
            del: typeof res.stats?.del === "number" ? res.stats.del : ag.stats.del,
          },
        });
      })
      .catch((err) => {
        if (reqId !== fetchSeq) return;
        diffLoading.set(false);
        // Stay silent in offline demo/mock mode; show real error only when connected to daemon
        if (conn === "connected") {
          diffError.set(err instanceof Error ? err.message : String(err));
        }
      });
  });

  const effectiveFiles = (): DiffFileModel[] => {
    const f = fetchedDiff();
    if (
      f &&
      f.agentId === agent().id &&
      f.commitSha === store.diffCommitSha() &&
      f.files.length > 0
    ) {
      return f.files;
    }
    return agent().files;
  };

  const effectiveStats = () => {
    const f = fetchedDiff();
    if (
      f &&
      f.agentId === agent().id &&
      f.commitSha === store.diffCommitSha() &&
      (f.stats.add > 0 || f.stats.del > 0)
    ) {
      return f.stats;
    }
    return agent().stats;
  };

  const activeFile = () => {
    const files = effectiveFiles();
    const idx = Math.min(proj().selectedFileIdx, Math.max(0, files.length - 1));
    return files[idx];
  };

  const annotations = (): DiffAnnotation[] => {
    const file = activeFile();
    if (!file) return [];
    return file.comments.map((c) => ({
      id: c.id,
      side: c.side,
      line: c.line,
    }));
  };

  const submitComment = () => {
    const target = pendingTarget();
    const file = activeFile();
    const text = commentDraft().trim();
    if (!target || !file || !text) return;
    store.addDiffComment(proj().id, agent().id, file.path, target.side, target.line, text);
    commentDraft.set("");
    pendingTarget.set(null);
  };

  const allPendingComments = () => {
    const list: Array<{ filePath: string; side: DiffSide; line: number; text: string }> = [];
    for (const file of effectiveFiles()) {
      for (const c of file.comments) {
        list.push({ filePath: file.path, side: c.side, line: c.line, text: c.body });
      }
    }
    return list;
  };

  const handleBatchSendAnnotations = () => {
    const comments = allPendingComments();
    if (comments.length === 0) return;
    const loc = store.locale();
    const summaryLines = [
      t(loc, "diff.batchSendHeader", { count: comments.length }),
      ...comments.map(
        (c, idx) =>
          `${idx + 1}. \`${c.filePath}\` (${t(loc, c.side === "old" ? "diff.sideOld" : "diff.sideNew")} L${c.line + 1}): ${c.text}`,
      ),
    ];
    store.injectComposerText(summaryLines.join("\n"));
    batchSendNoticeCount.set(comments.length);
  };

  const isComparingArena = () =>
    Boolean(arena() && arena()!.status !== "winner_merged" && arenaCandidates().length > 1);

  // File switcher: only the underline glides (the DiffView below stays one instance whose patch swaps).
  const fileTabs = createSlidingTabs({
    tabs: () =>
      effectiveFiles().map((f, i) => ({ id: f.path, testID: `diff-file-tab-${i}`, index: i, file: f })),
    active: () => effectiveFiles()[Math.min(proj().selectedFileIdx, Math.max(0, effectiveFiles().length - 1))]?.path ?? "",
    onChange: (path) => {
      const i = effectiveFiles().findIndex((f) => f.path === path);
      if (i < 0) return;
      store.selectDiffFile(proj().id, i);
      pendingTarget.set(null);
    },
  });

  return (
    <View
      style={{
        flex: 1,
        minWidth: 0,
        flexDirection: "column",
        backgroundColor: "transparent",
      }}
    >
      {/* Top Review Header (unified with floating RightPane surface, zero hard horizontal divider) */}
      <View
        testID="diff-header"
        style={{
          backgroundColor: "transparent",
          paddingHorizontal: 12,
          paddingVertical: 8,
          gap: 6,
          minWidth: 0,
        }}
      >
        {/* Row 1: Identity + Diff Stats (never clipped/covered) & Branch Metadata (right-aligned, ellipsized) */}
        <View
          testID="diff-header-meta-row"
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            minWidth: 0,
          }}
        >
          <View
            testID="diff-header-identity"
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 7,
              flexShrink: 0,
            }}
          >
            <View style={{ width: 6, height: 6, backgroundColor: accent().color }} />
            <Text
              testID="diff-header-code"
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(12),
                fontWeight: "700",
                color: props.palette().textPrimary,
              }}
            >
              {agent().code}
            </Text>
            <ProviderLogo id={agent().cliId} size={12} />
            <Text
              testID="diff-header-stat-add"
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(12),
                color: props.palette().greenText,
                fontVariant: ["tabular-nums"],
              }}
            >
              +{effectiveStats().add}
            </Text>
            <Text
              testID="diff-header-stat-del"
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(12),
                color: props.palette().redText,
                fontVariant: ["tabular-nums"],
              }}
            >
              -{effectiveStats().del}
            </Text>
          </View>

          <Text
            testID="diff-header-branch"
            style={{
              flex: 1,
              minWidth: 0,
              textAlign: "right",
              fontFamily: FONT_MONO,
              fontSize: fs(11),
              color: props.palette().textMuted,
              numberOfLines: 1,
            }}
          >
            {store.diffCommitSha()
              ? `@${store.diffCommitSha()!.slice(0, 8)} · ${agent().branch} · ${formatModelWithThinking(agent().modelId, agent().thinking)}`
              : `${agent().branch} · ${formatModelWithThinking(agent().modelId, agent().thinking)}`}
          </Text>
        </View>

        {/* Row 2: Primary Actions (Diff Mode + Batch Send Notes | Open IDE + Merge), wraps cleanly on narrow panes */}
        <View
          testID="diff-header-actions-row"
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 6,
            minWidth: 0,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 6,
              flexShrink: 1,
              minWidth: 0,
            }}
          >
            <If when={!store.diffCommitSha()}>
              <View
                role="button"
                testID="diff-mode-toggle"
                onPress={() => diffMode.set(diffMode() === "base" ? "uncommitted" : "base")}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingHorizontal: 8,
                  paddingVertical: 5,
                  borderRadius: props.palette().radius.sm,
                  backgroundColor: props.palette().bgSurface,
                  cursor: "pointer",
                  flexShrink: 0,
                }}
              >
                <SolarIcon name="diff" size={11} color={props.palette().textSecondary} />
                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: props.palette().textPrimary }}>
                  {diffMode() === "base"
                    ? t(store.locale(), "diff.modeBase")
                    : t(store.locale(), "diff.modeUncommitted")}
                </Text>
              </View>
            </If>

            <If when={allPendingComments().length > 0}>
              <View
                role="button"
                testID="diff-batch-send-annotations"
                onPress={handleBatchSendAnnotations}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingHorizontal: 8,
                  paddingVertical: 5,
                  borderRadius: props.palette().radius.sm,
                  borderWidth: 1,
                  borderColor: props.palette().accent,
                  cursor: "pointer",
                  flexShrink: 0,
                }}
              >
                <SolarIcon name="send" size={11} color={props.palette().accent} />
                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: props.palette().accent }}>
                  {t(store.locale(), "diff.batchSend", { count: allPendingComments().length })}
                </Text>
              </View>
            </If>

            <If when={batchSendNoticeCount() !== null}>
              <Text
                testID="diff-batch-send-notice"
                style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: props.palette().greenText }}
              >
                {t(store.locale(), "diff.batchSentNotice", { count: batchSendNoticeCount() ?? 0 })}
              </Text>
            </If>
          </View>

          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 6,
              flexShrink: 1,
              minWidth: 0,
            }}
          >
            <View
              role="button"
              testID="diff-open-vscode"
              onPress={() => {
                const file = activeFile();
                if (file) {
                  void store.openFileInPreferredIde(proj().path, file.path);
                }
              }}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 9,
                paddingVertical: 5,
                backgroundColor: props.palette().bgInput,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
                borderRadius: props.palette().radius.sm,
                cursor: "pointer",
                flexShrink: 0,
              }}
            >
              <SolarIcon name="external-link" size={12} color={props.palette().textSecondary} />
              <Text
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(11),
                  color: props.palette().textPrimary,
                }}
              >
                {ideLabel()}
              </Text>
            </View>

            <If
              when={!agent().merged}
              else={
                <View
                  testID="diff-merged-badge"
                  style={{
                    paddingHorizontal: 9,
                    paddingVertical: 5,
                    backgroundColor: props.palette().greenTint,
                    borderRadius: props.palette().radius.sm,
                    flexShrink: 0,
                  }}
                >
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(11),
                      fontWeight: "700",
                      color: props.palette().greenText,
                    }}
                  >
                    {t(store.locale(), "diff.merged")}
                  </Text>
                </View>
              }
            >
              <View
                role="button"
                testID="diff-merge-btn"
                onPress={props.onRequestMerge}
                hoverStyle={{ opacity: 0.9 }}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: props.palette().radius.sm,
                  backgroundColor: props.palette().greenSolid,
                  cursor: "pointer",
                  flexShrink: 0,
                }}
              >
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(12),
                    fontWeight: "600",
                    color: "#FFFFFF",
                  }}
                >
                  {isComparingArena()
                    ? t(store.locale(), "diff.mergeWinner")
                    : t(store.locale(), "diff.mergeDefault")}
                </Text>
              </View>
            </If>
          </View>
        </View>

        {/* Compact Worker Lifecycle Strip with Solar Icons */}
        <View
          testID="diff-header-lifecycle-row"
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 6,
            paddingTop: 6,
            borderTopWidth: 1,
            borderTopColor: props.palette().lineSubtle,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <View
              role="button"
              testID="diff-fork-btn"
              onPress={() => store.forkSubAgent(proj().id, agent().id)}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 5, paddingVertical: 2, borderRadius: props.palette().radius.sm, cursor: "pointer" }}
            >
              <SolarIcon name="fork" size={12} color={props.palette().textSecondary} />
              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textSecondary }}>
                Fork
              </Text>
            </View>
            <View
              role="button"
              testID="diff-retry-btn"
              onPress={() => store.retrySubAgent(proj().id, agent().id)}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 5, paddingVertical: 2, borderRadius: props.palette().radius.sm, cursor: "pointer" }}
            >
              <SolarIcon name="refresh" size={12} color={props.palette().textSecondary} />
              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textSecondary }}>
                Retry
              </Text>
            </View>
            <View
              role="button"
              testID="diff-discard-btn"
              onPress={() => store.discardSubAgent(proj().id, agent().id)}
              hoverStyle={{ backgroundColor: props.palette().redTint }}
              style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 5, paddingVertical: 2, borderRadius: props.palette().radius.sm, cursor: "pointer" }}
            >
              <SolarIcon name="trash" size={12} color={props.palette().redText} />
              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().redText }}>
                Discard
              </Text>
            </View>
          </View>

          <Text
            testID="diff-header-verify-text"
            style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted }}
          >
            {agent().verifyPassed === true
              ? t(store.locale(), "status.verifyPass", { ms: agent().verifyDurationMs ?? 0 })
              : t(store.locale(), "diff.commentHint")}
          </Text>
        </View>
      </View>

      {/* =================================================================
          ORCA ARENA CANDIDATE COMPARISON BAR (Quiet Luminance Selection)
          ================================================================= */}
      <If when={isComparingArena()}>
        <View
          testID="arena-compare-bar"
          style={{
            backgroundColor: props.palette().bgSurface,
            borderBottomWidth: 1,
            borderBottomColor: props.palette().lineDefault,
            paddingHorizontal: 12,
            paddingVertical: 8,
            gap: 6,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), fontWeight: "700", color: props.palette().textPrimary }}>
              {t(store.locale(), "arena.compareTitle", {
                label: arena()?.label ?? "ARENA",
                count: arenaCandidates().length,
              })}
            </Text>
            <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted }}>
              {t(store.locale(), "arena.compareHint")}
            </Text>
          </View>

          <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
            <Each of={arenaCandidates()} key={(c) => c.id}>
              {(candAccessor) => {
                const cand = () => candAccessor();
                const selected = () => cand().id === agent().id;
                return (
                  <View
                    role="button"
                    testID={`arena-cand-${cand().id}`}
                    onPress={() => store.selectSubAgent(proj().id, cand().id)}
                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                    style={{
                      paddingHorizontal: 9,
                      paddingVertical: 5,
                      borderRadius: props.palette().radius.sm,
                      backgroundColor: selected()
                        ? props.palette().bgActive
                        : props.palette().bgHeader,
                      cursor: "pointer",
                      gap: 2,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <ProviderLogo id={cand().cliId} size={12} />
                      <Text
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: fs(12),
                          fontWeight: "700",
                          color: selected() ? props.palette().textPrimary : props.palette().textSecondary,
                        }}
                      >
                        {cand().code}
                      </Text>
                      <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted }}>
                        {cand().cli}
                      </Text>
                    </View>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
                      <Text
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: fs(11),
                          fontWeight: "600",
                          color: props.palette().greenText,
                          fontVariant: ["tabular-nums"],
                        }}
                      >
                        {`+${cand().stats.add}`}
                      </Text>
                      <Text
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: fs(11),
                          fontWeight: "600",
                          color: props.palette().redText,
                          fontVariant: ["tabular-nums"],
                        }}
                      >
                        {`-${cand().stats.del}`}
                      </Text>
                      <Text
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: fs(11),
                          color: props.palette().textMuted,
                          fontVariant: ["tabular-nums"],
                        }}
                      >
                        {`· ${
                          cand().verifyPassed
                            ? `PASS ${cand().verifyDurationMs ?? 0}ms`
                            : t(store.locale(), "status.running")
                        }`}
                      </Text>
                    </View>
                  </View>
                );
              }}
            </Each>
          </View>
        </View>
      </If>

      {/* File Switcher Strip */}
      <Scroll {...glideScroll()}
        horizontal
        style={{
          flexGrow: 0,
          flexShrink: 0,
          backgroundColor: props.palette().bgSidebar,
          borderBottomWidth: 1,
          borderBottomColor: props.palette().lineDefault,
        }}
        contentStyle={{ flexDirection: "row", alignItems: "stretch" }}
      >
        <SlidingTabStrip
          controller={fileTabs}
          testID="diff-file-tabs-strip"
          indicatorTestID="diff-file-tabs-indicator"
          indicatorColor={() => accent().color}
          style={{ alignItems: "stretch" }}
          itemHoverStyle={{ backgroundColor: props.palette().bgHover }}
          itemStyle={(_tab, isSelected) => ({
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 11,
            paddingTop: 7,
            paddingBottom: 9,
            borderRightWidth: 1,
            borderRightColor: props.palette().lineSubtle,
            backgroundColor: isSelected ? props.palette().bgDiff : "transparent",
          })}
          renderTab={(tab, isSelected) => {
            const file = () => tab().file;
            const shortName = () => file().path.split("/").pop() ?? file().path;
            return (
              <>
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(11),
                    fontWeight: "700",
                    color:
                      file().flag === "A"
                        ? props.palette().greenText
                        : file().flag === "D"
                          ? props.palette().redText
                          : props.palette().amberText,
                  }}
                >
                  {file().flag}
                </Text>
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(12),
                    color: isSelected()
                      ? props.palette().textPrimary
                      : props.palette().textSecondary,
                  }}
                >
                  {shortName()}
                </Text>
                <If when={file().comments.length > 0}>
                  <View
                    style={{
                      backgroundColor: props.palette().amber,
                      paddingHorizontal: 4,
                      paddingVertical: 1,
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(11),
                        fontWeight: "700",
                        color: props.palette().amberFg,
                      }}
                    >
                      {file().comments.length}
                    </Text>
                  </View>
                </If>
              </>
            );
          }}
        />
      </Scroll>

      {/* Active File Full Path Bar */}
      <If when={activeFile()}>
        {(file) => (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 14,
              paddingVertical: 6,
              backgroundColor: props.palette().diffHunkBg,
              borderBottomWidth: 1,
              borderBottomColor: props.palette().lineSubtle,
            }}
          >
            <Text
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(12),
                color: props.palette().textSecondary,
                numberOfLines: 1,
                flex: 1,
              }}
            >
              {file().path}
            </Text>
            <View
              testID="diff-active-file-stats"
              style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}
            >
              <Text
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(11),
                  color: props.palette().textMuted,
                }}
              >
                {agent().merged
                  ? `${t(store.locale(), "diff.mergedSnapshotHint")} ·`
                  : "READ-ONLY ·"}
              </Text>
              <Text
                testID="diff-active-file-stat-add"
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(11),
                  fontWeight: "600",
                  color: props.palette().greenText,
                  fontVariant: ["tabular-nums"],
                }}
              >
                {`+${file().add}`}
              </Text>
              <Text
                testID="diff-active-file-stat-del"
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(11),
                  fontWeight: "600",
                  color: props.palette().redText,
                  fontVariant: ["tabular-nums"],
                }}
              >
                {`-${file().del}`}
              </Text>
            </View>
          </View>
        )}
      </If>

      {/* Inline Line-Level Comment Composer (Quiet Surface — ZERO Left Color Bar) */}
      <If when={pendingTarget()}>
        {(target) => (
          <View
            testID="diff-inline-comment-box"
            style={{
              backgroundColor: props.palette().bgSurface,
              borderBottomWidth: 1,
              borderBottomColor: props.palette().lineDefault,
              paddingHorizontal: 14,
              paddingVertical: 10,
              gap: 8,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <View style={{ width: 6, height: 6, backgroundColor: props.palette().amber }} />
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(12),
                    fontWeight: "700",
                    color: props.palette().amberText,
                  }}
                >
                  {t(store.locale(), "diff.inlineCommentTitle", {
                    path: activeFile()?.path ?? "",
                    line: target().line + 1,
                    side: t(store.locale(), target().side === "old" ? "diff.sideOld" : "diff.sideNew"),
                  })}
                </Text>
              </View>
              <View
                role="button"
                onPress={() => pendingTarget.set(null)}
                style={{ padding: 3, cursor: "pointer" }}
              >
                <SolarIcon name="close" size={12} color={props.palette().textSecondary} />
              </View>
            </View>

            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <View
                style={{
                  flex: 1,
                  backgroundColor: props.palette().bgInput,
                  borderWidth: 1,
                  borderColor: props.palette().lineStrong,
                  paddingHorizontal: 9,
                  paddingVertical: 5,
                }}
              >
                <Input
                  testID="diff-comment-input"
                  autoFocus
                  value={commentDraft()}
                  placeholder={t(store.locale(), "diff.commentPlaceholder", { code: agent().code })}
                  submitBehavior="submit"
                  onChange={(e) => commentDraft.set(e.value)}
                  onSubmit={submitComment}
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(12),
                    color: props.palette().textPrimary,
                    placeholderColor: props.palette().textFaint,
                    caretColor: props.palette().amber,
                    minHeight: 20,
                    borderWidth: 0,
                  }}
                />
              </View>
              <View
                role="button"
                testID="diff-comment-submit"
                onPress={submitComment}
                hoverStyle={{ opacity: 0.9 }}
                style={{
                  backgroundColor: props.palette().amber,
                  borderRadius: props.palette().radius.sm,
                  paddingHorizontal: 11,
                  paddingVertical: 6,
                  cursor: "pointer",
                }}
              >
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(12),
                    fontWeight: "700",
                    color: props.palette().amberFg,
                  }}
                >
                  {t(store.locale(), "diff.inlineCommentSubmit")}
                </Text>
              </View>
            </View>
          </View>
        )}
      </If>

      {/* Native nsh/base Read-Only Unified DiffView */}
      <View style={{ flex: 1, minHeight: 0 }}>
        <If
          when={activeFile()}
          else={
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 20 }}>
              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: diffError() ? props.palette().redText : props.palette().textMuted }}>
                {diffLoading()
                  ? t(store.locale(), "diff.loading")
                  : diffError()
                    ? t(store.locale(), "diff.loadError", { message: diffError()! })
                    : t(store.locale(), "diff.emptyFiles")}
              </Text>
            </View>
          }
        >
          {(file) => (
            <DiffView
              testID="native-diff-view"
              patch={file().patch}
              language={file().language}
              layout="unified"
              indicators="classic"
              lineNumbers
              background
              fontFamily={FONT_MONO}
              fontSize={fs(12)}
              lineHeight={20}
              annotations={annotations()}
              onLineNumberPress={(e) => {
                pendingTarget.set({ side: e.line.side, line: e.line.line });
              }}
              renderAddAnnotation={(range) => (
                <View
                  role="button"
                  onPress={() => pendingTarget.set({ side: range.side, line: range.end })}
                  style={{
                    width: 18,
                    height: 18,
                    borderRadius: props.palette().radius.sm,
                    backgroundColor: props.palette().amber,
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                  }}
                >
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(12),
                      fontWeight: "700",
                      color: props.palette().amberFg,
                    }}
                  >
                    +
                  </Text>
                </View>
              )}
              renderAnnotation={(anno) => {
                const match = () => file().comments.find((c) => c.id === anno.id);
                return (
                  <View
                    style={{
                      backgroundColor: props.palette().bgSurface,
                      paddingHorizontal: 12,
                      paddingVertical: 7,
                      borderTopWidth: 1,
                      borderBottomWidth: 1,
                      borderTopColor: props.palette().lineSubtle,
                      borderBottomColor: props.palette().lineSubtle,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                      <View style={{ width: 6, height: 6, backgroundColor: props.palette().amber }} />
                      <Text
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: fs(11),
                          fontWeight: "700",
                          color: props.palette().amberText,
                        }}
                      >
                        {t(store.locale(), "diff.annotationBadge", { author: match()?.author ?? "YOU" })}
                      </Text>
                      <Text
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: fs(11),
                          color: props.palette().textMuted,
                        }}
                      >
                        L{anno.line + 1} · {match()?.time ?? ""}
                      </Text>
                    </View>
                    <Text
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(12),
                        color: props.palette().textPrimary,
                        marginTop: 3,
                      }}
                    >
                      {match()?.body ?? ""}
                    </Text>
                  </View>
                );
              }}
              styles={{
                side: { backgroundColor: props.palette().bgDiff },
                gutter: {
                  backgroundColor: props.palette().bgDiff,
                  borderRightWidth: 1,
                  borderRightColor: props.palette().lineSubtle,
                },
                lineNumber: { color: props.palette().textFaint },
                lineAdded: { backgroundColor: props.palette().diffAddBg },
                lineDeleted: { backgroundColor: props.palette().diffDelBg },
                wordAdded: { backgroundColor: props.palette().diffAddWord },
                wordDeleted: { backgroundColor: props.palette().diffDelWord },
                indicatorAdded: { color: props.palette().greenText },
                indicatorDeleted: { color: props.palette().redText },
                separator: {
                  backgroundColor: props.palette().diffHunkBg,
                  color: props.palette().textMuted,
                },
              }}
              style={{ flex: 1 }}
            />
          )}
        </If>
      </View>
    </View>
  );
}
