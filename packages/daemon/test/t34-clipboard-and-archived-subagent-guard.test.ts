import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readClipboardImageToPng } from "../src/utils/clipboard-image.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient } from "./helpers.ts";

// Minimal valid 1x1 PNG bytes
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=",
  "base64",
);

describe("T34: clipboard.readImage RPC & archived/missing-worktree sub-agent guard", () => {
  test("T34.1 readClipboardImageToPng returns found:false gracefully on non-Windows platforms", async () => {
    const env = await createTestDaemon();
    try {
      let called = false;
      const res = await readClipboardImageToPng({
        uploadsDir: env.daemon.paths.uploadsDir,
        platform: "darwin",
        runPowerShell: async () => {
          called = true;
          return { exitCode: 0, stdout: "OK", stderr: "" };
        },
      });
      expect(called).toBe(false);
      expect(res.found).toBe(false);
      expect(res.reason).toContain("darwin");
    } finally {
      await env.cleanup();
    }
  });

  test("T34.2 readClipboardImageToPng writes PNG to uploadsDir, serves via authenticated /assets/uploads, and handles EMPTY cleanly", async () => {
    const env = await createTestDaemon();
    try {
      // 1. Windows happy path: PowerShell writes PNG to $env:ANNA_CLIP_OUT
      const ok = await readClipboardImageToPng({
        uploadsDir: env.daemon.paths.uploadsDir,
        httpUrl: env.httpUrl,
        authToken: env.token,
        platform: "win32",
        runPowerShell: async (_script, procEnv) => {
          writeFileSync(procEnv.ANNA_CLIP_OUT!, TINY_PNG);
          return { exitCode: 0, stdout: "OK\r\n", stderr: "" };
        },
      });
      expect(ok.found).toBe(true);
      expect(ok.mimeType).toBe("image/png");
      expect(ok.sizeBytes).toBe(TINY_PNG.byteLength);
      expect(ok.path && existsSync(ok.path)).toBe(true);
      expect(ok.name?.endsWith(".png")).toBe(true);
      expect(ok.previewUrl).toContain("/assets/uploads/");

      // Authenticated preview URL returns exact PNG bytes
      const imgResp = await fetch(ok.previewUrl!);
      expect(imgResp.status).toBe(200);
      expect(imgResp.headers.get("content-type")).toBe("image/png");
      const fetchedBytes = Buffer.from(await imgResp.arrayBuffer());
      expect(fetchedBytes.equals(TINY_PNG)).toBe(true);

      // Unauthenticated request is rejected
      const unauth = await fetch(`${env.httpUrl}/assets/uploads/${encodeURIComponent(ok.name!)}`);
      expect(unauth.status).toBe(401);

      // Path traversal attempt is rejected
      const traversal = await fetch(
        `${env.httpUrl}/assets/uploads/..%2Fdaemon.json?token=${encodeURIComponent(env.token)}`,
      );
      expect(traversal.status).toBe(400);

      // 2. Empty clipboard returns found:false cleanly
      const empty = await readClipboardImageToPng({
        uploadsDir: env.daemon.paths.uploadsDir,
        platform: "win32",
        runPowerShell: async () => ({ exitCode: 0, stdout: "EMPTY\r\n", stderr: "" }),
      });
      expect(empty.found).toBe(false);
    } finally {
      await env.cleanup();
    }
  });

  test("T34.3 clipboard.readImage JSON-RPC method round-trips over WebSocket", async () => {
    const stubPngPath = join(process.cwd(), "clipboard-stub.png");
    const env = await createTestDaemon({
      readClipboardImage: async () => ({
        found: true,
        path: stubPngPath,
        name: "clipboard-stub.png",
        mimeType: "image/png",
        sizeBytes: TINY_PNG.byteLength,
        previewUrl: "http://127.0.0.1:48219/assets/uploads/clipboard-stub.png?token=t",
      }),
    });
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const res = await client.call("clipboard.readImage", {});
      expect(res.found).toBe(true);
      expect(res.name).toBe("clipboard-stub.png");
      expect(res.mimeType).toBe("image/png");
      expect(res.sizeBytes).toBe(TINY_PNG.byteLength);
      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T34.4 merged/ok sub-agent rejects chat.send and runSubAgentTurn with business error and never triggers failed auto-wake", async () => {
    const env = await createTestDaemon();
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const repo = await createTestGitRepo(env.tempRoot, "MergedGuard");
      const { project } = await client.call("project.create", {
        name: "MergedGuard",
        rootPath: repo,
      });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "Merged task",
        autoStart: false,
      });

      // Mark sub-agent as merged / ok and remove its worktree directory (simulating post-merge GC)
      env.daemon.repos.subAgents.update(subAgent.id, { merged: true, status: "ok" });
      rmSync(subAgent.worktreePath, { recursive: true, force: true });
      expect(existsSync(subAgent.worktreePath)).toBe(false);

      // 1. chat.send rejects immediately with friendly Chinese business error (no ENOENT)
      await expect(
        client.call("chat.send", {
          channel: "sub_agent",
          subAgentId: subAgent.id,
          text: "再改一下",
        }),
      ).rejects.toThrow("已合并归档");

      // 2. Direct runSubAgentTurn also rejects before spawn
      await expect(
        env.daemon.commandBus.runSubAgentTurn({
          subAgentId: subAgent.id,
          prompt: "继续执行",
        }),
      ).rejects.toThrow("已合并归档");

      // Status stays "ok" (never flipped to "failed"), and captain queue has no failure auto-wake
      const after = env.daemon.repos.subAgents.getById(subAgent.id)!;
      expect(after.status).toBe("ok");
      expect(env.daemon.repos.chatQueue.list(`project:${project.id}`)).toEqual([]);

      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T34.5 non-merged sub-agent whose worktree directory was deleted rejects before uv_spawn ENOENT", async () => {
    const env = await createTestDaemon();
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const repo = await createTestGitRepo(env.tempRoot, "MissingWtGuard");
      const { project } = await client.call("project.create", {
        name: "MissingWtGuard",
        rootPath: repo,
      });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "Worktree removed externally",
        autoStart: false,
      });

      // Remove worktree externally while status is still "waiting"
      rmSync(subAgent.worktreePath, { recursive: true, force: true });
      expect(existsSync(subAgent.worktreePath)).toBe(false);

      await expect(
        client.call("chat.send", {
          channel: "sub_agent",
          subAgentId: subAgent.id,
          text: "继续跑",
        }),
      ).rejects.toThrow("工作目录已回收或不存在");

      await expect(
        env.daemon.commandBus.runSubAgentTurn({
          subAgentId: subAgent.id,
          prompt: "继续跑",
        }),
      ).rejects.toThrow("工作目录已回收或不存在");

      // Status was never flipped to "failed" and no captain failure auto-wake was queued
      const after = env.daemon.repos.subAgents.getById(subAgent.id)!;
      expect(after.status).not.toBe("failed");
      expect(env.daemon.repos.chatQueue.list(`project:${project.id}`)).toEqual([]);

      await client.close();
    } finally {
      await env.cleanup();
    }
  });
});
