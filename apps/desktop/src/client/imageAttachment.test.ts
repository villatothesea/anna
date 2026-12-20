import { expect, test } from "nsh/test";
import {
  buildRpcAttachments,
  createAnnaClient,
  createAnnaStore,
  formatWsSendError,
} from "./annaClient";
import {
  IMAGE_COMPRESS_THRESHOLD_BYTES,
  MAX_ATTACHMENT_UPLOAD_BYTES,
  MAX_WS_RPC_PAYLOAD_BYTES,
  preprocessImageFile,
} from "./imageAttachment";
import { fileToAttachmentResult } from "../components/ChatView";
import type { AnnaClient, ChatAttachment, DaemonConnectionState } from "./types";

function makeMockFile(name: string, type: string, bytes: Uint8Array): File {
  return {
    name,
    type,
    size: bytes.byteLength,
    bytes: async () => bytes,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  } as unknown as File;
}

test("preprocessImageFile + fileToAttachmentResult: converts BMP (any size) to PNG via OffscreenCanvas and renames .bmp -> .png", async () => {
  const g = globalThis as Record<string, unknown>;
  const origCreateImageBitmap = g.createImageBitmap;
  const origOffscreenCanvas = g.OffscreenCanvas;

  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const calls: Array<{ type?: string; quality?: number; width: number; height: number }> = [];

  g.createImageBitmap = async () => ({ width: 1920, height: 1080, close: () => {} });
  g.OffscreenCanvas = class MockOffscreenCanvas {
    width: number;
    height: number;
    constructor(w: number, h: number) {
      this.width = w;
      this.height = h;
    }
    getContext() {
      return { drawImage: () => {} };
    }
    async convertToBlob(opts?: { type?: string; quality?: number }) {
      calls.push({ type: opts?.type, quality: opts?.quality, width: this.width, height: this.height });
      return {
        size: pngBytes.byteLength,
        type: opts?.type ?? "image/png",
        arrayBuffer: async () => pngBytes.buffer,
      } as unknown as Blob;
    }
  };

  try {
    // 6.3 MB BMP (exact bug repro size!)
    const bmpBytes = new Uint8Array(6_300_000);
    bmpBytes[0] = 0x42;
    bmpBytes[1] = 0x4d;
    const file = makeMockFile("image.bmp", "image/bmp", bmpBytes);

    const res = await fileToAttachmentResult(file, undefined, "zh");
    expect(res.error).toBeUndefined();
    expect(res.attachment).toBeDefined();
    expect(res.attachment?.name).toBe("image.png");
    expect(res.attachment?.mimeType).toBe("image/png");
    expect(res.attachment?.sizeBytes).toBe(pngBytes.byteLength);
    expect(res.attachment?.dataUrl?.startsWith("data:image/png;base64,")).toBe(true);
    expect(calls.length).toBe(1);
    expect(calls[0]?.type).toBe("image/png");

    // Small BMP (< 2 MB) is ALSO converted to PNG so downstream LLMs never receive image/bmp
    const smallBmp = new Uint8Array(128 * 1024);
    smallBmp[0] = 0x42;
    smallBmp[1] = 0x4d;
    const smallRes = await fileToAttachmentResult(
      makeMockFile("icon.BMP", "image/bmp", smallBmp),
      undefined,
      "en",
    );
    expect(smallRes.attachment?.name).toBe("icon.png");
    expect(smallRes.attachment?.mimeType).toBe("image/png");
  } finally {
    g.createImageBitmap = origCreateImageBitmap;
    g.OffscreenCanvas = origOffscreenCanvas;
  }
});

