import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { inspect } from "node:util";

/**
 * Persistent `annad` log (`~/.anna/annad.log`).
 *
 * The daemon runs windowless (stdout/stderr go nowhere), so before this every crash was silent.
 * `installDaemonLogging` tees `console.*` into the file with ISO timestamps + pid, and installs
 * global `uncaughtException` / `unhandledRejection` guards that log the full stack and keep the
 * daemon alive (a single bad callback must not take every Worker and the desktop link down).
 * The file is size-rotated (`annad.log` → `annad.log.1`) so it never grows unbounded.
 */
export interface DaemonLogOptions {
  logPath: string;
  /** Rotate once the file exceeds this many bytes (default 5 MiB). */
  maxBytes?: number;
  /** Also forward to the original console (default true). */
  echo?: boolean;
  /** Clock (tests). */
  now?: () => Date;
}

export interface DaemonLogger {
  readonly logPath: string;
  write(level: string, ...args: unknown[]): void;
  /** Restores the original console methods and removes the process guards. */
  dispose(): void;
}

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;

export function formatLogArg(arg: unknown): string {
  if (arg instanceof Error) {
    return arg.stack || `${arg.name}: ${arg.message}`;
  }
  if (typeof arg === "string") return arg;
  try {
    return inspect(arg, { depth: 4, breakLength: Infinity });
  } catch {
    return String(arg);
  }
}

export function createDaemonLogger(options: DaemonLogOptions): DaemonLogger {
  const maxBytes = Math.max(64 * 1024, options.maxBytes ?? DEFAULT_MAX_BYTES);
  const now = options.now ?? (() => new Date());
  let bytesSinceCheck = Number.POSITIVE_INFINITY; // forces a size check on first write
  try {
    mkdirSync(dirname(options.logPath), { recursive: true });
  } catch {
    // directory creation failures surface on write (and are swallowed there)
  }

  const rotateIfNeeded = () => {
    if (bytesSinceCheck < 64 * 1024) return;
    bytesSinceCheck = 0;
    try {
      if (statSync(options.logPath).size < maxBytes) return;
      const rotated = `${options.logPath}.1`;
      try {
        rmSync(rotated, { force: true });
      } catch {
        // ignore
      }
      renameSync(options.logPath, rotated);
    } catch {
      // missing file / locked by an editor: keep appending
    }
  };

  const write = (level: string, ...args: unknown[]) => {
    const line = `${now().toISOString()} [${process.pid}] ${level.toUpperCase().padEnd(5)} ${args
      .map(formatLogArg)
      .join(" ")}\n`;
    try {
      rotateIfNeeded();
      appendFileSync(options.logPath, line, "utf8");
      bytesSinceCheck += line.length;
    } catch {
      // logging must never throw into the caller
    }
  };

  return {
    logPath: options.logPath,
    write,
    dispose() {},
  };
}

type ConsoleMethod = "log" | "info" | "warn" | "error" | "debug";
const CONSOLE_METHODS: ConsoleMethod[] = ["log", "info", "warn", "error", "debug"];

let installed: DaemonLogger | null = null;

/** Idempotent: a second call returns the already-installed logger. */
export function installDaemonLogging(options: DaemonLogOptions): DaemonLogger {
  if (installed) return installed;
  const base = createDaemonLogger(options);
  const echo = options.echo !== false;
  const originals = new Map<ConsoleMethod, (...args: unknown[]) => void>();
  for (const method of CONSOLE_METHODS) {
    const original = console[method].bind(console) as (...args: unknown[]) => void;
    originals.set(method, original);
    console[method] = (...args: unknown[]) => {
      base.write(method === "log" ? "info" : method, ...args);
      if (echo) {
        try {
          original(...args);
        } catch {
          // a closed stdout (windowless daemon) must not break logging
        }
      }
    };
  }

  const onUncaught = (err: unknown) => {
    base.write("fatal", "uncaughtException (daemon kept alive):", err);
  };
  const onRejection = (reason: unknown) => {
    base.write("error", "unhandledRejection (daemon kept alive):", reason);
  };
  const onExit = (code: number) => {
    base.write("info", `process exit (code=${code})`);
  };
  process.on("uncaughtException", onUncaught);
  process.on("unhandledRejection", onRejection);
  process.on("exit", onExit);

  installed = {
    logPath: base.logPath,
    write: base.write,
    dispose() {
      for (const [method, original] of originals) console[method] = original;
      process.off("uncaughtException", onUncaught);
      process.off("unhandledRejection", onRejection);
      process.off("exit", onExit);
      installed = null;
    },
  };
  return installed;
}
