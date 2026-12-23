import { expect, open, test } from "nsh/test";
import {
  clampSceneBackdropScrimOpacity,
  parseThemeScenes,
  parseThemeTokenFile,
  SCENE_BACKDROP_SCRIM_DEFAULT,
  SCENE_BACKDROP_SCRIM_MAX,
  SCENE_BACKDROP_SCRIM_MIN,
} from "../../../../packages/shared/src/theme-tokens";
import { en, zh } from "../i18n";
import {
  DEFAULT_SCENE_BACKDROP_CONFIG,
  encodeImageBytesToDataUrl,
  formatSceneBackdropScrimPercent,
  isSceneBackdropActive,
  matchSceneBackdropPreset,
  parseSceneBackdropConfig,
  parseSceneBackdropScrimPercentInput,
  resolveSceneBackdropImage,
  resolveSceneBackdropScrimColor,
  SCENE_BACKDROP_PRESETS,
  serializeSceneBackdropConfig,
  summarizeSceneBackdropPath,
} from "../theme/sceneBackdrop";

test("C-251 · sceneBackdrop pure helpers, external theme JSON scenes, and zh/en i18n parity", () => {
  // 1. Default strictly OFF
  expect(DEFAULT_SCENE_BACKDROP_CONFIG).toEqual({
    enabled: false,
    homeImage: "",
    chatImage: "",
    scrimOpacity: SCENE_BACKDROP_SCRIM_DEFAULT,
  });
  expect(isSceneBackdropActive(DEFAULT_SCENE_BACKDROP_CONFIG, "home")).toBe(false);
  expect(isSceneBackdropActive(DEFAULT_SCENE_BACKDROP_CONFIG, "chat")).toBe(false);

  // 2. Scrim clamping & percent parsing
  expect(clampSceneBackdropScrimOpacity(0.1)).toBe(SCENE_BACKDROP_SCRIM_MIN);
  expect(clampSceneBackdropScrimOpacity(1.4)).toBe(SCENE_BACKDROP_SCRIM_MAX);
  expect(clampSceneBackdropScrimOpacity(Number.NaN)).toBe(SCENE_BACKDROP_SCRIM_DEFAULT);
  expect(formatSceneBackdropScrimPercent(0.68)).toBe("68%");
  expect(parseSceneBackdropScrimPercentInput("75%", 68)).toBe(75);
  expect(parseSceneBackdropScrimPercentInput("12", 68)).toBe(35);
  expect(parseSceneBackdropScrimPercentInput("99", 68)).toBe(85);
  expect(parseSceneBackdropScrimPercentInput("bad", 68)).toBe(68);

  // 3. Home / Chat resolution with fallback & adaptive scrim colors
  const cfg = {
    enabled: true,
    homeImage: "C:\\wallpapers\\home.png",
    chatImage: "",
    scrimOpacity: 0.72,
  };
  expect(resolveSceneBackdropImage(cfg, "home")).toBe("C:\\wallpapers\\home.png");
  expect(resolveSceneBackdropImage(cfg, "chat")).toBe("C:\\wallpapers\\home.png");
  expect(resolveSceneBackdropImage({ ...cfg, chatImage: "C:\\wallpapers\\chat.webp" }, "chat")).toBe(
    "C:\\wallpapers\\chat.webp",
  );
  expect(resolveSceneBackdropImage({ ...cfg, enabled: false }, "home")).toBe("");
  expect(resolveSceneBackdropScrimColor("dark", 0.68)).toBe("rgba(18, 21, 24, 0.68)");
  expect(resolveSceneBackdropScrimColor("light", 0.68)).toBe("rgba(244, 246, 248, 0.68)");

  // 4. Built-in presets & persistence round-trip
  expect(SCENE_BACKDROP_PRESETS.length).toBe(2);
  const preset0 = SCENE_BACKDROP_PRESETS[0]!;
  expect(preset0.homeImage.startsWith("data:image/svg+xml;charset=utf-8,")).toBe(true);
  expect(
    matchSceneBackdropPreset({
      enabled: true,
      homeImage: preset0.homeImage,
      chatImage: preset0.chatImage,
      scrimOpacity: preset0.scrimOpacity,
    }),
  ).toBe("mist");
  expect(summarizeSceneBackdropPath(preset0.homeImage)).toBe("preset:mist");

  const roundTrip = parseSceneBackdropConfig(
    serializeSceneBackdropConfig({
      enabled: true,
      homeImage: "C:\\bg\\home.jpg",
      chatImage: "C:\\bg\\chat.jpg",
      scrimOpacity: 0.55,
    }),
  );
  expect(roundTrip).toEqual({
    enabled: true,
    homeImage: "C:\\bg\\home.jpg",
    chatImage: "C:\\bg\\chat.jpg",
    scrimOpacity: 0.55,
  });
  expect(parseSceneBackdropConfig("invalid-json")).toEqual(DEFAULT_SCENE_BACKDROP_CONFIG);
  expect(encodeImageBytesToDataUrl(new Uint8Array([1, 2, 3]), "image/png")).toBe(
    "data:image/png;base64,AQID",
  );

  // 5. External theme JSON optional `scenes` parsing & safety
  expect(parseThemeScenes(undefined)).toBeUndefined();
  expect(
    parseThemeScenes({
      home: { image: "javascript:alert(1)" },
      chat: { image: "   " },
    }),
  ).toBeUndefined();
  const parsedTheme = parseThemeTokenFile(
    JSON.stringify({
      id: "nord-scene",
      name: "Nord Scene",
      dark: { bgBase: "#2E3440" },
      scenes: {
        home: { image: "scenes/home.webp", scrimOpacity: 0.99 },
        chat: { image: "scenes/chat.webp", scrimOpacity: 0.52 },
      },
    }),
    "nord-scene.json",
    "C:\\Users\\demo\\.anna\\themes\\nord-scene.json",
  );
  expect(parsedTheme.ok).toBe(true);
  if (parsedTheme.ok && parsedTheme.kind === "surface") {
    expect(parsedTheme.theme.scenes).toEqual({
      home: { image: "scenes/home.webp", scrimOpacity: 0.9 },
      chat: { image: "scenes/chat.webp", scrimOpacity: 0.52 },
    });
  }

  // 6. zh/en i18n parity for all new Scene Backdrop keys
  const keys = [
    "settings.sceneBackdropLabel",
    "settings.sceneBackdropHint",
    "settings.sceneBackdropOff",
    "settings.sceneBackdropOn",
    "settings.sceneBackdropPresetsLabel",
    "settings.sceneBackdropPresetMist",
    "settings.sceneBackdropPresetContour",
    "settings.sceneBackdropHomeLabel",
    "settings.sceneBackdropHomePlaceholder",
    "settings.sceneBackdropChatLabel",
    "settings.sceneBackdropChatPlaceholder",
    "settings.sceneBackdropBrowse",
    "settings.sceneBackdropClear",
    "settings.sceneBackdropScrimLabel",
    "settings.sceneBackdropScrimInc",
    "settings.sceneBackdropScrimDec",
  ] as const;
  for (const k of keys) {
    expect(typeof zh[k]).toBe("string");
    expect(zh[k].length).toBeGreaterThan(0);
    expect(typeof en[k]).toBe("string");
    expect(en[k].length).toBeGreaterThan(0);
  }
});

