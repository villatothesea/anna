import { describe, expect, test } from "bun:test";
import type { SubAgentDTO } from "@anna/shared";
import type { ProjectRecord } from "../src/db/repos/project.repo.ts";
import { buildSubAgentSystemPrompt } from "../src/harness/prompt-builder.ts";
import { createTestDaemon, TestWsClient } from "./helpers.ts";

describe("T35: cornerStyle persistence & soft-fence sub-agent system prompt", () => {
  test("T35.1: cornerRadius defaults to 12px (rounded), supports 0px sharp & legacy cornerStyle migration across settings.get, settings.update & system.hello", async () => {
    const env = await createTestDaemon();
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);

      const initial = await client.call("settings.get", {});
      expect(initial.settings.cornerRadius).toBe(12);
      expect(initial.settings.cornerStyle).toBe("rounded");

      const toSharp = await client.call("settings.update", { cornerRadius: 0 });
      expect(toSharp.settings.cornerRadius).toBe(0);
      expect(toSharp.settings.cornerStyle).toBe("sharp");

      const toCustom = await client.call("settings.update", { cornerRadius: 12 });
      expect(toCustom.settings.cornerRadius).toBe(12);
      expect(toCustom.settings.cornerStyle).toBe("rounded");

      const reloaded = await client.call("settings.get", {});
      expect(reloaded.settings.cornerRadius).toBe(12);
      expect(reloaded.settings.cornerStyle).toBe("rounded");

      const hello = await client.call("system.hello", {
        clientName: "t35",
        clientVersion: "1",
        lastSeqId: 0,
      });
      expect(hello.snapshot?.settings?.cornerRadius).toBe(12);
      expect(hello.snapshot?.settings?.cornerStyle).toBe("rounded");

      // Legacy cornerStyle updates stay smoothly synchronized with cornerRadius
      const legacySharp = await client.call("settings.update", { cornerStyle: "sharp" });
      expect(legacySharp.settings.cornerRadius).toBe(0);
      expect(legacySharp.settings.cornerStyle).toBe("sharp");

      const legacyRounded = await client.call("settings.update", { cornerStyle: "rounded" });
      expect(legacyRounded.settings.cornerRadius).toBe(12);
      expect(legacyRounded.settings.cornerStyle).toBe("rounded");

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);

  test("T35.2: buildSubAgentSystemPrompt describes allowed_paths as a soft fence and forbids decision cards for path fences", () => {
    const project = {
      id: "proj-soft",
      name: "ANNA",
      rootPath: "E:/Repo/ANNA",
      memoryVersion: 1,
    } as unknown as ProjectRecord;
    const subAgent = {
      code: "WORKER-8",
      branch: "wt/worker-8",
      portOffset: 800,
      allowedPaths: ["apps/desktop/src/**"],
      taskSpecMd: "Implement visual polish",
      taskTitle: "Visual polish",
    } as unknown as SubAgentDTO;

    const prompt = buildSubAgentSystemPrompt({
      project,
      subAgent,
      globalMemory: [],
      projectMemory: [],
      upstreamHandoffs: [],
      userName: "VILLA",
    });

    expect(prompt).toContain("软围栏建议");
    expect(prompt).toContain("优先在建议路径范围内修改代码");
    expect(prompt).toContain("handoff");
    expect(prompt).toContain("不要仅因路径围栏调用 `anna_ask_decision`");
    expect(prompt).not.toContain("请严格仅在允许的路径范围内修改代码");
  });

  test("packaged app icons are synchronized Nord Light (#ECEFF4) 512px PNGs and 14-frame ICO", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const repoRoot = join(import.meta.dir, "..", "..", "..");
    const rootPng = readFileSync(join(repoRoot, "assets", "anna-icon.png"));
    const desktopPng = readFileSync(join(repoRoot, "apps", "desktop", "src", "assets", "anna-icon.png"));
    const ico = readFileSync(join(repoRoot, "assets", "anna-icon.ico"));

    expect(rootPng.equals(desktopPng)).toBe(true);
    expect(rootPng.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(rootPng.readUInt32BE(16)).toBe(512);
    expect(rootPng.readUInt32BE(20)).toBe(512);
    expect(rootPng[25]).toBe(6);

    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    const frameCount = ico.readUInt16LE(4);
    expect(frameCount).toBe(14);
    const sizes: number[] = [];
    for (let i = 0; i < frameCount; i++) {
      const off = 6 + i * 16;
      const w = ico[off] === 0 ? 256 : ico[off]!;
      const imgOffset = ico.readUInt32LE(off + 12);
      expect(ico.subarray(imgOffset, imgOffset + 8).toString("hex")).toBe("89504e470d0a1a0a");
      sizes.push(w);
    }
    expect(sizes).toEqual([16, 20, 24, 28, 30, 32, 36, 40, 42, 48, 56, 64, 128, 256]);
  });
});
