import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import type { NetworkInterfaceInfo } from "node:os";
import { join, relative } from "node:path";
import { Win32ProcessTreeGuard } from "../src/harness/win32-job.ts";
import { getLanIpv4Addresses, isVirtualNetworkInterface } from "../src/remote/remote-auth.ts";

const DAEMON_SRC_DIR = join(import.meta.dir, "..", "src");

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) {
      out.push(full);
    }
  }
  return out;
}

describe("P0: Windows console black-window prevention", () => {
  test("every non-interactive Bun.spawn / Bun.spawnSync in packages/daemon/src passes windowsHide", () => {
    // Allowlist:
    // - harness/pty-hub.ts: interactive ConPTY shell via `terminal` option
    // - worktree/fs-service.ts: interactive GUI `explorer.exe` / `open` / `xdg-open`
    const allowlist = new Set(["harness/pty-hub.ts", "worktree/fs-service.ts"]);
    const violations: string[] = [];

    for (const file of collectTsFiles(DAEMON_SRC_DIR)) {
      const rel = relative(DAEMON_SRC_DIR, file).replace(/\\/g, "/");
      if (allowlist.has(rel)) continue;
      const content = readFileSync(file, "utf8");
      const re = /\bBun\.spawn(?:Sync)?\s*\(/g;
      let match: RegExpExecArray | null;
      while ((match = re.exec(content)) !== null) {
        // Inspect the options snippet following the spawn call (generous 700-char window)
        const snippet = content.slice(match.index, match.index + 700);
        if (!/\bwindowsHide\s*:/.test(snippet)) {
          const line = content.slice(0, match.index).split("\n").length;
          violations.push(`${rel}:${line}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  test("Win32ProcessTreeGuard skips taskkill when process already exited or was untracked", async () => {
    const killedPids: number[] = [];
    const guardDead = new Win32ProcessTreeGuard({
      isAlive: () => false,
      spawnTaskkill: async (pid) => {
        killedPids.push(pid);
      },
    });
    guardDead.attachPid(999999);
    await guardDead.killTree();
    expect(killedPids).toEqual([]);

    const guardUntracked = new Win32ProcessTreeGuard({
      isAlive: () => true,
      spawnTaskkill: async (pid) => {
        killedPids.push(pid);
      },
    });
    guardUntracked.attachPid(888888);
    guardUntracked.untrackPid(888888);
    await guardUntracked.killTree();
    expect(killedPids).toEqual([]);
  });

  test("Win32ProcessTreeGuard invokes taskkill fallback only for still-alive PIDs on win32", async () => {
    const killedPids: number[] = [];
    const guard = new Win32ProcessTreeGuard({
      isAlive: (pid) => pid === 424242,
      spawnTaskkill: async (pid) => {
        killedPids.push(pid);
      },
    });
    guard.attachPid(424242);
    guard.attachPid(111111);
    await guard.killTree();
    if (process.platform === "win32") {
      expect(killedPids).toEqual([424242]);
    } else {
      expect(killedPids).toEqual([]);
    }
  });
});

describe("LAN IPv4 address ranking (deprioritize WSL / Hyper-V / Docker / VMware / VirtualBox)", () => {
  const ipv4 = (address: string, internal = false): NetworkInterfaceInfo => ({
    address,
    netmask: "255.255.255.0",
    family: "IPv4",
    mac: "00:11:22:33:44:55",
    internal,
    cidr: `${address}/24`,
  });

  test("classifies virtual vs physical network interfaces accurately", () => {
    expect(isVirtualNetworkInterface("vEthernet (WSL (Hyper-V firewall))")).toBe(true);
    expect(isVirtualNetworkInterface("vEthernet (Default Switch)")).toBe(true);
    expect(isVirtualNetworkInterface("VMware Network Adapter VMnet8")).toBe(true);
    expect(isVirtualNetworkInterface("VirtualBox Host-Only Network")).toBe(true);
    expect(isVirtualNetworkInterface("docker0")).toBe(true);
    expect(isVirtualNetworkInterface("br-1a2b3c4d")).toBe(true);
    expect(isVirtualNetworkInterface("Tailscale")).toBe(true);
    expect(isVirtualNetworkInterface("Clash")).toBe(true);

    expect(isVirtualNetworkInterface("WLAN")).toBe(false);
    expect(isVirtualNetworkInterface("Wi-Fi")).toBe(false);
    expect(isVirtualNetworkInterface("Ethernet")).toBe(false);
    expect(isVirtualNetworkInterface("以太网")).toBe(false);
    expect(isVirtualNetworkInterface("en0")).toBe(false);
  });

  test("drops WSL / Hyper-V / VMware virtual adapters entirely when a physical NIC exists", () => {
    const mockIfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = {
      "vEthernet (WSL (Hyper-V firewall))": [ipv4("172.24.160.1")],
      "vEthernet (Default Switch)": [ipv4("172.30.112.1")],
      "VMware Network Adapter VMnet8": [ipv4("192.168.137.1")],
      "Meta": [ipv4("198.18.0.1")],
      "Loopback Pseudo-Interface 1": [ipv4("127.0.0.1", true)],
      "Ethernet": [ipv4("10.0.0.15")],
      "WLAN": [ipv4("192.168.31.88")],
      "LinkLocal": [ipv4("169.254.10.20")],
    };

    const result = getLanIpv4Addresses(mockIfaces);
    // Physical NICs only (192.168 before 10.x); virtual NICs (VMware, WSL, Default Switch) are filtered out.
    // Clash 198.18.x.x, loopback 127.0.0.1, and link-local 169.254.x.x are excluded.
    expect(result).toEqual(["192.168.31.88", "10.0.0.15"]);
  });

  test("falls back to ranked virtual adapters only when no physical NIC is up", () => {
    const mockIfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = {
      "vEthernet (WSL (Hyper-V firewall))": [ipv4("172.24.160.1")],
      "VMware Network Adapter VMnet8": [ipv4("192.168.137.1")],
      "LinkLocal": [ipv4("169.254.10.20")],
      "Loopback Pseudo-Interface 1": [ipv4("127.0.0.1", true)],
    };
    expect(getLanIpv4Addresses(mockIfaces)).toEqual(["192.168.137.1", "172.24.160.1"]);
  });
});
