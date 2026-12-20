import {
  batch,
  cleanup,
  effect,
  signal,
  untracked,
  View,
  type JSX,
  type LayoutAnimationAnimation,
  type ViewRef,
} from "nsh";
import {
  COLLAPSE_BODY_FADE_TRANSITION,
  COLLAPSE_REVEAL_SPRING,
  easePanel,
  isAppMotionReduced,
} from "../theme/motion";

interface FrameHandle {
  raf?: number;
  timer?: ReturnType<typeof setTimeout>;
}

function scheduleFrame(handle: FrameHandle, cb: () => void): void {
  if (typeof requestAnimationFrame === "function") {
    handle.raf = requestAnimationFrame(cb);
  } else {
    handle.timer = setTimeout(cb, 16);
  }
}

function cancelFrame(handle: FrameHandle): void {
  if (handle.raf !== undefined && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(handle.raf);
    handle.raf = undefined;
  }
  if (handle.timer !== undefined) {
    clearTimeout(handle.timer);
    handle.timer = undefined;
  }
}

function isMotionReduced(): boolean {
  return isAppMotionReduced();
}

/** Pure helper computing a vertical reveal frame (whole-pixel height + eased opacity). */
export function computeRevealFrame(
  fromHeight: number,
  toHeight: number,
  progress: number,
  opening: boolean,
): { height: number; opacity: number } {
  const clamped = Math.max(0, Math.min(1, progress));
  const eased = easePanel(clamped);
  const height = Math.max(0, Math.round(fromHeight + (toHeight - fromHeight) * eased));
  const opacity = opening ? eased : Math.max(0, 1 - eased);
  return { height, opacity };
}

/**
 * R-4 + C-058: Zero-hidden-node lazy collapsible backed by `MeasuredReveal`.
 *
 * - Collapsed (`open === false`): `content()` is NOT called (0 hidden DOM nodes, 0 idle layout cost).
 * - First open (`false -> true`): mounts on Frame 0 inside a `height: 0, overflow: "hidden"` clip slot
 *   to measure real height, then glides smoothly `0 -> H` via native GPUI `animateLayout` + opacity fade
 *   on the VERY FIRST click (eliminates `<Collapsible>`'s "first click hard-cuts, second click animates" bug).
 * - Close (`true -> false`): glides smoothly `H -> 0`, then unmounts cleanly when settled.
 */
export function LazyCollapsible(props: {
  open: () => boolean;
  reveal?: () => boolean;
  durationMs?: number;
  testID?: string;
  overflowVisibleWhenOpen?: boolean;
  horizontalBleed?: number;
  content: () => JSX.Element;
}) {
  const initOpen = untracked(() => Boolean(props.open()));
  const activated = signal<boolean>(initOpen);
  effect(() => {
    if (props.open() && !untracked(activated)) {
      activated.set(true);
    }
  });
  return (
    <If when={activated()}>
      <MeasuredReveal
        open={props.open}
        durationMs={props.durationMs}
        testID={props.testID}
        overflowVisibleWhenOpen={props.overflowVisibleWhenOpen}
        horizontalBleed={props.horizontalBleed}
        forceReducedMotion={props.reveal ? () => !props.reveal!() : undefined}
        startCollapsedOnMount={!initOpen}
        content={props.content}
      />
    </If>
  );
}

export interface MeasuredRevealProps {
  /** Reactive open state (`true` = expanded, `false` = collapsed). */
  open: () => boolean;
  /** Optional bezier duration in ms (when omitted, uses `COLLAPSE_REVEAL_SPRING`). */
  durationMs?: number;
  /** Optional testID on the outer clipping container. */
  testID?: string;
  /** Optional override for tests or reactive toggle to force animated vs instant reduced-motion mode. */
  forceReducedMotion?: boolean | (() => boolean);
  /**
   * When `true`, switches `overflow` from `"hidden"` to `"visible"` once the opening glide settles
   * (used by LeftSidebar project bodies so top/bottom 14px concave cutout arcs are never clipped).
   */
  overflowVisibleWhenOpen?: boolean;
  /**
   * Optional horizontal bleed (px) using paired negative outer margin + positive inner padding so
   * children with negative-margin hover/selection capsules are never clipped even mid-animation.
   */
  horizontalBleed?: number;
  /**
   * Internal flag used by `LazyCollapsible`: when mounted lazily on the first `false -> true` flip,
   * forces Frame 0 to start from `lastOpen = false` (`height: 0, measuring`) so the very first click
   * runs the full measured `0 -> H` smooth glide instead of hard-cutting open.
   */
  startCollapsedOnMount?: boolean;
  /** Optional lazy factory called ONLY while mounted (guarantees 0 child calls when collapsed). */
  content?: () => JSX.Element;
  children?: JSX.Element;
}

