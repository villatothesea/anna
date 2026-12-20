import {
  cleanup,
  colorScheme,
  computed,
  createAnimatedValue,
  Easing,
  Image,
  signal,
  untracked,
  View,
} from "nsh";
import type { AnimatedNode, ImageAsset, Keyframe, KeyframeValue, MotionSpec } from "nsh";
import annaASpinnerSvg from "../assets/icons/anna-a-spinner.svg";
import annaNSpinnerSvg from "../assets/icons/anna-n-spinner.svg";
import annaRnSpinnerSvg from "../assets/icons/anna-rn-spinner.svg";
import { isDesktopWindowVisible } from "../client/windowVisibility";
import { SlidingSlotActiveContext } from "./SlidingTabs";
import { isAppMotionReduced } from "../theme/motion";
import type { ThemeMode } from "../theme/nord";

/** Native ANNA brand logo ink colors from prototype/anna-logo-final-preview.html. */
export const ANNA_BRAND_INK_DARK = "#ECEFF4";
export const ANNA_BRAND_INK_LIGHT = "#2E3440";

export function resolveAnnaBrandInk(mode: ThemeMode): string {
  return mode === "light" ? ANNA_BRAND_INK_LIGHT : ANNA_BRAND_INK_DARK;
}

function resolveActiveColorScheme(): ThemeMode {
  try {
    return colorScheme() === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

/**
 * Exact 4-frame ANNA M1 Bilateral Mirror Wordmark rotation sequence:
 * 1. `Λ` (Heavy A) — 1 rhythmic clockwise turn
 * 2. `N` (Heavy N) — 1 rhythmic clockwise turn
 * 3. `И` (Mirrored Heavy N) — 1 rhythmic clockwise turn
 * 4. `Λ` (Heavy A) — 1 rhythmic clockwise turn
 * Loops seamlessly back to frame 0.
 */
export const ANNA_SPINNER_FRAMES = ["Λ", "N", "И", "Λ"] as const;
export type AnnaSpinnerGlyph = (typeof ANNA_SPINNER_FRAMES)[number];

/** Duration of one rhythmic clockwise pulse turn (whip-launch → graceful deceleration → poised rest). */
export const ANNA_SPINNER_STEP_MS = 1380;

/**
 * Phase fraction (~9% of one beat, i.e. ~124ms into the 0%→64% `bezier(0.22, 0.95, 0.28, 1)`
 * whip-launch) where angular velocity peaks near ~180° rotation so glyph swaps blend seamlessly
 * mid-spin instead of snapping during late deceleration or the poised rest beat.
 */
export const ANNA_SPINNER_SWAP_PHASE = 0.09;

export function computeAnnaSpinnerSwapOffsetMs(intervalMs: number): number {
  return Math.max(1, Math.round(intervalMs * ANNA_SPINNER_SWAP_PHASE));
}

export function nextAnnaSpinnerFrame(index: number): number {
  const len = ANNA_SPINNER_FRAMES.length;
  return (((index + 1) % len) + len) % len;
}

export function annaSpinnerGlyphAt(index: number): AnnaSpinnerGlyph {
  const len = ANNA_SPINNER_FRAMES.length;
  return ANNA_SPINNER_FRAMES[((index % len) + len) % len]!;
}

/**
 * Pure GPUI-thread synchronized 4-beat MotionSpecs (ZERO JS timer drift!):
 * - Rotation (`rotate`) and all three glyph opacity layers (`Λ`, `N`, `И`) share the EXACT same
 *   `duration = 4 * intervalMs` and identical phase `delay` on GPUI's native monotonic clock.
 * - Each beat k ∈ {0,1,2,3} whips 360° over `[k/4, (k+0.64)/4]` and rests until `(k+1)/4`.
 * - Glyph opacities crossfade cleanly over ~11ms right at `(k + 0.09)/4` (peak angular velocity),
 *   so rotation and glyph swaps stay phase-locked forever even across long sessions or JS GC pauses.
 */
export interface AnnaSpinnerMotionSpecs {
  cycleDurationMs: number;
  rotate: MotionSpec;
  glyphOpacity: Record<"Λ" | "N" | "И", MotionSpec>;
}

export function buildAnnaSpinnerMotionSpecs(
  intervalMs: number,
  delayMs = 0,
): AnnaSpinnerMotionSpecs {
  const cycleDurationMs = intervalMs * 4;
  const whip = Easing.bezier(0.22, 0.95, 0.28, 1);
  const linear = Easing.linear;
  const delayPart = delayMs > 0 ? { delay: delayMs } : {};

  // 4-beat rotation: 0 -> 360 -> 720 -> 1080 -> 1440 deg over 4 * intervalMs
  const rotateKeyframes: Array<{ offset: number; value: string; easing?: typeof whip }> = [];
  for (let k = 0; k < 4; k += 1) {
    rotateKeyframes.push({
      offset: k / 4,
      value: `${k * 360}deg`,
      easing: whip,
    });
    rotateKeyframes.push({
      offset: (k + 0.64) / 4,
      value: `${(k + 1) * 360}deg`,
      easing: linear,
    });
  }
  rotateKeyframes.push({ offset: 1, value: "1440deg" });

  // Exact swap offsets inside the 4-beat [0, 1] cycle (peak angular velocity of beats 0, 1, 2)
  const s0 = (0 + ANNA_SPINNER_SWAP_PHASE) / 4; // Λ -> N
  const s1 = (1 + ANNA_SPINNER_SWAP_PHASE) / 4; // N -> И
  const s2 = (2 + ANNA_SPINNER_SWAP_PHASE) / 4; // И -> Λ (beat 3 stays Λ through wrap to 0)
  const eps = 0.002;

  const makeOpacitySpec = (
    keyframes: Array<{ offset: number; value: number; easing?: typeof linear }>,
  ): MotionSpec => ({
    keyframes: { opacity: keyframes },
    duration: cycleDurationMs,
    ...delayPart,
    iterations: "infinite",
  });

  return {
    cycleDurationMs,
    rotate: {
      keyframes: { rotate: rotateKeyframes },
      duration: cycleDurationMs,
      ...delayPart,
      iterations: "infinite",
    },
    glyphOpacity: {
      "Λ": makeOpacitySpec([
        { offset: 0, value: 1, easing: linear },
        { offset: s0 - eps, value: 1, easing: linear },
        { offset: s0 + eps, value: 0, easing: linear },
        { offset: s2 - eps, value: 0, easing: linear },
        { offset: s2 + eps, value: 1, easing: linear },
        { offset: 1, value: 1 },
      ]),
      N: makeOpacitySpec([
        { offset: 0, value: 0, easing: linear },
        { offset: s0 - eps, value: 0, easing: linear },
        { offset: s0 + eps, value: 1, easing: linear },
        { offset: s1 - eps, value: 1, easing: linear },
        { offset: s1 + eps, value: 0, easing: linear },
        { offset: 1, value: 0 },
      ]),
      "И": makeOpacitySpec([
        { offset: 0, value: 0, easing: linear },
        { offset: s1 - eps, value: 0, easing: linear },
        { offset: s1 + eps, value: 1, easing: linear },
        { offset: s2 - eps, value: 1, easing: linear },
        { offset: s2 + eps, value: 0, easing: linear },
        { offset: 1, value: 0 },
      ]),
    },
  };
}

interface SharedSpinnerClock {
  frame: () => number;
  refCount: number;
  cycleStartAt: number;
  nextTimer: ReturnType<typeof setTimeout> | null;
}

/**
 * Module-level wall-clock-anchored shared spinner clocks keyed by step interval (ms).
 * - Aligns newly mounted spinners' GPUI animation phase (`phaseDelayMs`) onto the shared 4-beat
 *   cycle so every spinner across sidebar, chat, briefing, and audit stays in lockstep.
 * - Uses drift-free absolute-timestamp scheduling (never cumulative `setInterval`) for a11y state.
 */
const sharedSpinnerClocks = new Map<number, SharedSpinnerClock>();
/**
 * C-050: each interval's phase epoch outlives its clock. Spinners now pause while their pane is
 * hidden (releasing the clock); when the pane comes back the clock resumes on the same global beat
 * instead of restarting (a restart always swapped ~124ms later, i.e. inside the switch itself).
 */
const spinnerClockEpochs = new Map<number, number>();

function acquireSharedSpinnerClock(intervalMs: number): {
  frame: () => number;
  release: () => void;
} {
  let clock = sharedSpinnerClocks.get(intervalMs);

  if (!clock) {
    const cycleStartAt = spinnerClockEpochs.get(intervalMs) ?? Date.now();
    spinnerClockEpochs.set(intervalMs, cycleStartAt);
    const elapsed0 = Math.max(0, Date.now() - cycleStartAt);
    const swapOffset0 = computeAnnaSpinnerSwapOffsetMs(intervalMs);
    const frameSig = signal<number>(
      elapsed0 < swapOffset0
        ? 0
        : (Math.floor((elapsed0 - swapOffset0) / intervalMs) + 1) % ANNA_SPINNER_FRAMES.length,
    );
    const swapOffsetMs = computeAnnaSpinnerSwapOffsetMs(intervalMs);
    const created: SharedSpinnerClock = {
      frame: () => frameSig(),
      refCount: 0,
      cycleStartAt,
      nextTimer: null,
    };

    const scheduleNextTick = () => {
      const now = Date.now();
      const elapsed = Math.max(0, now - created.cycleStartAt);
      const swapsCompleted =
        elapsed < swapOffsetMs ? 0 : Math.floor((elapsed - swapOffsetMs) / intervalMs) + 1;
      const targetFrame = swapsCompleted % ANNA_SPINNER_FRAMES.length;
      if (frameSig() !== targetFrame) {
        frameSig.set(targetFrame);
      }
      const nextSwapElapsed = swapOffsetMs + swapsCompleted * intervalMs;
      const waitMs = Math.max(1, nextSwapElapsed - elapsed);
      created.nextTimer = setTimeout(() => {
        created.nextTimer = null;
        if (created.refCount <= 0) return;
        scheduleNextTick();
      }, waitMs);
    };

    scheduleNextTick();
    clock = created;
    sharedSpinnerClocks.set(intervalMs, clock);
  }

  clock.refCount += 1;
  let released = false;
  return {
    frame: clock.frame,
    release: () => {
      if (released) return;
      released = true;
      clock!.refCount -= 1;
      if (clock!.refCount <= 0) {
        if (clock!.nextTimer !== null) {
          clearTimeout(clock!.nextTimer);
          clock!.nextTimer = null;
        }
        sharedSpinnerClocks.delete(intervalMs);
      }
    },
  };
}

/** Diagnostic / test helper: returns how many shared spinner clocks are currently running. */
export function getActiveSpinnerClockCount(): number {
  return sharedSpinnerClocks.size;
}

const GLYPH_ASSETS: readonly { glyph: "Λ" | "N" | "И"; src: ImageAsset }[] = [
  { glyph: "Λ", src: annaASpinnerSvg },
  { glyph: "N", src: annaNSpinnerSvg },
  { glyph: "И", src: annaRnSpinnerSvg },
];

/**
 * A spec channel's keyframes as a piecewise `interpolate` of the 0..1 cycle phase: offsets in,
 * values out (`unit` appended for angles). The rotation's moving beats share one whip curve and
 * its rests are flat, the opacity ramps are linear, so one easing per channel reproduces them.
 */
function specInterpolation(spec: MotionSpec, channel: "rotate" | "opacity", unit = "") {
  const frames = ((spec.keyframes as Record<string, KeyframeValue[]>)[channel] ?? []).map((k, i, all) =>
    typeof k === "object" && k !== null
      ? (k as Keyframe)
      : ({ offset: all.length > 1 ? i / (all.length - 1) : 0, value: k } as Keyframe),
  );
  const inputRange = frames.map((k, i) => k.offset ?? (frames.length > 1 ? i / (frames.length - 1) : 0));
  const values = frames.map((k) => Number.parseFloat(String(k.value)));
  const easing = frames.find((k) => k.easing !== undefined)?.easing;
  return {
    inputRange,
    outputRange: unit ? values.map((v) => `${v}${unit}`) : values,
    ...(easing !== undefined ? { easing } : {}),
  };
}

export interface AnnaSpinnerProps {
  size?: number;
  /** Optional explicit tint override; defaults to ANNA native brand ink (#ECEFF4 dark / #2E3440 light). */
  color?: string;
  testID?: string;
  /** Optional override for test determinism; defaults to ANNA_SPINNER_STEP_MS (1380ms). */
  stepIntervalMs?: number;
  /**
   * Optional visibility/activity gate (defaults to `true`). Combined with desktop window visibility:
   * when hidden/minimized or off-screen in a keep-alive pane, pauses both the shared JS timer and
   * native GPUI motions, resuming instantaneously when visible again.
   */
  active?: boolean | (() => boolean);
}

/**
 * Signature ANNA Running Activity Indicator:
 * Cycles the four M1 Heavy Wordmark glyphs `Λ → N → И → Λ` via pure native GPUI keyframes
 * sharing a single 4-beat cycle duration for both rotation and glyph opacity — zero JS timer drift.
 */
export function AnnaSpinner(props: AnnaSpinnerProps) {
  const s = () => props.size ?? 13;
  const tintColor = () => props.color ?? resolveAnnaBrandInk(resolveActiveColorScheme());
  const intervalMs = Math.max(60, props.stepIntervalMs ?? ANNA_SPINNER_STEP_MS);

  // C-050: a spinner inside a sliding slot freezes for the 210ms glide (so the slot stays a
  // cached `motion_cache` bitmap instead of thrashing past THRASH_LIMIT) and stops entirely
  // while its keep-alive slot is hidden; both resume the instant the slot settles/returns.
  const slot = SlidingSlotActiveContext();
  const isActive = () => {
    if (!isDesktopWindowVisible()) return false;
    if (slot.isSlotHidden() || slot.isSlotGliding()) return false;
    if (props.active === undefined) return true;
    return typeof props.active === "function" ? Boolean(props.active()) : Boolean(props.active);
  };

  const currentGlyph = () => annaSpinnerGlyphAt(frameIndex());

  const specs = buildAnnaSpinnerMotionSpecs(intervalMs, 0);
  // C-050: ONE native looping phase (0 → 1 per 4-beat cycle) drives the rotation and the three
  // glyph opacities through `interpolate` (the very keyframes of `buildAnnaSpinnerMotionSpecs`).
  // Pausing / resuming a spinner (hidden keep-alive slot, 210ms glide) is then a single native op
  // instead of stopping four 9-channel motions, so hiding the Briefing's spinners stays cheap.
  const phase = createAnimatedValue(0);
  const rotateNode = phase.interpolate(specInterpolation(specs.rotate, "rotate", "deg"));
  const glyphNodes: Record<"Λ" | "N" | "И", AnimatedNode> = {
    "Λ": phase.interpolate(specInterpolation(specs.glyphOpacity["Λ"], "opacity")),
    N: phase.interpolate(specInterpolation(specs.glyphOpacity.N, "opacity")),
    "И": phase.interpolate(specInterpolation(specs.glyphOpacity["И"], "opacity")),
  };

  let clock: { frame: () => number; release: () => void } | null = null;
  let lastFrame = 0;
  const stopMotions = () => {
    void phase.stop();
    if (clock) {
      clock.release();
      clock = null;
    }
  };
  cleanup(stopMotions);

  // Runs / pauses in the render phase (a computed the view reads), never in a post-commit effect:
  // a slot hiding or gliding pauses its spinners inside that very commit, with no follow-up commit.
  const running = computed(() => {
    const active = isActive();
    const reduced = active && isAppMotionReduced();
    untracked(() => {
      if (!active) {
        stopMotions();
        return;
      }
      if (reduced) {
        // As a motion does when less motion is asked for: rest where the loop ends (upright Λ),
        // and so does the a11y glyph — no shared-clock beat re-rendering a static spinner.
        stopMotions();
        phase.set(0);
        lastFrame = 0;
      } else {
        if (!clock) clock = acquireSharedSpinnerClock(intervalMs);
        void phase.keyframes([0, 1], {
          duration: specs.cycleDurationMs,
          easing: "linear",
          iterations: "infinite",
        });
      }
    });
    return active;
  });

  /** The a11y frame: follows the shared clock while running, holds its last value while paused. */
  const frameIndex = () => {
    if (running() && clock) lastFrame = clock.frame();
    return lastFrame;
  };

  return (
    <View
      testID={props.testID}
      accessibilityLabel={`ANNA ${currentGlyph()} (${frameIndex() + 1}/4)`}
      accessibilityValue={{ text: `${frameIndex()}:${currentGlyph()}` }}
      style={{
        width: s(),
        height: s(),
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        position: "relative",
        transform: [{ rotate: rotateNode }],
      }}
    >
      {GLYPH_ASSETS.map(({ glyph, src }) => (
        <View
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            width: s(),
            height: s(),
            opacity: glyphNodes[glyph],
          }}
        >
          <Image
            src={src}
            style={{
              width: s(),
              height: s(),
              objectFit: "contain",
              tintColor: tintColor(),
            }}
          />
        </View>
      ))}
    </View>
  );
}
