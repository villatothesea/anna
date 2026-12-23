import { computed, effect, Scroll, signal, Text, untracked, View } from "nsh";
import type { JSX } from "nsh";
import { Input } from "nsh/base";
import {
  MEMORY_DOMAINS,
  MEMORY_L0_MAX_ITEMS,
  type MemoryConsolidateActionDTO,
  type MemoryConsolidateResultDTO,
  type MemoryDomain,
  type MemoryLayer,
  type MemoryNodeDTO,
} from "../../../../packages/shared/src/domain";
import {
  buildMemoryV2Tree,
  classifyMemoryL3PoolKind,
  type MemoryL3PoolKind,
  type MemoryV2DomainGroup,
  type MemoryV2ProjectGroup,
  type MemoryV2TreeSummary,
} from "../../../../packages/shared/src/memory-tree";
import type { AnnaStore } from "../client/annaClient";
import { t, type Locale } from "../i18n";
import { glideScroll } from "../theme/glideScroll";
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
import { StatusBadge, statusBadgeBoxStyle, statusBadgeTextStyle, type StatusBadgeTone } from "./Badge";
import { resolveCardChrome } from "./BriefingBoard";
import { SolarIcon, type SolarIconName } from "./Icons";
import { MarkdownMessage } from "./MarkdownMessage";
import { LazyCollapsible } from "./MeasuredReveal";

export interface MemoryV2ViewProps {
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
}

const LAYERS: readonly MemoryLayer[] = ["l0", "l1", "l2", "l3"];
const CATEGORIES = ["redline", "preference", "fact", "learning", "bookmark"] as const;

export function formatMemoryDomainLabel(locale: Locale, domain: MemoryDomain): string {
  switch (domain) {
    case "coding":
      return t(locale, "memory.v2Domain.coding");
    case "ui_dev":
      return t(locale, "memory.v2Domain.ui_dev");
    case "release":
      return t(locale, "memory.v2Domain.release");
    case "ops":
      return t(locale, "memory.v2Domain.ops");
    case "writing":
      return t(locale, "memory.v2Domain.writing");
    case "game_design":
      return t(locale, "memory.v2Domain.game_design");
    case "qa":
      return t(locale, "memory.v2Domain.qa");
    default:
      return t(locale, "memory.v2Domain.general");
  }
}

function formatLayerShortLabel(locale: Locale, layer: MemoryLayer): string {
  switch (layer) {
    case "l0":
      return t(locale, "memory.v2LayerL0Short");
    case "l1":
      return t(locale, "memory.v2LayerL1Short");
    case "l2":
      return t(locale, "memory.v2LayerL2Short");
    default:
      return t(locale, "memory.v2LayerL3Short");
  }
}

function formatCategoryLabel(locale: Locale, category: string): string {
  switch (category) {
    case "redline":
      return t(locale, "memory.v2CatRedline");
    case "preference":
      return t(locale, "memory.v2CatPreference");
    case "learning":
      return t(locale, "memory.v2CatLearning");
    case "bookmark":
      return t(locale, "memory.v2CatBookmark");
    default:
      return t(locale, "memory.v2CatFact");
  }
}

function categoryTone(category: string): StatusBadgeTone {
  switch (category) {
    case "redline":
      return "danger";
    case "preference":
      return "accent";
    case "bookmark":
      return "warn";
    case "learning":
      return "success";
    default:
      return "neutral";
  }
}

function defaultCategoryForLayer(layer: MemoryLayer, poolKind: "bookmarks" | "learnings"): string {
  if (layer === "l0") return "redline";
  if (layer === "l3") return poolKind === "bookmarks" ? "bookmark" : "learning";
  return "fact";
}

function consolidateActionMeta(
  locale: Locale,
  kind: MemoryConsolidateActionDTO["kind"],
): { label: string; tone: StatusBadgeTone } {
  switch (kind) {
    case "expired":
      return { label: t(locale, "memory.v2ActionExpired"), tone: "warn" };
    case "deduped":
      return { label: t(locale, "memory.v2ActionDeduped"), tone: "accent" };
    case "superseded":
      return { label: t(locale, "memory.v2ActionSuperseded"), tone: "neutral" };
    case "l0_demoted":
      return { label: t(locale, "memory.v2ActionDemoted"), tone: "danger" };
  }
}

function parseTagsInput(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ).slice(0, 24);
}

interface NodeEditorFormProps {
  mode: "create" | "edit";
  formTestID: string;
  saveTestID: string;
  cancelTestID: string;
  titleInputTestID: string;
  contentInputTestID: string;
  tagsInputTestID: string;
  layerPrefixTestID: string;
  domainPrefixTestID: string;
  projectPrefixTestID: string;
  poolPrefixTestID: string;
  categoryPrefixTestID: string;
  initial: {
    layer: MemoryLayer;
    domain: MemoryDomain;
    projectId: string | null;
    poolKind: "bookmarks" | "learnings";
    category: string;
    title: string;
    content: string;
    tags: string[];
  };
  l0Count: () => number;
  isAlreadyL0?: boolean;
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  onCancel: () => void;
  onSubmit: (values: {
    layer: MemoryLayer;
    domain: MemoryDomain | null;
    projectId: string | null;
    poolKind: "bookmarks" | "learnings";
    category: string;
    title: string;
    content: string;
    tags: string[];
  }) => Promise<void> | void;
}

