import { cleanup, effect, Image, keymap, signal, Text, View, windowSize } from "nsh";
import type { ContextMenuEvent, ImageAsset, PinchEvent, PixelSize, ViewRef, WheelEvent } from "nsh";
import { Dialog } from "nsh/base";
import { resolveLocalImageSrc } from "../client/localFs";
import type { ImageLightboxItem } from "../client/types";
import { t, type Locale } from "../i18n";
import { HOVER_TRANSITION } from "../theme/motion";
import { floatingSurfaceStyle, FONT_MONO, FONT_SANS, type NordPalette, fs } from "../theme/nord";
import { clampContextMenuPosition } from "./ContextMenu";
import { SolarIcon } from "./Icons";

export const LIGHTBOX_MIN_ZOOM = 0.5;
export const LIGHTBOX_MAX_ZOOM = 5.0;

/** Clamps lightbox zoom scale strictly to `[0.5, 5.0]` rounded to 2 decimals. */
export function clampLightboxZoom(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  const clamped = Math.max(LIGHTBOX_MIN_ZOOM, Math.min(LIGHTBOX_MAX_ZOOM, scale));
  return Math.round(clamped * 100) / 100;
}

/**
 * Computes the next zoom scale from a mouse wheel event:
 * - Negative `deltaY` (wheel up) zooms in; positive `deltaY` (wheel down) zooms out.
 * - Supports both discrete mouse wheel `"lines"` and fine touchpad `"points"`.
 */
export function stepLightboxZoom(
  current: number,
  wheelDeltaY: number,
  deltaMode: "points" | "lines" = "lines",
): number {
  if (!Number.isFinite(wheelDeltaY) || wheelDeltaY === 0) return clampLightboxZoom(current);
  const factor =
    deltaMode === "points"
      ? Math.pow(1.0035, -wheelDeltaY)
      : Math.pow(1.14, -Math.max(-6, Math.min(6, wheelDeltaY)));
  return clampLightboxZoom(current * factor);
}

export interface ImageLightboxProps {
  image: () => ImageLightboxItem | null;
  palette: () => NordPalette;
  locale: () => Locale;
  onClose: () => void;
  /** Optional fallback resolver (e.g. daemon RPC / local fs dataUrl) when direct `<Image>` load fails. */
  onResolveFallback?: (path: string) => Promise<string | null>;
  /** Optional callback triggered by right-clicking the preview image and choosing "Send to Chat". */
  onSendToChat?: (item: ImageLightboxItem) => void;
  /** Optional same-conversation gallery list (navigation arrows & counter render only when length > 1). */
  gallery?: () => readonly ImageLightboxItem[];
  /** Optional 0-based active index inside `gallery`. */
  index?: () => number;
  /** Optional callback invoked on prev/next arrow click or `ArrowLeft`/`ArrowRight` key press. */
  onNavigate?: (delta: -1 | 1) => void;
}

/**
 * Borderless fullscreen floating image lightbox:
 * - Soft dark backdrop with native fade in/out (`Dialog animation="fade"`).
 * - Mouse wheel & trackpad pinch zoom (`0.5x`–`5.0x`).
 * - Click outside the image or press `Esc` to dismiss.
 */
