import fs from "fs/promises";
import os from "os";
import { expect, test } from "nsh/test";
import { createAnnaStore } from "../client/annaClient";
import {
  appendCacheBustQuery,
  formatFileVersionToken,
  resolveLocalImageSrc,
  statLocalFileSignature,
  stripFileUriPath,
  toFileUri,
  type LocalFileSignature,
} from "../client/localFs";
import type { AnnaClient, DaemonConnectionState } from "../client/types";
import {
  buildResolvedImageCacheKey,
  ResolvedImageLruCache,
  resolveInlineImagePreview,
  type InlineImagePreviewPayload,
} from "./MarkdownMessage";

const PNG_1X1_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const PNG_2X2_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mNk+M9QzwAEjDAGACcRAwV18X9EAAAAAElFTkSuQmCC";

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function makeConnectedRpcClient(
  handler: (method: string, params?: Record<string, unknown>) => unknown,
): AnnaClient {
  return {
    wsUrl: "ws://127.0.0.1:48219/ws",
    getRuntimeInfo: () => null,
    getLastConnectError: () => null,
    connect: async (onState: (s: DaemonConnectionState) => void) => {
      onState("connected");
      return "connected" as DaemonConnectionState;
    },
    disconnect: () => {},
    sendRpc: () => true,
    callRpc: async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
      return handler(method, params) as T;
    },
  } as unknown as AnnaClient;
}

test("localFs cache-bust URI helpers: preserves/replaces ?v= without breaking stripFileUriPath or # encoding", () => {
  expect(formatFileVersionToken(1734567890123.9, 4096)).toBe("1734567890123-4096");

  // Attaching ?v= to Windows path produces versioned file:/// URI
  const v1 = resolveLocalImageSrc("E:\\Icons\\skillbro-icon-512.png", "1000-512");
  expect(v1).toBe("file:///E:/Icons/skillbro-icon-512.png?v=1000-512");

  // Re-normalizing an already versioned file:/// URI preserves ?v= instead of percent-encoding `?`
  expect(toFileUri(v1)).toBe("file:///E:/Icons/skillbro-icon-512.png?v=1000-512");
  expect(resolveLocalImageSrc(v1)).toBe("file:///E:/Icons/skillbro-icon-512.png?v=1000-512");

  // Supplying a newer version token replaces the old ?v=
  expect(resolveLocalImageSrc(v1, "2000-768")).toBe(
    "file:///E:/Icons/skillbro-icon-512.png?v=2000-768",
  );

  // stripFileUriPath removes ?v= cleanly while decoding %20 and %23 (#)
  expect(stripFileUriPath("file:///E:/my%20icons/icon%20%231.png?v=2000-768")).toBe(
    "E:\\my icons\\icon #1.png",
  );

  // Local HTTP URLs preserve existing query params (e.g. token) when appending/replacing v=
  const httpUrl = "http://127.0.0.1:48219/assets/uploads/clip.png?token=abc";
  expect(appendCacheBustQuery(httpUrl, "3000-999")).toBe(
    "http://127.0.0.1:48219/assets/uploads/clip.png?token=abc&v=3000-999",
  );
  expect(
    appendCacheBustQuery(
      "http://127.0.0.1:48219/assets/uploads/clip.png?token=abc&v=1000-1",
      "4000-2",
    ),
  ).toBe("http://127.0.0.1:48219/assets/uploads/clip.png?token=abc&v=4000-2");

  // data: and asset: URLs are never mutated
  const dataUrl = "data:image/png;base64,iVBORw0KGgo=";
  expect(resolveLocalImageSrc(dataUrl, "9999-1")).toBe(dataUrl);
  expect(resolveLocalImageSrc("asset:/icon.png", "9999-1")).toBe("asset:/icon.png");
});

