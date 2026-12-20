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

/**
 * Lightweight native tiled matte-grain overlay (C-198):
 * - Zero nodes mounted when disabled, out of scope, or opacity === 0.
 * - Uses a pre-generated & cached RGBA PNG tile (`getMatteGrainTile`) shared across all tiles so
 *   `nsh` decodes/uploads one single GPU texture (zero per-frame CPU recomputation, 120Hz safe).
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
    props.targetScope === "sidebar" ? { width: 320, height: 960 } : { width: 1440, height: 960 },
  );

  const gridCounts = computed(() => {
    const sz = containerSize();
    const ts = tile().tileSize;
    const cols = Math.max(1, Math.min(12, Math.ceil(sz.width / ts)));
    const rows = Math.max(1, Math.min(8, Math.ceil(sz.height / ts)));
    return { cols, rows };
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
          const nextW = Math.max(1, Math.round(e.bounds.size.width));
          const nextH = Math.max(1, Math.round(e.bounds.size.height));
          const ts = untracked(tile).tileSize;
          const prev = untracked(containerSize);
          const prevCols = Math.max(1, Math.min(12, Math.ceil(prev.width / ts)));
          const prevRows = Math.max(1, Math.min(8, Math.ceil(prev.height / ts)));
          const nextCols = Math.max(1, Math.min(12, Math.ceil(nextW / ts)));
          const nextRows = Math.max(1, Math.min(8, Math.ceil(nextH / ts)));
          if (nextCols !== prevCols || nextRows !== prevRows) {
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
