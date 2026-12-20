import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ACCENTS_THEME_FILE_NAME,
  BUILTIN_ACCENT_THEMES,
  BUILTIN_SURFACE_THEMES,
  THEME_ACCENTS_SCHEMA_URI,
  THEME_SURFACE_SCHEMA_URI,
  type ThemeCatalogSnapshotDTO,
} from "@anna/shared";
import { createTestDaemon, TestWsClient } from "./helpers.ts";

describe("T80: External color token JSON export, live hot-reload watcher & safe fallback", () => {
  test("T80.1: Daemon auto-exports all built-in themes + accents.json and never overwrites user edits", async () => {
    const env = await createTestDaemon();
    try {
      const themesDir = env.daemon.paths.themesDir;
      expect(existsSync(themesDir)).toBe(true);

      // Every built-in surface theme and accents.json is exported cleanly as readable JSON
      for (const surface of BUILTIN_SURFACE_THEMES) {
        const filePath = join(themesDir, `${surface.id}.json`);
        expect(existsSync(filePath)).toBe(true);
        const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
        expect(parsed.$schema).toBe(THEME_SURFACE_SCHEMA_URI);
        expect(parsed.version).toBe(1);
        expect(parsed.id).toBe(surface.id);
        expect(parsed.name).toBe(surface.name);
        const dark = parsed.dark as Record<string, unknown>;
        const light = parsed.light as Record<string, unknown>;
        expect(dark.bgBase).toBe(surface.dark.bgBase);
        expect(typeof dark.bgElevated).toBe("string");
        expect(typeof dark.bgFloatingPane).toBe("string");
        expect(typeof dark.shadowCard).toBe("string");
        expect(typeof dark.shadowModal).toBe("string");
        expect(light.bgBase).toBe(surface.light.bgBase);
        expect(typeof light.bgFloatingPane).toBe("string");
        expect(typeof light.shadowPopover).toBe("string");
      }

      const accentsPath = join(themesDir, ACCENTS_THEME_FILE_NAME);
      expect(existsSync(accentsPath)).toBe(true);
      const parsedAccents = JSON.parse(readFileSync(accentsPath, "utf8")) as {
        $schema: string;
        kind: string;
        accents: Array<{ id: string; nameZh?: string }>;
      };
      expect(parsedAccents.$schema).toBe(THEME_ACCENTS_SCHEMA_URI);
      expect(parsedAccents.kind).toBe("accents");
      expect(parsedAccents.accents.length).toBe(BUILTIN_ACCENT_THEMES.length);
      for (const acc of parsedAccents.accents) {
        expect(acc.nameZh).toBeUndefined();
      }

      // Modify forest.json and verify ensureBuiltinThemesExported preserves user changes
      const forestPath = join(themesDir, "forest.json");
      const forestJson = JSON.parse(readFileSync(forestPath, "utf8")) as {
        dark: Record<string, string>;
      };
      forestJson.dark.bgBase = "#1A2230";
      writeFileSync(forestPath, JSON.stringify(forestJson, null, 2), "utf8");

      const exportedAgain = env.daemon.themeService.ensureBuiltinThemesExported();
      expect(exportedAgain.exportedFiles).toEqual([]);
      const stillCustom = JSON.parse(readFileSync(forestPath, "utf8")) as {
        dark: Record<string, string>;
      };
      expect(stillCustom.dark.bgBase).toBe("#1A2230");
    } finally {
      await env.cleanup();
    }
  }, 20_000);

  test("T80.2: Editing JSON, adding custom theme, and malformed JSON hot-reload via watcher + theme.* RPCs", async () => {
    const env = await createTestDaemon();
    const openedCommands: string[][] = [];
    env.daemon.fsService.setOpenPathExecutor((argv) => {
      openedCommands.push(argv);
    });

    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const themesDir = env.daemon.paths.themesDir;

      // 1. theme.list returns built-in catalog with zero errors
      const initial = await client.call("theme.list", {});
      expect(initial.themesDir).toBe(themesDir);
      expect(initial.surfaces.length).toBe(BUILTIN_SURFACE_THEMES.length);
      expect(initial.accents.length).toBe(BUILTIN_ACCENT_THEMES.length);
      expect(initial.errors).toEqual([]);

      // 2. theme.openDir invokes OS open executor headlessly on themesDir
      const openRes = await client.call("theme.openDir", {});
      expect(openRes.opened).toBe(true);
      expect(openRes.path).toBe(themesDir);
      expect(openedCommands.length).toBe(1);
      expect(openedCommands[0]!.join(" ")).toContain(themesDir);

      // 3. Add a brand-new custom theme JSON file -> fs.watch pushes transient `theme.catalogUpdated`
      const customPath = join(themesDir, "tokyo-night.json");
      const watchEventPromise = client.waitForEvent(
        (ev) =>
          ev.type === "theme.catalogUpdated" &&
          (ev.payload as ThemeCatalogSnapshotDTO).surfaces.some((s) => s.id === "tokyo-night"),
        5_000,
      );
      writeFileSync(
        customPath,
        JSON.stringify(
          {
            $schema: THEME_SURFACE_SCHEMA_URI,
            version: 1,
            id: "tokyo-night",
            name: "Tokyo Night",
            names: { zh: "东京夜色", ja: "東京ナイト" },
            descriptions: { zh: "深邃霓虹夜色" },
            extends: "stone",
            dark: {
              bgBase: "#1A1B26",
              bgSidebar: "#16161E",
              bgFloatingPane: "#1F2335",
              textPrimary: "#C0CAF5",
            },
            light: {
              bgBase: "#D5D6DB",
              bgFloatingPane: "#E1E2E7",
              textPrimary: "#343B58",
            },
          },
          null,
          2,
        ),
        "utf8",
      );

      const watchEv = await watchEventPromise;
      expect(watchEv.transient).toBe(true);
      const pushedCatalog = watchEv.payload as ThemeCatalogSnapshotDTO;
      const tokyo = pushedCatalog.surfaces.find((s) => s.id === "tokyo-night");
      expect(tokyo).toBeDefined();
      expect(tokyo?.source).toBe("custom");
      expect(tokyo?.names).toEqual({ zh: "东京夜色", ja: "東京ナイト" });
      expect(tokyo?.descriptions).toEqual({ zh: "深邃霓虹夜色" });
      expect(tokyo?.dark.bgBase).toBe("#1A1B26");
      expect(tokyo?.dark.bgFloatingPane).toBe("#1F2335");
      // Missing tokens cleanly inherited from `extends: "stone"`
      expect(tokyo?.dark.green).toBe("#6CC497");

      // Custom theme ID can be persisted in settings.update
      const savedCustom = await client.call("settings.update", { surfaceTheme: "tokyo-night" });
      expect(savedCustom.settings.surfaceTheme).toBe("tokyo-night");

      // 4. Override built-in forest.json color + add broken.json -> forest updates, broken falls back with clear error
      const forestPath = join(themesDir, "forest.json");
      const forestJson = JSON.parse(readFileSync(forestPath, "utf8")) as {
        dark: Record<string, string>;
      };
      forestJson.dark.bgBase = "#202736";
      writeFileSync(forestPath, JSON.stringify(forestJson, null, 2), "utf8");

      const brokenPath = join(themesDir, "broken.json");
      writeFileSync(brokenPath, "{ not valid json !!!", "utf8");

      const badColorPath = join(themesDir, "bad-color.json");
      writeFileSync(
        badColorPath,
        JSON.stringify({ id: "bad-color", name: "Bad Color", dark: { bgBase: "javascript:alert(1)" } }),
        "utf8",
      );

      const reloaded = await client.call("theme.reload", {});
      const forestOverridden = reloaded.surfaces.find((s) => s.id === "forest");
      expect(forestOverridden?.overridden).toBe(true);
      expect(forestOverridden?.dark.bgBase).toBe("#202736");
      expect(reloaded.surfaces.some((s) => s.id === "bad-color")).toBe(false);
      expect(reloaded.errors.length).toBe(2);
      expect(reloaded.errors.map((e) => e.fileName).sort()).toEqual(["bad-color.json", "broken.json"]);

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);
});
