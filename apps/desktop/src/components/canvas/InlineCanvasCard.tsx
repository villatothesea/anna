import {
  Canvas,
  cleanup,
  Clipboard,
  computed,
  createAnimatedValue,
  effect,
  Overlay,
  PanResponder,
  Scroll,
  signal,
  Text,
  untracked,
  View,
} from "nsh";
import type { CanvasRenderingContext2D, CanvasSize, WheelEvent } from "nsh";
import { t, type Locale } from "../../i18n";
import { glideScroll } from "../../theme/glideScroll";
import { HOVER_TRANSITION, isAppMotionReduced } from "../../theme/motion";
import { FONT_MONO, FONT_SANS, fs, lh, type NordPalette } from "../../theme/nord";
import { SolarIcon } from "../Icons";
import { SlidingSlotActiveContext } from "../SlidingTabs";
import { compileDiagramToSvg } from "./flowEngine";
import { drawSvgDocument, parseSvgDocument, type SvgDocument } from "./svgCanvasRenderer";
import { parseUiPreviewSpec, UiPreviewRenderer } from "./uiPreviewRenderer";

// ============================================================================
// Pure Native Inline Canvas Card (`svg` | `mermaid` | `flow` | `anna-ui`)
// Zero WebView · Native GPUI <Canvas> + Path2D + AnimatedValue · C-050 Safe
// ============================================================================

export type InlineCanvasKind = "svg" | "mermaid" | "flow" | "anna-ui";

export function resolveInlineCanvasLanguage(language?: string | null): InlineCanvasKind | null {
  const norm = (language ?? "").trim().toLowerCase();
  if (!norm) return null;
  if (norm === "svg" || norm === "xml+svg" || norm === "image/svg+xml") return "svg";
  if (norm === "mermaid" || norm === "mmd") return "mermaid";
  if (norm === "flow" || norm === "ve-flow") return "flow";
  if (norm === "anna-ui" || norm === "annaui") return "anna-ui";
  return null;
}

export interface InlineCanvasCardProps {
  kind: InlineCanvasKind;
  code: string;
  language?: string;
  streaming?: boolean;
  palette: () => NordPalette;
  locale: () => Locale;
  testID?: string;
}

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3.0;
const ZOOM_STEP = 0.25;

function clampZoom(z: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(z * 100) / 100));
}

export function computeCanvasHeight(doc: SvgDocument, fullscreen: boolean): number {
  if (fullscreen) return 560;
  const aspect = doc.viewBox.height / Math.max(1, doc.viewBox.width);
  const ideal = Math.round(Math.max(240, Math.min(520, 740 * aspect + 32)));
  return ideal;
}

