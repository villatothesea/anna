/**
 * Cross-runtime End-to-End Encryption (E2EE) & Paseo-style Pairing URI helpers.
 * Uses standard Web Crypto API (X25519 + HKDF-SHA256 + AES-256-GCM) with zero Node-only deps,
 * so Daemon (Bun), Desktop (WebView), and Mobile (Browser/Capacitor) share the exact same logic.
 */

export const E2EE_ALGORITHM = "x25519-aes256gcm" as const;

export interface E2eeKeyPair {
  /** 32-byte raw X25519 public key encoded as base64url */
  publicKey: string;
  /** PKCS8 DER X25519 private key encoded as base64url */
  privateKey: string;
}

export interface E2eeClientHello {
  __anna_e2ee_handshake__: "client_hello";
  alg: typeof E2EE_ALGORITHM;
  clientPubKey: string;
  salt: string;
  /** Wave 2 O-P1-1: Optional handshake negotiation for raw binary AES-GCM frames (eliminates 33% Base64 overhead). */
  binaryCiphertext?: boolean;
}

export interface E2eeServerHello {
  __anna_e2ee_handshake__: "server_hello";
  alg: typeof E2EE_ALGORITHM;
  hostId: string;
  hostPubKey: string;
  verified: true;
  /** Wave 2 O-P1-1: True when both peers negotiated binary ciphertext frames; omitted/false for legacy JSON envelopes. */
  binaryCiphertext?: boolean;
}

export interface E2eeEnvelope {
  __anna_e2ee__: 1;
  alg: typeof E2EE_ALGORITHM;
  iv: string;
  ct: string;
  seq: number;
}

export interface ParsedPairingOffer {
  version: number;
  relayUrl: string;
  relayUrls?: string[];
  lanUrl?: string;
  lanUrls?: string[];
  pairingCode: string;
  hostId: string;
  hostName: string;
  hostPubKey: string;
  expiresAt: number;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
}

export function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export async function generateE2eeKeyPair(): Promise<E2eeKeyPair> {
  const kp = (await crypto.subtle.generateKey(
    { name: "X25519" },
    true,
    ["deriveBits"],
  )) as CryptoKeyPair;
  const rawPub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  const pkcs8Priv = new Uint8Array(await crypto.subtle.exportKey("pkcs8", kp.privateKey));
  return {
    publicKey: bytesToBase64Url(rawPub),
    privateKey: bytesToBase64Url(pkcs8Priv),
  };
}

export function generateE2eeSalt(byteLength = 16): string {
  const buf = new Uint8Array(byteLength);
  crypto.getRandomValues(buf);
  return bytesToBase64Url(buf);
}

export async function deriveE2eeSessionKey(
  myPrivateKeyB64: string,
  peerPublicKeyB64: string,
  saltB64: string,
  hostId: string,
): Promise<CryptoKey> {
  const privBytes = base64UrlToBytes(myPrivateKeyB64);
  const pubBytes = base64UrlToBytes(peerPublicKeyB64);
  const saltBytes = base64UrlToBytes(saltB64);

  const privateKey = await crypto.subtle.importKey(
    "pkcs8",
    toArrayBuffer(privBytes),
    { name: "X25519" },
    false,
    ["deriveBits"],
  );
  const peerPublicKey = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(pubBytes),
    { name: "X25519" },
    false,
    [],
  );

  const sharedBits = await crypto.subtle.deriveBits(
    { name: "X25519", public: peerPublicKey },
    privateKey,
    256,
  );

  const hkdfKey = await crypto.subtle.importKey("raw", sharedBits, "HKDF", false, ["deriveKey"]);
  const info = new TextEncoder().encode(`anna-e2ee-v1:${hostId}`);

  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: toArrayBuffer(saltBytes),
      info: toArrayBuffer(info),
    },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export type E2eeDirection = "c2s" | "s2c";

export async function encryptE2eePayload(
  key: CryptoKey,
  plaintext: string,
  seq: number,
  direction?: E2eeDirection,
): Promise<E2eeEnvelope> {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const data = new TextEncoder().encode(plaintext);
  const aad = new TextEncoder().encode(
    direction ? `anna-e2ee-v1:${direction}:${seq}` : `anna-e2ee-v1:${seq}`,
  );
  const encrypted = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aad),
    },
    key,
    toArrayBuffer(data),
  );
  return {
    __anna_e2ee__: 1,
    alg: E2EE_ALGORITHM,
    iv: bytesToBase64Url(iv),
    ct: bytesToBase64Url(new Uint8Array(encrypted)),
    seq,
  };
}