function MemoryV2NodeEditorForm(props: NodeEditorFormProps) {
  const { store } = props;
  const chrome = () => resolveCardChrome(props.palette());
  const layer = signal<MemoryLayer>(props.initial.layer);
  const domain = signal<MemoryDomain>(props.initial.domain);
  const projectId = signal<string | null>(
    props.initial.projectId ?? store.activeProjects()[0]?.id ?? null,
  );
  const poolKind = signal<"bookmarks" | "learnings">(props.initial.poolKind);
  const category = signal<string>(props.initial.category);
  const title = signal<string>(props.initial.title);
  const content = signal<string>(props.initial.content);
  const tagsText = signal<string>(props.initial.tags.join(", "));
  const saving = signal<boolean>(false);

  const l0WillOverflow = () =>
    layer() === "l0" && !props.isAlreadyL0 && props.l0Count() >= MEMORY_L0_MAX_ITEMS;

  const handleSelectLayer = (next: MemoryLayer) => {
    layer.set(next);
    if (props.mode === "create") {
      category.set(defaultCategoryForLayer(next, poolKind()));
    }
    if (next === "l2" && !projectId()) {
      projectId.set(store.activeProjects()[0]?.id ?? null);
    }
  };

  const handleSave = async () => {
    const body = content().trim();
    if (!body || saving()) return;
    saving.set(true);
    try {
      await props.onSubmit({
        layer: layer(),
        domain: layer() === "l1" ? domain() : null,
        projectId: layer() === "l2" ? projectId() : null,
        poolKind: poolKind(),
        category: category(),
        title: title().trim(),
        content: body,
        tags: parseTagsInput(tagsText()),
      });
    } finally {
      saving.set(false);
    }
  };

  const pillStyle = (active: boolean) => ({
    ...HOVER_TRANSITION,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: props.palette().radius.sm,
    borderWidth: 1,
    borderColor: active ? props.palette().lineStrong : props.palette().lineSubtle,
    backgroundColor: active ? props.palette().bgActive : chrome().chipBg,
    cursor: "pointer" as const,
  });

  return (
    <View
      testID={props.formTestID}
      style={{
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderRadius: props.palette().radius.sm,
        backgroundColor: props.palette().bgBase,
        borderWidth: 1,
        borderColor: props.palette().lineDefault,
        gap: 9,
      }}
    >
      {/* Header */}
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text
          style={{
            fontFamily: FONT_SANS,
            fontSize: fs(12),
            fontWeight: "700",
            color: props.palette().textPrimary,
          }}
        >
          {t(
            store.locale(),
            props.mode === "create" ? "memory.v2EditorNewTitle" : "memory.v2EditorEditTitle",
          )}
        </Text>
        <View
          role="button"
          testID={props.cancelTestID}
          onPress={props.onCancel}
          hoverStyle={{ backgroundColor: props.palette().bgHover }}
          style={{
            width: 22,
            height: 22,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: props.palette().radius.sm,
            cursor: "pointer",
          }}
        >
          <SolarIcon name="close" size={12} color={props.palette().textMuted} />
        </View>
      </View>

      {/* Target Layer Selector */}
      <View style={{ gap: 4 }}>
        <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
          {t(store.locale(), "memory.v2FieldLayer")}
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
          {LAYERS.map((lv) => (
            <View
              role="button"
              testID={`${props.layerPrefixTestID}-${lv}`}
              onPress={() => handleSelectLayer(lv)}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={pillStyle(layer() === lv)}
            >
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11.5),
                  fontWeight: layer() === lv ? "700" : "500",
                  color:
                    layer() === lv ? props.palette().textPrimary : props.palette().textSecondary,
                }}
              >
                {formatLayerShortLabel(store.locale(), lv)}
              </Text>
            </View>
          ))}
        </View>
        <If when={l0WillOverflow()}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 8,
              paddingVertical: 4,
              borderRadius: props.palette().radius.sm,
              backgroundColor: props.palette().amberTint,
            }}
          >
            <SolarIcon name="danger-triangle" size={12} color={props.palette().amberText} />
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().amberText }}>
              {t(store.locale(), "memory.v2L0FullHint", { max: MEMORY_L0_MAX_ITEMS })}
            </Text>
          </View>
        </If>
      </View>

      {/* Conditional Scope Selector: L1 Domain / L2 Project / L3 Pool Kind */}
      <If when={layer() === "l1"}>
        <View style={{ gap: 4 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
            {t(store.locale(), "memory.v2FieldDomain")}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
            {MEMORY_DOMAINS.map((dom) => (
              <View
                role="button"
                testID={`${props.domainPrefixTestID}-${dom}`}
                onPress={() => domain.set(dom)}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={pillStyle(domain() === dom)}
              >
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11),
                    fontWeight: domain() === dom ? "700" : "500",
                    color:
                      domain() === dom
                        ? props.palette().textPrimary
                        : props.palette().textSecondary,
                  }}
                >
                  {formatMemoryDomainLabel(store.locale(), dom)}
                </Text>
              </View>
            ))}
          </View>
        </View>
      </If>

      <If when={layer() === "l2"}>
        <View style={{ gap: 4 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
            {t(store.locale(), "memory.v2FieldProject")}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
            <Each of={store.activeProjects()} key={(p) => p.id}>
              {(pAcc) => {
                const p = () => pAcc();
                const selected = () => projectId() === p().id;
                const dotColor = () => resolveProjectAccent(p().accentIndex, props.themeMode()).color;
                return (
                  <View
                    role="button"
                    testID={`${props.projectPrefixTestID}-${p().id}`}
                    onPress={() => projectId.set(p().id)}
                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                    style={{
                      ...pillStyle(selected()),
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                    }}
                  >
                    <View
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: props.palette().radius.pill,
                        backgroundColor: dotColor(),
                      }}
                    />
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(11),
                        fontWeight: selected() ? "700" : "500",
                        color: selected()
                          ? props.palette().textPrimary
                          : props.palette().textSecondary,
                      }}
                    >
                      {p().name}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
        </View>
      </If>

      <If when={layer() === "l3"}>
        <View style={{ gap: 4 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
            {t(store.locale(), "memory.v2FieldPoolKind")}
          </Text>
          <View style={{ flexDirection: "row", gap: 5 }}>
            {(["learnings", "bookmarks"] as const).map((pk) => (
              <View
                role="button"
                testID={`${props.poolPrefixTestID}-${pk}`}
                onPress={() => {
                  poolKind.set(pk);
                  if (props.mode === "create") {
                    category.set(pk === "bookmarks" ? "bookmark" : "learning");
                  }
                }}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={pillStyle(poolKind() === pk)}
              >
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11),
                    fontWeight: poolKind() === pk ? "700" : "500",
                    color:
                      poolKind() === pk
                        ? props.palette().textPrimary
                        : props.palette().textSecondary,
                  }}
                >
                  {t(
                    store.locale(),
                    pk === "bookmarks" ? "memory.v2PoolBookmarks" : "memory.v2PoolLearnings",
                  )}
                </Text>
              </View>
            ))}
          </View>
        </View>
      </If>

      {/* Category Selector */}
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 5 }}>
        <Text
          style={{
            fontFamily: FONT_SANS,
            fontSize: fs(11),
            color: props.palette().textMuted,
            marginRight: 2,
          }}
        >
          {t(store.locale(), "memory.v2FieldCategory")}
        </Text>
        {CATEGORIES.map((cat) => (
          <View
            role="button"
            testID={`${props.categoryPrefixTestID}-${cat}`}
            onPress={() => category.set(cat)}
            hoverStyle={{ backgroundColor: props.palette().bgHover }}
            style={pillStyle(category() === cat)}
          >
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(11),
                fontWeight: category() === cat ? "700" : "400",
                color:
                  category() === cat
                    ? props.palette().textPrimary
                    : props.palette().textSecondary,
              }}
            >
              {formatCategoryLabel(store.locale(), cat)}
            </Text>
          </View>
        ))}
      </View>

      {/* Title Input */}
      <View
        style={{
          backgroundColor: props.palette().bgInput,
          borderWidth: 1,
          borderColor: props.palette().lineSubtle,
          borderRadius: props.palette().radius.sm,
          paddingHorizontal: 9,
          paddingVertical: 5,
        }}
      >
        <Input
          testID={props.titleInputTestID}
          value={title()}
          placeholder={t(store.locale(), "memory.v2FieldTitlePlaceholder")}
          onChange={(e) => title.set(e.value)}
          style={{
            fontFamily: FONT_SANS,
            fontSize: fs(12.5),
            color: props.palette().textPrimary,
            placeholderColor: props.palette().textFaint,
            caretColor: props.palette().accentBar,
            minHeight: 18,
            borderWidth: 0,
          }}
        />
      </View>

      {/* Content Multiline Input */}
      <View
        style={{
          backgroundColor: props.palette().bgInput,
          borderWidth: 1,
          borderColor: props.palette().lineSubtle,
          borderRadius: props.palette().radius.sm,
          paddingHorizontal: 9,
          paddingVertical: 6,
        }}
      >
        <Input
          testID={props.contentInputTestID}
          multiline
          value={content()}
          placeholder={t(store.locale(), "memory.v2FieldContentPlaceholder")}
          onChange={(e) => content.set(e.value)}
          style={{
            fontFamily: FONT_SANS,
            fontSize: fs(12.5),
            lineHeight: lh(18),
            color: props.palette().textPrimary,
            placeholderColor: props.palette().textFaint,
            caretColor: props.palette().accentBar,
            minHeight: 54,
            borderWidth: 0,
          }}
        />
      </View>

      {/* Tags Input + Actions */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View
          style={{
            flex: 1,
            backgroundColor: props.palette().bgInput,
            borderWidth: 1,
            borderColor: props.palette().lineSubtle,
            borderRadius: props.palette().radius.sm,
            paddingHorizontal: 9,
            paddingVertical: 4,
          }}
        >
          <Input
            testID={props.tagsInputTestID}
            value={tagsText()}
            placeholder={t(store.locale(), "memory.v2FieldTagsPlaceholder")}
            onChange={(e) => tagsText.set(e.value)}
            style={{
              fontFamily: FONT_MONO,
              fontSize: fs(11.5),
              color: props.palette().textPrimary,
              placeholderColor: props.palette().textFaint,
              caretColor: props.palette().accentBar,
              minHeight: 18,
              borderWidth: 0,
            }}
          />
        </View>
        <View
          role="button"
          onPress={props.onCancel}
          hoverStyle={{ backgroundColor: props.palette().bgHover }}
          style={{
            paddingHorizontal: 10,
            paddingVertical: 5,
            borderRadius: props.palette().radius.sm,
            borderWidth: 1,
            borderColor: props.palette().lineSubtle,
            backgroundColor: chrome().chipBg,
            cursor: "pointer",
          }}
        >
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textSecondary }}>
            {t(store.locale(), "memory.v2CancelBtn")}
          </Text>
        </View>
        <View
          role="button"
          testID={props.saveTestID}
          onPress={() => void handleSave()}
          hoverStyle={{ backgroundColor: props.palette().bgHover }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            paddingHorizontal: 11,
            paddingVertical: 5,
            borderRadius: props.palette().radius.sm,
            borderWidth: 1,
            borderColor: props.palette().lineStrong,
            backgroundColor: props.palette().bgActive,
            cursor: "pointer",
            opacity: content().trim().length > 0 && !saving() ? 1 : 0.5,
          }}
        >
          <SolarIcon name="check" size={12} color={props.palette().accentText} />
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(12),
              fontWeight: "600",
              color: props.palette().textPrimary,
            }}
          >
            {t(store.locale(), "memory.v2SaveBtn")}
          </Text>
        </View>
      </View>
    </View>
  );
}

