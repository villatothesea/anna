import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  buildOpenPathCommand,
  extractIcoPreviewPng,
  parseWindowsCommandTemplate,
  resolveWindowsDefaultBrowserCommand,
} from "../src/worktree/fs-service.ts";
import { createTestDaemon, TestWsClient } from "./helpers.ts";

/** Builds a minimal valid legacy 32bpp DIB/BMP-based 2x2 `.ico` (NO embedded PNG). */
function buildSyntheticDibIco(): Buffer {
  const width = 2;
  const height = 2;
  const headerSize = 40;
  const xorSize = width * height * 4;
  const andRowBytes = Math.ceil(width / 32) * 4;
  const andSize = andRowBytes * height;
  const dibSize = headerSize + xorSize + andSize;

  const buf = Buffer.alloc(6 + 16 + dibSize);
  // ICONDIR
  buf.writeUInt16LE(0, 0);
  buf.writeUInt16LE(1, 2);
  buf.writeUInt16LE(1, 4);
  // ICONDIRENTRY
  buf[6] = width;
  buf[7] = height;
  buf[8] = 0;
  buf[9] = 0;
  buf.writeUInt16LE(1, 10);
  buf.writeUInt16LE(32, 12);
  buf.writeUInt32LE(dibSize, 14);
  buf.writeUInt32LE(22, 18);
  // BITMAPINFOHEADER
  buf.writeUInt32LE(headerSize, 22);
  buf.writeInt32LE(width, 26);
  buf.writeInt32LE(height * 2, 30); // XOR + AND height
  buf.writeUInt16LE(1, 34);
  buf.writeUInt16LE(32, 36);
  buf.writeUInt32LE(0, 38);
  // 4 BGRA pixels (Nord Frost #88C0D0)
  for (let i = 0; i < width * height; i++) {
    const off = 22 + headerSize + i * 4;
    buf[off] = 0xd0;
    buf[off + 1] = 0xc0;
    buf[off + 2] = 0x88;
    buf[off + 3] = 0xff;
  }
  return buf;
}

