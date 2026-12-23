import { describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { connect as netConnect } from "node:net";
import { join } from "node:path";
import {
  evaluateRpcAccess,
  formatVisualReviewSummaryMd,
  normalizeVisualPins,
  type AnnaServerEvent,
} from "@anna/shared";
import { buildBrowserAppArgs, buildDefaultLocalBrowserSpec } from "../src/server/visual-review-browser.ts";
import { buildNshHotPreviewArgs, readNshManifestInfo } from "../src/server/visual-review-nsh.ts";
import {
  buildVisualReviewOverlayScript,
  injectVisualReviewOverlayIntoHtml,
  VISUAL_REVIEW_API_PINS_PATH,
  VISUAL_REVIEW_API_STATE_PATH,
  VISUAL_REVIEW_API_SUBMIT_PATH,
  VISUAL_REVIEW_OVERLAY_SCRIPT_PATH,
  VISUAL_REVIEW_SCRIPT_MARKER,
  VISUAL_REVIEW_TOKEN_HEADER,
} from "../src/server/visual-review-overlay.ts";
import {
  ANNA_VISUAL_REVIEW_HOP_HEADER,
  discoverVisualReviewTargets,
  resolveSafeStaticFile,
  validateVisualReviewTargetUrl,
} from "../src/server/visual-review-service.ts";
import { createTempDir, createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

function extractOverlayToken(script: string): string {
  const match = /"token"\s*:\s*"([a-f0-9]+)"/.exec(script);
  if (!match?.[1]) {
    throw new Error("Failed to extract session token from overlay script");
  }
  return match[1];
}

/** Sends a raw HTTP/1.1 GET request without WHATWG URL client normalization (like `curl --path-as-is`). */
function rawHttpGetStatus(port: number, rawPath: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const sock = netConnect({ host: "127.0.0.1", port }, () => {
      sock.write(`GET ${rawPath} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`);
    });
    const chunks: Buffer[] = [];
    sock.on("data", (c) => chunks.push(typeof c === "string" ? Buffer.from(c) : c));
    sock.on("error", reject);
    sock.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const statusMatch = /^HTTP\/1\.\d\s+(\d+)/.exec(raw);
      const sepIdx = raw.indexOf("\r\n\r\n");
      resolve({
        status: statusMatch ? Number(statusMatch[1]) : 0,
        body: sepIdx >= 0 ? raw.slice(sepIdx + 4) : raw,
      });
    });
  });
}