test("preprocessImageFile: downgrades >4 MiB PNG to high-quality JPEG via HTMLCanvasElement fallback", async () => {
  const g = globalThis as Record<string, unknown>;
  const origCreateImageBitmap = g.createImageBitmap;
  const origOffscreenCanvas = g.OffscreenCanvas;
  const origDocument = g.document;

  const jpegBytes = new Uint8Array(450 * 1024);
  jpegBytes[0] = 0xff;
  jpegBytes[1] = 0xd8;
  jpegBytes[2] = 0xff;
  const encodedTypes: Array<{ type?: string; quality?: number }> = [];

  g.OffscreenCanvas = undefined;
  g.createImageBitmap = async () => ({ width: 3840, height: 2160, close: () => {} });
  g.document = {
    createElement: (tag: string) => {
      if (tag !== "canvas") return null;
      return {
        width: 0,
        height: 0,
        getContext: () => ({ drawImage: () => {} }),
        toBlob: (cb: (b: Blob | null) => void, type?: string, quality?: number) => {
          encodedTypes.push({ type, quality });
          cb({
            size: jpegBytes.byteLength,
            type: type ?? "image/jpeg",
            arrayBuffer: async () => jpegBytes.buffer,
          } as unknown as Blob);
        },
      };
    },
  };

  try {
    const bigPngBytes = new Uint8Array(IMAGE_COMPRESS_THRESHOLD_BYTES + 1024 * 1024);
    bigPngBytes[0] = 0x89;
    bigPngBytes[1] = 0x50;
    const bigPng = makeMockFile("4k-screen.png", "image/png", bigPngBytes);

    const out = await preprocessImageFile(bigPng, bigPng.name, bigPng.type);
    expect(out).not.toBeNull();
    expect(out?.mimeType).toBe("image/jpeg");
    expect(out?.name).toBe("4k-screen.jpg");
    expect(out?.bytes.byteLength).toBe(jpegBytes.byteLength);
    expect(encodedTypes[0]?.type).toBe("image/jpeg");
    expect(encodedTypes[0]?.quality).toBe(0.9);
  } finally {
    g.createImageBitmap = origCreateImageBitmap;
    g.OffscreenCanvas = origOffscreenCanvas;
    g.document = origDocument;
  }
});

test("fileToAttachmentResult: rejects attachments exceeding 64 MiB with localized error", async () => {
  const oversized = {
    name: "massive.png",
    type: "image/png",
    size: MAX_ATTACHMENT_UPLOAD_BYTES + 1024,
    bytes: async () => new Uint8Array(MAX_ATTACHMENT_UPLOAD_BYTES + 1024),
    arrayBuffer: async () => new ArrayBuffer(MAX_ATTACHMENT_UPLOAD_BYTES + 1024),
  } as unknown as File;

  const zhRes = await fileToAttachmentResult(oversized, undefined, "zh");
  expect(zhRes.attachment).toBeUndefined();
  expect(zhRes.error).toContain("64 MB");
  expect(zhRes.error).toContain("massive.png");

  const enRes = await fileToAttachmentResult(oversized, undefined, "en");
  expect(enRes.attachment).toBeUndefined();
  expect(enRes.error).toContain("64 MB");
});

test("buildRpcAttachments: never duplicates inline dataUrl into previewUrl and strips dataUrl when path exists", () => {
  const inlineAtt: ChatAttachment = {
    id: "att-1",
    name: "shot.png",
    kind: "image",
    mimeType: "image/png",
    sizeBytes: 1024,
    dataUrl: "data:image/png;base64,AAAA",
    previewUrl: "data:image/png;base64,AAAA",
  };
  const uploadedAtt: ChatAttachment = {
    id: "att-2",
    name: "image.png",
    kind: "image",
    mimeType: "image/png",
    sizeBytes: 2048,
    path: "C:\\uploads\\att-2-image.png",
    dataUrl: "data:image/png;base64,BBBB",
    previewUrl: "http://127.0.0.1:48219/assets/uploads/att-2-image.png?token=abc",
  };

  const built = buildRpcAttachments([inlineAtt, uploadedAtt]);
  expect(built).toHaveLength(2);
  expect(built![0]!.dataUrl).toBe("data:image/png;base64,AAAA");
  expect(built![0]!.previewUrl).toBeUndefined();
  expect(built![1]!.dataUrl).toBeUndefined();
  expect(built![1]!.path).toBe("C:\\uploads\\att-2-image.png");
  expect(built![1]!.previewUrl).toBe("http://127.0.0.1:48219/assets/uploads/att-2-image.png?token=abc");
});

