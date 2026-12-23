import { colorScheme, effect, Image, signal, View } from "nsh";
import type { ImageAsset } from "nsh";
import type { BotAvatarId, CliDriverId, Project } from "../client/types";

import bot01Svg from "../assets/bot-avatars/bot-01.svg";
import bot02Svg from "../assets/bot-avatars/bot-02.svg";
import bot03Svg from "../assets/bot-avatars/bot-03.svg";
import bot04Svg from "../assets/bot-avatars/bot-04.svg";
import bot05Svg from "../assets/bot-avatars/bot-05.svg";
import bot06Svg from "../assets/bot-avatars/bot-06.svg";
import bot07Svg from "../assets/bot-avatars/bot-07.svg";
import bot08Svg from "../assets/bot-avatars/bot-08.svg";
import bot09Svg from "../assets/bot-avatars/bot-09.svg";
import bot10Svg from "../assets/bot-avatars/bot-10.svg";
import bot11Svg from "../assets/bot-avatars/bot-11.svg";
import bot12Svg from "../assets/bot-avatars/bot-12.svg";
import bot13Svg from "../assets/bot-avatars/bot-13.svg";
import bot14Svg from "../assets/bot-avatars/bot-14.svg";
import bot15Svg from "../assets/bot-avatars/bot-15.svg";
import bot16Svg from "../assets/bot-avatars/bot-16.svg";
import bot17Svg from "../assets/bot-avatars/bot-17.svg";

import bot01EyesSvg from "../assets/bot-avatars/bot-01-eyes.svg";
import bot02EyesSvg from "../assets/bot-avatars/bot-02-eyes.svg";
import bot03EyesSvg from "../assets/bot-avatars/bot-03-eyes.svg";
import bot04EyesSvg from "../assets/bot-avatars/bot-04-eyes.svg";
import bot05EyesSvg from "../assets/bot-avatars/bot-05-eyes.svg";
import bot06EyesSvg from "../assets/bot-avatars/bot-06-eyes.svg";
import bot07EyesSvg from "../assets/bot-avatars/bot-07-eyes.svg";
import bot08EyesSvg from "../assets/bot-avatars/bot-08-eyes.svg";
import bot09EyesSvg from "../assets/bot-avatars/bot-09-eyes.svg";
import bot10EyesSvg from "../assets/bot-avatars/bot-10-eyes.svg";
import bot11EyesSvg from "../assets/bot-avatars/bot-11-eyes.svg";
import bot12EyesSvg from "../assets/bot-avatars/bot-12-eyes.svg";
import bot13EyesSvg from "../assets/bot-avatars/bot-13-eyes.svg";
import bot14EyesSvg from "../assets/bot-avatars/bot-14-eyes.svg";
import bot15EyesSvg from "../assets/bot-avatars/bot-15-eyes.svg";
import bot16EyesSvg from "../assets/bot-avatars/bot-16-eyes.svg";
import bot17EyesSvg from "../assets/bot-avatars/bot-17-eyes.svg";

import claudeSvg from "../assets/providers/claude.svg";
import antigravitySvg from "../assets/providers/antigravity.svg";
import codexSvg from "../assets/providers/codex.svg";
import devinSvg from "../assets/providers/devin.svg";
import devinDarkSvg from "../assets/providers/devin-dark.svg";
import geminiSvg from "../assets/providers/gemini.svg";
import grokSvg from "../assets/providers/grok.svg";
import grokDarkSvg from "../assets/providers/grok-dark.svg";
import kimiSvg from "../assets/providers/kimi.svg";
import kimiDarkSvg from "../assets/providers/kimi-dark.svg";
import minimaxSvg from "../assets/providers/minimax.svg";
import minimaxDarkSvg from "../assets/providers/minimax-dark.svg";
import ompSvg from "../assets/providers/omp.svg";
import opencodeSvg from "../assets/providers/opencode.svg";
import opencodeDarkSvg from "../assets/providers/opencode-dark.svg";
import piSvg from "../assets/providers/pi.svg";
import qwenSvg from "../assets/providers/qwen.svg";
import qwenDarkSvg from "../assets/providers/qwen-dark.svg";