test("C-251 · SceneBackdropLayer renders zero nodes when OFF and switches Home/Chat + adaptive scrim cleanly", async () => {
  const app = await open("./sceneBackdrop.fixture.tsx", {
    width: 640,
    height: 360,
    platform: "windows",
  });

  // Default OFF: zero backdrop nodes
  expect(app.layout("id:fixture-scene-backdrop")).toBeNull();
  expect(app.layout("id:scene-backdrop-image")).toBeNull();
  expect(app.layout("id:scene-backdrop-scrim")).toBeNull();

  // Enable with both Home & Chat images
  await app.press("id:btn-enable-both");
  await app.waitUntil(() => app.layout("id:fixture-scene-backdrop") !== null);
  expect(app.accessibility("id:fixture-scene-backdrop")?.value).toBe("home:0.68:dark");
  expect(app.accessibility("id:scene-backdrop-scrim")?.value).toBe("rgba(18, 21, 24, 0.68)");

  // Switch to Chat mode & Light theme
  await app.press("id:btn-mode-chat");
  await app.press("id:btn-theme-light");
  await app.waitUntil(() => app.accessibility("id:fixture-scene-backdrop")?.value === "chat:0.68:light");
  expect(app.accessibility("id:scene-backdrop-scrim")?.value).toBe("rgba(244, 246, 248, 0.68)");

  // Home-only image falls back cleanly in Chat mode and updates scrim opacity
  await app.press("id:btn-enable-home-only");
  await app.press("id:btn-theme-dark");
  await app.waitUntil(() => app.accessibility("id:fixture-scene-backdrop")?.value === "chat:0.5:dark");
  expect(app.accessibility("id:scene-backdrop-scrim")?.value).toBe("rgba(18, 21, 24, 0.5)");

  await app.press("id:btn-scrim-85");
  await app.waitUntil(() => app.accessibility("id:fixture-scene-backdrop")?.value === "chat:0.85:dark");
  expect(app.accessibility("id:scene-backdrop-scrim")?.value).toBe("rgba(18, 21, 24, 0.85)");

  // Disable immediately unmounts all backdrop nodes (solid canvas restored)
  await app.press("id:btn-disable");
  await app.waitUntil(() => app.layout("id:fixture-scene-backdrop") === null);
  expect(app.layout("id:scene-backdrop-image")).toBeNull();
  expect(app.layout("id:scene-backdrop-scrim")).toBeNull();
});

test("C-251 · Settings → Appearance toggles Scene Backdrop OFF → ON (auto preset) → preset/scrim → OFF", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1200,
    height: 980,
    platform: "windows",
  });

  // Default OFF in demo/fresh install: no backdrop layer in ChatView
  expect(app.layout("id:scene-backdrop-layer")).toBeNull();

  await app.press("id:topbar-settings-btn");
  await app.waitUntil(() => app.layout("id:settings-tab-guardrails") !== null);
  await app.press("id:settings-tab-guardrails");
  await app.waitUntil(() => app.layout("id:settings-row-scene-backdrop") !== null);
  expect(app.layout("id:settings-scene-backdrop-controls")).toBeNull();

  // Enable -> controls appear & first ambient preset activates immediately
  await app.press("id:settings-scene-backdrop-on");
  await app.waitUntil(() => app.layout("id:settings-scene-backdrop-controls") !== null);
  await app.waitUntil(() => app.layout("id:scene-backdrop-layer") !== null);

  // Switch preset to Contour Field & adjust scrim to 85%
  await app.press("id:settings-scene-backdrop-preset-contour");
  await app.press("id:settings-scene-backdrop-scrim-preset-85");
  await app.waitUntil(() =>
    (app.accessibility("id:scene-backdrop-layer")?.value ?? "").includes(":0.85:"),
  );

  // Disable -> controls hide & backdrop layer unmounts cleanly
  await app.press("id:settings-scene-backdrop-off");
  await app.waitUntil(() => app.layout("id:settings-scene-backdrop-controls") === null);
  await app.waitUntil(() => app.layout("id:scene-backdrop-layer") === null);
});
