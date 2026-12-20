import {
  batch,
  cleanup,
  createAnimatedValue,
  effect,
  PanResponder,
  signal,
  untracked,
  View,
} from "nsh";
import type { JSX } from "nsh";
import { isAppMotionReduced, PANE_GLIDE_DURATION_MS } from "../theme/motion";
import { LAYOUT_SPACE, type NordPalette } from "../theme/nord";

const PANE_SLIDE_EASING: [number, number, number, number] = [0.2, 0, 0, 1];
const PANE_SLIDE_OFFSET_PX = 28;

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function isMotionReduced(): boolean {
  return isAppMotionReduced();
}

export interface SlideSidePaneProps {
  /** Reactive open state: `true` expands flush against the center pane, `false` slides cleanly closed. */
  open: () => boolean;
  /** Reactive target width (px) when fully open; inner pane stays pinned to this width during glide. */
  width: () => number;
  /** Minimum user-resizable width (px). */
  minWidth?: number;
  /** Maximum user-resizable width (px), or reactive accessor for live window resizes. */
  maxWidth?: number | (() => number);
  /** Called during left-edge drag resize with the clamped new width (px). */
  onResize?: (nextWidth: number) => void;
  /** Called on double-clicking the resize handle to reset to default width/ratio. */
  onReset?: () => void;
  /** Nord palette for the hover/drag indicator pill. */
  palette: () => NordPalette;
  /** Optional glide duration in ms (defaults to `PANE_GLIDE_DURATION_MS`). */
  durationMs?: number;
  /** Test ID on the outer clipping slot. */
  testID?: string;
  /** Test ID on the pinned inner wrapper (stays fixed at `width` so content never wraps/squishes). */
  innerTestID?: string;
  /** Test ID on the left-edge drag resize handle. */
  handleTestID?: string;
  children: JSX.Element | JSX.Element[];
}

/**
 * Flush Right Side Pane (C-158 compositor-only open/close, zero JS rAF width-reflow loop):
 * - Outer slot snaps its layout width in a single commit (0 mid-glide full-window Yoga reflows).
 * - Inner pane glides smoothly via native GPUI `createAnimatedValue` (`translateX` + `opacity`).
 * - Left-edge `PanResponder` drag handle resizes with integer-pixel dedup (1 commit/frame).
 */
