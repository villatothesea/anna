import {
  Canvas,
  cleanup,
  Clipboard,
  computed,
  createAnimatedValue,
  effect,
  keymap,
  Overlay,
  PanResponder,
  Scroll,
  signal,
  Text,
  untracked,
  View,
  windowSize,
} from "nsh";
import type { CanvasRenderingContext2D, CanvasSize, PinchEvent, ViewRef, WheelEvent } from "nsh";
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
  /** True while the fenced code block is still streaming without a closing fence. */
  unclosed?: boolean;
  palette: () => NordPalette;
  locale: () => Locale;
  testID?: string;
}

export const INLINE_CANVAS_MIN_ZOOM = 0.25;
export const INLINE_CANVAS_MAX_ZOOM = 3.0;
const ZOOM_STEP = 0.25;
export const STREAMING_STABLE_BODY_HEIGHT = 240;
/** Minimum readable baseline scale for inline Mermaid/Flow diagrams so dense charts never become ant-sized text. */
export const MIN_INLINE_DIAGRAM_SCALE = 0.72;
export const LIGHTBOX_VIEWPORT_RATIO = 0.92;
export const LIGHTBOX_TOOLBAR_HEIGHT = 40;
const LIGHTBOX_CANVAS_PADDING = 28;

export function clampCanvasZoom(z: number): number {
  if (!Number.isFinite(z)) return 1;
  return Math.max(
    INLINE_CANVAS_MIN_ZOOM,
    Math.min(INLINE_CANVAS_MAX_ZOOM, Math.round(z * 100) / 100),
  );
}

/** Smooth exponential wheel zoom curve supporting both mouse wheel lines and trackpad points. */
export function stepCanvasWheelZoom(
  current: number,
  wheelDeltaY: number,
  deltaMode: "points" | "lines" = "lines",
): number {
  if (!Number.isFinite(wheelDeltaY) || Math.abs(wheelDeltaY) < 0.01) {
    return clampCanvasZoom(current);
  }
  const factor =
    deltaMode === "points"
      ? Math.pow(1.0032, -wheelDeltaY)
      : Math.pow(1.14, -Math.max(-6, Math.min(6, wheelDeltaY)));
  return clampCanvasZoom(current * factor);
}

/** Computes ~92% viewport dimensions for the fullscreen diagram lightbox viewer. */
export function computeLightboxDimensions(win: { width: number; height: number }): {
  width: number;
  height: number;
  viewportHeight: number;
} {
  const w = win.width > 0 ? win.width : 1440;
  const h = win.height > 0 ? win.height : 900;
  const width = Math.max(360, Math.round(w * LIGHTBOX_VIEWPORT_RATIO));
  const height = Math.max(300, Math.round(h * LIGHTBOX_VIEWPORT_RATIO));
  const viewportHeight = Math.max(200, height - LIGHTBOX_TOOLBAR_HEIGHT);
  return { width, height, viewportHeight };
}

/** Computes the ideal "Fit to Viewport" logical zoom scale (`scaleMode: "actual"`) for the lightbox. */
export function computeLightboxFitZoom(
  viewBox: { width: number; height: number },
  viewport: { width: number; height: number },
  padding = LIGHTBOX_CANVAS_PADDING,
): number {
  const availW = Math.max(1, viewport.width - padding * 2);
  const availH = Math.max(1, viewport.height - padding * 2);
  const rawFit = Math.min(
    availW / Math.max(1, viewBox.width),
    availH / Math.max(1, viewBox.height),
  );
  // Avoid over-magnifying small diagrams beyond 150% on initial fit while keeping full charts visible
  return clampCanvasZoom(Math.min(1.5, rawFit));
}

function readSafeWindowSize(): { width: number; height: number } {
  try {
    const ws = windowSize();
    if (ws && ws.width > 0 && ws.height > 0) return ws;
  } catch {
    // Headless unit tests calling pure helpers without a mounted window fall back cleanly
  }
  return { width: 1440, height: 900 };
}

