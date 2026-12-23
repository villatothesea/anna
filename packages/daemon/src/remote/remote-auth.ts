import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";

const VIRTUAL_IFACE_RE =
  /(?:^|[\s\-_(.])(?:vethernet|wsl|hyper-v|docker\d*|vmware|vmnet\d*|virtualbox|vbox\w*|veth\w*|loopback|tailscale\d*|zerotier\w*|wireguard|wg\d+|clash(?:[\-_]verge)?|flclash|mihomo|sing-box|v2ray\w*|nekobox|wintun|openvpn|radmin|hamachi|npcap|mullvad|nordlynx|utun\d*|tun\d+|tap\d+|virbr\d*|br-[0-9a-f]+|meta|bluetooth|wi-fi\s+direct)(?:$|[\s\-_).])|蓝牙|本地连接\*|local\s+area\s+connection\*/i;

export function isVirtualNetworkInterface(name: string): boolean {
  return VIRTUAL_IFACE_RE.test(name);
}

export function isLocalhostAddress(address: string | null | undefined): boolean {
  if (!address) return false;
  const normalized = address.trim().toLowerCase();
  return (
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized === "::ffff:127.0.0.1" ||
    normalized === "localhost"
  );
}

export function getLanIpv4Addresses(
  ifaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): string[] {
  // Prefer private LAN ranges (192.168.x.x, 10.x.x.x, 172.16-31.x.x) first.
  // When ANY physical NIC address exists, virtual adapters (WSL / Hyper-V / Docker / VMware / VirtualBox / VPN)
  // are dropped entirely: phones probing them only waste connect timeouts and pairing QR space.
  // Virtual addresses are only returned (ranked last) when no physical NIC is up.
  const subnetRank = (ip: string): number => {
    // Demote VirtualBox Host-Only (192.168.56.x) and Windows ICS/Hotspot (192.168.137.x) below
    // regular router LAN subnets even when Windows gives the adapter a generic "Ethernet N" name.
    if (ip.startsWith("192.168.56.") || ip.startsWith("192.168.137.")) return 3;
    if (ip.startsWith("192.168.")) return 0;
    if (ip.startsWith("10.")) return 1;
    if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)) return 2;
    return 4;
  };
  const rankedByIp = new Map<string, number>();
  const physicalIps = new Set<string>();
  for (const [ifaceName, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    const isVirtual = isVirtualNetworkInterface(ifaceName);
    const virtualPenalty = isVirtual ? 10 : 0;
    for (const entry of entries) {
      if (entry.internal) continue;
      if (entry.family !== "IPv4") continue;
      if (!entry.address || entry.address.startsWith("169.254.")) continue;
      // Exclude RFC 2544 benchmark / TUN fake-IP ranges (e.g. Clash 198.18.0.0/15)
      if (entry.address.startsWith("198.18.") || entry.address.startsWith("198.19.")) continue;
      if (!isVirtual) physicalIps.add(entry.address);
      const score = virtualPenalty + subnetRank(entry.address);
      const prev = rankedByIp.get(entry.address);
      if (prev === undefined || score < prev) {
        rankedByIp.set(entry.address, score);
      }
    }
  }
  return Array.from(rankedByIp.entries())
    .filter(([ip]) => physicalIps.size === 0 || physicalIps.has(ip))
    .sort((a, b) => a[1] - b[1])
    .map(([ip]) => ip);
}

export function hashDeviceToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function safeHexEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function generatePairingCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export function generateDeviceToken(): string {
  return `anna_dev_${randomBytes(24).toString("hex")}`;
}

export function formatTokenPreview(token: string): string {
  if (token.length <= 12) return `${token.slice(0, 4)}…`;
  return `${token.slice(0, 10)}…${token.slice(-4)}`;
}

export function toWsBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  if (trimmed.startsWith("https://")) return `wss://${trimmed.slice(8)}`;
  if (trimmed.startsWith("http://")) return `ws://${trimmed.slice(7)}`;
  if (trimmed.startsWith("wss://") || trimmed.startsWith("ws://")) return trimmed;
  return `ws://${trimmed}`;
}

export function toHttpBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  if (trimmed.startsWith("wss://")) return `https://${trimmed.slice(6)}`;
  if (trimmed.startsWith("ws://")) return `http://${trimmed.slice(5)}`;
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) return trimmed;
  return `http://${trimmed}`;
}
