import {
  cleanup,
  computed,
  context,
  createAnimatedValue,
  effect,
  signal,
  Text,
  untracked,
  View,
} from "nsh";
import type { Accessor, AnimatedValue, Bounds, JSX, StyleProp, ViewStyle } from "nsh";
import { easePanel, isAppMotionReduced, PANE_GLIDE_DURATION_MS } from "../theme/motion";
import { FONT_MONO, FONT_SANS, shouldSuppressScrollCardShadow, type NordPalette, fs } from "../theme/nord";
import { SolarIcon, type SolarIconName } from "./Icons";

/*
 * Sliding Tabs — one floating indicator + a horizontally sliding content pane (C-050 「零砍动效」).
 *
 * The glide runs natively, never in a QuickJS frame loop:
 * - Each mounted content slot owns a `createMotion()`; a switch plays
 *   `translateX: [from, to]` over `PANE_GLIDE_DURATION_MS` on `cubic-bezier(0.2, 0, 0, 1)` (`easePanel`)
 *   for the outgoing and the incoming slot. Exactly two JS commits per switch: the one that inserts /
 *   reveals the incoming slot and the one that retires the outgoing slot when `play()` resolves. Zero
 *   commits while it glides, so `view.anim_translating()` lights up and nsh's `motion_cache` rasterizes
 *   each slot once into an `ID2D1Bitmap1` and only blits it (dropped the frame the glide settles).
 * - Flash-free: start offsets are written synchronously (`translateX.set`) in the very turn the
 *   switch is computed, before that commit paints; a freshly mounted slot is created at its start
 *   offset (`createMotion({ initial })`). It can never paint at rest first and snap back.
 * - Slots are opaque (`slotBackgroundColor`) and clip (`overflow: "hidden"`): motion_cache's Tier-1
 *   ClearType-exact cache needs a solid self background and no overflowing child shadow.
 * - `SlidingSlotActiveContext` tells what a slot renders whether it is gliding or hidden: an
 *   `<AnnaSpinner>` inside pauses for the 210ms glide (a ticking child would invalidate the cached
 *   bitmap on every frame and trip motion_cache's THRASH_LIMIT) and stops while its slot is hidden.
 * - The indicator glides natively too (FLIP): the switching commit lays it out at its target and a
 *   motion offsets it back onto its from-rect (`translate` + `scale` along the axis), then plays to
 *   rest. nsh transitions transform but not `width`, so this is how the pill keeps resizing smoothly
 *   with zero JS frames.
 */

/** A tab: its id, plus anything the caller's `renderTab` needs (label, icon, ...). */
export interface SlidingTabDef<Id extends string = string> {
  id: Id;
  /** Plain label for the default renderer. */
  label?: string;
  testID?: string;
}

export interface SlidingTabsOptions<T extends SlidingTabDef> {
  /** Reactive, ordered tab list (order decides the slide direction). */
  tabs: () => readonly T[];
  /** Reactive active id (controlled). */
  active: () => T["id"];
  /** Called when a tab is pressed; the caller updates `active`. */
  onChange: (id: T["id"]) => void;
  /** Glide duration (ms), `PANE_GLIDE_DURATION_MS` by default. */
  durationMs?: number;
  /**
   * Tab ids whose content slots stay mounted (hidden) after first mount instead of unmounting on switch:
   * the high-frequency panes (ANNA chat, Briefing). Kept for as long as the controller lives.
   */
  keepAliveIds?: readonly T["id"][];
  /**
   * Tab ids kept mounted (hidden) only for `keepAliveTtlMs` after they slid out, then unmounted (their
   * data stays in the Store): low-frequency heavy panes (Settings, Audit, Files, Calendar). A revisit
   * inside the window is a hot switch; a later one builds the pane again from Store data.
   */
  ttlKeepAliveIds?: readonly T["id"][];
  /** How long a `ttlKeepAliveIds` slot stays mounted after it slid out (15 000 ms). */
  keepAliveTtlMs?: number;
  /**
   * R-5 Static-First indicator mode: record tab bounds non-reactively on mount (0 extra measurement
   * commit), returning `indicator() === null` while idle so the active pill renders its own elevated
   * style, and showing the gliding indicator ONLY during an animated switch.
   */
  lazyIndicator?: boolean;
}

/** Default TTL of `ttlKeepAliveIds` slots after they slid out. */
export const LOW_FREQ_KEEPALIVE_TTL_MS = 15_000;

/** The glide curve as nsh's native easing (`easePanel`'s control points). */
export const GLIDE_EASING: [number, number, number, number] = [0.2, 0, 0, 1];

interface IndicatorRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface TransitionState<Id extends string> {
  seq: number;
  current: Id;
  /** Outgoing id while sliding (`null` on first render / instant switches). */
  previous: Id | null;
  /** +1: new content comes in from the right (moving right); -1: from the left. */
  dir: 1 | -1;
  /** Snaps without motion (first render, reduce motion, unknown previous tab). */
  instant: boolean;
  /** Indicator edges when the switch happened (null: snap to the target). */
  indicatorFrom: IndicatorRect | null;
  /** Outgoing slot's offset when the switch happened (a mid-flight interruption keeps it). */
  outgoingFrom: number;
  /** Incoming slot's offset when the switch happened. */
  incomingFrom: number;
  /** Where the outgoing slot glides to (`-dir * width`). */
  outgoingTo: number;
}

/** What a content slot tells the components it renders (`SlidingSlotActiveContext`). */
export interface SlidingSlotState {
  /** The slot (or a slot around it) is in its 210ms glide: pause self-animating content. */
  isSlotGliding: () => boolean;
  /** The slot (or a slot around it) is mounted but hidden (keep-alive / TTL): stop all motion. */
  isSlotHidden: () => boolean;
}

const RESTING_SLOT: SlidingSlotState = {
  isSlotGliding: () => false,
  isSlotHidden: () => false,
};

/** Nearest sliding slot's glide / hidden state (nested slots combine with their ancestors'). */
export const SlidingSlotActiveContext = context<SlidingSlotState>(RESTING_SLOT);

