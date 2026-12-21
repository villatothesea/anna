import {
  cleanup,
  createMotion,
  Easing,
  effect,
  Image,
  platform,
  signal,
  Text,
  untracked,
  View,
} from "nsh";
import type { ImageAsset, MotionSpec } from "nsh";
import { currentWindow, isAvailable as isDesktopAvailable } from "nsh/desktop";
import annaASpinnerSvg from "../assets/icons/anna-a-spinner.svg";
import annaNSpinnerSvg from "../assets/icons/anna-n-spinner.svg";
import annaRnSpinnerSvg from "../assets/icons/anna-rn-spinner.svg";
import { BOOT_OFFLINE_THRESHOLD_MS } from "../client/annaClient";
import type { BootProgress } from "../client/types";
import { t, type Locale } from "../i18n";
import { HOVER_TRANSITION, isAppMotionReduced } from "../theme/motion";
import { FONT_MONO, FONT_SANS, TYPE_SCALE, type NordPalette, fs, lh } from "../theme/nord";
import { DEV_BADGE_BG, DEV_BADGE_BORDER, DEV_BADGE_FG } from "./DevModeBadge";
import { SolarIcon } from "./Icons";

/** Exact 4-glyph ANNA M1 Bilateral Mirror Wordmark sequence rendered at full vector scale. */
export const BOOT_LOGO_GLYPHS: readonly {
  id: string;
  glyph: "Λ" | "N" | "И";
  src: ImageAsset;
}[] = [
  { id: "boot-logo-glyph-0", glyph: "Λ", src: annaASpinnerSvg },
  { id: "boot-logo-glyph-1", glyph: "N", src: annaNSpinnerSvg },
  { id: "boot-logo-glyph-2", glyph: "И", src: annaRnSpinnerSvg },
  { id: "boot-logo-glyph-3", glyph: "Λ", src: annaASpinnerSvg },
];

/** Vector glyph square size (px) — 4×64px + 3×4px gap = 268×64px geometric Λ N И Λ centerpiece. */
export const BOOT_GLYPH_SIZE = 64;
/** Stagger between consecutive letters spinning in a wave (ms). */
export const BOOT_GLYPH_STAGGER_MS = 115;
/** Whip-spin duration per letter before locking cleanly at 0deg/360deg (ms). */
export const BOOT_GLYPH_SPIN_MS = 640;
/** Total active wave duration for all 4 letters to complete one staggered round (ms). */
export const BOOT_WAVE_DURATION_MS =
  (BOOT_LOGO_GLYPHS.length - 1) * BOOT_GLYPH_STAGGER_MS + BOOT_GLYPH_SPIN_MS;
/** Resting pause after all 4 letters complete a round before the next round starts (ms). */
export const BOOT_LOOP_PAUSE_MS = 1000;
/** Full synchronized loop cycle duration: 4-letter staggered wave + 1s resting pause (ms). */
export const BOOT_LOOP_CYCLE_MS = BOOT_WAVE_DURATION_MS + BOOT_LOOP_PAUSE_MS;
/** Cross-fade duration (ms) when BootSplash hands off to the hydrated workspace (260–320ms target). */
export const BOOT_FADE_DURATION_MS = 280;
/** Fixed track width (px) for the real-progress bar beneath the logo. */
export const BOOT_PROGRESS_TRACK_WIDTH = 320;

export interface BootLogoGlyphSpec {
  id: string;
  glyph: "Λ" | "N" | "И";
  delayMs: number;
  durationMs: number;
  cycleDurationMs: number;
  pauseMs: number;
  initial: { opacity: number; scale: number; translateY: number };
  enter: MotionSpec;
  loop: MotionSpec;
}

/**
 * Builds the 4 native GPUI-thread staggered clockwise whip-spin MotionSpecs for `Λ N И Λ`.
 * - `enter` fades and settles each letter once on mount (`opacity 0->1, scale 0.66->1, translateY 6->0`).
 * - `loop` runs an infinite synchronized cycle (`BOOT_LOOP_CYCLE_MS = wave + 1000ms pause`) where all
 *   4 letters spin `0deg -> 360deg` sequentially, rest upright for exactly 1s, and wrap seamlessly
 *   from `360deg` back to `0deg` with zero jump or JS timer drift.
 */