export async function decryptE2eePayload(
  key: CryptoKey,
  envelope: E2eeEnvelope,
  direction?: E2eeDirection,
): Promise<string> {
  const iv = base64UrlToBytes(envelope.iv);
  const ct = base64UrlToBytes(envelope.ct);
  const aad = new TextEncoder().encode(
    direction ? `anna-e2ee-v1:${direction}:${envelope.seq}` : `anna-e2ee-v1:${envelope.seq}`,
  );
  const decrypted = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aad),
    },
    key,
    toArrayBuffer(ct),
  );
  return new TextDecoder().decode(decrypted);
}

/**
 * Wave 2 O-P1-1: Compact binary E2EE frame wire format (21-byte header, zero Base64 inflation):
 *   [0..3]   Magic "AE2B" (0x41 0x45 0x32 0x42)
 *   [4]      Version 0x01
 *   [5..8]   Sequence uint32 big-endian
 *   [9..20]  12-byte AES-256-GCM IV
 *   [21..]   AES-256-GCM ciphertext + 16-byte authentication tag
 */
export const E2EE_BINARY_MAGIC = new Uint8Array([0x41, 0x45, 0x32, 0x42]);
export const E2EE_BINARY_VERSION = 1;
export const E2EE_BINARY_HEADER_BYTES = 21;

export function negotiateE2eeBinaryMode(
  clientHello: Partial<E2eeClientHello>,
  serverSupportsBinary = true,
): boolean {
  return Boolean(serverSupportsBinary && clientHello.binaryCiphertext === true);
}

export function isE2eeBinaryFrame(data: Uint8Array | ArrayBuffer | null | undefined): boolean {
  if (!data) return false;
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.byteLength < E2EE_BINARY_HEADER_BYTES + 16) return false;
  return (
    bytes[0] === E2EE_BINARY_MAGIC[0] &&
    bytes[1] === E2EE_BINARY_MAGIC[1] &&
    bytes[2] === E2EE_BINARY_MAGIC[2] &&
    bytes[3] === E2EE_BINARY_MAGIC[3] &&
    bytes[4] === E2EE_BINARY_VERSION
  );
}

export async function encryptE2eeBinaryFrame(
  key: CryptoKey,
  plaintext: string,
  seq: number,
  direction?: E2eeDirection,
): Promise<Uint8Array> {
  if (!Number.isInteger(seq) || seq <= 0 || seq > 0xffffffff) {
    throw new Error(`Invalid E2EE binary frame seq: ${seq}`);
  }
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const data = new TextEncoder().encode(plaintext);
  const aad = new TextEncoder().encode(
    direction ? `anna-e2ee-bin-v1:${direction}:${seq}` : `anna-e2ee-bin-v1:${seq}`,
  );
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv: toArrayBuffer(iv),
        additionalData: toArrayBuffer(aad),
      },
      key,
      toArrayBuffer(data),
    ),
  );
  const frame = new Uint8Array(E2EE_BINARY_HEADER_BYTES + encrypted.byteLength);
  frame.set(E2EE_BINARY_MAGIC, 0);
  frame[4] = E2EE_BINARY_VERSION;
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  view.setUint32(5, seq, false);
  frame.set(iv, 9);
  frame.set(encrypted, E2EE_BINARY_HEADER_BYTES);
  return frame;
}

export async function decryptE2eeBinaryFrame(
  key: CryptoKey,
  frameInput: Uint8Array | ArrayBuffer,
  direction?: E2eeDirection,
): Promise<{ plaintext: string; seq: number }> {
  const frame = frameInput instanceof Uint8Array ? frameInput : new Uint8Array(frameInput);
  if (!isE2eeBinaryFrame(frame)) {
    throw new Error("Invalid E2EE binary frame header");
  }
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const seq = view.getUint32(5, false);
  if (seq <= 0) {
    throw new Error(`Invalid E2EE binary frame seq: ${seq}`);
  }
  const iv = frame.subarray(9, 21);
  const ct = frame.subarray(E2EE_BINARY_HEADER_BYTES);
  const aad = new TextEncoder().encode(
    direction ? `anna-e2ee-bin-v1:${direction}:${seq}` : `anna-e2ee-bin-v1:${seq}`,
  );
  const decrypted = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aad),
    },
    key,
    toArrayBuffer(ct),
  );
  return {
    plaintext: new TextDecoder().decode(decrypted),
    seq,
  };
}

