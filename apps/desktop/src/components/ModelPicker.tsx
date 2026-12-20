import { computed, Overlay, Scroll, signal, Text, View } from "nsh";
import type { ViewRef } from "nsh";
import type { AnnaStore } from "../client/annaClient";
import { CLI_DISPLAY_NAME } from "../client/defaults";
import type {
  CliDriverId,
  ContextWindow,
  ModelSelection,
  ModelSpec,
  ThinkingLevel,
} from "../client/types";
import { formatModelSelectionSummary } from "../../../../packages/shared/src/model-display";
import { t } from "../i18n";
import { HOVER_TRANSITION } from "../theme/motion";
import { FONT_MONO, FONT_SANS, floatingSurfaceStyle, type NordPalette, fs, lh } from "../theme/nord";
import { ProviderLogo, SolarIcon } from "./Icons";
import { glideScroll } from "../theme/glideScroll";

const THINKING_OPTIONS: readonly { id: ThinkingLevel; label: string }[] = [
  { id: "off", label: "Off" },
  { id: "low", label: "Low" },
  { id: "medium", label: "Med" },
  { id: "high", label: "High" },
  { id: "extra", label: "Extra" },
];

const CONTEXT_OPTIONS: readonly { id: ContextWindow; label: string }[] = [
  { id: "200k", label: "200K" },
  { id: "1m", label: "1M" },
];

/**
 * Resolves the selectable Context Window tiers for a given model specification.
 * - Uses `model.contextWindows` when reported by the CLI catalog.
 * - Falls back to `["200k", "1m"]` when `supports1M !== false`, or `["200k"]` when `supports1M === false`.
 * - Single-tier models hide the CONTEXT selector row in the picker.
 */
export function resolveModelContextOptions(
  model: ModelSpec | undefined,
): readonly { id: ContextWindow; label: string }[] {
  if (Array.isArray(model?.contextWindows) && model.contextWindows.length > 0) {
    const allowed = new Set(model.contextWindows);
    const matched = CONTEXT_OPTIONS.filter((opt) => allowed.has(opt.id));
    if (matched.length > 0) return matched;
  }
  if (model?.supports1M === false) {
    return [CONTEXT_OPTIONS[0]!];
  }
  return CONTEXT_OPTIONS;
}

export interface ModelPickerProps {
  store: AnnaStore;
  palette: () => NordPalette;
  selection: () => ModelSelection;
  onSelect: (next: ModelSelection) => void;
  onClose?: () => void;
  embedded?: boolean;
  idPrefix?: string;
  /** Hide Context Window row explicitly (default `false`: auto-shown whenever the active model supports >1 context tier). */
  hideContext?: boolean;
  /** Hide Fast Mode toggle explicitly (defaults to `Boolean(hideContextAndFast)`). */
  hideFast?: boolean;
  /** Legacy alias: hides Fast Mode toggle while keeping Context Window selectable when the model supports multiple tiers. */
  hideContextAndFast?: boolean;
  /** Automatically close the popover right after selecting a model row. */
  closeOnModelSelect?: boolean;
  disabled?: () => boolean;
  disabledReason?: () => string;
}

interface FavoriteModelEntry {
  key: string;
  cli: CliDriverId;
  model: ModelSpec;
}

/**
 * Compact Paseo-inspired Dual-Column Model Picker (396px compact width, left-aligned):
 * - Narrow 44px pure-logo left rail: ★ Favorites on top + original-color Provider SVG icons (zero text clutter)
 * - Right pane: Favorites or Provider's visible models (with ★ star toggle on every row)
 *   + compact Thinking (Off/Low/Med/High/Extra), Context (200K/1M), and Fast footer.
 */
