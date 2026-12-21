import { cleanup, effect, keymap, signal, Text, View, windowSize } from "nsh";
import type { MouseEvent } from "nsh";
import { HOVER_TRANSITION } from "../theme/motion";
import { FONT_MONO, floatingSurfaceStyle, FONT_SANS, type NordPalette, fs, lh } from "../theme/nord";
import { SolarIcon, type SolarIconName } from "./Icons";

export type ContextMenuActionEntry = {
  type?: "item";
  testID?: string;
  label: string;
  shortcut?: string;
  icon?: SolarIconName;
  destructive?: boolean;
  disabled?: boolean;
  onSelect: () => void;
};

export type ContextMenuSwatchItem = {
  id: string;
  color: string;
  active?: boolean;
  testID?: string;
  accessibilityLabel?: string;
  onSelect: () => void;
};

export type ContextMenuSwatchesEntry = {
  type: "swatches";
  id?: string;
  label: string;
  swatches: readonly ContextMenuSwatchItem[];
};

export type ContextMenuEntry =
  | ContextMenuActionEntry
  | ContextMenuSwatchesEntry
  | {
      type: "separator";
      id?: string;
    };

export interface ContextMenuAnchorRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ContextMenuOptions {
  /** Optional handler invoked if the user drags with the right button while the menu is open (returns true to dismiss & hand off). */
  onRightDragMove?: (e: MouseEvent) => boolean;
  /** Optional cleanup callback invoked whenever the menu closes (by action, click-outside, Esc, or drag handoff). */
  onClose?: () => void;
  /** Optional trigger button rect in root-view coordinates for flush button-anchored placement. */
  anchorRect?: ContextMenuAnchorRect;
  /** Preferred vertical opening direction relative to anchor/anchorRect (default `"bottom"`, auto-flips on viewport overflow). */
  placement?: "bottom" | "top";
  /** Horizontal alignment relative to anchor/anchorRect (default `"start"`, `"end"` aligns menu right edge with anchor right edge). */
  align?: "start" | "end";
}

interface ContextMenuState {
  anchor: { x: number; y: number };
  entries: ContextMenuEntry[];
  options?: ContextMenuOptions;
}

const activeMenu = signal<ContextMenuState | null>(null);
const focusedIndex = signal<number>(-1);

const MENU_MIN_WIDTH = 220;
const ITEM_HEIGHT = 32;
const SWATCHES_HEIGHT = 36;
const SEP_HEIGHT = 9;
const MENU_PAD_V = 0;

function isActionEntry(entry: ContextMenuEntry): entry is ContextMenuActionEntry {
  return entry.type !== "separator" && entry.type !== "swatches";
}

function isSelectableIndex(entries: readonly ContextMenuEntry[], index: number): boolean {
  const entry = entries[index];
  return Boolean(entry && isActionEntry(entry) && !entry.disabled);
}

/** Finds the next selectable (non-separator, non-disabled) item index in the given direction. */
export function findNextContextMenuIndex(
  entries: readonly ContextMenuEntry[],
  current: number,
  direction: 1 | -1,
): number {
  const len = entries.length;
  if (len === 0) return -1;
  let idx = current;
  for (let step = 0; step < len; step += 1) {
    if (idx < 0 || idx >= len) {
      idx = direction === 1 ? 0 : len - 1;
    } else {
      idx = (idx + direction + len) % len;
    }
    if (isSelectableIndex(entries, idx)) {
      return idx;
    }
  }
  return -1;
}

/**
 * Estimates the minimum pixel width needed so no menu label or shortcut hint is clipped at
 * the active font scale (handles both CJK full-width glyphs and long English labels).
 */