export interface SlidingTabsController<T extends SlidingTabDef> {
  readonly tabs: () => readonly T[];
  /** The active id as rendered (follows `active()` in the same commit). */
  readonly current: Accessor<T["id"]>;
  /** Presses a tab: forwards to `onChange` (motion starts only when `active()` changes). */
  select(id: T["id"]): void;
  /** Indicator geometry in the strip's coordinates (whole pixels); `null` until measured (or idle, lazy mode). */
  readonly indicator: Accessor<{ left: number; width: number; top: number; height: number } | null>;
  /** True while a switch glides (between its two commits). */
  readonly gliding: Accessor<boolean>;
  /** Glide duration while a switch glides (0 when the switch is instant / at rest). */
  readonly glideDurationMs: Accessor<number>;
  /** The floating indicator's FLIP values (bound by `SlidingTabStrip`). */
  readonly indicatorFlip: FlipValues;
  /** Ids of the mounted content slots, in tab order (two while sliding, else one, plus kept-alive ids). */
  readonly slots: Accessor<readonly T["id"][]>;
  /** Whether a mounted slot is currently inactive and settled (keep-alive hidden state). */
  isHidden(id: T["id"]): boolean;
  /** Whether `id` is one of the two slots of the switch gliding now. */
  isGlidingSlot(id: T["id"]): boolean;
  /** A slot's start offset in the current switch (whole pixels; 0 at rest). */
  offsetOf(id: T["id"]): number;
  /** Strip items report their frame (`onLayout`). */
  measureTab(id: T["id"], bounds: Bounds): void;
  /** Content pane reports its width (`onLayout`). */
  measureBody(bounds: Bounds): void;
  /** A content slot hands over its native translateX value (and takes it back on unmount). */
  attachSlotMotion(id: T["id"], translateX: AnimatedValue | null): void;
}

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function isMotionReduced(): boolean {
  return isAppMotionReduced();
}

/** Eased whole-pixel interpolation along `easePanel` at raw progress `p` (0..1). */
export function slideValue(from: number, to: number, p: number): number {
  if (p >= 1) return Math.round(to);
  if (p <= 0) return Math.round(from);
  return Math.round(from + (to - from) * easePanel(p));
}

/** An indicator rect's span along one axis. */
interface Span {
  pos: number;
  size: number;
}

/**
 * FLIP indicator glide: the view is laid out at the target; `arm` offsets it (synchronously, before
 * that commit paints) so it shows the from-rect, `play` runs translate + scale back to rest natively.
 * Scale pivots on the center, so the offset is the center delta and both edges travel on the curve.
 */
export interface FlipIndicator {
  /** Bare animated values (4 native channels, not a 9-channel motion). */
  readonly values: FlipValues;
  arm(from: IndicatorRect, to: IndicatorRect): void;
  play(durationMs: number): Promise<unknown>;
  rest(): void;
  /** Where the indicator is on screen now (null when resting). */
  live(): IndicatorRect | null;
}

export interface FlipValues {
  tx: AnimatedValue;
  ty: AnimatedValue;
  sx: AnimatedValue;
  sy: AnimatedValue;
}

const spanOf = (r: IndicatorRect, vertical: boolean): Span =>
  vertical ? { pos: r.top, size: r.bottom - r.top } : { pos: r.left, size: r.right - r.left };

function flipOffset(from: Span, to: Span): { t: number; s: number } {
  const s = to.size > 0 ? from.size / to.size : 1;
  return { t: from.pos + from.size / 2 - (to.pos + to.size / 2), s: Number.isFinite(s) && s > 0 ? s : 1 };
}

export function createFlipIndicator(): FlipIndicator {
  const values: FlipValues = {
    tx: createAnimatedValue(0),
    ty: createAnimatedValue(0),
    sx: createAnimatedValue(1),
    sy: createAnimatedValue(1),
  };
  let glide: { from: IndicatorRect; to: IndicatorRect; startedAt: number | null; ms: number } | null = null;
  const setAll = (tx: number, sx: number, ty: number, sy: number) => {
    values.tx.set(tx);
    values.sx.set(sx);
    values.ty.set(ty);
    values.sy.set(sy);
  };
  const rest = () => {
    glide = null;
    setAll(0, 1, 0, 1);
  };
  const live = (): IndicatorRect | null => {
    if (!glide) return null;
    const g = glide;
    const p = g.startedAt === null || g.ms <= 0 ? 0 : Math.min(1, (nowMs() - g.startedAt) / g.ms);
    const e = easePanel(p);
    const lerp = (a: number, b: number) => a + (b - a) * e;
    return {
      left: lerp(g.from.left, g.to.left),
      right: lerp(g.from.right, g.to.right),
      top: lerp(g.from.top, g.to.top),
      bottom: lerp(g.from.bottom, g.to.bottom),
    };
  };
  return {
    values,
    arm(from, to) {
      glide = { from, to, startedAt: null, ms: 0 };
      const x = flipOffset(spanOf(from, false), spanOf(to, false));
      const y = flipOffset(spanOf(from, true), spanOf(to, true));
      setAll(x.t, x.s, y.t, y.s);
    },
    play(ms) {
      if (!glide) return Promise.resolve();
      glide.startedAt = nowMs();
      glide.ms = ms;
      const x = flipOffset(spanOf(glide.from, false), spanOf(glide.to, false));
      const y = flipOffset(spanOf(glide.from, true), spanOf(glide.to, true));
      const timing = { duration: ms, easing: GLIDE_EASING };
      const plays: Promise<unknown>[] = [];
      // Only the channels that actually move glide (a row strip never moves vertically).
      if (x.t !== 0) plays.push(values.tx.keyframes([x.t, 0], timing));
      if (x.s !== 1) plays.push(values.sx.keyframes([x.s, 1], timing));
      if (y.t !== 0) plays.push(values.ty.keyframes([y.t, 0], timing));
      if (y.s !== 1) plays.push(values.sy.keyframes([y.s, 1], timing));
      const done = plays.length > 0 ? Promise.all(plays) : Promise.resolve();
      const mine = glide;
      void done.then(() => {
        if (glide === mine) glide = null;
      });
      return done;
    },
    rest,
    live,
  };
}

/** The axis-relevant FLIP channels of an indicator (the other axis is laid out, never scaled). */
function flipTransform(flip: FlipValues, vertical: boolean): ViewStyle["transform"] {
  return vertical ? [{ translateY: flip.ty }, { scaleY: flip.sy }] : [{ translateX: flip.tx }, { scaleX: flip.sx }];
}

