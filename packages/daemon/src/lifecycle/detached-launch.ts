import { dirname } from "node:path";

/**
 * Detached `annad` launch for the desktop self-heal path.
 *
 * The desktop (nsh) can only start children through `process.spawn`, which on Windows puts every
 * child in a Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` (no breakaway allowed) and gives
 * it an allow-listed environment. An `annad` started that way died with the desktop window / on a
 * hot reload, and lost `ANNA_*` variables plus everything outside the allow-list.
 *
 * So the desktop runs `bun run <annad> --detach` as a short-lived *launcher*. On Windows the
 * launcher asks WMI (`Win32_Process.Create`) to start the real daemon: the new process is created by
 * the WMI provider host, i.e. outside our job tree, in the user's session, with the user's full
 * registry environment (fresh user+system PATH), a hidden console (`CREATE_NEW_CONSOLE` + `SW_HIDE`,
 * which every CLI it spawns inherits — no console flashes). The `ANNA_*` variables and any PATH
 * entries the desktop saw travel in `--anna-env=<base64url JSON>` and are re-applied on boot.
 */
export const ANNA_FORWARDED_ENV_KEYS = [
  "ANNA_HOME",
  "ANNA_PORT",
  "ANNA_DEV_MODE",
  "ANNA_APP_DIR",
  "ANNA_DAEMON_JS",
  "ANNA_BUILD_META",
  "ANNA_REPO_ROOT",
] as const;

/**
 * Verified `SAFE-A` Bun/JSC/mimalloc memory profile for `annad`.
 * Preserves DFG JIT (zero RPC latency regression) & `bun:ffi` compatibility while cutting
 * idle/steady Windows `PrivateUsage` by ~40 MB (single GC marker, no concurrent GC/JIT or FTL,
 * immediate mimalloc page decommit).
 */
export const DAEMON_SAFE_A_ENV: Readonly<Record<string, string>> = {
  BUN_JSC_useConcurrentGC: "0",
  BUN_JSC_numberOfGCMarkers: "1",
  BUN_JSC_useConcurrentJIT: "0",
  BUN_JSC_useFTLJIT: "0",
  MIMALLOC_PURGE_DELAY: "0",
  MIMALLOC_PURGE_DECOMMITS: "1",
  MIMALLOC_ARENA_EAGER_COMMIT: "0",
};

/** Returns a new env record with `DAEMON_SAFE_A_ENV` defaults applied (explicit caller env wins). */
export function withDaemonSafeAEnv(
  base: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (typeof v === "string") out[k] = v;
  }
  for (const [k, v] of Object.entries(DAEMON_SAFE_A_ENV)) {
    if (out[k] === undefined || out[k] === "") out[k] = v;
  }
  return out;
}

export const DETACH_FLAG = "--detach";
export const SHUTDOWN_ALL_FLAG = "--shutdown-all";
export const ANNA_ENV_FLAG = "--anna-env=";
export const PARENT_PID_FLAG = "--parent-pid";

export interface DaemonCliArgs {
  detach: boolean;
  shutdownAll: boolean;
  annaEnv: Record<string, string> | null;
  parentPid: number | null;
}

export function encodeLaunchEnv(env: Record<string, string | undefined>): string {
  const picked: Record<string, string> = {};
  for (const key of [...ANNA_FORWARDED_ENV_KEYS, "PATH"]) {
    const value = env[key] ?? (key === "PATH" ? env.Path : undefined);
    if (typeof value === "string" && value.length > 0) picked[key] = value;
  }
  return Buffer.from(JSON.stringify(picked), "utf8").toString("base64url");
}

export function decodeLaunchEnv(encoded: string): Record<string, string> | null {
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string" && (k === "PATH" || (ANNA_FORWARDED_ENV_KEYS as readonly string[]).includes(k))) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return null;
  }
}