interface MemoryV2NodeRowProps {
  node: () => MemoryNodeDTO;
  l0Count: () => number;
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  onUpdated: (demotedFromL0: boolean) => void;
  onDelete: (id: string) => void;
}

function MemoryV2NodeRow(props: MemoryV2NodeRowProps) {
  const { store } = props;
  const chrome = () => resolveCardChrome(props.palette());
  const editing = signal(false);

  const l3Kind = () => classifyMemoryL3PoolKind(props.node());
  const nodeBasePath = () => {
    const pid = props.node().projectId;
    if (!pid) return undefined;
    return store.activeProjects().find((p) => p.id === pid)?.path;
  };

  return (
    <View
      testID={`memory-v2-node-row-${props.node().id}`}
      style={{
        borderRadius: props.palette().radius.sm,
        backgroundColor: chrome().surfaceBg,
        borderWidth: 1,
        borderColor: editing() ? props.palette().lineStrong : props.palette().lineSubtle,
        paddingHorizontal: 12,
        paddingVertical: 10,
        gap: 6,
      }}
    >
      {/* Unified Header Row: Category + Title + Hits + Actions (zero per-node collapse toggle) */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <View
          style={{
            flex: 1,
            minWidth: 0,
            flexDirection: "row",
            alignItems: "center",
            gap: 7,
          }}
        >
          <View
            testID={`memory-v2-node-leading-${props.node().id}`}
            style={{
              height: lh(18),
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              flexShrink: 0,
            }}
          >
            <If when={props.node().layer === "l3"}>
              <SolarIcon
                name={l3Kind() === "bookmarks" ? "star" : l3Kind() === "plugins" ? "box" : "skills"}
                size={12}
                color={
                  l3Kind() === "bookmarks"
                    ? props.palette().amberText
                    : props.palette().accentText
                }
              />
            </If>

            <View
              style={statusBadgeBoxStyle(props.palette(), categoryTone(props.node().category), {
                compact: true,
              })}
            >
              <Text
                style={statusBadgeTextStyle(props.palette(), categoryTone(props.node().category), {
                  compact: true,
                })}
              >
                {formatCategoryLabel(store.locale(), props.node().category)}
              </Text>
            </View>
          </View>

          <Text
            testID={`memory-v2-node-title-${props.node().id}`}
            style={{
              flex: 1,
              minWidth: 0,
              fontFamily: FONT_SANS,
              fontSize: fs(13),
              fontWeight: "600",
              lineHeight: lh(18),
              color: props.palette().textPrimary,
              numberOfLines: 1,
            }}
          >
            {props.node().title.trim() || props.node().uri}
          </Text>

          <If when={props.node().hitCount > 0}>
            <Text
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(10.5),
                color: props.palette().textMuted,
                flexShrink: 0,
              }}
            >
              {t(store.locale(), "memory.v2HitCount", { count: props.node().hitCount })}
            </Text>
          </If>
        </View>

        {/* Action buttons: Edit / Move Layer & Delete */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 2, flexShrink: 0 }}>
          <View
            role="button"
            testID={`memory-v2-edit-btn-${props.node().id}`}
            accessibilityLabel={t(store.locale(), "memory.v2EditBtn")}
            onPress={() => editing.update((v) => !v)}
            hoverStyle={{ backgroundColor: props.palette().bgHover }}
            style={{
              width: 24,
              height: 24,
              alignItems: "center",
              justifyContent: "center",
              borderRadius: props.palette().radius.sm,
              backgroundColor: editing() ? props.palette().bgActive : "transparent",
              cursor: "pointer",
            }}
          >
            <SolarIcon
              name="edit"
              size={12}
              color={editing() ? props.palette().accentText : props.palette().textMuted}
            />
          </View>
          <View
            role="button"
            testID={`memory-v2-delete-btn-${props.node().id}`}
            accessibilityLabel={t(store.locale(), "common.delete")}
            onPress={() => props.onDelete(props.node().id)}
            hoverStyle={{ backgroundColor: props.palette().redTint }}
            style={{
              width: 24,
              height: 24,
              alignItems: "center",
              justifyContent: "center",
              borderRadius: props.palette().radius.sm,
              cursor: "pointer",
            }}
          >
            <SolarIcon name="trash" size={12} color={props.palette().textMuted} />
          </View>
        </View>
      </View>

      {/* Direct Full Rendered Markdown Body (flush-left, uniform typography, zero expand jump) */}
      <View testID={`memory-v2-node-body-${props.node().id}`} style={{ gap: 6 }}>
        <MarkdownMessage
          testID={`memory-v2-node-md-${props.node().id}`}
          markdown={() => props.node().content}
          store={store}
          palette={props.palette}
          themeMode={props.themeMode}
          locale={store.locale}
          basePath={nodeBasePath}
        />
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <Text
            testID={`memory-v2-node-uri-${props.node().id}`}
            style={{
              fontFamily: FONT_MONO,
              fontSize: fs(10.5),
              color: props.palette().textMuted,
            }}
          >
            {props.node().uri}
          </Text>
          <Each of={props.node().tags} key={(tag) => tag}>
            {(tagAcc) => (
              <StatusBadge
                palette={props.palette}
                label={() => `#${tagAcc()}`}
                tone="neutral"
                mono
                compact
              />
            )}
          </Each>
        </View>
      </View>

      {/* Lazy Inline Edit & Layer Migration Form */}
      <LazyCollapsible
        open={editing}
        reveal={() => !isAppMotionReduced()}
        content={() => {
          const cur = untracked(props.node);
          const pk: "bookmarks" | "learnings" =
            classifyMemoryL3PoolKind(cur) === "bookmarks" ? "bookmarks" : "learnings";
          return (
            <View style={{ paddingTop: 8, borderTopWidth: 1, borderTopColor: props.palette().lineSubtle }}>
              <MemoryV2NodeEditorForm
                mode="edit"
                formTestID={`memory-v2-edit-form-${cur.id}`}
                saveTestID={`memory-v2-edit-save-${cur.id}`}
                cancelTestID={`memory-v2-edit-cancel-${cur.id}`}
                titleInputTestID={`memory-v2-edit-title-${cur.id}`}
                contentInputTestID={`memory-v2-edit-content-${cur.id}`}
                tagsInputTestID={`memory-v2-edit-tags-${cur.id}`}
                layerPrefixTestID={`memory-v2-edit-layer-${cur.id}`}
                domainPrefixTestID={`memory-v2-edit-domain-${cur.id}`}
                projectPrefixTestID={`memory-v2-edit-project-${cur.id}`}
                poolPrefixTestID={`memory-v2-edit-pool-${cur.id}`}
                categoryPrefixTestID={`memory-v2-edit-cat-${cur.id}`}
                initial={{
                  layer: cur.layer,
                  domain: cur.domain ?? "general",
                  projectId: cur.projectId,
                  poolKind: pk,
                  category: cur.category,
                  title: cur.title,
                  content: cur.content,
                  tags: cur.tags,
                }}
                l0Count={props.l0Count}
                isAlreadyL0={cur.layer === "l0"}
                store={store}
                palette={props.palette}
                themeMode={props.themeMode}
                onCancel={() => editing.set(false)}
                onSubmit={async (values) => {
                  const res = await store.updateMemoryV2Node({
                    id: cur.id,
                    layer: values.layer,
                    domain: values.domain,
                    projectId: values.projectId,
                    poolKind: values.poolKind,
                    category: values.category,
                    title: values.title,
                    content: values.content,
                    tags: values.tags,
                  });
                  editing.set(false);
                  if (res) {
                    props.onUpdated(res.demotedFromL0);
                  }
                }}
              />
            </View>
          );
        }}
      />
    </View>
  );
}