interface SlotGlide {
  from: number;
  to: number;
  /** When `play()` was issued (null: armed, not started yet). */
  startedAt: number | null;
}

/**
 * Shared tab controller: create it once in the owning component, hand it to a
 * `SlidingTabStrip` (wherever the header wants the tabs) and a `SlidingTabContent`.
 */
export function createSlidingTabs<T extends SlidingTabDef>(
  options: SlidingTabsOptions<T>,
): SlidingTabsController<T> {
  type Id = T["id"];
  const duration = options.durationMs ?? PANE_GLIDE_DURATION_MS;
  const lazyIndicator = Boolean(options.lazyIndicator);
  const ttlMs = Math.max(0, options.keepAliveTtlMs ?? LOW_FREQ_KEEPALIVE_TTL_MS);

  const plainTabRects: Record<string, { x: number; y: number; width: number; height: number }> = {};
  const tabRects = signal<Record<string, { x: number; y: number; width: number; height: number }>>({});
  let latestBodyWidth = 0;
  /** Seq of the last switch whose glide finished (its second commit). */
  const settledSeq = signal<number>(0);
  /** The floating indicator's native FLIP glide. */
  const flip = createFlipIndicator();

  /** Native motions of the mounted slots, and the JS mirror of what each one plays. */
  const motions = new Map<Id, AnimatedValue>();
  const glides = new Map<Id, SlotGlide>();

  const indexOf = (id: Id): number => untracked(() => options.tabs().findIndex((t) => t.id === id));

  /** Where a slot is on screen now (estimated along the same curve the native glide runs). */
  const liveOffset = (id: Id): number => {
    const g = glides.get(id);
    if (!g) return 0;
    if (g.startedAt === null) return Math.round(g.from);
    const p = duration > 0 ? (nowMs() - g.startedAt) / duration : 1;
    return slideValue(g.from, g.to, Math.min(1, Math.max(0, p)));
  };

  const targetRect = (id: Id): IndicatorRect | null => {
    const r = lazyIndicator ? plainTabRects[id] : tabRects()[id];
    return r ? { left: r.x, right: r.x + r.width, top: r.y, bottom: r.y + r.height } : null;
  };

  const isGliding = (t: TransitionState<Id>): boolean =>
    !t.instant && t.previous !== null && settledSeq() !== t.seq;

  /** Writes a slot's start offset natively, synchronously (before the switching commit paints). */
  const armSlot = (id: Id, from: number, to: number): void => {
    glides.set(id, { from, to, startedAt: null });
    motions.get(id)?.set(Math.round(from));
  };

  const restSlot = (id: Id): void => {
    glides.delete(id);
    motions.get(id)?.set(0);
  };

  const transition = computed<TransitionState<Id>>((prev) => {
    const id = options.active();
    if (prev && prev.current === id) return prev;
    return untracked(() => {
      const reduced = isMotionReduced();
      if (!prev) {
        return {
          seq: 0,
          current: id,
          previous: null,
          dir: 1,
          instant: true,
          indicatorFrom: null,
          outgoingFrom: 0,
          incomingFrom: 0,
          outgoingTo: 0,
        } satisfies TransitionState<Id>;
      }
      const prevIdx = indexOf(prev.current);
      const nextIdx = indexOf(id);
      const instant = reduced || duration <= 0 || prevIdx < 0 || nextIdx < 0;
      const dir: 1 | -1 = nextIdx > prevIdx ? 1 : -1;
      const w = latestBodyWidth;
      // Capture what is on screen right now so a mid-flight switch continues from there.
      const prevWasGliding = isGliding(prev);
      const outgoingFrom = prevWasGliding ? liveOffset(prev.current) : 0;
      const reversing = prevWasGliding && prev.previous === id;
      const incomingFrom = reversing ? liveOffset(id) : dir * w;
      const prevIndicator = prevWasGliding ? flip.live() : targetRect(prev.current);
      const next: TransitionState<Id> = {
        seq: prev.seq + 1,
        current: id,
        previous: instant ? null : prev.current,
        dir,
        instant,
        indicatorFrom: instant ? null : prevIndicator ?? targetRect(prev.current),
        outgoingFrom,
        incomingFrom,
        outgoingTo: -dir * w,
      };
      // Every other slot rests; the two gliding ones start where this commit paints them.
      for (const key of Array.from(glides.keys())) {
        if (instant || (key !== id && key !== prev.current)) restSlot(key);
      }
      if (instant) {
        restSlot(id);
        restSlot(prev.current);
        flip.rest();
      } else {
        armSlot(prev.current, outgoingFrom, next.outgoingTo);
        armSlot(id, incomingFrom, 0);
        const to = targetRect(id);
        if (next.indicatorFrom && to) flip.arm(next.indicatorFrom, to);
        else flip.rest();
      }
      return next;
    });
  });

  /** Indicator rect a transition lays out (the target; lazy mode: only while it glides). */
  function shownIndicatorRect(t: TransitionState<Id>): IndicatorRect | null {
    if (lazyIndicator && !isGliding(t)) return null;
    return targetRect(t.current);
  }

  // Plays the armed glides natively; the only JS work until it settles is this one call.
  let glideToken = 0;
  cleanup(() => {
    glideToken += 1;
  });
  effect(() => {
    const t = transition();
    untracked(() => {
      const token = ++glideToken;
      if (t.instant || t.previous === null) return;
      // The indicator glides alongside; the slots' plays decide when the switch settles.
      void flip.play(duration);
      const ids: Id[] = [t.previous, t.current];
      const plays: Promise<unknown>[] = [];
      const startedAt = nowMs();
      for (const id of ids) {
        const g = glides.get(id);
        const motion = motions.get(id);
        if (!g) continue;
        g.startedAt = startedAt;
        if (!motion) continue;
        plays.push(
          motion.keyframes([Math.round(g.from), Math.round(g.to)], { duration, easing: GLIDE_EASING }),
        );
      }
      const settle = () => {
        if (token !== glideToken) return;
        // Second (last) commit: the outgoing slot retires (unmounts, or hides when kept alive).
        settledSeq.set(t.seq);
        restSlot(t.previous as Id);
        glides.delete(t.current);
      };
      if (plays.length === 0) {
        setTimeout(settle, duration);
      } else {
        void Promise.all(plays).then(settle, settle);
      }
    });
  });

  const current = computed(() => transition().current);
  const gliding = computed(() => isGliding(transition()));
  const glideDurationMs = computed(() => (gliding() ? duration : 0));

  const indicator = computed(() => {
    const r = shownIndicatorRect(transition());
    return r
      ? {
          left: r.left,
          width: Math.max(0, r.right - r.left),
          top: r.top,
          height: Math.max(0, r.bottom - r.top),
        }
      : null;
  });

  const keepAliveSet = new Set<Id>(options.keepAliveIds ?? []);
  const ttlSet = new Set<Id>(options.ttlKeepAliveIds ?? []);
  const mountedKeepAlive = new Set<Id>();
  /** TTL slots mounted right now, and their eviction timers. */
  const ttlMounted = signal<ReadonlySet<Id>>(new Set<Id>());
  const ttlTimers = new Map<Id, ReturnType<typeof setTimeout>>();
  cleanup(() => {
    for (const timer of ttlTimers.values()) clearTimeout(timer);
    ttlTimers.clear();
  });

  // TTL keep-alive: a low-frequency slot that slid out is unmounted `ttlMs` later unless revisited.
  effect(() => {
    const t = transition();
    const settled = !isGliding(t);
    untracked(() => {
      const mounted = new Set(ttlMounted());
      let changed = false;
      if (ttlSet.has(t.current)) {
        const timer = ttlTimers.get(t.current);
        if (timer !== undefined) {
          clearTimeout(timer);
          ttlTimers.delete(t.current);
        }
        if (!mounted.has(t.current)) {
          mounted.add(t.current);
          changed = true;
        }
      }
      if (settled) {
        for (const id of mounted) {
          if (id === t.current || ttlTimers.has(id)) continue;
          ttlTimers.set(
            id,
            setTimeout(() => {
              ttlTimers.delete(id);
              if (untracked(() => transition().current) === id) return;
              const next = new Set(untracked(ttlMounted));
              if (next.delete(id)) ttlMounted.set(next);
            }, ttlMs),
          );
        }
      }
      if (changed) ttlMounted.set(mounted);
    });
  });

  const slots = computed<readonly Id[]>((prev) => {
    const t = transition();
    if (keepAliveSet.has(t.current)) {
      mountedKeepAlive.add(t.current);
    }
    if (t.previous !== null && keepAliveSet.has(t.previous)) {
      mountedKeepAlive.add(t.previous);
    }
    const ttlLive = ttlMounted();
    const settled = !isGliding(t);
    const activeSet = new Set<Id>(mountedKeepAlive);
    for (const id of ttlLive) activeSet.add(id);
    activeSet.add(t.current);
    if (!settled && t.previous !== null) {
      activeSet.add(t.previous);
    }
    const order = untracked(() => options.tabs().map((x) => x.id as Id));
    const next = Array.from(activeSet).sort((a, b) => order.indexOf(a) - order.indexOf(b));
    if (prev && prev.length === next.length && prev.every((v, i) => v === next[i])) return prev;
    return next;
  });

  const isHidden = (id: Id): boolean => {
    const t = transition();
    if (t.current === id) return false;
    return !isGliding(t) || t.previous !== id;
  };

  const isGlidingSlot = (id: Id): boolean => {
    const t = transition();
    return isGliding(t) && (t.current === id || t.previous === id);
  };

  const offsets = computed<Record<string, number>>(() => {
    const t = transition();
    if (!isGliding(t) || t.previous === null) return { [t.current]: 0 };
    return { [t.previous]: Math.round(t.outgoingFrom), [t.current]: Math.round(t.incomingFrom) };
  });

  return {
    tabs: options.tabs,
    current,
    select(id) {
      // Always forwarded (a re-press may mean something to the caller); motion follows `active()` only.
      options.onChange(id);
    },
    indicator,
    gliding,
    glideDurationMs,
    indicatorFlip: flip.values,
    slots,
    isHidden,
    isGlidingSlot,
    offsetOf: (id) => offsets()[id] ?? 0,
    measureTab(id, bounds) {
      const x = Math.round(bounds.origin.x);
      const y = Math.round(bounds.origin.y);
      const width = Math.round(bounds.size.width);
      const height = Math.round(bounds.size.height);
      const prevPlain = plainTabRects[id];
      if (
        prevPlain &&
        prevPlain.x === x &&
        prevPlain.y === y &&
        prevPlain.width === width &&
        prevPlain.height === height
      ) {
        return;
      }
      plainTabRects[id] = { x, y, width, height };
      if (lazyIndicator) {
        // Non-reactive cache only: avoids second measurement commit on initial static mount.
        return;
      }
      tabRects.update((m) => ({ ...m, [id]: { x, y, width, height } }));
    },
    measureBody(bounds) {
      const w = Math.round(bounds.size.width);
      if (w <= 0) return;
      // Plain value: read when the next switch is computed (a resize mid-glide keeps its geometry).
      latestBodyWidth = w;
    },
    attachSlotMotion(id, motion) {
      if (motion) {
        motions.set(id, motion);
        const g = glides.get(id);
        if (g) motion.set(Math.round(g.from));
      } else {
        motions.delete(id);
      }
    },
  };
}

