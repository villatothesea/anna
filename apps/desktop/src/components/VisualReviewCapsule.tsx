/**
 * Composer Visual Review Capsule (`ComposerVisualReviewCapsule`).
 *
 * Displays staged visual pin annotations as a compact pill above the Composer textarea
 * (preventing raw multi-screen Markdown from flooding the input field), with a native
 * `<Overlay>` Markdown preview popover (`<MarkdownMessage>`), optional expand-to-draft
 * action, and one-click removal.
 *
 * Guardrails:
 * - Zero `borderRadius` + `overflow: "hidden"` on the same style object (0 PushLayer).
 * - Zero JS `requestAnimationFrame`; uses `glideScroll()` on the popover body.
 */
import { cleanup, Overlay, Scroll, signal, Text, untracked, View, type ViewRef } from "nsh";
import type { AnnaStore } from "../client/annaClient";
import type { ComposerVisualReviewCapsuleItem } from "../client/visualReviewStore";
import { t, type Locale } from "../i18n";
import { glideScroll } from "../theme/glideScroll";
import { HOVER_TRANSITION } from "../theme/motion";
import { floatingSurfaceStyle, FONT_MONO, FONT_SANS, fs, type NordPalette, type ThemeMode } from "../theme/nord";
import { statusBadgeBoxStyle, statusBadgeTextStyle } from "./Badge";
import { SolarIcon } from "./Icons";
import { MarkdownMessage } from "./MarkdownMessage";

const HOVER_OPEN_DELAY_MS = 180;
const HOVER_CLOSE_DELAY_MS = 150;

