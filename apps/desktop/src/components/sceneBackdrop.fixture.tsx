import { mount, signal, Text, View } from "nsh";
import { SceneBackdropLayer } from "./SceneBackdropLayer";
import type { ThemeMode } from "../theme/nord";
import {
  DEFAULT_SCENE_BACKDROP_CONFIG,
  SCENE_BACKDROP_PRESETS,
  type SceneBackdropConfig,
  type SceneBackdropMode,
} from "../theme/sceneBackdrop";

function SceneBackdropFixture() {
  const cfg = signal<SceneBackdropConfig>({ ...DEFAULT_SCENE_BACKDROP_CONFIG });
  const mode = signal<SceneBackdropMode>("home");
  const themeMode = signal<ThemeMode>("dark");

  return (
    <View style={{ width: 640, height: 360, position: "relative" }}>
      <SceneBackdropLayer
        config={cfg}
        mode={mode}
        themeMode={themeMode}
        testID="fixture-scene-backdrop"
      />
      <View
        role="button"
        testID="btn-enable-both"
        style={{ width: 80, height: 24 }}
        onPress={() =>
          cfg.set({
            enabled: true,
            homeImage: SCENE_BACKDROP_PRESETS[0]!.homeImage,
            chatImage: SCENE_BACKDROP_PRESETS[0]!.chatImage,
            scrimOpacity: 0.68,
          })
        }
      >
        <Text>Both</Text>
      </View>
      <View
        role="button"
        testID="btn-enable-home-only"
        style={{ width: 80, height: 24 }}
        onPress={() =>
          cfg.set({
            enabled: true,
            homeImage: SCENE_BACKDROP_PRESETS[1]!.homeImage,
            chatImage: "",
            scrimOpacity: 0.5,
          })
        }
      >
        <Text>HomeOnly</Text>
      </View>
      <View role="button" testID="btn-disable" style={{ width: 80, height: 24 }} onPress={() => cfg.set({ ...cfg(), enabled: false })}>
        <Text>Disable</Text>
      </View>
      <View role="button" testID="btn-mode-home" style={{ width: 80, height: 24 }} onPress={() => mode.set("home")}>
        <Text>Home</Text>
      </View>
      <View role="button" testID="btn-mode-chat" style={{ width: 80, height: 24 }} onPress={() => mode.set("chat")}>
        <Text>Chat</Text>
      </View>
      <View role="button" testID="btn-theme-light" style={{ width: 80, height: 24 }} onPress={() => themeMode.set("light")}>
        <Text>Light</Text>
      </View>
      <View role="button" testID="btn-theme-dark" style={{ width: 80, height: 24 }} onPress={() => themeMode.set("dark")}>
        <Text>Dark</Text>
      </View>
      <View
        role="button"
        testID="btn-scrim-85"
        style={{ width: 80, height: 24 }}
        onPress={() => cfg.set({ ...cfg(), scrimOpacity: 0.85 })}
      >
        <Text>85%</Text>
      </View>
    </View>
  );
}

mount(() => <SceneBackdropFixture />);