export function ImageLightbox(props: ImageLightboxProps) {
  const zoom = signal(1);
  const naturalSize = signal<PixelSize | null>(null);
  const fallbackSrc = signal<string | null>(null);
  const fallbackTried = signal(false);
  const loadFailed = signal(false);
  const contextMenuPos = signal<{ x: number; y: number } | null>(null);
  let backdropRef: ViewRef | null = null;

  // Reset zoom & load state whenever a new image opens, and focus backdrop so ArrowLeft/ArrowRight work immediately
  effect(() => {
    const cur = props.image();
    zoom.set(1);
    naturalSize.set(null);
    fallbackSrc.set(null);
    fallbackTried.set(false);
    loadFailed.set(false);
    contextMenuPos.set(null);
    if (cur) {
      queueMicrotask(() => backdropRef?.focus());
    }
  });

  const stageSize = () => {
    const ws = windowSize();
    const w = ws.width || 1440;
    const h = ws.height || 900;
    return {
      width: Math.max(240, Math.round(w * 0.82)),
      height: Math.max(200, Math.round(h * 0.82)),
    };
  };

  /** Fits the stage tightly to the image's natural aspect ratio once decoded so clicking outside the image closes. */
  const fittedSize = () => {
    const box = stageSize();
    const nat = naturalSize();
    if (!nat || nat.width <= 0 || nat.height <= 0) {
      return box;
    }
    const scale = Math.min(box.width / nat.width, box.height / nat.height, 1);
    return {
      width: Math.max(48, Math.round(nat.width * scale)),
      height: Math.max(48, Math.round(nat.height * scale)),
    };
  };

  const resolveDisplaySrc = (item: ImageLightboxItem): string | ImageAsset => {
    const fb = fallbackSrc();
    if (fb) return fb;
    return typeof item.src === "string" ? resolveLocalImageSrc(item.src) : item.src;
  };

  const handleImageError = (item: ImageLightboxItem) => {
    const localPath = item.path?.trim();
    if (localPath && !fallbackTried() && props.onResolveFallback) {
      fallbackTried.set(true);
      void props.onResolveFallback(localPath).then((resolved) => {
        const cur = props.image();
        if (!cur || cur.path !== item.path) return;
        if (resolved) {
          fallbackSrc.set(resolved);
          loadFailed.set(false);
        } else {
          loadFailed.set(true);
        }
      });
      return;
    }
    loadFailed.set(true);
  };

  const handleWheel = (e: WheelEvent) => {
    if (contextMenuPos()) contextMenuPos.set(null);
    zoom.update((cur) => stepLightboxZoom(cur, e.delta.y, e.deltaMode));
  };

  const handlePinch = (e: PinchEvent) => {
    if (contextMenuPos()) contextMenuPos.set(null);
    if (!Number.isFinite(e.delta) || e.delta === 0) return;
    zoom.update((cur) => clampLightboxZoom(cur * (1 + e.delta)));
  };

  const canSendImageToChat = (item: ImageLightboxItem) =>
    Boolean(props.onSendToChat && (item.path?.trim() || typeof item.src === "string"));

  const handleImageContextMenu = (e: ContextMenuEvent, item: ImageLightboxItem) => {
    if (!canSendImageToChat(item)) return;
    contextMenuPos.set({ x: e.pagePosition.x, y: e.pagePosition.y });
  };

  const menuPos = () => {
    const pos = contextMenuPos();
    if (!pos) return { left: 0, top: 0, width: 220 };
    return clampContextMenuPosition(
      pos,
      [
        {
          testID: "ctx-img-send-to-chat",
          label: t(props.locale(), "md.ctxSendImageToChat"),
          icon: "send",
          onSelect: () => {},
        },
      ],
      windowSize(),
      fs(13),
    );
  };

  const galleryList = () => props.gallery?.() ?? [];
  const galleryIdx = () => props.index?.() ?? -1;
  const hasGallery = () => galleryList().length > 1 && galleryIdx() >= 0;
  const canPrev = () => hasGallery() && galleryIdx() > 0;
  const canNext = () => hasGallery() && galleryIdx() < galleryList().length - 1;

  const navigate = (delta: -1 | 1) => {
    if (!hasGallery()) return;
    if (delta === -1 && !canPrev()) return;
    if (delta === 1 && !canNext()) return;
    if (contextMenuPos()) contextMenuPos.set(null);
    props.onNavigate?.(delta);
  };

  // Bind global left/right arrows while Lightbox is open so ←/→ works regardless of focus
  effect(() => {
    if (!props.image()) return;
    const unbind = keymap.bind({
      left: () => navigate(-1),
      right: () => navigate(1),
    });
    cleanup(() => {
      unbind();
    });
  });

  return (
    <If when={props.image()}>
      {(img) => (
        <Dialog
          testID="image-lightbox-dialog"
          animation="fade"
          onCancel={props.onClose}
          backdropStyle={{ backgroundColor: "rgba(10, 13, 18, 0.82)" }}
          style={{
            position: "absolute",
            top: 0,
            right: 0,
            bottom: 0,
            left: 0,
            width: "100%",
            height: "100%",
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: "transparent",
          }}
        >
          <View
            ref={(el) => {
              backdropRef = el;
              if (el) queueMicrotask(() => el.focus());
            }}
            testID="image-lightbox-backdrop"
            accessibilityLabel={t(props.locale(), "lightbox.closeA11y")}
            focusable
            onPress={() => {
              if (contextMenuPos()) {
                contextMenuPos.set(null);
                return;
              }
              props.onClose();
            }}
            onWheel={handleWheel}
            onPinch={handlePinch}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                if (contextMenuPos()) {
                  contextMenuPos.set(null);
                } else {
                  props.onClose();
                }
              } else if (e.key === "ArrowLeft") {
                navigate(-1);
              } else if (e.key === "ArrowRight") {
                navigate(1);
              } else if (e.key === "0") {
                zoom.set(1);
              }
            }}
            style={{
              width: "100%",
              height: "100%",
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: "transparent",
              overflow: "hidden",
              cursor: "zoom-out",
            }}
          >
            {/* Borderless floating image stage — absorbs clicks on the image itself */}
            <View
              testID="image-lightbox-stage"
              onPress={() => {
                // Keep lightbox open when pressing directly on the image; dismiss context menu if open
                if (contextMenuPos()) contextMenuPos.set(null);
              }}
              onContextMenu={(e) => handleImageContextMenu(e, img())}
              onWheel={handleWheel}
              onPinch={handlePinch}
              style={{
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: "transparent",
                borderWidth: 0,
                transform: [{ scale: zoom() }],
                cursor: "default",
              }}
            >
              <If
                when={!loadFailed()}
                else={
                  <View
                    testID="image-lightbox-error"
                    style={{
                      paddingHorizontal: 18,
                      paddingVertical: 12,
                      backgroundColor: "rgba(20, 24, 32, 0.86)",
                      borderRadius: props.palette().radius.md,
                      alignItems: "center",
                      gap: 4,
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(12),
                        fontWeight: "700",
                        color: "#ECEFF4",
                      }}
                    >
                      {img().name}
                    </Text>
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(12),
                        color: "rgba(236, 239, 244, 0.72)",
                      }}
                    >
                      {t(props.locale(), "md.imageLoadError")}
                    </Text>
                  </View>
                }
              >
                <Image
                  testID="image-lightbox-img"
                  src={resolveDisplaySrc(img())}
                  accessibilityLabel={img().name}
                  onLoad={(e) => {
                    loadFailed.set(false);
                    if (e.size.width > 0 && e.size.height > 0) {
                      naturalSize.set(e.size);
                    }
                  }}
                  onError={() => handleImageError(img())}
                  style={{
                    width: fittedSize().width,
                    height: fittedSize().height,
                    objectFit: "contain",
                  }}
                />
              </If>
            </View>

            {/* Same-conversation multi-image navigation arrows (hidden for single image) */}
            <If when={hasGallery()}>
              <View
                role="button"
                testID="image-lightbox-prev-btn"
                accessibilityLabel={t(props.locale(), "lightbox.prevA11y")}
                accessibilityState={{ disabled: !canPrev() }}
                onPress={() => navigate(-1)}
                hoverStyle={canPrev() ? { backgroundColor: "rgba(30, 35, 44, 0.84)" } : undefined}
                style={{
                  ...HOVER_TRANSITION,
                  position: "absolute",
                  left: 20,
                  width: 40,
                  height: 40,
                  borderRadius: props.palette().radius.pill || props.palette().radius.md,
                  borderWidth: 1,
                  borderColor: "rgba(236, 239, 244, 0.16)",
                  backgroundColor: "rgba(15, 18, 24, 0.56)",
                  alignItems: "center",
                  justifyContent: "center",
                  opacity: canPrev() ? 1 : 0.3,
                  cursor: canPrev() ? "pointer" : "default",
                  zIndex: 20,
                }}
              >
                <View style={{ rotate: "180deg", alignItems: "center", justifyContent: "center" }}>
                  <SolarIcon name="chevron-right" size={18} color="#ECEFF4" />
                </View>
              </View>
              <View
                role="button"
                testID="image-lightbox-next-btn"
                accessibilityLabel={t(props.locale(), "lightbox.nextA11y")}
                accessibilityState={{ disabled: !canNext() }}
                onPress={() => navigate(1)}
                hoverStyle={canNext() ? { backgroundColor: "rgba(30, 35, 44, 0.84)" } : undefined}
                style={{
                  ...HOVER_TRANSITION,
                  position: "absolute",
                  right: 20,
                  width: 40,
                  height: 40,
                  borderRadius: props.palette().radius.pill || props.palette().radius.md,
                  borderWidth: 1,
                  borderColor: "rgba(236, 239, 244, 0.16)",
                  backgroundColor: "rgba(15, 18, 24, 0.56)",
                  alignItems: "center",
                  justifyContent: "center",
                  opacity: canNext() ? 1 : 0.3,
                  cursor: canNext() ? "pointer" : "default",
                  zIndex: 20,
                }}
              >
                <SolarIcon name="chevron-right" size={18} color="#ECEFF4" />
              </View>
            </If>

            {/* Unobtrusive floating zoom readout & hint at bottom center */}
            <View
              testID="image-lightbox-hud"
              style={{
                position: "absolute",
                bottom: 20,
                flexDirection: "row",
                alignItems: "center",
                gap: 10,
                paddingHorizontal: 12,
                paddingVertical: 5,
                backgroundColor: "rgba(15, 18, 24, 0.62)",
                borderRadius: props.palette().radius.pill || props.palette().radius.md,
                pointerEvents: "none",
              }}
            >
              <If when={hasGallery()}>
                <Text
                  testID="image-lightbox-counter-label"
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(12),
                    fontWeight: "700",
                    color: "#ECEFF4",
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {`${galleryIdx() + 1} / ${galleryList().length}`}
                </Text>
              </If>
              <Text
                testID="image-lightbox-zoom-label"
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(12),
                  fontWeight: "700",
                  color: "#ECEFF4",
                  fontVariant: ["tabular-nums"],
                }}
              >
                {`${Math.round(zoom() * 100)}%`}
              </Text>
              <If when={Boolean(img().name)}>
                <Text
                  testID="image-lightbox-name-label"
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(12),
                    color: "rgba(236, 239, 244, 0.9)",
                    maxWidth: 320,
                    numberOfLines: 1,
                  }}
                >
                  {img().name}
                </Text>
              </If>
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(12),
                  color: "rgba(236, 239, 244, 0.78)",
                }}
              >
                {t(props.locale(), hasGallery() ? "lightbox.hintGallery" : "lightbox.hint")}
              </Text>
            </View>

            {/* In-dialog floating context menu (renders above Dialog top-layer) */}
            <If when={Boolean(contextMenuPos())}>
              <View
                role="menu"
                testID="image-lightbox-context-menu"
                onPress={() => {
                  // Absorb press inside menu box so backdrop does not dismiss lightbox
                }}
                style={{
                  ...floatingSurfaceStyle(props.palette()),
                  position: "absolute",
                  left: menuPos().left,
                  top: menuPos().top,
                  minWidth: 168,
                  borderRadius: props.palette().radius.md,
                  paddingVertical: 0,
                  zIndex: 1000,
                }}
              >
                <View
                  role="menuitem"
                  testID="ctx-img-send-to-chat"
                  onPress={() => {
                    contextMenuPos.set(null);
                    props.onSendToChat?.(img());
                  }}
                  hoverStyle={{ backgroundColor: props.palette().bgHover }}
                  style={{
                    ...HOVER_TRANSITION,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                    borderRadius: Math.max(0, props.palette().radius.md - 1),
                    cursor: "pointer",
                  }}
                >
                  <SolarIcon name="send" size={13} color={props.palette().textPrimary} />
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(12),
                      fontWeight: "500",
                      color: props.palette().textPrimary,
                    }}
                  >
                    {t(props.locale(), "md.ctxSendImageToChat")}
                  </Text>
                </View>
              </View>
            </If>
          </View>
        </Dialog>
      )}
    </If>
  );
}