export function parseDaemonCliArgs(argv: readonly string[]): DaemonCliArgs {
  let detach = false;
  let shutdownAll = false;
  let annaEnv: Record<string, string> | null = null;
  let parentPid: number | null = null;
  const parsePid = (raw: string | undefined): number | null => {
    const trimmed = raw?.trim() ?? "";
    if (!/^\d+$/.test(trimmed)) return null;
    const n = Number(trimmed);
    return Number.isInteger(n) && n > 0 ? n : null;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === DETACH_FLAG) detach = true;
    else if (arg === SHUTDOWN_ALL_FLAG) shutdownAll = true;
    else if (arg.startsWith(ANNA_ENV_FLAG)) annaEnv = decodeLaunchEnv(arg.slice(ANNA_ENV_FLAG.length));
    else if (arg.startsWith(`${PARENT_PID_FLAG}=`)) parentPid = parsePid(arg.slice(PARENT_PID_FLAG.length + 1));
    else if (arg === PARENT_PID_FLAG && i + 1 < argv.length) parentPid = parsePid(argv[++i]);
  }
  return { detach, shutdownAll, annaEnv, parentPid };
}

/** Merges two PATH strings: keeps `current` order, appends unseen entries of `extra`. */
export function mergePathLists(current: string | undefined, extra: string | undefined, sep = process.platform === "win32" ? ";" : ":"): string {
  const norm = (p: string) => {
    const trimmed = p.trim().replace(/[\\/]+$/, "");
    return process.platform === "win32" ? trimmed.toLowerCase() : trimmed;
  };
  const out: string[] = [];
  const seen = new Set<string>();
  for (const list of [current, extra]) {
    for (const entry of (list ?? "").split(sep)) {
      if (!entry.trim()) continue;
      const key = norm(entry);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(entry);
    }
  }
  return out.join(sep);
}

/**
 * Re-applies forwarded variables: `ANNA_*` only when not already set (an explicit env wins),
 * PATH merged so neither the registry PATH nor the desktop's PATH entries are lost.
 */
