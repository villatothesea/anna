import { computed, Text, View, type JSX } from "nsh";
import type {
  CliDriverId,
  CliProviderConfig,
  LocalProviderUsage,
  LocalProviderUsageBucket,
  QuotaDisplayConfigDTO,
} from "../client/types";
import {
  extractQuotaDisplayBuckets,
  formatRemainingPct as formatRemaining,
  getProviderQuotaSelectionState,
  isQuotaBucketVisible,
  remainingFromUsed,
  remainingTone,
  type ProviderQuotaSelectionState,
} from "../../../../packages/shared/src/quota";
import { t, type Locale } from "../i18n";
import { FONT_MONO, type NordPalette, fs, lh } from "../theme/nord";
import { ProviderLogo, SolarIcon } from "./Icons";

export { formatRemaining, remainingFromUsed };

/** High-contrast track & luminous fills for quota bars rendered on dark structural sidebars (pine/navy/charcoal). */
export const DARK_RAIL_QUOTA_TRACK = "rgba(255, 255, 255, 0.16)" as const;
export const DARK_RAIL_QUOTA_COLORS = {
  green: "#6EE7B7",
  amber: "#FBBF24",
  red: "#F87171",
} as const;

/**
 * Resolves icon & label foreground color for the sidebar quota "Refresh Local Stats" action.
 * On dark structural sidebars (`sidebarIsDark`), never uses light-canvas darkened `accentText` /
 * `accentBar` — uses high-contrast soft white (`sidebarTextSecondary`) at rest and pure bright
 * (`sidebarTextPrimary`) on hover/refresh.
 */
export function resolveQuotaRefreshForeground(
  palette: NordPalette,
  opts?: { hovered?: boolean; refreshing?: boolean },
): string {
  if (palette.sidebarIsDark) {
    return opts?.hovered || opts?.refreshing
      ? palette.sidebarTextPrimary
      : palette.sidebarTextSecondary;
  }
  if (opts?.refreshing) return palette.accentText;
  return opts?.hovered ? palette.textPrimary : palette.textSecondary;
}

/**
 * Shared quota semantics for every usage bar in the app (LeftSidebar footer + popover, SettingsPane):
 * bars always show the **remaining** share of a quota window, colored by how much is left.
 */
export function remainingBarColor(
  remainingPct: number,
  p: NordPalette,
  opts?: { onDarkRail?: boolean },
): string {
  const tone = remainingTone(remainingPct);
  if (opts?.onDarkRail) {
    if (tone === "red") return DARK_RAIL_QUOTA_COLORS.red;
    if (tone === "amber") return DARK_RAIL_QUOTA_COLORS.amber;
    return DARK_RAIL_QUOTA_COLORS.green;
  }
  if (tone === "red") return p.red;
  if (tone === "amber") return p.amber;
  return p.green;
}

function bucketLabel(b: LocalProviderUsageBucket, locale: Locale): string {
  if (b.window === "5h") return t(locale, "quota.window5h");
  if (b.window === "weekly") return t(locale, "quota.windowWeekly");
  return b.label;
}

/**
 * What is known about the account a local CLI is signed in with.
 * `null` = nothing known (e.g. agy without a cached tier) → render nothing.
 */
export type CliAccountView =
  | { state: "signedIn"; email: string | null; tier: string | null }
  | { state: "signedOut" }
  | null;

/** Derives the account view from the provider's active account slot (real daemon data or demo data). */
export function resolveCliAccountView(provider: CliProviderConfig | undefined): CliAccountView {
  if (!provider) return null;
  const active = provider.accounts.find((a) => a.active);
  if (active) {
    return {
      state: "signedIn",
      email: active.email.trim() || null,
      tier: active.plan.trim() || null,
    };
  }
  // Only CLIs with an official read-only login-status command can be *known* to be signed out.
  if (provider.healthy && (provider.id === "claude" || provider.id === "codex")) {
    return { state: "signedOut" };
  }
  return null;
}