export function estimateContextMenuWidth(
  entries: readonly ContextMenuEntry[],
  fontSizePx: number,
  maxAllowedWidth: number,
): number {
  let maxEntryW = MENU_MIN_WIDTH;
  for (const e of entries) {
    if (e.type === "separator") continue;
    if (e.type === "swatches") {
      let labelW = 0;
      for (const ch of e.label) {
        labelW += ch.charCodeAt(0) > 0x2e7f ? fontSizePx * 1.05 : fontSizePx * 0.62;
      }
      const swatchesW = e.swatches.length * 20 + 16;
      const entryW = Math.ceil(labelW + swatchesW + 32);
      if (entryW > maxEntryW) maxEntryW = entryW;
      continue;
    }
    let textW = 0;
    for (const ch of e.label) {
      textW += ch.charCodeAt(0) > 0x2e7f ? fontSizePx * 1.05 : fontSizePx * 0.62;
    }
    const iconOverhead = e.icon ? 14 + 9 : 0;
    const shortcutW = e.shortcut ? Math.ceil(e.shortcut.length * (fontSizePx * 0.56)) + 18 : 0;
    // paddingHorizontal (12 * 2) + border (2) + breathing room (12)
    const entryW = Math.ceil(textW + iconOverhead + shortcutW + 38);
    if (entryW > maxEntryW) maxEntryW = entryW;
  }
  const safeMax = Math.max(MENU_MIN_WIDTH, maxAllowedWidth);
  return Math.min(maxEntryW, safeMax);
}

/**
 * Computes viewport-clamped floating coordinates for the context menu so it never overflows
 * any edge of the window.
 */
export function clampContextMenuPosition(
  anchor: { x: number; y: number },
  entries: readonly ContextMenuEntry[],
  viewport: { width: number; height: number },
  fontSizePx: number,
  margin = 8,
  options?: Pick<ContextMenuOptions, "anchorRect" | "placement" | "align">,
): { left: number; top: number; width: number } {
  const winW = viewport.width || 1440;
  const winH = viewport.height || 900;
  const menuWidth = estimateContextMenuWidth(entries, fontSizePx, winW - margin * 2);
  const itemH = Math.max(ITEM_HEIGHT, Math.round(fontSizePx * (18 / 13)) + 14);
  let estH = MENU_PAD_V + 2;
  for (const e of entries) {
    estH += e.type === "separator" ? SEP_HEIGHT : e.type === "swatches" ? SWATCHES_HEIGHT : itemH;
  }
  const rect = options?.anchorRect;
  const anchorLeft = rect ? rect.x : anchor.x;
  const anchorRight = rect ? rect.x + rect.width : anchor.x;
  const anchorTop = rect ? rect.y : anchor.y;
  const anchorBottom = rect ? rect.y + rect.height : anchor.y;
  const align = options?.align ?? "start";
  const preferredPlacement = options?.placement ?? "bottom";
  const gap = 4;

  let left = align === "end" ? Math.round(anchorRight - menuWidth) : Math.round(anchorLeft);
  if (left + menuWidth > winW - margin) {
    left = Math.max(margin, Math.round(winW - menuWidth - margin));
  }
  left = Math.max(margin, left);

  let top: number;
  if (preferredPlacement === "top") {
    const aboveTop = Math.round(anchorTop - estH - gap);
    if (aboveTop >= margin) {
      top = aboveTop;
    } else {
      const belowTop = Math.round(anchorBottom + gap);
      top = belowTop + estH <= winH - margin ? belowTop : aboveTop;
    }
  } else {
    top = Math.round(anchorBottom + gap);
    if (top + estH > winH - margin) {
      top = Math.round(anchorTop - estH - gap);
    }
  }
  top = Math.min(top, Math.round(winH - estH - margin));
  top = Math.max(margin, top);
  return { left, top, width: menuWidth };
}

/**
 * Opens ANNA's custom Nord-themed floating ContextMenu at (x, y).
 * Rendered in-window as a single-frame absolute layer (no Win32 popup HWND reposition
 * and no post-mount opacity flash -> zero double-jitter).
 */
export function openContextMenu(
  entries: ContextMenuEntry[],
  at?: { x: number; y: number },
  options?: ContextMenuOptions,
): void {
  if (entries.length === 0) {
    activeMenu.set(null);
    focusedIndex.set(-1);
    return;
  }
  focusedIndex.set(-1);
  activeMenu.set({
    anchor: at ?? { x: 180, y: 120 },
    entries,
    ...(options ? { options } : {}),
  });
}

export function closeContextMenu(): void {
  const prev = activeMenu();
  focusedIndex.set(-1);
  activeMenu.set(null);
  prev?.options?.onClose?.();
}

