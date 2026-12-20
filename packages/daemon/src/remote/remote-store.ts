import { generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";
import {
  bytesToBase64Url,
  normalizeRemotePeerDisplayPrefs,
  type RemoteDeviceRole,
  type RemoteDeviceType,
  type RemotePeerConnectionMode,
  type RemotePeerDisplayPrefs,
} from "@anna/shared";

function generateX25519KeyPairSync(): { hostPubKey: string; hostPrivKey: string } {
  const kp = generateKeyPairSync("x25519");
  const spki = kp.publicKey.export({ type: "spki", format: "der" });
  // X25519 SPKI DER is always a 12-byte header followed by the 32-byte raw public key
  const rawPub = spki.subarray(spki.length - 32);
  const pkcs8 = kp.privateKey.export({ type: "pkcs8", format: "der" });
  return {
    hostPubKey: bytesToBase64Url(new Uint8Array(rawPub)),
    hostPrivKey: bytesToBase64Url(new Uint8Array(pkcs8)),
  };
}

export interface StoredPairedDevice {
  id: string;
  name: string;
  deviceType: RemoteDeviceType;
  role?: RemoteDeviceRole;
  clientId?: string;
  tokenHash: string;
  tokenPreview: string;
  createdAt: number;
  lastSeenAt: number | null;
  revokedAt: number | null;
}

export interface StoredRemotePeer {
  id: string;
  hostId: string;
  hostName: string;
  customName?: string | null;
  connectionMode: RemotePeerConnectionMode;
  lanUrl: string | null;
  relayUrl: string | null;
  deviceToken: string;
  createdAt: number;
  lastSeenAt: number | null;
  displayPrefs?: RemotePeerDisplayPrefs;
}

export function normalizeRelayUrl(raw: string | null | undefined): string {
  return (raw ?? "").trim().replace(/\/+$/, "");
}

export function normalizeRelayUrlList(urls: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of urls) {
    const clean = normalizeRelayUrl(raw);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

export interface StoredRemoteConfig {
  version: 1;
  hostId: string;
  hostName: string;
  hostSecret: string;
  hostPubKey: string;
  hostPrivKey: string;
  lanEnabled: boolean;
  lanPort: number;
  relayEnabled: boolean;
  relayUrl: string;
  relayUrls: string[];
  preferredRelayUrl: string | null;
  relaySecret: string;
  pairedDevices: StoredPairedDevice[];
  peers: StoredRemotePeer[];
}

export class RemoteConfigStore {
  private readonly filePath: string;
  private state: StoredRemoteConfig;

  constructor(filePath: string, defaultPort = 48219) {
    this.filePath = filePath;
    this.state = this.loadOrInit(defaultPort);
  }

  public get(): StoredRemoteConfig {
    return this.state;
  }

  public save(): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(this.state, null, 2), "utf8");
  }

  public update(mutator: (draft: StoredRemoteConfig) => void): StoredRemoteConfig {
    mutator(this.state);
    this.save();
    return this.state;
  }

  private loadOrInit(defaultPort: number): StoredRemoteConfig {
    const defaultEnvRelayUrl = (process.env.ANNA_RELAY_URL ?? "").trim();
    if (existsSync(this.filePath)) {
      try {
        const parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as Partial<StoredRemoteConfig>;
        const hasKeyPair =
          typeof parsed.hostPubKey === "string" &&
          parsed.hostPubKey.trim().length > 0 &&
          typeof parsed.hostPrivKey === "string" &&
          parsed.hostPrivKey.trim().length > 0;
        const keys = hasKeyPair
          ? { hostPubKey: parsed.hostPubKey!.trim(), hostPrivKey: parsed.hostPrivKey!.trim() }
          : generateX25519KeyPairSync();
        const parsedRelayUrl = normalizeRelayUrl(typeof parsed.relayUrl === "string" ? parsed.relayUrl : "");
        const parsedRelayUrls = normalizeRelayUrlList([
          ...(Array.isArray(parsed.relayUrls)
            ? parsed.relayUrls.filter((u): u is string => typeof u === "string")
            : []),
          parsedRelayUrl,
        ]);
        const rawPreferred =
          typeof parsed.preferredRelayUrl === "string"
            ? normalizeRelayUrl(parsed.preferredRelayUrl)
            : "";
        const preferredRelayUrl =
          rawPreferred && parsedRelayUrls.includes(rawPreferred) ? rawPreferred : null;
        const primaryRelayUrl = preferredRelayUrl || parsedRelayUrls[0] || "";
        // When no Relay URL is configured, default LAN listening ON so same-Wi-Fi mobile pairing
        // works out-of-the-box even on configs migrated from older versions where lanEnabled was false.
        const autoEnableLan = !parsed.lanEnabled && !primaryRelayUrl;
        const cfg: StoredRemoteConfig = {
          version: 1,
          hostId:
            typeof parsed.hostId === "string" && parsed.hostId.trim()
              ? parsed.hostId.trim()
              : `host_${randomBytes(8).toString("hex")}`,
          hostName:
            typeof parsed.hostName === "string" && parsed.hostName.trim()
              ? parsed.hostName.trim()
              : hostname() || "ANNA-Host",
          hostSecret:
            typeof parsed.hostSecret === "string" && parsed.hostSecret.trim()
              ? parsed.hostSecret.trim()
              : randomBytes(24).toString("hex"),
          hostPubKey: keys.hostPubKey,
          hostPrivKey: keys.hostPrivKey,
          lanEnabled: autoEnableLan ? true : Boolean(parsed.lanEnabled),
          lanPort:
            typeof parsed.lanPort === "number" && parsed.lanPort >= 1024 && parsed.lanPort <= 65535
              ? parsed.lanPort
              : defaultPort,
          relayEnabled: Boolean(parsed.relayEnabled),
          relayUrl: primaryRelayUrl,
          relayUrls: parsedRelayUrls,
          preferredRelayUrl,
          relaySecret: typeof parsed.relaySecret === "string" ? parsed.relaySecret.trim() : "",
          pairedDevices: Array.isArray(parsed.pairedDevices) ? parsed.pairedDevices : [],
          peers: Array.isArray(parsed.peers)
            ? parsed.peers.map((p) => ({
                ...p,
                displayPrefs: normalizeRemotePeerDisplayPrefs(p.displayPrefs),
              }))
            : [],
        };
        if (!hasKeyPair || autoEnableLan) {
          mkdirSync(dirname(this.filePath), { recursive: true });
          writeFileSync(this.filePath, JSON.stringify(cfg, null, 2), "utf8");
        }
        return cfg;
      } catch {
        // Fall through to fresh initialization if file is corrupt
      }
    }

    const defaultEnvRelayUrls = normalizeRelayUrlList(defaultEnvRelayUrl.split(","));
    const primaryEnvRelay = defaultEnvRelayUrls[0] ?? "";
    const keys = generateX25519KeyPairSync();
    const initial: StoredRemoteConfig = {
      version: 1,
      hostId: `host_${randomBytes(8).toString("hex")}`,
      hostName: hostname() || "ANNA-Host",
      hostSecret: randomBytes(24).toString("hex"),
      hostPubKey: keys.hostPubKey,
      hostPrivKey: keys.hostPrivKey,
      lanEnabled: true,
      lanPort: defaultPort,
      relayEnabled: defaultEnvRelayUrls.length > 0,
      relayUrl: primaryEnvRelay,
      relayUrls: defaultEnvRelayUrls,
      preferredRelayUrl: null,
      relaySecret: "",
      pairedDevices: [],
      peers: [],
    };
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(initial, null, 2), "utf8");
    return initial;
  }
}