export function isE2eeEnvelope(obj: unknown): obj is E2eeEnvelope {
  if (!obj || typeof obj !== "object") return false;
  const r = obj as Record<string, unknown>;
  return (
    r.__anna_e2ee__ === 1 &&
    r.alg === E2EE_ALGORITHM &&
    typeof r.iv === "string" &&
    typeof r.ct === "string" &&
    typeof r.seq === "number" &&
    Number.isInteger(r.seq) &&
    r.seq > 0
  );
}

export function isE2eeClientHello(obj: unknown): obj is E2eeClientHello {
  if (!obj || typeof obj !== "object") return false;
  const r = obj as Record<string, unknown>;
  return (
    r.__anna_e2ee_handshake__ === "client_hello" &&
    r.alg === E2EE_ALGORITHM &&
    typeof r.clientPubKey === "string" &&
    r.clientPubKey.length > 0 &&
    typeof r.salt === "string" &&
    r.salt.length > 0
  );
}

export function isE2eeServerHello(obj: unknown): obj is E2eeServerHello {
  if (!obj || typeof obj !== "object") return false;
  const r = obj as Record<string, unknown>;
  return (
    r.__anna_e2ee_handshake__ === "server_hello" &&
    r.alg === E2EE_ALGORITHM &&
    typeof r.hostId === "string" &&
    typeof r.hostPubKey === "string" &&
    r.verified === true
  );
}

/**
 * Build a temporary one-time QR pairing URI (`anna://pair?...`).
 * Contains NO permanent credentials — carries LAN direct URL(s), optional Relay URL,
 * 6-digit one-time pairing code, host identity, and host E2EE public key for MITM pinning.
 */
export function buildPairingUri(input: {
  relayUrl?: string | null;
  relayUrls?: readonly string[];
  lanUrl?: string | null;
  lanUrls?: readonly string[];
  pairingCode: string;
  hostId: string;
  hostName: string;
  hostPubKey: string;
  expiresAt: number;
}): string {
  const params = new URLSearchParams({
    v: "2",
  });
  const relaySet = new Set<string>();
  const addRelay = (raw: string | null | undefined) => {
    const clean = (raw ?? "").trim().replace(/\/+$/, "");
    if (clean) relaySet.add(clean);
  };
  addRelay(input.relayUrl);
  if (Array.isArray(input.relayUrls)) {
    for (const u of input.relayUrls) addRelay(u);
  }
  const relayList = Array.from(relaySet).slice(0, 6);
  if (relayList.length > 0) {
    params.set("relay", relayList[0]!);
    if (relayList.length > 1) {
      params.set("relayUrls", relayList.join(","));
    }
  }
  const lanSet = new Set<string>();
  const addLan = (raw: string | null | undefined) => {
    const clean = (raw ?? "").trim().replace(/\/+$/, "");
    if (clean) lanSet.add(clean);
  };
  addLan(input.lanUrl);
  if (Array.isArray(input.lanUrls)) {
    for (const u of input.lanUrls) addLan(u);
  }
  const lanList = Array.from(lanSet).slice(0, 3);
  if (lanList.length > 0) {
    params.set("lan", lanList[0]!);
    if (lanList.length > 1) {
      params.set("lanUrls", lanList.join(","));
    }
  }
  params.set("code", input.pairingCode.trim());
  params.set("hostId", input.hostId.trim());
  params.set("hostName", input.hostName.trim());
  params.set("pubKey", input.hostPubKey.trim());
  params.set("exp", String(input.expiresAt));
  return `anna://pair?${params.toString()}`;
}

/**
 * Parse a QR pairing payload (either `anna://pair?...` URI or JSON string).
 * Accepts LAN-only, Relay-only, or dual-path (LAN + Relay) offers.
 */
