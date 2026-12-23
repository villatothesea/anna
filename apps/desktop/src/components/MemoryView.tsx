import { computed, effect, Scroll, signal, Text, untracked, View } from "nsh";
import type { JSX } from "nsh";
import { Input } from "nsh/base";
import { statusBadgeBoxStyle, statusBadgeTextStyle } from "./Badge";
import { LazyCollapsible } from "./MeasuredReveal";
import type { AnnaStore } from "../client/annaClient";
import type { MemoryDecisionRecord, MemoryEntryItem } from "../client/types";
import { t } from "../i18n";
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
import { resolveCardChrome } from "./BriefingBoard";
import { SolarIcon } from "./Icons";
import { MarkdownMessage } from "./MarkdownMessage";
import { MemoryV2View } from "./MemoryV2View";
import { glideScroll } from "../theme/glideScroll";

export interface MemoryViewProps {
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
}

export interface MemoryMarkdownPresentation {
  /** Whether the entry is long or structured enough to start collapsed behind a compact preview. */
  collapsible: boolean;
  /** Clean single-line title for the collapsed header (zero raw Markdown syntax). */
  title: string;
  /** Clean compact secondary preview shown while collapsed (zero raw Markdown syntax). */
  preview: string;
  /** Full Markdown passed into `MarkdownMessage` when rendered inline or expanded. */
  markdown: string;
}

const MEMORY_FENCE_RE = /^\s*```/;
const MEMORY_HEADING_RE = /^\s*#{1,6}\s+/m;
const MEMORY_HR_RE = /^[-*_]{3,}$/;
const MEMORY_TABLE_DIVIDER_RE = /^\|?[\s:-]+\|[\s|:-]*$/;

function clipMemoryText(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

/**
 * Strips raw Markdown syntax (`##`, `**`, inline backticks, links, list markers, code fences,
 * horizontal rules, table dividers) into clean single-line plain text for collapsed memory previews.
 */
export function stripMemoryMarkdownForPreview(raw: string, maxChars?: number): string {
  if (!raw) return "";
  const budget = typeof maxChars === "number" && maxChars > 0 ? maxChars + 48 : Infinity;
  const rawLines = raw.split(/\r?\n/);
  const kept: string[] = [];
  let accLen = 0;

  for (let i = 0; i < rawLines.length; i++) {
    const trimmed = (rawLines[i] ?? "").trim();
    if (
      !trimmed ||
      MEMORY_FENCE_RE.test(trimmed) ||
      MEMORY_HR_RE.test(trimmed) ||
      MEMORY_TABLE_DIVIDER_RE.test(trimmed)
    ) {
      continue;
    }
    const cleaned = trimmed
      .replace(/^#{1,6}\s+/, "")
      .replace(/^>\s*/, "")
      .replace(/^[-*+]\s+\[[ xX✓]\]\s+/, "")
      .replace(/^[-*+]\s+/, "")
      .replace(/^\d+[.)]\s+/, "")
      .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/__([^_]+)__/g, "$1")
      .replace(/\*([^*\n]+)\*/g, "$1")
      .replace(/~~([^~]+)~~/g, "$1")
      .replace(/^\|(.*)\|$/, "$1")
      .replace(/\s*\|\s*/g, " · ")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned) continue;
    kept.push(cleaned);
    accLen += cleaned.length + 1;
    if (accLen >= budget) break;
  }
  return kept.join(" ").replace(/\s+/g, " ").trim();
}

/**
 * Determines whether a memory entry should default to collapsed preview + `Collapsible reveal`
 * (long prose, multi-section handoff summaries like `Merged FE-WORKER ...`, headings, or code blocks)
 * versus rendering directly expanded inline (concise 1-2 line rules/facts).
 */