/**
 * Smooth vertical reveal container with first-expand pre-measurement + native GPUI layout animation.
 *
 * Fixes `<Collapsible reveal>`'s "first expand hard-cuts, second expand animates" bug:
 * - On `open: false -> true` when content is unmounted, Frame 0 mounts the inner subtree inside a
 *   `height: 0, overflow: "hidden"` clipping slot so Taffy measures the true natural height (including
 *   `MarkdownMessage`) without any visual jump.
 * - Once `onLayout` reports `height > 0` and settles across an animation frame, triggers native GPUI
 *   `outerRef.animateLayout(...)` and transitions `height: 0 -> "auto"` + `opacity: 0 -> 1` in one
 *   compositor-driven glide (zero JS rAF loop, zero per-frame React commits).
 * - On `open: true -> false`, triggers native `outerRef.animateLayout(...)` back to `height: 0`, then
 *   unmounts cleanly once collapsed so closed cards retain zero idle layout nodes.
 */
export function MeasuredReveal(props: MeasuredRevealProps) {
  const initOpen = props.startCollapsedOnMount ? false : untracked(() => Boolean(props.open()));
  const mounted = signal<boolean>(initOpen);
  const clipHeight = signal<number | "auto">(initOpen ? "auto" : 0);
  const bodyOpacity = signal<number>(initOpen ? 1 : 0);
  const phase = signal<"closed" | "measuring" | "opening" | "open" | "closing">(
    initOpen ? "open" : "closed",
  );

  let outerRef: ViewRef | null = null;
  let lastOpen = initOpen;
  let measuredHeight = 0;
  let waitingForMeasure = false;
  const settleFrame: FrameHandle = {};
  let openSettleTimer: ReturnType<typeof setTimeout> | undefined;
  let unmountTimer: ReturnType<typeof setTimeout> | undefined;

  const clearTimers = () => {
    cancelFrame(settleFrame);
    if (openSettleTimer !== undefined) {
      clearTimeout(openSettleTimer);
      openSettleTimer = undefined;
    }
    if (unmountTimer !== undefined) {
      clearTimeout(unmountTimer);
      unmountTimer = undefined;
    }
    waitingForMeasure = false;
  };

  cleanup(() => {
    clearTimers();
  });

  const buildLayoutTransition = (): LayoutAnimationAnimation => {
    if (typeof props.durationMs === "number" && props.durationMs > 0) {
      return {
        type: "bezier",
        duration: props.durationMs,
        bezier: [0.2, 0, 0, 1],
      };
    }
    return {
      type: "spring",
      stiffness: COLLAPSE_REVEAL_SPRING.stiffness,
      damping: COLLAPSE_REVEAL_SPRING.damping,
      mass: COLLAPSE_REVEAL_SPRING.mass,
    };
  };

  const triggerNativeAnimateLayout = () => {
    try {
      outerRef?.animateLayout(buildLayoutTransition());
    } catch {
      // Graceful fallback if host omits animateLayout
    }
  };

  const commitMeasuredOpen = () => {
    if (!waitingForMeasure) return;
    waitingForMeasure = false;
    if (!untracked(() => Boolean(props.open()))) {
      batch(() => {
        phase.set("closed");
        clipHeight.set(0);
        bodyOpacity.set(0);
        mounted.set(false);
      });
      return;
    }
    triggerNativeAnimateLayout();
    batch(() => {
      phase.set("opening");
      clipHeight.set("auto");
      bodyOpacity.set(1);
    });
    const settleMs = props.durationMs ?? 220;
    openSettleTimer = setTimeout(() => {
      openSettleTimer = undefined;
      if (untracked(() => Boolean(props.open()))) {
        phase.set("open");
      }
    }, settleMs);
  };

  const handleInnerLayout = (e: { bounds?: { size?: { height?: number } } }) => {
    const h = Math.ceil(e?.bounds?.size?.height ?? 0);
    if (h > 0) {
      measuredHeight = h;
      if (waitingForMeasure) {
        // Wait one animation frame after initial layout so wrapped MarkdownMessage text
        // stabilizes before running the native 0 -> H reveal transition.
        cancelFrame(settleFrame);
        scheduleFrame(settleFrame, () => {
          commitMeasuredOpen();
        });
      }
    }
  };

  effect(() => {
    const nextOpen = Boolean(props.open());
    untracked(() => {
      const reduced =
        typeof props.forceReducedMotion === "function"
          ? props.forceReducedMotion()
          : props.forceReducedMotion !== undefined
            ? props.forceReducedMotion
            : isMotionReduced();

      if (nextOpen === lastOpen) {
        return;
      }
      lastOpen = nextOpen;
      clearTimers();

      if (reduced) {
        batch(() => {
          if (nextOpen) {
            mounted.set(true);
            phase.set("open");
            clipHeight.set("auto");
            bodyOpacity.set(1);
          } else {
            phase.set("closed");
            clipHeight.set(0);
            bodyOpacity.set(0);
            mounted.set(false);
          }
        });
        return;
      }

      if (nextOpen) {
        if (mounted()) {
          // Re-opened mid-collapse while inner subtree is still mounted & measured:
          // reverse smoothly in-place via native layout animation.
          triggerNativeAnimateLayout();
          batch(() => {
            phase.set("opening");
            clipHeight.set("auto");
            bodyOpacity.set(1);
          });
          const settleMs = props.durationMs ?? 220;
          openSettleTimer = setTimeout(() => {
            openSettleTimer = undefined;
            if (untracked(() => Boolean(props.open()))) {
              phase.set("open");
            }
          }, settleMs);
        } else {
          // Frame 0: mount inner content inside height: 0 clip slot so Taffy measures real height
          // before the native 0 -> H layout transition begins (eliminates first-expand hard cut).
          waitingForMeasure = true;
          batch(() => {
            mounted.set(true);
            phase.set("measuring");
            clipHeight.set(0);
            bodyOpacity.set(0);
          });
          // Fallback in case the host environment does not emit onLayout
          scheduleFrame(settleFrame, () => {
            if (!waitingForMeasure) return;
            if (measuredHeight > 0) {
              commitMeasuredOpen();
            } else {
              scheduleFrame(settleFrame, () => {
                commitMeasuredOpen();
              });
            }
          });
        }
      } else {
        if (!mounted()) {
          batch(() => {
            phase.set("closed");
            clipHeight.set(0);
            bodyOpacity.set(0);
          });
          return;
        }
        triggerNativeAnimateLayout();
        batch(() => {
          phase.set("closing");
          clipHeight.set(0);
          bodyOpacity.set(0);
        });
        const settleMs = props.durationMs ?? 210;
        unmountTimer = setTimeout(() => {
          unmountTimer = undefined;
          if (!untracked(() => Boolean(props.open()))) {
            batch(() => {
              phase.set("closed");
              mounted.set(false);
            });
          }
        }, settleMs);
      }
    });
  });

  const bleedX = props.horizontalBleed && props.horizontalBleed > 0 ? props.horizontalBleed : 0;

  return (
    <View
      ref={(el: ViewRef) => {
        outerRef = el;
      }}
      testID={props.testID}
      accessibilityLabel={props.testID}
      accessibilityValue={{ text: phase() }}
      style={{
        height: clipHeight(),
        ...(bleedX > 0 ? { marginHorizontal: -bleedX } : {}),
        overflow:
          props.overflowVisibleWhenOpen && phase() === "open" ? "visible" : "hidden",
        pointerEvents: props.open() ? "auto" : "none",
      }}
    >
      <If when={mounted()}>
        <View
          onLayout={handleInnerLayout}
          style={{
            ...COLLAPSE_BODY_FADE_TRANSITION,
            flexShrink: 0,
            ...(bleedX > 0 ? { paddingHorizontal: bleedX } : {}),
            opacity: bodyOpacity(),
          }}
        >
          {props.content ? props.content() : props.children}
        </View>
      </If>
    </View>
  );
}