export function MemoryV2View(props: MemoryV2ViewProps) {
  const { store } = props;
  const chrome = () => resolveCardChrome(props.palette());

  // Filter & Search State
  const searchQuery = signal("");
  const layerFilter = signal<MemoryLayer | "all">("all");
  const domainFilter = signal<MemoryDomain | "all">("all");
  const projectFilter = signal<string | "all">("all");
  const poolKindFilter = signal<MemoryL3PoolKind | "all">("all");

  // Collapsible Tree State (all 4 layers open by default for immediate scanability)
  const layerOpen = signal<Record<MemoryLayer, boolean>>({
    l0: true,
    l1: true,
    l2: true,
    l3: true,
  });
  const collapsedSubgroups = signal<Record<string, boolean>>({});

  // Create & Consolidate UI State
  const createOpen = signal(false);
  const consolidating = signal(false);
  const consolidateResult = signal<MemoryConsolidateResultDTO | null>(null);
  const demotedNotice = signal(false);

  // Hydrate Memory V2 tree once per connection (TTL-guarded inside store.loadMemoryV2)
  let hydratedForConnected = false;
  effect(() => {
    const conn = store.connectionState();
    if (conn !== "connected") {
      hydratedForConnected = false;
      return;
    }
    if (hydratedForConnected) return;
    hydratedForConnected = true;
    untracked(() => {
      void store.loadMemoryV2();
    });
  });

  const tree = computed<MemoryV2TreeSummary>(() =>
    buildMemoryV2Tree(store.memoryV2Nodes(), {
      layerFilter: layerFilter(),
      domainFilter: domainFilter(),
      projectFilter: projectFilter(),
      poolKindFilter: poolKindFilter(),
      query: searchQuery(),
      projects: store.activeProjects().map((p) => ({
        id: p.id,
        name: p.name,
        slug: p.handle,
      })),
    }),
  );

  const toggleLayer = (lv: MemoryLayer) => {
    layerOpen.update((m) => ({ ...m, [lv]: !m[lv] }));
  };

  const toggleSubgroup = (key: string) => {
    collapsedSubgroups.update((m) => ({ ...m, [key]: !m[key] }));
  };

  const isSubgroupOpen = (key: string) => !collapsedSubgroups()[key];

  const foldAllLayers = () => {
    layerOpen.set({ l0: false, l1: false, l2: false, l3: false });
  };

  const unfoldAllLayers = () => {
    layerOpen.set({ l0: true, l1: true, l2: true, l3: true });
    collapsedSubgroups.set({});
  };

  const handlePreviewConsolidate = async () => {
    if (consolidating()) return;
    consolidating.set(true);
    try {
      const res = await store.consolidateMemoryV2({ dryRun: true });
      if (res) {
        consolidateResult.set(res);
      }
    } finally {
      consolidating.set(false);
    }
  };

  const handleApplyConsolidate = async () => {
    if (consolidating()) return;
    consolidating.set(true);
    try {
      const res = await store.consolidateMemoryV2({ dryRun: false });
      if (res) {
        consolidateResult.set(res);
      }
    } finally {
      consolidating.set(false);
    }
  };

  const handleNodeMutationNotice = (demoted: boolean) => {
    demotedNotice.set(demoted);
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

  const filterChipStyle = (active: boolean) => ({
    ...HOVER_TRANSITION,
    height: 26,
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 5,
    paddingHorizontal: 9,
    borderRadius: props.palette().radius.sm,
    borderWidth: 1,
    borderColor: active ? props.palette().lineStrong : props.palette().lineSubtle,
    backgroundColor: active ? props.palette().bgActive : chrome().chipBg,
    cursor: "pointer" as const,
  });

  const l0CapacityTone = (): StatusBadgeTone => {
    const cnt = tree().l0Count;
    if (cnt >= tree().l0Max) return "danger";
    if (cnt >= tree().l0Max - 1) return "warn";
    return "accent";
  };

  const showLayer = (lv: MemoryLayer) => layerFilter() === "all" || layerFilter() === lv;

  const renderLayerHeader = (opts: {
    layer: MemoryLayer;
    icon: SolarIconName;
    title: string;
    desc: string;
    right: () => JSX.Element;
  }) => {
    const isOpen = () => layerOpen()[opts.layer];
    return (
      <View
        role="button"
        testID={`memory-v2-layer-toggle-${opts.layer}`}
        accessibilityState={{ expanded: isOpen() }}
        onPress={() => toggleLayer(opts.layer)}
        hoverStyle={{ backgroundColor: props.palette().bgHover }}
        style={{
          ...HOVER_TRANSITION,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          paddingHorizontal: 6,
          paddingVertical: 4,
          marginHorizontal: -6,
          borderRadius: props.palette().radius.sm,
          cursor: "pointer",
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, flex: 1, minWidth: 0 }}>
          <View
            testID={`memory-v2-layer-leading-${opts.layer}`}
            style={{
              height: lh(18),
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              flexShrink: 0,
            }}
          >
            <SolarIcon
              name={isOpen() ? "chevron-down" : "chevron-right"}
              size={12}
              color={props.palette().textMuted}
            />
            <SolarIcon name={opts.icon} size={14} color={props.palette().accentText} />
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
            <Text
              testID={`memory-v2-layer-title-${opts.layer}`}
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(13),
                fontWeight: "700",
                lineHeight: lh(18),
                color: props.palette().textPrimary,
                numberOfLines: 1,
              }}
            >
              {opts.title}
            </Text>
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(11.5),
                lineHeight: lh(16),
                color: props.palette().textMuted,
                numberOfLines: 1,
              }}
            >
              {opts.desc}
            </Text>
          </View>
        </View>
        {opts.right()}
      </View>
    );
  };

  return (
    <Scroll {...glideScroll()} style={{ flex: 1 }} contentStyle={{ padding: 16, alignItems: "center" }}>
      <View testID="memory-v2-root" style={{ width: "100%", maxWidth: 840, gap: 12 }}>
        {/* Header Card */}
        <View
          testID="memory-v2-header"
          style={{
            ...cardStyle(),
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            paddingVertical: 11,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 9, flex: 1, minWidth: 0 }}>
            <View
              testID="memory-v2-header-icon"
              style={{
                height: lh(19),
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <SolarIcon name="memory" size={16} color={props.palette().accentText} />
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text
                testID="memory-v2-title"
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(13.5),
                  fontWeight: "700",
                  lineHeight: lh(19),
                  color: props.palette().textPrimary,
                  numberOfLines: 1,
                }}
              >
                {t(store.locale(), "memory.v2Title")}
              </Text>
              <Text
                testID="memory-v2-summary"
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11.5),
                  lineHeight: lh(16),
                  color: props.palette().textMuted,
                  numberOfLines: 1,
                }}
              >
                {t(store.locale(), "memory.v2Summary", {
                  total: tree().totalActive,
                  l0: tree().l0Count,
                  l0Max: tree().l0Max,
                  l1: tree().l1Count,
                  l2: tree().l2Count,
                  l3: tree().l3Count,
                })}
              </Text>
            </View>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <View
              role="button"
              testID="memory-v2-new-btn"
              onPress={() => createOpen.update((v) => !v)}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                ...HOVER_TRANSITION,
                height: 28,
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 10,
                borderRadius: props.palette().radius.sm,
                borderWidth: 1,
                borderColor: createOpen() ? props.palette().lineStrong : props.palette().lineDefault,
                backgroundColor: createOpen() ? props.palette().bgActive : chrome().surfaceBg,
                cursor: "pointer",
              }}
            >
              <SolarIcon name="plus" size={12} color={props.palette().accentText} />
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(12),
                  fontWeight: "600",
                  color: props.palette().textPrimary,
                }}
              >
                {t(store.locale(), "memory.v2NewBtn")}
              </Text>
            </View>

            <View
              role="button"
              testID="memory-v2-consolidate-btn"
              onPress={() => void handlePreviewConsolidate()}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                ...HOVER_TRANSITION,
                height: 28,
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 10,
                borderRadius: props.palette().radius.sm,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
                backgroundColor: chrome().chipBg,
                cursor: "pointer",
                opacity: consolidating() ? 0.6 : 1,
              }}
            >
              <SolarIcon name="tuning" size={12} color={props.palette().textSecondary} />
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(12),
                  fontWeight: "500",
                  color: props.palette().textPrimary,
                }}
              >
                {consolidating()
                  ? t(store.locale(), "memory.v2Consolidating")
                  : t(store.locale(), "memory.v2ConsolidateBtn")}
              </Text>
            </View>

            <View
              role="button"
              testID="memory-v2-refresh-btn"
              onPress={() => void store.loadMemoryV2({ force: true })}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                width: 28,
                height: 28,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: props.palette().radius.sm,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
                backgroundColor: chrome().chipBg,
                cursor: "pointer",
              }}
            >
              <SolarIcon name="refresh" size={13} color={props.palette().textSecondary} />
            </View>
          </View>
        </View>

        {/* Auto-Demoted Notice Banner */}
        <If when={demotedNotice()}>
          <View
            testID="memory-v2-demoted-banner"
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              paddingHorizontal: 12,
              paddingVertical: 8,
              borderRadius: props.palette().radius.sm,
              backgroundColor: props.palette().amberTint,
              borderWidth: 1,
              borderColor: props.palette().lineSubtle,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
              <SolarIcon name="danger-triangle" size={13} color={props.palette().amberText} />
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().amberText }}>
                {t(store.locale(), "memory.v2DemotedNotice")}
              </Text>
            </View>
            <View
              role="button"
              onPress={() => demotedNotice.set(false)}
              style={{ padding: 2, cursor: "pointer" }}
            >
              <SolarIcon name="close" size={12} color={props.palette().amberText} />
            </View>
          </View>
        </If>

        {/* Inline Create Panel (LazyCollapsible) */}
        <LazyCollapsible
          open={createOpen}
          reveal={() => !isAppMotionReduced()}
          content={() => (
            <MemoryV2NodeEditorForm
              mode="create"
              formTestID="memory-v2-create-form"
              saveTestID="memory-v2-create-save"
              cancelTestID="memory-v2-create-cancel"
              titleInputTestID="memory-v2-create-title"
              contentInputTestID="memory-v2-create-content"
              tagsInputTestID="memory-v2-create-tags"
              layerPrefixTestID="memory-v2-create-layer"
              domainPrefixTestID="memory-v2-create-domain"
              projectPrefixTestID="memory-v2-create-project"
              poolPrefixTestID="memory-v2-create-pool"
              categoryPrefixTestID="memory-v2-create-cat"
              initial={{
                layer: layerFilter() === "all" ? "l1" : (layerFilter() as MemoryLayer),
                domain: domainFilter() === "all" ? "coding" : (domainFilter() as MemoryDomain),
                projectId:
                  projectFilter() === "all"
                    ? (store.activeProjects()[0]?.id ?? null)
                    : projectFilter(),
                poolKind: poolKindFilter() === "bookmarks" ? "bookmarks" : "learnings",
                category: "fact",
                title: "",
                content: "",
                tags: [],
              }}
              l0Count={() => tree().l0Count}
              store={store}
              palette={props.palette}
              themeMode={props.themeMode}
              onCancel={() => createOpen.set(false)}
              onSubmit={async (values) => {
                const res = await store.storeMemoryV2Node({
                  layer: values.layer,
                  domain: values.domain,
                  projectId: values.projectId,
                  poolKind: values.poolKind,
                  category: values.category,
                  title: values.title,
                  content: values.content,
                  tags: values.tags,
                });
                createOpen.set(false);
                if (res) {
                  handleNodeMutationNotice(res.demotedFromL0);
                }
              }}
            />
          )}
        />

        {/* 0-LLM Consolidate Preview & Result Panel */}
        <If when={consolidateResult() !== null}>
          {() => {
            const res = () => consolidateResult()!;
            const totalActions = () => res().actions.length;
            const isPreview = () => res().dryRun;
            return (
              <View
                testID="memory-v2-consolidate-panel"
                style={{
                  ...cardStyle(),
                  borderColor: isPreview()
                    ? props.palette().lineStrong
                    : props.palette().greenText,
                  backgroundColor: isPreview() ? chrome().cardBg : props.palette().bgResolved,
                  gap: 8,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1 }}>
                    <SolarIcon
                      name={isPreview() ? "tuning" : "check-circle"}
                      size={14}
                      color={
                        isPreview() ? props.palette().accentText : props.palette().greenText
                      }
                    />
                    <Text
                      testID={isPreview() ? "memory-v2-consolidate-preview-title" : "memory-v2-consolidate-done"}
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(12.5),
                        fontWeight: "700",
                        color: props.palette().textPrimary,
                      }}
                    >
                      {t(
                        store.locale(),
                        isPreview()
                          ? "memory.v2ConsolidatePreviewTitle"
                          : "memory.v2ConsolidateDoneTitle",
                      )}
                    </Text>
                  </View>
                  <View
                    role="button"
                    testID="memory-v2-consolidate-close"
                    onPress={() => consolidateResult.set(null)}
                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                    style={{
                      width: 22,
                      height: 22,
                      alignItems: "center",
                      justifyContent: "center",
                      borderRadius: props.palette().radius.sm,
                      cursor: "pointer",
                    }}
                  >
                    <SolarIcon name="close" size={12} color={props.palette().textMuted} />
                  </View>
                </View>

                {/* 4-Metric Summary Strip */}
                <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                  <StatusBadge
                    palette={props.palette}
                    label={() =>
                      t(store.locale(), "memory.v2ConsolidateMetricExpired", {
                        count: res().expiredCount,
                      })
                    }
                    tone={res().expiredCount > 0 ? "warn" : "neutral"}
                  />
                  <StatusBadge
                    palette={props.palette}
                    label={() =>
                      t(store.locale(), "memory.v2ConsolidateMetricDeduped", {
                        count: res().dedupedCount,
                      })
                    }
                    tone={res().dedupedCount > 0 ? "accent" : "neutral"}
                  />
                  <StatusBadge
                    palette={props.palette}
                    label={() =>
                      t(store.locale(), "memory.v2ConsolidateMetricSuperseded", {
                        count: res().supersededCount,
                      })
                    }
                    tone="neutral"
                  />
                  <StatusBadge
                    palette={props.palette}
                    label={() =>
                      t(store.locale(), "memory.v2ConsolidateMetricDemoted", {
                        count: res().l0DemotedCount,
                      })
                    }
                    tone={res().l0DemotedCount > 0 ? "danger" : "neutral"}
                  />
                </View>

                <If
                  when={totalActions() > 0}
                  else={
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(12),
                        color: props.palette().textSecondary,
                      }}
                    >
                      {t(store.locale(), "memory.v2ConsolidateClean", {
                        ms: res().durationMs,
                      })}
                    </Text>
                  }
                >
                  <View style={{ gap: 5 }}>
                    <Each of={res().actions.slice(0, 12)} key={(a) => `${a.kind}-${a.nodeId}`}>
                      {(actAcc) => {
                        const meta = () => consolidateActionMeta(store.locale(), actAcc().kind);
                        return (
                          <View
                            testID={`memory-v2-consolidate-action-${actAcc().nodeId}`}
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 6,
                              paddingHorizontal: 8,
                              paddingVertical: 5,
                              borderRadius: props.palette().radius.sm,
                              backgroundColor: chrome().surfaceBg,
                              borderWidth: 1,
                              borderColor: props.palette().lineSubtle,
                            }}
                          >
                            <StatusBadge
                              palette={props.palette}
                              label={() => meta().label}
                              tone={() => meta().tone}
                              compact
                            />
                            <Text
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(11),
                                color: props.palette().textPrimary,
                                numberOfLines: 1,
                              }}
                            >
                              {actAcc().uri}
                            </Text>
                            <Text
                              style={{
                                flex: 1,
                                minWidth: 0,
                                fontFamily: FONT_SANS,
                                fontSize: fs(11),
                                color: props.palette().textMuted,
                                numberOfLines: 1,
                              }}
                            >
                              {actAcc().reason}
                            </Text>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                </If>

                <If when={isPreview() && totalActions() > 0}>
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 6 }}>
                    <View
                      role="button"
                      testID="memory-v2-consolidate-cancel"
                      onPress={() => consolidateResult.set(null)}
                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 5,
                        borderRadius: props.palette().radius.sm,
                        borderWidth: 1,
                        borderColor: props.palette().lineSubtle,
                        backgroundColor: chrome().chipBg,
                        cursor: "pointer",
                      }}
                    >
                      <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textSecondary }}>
                        {t(store.locale(), "memory.v2CancelBtn")}
                      </Text>
                    </View>
                    <View
                      role="button"
                      testID="memory-v2-consolidate-confirm"
                      onPress={() => void handleApplyConsolidate()}
                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 5,
                        paddingHorizontal: 11,
                        paddingVertical: 5,
                        borderRadius: props.palette().radius.sm,
                        borderWidth: 1,
                        borderColor: props.palette().lineStrong,
                        backgroundColor: props.palette().bgActive,
                        cursor: "pointer",
                      }}
                    >
                      <SolarIcon name="check" size={12} color={props.palette().accentText} />
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(12),
                          fontWeight: "600",
                          color: props.palette().textPrimary,
                        }}
                      >
                        {t(store.locale(), "memory.v2ConsolidateConfirm")}
                      </Text>
                    </View>
                  </View>
                </If>

                <If when={!isPreview() && totalActions() > 0}>
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(12),
                      color: props.palette().greenText,
                    }}
                  >
                    {t(store.locale(), "memory.v2ConsolidateDoneMsg", {
                      total: totalActions(),
                      ms: res().durationMs,
                    })}
                  </Text>
                </If>
              </View>
            );
          }}
        </If>

        {/* Search & Layer Filter Toolbar */}
        <View
          testID="memory-v2-toolbar"
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 6,
          }}
        >
          {/* Search Input */}
          <View
            style={{
              flex: 1,
              minWidth: 200,
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              backgroundColor: props.palette().bgInput,
              borderWidth: 1,
              borderColor: props.palette().lineSubtle,
              borderRadius: props.palette().radius.sm,
              paddingHorizontal: 9,
              paddingVertical: 4,
            }}
          >
            <Input
              testID="memory-v2-search-input"
              value={searchQuery()}
              placeholder={t(store.locale(), "memory.v2SearchPlaceholder")}
              onChange={(e) => searchQuery.set(e.value)}
              style={{
                flex: 1,
                fontFamily: FONT_SANS,
                fontSize: fs(12),
                color: props.palette().textPrimary,
                placeholderColor: props.palette().textFaint,
                caretColor: props.palette().accentBar,
                minHeight: 18,
                borderWidth: 0,
              }}
            />
            <If when={searchQuery().trim().length > 0}>
              <View
                role="button"
                testID="memory-v2-search-clear"
                onPress={() => searchQuery.set("")}
                style={{ cursor: "pointer", padding: 2 }}
              >
                <SolarIcon name="close" size={11} color={props.palette().textMuted} />
              </View>
            </If>
          </View>

          {/* Layer Quick Filter Pills */}
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
            <View
              role="button"
              testID="memory-v2-filter-all"
              onPress={() => layerFilter.set("all")}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={filterChipStyle(layerFilter() === "all")}
            >
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11.5),
                  fontWeight: layerFilter() === "all" ? "700" : "500",
                  color:
                    layerFilter() === "all"
                      ? props.palette().textPrimary
                      : props.palette().textSecondary,
                }}
              >
                {t(store.locale(), "memory.v2FilterAll")}
              </Text>
            </View>
            {LAYERS.map((lv) => (
              <View
                role="button"
                testID={`memory-v2-filter-${lv}`}
                onPress={() => layerFilter.set(lv)}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={filterChipStyle(layerFilter() === lv)}
              >
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11.5),
                    fontWeight: layerFilter() === lv ? "700" : "500",
                    color:
                      layerFilter() === lv
                        ? props.palette().textPrimary
                        : props.palette().textSecondary,
                  }}
                >
                  {formatLayerShortLabel(store.locale(), lv)}
                </Text>
              </View>
            ))}

            <View
              role="button"
              testID="memory-v2-fold-all"
              accessibilityLabel={t(store.locale(), "memory.v2FoldAll")}
              onPress={foldAllLayers}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                width: 26,
                height: 26,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: props.palette().radius.sm,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
                backgroundColor: chrome().chipBg,
                cursor: "pointer",
              }}
            >
              <SolarIcon name="fold-all" size={12} color={props.palette().textSecondary} />
            </View>
            <View
              role="button"
              testID="memory-v2-unfold-all"
              accessibilityLabel={t(store.locale(), "memory.v2UnfoldAll")}
              onPress={unfoldAllLayers}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                width: 26,
                height: 26,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: props.palette().radius.sm,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
                backgroundColor: chrome().chipBg,
                cursor: "pointer",
              }}
            >
              <SolarIcon name="unfold-all" size={12} color={props.palette().textSecondary} />
            </View>
          </View>
        </View>

        {/* L0: Constitution Kernel (Pinned at Top, X / 8 Hard Capacity Meter) */}
        <If when={showLayer("l0")}>
          <View testID="memory-v2-layer-l0" style={cardStyle()}>
            {renderLayerHeader({
              layer: "l0",
              icon: "shield-check",
              title: t(store.locale(), "memory.v2LayerL0"),
              desc: t(store.locale(), "memory.v2LayerL0Desc", { max: tree().l0Max }),
              right: () => (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0 }}>
                  {/* 8-slot segmented capacity indicator (zero overflow:hidden, zero PushLayer) */}
                  <View
                    testID="memory-v2-l0-slots"
                    style={{ flexDirection: "row", alignItems: "center", gap: 2 }}
                  >
                    {Array.from({ length: MEMORY_L0_MAX_ITEMS }, (_, idx) => (
                      <View
                        style={{
                          width: 7,
                          height: 6,
                          borderRadius: 2,
                          backgroundColor:
                            idx < tree().l0Count
                              ? tree().l0Count >= tree().l0Max
                                ? props.palette().red
                                : props.palette().accentBar
                              : props.palette().lineSubtle,
                        }}
                      />
                    ))}
                  </View>
                  <StatusBadge
                    testID="memory-v2-l0-capacity"
                    palette={props.palette}
                    label={() =>
                      t(store.locale(), "memory.v2CapacityLabel", {
                        count: tree().l0Count,
                        max: tree().l0Max,
                      })
                    }
                    tone={l0CapacityTone}
                    mono
                  />
                </View>
              ),
            })}

            <LazyCollapsible
              open={() => layerOpen().l0}
              reveal={() => !isAppMotionReduced()}
              content={() => (
                <View testID="memory-v2-layer-body-l0" style={{ gap: 6 }}>
                  <If
                    when={tree().l0Nodes.length > 0}
                    else={
                      <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textMuted }}>
                        {t(
                          store.locale(),
                          searchQuery().trim() ? "memory.v2EmptySearch" : "memory.v2EmptyLayer",
                        )}
                      </Text>
                    }
                  >
                    <Each of={tree().l0Nodes} key={(n) => n.id}>
                      {(nodeAcc) => (
                        <MemoryV2NodeRow
                          node={nodeAcc}
                          l0Count={() => tree().l0Count}
                          store={store}
                          palette={props.palette}
                          themeMode={props.themeMode}
                          onUpdated={handleNodeMutationNotice}
                          onDelete={(id) => void store.forgetMemoryV2Node(id)}
                        />
                      )}
                    </Each>
                  </If>
                </View>
              )}
            />
          </View>
        </If>

        {/* L1: Domain Packs (Filterable + Collapsible per Domain) */}
        <If when={showLayer("l1")}>
          <View testID="memory-v2-layer-l1" style={cardStyle()}>
            {renderLayerHeader({
              layer: "l1",
              icon: "skills",
              title: t(store.locale(), "memory.v2LayerL1"),
              desc: t(store.locale(), "memory.v2LayerL1Desc"),
              right: () => (
                <StatusBadge
                  palette={props.palette}
                  label={() => String(tree().l1Count)}
                  tone="neutral"
                  mono
                />
              ),
            })}

            <LazyCollapsible
              open={() => layerOpen().l1}
              reveal={() => !isAppMotionReduced()}
              content={() => (
                <View testID="memory-v2-layer-body-l1" style={{ gap: 8 }}>
                  {/* Domain Filter Chips */}
                  <View
                    testID="memory-v2-domain-filters"
                    style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}
                  >
                    <View
                      role="button"
                      testID="memory-v2-domain-filter-all"
                      onPress={() => domainFilter.set("all")}
                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                      style={filterChipStyle(domainFilter() === "all")}
                    >
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(11),
                          fontWeight: domainFilter() === "all" ? "700" : "500",
                          color:
                            domainFilter() === "all"
                              ? props.palette().textPrimary
                              : props.palette().textSecondary,
                        }}
                      >
                        {t(store.locale(), "memory.v2DomainAll")}
                      </Text>
                    </View>
                    {MEMORY_DOMAINS.map((dom) => {
                      const cnt = () => tree().l1DomainCounts[dom] ?? 0;
                      return (
                        <If when={cnt() > 0 || domainFilter() === dom}>
                          <View
                            role="button"
                            testID={`memory-v2-domain-filter-${dom}`}
                            onPress={() => domainFilter.set(dom)}
                            hoverStyle={{ backgroundColor: props.palette().bgHover }}
                            style={filterChipStyle(domainFilter() === dom)}
                          >
                            <Text
                              style={{
                                fontFamily: FONT_SANS,
                                fontSize: fs(11),
                                fontWeight: domainFilter() === dom ? "700" : "500",
                                color:
                                  domainFilter() === dom
                                    ? props.palette().textPrimary
                                    : props.palette().textSecondary,
                              }}
                            >
                              {formatMemoryDomainLabel(store.locale(), dom)}
                            </Text>
                            <Text
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(10.5),
                                color: props.palette().textMuted,
                              }}
                            >
                              {cnt()}
                            </Text>
                          </View>
                        </If>
                      );
                    })}
                  </View>

                  {/* Grouped Domain Sub-Trees */}
                  <If
                    when={tree().l1Groups.length > 0}
                    else={
                      <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textMuted }}>
                        {t(
                          store.locale(),
                          searchQuery().trim() ? "memory.v2EmptySearch" : "memory.v2EmptyLayer",
                        )}
                      </Text>
                    }
                  >
                    <View style={{ gap: 8 }}>
                      <Each of={tree().l1Groups} key={(g: MemoryV2DomainGroup) => g.domain}>
                        {(grpAcc) => {
                          const subKey = () => `l1:${grpAcc().domain}`;
                          const open = () => isSubgroupOpen(subKey());
                          return (
                            <View
                              testID={`memory-v2-domain-group-${grpAcc().domain}`}
                              style={{
                                paddingLeft: 10,
                                borderLeftWidth: 2,
                                borderLeftColor: props.palette().lineDefault,
                                gap: 6,
                              }}
                            >
                              <View
                                role="button"
                                testID={`memory-v2-domain-toggle-${grpAcc().domain}`}
                                accessibilityState={{ expanded: open() }}
                                onPress={() => toggleSubgroup(subKey())}
                                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: 6,
                                  paddingVertical: 3,
                                  paddingHorizontal: 4,
                                  borderRadius: props.palette().radius.sm,
                                  cursor: "pointer",
                                }}
                              >
                                <SolarIcon
                                  name={open() ? "chevron-down" : "chevron-right"}
                                  size={11}
                                  color={props.palette().textMuted}
                                />
                                <Text
                                  style={{
                                    fontFamily: FONT_SANS,
                                    fontSize: fs(12),
                                    fontWeight: "700",
                                    color: props.palette().textPrimary,
                                  }}
                                >
                                  {formatMemoryDomainLabel(store.locale(), grpAcc().domain)}
                                </Text>
                                <Text
                                  style={{
                                    fontFamily: FONT_MONO,
                                    fontSize: fs(10.5),
                                    color: props.palette().textMuted,
                                  }}
                                >
                                  {`brain://domain/${grpAcc().domain}/*`}
                                </Text>
                                <StatusBadge
                                  palette={props.palette}
                                  label={() => String(grpAcc().nodes.length)}
                                  tone="neutral"
                                  mono
                                  compact
                                />
                              </View>
                              <LazyCollapsible
                                open={open}
                                reveal={() => !isAppMotionReduced()}
                                content={() => (
                                  <View style={{ gap: 6 }}>
                                    <Each of={grpAcc().nodes} key={(n) => n.id}>
                                      {(nodeAcc) => (
                                        <MemoryV2NodeRow
                                          node={nodeAcc}
                                          l0Count={() => tree().l0Count}
                                          store={store}
                                          palette={props.palette}
                                          themeMode={props.themeMode}
                                          onUpdated={handleNodeMutationNotice}
                                          onDelete={(id) => void store.forgetMemoryV2Node(id)}
                                        />
                                      )}
                                    </Each>
                                  </View>
                                )}
                              />
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  </If>
                </View>
              )}
            />
          </View>
        </If>

        {/* L2: Project Brains (Filterable + Grouped per Project) */}
        <If when={showLayer("l2")}>
          <View testID="memory-v2-layer-l2" style={cardStyle()}>
            {renderLayerHeader({
              layer: "l2",
              icon: "folder-tree",
              title: t(store.locale(), "memory.v2LayerL2"),
              desc: t(store.locale(), "memory.v2LayerL2Desc"),
              right: () => (
                <StatusBadge
                  palette={props.palette}
                  label={() => String(tree().l2Count)}
                  tone="neutral"
                  mono
                />
              ),
            })}

            <LazyCollapsible
              open={() => layerOpen().l2}
              reveal={() => !isAppMotionReduced()}
              content={() => (
                <View testID="memory-v2-layer-body-l2" style={{ gap: 8 }}>
                  {/* Project Filter Chips */}
                  <View
                    testID="memory-v2-project-filters"
                    style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}
                  >
                    <View
                      role="button"
                      testID="memory-v2-project-filter-all"
                      onPress={() => projectFilter.set("all")}
                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                      style={filterChipStyle(projectFilter() === "all")}
                    >
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(11),
                          fontWeight: projectFilter() === "all" ? "700" : "500",
                          color:
                            projectFilter() === "all"
                              ? props.palette().textPrimary
                              : props.palette().textSecondary,
                        }}
                      >
                        {t(store.locale(), "memory.v2ProjectAll")}
                      </Text>
                    </View>
                    <Each of={store.activeProjects()} key={(p) => p.id}>
                      {(pAcc) => {
                        const p = () => pAcc();
                        const selected = () => projectFilter() === p().id;
                        const cnt = () => tree().l2ProjectCounts[p().id] ?? 0;
                        const dot = () => resolveProjectAccent(p().accentIndex, props.themeMode()).color;
                        return (
                          <View
                            role="button"
                            testID={`memory-v2-project-filter-${p().id}`}
                            onPress={() => projectFilter.set(p().id)}
                            hoverStyle={{ backgroundColor: props.palette().bgHover }}
                            style={filterChipStyle(selected())}
                          >
                            <View
                              style={{
                                width: 6,
                                height: 6,
                                borderRadius: props.palette().radius.pill,
                                backgroundColor: dot(),
                              }}
                            />
                            <Text
                              style={{
                                fontFamily: FONT_SANS,
                                fontSize: fs(11),
                                fontWeight: selected() ? "700" : "500",
                                color: selected()
                                  ? props.palette().textPrimary
                                  : props.palette().textSecondary,
                              }}
                            >
                              {p().name}
                            </Text>
                            <If when={cnt() > 0}>
                              <Text
                                style={{
                                  fontFamily: FONT_MONO,
                                  fontSize: fs(10.5),
                                  color: props.palette().textMuted,
                                }}
                              >
                                {cnt()}
                              </Text>
                            </If>
                          </View>
                        );
                      }}
                    </Each>
                  </View>

                  <If
                    when={tree().l2Groups.length > 0}
                    else={
                      <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textMuted }}>
                        {t(
                          store.locale(),
                          searchQuery().trim() ? "memory.v2EmptySearch" : "memory.v2EmptyLayer",
                        )}
                      </Text>
                    }
                  >
                    <View style={{ gap: 8 }}>
                      <Each of={tree().l2Groups} key={(g: MemoryV2ProjectGroup) => g.key}>
                        {(grpAcc) => {
                          const subKey = () => `l2:${grpAcc().key}`;
                          const open = () => isSubgroupOpen(subKey());
                          const matchedProj = () =>
                            store.activeProjects().find((p) => p.id === grpAcc().projectId);
                          const accent = () =>
                            matchedProj()
                              ? resolveProjectAccent(matchedProj()!.accentIndex, props.themeMode()).color
                              : props.palette().accentBar;
                          return (
                            <View
                              testID={`memory-v2-project-group-${grpAcc().key}`}
                              style={{
                                paddingLeft: 10,
                                borderLeftWidth: 2,
                                borderLeftColor: accent(),
                                gap: 6,
                              }}
                            >
                              <View
                                role="button"
                                testID={`memory-v2-project-toggle-${grpAcc().key}`}
                                accessibilityState={{ expanded: open() }}
                                onPress={() => toggleSubgroup(subKey())}
                                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: 6,
                                  paddingVertical: 3,
                                  paddingHorizontal: 4,
                                  borderRadius: props.palette().radius.sm,
                                  cursor: "pointer",
                                }}
                              >
                                <SolarIcon
                                  name={open() ? "chevron-down" : "chevron-right"}
                                  size={11}
                                  color={props.palette().textMuted}
                                />
                                <View
                                  style={{
                                    width: 7,
                                    height: 7,
                                    borderRadius: props.palette().radius.pill,
                                    backgroundColor: accent(),
                                  }}
                                />
                                <Text
                                  style={{
                                    fontFamily: FONT_SANS,
                                    fontSize: fs(12),
                                    fontWeight: "700",
                                    color: props.palette().textPrimary,
                                  }}
                                >
                                  {grpAcc().projectName}
                                </Text>
                                <Text
                                  style={{
                                    fontFamily: FONT_MONO,
                                    fontSize: fs(10.5),
                                    color: props.palette().textMuted,
                                  }}
                                >
                                  {`brain://project/${grpAcc().projectSlug}/*`}
                                </Text>
                                <StatusBadge
                                  palette={props.palette}
                                  label={() => String(grpAcc().nodes.length)}
                                  tone="neutral"
                                  mono
                                  compact
                                />
                              </View>
                              <LazyCollapsible
                                open={open}
                                reveal={() => !isAppMotionReduced()}
                                content={() => (
                                  <View style={{ gap: 6 }}>
                                    <Each of={grpAcc().nodes} key={(n) => n.id}>
                                      {(nodeAcc) => (
                                        <MemoryV2NodeRow
                                          node={nodeAcc}
                                          l0Count={() => tree().l0Count}
                                          store={store}
                                          palette={props.palette}
                                          themeMode={props.themeMode}
                                          onUpdated={handleNodeMutationNotice}
                                          onDelete={(id) => void store.forgetMemoryV2Node(id)}
                                        />
                                      )}
                                    </Each>
                                  </View>
                                )}
                              />
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  </If>
                </View>
              )}
            />
          </View>
        </If>

        {/* L3: Universal Knowledge & Experience Pool (Learnings vs Bookmarks) */}
        <If when={showLayer("l3")}>
          <View testID="memory-v2-layer-l3" style={cardStyle()}>
            {renderLayerHeader({
              layer: "l3",
              icon: "box",
              title: t(store.locale(), "memory.v2LayerL3"),
              desc: t(store.locale(), "memory.v2LayerL3Desc"),
              right: () => (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
                  <StatusBadge
                    palette={props.palette}
                    label={() => `${t(store.locale(), "memory.v2PoolLearnings")} ${tree().l3LearningsCount}`}
                    tone="success"
                    compact
                  />
                  <StatusBadge
                    palette={props.palette}
                    label={() => `${t(store.locale(), "memory.v2PoolBookmarks")} ${tree().l3BookmarksCount}`}
                    tone="warn"
                    compact
                  />
                </View>
              ),
            })}

            <LazyCollapsible
              open={() => layerOpen().l3}
              reveal={() => !isAppMotionReduced()}
              content={() => (
                <View testID="memory-v2-layer-body-l3" style={{ gap: 8 }}>
                  {/* Pool Sub-Filter Chips */}
                  <View
                    testID="memory-v2-pool-filters"
                    style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}
                  >
                    {(
                      [
                        { id: "all", labelKey: "memory.v2PoolAll", count: () => tree().l3Count },
                        {
                          id: "learnings",
                          labelKey: "memory.v2PoolLearnings",
                          count: () => tree().l3LearningsCount,
                        },
                        {
                          id: "bookmarks",
                          labelKey: "memory.v2PoolBookmarks",
                          count: () => tree().l3BookmarksCount,
                        },
                        ...(tree().l3PluginsCount > 0
                          ? [
                              {
                                id: "plugins" as const,
                                labelKey: "memory.v2PoolPlugins" as const,
                                count: () => tree().l3PluginsCount,
                              },
                            ]
                          : []),
                      ] as const
                    ).map((item) => (
                      <View
                        role="button"
                        testID={`memory-v2-pool-filter-${item.id}`}
                        onPress={() => poolKindFilter.set(item.id)}
                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                        style={filterChipStyle(poolKindFilter() === item.id)}
                      >
                        <Text
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(11),
                            fontWeight: poolKindFilter() === item.id ? "700" : "500",
                            color:
                              poolKindFilter() === item.id
                                ? props.palette().textPrimary
                                : props.palette().textSecondary,
                          }}
                        >
                          {t(store.locale(), item.labelKey)}
                        </Text>
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(10.5),
                            color: props.palette().textMuted,
                          }}
                        >
                          {item.count()}
                        </Text>
                      </View>
                    ))}
                  </View>

                  <If
                    when={tree().l3Nodes.length > 0}
                    else={
                      <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textMuted }}>
                        {t(
                          store.locale(),
                          searchQuery().trim() ? "memory.v2EmptySearch" : "memory.v2EmptyLayer",
                        )}
                      </Text>
                    }
                  >
                    <View style={{ gap: 6 }}>
                      <Each of={tree().l3Nodes} key={(n) => n.id}>
                        {(nodeAcc) => (
                          <MemoryV2NodeRow
                            node={nodeAcc}
                            l0Count={() => tree().l0Count}
                            store={store}
                            palette={props.palette}
                            themeMode={props.themeMode}
                            onUpdated={handleNodeMutationNotice}
                            onDelete={(id) => void store.forgetMemoryV2Node(id)}
                          />
                        )}
                      </Each>
                    </View>
                  </If>
                </View>
              )}
            />
          </View>
        </If>
      </View>
    </Scroll>
  );
}