export function isLongMemoryMarkdown(content: string, title?: string): boolean {
  const body = (content ?? "").trim();
  const explicitTitle = (title ?? "").trim();
  if (!body) return false;
  if (/```/.test(body)) return true;
  if (MEMORY_HEADING_RE.test(body)) return true;

  const nonEmptyLines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (nonEmptyLines.length >= 3) return true;
  if (nonEmptyLines.length >= 2 && body.length > 110) return true;
  if (body.length > 160) return true;

  const hasDistinctTitle = Boolean(
    explicitTitle && explicitTitle !== body && !body.startsWith(explicitTitle),
  );
  if (hasDistinctTitle && (nonEmptyLines.length >= 2 || body.length > 90)) {
    return true;
  }
  return false;
}

/**
 * Computes how a project or global memory entry renders:
 * - Short entries render directly expanded with `MarkdownMessage`.
 * - Long / structured entries render a clean stripped title + preview and reveal full
 *   `MarkdownMessage` smoothly via `Collapsible reveal`.
 */
export function buildMemoryEntryPresentation(params: {
  title?: string;
  content: string;
}): MemoryMarkdownPresentation {
  const rawContent = (params.content ?? "").trim();
  const rawTitle = (params.title ?? "").trim();
  const hasDistinctTitle = Boolean(
    rawTitle && rawTitle !== rawContent && !rawContent.startsWith(rawTitle),
  );
  const collapsible = isLongMemoryMarkdown(rawContent, rawTitle);

  if (!collapsible) {
    const cleanTitle = stripMemoryMarkdownForPreview(rawTitle);
    const markdown = hasDistinctTitle ? `**${cleanTitle}**\n\n${rawContent}` : rawContent;
    return {
      collapsible: false,
      title: cleanTitle,
      preview: "",
      markdown,
    };
  }

  if (hasDistinctTitle) {
    return {
      collapsible: true,
      title: clipMemoryText(stripMemoryMarkdownForPreview(rawTitle, 96), 96),
      preview: clipMemoryText(stripMemoryMarkdownForPreview(rawContent, 150), 150),
      markdown: rawContent,
    };
  }

  const rawLines = rawContent.split(/\r?\n/);
  let firstLineIdx = -1;
  let firstClean = "";
  for (let i = 0; i < rawLines.length; i++) {
    const cleaned = stripMemoryMarkdownForPreview(rawLines[i] ?? "", 120);
    if (cleaned) {
      firstLineIdx = i;
      firstClean = cleaned;
      break;
    }
  }

  const restRaw =
    firstLineIdx >= 0 ? rawLines.slice(firstLineIdx + 1).join("\n") : "";
  const restClean = stripMemoryMarkdownForPreview(restRaw, 150);

  return {
    collapsible: true,
    title: clipMemoryText(firstClean || stripMemoryMarkdownForPreview(rawContent, 120), restClean ? 96 : 120),
    preview: restClean ? clipMemoryText(restClean, 150) : "",
    markdown: rawContent,
  };
}

interface MemoryMarkdownRowProps {
  entryId: () => string;
  rowTestID: () => string;
  title?: () => string | undefined;
  content: () => string;
  metaText?: () => string | undefined;
  bgColor: () => string;
  canDelete?: () => boolean;
  deleteTestID?: () => string;
  onDelete?: () => void;
  renderLeading: (collapsible: boolean) => JSX.Element;
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  basePath: () => string | undefined;
}

function MemoryMarkdownRow(props: MemoryMarkdownRowProps) {
  const expanded = signal(false);
  const showDelete = () =>
    Boolean(props.onDelete) && (props.canDelete ? props.canDelete() : true);
  const presentation = computed<MemoryMarkdownPresentation>(() =>
    buildMemoryEntryPresentation({
      title: props.title?.(),
      content: props.content(),
    }),
  );

  return (
    <If
      when={presentation().collapsible}
      else={
        <View
          testID={props.rowTestID()}
          style={{
            flexDirection: "row",
            alignItems: "flex-start",
            gap: 8,
            paddingHorizontal: 10,
            paddingVertical: 7,
            borderRadius: props.palette().radius.sm,
            backgroundColor: props.bgColor(),
            borderWidth: 1,
            borderColor: props.palette().lineSubtle,
          }}
        >
          {props.renderLeading(false)}
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <MarkdownMessage
              testID={`memory-entry-md-${props.entryId()}`}
              markdown={() => presentation().markdown}
              store={props.store}
              palette={props.palette}
              themeMode={props.themeMode}
              locale={props.store.locale}
              basePath={props.basePath}
            />
            <If when={Boolean(props.metaText?.())}>
              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted }}>
                {props.metaText?.()}
              </Text>
            </If>
          </View>
          <If when={showDelete()}>
            <View
              role="button"
              testID={props.deleteTestID?.()}
              accessibilityLabel={t(props.store.locale(), "common.delete")}
              onPress={() => props.onDelete?.()}
              hoverStyle={{ backgroundColor: props.palette().redTint }}
              style={{
                width: 22,
                height: 22,
                marginTop: 2,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: props.palette().radius.sm,
                cursor: "pointer",
                flexShrink: 0,
              }}
            >
              <SolarIcon name="trash" size={11} color={props.palette().textMuted} />
            </View>
          </If>
        </View>
      }
    >
      <View
        testID={props.rowTestID()}
        style={{
          borderRadius: props.palette().radius.sm,
          backgroundColor: props.bgColor(),
          borderWidth: 1,
          borderColor: props.palette().lineSubtle,
          overflow: "hidden",
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "flex-start",
            gap: 4,
            paddingRight: showDelete() ? 6 : 0,
          }}
        >
          <View
            role="button"
            testID={`memory-entry-toggle-${props.entryId()}`}
            accessibilityState={{ expanded: expanded() }}
            onPress={() => expanded.update((v) => !v)}
            hoverStyle={{ backgroundColor: props.palette().bgHover }}
            style={{
              ...HOVER_TRANSITION,
              flex: 1,
              minWidth: 0,
              flexDirection: "row",
              alignItems: "flex-start",
              gap: 8,
              paddingLeft: 10,
              paddingRight: showDelete() ? 6 : 10,
              paddingVertical: 8,
              cursor: "pointer",
            }}
          >
            {props.renderLeading(true)}
            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
              <Text
                testID={`memory-entry-title-${props.entryId()}`}
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(13),
                  fontWeight: "600",
                  lineHeight: lh(19),
                  color: props.palette().textPrimary,
                  numberOfLines: 1,
                }}
              >
                {presentation().title}
              </Text>
              <If when={!expanded() && presentation().preview.length > 0}>
                <Text
                  testID={`memory-entry-preview-${props.entryId()}`}
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(12),
                    lineHeight: lh(18),
                    color: props.palette().textSecondary,
                    numberOfLines: 2,
                  }}
                >
                  {presentation().preview}
                </Text>
              </If>
              <If when={Boolean(props.metaText?.())}>
                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted }}>
                  {props.metaText?.()}
                </Text>
              </If>
            </View>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                flexShrink: 0,
                marginTop: 2,
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  color: props.palette().textMuted,
                }}
              >
                {expanded()
                  ? t(props.store.locale(), "subagent.briefCollapse")
                  : t(props.store.locale(), "subagent.briefExpand")}
              </Text>
            </View>
          </View>
          <If when={showDelete()}>
            <View
              role="button"
              testID={props.deleteTestID?.()}
              accessibilityLabel={t(props.store.locale(), "common.delete")}
              onPress={() => props.onDelete?.()}
              hoverStyle={{ backgroundColor: props.palette().redTint }}
              style={{
                width: 22,
                height: 22,
                marginTop: 7,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: props.palette().radius.sm,
                cursor: "pointer",
                flexShrink: 0,
              }}
            >
              <SolarIcon name="trash" size={11} color={props.palette().textMuted} />
            </View>
          </If>
        </View>

        <LazyCollapsible
          open={expanded}
          reveal={() => !isAppMotionReduced()}
          content={() => (
            <View
              testID={`memory-entry-body-${props.entryId()}`}
              style={{
                paddingHorizontal: 12,
                paddingTop: 8,
                paddingBottom: 10,
                borderTopWidth: 1,
                borderTopColor: props.palette().lineSubtle,
                backgroundColor: props.palette().bgBase,
              }}
            >
              <MarkdownMessage
                testID={`memory-entry-md-${props.entryId()}`}
                markdown={() => presentation().markdown}
                store={props.store}
                palette={props.palette}
                themeMode={props.themeMode}
                locale={props.store.locale}
                basePath={props.basePath}
              />
            </View>
          )}
        />
      </View>
    </If>
  );
}

export function MemoryView(props: MemoryViewProps) {
  return (
    <If
      when={props.store.featureFlags().v2Memory}
      else={<MemoryViewV1 {...props} />}
    >
      <MemoryV2View {...props} />
    </If>
  );
}

export function MemoryViewV1(props: MemoryViewProps) {
  const { store } = props;
  const newPref = signal("");
  const prefCategory = signal<"preference" | "redline">("preference");
  const newFact = signal("");

  // Unified scope switcher: defaults to "global" when in ANNA global view, or active project when inside a project/agent,
  // and lets the user switch freely between Global Memory and any Project right inside this tab.
  const contextScope = (): "global" | string =>
    store.talkLevel() === "global" ? "global" : store.activeProject().id;

  const manualScope = signal<"global" | string | null>(null);

  effect(() => {
    void contextScope();
    manualScope.set(null);
  });

  const activeScope = (): "global" | string => manualScope() ?? contextScope();
  const isGlobal = () => activeScope() === "global";
  const proj = () => {
    const sc = activeScope();
    if (sc !== "global") {
      const matched = store.activeProjects().find((p) => p.id === sc);
      if (matched) return matched;
    }
    return store.activeProject();
  };
  const accentColor = () =>
    isGlobal()
      ? props.palette().accentBar
      : resolveProjectAccent(proj().accentIndex, props.themeMode()).color;
  const chrome = () => resolveCardChrome(props.palette());
  const memoryBasePath = () => (!isGlobal() && proj().path ? proj().path : undefined);

  const refreshActiveScope = () => {
    if (isGlobal()) {
      void store.loadGlobalMemory();
    } else if (proj().id) {
      void store.loadProjectMemory(proj().id);
    }
  };

  // Automatically load real database memory from daemon once per scope switch / reconnect.
  // Deliberately depends ONLY on `activeScope()` and `connectionState()` (never on `proj()` /
  // `activeProjects()`) so resolving `loadProjectMemory` never triggers a reactive RPC refetch loop.
  let lastFetchedScopeKey: string | null = null;
  effect(() => {
    const scope = activeScope();
    const conn = store.connectionState();
    if (conn !== "connected") {
      lastFetchedScopeKey = null;
      return;
    }
    if (lastFetchedScopeKey === scope) return;
    lastFetchedScopeKey = scope;
    untracked(() => {
      if (scope === "global") {
        void store.loadGlobalMemory();
      } else if (scope) {
        void store.loadProjectMemory(scope);
      }
    });
  });

  const preferenceEntries = computed<MemoryEntryItem[]>(() => {
    if (isGlobal()) {
      const g = store.globalState();
      if (g.memoryItems) {
        return g.memoryItems.filter(
          (it) => it.category === "preference" || it.category === "redline",
        );
      }
      return g.preferences.map((content, idx) => ({
        id: `legacy-gpref-${idx}`,
        category: "preference",
        content,
      }));
    }
    const mem = proj().memory;
    if (mem.preferenceItems) return mem.preferenceItems;
    return mem.preferences.map((content, idx) => ({
      id: `legacy-pref-${idx}`,
      category: "preference",
      content,
    }));
  });

  const factEntries = computed<MemoryEntryItem[]>(() => {
    if (isGlobal()) {
      const g = store.globalState();
      return (g.memoryItems ?? []).filter((it) => it.category === "fact");
    }
    const mem = proj().memory;
    if (mem.factItems) return mem.factItems;
    return mem.verifiedFacts.map((content, idx) => ({
      id: `legacy-fact-${idx}`,
      category: "verified_fact",
      content,
    }));
  });

  const decisionEntries = computed<MemoryDecisionRecord[]>(() => {
    if (isGlobal()) {
      return store.globalState().recentDecisions ?? [];
    }
    return proj().memory.decisions;
  });

  const memoryVersion = () =>
    isGlobal() ? store.globalState().memoryVersion : proj().memory.version;

  const handleAddPref = () => {
    const val = newPref().trim();
    if (!val) return;
    if (isGlobal()) {
      store.addGlobalMemoryItem(prefCategory(), val);
    } else if (proj().id) {
      store.addProjectMemoryItem(proj().id, prefCategory(), val);
    }
    newPref.set("");
  };

  const handleAddFact = () => {
    const val = newFact().trim();
    if (!val) return;
    if (isGlobal()) {
      store.addGlobalMemoryItem("fact", val);
    } else if (proj().id) {
      store.addProjectMemoryItem(proj().id, "verified_fact", val);
    }
    newFact.set("");
  };

  const handleDeleteEntry = (id: string) => {
    if (isGlobal()) {
      store.deleteGlobalMemoryItem(id);
    } else if (proj().id) {
      store.deleteProjectMemoryItem(proj().id, id);
    }
  };

  const cardStyle = () => ({
    backgroundColor: chrome().cardBg,
    borderWidth: 1,
    borderColor: chrome().borderColor,
    borderRadius: chrome().radius,
    boxShadow: chrome().cardShadow,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 10,
  });

  return (
    <Scroll {...glideScroll()} style={{ flex: 1 }} contentStyle={{ padding: 16, alignItems: "center" }}>
      <View testID="memory-view-root" style={{ width: "100%", maxWidth: 800, gap: 12 }}>
        {/* Unified Scope Switcher: Global Memory | All Projects */}
        <View
          testID="memory-scope-switcher"
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 6,
          }}
        >
          <View
            role="button"
            testID="memory-scope-global"
            onPress={() => manualScope.set("global")}
            hoverStyle={{ backgroundColor: props.palette().bgHover }}
            style={{
              ...HOVER_TRANSITION,
              height: 28,
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 10,
              borderRadius: props.palette().radius.sm,
              borderWidth: 1,
              borderColor: isGlobal() ? props.palette().lineStrong : props.palette().lineSubtle,
              backgroundColor: isGlobal() ? props.palette().bgActive : chrome().chipBg,
              cursor: "pointer",
            }}
          >
            <SolarIcon
              name="memory"
              size={12}
              color={isGlobal() ? props.palette().accentText : props.palette().textMuted}
            />
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(12),
                fontWeight: isGlobal() ? "700" : "500",
                color: isGlobal() ? props.palette().textPrimary : props.palette().textSecondary,
              }}
            >
              {t(store.locale(), "memory.scopeGlobal")}
            </Text>
          </View>

          <Each of={store.activeProjects()} key={(p) => p.id}>
            {(pAccessor) => {
              const p = () => pAccessor();
              const isSelectedScope = () => !isGlobal() && proj().id === p().id;
              const pColor = () => resolveProjectAccent(p().accentIndex, props.themeMode()).color;
              return (
                <View
                  role="button"
                  testID={`memory-scope-proj-${p().id}`}
                  onPress={() => manualScope.set(p().id)}
                  hoverStyle={{ backgroundColor: props.palette().bgHover }}
                  style={{
                    ...HOVER_TRANSITION,
                    height: 28,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    paddingHorizontal: 10,
                    borderRadius: props.palette().radius.sm,
                    borderWidth: 1,
                    borderColor: isSelectedScope()
                      ? props.palette().lineStrong
                      : props.palette().lineSubtle,
                    backgroundColor: isSelectedScope()
                      ? props.palette().bgActive
                      : chrome().chipBg,
                    cursor: "pointer",
                  }}
                >
                  <View
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: props.palette().radius.pill,
                      backgroundColor: pColor(),
                      flexShrink: 0,
                    }}
                  />
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(12),
                      fontWeight: isSelectedScope() ? "700" : "500",
                      color: isSelectedScope()
                        ? props.palette().textPrimary
                        : props.palette().textSecondary,
                      numberOfLines: 1,
                    }}
                  >
                    {p().name}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>

        {/* Summary Header Card */}
        <View
          testID="memory-header-card"
          style={{
            ...cardStyle(),
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingVertical: 10,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
            <SolarIcon name="memory" size={14} color={accentColor()} />
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text
                testID="memory-header-title"
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(13),
                  fontWeight: "700",
                  color: props.palette().textPrimary,
                  numberOfLines: 1,
                }}
              >
                {isGlobal()
                  ? t(store.locale(), "memory.globalHeader", { version: memoryVersion() })
                  : t(store.locale(), "memory.header", {
                      name: proj().name,
                      version: memoryVersion(),
                    })}
              </Text>
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(12),
                  color: props.palette().textMuted,
                  numberOfLines: 1,
                }}
              >
                {isGlobal()
                  ? t(store.locale(), "memory.globalContextSummary")
                  : t(store.locale(), "memory.contextSummary", { size: proj().memory.contextSize })}
              </Text>
            </View>
          </View>

          <View
            role="button"
            testID="memory-refresh-btn"
            onPress={refreshActiveScope}
            hoverStyle={{ backgroundColor: props.palette().bgHover }}
            style={{
              width: 28,
              height: 28,
              alignItems: "center",
              justifyContent: "center",
              borderRadius: props.palette().radius.sm,
              backgroundColor: chrome().chipBg,
              borderWidth: 1,
              borderColor: props.palette().lineSubtle,
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            <SolarIcon name="refresh" size={13} color={props.palette().textSecondary} />
          </View>
        </View>

        {/* Card 1: Preferences & Redlines */}
        <View testID="memory-card-preferences" style={cardStyle()}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(13),
                fontWeight: "700",
                color: props.palette().textPrimary,
              }}
            >
              {t(store.locale(), "memory.sectionPreferences", {
                count: preferenceEntries().length,
              })}
            </Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              {(["preference", "redline"] as const).map((cat) => (
                <View
                  role="button"
                  testID={`memory-cat-${cat}`}
                  onPress={() => prefCategory.set(cat)}
                  hoverStyle={{ backgroundColor: props.palette().bgHover }}
                  style={{
                    paddingHorizontal: 7,
                    paddingVertical: 2,
                    borderRadius: props.palette().radius.sm,
                    borderWidth: 1,
                    borderColor:
                      prefCategory() === cat
                        ? cat === "redline"
                          ? props.palette().red
                          : accentColor()
                        : props.palette().lineSubtle,
                    backgroundColor:
                      prefCategory() === cat
                        ? cat === "redline"
                          ? props.palette().redTint
                          : props.palette().accentTint
                        : chrome().chipBg,
                    cursor: "pointer",
                  }}
                >
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(12),
                      fontWeight: prefCategory() === cat ? "700" : "400",
                      color:
                        prefCategory() === cat
                          ? cat === "redline"
                            ? props.palette().redText
                            : props.palette().accentText
                          : props.palette().textMuted,
                    }}
                  >
                    {t(store.locale(), cat === "redline" ? "memory.catRedline" : "memory.catPreference")}
                  </Text>
                </View>
              ))}
            </View>
          </View>

          <If
            when={preferenceEntries().length > 0}
            else={
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textMuted }}>
                {t(store.locale(), "memory.emptyPreferences")}
              </Text>
            }
          >
            <View style={{ gap: 6 }}>
              <Each of={preferenceEntries()} key={(item) => item.id}>
                {(itemAccessor) => {
                  const item = () => itemAccessor();
                  const isRedline = () => item().category === "redline";
                  return (
                    <MemoryMarkdownRow
                      entryId={() => item().id}
                      rowTestID={() => `memory-pref-row-${item().id}`}
                      title={() => item().title}
                      content={() => item().content}
                      bgColor={() => chrome().surfaceBg}
                      deleteTestID={() => `memory-delete-pref-${item().id}`}
                      onDelete={() => handleDeleteEntry(item().id)}
                      store={store}
                      palette={props.palette}
                      themeMode={props.themeMode}
                      basePath={memoryBasePath}
                      renderLeading={(collapsible) => (
                        <View
                          style={{
                            ...statusBadgeBoxStyle(props.palette(), isRedline() ? "danger" : "neutral", { compact: true }),
                            marginTop: collapsible ? 2 : 4,
                          }}
                        >
                          <Text
                            style={statusBadgeTextStyle(
                              props.palette(),
                              isRedline() ? "danger" : "neutral",
                              { compact: true },
                            )}
                          >
                            {t(store.locale(), isRedline() ? "memory.catRedline" : "memory.catPreference")}
                          </Text>
                        </View>
                      )}
                    />
                  );
                }}
              </Each>
            </View>
          </If>

          {/* Inline add preference / redline */}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <View
              style={{
                flex: 1,
                backgroundColor: props.palette().bgInput,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
                borderRadius: props.palette().radius.sm,
                paddingHorizontal: 10,
                paddingVertical: 5,
              }}
            >
              <Input
                testID="memory-add-pref-input"
                value={newPref()}
                placeholder={t(store.locale(), "memory.addPrefPlaceholder")}
                submitBehavior="submit"
                onChange={(e) => newPref.set(e.value)}
                onSubmit={handleAddPref}
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(13),
                  color: props.palette().textPrimary,
                  placeholderColor: props.palette().textFaint,
                  caretColor: accentColor(),
                  minHeight: 20,
                  borderWidth: 0,
                }}
              />
            </View>
            <View
              role="button"
              testID="memory-add-pref-btn"
              onPress={handleAddPref}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 11,
                paddingVertical: 6,
                borderRadius: props.palette().radius.sm,
                borderWidth: 1,
                borderColor: props.palette().lineDefault,
                backgroundColor: chrome().surfaceBg,
                cursor: "pointer",
              }}
            >
              <SolarIcon name="plus" size={12} color={props.palette().textSecondary} />
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textPrimary }}>
                {t(store.locale(), "memory.addPrefBtn")}
              </Text>
            </View>
          </View>
        </View>

        {/* Card 2: Key Decisions */}
        <View testID="memory-card-decisions" style={cardStyle()}>
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(13),
              fontWeight: "700",
              color: props.palette().textPrimary,
            }}
          >
            {t(store.locale(), "memory.sectionDecisions", {
              count: decisionEntries().length,
            })}
          </Text>

          <If
            when={decisionEntries().length > 0}
            else={
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textMuted }}>
                {t(store.locale(), "memory.emptyDecisions")}
              </Text>
            }
          >
            <View style={{ gap: 6 }}>
              <Each of={decisionEntries()} key={(d) => d.id}>
                {(decAccessor) => {
                  const dec = () => decAccessor();
                  return (
                    <MemoryMarkdownRow
                      entryId={() => dec().id}
                      rowTestID={() => `memory-decision-row-${dec().id}`}
                      content={() => dec().title}
                      metaText={() => `${dec().by} · ${dec().time}`}
                      bgColor={() =>
                        dec().fresh ? props.palette().bgResolved : chrome().surfaceBg
                      }
                      canDelete={() => !isGlobal()}
                      deleteTestID={() => `memory-delete-decision-${dec().id}`}
                      onDelete={() => handleDeleteEntry(dec().id)}
                      store={store}
                      palette={props.palette}
                      themeMode={props.themeMode}
                      basePath={memoryBasePath}
                      renderLeading={(collapsible) => (
                        <View style={{ marginTop: collapsible ? 2 : 5, flexShrink: 0 }}>
                          <SolarIcon name="check-circle" size={12} color={props.palette().greenText} />
                        </View>
                      )}
                    />
                  );
                }}
              </Each>
            </View>
          </If>
        </View>

        {/* Card 3: Verified Engineering Facts / Research Checklist */}
        <View testID="memory-card-facts" style={cardStyle()}>
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(13),
              fontWeight: "700",
              color: props.palette().textPrimary,
            }}
          >
            {t(store.locale(), "memory.sectionFacts", {
              count: factEntries().length,
            })}
          </Text>

          <If
            when={factEntries().length > 0}
            else={
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textMuted }}>
                {t(store.locale(), "memory.emptyFacts")}
              </Text>
            }
          >
            <View style={{ gap: 6 }}>
              <Each of={factEntries()} key={(item) => item.id}>
                {(itemAccessor) => {
                  const item = () => itemAccessor();
                  return (
                    <MemoryMarkdownRow
                      entryId={() => item().id}
                      rowTestID={() => `memory-fact-row-${item().id}`}
                      title={() => item().title}
                      content={() => item().content}
                      bgColor={() => chrome().surfaceBg}
                      deleteTestID={() => `memory-delete-fact-${item().id}`}
                      onDelete={() => handleDeleteEntry(item().id)}
                      store={store}
                      palette={props.palette}
                      themeMode={props.themeMode}
                      basePath={memoryBasePath}
                      renderLeading={(collapsible) => (
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(12),
                            color: props.palette().accentText,
                            marginTop: collapsible ? 1 : 4,
                            flexShrink: 0,
                          }}
                        >
                          •
                        </Text>
                      )}
                    />
                  );
                }}
              </Each>
            </View>
          </If>

          {/* Inline add verified fact */}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <View
              style={{
                flex: 1,
                backgroundColor: props.palette().bgInput,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
                borderRadius: props.palette().radius.sm,
                paddingHorizontal: 10,
                paddingVertical: 5,
              }}
            >
              <Input
                testID="memory-add-fact-input"
                value={newFact()}
                placeholder={t(store.locale(), "memory.addFactPlaceholder")}
                submitBehavior="submit"
                onChange={(e) => newFact.set(e.value)}
                onSubmit={handleAddFact}
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(13),
                  color: props.palette().textPrimary,
                  placeholderColor: props.palette().textFaint,
                  caretColor: accentColor(),
                  minHeight: 20,
                  borderWidth: 0,
                }}
              />
            </View>
            <View
              role="button"
              testID="memory-add-fact-btn"
              onPress={handleAddFact}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 11,
                paddingVertical: 6,
                borderRadius: props.palette().radius.sm,
                borderWidth: 1,
                borderColor: props.palette().lineDefault,
                backgroundColor: chrome().surfaceBg,
                cursor: "pointer",
              }}
            >
              <SolarIcon name="plus" size={12} color={props.palette().textSecondary} />
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textPrimary }}>
                {t(store.locale(), "memory.addFactBtn")}
              </Text>
            </View>
          </View>
        </View>
      </View>
    </Scroll>
  );
}
