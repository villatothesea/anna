import { dlopen, FFIType, ptr, type Pointer } from "bun:ffi";

const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
const JobObjectBasicAccountingInformation = 1;
const JobObjectExtendedLimitInformation = 9;
const PROCESS_SET_QUOTA_AND_TERMINATE = 0x0100 | 0x0001;

const kernel32 =
  process.platform === "win32"
    ? dlopen("kernel32.dll", {
        CreateJobObjectW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
        SetInformationJobObject: {
          args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32],
          returns: FFIType.bool,
        },
        QueryInformationJobObject: {
          args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32, FFIType.ptr],
          returns: FFIType.bool,
        },
        OpenProcess: {
          args: [FFIType.u32, FFIType.bool, FFIType.u32],
          returns: FFIType.ptr,
        },
        AssignProcessToJobObject: {
          args: [FFIType.ptr, FFIType.ptr],
          returns: FFIType.bool,
        },
        TerminateJobObject: {
          args: [FFIType.ptr, FFIType.u32],
          returns: FFIType.bool,
        },
        CloseHandle: { args: [FFIType.ptr], returns: FFIType.bool },
      })
    : null;

/**
 * Snapshot from Win32 `QueryInformationJobObject(JobObjectBasicAccountingInformation)`.
 * Covers the ENTIRE process tree (root CLI + all descendants/grandchildren in the Job).
 */
export interface JobAccountingSnapshot {
  /** TotalUserTime + TotalKernelTime in 100ns ticks (monotonically non-decreasing). */
  totalCpuTime100ns: bigint;
  userTime100ns: bigint;
  kernelTime100ns: bigint;
  /** Live processes currently inside this Job Object (0 = entire tree exited). */
  activeProcesses: number;
  totalProcesses: number;
}

export interface Win32ProcessTreeGuardDeps {
  isAlive?: (pid: number) => boolean;
  spawnTaskkill?: (pid: number) => Promise<void>;
  queryAccounting?: () => JobAccountingSnapshot | null;
}

async function defaultSpawnTaskkill(pid: number): Promise<void> {
  await Bun.spawn(["taskkill.exe", "/PID", String(pid), "/T", "/F"], {
    stdout: "ignore",
    stderr: "ignore",
    windowsHide: true,
  }).exited;
}

/**
 * Wraps a Windows kernel Job Object with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
 * plus taskkill /T /F fallback so killing a sub-agent or shutting down annad
 * immediately terminates all descendant processes without leaving locked files.
 */
export class Win32ProcessTreeGuard {
  private jobHandle: Pointer | bigint | null = null;
  private readonly trackedPids = new Set<number>();
  private readonly isAlive: (pid: number) => boolean;
  private readonly spawnTaskkill: (pid: number) => Promise<void>;
  private readonly queryAccountingOverride?: () => JobAccountingSnapshot | null;

  constructor(deps?: Win32ProcessTreeGuardDeps) {
    this.isAlive = deps?.isAlive ?? isProcessAlive;
    this.spawnTaskkill = deps?.spawnTaskkill ?? defaultSpawnTaskkill;
    this.queryAccountingOverride = deps?.queryAccounting;
    if (!kernel32) return;
    const job = kernel32.symbols.CreateJobObjectW(null, null);
    if (job) {
      // JOBOBJECT_EXTENDED_LIMIT_INFORMATION (x64 = 144 bytes), LimitFlags at offset 16 (u32)
      const infoBuf = new Uint8Array(144);
      new DataView(infoBuf.buffer).setUint32(16, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, true);
      kernel32.symbols.SetInformationJobObject(
        job,
        JobObjectExtendedLimitInformation,
        ptr(infoBuf),
        144,
      );
      this.jobHandle = job;
    }
  }

  public get activePidCount(): number {
    return this.trackedPids.size;
  }

  public hasTrackedPid(pid: number): boolean {
    return this.trackedPids.has(pid);
  }

  public attachPid(pid: number): boolean {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    this.trackedPids.add(pid);
    if (!kernel32 || !this.jobHandle) return false;
    const hProc = kernel32.symbols.OpenProcess(PROCESS_SET_QUOTA_AND_TERMINATE, false, pid);
    if (!hProc) return false;
    try {
      return kernel32.symbols.AssignProcessToJobObject(this.jobHandle as Pointer, hProc);
    } finally {
      kernel32.symbols.CloseHandle(hProc);
    }
  }

  public untrackPid(pid: number): void {
    this.trackedPids.delete(pid);
  }