export function cliTierOf(view: CliAccountView): string | null {
  return view && view.state === "signedIn" ? view.tier : null;
}

/**
 * Resolves the icon CLI for the left-sidebar bottom bar when no quota ticker metrics are active:
 * follows ANNA's active CLI if it is enabled & healthy, otherwise the first enabled & healthy CLI,
 * and returns `null` (generic terminal icon) when 0 CLIs are ready. Never hardcodes Claude.
 */
export function resolveEmptyQuotaBarIconCli(params: {
  annaCliId?: CliDriverId | null;
  readyProviders: readonly Pick<CliProviderConfig, "id" | "enabled" | "healthy">[];
}): CliDriverId | null {
  const ready = params.readyProviders.filter((p) => p.enabled && p.healthy);
  if (ready.length === 0) return null;
  if (params.annaCliId && ready.some((p) => p.id === params.annaCliId)) {
    return params.annaCliId;
  }
  return ready[0]!.id;
}

/** Returns the freshest non-empty `checkedAt` timestamp across a list of CLI usages. */
export function resolveLatestQuotaCheckedAt(
  usages: readonly (LocalProviderUsage | undefined)[],
): string | null {
  let latest = "";
  for (const u of usages) {
    const ts = u?.checkedAt?.trim() ?? "";
    if (!ts || ts === "—") continue;
    if (!latest || ts > latest) latest = ts;
  }
  return latest || null;
}

/** Compact subscription tier chip next to a block title (e.g. `Max 5x`, `Google AI Ultra`). */
export function CliTierTag(props: {
  label: () => string;
  palette: () => NordPalette;
  testID?: string;
}) {
  return (
    <View
      testID={props.testID}
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 7,
        paddingVertical: 1.5,
        borderRadius: props.palette().radius.pill,
        backgroundColor: props.palette().bgActive,
        flexShrink: 0,
        maxWidth: "100%",
        minWidth: 0,
      }}
    >
      <Text
        style={{
          fontFamily: FONT_MONO,
          fontSize: fs(10.5),
          lineHeight: lh(13),
          color: props.palette().textSecondary,
          numberOfLines: 1,
          flexShrink: 1,
        }}
      >
        {props.label()}
      </Text>
    </View>
  );
}

/**
 * Adaptive header row for sidebar Quota cards (CLI icon + title + inline tier capsule + optional
 * checked-at timestamp). Keeps CLI name and tier badge cleanly on the same line.
 */
export function QuotaCardHeader(props: {
  providerId?: CliDriverId;
  logoSize?: number;
  title: string;
  titleFontSize?: number;
  tier: () => string | null;
  tierTestID?: string;
  checkedAt?: () => string | null | undefined;
  checkedAtTestID?: string;
  palette: () => NordPalette;
  testID?: string;
}) {
  return (
    <View
      testID={props.testID}
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        flexWrap: "wrap",
        rowGap: 4,
        columnGap: 6,
        minWidth: 0,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          flexWrap: "nowrap",
          gap: 6,
          flex: 1,
          minWidth: 0,
        }}
      >
        <If when={props.providerId}>
          {(id) => <ProviderLogo id={id()} size={props.logoSize ?? 13} />}
        </If>
        <Text
          style={{
            fontFamily: FONT_MONO,
            fontSize: fs(props.titleFontSize ?? 11.5),
            fontWeight: "700",
            color: props.palette().textPrimary,
            numberOfLines: 1,
            flexShrink: 1,
            minWidth: 0,
          }}
        >
          {props.title}
        </Text>
        <If when={props.tier()}>
          {(tier) => <CliTierTag label={tier} palette={props.palette} testID={props.tierTestID} />}
        </If>
      </View>
      <If when={props.checkedAt?.()}>
        {(ts) => (
          <Text
            testID={props.checkedAtTestID}
            style={{
              fontFamily: FONT_MONO,
              fontSize: fs(11),
              lineHeight: lh(16),
              color: props.palette().textFaint,
              fontVariant: ["tabular-nums"],
              flexShrink: 0,
            }}
          >
            {ts()}
          </Text>
        )}
      </If>
    </View>
  );
}