import settingsSvg from "../assets/icons/settings.svg";
import sunSvg from "../assets/icons/sun.svg";
import moonSvg from "../assets/icons/moon.svg";
import folderTreeSvg from "../assets/icons/folder-tree.svg";
import folderSvg from "../assets/icons/folder.svg";
import fileCodeSvg from "../assets/icons/file-code.svg";
import fileTextSvg from "../assets/icons/file-text.svg";
import imageSvg from "../assets/icons/image.svg";
import terminalSvg from "../assets/icons/terminal.svg";
import externalLinkSvg from "../assets/icons/external-link.svg";
import downloadSvg from "../assets/icons/download.svg";
import closeSvg from "../assets/icons/close.svg";
import refreshSvg from "../assets/icons/refresh.svg";
import boltOffSvg from "../assets/icons/bolt-off.svg";
import boltSvg from "../assets/icons/bolt.svg";
import clockSvg from "../assets/icons/clock.svg";
import playSvg from "../assets/icons/play.svg";
import stopSvg from "../assets/icons/stop.svg";
import diffSvg from "../assets/icons/diff.svg";
import forkSvg from "../assets/icons/fork.svg";
import trashSvg from "../assets/icons/trash.svg";
import plusSvg from "../assets/icons/plus.svg";
import sendSvg from "../assets/icons/send.svg";
import chevronUpSvg from "../assets/icons/chevron-up.svg";
import chevronRightSvg from "../assets/icons/chevron-right.svg";
import chevronDownSvg from "../assets/icons/chevron-down.svg";
import moreHorizontalSvg from "../assets/icons/more-horizontal.svg";
import starSvg from "../assets/icons/star.svg";
import starFilledSvg from "../assets/icons/star-filled.svg";
import arrowLeftSvg from "../assets/icons/arrow-left.svg";
import arrowUpSvg from "../assets/icons/arrow-up.svg";
import sidebarRightSvg from "../assets/icons/sidebar-right.svg";
import globeSvg from "../assets/icons/globe.svg";
import palmTreeSvg from "../assets/icons/palm-tree.svg";
import briefingSvg from "../assets/icons/briefing.svg";
import briefingFilledSvg from "../assets/icons/briefing-filled.svg";
import memorySvg from "../assets/icons/memory.svg";
import chatSvg from "../assets/icons/chat.svg";
import paperclipSvg from "../assets/icons/paperclip.svg";
import calendarSvg from "../assets/icons/calendar.svg";
import auditSvg from "../assets/icons/audit.svg";
import widgetSvg from "../assets/icons/widget.svg";
import editSvg from "../assets/icons/edit.svg";
import foldAllSvg from "../assets/icons/fold-all.svg";
import unfoldAllSvg from "../assets/icons/unfold-all.svg";
import skillsSvg from "../assets/icons/skills.svg";
import boxSvg from "../assets/icons/box.svg";
import archiveSvg from "../assets/icons/archive.svg";
import checkSvg from "../assets/icons/check.svg";
import checkCircleSvg from "../assets/icons/check-circle.svg";
import checkSquareSvg from "../assets/icons/check-square.svg";
import recordCircleSvg from "../assets/icons/record-circle.svg";
import circleOutlineSvg from "../assets/icons/circle-outline.svg";
import squareOutlineSvg from "../assets/icons/square-outline.svg";
import dangerTriangleSvg from "../assets/icons/danger-triangle.svg";
import atSignSvg from "../assets/icons/at-sign.svg";
import arrowRightSvg from "../assets/icons/arrow-right.svg";
import forwardSvg from "../assets/icons/forward.svg";
import minimizeSvg from "../assets/icons/minimize.svg";
import maximizeSvg from "../assets/icons/maximize.svg";
import expandSvg from "../assets/icons/expand.svg";
import restoreSvg from "../assets/icons/restore.svg";
import pinSvg from "../assets/icons/pin.svg";
import pinFilledSvg from "../assets/icons/pin-filled.svg";
import tuningSvg from "../assets/icons/tuning.svg";
import usersGroupSvg from "../assets/icons/users-group.svg";
import shieldCheckSvg from "../assets/icons/shield-check.svg";
import sideChatSvg from "../assets/icons/side-chat.svg";
import annotationPreviewSvg from "../assets/icons/annotation-preview.svg";