export function InlineCanvasCard(props: InlineCanvasCardProps) {
  const parentSlot = SlidingSlotActiveContext();
  const viewMode = signal<"graphic" | "source">("graphic");
  const zoom = signal<number>(1);
  const panX = signal<number>(0);
  const panY = signal<number>(0);
  const fullscreen = signal<boolean>(false);
  const copied = signal<boolean>(false);

  let copyTimer: ReturnType<typeof setTimeout> | null = null;
  let lastTapAt = 0;
  let lastMeasuredGraphicHeight = 0;

  // One native GPUI compositor phase value (0..1) shared by all GPU flow particles & pulse/spin/float animations
  const phase = createAnimatedValue(0);
  let phaseRunning = false;

  const stopPhase = () => {
    if (phaseRunning) {
      phaseRunning = false;
      void phase.stop();
    }
  };

  cleanup(() => {
    if (copyTimer) clearTimeout(copyTimer);
    stopPhase();
  });

  const vectorParsed = computed(() => {
    if (props.kind === "svg") {
      const res = parseSvgDocument(props.code);
      return {
        ok: res.ok,
        doc: res.doc,
        title: undefined as string | undefined,
        error: res.error,
      };
    }
    if (props.kind === "mermaid" || props.kind === "flow") {
      const res = compileDiagramToSvg(props.kind, props.code);
      return {
        ok: res.ok,
        doc: res.doc,
        title: res.title,
        error: res.error,
      };
    }
    return null;
  });

  const uiParsed = computed(() => {
    if (props.kind !== "anna-ui") return null;
    return parseUiPreviewSpec(props.code, Boolean(props.streaming));
  });

  const isVectorKind = props.kind !== "anna-ui";

  const hasAnimation = computed(() => {
    const vp = vectorParsed();
    return Boolean(vp?.ok && vp.doc?.hasAnimation);
  });

  // Start / pause native GPUI phase animation automatically (0 JS frame loops; stops offscreen or reducedMotion)
  effect(() => {
    const shouldAnimate =
      isVectorKind &&
      hasAnimation() &&
      viewMode() === "graphic" &&
      !isAppMotionReduced() &&
      !parentSlot.isSlotHidden();

    untracked(() => {
      if (shouldAnimate) {
        if (!phaseRunning) {
          phaseRunning = true;
          phase.set(0);
          void phase.keyframes([0, 1], {
            duration: 2400,
            easing: "linear",
            iterations: "infinite",
          });
        }
      } else {
        stopPhase();
      }
    });
  });

  const typeLabel = () => {
    const loc = props.locale();
    if (props.kind === "svg") return t(loc, "canvas.typeSvg");
    if (props.kind === "anna-ui") return t(loc, "canvas.typeUiPreview");
    return t(loc, "canvas.typeDiagram");
  };

  const titleLabel = () => {
    if (props.kind === "anna-ui") return uiParsed()?.spec?.title ?? "";
    return vectorParsed()?.title ?? "";
  };

  const handleCopy = () => {
    void Clipboard.writeText(props.code);
    copied.set(true);
    if (copyTimer) clearTimeout(copyTimer);
    copyTimer = setTimeout(() => copied.set(false), 1200);
  };

  const resetTransform = () => {
    zoom.set(1);
    panX.set(0);
    panY.set(0);
  };

  const handleZoomStep = (delta: number) => {
    zoom.update((z) => clampZoom(z + delta));
  };

  const handleViewportWheel = (e: WheelEvent, directZoom: boolean) => {
    if (!isVectorKind) return;
    const dy = e.delta?.y ?? 0;
    if (Math.abs(dy) < 0.01) return;
    if (!directZoom) return;
    const step = dy < 0 ? 0.15 : -0.15;
    zoom.update((z) => clampZoom(z + step));
  };

  const handleViewportPress = () => {
    const now = Date.now();
    if (now - lastTapAt < 280) {
      resetTransform();
      lastTapAt = 0;
    } else {
      lastTapAt = now;
    }
  };

  let panStartX = 0;
  let panStartY = 0;
  const panHandlers = PanResponder.create({
    onStartShouldSetPanResponder: () => isVectorKind,
    onMoveShouldSetPanResponder: (_e, g) => isVectorKind && (Math.abs(g.dx) > 3 || Math.abs(g.dy) > 3),
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => {
      panStartX = untracked(panX);
      panStartY = untracked(panY);
    },
    onPanResponderMove: (_e, g) => {
      panX.set(Math.round(panStartX + g.dx));
      panY.set(Math.round(panStartY + g.dy));
    },
    onPanResponderRelease: (_e, g) => {
      if (Math.abs(g.dx) <= 4 && Math.abs(g.dy) <= 4) {
        handleViewportPress();
      }
    },
  }).panHandlers;

  const resolveSourceViewportHeight = (isFullscreen: boolean): number => {
    if (isFullscreen) return 560;
    const vp = vectorParsed();
    if (isVectorKind && vp?.ok && vp.doc) {
      return computeCanvasHeight(vp.doc, false);
    }
    if (lastMeasuredGraphicHeight > 0) {
      return Math.min(520, Math.max(180, lastMeasuredGraphicHeight));
    }
    if (props.kind === "anna-ui") {
      const specH = uiParsed()?.spec?.height;
      if (typeof specH === "number" && Number.isFinite(specH) && specH > 0) {
        return Math.min(520, Math.max(180, specH));
      }
    }
    return 240;
  };

  const renderSourceBlock = (isFullscreen: boolean, errorBanner?: string) => (
    <View
      testID={isFullscreen ? "inline-canvas-lb-source-view" : "inline-canvas-source-view"}
      style={{
        width: "100%",
        height: resolveSourceViewportHeight(isFullscreen),
        flexDirection: "column",
        overflow: "hidden",
      }}
    >
      <If when={Boolean(errorBanner)}>
        <View
          testID="inline-canvas-error-banner"
          style={{
            flexShrink: 0,
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 10,
            paddingVertical: 5,
            backgroundColor: props.palette().amberTint,
            borderBottomWidth: 1,
            borderBottomColor: props.palette().lineSubtle,
          }}
        >
          <SolarIcon name="danger-triangle" size={12} color={props.palette().amberText} />
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(11),
              color: props.palette().amberText,
              flex: 1,
              minWidth: 0,
            }}
          >
            {`${t(props.locale(), "canvas.parseFallback")}${errorBanner ? ` (${errorBanner})` : ""}`}
          </Text>
        </View>
      </If>
      <Scroll
        {...glideScroll()}
        testID={isFullscreen ? "inline-canvas-lb-source-scroll" : "inline-canvas-source-scroll"}
        style={{ flex: 1, minHeight: 0, width: "100%" }}
      >
        <Scroll
          {...glideScroll()}
          horizontal
          style={{ width: "100%" }}
          contentStyle={{ paddingHorizontal: 10, paddingVertical: 8 }}
        >
          <Text
            style={{
              fontFamily: FONT_MONO,
              fontSize: fs(12),
              lineHeight: lh(18),
              color: props.palette().textPrimary,
              userSelect: "text",
            }}
          >
            {props.code}
          </Text>
        </Scroll>
      </Scroll>
    </View>
  );

  const renderStreamingPlaceholder = () => (
    <View
      testID="inline-canvas-streaming-placeholder"
      style={{
        width: "100%",
        minHeight: 110,
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
        gap: 6,
        backgroundColor: props.palette().bgBase,
      }}
    >
      <Text
        style={{
          fontFamily: FONT_SANS,
          fontSize: fs(12),
          color: props.palette().textMuted,
        }}
      >
        {t(props.locale(), "canvas.renderingPreview")}
      </Text>
    </View>
  );

  const renderGraphicBody = (isFullscreen: boolean) => {
    if (props.kind === "anna-ui") {
      const parsed = uiParsed();
      if (!parsed || parsed.status === "streaming") {
        return renderStreamingPlaceholder();
      }
      if (parsed.status === "error" || !parsed.spec) {
        return renderSourceBlock(isFullscreen, parsed.error);
      }
      const spec = parsed.spec;
      return (
        <View
          onLayout={(e) => {
            if (!isFullscreen) {
              const h = Math.round(e?.bounds?.size?.height ?? 0);
              if (h > 0) lastMeasuredGraphicHeight = h;
            }
          }}
          style={{ width: "100%" }}
        >
          <UiPreviewRenderer spec={() => spec} palette={props.palette} fullscreen={isFullscreen} />
        </View>
      );
    }

    const vp = vectorParsed();
    if (!vp || !vp.ok || !vp.doc) {
      if (props.streaming) {
        return renderStreamingPlaceholder();
      }
      return renderSourceBlock(isFullscreen, vp?.error);
    }

    const doc = vp.doc;
    const canvasHeight = computeCanvasHeight(doc, isFullscreen);

    return (
      <View
        {...panHandlers}
        testID={isFullscreen ? "inline-canvas-lightbox-viewport" : "inline-canvas-viewport"}
        onWheel={(e: WheelEvent) => handleViewportWheel(e, isFullscreen)}
        style={{
          width: "100%",
          height: canvasHeight,
          backgroundColor: props.palette().bgBase,
          overflow: "hidden",
          cursor: "grab",
          userSelect: "none",
        }}
      >
        <Canvas
          testID={isFullscreen ? "inline-canvas-lightbox-surface" : "inline-canvas-surface"}
          style={{ width: "100%", height: canvasHeight, userSelect: "none" }}
          draw={(cx: CanvasRenderingContext2D, size: CanvasSize) => {
            drawSvgDocument(cx, size, doc, props.palette(), {
              zoom: zoom(),
              panX: panX(),
              panY: panY(),
              padding: isFullscreen ? 24 : 14,
              phase: hasAnimation() ? phase : null,
              reducedMotion: isAppMotionReduced(),
            });
          }}
        />
      </View>
    );
  };

  const renderToolbar = (isFullscreen: boolean) => {
    const p = () => props.palette();
    const loc = () => props.locale();
    const showZoom = () => isVectorKind && viewMode() === "graphic" && Boolean(vectorParsed()?.ok);

    return (
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          paddingHorizontal: 10,
          paddingVertical: 5,
          borderTopLeftRadius: Math.max(0, p().radius.md - 1),
          borderTopRightRadius: Math.max(0, p().radius.md - 1),
          backgroundColor: p().bgHeader,
          borderBottomWidth: 1,
          borderBottomColor: p().lineSubtle,
        }}
      >
        {/* Left: Type Badge + Optional Title */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
          <View
            testID="inline-canvas-type-badge"
            style={{
              paddingHorizontal: 6,
              paddingVertical: 1.5,
              borderRadius: p().radius.sm,
              backgroundColor: p().accentTint,
              borderWidth: 1,
              borderColor: p().accent,
              flexShrink: 0,
            }}
          >
            <Text
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(10),
                fontWeight: "700",
                letterSpacing: 0.4,
                color: p().accentText,
              }}
            >
              {typeLabel()}
            </Text>
          </View>
          <If when={titleLabel().length > 0}>
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(11.5),
                fontWeight: "600",
                color: p().textSecondary,
                numberOfLines: 1,
                flexShrink: 1,
              }}
            >
              {titleLabel()}
            </Text>
          </If>
        </View>

        {/* Right: Mode Toggle + Zoom + Copy + Fullscreen */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
          {/* Graphic / Source Toggle */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              backgroundColor: p().bgInput,
              borderRadius: p().radius.sm,
              borderWidth: 1,
              borderColor: p().lineSubtle,
              padding: 1,
            }}
          >
            <View
              role="button"
              testID={isFullscreen ? "inline-canvas-lb-mode-graphic" : "inline-canvas-mode-graphic"}
              accessibilityState={{ selected: viewMode() === "graphic" }}
              onPress={() => viewMode.set("graphic")}
              style={{
                paddingHorizontal: 6,
                paddingVertical: 2,
                borderRadius: Math.max(0, p().radius.sm - 1),
                backgroundColor: viewMode() === "graphic" ? p().accent : "transparent",
                cursor: "pointer",
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(10.5),
                  fontWeight: viewMode() === "graphic" ? "600" : "400",
                  color: viewMode() === "graphic" ? p().accentFg : p().textMuted,
                }}
              >
                {t(loc(), "canvas.modeGraphic")}
              </Text>
            </View>
            <View
              role="button"
              testID={isFullscreen ? "inline-canvas-lb-mode-source" : "inline-canvas-mode-source"}
              accessibilityState={{ selected: viewMode() === "source" }}
              onPress={() => viewMode.set("source")}
              style={{
                paddingHorizontal: 6,
                paddingVertical: 2,
                borderRadius: Math.max(0, p().radius.sm - 1),
                backgroundColor: viewMode() === "source" ? p().accent : "transparent",
                cursor: "pointer",
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(10.5),
                  fontWeight: viewMode() === "source" ? "600" : "400",
                  color: viewMode() === "source" ? p().accentFg : p().textMuted,
                }}
              >
                {t(loc(), "canvas.modeSource")}
              </Text>
            </View>
          </View>

          {/* Zoom Controls (- / 100% / +) */}
          <If when={showZoom()}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                borderRadius: p().radius.sm,
                borderWidth: 1,
                borderColor: p().lineSubtle,
                backgroundColor: p().bgInput,
              }}
            >
              <View
                role="button"
                testID={isFullscreen ? "inline-canvas-lb-zoom-out" : "inline-canvas-zoom-out"}
                accessibilityLabel={t(loc(), "canvas.zoomOut")}
                onPress={() => handleZoomStep(-ZOOM_STEP)}
                hoverStyle={{ backgroundColor: p().bgHover }}
                style={{ ...HOVER_TRANSITION, paddingHorizontal: 5, paddingVertical: 2, cursor: "pointer" }}
              >
                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: p().textSecondary }}>-</Text>
              </View>
              <View
                role="button"
                testID={isFullscreen ? "inline-canvas-lb-zoom-reset" : "inline-canvas-zoom-reset"}
                accessibilityLabel={t(loc(), "canvas.zoomReset")}
                onPress={resetTransform}
                hoverStyle={{ backgroundColor: p().bgHover }}
                style={{ ...HOVER_TRANSITION, paddingHorizontal: 5, paddingVertical: 2, cursor: "pointer" }}
              >
                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: p().textPrimary }}>
                  {`${Math.round(zoom() * 100)}%`}
                </Text>
              </View>
              <View
                role="button"
                testID={isFullscreen ? "inline-canvas-lb-zoom-in" : "inline-canvas-zoom-in"}
                accessibilityLabel={t(loc(), "canvas.zoomIn")}
                onPress={() => handleZoomStep(ZOOM_STEP)}
                hoverStyle={{ backgroundColor: p().bgHover }}
                style={{ ...HOVER_TRANSITION, paddingHorizontal: 5, paddingVertical: 2, cursor: "pointer" }}
              >
                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: p().textSecondary }}>+</Text>
              </View>
            </View>
          </If>

          {/* Copy Source */}
          <View
            role="button"
            testID={isFullscreen ? "inline-canvas-lb-copy-btn" : "inline-canvas-copy-btn"}
            onPress={handleCopy}
            hoverStyle={{ backgroundColor: p().bgHover }}
            style={{
              ...HOVER_TRANSITION,
              paddingHorizontal: 6,
              paddingVertical: 2,
              borderRadius: p().radius.sm,
              backgroundColor: copied() ? p().bgActive : "transparent",
              cursor: "pointer",
            }}
          >
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(11),
                fontWeight: copied() ? "700" : "400",
                color: copied() ? p().greenText : p().textSecondary,
              }}
            >
              {copied() ? t(loc(), "md.copied") : t(loc(), "canvas.copySource")}
            </Text>
          </View>

          {/* Fullscreen Lightbox Toggle / Close */}
          <View
            role="button"
            testID={isFullscreen ? "inline-canvas-lightbox-close" : "inline-canvas-fullscreen-btn"}
            accessibilityLabel={t(loc(), isFullscreen ? "canvas.closeFullscreen" : "canvas.fullscreen")}
            onPress={() => fullscreen.set(!isFullscreen)}
            hoverStyle={{ backgroundColor: p().bgHover }}
            style={{
              ...HOVER_TRANSITION,
              paddingHorizontal: 5,
              paddingVertical: 3,
              borderRadius: p().radius.sm,
              cursor: "pointer",
            }}
          >
            <SolarIcon
              name={isFullscreen ? "close" : "expand"}
              size={12}
              color={p().textSecondary}
            />
          </View>
        </View>
      </View>
    );
  };

  return (
    <View
      testID={props.testID ?? `inline-canvas-card-${props.kind}`}
      style={{
        width: "100%",
        backgroundColor:
          props.palette().mode === "light"
            ? props.palette().bgFloatingPane
            : props.palette().bgInput,
        borderWidth: 1,
        borderColor:
          props.palette().mode === "light"
            ? props.palette().lineStrong
            : props.palette().lineDefault,
        borderRadius: props.palette().radius.md,
        boxShadow:
          props.palette().mode === "light" ? props.palette().shadowCard : undefined,
        marginVertical: 4,
        userSelect: "none",
      }}
    >
      {renderToolbar(false)}

      {viewMode() === "source" ? renderSourceBlock(false) : renderGraphicBody(false)}

      {/* Fullscreen Lightbox Overlay */}
      <If when={fullscreen()}>
        <Overlay
          onCancel={() => fullscreen.set(false)}
          onPressOutside={() => fullscreen.set(false)}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: props.palette().bgBackdrop,
            alignItems: "center",
            justifyContent: "center",
            padding: 28,
          }}
        >
          <View
            testID="inline-canvas-lightbox"
            style={{
              width: "92%",
              maxWidth: 1080,
              backgroundColor: props.palette().bgModal,
              borderWidth: 1,
              borderColor: props.palette().lineFloat,
              borderRadius: props.palette().radius.lg,
              boxShadow: props.palette().shadowModal,
            }}
          >
            {renderToolbar(true)}
            {viewMode() === "source" ? renderSourceBlock(true) : renderGraphicBody(true)}
          </View>
        </Overlay>
      </If>
    </View>
  );
}
