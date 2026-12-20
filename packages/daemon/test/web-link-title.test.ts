import { describe, expect, test } from "bun:test";
import { RPC_PERMISSION_MATRIX, RpcParamSchemas } from "@anna/shared";
import {
  decodeHtmlEntities,
  extractHtmlPageTitle,
  isPrivateOrReservedIpv4,
  isPrivateOrReservedIpv6,
  parseSafePublicHttpUrl,
  WebLinkTitleService,
} from "../src/orchestrator/web-link-title-service.ts";

describe("web.resolveLinkTitle SSRF protection, HTML extraction, caching & limits", () => {
  test("schema & RBAC policy registered for web.resolveLinkTitle", () => {
    expect(RpcParamSchemas["web.resolveLinkTitle"].parse({ url: "https://example.com" })).toEqual({
      url: "https://example.com",
    });
    const policy = RPC_PERMISSION_MATRIX["web.resolveLinkTitle"];
    expect(policy.tier).toBe("read");
    expect(policy.allowRoles).toContain("local_owner");
  });

  test("SSRF guard blocks non-http(s), credentials, localhost, private IPv4/IPv6 & link-local addresses", () => {
    expect(parseSafePublicHttpUrl("https://www.bilibili.com/video/BV1xx411c7mD/?spm_id_from=333")).not.toBeNull();
    expect(parseSafePublicHttpUrl("http://example.com/article")).not.toBeNull();

    // Unsafe schemes & credentials
    expect(parseSafePublicHttpUrl("file:///E:/secret.txt")).toBeNull();
    expect(parseSafePublicHttpUrl("javascript:alert(1)")).toBeNull();
    expect(parseSafePublicHttpUrl("ftp://example.com/file")).toBeNull();
    expect(parseSafePublicHttpUrl("https://user:pass@example.com/")).toBeNull();

    // Loopback / private / metadata / single-label intranet
    const blocked = [
      "http://localhost:3000/api",
      "http://sub.localhost/test",
      "http://printer.local/",
      "http://meta.internal/",
      "http://intranet/admin",
      "http://127.0.0.1:4173/preview",
      "http://127.255.255.1/",
      "http://10.0.0.1/status",
      "http://172.16.0.1/",
      "http://172.31.255.254/",
      "http://192.168.1.1/",
      "http://169.254.169.254/latest/meta-data/",
      "http://0.0.0.0/",
      "http://[::1]:8080/",
      "http://[fe80::1]/",
      "http://[fc00::1]/",
      "http://[fd12:3456::1]/",
      "http://[::ffff:127.0.0.1]/",
      "http://[::ffff:192.168.1.5]/",
    ];
    for (const u of blocked) {
      expect(parseSafePublicHttpUrl(u)).toBeNull();
    }

    // Public IPs remain allowed
    expect(isPrivateOrReservedIpv4("8.8.8.8")).toBe(false);
    expect(isPrivateOrReservedIpv4("172.32.0.1")).toBe(false);
    expect(isPrivateOrReservedIpv6("2606:4700:4700::1111")).toBe(false);
  });

  test("extractHtmlPageTitle prioritizes og:title over <title> and decodes HTML entities", () => {
    const bilibiliHtml = `
      <!doctype html>
      <html>
        <head>
          <title>【硬核】手把手打造零 WebView 画布_哔哩哔哩_bilibili</title>
          <meta content="【硬核】手把手打造零 WebView 画布 &amp; 性能实测" property="og:title" />
        </head>
      </html>
    `;
    expect(extractHtmlPageTitle(bilibiliHtml)).toBe("【硬核】手把手打造零 WebView 画布 & 性能实测");

    const fallbackTitleHtml = `
      <html><head><title>  Rust &lt;GPUI&gt; &quot;Fast&quot; &#39;Notes&#39; &#x4E2D;&#25991;  </title></head></html>
    `;
    expect(extractHtmlPageTitle(fallbackTitleHtml)).toBe(`Rust <GPUI> "Fast" 'Notes' 中文`);
    expect(decodeHtmlEntities("A&nbsp;&amp;&nbsp;B")).toBe("A & B");
  });

  test("blocks DNS rebinding & SSRF redirects without ever issuing fetch to private IP", async () => {
    const fetchedUrls: string[] = [];
    const svc = new WebLinkTitleService({
      dnsLookupFn: async (host) => {
        if (host === "rebind.example.com") return ["127.0.0.1"];
        return ["93.184.216.34"];
      },
      fetchFn: (async (input: RequestInfo | URL) => {
        const u = String(input);
        fetchedUrls.push(u);
        if (u === "https://redir.example.com/go") {
          return new Response(null, {
            status: 302,
            headers: { location: "http://127.0.0.1:8080/secret" },
          });
        }
        return new Response("<title>Should Not Reach</title>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }) as unknown as typeof fetch,
    });

    expect(await svc.resolve("https://rebind.example.com/page")).toEqual({
      url: "https://rebind.example.com/page",
      title: null,
    });
    expect(fetchedUrls).toEqual([]);

    expect(await svc.resolve("https://redir.example.com/go")).toEqual({
      url: "https://redir.example.com/go",
      title: null,
    });
    expect(fetchedUrls).toEqual(["https://redir.example.com/go"]);
  });

  test("enforces 32KB body read cap, LRU TTL cache, concurrent in-flight dedup & timeout fallback", async () => {
    let fetchCount = 0;
    let streamedBytes = 0;
    let now = 1_000_000;

    const svc = new WebLinkTitleService({
      maxCacheEntries: 2,
      cacheTtlMs: 30_000,
      maxBodyBytes: 32 * 1024,
      timeoutMs: 250,
      nowFn: () => now,
      dnsLookupFn: async () => ["93.184.216.34"],
      fetchFn: (async (input: RequestInfo | URL, init?: RequestInit) => {
        fetchCount += 1;
        const u = String(input);
        if (u.includes("slow.example.com")) {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          });
        }
        if (u.includes("binary.example.com")) {
          return new Response("PNG", {
            status: 200,
            headers: { "content-type": "image/png" },
          });
        }
        if (u.includes("huge.example.com")) {
          const headChunk = new TextEncoder().encode(
            '<html><head><meta property="og:title" content="Big Page Title"/></head><body>',
          );
          const filler = new Uint8Array(8192).fill(65);
          let sent = 0;
          const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
              if (sent === 0) {
                sent += headChunk.byteLength;
                streamedBytes += headChunk.byteLength;
                controller.enqueue(headChunk);
                return;
              }
              if (sent >= 200_000) {
                controller.close();
                return;
              }
              sent += filler.byteLength;
              streamedBytes += filler.byteLength;
              controller.enqueue(filler);
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
          });
        }
        await new Promise((r) => setTimeout(r, 20));
        return new Response("<html><head><title>Concurrent Title</title></head></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }) as unknown as typeof fetch,
    });

    // 1. Concurrent in-flight deduplication (3 calls -> 1 fetch)
    const [r1, r2, r3] = await Promise.all([
      svc.resolve("https://dedup.example.com/p"),
      svc.resolve("https://dedup.example.com/p"),
      svc.resolve("https://dedup.example.com/p"),
    ]);
    expect([r1.title, r2.title, r3.title]).toEqual([
      "Concurrent Title",
      "Concurrent Title",
      "Concurrent Title",
    ]);
    expect(fetchCount).toBe(1);

    // 2. Cache hit within TTL, then refreshes after TTL expiry
    const hit = await svc.resolve("https://dedup.example.com/p");
    expect(hit.title).toBe("Concurrent Title");
    expect(fetchCount).toBe(1);
    now += 31_000;
    await svc.resolve("https://dedup.example.com/p");
    expect(fetchCount).toBe(2);

    // 3. 32KB stream cap: stops reading long before 200KB while extracting title cleanly
    const huge = await svc.resolve("https://huge.example.com/long");
    expect(huge.title).toBe("Big Page Title");
    expect(streamedBytes).toBeLessThanOrEqual(48 * 1024);

    // 4. Non-HTML content type returns title: null
    expect(await svc.resolve("https://binary.example.com/pic.png")).toEqual({
      url: "https://binary.example.com/pic.png",
      title: null,
    });

    // 5. Timeout gracefully returns title: null without throwing
    expect(await svc.resolve("https://slow.example.com/hang")).toEqual({
      url: "https://slow.example.com/hang",
      title: null,
    });
  });
});