export interface SlidingTabExtraItem<Id extends string = string> {
  id: string;
  beforeTabId?: Id;
  afterTabId?: Id;
  render: () => JSX.Element;
}

export interface SlidingTabStripProps<T extends SlidingTabDef> {
  controller: SlidingTabsController<T>;
  /** Underline color (follow the existing active-tab indicator color when `variant` is `"underline"`). */
  indicatorColor: () => string;
  /** Visual indicator treatment: `"underline"` (2px bottom bar, default) or `"pill"` (gliding segmented pill behind tabs). */
  variant?: "underline" | "pill";
  /** Tab strip layout axis: `"horizontal"` (default row) or `"vertical"` (stacked column rail). */
  axis?: "horizontal" | "vertical";
  /** Optional custom style for the gliding indicator (e.g. elevated surface, radius & shadow for `"pill"` variant). */
  indicatorStyle?: StyleProp<ViewStyle>;
  /** Inner content of a tab item. */
  renderTab: (tab: () => T, active: () => boolean) => JSX.Element;
  /** Optional non-tab action items interleaved at exact positions along the same strip axis (keeps direct-child geometry for FLIP measurement). */
  extraItems?: ReadonlyArray<SlidingTabExtraItem<T["id"]>>;
  /** Optional hover tooltip per tab item (used for pure-icon strips). */
  tabTooltip?: (tab: () => T) => JSX.Element;
  /** Optional accessibility label per tab item. */
  tabAccessibilityLabel?: (tab: () => T) => string;
  /** The pressable tab item's style. Reserve the bar's 2px with `paddingBottom` where the old border was. */
  itemStyle?: (tab: T, active: boolean) => StyleProp<ViewStyle>;
  itemHoverStyle?: StyleProp<ViewStyle>;
  /** The row's style (height, gap, padding). */
  style?: StyleProp<ViewStyle>;
  testID?: string;
  indicatorTestID?: string;
}

