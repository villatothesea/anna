import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  buildDaemonMediaUrl,
  isImageMediaFilePath,
  isVideoFilePath,
  parseHttpByteRange,
} from "@anna/shared";
import { AnnaDaemon } from "../src/daemon.ts";
import { hasValidVideoMediaMagic, validateStreamableMediaPath } from "../src/worktree/fs-service.ts";
import { createTempDir } from "./helpers.ts";

// Minimal valid 1x1 PNG
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=",
  "base64",
);

/** Builds a valid ISO BMFF (.mp4 / .mov / .m4v) fixture with deterministic payload bytes for Range assertions. */
function buildSyntheticMp4(brand: string, payloadLen = 256): Buffer {
  const header = Buffer.alloc(16);
  header.writeUInt32BE(16, 0);
  header.write("ftyp", 4, "ascii");
  header.write(brand.padEnd(4, " ").slice(0, 4), 8, "ascii");
  header.writeUInt32BE(0, 12);
  const body = Buffer.alloc(payloadLen);
  for (let i = 0; i < payloadLen; i++) body[i] = (i * 17 + 3) & 0xff;
  return Buffer.concat([header, body]);
}

/** Builds a valid EBML/WebM fixture with deterministic payload bytes. */
function buildSyntheticWebm(payloadLen = 192): Buffer {
  const header = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]);
  const body = Buffer.alloc(payloadLen);
  for (let i = 0; i < payloadLen; i++) body[i] = (i * 29 + 7) & 0xff;
  return Buffer.concat([header, body]);
}