export function ModelPicker(props: ModelPickerProps) {
  const { store } = props;
  const activeRail = signal<"favorites" | CliDriverId>(props.selection().cli);

  // Provider rail switches are instant (no replayed opacity fade on the model list).

  const cur = () => props.selection();
  const prefix = () => props.idPrefix ?? "picker";

  const enabledProviders = () => store.enabledProviders();

  const activeProvider = computed(() => {
    const rail = activeRail();
    const enabled = enabledProviders();
    if (rail === "favorites") {
      return (
        enabled.find((p) => p.id === cur().cli) ??
        enabled[0] ??
        store.providerById(cur().cli)
      );
    }
    const exact = store.providerById(rail);
    if (exact && exact.enabled && exact.healthy) return exact;
    return enabled[0] ?? exact;
  });

  const visibleProviderModels = computed<ModelSpec[]>(() =>
    activeProvider().models.filter((m) => m.visibleInPicker !== false),
  );

  const starredSet = computed<Set<string>>(
    () => new Set(store.settings().favoriteModels),
  );

  const favoriteEntries = computed<FavoriteModelEntry[]>(() => {
    const favKeys = store.settings().favoriteModels;
    const out: FavoriteModelEntry[] = [];
    for (const key of favKeys) {
      const idx = key.indexOf(":");
      if (idx <= 0) continue;
      const cli = key.slice(0, idx) as CliDriverId;
      const modelId = key.slice(idx + 1);
      const prov = store.providerById(cli);
      if (!prov || !prov.enabled) continue;
      const model = prov.models.find((m) => m.id === modelId && m.visibleInPicker !== false);
      if (model) {
        out.push({ key, cli, model });
      }
    }
    return out;
  });

  const isStarred = (cli: CliDriverId, modelId: string) =>
    starredSet().has(`${cli}:${modelId}`);

  const isDisabled = () => Boolean(props.disabled?.());

  const selectedModelSpec = computed<ModelSpec | undefined>(() => {
    const s = cur();
    return store.providerById(s.cli)?.models.find((m) => m.id === s.modelId);
  });

  const availableContextOptions = computed(() =>
    resolveModelContextOptions(selectedModelSpec()),
  );

  const showContextSelector = () =>
    !props.hideContext && availableContextOptions().length > 1;

  const showFastToggle = () =>
    !(props.hideFast ?? Boolean(props.hideContextAndFast));

  const pickModel = (cli: CliDriverId, modelId: string) => {
    if (isDisabled()) return;
    const prov = store.providerById(cli);
    const sameCli = cur().cli === cli;
    const targetModel = prov.models.find((m) => m.id === modelId);
    const ctxOpts = resolveModelContextOptions(targetModel);
    const rawContext = sameCli ? cur().context : prov.defaultContext;
    const resolvedContext: ContextWindow = ctxOpts.some((opt) => opt.id === rawContext)
      ? rawContext
      : (ctxOpts[0]?.id ?? "200k");
    props.onSelect({
      cli,
      modelId,
      thinking: sameCli ? cur().thinking : prov.defaultThinking,
      context: resolvedContext,
      fast: sameCli ? cur().fast : prov.defaultFast,
    });
    if (props.closeOnModelSelect) {
      props.onClose?.();
    }
  };

  return (
    <View
      testID={props.idPrefix ? `${props.idPrefix}-model-picker` : "paseo-model-picker"}
      style={{
        width: props.embedded ? "100%" : 396,
        maxWidth: props.embedded ? 440 : 410,
        alignSelf: "flex-start",
        marginLeft: 0,
        ...floatingSurfaceStyle(props.palette()),
        // Embedded inside a modal card it is an inline panel, not a floating layer.
        ...(props.embedded ? { boxShadow: "none", borderColor: props.palette().lineDefault } : null),
        borderRadius: props.palette().radius.md,
        overflow: "hidden",
        flexDirection: "column",
      }}
    >
      {/* Optional running lock notice */}
      <If when={isDisabled() && Boolean(props.disabledReason?.())}>
        <View
          testID={`${prefix()}-disabled-banner`}
          style={{
            paddingHorizontal: 12,
            paddingVertical: 6,
            backgroundColor: props.palette().amberTint,
            borderBottomWidth: 1,
            borderBottomColor: props.palette().lineSubtle,
          }}
        >
          <Text
            style={{
              fontFamily: FONT_MONO,
              fontSize: fs(11),
              color: props.palette().amberText,
            }}
          >
            {props.disabledReason?.() ?? ""}
          </Text>
        </View>
      </If>

      {/* Two-Column Body: 44px Pure-Logo Left Rail + Models Right Pane (headerless unified clean surface) */}
      <View style={{ flexDirection: "row", minHeight: 200 }}>
        {/* Left Column: 44px Narrow Pure-Logo Rail (★ Favorites + Provider Logos, single lineSubtle vertical divider) */}
        <View
          testID={`${prefix()}-logo-rail`}
          style={{
            width: 44,
            flexShrink: 0,
            backgroundColor: "transparent",
            borderRightWidth: 1,
            borderRightColor: props.palette().lineSubtle,
            paddingVertical: 4,
            alignItems: "center",
            gap: 2,
          }}
        >
          {/* Top ★ Favorites Icon */}
          <View
            role="button"
            testID={`${prefix()}-provider-favorites`}
            accessibilityLabel={t(store.locale(), "modelPicker.favoritesTitle")}
            onPress={() => activeRail.set("favorites")}
            hoverStyle={{ backgroundColor: props.palette().bgHover }}
            style={{
              width: 36,
              height: 34,
              borderRadius: props.palette().radius.sm,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor:
                activeRail() === "favorites" ? props.palette().bgActive : "transparent",
              cursor: "pointer",
            }}
          >
            <SolarIcon
              name={activeRail() === "favorites" ? "star-filled" : "star"}
              size={16}
              color={
                activeRail() === "favorites"
                  ? props.palette().textPrimary
                  : props.palette().textSecondary
              }
            />
          </View>

          <View
            style={{
              width: 24,
              height: 1,
              backgroundColor: props.palette().lineSubtle,
              marginVertical: 2,
            }}
          />

          {/* Pure Original-Color Provider Logos (NO text labels!) */}
          <Each of={enabledProviders()} key={(p) => p.id}>
            {(provAccessor) => {
              const prov = () => provAccessor();
              const isBrowsing = () => activeRail() === prov().id;
              const isCurrentCli = () => cur().cli === prov().id;
              return (
                <View
                  role="button"
                  testID={`${prefix()}-provider-${prov().id}`}
                  accessibilityLabel={prov().name}
                  accessibilityState={{ selected: isCurrentCli() }}
                  onPress={() => activeRail.set(prov().id)}
                  hoverStyle={{ backgroundColor: props.palette().bgHover }}
                  style={{
                    width: 36,
                    height: 34,
                    borderRadius: props.palette().radius.sm,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: isBrowsing() ? props.palette().bgActive : "transparent",
                    cursor: "pointer",
                  }}
                >
                  <ProviderLogo id={prov().id} size={17} />
                </View>
              );
            }}
          </Each>
        </View>

        {/* Right Column: Models List + Thinking / Context / Fast Footer */}
        <View style={{ flex: 1, minWidth: 0, flexDirection: "column", justifyContent: "space-between" }}>
          <Scroll {...glideScroll()} testID={`${prefix()}-models-scroll`} style={{ maxHeight: 164 }} contentStyle={{ paddingVertical: 0 }}>
            {/* FAVORITES VIEW: Original Provider Logo + Model Label + ★ Unstar */}
            <If when={activeRail() === "favorites"}>
              <If
                when={favoriteEntries().length > 0}
                else={
                  <View style={{ paddingHorizontal: 12, paddingVertical: 14 }}>
                    <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), lineHeight: lh(17), color: props.palette().textMuted }}>
                      {t(store.locale(), "modelPicker.favoritesEmpty")}
                    </Text>
                  </View>
                }
              >
                <Each of={favoriteEntries()} key={(item) => item.key}>
                  {(itemAccessor, idxAccessor) => {
                    const item = () => itemAccessor();
                    const isSelected = () =>
                      cur().cli === item().cli && cur().modelId === item().model.id;
                    const isFirst = () => idxAccessor() === 0;
                    const innerR = () => Math.max(0, props.palette().radius.md - 1);
                    return (
                      <View
                        role="button"
                        testID={`${prefix()}-fav-${item().model.id}`}
                        onPress={() => pickModel(item().cli, item().model.id)}
                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                        style={{
                          ...HOVER_TRANSITION,
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          paddingHorizontal: 12,
                          paddingVertical: 7,
                          borderTopRightRadius: isFirst() ? innerR() : 0,
                          backgroundColor: isSelected() ? props.palette().bgActive : "transparent",
                          cursor: "pointer",
                          gap: 6,
                        }}
                      >
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1, minWidth: 0 }}>
                          <ProviderLogo id={item().cli} size={14} />
                          <Text
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(12),
                              lineHeight: lh(17),
                              fontWeight: isSelected() ? "700" : "400",
                              color: isSelected()
                                ? props.palette().textPrimary
                                : props.palette().textSecondary,
                              numberOfLines: 1,
                              flexShrink: 1,
                            }}
                          >
                            {item().model.label}
                          </Text>
                        </View>

                        <View
                          role="button"
                          testID={`${prefix()}-star-fav-${item().model.id}`}
                          onPress={() => store.toggleFavoriteModel(item().cli, item().model.id)}
                          hoverStyle={{ backgroundColor: props.palette().bgActive }}
                          style={{ padding: 3, cursor: "pointer" }}
                        >
                          <SolarIcon name="star-filled" size={12} color={props.palette().amber} />
                        </View>
                      </View>
                    );
                  }}
                </Each>
              </If>
            </If>

            {/* PROVIDER MODELS VIEW: Visible models only + ★ Star toggle on every row */}
            <If when={activeRail() !== "favorites"}>
              <If
                when={visibleProviderModels().length > 0}
                else={
                  <View style={{ paddingHorizontal: 12, paddingVertical: 14 }}>
                    <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), lineHeight: lh(17), color: props.palette().textMuted }}>
                      {t(store.locale(), "modelPicker.noVisibleModels")}
                    </Text>
                  </View>
                }
              >
                <Each of={visibleProviderModels()} key={(m) => `${activeProvider().id}:${m.id}`}>
                  {(mAccessor, idxAccessor) => {
                    const m = () => mAccessor();
                    const cliId = () => activeProvider().id;
                    const isSelected = () =>
                      cur().cli === cliId() && cur().modelId === m().id;
                    const starred = () => isStarred(cliId(), m().id);
                    const isFirst = () => idxAccessor() === 0;
                    const innerR = () => Math.max(0, props.palette().radius.md - 1);
                    return (
                      <View
                        role="button"
                        testID={`${prefix()}-model-${m().id}`}
                        onPress={() => pickModel(cliId(), m().id)}
                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                        style={{
                          ...HOVER_TRANSITION,
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          paddingHorizontal: 12,
                          paddingVertical: 7,
                          borderTopRightRadius: isFirst() ? innerR() : 0,
                          backgroundColor: isSelected() ? props.palette().bgActive : "transparent",
                          cursor: "pointer",
                          gap: 6,
                        }}
                      >
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1, minWidth: 0 }}>
                          <Text
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(12),
                              lineHeight: lh(17),
                              fontWeight: isSelected() ? "700" : "400",
                              color: isSelected()
                                ? props.palette().textPrimary
                                : props.palette().textSecondary,
                              numberOfLines: 1,
                              flexShrink: 1,
                            }}
                          >
                            {m().label}
                          </Text>
                        </View>

                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                          <If when={m().badge}>
                            {(badge) => (
                              <Text
                                style={{
                                  fontFamily: FONT_MONO,
                                  fontSize: fs(11),
                                  color: props.palette().textFaint,
                                }}
                              >
                                {badge()}
                              </Text>
                            )}
                          </If>
                          <View
                            role="button"
                            testID={`${prefix()}-star-${m().id}`}
                            onPress={() => store.toggleFavoriteModel(cliId(), m().id)}
                            hoverStyle={{ backgroundColor: props.palette().bgActive }}
                            style={{ padding: 3, cursor: "pointer" }}
                          >
                            <SolarIcon
                              name={starred() ? "star-filled" : "star"}
                              size={12}
                              color={
                                starred()
                                  ? props.palette().amber
                                  : props.palette().textSecondary
                              }
                            />
                          </View>
                        </View>
                      </View>
                    );
                  }}
                </Each>
              </If>
            </If>
          </Scroll>

          {/* Compact Parameters Footer: Thinking + Context + Fast (unified clean surface, no horizontal divider) */}
          <View
            testID={`${prefix()}-params-footer`}
            style={{
              backgroundColor: "transparent",
              paddingHorizontal: 12,
              paddingTop: 4,
              paddingBottom: 8,
              gap: 4,
            }}
          >
            {/* Thinking Row */}
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted }}>
                {t(store.locale(), "modelPicker.rowThink")}
              </Text>
              <View style={{ flexDirection: "row", gap: 2 }}>
                <Each of={THINKING_OPTIONS} key={(tOpt) => tOpt.id}>
                  {(tAccessor) => {
                    const tOpt = () => tAccessor();
                    const active = () => cur().thinking === tOpt().id;
                    return (
                      <View
                        role="button"
                        testID={`${prefix()}-think-${tOpt().id}`}
                        onPress={() => {
                          if (!isDisabled()) props.onSelect({ ...cur(), thinking: tOpt().id });
                        }}
                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                        style={{
                          paddingHorizontal: 6,
                          paddingVertical: 2,
                          backgroundColor: active() ? props.palette().bgActive : "transparent",
                          cursor: "pointer",
                        }}
                      >
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(11),
                            fontWeight: active() ? "700" : "400",
                            color: active()
                              ? props.palette().textPrimary
                              : props.palette().textMuted,
                          }}
                        >
                          {tOpt().label}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </View>

            {/* Context Window + Fast Mode Row */}
            <If when={showContextSelector() || showFastToggle()}>
              <View
                testID={`${prefix()}-context-row`}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 6,
                }}
              >
                <If when={showContextSelector()}>
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: showFastToggle() ? "flex-start" : "space-between",
                      flex: showFastToggle() ? undefined : 1,
                      gap: 5,
                    }}
                  >
                    <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted }}>
                      {t(store.locale(), "modelPicker.rowContext")}
                    </Text>
                    <View style={{ flexDirection: "row", gap: 2 }}>
                      <Each of={availableContextOptions()} key={(cOpt) => cOpt.id}>
                        {(cAccessor) => {
                          const cOpt = () => cAccessor();
                          const active = () => cur().context === cOpt().id;
                          return (
                            <View
                              role="button"
                              testID={`${prefix()}-ctx-${cOpt().id}`}
                              onPress={() => {
                                if (!isDisabled()) props.onSelect({ ...cur(), context: cOpt().id });
                              }}
                              hoverStyle={{ backgroundColor: props.palette().bgHover }}
                              style={{
                                paddingHorizontal: 6,
                                paddingVertical: 2,
                                backgroundColor: active() ? props.palette().bgActive : "transparent",
                                cursor: "pointer",
                              }}
                            >
                              <Text
                                style={{
                                  fontFamily: FONT_MONO,
                                  fontSize: fs(11),
                                  fontWeight: active() ? "700" : "400",
                                  color: active()
                                    ? props.palette().textPrimary
                                    : props.palette().textMuted,
                                }}
                              >
                                {cOpt().label}
                              </Text>
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  </View>
                </If>

                <If when={showFastToggle()}>
                  <View
                    role="button"
                    testID={`${prefix()}-fast-toggle`}
                    onPress={() => {
                      if (!isDisabled()) props.onSelect({ ...cur(), fast: !cur().fast });
                    }}
                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                      paddingHorizontal: 6,
                      paddingVertical: 2,
                      marginLeft: showContextSelector() ? undefined : "auto",
                      backgroundColor: cur().fast ? props.palette().bgActive : "transparent",
                      cursor: "pointer",
                    }}
                  >
                    <View
                      style={{
                        width: 5,
                        height: 5,
                        backgroundColor: cur().fast
                          ? props.palette().amber
                          : props.palette().lineStrong,
                      }}
                    />
                    <Text
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(11),
                        fontWeight: cur().fast ? "700" : "400",
                        color: cur().fast ? props.palette().textPrimary : props.palette().textMuted,
                      }}
                    >
                      {cur().fast
                        ? t(store.locale(), "modelPicker.fastOn")
                        : t(store.locale(), "modelPicker.fastOff")}
                    </Text>
                  </View>
                </If>
              </View>
            </If>
          </View>
        </View>
      </View>
    </View>
  );
}