test("ResolvedImageLruCache: hits when signature matches and evicts stale entry when mtime/size changes", () => {
  const cache = new ResolvedImageLruCache(16, 64 * 1024);
  const key = buildResolvedImageCacheKey("E:\\Icons\\skillbro-icon-512.png", "dark");

  // Windows path and file:/// URI normalize to the exact same cache key
  expect(
    buildResolvedImageCacheKey("file:///E:/Icons/skillbro-icon-512.png?v=1000-512", "dark"),
  ).toBe(key);

  cache.set(key, "file:///E:/Icons/skillbro-icon-512.png?v=1000-512", "1000-512");
  expect(cache.get(key, "1000-512")).toBe("file:///E:/Icons/skillbro-icon-512.png?v=1000-512");
  expect(cache.stats().entries).toBe(1);

  // Overwrite changes mtime or size -> stale entry is evicted immediately
  expect(cache.get(key, "2000-512")).toBeUndefined();
  expect(cache.stats().entries).toBe(0);
  expect(cache.stats().bytes).toBe(0);
});

test("resolveInlineImagePreview: direct file:// PNG busts cache on same-name overwrite and hits cache when unchanged", async () => {
  const cache = new ResolvedImageLruCache();
  let currentSig: LocalFileSignature = {
    mtimeMs: 1000,
    size: 512,
    token: "1000-512",
  };
  let rpcCalls = 0;

  const deps = {
    cache,
    statFile: async () => currentSig,
    readLocalImagePreview: async () => {
      rpcCalls += 1;
      return null;
    },
    isDemoMode: false,
  };

  // 1. Initial load -> resolves versioned file:/// URI
  const r1 = await resolveInlineImagePreview(
    { raw: "E:\\Assets\\skillbro-icon-512.png", mode: "dark", fgColor: "#ECEFF4" },
    deps,
  );
  expect(r1.fromCache).toBe(false);
  expect(r1.signature).toBe("1000-512");
  expect(r1.src).toBe("file:///E:/Assets/skillbro-icon-512.png?v=1000-512");
  expect(rpcCalls).toBe(0);

  // 2. Unchanged file -> hits cache with exact same versioned URI
  const r2 = await resolveInlineImagePreview(
    { raw: "E:\\Assets\\skillbro-icon-512.png", mode: "dark", fgColor: "#ECEFF4" },
    deps,
  );
  expect(r2.fromCache).toBe(true);
  expect(r2.src).toBe(r1.src);
  expect(rpcCalls).toBe(0);

  // 3. Same-name overwrite (mtime changes) -> cache invalidated, new ?v= emitted
  currentSig = { mtimeMs: 2500, size: 512, token: "2500-512" };
  const r3 = await resolveInlineImagePreview(
    { raw: "E:\\Assets\\skillbro-icon-512.png", mode: "dark", fgColor: "#ECEFF4" },
    deps,
  );
  expect(r3.fromCache).toBe(false);
  expect(r3.signature).toBe("2500-512");
  expect(r3.src).toBe("file:///E:/Assets/skillbro-icon-512.png?v=2500-512");
  expect(r3.src).not.toBe(r1.src);

  // 4. Same-name overwrite (same mtime, size changes) -> cache invalidated again
  currentSig = { mtimeMs: 2500, size: 1024, token: "2500-1024" };
  const r4 = await resolveInlineImagePreview(
    { raw: "file:///E:/Assets/skillbro-icon-512.png", mode: "dark", fgColor: "#ECEFF4" },
    deps,
  );
  expect(r4.fromCache).toBe(false);
  expect(r4.src).toBe("file:///E:/Assets/skillbro-icon-512.png?v=2500-1024");
  expect(rpcCalls).toBe(0);
});

