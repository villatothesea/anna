import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { VisualReviewNshMode } from "@anna/shared";
import type { ProcessTreeRegistry } from "../harness/win32-job.ts";
import { isHeadlessOrTestRuntime } from "./visual-review-browser.ts";

/**
 * Managed NSH Independent Hot-Reload Preview process launcher (`nsh dev --auto-reload`).
 *
 * Supports two flavors:
 * - `native`: launches an independent native NSH desktop host window (`--target windows|macos|linux`)
 *   with live hot reload as TSX/Rust files change.
 * - `web`: launches `nsh dev --target web --server-only --host 127.0.0.1 --port <port> --auto-reload`
 *   so VisualReviewService can reverse-proxy it and inject the draggable edge-docked pin capsule.
 *
 * Always attaches child PIDs to `ProcessTreeRegistry` so closing a session or stopping `annad`
 * cleanly terminates the entire process tree with zero orphan processes.
 * Strictly silent/degraded in headless or automated test runtimes.
 */

export interface NshManifestInfo {
  hasManifest: boolean;
  name: string | null;
  entry: string | null;
  manifestPath: string | null;
}

export interface NshHotPreviewLaunchInput {
  sessionId: string;
  dirPath: string;
  entryFile?: string | null;
  port: number;
  mode: VisualReviewNshMode;
  processRegistry?: ProcessTreeRegistry;
  onExit?: (info: { exitCode: number | null; stderrTail: string | null }) => void;
}

export interface NshHotPreviewLaunchResult {
  launched: boolean;
  pid: number | null;
  command: string | null;
  stop: () => void | Promise<void>;
  reason?: string;
}

export type VisualReviewNshLauncher = (
  input: NshHotPreviewLaunchInput,
) => NshHotPreviewLaunchResult | Promise<NshHotPreviewLaunchResult>;

export function detectNshExecutable(): string | null {
  return Bun.which("nsh") ?? Bun.which("nsh.exe") ?? null;
}

export function resolveNativeNshTarget(platform: NodeJS.Platform = process.platform): "windows" | "macos" | "linux" {
  if (platform === "darwin") return "macos";
  if (platform === "linux") return "linux";
  return "windows";
}

export function readNshManifestInfo(dirPath: string): NshManifestInfo {
  const manifestPath = join(dirPath, "nsh.json");
  if (!existsSync(manifestPath)) {
    return { hasManifest: false, name: null, entry: null, manifestPath: null };
  }
  try {
    const st = statSync(manifestPath);
    if (!st.isFile()) {
      return { hasManifest: false, name: null, entry: null, manifestPath: null };
    }
    const raw = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
    const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : null;
    let entry = typeof raw.entry === "string" && raw.entry.trim() ? raw.entry.trim() : null;
    if (!entry) {
      for (const fallback of ["App.tsx", "src/App.tsx", "index.tsx", "src/index.tsx"]) {
        if (existsSync(join(dirPath, fallback))) {
          entry = fallback;
          break;
        }
      }
    }
    return { hasManifest: true, name, entry, manifestPath };
  } catch {
    return { hasManifest: true, name: null, entry: null, manifestPath };
  }
}

export function buildNshHotPreviewArgs(input: {
  dirPath: string;
  entryFile?: string | null;
  port: number;
  mode: VisualReviewNshMode;
  platform?: NodeJS.Platform;
}): string[] {
  const target = input.mode === "web" ? "web" : resolveNativeNshTarget(input.platform);
  const entryTarget = input.entryFile?.trim()
    ? resolve(input.dirPath, input.entryFile.trim())
    : input.dirPath;
  const args = ["dev", "--target", target, "--port", String(input.port), "--auto-reload"];
  if (input.mode === "web") {
    args.push("--server-only", "--host", "127.0.0.1");
  }
  args.push(entryTarget);
  return args;
}

export function allocateFreeLoopbackPort(): number {
  const probe = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("", { status: 204 }),
  });
  const port = probe.port ?? 0;
  try {
    probe.stop(true);
  } catch {
    // ignore probe stop errors
  }
  return port;
}

export function nshProcessRegistryKey(sessionId: string): string {
  return `visual-review-nsh:${sessionId}`;
}

export function launchNshHotPreview(input: NshHotPreviewLaunchInput): NshHotPreviewLaunchResult {
  if (isHeadlessOrTestRuntime()) {
    return {
      launched: false,
      pid: null,
      command: null,
      stop: () => {},
      reason: "test_or_headless_runtime",
    };
  }

  const exe = detectNshExecutable();
  if (!exe) {
    return {
      launched: false,
      pid: null,
      command: null,
      stop: () => {},
      reason: "nsh_cli_not_found",
    };
  }

  const args = buildNshHotPreviewArgs({
    dirPath: input.dirPath,
    entryFile: input.entryFile,
    port: input.port,
    mode: input.mode,
  });
  const command = `${exe.includes(" ") ? `"${exe}"` : exe} ${args
    .map((a) => (a.includes(" ") ? `"${a}"` : a))
    .join(" ")}`;
  const regKey = nshProcessRegistryKey(input.sessionId);

  try {
    const proc = Bun.spawn([exe, ...args], {
      cwd: input.dirPath,
      stdout: "ignore",
      stderr: "pipe",
      stdin: "ignore",
      windowsHide: true,
    });
    const pid = typeof proc.pid === "number" && proc.pid > 0 ? proc.pid : null;
    if (pid && input.processRegistry) {
      input.processRegistry.attach(regKey, pid);
    }

    let stderrTail = "";
    const stderrStream = proc.stderr;
    if (stderrStream && typeof stderrStream !== "number") {
      void (async () => {
        try {
          const reader = stderrStream.getReader();
          const dec = new TextDecoder();
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value) {
              stderrTail = (stderrTail + dec.decode(value, { stream: true })).slice(-800);
            }
          }
        } catch {
          // ignore stream read errors on kill
        }
      })();
    }

    let stoppedByOwner = false;
    void proc.exited
      .then((code) => {
        if (pid && input.processRegistry) {
          input.processRegistry.untrack(regKey, pid);
        }
        if (!stoppedByOwner) {
          input.onExit?.({
            exitCode: typeof code === "number" ? code : null,
            stderrTail: stderrTail.trim() || null,
          });
        }
      })
      .catch(() => {
        // ignore exit promise rejection
      });

    const stop = async () => {
      stoppedByOwner = true;
      if (input.processRegistry) {
        await input.processRegistry.kill(regKey);
      } else {
        try {
          proc.kill();
        } catch {
          // already exited
        }
      }
    };

    return {
      launched: true,
      pid,
      command,
      stop,
    };
  } catch (err) {
    return {
      launched: false,
      pid: null,
      command,
      stop: () => {},
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}