export function buildBootLogoGlyphSpecs(): BootLogoGlyphSpec[] {
  const whip = Easing.bezier(0.22, 0.95, 0.28, 1);
  const fadeEase = Easing.out(Easing.cubic);
  const cycleDurationMs = BOOT_LOOP_CYCLE_MS;

  return BOOT_LOGO_GLYPHS.map((entry, idx) => {
    const delayMs = idx * BOOT_GLYPH_STAGGER_MS;
    const durationMs = BOOT_GLYPH_SPIN_MS;
    const startOffset = delayMs / cycleDurationMs;
    const endOffset = (delayMs + durationMs) / cycleDurationMs;

    const rotateKeyframes =
      startOffset > 0
        ? [
            { offset: 0, value: "0deg", easing: Easing.linear },
            { offset: startOffset, value: "0deg", easing: whip },
            { offset: endOffset, value: "360deg", easing: Easing.linear },
            { offset: 1, value: "360deg" },
          ]
        : [
            { offset: 0, value: "0deg", easing: whip },
            { offset: endOffset, value: "360deg", easing: Easing.linear },
            { offset: 1, value: "360deg" },
          ];

    return {
      id: entry.id,
      glyph: entry.glyph,
      delayMs,
      durationMs,
      cycleDurationMs,
      pauseMs: BOOT_LOOP_PAUSE_MS,
      initial: { opacity: 0, scale: 0.66, translateY: 6 },
      enter: {
        keyframes: {
          opacity: [
            { offset: 0, value: 0, easing: fadeEase },
            { offset: 0.34, value: 1, easing: Easing.linear },
            { offset: 1, value: 1 },
          ],
          scale: [
            { offset: 0, value: 0.66, easing: whip },
            { offset: 1, value: 1 },
          ],
          translateY: [
            { offset: 0, value: 6, easing: whip },
            { offset: 1, value: 0 },
          ],
        },
        duration: durationMs,
        ...(delayMs > 0 ? { delay: delayMs } : {}),
      },
      loop: {
        keyframes: {
          rotate: rotateKeyframes,
        },
        duration: cycleDurationMs,
        iterations: "infinite",
      },
    };
  });
}

/** Returns true only while boot is still trying to reach annad (connecting/offline), never during post-connect sync. */
export function isBootOfflineEligible(progress: Pick<BootProgress, "ready" | "stageKey">): boolean {
  return (
    !progress.ready &&
    (progress.stageKey === "boot.stage.connecting" || progress.stageKey === "boot.stage.offline")
  );
}

/** Formats optional structured stage detail into localized subtitle copy. */
export function formatBootDetail(progress: BootProgress, locale: Locale): string | null {
  const raw = progress.detail?.trim();
  if (!raw) return null;

  if (progress.stageKey === "boot.stage.history" && /^\d+:\d+$/.test(raw)) {
    const [projectsStr, agentsStr] = raw.split(":");
    return t(locale, "boot.detail.snapshotCounts", {
      projects: Number(projectsStr),
      agents: Number(agentsStr),
    });
  }

  if (progress.stageKey === "boot.stage.providers" && /^\d+$/.test(raw)) {
    return t(locale, "boot.detail.providersReady", {
      count: Number(raw),
    });
  }

  return raw;
}

function isMotionReduced(): boolean {
  return isAppMotionReduced();
}

export interface BootSplashThemeColors {
  backdropBg: string;
  logoInk: string;
  closeIconColor: string;
  trackBg: string;
  trackBorder: string;
  progressFill: string;
  progressWarnFill: string;
  stageTextColor: string;
  percentTextColor: string;
  detailTextColor: string;
  offlineCardBg: string;
  offlineCardBorder: string;
  offlineTitleColor: string;
  offlineHintColor: string;
  offlineErrorColor: string;
  retryBtnBg: string;
  retryBtnFg: string;
  enterBtnBg: string;
  enterBtnHoverBg: string;
  enterBtnBorder: string;
  enterBtnFg: string;
}

/**
 * Resolves all BootSplash surface, logo, progress, and offline-card colors strictly from the
 * active theme `NordPalette` (zero hardcoded neutral gray/black/white fallbacks):
 * - When the active theme uses a dark structural rail (e.g. Forest/Ocean/Canyon/Stone/Glacier/Autumn/Twilight/Dune
 *   or any theme with dark rail enabled), uses the theme's signature structural backdrop
 *   (`sidebarBg`) + luminous foreground (`sidebarTextPrimary`) + theme `accentBar` progress fill.
 * - Otherwise uses the theme's canvas (`bgBase`) + primary ink (`textPrimary`) + `accentBar`.
 */