test("resolveInlineImagePreview: RPC-backed SVG/ICO hits cache when unchanged and refetches fresh dataUrl on overwrite", async () => {
  const cache = new ResolvedImageLruCache();
  let currentSig: LocalFileSignature = {
    mtimeMs: 1000,
    size: 120,
    token: "1000-120",
  };
  let currentSvg = '<svg viewBox="0 0 10 10"><rect fill="currentColor" width="10" height="10"/></svg>';
  let rpcCalls = 0;

  const deps = {
    cache,
    statFile: async () => currentSig,
    readLocalImagePreview: async (): Promise<InlineImagePreviewPayload> => {
      rpcCalls += 1;
      return {
        mimeType: "image/svg+xml",
        content: currentSvg,
        mtimeMs: currentSig.mtimeMs,
        sizeBytes: currentSig.size,
      };
    },
    isDemoMode: false,
  };

  // 1. Initial load calls RPC once
  const r1 = await resolveInlineImagePreview(
    { raw: "E:\\Assets\\brand-logo.svg", mode: "dark", fgColor: "#ECEFF4" },
    deps,
  );
  expect(r1.fromCache).toBe(false);
  expect(rpcCalls).toBe(1);
  expect(typeof r1.src === "string" && r1.src.startsWith("data:image/svg+xml;base64,")).toBe(true);

  // 2. Unchanged file -> hits cache, ZERO additional RPC calls
  const r2 = await resolveInlineImagePreview(
    { raw: "E:\\Assets\\brand-logo.svg", mode: "dark", fgColor: "#ECEFF4" },
    deps,
  );
  expect(r2.fromCache).toBe(true);
  expect(r2.src).toBe(r1.src);
  expect(rpcCalls).toBe(1);

  // 3. Same-name overwrite on disk -> refetches via RPC and produces new data URL
  currentSig = { mtimeMs: 4200, size: 185, token: "4200-185" };
  currentSvg = '<svg viewBox="0 0 24 24"><circle fill="currentColor" cx="12" cy="12" r="10"/></svg>';
  const r3 = await resolveInlineImagePreview(
    { raw: "E:\\Assets\\brand-logo.svg", mode: "dark", fgColor: "#ECEFF4" },
    deps,
  );
  expect(r3.fromCache).toBe(false);
  expect(r3.signature).toBe("4200-185");
  expect(rpcCalls).toBe(2);
  expect(r3.src).not.toBe(r1.src);

  // 4. Subsequent read of v2 -> hits cache again without calling RPC
  const r4 = await resolveInlineImagePreview(
    { raw: "E:\\Assets\\brand-logo.svg", mode: "dark", fgColor: "#ECEFF4" },
    deps,
  );
  expect(r4.fromCache).toBe(true);
  expect(r4.src).toBe(r3.src);
  expect(rpcCalls).toBe(2);
});

test("resolveInlineImagePreview: RPC-only fallback (when desktop fs.stat returns null) validates using RPC mtimeMs+sizeBytes", async () => {
  const cache = new ResolvedImageLruCache();
  let rpcVersion = 1;
  let rpcCalls = 0;

  const deps = {
    cache,
    statFile: async () => null,
    readLocalImagePreview: async (): Promise<InlineImagePreviewPayload> => {
      rpcCalls += 1;
      return rpcVersion === 1
        ? {
            mimeType: "image/png",
            dataUrl: `data:image/png;base64,${PNG_1X1_B64}`,
            mtimeMs: 1111,
            sizeBytes: 70,
          }
        : {
            mimeType: "image/png",
            dataUrl: `data:image/png;base64,${PNG_2X2_B64}`,
            mtimeMs: 2222,
            sizeBytes: 75,
          };
    },
    isDemoMode: false,
  };

  const r1 = await resolveInlineImagePreview(
    { raw: "E:\\RemoteOnly\\icon.png", mode: "dark", fgColor: "#ECEFF4" },
    deps,
  );
  expect(r1.fromCache).toBe(false);
  expect(r1.src).toBe(`data:image/png;base64,${PNG_1X1_B64}`);
  expect(r1.signature).toBe("1111-70");

  // Unchanged RPC mtimeMs+sizeBytes reuses cached value
  const r2 = await resolveInlineImagePreview(
    { raw: "E:\\RemoteOnly\\icon.png", mode: "dark", fgColor: "#ECEFF4" },
    deps,
  );
  expect(r2.fromCache).toBe(true);
  expect(r2.src).toBe(r1.src);

  // Updated RPC mtimeMs+sizeBytes replaces cached dataUrl
  rpcVersion = 2;
  const r3 = await resolveInlineImagePreview(
    { raw: "E:\\RemoteOnly\\icon.png", mode: "dark", fgColor: "#ECEFF4" },
    deps,
  );
  expect(r3.fromCache).toBe(false);
  expect(r3.src).toBe(`data:image/png;base64,${PNG_2X2_B64}`);
  expect(r3.signature).toBe("2222-75");
  expect(rpcCalls).toBe(3);
});