/**
 * One small monospace line under a block title: the account email, or a neutral
 * signed-in / signed-out state. Renders nothing when there is nothing to add
 * (unknown state, or signed in without email while a tier tag already says so).
 */
export function CliAccountLine(props: {
  view: () => CliAccountView;
  palette: () => NordPalette;
  locale: () => Locale;
  testID?: string;
}) {
  const text = (): string | null => {
    const v = props.view();
    if (!v) return null;
    if (v.state === "signedOut") return t(props.locale(), "quota.accountSignedOut");
    if (v.email) return v.email;
    return v.tier ? null : t(props.locale(), "quota.accountSignedIn");
  };
  const isEmail = () => {
    const v = props.view();
    return Boolean(v && v.state === "signedIn" && v.email);
  };
  return (
    <If when={text()}>
      {(line) => (
        <Text
          testID={props.testID}
          style={{
            fontFamily: FONT_MONO,
            fontSize: fs(11),
            color: isEmail() ? props.palette().textSecondary : props.palette().textMuted,
            numberOfLines: 1,
          }}
        >
          {line()}
        </Text>
      )}
    </If>
  );
}

/** Thin 4px remaining-% bar. `remainingPct === null` renders an empty track. */
export function RemainingBar(props: {
  remainingPct: () => number | null;
  palette: () => NordPalette;
  track?: "input" | "line";
  testID?: string;
}) {
  const pct = () => {
    const raw = props.remainingPct();
    if (raw === null) return 0;
    return Math.max(0, Math.min(100, raw));
  };
  return (
    <View
      testID={props.testID}
      style={{
        height: 4,
        flex: props.track === "line" ? 1 : undefined,
        borderRadius: props.palette().radius.pill,
        backgroundColor: props.track === "line" ? props.palette().lineDefault : props.palette().bgInput,
      }}
    >
      <View
        testID={props.testID ? `${props.testID}-fill` : undefined}
        style={{
          height: 4,
          borderRadius: props.palette().radius.pill,
          width: `${pct()}%`,
          backgroundColor: remainingBarColor(pct(), props.palette()),
        }}
      />
    </View>
  );
}

/**
 * Multi-pool bucket breakdown (e.g. agy `Gemini Models` vs `Claude and GPT models`).
 * A real component (instead of an IIFE inside `<If>` children) so the grouping `computed`
 * is owned by — and disposed with — this component instance.
 */