describe("T28: fs.openPath RPC, ICO-to-PNG preview unpacking & fileClickAction setting persistence", () => {
  test("T28.1: fs.readFile returns renderable PNG, SVG, and unpacked-PNG ICO data URLs", async () => {
    const env = await createTestDaemon();
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const repoRoot = resolve(import.meta.dir, "../../..");

      const pngRes = await client.call("fs.readFile", {
        path: join(repoRoot, "assets", "anna-icon.png"),
      });
      expect(pngRes.kind).toBe("img");
      expect(pngRes.mimeType).toBe("image/png");
      expect(pngRes.dataUrl?.startsWith("data:image/png;base64,")).toBe(true);
      expect(typeof pngRes.mtimeMs).toBe("number");
      expect(pngRes.mtimeMs).toBeGreaterThan(0);
      expect(pngRes.sizeBytes).toBeGreaterThan(0);

      const svgRes = await client.call("fs.readFile", {
        path: join(repoRoot, "assets", "anna-logo.svg"),
      });
      expect(svgRes.kind).toBe("img");
      expect(svgRes.mimeType).toBe("image/svg+xml");
      expect(svgRes.dataUrl?.startsWith("data:image/svg+xml;base64,")).toBe(true);
      expect(svgRes.content).toContain("<svg");

      // Real multi-frame ICO (anna-icon.ico) must unpack its largest embedded PNG frame
      const icoRes = await client.call("fs.readFile", {
        path: join(repoRoot, "assets", "anna-icon.ico"),
      });
      expect(icoRes.kind).toBe("img");
      expect(icoRes.mimeType).toBe("image/x-icon");
      expect(icoRes.dataUrl?.startsWith("data:image/png;base64,")).toBe(true);
      const decodedIcoPng = Buffer.from(
        icoRes.dataUrl!.slice("data:image/png;base64,".length),
        "base64",
      );
      expect(Array.from(decodedIcoPng.subarray(0, 8))).toEqual([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      ]);

      // Legacy DIB-only ICO (no embedded PNG) must also decode to a valid PNG dataUrl
      const dibIcoPath = join(env.tempRoot, "legacy-dib.ico");
      const dibBuf = buildSyntheticDibIco();
      writeFileSync(dibIcoPath, dibBuf);
      const extracted = extractIcoPreviewPng(dibBuf);
      expect(extracted).not.toBeNull();
      expect(Array.from(extracted!.subarray(0, 8))).toEqual([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      ]);

      const dibRes = await client.call("fs.readFile", { path: dibIcoPath });
      expect(dibRes.kind).toBe("img");
      expect(dibRes.dataUrl?.startsWith("data:image/png;base64,")).toBe(true);

      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T28.2: fs.openPath supports default reveal & open modes with argv safety and path guards", async () => {
    const env = await createTestDaemon();
    const spawned: string[][] = [];
    env.daemon.fsService.setOpenPathExecutor((argv) => {
      spawned.push(argv);
    });

    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const demoDir = join(env.tempRoot, "preview dir");
      mkdirSync(demoDir, { recursive: true });
      const htmlPath = join(demoDir, "report & demo.html");
      writeFileSync(htmlPath, "<!doctype html><h1>ANNA</h1>", "utf8");

      // Default mode omitted -> "reveal"
      const revealRes = await client.call("fs.openPath", { path: htmlPath });
      expect(revealRes.ok).toBe(true);
      expect(revealRes.mode).toBe("reveal");
      expect(revealRes.isDirectory).toBe(false);
      expect(spawned[0]).toEqual(buildOpenPathCommand(resolve(htmlPath), "reveal", false));

      // Explicit mode = "open"
      const openRes = await client.call("fs.openPath", { path: htmlPath, mode: "open" });
      expect(openRes.ok).toBe(true);
      expect(openRes.mode).toBe("open");
      expect(openRes.isDirectory).toBe(false);
      expect(spawned[1]).toEqual(buildOpenPathCommand(resolve(htmlPath), "open", false));

      // Directory with mode = "reveal" opens the folder directly (no /select,)
      const dirRes = await client.call("fs.openPath", { path: demoDir, mode: "reveal" });
      expect(dirRes.ok).toBe(true);
      expect(dirRes.isDirectory).toBe(true);
      expect(spawned[2]).toEqual(buildOpenPathCommand(resolve(demoDir), "reveal", true));

      // Explicit mode = "browser" resolves OS default browser with file:/// URL (mocked resolver + executor, zero real GUI)
      env.daemon.fsService.setBrowserCommandResolver((fileUrl) => [
        "C:\\Program Files\\MockBrowser\\browser.exe",
        "--single-argument",
        fileUrl,
      ]);
      const browserRes = await client.call("fs.openPath", {
        path: `file:///${resolve(htmlPath).replace(/\\/g, "/")}#logo-v2`,
        mode: "browser",
      });
      expect(browserRes.ok).toBe(true);
      expect(browserRes.mode).toBe("browser");
      expect(browserRes.isDirectory).toBe(false);
      expect(spawned[3]?.[0]).toBe("C:\\Program Files\\MockBrowser\\browser.exe");
      expect(spawned[3]?.[1]).toBe("--single-argument");
      expect(spawned[3]?.[2]).toContain("file:///");
      expect(spawned[3]?.[2]?.endsWith("#logo-v2")).toBe(true);

      // Windows command-builder verification (zero cmd.exe shell interpolation, forward slashes normalized to `\`)
      expect(buildOpenPathCommand("E:\\Demo\\index.html", "reveal", false, "win32")).toEqual([
        "explorer.exe",
        "/select,",
        "E:\\Demo\\index.html",
      ]);
      expect(
        buildOpenPathCommand("E:/Demo/docs/design/anna-anatomy-website-demo.html", "reveal", false, "win32"),
      ).toEqual([
        "explorer.exe",
        "/select,",
        "E:\\Demo\\docs\\design\\anna-anatomy-website-demo.html",
      ]);
      expect(buildOpenPathCommand("E:/Demo/docs/design", "reveal", true, "win32")).toEqual([
        "explorer.exe",
        "E:\\Demo\\docs\\design",
      ]);
      expect(buildOpenPathCommand("E:\\Demo", "reveal", true, "win32")).toEqual([
        "explorer.exe",
        "E:\\Demo",
      ]);

      // C-078: Relative deliverable path resolves against project.rootPath when projectId is supplied
      const projRoot = join(env.tempRoot, "anna-proj");
      const designDir = join(projRoot, "docs", "design");
      mkdirSync(designDir, { recursive: true });
      const specFile = join(designDir, "2026-12-18-anna-anatomy-website-spec.md");
      const webDemoFile = join(designDir, "anna-anatomy-website-demo.html");
      writeFileSync(specFile, "# ANNA Anatomy Spec\n", "utf8");
      writeFileSync(webDemoFile, "<!doctype html><title>ANNA Anatomy</title>", "utf8");
      const createdProj = await client.call("project.create", {
        name: "ANNA Demo",
        rootPath: projRoot,
      });
      const relReveal = await client.call("fs.openPath", {
        path: "docs/design/2026-12-18-anna-anatomy-website-spec.md",
        mode: "reveal",
        projectId: createdProj.project.id,
      });
      expect(relReveal.ok).toBe(true);
      expect(relReveal.isDirectory).toBe(false);
      expect(relReveal.path).toBe(resolve(specFile));
      expect(spawned.at(-1)).toEqual(buildOpenPathCommand(resolve(specFile), "reveal", false));

      // Relative local .html with mode="browser" + projectId opens in default browser with file:/// URL
      const relWebBrowser = await client.call("fs.openPath", {
        path: "docs/design/anna-anatomy-website-demo.html",
        mode: "browser",
        projectId: createdProj.project.id,
      });
      expect(relWebBrowser.ok).toBe(true);
      expect(relWebBrowser.mode).toBe("browser");
      expect(relWebBrowser.path).toBe(resolve(webDemoFile));
      expect(spawned.at(-1)?.[0]).toBe("C:\\Program Files\\MockBrowser\\browser.exe");
      expect(spawned.at(-1)?.[2]).toContain("anna-anatomy-website-demo.html");

      // Legacy relative local .html WITHOUT projectId still resolves across registered project roots
      const relWebNoProjId = await client.call("fs.openPath", {
        path: "docs/design/anna-anatomy-website-demo.html",
        mode: "browser",
      });
      expect(relWebNoProjId.ok).toBe(true);
      expect(relWebNoProjId.path).toBe(resolve(webDemoFile));
      expect(spawned.at(-1)?.[0]).toBe("C:\\Program Files\\MockBrowser\\browser.exe");

      // Windows browser-exe spawn failure gracefully falls back to explorer.exe <winPath>
      if (process.platform === "win32") {
        let threwOnce = false;
        env.daemon.fsService.setOpenPathExecutor((argv) => {
          if (!threwOnce && argv[0]?.includes("MockBrowser")) {
            threwOnce = true;
            throw new Error("ENOENT: broken browser shim");
          }
          spawned.push(argv);
        });
        const fallbackBrowserRes = await client.call("fs.openPath", {
          path: "docs/design/anna-anatomy-website-demo.html",
          mode: "browser",
          projectId: createdProj.project.id,
        });
        expect(fallbackBrowserRes.ok).toBe(true);
        expect(threwOnce).toBe(true);
        expect(spawned.at(-1)).toEqual(["explorer.exe", resolve(webDemoFile).replace(/\//g, "\\")]);
        env.daemon.fsService.setOpenPathExecutor((argv) => {
          spawned.push(argv);
        });
      }

      // Relative folder path reveals directory directly (no /select,)
      const relDirReveal = await client.call("fs.openPath", {
        path: "docs/design",
        mode: "reveal",
        projectId: createdProj.project.id,
      });
      expect(relDirReveal.ok).toBe(true);
      expect(relDirReveal.isDirectory).toBe(true);
      expect(spawned.at(-1)).toEqual(buildOpenPathCommand(resolve(designDir), "reveal", true));

      // Relative traversal with projectId is still strictly blocked
      await expect(
        client.call("fs.openPath", {
          path: "../../Windows/System32/cmd.exe",
          mode: "reveal",
          projectId: createdProj.project.id,
        }),
      ).rejects.toThrow(/forbidden/i);
      expect(buildOpenPathCommand("E:\\Demo\\index.html", "open", false, "win32")).toEqual([
        "explorer.exe",
        "E:\\Demo\\index.html",
      ]);
      expect(
        buildOpenPathCommand("E:\\Demo\\index.html", "browser", false, "win32", {
          resolveBrowserCommand: (fileUrl) => [
            "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
            "--single-argument",
            fileUrl,
          ],
        }),
      ).toEqual([
        "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
        "--single-argument",
        "file:///E:/Demo/index.html",
      ]);
      // Graceful Windows fallback to explorer.exe when default browser cannot be resolved
      expect(
        buildOpenPathCommand("E:\\Demo\\index.html", "browser", false, "win32", {
          resolveBrowserCommand: () => null,
        }),
      ).toEqual(["explorer.exe", "E:\\Demo\\index.html"]);
      expect(
        buildOpenPathCommand("/tmp/demo/index.html", "browser", false, "darwin", {
          fragment: "hero",
        }),
      ).toEqual(["open", "file:///tmp/demo/index.html#hero"]);
      expect(
        buildOpenPathCommand("/tmp/demo/index.html", "browser", false, "linux"),
      ).toEqual(["xdg-open", "file:///tmp/demo/index.html"]);

      // Pure Windows browser command template & registry resolver tests (fully mocked, no OS registry access)
      expect(
        parseWindowsCommandTemplate(
          '"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --single-argument %1',
          "file:///E:/Demo/index.html",
        ),
      ).toEqual([
        "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
        "--single-argument",
        "file:///E:/Demo/index.html",
      ]);
      expect(
        parseWindowsCommandTemplate(
          '"C:\\Program Files\\Mozilla Firefox\\firefox.exe" -osint -url "%1"',
          "file:///E:/Demo/index.html",
        ),
      ).toEqual([
        "C:\\Program Files\\Mozilla Firefox\\firefox.exe",
        "-osint",
        "-url",
        "file:///E:/Demo/index.html",
      ]);
      expect(
        parseWindowsCommandTemplate(
          '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"',
          "file:///E:/Demo/index.html",
        ),
      ).toEqual([
        "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        "file:///E:/Demo/index.html",
      ]);
      expect(parseWindowsCommandTemplate("powershell.ps1 %1", "file:///E:/Demo/index.html")).toBeNull();

      // Prefers Windows 11 24H2 UserChoiceLatest\ProgId and falls back cleanly when stale UserChoice exe is missing
      const mockReg: Record<string, string> = {
        "HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoiceLatest\\ProgId::ProgId":
          "MSEdgeHTM",
        "HKCR\\MSEdgeHTM\\shell\\open\\command::":
          '"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --single-argument %1',
      };
      expect(
        resolveWindowsDefaultBrowserCommand("file:///E:/Demo/index.html", {
          queryReg: (k, v) => mockReg[`${k}::${v ?? ""}`] ?? null,
          fileExists: (p) => p.endsWith("msedge.exe"),
        }),
      ).toEqual([
        "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
        "--single-argument",
        "file:///E:/Demo/index.html",
      ]);

      // Security rejections: traversal, UNC, non-file URL, missing file
      await expect(
        client.call("fs.openPath", { path: join(demoDir, "..", "escape.html") }),
      ).rejects.toThrow();
      await expect(
        client.call("fs.openPath", { path: "\\\\evil-server\\share\\file.html" }),
      ).rejects.toThrow();
      await expect(
        client.call("fs.openPath", { path: "https://example.com/demo.html" }),
      ).rejects.toThrow();
      await expect(
        client.call("fs.openPath", { path: join(demoDir, "does-not-exist.html") }),
      ).rejects.toThrow();

      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T28.3: fileClickAction defaults to reveal and persists in SQLite settings_ext_json", async () => {
    const env = await createTestDaemon();
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const initial = await client.call("settings.get", {});
      expect(initial.settings.fileClickAction).toBe("reveal");

      const updated = await client.call("settings.update", { fileClickAction: "open" });
      expect(updated.settings.fileClickAction).toBe("open");

      // Verify persistence directly via fresh settings.get read from SQLite
      const reloaded = await client.call("settings.get", {});
      expect(reloaded.settings.fileClickAction).toBe("open");

      const reverted = await client.call("settings.update", { fileClickAction: "reveal" });
      expect(reverted.settings.fileClickAction).toBe("reveal");

      await client.close();
    } finally {
      await env.cleanup();
    }
  });
});