  /**
   * Queries Win32 `JOBOBJECT_BASIC_ACCOUNTING_INFORMATION` (48 bytes) for process-tree CPU time
   * and `ActiveProcesses`. Returns `null` on non-Windows or when no JobObject handle is active.
   */
  public queryAccounting(): JobAccountingSnapshot | null {
    if (this.queryAccountingOverride) return this.queryAccountingOverride();
    if (!kernel32 || !this.jobHandle) return null;
    // JOBOBJECT_BASIC_ACCOUNTING_INFORMATION (x64 & x86 = 48 bytes):
    //   0:  LARGE_INTEGER TotalUserTime (i64)
    //   8:  LARGE_INTEGER TotalKernelTime (i64)
    //   16: LARGE_INTEGER ThisPeriodTotalUserTime (i64)
    //   24: LARGE_INTEGER ThisPeriodTotalKernelTime (i64)
    //   32: DWORD TotalPageFaultCount (u32)
    //   36: DWORD TotalProcesses (u32)
    //   40: DWORD ActiveProcesses (u32)
    //   44: DWORD TotalTerminatedProcesses (u32)
    const infoBuf = new Uint8Array(48);
    const ok = kernel32.symbols.QueryInformationJobObject(
      this.jobHandle as Pointer,
      JobObjectBasicAccountingInformation,
      ptr(infoBuf),
      48,
      null,
    );
    if (!ok) return null;
    const view = new DataView(infoBuf.buffer, infoBuf.byteOffset, infoBuf.byteLength);
    const userTime100ns = view.getBigInt64(0, true);
    const kernelTime100ns = view.getBigInt64(8, true);
    const totalProcesses = view.getUint32(36, true);
    const activeProcesses = view.getUint32(40, true);
    return {
      totalCpuTime100ns: userTime100ns + kernelTime100ns,
      userTime100ns,
      kernelTime100ns,
      activeProcesses,
      totalProcesses,
    };
  }

  /**
   * Liveness of the tracked process tree: `true` when any tracked pid is still alive, `false` when
   * pids were tracked but all have exited, `null` when nothing was ever tracked (unknown).
   */
  public hasAlivePid(): boolean | null {
    if (this.trackedPids.size === 0) return null;
    for (const pid of this.trackedPids) {
      if (this.isAlive(pid)) return true;
    }
    return false;
  }

  public async killTree(): Promise<void> {
    if (kernel32 && this.jobHandle) {
      try {
        kernel32.symbols.TerminateJobObject(this.jobHandle as Pointer, 1);
      } catch {
        // ignore if already terminated
      }
      try {
        kernel32.symbols.CloseHandle(this.jobHandle as Pointer);
      } catch {
        // ignore
      }
      this.jobHandle = null;
    }

    const pids = Array.from(this.trackedPids);
    this.trackedPids.clear();

    for (const pid of pids) {
      if (!this.isAlive(pid)) continue;
      if (process.platform === "win32") {
        try {
          await this.spawnTaskkill(pid);
        } catch {
          // process may already be dead
        }
      } else {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // ignore
        }
      }
    }
  }
}

export class ProcessTreeRegistry {
  private readonly guards = new Map<string, Win32ProcessTreeGuard>();

  public getOrCreate(key: string): Win32ProcessTreeGuard {
    let guard = this.guards.get(key);
    if (!guard) {
      guard = new Win32ProcessTreeGuard();
      this.guards.set(key, guard);
    }
    return guard;
  }

  public attach(key: string, pid: number): void {
    this.getOrCreate(key).attachPid(pid);
  }

  public untrack(key: string, pid: number): void {
    this.guards.get(key)?.untrackPid(pid);
  }

  /** See {@link Win32ProcessTreeGuard.hasAlivePid}; `null` when no guard / no tracked pid exists. */
  public isAlive(key: string): boolean | null {
    return this.guards.get(key)?.hasAlivePid() ?? null;
  }

  /** See {@link Win32ProcessTreeGuard.queryAccounting}; `null` when unavailable. */
  public queryAccounting(key: string): JobAccountingSnapshot | null {
    return this.guards.get(key)?.queryAccounting() ?? null;
  }

  public async kill(key: string): Promise<void> {
    const guard = this.guards.get(key);
    if (!guard) return;
    this.guards.delete(key);
    await guard.killTree();
  }

  public async killAll(): Promise<void> {
    const entries = Array.from(this.guards.entries());
    this.guards.clear();
    await Promise.all(entries.map(([, g]) => g.killTree()));
  }

  public findOwnerKeyForPid(pid: number): string | null {
    for (const [key, guard] of this.guards.entries()) {
      if (guard.hasTrackedPid(pid)) return key;
    }
    return null;
  }

  public countActiveProcesses(): number {
    let count = 0;
    for (const g of this.guards.values()) {
      count += g.activePidCount;
    }
    return count;
  }
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