export function ComposerVisualReviewCapsule(props: {
  item: () => ComposerVisualReviewCapsuleItem;
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  locale: () => Locale;
  basePath?: () => string | undefined;
  onRemove: (id: string) => void;
  onExpandToDraft?: (id: string) => void;
}) {
  const open = signal(false);
  const triggerRef = signal<ViewRef | null>(null);
  let openTimer: ReturnType<typeof setTimeout> | null = null;
  let closeTimer: ReturnType<typeof setTimeout> | null = null;

  const clearTimers = () => {
    if (openTimer) {
      clearTimeout(openTimer);
      openTimer = null;
    }
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
  };

  cleanup(clearTimers);

  const scheduleOpen = () => {
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
    if (untracked(open) || openTimer) return;
    openTimer = setTimeout(() => {
      openTimer = null;
      open.set(true);
    }, HOVER_OPEN_DELAY_MS);
  };

  const scheduleClose = () => {
    if (openTimer) {
      clearTimeout(openTimer);
      openTimer = null;
    }
    if (!untracked(open) || closeTimer) return;
    closeTimer = setTimeout(() => {
      closeTimer = null;
      open.set(false);
    }, HOVER_CLOSE_DELAY_MS);
  };

  const closeNow = () => {
    clearTimers();
    if (untracked(open)) open.set(false);
  };

  const toggleOpen = () => {
    clearTimers();
    open.update((v) => !v);
  };

  return (
    <View style={{ maxWidth: "100%" }}>
      <View
        ref={(el) => {
          triggerRef.set(el);
        }}
        testID={`composer-vr-capsule-${props.item().submissionId}`}
        onMouseEnter={scheduleOpen}
        onMouseLeave={scheduleClose}
        hoverStyle={{
          backgroundColor: props.palette().bgHover,
          borderColor: props.palette().lineStrong,
        }}
        style={{
          ...HOVER_TRANSITION,
          flexDirection: "row",
          alignItems: "center",
          maxWidth: "100%",
          backgroundColor: props.palette().bgSurface,
          borderWidth: 1,
          borderColor: props.palette().lineDefault,
          borderRadius: props.palette().radius.sm,
        }}
      >
        <View
          role="button"
          testID={`composer-vr-preview-btn-${props.item().submissionId}`}
          onPress={toggleOpen}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingLeft: 8,
            paddingRight: 5,
            paddingVertical: 4,
            cursor: "pointer",
            maxWidth: 360,
            flexShrink: 1,
          }}
        >
          <SolarIcon name="pin" size={12} color={props.palette().textSecondary} />
          <If when={Boolean(props.item().taskCardCode)}>
            <View style={statusBadgeBoxStyle(props.palette(), "neutral", { compact: true })}>
              <Text style={statusBadgeTextStyle(props.palette(), "neutral", { mono: true, compact: true })}>
                {props.item().taskCardCode}
              </Text>
            </View>
          </If>
          <Text
            testID={`composer-vr-title-${props.item().submissionId}`}
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(12),
              fontWeight: "500",
              color: props.palette().textPrimary,
              numberOfLines: 1,
              flexShrink: 1,
            }}
          >
            {props.item().title}
          </Text>
          <View style={statusBadgeBoxStyle(props.palette(), "neutral", { compact: true })}>
            <Text
              testID={`composer-vr-count-${props.item().submissionId}`}
              style={statusBadgeTextStyle(props.palette(), "neutral", { mono: true, compact: true })}
            >
              {t(props.locale(), "visualReview.pinCount", { count: props.item().pinCount })}
            </Text>
          </View>
        </View>

        <View
          role="button"
          testID={`composer-vr-remove-${props.item().submissionId}`}
          accessibilityLabel={t(props.locale(), "visualReview.capsuleRemoveA11y")}
          onPress={() => {
            closeNow();
            props.onRemove(props.item().id);
          }}
          hoverStyle={{ backgroundColor: props.palette().redTint }}
          style={{
            ...HOVER_TRANSITION,
            paddingHorizontal: 5,
            paddingVertical: 4,
            borderRadius: props.palette().radius.sm,
            cursor: "pointer",
            flexShrink: 0,
          }}
        >
          <SolarIcon name="close" size={10} color={props.palette().textSecondary} />
        </View>
      </View>

      <If when={open() && triggerRef() !== null}>
        <Overlay
          anchor={triggerRef()}
          placement="top"
          align="start"
          offset={6}
          margin={12}
          onPressOutside={closeNow}
          onCancel={closeNow}
        >
          <View
            testID={`composer-vr-popover-${props.item().submissionId}`}
            onMouseEnter={() => {
              if (closeTimer) {
                clearTimeout(closeTimer);
                closeTimer = null;
              }
            }}
            onMouseLeave={scheduleClose}
            style={{
              ...floatingSurfaceStyle(props.palette()),
              borderRadius: props.palette().radius.md,
              minWidth: 280,
              maxWidth: 480,
            }}
          >
            {/* Header */}
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                paddingHorizontal: 10,
                paddingVertical: 7,
                backgroundColor: props.palette().bgHeader,
                borderTopLeftRadius: Math.max(0, props.palette().radius.md - 1),
                borderTopRightRadius: Math.max(0, props.palette().radius.md - 1),
                borderBottomWidth: 1,
                borderBottomColor: props.palette().lineSubtle,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                <SolarIcon name="pin" size={13} color={props.palette().textSecondary} />
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(12),
                    fontWeight: "600",
                    color: props.palette().textPrimary,
                    numberOfLines: 1,
                    flexShrink: 1,
                  }}
                >
                  {props.item().title}
                </Text>
                <View style={statusBadgeBoxStyle(props.palette(), "neutral", { compact: true })}>
                  <Text style={statusBadgeTextStyle(props.palette(), "neutral", { mono: true, compact: true })}>
                    {t(props.locale(), "visualReview.pinCount", { count: props.item().pinCount })}
                  </Text>
                </View>
              </View>
              <If when={Boolean(props.onExpandToDraft)}>
                <View
                  role="button"
                  testID={`composer-vr-expand-${props.item().submissionId}`}
                  onPress={() => {
                    closeNow();
                    props.onExpandToDraft?.(props.item().id);
                  }}
                  hoverStyle={{ backgroundColor: props.palette().bgHover }}
                  style={{
                    ...HOVER_TRANSITION,
                    paddingHorizontal: 7,
                    paddingVertical: 3,
                    borderRadius: props.palette().radius.sm,
                    borderWidth: 1,
                    borderColor: props.palette().lineSubtle,
                    backgroundColor: props.palette().bgSurface,
                    cursor: "pointer",
                    flexShrink: 0,
                  }}
                >
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "500", color: props.palette().textSecondary }}>
                    {t(props.locale(), "visualReview.capsuleExpandToInput")}
                  </Text>
                </View>
              </If>
            </View>

            {/* Rendered Markdown body */}
            <Scroll
              {...glideScroll()}
              testID={`composer-vr-popover-scroll-${props.item().submissionId}`}
              style={{ maxHeight: 300 }}
            >
              <View style={{ paddingHorizontal: 10, paddingVertical: 8 }}>
                <MarkdownMessage
                  markdown={() => props.item().summaryMd}
                  store={props.store}
                  palette={props.palette}
                  themeMode={props.themeMode}
                  locale={props.locale}
                  surface="compact"
                  basePath={props.basePath}
                  testID={`composer-vr-popover-md-${props.item().submissionId}`}
                />
              </View>
            </Scroll>
          </View>
        </Overlay>
      </If>
    </View>
  );
}