/**
 * The floating indicator's layout at its target rect (whole pixels) plus the controller's FLIP
 * transform, which offsets it onto the from-rect during a glide and is identity at rest.
 */
function indicatorGeometry(
  rect: { left: number; width: number; top: number; height: number } | null,
  vertical: boolean,
  flip: FlipValues,
): ViewStyle {
  const r = rect ?? { left: 0, width: 0, top: 0, height: 0 };
  return vertical
    ? { top: Math.round(r.top), height: r.height, transform: flipTransform(flip, true) }
    : { left: Math.round(r.left), width: r.width, transform: flipTransform(flip, false) };
}

/** The tab row with one gliding indicator (2px underline or segmented pill) driven by `controller`. */
export function SlidingTabStrip<T extends SlidingTabDef>(props: SlidingTabStripProps<T>) {
  const ctrl = props.controller;
  const isPill = props.variant === "pill";
  const isVertical = props.axis === "vertical";
  const hasExtras = Boolean(props.extraItems && props.extraItems.length > 0);
  type StripEntry =
    | { kind: "tab"; key: string; tab: T }
    | { kind: "extra"; key: string; render: () => JSX.Element };
  const mergedEntries = computed<StripEntry[]>(() => {
    const extras = props.extraItems ?? [];
    const out: StripEntry[] = [];
    for (const tab of ctrl.tabs()) {
      for (const ex of extras) {
        if (ex.beforeTabId === tab.id) {
          out.push({ kind: "extra", key: `extra:${ex.id}`, render: ex.render });
        }
      }
      out.push({ kind: "tab", key: `tab:${tab.id}`, tab });
      for (const ex of extras) {
        if (ex.afterTabId === tab.id) {
          out.push({ kind: "extra", key: `extra:${ex.id}`, render: ex.render });
        }
      }
    }
    return out;
  });
  return (
    <View
      testID={props.testID}
      role="tablist"
      style={[{ flexDirection: isVertical ? "column" : "row", position: "relative" }, props.style]}
    >
      <If when={isPill && ctrl.indicator() !== null}>
        <View
          testID={props.indicatorTestID}
          style={[
            {
              position: "absolute",
              pointerEvents: "none",
              ...(isVertical ? { left: 0, right: 0 } : { top: 0, bottom: 0 }),
              ...indicatorGeometry(ctrl.indicator(), isVertical, ctrl.indicatorFlip),
            },
            props.indicatorStyle,
          ]}
        />
      </If>
      {hasExtras ? (
        <Each of={mergedEntries()} key={(entry) => entry.key}>
          {(entry) => {
            if (entry().kind === "extra") {
              return (entry() as { kind: "extra"; key: string; render: () => JSX.Element }).render();
            }
            const tab = () => (entry() as { kind: "tab"; key: string; tab: T }).tab;
            const active = () => ctrl.current() === tab().id;
            return (
              <View
                role="tab"
                accessibilityLabel={props.tabAccessibilityLabel?.(tab)}
                accessibilityState={{ selected: active() }}
                tooltip={props.tabTooltip?.(tab)}
                testID={tab().testID}
                onPress={() => ctrl.select(tab().id)}
                onLayout={(e) => ctrl.measureTab(tab().id, e.bounds)}
                hoverStyle={isPill && active() ? undefined : props.itemHoverStyle}
                style={[
                  { cursor: "pointer", position: isPill ? "relative" : undefined },
                  props.itemStyle?.(tab(), active()),
                ]}
              >
                <If when={isPill && active() && ctrl.indicator() === null}>
                  <View
                    testID={props.indicatorTestID}
                    style={[
                      {
                        position: "absolute",
                        top: 0,
                        bottom: 0,
                        left: 0,
                        right: 0,
                        pointerEvents: "none",
                      },
                      props.indicatorStyle,
                    ]}
                  />
                </If>
                {props.renderTab(tab, active)}
              </View>
            );
          }}
        </Each>
      ) : (
        <Each of={ctrl.tabs()} key={(tab) => tab.id}>
          {(tab) => {
            const active = () => ctrl.current() === tab().id;
            return (
              <View
                role="tab"
                accessibilityLabel={props.tabAccessibilityLabel?.(tab)}
                accessibilityState={{ selected: active() }}
                tooltip={props.tabTooltip?.(tab)}
                testID={tab().testID}
                onPress={() => ctrl.select(tab().id)}
                onLayout={(e) => ctrl.measureTab(tab().id, e.bounds)}
                hoverStyle={isPill && active() ? undefined : props.itemHoverStyle}
                style={[
                  { cursor: "pointer", position: isPill ? "relative" : undefined },
                  props.itemStyle?.(tab(), active()),
                ]}
              >
                <If when={isPill && active() && ctrl.indicator() === null}>
                  <View
                    testID={props.indicatorTestID}
                    style={[
                      {
                        position: "absolute",
                        top: 0,
                        bottom: 0,
                        left: 0,
                        right: 0,
                        pointerEvents: "none",
                      },
                      props.indicatorStyle,
                    ]}
                  />
                </If>
                {props.renderTab(tab, active)}
              </View>
            );
          }}
        </Each>
      )}
      <If when={!isPill}>
        <View
          testID={props.indicatorTestID}
          style={[
            {
              position: "absolute",
              backgroundColor: props.indicatorColor(),
              pointerEvents: "none",
              ...(isVertical ? { right: 0, width: 2 } : { bottom: 0, height: 2 }),
              ...indicatorGeometry(ctrl.indicator(), isVertical, ctrl.indicatorFlip),
            },
            props.indicatorStyle,
          ]}
        />
      </If>
    </View>
  );
}

