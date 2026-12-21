import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  ANNA_PLUGIN_HOST_APP,
  isAnnaPluginFileName,
  parseInstallPluginArg,
  type AnnaPluginManifest,
} from "@anna/shared";
import { AnnaDaemon } from "../src/daemon.ts";
import { EventJournal } from "../src/db/event-journal.ts";
import { AnnaSqlite } from "../src/db/sqlite.ts";
import {
  ANNA_PLUGIN_PROG_ID,
  PluginPackageService,
  type RegExecResult,
} from "../src/orchestrator/plugin-package-service.ts";
import { createZipArchive, parseZipEntries } from "../src/orchestrator/plugin-zip.ts";

const tempDirs: string[] = [];
const daemons: AnnaDaemon[] = [];
const sqlites: AnnaSqlite[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (daemons.length > 0) {
    const d = daemons.pop()!;
    await d.stop();
  }
  while (sqlites.length > 0) {
    const s = sqlites.pop()!;
    s.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeManifest(overrides?: Partial<AnnaPluginManifest> & { hostApp?: unknown }): Record<string, unknown> {
  return {
    hostApp: ANNA_PLUGIN_HOST_APP,
    id: "acme.sample-board",
    name: "Sample Board",
    nameI18n: { zh: "示例画板", en: "Sample Board" },
    version: "1.0.0",
    protocol: 1,
    icon: { kind: "svg", src: "assets/icon.svg", tintable: true },
    description: "Test plugin package",
    capabilities: ["canvas", "storage"],
    permissions: ["canvas", "storage"],
    entry: { kind: "directory", module: "dist/index.js" },
    author: "Test Author",
    ...overrides,
  };
}

function makeArchiveBytes(
  manifest: unknown,
  extraEntries?: Array<{ name: string; content: string }>,
): Uint8Array {
  const entries = [
    { name: "anna-plugin.json", data: new TextEncoder().encode(JSON.stringify(manifest, null, 2)) },
    ...(extraEntries ?? [
      { name: "dist/index.js", content: "export default { manifest: {}, mount() { return { Panel() { return null; } }; } };" },
      { name: "assets/icon.svg", content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"></svg>' },
    ]).map((e) => ({ name: e.name, data: new TextEncoder().encode(e.content) })),
  ];
  return createZipArchive(entries);
}

function makeService(opts?: {
  platform?: NodeJS.Platform;
  exePath?: string | null;
  runRegCommand?: (args: string[]) => RegExecResult;
  listProjectRoots?: () => string[];
}) {
  const home = makeTempDir("anna-plugin-svc-");
  const sqlite = new AnnaSqlite(join(home, "test.sqlite"));
  sqlites.push(sqlite);
  const journal = new EventJournal(sqlite);
  const pluginsDir = join(home, "plugins");
  const service = new PluginPackageService({
    pluginsDir,
    journal,
    platform: opts?.platform ?? "win32",
    resolveDefaultExePath: () => (opts && "exePath" in opts ? opts.exePath ?? null : "C:\\Programs\\ANNA\\ANNA.exe"),
    runRegCommand: opts?.runRegCommand,
    listProjectRoots: opts?.listProjectRoots,
  });
  return { home, pluginsDir, service, journal, sqlite };
}

describe("t74: .annaplugin package installer, validator, association & IPC", () => {
  test("valid .annaplugin installs to ~/.anna/plugins/<id>/, upgrades cleanly preserving enabled state, and uninstalls", () => {
    const { home, pluginsDir, service } = makeService();
    const pkgV1 = join(home, "sample-v1.annaplugin");
    writeFileSync(pkgV1, makeArchiveBytes(makeManifest({ version: "1.0.0" })));

    // 1. Inspect before install
    const preview1 = service.inspect({ filePath: pkgV1 });
    expect(preview1.ok).toBe(true);
    if (preview1.ok) {
      expect(preview1.manifest.id).toBe("acme.sample-board");
      expect(preview1.manifest.hostApp).toBe("anna");
      expect(preview1.willUpgrade).toBe(false);
    }

    // 2. Install v1.0.0
    const res1 = service.install({ filePath: pkgV1 });
    expect(res1.ok).toBe(true);
    if (!res1.ok) throw new Error("expected ok");
    expect(res1.replaced).toBe(false);
    expect(res1.plugin.enabled).toBe(true);
    expect(res1.plugin.installDir).toBe(join(pluginsDir, "acme.sample-board"));
    expect(existsSync(join(pluginsDir, "acme.sample-board", "anna-plugin.json"))).toBe(true);
    expect(existsSync(join(pluginsDir, "acme.sample-board", "dist", "index.js"))).toBe(true);
    expect(existsSync(join(pluginsDir, "acme.sample-board", "assets", "icon.svg"))).toBe(true);
    const rev1 = res1.plugin.revision;

    // 3. Disable plugin
    const toggled = service.setEnabled("acme.sample-board", false);
    expect(toggled.plugin.enabled).toBe(false);

    // 4. Inspect v2.0.0 shows upgrade metadata
    const pkgV2 = join(home, "sample-v2.annaplugin");
    writeFileSync(
      pkgV2,
      makeArchiveBytes(makeManifest({ version: "2.0.0" }), [
        { name: "dist/index.js", content: "export const ver = 2; export default { manifest: {}, mount() { return { Panel() { return null; } }; } };" },
        { name: "assets/icon.svg", content: "<svg data-v='2'/>" },
      ]),
    );
    const preview2 = service.inspect({ filePath: pkgV2 });
    expect(preview2.ok).toBe(true);
    if (preview2.ok) {
      expect(preview2.willUpgrade).toBe(true);
      expect(preview2.existingVersion).toBe("1.0.0");
    }

    // 5. Install v2.0.0 overwrites cleanly, bumps revision, preserves enabled=false
    const res2 = service.install({ filePath: pkgV2 });
    expect(res2.ok).toBe(true);
    if (!res2.ok) throw new Error("expected ok");
    expect(res2.replaced).toBe(true);
    expect(res2.previousVersion).toBe("1.0.0");
    expect(res2.plugin.manifest.version).toBe("2.0.0");
    expect(res2.plugin.revision).not.toBe(rev1);
    expect(res2.plugin.enabled).toBe(false);
    expect(readFileSync(join(pluginsDir, "acme.sample-board", "dist", "index.js"), "utf8")).toContain("ver = 2");

    // 6. Uninstall removes directory & registry record
    const un = service.uninstall("acme.sample-board");
    expect(un.uninstalled).toBe(true);
    expect(un.plugins).toEqual([]);
    expect(existsSync(join(pluginsDir, "acme.sample-board"))).toBe(false);
  });

  test("rejects non-hostApp:'anna', missing hostApp, bad extension, corrupted zip, and missing entry module", () => {
    const { home, pluginsDir, service } = makeService();

    // Wrong hostApp (another NSH desktop app)
    const wrongHostPath = join(home, "other-app.annaplugin");
    writeFileSync(wrongHostPath, makeArchiveBytes(makeManifest({ hostApp: "other-nsh-app" })));
    const wrongInspect = service.inspect({ filePath: wrongHostPath });
    expect(wrongInspect.ok).toBe(false);
    if (!wrongInspect.ok) expect(wrongInspect.code).toBe("ERR_HOST_APP_MISMATCH");
    const wrongInstall = service.install({ filePath: wrongHostPath });
    expect(wrongInstall.ok).toBe(false);
    if (!wrongInstall.ok) expect(wrongInstall.code).toBe("ERR_HOST_APP_MISMATCH");
    expect(existsSync(join(pluginsDir, "acme.sample-board"))).toBe(false);

    // Missing hostApp
    const noHostManifest = makeManifest();
    delete noHostManifest.hostApp;
    const noHostBase64 = Buffer.from(makeArchiveBytes(noHostManifest)).toString("base64");
    const noHostRes = service.install({ fileName: "no-host.annaplugin", zipBase64: noHostBase64 });
    expect(noHostRes.ok).toBe(false);
    if (!noHostRes.ok) expect(noHostRes.code).toBe("ERR_HOST_APP_MISMATCH");

    // Wrong file extension
    const wrongExt = service.inspect({ fileName: "evil.zip", zipBase64: noHostBase64 });
    expect(wrongExt.ok).toBe(false);
    if (!wrongExt.ok) expect(wrongExt.code).toBe("ERR_INVALID_EXTENSION");

    // Corrupted archive
    const badZip = service.inspect({
      fileName: "broken.annaplugin",
      zipBase64: Buffer.from("not-a-zip").toString("base64"),
    });
    expect(badZip.ok).toBe(false);
    if (!badZip.ok) expect(badZip.code).toBe("ERR_INVALID_ARCHIVE");

    // Missing entry module inside zip
    const noEntryBytes = createZipArchive([
      { name: "anna-plugin.json", data: new TextEncoder().encode(JSON.stringify(makeManifest())) },
      { name: "assets/icon.svg", data: new TextEncoder().encode("<svg/>") },
    ]);
    const noEntryRes = service.install({
      fileName: "no-entry.annaplugin",
      zipBase64: Buffer.from(noEntryBytes).toString("base64"),
    });
    expect(noEntryRes.ok).toBe(false);
    if (!noEntryRes.ok) expect(noEntryRes.code).toBe("ERR_MISSING_ENTRY");
  });

  test("ZIP parser rejects Zip-Slip path traversal attempts", () => {
    const valid = createZipArchive([
      { name: "anna-plugin.json", data: new TextEncoder().encode("{}") },
    ]);
    expect(parseZipEntries(valid).map((e) => e.name)).toEqual(["anna-plugin.json"]);
    expect(() =>
      createZipArchive([{ name: "../escape.js", data: new TextEncoder().encode("x") }]),
    ).toThrow(/unsafe/i);
  });

  test("parseInstallPluginArg & isAnnaPluginFileName handle --install-plugin forms, quotes, bare paths & cwd", () => {
    expect(isAnnaPluginFileName("anna-mathfield.annaplugin")).toBe(true);
    expect(isAnnaPluginFileName("C:\\Downloads\\MATH.ANNAPLUGIN")).toBe(true);
    expect(isAnnaPluginFileName("plugin.zip")).toBe(false);

    expect(parseInstallPluginArg(["--install-plugin", "C:\\tmp\\math.annaplugin"])).toBe("C:\\tmp\\math.annaplugin");
    expect(parseInstallPluginArg(['--install-plugin="C:\\My Plugins\\math.annaplugin"'])).toBe(
      "C:\\My Plugins\\math.annaplugin",
    );
    expect(parseInstallPluginArg(["--verbose", "D:\\pkg\\anna-mathfield.annaplugin"])).toBe(
      "D:\\pkg\\anna-mathfield.annaplugin",
    );
    expect(parseInstallPluginArg(["--install-plugin", "sub\\foo.annaplugin"], "E:\\Work")).toBe(
      "E:\\Work\\sub\\foo.annaplugin",
    );
    expect(parseInstallPluginArg(["--dev", "--port", "48219"])).toBeNull();
    expect(parseInstallPluginArg(["--install-plugin"])).toBeNull();
  });

  test("Windows HKCU .annaplugin file association writes exact keys pointing to ANNA.exe --install-plugin \"%1\"", () => {
    const store = new Map<string, string>();
    const mockReg = (args: string[]): RegExecResult => {
      if (args[0] === "add") {
        const key = args[1]!;
        const vIdx = args.indexOf("/v");
        const valName = vIdx >= 0 ? args[vIdx + 1]! : "(Default)";
        const dIdx = args.indexOf("/d");
        const data = dIdx >= 0 ? args[dIdx + 1]! : "";
        store.set(`${key}::${valName}`, data);
        return { ok: true, stdout: "The operation completed successfully.", stderr: "" };
      }
      if (args[0] === "query") {
        const key = args[1]!;
        const val = store.get(`${key}::(Default)`);
        if (val === undefined) return { ok: false, stdout: "", stderr: "ERROR: not found" };
        return { ok: true, stdout: `${key}\n    (Default)    REG_SZ    ${val}\n`, stderr: "" };
      }
      return { ok: false, stdout: "", stderr: "unsupported" };
    };

    const { service } = makeService({
      platform: "win32",
      exePath: "C:\\Programs\\ANNA\\ANNA.exe",
      runRegCommand: mockReg,
    });

    const before = service.getAssociationStatus();
    expect(before.supported).toBe(true);
    expect(before.registered).toBe(false);

    const ensured = service.ensureFileAssociation();
    expect(ensured.registered).toBe(true);
    expect(ensured.progId).toBe(ANNA_PLUGIN_PROG_ID);
    expect(ensured.command).toBe('"C:\\Programs\\ANNA\\ANNA.exe" --install-plugin "%1"');
    expect(store.get("HKCU\\Software\\Classes\\.annaplugin::(Default)")).toBe(ANNA_PLUGIN_PROG_ID);
    expect(store.get(`HKCU\\Software\\Classes\\${ANNA_PLUGIN_PROG_ID}\\shell\\open\\command::(Default)`)).toBe(
      '"C:\\Programs\\ANNA\\ANNA.exe" --install-plugin "%1"',
    );

    const after = service.getAssociationStatus();
    expect(after.registered).toBe(true);
  });

  test("Daemon RPC & loopback HTTP /api/plugins/install-intent handle cold queue and live WS single-instance hot-forward", async () => {
    const home = makeTempDir("anna-plugin-daemon-");
    const daemon = new AnnaDaemon({
      annaHome: home,
      port: 0,
      writeDiscoveryFile: false,
      startBackgroundTimers: false,
    });
    daemons.push(daemon);
    const info = await daemon.start();

    // 1. No desktop WS connected yet -> intent is queued and returned by plugin.package.list
    const pkgPath = join(home, "hot.annaplugin");
    writeFileSync(pkgPath, makeArchiveBytes(makeManifest({ id: "acme.hot-plugin", version: "1.2.3" })));

    const queuedResp = await fetch(`${info.httpUrl}/api/plugins/install-intent`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${info.token}`,
      },
      body: JSON.stringify({ filePath: pkgPath }),
    });
    expect(queuedResp.status).toBe(200);
    const queuedJson = (await queuedResp.json()) as { ok: boolean; delivered: boolean; queued: boolean };
    expect(queuedJson).toMatchObject({ ok: true, delivered: false, queued: true });

    const list1 = daemon.pluginPackageService.list();
    expect(list1.pendingInstallPaths).toEqual([pkgPath]);

    // 2. Connect a local desktop WS client -> hot-forward delivers immediately without queueing
    const ws = new WebSocket(`${info.wsUrl}?token=${info.token}`);
    const receivedEvents: Array<{ type: string; payload: Record<string, unknown> }> = [];
    await new Promise<void>((resolveReady, rejectReady) => {
      ws.onopen = () => resolveReady();
      ws.onerror = (err) => rejectReady(err);
    });
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as { method?: string; params?: { type: string; payload: Record<string, unknown> } };
        if (msg.method === "anna.event" && msg.params) {
          receivedEvents.push(msg.params);
        }
      } catch {
        // ignore
      }
    };

    const hotResp = await fetch(`${info.httpUrl}/api/plugins/install-intent`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${info.token}`,
      },
      body: JSON.stringify({ filePath: pkgPath }),
    });
    expect(hotResp.status).toBe(200);
    const hotJson = (await hotResp.json()) as { ok: boolean; delivered: boolean; clientCount: number };
    expect(hotJson).toMatchObject({ ok: true, delivered: true, clientCount: 1 });

    // Wait briefly for WS event frame
    await new Promise((r) => setTimeout(r, 80));
    const intentEv = receivedEvents.find((e) => e.type === "plugin.installRequested");
    expect(intentEv?.payload.filePath).toBe(pkgPath);
    ws.close();
  });

  test("validates the real standalone anna-mathfield.annaplugin package artifact when present", () => {
    const mathfieldPkg = resolve(import.meta.dir, "../../../dist/plugins/anna-mathfield.annaplugin");
    if (!existsSync(mathfieldPkg)) return;
    const { pluginsDir, service } = makeService();
    const preview = service.inspect({ filePath: mathfieldPkg });
    expect(preview.ok).toBe(true);
    if (!preview.ok) throw new Error(preview.errors.join("; "));
    expect(preview.manifest.hostApp).toBe("anna");
    expect(preview.manifest.id).toBe("anna.mathlab");
    expect(preview.manifest.entry).toEqual({ kind: "directory", module: "dist/index.js" });

    const installed = service.install({ filePath: mathfieldPkg });
    expect(installed.ok).toBe(true);
    expect(existsSync(join(pluginsDir, "anna.mathlab", "dist", "index.js"))).toBe(true);
    expect(existsSync(join(pluginsDir, "anna.mathlab", "assets", "brand", "svg", "mathfield-glyph-24.svg"))).toBe(true);
  });

  test("records sourcePath & sourceSha256 in registry.json, detects SHA-256 rebuilds & project artifacts, and stays backward-compatible", () => {
    const projectRoot = makeTempDir("anna-plugin-proj-");
    const distPluginsDir = join(projectRoot, "dist", "plugins");
    mkdirSync(distPluginsDir, { recursive: true });

    const { home, pluginsDir, service } = makeService({
      listProjectRoots: () => [projectRoot],
    });

    // 1. Install from explicit local path -> sourcePath + sourceSha256 persisted and preserved across setEnabled
    const srcPkg = join(home, "board.annaplugin");
    writeFileSync(
      srcPkg,
      makeArchiveBytes(makeManifest({ version: "1.0.0" }), [
        { name: "dist/index.js", content: "export const build = 1; export default { manifest: {}, mount() {} };" },
        { name: "assets/icon.svg", content: "<svg/>" },
      ]),
    );
    const ins1 = service.install({ filePath: srcPkg });
    expect(ins1.ok).toBe(true);
    if (!ins1.ok) throw new Error("expected ok");
    expect(ins1.plugin.sourcePath).toBe(srcPkg);
    expect(ins1.plugin.sourceSha256).toMatch(/^[0-9a-f]{64}$/);
    const sha1 = ins1.plugin.sourceSha256!;

    // Verify persisted on disk in registry.json
    const regOnDisk = JSON.parse(readFileSync(join(pluginsDir, "registry.json"), "utf8")) as {
      plugins: Record<string, { sourcePath?: string; sourceSha256?: string }>;
    };
    expect(regOnDisk.plugins["acme.sample-board"]?.sourcePath).toBe(srcPkg);
    expect(regOnDisk.plugins["acme.sample-board"]?.sourceSha256).toBe(sha1);

    // setEnabled preserves sourcePath & sourceSha256
    const toggled = service.setEnabled("acme.sample-board", false);
    expect(toggled.plugin.sourcePath).toBe(srcPkg);
    expect(toggled.plugin.sourceSha256).toBe(sha1);

    // Unchanged file -> hasUpdate = false
    const check0 = service.checkUpdates();
    expect(check0.updates).toHaveLength(1);
    expect(check0.updates[0]?.hasUpdate).toBe(false);
    expect(check0.updates[0]?.candidatePath).toBe(srcPkg);

    // 2. Rebuild at SAME sourcePath with SAME version (1.0.0) but different code -> SHA-256 mismatch flags hasUpdate = true
    writeFileSync(
      srcPkg,
      makeArchiveBytes(makeManifest({ version: "1.0.0" }), [
        { name: "dist/index.js", content: "export const build = 2; export default { manifest: {}, mount() {} };" },
        { name: "assets/icon.svg", content: "<svg/>" },
      ]),
    );
    const check1 = service.checkUpdates("acme.sample-board");
    expect(check1.updates).toHaveLength(1);
    expect(check1.updates[0]?.hasUpdate).toBe(true);
    expect(check1.updates[0]?.candidateOrigin).toBe("recorded");
    expect(check1.updates[0]?.candidatePath).toBe(srcPkg);
    expect(check1.updates[0]?.candidateSha256).not.toBe(sha1);

    // 3. Atomic update from sourcePath bumps revision, updates sourceSha256, preserves enabled=false, clears hasUpdate
    const rev1 = ins1.plugin.revision;
    const ins2 = service.install({ filePath: srcPkg, expectedPluginId: "acme.sample-board" });
    expect(ins2.ok).toBe(true);
    if (!ins2.ok) throw new Error("expected ok");
    expect(ins2.replaced).toBe(true);
    expect(ins2.plugin.revision).not.toBe(rev1);
    expect(ins2.plugin.enabled).toBe(false);
    expect(ins2.plugin.sourceSha256).not.toBe(sha1);
    expect(readFileSync(join(pluginsDir, "acme.sample-board", "dist", "index.js"), "utf8")).toContain("build = 2");
    expect(service.checkUpdates("acme.sample-board").updates[0]?.hasUpdate).toBe(false);

    // 4. expectedPluginId mismatch rejects cleanly without overwriting
    const otherPkg = join(home, "other.annaplugin");
    writeFileSync(otherPkg, makeArchiveBytes(makeManifest({ id: "acme.other-plugin", version: "3.0.0" })));
    const mismatch = service.install({ filePath: otherPkg, expectedPluginId: "acme.sample-board" });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.code).toBe("ERR_INVALID_MANIFEST");
    expect(readFileSync(join(pluginsDir, "acme.sample-board", "dist", "index.js"), "utf8")).toContain("build = 2");

    // 5. Picker/zipBase64 install auto-links matching ANNA project artifact & detects subsequent dist/plugins rebuilds
    const projPkg = join(distPluginsDir, "proj-tool.annaplugin");
    const projV1Bytes = makeArchiveBytes(makeManifest({ id: "acme.proj-tool", version: "1.0.0" }), [
      { name: "dist/index.js", content: "export const v = '1.0.0'; export default { manifest: {}, mount() {} };" },
      { name: "assets/icon.svg", content: "<svg/>" },
    ]);
    writeFileSync(projPkg, projV1Bytes);

    const insPicker = service.install({
      fileName: "proj-tool.annaplugin",
      zipBase64: Buffer.from(projV1Bytes).toString("base64"),
    });
    expect(insPicker.ok).toBe(true);
    if (!insPicker.ok) throw new Error("expected ok");
    expect(insPicker.plugin.sourcePath).toBe(projPkg);
    expect(service.checkUpdates("acme.proj-tool").updates[0]?.hasUpdate).toBe(false);

    // Rebuild dist/plugins/proj-tool.annaplugin to v1.1.0
    writeFileSync(
      projPkg,
      makeArchiveBytes(makeManifest({ id: "acme.proj-tool", version: "1.1.0" }), [
        { name: "dist/index.js", content: "export const v = '1.1.0'; export default { manifest: {}, mount() {} };" },
        { name: "assets/icon.svg", content: "<svg/>" },
      ]),
    );
    const checkProj = service.checkUpdates("acme.proj-tool");
    expect(checkProj.updates[0]?.hasUpdate).toBe(true);
    expect(checkProj.updates[0]?.candidateVersion).toBe("1.1.0");
    expect(checkProj.updates[0]?.candidatePath).toBe(projPkg);

    // 6. Legacy registry.json without sourcePath/sourceSha256 still lists cleanly and detects newer project artifact
    const legacyReg = JSON.parse(readFileSync(join(pluginsDir, "registry.json"), "utf8")) as {
      version: 1;
      plugins: Record<string, Record<string, unknown>>;
    };
    delete legacyReg.plugins["acme.proj-tool"]!.sourcePath;
    delete legacyReg.plugins["acme.proj-tool"]!.sourceSha256;
    writeFileSync(join(pluginsDir, "registry.json"), JSON.stringify(legacyReg, null, 2));

    const legacyList = service.list().plugins.find((p) => p.id === "acme.proj-tool");
    expect(legacyList).toBeDefined();
    expect(legacyList?.sourcePath).toBeUndefined();
    expect(legacyList?.sourceSha256).toBeUndefined();
    const legacyCheck = service.checkUpdates("acme.proj-tool");
    expect(legacyCheck.updates[0]?.hasUpdate).toBe(true);
    expect(legacyCheck.updates[0]?.candidateOrigin).toBe("discovered");
    expect(legacyCheck.updates[0]?.candidatePath).toBe(projPkg);
  });
});