export interface CompactModelPickerTriggerProps {
  store: AnnaStore;
  palette: () => NordPalette;
  selection: () => ModelSelection;
  onSelect: (next: ModelSelection) => void;
  testID: string;
  idPrefix: string;
  summaryTestID?: string;
  panelTestID?: string;
  /** Hide Context Window row inside the popover (default `false`: shown whenever active model supports >1 tier). */
  hideContext?: boolean;
  /** Hide Fast Mode toggle inside the popover (default `true` unless `hideContextAndFast === false`). */
  hideFast?: boolean;
  /** Legacy alias: hides Fast Mode toggle when `true` (Context remains selectable for multi-tier models). */
  hideContextAndFast?: boolean;
  /** Show 3-part summary (`Model THINKING CONTEXT`) when the selected model supports multiple context tiers (default `true`). */
  showContext?: boolean;
  /** Close popover automatically upon picking a model row (default `false`, matching main ModelPicker so users can continue selecting Thinking / Context). */
  closeOnModelSelect?: boolean;
  /** Optional muted prefix badge (e.g. "继承" when project override inherits global role default). */
  prefixTag?: () => string | null;
  /** Render the summary in muted tone (e.g. inherited value before explicit override). */
  muted?: () => boolean;
  /** Optional clear button beside the trigger (e.g. clear project override back to inherit). */
  onClear?: () => void;
  showClear?: () => boolean;
  clearTestID?: string;
  clearA11y?: () => string;
  placement?: "top" | "bottom";
  align?: "start" | "center" | "end";
}