test("openLocalImageLightbox: refreshes PNG (?v=mtime-size) and SVG (RPC dataUrl) immediately after real disk overwrite", async () => {
  const dirPath = `${os.homedir()}\\.anna\\plugins`;
  const stamp = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  const pngPath = `${dirPath}\\_test_skillbro_icon_${stamp}.png`;
  const svgPath = `${dirPath}\\_test_skillbro_logo_${stamp}.svg`;

  let svgRpcCalls = 0;
  let svgRpcContent = '<svg><rect fill="currentColor" width="8" height="8"/></svg>';

  const fakeClient = makeConnectedRpcClient((method) => {
    if (method === "fs.readFile") {
      svgRpcCalls += 1;
      return {
        kind: "img",
        mimeType: "image/svg+xml",
        content: svgRpcContent,
        dataUrl: `data:image/svg+xml;base64,${btoa(svgRpcContent)}`,
      };
    }
    return {};
  });

  const store = createAnnaStore({ demoMode: false, client: fakeClient });
  await store.connectDaemon();

  try {
    await fs.mkdir(dirPath, { recursive: true });

    // --- 1. Real PNG overwrite on disk ---
    await fs.writeFile(pngPath, b64ToBytes(PNG_1X1_B64));
    const sig1 = await statLocalFileSignature(pngPath);
    expect(sig1).not.toBeNull();

    await store.openLocalImageLightbox(pngPath, "skillbro-icon-512.png");
    const firstLightboxSrc = store.lightboxImage()?.src;
    expect(firstLightboxSrc).toBe(resolveLocalImageSrc(pngPath, sig1!.token));

    // Overwrite the SAME filename with different PNG bytes (2x2 -> different size/mtime)
    await fs.writeFile(pngPath, b64ToBytes(PNG_2X2_B64));
    const sig2 = await statLocalFileSignature(pngPath);
    expect(sig2).not.toBeNull();
    expect(sig2!.token).not.toBe(sig1!.token);

    // Even when an older card passes its stale preferredSrc + old signature, lightbox upgrades to v2
    await store.openLocalImageLightbox(
      pngPath,
      "skillbro-icon-512.png",
      firstLightboxSrc as string,
      { signature: sig1!.token },
    );
    expect(store.lightboxImage()?.src).toBe(resolveLocalImageSrc(pngPath, sig2!.token));
    expect(store.lightboxImage()?.src).not.toBe(firstLightboxSrc);

    // --- 2. Real SVG overwrite on disk ---
    await fs.writeFile(svgPath, svgRpcContent);
    const svgSig1 = await statLocalFileSignature(svgPath);
    expect(svgSig1).not.toBeNull();

    await store.openLocalImageLightbox(svgPath, "skillbro-logo.svg");
    const svgSrc1 = store.lightboxImage()?.src;
    expect(typeof svgSrc1 === "string" && svgSrc1.startsWith("data:image/svg+xml;base64,")).toBe(true);
    expect(svgRpcCalls).toBe(1);

    // Unchanged SVG opened with matching signature hits cache (zero redundant RPC)
    await store.openLocalImageLightbox(svgPath, "skillbro-logo.svg", svgSrc1 as string, {
      signature: svgSig1!.token,
    });
    expect(svgRpcCalls).toBe(1);
    expect(store.lightboxImage()?.src).toBe(svgSrc1);

    // Overwrite SVG on disk with new content -> stale signature triggers fresh RPC
    svgRpcContent = '<svg><circle fill="currentColor" cx="12" cy="12" r="10"/></svg>';
    await fs.writeFile(svgPath, svgRpcContent);
    const svgSig2 = await statLocalFileSignature(svgPath);
    expect(svgSig2).not.toBeNull();
    expect(svgSig2!.token).not.toBe(svgSig1!.token);

    await store.openLocalImageLightbox(svgPath, "skillbro-logo.svg", svgSrc1 as string, {
      signature: svgSig1!.token,
    });
    expect(svgRpcCalls).toBe(2);
    expect(store.lightboxImage()?.src).not.toBe(svgSrc1);
  } finally {
    store.closeImageLightbox();
    await fs.unlink(pngPath).catch(() => {});
    await fs.unlink(svgPath).catch(() => {});
  }
});
