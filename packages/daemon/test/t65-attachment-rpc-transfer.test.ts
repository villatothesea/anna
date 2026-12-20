import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import {
  ATTACHMENT_UPLOAD_STAGING_TTL_MS,
  AttachmentTransferService,
} from "../src/orchestrator/attachment-transfer.ts";
import { createTempDir, createTestDaemon, TestWsClient, waitUntil } from "./helpers.ts";

// Minimal valid 1x1 PNG bytes
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=",
  "base64",
);

/** PNG header + deterministic filler so chunking actually splits the payload. */
function buildFakePng(totalBytes: number): Buffer {
  const buf = Buffer.alloc(totalBytes);
  TINY_PNG.copy(buf, 0, 0, Math.min(TINY_PNG.byteLength, totalBytes));
  for (let i = TINY_PNG.byteLength; i < totalBytes; i++) buf[i] = (i * 31) & 0xff;
  return buf;
}

function splitBase64Chunks(bytes: Buffer, chunkBytes: number): string[] {
  const out: string[] = [];
  for (let off = 0; off < bytes.byteLength; off += chunkBytes) {
    out.push(bytes.subarray(off, off + chunkBytes).toString("base64"));
  }
  return out;
}

function readAllViaService(svc: AttachmentTransferService, params: { path?: string; fileName?: string; previewUrl?: string }, length: number): Buffer {
  const parts: Buffer[] = [];
  let offset = 0;
  for (let guard = 0; guard < 10_000; guard++) {
    const res = svc.readChunk({ ...params, offset, length });
    parts.push(Buffer.from(res.dataBase64, "base64"));
    offset += res.bytesRead;
    if (res.eof) break;
  }
  return Buffer.concat(parts);
}

