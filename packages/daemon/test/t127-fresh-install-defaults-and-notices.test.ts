import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AnnaSqlite } from "../src/db/sqlite.ts";
import { SettingsRepo } from "../src/db/repos/settings.repo.ts";

const REPO_ROOT = resolve(import.meta.dir, "../../..");

describe("T127: C-219 fresh-install defaults, existing-user preservation, 0.1.00 version & A-Z THIRD_PARTY_NOTICES parity", () => {
  test("T127.1: fresh SQLite SettingsRepo returns all calibrated fresh-install defaults", () => {
    const sqlite = new AnnaSqlite(":memory:");
    try {
      const repo = new SettingsRepo(sqlite);
      const settings = repo.getFullSettings();
      expect(settings.locale).toBe("en");
      expect(settings.theme).toBe("light");
      expect(settings.surfaceTheme).toBe("stone");
      expect(settings.cornerRadius).toBe(12);
      expect(settings.cornerStyle).toBe("rounded");
      expect(settings.chatRailPosition).toBe("left");
      expect(settings.uiAnimationsEnabled).toBe(true);
      expect(settings.defaultBusySendMode).toBe("steer");
      expect(settings.fileClickAction).toBe("reveal");
      expect(settings.closeWindowAction).toBe("minimize_to_tray");
      expect(settings.userName).toBeUndefined();
      expect(settings.showProcessInChat).toBe(false);
      expect(settings.diffStatDisplay).toBe("card");
    } finally {
      sqlite.close();
    }
  });

  test("T127.2: existing persisted SQLite user settings are preserved untouched across restarts", () => {
    const dir = mkdtempSync(join(tmpdir(), "anna-t127-"));
    const dbPath = join(dir, "anna.sqlite");
    try {
      const sqlite1 = new AnnaSqlite(dbPath);
      const repo1 = new SettingsRepo(sqlite1);
      repo1.updateFullSettings({
        locale: "zh",
        theme: "dark",
        surfaceTheme: "forest",
        cornerRadius: 6,
        chatRailPosition: "right",
        defaultBusySendMode: "queue",
        fileClickAction: "open",
        closeWindowAction: "close_directly",
        userName: "Alice",
        showProcessInChat: true,
        uiAnimationsEnabled: false,
        diffStatDisplay: "hidden",
      });
      sqlite1.close();

      // Reopen existing DB: every persisted preference stays intact
      const sqlite2 = new AnnaSqlite(dbPath);
      const repo2 = new SettingsRepo(sqlite2);
      const loaded = repo2.getFullSettings();
      expect(loaded.locale).toBe("zh");
      expect(loaded.theme).toBe("dark");
      expect(loaded.surfaceTheme).toBe("forest");
      expect(loaded.cornerRadius).toBe(6);
      expect(loaded.chatRailPosition).toBe("right");
      expect(loaded.defaultBusySendMode).toBe("queue");
      expect(loaded.fileClickAction).toBe("open");
      expect(loaded.closeWindowAction).toBe("close_directly");
      expect(loaded.userName).toBe("Alice");
      expect(loaded.showProcessInChat).toBe(true);
      expect(loaded.uiAnimationsEnabled).toBe(false);
      expect(loaded.diffStatDisplay).toBe("hidden");
      sqlite2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("T127.3: apps/desktop/nsh.json (0.1.00), SettingsAboutTab.tsx, and THIRD_PARTY_NOTICES.md are 100% consistent and strictly A-Z sorted", () => {
    const nshJson = JSON.parse(
      readFileSync(join(REPO_ROOT, "apps/desktop/nsh.json"), "utf8"),
    ) as { version?: string; appearance?: string };
    expect(nshJson.version).toBe("0.1.00");
    expect(nshJson.appearance).toBe("light");

    const aboutSrc = readFileSync(
      join(REPO_ROOT, "apps/desktop/src/components/SettingsAboutTab.tsx"),
      "utf8",
    );
    expect(aboutSrc).toContain('export const ANNA_DESKTOP_VERSION = "0.1.00";');

    const noticesBlockMatch = aboutSrc.match(
      /export const OPEN_SOURCE_NOTICES:[^=]*=\s*\[([\s\S]*?)\];/,
    );
    expect(noticesBlockMatch).not.toBeNull();

    const itemRegex = /name:\s*"([^"]+)",\s*\r?\n\s*license:\s*"([^"]+)",/g;
    const aboutItems: Array<{ name: string; license: string }> = [];
    let m: RegExpExecArray | null;
    while ((m = itemRegex.exec(noticesBlockMatch![1]!)) !== null) {
      aboutItems.push({ name: m[1]!, license: m[2]! });
    }
    expect(aboutItems.length).toBe(15);

    const noticesMd = readFileSync(join(REPO_ROOT, "THIRD_PARTY_NOTICES.md"), "utf8");
    expect(noticesMd).toContain("Listed alphabetically by project name (A–Z)");
    expect(noticesMd).toContain("按项目名称首字母顺序排列（A–Z）");

    const mdRegex = /^## (.+?) \(([^()]+)\)$/gm;
    const mdItems: Array<{ name: string; license: string }> = [];
    while ((m = mdRegex.exec(noticesMd)) !== null) {
      mdItems.push({ name: m[1]!.trim(), license: m[2]!.trim() });
    }

    expect(mdItems).toEqual(aboutItems);

    // Must contain all real dependencies/assets/tools and exclude inspiration-only projects
    const names = mdItems.map((i) => i.name);
    for (const req of [
      "Agent Client Protocol SDK (@agentclientprotocol/sdk)",
      "Bun",
      "Capacitor",
      "croner",
      "FastSH (QwinkleTee/fastsh)",
      "Helix Mono",
      "huacnlee/cargo",
      "jsQR",
      "Model Context Protocol SDK (@modelcontextprotocol/sdk)",
      "nsh",
      "parse-diff",
      "React",
      "Solar Icons",
      "SQLite",
      "Zod",
    ]) {
      expect(names).toContain(req);
    }
    for (const excluded of ["eta (0xfe-project/eta)", "huacnlee/noop", "stablyai/orca"]) {
      expect(names).not.toContain(excluded);
      expect(noticesMd).not.toContain(excluded);
    }
    for (let i = 1; i < names.length; i += 1) {
      expect(names[i - 1]!.toLowerCase() < names[i]!.toLowerCase()).toBe(true);
      expect(
        names[i - 1]!.localeCompare(names[i]!, "en", { sensitivity: "base" }),
      ).toBeLessThan(0);
    }
  });
});