describe("T107: Authenticated HTTP Range (206) media stream & path/magic security", () => {
  test("T107.1 parseHttpByteRange & media helpers handle closed, open-ended, suffix, clamped & unsatisfiable ranges", () => {
    expect(isVideoFilePath("E:\\clips\\demo.mp4")).toBe(true);
    expect(isVideoFilePath("file:///E:/clips/tour.WEBM#t=3")).toBe(true);
    expect(isVideoFilePath("/Users/dev/screen.mov?v=1")).toBe(true);
    expect(isVideoFilePath("clip.m4v")).toBe(true);
    expect(isVideoFilePath("secret.txt")).toBe(false);
    expect(isVideoFilePath("shot.png")).toBe(false);

    expect(isImageMediaFilePath("shot.png")).toBe(true);
    expect(isImageMediaFilePath("icon.ico")).toBe(true);
    expect(isImageMediaFilePath("logo.svg?v=2")).toBe(true);
    expect(isImageMediaFilePath("clip.mp4")).toBe(false);

    expect(parseHttpByteRange(null, 100)).toEqual({ kind: "full" });
    expect(parseHttpByteRange("items=0-5", 100)).toEqual({ kind: "full" });
    expect(parseHttpByteRange("bytes=0-1, 2-3", 100)).toEqual({ kind: "full" });

    expect(parseHttpByteRange("bytes=0-9", 100)).toEqual({
      kind: "partial",
      start: 0,
      end: 9,
      length: 10,
    });
    expect(parseHttpByteRange("bytes=90-999", 100)).toEqual({
      kind: "partial",
      start: 90,
      end: 99,
      length: 10,
    });
    expect(parseHttpByteRange("bytes=80-", 100)).toEqual({
      kind: "partial",
      start: 80,
      end: 99,
      length: 20,
    });
    expect(parseHttpByteRange("bytes=-15", 100)).toEqual({
      kind: "partial",
      start: 85,
      end: 99,
      length: 15,
    });
    expect(parseHttpByteRange("bytes=-500", 100)).toEqual({
      kind: "partial",
      start: 0,
      end: 99,
      length: 100,
    });

    expect(parseHttpByteRange("bytes=100-120", 100)).toEqual({ kind: "unsatisfiable" });
    expect(parseHttpByteRange("bytes=50-10", 100)).toEqual({ kind: "unsatisfiable" });
    expect(parseHttpByteRange("bytes=-0", 100)).toEqual({ kind: "unsatisfiable" });
    expect(parseHttpByteRange("bytes=0-0", 0)).toEqual({ kind: "unsatisfiable" });

    expect(hasValidVideoMediaMagic(".mp4", buildSyntheticMp4("isom", 16))).toBe(true);
    expect(hasValidVideoMediaMagic(".mov", buildSyntheticMp4("qt  ", 16))).toBe(true);
    expect(hasValidVideoMediaMagic(".m4v", buildSyntheticMp4("M4V ", 16))).toBe(true);
    expect(hasValidVideoMediaMagic(".webm", buildSyntheticWebm(16))).toBe(true);
    expect(hasValidVideoMediaMagic(".mp4", Buffer.from("not a real mp4 file"))).toBe(false);
    expect(hasValidVideoMediaMagic(".webm", Buffer.from("<!doctype html>"))).toBe(false);
  });

  test("T107.2 /api/media/stream serves HTTP Range 206 slices, HEAD metadata, CORS headers, and SVG sandbox for paired LAN devices", async () => {
    const tempRoot = createTempDir("anna-media-range-");
    const annaHome = join(tempRoot, ".anna");
    const mediaDir = join(tempRoot, "media");
    mkdirSync(mediaDir, { recursive: true });

    const mp4Bytes = buildSyntheticMp4("isom", 320);
    const webmBytes = buildSyntheticWebm(140);
    const mp4Path = join(mediaDir, "demo.mp4");
    const webmPath = join(mediaDir, "preview.webm");
    const movPath = join(mediaDir, "capture.mov");
    const pngPath = join(mediaDir, "shot.png");
    const svgPath = join(mediaDir, "vector.svg");
    writeFileSync(mp4Path, mp4Bytes);
    writeFileSync(webmPath, webmBytes);
    writeFileSync(movPath, buildSyntheticMp4("qt  ", 64));
    writeFileSync(pngPath, TINY_PNG);
    writeFileSync(svgPath, '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>');

    let simulatedClientIp = "192.168.1.42";
    const daemon = new AnnaDaemon({
      annaHome,
      port: 0,
      writeDiscoveryFile: false,
      startBackgroundTimers: false,
      resolveRequestIp: () => simulatedClientIp,
    });

    try {
      const { httpUrl } = daemon.start();
      const pairing = daemon.remoteService.createPairing();
      const paired = daemon.remoteService.exchangePairing({
        pairingCode: pairing.pairingCode,
        deviceName: "Test Phone",
        deviceType: "mobile",
      });
      const deviceToken = paired.deviceToken;

      // 1. CORS preflight OPTIONS
      const optRes = await fetch(`${httpUrl}/api/media/stream`, { method: "OPTIONS" });
      expect(optRes.status).toBe(204);
      expect(optRes.headers.get("access-control-allow-origin")).toBe("*");
      expect(optRes.headers.get("access-control-allow-headers")).toContain("Range");
      expect(optRes.headers.get("x-anna-media-endpoint")).toBe("1");

      // 2. HEAD metadata probe (used by mobile image mtime cache-busting & video probing)
      const headRes = await fetch(buildDaemonMediaUrl(httpUrl, mp4Path, deviceToken), {
        method: "HEAD",
      });
      expect(headRes.status).toBe(200);
      expect(headRes.headers.get("content-type")).toBe("video/mp4");
      expect(headRes.headers.get("accept-ranges")).toBe("bytes");
      expect(headRes.headers.get("content-length")).toBe(String(mp4Bytes.byteLength));
      expect(Number(headRes.headers.get("x-media-mtime-ms"))).toBeGreaterThan(0);
      expect(headRes.headers.get("x-content-type-options")).toBe("nosniff");
      expect((await headRes.arrayBuffer()).byteLength).toBe(0);

      // 3. HTTP 206 Partial Content: closed range bytes=0-31
      const r1 = await fetch(buildDaemonMediaUrl(httpUrl, mp4Path, deviceToken), {
        headers: { Range: "bytes=0-31" },
      });
      expect(r1.status).toBe(206);
      expect(r1.headers.get("content-range")).toBe(`bytes 0-31/${mp4Bytes.byteLength}`);
      expect(r1.headers.get("content-length")).toBe("32");
      expect(Buffer.from(await r1.arrayBuffer()).equals(mp4Bytes.subarray(0, 32))).toBe(true);

      // 4. HTTP 206 Partial Content: open-ended range bytes=200-
      const r2 = await fetch(buildDaemonMediaUrl(httpUrl, mp4Path, deviceToken), {
        headers: { Range: "bytes=200-" },
      });
      expect(r2.status).toBe(206);
      expect(r2.headers.get("content-range")).toBe(
        `bytes 200-${mp4Bytes.byteLength - 1}/${mp4Bytes.byteLength}`,
      );
      expect(Buffer.from(await r2.arrayBuffer()).equals(mp4Bytes.subarray(200))).toBe(true);

      // 5. HTTP 206 Partial Content: suffix range bytes=-24
      const r3 = await fetch(buildDaemonMediaUrl(httpUrl, mp4Path, deviceToken), {
        headers: { Range: "bytes=-24" },
      });
      expect(r3.status).toBe(206);
      expect(
        Buffer.from(await r3.arrayBuffer()).equals(mp4Bytes.subarray(mp4Bytes.byteLength - 24)),
      ).toBe(true);

      // 6. HTTP 416 Range Not Satisfiable
      const r416 = await fetch(buildDaemonMediaUrl(httpUrl, mp4Path, deviceToken), {
        headers: { Range: `bytes=${mp4Bytes.byteLength + 10}-${mp4Bytes.byteLength + 20}` },
      });
      expect(r416.status).toBe(416);
      expect(r416.headers.get("content-range")).toBe(`bytes */${mp4Bytes.byteLength}`);

      // 7. WebM & MOV & file:/// URI input & PNG + SVG (sandbox CSP)
      const webmRes = await fetch(buildDaemonMediaUrl(httpUrl, webmPath, deviceToken), {
        headers: { Range: "bytes=0-15" },
      });
      expect(webmRes.status).toBe(206);
      expect(webmRes.headers.get("content-type")).toBe("video/webm");
      expect(Buffer.from(await webmRes.arrayBuffer()).equals(webmBytes.subarray(0, 16))).toBe(true);

      const movRes = await fetch(
        buildDaemonMediaUrl(httpUrl, pathToFileURL(movPath).href, deviceToken),
      );
      expect(movRes.status).toBe(200);
      expect(movRes.headers.get("content-type")).toBe("video/quicktime");

      const pngRes = await fetch(buildDaemonMediaUrl(httpUrl, pngPath, deviceToken, "1234-68"));
      expect(pngRes.status).toBe(200);
      expect(pngRes.headers.get("content-type")).toBe("image/png");
      expect(pngRes.headers.get("cache-control")).toBe("private, max-age=300");
      expect(Buffer.from(await pngRes.arrayBuffer()).equals(TINY_PNG)).toBe(true);

      const svgRes = await fetch(buildDaemonMediaUrl(httpUrl, svgPath, deviceToken));
      expect(svgRes.status).toBe(200);
      expect(svgRes.headers.get("content-type")).toBe("image/svg+xml");
      expect(svgRes.headers.get("content-security-policy")).toBe("sandbox");

      // 8. Revoking the device immediately cuts off media streaming with 401
      daemon.remoteService.revokeDevice(paired.device.id);
      const revokedRes = await fetch(buildDaemonMediaUrl(httpUrl, mp4Path, deviceToken));
      expect(revokedRes.status).toBe(401);
    } finally {
      await daemon.stop();
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test("T107.3 security guardrails reject unauthenticated callers, non-local master token, disallowed extensions, magic spoofing, traversal & ANNA_HOME leaks", async () => {
    const tempRoot = createTempDir("anna-media-sec-");
    const annaHome = join(tempRoot, ".anna");
    const uploadsDir = join(annaHome, "uploads");
    const mediaDir = join(tempRoot, "media");
    mkdirSync(uploadsDir, { recursive: true });
    mkdirSync(mediaDir, { recursive: true });

    const validMp4 = join(mediaDir, "ok.mp4");
    const fakeMp4 = join(mediaDir, "spoof.mp4");
    const fakePng = join(mediaDir, "spoof.png");
    const secretTxt = join(mediaDir, "secret.txt");
    const secretJson = join(mediaDir, "daemon.json");
    const annaInternalPng = join(annaHome, "internal.png");
    const annaUploadPng = join(uploadsDir, "allowed-upload.png");

    writeFileSync(validMp4, buildSyntheticMp4("isom", 64));
    writeFileSync(fakeMp4, "TOP_SECRET_API_KEY=sk-1234567890");
    writeFileSync(fakePng, "not a real png file");
    writeFileSync(secretTxt, "private text");
    writeFileSync(secretJson, '{"token":"secret"}');
    writeFileSync(annaInternalPng, TINY_PNG);
    writeFileSync(annaUploadPng, TINY_PNG);

    let simulatedClientIp = "192.168.1.99";
    const daemon = new AnnaDaemon({
      annaHome,
      port: 0,
      writeDiscoveryFile: false,
      startBackgroundTimers: false,
      resolveRequestIp: () => simulatedClientIp,
    });

    try {
      const { httpUrl, token: hostMasterToken } = daemon.start();
      const pairing = daemon.remoteService.createPairing();
      const paired = daemon.remoteService.exchangePairing({
        pairingCode: pairing.pairingCode,
        deviceName: "Remote Viewer",
        deviceType: "mobile",
      });
      const deviceToken = paired.deviceToken;

      // 1. Missing token -> 401
      const noAuth = await fetch(`${httpUrl}/api/media/stream?path=${encodeURIComponent(validMp4)}`);
      expect(noAuth.status).toBe(401);

      // 2. Wrong token -> 401
      const badAuth = await fetch(buildDaemonMediaUrl(httpUrl, validMp4, "invalid-token"));
      expect(badAuth.status).toBe(401);

      // 3. Host master token from non-localhost IP -> 401
      const remoteMaster = await fetch(buildDaemonMediaUrl(httpUrl, validMp4, hostMasterToken));
      expect(remoteMaster.status).toBe(401);

      // 4. Missing path query -> 400
      const noPath = await fetch(
        `${httpUrl}/api/media/stream?token=${encodeURIComponent(deviceToken)}`,
      );
      expect(noPath.status).toBe(400);

      // 5. Disallowed extensions (.txt / .json) -> 403
      const txtRes = await fetch(buildDaemonMediaUrl(httpUrl, secretTxt, deviceToken));
      expect(txtRes.status).toBe(403);
      expect(((await txtRes.json()) as { code: string }).code).toBe("MEDIA_FORBIDDEN_EXT");

      const jsonRes = await fetch(buildDaemonMediaUrl(httpUrl, secretJson, deviceToken));
      expect(jsonRes.status).toBe(403);

      // 6. Magic-byte spoofing (text renamed to .mp4 / .png) -> 403
      const spoofMp4Res = await fetch(buildDaemonMediaUrl(httpUrl, fakeMp4, deviceToken));
      expect(spoofMp4Res.status).toBe(403);
      expect(((await spoofMp4Res.json()) as { code: string }).code).toBe("MEDIA_INVALID_MAGIC");

      const spoofPngRes = await fetch(buildDaemonMediaUrl(httpUrl, fakePng, deviceToken));
      expect(spoofPngRes.status).toBe(403);
      expect(((await spoofPngRes.json()) as { code: string }).code).toBe("MEDIA_INVALID_MAGIC");

      // 7. Path traversal ('..') -> 403
      const traversalRes = await fetch(
        buildDaemonMediaUrl(httpUrl, `${mediaDir}/../media/ok.mp4`, deviceToken),
      );
      expect(traversalRes.status).toBe(403);
      expect(((await traversalRes.json()) as { code: string }).code).toBe("MEDIA_FORBIDDEN_PATH");

      // 8. %ANNA_HOME% isolation for remote device: internal file blocked (403), uploads/ allowed (200)
      const internalRes = await fetch(buildDaemonMediaUrl(httpUrl, annaInternalPng, deviceToken));
      expect(internalRes.status).toBe(403);
      expect(((await internalRes.json()) as { code: string }).code).toBe("MEDIA_FORBIDDEN_PATH");

      const uploadRes = await fetch(buildDaemonMediaUrl(httpUrl, annaUploadPng, deviceToken));
      expect(uploadRes.status).toBe(200);

      // 9. Non-existent valid-extension file -> 404
      const missingRes = await fetch(
        buildDaemonMediaUrl(httpUrl, join(mediaDir, "does-not-exist.mp4"), deviceToken),
      );
      expect(missingRes.status).toBe(404);

      // 10. Direct validator rejects UNC & reserved device paths
      const uncCheck = validateStreamableMediaPath({
        rawPath: "\\\\evil-server\\share\\demo.mp4",
        annaHome,
        uploadsDir,
        callerRole: "remote_admin",
      });
      expect(uncCheck.ok).toBe(false);
      if (!uncCheck.ok) expect(uncCheck.status).toBe(403);
    } finally {
      await daemon.stop();
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
