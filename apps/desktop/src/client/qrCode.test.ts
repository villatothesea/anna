import { expect, test } from "nsh/test";
import {
  encodeQrMatrix,
  renderQrSvg,
  renderQrSvgDataUrl,
  resolvePairingQrPayload,
} from "./qrCode";
import type { PairingPayloadDTO, RemoteHostConfigDTO } from "./types";

test("encodeQrMatrix produces valid square QR matrix with finder patterns and fixed dark module", () => {
  const short = encodeQrMatrix(
    "anna://pair?v=2&relay=https%3A%2F%2Frelay.anna.dev&code=123456&hostId=host_abc&hostName=Workstation&pubKey=demoPubKeyX25519_0123456789abcdef0123456789&exp=1797154800000",
  );
  expect(short.version).toBeGreaterThanOrEqual(4);
  expect(short.size).toBe(short.version * 4 + 17);
  expect(short.modules.length).toBe(short.size);
  expect(short.modules[0]!.length).toBe(short.size);

  // Top-left 7x7 finder outer border & 3x3 center core
  expect(short.modules[0]![0]).toBe(true);
  expect(short.modules[0]![6]).toBe(true);
  expect(short.modules[1]![1]).toBe(false);
  expect(short.modules[3]![3]).toBe(true);

  // Fixed dark module at (4 * version + 9, 8)
  expect(short.modules[4 * short.version + 9]![8]).toBe(true);
});

test("renderQrSvg and renderQrSvgDataUrl emit crisp SVG with 4-module quiet zone", () => {
  const uri =
    "anna://pair?v=2&relay=https%3A%2F%2Frelay.anna.dev&code=654321&hostId=host_abc123&hostName=Workstation&pubKey=demoPubKeyX25519_0123456789abcdef0123456789&exp=1797154800000";
  const svg = renderQrSvg(uri, { size: 368, margin: 4 });
  expect(svg.startsWith("<svg ")).toBe(true);
  expect(svg.includes('width="368"')).toBe(true);
  expect(svg.includes("<path ")).toBe(true);
  expect(svg.endsWith("</svg>")).toBe(true);

  const dataUrl = renderQrSvgDataUrl(uri, { size: 368, margin: 4 });
  expect(dataUrl.startsWith("data:image/svg+xml;base64,")).toBe(true);
  expect(dataUrl.length).toBeGreaterThan(200);
});

test("resolvePairingQrPayload supports LAN-only, dual-path (LAN + Relay), and prefers daemon qrPayload", () => {
  const expiresAt = Date.now() + 300_000;
  const directUri = `anna://pair?v=2&relay=https%3A%2F%2Frelay.anna.dev&lan=http%3A%2F%2F192.168.1.42%3A48219&code=482910&hostId=host_abc123&hostName=Workstation&pubKey=pub_key_123&exp=${expiresAt}`;
  const pairing: PairingPayloadDTO = {
    version: 2,
    hostId: "host_abc123",
    hostName: "Workstation",
    hostPubKey: "pub_key_123",
    pairingCode: "482910",
    expiresAt,
    relayUrl: "https://relay.anna.dev",
    qrPayload: directUri,
    lanUrl: "http://192.168.1.42:48219",
    lanUrls: ["http://192.168.1.42:48219"],
    mobileUrl: null,
  };
  const cfg: RemoteHostConfigDTO = {
    hostId: "host_abc123",
    hostName: "Workstation",
    hostPubKey: "pub_key_123",
    e2eeEnabled: true,
    lanEnabled: true,
    lanPort: 48219,
    lanUrls: ["http://192.168.1.42:48219"],
    relayEnabled: true,
    relayUrl: "https://relay.anna.dev",
    relaySecretConfigured: true,
    relayStatus: "connected",
    relayError: null,
    pairedDevicesCount: 1,
    mobileUrl: null,
  };

  expect(resolvePairingQrPayload(pairing, cfg)).toBe(directUri);

  // Dual-path assembly when qrPayload is null and both LAN + Relay exist
  const dualPath = resolvePairingQrPayload({ ...pairing, qrPayload: null }, cfg);
  expect(dualPath.startsWith("anna://pair?")).toBe(true);
  expect(dualPath.includes("v=2")).toBe(true);
  expect(dualPath.includes("code=482910")).toBe(true);
  expect(dualPath.includes("relay=https%3A%2F%2Frelay.anna.dev")).toBe(true);
  expect(dualPath.includes("lan=http%3A%2F%2F192.168.1.42%3A48219")).toBe(true);
  expect(dualPath.includes("pubKey=pub_key_123")).toBe(true);

  // LAN-only assembly when relayUrl is NOT configured
  const lanOnly = resolvePairingQrPayload(
    {
      ...pairing,
      qrPayload: null,
      relayUrl: null,
      lanUrl: "http://192.168.1.42:48219",
      lanUrls: ["http://192.168.1.42:48219", "http://10.0.0.5:48219"],
    },
    { ...cfg, relayUrl: "", relayEnabled: false },
  );
  expect(lanOnly.startsWith("anna://pair?")).toBe(true);
  expect(lanOnly.includes("relay=")).toBe(false);
  expect(lanOnly.includes("lan=http%3A%2F%2F192.168.1.42%3A48219")).toBe(true);
  expect(lanOnly.includes("lanUrls=")).toBe(true);
  expect(lanOnly.includes("code=482910")).toBe(true);

  // Returns empty string only when neither LAN nor Relay URL is available
  const empty = resolvePairingQrPayload(
    { ...pairing, qrPayload: null, relayUrl: null, lanUrl: null, lanUrls: [] },
    { ...cfg, relayUrl: "", relayEnabled: false, lanUrls: [] },
  );
  expect(empty).toBe("");
});

test("renderQrSvgDataUrl handles long multi-NIC LAN + Relay pairing URIs (>300 bytes) via V11..V16 without throwing", () => {
  const longPayload = resolvePairingQrPayload(
    {
      version: 2,
      hostId: "host_0123456789abcdef",
      hostName: "VILLA-WORKSTATION-PRO",
      hostPubKey: "MCowBQYDK2VwAyEAbcdef0123456789ABCDEF0123456789abcdef01234=",
      pairingCode: "839201",
      expiresAt: 1797165900000,
      relayUrl: "https://relay.example.com",
      qrPayload: null,
      lanUrl: "http://192.168.1.102:48219",
      lanUrls: [
        "http://192.168.1.102:48219",
        "http://172.26.144.1:48219",
        "http://10.0.0.55:48219",
        "http://172.18.0.1:48219",
      ],
      mobileUrl: null,
    },
    null,
  );
  expect(longPayload.length).toBeGreaterThan(280);
  // Caps lanUrls to top 3 to keep QR crisp
  expect(longPayload.includes("172.18.0.1")).toBe(false);

  const dataUrl = renderQrSvgDataUrl(longPayload, { size: 368, margin: 4 });
  expect(dataUrl.startsWith("data:image/svg+xml;base64,")).toBe(true);
  expect(dataUrl.length).toBeGreaterThan(500);
});