/**
 * Compact inline ModelPicker trigger button + anchored minimalist floating `ModelPicker` overlay.
 * - Default transparent background; highlights softly (`bgActive`) while popover is open.
 * - Displays CLI brand logo + unified `<Model Name> <UPPER THINKING>` (optional `<CONTEXT>`).
 * - Replaces tall flat CLI/model/thinking controls in Role Presets, Project Overrides & Spawn dialogs.
 */
export function CompactModelPickerTrigger(props: CompactModelPickerTriggerProps) {
  const open = signal(false);
  // Plain ref (not a signal!) so mounting the trigger NEVER triggers a second reactive commit (GATE-1A).
  let triggerEl: ViewRef | null = null;

  const summaryText = () => {
    const sel = props.selection();
    const prov = props.store.providerById(sel.cli);
    const modelSpec = prov?.models.find((m) => m.id === sel.modelId);
    const modelLabel = modelSpec?.label;
    const multiContext = resolveModelContextOptions(modelSpec).length > 1;
    const includeCtx = (props.showContext ?? true) && multiContext;
    return (
      formatModelSelectionSummary({
        modelLabel,
        modelId: sel.modelId,
        fallbackName: CLI_DISPLAY_NAME[sel.cli] ?? sel.cli,
        thinking: sel.thinking,
        context: includeCtx ? sel.context : undefined,
        includeContext: includeCtx,
      }) || sel.modelId
    );
  };

  const isMuted = () => Boolean(props.muted?.());

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1, minWidth: 0 }}>
      <View
        ref={(el) => {
          triggerEl = el;
        }}
        role="button"
        testID={props.testID}
        accessibilityState={{ expanded: open() }}
        onPress={() => open.update((v) => !v)}
        hoverStyle={{ backgroundColor: props.palette().bgHover }}
        style={{
          ...HOVER_TRANSITION,
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 8,
          paddingVertical: 4,
          borderRadius: props.palette().radius.sm,
          backgroundColor: open() ? props.palette().bgActive : "transparent",
          flexShrink: 1,
          minWidth: 0,
          cursor: "pointer",
        }}
      >
        <ProviderLogo id={props.selection().cli} size={13} />
        <If when={Boolean(props.prefixTag?.())}>
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(10.5),
              color: props.palette().textFaint,
              flexShrink: 0,
            }}
          >
            {props.prefixTag?.() ?? ""}
          </Text>
        </If>
        <Text
          testID={props.summaryTestID}
          style={{
            fontFamily: FONT_MONO,
            fontSize: fs(11),
            fontWeight: isMuted() ? "400" : "600",
            color: isMuted() ? props.palette().textMuted : props.palette().textPrimary,
            numberOfLines: 1,
            flexShrink: 1,
          }}
        >
          {summaryText()}
        </Text>
        <SolarIcon
          name="chevron-down"
          size={11}
          color={open() ? props.palette().textPrimary : props.palette().textMuted}
        />
      </View>

      <If when={Boolean(props.onClear) && (props.showClear ? props.showClear() : true)}>
        <View
          role="button"
          testID={props.clearTestID}
          accessibilityLabel={props.clearA11y?.()}
          onPress={() => props.onClear?.()}
          hoverStyle={{ backgroundColor: props.palette().bgHover }}
          style={{
            ...HOVER_TRANSITION,
            width: 20,
            height: 20,
            borderRadius: props.palette().radius.sm,
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
            flexShrink: 0,
          }}
        >
          <SolarIcon name="close" size={11} color={props.palette().textMuted} />
        </View>
      </If>

      <If when={open()}>
        <Overlay
          anchor={triggerEl}
          placement={props.placement ?? "bottom"}
          align={props.align ?? "end"}
          offset={6}
          onPressOutside={() => open.set(false)}
          onCancel={() => open.set(false)}
        >
          <View testID={props.panelTestID}>
            <ModelPicker
              store={props.store}
              palette={props.palette}
              selection={props.selection}
              onSelect={props.onSelect}
              onClose={() => open.set(false)}
              idPrefix={props.idPrefix}
              hideContext={props.hideContext ?? false}
              hideFast={props.hideFast ?? props.hideContextAndFast ?? true}
              closeOnModelSelect={props.closeOnModelSelect ?? false}
            />
          </View>
        </Overlay>
      </If>
    </View>
  );
}