export function SlideSidePane(props: SlideSidePaneProps) {
  const initOpen = untracked(() => Boolean(props.open()));
  const initWidth = untracked(() => Math.max(0, Math.round(props.width())));

  const mounted = signal<boolean>(initOpen);
  const dragging = signal<boolean>(false);
  const paneTx = createAnimatedValue(0);
  const paneOp = createAnimatedValue(1);

  let lastOpen = initOpen;
  let motionToken = 0;

  const stopMotion = () => {
    motionToken += 1;
    void paneTx.stop();
    void paneOp.stop();
  };

  cleanup(stopMotion);

  effect(() => {
    if (dragging()) {
      untracked(stopMotion);
      return;
    }

    const nextOpen = Boolean(props.open());

    untracked(() => {
      const reduced = isMotionReduced();

      if (reduced) {
        stopMotion();
        lastOpen = nextOpen;
        paneTx.set(0);
        paneOp.set(1);
        mounted.set(nextOpen);
        return;
      }

      if (nextOpen === lastOpen) {
        return;
      }

      lastOpen = nextOpen;
      stopMotion();
      const token = ++motionToken;
      const baseDur = props.durationMs ?? PANE_GLIDE_DURATION_MS;

      if (baseDur <= 0) {
        paneTx.set(0);
        paneOp.set(1);
        mounted.set(nextOpen);
        return;
      }

      if (nextOpen) {
        // Single-commit outer width + native compositor translateX/opacity entrance
        paneTx.set(PANE_SLIDE_OFFSET_PX);
        paneOp.set(0);
        mounted.set(true);
        const opDur = Math.max(110, baseDur - 20);
        void Promise.all([
          paneTx.keyframes([PANE_SLIDE_OFFSET_PX, 0], {
            duration: baseDur,
            easing: PANE_SLIDE_EASING,
          }),
          paneOp.keyframes([0, 1], {
            duration: opDur,
            easing: PANE_SLIDE_EASING,
          }),
        ]).then(() => {
          if (token !== motionToken) return;
          paneTx.set(0);
          paneOp.set(1);
        });
      } else {
        // Native compositor exit glide, then single-commit unmount & outer width -> 0
        const exitDur = Math.min(150, Math.max(60, Math.round(baseDur * 0.75)));
        const finishClose = () => {
          if (token !== motionToken) return;
          mounted.set(false);
          paneTx.set(0);
          paneOp.set(1);
        };
        void Promise.all([
          paneTx.keyframes([0, PANE_SLIDE_OFFSET_PX], {
            duration: exitDur,
            easing: PANE_SLIDE_EASING,
          }),
          paneOp.keyframes([1, 0], {
            duration: exitDur,
            easing: PANE_SLIDE_EASING,
          }),
        ]).then(finishClose, finishClose);
      }
    });
  });

  // Left-edge drag-to-resize splitter (integer pixel dedup + single commit per move + double-click reset)
  let dragStartW = initWidth;
  let lastEmittedDragW = initWidth;
  let lastTapAt = 0;

  const finishDragResize = () => {
    lastTapAt = 0;
    if (untracked(dragging)) dragging.set(false);
  };

  const handleResizePress = () => {
    if (!props.onReset) return;
    const now = nowMs();
    if (lastTapAt > 0 && now - lastTapAt <= 360) {
      lastTapAt = 0;
      props.onReset();
    } else {
      lastTapAt = now;
    }
  };

  const resizePan = PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dx) > 2,
    onPanResponderGrant: () => {
      dragStartW = untracked(() => Math.round(props.width()));
      lastEmittedDragW = dragStartW;
      lastTapAt = 0;
    },
    onPanResponderMove: (_e, g) => {
      if (!props.onResize) return;
      const minW = props.minWidth ?? 320;
      const rawMax = typeof props.maxWidth === "function" ? props.maxWidth() : props.maxWidth;
      const maxW = rawMax ?? 1280;
      // Left edge of right pane: dragging left (g.dx < 0) widens the pane
      const next = Math.max(minW, Math.min(maxW, Math.round(dragStartW - g.dx)));
      if (next === lastEmittedDragW) return;
      lastEmittedDragW = next;
      batch(() => {
        if (!untracked(dragging)) dragging.set(true);
        props.onResize!(next);
      });
    },
    onPanResponderRelease: finishDragResize,
    onPanResponderTerminate: finishDragResize,
  }).panHandlers;

  const outerWidth = () => (mounted() ? Math.max(0, Math.round(props.width())) : 0);

  return (
    <View
      testID={props.testID}
      style={{
        width: outerWidth(),
        height: "100%",
        flexShrink: 0,
        flexDirection: "row",
        justifyContent: "flex-start",
        overflow: "hidden",
        pointerEvents: props.open() ? "auto" : "none",
      }}
    >
      <If when={mounted()}>
        <View
          testID={props.innerTestID}
          style={{
            width: Math.max(0, Math.round(props.width())),
            height: "100%",
            flexShrink: 0,
            flexDirection: "row",
            position: "relative",
            opacity: paneOp,
            transform: [{ translateX: paneTx }],
          }}
        >
          {/* Floating RightPane slot with 4px-grid breathing margins (unclipped light-floating shadow on all 4 sides) */}
          <View
            style={{
              flex: 1,
              minWidth: 0,
              height: "100%",
              paddingTop: LAYOUT_SPACE.floatingPaneInsetTop,
              paddingLeft: LAYOUT_SPACE.floatingPaneInsetLeft,
              paddingRight: LAYOUT_SPACE.floatingPaneInsetRight,
              paddingBottom: LAYOUT_SPACE.floatingPaneInsetBottom,
            }}
          >
            {props.children}
          </View>

          {/* Invisible 8px hit target in the left gutter for effortless horizontal drag-resize;
              shows a subtle accent bar via native hoverStyle (zero JS hover commits) or while actively dragging. */}
          <If when={Boolean(props.onResize)}>
            <View
              testID={props.handleTestID ?? "right-pane-resize-handle"}
              {...resizePan}
              onPress={handleResizePress}
              hoverStyle={{ opacity: 1 }}
              style={{
                position: "absolute",
                top: 0,
                bottom: 0,
                left: 0,
                width: LAYOUT_SPACE.floatingPaneInsetLeft,
                alignItems: "center",
                justifyContent: "center",
                opacity: dragging() ? 1 : 0,
                transitionProperty: isAppMotionReduced() ? undefined : "opacity",
                transitionDuration: isAppMotionReduced() ? 0 : 150,
                transitionTimingFunction: "ease-out",
                cursor: "ew-resize",
              }}
            >
              <View
                style={{
                  width: 2,
                  height: 48,
                  borderRadius: 1,
                  backgroundColor: props.palette().accent,
                  pointerEvents: "none",
                }}
              />
            </View>
          </If>
        </View>
      </If>
    </View>
  );
}