export function parsePairingUri(raw: string): ParsedPairingOffer | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("anna://pair")) {
    try {
      const normalized = trimmed.replace(/^anna:\/\/pair/i, "https://anna.local/pair");
      const url = new URL(normalized);
      const relaySet = new Set<string>();
      const primaryRelay = (url.searchParams.get("relay") ?? "").trim().replace(/\/+$/, "");
      if (primaryRelay) relaySet.add(primaryRelay);
      const rawRelayUrls = (url.searchParams.get("relayUrls") ?? "").trim();
      if (rawRelayUrls) {
        for (const part of rawRelayUrls.split(",")) {
          const clean = part.trim().replace(/\/+$/, "");
          if (clean) relaySet.add(clean);
        }
      }
      const relayUrls = Array.from(relaySet);
      const relayUrl = relayUrls[0] ?? "";
      const lanSet = new Set<string>();
      const primaryLan = (url.searchParams.get("lan") ?? "").trim().replace(/\/+$/, "");
      if (primaryLan) lanSet.add(primaryLan);
      const rawLanUrls = (url.searchParams.get("lanUrls") ?? "").trim();
      if (rawLanUrls) {
        for (const part of rawLanUrls.split(",")) {
          const clean = part.trim().replace(/\/+$/, "");
          if (clean) lanSet.add(clean);
        }
      }
      const lanUrls = Array.from(lanSet);
      const lanUrl = lanUrls[0];
      const pairingCode = (url.searchParams.get("code") ?? "").trim();
      const hostId = (url.searchParams.get("hostId") ?? "").trim();
      const hostName = (url.searchParams.get("hostName") ?? "").trim() || hostId;
      const hostPubKey = (url.searchParams.get("pubKey") ?? "").trim();
      const expiresAt = Number(url.searchParams.get("exp") ?? "0");
      const version = Number(url.searchParams.get("v") ?? "2");
      if ((!relayUrl && lanUrls.length === 0) || !pairingCode || !hostId) return null;
      return {
        version: Number.isFinite(version) ? version : 2,
        relayUrl,
        ...(relayUrls.length > 0 ? { relayUrls } : {}),
        ...(lanUrl ? { lanUrl } : {}),
        ...(lanUrls.length > 0 ? { lanUrls } : {}),
        pairingCode,
        hostId,
        hostName,
        hostPubKey,
        expiresAt: Number.isFinite(expiresAt) ? expiresAt : 0,
      };
    } catch {
      return null;
    }
  }

  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      const relaySet = new Set<string>();
      if (typeof obj.relayUrl === "string" && obj.relayUrl.trim()) {
        relaySet.add(obj.relayUrl.trim().replace(/\/+$/, ""));
      }
      if (Array.isArray(obj.relayUrls)) {
        for (const u of obj.relayUrls) {
          if (typeof u === "string" && u.trim()) {
            relaySet.add(u.trim().replace(/\/+$/, ""));
          }
        }
      }
      const relayUrls = Array.from(relaySet);
      const relayUrl = relayUrls[0] ?? "";
      const lanSet = new Set<string>();
      if (typeof obj.lanUrl === "string" && obj.lanUrl.trim()) {
        lanSet.add(obj.lanUrl.trim().replace(/\/+$/, ""));
      }
      if (Array.isArray(obj.lanUrls)) {
        for (const u of obj.lanUrls) {
          if (typeof u === "string" && u.trim()) {
            lanSet.add(u.trim().replace(/\/+$/, ""));
          }
        }
      }
      const lanUrls = Array.from(lanSet);
      const lanUrl = lanUrls[0];
      const pairingCode = typeof obj.pairingCode === "string" ? obj.pairingCode.trim() : "";
      const hostId = typeof obj.hostId === "string" ? obj.hostId.trim() : "";
      const hostName =
        typeof obj.hostName === "string" && obj.hostName.trim() ? obj.hostName.trim() : hostId;
      const hostPubKey = typeof obj.hostPubKey === "string" ? obj.hostPubKey.trim() : "";
      const expiresAt = typeof obj.expiresAt === "number" ? obj.expiresAt : 0;
      const version = typeof obj.version === "number" ? obj.version : 2;
      if ((!relayUrl && lanUrls.length === 0) || !pairingCode || !hostId) return null;
      return {
        version,
        relayUrl,
        ...(relayUrls.length > 0 ? { relayUrls } : {}),
        ...(lanUrl ? { lanUrl } : {}),
        ...(lanUrls.length > 0 ? { lanUrls } : {}),
        pairingCode,
        hostId,
        hostName,
        hostPubKey,
        expiresAt,
      };
    } catch {
      return null;
    }
  }

  return null;
}