export interface SlidingTabContentProps<T extends SlidingTabDef> {
  controller: SlidingTabsController<T>;
  /** Called once per mounted slot (a slot stays mounted while it slides out). */
  renderContent: (id: T["id"]) => JSX.Element;
  /** The clipping pane's style (`flex: 1` by default). */
  style?: StyleProp<ViewStyle>;
  testID?: string;
  /** Test ID of each slot. */
  slotTestID?: (id: T["id"]) => string;
  /** Optional additional tab ids to keep mounted (hidden) after first mount. */
  keepAliveIds?: readonly T["id"][];
  /**
   * The opaque surface color behind the panes (the color the pane shows where its content does not
   * paint). Every slot fills with it and clips its content: nsh's motion_cache then rasterizes a
   * gliding slot once (ClearType-exact, Tier 1) and only blits it while it slides.
   */
  slotBackgroundColor?: () => string;
}

/** The clipped content pane: the incoming tab slides in from the side the underline moves to. */
export function SlidingTabContent<T extends SlidingTabDef>(props: SlidingTabContentProps<T>) {
  type Id = T["id"];
  const ctrl = props.controller;
  const contentKeepAliveSet = new Set<Id>(props.keepAliveIds ?? []);
  const contentMountedKeepAlive = new Set<Id>();
  const parentSlot = SlidingSlotActiveContext();

  const renderedSlots = computed<readonly Id[]>((prev) => {
    const base = ctrl.slots();
    if (contentKeepAliveSet.size === 0) return base;
    for (const id of base) {
      if (contentKeepAliveSet.has(id)) {
        contentMountedKeepAlive.add(id);
      }
    }
    if (contentMountedKeepAlive.size === 0) return base;
    const merged = new Set<Id>(base);
    for (const id of contentMountedKeepAlive) {
      merged.add(id);
    }
    if (merged.size === base.length) return base;
    const order = untracked(() => ctrl.tabs().map((x) => x.id as Id));
    const next = Array.from(merged).sort((a, b) => order.indexOf(a) - order.indexOf(b));
    if (prev && prev.length === next.length && prev.every((v, i) => v === next[i])) return prev;
    return next;
  });

  let lastVisibleSlotWidth = 0;
  let lastVisibleSlotHeight = 0;

  return (
    <View
      testID={props.testID}
      onLayout={(e) => {
        const w = Math.round(e.bounds.size.width);
        const h = Math.round(e.bounds.size.height);
        if (w > 0) lastVisibleSlotWidth = w;
        if (h > 0) lastVisibleSlotHeight = h;
        ctrl.measureBody(e.bounds);
      }}
      style={[{ flex: 1, minHeight: 0, position: "relative", overflow: "hidden" }, props.style]}
    >
      <Each of={renderedSlots()} key={(id) => id}>
        {(id) => {
          const key = id();
          const isCurrent = () => ctrl.current() === key;
          const hidden = () => ctrl.isHidden(key);
          // Created at its start offset: a slot mounted by a switch paints there in its first frame.
          // One bare native value per slot (created at its start offset: no flash on first paint).
          const slideX = createAnimatedValue(untracked(() => ctrl.offsetOf(key)));
          ctrl.attachSlotMotion(key, slideX);
          cleanup(() => {
            void slideX.stop();
            ctrl.attachSlotMotion(key, null);
          });
          const slotState: SlidingSlotState = {
            isSlotGliding: () => parentSlot.isSlotGliding() || ctrl.isGlidingSlot(key),
            isSlotHidden: () => parentSlot.isSlotHidden() || hidden(),
          };
          let frozenWidth = lastVisibleSlotWidth;
          let frozenHeight = lastVisibleSlotHeight;
          return (
            <View
              testID={props.slotTestID?.(key)}
              accessibilityElementsHidden={!isCurrent()}
              importantForAccessibility={isCurrent() ? "auto" : "no-hide-descendants"}
              style={(() => {
                const isHiddenNow = hidden();
                if (!isHiddenNow) {
                  if (lastVisibleSlotWidth > 0) frozenWidth = lastVisibleSlotWidth;
                  if (lastVisibleSlotHeight > 0) frozenHeight = lastVisibleSlotHeight;
                } else {
                  if (frozenWidth <= 0 && lastVisibleSlotWidth > 0) frozenWidth = lastVisibleSlotWidth;
                  if (frozenHeight <= 0 && lastVisibleSlotHeight > 0) frozenHeight = lastVisibleSlotHeight;
                }
                const freezeWidth = isHiddenNow && frozenWidth > 0;
                const freezeHeight = isHiddenNow && frozenHeight > 0;
                const bg = props.slotBackgroundColor?.();
                return {
                  position: "absolute",
                  top: 0,
                  left: 0,
                  right: freezeWidth ? "auto" : 0,
                  width: freezeWidth ? frozenWidth : "auto",
                  bottom: freezeHeight ? "auto" : 0,
                  height: freezeHeight ? frozenHeight : "auto",
                  flexDirection: "column",
                  // Opaque + clipped: what motion_cache needs to cache the gliding slot (Tier 1).
                  ...(bg ? { backgroundColor: bg } : {}),
                  overflow: "hidden",
                  // Stacked keep-alive: freeze hidden slot at its last visible pixel box (no `right: 0`/`bottom: 0`)
                  // so sidebar drags trigger 0 layouts / 0 textMeasures on hidden subtrees while preserving scroll.
                  visibility: isHiddenNow ? "hidden" : "visible",
                  opacity: isHiddenNow ? 0 : 1,
                  zIndex: isHiddenNow ? -1 : isCurrent() ? 2 : 1,
                  pointerEvents: isCurrent() ? "auto" : "none",
                  // Native glide: the offset lives in the slot's motion, never in a JS frame loop.
                  transform: [{ translateX: slideX }],
                };
              })()}
            >
              <SlidingSlotActiveContext.Provider value={slotState}>
                {props.renderContent(key)}
              </SlidingSlotActiveContext.Provider>
            </View>
          );
        }}
      </Each>
    </View>
  );
}

