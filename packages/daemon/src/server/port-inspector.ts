/**
 * O-P0-3: Real-time listening port attribution & safe process kill service.
 *
 * Cross-references live OS TCP listening sockets against:
 *  - `annad` itself (always protected)
 *  - Protected Windows/OS system processes & `ANNA.exe` (hard denylist — never killable)
 *  - Active Worktree sub-agents (ProcessTreeRegistry, allocated port bands, worktree path in cmdline)
 *  - `SubdomainProxyRegistry` preview routes (`*.localhost`)
 *  - Managed project roots
 */
import {
  AnnaRpcError,
  JSON_RPC_ERRORS,
  type ListeningPortDTO,
  type RpcPrincipalRole,
} from "@anna/shared";
import type { Repositories } from "../db/repos/index.ts";
import type { ProcessTreeRegistry } from "../harness/win32-job.ts";
import type { SubdomainProxyRegistry } from "./subdomain-proxy.ts";

export interface RawListeningSocket {
  port: number;
  pid: number;
  bindAddress: string;
}

export interface RawProcessInfo {
  pid: number;
  parentPid?: number | null;
  name: string;
  commandLine: string | null;
}

export interface PortScannerAdapter {
  listListeningSockets(): Promise<RawListeningSocket[]>;
  getProcessInfo(pids: number[]): Promise<Map<number, RawProcessInfo>>;
  killProcessTree(pid: number): Promise<void>;
}

const PROTECTED_PROCESS_NAMES = new Set([
  "system",
  "idle",
  "smss.exe",
  "csrss.exe",
  "wininit.exe",
  "winlogon.exe",
  "services.exe",
  "lsass.exe",
  "svchost.exe",
  "explorer.exe",
  "dwm.exe",
  "spoolsv.exe",
  "anna.exe",
  "systemd",
  "init",
  "launchd",
]);

/**
 * Parses `netstat -ano -p TCP` output on Windows into listening sockets.
 */
export function parseWin32NetstatListening(stdout: string): RawListeningSocket[] {
  const sockets: RawListeningSocket[] = [];
  const seen = new Set<string>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("TCP")) continue;
    const parts = line.split(/\s+/);
    // TCP    127.0.0.1:48219    0.0.0.0:0    LISTENING    12345
    if (parts.length < 5) continue;
    const state = parts[3]!.toUpperCase();
    if (state !== "LISTENING") continue;
    const localAddr = parts[1]!;
    const pid = Number(parts[4]);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    const lastColon = localAddr.lastIndexOf(":");
    if (lastColon <= 0) continue;
    const bindAddress = localAddr.slice(0, lastColon).replace(/^\[|\]$/g, "");
    const port = Number(localAddr.slice(lastColon + 1));
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    const key = `${bindAddress}:${port}:${pid}`;
    if (seen.has(key)) continue;
    seen.add(key);
    sockets.push({ port, pid, bindAddress });
  }
  return sockets;
}

async function runHiddenCommand(argv: string[], timeoutMs = 6000): Promise<{ exitCode: number; stdout: string }> {
  const proc = Bun.spawn(argv, {
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
  });
  const timer = setTimeout(() => {
    try {
      proc.kill();
    } catch {
      // ignore
    }
  }, timeoutMs);
  try {
    const [stdout, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      proc.exited,
    ]);
    return { exitCode, stdout };
  } finally {
    clearTimeout(timer);
  }
}