export function computeCanvasHeight(
  doc: SvgDocument,
  fullscreen: boolean,
  viewport?: { width: number; height: number },
): number {
  if (fullscreen) {
    return computeLightboxDimensions(viewport ?? readSafeWindowSize()).viewportHeight;
  }
  const aspect = doc.viewBox.height / Math.max(1, doc.viewBox.width);
  const ideal = Math.round(Math.max(240, Math.min(520, 740 * aspect + 32)));
  return ideal;
}

export function InlineCanvasCard(props: InlineCanvasCardProps) {
  const parentSlot = SlidingSlotActiveContext();
  const viewMode = signal<"graphic" | "source">("graphic");

  // Inline viewport transform state
  const zoom = signal<number>(1);
  const panX = signal<number>(0);
  const panY = signal<number>(0);
  const inlineDragging = signal<boolean>(false);

  // Fullscreen lightbox independent transform state (~92% viewport viewer)
  const fullscreen = signal<boolean>(false);
  const lbZoom = signal<number>(1);
  const lbPanX = signal<number>(0);
  const lbPanY = signal<number>(0);
  const lbDragging = signal<boolean>(false);
  const lbMeasuredSize = signal<{ width: number; height: number } | null>(null);

  const copied = signal<boolean>(false);

  let copyTimer: ReturnType<typeof setTimeout> | null = null;
  let lastTapAt = 0;
  let lastLbTapAt = 0;
  let lastMeasuredGraphicHeight = 0;
  let lbRootRef: ViewRef | null = null;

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

  const isVectorKind = props.kind !== "anna-ui";
  const isDiagramKind = props.kind === "mermaid" || props.kind === "flow";

  /**
   * True when the fenced block is still actively streaming without a closing fence.
   * For vector/diagram blocks, we defer layout compilation until the closing fence arrives so
   * card height & zoom never oscillate token-by-token during streaming.
   */
  const isStreamingUnclosed = () =>
    props.unclosed !== undefined ? Boolean(props.unclosed) : Boolean(props.streaming);

  const vectorParsed = computed(() => {
    if (!isVectorKind) return null;
    if (isStreamingUnclosed()) return null;
    if (props.kind === "svg") {
      const res = parseSvgDocument(props.code);
      return {
        ok: res.ok,
        doc: res.doc,
        title: undefined as string | undefined,
        error: res.error,
      };
    }
    const res = compileDiagramToSvg(props.kind === "flow" ? "flow" : "mermaid", props.code);
    return {
      ok: res.ok,
      doc: res.doc,
      title: res.title,
      error: res.error,
    };
  });

  const uiParsed = computed(() => {
    if (props.kind !== "anna-ui") return null;
    return parseUiPreviewSpec(props.code, Boolean(props.streaming));
  });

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

  const lightboxDims = () => computeLightboxDimensions(windowSize());

  const fitLightboxToViewport = () => {
    const vp = untracked(vectorParsed);
    const dims = lightboxDims();
    const measured = untracked(lbMeasuredSize);
    const viewSize = measured ?? { width: dims.width, height: dims.viewportHeight };
    if (vp?.ok && vp.doc) {
      lbZoom.set(computeLightboxFitZoom(vp.doc.viewBox, viewSize, LIGHTBOX_CANVAS_PADDING));
    } else {
      lbZoom.set(1);
    }
    lbPanX.set(0);
    lbPanY.set(0);
  };

  const openFullscreen = () => {
    lbDragging.set(false);
    fitLightboxToViewport();
    fullscreen.set(true);
    queueMicrotask(() => lbRootRef?.focus());
  };

  const closeFullscreen = () => {
    lbDragging.set(false);
    fullscreen.set(false);
  };

  // Global Escape binding while lightbox is open so Esc always closes regardless of focus
  effect(() => {
    if (!fullscreen()) return;
    const unbind = keymap.bind({
      escape: () => closeFullscreen(),
    });
    cleanup(() => {
      unbind();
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

  const resetTransform = (isFullscreen: boolean) => {
    if (isFullscreen) {
      lbZoom.set(1);
      lbPanX.set(0);
      lbPanY.set(0);
    } else {
      zoom.set(1);
      panX.set(0);
      panY.set(0);
    }
  };

  const handleZoomStep = (delta: number, isFullscreen: boolean) => {
    if (isFullscreen) {
      lbZoom.update((z) => clampCanvasZoom(z + delta));
    } else {
      zoom.update((z) => clampCanvasZoom(z + delta));
    }
  };

  /** Smooth pointer-anchored wheel zoom inside the fullscreen lightbox only (never hijacks chat scroll). */
  const handleLightboxWheel = (e: WheelEvent) => {
    if (!isVectorKind) return;
    const dy = e.delta?.y ?? 0;
    if (Math.abs(dy) < 0.01) return;
    const prevZ = untracked(lbZoom);
    const nextZ = stepCanvasWheelZoom(prevZ, dy, e.deltaMode);
    if (nextZ === prevZ) return;

    const dims = lightboxDims();
    const measured = untracked(lbMeasuredSize);
    const vw = measured?.width ?? dims.width;
    const vh = measured?.height ?? dims.viewportHeight;
    const px = e.position?.x ?? vw / 2;
    const py = e.position?.y ?? vh / 2;
    const dx = px - vw / 2;
    const dyCenter = py - vh / 2;
    const ratio = nextZ / prevZ;
    const prevPanX = untracked(lbPanX);
    const prevPanY = untracked(lbPanY);

    lbZoom.set(nextZ);
    lbPanX.set(Math.round(dx - (dx - prevPanX) * ratio));
    lbPanY.set(Math.round(dyCenter - (dyCenter - prevPanY) * ratio));
  };

  const handleLightboxPinch = (e: PinchEvent) => {
    if (!isVectorKind) return;
    if (!Number.isFinite(e.delta) || e.delta === 0) return;
    lbZoom.update((cur) => clampCanvasZoom(cur * (1 + e.delta)));
  };

  const handleViewportTap = (isFullscreen: boolean) => {
    const now = Date.now();
    if (isFullscreen) {
      if (now - lastLbTapAt < 280) {
        fitLightboxToViewport();
        lastLbTapAt = 0;
      } else {
        lastLbTapAt = now;
      }
      return;
    }
    if (now - lastTapAt < 280) {
      resetTransform(false);
      lastTapAt = 0;
    } else {
      lastTapAt = now;
    }
  };

  let inlinePanStartX = 0;
  let inlinePanStartY = 0;
  const inlinePanHandlers = PanResponder.create({
    onStartShouldSetPanResponder: () => isVectorKind,
    onStartShouldSetPanResponderCapture: () => isVectorKind,
    onMoveShouldSetPanResponder: (_e, g) => isVectorKind && (Math.abs(g.dx) > 2 || Math.abs(g.dy) > 2),
    onMoveShouldSetPanResponderCapture: (_e, g) =>
      isVectorKind && (Math.abs(g.dx) > 2 || Math.abs(g.dy) > 2),
    onShouldBlockNativeResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => {
      inlinePanStartX = untracked(panX);
      inlinePanStartY = untracked(panY);
      inlineDragging.set(true);
    },
    onPanResponderMove: (_e, g) => {
      panX.set(Math.round(inlinePanStartX + g.dx));
      panY.set(Math.round(inlinePanStartY + g.dy));
    },
    onPanResponderRelease: (_e, g) => {
      inlineDragging.set(false);
      if (Math.abs(g.dx) <= 4 && Math.abs(g.dy) <= 4) {
        handleViewportTap(false);
      }
    },
    onPanResponderTerminate: () => {
      inlineDragging.set(false);
    },
  }).panHandlers;

  let lbPanStartX = 0;
  let lbPanStartY = 0;
  const lightboxPanHandlers = PanResponder.create({
    onStartShouldSetPanResponder: () => isVectorKind,
    onStartShouldSetPanResponderCapture: () => isVectorKind,
    onMoveShouldSetPanResponder: (_e, g) => isVectorKind && (Math.abs(g.dx) > 1 || Math.abs(g.dy) > 1),
    onMoveShouldSetPanResponderCapture: (_e, g) =>
      isVectorKind && (Math.abs(g.dx) > 1 || Math.abs(g.dy) > 1),
    onShouldBlockNativeResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => {
      lbPanStartX = untracked(lbPanX);
      lbPanStartY = untracked(lbPanY);
      lbDragging.set(true);
    },
    onPanResponderMove: (_e, g) => {
      lbPanX.set(Math.round(lbPanStartX + g.dx));
      lbPanY.set(Math.round(lbPanStartY + g.dy));
    },
    onPanResponderRelease: (_e, g) => {
      lbDragging.set(false);
      if (Math.abs(g.dx) <= 4 && Math.abs(g.dy) <= 4) {
        handleViewportTap(true);
      }
    },
    onPanResponderTerminate: () => {
      lbDragging.set(false);
    },
  }).panHandlers;

  const resolveSourceViewportHeight = (isFullscreen: boolean): number => {
    if (isFullscreen) return lightboxDims().viewportHeight;
    if (isVectorKind && isStreamingUnclosed()) {
      return STREAMING_STABLE_BODY_HEIGHT;
    }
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
    return STREAMING_STABLE_BODY_HEIGHT;
  };

  const renderSourceBlock = (isFullscreen: boolean, errorBanner?: string) => (
    <View
      testID={isFullscreen ? "inline-canvas-lb-source-view" : "inline-canvas-source-view"}
      style={{
        width: "100%",
        ...(isFullscreen ? { flex: 1, minHeight: 0 } : { height: resolveSourceViewportHeight(false) }),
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

  const renderStreamingPlaceholder = (isFullscreen: boolean) => {
    if (!isVectorKind) {
      return (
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
    }

    const lineCount = props.code ? props.code.replace(/\r\n/g, "\n").split("\n").length : 0;
    const p = props.palette();
    return (
      <View
        testID="inline-canvas-streaming-placeholder"
        style={{
          width: "100%",
          ...(isFullscreen ? { flex: 1, minHeight: 0 } : { height: STREAMING_STABLE_BODY_HEIGHT }),
          flexDirection: "column",
          backgroundColor: p.bgBase,
          overflow: "hidden",
        }}
      >
        <View
          style={{
            flexShrink: 0,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            paddingHorizontal: 12,
            paddingVertical: 6,
            backgroundColor: p.bgSurface,
            borderBottomWidth: 1,
            borderBottomColor: p.lineSubtle,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
            <SolarIcon name="refresh" size={12} color={p.accentText} />
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(11.5),
                color: p.textSecondary,
                numberOfLines: 1,
              }}
            >
              {t(props.locale(), "canvas.streamingDiagram")}
            </Text>
          </View>
          <Text
            style={{
              fontFamily: FONT_MONO,
              fontSize: fs(10.5),
              color: p.textMuted,
              fontVariant: ["tabular-nums"],
              flexShrink: 0,
            }}
          >
            {`${lineCount}L`}
          </Text>
        </View>
        <Scroll
          {...glideScroll()}
          testID="inline-canvas-streaming-source-scroll"
          style={{ flex: 1, minHeight: 0, width: "100%" }}
          contentStyle={{ paddingHorizontal: 12, paddingVertical: 8 }}
        >
          <Text
            style={{
              fontFamily: FONT_MONO,
              fontSize: fs(11.5),
              lineHeight: lh(17),
              color: p.textMuted,
            }}
          >
            {props.code || "..."}
          </Text>
        </Scroll>
      </View>
    );
  };

  const renderGraphicBody = (isFullscreen: boolean) => {
    if (props.kind === "anna-ui") {
      const parsed = uiParsed();
      if (!parsed || parsed.status === "streaming") {
        return renderStreamingPlaceholder(isFullscreen);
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
          style={{ width: "100%", ...(isFullscreen ? { flex: 1, minHeight: 0 } : {}) }}
        >
          <UiPreviewRenderer spec={() => spec} palette={props.palette} fullscreen={isFullscreen} />
        </View>
      );
    }

    if (isStreamingUnclosed()) {
      return renderStreamingPlaceholder(isFullscreen);
    }

    const vp = vectorParsed();
    if (!vp || !vp.ok || !vp.doc) {
      if (props.streaming) {
        return renderStreamingPlaceholder(isFullscreen);
      }
      return renderSourceBlock(isFullscreen, vp?.error);
    }

    const doc = vp.doc;
    const inlineHeight = computeCanvasHeight(doc, false);

    return (
      <View
        {...(isFullscreen ? lightboxPanHandlers : inlinePanHandlers)}
        testID={isFullscreen ? "inline-canvas-lightbox-viewport" : "inline-canvas-viewport"}
        accessibilityValue={{
          text: `${isFullscreen ? lbPanX() : panX()},${isFullscreen ? lbPanY() : panY()}`,
        }}
        onWheel={isFullscreen ? handleLightboxWheel : undefined}
        onPinch={isFullscreen ? handleLightboxPinch : undefined}
        onLayout={
          isFullscreen
            ? (e) => {
                const w = Math.round(e?.bounds?.size?.width ?? 0);
                const h = Math.round(e?.bounds?.size?.height ?? 0);
                if (w > 0 && h > 0) {
                  const prev = untracked(lbMeasuredSize);
                  if (!prev || prev.width !== w || prev.height !== h) {
                    lbMeasuredSize.set({ width: w, height: h });
                  }
                }
              }
            : undefined
        }
        style={{
          width: "100%",
          ...(isFullscreen ? { flex: 1, minHeight: 0 } : { height: inlineHeight }),
          backgroundColor: props.palette().bgBase,
          overflow: "hidden",
          cursor: (isFullscreen ? lbDragging() : inlineDragging()) ? "grabbing" : "grab",
          userSelect: "none",
          position: "relative",
        }}
      >
        <Canvas
          testID={isFullscreen ? "inline-canvas-lightbox-surface" : "inline-canvas-surface"}
          style={{
            width: "100%",
            ...(isFullscreen ? { flex: 1, height: "100%" } : { height: inlineHeight }),
            userSelect: "none",
            pointerEvents: "none",
          }}
          draw={(cx: CanvasRenderingContext2D, size: CanvasSize) => {
            drawSvgDocument(cx, size, doc, props.palette(), {
              zoom: isFullscreen ? lbZoom() : zoom(),
              panX: isFullscreen ? lbPanX() : panX(),
              panY: isFullscreen ? lbPanY() : panY(),
              padding: isFullscreen ? LIGHTBOX_CANVAS_PADDING : 14,
              scaleMode: isFullscreen ? "actual" : "fit",
              minFitScale: !isFullscreen && isDiagramKind ? MIN_INLINE_DIAGRAM_SCALE : undefined,
              alignOverflow: !isFullscreen && isDiagramKind ? "top-center" : "center",
              phase: hasAnimation() ? phase : null,
              reducedMotion: isAppMotionReduced(),
            });
          }}
        />
        <If when={isFullscreen}>
          <View
            testID="inline-canvas-lightbox-hud"
            style={{
              position: "absolute",
              bottom: 14,
              right: 16,
              paddingHorizontal: 10,
              paddingVertical: 4,
              borderRadius: props.palette().radius.sm,
              backgroundColor: props.palette().bgHeader,
              borderWidth: 1,
              borderColor: props.palette().lineSubtle,
              pointerEvents: "none",
            }}
          >
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(11),
                color: props.palette().textMuted,
              }}
            >
              {t(props.locale(), "canvas.lightboxHint")}
            </Text>
          </View>
        </If>
      </View>
    );
  };

  const renderToolbar = (isFullscreen: boolean) => {
    const p = () => props.palette();
    const loc = () => props.locale();
    const showZoom = () =>
      isVectorKind &&
      !isStreamingUnclosed() &&
      viewMode() === "graphic" &&
      Boolean(vectorParsed()?.ok);
    const activeZoom = () => (isFullscreen ? lbZoom() : zoom());

    return (
      <View
        style={{
          flexShrink: 0,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          paddingHorizontal: isFullscreen ? 14 : 10,
          paddingVertical: isFullscreen ? 7 : 5,
          borderTopLeftRadius: Math.max(0, (isFullscreen ? p().radius.lg : p().radius.md) - 1),
          borderTopRightRadius: Math.max(0, (isFullscreen ? p().radius.lg : p().radius.md) - 1),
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

        {/* Right: Mode Toggle + Zoom + Fit + Copy + Fullscreen */}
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

          {/* Zoom Controls (- / 100% / +) + Fit-to-Viewport in Fullscreen */}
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
                onPress={() => handleZoomStep(-ZOOM_STEP, isFullscreen)}
                hoverStyle={{ backgroundColor: p().bgHover }}
                style={{ ...HOVER_TRANSITION, paddingHorizontal: 6, paddingVertical: 2, cursor: "pointer" }}
              >
                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: p().textSecondary }}>-</Text>
              </View>
              <View
                role="button"
                testID={isFullscreen ? "inline-canvas-lb-zoom-reset" : "inline-canvas-zoom-reset"}
                accessibilityLabel={t(loc(), "canvas.zoomReset")}
                onPress={() => resetTransform(isFullscreen)}
                hoverStyle={{ backgroundColor: p().bgHover }}
                style={{ ...HOVER_TRANSITION, paddingHorizontal: 6, paddingVertical: 2, cursor: "pointer" }}
              >
                <Text
                  testID={isFullscreen ? "inline-canvas-lb-zoom-label" : "inline-canvas-zoom-label"}
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(10.5),
                    color: p().textPrimary,
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {`${Math.round(activeZoom() * 100)}%`}
                </Text>
              </View>
              <View
                role="button"
                testID={isFullscreen ? "inline-canvas-lb-zoom-in" : "inline-canvas-zoom-in"}
                accessibilityLabel={t(loc(), "canvas.zoomIn")}
                onPress={() => handleZoomStep(ZOOM_STEP, isFullscreen)}
                hoverStyle={{ backgroundColor: p().bgHover }}
                style={{ ...HOVER_TRANSITION, paddingHorizontal: 6, paddingVertical: 2, cursor: "pointer" }}
              >
                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: p().textSecondary }}>+</Text>
              </View>
            </View>
          </If>

          <If when={isFullscreen && showZoom()}>
            <View
              role="button"
              testID="inline-canvas-lb-zoom-fit"
              accessibilityLabel={t(loc(), "canvas.fitView")}
              onPress={fitLightboxToViewport}
              hoverStyle={{ backgroundColor: p().bgHover }}
              style={{
                ...HOVER_TRANSITION,
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 7,
                paddingVertical: 2,
                borderRadius: p().radius.sm,
                borderWidth: 1,
                borderColor: p().lineSubtle,
                backgroundColor: p().bgInput,
                cursor: "pointer",
              }}
            >
              <SolarIcon name="maximize" size={11} color={p().textSecondary} />
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: p().textSecondary }}>
                {t(loc(), "canvas.fitView")}
              </Text>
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
            onPress={() => (isFullscreen ? closeFullscreen() : openFullscreen())}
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

      {/* Fullscreen ~92% Viewport Lightbox Overlay */}
      <If when={fullscreen()}>
        <Overlay
          onCancel={closeFullscreen}
          onPressOutside={closeFullscreen}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: props.palette().bgBackdrop,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <View
            ref={(el) => {
              lbRootRef = el;
              if (el) queueMicrotask(() => el.focus());
            }}
            testID="inline-canvas-lightbox"
            focusable
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                closeFullscreen();
              } else if (e.key === "0") {
                resetTransform(true);
              } else if (e.key === "+" || e.key === "=") {
                handleZoomStep(ZOOM_STEP, true);
              } else if (e.key === "-") {
                handleZoomStep(-ZOOM_STEP, true);
              } else if (e.key === "f" || e.key === "F") {
                fitLightboxToViewport();
              }
            }}
            style={{
              width: lightboxDims().width,
              height: lightboxDims().height,
              flexDirection: "column",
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
