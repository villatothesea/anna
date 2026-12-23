import { computed, Image, View } from "nsh";
import type { ThemeMode } from "../theme/nord";
import {
  clampSceneBackdropScrimOpacity,
  resolveSceneBackdropImage,
  resolveSceneBackdropScrimColor,
  resolveSceneBackdropSrc,
  type SceneBackdropConfig,
  type SceneBackdropMode,
} from "../theme/sceneBackdrop";

export interface SceneBackdropLayerProps {
  config: () => SceneBackdropConfig;
  mode: () => SceneBackdropMode;
  themeMode: () => ThemeMode;
  testID?: string;
  zIndex?: number;
}

/**
 * Optional full-bleed native scene backdrop layer:
 * - Strictly renders zero nodes (`<If when={false}>`) when disabled or when no image is configured.
 * - Full-bleed `<Image objectFit="cover">` with `pointerEvents: "none"` under an adaptive light/dark scrim.
 * - Never combines `borderRadius` + `overflow: "hidden"` (obeys D2D PushLayer perf guardrail).
 */
export function SceneBackdropLayer(props: SceneBackdropLayerProps) {
  const activeImageRaw = computed(() =>
    resolveSceneBackdropImage(props.config(), props.mode()),
  );
  const activeSrc = computed(() => resolveSceneBackdropSrc(activeImageRaw()));
  const scrimOpacity = computed(() =>
    clampSceneBackdropScrimOpacity(props.config().scrimOpacity),
  );
  const scrimColor = computed(() =>
    resolveSceneBackdropScrimColor(props.themeMode(), scrimOpacity()),
  );
  const isActive = computed(() => activeSrc().length > 0);

  return (
    <If when={isActive()}>
      <View
        testID={props.testID ?? "scene-backdrop-layer"}
        accessibilityValue={{
          text: `${props.mode()}:${scrimOpacity()}:${props.themeMode()}`,
        }}
        style={{
          position: "absolute",
          top: 0,
          right: 0,
          bottom: 0,
          left: 0,
          zIndex: props.zIndex ?? 0,
          pointerEvents: "none",
        }}
      >
        <Image
          testID="scene-backdrop-image"
          src={activeSrc()}
          style={{
            position: "absolute",
            top: 0,
            right: 0,
            bottom: 0,
            left: 0,
            width: "100%",
            height: "100%",
            objectFit: "cover",
            pointerEvents: "none",
          }}
        />
        <View
          testID="scene-backdrop-scrim"
          accessibilityValue={{ text: scrimColor() }}
          style={{
            position: "absolute",
            top: 0,
            right: 0,
            bottom: 0,
            left: 0,
            backgroundColor: scrimColor(),
            pointerEvents: "none",
          }}
        />
      </View>
    </If>
  );
}