export function createDefaultPortScannerAdapter(): PortScannerAdapter {
  return {
    async listListeningSockets(): Promise<RawListeningSocket[]> {
      if (process.platform === "win32") {
        const res = await runHiddenCommand(["netstat.exe", "-ano", "-p", "TCP"]);
        return res.exitCode === 0 ? parseWin32NetstatListening(res.stdout) : [];
      }
      const res = await runHiddenCommand(["lsof", "-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pn"]);
      if (res.exitCode !== 0) return [];
      const sockets: RawListeningSocket[] = [];
      let curPid = 0;
      for (const line of res.stdout.split(/\r?\n/)) {
        if (line.startsWith("p")) {
          curPid = Number(line.slice(1));
        } else if (line.startsWith("n") && curPid > 0) {
          const addr = line.slice(1);
          const idx = addr.lastIndexOf(":");
          if (idx > 0) {
            const port = Number(addr.slice(idx + 1));
            const bindAddress = addr.slice(0, idx);
            if (Number.isInteger(port) && port > 0) {
              sockets.push({ port, pid: curPid, bindAddress });
            }
          }
        }
      }
      return sockets;
    },

    async getProcessInfo(pids: number[]): Promise<Map<number, RawProcessInfo>> {
      const map = new Map<number, RawProcessInfo>();
      const uniquePids = Array.from(new Set(pids.filter((p) => Number.isInteger(p) && p > 0)));
      if (uniquePids.length === 0) return map;

      if (process.platform === "win32") {
        const filterExpr = uniquePids.map((p) => `ProcessId=${p}`).join(" OR ");
        const psCmd =
          `Get-CimInstance Win32_Process -Filter "${filterExpr}" | ` +
          `Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress`;
        const res = await runHiddenCommand(
          ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", psCmd],
          8000,
        );
        if (res.exitCode === 0 && res.stdout.trim()) {
          try {
            const parsed = JSON.parse(res.stdout.trim()) as unknown;
            const list = Array.isArray(parsed) ? parsed : [parsed];
            for (const entry of list) {
              if (!entry || typeof entry !== "object") continue;
              const obj = entry as Record<string, unknown>;
              const pid = Number(obj.ProcessId);
              if (!Number.isInteger(pid) || pid <= 0) continue;
              map.set(pid, {
                pid,
                parentPid: typeof obj.ParentProcessId === "number" ? obj.ParentProcessId : null,
                name: typeof obj.Name === "string" ? obj.Name : `pid:${pid}`,
                commandLine: typeof obj.CommandLine === "string" ? obj.CommandLine : null,
              });
            }
          } catch {
            // ignore malformed json
          }
        }
        return map;
      }

      const res = await runHiddenCommand(["ps", "-o", "pid=,ppid=,comm=,args=", "-p", uniquePids.join(",")]);
      if (res.exitCode === 0) {
        for (const line of res.stdout.split(/\r?\n/)) {
          const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/);
          if (!m) continue;
          const pid = Number(m[1]);
          map.set(pid, {
            pid,
            parentPid: Number(m[2]),
            name: m[3]!,
            commandLine: m[4]?.trim() || null,
          });
        }
      }
      return map;
    },

    async killProcessTree(pid: number): Promise<void> {
      if (process.platform === "win32") {
        await runHiddenCommand(["taskkill.exe", "/PID", String(pid), "/T", "/F"], 6000);
      } else {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // already exited
        }
      }
    },
  };
}