export function isContextMenuOpen(): boolean {
  return activeMenu() !== null;
}

export interface ContextMenuHostProps {
  palette: () => NordPalette;
}

/**
 * Top-level in-window floating host for all self-drawn ContextMenus across ANNA.
 * Mount once at the root of WorkbenchShell in WorkbenchApp.tsx.
 */
export function ContextMenuHost(props: ContextMenuHostProps) {
  effect(() => {
    const m = activeMenu();
    if (!m) return;
    const triggerFocused = () => {
      const cur = activeMenu();
      if (!cur) return;
      const idx = focusedIndex();
      if (idx < 0 || !isSelectableIndex(cur.entries, idx)) return;
      const item = cur.entries[idx] as ContextMenuActionEntry;
      closeContextMenu();
      item.onSelect();
    };
    const unbind = keymap.bind({
      escape: () => closeContextMenu(),
      down: () => {
        const cur = activeMenu();
        if (!cur) return;
        focusedIndex.set(findNextContextMenuIndex(cur.entries, focusedIndex(), 1));
      },
      up: () => {
        const cur = activeMenu();
        if (!cur) return;
        focusedIndex.set(findNextContextMenuIndex(cur.entries, focusedIndex(), -1));
      },
      enter: triggerFocused,
      space: triggerFocused,
    });
    cleanup(() => {
      unbind();
    });
  });

  const clampedPos = () => {
    const m = activeMenu();
    if (!m) return { left: 0, top: 0, width: MENU_MIN_WIDTH };
    return clampContextMenuPosition(m.anchor, m.entries, windowSize(), fs(13), 8, m.options);
  };

  return (
    <If when={activeMenu()}>
      {(menu) => (
        <View
          testID="anna-context-menu-backdrop"
          onPress={closeContextMenu}
          onContextMenu={closeContextMenu}
          onWheel={closeContextMenu}
          onMouseMove={(e) => {
            if (e.pressedButton === "right" && menu().options?.onRightDragMove?.(e)) {
              closeContextMenu();
            }
          }}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            zIndex: 999,
            backgroundColor: "transparent",
          }}
        >
          <View
            role="menu"
            testID="anna-context-menu"
            onPress={() => {
              // Absorb press inside menu box so backdrop does not dismiss prematurely
            }}
            style={{
              position: "absolute",
              left: clampedPos().left,
              top: clampedPos().top,
              width: clampedPos().width,
              ...floatingSurfaceStyle(props.palette()),
              borderRadius: props.palette().radius.md,
              overflow: "hidden",
              paddingVertical: 0,
              flexDirection: "column",
            }}
          >
            <Each
              of={menu().entries}
              key={(entry, idx) =>
                entry.type === "separator"
                  ? `sep-${entry.id ?? idx}`
                  : entry.type === "swatches"
                    ? `swatches-${entry.id ?? idx}`
                    : (entry.testID ?? `item-${idx}-${entry.label}`)
              }
            >
              {(entryAccessor, idxAccessor) => {
                const entry = () => entryAccessor();
                const innerR = () => Math.max(0, props.palette().radius.md - 1);
                const isFirst = () => idxAccessor() === 0;
                const isLast = () => idxAccessor() === menu().entries.length - 1;
                return (
                  <If
                    when={entry().type === "separator"}
                    else={
                      <If
                        when={entry().type === "swatches"}
                        else={(() => {
                          const item = () => entry() as ContextMenuActionEntry;
                          const isFocused = () =>
                            !item().disabled && focusedIndex() === idxAccessor();
                          return (
                            <View
                              role="menuitem"
                              testID={item().testID}
                              disabled={Boolean(item().disabled)}
                              onMouseEnter={() => {
                                if (!item().disabled) {
                                  focusedIndex.set(idxAccessor());
                                }
                              }}
                              onPress={() => {
                                if (item().disabled) return;
                                const fn = item().onSelect;
                                closeContextMenu();
                                fn();
                              }}
                              hoverStyle={
                                item().disabled
                                  ? undefined
                                  : {
                                      backgroundColor: item().destructive
                                        ? props.palette().redTint
                                        : props.palette().bgHover,
                                    }
                              }
                              style={{
                                ...HOVER_TRANSITION,
                                flexDirection: "row",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 12,
                                paddingHorizontal: 12,
                                paddingVertical: 7,
                                borderTopLeftRadius: isFirst() ? innerR() : 0,
                                borderTopRightRadius: isFirst() ? innerR() : 0,
                                borderBottomLeftRadius: isLast() ? innerR() : 0,
                                borderBottomRightRadius: isLast() ? innerR() : 0,
                                backgroundColor: isFocused()
                                  ? item().destructive
                                    ? props.palette().redTint
                                    : props.palette().bgHover
                                  : "transparent",
                                cursor: item().disabled ? "default" : "pointer",
                              }}
                            >
                              <View
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: 9,
                                  flexShrink: 1,
                                }}
                              >
                                <If when={item().icon}>
                                  {(ic) => (
                                    <View style={{ flexShrink: 0, alignItems: "center", justifyContent: "center" }}>
                                      <SolarIcon
                                        name={ic()}
                                        size={14}
                                        color={
                                          item().disabled
                                            ? props.palette().textFaint
                                            : item().destructive
                                              ? props.palette().redText
                                              : props.palette().textSecondary
                                        }
                                      />
                                    </View>
                                  )}
                                </If>
                                <Text
                                  style={{
                                    fontFamily: FONT_SANS,
                                    fontSize: fs(13),
                                    lineHeight: lh(18),
                                    numberOfLines: 1,
                                    flexShrink: 0,
                                    // Disabled = solid faint tier, never translucent glyphs.
                                    color: item().disabled
                                      ? props.palette().textFaint
                                      : item().destructive
                                        ? props.palette().redText
                                        : props.palette().textPrimary,
                                  }}
                                >
                                  {item().label}
                                </Text>
                              </View>
                              <If when={item().shortcut}>
                                {(sc) => (
                                  <Text
                                    style={{
                                      fontFamily: FONT_MONO,
                                      fontSize: fs(11),
                                      lineHeight: lh(16),
                                      numberOfLines: 1,
                                      flexShrink: 0,
                                      color: item().disabled
                                        ? props.palette().textFaint
                                        : props.palette().textMuted,
                                    }}
                                  >
                                    {sc()}
                                  </Text>
                                )}
                              </If>
                            </View>
                          );
                        })()}
                      >
                        {(() => {
                          const row = () => entry() as ContextMenuSwatchesEntry;
                          return (
                            <View
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 10,
                                paddingHorizontal: 12,
                                paddingVertical: 7,
                                borderTopLeftRadius: isFirst() ? innerR() : 0,
                                borderTopRightRadius: isFirst() ? innerR() : 0,
                                borderBottomLeftRadius: isLast() ? innerR() : 0,
                                borderBottomRightRadius: isLast() ? innerR() : 0,
                              }}
                            >
                              <Text
                                style={{
                                  fontFamily: FONT_SANS,
                                  fontSize: fs(12),
                                  color: props.palette().textSecondary,
                                  numberOfLines: 1,
                                }}
                              >
                                {row().label}
                              </Text>
                              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                                <Each of={row().swatches} key={(sw) => sw.id}>
                                  {(sw) => (
                                    <View
                                      role="menuitem"
                                      testID={sw().testID}
                                      accessibilityLabel={sw().accessibilityLabel}
                                      onPress={() => {
                                        const fn = sw().onSelect;
                                        closeContextMenu();
                                        fn();
                                      }}
                                      style={{
                                        width: 15,
                                        height: 15,
                                        borderRadius: 8,
                                        backgroundColor: sw().color,
                                        borderWidth: sw().active ? 2 : 1,
                                        borderColor: sw().active
                                          ? props.palette().textPrimary
                                          : props.palette().lineDefault,
                                        cursor: "pointer",
                                      }}
                                    />
                                  )}
                                </Each>
                              </View>
                            </View>
                          );
                        })()}
                      </If>
                    }
                  >
                    <View
                      style={{
                        height: 1,
                        backgroundColor: props.palette().lineSubtle,
                        marginVertical: 4,
                      }}
                    />
                  </If>
                );
              }}
            </Each>
          </View>
        </View>
      )}
    </If>
  );
}