export interface SlidingTabsProps<T extends SlidingTabDef> extends SlidingTabsOptions<T> {
  palette: () => NordPalette;
  renderContent: (id: T["id"]) => JSX.Element;
  /** Underline color; `palette().accentBar` by default. */
  indicatorColor?: () => string;
  renderTab?: (tab: () => T, active: () => boolean) => JSX.Element;
  itemStyle?: (tab: T, active: boolean) => StyleProp<ViewStyle>;
  /** The header row around the strip. */
  stripStyle?: StyleProp<ViewStyle>;
  /** Shown right of the strip in the header row. */
  rightSlot?: JSX.Element;
  stripTestID?: string;
  indicatorTestID?: string;
  contentTestID?: string;
  contentStyle?: StyleProp<ViewStyle>;
  /** Opaque surface behind the sliding panes (`palette().bgBase` by default). */
  slotBackgroundColor?: () => string;
}

/** Header row (strip + optional right slot) on top of the sliding content: the simple case. */
export function SlidingTabs<T extends SlidingTabDef>(props: SlidingTabsProps<T>) {
  const controller = createSlidingTabs<T>(props);
  const p = () => props.palette();
  return (
    <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
      <View
        style={[
          {
            flexDirection: "row",
            alignItems: "stretch",
            justifyContent: "space-between",
            backgroundColor: p().bgHeader,
            borderBottomWidth: 1,
            borderBottomColor: p().lineDefault,
          },
          props.stripStyle,
        ]}
      >
        <SlidingTabStrip
          controller={controller}
          testID={props.stripTestID}
          indicatorTestID={props.indicatorTestID}
          indicatorColor={props.indicatorColor ?? (() => p().accentBar)}
          itemHoverStyle={{ backgroundColor: p().bgHover }}
          itemStyle={
            props.itemStyle ??
            (() => ({ paddingHorizontal: 9, paddingTop: 8, paddingBottom: 10 }))
          }
          style={{ alignItems: "center", gap: 2 }}
          renderTab={
            props.renderTab ??
            ((tab, active) => (
              <DefaultTabLabel tab={tab} active={active} palette={p} />
            ))
          }
        />
        {props.rightSlot}
      </View>
      <SlidingTabContent
        controller={controller}
        testID={props.contentTestID}
        style={props.contentStyle}
        renderContent={props.renderContent}
        slotBackgroundColor={props.slotBackgroundColor ?? (() => p().bgBase)}
      />
    </View>
  );
}

function DefaultTabLabel<T extends SlidingTabDef>(props: {
  tab: () => T;
  active: () => boolean;
  palette: () => NordPalette;
}) {
  return (
    <Text
      style={{
        fontFamily: FONT_MONO,
        fontSize: fs(12),
        fontWeight: props.active() ? "700" : "400",
        color: props.active() ? props.palette().textPrimary : props.palette().textMuted,
      }}
    >
      {props.tab().label ?? props.tab().id}
    </Text>
  );
}

// ============================================================================
// Compact Sliding Segmented Control (powered by createSlidingTabs)
// ============================================================================

export interface SegmentedOption<Id extends string = string> extends SlidingTabDef<Id> {
  label: string;
  icon?: SolarIconName;
}

export interface SegmentedControlProps<Id extends string = string> {
  options: () => readonly SegmentedOption<Id>[];
  value: () => Id;
  onChange: (id: Id) => void;
  palette: () => NordPalette;
  testID?: string;
  indicatorTestID?: string;
  fullWidth?: boolean;
  mono?: boolean;
}

/**
 * R-5: Compact restrained Segmented Control (Static-First, Glide-on-Interact).
 * - Initial static mount renders the active option's elevated pill style directly in 1 single commit
 *   (option rects are captured in a non-reactive plain dictionary, ZERO onLayout signal writes and
 *   ZERO second measurement commits even when 8 controls mount together on a settings tab).
 * - Only when the active value actually switches with animations enabled does a floating pill glide
 *   smoothly along `easePanel` (130ms) using the cached bounds, then hands off to static styling
 *   on the exact same frame with zero backgroundColor transition flash.
 */
/** Unified rounded-rectangle radii for Tab strips & SegmentedControls (tracks global `cornerRadius`, never full-pill). */
export function segmentedTrackRadius(p: NordPalette): number {
  return p.radius.md;
}
export function segmentedThumbRadius(p: NordPalette): number {
  return Math.max(0, p.radius.md - 1);
}

/** Compact glide duration for SegmentedControl pills (crisp 130ms along `easePanel`). */
export const SEGMENTED_GLIDE_DURATION_MS = 130;

/**
 * Native text-color transition paired with a gliding segmented/tab pill:
 * eases slowly at launch (preventing white-on-light disappearance before the dark pill arrives)
 * and settles crisply before the pill hands off to the static active background.
 */
export function segmentedLabelColorTransition(reduced: boolean): Pick<
  ViewStyle,
  "transitionProperty" | "transitionDuration" | "transitionTimingFunction"
> {
  if (reduced) {
    return {
      transitionProperty: undefined,
      transitionDuration: 0,
    };
  }
  return {
    transitionProperty: "color",
    transitionDuration: 95,
    transitionTimingFunction: "ease-in-out",
  };
}

/** One switch's floating pill: laid out at its target, FLIP-glided natively from where it was. */
function SegmentedGlidePill(props: {
  glide: { seq: number; from: IndicatorRect; to: IndicatorRect };
  durationMs: number;
  palette: () => NordPalette;
  testID?: string;
  onDone: (seq: number) => void;
}) {
  const { seq, from, to } = props.glide;
  const flip = createFlipIndicator();
  let disposed = false;
  cleanup(() => {
    disposed = true;
    void flip.values.tx.stop();
    void flip.values.sx.stop();
  });
  // Armed before this commit paints, so the pill's first frame already sits on its from-rect.
  flip.arm(from, to);
  const done = () => {
    if (!disposed) props.onDone(seq);
  };
  void flip.play(props.durationMs).then(done, done);
  const p = () => props.palette();
  const suppressShadow = () => shouldSuppressScrollCardShadow();
  return (
    <View
      testID={props.testID}
      style={{
        position: "absolute",
        top: 0,
        bottom: 0,
        left: Math.round(to.left),
        width: Math.max(0, Math.round(to.right - to.left)),
        transform: flipTransform(flip.values, false),
        backgroundColor: p().structuralActionBg,
        borderRadius: segmentedThumbRadius(p()),
        borderWidth: suppressShadow() ? 1 : 0,
        borderColor: suppressShadow() ? p().lineStrong : "transparent",
        boxShadow: suppressShadow() ? undefined : p().shadowCard,
        pointerEvents: "none",
      }}
    />
  );
}