export function QuotaPoolsDetail(props: {
  usage: () => LocalProviderUsage;
  /** Optional pre-filtered bucket list (defaults to `usage().buckets`). */
  buckets?: () => LocalProviderUsageBucket[];
  palette: () => NordPalette;
  locale: () => Locale;
  testIDPrefix: string;
}) {
  const groupedPools = computed(() => {
    const buckets = props.buckets ? props.buckets() : (props.usage().buckets ?? []);
    const map = new Map<string, LocalProviderUsageBucket[]>();
    for (const item of buckets) {
      const key = item.groupName || "Models";
      const arr = map.get(key) ?? [];
      arr.push(item);
      map.set(key, arr);
    }
    return Array.from(map.entries()).map(([groupName, items], idx) => ({ groupName, items, idx }));
  });
  const multiGroup = () => groupedPools().length > 1;

  return (
    <View style={{ gap: 12 }}>
      <Each of={groupedPools()} key={(g) => g.groupName}>
        {(g) => (
          <View
            style={{
              gap: 12,
              paddingTop: g().idx > 0 ? 12 : 0,
              borderTopWidth: g().idx > 0 ? 1 : 0,
              borderTopColor: props.palette().lineSubtle,
            }}
          >
            <If when={multiGroup()}>
              <Text
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(11),
                  fontWeight: "700",
                  color: props.palette().textPrimary,
                  letterSpacing: 0.3,
                }}
              >
                {g().groupName}
              </Text>
            </If>
            <Each of={g().items} key={(b) => b.id}>
              {(b) => (
                <View testID={`${props.testIDPrefix}-${b().id}`} style={{ gap: 8 }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                      <Text
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: fs(11),
                          color: props.palette().textSecondary,
                          numberOfLines: 1,
                          flexShrink: 0,
                        }}
                      >
                        {bucketLabel(b(), props.locale())}
                      </Text>
                      <If when={Boolean(!b().disabled && b().resetLabel && b().resetLabel !== "—")}>
                        <Text
                          testID={`${props.testIDPrefix}-${b().id}-reset`}
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(10),
                            color: props.palette().textFaint,
                            numberOfLines: 1,
                            flexShrink: 1,
                            minWidth: 0,
                          }}
                        >
                          {t(props.locale(), "quota.resetIn", { reset: b().resetLabel })}
                        </Text>
                      </If>
                    </View>
                    <Text
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(11),
                        color: b().disabled ? props.palette().textFaint : props.palette().textPrimary,
                        fontVariant: ["tabular-nums"],
                        flexShrink: 0,
                      }}
                    >
                      {b().disabled
                        ? t(props.locale(), "quota.disabled")
                        : t(props.locale(), "quota.remaining", { pct: b().remainingPct })}
                    </Text>
                  </View>
                  <RemainingBar
                    testID={`${props.testIDPrefix}-${b().id}-bar`}
                    remainingPct={() => (b().disabled ? 0 : Math.max(0, Math.min(100, b().remainingPct)))}
                    palette={props.palette}
                  />
                </View>
              )}
            </Each>
          </View>
        )}
      </Each>
    </View>
  );
}

function QuotaCheckboxMark(props: {
  state: () => ProviderQuotaSelectionState;
  palette: () => NordPalette;
}) {
  return (
    <View
      style={{
        width: 14,
        height: 14,
        alignItems: "center",
        justifyContent: "center",
        position: "relative",
        flexShrink: 0,
      }}
    >
      <SolarIcon
        name={props.state() === "all" ? "check-square" : "square-outline"}
        size={14}
        color={props.state() === "none" ? props.palette().textMuted : props.palette().accentText}
      />
      <If when={props.state() === "partial"}>
        <View
          style={{
            position: "absolute",
            width: 6,
            height: 2,
            borderRadius: 1,
            backgroundColor: props.palette().accentText,
          }}
        />
      </If>
    </View>
  );
}

/**
 * Settings → Providers quota breakdown with per-bucket "Show in quota window" checkboxes
 * and provider-level tri-state / batch Select All & Hide All controls.
 */
