import { LayoutAnimation, reduceMotion, signal, type LayoutAnimationConfig } from "nsh";

const uiAnimationsEnabledSig = signal<boolean>(true);

/** Whether user-level UI animations are enabled (default `true`). */
export function isUiAnimationsEnabled(): boolean {
  return uiAnimationsEnabledSig();
}

/** Updates the global UI animations switch (called by AnnaStore on init, toggle, and daemon sync). */
export function setGlobalUiAnimationsEnabled(enabled: boolean): void {
  const next = Boolean(enabled);
  if (uiAnimationsEnabledSig() !== next) {
    uiAnimationsEnabledSig.set(next);
  }
}

/**
 * Unified reduced-motion predicate: returns `true` whenever the user turned off
 * "界面动效 / UI Animations" OR the OS requests reduced motion.
 */
export function isAppMotionReduced(): boolean {
  if (!uiAnimationsEnabledSig()) return true;
  try {
    return Boolean(reduceMotion());
  } catch {
    return false;
  }
}

/**
 * ANNA Motion System — Native GPUI-Thread Animation Tokens.
 *
 * Principles:
 * - Zero JS frame loops: every animation runs natively on GPUI's UI/render thread.
 * - Restrained & crisp (110ms–175ms ease-out / critically damped spring, zero bouncy wobble).
 * - Automatically honors OS Reduce Motion preferences.
 */

/** Smooth 165ms native layout animation for RightPane expand/collapse & tree reveal. */
export const LAYOUT_PANEL_TRANSITION: LayoutAnimationConfig = {
  duration: 165,
  create: { type: "easeOut", property: "opacity", duration: 150 },
  update: { type: "easeOut", duration: 165 },
  delete: { type: "easeOut", property: "opacity", duration: 115 },
};

/** Snappy 125ms native layout animation for FileTree folders & compact inline lists. */
export const LAYOUT_FAST_TRANSITION: LayoutAnimationConfig = {
  duration: 125,
  create: { type: "easeOut", property: "opacity", duration: 115 },
  update: { type: "easeOut", duration: 125 },
  delete: { type: "easeOut", property: "opacity", duration: 95 },
};

/*
 * Tab switches use `components/SlidingTabs.tsx` (translateX-only glide whose very first committed
 * frame already sits at its start offset; same easePanel curve as SlideSidePane).
 * No other view-switch / popover / modal entrance motions, on purpose.
 * `effect()` runs after rendering, so `motion.play({ opacity: [0, 1] })` triggered by a state
 * switch forces the freshly committed content back to 0 and fades it in again: a visible
 * 1 -> 0 -> 1 flash. Switches are instant. If an entrance is ever truly needed, mount the view
 * keyed and give it `createMotion({ enter })` so it starts at its from-state at creation.
 */


export interface MotionTransitionStyle {
  readonly transitionProperty: string | undefined;
  readonly transitionDuration: number;
  readonly transitionTimingFunction: "ease-out";
}

function createMotionTransition(property: string, durationMs: number): MotionTransitionStyle {
  const obj = {} as MotionTransitionStyle;
  Object.defineProperties(obj, {
    transitionProperty: {
      enumerable: true,
      get: () => (isAppMotionReduced() ? undefined : property),
    },
    transitionDuration: {
      enumerable: true,
      get: () => (isAppMotionReduced() ? 0 : durationMs),
    },
    transitionTimingFunction: {
      enumerable: true,
      value: "ease-out",
    },
  });
  return Object.freeze(obj);
}

/** Native GPU hover/surface transition (110ms ease-out; auto-disables when `isAppMotionReduced()`). */
export const HOVER_TRANSITION: MotionTransitionStyle = createMotionTransition(
  "background-color, border-color, opacity",
  110,
);

/** Native GPU chevron rotation transition (150ms ease-out; auto-disables when `isAppMotionReduced()`). */
export const CHEVRON_TRANSITION: MotionTransitionStyle = createMotionTransition("transform", 150);

/**
 * Smooth critically damped spring (~210ms, zero overshoot) for inline Collapsible reveals
 * (e.g. chat collapsed auto-wake / cross-session original text), matching SlideSidePane's calm glide.
 */
export const COLLAPSE_REVEAL_SPRING = {
  stiffness: 280,
  damping: 34,
  mass: 1,
} as const;

/** Native GPU opacity fade paired with Collapsible vertical reveal (180ms ease-out; auto-disables when `isAppMotionReduced()`). */
export const COLLAPSE_BODY_FADE_TRANSITION: MotionTransitionStyle = createMotionTransition(
  "opacity",
  180,
);

/** Duration (ms) for flush push/pull side-pane glide (`cubic-bezier(0.2, 0, 0, 1)`). */
export const PANE_GLIDE_DURATION_MS = 200;

/**
 * Exact `cubic-bezier(0.2, 0, 0, 1)` (emphasized deceleration, matching QuairMatrix panel motion).
 * Fast, decisive start with a calm, zero-bounce landing.
 */
export function easePanel(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  // Solve B_x(u) = 3*(1-u)^2*u*0.2 + 3*(1-u)*u^2*0 + u^3 = t via Newton-Raphson
  let u = t;
  for (let i = 0; i < 6; i++) {
    const inv = 1 - u;
    const x = 0.6 * inv * inv * u + u * u * u;
    const dx = 0.6 * inv * inv - 1.2 * inv * u + 3 * u * u;
    if (Math.abs(dx) < 1e-6) break;
    u = Math.max(0, Math.min(1, u - (x - t) / dx));
  }
  // y-curve: P1y = 0, P2y = 1 => 3*(1-u)*u^2 + u^3
  return 3 * (1 - u) * u * u + u * u * u;
}

/** Safely configures native LayoutAnimation for the next commit without crashing in minimal hosts. */
export function animateNextLayout(config: LayoutAnimationConfig = LAYOUT_PANEL_TRANSITION): void {
  if (isAppMotionReduced()) return;
  try {
    LayoutAnimation.configureNext(config);
  } catch {
    // Graceful no-op if platform disables layout animations
  }
}