export function resolveBootSplashThemeColors(p: NordPalette): BootSplashThemeColors {
  const useStructuralDark = p.sidebarIsDark && (p.triRolePresetId !== null || p.mode === "light");
  if (useStructuralDark) {
    return {
      backdropBg: p.sidebarBg,
      logoInk: p.sidebarTextPrimary,
      closeIconColor: p.sidebarTextSecondary,
      trackBg: "rgba(255, 255, 255, 0.14)",
      trackBorder: p.sidebarLine,
      progressFill: p.accentBar,
      progressWarnFill: p.mode === "light" ? "#FBBF24" : p.amber,
      stageTextColor: p.sidebarTextSecondary,
      percentTextColor: p.sidebarTextMuted,
      detailTextColor: p.sidebarTextMuted,
      offlineCardBg: p.sidebarSurface,
      offlineCardBorder: p.sidebarLine,
      offlineTitleColor: p.sidebarTextPrimary,
      offlineHintColor: p.sidebarTextSecondary,
      offlineErrorColor: p.sidebarTextMuted,
      retryBtnBg: p.accent,
      retryBtnFg: p.accentFg,
      enterBtnBg: p.sidebarSurface,
      enterBtnHoverBg: p.sidebarHover,
      enterBtnBorder: p.sidebarLine,
      enterBtnFg: p.sidebarTextPrimary,
    };
  }
  return {
    backdropBg: p.bgBase,
    logoInk: p.textPrimary,
    closeIconColor: p.textSecondary,
    trackBg: p.bgSurface,
    trackBorder: p.lineSubtle,
    progressFill: p.accentBar,
    progressWarnFill: p.amber,
    stageTextColor: p.textSecondary,
    percentTextColor: p.textMuted,
    detailTextColor: p.textFaint,
    offlineCardBg: p.bgSurface,
    offlineCardBorder: p.lineDefault,
    offlineTitleColor: p.textPrimary,
    offlineHintColor: p.textMuted,
    offlineErrorColor: p.textFaint,
    retryBtnBg: p.structuralActionBg,
    retryBtnFg: p.structuralActionFg,
    enterBtnBg: p.bgElevated,
    enterBtnHoverBg: p.bgHover,
    enterBtnBorder: p.lineStrong,
    enterBtnFg: p.textPrimary,
  };
}

export interface BootSplashProps {
  progress: () => BootProgress;
  palette: () => NordPalette;
  locale: () => Locale;
  /** Optional DEV sandbox indicator; renders high-contrast yellow/black `DEV` pill beneath the logo. */
  devMode?: () => boolean;
  onRetry: () => void;
  onEnterNow: () => void;
  /** Called after the smooth fade-out finishes so the parent can unmount the splash cleanly. */
  onExited?: () => void;
  /** Intercepts the splash close button so cold-start close follows the persisted window close policy. */
  onRequestClose?: (reason: "closeButton") => void;
  /** Override offline wait threshold (ms) for deterministic testing; defaults to BOOT_OFFLINE_THRESHOLD_MS (9000ms). */
  offlineThresholdMs?: number;
  /** Override fade-out duration (ms) for testing; defaults to BOOT_FADE_DURATION_MS (280ms). */
  fadeDurationMs?: number;
}

/**
 * Full-screen Boot Transition Splash:
 * - Theme-matched backdrop (`palette().bgBase`) with zero white/black flash across all 6 themes.
 * - Centerpiece large vector `Λ N И Λ` wordmark whose 4 geometric letters whip-spin in sequentially
 *   and lock crisply into the complete logo.
 * - Real progress bar + live stage label bound directly to `store.bootProgress` (zero fake progress).
 * - Gentle offline fallback after 8–10s with 「Retry Connection」 & 「Enter Workspace」 actions so
 *   the app is never permanently locked when `annad` is down.
 */
