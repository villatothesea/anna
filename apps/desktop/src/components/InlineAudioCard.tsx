import { AudioPlayer, cleanup, Clipboard, signal, Text, View } from "nsh";
import type { AudioPlayerState, Bounds, ContextMenuEvent, PressEvent } from "nsh";
import { Tooltip } from "nsh/base";
import type { AnnaStore } from "../client/annaClient";
import type { ChatAttachment } from "../client/types";
import { t, type Locale } from "../i18n";
import { HOVER_TRANSITION } from "../theme/motion";
import { FONT_MONO, FONT_SANS, fs, type NordPalette } from "../theme/nord";
import { openContextMenu } from "./ContextMenu";
import { FileTypeIcon } from "./FileTypeIcon";
import { SolarIcon } from "./Icons";

export const INLINE_AUDIO_EXT_RE = /\.(mp3|wav|m4a|ogg|flac|aac|opus|wma|aiff?)$/i;

/** Returns true when a local path, URL, or filename points to a supported audio format. */
export function isAudioFilePath(raw: string): boolean {
  const clean = raw.trim().split(/[?#]/)[0] ?? "";
  if (!clean) return false;
  return INLINE_AUDIO_EXT_RE.test(clean);
}

/** Returns true when a `ChatAttachment` is an audio clip (by kind, `audio/*` MIME, or file extension). */
export function isAudioAttachment(
  att: Pick<ChatAttachment, "kind" | "mimeType" | "name" | "path">,
): boolean {
  if (att.kind === "audio") return true;
  const mime = (att.mimeType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (mime.startsWith("audio/")) return true;
  return isAudioFilePath(att.path ?? "") || isAudioFilePath(att.name ?? "");
}

/** Formats audio playback time in seconds (`0:00`, `1:23`, `1:05:12`, or `--:--` when unknown). */
export function formatAudioDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "--:--";
  const whole = Math.floor(seconds);
  const hrs = Math.floor(whole / 3600);
  const mins = Math.floor((whole % 3600) / 60);
  const secs = whole % 60;
  const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`);
  if (hrs > 0) return `${hrs}:${pad(mins)}:${pad(secs)}`;
  return `${mins}:${pad(secs)}`;
}

/** Uppercase format badge derived from filename/path extension or `audio/*` MIME subtype. */
export function getAudioFormatBadge(pathOrName: string, mimeType?: string): string {
  const clean = pathOrName.trim().split(/[?#]/)[0] ?? "";
  const dot = clean.lastIndexOf(".");
  if (dot >= 0 && dot < clean.length - 1) {
    const ext = clean.slice(dot + 1).toUpperCase();
    if (/^[A-Z0-9]{2,5}$/.test(ext)) return ext;
  }
  const mime = (mimeType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (mime.startsWith("audio/")) {
    const sub = mime.slice(6).replace(/^x-/, "");
    if (sub === "mpeg") return "MP3";
    if (sub === "mp4") return "M4A";
    if (sub) return sub.toUpperCase().slice(0, 5);
  }
  return "AUDIO";
}

function encodeLocalPathToFileUri(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return "";
  if (/^file:\/\//i.test(trimmed)) return trimmed;
  const normalized = trimmed.replace(/\\/g, "/");
  const prefixed = normalized.startsWith("/") ? normalized : `/${normalized}`;
  const encoded = prefixed
    .split("/")
    .map((seg, idx) => (idx === 1 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg)))
    .join("/");
  return `file://${encoded}`;
}

/** Resolves a playable `AudioPlayer` source URI (`file:///` or `http(s)://`) from path/previewUrl. */
export function resolveAudioPlaybackSrc(input: {
  path?: string;
  previewUrl?: string;
}): string | null {
  const rawPath = input.path?.trim();
  if (rawPath) {
    if (/^https?:\/\//i.test(rawPath) || /^file:\/\//i.test(rawPath)) return rawPath;
    return encodeLocalPathToFileUri(rawPath);
  }
  const rawPreview = input.previewUrl?.trim();
  if (rawPreview && (/^https?:\/\//i.test(rawPreview) || /^file:\/\//i.test(rawPreview))) {
    return rawPreview;
  }
  return null;
}

function baseNameOf(pathOrName: string): string {
  const clean = pathOrName.trim().split(/[?#]/)[0] ?? pathOrName.trim();
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? clean;
}

function formatByteSize(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Single-active-player coordinator: starting playback on one card pauses any previously playing card.
let activePauseHandler: (() => void) | null = null;

function claimActiveAudio(pauseSelf: () => void): void {
  if (activePauseHandler && activePauseHandler !== pauseSelf) {
    try {
      activePauseHandler();
    } catch {
      // ignore stale handler errors
    }
  }
  activePauseHandler = pauseSelf;
}

function releaseActiveAudio(pauseSelf: () => void): void {
  if (activePauseHandler === pauseSelf) {
    activePauseHandler = null;
  }
}

export interface InlineAudioCardProps {
  /** Local file path or URL (used for playback and external open). */
  path?: string;
  /** Optional alternate playback URL (e.g., `http(s)://` previewUrl on attachment). */
  previewUrl?: string;
  /** Display filename / label. */
  label?: string;
  /** Optional MIME type for format badge fallback. */
  mimeType?: string;
  /** Optional file size in bytes. */
  sizeBytes?: number;
  /** Optional stable suffix for testIDs (defaults to sanitized basename). */
  idKey?: string;
  store?: AnnaStore;
  palette: () => NordPalette;
  locale: () => Locale;
}

/**
 * Compact, zero-WebView native audio preview card powered by `nsh` `AudioPlayer`.
 * - Lazily instantiates `AudioPlayer` only when the user clicks Play (0 hardware overhead while idle).
 * - Fixed compact geometry prevents chat scroll jitter across Play / Pause / Progress ticks.
 * - Strictly avoids `borderRadius` + `overflow: "hidden"` on the same style object (0 D2D PushLayer).
 */
export function InlineAudioCard(props: InlineAudioCardProps) {
  const state = signal<AudioPlayerState>("idle");
  const currentTime = signal(0);
  const duration = signal(Number.NaN);
  const errorMsg = signal<string | null>(null);
  let trackWidth = 0;
  let player: AudioPlayer | null = null;
  let unsubs: Array<() => void> = [];

  const fileName = () => props.label?.trim() || baseNameOf(props.path ?? props.previewUrl ?? "audio");
  const formatTag = () => getAudioFormatBadge(props.path ?? props.label ?? "", props.mimeType);
  const sizeText = () => formatByteSize(props.sizeBytes);
  const safeId = () =>
    (props.idKey ?? baseNameOf(props.path ?? props.label ?? "audio"))
      .replace(/[^A-Za-z0-9._-]+/g, "_")
      .slice(0, 48);
  const playbackSrc = () =>
    resolveAudioPlaybackSrc({ path: props.path, previewUrl: props.previewUrl });
  const isPlaying = () => state() === "playing";
  const hasDuration = () => Number.isFinite(duration()) && duration() > 0;
  const progressRatio = () => {
    const dur = duration();
    if (!Number.isFinite(dur) || dur <= 0) return 0;
    return Math.max(0, Math.min(1, currentTime() / dur));
  };

  const pauseSelf = () => {
    if (player && state() === "playing") {
      try {
        player.pause();
      } catch {
        // ignore disposed player
      }
      state.set("paused");
    }
    releaseActiveAudio(pauseSelf);
  };

  const disposePlayer = () => {
    releaseActiveAudio(pauseSelf);
    for (const off of unsubs) {
      try {
        off();
      } catch {
        // ignore listener cleanup errors
      }
    }
    unsubs = [];
    if (player) {
      try {
        player.dispose();
      } catch {
        // ignore double dispose
      }
      player = null;
    }
  };

  cleanup(() => {
    disposePlayer();
  });

  const ensurePlayer = (): AudioPlayer | null => {
    if (player) return player;
    const src = playbackSrc();
    if (!src) {
      errorMsg.set(t(props.locale(), "md.audioNoSource"));
      return null;
    }
    try {
      const next = new AudioPlayer(src);
      unsubs = [
        next.on("load", (ev) => {
          if (Number.isFinite(ev.duration) && ev.duration > 0) {
            duration.set(ev.duration);
          }
        }),
        next.on("progress", (ev) => {
          if (Number.isFinite(ev.currentTime) && ev.currentTime >= 0) {
            currentTime.set(ev.currentTime);
          }
          if (Number.isFinite(ev.duration) && ev.duration > 0) {
            duration.set(ev.duration);
          }
        }),
        next.on("end", () => {
          state.set("ended");
          if (Number.isFinite(duration()) && duration() > 0) {
            currentTime.set(duration());
          }
          releaseActiveAudio(pauseSelf);
        }),
        next.on("error", (err) => {
          state.set("idle");
          releaseActiveAudio(pauseSelf);
          errorMsg.set(err?.message?.trim() || t(props.locale(), "md.audioPlaybackError"));
        }),
      ];
      player = next;
      return next;
    } catch (err) {
      errorMsg.set(err instanceof Error ? err.message : t(props.locale(), "md.audioPlaybackError"));
      return null;
    }
  };

  const handleTogglePlay = async () => {
    if (state() === "playing") {
      pauseSelf();
      return;
    }
    errorMsg.set(null);
    const p = ensurePlayer();
    if (!p) return;
    if (state() === "ended") {
      try {
        p.seek(0);
        currentTime.set(0);
      } catch {
        // ignore seek before load
      }
    }
    claimActiveAudio(pauseSelf);
    state.set("playing");
    try {
      await p.play();
      if (Number.isFinite(p.duration) && p.duration > 0) {
        duration.set(p.duration);
      }
    } catch (err) {
      state.set("idle");
      releaseActiveAudio(pauseSelf);
      errorMsg.set(err instanceof Error ? err.message : t(props.locale(), "md.audioPlaybackError"));
    }
  };

  const handleSeek = (e: PressEvent) => {
    if (!player || !hasDuration() || trackWidth <= 0) return;
    const x = e?.position?.x;
    if (typeof x !== "number" || !Number.isFinite(x)) return;
    const ratio = Math.max(0, Math.min(1, x / trackWidth));
    const target = ratio * duration();
    try {
      player.seek(target);
      currentTime.set(target);
    } catch {
      // ignore out-of-range seek
    }
  };

  const handleTrackLayout = (e: { bounds: Bounds }) => {
    const w = e?.bounds?.size?.width;
    if (typeof w === "number" && w > 0) trackWidth = w;
  };

  const handleOpenExternal = () => {
    const target = props.path?.trim();
    if (target && props.store) {
      void props.store.openLocalFilePath(target, "open");
    }
  };

  const handleContextMenu = (e: ContextMenuEvent) => {
    const target = props.path?.trim();
    if (!target || !props.store) return;
    const loc = props.locale();
    openContextMenu(
      [
        {
          testID: "ctx-audio-play",
          label: t(loc, "md.ctxPlayAudio"),
          icon: "play",
          onSelect: handleOpenExternal,
        },
        {
          testID: "ctx-audio-reveal",
          label: t(loc, "md.ctxRevealInFolder"),
          icon: "folder",
          onSelect: () => void props.store!.openLocalFilePath(target, "reveal"),
        },
        { type: "separator", id: "sep-audio-copy" },
        {
          testID: "ctx-audio-copy-path",
          label: t(loc, "md.ctxCopyPath"),
          icon: "file-text",
          onSelect: () => void Clipboard.writeText(target),
        },
      ],
      { x: e.pagePosition.x, y: e.pagePosition.y },
    );
  };

  const timeLabel = () => {
    const cur = formatAudioDuration(currentTime());
    const dur = hasDuration() ? formatAudioDuration(duration()) : "--:--";
    return `${cur} / ${dur}`;
  };

  return (
    <View
      testID={`md-inline-audio-${safeId()}`}
      onContextMenu={handleContextMenu}
      style={{
        width: 348,
        maxWidth: "100%",
        backgroundColor: props.palette().bgSurface,
        borderWidth: 1,
        borderColor: isPlaying() ? props.palette().accent : props.palette().lineDefault,
        borderRadius: props.palette().radius.md,
        paddingHorizontal: 10,
        paddingVertical: 8,
        gap: 6,
        marginVertical: 2,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 9 }}>
        {/* Play / Pause circular action button */}
        <View
          role="button"
          testID={`md-inline-audio-play-${safeId()}`}
          accessibilityLabel={
            isPlaying() ? t(props.locale(), "md.audioPause") : t(props.locale(), "md.audioPlay")
          }
          accessibilityState={{ selected: isPlaying() }}
          onPress={() => void handleTogglePlay()}
          hoverStyle={{
            backgroundColor: isPlaying() ? props.palette().accent : props.palette().bgHover,
          }}
          style={{
            ...HOVER_TRANSITION,
            width: 30,
            height: 30,
            borderRadius: props.palette().radius.pill,
            backgroundColor: isPlaying() ? props.palette().accent : props.palette().accentTint,
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
            cursor: "pointer",
          }}
        >
          <If
            when={isPlaying()}
            else={<SolarIcon name="play" size={13} color={props.palette().accentText} />}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 2.5 }}>
              <View
                style={{
                  width: 2.5,
                  height: 10,
                  borderRadius: 1,
                  backgroundColor: props.palette().accentFg,
                }}
              />
              <View
                style={{
                  width: 2.5,
                  height: 10,
                  borderRadius: 1,
                  backgroundColor: props.palette().accentFg,
                }}
              />
            </View>
          </If>
        </View>

        {/* Filename + format badge + progress bar + time readout */}
        <View style={{ flex: 1, minWidth: 0, gap: 5 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5, minWidth: 0 }}>
            <FileTypeIcon
              path={props.path ?? props.label ?? "audio.mp3"}
              size={14}
              color={props.palette().accentText}
              testID={`md-inline-audio-icon-${safeId()}`}
            />
            <Text
              testID={`md-inline-audio-name-${safeId()}`}
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(11.5),
                color: props.palette().textPrimary,
                numberOfLines: 1,
                flexShrink: 1,
              }}
            >
              {fileName()}
            </Text>
            <View
              testID={`md-inline-audio-badge-${safeId()}`}
              style={{
                backgroundColor: props.palette().accentTint,
                borderRadius: props.palette().radius.sm,
                paddingHorizontal: 5,
                paddingVertical: 1,
                flexShrink: 0,
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(9.5),
                  fontWeight: "600",
                  color: props.palette().accentText,
                }}
              >
                {formatTag()}
              </Text>
            </View>
            <If when={Boolean(sizeText())}>
              <Text
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(10),
                  color: props.palette().textFaint,
                  flexShrink: 0,
                }}
              >
                {sizeText()}
              </Text>
            </If>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            {/* Interactive seek track (no overflow: hidden -> 0 D2D PushLayer) */}
            <View
              role="button"
              testID={`md-inline-audio-track-${safeId()}`}
              onLayout={handleTrackLayout}
              onPress={handleSeek}
              style={{
                flex: 1,
                height: 12,
                justifyContent: "center",
                cursor: hasDuration() ? "pointer" : "default",
              }}
            >
              <View
                style={{
                  width: "100%",
                  height: 4,
                  borderRadius: 2,
                  backgroundColor: props.palette().lineSubtle,
                }}
              >
                <View
                  testID={`md-inline-audio-fill-${safeId()}`}
                  style={{
                    width: `${Math.round(progressRatio() * 100)}%`,
                    height: 4,
                    borderRadius: 2,
                    backgroundColor: props.palette().accent,
                  }}
                />
              </View>
            </View>
            <Text
              testID={`md-inline-audio-time-${safeId()}`}
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(10),
                color: props.palette().textMuted,
                fontVariant: ["tabular-nums"],
                flexShrink: 0,
              }}
            >
              {timeLabel()}
            </Text>
          </View>
        </View>

        {/* External player shortcut */}
        <If when={Boolean(props.path?.trim() && props.store)}>
          <View
            role="button"
            testID={`md-inline-audio-external-${safeId()}`}
            accessibilityLabel={t(props.locale(), "md.audioOpenExternal")}
            tooltip={
              <Tooltip
                placement="top"
                offset={6}
                style={{
                  backgroundColor: props.palette().bgModal,
                  borderWidth: 1,
                  borderColor: props.palette().lineFloat,
                  borderRadius: props.palette().radius.sm,
                  paddingHorizontal: 7,
                  paddingVertical: 3,
                  boxShadow: props.palette().shadowFloatingPane,
                }}
              >
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11),
                    color: props.palette().textPrimary,
                  }}
                >
                  {t(props.locale(), "md.audioOpenExternal")}
                </Text>
              </Tooltip>
            }
            onPress={handleOpenExternal}
            hoverStyle={{ backgroundColor: props.palette().bgHover }}
            style={{
              ...HOVER_TRANSITION,
              padding: 5,
              borderRadius: props.palette().radius.sm,
              flexShrink: 0,
              cursor: "pointer",
            }}
          >
            <SolarIcon name="external-link" size={13} color={props.palette().textSecondary} />
          </View>
        </If>
      </View>

      <If when={Boolean(errorMsg())}>
        <Text
          testID={`md-inline-audio-error-${safeId()}`}
          style={{
            fontFamily: FONT_SANS,
            fontSize: fs(10.5),
            color: props.palette().redText,
            numberOfLines: 1,
          }}
        >
          {errorMsg()}
        </Text>
      </If>
    </View>
  );
}
