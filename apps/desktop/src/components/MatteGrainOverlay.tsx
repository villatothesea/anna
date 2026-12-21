import { computed, Image, signal, untracked, View } from "nsh";
import {
  clampMatteGrainOpacity,
  getMatteGrainTile,
  type MatteGrainConfig,
  type MatteGrainScope,
} from "../theme/matteGrain";
import type { ThemeMode } from "../theme/nord";

export interface MatteGrainOverlayProps {
  config: () => MatteGrainConfig;
  themeMode: () => ThemeMode;
  targetScope: MatteGrainScope;
  testID?: string;
  zIndex?: number;
}

/** Upper bounds for tiled matte-grain coverage (at 256px tile -> covers up to 6144×4096, full 4K/5K/ultrawide). */
export const MATTE_GRAIN_MAX_COLS = 24;
export const MATTE_GRAIN_MAX_ROWS = 16;

export function computeMatteGrainGrid(
  width: number,
  height: number,
  tileSize: number,
): { cols: number; rows: number } {
  const safeTile = Math.max(1, tileSize);
  const safeW = Math.max(1, Number.isFinite(width) ? width : 1);
  const safeH = Math.max(1, Number.isFinite(height) ? height : 1);
  return {
    cols: Math.max(1, Math.min(MATTE_GRAIN_MAX_COLS, Math.ceil(safeW / safeTile))),
    rows: Math.max(1, Math.min(MATTE_GRAIN_MAX_ROWS, Math.ceil(safeH / safeTile))),
  };
}

/**
 * Lightweight native tiled matte-grain overlay (C-198 / C-223):
 * - Zero nodes mounted when disabled, out of scope, or opacity === 0.
 * - Uses a pre-generated & cached seamless RGBA PNG tile (`getMatteGrainTile`) shared across all tiles
 *   so `nsh` decodes/uploads one single GPU texture (zero per-frame CPU recomputation, 120Hz safe).
 * - Tile dimensions are multiples of 32 DIPs so adjacent `<Image>` bounds snap to exact physical pixels
 *   at 100%/125%/150%/175%/200% DPI without subpixel seams, and smooth filtering avoids Moiré striping.
 * - Strictly `pointerEvents: "none"` so it never intercepts mouse, scroll, drag, or input events.
 * - Never combines `borderRadius` + `overflow: "hidden"` (obeys D2D PushLayer perf guardrail).
 */
export function MatteGrainOverlay(props: MatteGrainOverlayProps) {
  const isActive = computed(() => {
    const cfg = props.config();
    return cfg.enabled && cfg.scope === props.targetScope && clampMatteGrainOpacity(cfg.opacity) > 0;
  });

  const tile = computed(() => getMatteGrainTile(props.config().density, props.themeMode()));

  const containerSize = signal<{ width: number; height: number }>(
    props.targetScope === "sidebar" ? { width: 320, height: 1080 } : { width: 1920, height: 1080 },
  );

  const gridCounts = computed(() => {
    const sz = containerSize();
    return computeMatteGrainGrid(sz.width, sz.height, tile().tileSize);
  });

  const rowIndices = computed(() => {
    const { rows } = gridCounts();
    return Array.from({ length: rows }, (_, i) => i);
  });

  const colIndices = computed(() => {
    const { cols } = gridCounts();
    return Array.from({ length: cols }, (_, i) => i);
  });

  return (
    <If when={isActive()}>
      <View
        testID={props.testID ?? `matte-grain-overlay-${props.targetScope}`}
        accessibilityValue={{
          text: `${props.config().density}:${clampMatteGrainOpacity(props.config().opacity)}:${props.config().scope}`,
        }}
        onLayout={(e) => {
          const nextW = Math.max(1, Math.ceil(e.bounds.size.width));
          const nextH = Math.max(1, Math.ceil(e.bounds.size.height));
          const ts = untracked(tile).tileSize;
          const prev = untracked(containerSize);
          const prevGrid = computeMatteGrainGrid(prev.width, prev.height, ts);
          const nextGrid = computeMatteGrainGrid(nextW, nextH, ts);
          if (nextGrid.cols !== prevGrid.cols || nextGrid.rows !== prevGrid.rows) {
            containerSize.set({ width: nextW, height: nextH });
          }
        }}
        style={{
          position: "absolute",
          top: 0,
          right: 0,
          bottom: 0,
          left: 0,
          zIndex: props.zIndex ?? 55,
          pointerEvents: "none",
          overflow: "hidden",
          opacity: clampMatteGrainOpacity(props.config().opacity) / 100,
          flexDirection: "column",
        }}
      >
        <Each of={rowIndices()} key={(r) => r}>
          {() => (
            <View
              style={{
                width: tile().tileSize * colIndices().length,
                height: tile().tileSize,
                flexDirection: "row",
                flexShrink: 0,
                pointerEvents: "none",
              }}
            >
              <Each of={colIndices()} key={(c) => c}>
                {() => (
                  <Image
                    src={tile().dataUrl}
                    style={{
                      width: tile().tileSize,
                      height: tile().tileSize,
                      objectFit: "fill",
                      imageRendering: tile().pixelated ? "pixelated" : "auto",
                      pointerEvents: "none",
                      flexShrink: 0,
                    }}
                  />
                )}
              </Each>
            </View>
          )}
        </Each>
      </View>
    </If>
  );
}
