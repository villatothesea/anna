/**
 * Releases cold startup / post-turn pages back to the OS on Windows via `K32EmptyWorkingSet`
 * immediately after forcing a synchronous JSC full GC (`Bun.gc(true)`).
 * Safe no-op on non-Windows platforms or if FFI fails.
 */
let trimFn: (() => void) | null = null;
let trimResolved = false;

function resolveWin32EmptyWorkingSet(): (() => void) | null {
  if (trimResolved) return trimFn;
  trimResolved = true;
  if (process.platform !== "win32") return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { dlopen, FFIType } = require("bun:ffi") as typeof import("bun:ffi");
    const kernel32 = dlopen("kernel32.dll", {
      GetCurrentProcess: { args: [], returns: FFIType.ptr },
      K32EmptyWorkingSet: { args: [FFIType.ptr], returns: FFIType.i32 },
    });
    trimFn = () => {
      try {
        const hProc = kernel32.symbols.GetCurrentProcess();
        kernel32.symbols.K32EmptyWorkingSet(hProc);
      } catch {
        // best-effort working set trim
      }
    };
  } catch {
    trimFn = null;
  }
  return trimFn;
}

export function trimDaemonMemory(): void {
  try {
    if (typeof Bun !== "undefined" && typeof Bun.gc === "function") {
      Bun.gc(true);
    }
  } catch {
    // ignore
  }
  resolveWin32EmptyWorkingSet()?.();
}

/**
 * Real process memory counters. `privateBytes` = Win32 `PrivateUsage` (committed private memory),
 * the honest residency metric: unlike the working set (`WS` / `rss`) it is NOT lowered by
 * `K32EmptyWorkingSet`, so memory gates must be measured on it (see `docs/DECISIONS.md`).
 */
export interface ProcessMemoryCounters {
  privateBytes: number;
  workingSetBytes: number;
  peakWorkingSetBytes: number;
  /** `"win32"` = real `PrivateUsage`; `"rss-fallback"` = non-Windows / FFI failure (rss stands in). */
  source: "win32" | "rss-fallback";
}

/** `sizeof(PROCESS_MEMORY_COUNTERS_EX)` on x64. */
const PMC_EX_SIZE = 80;
let readCountersFn: (() => ProcessMemoryCounters | null) | null = null;
let readCountersResolved = false;

function resolveWin32MemoryCounters(): (() => ProcessMemoryCounters | null) | null {
  if (readCountersResolved) return readCountersFn;
  readCountersResolved = true;
  if (process.platform !== "win32" || (process.arch !== "x64" && process.arch !== "arm64")) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { dlopen, FFIType, ptr } = require("bun:ffi") as typeof import("bun:ffi");
    const kernel32 = dlopen("kernel32.dll", {
      GetCurrentProcess: { args: [], returns: FFIType.ptr },
      K32GetProcessMemoryInfo: { args: [FFIType.ptr, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
    });
    const buf = new BigUint64Array(PMC_EX_SIZE / 8);
    const view = new DataView(buf.buffer);
    readCountersFn = () => {
      buf.fill(0n);
      view.setUint32(0, PMC_EX_SIZE, true); // cb
      const ok = kernel32.symbols.K32GetProcessMemoryInfo(kernel32.symbols.GetCurrentProcess(), ptr(buf), PMC_EX_SIZE);
      if (!ok) return null;
      // PROCESS_MEMORY_COUNTERS_EX (x64): PeakWorkingSetSize @8, WorkingSetSize @16, PrivateUsage @72.
      return {
        peakWorkingSetBytes: Number(view.getBigUint64(8, true)),
        workingSetBytes: Number(view.getBigUint64(16, true)),
        privateBytes: Number(view.getBigUint64(72, true)),
        source: "win32",
      };
    };
  } catch {
    readCountersFn = null;
  }
  return readCountersFn;
}

/** Reads this process's memory counters (never trims / touches the working set). */
export function readProcessMemoryCounters(): ProcessMemoryCounters {
  const real = resolveWin32MemoryCounters()?.() ?? null;
  if (real) return real;
  const rss = process.memoryUsage().rss;
  return { privateBytes: rss, workingSetBytes: rss, peakWorkingSetBytes: rss, source: "rss-fallback" };
}
