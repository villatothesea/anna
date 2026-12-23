import { describe, expect, test } from "bun:test";
import type { NetworkInterfaceInfo } from "node:os";
import { join } from "node:path";
import {
  AttachmentTransferService,
  formatAttachmentUploadLogLine,
  resolveUploadTransportFromPrincipal,
  type AttachmentUploadLogRecord,
} from "../src/orchestrator/attachment-transfer.ts";
import { getLanIpv4Addresses, isVirtualNetworkInterface } from "../src/remote/remote-auth.ts";
import { createTempDir, createTestDaemon, TestWsClient } from "./helpers.ts";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=",
  "base64",
);

function iface(address: string, internal = false): NetworkInterfaceInfo {
  return {
    address,
    netmask: "255.255.255.0",
    family: "IPv4",
    mac: "00:11:22:33:44:55",
    internal,
    cidr: `${address}/24`,
  };
}

describe("T133: LAN NIC filtering & Daemon attachment upload channel/latency telemetry", () => {
  test("T133.1 getLanIpv4Addresses filters Windows hotspot/Bluetooth/VPN adapters and ranks physical LAN subnets first", () => {
    expect(isVirtualNetworkInterface("本地连接* 10")).toBe(true);
    expect(isVirtualNetworkInterface("Local Area Connection* 12")).toBe(true);
    expect(isVirtualNetworkInterface("蓝牙网络连接")).toBe(true);
    expect(isVirtualNetworkInterface("Bluetooth Network Connection")).toBe(true);
    expect(isVirtualNetworkInterface("FlClash")).toBe(true);
    expect(isVirtualNetworkInterface("Clash-Verge")).toBe(true);
    expect(isVirtualNetworkInterface("Wintun Userspace Tunnel")).toBe(true);
    expect(isVirtualNetworkInterface("vEthernet (WSL (Hyper-V firewall))")).toBe(true);
    expect(isVirtualNetworkInterface("WLAN")).toBe(false);
    expect(isVirtualNetworkInterface("以太网")).toBe(false);

    // Physical LAN IP must come strictly first even when virtual/hotspot/VirtualBox adapters appear earlier
    const mixed: NodeJS.Dict<NetworkInterfaceInfo[]> = {
      "本地连接* 10": [iface("192.168.137.1")],
      "蓝牙网络连接": [iface("192.168.44.1")],
      Meta: [iface("198.18.0.1")],
      "vEthernet (WSL)": [iface("172.26.144.1")],
      "Wintun": [iface("10.0.0.2")],
      // Generic Windows name for VirtualBox Host-Only adapter
      "以太网 2": [iface("192.168.56.1")],
      "以太网 3": [iface("192.168.137.1")],
      WLAN: [iface("192.168.1.102")],
    };
    const ips = getLanIpv4Addresses(mixed);
    expect(ips[0]).toBe("192.168.1.102");
    expect(ips).not.toContain("198.18.0.1");
    expect(ips).not.toContain("172.26.144.1");
    expect(ips).not.toContain("192.168.44.1");
    expect(ips).not.toContain("10.0.0.2");
    // VirtualBox/ICS under generic physical names remain demoted behind real router LAN
    expect(ips.indexOf("192.168.1.102")).toBeLessThan(ips.indexOf("192.168.56.1"));
    expect(ips.indexOf("192.168.1.102")).toBeLessThan(ips.indexOf("192.168.137.1"));

    // Virtual adapter fallback only engages when zero physical NICs exist
    const virtualOnly: NodeJS.Dict<NetworkInterfaceInfo[]> = {
      "vEthernet (WSL)": [iface("172.26.144.1")],
      Meta: [iface("198.18.0.1")],
    };
    expect(getLanIpv4Addresses(virtualOnly)).toEqual(["172.26.144.1"]);
  });

  test("T133.2 AttachmentTransferService logs channel, bytes, chunks, durationMs and speedMBps (incl. relay -> lan mid-upload upgrade)", () => {
    expect(resolveUploadTransportFromPrincipal({ source: "relay" })).toBe("relay");
    expect(resolveUploadTransportFromPrincipal({ source: "lan_ws" })).toBe("lan");
    expect(resolveUploadTransportFromPrincipal({ source: "local_ws" })).toBe("local");
    expect(resolveUploadTransportFromPrincipal(undefined)).toBe("unknown");

    const root = createTempDir("anna-t133-att-");
    let now = 10_000;
    const logs: AttachmentUploadLogRecord[] = [];
    const svc = new AttachmentTransferService(
      join(root, "uploads"),
      () => undefined,
      () => now,
      (rec) => logs.push(rec),
    );

    // Upload 1: pure relay upload taking 2,000 ms
    const payload = Buffer.alloc(512 * 1024, 0x41);
    TINY_PNG.copy(payload, 0);
    const halfA = payload.subarray(0, 256 * 1024).toString("base64");
    const halfB = payload.subarray(256 * 1024).toString("base64");

    svc.uploadChunk(
      {
        uploadId: "up-relay",
        name: "photo1.png",
        mimeType: "image/png",
        chunkIndex: 0,
        totalChunks: 2,
        dataBase64: halfA,
      },
      { transport: "relay" },
    );
    now += 2_000;
    const res1 = svc.uploadChunk(
      {
        uploadId: "up-relay",
        name: "photo1.png",
        mimeType: "image/png",
        chunkIndex: 1,
        totalChunks: 2,
        dataBase64: halfB,
      },
      { transport: "relay" },
    );
    expect(res1.done).toBe(true);
    expect(logs).toHaveLength(1);
    expect(logs[0]!.channel).toBe("relay");
    expect(logs[0]!.via).toBe("rpc");
    expect(logs[0]!.bytes).toBe(512 * 1024);
    expect(logs[0]!.chunks).toBe(2);
    expect(logs[0]!.durationMs).toBe(2_000);
    expect(logs[0]!.speedMBps).toBe(0.25);

    const line = formatAttachmentUploadLogLine(logs[0]!);
    expect(line).toContain("[annad] [AttachmentUpload]");
    expect(line).toContain("channel=relay");
    expect(line).toContain("via=rpc");
    expect(line).toContain("bytes=524288");
    expect(line).toContain("durationMs=2000");
    expect(line).toContain("speedMBps=0.25");

    // Upload 2: chunk 0 arrives over relay, chunk 1 arrives after make-before-break upgrade over lan
    now += 500;
    svc.uploadChunk(
      {
        uploadId: "up-upgrade",
        name: "photo2.png",
        mimeType: "image/png",
        chunkIndex: 0,
        totalChunks: 2,
        dataBase64: halfA,
      },
      { transport: "relay" },
    );
    now += 50;
    const res2 = svc.uploadChunk(
      {
        uploadId: "up-upgrade",
        name: "photo2.png",
        mimeType: "image/png",
        chunkIndex: 1,
        totalChunks: 2,
        dataBase64: halfB,
      },
      { transport: "lan" },
    );
    expect(res2.done).toBe(true);
    expect(logs).toHaveLength(2);
    expect(logs[1]!.channel).toBe("lan");
    expect(logs[1]!.durationMs).toBe(50);
    expect(logs[1]!.speedMBps).toBe(10);
  });

  test("T133.3 daemon pairing returns lanUrls and paired WS attachment.upload + HTTP upload emit channel telemetry", async () => {
    const env = await createTestDaemon();
    const capturedLines: string[] = [];
    const origLog = console.log;
    console.log = (...args: unknown[]) => {
      capturedLines.push(args.map((a) => String(a)).join(" "));
      origLog(...args);
    };
    try {
      env.daemon.remoteService.updateConfig({ lanEnabled: true });
      const pairing = env.daemon.remoteService.createPairing();
      const exchanged = env.daemon.remoteService.exchangePairing({
        pairingCode: pairing.pairingCode,
        deviceName: "TestPhone",
        deviceType: "mobile",
      });
      if (exchanged.lanUrl) {
        expect(Array.isArray(exchanged.lanUrls)).toBe(true);
        expect(exchanged.lanUrls).toContain(exchanged.lanUrl);
      }

      const phone = await TestWsClient.connect(env.wsUrl, exchanged.deviceToken);
      try {
        const upRes = await phone.call("attachment.upload", {
          uploadId: "t133-ws-up",
          name: "lan-shot.png",
          mimeType: "image/png",
          chunkIndex: 0,
          totalChunks: 1,
          dataBase64: TINY_PNG.toString("base64"),
        });
        expect(upRes.done).toBe(true);
      } finally {
        await phone.close();
      }

      const httpRes = await fetch(`${env.httpUrl}/assets/uploads?name=http-shot.png`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${exchanged.deviceToken}`,
          "Content-Type": "image/png",
        },
        body: TINY_PNG,
      });
      expect(httpRes.status).toBe(200);

      expect(
        capturedLines.some(
          (l) =>
            l.includes("[annad] [AttachmentUpload]") &&
            l.includes("channel=lan") &&
            l.includes("via=rpc") &&
            l.includes("t133-ws-up"),
        ),
      ).toBe(true);
      expect(
        capturedLines.some(
          (l) =>
            l.includes("[annad] [AttachmentUpload]") &&
            l.includes("channel=lan") &&
            l.includes("via=http") &&
            l.includes("http-shot.png"),
        ),
      ).toBe(true);
    } finally {
      console.log = origLog;
      await env.cleanup();
    }
  });
});