describe("T65: attachment.upload / attachment.read chunked RPC transfer (LAN + relay safe)", () => {
  test("T65.1 out-of-order chunk upload persists into uploadsDir and round-trips byte-exact via chunked read", () => {
    const root = createTempDir("anna-att-xfer-");
    const uploadsDir = join(root, "uploads");
    const svc = new AttachmentTransferService(uploadsDir, () => ({
      httpUrl: "http://127.0.0.1:1",
      authToken: "local-token",
    }));

    const payload = buildFakePng(300 * 1024 + 17);
    const chunks = splitBase64Chunks(payload, 128 * 1024);
    expect(chunks.length).toBe(3);

    // Deliver last chunk first, then retry chunk 0 (idempotent overwrite), then the middle one.
    const r2 = svc.uploadChunk({ uploadId: "up-1", name: "Screenshot 2026.png", mimeType: "image/png", chunkIndex: 2, totalChunks: 3, dataBase64: chunks[2]! });
    expect(r2.done).toBe(false);
    svc.uploadChunk({ uploadId: "up-1", name: "Screenshot 2026.png", chunkIndex: 0, totalChunks: 3, dataBase64: chunks[0]! });
    const r0b = svc.uploadChunk({ uploadId: "up-1", name: "Screenshot 2026.png", chunkIndex: 0, totalChunks: 3, dataBase64: chunks[0]! });
    expect(r0b.done).toBe(false);
    if (!r0b.done) expect(r0b.receivedChunks).toBe(2);
    expect(svc.stagedUploadCount).toBe(1);

    const done = svc.uploadChunk({ uploadId: "up-1", name: "Screenshot 2026.png", chunkIndex: 1, totalChunks: 3, dataBase64: chunks[1]! });
    expect(done.done).toBe(true);
    expect(svc.stagedUploadCount).toBe(0);
    if (!done.done) throw new Error("expected done");

    const att = done.attachment;
    expect(att.kind).toBe("image");
    expect(att.mimeType).toBe("image/png");
    expect(att.sizeBytes).toBe(payload.byteLength);
    expect(att.path).toBeTruthy();
    expect(resolve(att.path!).toLowerCase().startsWith(resolve(uploadsDir).toLowerCase() + sep)).toBe(true);
    expect(readFileSync(att.path!).equals(payload)).toBe(true);
    // Desktop-compatible previewUrl (local HTTP + local token) for desktop rendering
    expect(att.previewUrl).toContain("/assets/uploads/");

    // Read back by absolute path, by bare fileName and by previewUrl
    const byPath = readAllViaService(svc, { path: att.path! }, 100 * 1024);
    expect(byPath.equals(payload)).toBe(true);
    const fileName = att.path!.split(/[\\/]/).pop()!;
    expect(readAllViaService(svc, { fileName }, 64 * 1024).equals(payload)).toBe(true);
    expect(readAllViaService(svc, { previewUrl: att.previewUrl! }, 512 * 1024).equals(payload)).toBe(true);

    const first = svc.readChunk({ path: att.path!, offset: 0, length: 10 });
    expect(first.mimeType).toBe("image/png");
    expect(first.totalBytes).toBe(payload.byteLength);
    expect(first.bytesRead).toBe(10);
    expect(first.eof).toBe(false);

    // Offset past EOF returns an empty terminal chunk instead of throwing
    const past = svc.readChunk({ path: att.path!, offset: payload.byteLength + 50 });
    expect(past.bytesRead).toBe(0);
    expect(past.eof).toBe(true);
  });

  test("T65.2 read scope guard: traversal, relative paths, non-image files outside uploads and missing files are rejected", () => {
    const root = createTempDir("anna-att-guard-");
    const uploadsDir = join(root, "uploads");
    mkdirSync(uploadsDir, { recursive: true });
    const svc = new AttachmentTransferService(uploadsDir, () => undefined);

    const secret = join(root, "secret.txt");
    writeFileSync(secret, "top-secret");
    const outsideImage = join(root, "desk", "drag-drop.png");
    mkdirSync(dirname(outsideImage), { recursive: true });
    writeFileSync(outsideImage, TINY_PNG);
    writeFileSync(join(uploadsDir, "notes.txt"), "uploaded text");

    expect(() => svc.readChunk({ fileName: "../secret.txt" })).toThrow();
    expect(() => svc.readChunk({ fileName: "..\\secret.txt" })).toThrow();
    expect(() => svc.readChunk({ previewUrl: "http://x/assets/uploads/..%2Fsecret.txt?token=a" })).toThrow();
    expect(() => svc.readChunk({ path: "relative/secret.txt" })).toThrow();
    expect(() => svc.readChunk({ path: secret })).toThrow(/uploads directory/);
    expect(() => svc.readChunk({ path: join(uploadsDir, "..", "secret.txt") })).toThrow(/uploads directory/);
    expect(() => svc.readChunk({ fileName: "missing.png" })).toThrow(/not found/i);
    expect(() => svc.readChunk({ path: join(root, "missing.png") })).toThrow(/not found/i);
    expect(() => svc.readChunk({})).toThrow();

    // Allowed: any file inside uploads, and image files elsewhere (desktop drag-dropped screenshots)
    expect(Buffer.from(svc.readChunk({ fileName: "notes.txt" }).dataBase64, "base64").toString()).toBe("uploaded text");
    const img = svc.readChunk({ path: outsideImage });
    expect(img.mimeType).toBe("image/png");
    expect(Buffer.from(img.dataBase64, "base64").equals(TINY_PNG)).toBe(true);
  });

  test("T65.3 upload validation, size cap and stale staging TTL", () => {
    const root = createTempDir("anna-att-cap-");
    let now = 1_000_000;
    const svc = new AttachmentTransferService(join(root, "uploads"), () => undefined, () => now);

    expect(() => svc.uploadChunk({ uploadId: "u", name: "a.png", chunkIndex: 2, totalChunks: 2, dataBase64: "AA==" })).toThrow(/chunkIndex/);
    expect(() => svc.uploadChunk({ uploadId: "u", name: "a.png", chunkIndex: 0, totalChunks: 0, dataBase64: "AA==" })).toThrow(/totalChunks/);
    expect(() => svc.uploadChunk({ uploadId: "u", name: "a.png", chunkIndex: 0, totalChunks: 1, dataBase64: "not base64 !!" })).toThrow(/base64/);
    expect(() =>
      svc.uploadChunk({ uploadId: "u", name: "a.png", chunkIndex: 0, totalChunks: 1, dataBase64: Buffer.alloc(1024 * 1024 + 1).toString("base64") }),
    ).toThrow(/limit/);

    // Abandoned staged upload is pruned after TTL
    svc.uploadChunk({ uploadId: "stale", name: "a.png", chunkIndex: 0, totalChunks: 2, dataBase64: TINY_PNG.toString("base64") });
    expect(svc.stagedUploadCount).toBe(1);
    now += ATTACHMENT_UPLOAD_STAGING_TTL_MS + 1;
    svc.uploadChunk({ uploadId: "fresh", name: "b.png", chunkIndex: 0, totalChunks: 2, dataBase64: TINY_PNG.toString("base64") });
    expect(svc.stagedUploadCount).toBe(1);

    // totalChunks mismatch aborts the staged upload
    expect(() => svc.uploadChunk({ uploadId: "fresh", name: "b.png", chunkIndex: 1, totalChunks: 3, dataBase64: "AA==" })).toThrow(/totalChunks/);
    expect(svc.stagedUploadCount).toBe(0);
  });

  test("T65.4 end-to-end: paired mobile device uploads over RPC, sends chat with attachment, reads desktop upload back; HTTP preview stays authenticated", async () => {
    const env = await createTestDaemon();
    try {
      // Pair a mobile device (same credential used by LAN WS and the E2EE relay session)
      const pairing = env.daemon.remoteService.createPairing();
      const pairRes = await fetch(`${env.httpUrl}/api/remote/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pairingCode: pairing.pairingCode, deviceName: "Pixel", deviceType: "mobile" }),
      });
      expect(pairRes.status).toBe(200);
      const { deviceToken } = (await pairRes.json()) as { deviceToken: string };

      // Unauthenticated WS must never reach attachment RPCs
      await expect(TestWsClient.connect(env.wsUrl, "bogus-token")).rejects.toThrow();

      const phone = await TestWsClient.connect(env.wsUrl, deviceToken);
      const desktop = await TestWsClient.connect(env.wsUrl, env.token);
      try {
        // 1. Phone → host: chunked upload then chat.send with the desktop-compatible attachment
        const shot = buildFakePng(90 * 1024);
        const parts = splitBase64Chunks(shot, 40 * 1024);
        let uploaded: { id: string; name: string; kind: "image" | "markdown" | "code" | "file"; path?: string; mimeType?: string; sizeBytes?: number } | null = null;
        for (let i = 0; i < parts.length; i++) {
          const res = await phone.call("attachment.upload", {
            uploadId: "mob-up-1",
            attachmentId: "att-mob-1",
            name: "IMG_0001.png",
            mimeType: "image/png",
            chunkIndex: i,
            totalChunks: parts.length,
            dataBase64: parts[i]!,
          });
          if (res.done) uploaded = res.attachment;
        }
        expect(uploaded).not.toBeNull();
        expect(uploaded!.id).toBe("att-mob-1");
        expect(existsSync(uploaded!.path!)).toBe(true);
        expect(resolve(uploaded!.path!).toLowerCase().startsWith(resolve(env.daemon.paths.uploadsDir).toLowerCase())).toBe(true);

        await phone.call("chat.send", {
          channel: "anna",
          text: "看下这张截图",
          attachments: [
            {
              id: uploaded!.id,
              name: uploaded!.name,
              kind: "image",
              path: uploaded!.path,
              mimeType: uploaded!.mimeType,
              sizeBytes: uploaded!.sizeBytes,
            },
          ],
        });
        await waitUntil(
          () => env.daemon.repos.messages.listHistory({ channel: "anna", limit: 20 }).messages.some((m) => m.senderKind === "human" && (m.attachments?.length ?? 0) > 0),
          5000,
        );
        const hist = await desktop.call("chat.history", { channel: "anna", limit: 20 });
        const humanMsg = hist.messages.find((m) => m.senderKind === "human" && (m.attachments?.length ?? 0) > 0)!;
        const att = humanMsg.attachments![0]!;
        expect(att.kind).toBe("image");
        expect(resolve(att.path!).toLowerCase()).toBe(resolve(uploaded!.path!).toLowerCase());
        // Desktop renders via the local authenticated HTTP preview URL
        expect(att.previewUrl).toContain(`${env.httpUrl}/assets/uploads/`);

        // 2. Host → phone: phone reads the attachment by path (what the mobile bubble does)
        const chunksBack: Buffer[] = [];
        let offset = 0;
        for (;;) {
          const r = await phone.call("attachment.read", { path: att.path!, offset, length: 32 * 1024 });
          chunksBack.push(Buffer.from(r.dataBase64, "base64"));
          offset += r.bytesRead;
          if (r.eof) break;
        }
        expect(Buffer.concat(chunksBack).equals(shot)).toBe(true);

        // Scope guard holds over RPC too
        await expect(phone.call("attachment.read", { fileName: "../daemon.db" })).rejects.toThrow();

        // 3. HTTP preview endpoint still requires auth (no token → 401; local token → 200)
        const fileName = att.path!.split(/[\\/]/).pop()!;
        const noAuth = await fetch(`${env.httpUrl}/assets/uploads/${encodeURIComponent(fileName)}`);
        expect(noAuth.status).toBe(401);
        const withAuth = await fetch(`${env.httpUrl}/assets/uploads/${encodeURIComponent(fileName)}`, {
          headers: { Authorization: `Bearer ${deviceToken}` },
        });
        expect(withAuth.status).toBe(200);
        expect(Buffer.from(await withAuth.arrayBuffer()).equals(shot)).toBe(true);
      } finally {
        await phone.close();
        await desktop.close();
      }
    } finally {
      await env.cleanup();
    }
  });
});
