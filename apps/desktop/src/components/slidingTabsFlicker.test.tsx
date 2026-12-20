import { expect, open, test } from "nsh/test";
import {
  SEGMENTED_GLIDE_DURATION_MS,
  segmentedLabelColorTransition,
} from "./SlidingTabs";

function normHex(color: string | null | undefined): string {
  if (!color) return "";
  return color.toLowerCase().slice(0, 7);
}

test("SegmentedControl tokens: compact glide duration & native label color transition respect reduced motion", () => {
  expect(SEGMENTED_GLIDE_DURATION_MS).toBeGreaterThanOrEqual(120);
  expect(SEGMENTED_GLIDE_DURATION_MS).toBeLessThanOrEqual(140);

  const animated = segmentedLabelColorTransition(false);
  expect(animated.transitionProperty).toBe("color");
  expect(Number(animated.transitionDuration)).toBeGreaterThan(0);
  expect(Number(animated.transitionDuration)).toBeLessThan(SEGMENTED_GLIDE_DURATION_MS);

  const reduced = segmentedLabelColorTransition(true);
  expect(reduced.transitionProperty).toBeUndefined();
  expect(reduced.transitionDuration).toBe(0);
});

test("SegmentedControl R-5 & C-108: 1-commit static mount, synchronous pill handoff (zero flash), 0 mid-glide commits, 0 width jitter", async () => {
  const app = await open("./slidingTabsFlicker.fixture.tsx", {
    width: 640,
    height: 480,
    platform: "windows",
    reducedMotion: false,
    clock: {},
  });

  // 1) R-5 Static-First mount: 8 SegmentedControls mount in 1 single commit (zero onLayout second commit)
  //    and zero floating glide pills exist at rest.
  const mountWork = app.workCounts();
  expect(mountWork.commits).toBe(1);
  expect(app.layout("id:seg-primary-pill")).toBeNull();

  const activeBg = normHex(app.viewStyle("id:seg-opt-a")?.backgroundColor);
  expect(activeBg).toBe("#3b564d");
  expect(app.viewStyle("id:seg-opt-b")?.backgroundColor).toBeUndefined();

  // Record baseline option geometry & unified font weight before switching.
  const boxABefore = app.layout("id:seg-opt-a")!;
  const boxBBefore = app.layout("id:seg-opt-b")!;
  const boxCBefore = app.layout("id:seg-opt-c")!;
  expect(app.spanStyle("id:seg-opt-a >> text:深色结构").fontWeight).toBe(500);
  expect(app.spanStyle("id:seg-opt-b >> text:浅色跟随").fontWeight).toBe(500);

  // 2) Animated switch A -> B under paused deterministic clock:
  //    - Switch commit synchronously mounts the gliding pill AND clears staticActive on both A and B (zero 1-frame snap-back)
  //    - Mid-glide incurs 0 JS commits, 0 layouts, 0 mountItems
  //    - Settle commit unmounts the pill AND restores staticActive on B in the same frame (strictly 2 commits total)
  const clock = app.clock!;
  clock.pause();
  const beforeSwitch = app.workCounts();
  await app.press("id:seg-opt-b");

  // Frame 0 (right after switch commit): pill is active, neither option holds static backgroundColor.
  expect(app.layout("id:seg-primary-pill")).not.toBeNull();
  expect(app.viewStyle("id:seg-opt-a")?.backgroundColor).toBeUndefined();
  expect(app.viewStyle("id:seg-opt-b")?.backgroundColor).toBeUndefined();

  // Option widths & positions stay pixel-identical during the switch (zero fontWeight horizontal jitter).
  const boxADuring = app.layout("id:seg-opt-a")!;
  const boxBDuring = app.layout("id:seg-opt-b")!;
  const boxCDuring = app.layout("id:seg-opt-c")!;
  expect(boxADuring.width).toBe(boxABefore.width);
  expect(boxBDuring.width).toBe(boxBBefore.width);
  expect(boxCDuring.width).toBe(boxCBefore.width);
  expect(boxBDuring.x).toBe(boxBBefore.x);

  const afterLaunch = app.workCounts();
  expect(afterLaunch.commits - beforeSwitch.commits).toBe(1);

  // Mid-glide window (strictly before 130ms settle): zero JS commits / layouts / mounts.
  await clock.runFor(90);
  const midGlide = app.workCounts();
  expect(midGlide.commits - afterLaunch.commits).toBe(0);
  expect(midGlide.layouts - afterLaunch.layouts).toBe(0);
  expect(midGlide.mountItems - afterLaunch.mountItems).toBe(0);
  expect(app.layout("id:seg-primary-pill")).not.toBeNull();

  // Settle past 130ms: pill unmounts & target option takes staticActive immediately in 1 settle commit.
  await clock.runFor(60);
  const afterSettle = app.workCounts();
  expect(afterSettle.commits - beforeSwitch.commits).toBe(2);
  expect(app.layout("id:seg-primary-pill")).toBeNull();
  expect(normHex(app.viewStyle("id:seg-opt-b")?.backgroundColor)).toBe(activeBg);
  expect(app.viewStyle("id:seg-opt-a")?.backgroundColor).toBeUndefined();

  // 3) Mid-flight interruption (B -> C -> A after 50ms): settles cleanly on A with no stuck pill.
  await app.press("id:seg-opt-c");
  expect(app.layout("id:seg-primary-pill")).not.toBeNull();
  await clock.runFor(50);
  await app.press("id:seg-opt-a");
  expect(app.layout("id:seg-primary-pill")).not.toBeNull();
  await clock.runFor(160);
  expect(app.layout("id:seg-primary-pill")).toBeNull();
  expect(normHex(app.viewStyle("id:seg-opt-a")?.backgroundColor)).toBe(activeBg);
  expect(app.viewStyle("id:seg-opt-c")?.backgroundColor).toBeUndefined();
  clock.resume();
});

test("SegmentedControl reducedMotion: instant 1-commit switch without mounting glide pill", async () => {
  const app = await open("./slidingTabsFlicker.fixture.tsx", {
    width: 640,
    height: 480,
    platform: "windows",
    reducedMotion: true,
    clock: {},
  });

  const before = app.workCounts();
  await app.press("id:seg-opt-b");
  const after = app.workCounts();

  expect(after.commits - before.commits).toBe(1);
  expect(app.layout("id:seg-primary-pill")).toBeNull();
  expect(normHex(app.viewStyle("id:seg-opt-b")?.backgroundColor)).toBe("#3b564d");
  expect(app.viewStyle("id:seg-opt-a")?.backgroundColor).toBeUndefined();
});
