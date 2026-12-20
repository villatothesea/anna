import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  inspectProjectAnnaYaml,
  parseAnnaYaml,
  validateRepoRelativeConfigPath,
} from "../src/worktree/anna-yaml.ts";
import { runWorktreeWarmup } from "../src/worktree/env-isolator.ts";
import {
  ANNA_PROXY_HOP_HEADER,
  extractLocalhostSubdomain,
} from "../src/server/subdomain-proxy.ts";
import {
  parseWin32NetstatListening,
  type PortScannerAdapter,
  type RawListeningSocket,
  type RawProcessInfo,
} from "../src/server/port-inspector.ts";
import { AnnaDaemon } from "../src/daemon.ts";

describe("T95 Wave 1 O-P0-3: anna.yaml, same-port *.localhost proxy & port attribution/safe-kill", () => {
  test("T95.1 anna.yaml parser rejects path traversal, absolute paths, .git internals & unsafe YAML tags", () => {
    const dir = mkdtempSync(join(tmpdir(), "anna-t95-yaml-"));
    try {
      expect(validateRepoRelativeConfigPath(dir, "../escape.env").ok).toBe(false);
      expect(validateRepoRelativeConfigPath(dir, "C:\\Windows\\win.ini").ok).toBe(false);
      expect(validateRepoRelativeConfigPath(dir, "/etc/passwd").ok).toBe(false);
      expect(validateRepoRelativeConfigPath(dir, ".git/config").ok).toBe(false);
      expect(validateRepoRelativeConfigPath(dir, ".env.local").ok).toBe(true);
      expect(validateRepoRelativeConfigPath(dir, "apps/web/.env").ok).toBe(true);

      const badTraversal = parseAnnaYaml(
        `version: 1\nworktree:\n  copyUntracked:\n    - ../../secret.env\n`,
        dir,
      );
      expect(badTraversal.config).toBeNull();
      expect(badTraversal.errors.some((e) => e.includes("traversal"))).toBe(true);

      const badTag = parseAnnaYaml(`version: 1\nverifyCmd: !!js/function "() => {}"\n`, dir);
      expect(badTag.config).toBeNull();
      expect(badTag.errors.some((e) => e.includes("Unsafe YAML tags"))).toBe(true);

      const good = parseAnnaYaml(
        [
          "version: 1",
          'verifyCmd: "bun test"',
          "worktree:",
          "  copyUntracked:",
          "    - .env.custom",
          "  env:",
          "    NODE_ENV: development",
          "services:",
          "  - name: web",
          "    subdomain: myapp-web",
          "    portBase: 5173",
          "    protocol: http",
          "    healthPath: /health",
        ].join("\n"),
        dir,
      );
      expect(good.errors).toEqual([]);
      expect(good.config?.verifyCmd).toBe("bun test");
      expect(good.config?.worktree?.copyUntracked).toEqual([".env.custom"]);
      expect(good.config?.worktree?.env?.NODE_ENV).toBe("development");
      expect(good.config?.services?.[0]?.subdomain).toBe("myapp-web");
      expect(good.config?.services?.[0]?.portBase).toBe(5173);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("T95.2 First-time & changed anna.yaml confirmation gate blocks unapproved execution until approved", async () => {
    const dir = mkdtempSync(join(tmpdir(), "anna-t95-gate-"));
    const projRoot = join(dir, "repo");
    const wtDir = join(dir, "wt");
    mkdirSync(projRoot, { recursive: true });
    mkdirSync(wtDir, { recursive: true });
    const daemon = new AnnaDaemon({
      annaHome: join(dir, "home"),
      host: "127.0.0.1",
      port: 0,
    });
    await daemon.start();
    try {
      writeFileSync(join(projRoot, ".env.custom"), "SECRET_KEY=ok\n", "utf8");
      writeFileSync(
        join(projRoot, "anna.yaml"),
        [
          "version: 1",
          "worktree:",
          "  copyUntracked:",
          "    - .env.custom",
        ].join("\n"),
        "utf8",
      );

      const project = daemon.repos.projects.create({
        name: "YamlProj",
        slug: "yaml-proj",
        rootPath: projRoot,
        defaultBranch: "main",
        integrationBranch: "main",
        color: "#88C0D0",
        logoPath: null,
        orchestratorCli: "claude",
      });

      // 1. First-time: requires confirmation, warmup skips unapproved anna.yaml
      const insp1 = inspectProjectAnnaYaml(projRoot, project.annaYamlApprovedSha256);
      expect(insp1.exists).toBe(true);
      expect(insp1.approved).toBe(false);
      expect(insp1.requiresConfirmation).toBe(true);

      const warmupUnapproved = await runWorktreeWarmup(project, wtDir, "wt/test", 100);
      expect(warmupUnapproved.annaYamlApplied).toBe(false);
      expect(warmupUnapproved.annaYamlRequiresConfirmation).toBe(true);
      expect(existsSync(join(wtDir, ".env.custom"))).toBe(false);

      // 2. Approve via RPC with matching SHA-256
      const approveRes = await daemon.rpcRouter.dispatchRaw(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "project.approveAnnaYaml",
          params: { projectId: project.id, sha256: insp1.sha256 },
        }),
        { clientId: "local-1", principal: { role: "local_owner", source: "local_ws" } },
      );
      expect("result" in approveRes).toBe(true);
      if ("result" in approveRes) {
        expect((approveRes.result as { approved: boolean }).approved).toBe(true);
      }

      const refreshedProject = daemon.repos.projects.getById(project.id)!;
      const warmupApproved = await runWorktreeWarmup(refreshedProject, wtDir, "wt/test", 100);
      expect(warmupApproved.annaYamlApplied).toBe(true);
      expect(existsSync(join(wtDir, ".env.custom"))).toBe(true);
      expect(readFileSync(join(wtDir, ".env.custom"), "utf8")).toBe("SECRET_KEY=ok\n");

      // 3. Modifying anna.yaml invalidates approval -> requires re-confirmation!
      writeFileSync(
        join(projRoot, "anna.yaml"),
        [
          "version: 1",
          'verifyCmd: "bun test"',
          "worktree:",
          "  copyUntracked:",
          "    - .env.custom",
        ].join("\n"),
        "utf8",
      );
      const inspChanged = inspectProjectAnnaYaml(projRoot, refreshedProject.annaYamlApprovedSha256);
      expect(inspChanged.approved).toBe(false);
      expect(inspChanged.requiresConfirmation).toBe(true);
      expect(inspChanged.hasExecutableCommands).toBe(true);

      // Approving with stale SHA-256 must fail with CONFLICT
      const staleApprove = await daemon.rpcRouter.dispatchRaw(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "project.approveAnnaYaml",
          params: { projectId: project.id, sha256: insp1.sha256 },
        }),
        { clientId: "local-1", principal: { role: "local_owner", source: "local_ws" } },
      );
      expect("error" in staleApprove).toBe(true);
    } finally {
      await daemon.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("T95.3 Same-port *.localhost reverse proxy forwards HTTP & WebSocket and blocks loops/LAN", async () => {
    expect(extractLocalhostSubdomain("fe-app.localhost:48219")).toBe("fe-app");
    expect(extractLocalhostSubdomain("api.fe-app.localhost:48219")).toBe("api.fe-app");
    expect(extractLocalhostSubdomain("localhost:48219")).toBeNull();
    expect(extractLocalhostSubdomain("127.0.0.1:48219")).toBeNull();

    // Start a real local mock dev server supporting both HTTP and WebSocket echo
    const upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req, server) {
        const url = new URL(req.url);
        if (url.pathname === "/hmr" && server.upgrade(req)) {
          return undefined;
        }
        return Response.json({
          ok: true,
          path: url.pathname,
          query: url.searchParams.get("v"),
          forwardedHost: req.headers.get("x-forwarded-host"),
          method: req.method,
        });
      },
      websocket: {
        message(ws, msg) {
          ws.send(`echo:${String(msg)}`);
        },
      },
    });

    const dir = mkdtempSync(join(tmpdir(), "anna-t95-proxy-"));
    let fakeClientIp = "127.0.0.1";
    const daemon = new AnnaDaemon({
      annaHome: join(dir, "home"),
      host: "127.0.0.1",
      port: 0,
      resolveRequestIp: () => fakeClientIp,
    });
    const info = await daemon.start();
    try {
      const route = daemon.proxyRegistry.register({
        subdomain: "demo-w1",
        targetPort: upstream.port!,
        serviceName: "vite",
      });
      expect(route.url).toBe(`http://demo-w1.localhost:${info.port}`);

      // 1. HTTP proxy forwarding via Host: demo-w1.localhost:<port>
      const httpRes = await fetch(`http://127.0.0.1:${info.port}/hello?v=42`, {
        headers: { Host: `demo-w1.localhost:${info.port}` },
      });
      expect(httpRes.status).toBe(200);
      expect(httpRes.headers.get("x-anna-proxy-target")).toBe(`127.0.0.1:${upstream.port}`);
      const json = (await httpRes.json()) as { ok: boolean; path: string; query: string; forwardedHost: string };
      expect(json.ok).toBe(true);
      expect(json.path).toBe("/hello");
      expect(json.query).toBe("42");
      expect(json.forwardedHost).toContain("demo-w1.localhost");

      // 2. Proxy loop header returns 508 Loop Detected
      const loopRes = await fetch(`http://127.0.0.1:${info.port}/hello`, {
        headers: {
          Host: `demo-w1.localhost:${info.port}`,
          [ANNA_PROXY_HOP_HEADER]: "1",
        },
      });
      expect(loopRes.status).toBe(508);

      // 3. Unknown subdomain returns 404 with activeRoutes listing
      const notFoundRes = await fetch(`http://127.0.0.1:${info.port}/`, {
        headers: { Host: `unknown-sub.localhost:${info.port}` },
      });
      expect(notFoundRes.status).toBe(404);
      const nfJson = (await notFoundRes.json()) as { code: string; activeRoutes: Array<{ subdomain: string }> };
      expect(nfJson.code).toBe("PROXY_ROUTE_NOT_FOUND");
      expect(nfJson.activeRoutes.some((r) => r.subdomain === "demo-w1")).toBe(true);

      // 4. Non-localhost IP is rejected with 403
      fakeClientIp = "192.168.1.99";
      const lanRes = await fetch(`http://127.0.0.1:${info.port}/hello`, {
        headers: { Host: `demo-w1.localhost:${info.port}` },
      });
      expect(lanRes.status).toBe(403);
      fakeClientIp = "127.0.0.1";

      // 5. WebSocket HMR proxying over *.localhost:<port>
      const wsReply = await new Promise<string>((resolve, reject) => {
        const ws = new WebSocket(`ws://demo-w1.localhost:${info.port}/hmr`);
        const timer = setTimeout(() => reject(new Error("WS proxy timeout")), 4000);
        ws.onopen = () => ws.send("ping-hmr");
        ws.onmessage = (ev) => {
          clearTimeout(timer);
          ws.close();
          resolve(String(ev.data));
        };
        ws.onerror = (err) => {
          clearTimeout(timer);
          reject(err);
        };
      });
      expect(wsReply).toBe("echo:ping-hmr");
    } finally {
      await daemon.stop();
      upstream.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("T95.4 Port attribution classifies annad/worker/external and enforces safe kill rails", async () => {
    // Netstat parser sanity check
    const parsedSockets = parseWin32NetstatListening(
      [
        "Active Connections",
        "  Proto  Local Address          Foreign Address        State           PID",
        "  TCP    127.0.0.1:48219        0.0.0.0:0              LISTENING       2001",
        "  TCP    [::]:5273              [::]:0                 LISTENING       3002",
        "  TCP    127.0.0.1:48219        127.0.0.1:54321        ESTABLISHED     2001",
      ].join("\r\n"),
    );
    expect(parsedSockets).toEqual([
      { bindAddress: "127.0.0.1", port: 48219, pid: 2001 },
      { bindAddress: "::", port: 5273, pid: 3002 },
    ]);

    const dir = mkdtempSync(join(tmpdir(), "anna-t95-ports-"));
    const projRoot = join(dir, "my-app");
    const wtPath = join(projRoot, ".worktrees", "wt-fe");
    mkdirSync(wtPath, { recursive: true });

    const killedPids: number[] = [];
    let liveSockets: RawListeningSocket[] = [
      { port: 3100, pid: 5001, bindAddress: "127.0.0.1" }, // worker port (3000 + 100)
      { port: 9999, pid: 6001, bindAddress: "127.0.0.1" }, // external user app
      { port: 445, pid: 4, bindAddress: "0.0.0.0" },       // Windows System PID 4
      { port: 135, pid: 700, bindAddress: "0.0.0.0" },     // svchost.exe
    ];
    const procTable = new Map<number, RawProcessInfo>([
      [5001, { pid: 5001, name: "bun.exe", commandLine: `bun run dev --cwd ${wtPath}` }],
      [6001, { pid: 6001, name: "python.exe", commandLine: "python -m http.server 9999" }],
      [4, { pid: 4, name: "System", commandLine: null }],
      [700, { pid: 700, name: "svchost.exe", commandLine: "C:\\Windows\\System32\\svchost.exe" }],
    ]);

    const mockScanner: PortScannerAdapter = {
      async listListeningSockets() {
        return [...liveSockets];
      },
      async getProcessInfo(pids) {
        const out = new Map<number, RawProcessInfo>();
        for (const p of pids) {
          const hit = procTable.get(p);
          if (hit) out.set(p, hit);
        }
        return out;
      },
      async killProcessTree(pid) {
        killedPids.push(pid);
        liveSockets = liveSockets.filter((s) => s.pid !== pid);
      },
    };

    const daemon = new AnnaDaemon({
      annaHome: join(dir, "home"),
      host: "127.0.0.1",
      port: 0,
      portScanner: mockScanner,
    });
    const info = await daemon.start();
    // Add daemon's own socket to mock list
    liveSockets.push({ port: info.port, pid: process.pid, bindAddress: "127.0.0.1" });
    procTable.set(process.pid, { pid: process.pid, name: "bun.exe", commandLine: "bun annad" });

    try {
      const project = daemon.repos.projects.create({
        name: "MyApp",
        slug: "my-app",
        rootPath: projRoot,
        defaultBranch: "main",
        integrationBranch: "main",
        color: "#88C0D0",
        logoPath: null,
        orchestratorCli: "claude",
      });
      const sa = daemon.repos.subAgents.create({
        projectId: project.id,
        code: "FE-1",
        taskTitle: "Dev server",
        taskSpecMd: "Run dev",
        worktreePath: wtPath,
        branch: "wt/fe",
        baseCommit: "abc",
        portOffset: 100,
        allowedPaths: ["**"],
        cliDriver: "claude",
        rawLogPath: join(dir, "fe.jsonl"),
      });
      daemon.proxyRegistry.register({
        subdomain: "fe-1-my-app",
        targetPort: 3100,
        projectId: project.id,
        subAgentId: sa.id,
        subAgentCode: sa.code,
      });

      const { ports } = await daemon.portInspector.listListeningPorts();
      const workerPort = ports.find((p) => p.port === 3100)!;
      expect(workerPort.ownerKind).toBe("worker");
      expect(workerPort.subAgentCode).toBe("FE-1");
      expect(workerPort.subdomainUrl).toBe(`http://fe-1-my-app.localhost:${info.port}`);
      expect(workerPort.safeToKill).toBe(true);

      const daemonEntry = ports.find((p) => p.port === info.port)!;
      expect(daemonEntry.ownerKind).toBe("annad");
      expect(daemonEntry.safeToKill).toBe(false);

      const extPort = ports.find((p) => p.port === 9999)!;
      expect(extPort.ownerKind).toBe("external");
      expect(extPort.safeToKill).toBe(false);

      // 1. Hard denylist blocks killing annad, System (PID 4), and svchost even with forceExternal=true
      await expect(
        daemon.portInspector.killPortProcess({ port: info.port, forceExternal: true }),
      ).rejects.toThrow();
      await expect(
        daemon.portInspector.killPortProcess({ port: 445, forceExternal: true }),
      ).rejects.toThrow();
      await expect(
        daemon.portInspector.killPortProcess({ port: 135, forceExternal: true }),
      ).rejects.toThrow();

      // 2. External process rejected unless forceExternal=true
      await expect(daemon.portInspector.killPortProcess({ port: 9999 })).rejects.toThrow();

      // 3. TOCTOU expectedPid mismatch rejected
      await expect(
        daemon.portInspector.killPortProcess({ port: 3100, expectedPid: 99999 }),
      ).rejects.toThrow();

      // 4. Worker-owned port is killed safely and verified released
      const killRes = await daemon.portInspector.killPortProcess({ port: 3100, expectedPid: 5001 });
      expect(killRes.killed).toBe(true);
      expect(killRes.released).toBe(true);
      expect(killedPids).toEqual([5001]);

      // 5. `/ports` OOB command outputs active routes cleanly with zero LLM turns
      const oobRes = await daemon.commandBus.sendChat({ channel: "anna", text: "/ports" });
      expect(oobRes.turnId).toBeNull();
      expect(oobRes.message?.contentMd).toContain("fe-1-my-app.localhost");
    } finally {
      await daemon.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