const PROVIDER_LOGOS: Record<CliDriverId, ImageAsset> = {
  antigravity: antigravitySvg,
  claude: claudeSvg,
  codex: codexSvg,
  devin: devinSvg,
  gemini: geminiSvg,
  grok: grokSvg,
  kimi: kimiSvg,
  minimax: minimaxSvg,
  omp: ompSvg,
  opencode: opencodeSvg,
  pi: piSvg,
  qwen: qwenSvg,
};

const PROVIDER_LOGOS_DARK: Partial<Record<CliDriverId, ImageAsset>> = {
  devin: devinDarkSvg,
  grok: grokDarkSvg,
  kimi: kimiDarkSvg,
  minimax: minimaxDarkSvg,
  opencode: opencodeDarkSvg,
  qwen: qwenDarkSvg,
};

function resolveActiveProviderColorScheme(): "light" | "dark" {
  try {
    return colorScheme() === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

export function resolveProviderLogoAsset(
  id: CliDriverId,
  mode: "light" | "dark" = resolveActiveProviderColorScheme(),
): ImageAsset {
  return mode === "dark" ? (PROVIDER_LOGOS_DARK[id] ?? PROVIDER_LOGOS[id]) : PROVIDER_LOGOS[id];
}
export type SolarIconName =
  | "settings"
  | "sun"
  | "moon"
  | "folder-tree"
  | "folder"
  | "file-code"
  | "file-text"
  | "image"
  | "terminal"
  | "external-link"
  | "download"
  | "close"
  | "refresh"
  | "bolt-off"
  | "bolt"
  | "clock"
  | "play"
  | "stop"
  | "diff"
  | "fork"
  | "trash"
  | "plus"
  | "send"
  | "chevron-up"
  | "chevron-right"
  | "chevron-down"
  | "more-horizontal"
  | "star"
  | "star-filled"
  | "arrow-left"
  | "arrow-up"
  | "sidebar-right"
  | "globe"
  | "palm-tree"
  | "briefing"
  | "briefing-filled"
  | "memory"
  | "chat"
  | "paperclip"
  | "calendar"
  | "audit"
  | "box"
  | "archive"
  | "check"
  | "check-circle"
  | "check-square"
  | "record-circle"
  | "circle-outline"
  | "square-outline"
  | "danger-triangle"
  | "at-sign"
  | "arrow-right"
  | "forward"
  | "minimize"
  | "maximize"
  | "expand"
  | "restore"
  | "pin"
  | "pin-filled"
  | "widget"
  | "edit"
  | "fold-all"
  | "unfold-all"
  | "skills"
  | "tuning"
  | "users-group"
  | "shield-check"
  | "side-chat"
  | "annotation-preview";

const SOLAR_ICONS: Record<SolarIconName, ImageAsset> = {
  settings: settingsSvg,
  sun: sunSvg,
  moon: moonSvg,
  "folder-tree": folderTreeSvg,
  folder: folderSvg,
  "file-code": fileCodeSvg,
  "file-text": fileTextSvg,
  image: imageSvg,
  terminal: terminalSvg,
  "external-link": externalLinkSvg,
  download: downloadSvg,
  close: closeSvg,
  refresh: refreshSvg,
  "bolt-off": boltOffSvg,
  bolt: boltSvg,
  clock: clockSvg,
  play: playSvg,
  stop: stopSvg,
  diff: diffSvg,
  fork: forkSvg,
  trash: trashSvg,
  plus: plusSvg,
  send: sendSvg,
  "chevron-up": chevronUpSvg,
  "chevron-right": chevronRightSvg,
  "chevron-down": chevronDownSvg,
  "more-horizontal": moreHorizontalSvg,
  star: starSvg,
  "star-filled": starFilledSvg,
  "arrow-left": arrowLeftSvg,
  "arrow-up": arrowUpSvg,
  "sidebar-right": sidebarRightSvg,
  globe: globeSvg,
  "palm-tree": palmTreeSvg,
  briefing: briefingSvg,
  "briefing-filled": briefingFilledSvg,
  memory: memorySvg,
  chat: chatSvg,
  paperclip: paperclipSvg,
  calendar: calendarSvg,
  audit: auditSvg,
  box: boxSvg,
  archive: archiveSvg,
  check: checkSvg,
  "check-circle": checkCircleSvg,
  "check-square": checkSquareSvg,
  "record-circle": recordCircleSvg,
  "circle-outline": circleOutlineSvg,
  "square-outline": squareOutlineSvg,
  "danger-triangle": dangerTriangleSvg,
  "at-sign": atSignSvg,
  "arrow-right": arrowRightSvg,
  forward: forwardSvg,
  minimize: minimizeSvg,
  maximize: maximizeSvg,
  expand: expandSvg,
  restore: restoreSvg,
  pin: pinSvg,
  "pin-filled": pinFilledSvg,
  widget: widgetSvg,
  edit: editSvg,
  "fold-all": foldAllSvg,
  "unfold-all": unfoldAllSvg,
  skills: skillsSvg,
  tuning: tuningSvg,
  "users-group": usersGroupSvg,
  "shield-check": shieldCheckSvg,
  "side-chat": sideChatSvg,
  "annotation-preview": annotationPreviewSvg,
};

export function ProviderLogo(props: { id: CliDriverId; size?: number; themeMode?: "light" | "dark" }) {
  const s = () => props.size ?? 14;
  const src = () => resolveProviderLogoAsset(props.id, props.themeMode ?? resolveActiveProviderColorScheme());
  return (
    <Image
      src={src()}
      style={{ width: s(), height: s(), objectFit: "contain" }}
    />
  );
}

export const BOT_AVATAR_IDS: readonly BotAvatarId[] = [
  "bot-01",
  "bot-02",
  "bot-03",
  "bot-04",
  "bot-05",
  "bot-06",
  "bot-07",
  "bot-08",
  "bot-09",
  "bot-10",
  "bot-11",
  "bot-12",
  "bot-13",
  "bot-14",
  "bot-15",
  "bot-16",
  "bot-17",
];

const BOT_AVATARS: Record<BotAvatarId, { body: ImageAsset; eyes: ImageAsset }> = {
  "bot-01": { body: bot01Svg, eyes: bot01EyesSvg },
  "bot-02": { body: bot02Svg, eyes: bot02EyesSvg },
  "bot-03": { body: bot03Svg, eyes: bot03EyesSvg },
  "bot-04": { body: bot04Svg, eyes: bot04EyesSvg },
  "bot-05": { body: bot05Svg, eyes: bot05EyesSvg },
  "bot-06": { body: bot06Svg, eyes: bot06EyesSvg },
  "bot-07": { body: bot07Svg, eyes: bot07EyesSvg },
  "bot-08": { body: bot08Svg, eyes: bot08EyesSvg },
  "bot-09": { body: bot09Svg, eyes: bot09EyesSvg },
  "bot-10": { body: bot10Svg, eyes: bot10EyesSvg },
  "bot-11": { body: bot11Svg, eyes: bot11EyesSvg },
  "bot-12": { body: bot12Svg, eyes: bot12EyesSvg },
  "bot-13": { body: bot13Svg, eyes: bot13EyesSvg },
  "bot-14": { body: bot14Svg, eyes: bot14EyesSvg },
  "bot-15": { body: bot15Svg, eyes: bot15EyesSvg },
  "bot-16": { body: bot16Svg, eyes: bot16EyesSvg },
  "bot-17": { body: bot17Svg, eyes: bot17EyesSvg },
};

/**
 * Resolves a Bot's effective project `logoUrl`:
 * - Returns the project's `logoUrl` whenever it exists and the user has NOT manually pinned
 *   one of the 17 Phantom monogram avatars (`logoMode !== "monogram"`).
 * - Returns `null` otherwise so `BotAvatar` renders the tinted Phantom avatar.
 */
export function resolveProjectAvatarLogoUrl(
  project: Pick<Project, "logoUrl" | "logoMode"> | null | undefined,
): string | null {
  if (!project) return null;
  if (project.logoMode === "monogram") return null;
  const url = project.logoUrl?.trim();
  return url ? url : null;
}

/**
 * Dual-layer transparent Bot Avatar with automatic project `logoUrl` priority:
 * - When `props.logoUrl` is provided and loads cleanly, renders the project's real logo image.
 * - Otherwise (or if the logo URL fails to load), falls back seamlessly to the dual-layer
 *   transparent Phantom Bot Avatar (tinted silhouette + pure `#FFFFFF` eyes, zero background box).
 */
export function BotAvatar(props: {
  id: BotAvatarId;
  size?: number;
  color?: string;
  logoUrl?: string | null;
  testID?: string;
}) {
  const s = () => props.size ?? 26;
  const pair = () => BOT_AVATARS[props.id] ?? BOT_AVATARS["bot-01"];
  const logoFailed = signal(false);

  effect(() => {
    void props.logoUrl;
    logoFailed.set(false);
  });

  const activeLogoUrl = () => {
    const raw = props.logoUrl?.trim();
    return raw && !logoFailed() ? raw : null;
  };

  return (
    <View
      testID={props.testID}
      style={{
        width: s(),
        height: s(),
        position: "relative",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      <If
        when={activeLogoUrl()}
        else={
          <>
            <Image
              src={pair().body}
              style={{
                width: s(),
                height: s(),
                objectFit: "contain",
                tintColor: props.color ?? "#5E81AC",
              }}
            />
            <Image
              src={pair().eyes}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: s(),
                height: s(),
                objectFit: "contain",
              }}
            />
          </>
        }
      >
        {(url) => (
          <Image
            testID={props.testID ? `${props.testID}-logo` : undefined}
            src={url()}
            onError={() => logoFailed.set(true)}
            style={{
              width: s(),
              height: s(),
              objectFit: "contain",
            }}
          />
        )}
      </If>
    </View>
  );
}

/**
 * Snaps Solar Linear 24×24 SVG icon sizes to crisp even pixel integers (`10`, `12`, `14`, `16`, `18`...)
 * so icons never land on half-pixel Y offsets inside even-height containers or blur thin 1.5px strokes.
 */
export function resolveCrispSolarIconSize(size?: number): number {
  const raw = typeof size === "number" && Number.isFinite(size) ? size : 16;
  const rounded = Math.round(raw);
  if (rounded <= 10) return 10;
  return rounded % 2 === 0 ? rounded : rounded + 1;
}

export function SolarIcon(props: { name: SolarIconName; size?: number; color?: string }) {
  const s = () => resolveCrispSolarIconSize(props.size);
  return (
    <Image
      src={SOLAR_ICONS[props.name]}
      style={{
        width: s(),
        height: s(),
        objectFit: "contain",
        flexShrink: 0,
        tintColor: props.color,
      }}
    />
  );
}