describe("T126: Web / nsh Independent Visual Pin Annotator (visualReview.*)", () => {
  test("T126.1 Static directory preview (website + nsh web wasm): HTML overlay injection, Shadow DOM script syntax, SPA fallback & traversal/symlink defense", async () => {
    const root = createTempDir("anna-t126-static-");
    const siteDir = join(root, "dist-web");
    const subDir = join(siteDir, "sub");
    mkdirSync(subDir, { recursive: true });
    writeFileSync(join(root, "secret.txt"), "TOP_SECRET_OUTSIDE_ROOT", "utf8");
    writeFileSync(
      join(siteDir, "index.html"),
      "<!doctype html><html><head><title>ANNA Web</title></head><body><main><h1>Hello Visual Review</h1></main></body></html>",
      "utf8",
    );
    writeFileSync(join(siteDir, "app.js"), "console.log('app');", "utf8");
    writeFileSync(join(siteDir, "runtime.wasm"), new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));
    writeFileSync(join(subDir, "index.html"), "<html><body><h2>Sub Page</h2></body></html>", "utf8");

    // Optional symlink escape test (skip symlink creation if OS permissions disallow it)
    let symlinkCreated = false;
    try {
      symlinkSync(join(root, "secret.txt"), join(siteDir, "escape.txt"));
      symlinkCreated = true;
    } catch {
      // Windows without Developer Mode may disallow file symlinks
    }

    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const opened = await client.call("visualReview.open", {
        targetDir: siteDir,
        conversationKey: "anna:global",
        title: "官网预览",
        openBrowserApp: true, // In bun test runtime, must gracefully degrade without launching GUI
      });

      const session = opened.session;
      expect(session.status).toBe("active");
      expect(session.targetKind).toBe("dir");
      expect(session.proxyUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//);
      expect(session.proxyPort).toBeGreaterThan(0);
      expect(session.browserAppLaunched).toBe(false);
      expect(session.pinCount).toBe(0);

      // 1. HTML index gets overlay script injected exactly once before </body>
      const htmlRes = await fetch(session.proxyUrl);
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get("content-type")).toContain("text/html");
      expect(htmlRes.headers.get("x-anna-visual-review")).toBe("1");
      const htmlText = await htmlRes.text();
      expect(htmlText).toContain(VISUAL_REVIEW_OVERLAY_SCRIPT_PATH);
      expect(htmlText).toContain(VISUAL_REVIEW_SCRIPT_MARKER);
      expect(htmlText.indexOf(VISUAL_REVIEW_OVERLAY_SCRIPT_PATH)).toBeLessThan(htmlText.indexOf("</body>"));
      // Idempotency helper check
      expect(injectVisualReviewOverlayIntoHtml(htmlText)).toBe(htmlText);

      // 2. Overlay JS is valid self-contained Shadow DOM script
      const baseOrigin = `http://127.0.0.1:${session.proxyPort}`;
      const overlayRes = await fetch(`${baseOrigin}${VISUAL_REVIEW_OVERLAY_SCRIPT_PATH}`);
      expect(overlayRes.status).toBe(200);
      expect(overlayRes.headers.get("content-type")).toContain("application/javascript");
      const overlayJs = await overlayRes.text();
      expect(() => new Function(overlayJs)).not.toThrow();
      const _savedMockEl = class {};
      void _savedMockEl;
      // V2 overlay checks (see T126.8 for full interactive drag & edge-snap verification)
      expect(overlayJs).toContain('attachShadow({ mode: "open" })');
      expect(overlayJs).toContain("window.self !== window.top");
      expect(overlayJs).toContain('let mode = "browse";');
      expect(overlayJs).toContain('let collapsed = true;');
      expect(overlayJs).toContain('data-act="collapse"');
      expect(overlayJs).toContain('setAttribute("data-act", "expand")');
      expect(overlayJs).toContain("落针批注");
      expect(overlayJs).toContain("汇总发给 Agent");
      expect(overlayJs).toContain(VISUAL_REVIEW_API_SUBMIT_PATH);

      // 3. Non-HTML assets (.js, .wasm) are served untouched with proper MIME types
      const jsRes = await fetch(`${baseOrigin}/app.js`);
      expect(jsRes.status).toBe(200);
      expect(jsRes.headers.get("content-type")).toContain("application/javascript");
      expect(await jsRes.text()).toBe("console.log('app');");

      const wasmRes = await fetch(`${baseOrigin}/runtime.wasm`);
      expect(wasmRes.status).toBe(200);
      expect(wasmRes.headers.get("content-type")).toBe("application/wasm");
      const wasmBytes = new Uint8Array(await wasmRes.arrayBuffer());
      expect(Array.from(wasmBytes.slice(0, 4))).toEqual([0x00, 0x61, 0x73, 0x6d]);

      // 4. Subdirectory & SPA fallback vs missing asset 404
      const subRes = await fetch(`${baseOrigin}/sub/`);
      expect(subRes.status).toBe(200);
      expect(await subRes.text()).toContain("<h2>Sub Page</h2>");

      const spaRes = await fetch(`${baseOrigin}/pricing`, { headers: { accept: "text/html" } });
      expect(spaRes.status).toBe(200);
      expect(await spaRes.text()).toContain("Hello Visual Review");

      const missingAsset = await fetch(`${baseOrigin}/missing.js`);
      expect(missingAsset.status).toBe(404);

      // 5. Path traversal & symlink defense (raw wire HTTP without URL normalization + direct unit checks)
      const trav1 = await rawHttpGetStatus(session.proxyPort, "/../secret.txt");
      expect([400, 403, 404]).toContain(trav1.status);
      expect(trav1.body).not.toContain("TOP_SECRET");
      const trav2 = await rawHttpGetStatus(session.proxyPort, "/%2e%2e/secret.txt");
      expect([400, 403, 404]).toContain(trav2.status);
      expect(trav2.body).not.toContain("TOP_SECRET");
      const trav3 = await rawHttpGetStatus(session.proxyPort, "/sub/..%5c..%5csecret.txt");
      expect(trav3.status).toBe(403);
      expect(trav3.body).not.toContain("TOP_SECRET");
      const trav4 = await rawHttpGetStatus(session.proxyPort, "/%5c..%5csecret.txt");
      expect(trav4.status).toBe(403);
      expect(trav4.body).not.toContain("TOP_SECRET");

      const directTrav = resolveSafeStaticFile(siteDir, "/../secret.txt");
      expect(directTrav.ok).toBe(false);
      if (!directTrav.ok) expect(directTrav.status).toBe(403);
      const directEncodedTrav = resolveSafeStaticFile(siteDir, "/%2e%2e/secret.txt");
      expect(directEncodedTrav.ok).toBe(false);
      if (!directEncodedTrav.ok) expect(directEncodedTrav.status).toBe(403);
      expect(resolveSafeStaticFile(siteDir, "/index.html\0.png").ok).toBe(false);
      if (symlinkCreated) {
        const symRes = await fetch(`${baseOrigin}/escape.txt`);
        expect(symRes.status).toBe(403);
      }

      // 6. Internal API requires valid per-session token
      const unauthState = await fetch(`${baseOrigin}${VISUAL_REVIEW_API_STATE_PATH}`);
      expect(unauthState.status).toBe(403);
      const wrongTokenSubmit = await fetch(`${baseOrigin}${VISUAL_REVIEW_API_SUBMIT_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json", [VISUAL_REVIEW_TOKEN_HEADER]: "wrong-token" },
        body: JSON.stringify({ pins: [] }),
      });
      expect(wrongTokenSubmit.status).toBe(403);
    } finally {
      client.close();
      await env.cleanup();
    }
  });

  test("T126.2 Local Web URL reverse proxy: HTML injection, CSP strip, redirect rewrite, SSRF block & proxy loop 508", async () => {
    let upstreamPort = 0;
    const upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req): Response {
        const url = new URL(req.url);
        if (url.pathname === "/page") {
          return new Response(
            `<!doctype html><html><body><button id="cta">Buy ${url.searchParams.get("plan") ?? "pro"}</button></body></html>`,
            {
              status: 200,
              headers: {
                "content-type": "text/html; charset=utf-8",
                "content-security-policy": "default-src 'self'",
              },
            },
          );
        }
        if (url.pathname === "/api/ping") {
          return Response.json({ ok: true, from: "upstream" });
        }
        if (url.pathname === "/redirect") {
          return new Response(null, {
            status: 302,
            headers: { location: `http://127.0.0.1:${upstreamPort}/page?plan=team` },
          });
        }
        return new Response("not found", { status: 404 });
      },
    });
    upstreamPort = upstream.port ?? 0;

    const launchedUrls: string[] = [];
    const env = await createTestDaemon({
      visualReviewOptions: {
        browserLauncher: (proxyUrl) => {
          launchedUrls.push(proxyUrl);
          return {
            launched: true,
            command: `chrome ${buildBrowserAppArgs(proxyUrl).join(" ")}`,
          };
        },
      },
    });
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      // SSRF guard checks
      expect(() => validateVisualReviewTargetUrl("https://example.com/")).toThrow(/SSRF/i);
      expect(() => validateVisualReviewTargetUrl("http://169.254.169.254/latest/meta-data")).toThrow(/SSRF/i);
      expect(() => validateVisualReviewTargetUrl("http://192.168.1.50:3000")).toThrow(/SSRF/i);
      expect(() => validateVisualReviewTargetUrl("file:///etc/passwd")).toThrow(/protocol/i);
      expect(() => validateVisualReviewTargetUrl("http://user:pass@127.0.0.1:3000")).toThrow(/credentials/i);
      expect(() => validateVisualReviewTargetUrl(`http://127.0.0.1:${env.daemon.gateway.port}`, env.daemon.gateway.port)).toThrow(/own listening port/i);

      await expect(
        client.call("visualReview.open", {
          targetUrl: "https://evil.example.com/admin",
          conversationKey: "anna:global",
        }),
      ).rejects.toThrow(/SSRF|loopback/i);

      // Valid local Web URL reverse proxy + browser launcher verification
      const opened = await client.call("visualReview.open", {
        targetUrl: `http://127.0.0.1:${upstream.port}/page?plan=enterprise`,
        conversationKey: "anna:global",
        openBrowserApp: true,
      });

      const session = opened.session;
      expect(session.targetKind).toBe("url");
      expect(session.proxyUrl).toBe(`http://127.0.0.1:${session.proxyPort}/page?plan=enterprise`);
      expect(session.browserAppLaunched).toBe(true);
      expect(session.browserCommand).toContain(`--app=${session.proxyUrl}`);
      expect(launchedUrls).toEqual([session.proxyUrl]);

      // Proxied HTML injects overlay & strips blocking CSP
      const htmlRes = await fetch(session.proxyUrl);
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get("content-security-policy")).toBeNull();
      expect(htmlRes.headers.get("x-anna-visual-review")).toBe("1");
      const html = await htmlRes.text();
      expect(html).toContain("Buy enterprise");
      expect(html).toContain(VISUAL_REVIEW_OVERLAY_SCRIPT_PATH);

      // Proxied JSON API passes through untouched
      const apiRes = await fetch(`http://127.0.0.1:${session.proxyPort}/api/ping`);
      expect(apiRes.status).toBe(200);
      expect(await apiRes.json()).toEqual({ ok: true, from: "upstream" });

      // Redirect Location is rewritten to stay on proxy origin
      const redirRes = await fetch(`http://127.0.0.1:${session.proxyPort}/redirect`, { redirect: "manual" });
      expect(redirRes.status).toBe(302);
      expect(redirRes.headers.get("location")).toBe(`http://127.0.0.1:${session.proxyPort}/page?plan=team`);

      // Loop detection header returns 508
      const loopRes = await fetch(`http://127.0.0.1:${session.proxyPort}/page`, {
        headers: { [ANNA_VISUAL_REVIEW_HOP_HEADER]: "1" },
      });
      expect(loopRes.status).toBe(508);
    } finally {
      upstream.stop(true);
      client.close();
      await env.cleanup();
    }
  });

  test("T126.3 End-to-end pin staging, overlay POST submit (Composer staging), RPC submit (autoSend), shutdown cleanup & RBAC", async () => {
    const siteDir = createTempDir("anna-t126-submit-");
    writeFileSync(join(siteDir, "index.html"), "<html><body><header>Header</header><button id='go'>Start</button></body></html>", "utf8");

    const receivedPrompts: string[] = [];
    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        receivedPrompts.push(req.prompt);
        return { text: "已收到视觉批注并定位到样式修改点。", externalSid: "vr-sid-1", costUsd: 0, exitCode: 0, aborted: false };
      },
    });
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const { session } = await client.call("visualReview.open", {
        targetDir: siteDir,
        conversationKey: "anna:global",
        title: "首页改版走查",
        openBrowserApp: false,
        autoSendToConversation: false,
      });

      const baseOrigin = `http://127.0.0.1:${session.proxyPort}`;
      const overlayJs = await (await fetch(`${baseOrigin}${VISUAL_REVIEW_OVERLAY_SCRIPT_PATH}`)).text();
      const vrToken = extractOverlayToken(overlayJs);

      const samplePins = [
        {
          index: 2, // intentionally out-of-order to verify deterministic re-indexing
          x: 0.5125,
          y: 0.42,
          selector: "button#go",
          tagName: "BUTTON",
          textSnippet: "Start",
          computedStyleSummary: "140x40px; font:14px/20px 600; bg:rgb(94, 129, 172); radius:8px",
          comment: "主按钮圆角改为 10px，左右内边距加大到 20px",
          viewport: { width: 1280, height: 800, devicePixelRatio: 2 },
          rect: { x: 580, y: 316, width: 140, height: 40 },
          pageUrl: "/",
          screenshotDataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        },
        {
          index: 1,
          x: 0.15,
          y: 0.08,
          selector: "header",
          tagName: "header",
          textSnippet: "Header",
          computedStyleSummary: "1280x56px; color:rgb(236, 239, 244)",
          comment: "顶部导航栏高度压紧至 48px 并加底部细分割线",
          viewport: { width: 1280, height: 800, devicePixelRatio: 2 },
          pageUrl: "/",
        },
      ];

      // 1. Stage pins via overlay PUT /api/pins -> emits visualReview.sessionUpdated
      const putRes = await fetch(`${baseOrigin}${VISUAL_REVIEW_API_PINS_PATH}`, {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          [VISUAL_REVIEW_TOKEN_HEADER]: vrToken,
        },
        body: JSON.stringify({ pins: samplePins }),
      });
      expect(putRes.status).toBe(200);

      await waitUntil(() =>
        client.events.some(
          (ev): ev is AnnaServerEvent<"visualReview.sessionUpdated"> =>
            ev.type === "visualReview.sessionUpdated" &&
            ev.payload.session.id === session.id &&
            ev.payload.session.pinCount === 2,
        ),
      );

      const listed = await client.call("visualReview.list", { conversationKey: "anna:global" });
      expect(listed.sessions).toHaveLength(1);
      expect(listed.sessions[0]?.pinCount).toBe(2);
      expect(listed.sessions[0]?.pins.map((p) => p.index)).toEqual([1, 2]);

      // 2. Submit via overlay POST /api/submit (autoSend = false -> Composer preview without polluting main chat queue)
      const postRes = await fetch(`${baseOrigin}${VISUAL_REVIEW_API_SUBMIT_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [VISUAL_REVIEW_TOKEN_HEADER]: vrToken,
        },
        body: JSON.stringify({
          pageUrl: "/",
          note: "优先保证桌面 1280px 视觉节奏紧凑",
        }),
      });
      expect(postRes.status).toBe(200);
      const postJson = (await postRes.json()) as {
        ok: boolean;
        submission: {
          autoSent: boolean;
          summaryMd: string;
          pins: Array<{ index: number; selector: string }>;
        };
      };
      expect(postJson.ok).toBe(true);
      expect(postJson.submission.autoSent).toBe(false);
      expect(postJson.submission.pins.map((p) => p.index)).toEqual([1, 2]);
      expect(postJson.submission.summaryMd).toContain("### 视觉批注汇总（2 条） · 首页改版走查");
      expect(postJson.submission.summaryMd).toContain("#### #1 `<header>`");
      expect(postJson.submission.summaryMd).toContain("顶部导航栏高度压紧至 48px 并加底部细分割线");
      expect(postJson.submission.summaryMd).toContain("#### #2 `<button>`");
      expect(postJson.submission.summaryMd).toContain("`button#go`");
      expect(postJson.submission.summaryMd).toContain("主按钮圆角改为 10px，左右内边距加大到 20px");
      expect(postJson.submission.summaryMd).toContain("附带截图");

      // Verify visualReview.submitted event arrived & main chat history stayed clean
      await waitUntil(() =>
        client.events.some(
          (ev): ev is AnnaServerEvent<"visualReview.submitted"> =>
            ev.type === "visualReview.submitted" && ev.payload.session.id === session.id,
        ),
      );
      const submittedEv = client.events.find(
        (ev): ev is AnnaServerEvent<"visualReview.submitted"> =>
          ev.type === "visualReview.submitted" && ev.payload.session.id === session.id,
      );
      expect(submittedEv?.payload.submission.autoSent).toBe(false);
      const historyBeforeAutoSend = await client.call("chat.history", { channel: "anna" });
      expect(historyBeforeAutoSend.messages).toHaveLength(0);

      // 3. Submit via RPC `visualReview.submit` with `autoSend: true` -> dispatches directly to anna:global
      const autoSentRes = await client.call("visualReview.submit", {
        sessionId: session.id,
        autoSend: true,
        pins: [
          {
            index: 1,
            x: 0.5,
            y: 0.5,
            selector: "button#go",
            tagName: "button",
            textSnippet: "Start",
            computedStyleSummary: "140x40px",
            comment: "按钮 hover 态亮度微提 8%",
            viewport: { width: 1280, height: 800 },
          },
        ],
      });
      expect(autoSentRes.submission.autoSent).toBe(true);
      expect(autoSentRes.submission.dispatchedMessageId).toBeTruthy();

      await waitUntil(() => receivedPrompts.length >= 1, 5_000);
      expect(receivedPrompts[0]).toContain("按钮 hover 态亮度微提 8%");
      expect(receivedPrompts[0]).toContain("`button#go`");

      const historyAfterAutoSend = await client.call("chat.history", { channel: "anna" });
      expect(historyAfterAutoSend.messages.some((m) => m.contentMd.includes("按钮 hover 态亮度微提 8%"))).toBe(true);

      // 4. Close session explicitly -> proxy port shuts down cleanly
      const closedRes = await client.call("visualReview.close", { sessionId: session.id });
      expect(closedRes.closed).toBe(true);
      await expect(fetch(session.proxyUrl)).rejects.toThrow();

      // Open a second session and verify daemon.stop() shuts down active proxy servers automatically
      const second = await client.call("visualReview.open", {
        targetDir: siteDir,
        conversationKey: "anna:global",
        openBrowserApp: false,
      });
      const secondUrl = second.session.proxyUrl;
      expect((await fetch(secondUrl)).status).toBe(200);

      // 5. Pure shared formatter & RBAC matrix checks
      const normalized = normalizeVisualPins([
        {
          index: 3,
          x: 1.5, // clamped to 1
          y: -0.2, // clamped to 0
          selector: "  .hero > h1  ",
          tagName: "H1",
          textSnippet: "Build faster",
          computedStyleSummary: "font:32px/40px",
          comment: "标题字重调整为 700",
          viewport: { width: 1440, height: 900 },
        },
      ]);
      expect(normalized[0]?.index).toBe(1);
      expect(normalized[0]?.x).toBe(1);
      expect(normalized[0]?.y).toBe(0);
      expect(normalized[0]?.tagName).toBe("h1");
      const formatted = formatVisualReviewSummaryMd({
        targetKind: "url",
        targetUrl: "http://127.0.0.1:4179",
        pins: normalized,
      });
      expect(formatted).toContain("`http://127.0.0.1:4179`");
      expect(formatted).toContain("#### #1 `<h1>`");

      expect(evaluateRpcAccess("visualReview.open", { role: "local_owner", source: "local_ws" }).allowed).toBe(true);
      expect(evaluateRpcAccess("visualReview.open", { role: "remote_admin", source: "relay" }).allowed).toBe(false);
      expect(evaluateRpcAccess("visualReview.list", { role: "remote_viewer", source: "relay" }).allowed).toBe(true);
      expect(evaluateRpcAccess("visualReview.submit", { role: "remote_viewer", source: "relay" }).allowed).toBe(false);
      expect(evaluateRpcAccess("visualReview.submit", { role: "remote_operator", source: "relay" }).allowed).toBe(true);
      expect(evaluateRpcAccess("visualReview.close", { role: "bot_worker", source: "bot" }).allowed).toBe(false);

      // Shutdown daemon and verify second proxy server is cleanly torn down
      client.close();
      await env.cleanup();
      await expect(fetch(secondUrl)).rejects.toThrow();
    } catch (err) {
      client.close();
      await env.cleanup();
      throw err;
    }
  });

  test("T126.4 Project & TaskCard binding, auto-enrichment, filtered list & submit Markdown/event context", async () => {
    const launchedUrls: string[] = [];
    const env = await createTestDaemon({
      visualReviewOptions: {
        browserLauncher: (proxyUrl) => {
          launchedUrls.push(proxyUrl);
          return { launched: true, command: `chrome --app=${proxyUrl}` };
        },
      },
    });
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoA = await createTestGitRepo(env.tempRoot, "vr-proj-alpha");
      const repoB = await createTestGitRepo(env.tempRoot, "vr-proj-beta");
      const siteA = join(repoA, "apps", "website");
      const siteB = join(repoB, "dist");
      mkdirSync(siteA, { recursive: true });
      mkdirSync(siteB, { recursive: true });
      writeFileSync(join(siteA, "index.html"), "<html><body><h1>Alpha</h1></body></html>", "utf8");
      writeFileSync(join(siteB, "index.html"), "<html><body><h1>Beta</h1></body></html>", "utf8");

      const { project: projA } = await client.call("project.create", {
        name: "ProjAlpha",
        rootPath: repoA,
      });
      const { project: projB } = await client.call("project.create", {
        name: "ProjBeta",
        rootPath: repoB,
      });

      const workerA = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: projA.id,
        code: "FE-ALPHA",
        taskTitle: "官网首屏改版",
        isolationMode: "direct",
        autoStart: false,
      });
      const cardA = env.daemon.taskCardService.onWorkerDispatched({
        project: env.daemon.repos.projects.getById(projA.id)!,
        subAgent: env.daemon.repos.subAgents.getById(workerA.id)!,
        titleHint: "官网首屏改版",
      });
      expect(cardA.code).toBe("C-001");

      const workerB = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: projB.id,
        code: "FE-BETA",
        taskTitle: "控制台样式优化",
        isolationMode: "direct",
        autoStart: false,
      });
      const cardB = env.daemon.taskCardService.onWorkerDispatched({
        project: env.daemon.repos.projects.getById(projB.id)!,
        subAgent: env.daemon.repos.subAgents.getById(workerB.id)!,
        titleHint: "控制台样式优化",
      });
      expect(cardB.code).toBe("C-001");

      // Open session on ProjAlpha + cardA with openWindow: false (no focus steal)
      const openedA = await client.call("visualReview.open", {
        targetDir: siteA,
        projectId: projA.id,
        taskCardId: cardA!.id,
        title: "Alpha 官网走查",
        openWindow: false,
      });
      expect(openedA.reused).toBe(false);
      expect(openedA.session.projectId).toBe(projA.id);
      expect(openedA.session.projectName).toBe("ProjAlpha");
      expect(openedA.session.taskCardId).toBe(cardA!.id);
      expect(openedA.session.taskCardCode).toBe(cardA!.code);
      expect(openedA.session.taskCardTitle).toBe(cardA!.title);
      expect(openedA.session.browserAppLaunched).toBe(false);
      expect(launchedUrls).toHaveLength(0);

      // Open session on ProjBeta + cardB
      const openedB = await client.call("visualReview.open", {
        targetDir: siteB,
        projectId: projB.id,
        taskCardId: cardB!.code, // lookup by taskCardCode also works
        openWindow: false,
      });
      expect(openedB.session.projectId).toBe(projB.id);
      expect(openedB.session.projectName).toBe("ProjBeta");
      expect(openedB.session.taskCardId).toBe(cardB!.id);
      expect(openedB.session.taskCardCode).toBe(cardB!.code);

      // Filter list by projectId & taskCardId (by ID and by Code)
      const listA = await client.call("visualReview.list", { projectId: projA.id });
      expect(listA.sessions.map((s) => s.id)).toEqual([openedA.session.id]);

      const listBByCard = await client.call("visualReview.list", {
        projectId: projB.id,
        taskCardId: cardB!.code,
      });
      expect(listBByCard.sessions.map((s) => s.id)).toEqual([openedB.session.id]);

      const listMismatch = await client.call("visualReview.list", {
        projectId: projA.id,
        taskCardId: cardB!.id,
      });
      expect(listMismatch.sessions).toHaveLength(0);

      // Submit pins and verify projectName & taskCardCode in Markdown summary and real-time event
      const submitted = await client.call("visualReview.submit", {
        sessionId: openedA.session.id,
        autoSend: false,
        pins: [
          {
            index: 1,
            x: 0.4,
            y: 0.2,
            selector: "h1",
            tagName: "h1",
            textSnippet: "Alpha",
            computedStyleSummary: "font:32px",
            comment: "主标题字号增大到 40px",
            viewport: { width: 1280, height: 800 },
          },
        ],
      });
      expect(submitted.submission.projectName).toBe("ProjAlpha");
      expect(submitted.submission.taskCardCode).toBe(cardA!.code);
      expect(submitted.submission.summaryMd).toContain("- **关联项目**：ProjAlpha");
      expect(submitted.submission.summaryMd).toContain(`- **关联任务卡**：\`${cardA!.code}\``);

      await waitUntil(() =>
        client.events.some(
          (ev): ev is AnnaServerEvent<"visualReview.submitted"> =>
            ev.type === "visualReview.submitted" &&
            ev.payload.submission.submissionId === submitted.submission.submissionId,
        ),
      );
      const ev = client.events.find(
        (e): e is AnnaServerEvent<"visualReview.submitted"> =>
          e.type === "visualReview.submitted" &&
          e.payload.submission.submissionId === submitted.submission.submissionId,
      );
      expect(ev?.payload.submission.projectName).toBe("ProjAlpha");
      expect(ev?.payload.submission.taskCardCode).toBe(cardA!.code);
      expect(ev?.payload.session.projectName).toBe("ProjAlpha");
      expect(ev?.payload.session.taskCardCode).toBe(cardA!.code);
    } finally {
      client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T126.5 Same-origin idempotent reuse across dir & URL modes, on-demand window launch & isolation across project/card", async () => {
    const upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response("<html><body><p>dev server</p></body></html>", { headers: { "content-type": "text/html" } }),
    });
    const launchedUrls: string[] = [];
    const env = await createTestDaemon({
      visualReviewOptions: {
        browserLauncher: (proxyUrl) => {
          launchedUrls.push(proxyUrl);
          return { launched: true, command: `chrome --app=${proxyUrl}` };
        },
      },
    });
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const siteDir = createTempDir("anna-t126-reuse-");
      writeFileSync(join(siteDir, "index.html"), "<html><body>Reuse</body></html>", "utf8");

      // 1. Dir mode: open silently, then re-open same (projectId, taskCardId, dir) with openWindow: true + new title
      const firstDir = await client.call("visualReview.open", {
        targetDir: siteDir,
        projectId: "proj-1",
        taskCardId: "card-1",
        title: "初版预览",
        openWindow: false,
      });
      expect(firstDir.reused).toBe(false);
      expect(launchedUrls).toHaveLength(0);

      const secondDir = await client.call("visualReview.open", {
        targetDir: `${siteDir}/`,
        projectId: "proj-1",
        taskCardId: "card-1",
        title: "更新后标题",
        openWindow: true,
      });
      expect(secondDir.reused).toBe(true);
      expect(secondDir.session.id).toBe(firstDir.session.id);
      expect(secondDir.session.proxyPort).toBe(firstDir.session.proxyPort);
      expect(secondDir.session.proxyUrl).toBe(firstDir.session.proxyUrl);
      expect(secondDir.session.title).toBe("更新后标题");
      expect(secondDir.session.browserAppLaunched).toBe(true);
      expect(launchedUrls).toEqual([firstDir.session.proxyUrl]);

      // Different taskCardId gets its own isolated session & port
      const otherCard = await client.call("visualReview.open", {
        targetDir: siteDir,
        projectId: "proj-1",
        taskCardId: "card-2",
        openWindow: false,
      });
      expect(otherCard.reused).toBe(false);
      expect(otherCard.session.id).not.toBe(firstDir.session.id);
      expect(otherCard.session.proxyPort).not.toBe(firstDir.session.proxyPort);

      // 2. URL mode: trailing slash normalization reuses live proxy port
      const firstUrl = await client.call("visualReview.open", {
        targetUrl: `http://127.0.0.1:${upstream.port}`,
        projectId: "proj-1",
        taskCardId: "card-1",
        openWindow: false,
      });
      const secondUrl = await client.call("visualReview.open", {
        targetUrl: `http://127.0.0.1:${upstream.port}/`,
        projectId: "proj-1",
        taskCardId: "card-1",
        openWindow: false,
      });
      expect(firstUrl.reused).toBe(false);
      expect(secondUrl.reused).toBe(true);
      expect(secondUrl.session.id).toBe(firstUrl.session.id);
      expect(secondUrl.session.proxyPort).toBe(firstUrl.session.proxyPort);

      const allActive = await client.call("visualReview.list", {});
      expect(allActive.sessions).toHaveLength(3);
    } finally {
      upstream.stop(true);
      client.close();
      await env.cleanup();
    }
  });

  test("T126.6 visualReview.discoverTargets: auto-discovers static/dist/nsh_web dirs, enforces depth/cap/symlink guards & RBAC", async () => {
    const outsideDir = createTempDir("anna-t126-outside-");
    writeFileSync(join(outsideDir, "index.html"), "<html><body>OUTSIDE_SECRET</body></html>", "utf8");

    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoRoot = await createTestGitRepo(env.tempRoot, "vr-discover-proj");
      // Valid candidates
      mkdirSync(join(repoRoot, "apps", "website"), { recursive: true });
      writeFileSync(join(repoRoot, "apps", "website", "index.html"), "<html><body>Website</body></html>", "utf8");

      mkdirSync(join(repoRoot, "apps", "desktop", "dist"), { recursive: true });
      writeFileSync(join(repoRoot, "apps", "desktop", "dist", "index.html"), "<html><body>NSH Web</body></html>", "utf8");
      writeFileSync(join(repoRoot, "apps", "desktop", "dist", "anna.wasm"), new Uint8Array([0x00, 0x61, 0x73, 0x6d]));

      mkdirSync(join(repoRoot, "dist", "preview"), { recursive: true });
      writeFileSync(join(repoRoot, "dist", "preview", "index.html"), "<html><body>Dist Preview</body></html>", "utf8");

      // Ignored noisy dirs & depth-exceeded dir
      mkdirSync(join(repoRoot, "node_modules", "some-pkg"), { recursive: true });
      writeFileSync(join(repoRoot, "node_modules", "some-pkg", "index.html"), "<html></html>", "utf8");
      mkdirSync(join(repoRoot, "a", "b", "c", "d", "e"), { recursive: true });
      writeFileSync(join(repoRoot, "a", "b", "c", "d", "e", "index.html"), "<html></html>", "utf8");

      // Symlink escape attempts (skip gracefully if OS disallows symlinks without elevation)
      try {
        symlinkSync(outsideDir, join(repoRoot, "escaped-link"), "junction");
      } catch {
        // ignore if OS disallows
      }
      mkdirSync(join(repoRoot, "sym-index-dir"), { recursive: true });
      try {
        symlinkSync(join(outsideDir, "index.html"), join(repoRoot, "sym-index-dir", "index.html"));
      } catch {
        // ignore if OS disallows
      }

      const { project } = await client.call("project.create", {
        name: "DiscoverProj",
        rootPath: repoRoot,
      });

      const discovered = await client.call("visualReview.discoverTargets", {
        projectId: project.id,
      });
      expect(discovered.projectId).toBe(project.id);
      expect(discovered.projectName).toBe("DiscoverProj");
      const relPaths = discovered.targets.map((t) => t.relativePath);
      expect(relPaths).toContain("apps/desktop/dist");
      expect(relPaths).toContain("apps/website");
      expect(relPaths).toContain("dist/preview");
      expect(relPaths).not.toContain("node_modules/some-pkg");
      expect(relPaths).not.toContain("a/b/c/d/e");
      expect(relPaths).not.toContain("escaped-link");
      expect(relPaths).not.toContain("sym-index-dir");

      const nshTarget = discovered.targets.find((t) => t.relativePath === "apps/desktop/dist");
      expect(nshTarget?.kind).toBe("nsh_web");
      const websiteTarget = discovered.targets.find((t) => t.relativePath === "apps/website");
      expect(websiteTarget?.kind).toBe("static");
      const distTarget = discovered.targets.find((t) => t.relativePath === "dist/preview");
      expect(distTarget?.kind).toBe("dist");

      // Direct unit cap check
      const capped = discoverVisualReviewTargets(repoRoot, { maxResults: 2 });
      expect(capped).toHaveLength(2);

      // Non-existent project throws NOT_FOUND
      await expect(
        client.call("visualReview.discoverTargets", { projectId: "non-existent-project-id" }),
      ).rejects.toThrow(/not found/i);

      // RBAC checks for visualReview.discoverTargets
      expect(evaluateRpcAccess("visualReview.discoverTargets", { role: "local_owner", source: "local_ws" }).allowed).toBe(true);
      expect(evaluateRpcAccess("visualReview.discoverTargets", { role: "remote_viewer", source: "relay" }).allowed).toBe(true);
      expect(evaluateRpcAccess("visualReview.discoverTargets", { role: "bot_worker", source: "bot" }).allowed).toBe(false);
    } finally {
      client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T126.7 MCP tool anna_open_visual_review: ANNA & Worker hosting, idempotent reuse, security guards & shutdown cleanup", async () => {
    const outsideDir = createTempDir("anna-t126-mcp-outside-");
    writeFileSync(join(outsideDir, "index.html"), "<html><body>SECRET</body></html>", "utf8");

    const launchedUrls: string[] = [];
    const env = await createTestDaemon({
      visualReviewOptions: {
        browserLauncher: (proxyUrl) => {
          launchedUrls.push(proxyUrl);
          return { launched: true, command: `chrome --app=${proxyUrl}` };
        },
      },
    });
    const client = await TestWsClient.connect(env.wsUrl, env.token);

    async function callMcp(token: string, method: string, params: Record<string, unknown>) {
      const res = await fetch(`${env.httpUrl}/mcp?st=${token}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        result?: {
          tools?: Array<{ name: string }>;
          content?: Array<{ text: string }>;
          isError?: boolean;
        };
      };
    }

    let hostedProxyUrl = "";
    try {
      const repoA = await createTestGitRepo(env.tempRoot, "vr-mcp-a");
      const repoB = await createTestGitRepo(env.tempRoot, "vr-mcp-b");
      mkdirSync(join(repoA, "apps", "website"), { recursive: true });
      writeFileSync(join(repoA, "apps", "website", "index.html"), "<html><body><h1>MCP Hosted</h1></body></html>", "utf8");
      mkdirSync(join(repoB, "dist"), { recursive: true });
      writeFileSync(join(repoB, "dist", "index.html"), "<html><body><h1>ProjB</h1></body></html>", "utf8");

      const { project: projA } = await client.call("project.create", { name: "McpProjA", rootPath: repoA });
      const { project: projB } = await client.call("project.create", { name: "McpProjB", rootPath: repoB });

      const workerA = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: projA.id,
        code: "WEB-WORKER",
        taskTitle: "官网落地页交付",
        isolationMode: "direct",
        autoStart: false,
      });
      const cardA = env.daemon.taskCardService.onWorkerDispatched({
        project: env.daemon.repos.projects.getById(projA.id)!,
        subAgent: env.daemon.repos.subAgents.getById(workerA.id)!,
        titleHint: "官网落地页交付",
      });
      expect(cardA.code).toBe("C-001");

      const annaSession = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" });
      const workerSession = env.daemon.mcpGateway.issueSessionToken({
        roleScope: "sub_agent",
        projectId: projA.id,
        subAgentId: workerA.id,
      });

      // 1. Registered in both ANNA and Worker MCP tool catalogs
      const annaList = await callMcp(annaSession.token, "tools/list", {});
      expect(annaList.result?.tools?.some((t) => t.name === "anna_open_visual_review")).toBe(true);
      const workerList = await callMcp(workerSession.token, "tools/list", {});
      expect(workerList.result?.tools?.some((t) => t.name === "anna_open_visual_review")).toBe(true);

      // 2. ANNA opens preview via relative staticDir + taskCardCode (defaults to openWindow: false)
      const call1 = await callMcp(annaSession.token, "tools/call", {
        name: "anna_open_visual_review",
        arguments: {
          projectId: projA.id,
          taskCardId: cardA!.code,
          staticDir: "apps/website",
          title: "官网交付预览",
        },
      });
      expect(call1.result?.isError).not.toBe(true);
      const data1 = JSON.parse(call1.result!.content![0]!.text) as {
        sessionId: string;
        proxyUrl: string;
        projectId: string;
        taskCardCode: string;
        reused: boolean;
        openWindow: boolean;
        browserAppLaunched: boolean;
      };
      expect(data1.reused).toBe(false);
      expect(data1.projectId).toBe(projA.id);
      expect(data1.taskCardCode).toBe(cardA!.code);
      expect(data1.openWindow).toBe(false);
      expect(data1.browserAppLaunched).toBe(false);
      expect(data1.proxyUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//);
      expect(launchedUrls).toHaveLength(0);
      hostedProxyUrl = data1.proxyUrl;

      // Served HTML contains overlay injection
      const previewRes = await fetch(hostedProxyUrl);
      expect(previewRes.status).toBe(200);
      expect(await previewRes.text()).toContain(VISUAL_REVIEW_OVERLAY_SCRIPT_PATH);

      // Frontend receives visualReview.sessionUpdated event
      await waitUntil(() =>
        client.events.some(
          (ev): ev is AnnaServerEvent<"visualReview.sessionUpdated"> =>
            ev.type === "visualReview.sessionUpdated" &&
            ev.payload.session.id === data1.sessionId &&
            ev.payload.session.taskCardCode === cardA!.code,
        ),
      );

      // 3. Worker calling anna_open_visual_review with omitted projectId & taskCardId auto-binds and reuses!
      const call2 = await callMcp(workerSession.token, "tools/call", {
        name: "anna_open_visual_review",
        arguments: {
          staticDir: "apps/website",
        },
      });
      expect(call2.result?.isError).not.toBe(true);
      const data2 = JSON.parse(call2.result!.content![0]!.text) as {
        sessionId: string;
        proxyUrl: string;
        projectId: string;
        taskCardCode: string;
        reused: boolean;
      };
      expect(data2.reused).toBe(true);
      expect(data2.sessionId).toBe(data1.sessionId);
      expect(data2.proxyUrl).toBe(data1.proxyUrl);
      expect(data2.projectId).toBe(projA.id);
      expect(data2.taskCardCode).toBe(cardA!.code);

      // 4. Security guards: cross-project Worker block, path traversal block, SSRF block
      const crossProj = await callMcp(workerSession.token, "tools/call", {
        name: "anna_open_visual_review",
        arguments: {
          projectId: projB.id,
          staticDir: "dist",
        },
      });
      expect(crossProj.result?.isError).toBe(true);
      expect(crossProj.result?.content?.[0]?.text).toContain("FORBIDDEN");

      const traversal = await callMcp(annaSession.token, "tools/call", {
        name: "anna_open_visual_review",
        arguments: {
          projectId: projA.id,
          staticDir: outsideDir,
        },
      });
      expect(traversal.result?.isError).toBe(true);
      expect(traversal.result?.content?.[0]?.text).toContain("FORBIDDEN");

      const ssrf = await callMcp(annaSession.token, "tools/call", {
        name: "anna_open_visual_review",
        arguments: {
          projectId: projA.id,
          targetUrl: "https://example.com/secret",
        },
      });
      expect(ssrf.result?.isError).toBe(true);
      expect(ssrf.result?.content?.[0]?.text).toMatch(/SSRF|loopback/i);

      // 5. Daemon shutdown automatically cleans up MCP-hosted proxy server
      client.close();
      await env.cleanup();
      await expect(fetch(hostedProxyUrl)).rejects.toThrow();
    } catch (err) {
      client.close();
      await env.cleanup();
      throw err;
    }
  }, 30_000);

  test("T126.8 V2 Overlay starts as right-edge docked capsule in browse mode, supports free drag + left/right edge snapping, expand/collapse & skips iframes", async () => {
    const script = buildVisualReviewOverlayScript({
      sessionId: "vr_test_overlay",
      sessionToken: "deadbeef01",
      title: "UI Preview",
      targetLabel: "http://127.0.0.1:4173",
      conversationKey: "anna:global",
      autoSendToConversation: false,
    });

    type Listener = (ev: Record<string, unknown>) => void;

    class MockClassList {
      private set = new Set<string>();
      add(...names: string[]) {
        for (const n of names) if (n) this.set.add(n);
      }
      remove(...names: string[]) {
        for (const n of names) this.set.delete(n);
      }
      toggle(name: string, force?: boolean) {
        const shouldHave = force === undefined ? !this.set.has(name) : Boolean(force);
        if (shouldHave) this.set.add(name);
        else this.set.delete(name);
        return shouldHave;
      }
      contains(name: string) {
        return this.set.has(name);
      }
      setFromString(raw: string) {
        this.set.clear();
        for (const part of raw.split(/\s+/)) if (part) this.set.add(part);
      }
      toString() {
        return Array.from(this.set).join(" ");
      }
    }

    class MockElement {
      tagName: string;
      id = "";
      type = "";
      title = "";
      textContent = "";
      value = "";
      disabled = false;
      style: Record<string, string> = { cssText: "", display: "" };
      classList = new MockClassList();
      attrs = new Map<string, string>();
      children: MockElement[] = [];
      parentElement: MockElement | null = null;
      listeners = new Map<string, Listener[]>();
      shadowRoot: MockElement | null = null;
      private _innerHTML = "";
      private _named = new Map<string, MockElement>();

      constructor(tagName: string) {
        this.tagName = tagName.toUpperCase();
      }
      get className() {
        return this.classList.toString();
      }
      set className(val: string) {
        this.classList.setFromString(val);
      }
      get innerHTML() {
        return this._innerHTML;
      }
      set innerHTML(val: string) {
        this._innerHTML = val;
        this._named.clear();
        const tagRe = /<([a-z0-9]+)([^>]*?)>/gi;
        let match: RegExpExecArray | null;
        while ((match = tagRe.exec(val)) !== null) {
          const tag = match[1]!;
          const attrStr = match[2] ?? "";
          const el = new MockElement(tag);
          const classMatch = /class="([^"]*)"/.exec(attrStr);
          if (classMatch?.[1]) el.className = classMatch[1];
          const actMatch = /data-act="([^"]*)"/.exec(attrStr);
          if (actMatch?.[1]) {
            el.setAttribute("data-act", actMatch[1]);
            this._named.set(`[data-act="${actMatch[1]}"]`, el);
          }
          const roleMatch = /data-role="([^"]*)"/.exec(attrStr);
          if (roleMatch?.[1]) {
            el.setAttribute("data-role", roleMatch[1]);
            this._named.set(`[data-role="${roleMatch[1]}"]`, el);
          }
          this.children.push(el);
        }
      }
      setAttribute(name: string, val: string) {
        this.attrs.set(name, val);
      }
      getAttribute(name: string) {
        return this.attrs.get(name) ?? null;
      }
      appendChild(child: MockElement) {
        child.parentElement = this;
        this.children.push(child);
        return child;
      }
      attachShadow() {
        const root = new MockElement("shadow-root");
        this.shadowRoot = root;
        return root;
      }
      contains(node: unknown): boolean {
        if (node === this) return true;
        if (this.shadowRoot && this.shadowRoot.contains(node)) return true;
        return this.children.some((c) => c.contains(node));
      }
      querySelector(sel: string) {
        return this._named.get(sel) ?? null;
      }
      addEventListener(type: string, fn: Listener) {
        const arr = this.listeners.get(type) ?? [];
        arr.push(fn);
        this.listeners.set(type, arr);
      }
      dispatch(type: string, ev: Record<string, unknown>) {
        for (const fn of this.listeners.get(type) ?? []) {
          fn(ev);
        }
      }
      click() {
        this.dispatch("click", {
          preventDefault() {},
          stopPropagation() {},
          target: this,
          composedPath: () => [this],
        });
      }
      getBoundingClientRect() {
        const left = Number.parseFloat(this.style.left || "40") || 40;
        const top = Number.parseFloat(this.style.top || "80") || 80;
        const width = this.classList.contains("vr-toolbar") ? 296 : this.classList.contains("vr-mini-pill") ? 96 : 120;
        const height = this.classList.contains("vr-toolbar") ? 160 : 36;
        return { left, top, width, height };
      }
      focus() {}
    }

    const pageButton = new MockElement("button");
    pageButton.id = "cta";
    pageButton.textContent = "Get Started";
    const docEl = new MockElement("html");
    const windowListeners = new Map<string, Listener[]>();
    const sessionStore = new Map<string, string>();
    const mockWindow: Record<string, unknown> & {
      dispatch: (type: string, ev: Record<string, unknown>) => void;
    } = {
      __ANNA_VISUAL_REVIEW_MOUNTED__: false,
      location: { pathname: "/", search: "", hash: "" },
      innerWidth: 1280,
      innerHeight: 800,
      devicePixelRatio: 1,
      scrollX: 0,
      scrollY: 0,
      sessionStorage: {
        getItem: (k: string) => sessionStore.get(k) ?? null,
        setItem: (k: string, v: string) => {
          sessionStore.set(k, v);
        },
      },
      getComputedStyle: () => ({
        display: "inline-block",
        fontSize: "14px",
        lineHeight: "20px",
        fontWeight: "600",
        color: "rgb(255, 255, 255)",
        backgroundColor: "rgb(94, 129, 172)",
        borderRadius: "6px",
        padding: "8px 16px",
      }),
      addEventListener(type: string, fn: Listener) {
        const arr = windowListeners.get(type) ?? [];
        arr.push(fn);
        windowListeners.set(type, arr);
      },
      dispatch(type: string, ev: Record<string, unknown>) {
        for (const fn of windowListeners.get(type) ?? []) fn(ev);
      },
    };
    mockWindow.self = mockWindow;
    mockWindow.top = mockWindow;
    const mockDocument = {
      readyState: "complete",
      documentElement: docEl,
      body: new MockElement("body"),
      createElement: (tag: string) => new MockElement(tag),
      getElementById: (id: string) => docEl.children.find((c) => c.id === id) ?? null,
      elementFromPoint: () => pageButton,
      querySelectorAll: () => [pageButton],
      addEventListener() {},
    };
    const mockFetch = async () => ({
      ok: true,
      json: async () => ({
        pins: [
          {
            id: "pin_1",
            index: 1,
            x: 0.2,
            y: 0.3,
            selector: "#cta",
            tagName: "button",
            comment: "按钮配色微调",
            pageUrl: "/",
          },
        ],
      }),
    });

    const runner = new Function("window", "document", "Node", "Element", "fetch", "setTimeout", "clearTimeout", script);
    runner(mockWindow, mockDocument, MockElement, MockElement, mockFetch, () => 0, () => {});
    await new Promise((resolve) => setTimeout(resolve, 10));

    const host = docEl.children[0]!;
    const shadow = host.shadowRoot!;
    const hoverBox = shadow.children.find((c) => c.className.includes("vr-hover-box"))!;
    const pinsLayer = shadow.children.find((c) => c.className.includes("vr-pins-layer"))!;
    const toolbar = shadow.children.find((c) => c.className.includes("vr-toolbar"))!;
    const miniPill = shadow.children.find((c) => c.className.includes("vr-mini-pill"))!;
    const popover = shadow.children.find((c) => c.className.includes("vr-popover"))!;

    const dragHandle = toolbar.querySelector('[data-role="drag-handle"]')!;
    const btnBrowse = toolbar.querySelector('[data-act="mode-browse"]')!;
    const btnPin = toolbar.querySelector('[data-act="mode-pin"]')!;
    const btnCollapse = toolbar.querySelector('[data-act="collapse"]')!;
    const miniCount = miniPill.querySelector('[data-role="mini-count"]')!;

    // 1. V2 default state: unobtrusive right-edge docked capsule, browse mode active, zero interception
    expect(btnBrowse.classList.contains("active")).toBe(true);
    expect(btnPin.classList.contains("active")).toBe(false);
    expect(toolbar.classList.contains("hidden")).toBe(true);
    expect(pinsLayer.classList.contains("hidden")).toBe(true);
    expect(miniPill.classList.contains("visible")).toBe(true);
    expect(miniPill.getAttribute("data-dock")).toBe("right");
    expect(miniPill.classList.contains("dock-right")).toBe(true);
    expect(miniCount.textContent).toBe("1");
    expect(miniCount.classList.contains("visible")).toBe(true);

    // Mousemove & click in default browse/collapsed mode do NOT show blue hover box or intercept page clicks
    mockWindow.dispatch("mousemove", { clientX: 60, clientY: 90 });
    expect(hoverBox.style.display).toBe("none");
    let browseClickPrevented = false;
    mockWindow.dispatch("click", {
      clientX: 60,
      clientY: 90,
      target: pageButton,
      composedPath: () => [pageButton],
      preventDefault: () => { browseClickPrevented = true; },
      stopPropagation: () => {},
    });
    expect(browseClickPrevented).toBe(false);
    expect(popover.style.display).not.toBe("block");

    // 2. Drag edge capsule across viewport to left side -> snaps magnetically to left edge & suppresses click
    miniPill.dispatch("pointerdown", { button: 0, clientX: 1220, clientY: 320, pointerId: 1 });
    mockWindow.dispatch("pointermove", { clientX: 120, clientY: 200, pointerId: 1 });
    expect(miniPill.classList.contains("dragging")).toBe(true);
    mockWindow.dispatch("pointerup", { clientX: 120, clientY: 200, pointerId: 1 });
    expect(miniPill.classList.contains("dragging")).toBe(false);
    expect(miniPill.getAttribute("data-dock")).toBe("left");
    expect(miniPill.classList.contains("dock-left")).toBe(true);
    expect(miniPill.style.left).toBe("0px");
    expect(toolbar.getAttribute("data-dock")).toBe("left");
    expect(sessionStore.get("__anna_vr_dock_v2__:vr_test_overlay")).toContain('"side":"left"');

    // Trailing click immediately after drag is suppressed (remains collapsed)
    miniPill.click();
    expect(toolbar.classList.contains("hidden")).toBe(true);

    // 3. Clean click on edge capsule expands panel & shows pins layer
    miniPill.click();
    expect(toolbar.classList.contains("hidden")).toBe(false);
    expect(pinsLayer.classList.contains("hidden")).toBe(false);
    expect(miniPill.classList.contains("visible")).toBe(false);

    // Drag expanded panel grip back to right side -> snaps to right edge
    dragHandle.dispatch("pointerdown", { button: 0, clientX: 40, clientY: 180, pointerId: 2 });
    mockWindow.dispatch("pointermove", { clientX: 1050, clientY: 420, pointerId: 2 });
    mockWindow.dispatch("pointerup", { clientX: 1050, clientY: 420, pointerId: 2 });
    expect(toolbar.getAttribute("data-dock")).toBe("right");
    expect(miniPill.getAttribute("data-dock")).toBe("right");

    // 4. Switching to pin mode enables hover box and intercepts clicks
    btnPin.click();
    expect(btnBrowse.classList.contains("active")).toBe(false);
    expect(btnPin.classList.contains("active")).toBe(true);
    mockWindow.dispatch("mousemove", { clientX: 60, clientY: 90 });
    expect(hoverBox.style.display).toBe("block");

    // 5. Clicking collapse hides toolbar, pins layer & hover box, shows docked capsule and stops interception
    btnCollapse.click();
    expect(toolbar.classList.contains("hidden")).toBe(true);
    expect(pinsLayer.classList.contains("hidden")).toBe(true);
    expect(miniPill.classList.contains("visible")).toBe(true);
    expect(hoverBox.style.display).toBe("none");

    mockWindow.dispatch("mousemove", { clientX: 60, clientY: 90 });
    expect(hoverBox.style.display).toBe("none");
    let collapsedClickPrevented = false;
    mockWindow.dispatch("click", {
      clientX: 60,
      clientY: 90,
      target: pageButton,
      composedPath: () => [pageButton],
      preventDefault: () => { collapsedClickPrevented = true; },
      stopPropagation: () => {},
    });
    expect(collapsedClickPrevented).toBe(false);

    // 6. Alt+P while collapsed auto-expands and enters pin mode
    let shortcutPrevented = false;
    mockWindow.dispatch("keydown", {
      altKey: true,
      key: "p",
      preventDefault: () => { shortcutPrevented = true; },
    });
    expect(shortcutPrevented).toBe(true);
    expect(toolbar.classList.contains("hidden")).toBe(false);
    expect(btnPin.classList.contains("active")).toBe(true);

    // 7. Nested same-origin iframe skips mounting completely
    const iframeDocEl = new MockElement("html");
    const iframeListeners = new Map<string, Listener[]>();
    let iframeFetchCalled = false;
    const iframeWindow: Record<string, unknown> = {
      __ANNA_VISUAL_REVIEW_MOUNTED__: false,
      top: mockWindow,
      addEventListener(type: string, fn: Listener) {
        const arr = iframeListeners.get(type) ?? [];
        arr.push(fn);
        iframeListeners.set(type, arr);
      },
    };
    iframeWindow.self = iframeWindow;
    const iframeDocument = {
      readyState: "complete",
      documentElement: iframeDocEl,
      body: new MockElement("body"),
      createElement: (tag: string) => new MockElement(tag),
      getElementById: () => null,
      addEventListener() {},
    };
    runner(
      iframeWindow,
      iframeDocument,
      MockElement,
      MockElement,
      async () => {
        iframeFetchCalled = true;
        return { ok: true, json: async () => ({ pins: [] }) };
      },
      () => 0,
      () => {},
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(iframeDocEl.children).toHaveLength(0);
    expect(iframeWindow.__ANNA_VISUAL_REVIEW_MOUNTED__).toBe(false);
    expect(iframeListeners.size).toBe(0);
    expect(iframeFetchCalled).toBe(false);

    // 8. Cross-origin iframe throwing on window.top access also skips mounting safely
    const xOriginDocEl = new MockElement("html");
    let xOriginFetchCalled = false;
    const xOriginWindow: Record<string, unknown> = {
      __ANNA_VISUAL_REVIEW_MOUNTED__: false,
      addEventListener() {},
    };
    xOriginWindow.self = xOriginWindow;
    Object.defineProperty(xOriginWindow, "top", {
      get() {
        throw new Error("SecurityError: Blocked a frame with origin");
      },
    });
    const xOriginDocument = {
      readyState: "complete",
      documentElement: xOriginDocEl,
      body: new MockElement("body"),
      createElement: (tag: string) => new MockElement(tag),
      getElementById: () => null,
      addEventListener() {},
    };
    expect(() =>
      runner(
        xOriginWindow,
        xOriginDocument,
        MockElement,
        MockElement,
        async () => {
          xOriginFetchCalled = true;
          return { ok: true, json: async () => ({ pins: [] }) };
        },
        () => 0,
        () => {},
      ),
    ).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(xOriginDocEl.children).toHaveLength(0);
    expect(xOriginWindow.__ANNA_VISUAL_REVIEW_MOUNTED__).toBe(false);
    expect(xOriginFetchCalled).toBe(false);
  });

  test("T126.9 V2 Project auto-discovery (live_url + nsh_app), NSH independent hot preview (native & web), default local browser spec & MCP nshDir", async () => {
    // 1. Pure helper checks for local default browser spec & NSH hot preview args
    const winBrowser = buildDefaultLocalBrowserSpec("http://127.0.0.1:45555/", "win32");
    expect(winBrowser?.argv).toEqual(["cmd.exe", "/c", "start", "", "http://127.0.0.1:45555/"]);
    const macBrowser = buildDefaultLocalBrowserSpec("http://127.0.0.1:45555/", "darwin");
    expect(macBrowser?.argv).toEqual(["open", "http://127.0.0.1:45555/"]);

    const nativeNshArgs = buildNshHotPreviewArgs({
      dirPath: "E:\\repo\\apps\\desktop",
      entryFile: "App.tsx",
      port: 8791,
      mode: "native",
      platform: "win32",
    });
    expect(nativeNshArgs.slice(0, 6)).toEqual(["dev", "--target", "windows", "--port", "8791", "--auto-reload"]);

    const webNshArgs = buildNshHotPreviewArgs({
      dirPath: "E:\\repo\\apps\\desktop",
      port: 8792,
      mode: "web",
      platform: "win32",
    });
    expect(webNshArgs).toContain("--server-only");
    expect(webNshArgs).toContain("--host");
    expect(webNshArgs).toContain("127.0.0.1");

    const launchedNshCalls: Array<{ sessionId: string; mode: string; port: number; dirPath: string }> = [];
    const stoppedSessions: string[] = [];
    const launchedBrowserCalls: string[] = [];

    const env = await createTestDaemon({
      visualReviewOptions: {
        browserLauncher: (proxyUrl) => {
          launchedBrowserCalls.push(proxyUrl);
          return { launched: true, command: `start "" ${proxyUrl}` };
        },
        nshLauncher: (input) => {
          launchedNshCalls.push({
            sessionId: input.sessionId,
            mode: input.mode,
            port: input.port,
            dirPath: input.dirPath,
          });
          return {
            launched: true,
            pid: 42000 + launchedNshCalls.length,
            command: `nsh dev --target ${input.mode} --port ${input.port} --auto-reload`,
            stop: () => {
              stoppedSessions.push(input.sessionId);
            },
          };
        },
      },
    });
    const client = await TestWsClient.connect(env.wsUrl, env.token);

    try {
      const repoRoot = await createTestGitRepo(env.tempRoot, "vr-v2-nsh-proj");
      const nshAppDir = join(repoRoot, "apps", "desktop");
      mkdirSync(nshAppDir, { recursive: true });
      writeFileSync(
        join(nshAppDir, "nsh.json"),
        JSON.stringify({ name: "ANNA Desktop", entry: "App.tsx" }),
        "utf8",
      );
      writeFileSync(join(nshAppDir, "App.tsx"), "export default function App() { return null; }", "utf8");

      const manifestInfo = readNshManifestInfo(nshAppDir);
      expect(manifestInfo.hasManifest).toBe(true);
      expect(manifestInfo.name).toBe("ANNA Desktop");
      expect(manifestInfo.entry).toBe("App.tsx");

      const { project } = await client.call("project.create", {
        name: "V2NshProj",
        rootPath: repoRoot,
      });

      // Register a subdomain proxy route so project discovery finds both `live_url` AND `nsh_app`
      env.daemon.proxyRegistry.register({
        subdomain: "v2-web",
        targetPort: 5179,
        projectId: project.id,
        serviceName: "Vite Dev",
      });

      const discovered = await client.call("visualReview.discoverTargets", { projectId: project.id });
      const liveTarget = discovered.targets.find((t) => t.kind === "live_url");
      const nshTarget = discovered.targets.find((t) => t.kind === "nsh_app");
      expect(liveTarget?.targetUrl).toBe("http://127.0.0.1:5179/");
      expect(liveTarget?.port).toBe(5179);
      expect(nshTarget?.relativePath).toBe("apps/desktop");
      expect(nshTarget?.nshAppName).toBe("ANNA Desktop");
      expect(nshTarget?.entryFile).toBe("App.tsx");
      expect(nshTarget?.launchMode).toBe("nsh_hot");

      // 2. Launch NSH Native Independent Hot Preview -> spawns managed nsh dev, reuses idempotently, stops on close
      const openedNative = await client.call("visualReview.open", {
        targetNshDir: nshAppDir,
        nshMode: "native",
        projectId: project.id,
        openWindow: true,
      });
      expect(openedNative.reused).toBe(false);
      expect(openedNative.session.targetKind).toBe("nsh");
      expect(openedNative.session.nshMode).toBe("native");
      expect(openedNative.session.nshRunning).toBe(true);
      expect(openedNative.session.nshPid).toBeGreaterThan(0);
      expect(openedNative.session.nshPort).toBeGreaterThan(0);
      expect(launchedNshCalls).toHaveLength(1);
      expect(launchedNshCalls[0]?.mode).toBe("native");
      expect(launchedBrowserCalls).toHaveLength(0);

      // Reopening same NSH native session reuses without spawning a duplicate nsh process
      const reusedNative = await client.call("visualReview.open", {
        targetNshDir: nshAppDir,
        nshMode: "native",
        projectId: project.id,
        openWindow: true,
      });
      expect(reusedNative.reused).toBe(true);
      expect(reusedNative.session.id).toBe(openedNative.session.id);
      expect(launchedNshCalls).toHaveLength(1);

      // 3. Launch NSH Web Hot Preview -> spawns nsh dev --target web AND wraps in proxy + opens local browser
      const openedWeb = await client.call("visualReview.open", {
        targetNshDir: nshAppDir,
        nshMode: "web",
        projectId: project.id,
        openWindow: true,
      });
      expect(openedWeb.reused).toBe(false);
      expect(openedWeb.session.targetKind).toBe("nsh");
      expect(openedWeb.session.nshMode).toBe("web");
      expect(openedWeb.session.nshRunning).toBe(true);
      expect(openedWeb.session.browserAppLaunched).toBe(true);
      expect(launchedNshCalls).toHaveLength(2);
      expect(launchedNshCalls[1]?.mode).toBe("web");
      expect(launchedBrowserCalls).toEqual([openedWeb.session.proxyUrl]);

      // Closing sessions cleanly invokes NSH stop handlers
      await client.call("visualReview.close", { sessionId: openedNative.session.id });
      await client.call("visualReview.close", { sessionId: openedWeb.session.id });
      expect(stoppedSessions).toContain(openedNative.session.id);
      expect(stoppedSessions).toContain(openedWeb.session.id);

      // 4. MCP anna_open_visual_review supports `nshDir` with project containment guard
      const annaSession = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" });
      const mcpRes = await fetch(`${env.httpUrl}/mcp?st=${annaSession.token}`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "anna_open_visual_review",
            arguments: {
              projectId: project.id,
              nshDir: "apps/desktop",
              nshMode: "native",
            },
          },
        }),
      });
      expect(mcpRes.status).toBe(200);
      const mcpJson = (await mcpRes.json()) as {
        result?: { isError?: boolean; content?: Array<{ text: string }> };
      };
      expect(mcpJson.result?.isError).not.toBe(true);
      const mcpData = JSON.parse(mcpJson.result!.content![0]!.text) as {
        targetKind: string;
        nshMode: string;
        openWindow: boolean;
        nshRunning: boolean;
      };
      expect(mcpData.targetKind).toBe("nsh");
      expect(mcpData.nshMode).toBe("native");
      expect(mcpData.openWindow).toBe(false);
      expect(mcpData.nshRunning).toBe(false); // openWindow defaults to false -> no focus steal
    } finally {
      client.close();
      await env.cleanup();
    }
  }, 30_000);
});