test("formatWsSendError: translates raw WebSocket exceeds 8 MiB into friendly localized message", () => {
  const zh = formatWsSendError(new Error("WebSocket message exceeds 8 MiB"), "zh");
  expect(zh).not.toContain("WebSocket message exceeds 8 MiB");
  expect(zh).toContain("7 MB");

  const en = formatWsSendError(new Error("WS_PAYLOAD_TOO_LARGE: exceeds 7 MiB"), "en");
  expect(en).not.toContain("WS_PAYLOAD_TOO_LARGE");
  expect(en).toContain("7 MB");

  expect(formatWsSendError(new Error("Other RPC failure"), "zh")).toBe("Other RPC failure");
});

test("createAnnaClient.callRpc: guards against >7 MiB WS payloads before socket.send", async () => {
  const g = globalThis as Record<string, unknown>;
  const origWs = g.WebSocket;
  let sendCount = 0;

  class MockWS {
    static OPEN = 1;
    readyState = 1;
    onopen: (() => void) | null = null;
    onmessage: ((evt: { data: string }) => void) | null = null;
    onerror: ((evt: unknown) => void) | null = null;
    onclose: ((evt: unknown) => void) | null = null;
    constructor() {
      setTimeout(() => this.onopen?.(), 0);
    }
    send() {
      sendCount++;
    }
    close() {}
  }
  g.WebSocket = MockWS;

  try {
    const client = createAnnaClient({ wsUrl: "ws://127.0.0.1:48219/ws", token: "tok" });
    const state = await client.connect(() => {});
    expect(state).toBe("connected");

    const hugeText = "A".repeat(MAX_WS_RPC_PAYLOAD_BYTES + 1024);
    let errMsg = "";
    try {
      await client.callRpc("chat.send", { text: hugeText });
    } catch (e) {
      errMsg = e instanceof Error ? e.message : String(e);
    }
    expect(errMsg).toContain("WS_PAYLOAD_TOO_LARGE");
    expect(sendCount).toBe(0);
    client.disconnect();
  } finally {
    g.WebSocket = origWs;
  }
});

test("createAnnaStore.sendChatMessage: uploads inline BMP attachment before chat.send so WS carries path+previewUrl instead of base64", async () => {
  const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  let uploadCalls = 0;

  const mockClient: AnnaClient = {
    wsUrl: "ws://127.0.0.1:48219/ws",
    getRuntimeInfo: () => null,
    async connect(onStateChange: (s: DaemonConnectionState) => void) {
      onStateChange("connected");
      return "connected";
    },
    disconnect() {},
    sendRpc: () => true,
    async callRpc<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
      rpcCalls.push({ method, params });
      return {} as T;
    },
    async uploadAttachment(att: ChatAttachment): Promise<ChatAttachment> {
      uploadCalls++;
      return {
        ...att,
        name: "image.png",
        mimeType: "image/png",
        sizeBytes: 245_000,
        path: "C:\\anna\\uploads\\att-1-image.png",
        previewUrl: "http://127.0.0.1:48219/assets/uploads/att-1-image.png?token=secret",
        dataUrl: undefined,
      };
    },
    openInIde: async () => false,
  } as unknown as AnnaClient;

  const store = createAnnaStore({ demoMode: false, client: mockClient });
  store.connectDaemon();
  await new Promise((r) => setTimeout(r, 20));

  const bmpAttachment: ChatAttachment = {
    id: "att-bmp-1",
    name: "image.bmp",
    kind: "image",
    mimeType: "image/bmp",
    sizeBytes: 6_300_000,
    dataUrl: "data:image/bmp;base64,Qk0=",
    previewUrl: "data:image/bmp;base64,Qk0=",
  };

  store.sendChatMessage("看看这张截图", [bmpAttachment]);
  await new Promise((r) => setTimeout(r, 20));

  expect(uploadCalls).toBe(1);
  const chatSend = rpcCalls.find((c) => c.method === "chat.send");
  expect(chatSend).toBeDefined();
  const sentAtts = chatSend!.params.attachments as Array<Record<string, unknown>>;
  expect(sentAtts).toHaveLength(1);
  expect(sentAtts[0]!.name).toBe("image.png");
  expect(sentAtts[0]!.mimeType).toBe("image/png");
  expect(sentAtts[0]!.path).toBe("C:\\anna\\uploads\\att-1-image.png");
  expect(sentAtts[0]!.dataUrl).toBeUndefined();
});