export function ProviderQuotaSettingsDetail(props: {
  driver: CliDriverId;
  usage: () => LocalProviderUsage | undefined;
  quotaDisplay: () => QuotaDisplayConfigDTO;
  onToggleBucket: (bucketId: string, allBucketIds: readonly string[]) => void;
  onSetProviderVisible: (visible: boolean) => void;
  palette: () => NordPalette;
  locale: () => Locale;
  rightAction?: JSX.Element;
}) {
  const entries = computed(() => extractQuotaDisplayBuckets(props.usage()));
  const allBucketIds = computed(() => entries().map((b) => b.id));
  const selection = computed(() =>
    getProviderQuotaSelectionState(props.quotaDisplay(), props.driver, allBucketIds()),
  );
  const groupedEntries = computed(() => {
    const items = entries();
    if (items.length === 0) return [];
    const map = new Map<string, LocalProviderUsageBucket[]>();
    for (const item of items) {
      const key = item.groupName.trim();
      const arr = map.get(key) ?? [];
      arr.push(item);
      map.set(key, arr);
    }
    return Array.from(map.entries()).map(([groupName, groupItems], idx) => ({
      groupName,
      items: groupItems,
      idx,
    }));
  });
  const showGroupHeaders = () =>
    groupedEntries().length > 1 ||
    (groupedEntries().length === 1 && Boolean(groupedEntries()[0]?.groupName));

  return (
    <View style={{ gap: 6 }}>
      {/* Provider-level quota visibility bar: tri-state master toggle + batch Select All / Hide All */}
      <View
        testID={`provider-quota-visibility-bar-${props.driver}`}
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          rowGap: 4,
          columnGap: 8,
        }}
      >
        <View
          role="checkbox"
          testID={`provider-quota-toggle-all-${props.driver}`}
          accessibilityState={{
            checked:
              selection().state === "all"
                ? true
                : selection().state === "partial"
                  ? "mixed"
                  : false,
          }}
          onPress={() => props.onSetProviderVisible(selection().state === "none")}
          hoverStyle={{ backgroundColor: props.palette().bgHover }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 4,
            paddingVertical: 2,
            borderRadius: props.palette().radius.sm,
            cursor: "pointer",
            minWidth: 0,
            flexShrink: 1,
          }}
        >
          <QuotaCheckboxMark state={() => selection().state} palette={props.palette} />
          <Text
            style={{
              fontFamily: FONT_MONO,
              fontSize: fs(11),
              lineHeight: lh(14),
              color:
                selection().state === "none"
                  ? props.palette().textMuted
                  : props.palette().textSecondary,
              numberOfLines: 1,
            }}
          >
            {t(props.locale(), "settings.providersQuotaShowInWindow")}
          </Text>
          <If when={selection().totalCount > 0}>
            <Text
              testID={`provider-quota-count-${props.driver}`}
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(11),
                lineHeight: lh(14),
                color: props.palette().textFaint,
                fontVariant: ["tabular-nums"],
              }}
            >
              ({selection().visibleCount}/{selection().totalCount})
            </Text>
          </If>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
          <If when={selection().state !== "all"}>
            <View
              role="button"
              testID={`provider-quota-select-all-${props.driver}`}
              onPress={() => props.onSetProviderVisible(true)}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                height: 22,
                paddingHorizontal: 7,
                justifyContent: "center",
                borderRadius: props.palette().radius.sm,
                backgroundColor: props.palette().bgSurface,
                cursor: "pointer",
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(11),
                  lineHeight: lh(14),
                  color: props.palette().accentText,
                  numberOfLines: 1,
                }}
              >
                {t(props.locale(), "settings.providersQuotaSelectAll")}
              </Text>
            </View>
          </If>
          <If when={selection().state !== "none"}>
            <View
              role="button"
              testID={`provider-quota-hide-all-${props.driver}`}
              onPress={() => props.onSetProviderVisible(false)}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                height: 22,
                paddingHorizontal: 7,
                justifyContent: "center",
                borderRadius: props.palette().radius.sm,
                backgroundColor: props.palette().bgSurface,
                cursor: "pointer",
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(11),
                  lineHeight: lh(14),
                  color: props.palette().textSecondary,
                  numberOfLines: 1,
                }}
              >
                {t(props.locale(), "settings.providersQuotaHideAll")}
              </Text>
            </View>
          </If>
          {props.rightAction}
        </View>
      </View>

      {/* Per-bucket quota rows (each with individual checkbox + remaining bar) */}
      <If
        when={entries().length > 0}
        else={
          <If when={selection().state === "none"}>
            <Text
              testID={`provider-quota-hidden-hint-${props.driver}`}
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(11),
                color: props.palette().textFaint,
              }}
            >
              {t(props.locale(), "settings.providersQuotaHiddenHint")}
            </Text>
          </If>
        }
      >
        <View style={{ gap: 6 }}>
          <Each of={groupedEntries()} key={(g) => g.groupName || "__default__"}>
            {(g) => (
              <View
                style={{
                  gap: 5,
                  paddingTop: g().idx > 0 ? 6 : 0,
                  borderTopWidth: g().idx > 0 ? 1 : 0,
                  borderTopColor: props.palette().lineSubtle,
                }}
              >
                <If when={showGroupHeaders() && g().groupName.length > 0}>
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(11),
                      fontWeight: "700",
                      color: props.palette().textSecondary,
                      letterSpacing: 0.2,
                    }}
                  >
                    {g().groupName}
                  </Text>
                </If>
                <Each of={g().items} key={(b) => b.id}>
                  {(b) => {
                    const checked = () =>
                      isQuotaBucketVisible(props.quotaDisplay(), props.driver, b().id);
                    return (
                      <View
                        testID={`provider-quota-bucket-${props.driver}-${b().id}`}
                        style={{
                          backgroundColor: props.palette().bgSurface,
                          borderRadius: props.palette().radius.sm,
                          paddingHorizontal: 8,
                          paddingVertical: 6,
                          gap: 4,
                        }}
                      >
                        <View
                          role="checkbox"
                          testID={`provider-quota-bucket-toggle-${props.driver}-${b().id}`}
                          accessibilityState={{ checked: checked() }}
                          onPress={() => props.onToggleBucket(b().id, allBucketIds())}
                          hoverStyle={{ opacity: 0.85 }}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                            cursor: "pointer",
                          }}
                        >
                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 6,
                              flex: 1,
                              minWidth: 0,
                            }}
                          >
                            <SolarIcon
                              name={checked() ? "check-square" : "square-outline"}
                              size={14}
                              color={
                                checked() ? props.palette().accentText : props.palette().textFaint
                              }
                            />
                            <Text
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(11),
                                color: checked()
                                  ? props.palette().textSecondary
                                  : props.palette().textFaint,
                                numberOfLines: 1,
                                flexShrink: 0,
                              }}
                            >
                              {bucketLabel(b(), props.locale())}
                            </Text>
                            <If when={Boolean(!b().disabled && b().resetLabel && b().resetLabel !== "—")}>
                              <Text
                                testID={`provider-quota-bucket-reset-${props.driver}-${b().id}`}
                                style={{
                                  fontFamily: FONT_MONO,
                                  fontSize: fs(10),
                                  color: props.palette().textFaint,
                                  numberOfLines: 1,
                                  flexShrink: 1,
                                  minWidth: 0,
                                }}
                              >
                                {t(props.locale(), "quota.resetIn", { reset: b().resetLabel })}
                              </Text>
                            </If>
                          </View>
                          <Text
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(11),
                              color:
                                checked() && !b().disabled
                                  ? props.palette().textPrimary
                                  : props.palette().textFaint,
                              fontVariant: ["tabular-nums"],
                              flexShrink: 0,
                            }}
                          >
                            {b().disabled
                              ? t(props.locale(), "quota.disabled")
                              : t(props.locale(), "quota.remaining", { pct: b().remainingPct })}
                          </Text>
                        </View>
                        <View style={{ opacity: checked() ? 1 : 0.35 }}>
                          <RemainingBar
                            remainingPct={() =>
                              b().disabled ? 0 : Math.max(0, Math.min(100, b().remainingPct))
                            }
                            palette={props.palette}
                          />
                        </View>
                      </View>
                    );
                  }}
                </Each>
              </View>
            )}
          </Each>
          <If when={Boolean(props.usage()?.checkedAt)}>
            <Text
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(10),
                color: props.palette().textFaint,
                textAlign: "right",
                fontVariant: ["tabular-nums"],
              }}
            >
              {props.usage()?.checkedAt}
            </Text>
          </If>
        </View>
      </If>
    </View>
  );
}