interface SegmentedTransition<Id extends string> {
  seq: number;
  current: Id;
  glide: { seq: number; from: IndicatorRect; to: IndicatorRect } | null;
}

export function SegmentedControl<Id extends string = string>(props: SegmentedControlProps<Id>) {
  const plainRects: Record<string, { left: number; width: number }> = {};
  /**
   * Seq of the last switch whose pill glide settled. Driving transitions with `computed()` +
   * `settledSeq` (instead of an `effect()` writing a signal after render) ensures `staticActive()`
   * and `SegmentedGlidePill` flip in the exact same commit — zero 1-frame snap-back on press and
   * strictly 2 commits per switch (pill in + pill out), while resting controls allocate zero
   * native animated values (R-5).
   */
  const settledSeq = signal<number>(0);
  let glideStartedAt = 0;

  const asRect = (r: { left: number; width: number }): IndicatorRect => ({
    left: r.left,
    right: r.left + r.width,
    top: 0,
    bottom: 0,
  });

  /** Where the gliding pill is on screen now (a mid-flight switch continues from there). */
  const livePillOf = (g: { from: IndicatorRect; to: IndicatorRect }): IndicatorRect => {
    const e = easePanel(Math.min(1, Math.max(0, (nowMs() - glideStartedAt) / SEGMENTED_GLIDE_DURATION_MS)));
    const lerp = (a: number, b: number) => a + (b - a) * e;
    return { left: lerp(g.from.left, g.to.left), right: lerp(g.from.right, g.to.right), top: 0, bottom: 0 };
  };

  // C-050: two commits per switch (pill in at its target, pill out) and a native FLIP glide between.
  const transition = computed<SegmentedTransition<Id>>((prev) => {
    const nextId = props.value();
    if (!prev) {
      return { seq: 0, current: nextId, glide: null };
    }
    if (prev.current === nextId) return prev;
    return untracked(() => {
      const prevWasGliding = prev.glide !== null && settledSeq() !== prev.seq;
      const fromRect = prevWasGliding
        ? livePillOf(prev.glide!)
        : plainRects[prev.current]
          ? asRect(plainRects[prev.current]!)
          : null;
      const toRect = plainRects[nextId];
      const nextSeq = prev.seq + 1;
      if (
        isMotionReduced() ||
        !fromRect ||
        !toRect ||
        (Math.round(fromRect.left) === Math.round(toRect.left) &&
          Math.round(fromRect.right - fromRect.left) === Math.round(toRect.width))
      ) {
        return { seq: nextSeq, current: nextId, glide: null };
      }
      glideStartedAt = nowMs();
      return {
        seq: nextSeq,
        current: nextId,
        glide: { seq: nextSeq, from: fromRect, to: asRect(toRect) },
      };
    });
  });

  const activeGlide = computed(() => {
    const t = transition();
    return t.glide && settledSeq() !== t.seq ? t.glide : null;
  });

  const pillDone = (seq: number) => {
    if (untracked(transition).seq === seq) {
      settledSeq.set(seq);
    }
  };

  const p = () => props.palette();
  const reduced = () => isMotionReduced();

  return (
    <View
      testID={props.testID}
      role="tablist"
      style={{
        flexDirection: "row",
        alignItems: "stretch",
        alignSelf: props.fullWidth ? "stretch" : "flex-start",
        padding: 0,
        backgroundColor: p().mode === "light" ? p().bgSurface : p().bgInput,
        borderWidth: 1,
        borderColor: p().lineSubtle,
        borderRadius: segmentedTrackRadius(p()),
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "stretch",
          position: "relative",
          flex: props.fullWidth ? 1 : undefined,
        }}
      >
        <Each of={activeGlide() ? [activeGlide()!] : []} key={(g) => g.seq}>
          {(g) => (
            <SegmentedGlidePill
              glide={untracked(g)}
              durationMs={SEGMENTED_GLIDE_DURATION_MS}
              palette={props.palette}
              testID={props.indicatorTestID}
              onDone={pillDone}
            />
          )}
        </Each>
        <Each of={props.options()} key={(opt) => opt.id}>
          {(optAccessor) => {
            const opt = () => optAccessor();
            const active = () => props.value() === opt().id;
            const staticActive = () => active() && activeGlide() === null;
            return (
              <View
                role="button"
                testID={opt().testID}
                accessibilityState={{ selected: active() }}
                onPress={() => props.onChange(opt().id)}
                onLayout={(e) => {
                  const id = untracked(opt).id;
                  plainRects[id] = {
                    left: Math.round(e.bounds.origin.x),
                    width: Math.round(e.bounds.size.width),
                  };
                }}
                hoverStyle={active() ? undefined : { backgroundColor: p().bgHover }}
                style={{
                  // No HOVER_TRANSITION here: backgroundColor must hand off pixel-identically
                  // on the exact frame SegmentedGlidePill unmounts (zero transparent flash / ghost).
                  flex: props.fullWidth ? 1 : undefined,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 5,
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: segmentedThumbRadius(p()),
                  borderWidth: staticActive() && shouldSuppressScrollCardShadow() ? 1 : 0,
                  borderColor:
                    staticActive() && shouldSuppressScrollCardShadow()
                      ? p().lineStrong
                      : "transparent",
                  backgroundColor: staticActive() ? p().structuralActionBg : "transparent",
                  boxShadow:
                    staticActive() && !shouldSuppressScrollCardShadow()
                      ? p().shadowCard
                      : undefined,
                  cursor: "pointer",
                }}
              >
                {untracked(opt).icon ? (
                  <SolarIcon
                    name={opt().icon!}
                    size={12}
                    color={active() ? p().structuralActionFg : p().textMuted}
                  />
                ) : null}
                <Text
                  style={{
                    fontFamily: props.mono ? FONT_MONO : FONT_SANS,
                    fontSize: fs(12),
                    fontWeight: "500",
                    color: active() ? p().structuralActionFg : p().textMuted,
                    ...segmentedLabelColorTransition(reduced()),
                    numberOfLines: 1,
                  }}
                >
                  {opt().label}
                </Text>
              </View>
            );
          }}
        </Each>
      </View>
    </View>
  );
}