function normalizePathForMatch(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

/**
 * P0-09: Directory-boundary-aware path match so `E:/proj` NEVER falsely matches `E:/proj-prod`.
 */
function commandLineReferencesDir(normCmd: string, dirPath: string): boolean {
  const normDir = normalizePathForMatch(dirPath);
  if (!normCmd || !normDir) return false;
  let idx = normCmd.indexOf(normDir);
  while (idx !== -1) {
    const before = idx === 0 ? "" : normCmd[idx - 1]!;
    const afterIdx = idx + normDir.length;
    const after = afterIdx >= normCmd.length ? "" : normCmd[afterIdx]!;
    const validBefore =
      before === "" || before === " " || before === "\t" || before === '"' || before === "'" || before === "=";
    const validAfter =
      after === "" || after === "/" || after === " " || after === "\t" || after === '"' || after === "'";
    if (validBefore && validAfter) return true;
    idx = normCmd.indexOf(normDir, idx + 1);
  }
  return false;
}

export interface PortInspectorDeps {
  repos: Repositories;
  processRegistry: ProcessTreeRegistry;
  proxyRegistry: SubdomainProxyRegistry;
  getDaemonPort: () => number;
  getDaemonPid?: () => number;
  scanner?: PortScannerAdapter;
}

export class PortInspectorService {
  private readonly deps: PortInspectorDeps;
  private readonly scanner: PortScannerAdapter;

  constructor(deps: PortInspectorDeps) {
    this.deps = deps;
    this.scanner = deps.scanner ?? createDefaultPortScannerAdapter();
  }

  private isHardProtected(pid: number, processName: string): string | null {
    const daemonPid = this.deps.getDaemonPid ? this.deps.getDaemonPid() : process.pid;
    if (pid <= 4) return "系统内核 PID 受保护，禁止查杀";
    if (pid === daemonPid) return "ANNA Daemon 主进程受保护，禁止查杀";
    if (pid === process.ppid && process.ppid > 0) return "父进程受保护，禁止查杀";
    if (PROTECTED_PROCESS_NAMES.has(processName.trim().toLowerCase())) {
      return `受保护进程 (${processName}) 禁止查杀`;
    }
    return null;
  }

  public async listListeningPorts(filter?: {
    projectId?: string;
    subAgentId?: string;
    onlyAnnaOwned?: boolean;
  }): Promise<{ ports: ListeningPortDTO[]; scannedAt: number }> {
    const scannedAt = Date.now();
    const sockets = await this.scanner.listListeningSockets();
    const procMap = await this.scanner.getProcessInfo(sockets.map((s) => s.pid));

    const daemonPort = this.deps.getDaemonPort();
    const daemonPid = this.deps.getDaemonPid ? this.deps.getDaemonPid() : process.pid;
    const projects = this.deps.repos.projects.list(false);
    const projectById = new Map(projects.map((p) => [p.id, p]));
    const subAgents = this.deps.repos.subAgents.list({ includeArchived: false });

    const results: ListeningPortDTO[] = [];

    for (const sock of sockets) {
      const info = procMap.get(sock.pid);
      const processInfoMissing = !info || !info.name?.trim();
      const processName = info?.name?.trim() || "<unknown>";
      const commandLine = info?.commandLine ?? null;
      const normCmd = commandLine ? normalizePathForMatch(commandLine) : "";

      // P0-09: proxyRoute is strictly informational metadata (`subdomainUrl`) — NEVER trust user-registered
      // proxy routes to classify an external OS process as ANNA-owned or `safeToKill`!
      const proxyRoute = this.deps.proxyRegistry.findByPort(sock.port);
      const hardBlocked = this.isHardProtected(sock.pid, processName);

      // Walk PID -> parentPid ancestor chain against real ProcessTreeRegistry to verify ANNA ownership
      let trackedOwnerKey: string | null = this.deps.processRegistry.findOwnerKeyForPid(sock.pid);
      if (!trackedOwnerKey && info?.parentPid) {
        let curPid: number | null | undefined = info.parentPid;
        const visited = new Set<number>([sock.pid]);
        for (let hop = 0; hop < 8 && curPid && curPid > 4 && !visited.has(curPid); hop++) {
          visited.add(curPid);
          const ownerKey = this.deps.processRegistry.findOwnerKeyForPid(curPid);
          if (ownerKey) {
            trackedOwnerKey = ownerKey;
            break;
          }
          curPid = procMap.get(curPid)?.parentPid;
        }
      }

      let ownerKind: ListeningPortDTO["ownerKind"] = "external";
      let projectId: string | null = null;
      let projectName: string | null = null;
      let subAgentId: string | null = null;
      let subAgentCode: string | null = null;
      let safeToKill = false;
      let killBlockedReason: string | null = hardBlocked;

      if (sock.pid === daemonPid || (daemonPort > 0 && sock.port === daemonPort)) {
        ownerKind = "annad";
        safeToKill = false;
        killBlockedReason = "ANNA Daemon 主进程受保护，禁止查杀";
      } else {
        // 1. Real ProcessTreeRegistry PID-tree attribution first (authoritative)
        if (trackedOwnerKey) {
          const matchedSa = subAgents.find(
            (a) => trackedOwnerKey === a.id || trackedOwnerKey === `subagent:${a.id}` || trackedOwnerKey.endsWith(`:${a.id}`),
          );
          if (matchedSa) {
            ownerKind = "worker";
            subAgentId = matchedSa.id;
            subAgentCode = matchedSa.code;
            projectId = matchedSa.projectId;
            projectName = projectById.get(matchedSa.projectId)?.name ?? null;
          }
        }

        // 2. Match active sub-agents strictly by exact PID or directory-bounded worktree path in cmdline
        //    (R2-P1-10: NEVER use blind port-band heuristics to classify external processes as ANNA-owned!)
        if (ownerKind === "external") {
          for (const sa of subAgents) {
            const wtMatch =
              sa.isolationMode === "worktree" &&
              Boolean(sa.worktreePath) &&
              commandLineReferencesDir(normCmd, sa.worktreePath!);
            if (wtMatch || sa.pid === sock.pid) {
              ownerKind = "worker";
              subAgentId = sa.id;
              subAgentCode = sa.code;
              projectId = sa.projectId;
              projectName = projectById.get(sa.projectId)?.name ?? null;
              break;
            }
          }
        }

        // 3. Match managed projects strictly by directory-bounded rootPath in verified commandLine
        if (ownerKind === "external" && normCmd && !processInfoMissing) {
          for (const proj of projects) {
            if (proj.rootPath && commandLineReferencesDir(normCmd, proj.rootPath)) {
              ownerKind = "project";
              projectId = proj.id;
              projectName = proj.name;
              break;
            }
          }
        }

        if (hardBlocked) {
          safeToKill = false;
          killBlockedReason = hardBlocked;
        } else if (processInfoMissing && !trackedOwnerKey) {
          // P0-09: Fail-Closed whenever WMI/OS process metadata is unavailable
          safeToKill = false;
          killBlockedReason = "无法确认进程身份（进程信息不可用），Fail-Closed 禁止查杀";
        } else if (ownerKind === "worker" || ownerKind === "project") {
          safeToKill = true;
          killBlockedReason = null;
        } else {
          safeToKill = false;
          killBlockedReason = "外部进程（非 ANNA 归属），需本地管理员显式开启 forceExternal 才可查杀";
        }
      }

      if (filter?.projectId && projectId !== filter.projectId) continue;
      if (filter?.subAgentId && subAgentId !== filter.subAgentId) continue;
      if (filter?.onlyAnnaOwned && ownerKind === "external") continue;

      results.push({
        port: sock.port,
        pid: sock.pid,
        processName,
        commandLine,
        bindAddress: sock.bindAddress,
        ownerKind,
        projectId,
        projectName,
        subAgentId,
        subAgentCode,
        subdomainUrl: proxyRoute?.url ?? null,
        safeToKill,
        killBlockedReason,
      });
    }

    results.sort((a, b) => a.port - b.port || a.pid - b.pid);
    return { ports: results, scannedAt };
  }

  public async killPortProcess(input: {
    port?: number;
    pid?: number;
    expectedPid?: number;
    forceExternal?: boolean;
    callerRole?: RpcPrincipalRole;
  }): Promise<{
    killed: boolean;
    pid: number;
    port?: number;
    processName?: string;
    released: boolean;
  }> {
    // R2-P1-10: Fail-Closed when callerRole is omitted or not local_owner
    if (input.forceExternal === true && input.callerRole !== "local_owner") {
      throw new AnnaRpcError(
        "FORBIDDEN",
        "forceExternal=true is restricted to local_owner (host-local admin only)",
        JSON_RPC_ERRORS.FORBIDDEN,
      );
    }
    if (!input.port && !input.pid) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        "Either port or pid must be provided",
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }

    const { ports } = await this.listListeningPorts();
    const target =
      (input.port !== undefined
        ? ports.find((p) => p.port === input.port && (input.pid === undefined || p.pid === input.pid))
        : ports.find((p) => p.pid === input.pid)) ?? null;

    if (!target) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `No active listening process found for ${input.port ? `port ${input.port}` : `pid ${input.pid}`}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }

    if (input.expectedPid !== undefined && target.pid !== input.expectedPid) {
      throw new AnnaRpcError(
        "CONFLICT",
        `Port ${target.port} is now owned by PID ${target.pid}, not expected PID ${input.expectedPid}`,
        JSON_RPC_ERRORS.CONFLICT,
      );
    }

    const hardBlocked = this.isHardProtected(target.pid, target.processName);
    if (hardBlocked || target.ownerKind === "annad") {
      throw new AnnaRpcError(
        "FORBIDDEN",
        hardBlocked ?? "ANNA Daemon 主进程受保护，禁止查杀",
        JSON_RPC_ERRORS.FORBIDDEN,
      );
    }

    // P0-09: Fail-Closed when process identity cannot be verified (e.g. WMI failure -> `<unknown>`)
    if (
      (target.processName === "<unknown>" || target.processName.startsWith("pid:")) &&
      !this.deps.processRegistry.findOwnerKeyForPid(target.pid)
    ) {
      throw new AnnaRpcError(
        "FORBIDDEN",
        "无法确认目标进程身份（进程信息不可用），Fail-Closed 禁止查杀",
        JSON_RPC_ERRORS.FORBIDDEN,
      );
    }

    if (!target.safeToKill && input.forceExternal !== true) {
      throw new AnnaRpcError(
        "FORBIDDEN",
        target.killBlockedReason ?? "External process cannot be killed without forceExternal=true",
        JSON_RPC_ERRORS.FORBIDDEN,
      );
    }

    await this.scanner.killProcessTree(target.pid);
    // Verify release
    const after = await this.scanner.listListeningSockets();
    const stillListening = after.some((s) => s.pid === target.pid && s.port === target.port);

    return {
      killed: true,
      pid: target.pid,
      port: target.port,
      processName: target.processName,
      released: !stillListening,
    };
  }
}