export function applyLaunchEnv(
  forwarded: Record<string, string> | null,
  env: Record<string, string | undefined> = process.env,
): void {
  if (!forwarded) return;
  for (const key of ANNA_FORWARDED_ENV_KEYS) {
    const value = forwarded[key];
    if (value && !env[key]) env[key] = value;
  }
  if (forwarded.PATH) {
    const pathKey = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
    env[pathKey] = mergePathLists(env[pathKey], forwarded.PATH);
  }
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function winQuoteArg(value: string): string {
  if (value.length > 0 && !/[\s"]/.test(value)) return value;
  return `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
}

export function buildDaemonCommandLine(bunExe: string, entry: string, encodedEnv: string): string {
  return [bunExe, "--smol", "run", entry, `${ANNA_ENV_FLAG}${encodedEnv}`].map(winQuoteArg).join(" ");
}

/**
 * PowerShell that creates the process through WMI (outside the caller's Job Object),
 * merging Process + Machine + User registry environments and applying `DAEMON_SAFE_A_ENV`
 * defaults before `bun.exe` boots so JSC/mimalloc read them at process startup.
 */
export function buildWmiCreateScript(commandLine: string, cwd: string): string {
  const safeADefaults = Object.entries(DAEMON_SAFE_A_ENV)
    .map(([k, v]) => `if (-not $envMap.ContainsKey(${psQuote(k)})) { $envMap[${psQuote(k)}] = ${psQuote(v)} }`)
    .join("; ");
  return [
    "$ErrorActionPreference = 'Stop'",
    "$envMap = [System.Collections.Generic.Dictionary[string,string]]::new([System.StringComparer]::OrdinalIgnoreCase)",
    "foreach ($scope in @('Process','Machine','User')) { $vars = [Environment]::GetEnvironmentVariables($scope); foreach ($k in $vars.Keys) { $key = [string]$k; if (-not $key -or $key.StartsWith('=')) { continue }; $val = [string]$vars[$k]; if ($key -ieq 'Path' -and $scope -ne 'Process' -and $envMap.ContainsKey('Path') -and $val) { $envMap['Path'] = ($envMap['Path'].TrimEnd(';') + ';' + $val) } else { $envMap[$key] = $val } } }",
    safeADefaults,
    "$envArr = [string[]]@($envMap.GetEnumerator() | ForEach-Object { \"$($_.Key)=$($_.Value)\" })",
    // CREATE_NEW_CONSOLE (16) + SW_HIDE: one hidden console the daemon and its CLIs share.
    "$si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0; CreateFlags = [uint32]16; EnvironmentVariables = $envArr }",
    `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ${psQuote(commandLine)}; CurrentDirectory = ${psQuote(cwd)}; ProcessStartupInformation = $si }`,
    "Write-Output (\"{0} {1}\" -f $r.ReturnValue, $r.ProcessId)",
  ].join("; ");
}

export interface DetachedLaunchResult {
  ok: boolean;
  method: "wmi" | "spawn";
  pid?: number;
  error?: string;
}

export interface DetachedLaunchOptions {
  bunExe?: string;
  entry?: string;
  cwd?: string;
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  /** Injection point for tests. */
  runPowerShell?: (script: string) => { exitCode: number; stdout: string; stderr: string };
  spawnFallback?: (cmd: string[], cwd: string) => number | undefined;
}

function defaultRunPowerShell(script: string): { exitCode: number; stdout: string; stderr: string } {
  const res = Bun.spawnSync(
    ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
    { stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  return { exitCode: res.exitCode ?? 1, stdout: res.stdout.toString(), stderr: res.stderr.toString() };
}

function defaultSpawnFallback(
  cmd: string[],
  cwd: string,
  env?: Record<string, string>,
): number | undefined {
  const child = Bun.spawn(cmd, {
    cwd,
    env: env ?? withDaemonSafeAEnv(process.env),
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    detached: true,
    windowsHide: true,
  });
  child.unref();
  return child.pid;
}

export function launchDetachedDaemon(options: DetachedLaunchOptions = {}): DetachedLaunchResult {
  const bunExe = options.bunExe ?? process.execPath;
  const entry = options.entry ?? Bun.main;
  const cwd = options.cwd ?? dirname(entry);
  const encoded = encodeLaunchEnv(options.env ?? process.env);
  const platform = options.platform ?? process.platform;
  let wmiError: string | undefined;

  if (platform === "win32") {
    const run = options.runPowerShell ?? defaultRunPowerShell;
    try {
      const res = run(buildWmiCreateScript(buildDaemonCommandLine(bunExe, entry, encoded), cwd));
      const [rv, pid] = res.stdout.trim().split(/\s+/).map((s) => Number(s));
      if (res.exitCode === 0 && rv === 0 && Number.isFinite(pid) && (pid ?? 0) > 0) {
        return { ok: true, method: "wmi", pid };
      }
      wmiError = `WMI Win32_Process.Create failed (exit=${res.exitCode}, out=${res.stdout.trim()}, err=${res.stderr.trim().slice(0, 300)})`;
    } catch (err) {
      wmiError = err instanceof Error ? err.message : String(err);
    }
  }

  // Fallback (non-Windows, or WMI unavailable): plain detached child. On Windows it stays in the
  // caller's job, but a running daemon beats none; the error is logged for diagnosis.
  try {
    const spawn = options.spawnFallback ?? defaultSpawnFallback;
    const pid = options.spawnFallback
      ? spawn([bunExe, "--smol", "run", entry, `${ANNA_ENV_FLAG}${encoded}`], cwd)
      : defaultSpawnFallback(
          [bunExe, "--smol", "run", entry, `${ANNA_ENV_FLAG}${encoded}`],
          cwd,
          withDaemonSafeAEnv(options.env ?? process.env),
        );
    return { ok: true, method: "spawn", pid, ...(wmiError ? { error: wmiError } : {}) };
  } catch (err) {
    return {
      ok: false,
      method: "spawn",
      error: [wmiError, err instanceof Error ? err.message : String(err)].filter(Boolean).join(" | "),
    };
  }
}