export function BootSplash(props: BootSplashProps) {
  const win = isDesktopAvailable ? currentWindow() : null;
  const titleBarHeight = () => win?.titleBar().height || 44;
  const titleBarRightInset = () => win?.titleBar().right ?? 0;
  const showCustomClose = () =>
    Boolean(win && platform.os === "windows" && titleBarRightInset() === 0);

  const reduced = isMotionReduced();
  const glyphSpecs = buildBootLogoGlyphSpecs();
  const glyphMotions = glyphSpecs.map((spec) =>
    createMotion(
      reduced
        ? undefined
        : {
            initial: spec.initial,
            enter: spec.enter,
          },
    ),
  );
  const glyphSpinMotions = glyphSpecs.map(() =>
    createMotion(reduced ? undefined : { initial: { rotate: 0 } }),
  );
  if (!reduced) {
    for (let i = 0; i < glyphSpecs.length; i += 1) {
      void glyphSpinMotions[i]!.play(glyphSpecs[i]!.loop);
    }
  }

  const exitMotion = createMotion({ initial: { opacity: 1 } });
  const exiting = signal(false);
  const offlineNoticeVisible = signal(false);

  let disposed = false;
  let exitStarted = false;
  let exitFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let offlineTimer: ReturnType<typeof setTimeout> | null = null;

  const clearOfflineTimer = () => {
    if (offlineTimer !== null) {
      clearTimeout(offlineTimer);
      offlineTimer = null;
    }
  };

  const armOfflineTimer = () => {
    clearOfflineTimer();
    const threshold = Math.max(50, props.offlineThresholdMs ?? BOOT_OFFLINE_THRESHOLD_MS);
    offlineTimer = setTimeout(() => {
      offlineTimer = null;
      if (disposed || !isBootOfflineEligible(untracked(props.progress))) return;
      offlineNoticeVisible.set(true);
    }, threshold);
  };

  // Arm the offline fallback countdown strictly during connecting/offline; clear it immediately once connected and syncing.
  effect(() => {
    const eligible = isBootOfflineEligible(props.progress());
    untracked(() => {
      if (eligible) {
        if (!offlineNoticeVisible() && offlineTimer === null) {
          armOfflineTimer();
        }
      } else {
        clearOfflineTimer();
        if (offlineNoticeVisible()) {
          offlineNoticeVisible.set(false);
        }
      }
    });
  });

  const finishExit = () => {
    if (disposed) return;
    if (exitFallbackTimer !== null) {
      clearTimeout(exitFallbackTimer);
      exitFallbackTimer = null;
    }
    props.onExited?.();
  };

  // Watch real boot readiness: smoothly fade out BootSplash (280ms) and release pointer events immediately.
  effect(() => {
    const ready = props.progress().ready;
    if (!ready || exitStarted) return;
    exitStarted = true;
    clearOfflineTimer();
    offlineNoticeVisible.set(false);
    exiting.set(true);

    const fadeDur = props.fadeDurationMs ?? BOOT_FADE_DURATION_MS;
    if (isMotionReduced() || fadeDur <= 0) {
      finishExit();
      return;
    }

    exitFallbackTimer = setTimeout(finishExit, fadeDur + 80);
    void exitMotion
      .play({
        keyframes: { opacity: [1, 0] },
        duration: fadeDur,
        easing: Easing.out(Easing.cubic),
      })
      .then(() => finishExit())
      .catch(() => finishExit());
  });

  cleanup(() => {
    disposed = true;
    clearOfflineTimer();
    if (exitFallbackTimer !== null) {
      clearTimeout(exitFallbackTimer);
      exitFallbackTimer = null;
    }
    exitMotion.stop();
    for (const m of glyphMotions) {
      m.stop();
    }
    for (const m of glyphSpinMotions) {
      m.stop();
    }
  });

  const clampedPercent = () => {
    const raw = props.progress().percent;
    if (!Number.isFinite(raw)) return 0;
    return Math.max(0, Math.min(100, Math.round(raw)));
  };

  const fillWidthPx = () => {
    const innerTrack = BOOT_PROGRESS_TRACK_WIDTH - 2; // 1px border on each side
    return Math.max(0, Math.min(innerTrack, Math.round((clampedPercent() / 100) * innerTrack)));
  };

  const stageLabel = () => t(props.locale(), props.progress().stageKey);
  const stageDetail = () => formatBootDetail(props.progress(), props.locale());
  const splashColors = () => resolveBootSplashThemeColors(props.palette());
  const showOfflineNotice = () => offlineNoticeVisible() && isBootOfflineEligible(props.progress());

  const handleRetryPress = () => {
    offlineNoticeVisible.set(false);
    armOfflineTimer();
    props.onRetry();
  };

  return (
    <View
      testID="boot-splash-root"
      accessibilityLabel={t(props.locale(), "boot.splashA11y")}
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: splashColors().backdropBg,
        flexDirection: "column",
        pointerEvents: exiting() || props.progress().ready ? "none" : "auto",
        ...exitMotion.style,
      }}
    >
      {/* Top window drag strip so the frameless window remains draggable/closable during startup */}
      <View
        desktop={{ windowDrag: true }}
        style={{
          height: titleBarHeight(),
          minHeight: 44,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "flex-end",
          flexShrink: 0,
        }}
      >
        <If when={showCustomClose()}>
          <View
            role="button"
            testID="boot-splash-close-btn"
            accessibilityLabel={t(props.locale(), "topbar.winClose")}
            desktop={{ windowControl: "close", windowDrag: false }}
            onPress={() => {
              if (props.onRequestClose) {
                props.onRequestClose("closeButton");
              } else {
                win?.close();
              }
            }}
            hoverStyle={{ backgroundColor: props.palette().red }}
            style={{
              width: 46,
              height: "100%",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
          >
            <SolarIcon name="close" size={14} color={splashColors().closeIconColor} />
          </View>
        </If>
      </View>

      {/* Centerpiece: Large Vector Λ N И Λ Logo + Real Progress Bar + Optional Offline Fallback */}
      <View
        style={{
          flex: 1,
          alignItems: "center",
          justifyContent: "center",
          paddingHorizontal: 32,
          paddingBottom: 44,
        }}
      >
        {/* 4 Geometric Vector Letters spinning in sequentially and locking into Λ N И Λ */}
        <View
          testID="boot-logo-row"
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 4,
          }}
        >
          {BOOT_LOGO_GLYPHS.map((entry, idx) => (
            <View
              testID={entry.id}
              accessibilityLabel={`ANNA ${entry.glyph}`}
              style={{
                width: BOOT_GLYPH_SIZE,
                height: BOOT_GLYPH_SIZE,
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
                ...glyphMotions[idx]!.style,
              }}
            >
              <View
                style={{
                  width: BOOT_GLYPH_SIZE,
                  height: BOOT_GLYPH_SIZE,
                  alignItems: "center",
                  justifyContent: "center",
                  ...glyphSpinMotions[idx]!.style,
                }}
              >
                <Image
                  src={entry.src}
                  style={{
                    width: BOOT_GLYPH_SIZE,
                    height: BOOT_GLYPH_SIZE,
                    objectFit: "contain",
                    tintColor: splashColors().logoInk,
                  }}
                />
              </View>
            </View>
          ))}
        </View>

        {/* High-contrast DEV Sandbox Pill when running in isolated ANNA DEV mode */}
        <If when={Boolean(props.devMode?.())}>
          <View
            testID="boot-splash-dev-badge"
            style={{
              marginTop: 14,
              paddingHorizontal: 8,
              paddingVertical: 2,
              backgroundColor: DEV_BADGE_BG,
              borderWidth: 1,
              borderColor: DEV_BADGE_BORDER,
              borderRadius: props.palette().radius.sm,
            }}
          >
            <Text
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(11),
                fontWeight: "700",
                letterSpacing: 0.8,
                color: DEV_BADGE_FG,
              }}
            >
              DEV
            </Text>
          </View>
        </If>

        {/* Real Progress Track + Live Stage Label */}
        <View
          testID="boot-progress-section"
          style={{
            width: BOOT_PROGRESS_TRACK_WIDTH,
            marginTop: 32,
            gap: 8,
            alignItems: "stretch",
          }}
        >
          <View
            testID="boot-progress-track"
            accessibilityLabel={t(props.locale(), "boot.progressA11y", {
              percent: clampedPercent(),
            })}
            accessibilityValue={{ text: `${clampedPercent()}%` }}
            style={{
              width: BOOT_PROGRESS_TRACK_WIDTH,
              height: 5,
              backgroundColor: splashColors().trackBg,
              borderWidth: 1,
              borderColor: splashColors().trackBorder,
              borderRadius: props.palette().radius.pill,
              overflow: "hidden",
              flexDirection: "row",
              alignItems: "stretch",
            }}
          >
            <View
              testID="boot-progress-fill"
              style={{
                width: fillWidthPx(),
                height: "100%",
                backgroundColor:
                  showOfflineNotice()
                    ? splashColors().progressWarnFill
                    : splashColors().progressFill,
                borderRadius: props.palette().radius.pill,
              }}
            />
          </View>

          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
            }}
          >
            <Text
              testID="boot-stage-text"
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(TYPE_SCALE.label),
                lineHeight: lh(17),
                color: splashColors().stageTextColor,
                flexShrink: 1,
                numberOfLines: 1,
              }}
            >
              {stageLabel()}
            </Text>
            <Text
              testID="boot-stage-percent"
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(TYPE_SCALE.meta),
                lineHeight: lh(16),
                color: splashColors().percentTextColor,
                flexShrink: 0,
              }}
            >
              {`${clampedPercent()}%`}
            </Text>
          </View>

          <If when={Boolean(stageDetail())}>
            <Text
              testID="boot-stage-detail"
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(TYPE_SCALE.meta),
                lineHeight: lh(15),
                color: splashColors().detailTextColor,
                numberOfLines: 1,
              }}
            >
              {stageDetail() ?? ""}
            </Text>
          </If>
        </View>

        {/* Gentle Offline Fallback Card (shown only if annad stays unreachable beyond threshold) */}
        <If when={showOfflineNotice()}>
          <View
            testID="boot-offline-panel"
            style={{
              width: 360,
              marginTop: 24,
              paddingHorizontal: 16,
              paddingVertical: 14,
              backgroundColor: splashColors().offlineCardBg,
              borderWidth: 1,
              borderColor: splashColors().offlineCardBorder,
              borderRadius: props.palette().radius.md,
              gap: 8,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <View
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: props.palette().radius.pill,
                  backgroundColor: splashColors().progressWarnFill,
                  flexShrink: 0,
                }}
              />
              <Text
                testID="boot-offline-title"
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(TYPE_SCALE.label),
                  lineHeight: lh(17),
                  fontWeight: "600",
                  color: splashColors().offlineTitleColor,
                }}
              >
                {t(props.locale(), "boot.offlineTitle")}
              </Text>
            </View>

            <Text
              testID="boot-offline-hint"
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(TYPE_SCALE.meta),
                lineHeight: lh(16),
                color: splashColors().offlineHintColor,
              }}
            >
              {t(props.locale(), "boot.offlineHint")}
            </Text>

            <If when={Boolean(props.progress().error)}>
              <Text
                testID="boot-offline-error"
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(TYPE_SCALE.meta),
                  lineHeight: lh(15),
                  color: splashColors().offlineErrorColor,
                  numberOfLines: 1,
                }}
              >
                {props.progress().error ?? ""}
              </Text>
            </If>

            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "flex-end",
                gap: 8,
                marginTop: 4,
              }}
            >
              <View
                role="button"
                testID="boot-retry-btn"
                onPress={handleRetryPress}
                hoverStyle={{ opacity: 0.9 }}
                style={{
                  ...HOVER_TRANSITION,
                  paddingHorizontal: 12,
                  height: 28,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: splashColors().retryBtnBg,
                  borderRadius: props.palette().radius.sm,
                  cursor: "pointer",
                }}
              >
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(TYPE_SCALE.label),
                    fontWeight: "600",
                    color: splashColors().retryBtnFg,
                  }}
                >
                  {t(props.locale(), "boot.retryBtn")}
                </Text>
              </View>

              <View
                role="button"
                testID="boot-enter-now-btn"
                onPress={props.onEnterNow}
                hoverStyle={{ backgroundColor: splashColors().enterBtnHoverBg }}
                style={{
                  ...HOVER_TRANSITION,
                  paddingHorizontal: 12,
                  height: 28,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: splashColors().enterBtnBg,
                  borderWidth: 1,
                  borderColor: splashColors().enterBtnBorder,
                  borderRadius: props.palette().radius.sm,
                  cursor: "pointer",
                }}
              >
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(TYPE_SCALE.label),
                    fontWeight: "600",
                    color: splashColors().enterBtnFg,
                  }}
                >
                  {t(props.locale(), "boot.enterNowBtn")}
                </Text>
              </View>
            </View>
          </View>
        </If>
      </View>
    </View>
  );
}
