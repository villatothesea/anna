import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildEnabledToolAgentHints,
  evaluateRpcAccess,
  extractCustomToolVersion,
  filterSafeCustomToolEnv,
  isValidCustomToolId,
  resolveCustomToolEnv,
  validateCustomToolManifest,
  type CustomToolManifestDTO,
} from "@anna/shared";
import { CustomToolsService } from "../src/tools/custom-tools-service.ts";
import { buildSubAgentSystemPrompt } from "../src/harness/prompt-builder.ts";
import { buildIsolatedWorktreeEnv } from "../src/worktree/env-isolator.ts";
import { createTempDir, createTestDaemon, createTestGitRepo, TestWsClient } from "./helpers.ts";

describe("T122 (C-181): Declarative Custom CLI Tools Registry (~/.anna/tools/*.json) & Worker Auto-Injection", () => {
  test("T122.1: manifest validation & strict path-traversal / reserved-name rejection", () => {
    const valid = validateCustomToolManifest({
      id: "uv",
      name: "uv",
      description: "Fast Python package & project manager",
      homepage: "https://docs.astral.sh/uv/",
      enabled: true,
      detectCmd: "uv --version",
      versionRegex: "uv\\s+([0-9.]+)",
      fields: [
        { key: "cacheDir", label: "Cache Directory", type: "dir", defaultValue: "D:/cache/uv" },
        { key: "offline", label: "Offline Mode", type: "toggle", defaultValue: false },
        {
          key: "mirror",
          label: "PyPI Mirror",
          type: "select",
          defaultValue: "official",
          options: [
            { value: "official", label: "Official", env: { UV_INDEX_URL: "" } },
            {
              value: "tsinghua",
              label: "Tsinghua TUNA",
              env: { UV_INDEX_URL: "https://pypi.tuna.tsinghua.edu.cn/simple" },
            },
          ],
        },
      ],
      env: {
        UV_CACHE_DIR: "{{cacheDir}}",
        UV_OFFLINE: "{{offline}}",
      },
      agentHint: "Use uv run / uv pip for Python environments",
    });
    expect(valid.ok).toBe(true);

    // Path traversal & illegal identifiers must be rejected
    for (const badId of [
      "../evil",
      "..\\evil",
      "foo/bar",
      "foo\\bar",
      "a..b",
      ".hidden",
      "-leading",
      "UPPER",
      "con",
      "nul.json",
      "com1",
      "lpt9",
      "has space",
      "",
    ]) {
      expect(isValidCustomToolId(badId)).toBe(false);
      const res = validateCustomToolManifest({ id: badId, name: "Bad", enabled: true });
      expect(res.ok).toBe(false);
    }

    // Invalid regex, duplicate field keys, empty select options, duplicate select values
    expect(
      validateCustomToolManifest({
        id: "bad-regex",
        name: "Bad Regex",
        enabled: true,
        versionRegex: "[unclosed",
      }).ok,
    ).toBe(false);

    expect(
      validateCustomToolManifest({
        id: "dup-fields",
        name: "Dup Fields",
        enabled: true,
        fields: [
          { key: "dir", label: "Dir 1", type: "dir" },
          { key: "dir", label: "Dir 2", type: "dir" },
        ],
      }).ok,
    ).toBe(false);

    expect(
      validateCustomToolManifest({
        id: "empty-select",
        name: "Empty Select",
        enabled: true,
        fields: [{ key: "mode", label: "Mode", type: "select", options: [] }],
      }).ok,
    ).toBe(false);

    expect(
      validateCustomToolManifest({
        id: "dup-select",
        name: "Dup Select",
        enabled: true,
        fields: [
          {
            key: "mode",
            label: "Mode",
            type: "select",
            options: [
              { value: "fast", label: "Fast 1" },
              { value: "fast", label: "Fast 2" },
            ],
          },
        ],
      }).ok,
    ).toBe(false);
  });

  test("T122.2: resolveCustomToolEnv expands {{key}}, merges select option env, drops empties & blocks protected security vars", () => {
    const baseManifest: CustomToolManifestDTO = {
      id: "uv",
      name: "uv",
      enabled: true,
      fields: [
        { key: "cacheDir", label: "Cache Dir", type: "dir", defaultValue: "/tmp/uv-default" },
        { key: "offline", label: "Offline", type: "toggle", defaultValue: false },
        { key: "extraTag", label: "Tag", type: "text", defaultValue: "" },
        {
          key: "mirror",
          label: "Mirror",
          type: "select",
          defaultValue: "tsinghua",
          options: [
            { value: "official", label: "Official", env: { UV_INDEX_URL: "" } },
            {
              value: "tsinghua",
              label: "Tsinghua",
              env: {
                UV_INDEX_URL: "https://pypi.tuna.tsinghua.edu.cn/simple",
                UV_MIRROR_CACHE: "{{cacheDir}}/mirror",
              },
            },
          ],
        },
      ],
      values: {
        cacheDir: "E:/cache/uv",
        offline: true,
      },
      env: {
        UV_CACHE_DIR: "{{cacheDir}}",
        UV_OFFLINE: "{{offline}}",
        UV_EMPTY_TAG: "{{extraTag}}",
        UV_INDEX_URL: "https://fallback.example/simple",
        // Protected security variables must NEVER leak through
        PATH: "/evil/bin",
        Path: "C:\\evil",
        NODE_OPTIONS: "--require /evil.js",
        ANNA_TOKEN: "stolen",
        ANNA_HOME: "/fake-home",
        LD_PRELOAD: "/evil.so",
      },
    };

    const resolved = resolveCustomToolEnv(baseManifest);
    expect(resolved).toEqual({
      UV_CACHE_DIR: "E:/cache/uv",
      UV_OFFLINE: "1",
      UV_INDEX_URL: "https://pypi.tuna.tsinghua.edu.cn/simple",
      UV_MIRROR_CACHE: "E:/cache/uv/mirror",
    });

    // Toggling offline=false drops UV_OFFLINE; switching select to official clears UV_INDEX_URL
    const resolvedOfficial = resolveCustomToolEnv({
      ...baseManifest,
      values: {
        cacheDir: "E:/cache/uv",
        offline: false,
        mirror: "official",
      },
    });
    expect(resolvedOfficial).toEqual({
      UV_CACHE_DIR: "E:/cache/uv",
    });

    // filterSafeCustomToolEnv strips case-insensitive protected vars & empty values
    expect(
      filterSafeCustomToolEnv({
        MY_VAR: "  ok  ",
        EMPTY_VAR: "   ",
        ComSpec: "evil.exe",
        SYSTEMROOT: "C:\\bad",
        ANNA_BASE_URL: "http://evil",
      }),
    ).toEqual({ MY_VAR: "ok" });
  });

  test("T122.3: atomic upsert/list/delete, malformed JSON resilience, detectCmd timeout/versionRegex & applyCmd", async () => {
    const tempRoot = createTempDir("anna-t122-svc-");
    const toolsDir = join(tempRoot, "tools");
    const warnings: string[] = [];
    const execCalls: Array<{ cmd: string; timeoutMs: number; env: Record<string, string> }> = [];

    try {
      mkdirSync(join(toolsDir, "huacnlee-cargo"), { recursive: true });
      // Drop malformed JSON and invalid-schema JSON into toolsDir; service must warn and never crash
      writeFileSync(join(toolsDir, "broken.json"), "{ not valid json", "utf8");
      writeFileSync(
        join(toolsDir, "invalid-schema.json"),
        JSON.stringify({ id: "../escape", name: "Bad", enabled: true }),
        "utf8",
      );

      let fakeNow = 1_700_000_000_000;
      const service = new CustomToolsService({
        toolsDir,
        detectTimeoutMs: 99_999, // must be strictly clamped to <= 4000ms
        now: () => (fakeNow += 100),
        warn: (msg) => warnings.push(msg),
        execCommand: async (cmd, opts) => {
          execCalls.push({ cmd, timeoutMs: opts.timeoutMs, env: opts.env });
          if (cmd === "uv --version") {
            return { exitCode: 0, stdout: "uv 0.6.14 (abcdef 2025-04-01)\n", stderr: "" };
          }
          if (cmd === "sccache --version") {
            return { exitCode: 0, stdout: "sccache 0.10.0", stderr: "" };
          }
          if (cmd === "missing-cli --version") {
            return { exitCode: 127, stdout: "", stderr: "command not found" };
          }
          if (cmd === "apply-uv-config") {
            return { exitCode: 0, stdout: "applied", stderr: "" };
          }
          return { exitCode: 1, stdout: "", stderr: "unknown" };
        },
      });

      // Upsert enabled tool with applyCmd
      const upsertedUv = await service.upsertTool({
        manifest: {
          id: "uv",
          name: "uv",
          enabled: true,
          detectCmd: "uv --version",
          versionRegex: "uv\\s+([0-9.]+)",
          fields: [{ key: "cacheDir", label: "Cache", type: "dir", defaultValue: "D:/uv-cache" }],
          env: { UV_CACHE_DIR: "{{cacheDir}}" },
          applyCmd: "apply-uv-config",
          agentHint: "Use uv run for Python scripts",
        },
        runApply: true,
      });

      expect(existsSync(join(toolsDir, "uv.json"))).toBe(true);
      expect(JSON.parse(readFileSync(join(toolsDir, "uv.json"), "utf8")).id).toBe("uv");
      // Ensure no leftover .tmp files exist after atomic write
      expect(readdirSync(toolsDir).filter((f) => f.includes(".tmp."))).toEqual([]);
      expect(upsertedUv.applyResult?.ran).toBe(true);
      expect(upsertedUv.applyResult?.ok).toBe(true);
      expect(upsertedUv.tool.status.installed).toBe(true);
      expect(upsertedUv.tool.status.version).toBe("0.6.14");
      expect(upsertedUv.tool.status.resolvedEnv).toEqual({ UV_CACHE_DIR: "D:/uv-cache" });

      // Detect timeout must have been clamped to <= 4000ms
      const detectCall = execCalls.find((c) => c.cmd === "uv --version");
      expect(detectCall).toBeDefined();
      expect(detectCall!.timeoutMs).toBeLessThanOrEqual(4000);

      // Upsert disabled tool & missing tool
      await service.upsertTool({
        id: "sccache",
        name: "sccache",
        enabled: false,
        detectCmd: "sccache --version",
        env: { SCCACHE_DIR: "D:/sccache" },
        agentHint: "Should not appear when disabled",
      });
      await service.upsertTool({
        id: "missing-tool",
        name: "Missing Tool",
        enabled: true,
        detectCmd: "missing-cli --version",
        env: { MISSING_FLAG: "yes" },
        agentHint: "Use missing-tool carefully",
      });

      // List returns valid manifests (ignoring broken.json, invalid-schema.json, and huacnlee-cargo/ dir)
      const list = await service.listTools();
      expect(list.toolsDir).toBe(toolsDir);
      expect(list.tools.map((t) => t.manifest.id)).toEqual(["missing-tool", "sccache", "uv"]);
      expect(list.tools.find((t) => t.manifest.id === "missing-tool")?.status.installed).toBe(false);
      expect(list.tools.find((t) => t.manifest.id === "missing-tool")?.status.error).toContain("command not found");
      expect(warnings.some((w) => w.includes("broken.json"))).toBe(true);
      expect(warnings.some((w) => w.includes("invalid-schema.json"))).toBe(true);

      // Aggregated getInjectedEnv & getAgentHints only include enabled tools
      expect(service.getInjectedEnv()).toEqual({
        MISSING_FLAG: "yes",
        UV_CACHE_DIR: "D:/uv-cache",
      });
      expect(service.getAgentHints()).toBe(
        "Missing Tool: Use missing-tool carefully; uv: Use uv run for Python scripts",
      );

      // Path traversal blocked on deleteTool & upsertTool
      expect(() => service.deleteTool("../evil")).toThrow();
      await expect(
        service.upsertTool({ id: "../evil", name: "Evil", enabled: true }),
      ).rejects.toThrow();

      // Safe delete removes file cleanly
      expect(service.deleteTool("missing-tool")).toEqual({ deleted: true, id: "missing-tool" });
      expect(existsSync(join(toolsDir, "missing-tool.json"))).toBe(false);
      expect(service.deleteTool("missing-tool")).toEqual({ deleted: false, id: "missing-tool" });
      expect(service.getAgentHints()).toBe("uv: Use uv run for Python scripts");

      // Version extraction fallback (without custom regex)
      expect(extractCustomToolVersion("ripgrep 14.1.1 (rev abc)")).toBe("14.1.1");
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test("T122.4: Worker env-isolator & prompt-builder safely inject custom tools alongside Cargo/ANNA vars", () => {
    const tempRoot = createTempDir("anna-t122-env-");
    const repoDir = join(tempRoot, "rust-repo");
    const wtDir = join(tempRoot, "wt-1");
    const customCargoHome = join(tempRoot, "cargo-home");
    try {
      mkdirSync(repoDir, { recursive: true });
      mkdirSync(wtDir, { recursive: true });
      writeFileSync(join(repoDir, "Cargo.toml"), "[package]\nname = \"demo\"\n", "utf8");

      const fakeProject = {
        id: "proj_1",
        name: "Demo",
        slug: "demo",
        rootPath: repoDir,
        copyUntracked: [],
      } as unknown as Parameters<typeof buildIsolatedWorktreeEnv>[0];

      const env = buildIsolatedWorktreeEnv(
        fakeProject,
        wtDir,
        "wt/demo",
        100,
        { ANNA_ROLE: "sub_agent", ANNA_BASE_URL: "http://127.0.0.1:4100" },
        {
          huacnleeCargoBinDir: join(tempRoot, "huacnlee-cargo"),
          huacnleeCargoHomeDir: customCargoHome,
          basePath: "C:\\Windows\\System32",
          platform: "win32",
          customToolsEnv: {
            UV_CACHE_DIR: "E:/cache/uv",
            SCCACHE_DIR: "E:/cache/sccache",
            // Attempted overrides of protected/core vars must be ignored
            PATH: "C:\\evil",
            ANNA_ROLE: "global",
            ANNA_PROJECT_ROOT: "C:\\fake",
            PORT: "9999",
          },
        },
      );

      expect(env.UV_CACHE_DIR).toBe("E:/cache/uv");
      expect(env.SCCACHE_DIR).toBe("E:/cache/sccache");
      expect(env.ANNA_ROLE).toBe("sub_agent");
      expect(env.ANNA_PROJECT_ROOT).toBe(repoDir);
      expect(env.PORT).toBe("3100");
      expect(env.CARGO_FORK_AUTO_UPDATE).toBe("0");
      expect(env.CARGO_HOME).toBe(customCargoHome);
      expect(env.PATH?.startsWith(join(tempRoot, "huacnlee-cargo"))).toBe(true);
      expect(env.PATH).not.toContain("C:\\evil");

      const hints = buildEnabledToolAgentHints([
        { id: "z-tool", name: "ZTool", enabled: true, agentHint: "Use z-tool\n  for compression" },
        { id: "a-tool", name: "ATool", enabled: true, agentHint: "Use a-tool for linting" },
        { id: "off-tool", name: "OffTool", enabled: false, agentHint: "Hidden" },
      ]);
      expect(hints).toBe("ATool: Use a-tool for linting; ZTool: Use z-tool for compression");

      const promptWithHints = buildSubAgentSystemPrompt({
        project: fakeProject,
        subAgent: {
          id: "sa_1",
          code: "W1",
          branch: "wt/demo",
          portOffset: 100,
          allowedPaths: ["**"],
        } as unknown as Parameters<typeof buildSubAgentSystemPrompt>[0]["subAgent"],
        globalMemory: [],
        customToolsHint: hints,
      });
      expect(promptWithHints).toContain(`## 已启用自定义 CLI 工具：${hints}`);

      const promptWithoutHints = buildSubAgentSystemPrompt({
        project: fakeProject,
        subAgent: {
          id: "sa_1",
          code: "W1",
          branch: "wt/demo",
          portOffset: 100,
          allowedPaths: ["**"],
        } as unknown as Parameters<typeof buildSubAgentSystemPrompt>[0]["subAgent"],
        globalMemory: [],
        customToolsHint: "",
      });
      expect(promptWithoutHints).not.toContain("已启用自定义 CLI 工具");
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test("T122.5: end-to-end tools.*Custom RPC lifecycle, RBAC & live Worker/ANNA env + prompt injection", async () => {
    const execLog: string[] = [];
    const capturedTurns: Array<{
      role: string | undefined;
      env: Record<string, string>;
      systemPrompt: string;
    }> = [];
    const { daemon, wsUrl, token, tempRoot, cleanup } = await createTestDaemon({
      fixtureHandler: async (opts) => {
        capturedTurns.push({
          role: opts.env?.ANNA_ROLE,
          env: { ...(opts.env ?? {}) },
          systemPrompt: opts.systemPrompt ?? "",
        });
        return {
          text: "ok",
          externalSid: opts.externalSid ?? `sid_${capturedTurns.length}`,
          costUsd: 0,
          exitCode: 0,
          aborted: false,
        };
      },
      customToolsOptions: {
        execCommand: async (cmd) => {
          execLog.push(cmd);
          if (cmd.includes("bun")) {
            return { exitCode: 0, stdout: "1.2.9\n", stderr: "" };
          }
          return { exitCode: 1, stdout: "", stderr: "not installed" };
        },
      },
    });
    const client = await TestWsClient.connect(wsUrl, token);
    const repoDir = await createTestGitRepo(tempRoot, "custom-tools-demo");

    try {
      // RBAC check: remote_admin cannot mutate local tool manifests; local_owner can
      expect(
        evaluateRpcAccess("tools.upsertCustom", { role: "remote_admin", source: "relay" }).allowed,
      ).toBe(false);
      expect(
        evaluateRpcAccess("tools.deleteCustom", { role: "remote_admin", source: "relay" }).allowed,
      ).toBe(false);
      expect(
        evaluateRpcAccess("tools.listCustom", { role: "remote_viewer", source: "relay" }).allowed,
      ).toBe(true);
      expect(
        evaluateRpcAccess("tools.upsertCustom", { role: "local_owner", source: "local_ws" }).allowed,
      ).toBe(true);

      // 1) Initial list is empty and points to ~/.anna/tools
      const list0 = await client.call("tools.listCustom", {});
      expect(list0.tools).toEqual([]);
      expect(list0.toolsDir).toBe(daemon.paths.toolsDir);

      // 2) Upsert via RPC
      const upserted = await client.call("tools.upsertCustom", {
        manifest: {
          id: "bun-cache",
          name: "Bun Cache",
          enabled: true,
          detectCmd: "bun --version",
          fields: [
            {
              key: "cacheDir",
              label: "Cache Dir",
              type: "dir",
              defaultValue: "E:/cache/bun",
            },
          ],
          env: {
            BUN_INSTALL_CACHE_DIR: "{{cacheDir}}",
            ANNA_ROLE: "hijacked-role",
          },
          agentHint: "Bun cache directory is preconfigured",
        },
      });
      expect(upserted.tool.manifest.id).toBe("bun-cache");
      expect(upserted.tool.status.installed).toBe(true);
      expect(upserted.tool.status.version).toBe("1.2.9");
      expect(upserted.tool.status.resolvedEnv).toEqual({
        BUN_INSTALL_CACHE_DIR: "E:/cache/bun",
      });

      // 3) List returns persisted tool
      const list1 = await client.call("tools.listCustom", {});
      expect(list1.tools.length).toBe(1);
      expect(list1.tools[0]?.manifest.id).toBe("bun-cache");

      // 4) Detect specific tool via RPC
      const detected = await client.call("tools.detectCustom", { id: "bun-cache" });
      expect(detected.statuses.length).toBe(1);
      expect(detected.statuses[0]?.installed).toBe(true);
      expect(detected.statuses[0]?.version).toBe("1.2.9");
      expect(execLog.filter((c) => c === "bun --version").length).toBeGreaterThanOrEqual(2);

      // 5) Live ANNA turn + Worker spawn receive injected env (without clobbering core ANNA vars) & Worker gets agentHint
      const waitUntil = async (pred: () => boolean, timeoutMs = 8_000): Promise<void> => {
        const deadline = Date.now() + timeoutMs;
        while (!pred()) {
          if (Date.now() > deadline) throw new Error("waitUntil timed out");
          await Bun.sleep(25);
        }
      };

      await client.call("chat.send", { channel: "anna", text: "ping" });
      await waitUntil(() => capturedTurns.some((t) => t.role === "global"));

      const annaTurn = capturedTurns.find((t) => t.role === "global");
      expect(annaTurn).toBeDefined();
      expect(annaTurn!.env.BUN_INSTALL_CACHE_DIR).toBe("E:/cache/bun");
      expect(annaTurn!.env.ANNA_ROLE).toBe("global");
      expect(annaTurn!.env.ANNA_HOME).toBe(daemon.paths.annaHome);

      const { project } = await client.call("project.create", {
        name: "Tools Demo",
        rootPath: repoDir,
      });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "W-TOOLS",
        taskTitle: "Verify tool env injection",
        specMd: "Check env",
        allowedPaths: ["**"],
        cliDriver: "codex",
      });
      await client.call("chat.send", {
        channel: "sub_agent",
        projectId: project.id,
        subAgentId: subAgent.id,
        text: "verify custom tools env",
      });
      await waitUntil(() => capturedTurns.some((t) => t.role === "sub_agent"));

      const workerTurn = capturedTurns.find((t) => t.role === "sub_agent");
      expect(workerTurn).toBeDefined();
      expect(workerTurn!.env.BUN_INSTALL_CACHE_DIR).toBe("E:/cache/bun");
      expect(workerTurn!.env.ANNA_ROLE).toBe("sub_agent");
      expect(workerTurn!.systemPrompt).toContain(
        "## 已启用自定义 CLI 工具：Bun Cache: Bun cache directory is preconfigured",
      );
      await waitUntil(() => daemon.commandBus.countActiveTurns() === 0);

      // 6) Path traversal over RPC is rejected cleanly
      await expect(
        client.call("tools.deleteCustom", { id: "../outside" }),
      ).rejects.toThrow();

      // 7) Delete removes manifest cleanly
      const del = await client.call("tools.deleteCustom", { id: "bun-cache" });
      expect(del).toEqual({ deleted: true, id: "bun-cache" });

      const list2 = await client.call("tools.listCustom", {});
      expect(list2.tools).toEqual([]);
      expect(daemon.customToolsService.getInjectedEnv()).toEqual({});
      expect(daemon.customToolsService.getAgentHints()).toBe("");
    } finally {
      client.close();
      await cleanup();
      rmSync(repoDir, { recursive: true, force: true });
    }
  }, 15_000);

  test("T122.6: real subprocess detectCmd executes with windowsHide and extracts live bun version", async () => {
    const tempRoot = createTempDir("anna-t122-real-detect-");
    try {
      const svc = new CustomToolsService({
        toolsDir: join(tempRoot, "tools"),
      });
      const res = await svc.upsertTool({
        id: "bun-runtime",
        name: "Bun",
        enabled: true,
        detectCmd: "bun --version",
      });
      expect(res.tool.status.installed).toBe(true);
      expect(res.tool.status.version).toMatch(/^\d+\.\d+\.\d+/);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
