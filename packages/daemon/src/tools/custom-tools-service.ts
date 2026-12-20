import { randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  AnnaRpcError,
  buildEnabledToolAgentHints,
  extractCustomToolVersion,
  filterSafeCustomToolEnv,
  isValidCustomToolId,
  JSON_RPC_ERRORS,
  resolveCustomToolEnv,
  validateCustomToolManifest,
  type CustomToolApplyResultDTO,
  type CustomToolDeleteResultDTO,
  type CustomToolDetectResultDTO,
  type CustomToolEntryDTO,
  type CustomToolListResultDTO,
  type CustomToolManifestDTO,
  type CustomToolStatusDTO,
  type CustomToolUpsertResultDTO,
} from "@anna/shared";

const MAX_MANIFEST_FILE_BYTES = 256 * 1024;
const MAX_DETECT_TIMEOUT_MS = 4_000;
const DEFAULT_DETECT_TIMEOUT_MS = 4_000;
const DEFAULT_APPLY_TIMEOUT_MS = 10_000;
const MAX_COMMAND_OUTPUT_CHARS = 8_192;

export interface CustomToolCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  error?: string;
}

export type CustomToolCommandExecutor = (
  cmd: string,
  options: { timeoutMs: number; env: Record<string, string>; cwd?: string },
) => Promise<CustomToolCommandResult>;

export interface CustomToolsServiceOptions {
  /** Directory storing declarative custom tool manifests (`~/.anna/tools`). */
  toolsDir: string;
  /** Optional command executor override for deterministic unit tests. */
  execCommand?: CustomToolCommandExecutor;
  /** Detection command timeout in ms (strictly clamped to <= 4000ms). */
  detectTimeoutMs?: number;
  /** Apply command timeout in ms (default 10000ms). */
  applyTimeoutMs?: number;
  /** Clock override for deterministic tests. */
  now?: () => number;
  /** Warning logger for malformed JSON manifests (defaults to `console.warn`). */
  warn?: (message: string, err?: unknown) => void;
}

export type CustomToolUpsertInput =
  | {
      manifest: CustomToolManifestDTO;
      runApply?: boolean;
      detect?: boolean;
    }
  | (CustomToolManifestDTO & {
      runApply?: boolean;
      detect?: boolean;
    });

function clipOutput(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= MAX_COMMAND_OUTPUT_CHARS) return trimmed;
  return `${trimmed.slice(0, MAX_COMMAND_OUTPUT_CHARS - 12)}...[clipped]`;
}

async function defaultExecCommand(
  cmd: string,
  options: { timeoutMs: number; env: Record<string, string>; cwd?: string },
): Promise<CustomToolCommandResult> {
  const argv =
    process.platform === "win32"
      ? ["cmd.exe", "/d", "/s", "/c", cmd]
      : ["sh", "-c", cmd];

  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn(argv, {
      cwd: options.cwd,
      env: options.env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
  } catch (err) {
    return {
      exitCode: -1,
      stdout: "",
      stderr: "",
      error: err instanceof Error ? err.message : String(err),
    };
  }

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill();
    } catch {
      // ignore kill race
    }
  }, options.timeoutMs);

  try {
    const stdoutPromise =
      proc.stdout && typeof proc.stdout !== "number"
        ? new Response(proc.stdout).text()
        : Promise.resolve("");
    const stderrPromise =
      proc.stderr && typeof proc.stderr !== "number"
        ? new Response(proc.stderr).text()
        : Promise.resolve("");
    const [stdout, stderr, exitCode] = await Promise.all([
      stdoutPromise,
      stderrPromise,
      proc.exited,
    ]);
    return {
      exitCode: timedOut ? -1 : exitCode,
      stdout: clipOutput(stdout),
      stderr: clipOutput(stderr),
      ...(timedOut
        ? { timedOut: true, error: `Command timed out after ${options.timeoutMs}ms` }
        : {}),
    };
  } catch (err) {
    return {
      exitCode: -1,
      stdout: "",
      stderr: "",
      timedOut,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Manages declarative custom CLI tool manifests under `~/.anna/tools/*.json`:
 * - Safe CRUD with strict path-traversal protection and atomic write-rename
 * - Bounded (`<= 4s`, `windowsHide: true`) `detectCmd` probing & version extraction
 * - Safe aggregated environment variables (`getInjectedEnv`) and compact prompt hints (`getAgentHints`)
 */
export class CustomToolsService {
  private readonly toolsDir: string;
  private readonly execCommand: CustomToolCommandExecutor;
  private readonly detectTimeoutMs: number;
  private readonly applyTimeoutMs: number;
  private readonly now: () => number;
  private readonly warn: (message: string, err?: unknown) => void;
  private readonly statusCache = new Map<string, CustomToolStatusDTO>();

  constructor(options: CustomToolsServiceOptions) {
    this.toolsDir = resolve(options.toolsDir);
    this.execCommand = options.execCommand ?? defaultExecCommand;
    this.detectTimeoutMs = Math.min(
      MAX_DETECT_TIMEOUT_MS,
      Math.max(100, options.detectTimeoutMs ?? DEFAULT_DETECT_TIMEOUT_MS),
    );
    this.applyTimeoutMs = Math.min(60_000, Math.max(500, options.applyTimeoutMs ?? DEFAULT_APPLY_TIMEOUT_MS));
    this.now = options.now ?? (() => Date.now());
    this.warn = options.warn ?? ((msg, err) => console.warn(msg, err ?? ""));
  }

  public getToolsDir(): string {
    return this.toolsDir;
  }

  /**
   * Resolves `~/.anna/tools/<id>.json` with strict validation against path traversal,
   * reserved Windows filenames, and directory escapes.
   */
  public resolveManifestPath(id: string): string {
    if (!isValidCustomToolId(id)) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `Invalid custom tool id '${String(id)}': path traversal and reserved names are forbidden`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
    const expectedName = `${id}.json`;
    const candidate = resolve(this.toolsDir, expectedName);
    if (dirname(candidate) !== this.toolsDir || basename(candidate) !== expectedName) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `Custom tool id '${id}' escaped tools directory`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
    return candidate;
  }

  /**
   * Loads all valid `*.json` manifests directly inside `toolsDir`.
   * Subdirectories (such as `huacnlee-cargo/`), symlinks, and malformed JSON files are safely skipped.
   */
  public loadManifests(): CustomToolManifestDTO[] {
    if (!existsSync(this.toolsDir)) {
      return [];
    }

    let entries;
    try {
      entries = readdirSync(this.toolsDir, { withFileTypes: true });
    } catch (err) {
      this.warn(`[custom-tools] failed to read tools directory ${this.toolsDir}`, err);
      return [];
    }

    const byId = new Map<string, { manifest: CustomToolManifestDTO; exactNameMatch: boolean }>();

    for (const entry of entries) {
      if (!entry.name.toLowerCase().endsWith(".json")) continue;
      if (entry.isDirectory() || entry.isSymbolicLink()) continue;

      const filePath = join(this.toolsDir, entry.name);
      try {
        const st = lstatSync(filePath);
        if (st.isSymbolicLink() || !st.isFile()) continue;
        if (st.size > MAX_MANIFEST_FILE_BYTES) {
          this.warn(`[custom-tools] skipping oversized manifest (${st.size}B): ${entry.name}`);
          continue;
        }
        const rawText = readFileSync(filePath, "utf8");
        const parsed = JSON.parse(rawText) as unknown;
        const validated = validateCustomToolManifest(parsed);
        if (!validated.ok) {
          this.warn(
            `[custom-tools] ignoring invalid manifest ${entry.name}: ${validated.errors.join("; ")}`,
          );
          continue;
        }
        const manifest = validated.manifest;
        const exactNameMatch = entry.name === `${manifest.id}.json`;
        const existing = byId.get(manifest.id);
        if (!existing || (exactNameMatch && !existing.exactNameMatch)) {
          byId.set(manifest.id, { manifest, exactNameMatch });
        }
      } catch (err) {
        this.warn(`[custom-tools] ignoring malformed JSON manifest ${entry.name}`, err);
      }
    }

    return Array.from(byId.values())
      .map((item) => item.manifest)
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  /** Probes a single tool's `detectCmd` (timeout <= 4s, `windowsHide: true`) and updates status cache. */
  public async detectTool(manifest: CustomToolManifestDTO): Promise<CustomToolStatusDTO> {
    const resolvedEnv = resolveCustomToolEnv(manifest);
    const checkedAt = this.now();
    const detectCmd = manifest.detectCmd?.trim();

    if (!detectCmd) {
      const status: CustomToolStatusDTO = {
        id: manifest.id,
        installed: false,
        resolvedEnv,
        lastCheckedAt: checkedAt,
      };
      this.statusCache.set(manifest.id, status);
      return status;
    }

    const childEnv: Record<string, string> = {
      ...(process.env as Record<string, string>),
      ...resolvedEnv,
    };

    const res = await this.execCommand(detectCmd, {
      timeoutMs: this.detectTimeoutMs,
      env: childEnv,
    });

    if (res.exitCode === 0 && !res.timedOut && !res.error) {
      const combined = [res.stdout, res.stderr].filter(Boolean).join("\n");
      const version = extractCustomToolVersion(combined, manifest.versionRegex);
      const status: CustomToolStatusDTO = {
        id: manifest.id,
        installed: true,
        ...(version ? { version } : {}),
        resolvedEnv,
        lastCheckedAt: checkedAt,
      };
      this.statusCache.set(manifest.id, status);
      return status;
    }

    const errorDetail =
      res.error ||
      res.stderr ||
      res.stdout ||
      `Command exited with code ${res.exitCode}`;
    const status: CustomToolStatusDTO = {
      id: manifest.id,
      installed: false,
      resolvedEnv,
      lastCheckedAt: checkedAt,
      error: clipOutput(errorDetail),
    };
    this.statusCache.set(manifest.id, status);
    return status;
  }

  /** Lists all valid custom tools along with their live/cached detection status and `toolsDir`. */
  public async listTools(options?: { refreshDetect?: boolean }): Promise<CustomToolListResultDTO> {
    const manifests = this.loadManifests();
    const activeIds = new Set(manifests.map((m) => m.id));
    for (const cachedId of this.statusCache.keys()) {
      if (!activeIds.has(cachedId)) {
        this.statusCache.delete(cachedId);
      }
    }

    const tools: CustomToolEntryDTO[] = await Promise.all(
      manifests.map(async (manifest) => {
        const cached = this.statusCache.get(manifest.id);
        if (options?.refreshDetect === true || !cached) {
          const status = await this.detectTool(manifest);
          return { manifest, status };
        }
        return {
          manifest,
          status: {
            ...cached,
            resolvedEnv: resolveCustomToolEnv(manifest),
          },
        };
      }),
    );

    return {
      tools,
      toolsDir: this.toolsDir,
    };
  }

  /** Re-runs `detectCmd` for a specific tool id or all registered tools. */
  public async detectTools(id?: string): Promise<CustomToolDetectResultDTO> {
    const manifests = this.loadManifests();
    if (id !== undefined) {
      // Strictly validate id to block traversal even on detect queries.
      this.resolveManifestPath(id);
      const target = manifests.find((m) => m.id === id);
      if (!target) {
        throw new AnnaRpcError(
          "NOT_FOUND",
          `Custom tool not found: ${id}`,
          JSON_RPC_ERRORS.NOT_FOUND,
        );
      }
      const status = await this.detectTool(target);
      return {
        tools: [{ manifest: target, status }],
        statuses: [status],
      };
    }

    const tools: CustomToolEntryDTO[] = await Promise.all(
      manifests.map(async (manifest) => ({
        manifest,
        status: await this.detectTool(manifest),
      })),
    );
    return {
      tools,
      statuses: tools.map((t) => t.status),
    };
  }

  /**
   * Validates and atomically writes `~/.anna/tools/<id>.json` (tmp + rename).
   * Optionally executes `applyCmd` when `enabled === true` and `runApply === true`,
   * and probes `detectCmd` when `detect !== false`.
   */
  public async upsertTool(input: CustomToolUpsertInput): Promise<CustomToolUpsertResultDTO> {
    const rawManifest = "manifest" in input ? input.manifest : input;
    const runApply = input.runApply === true;
    const shouldDetect = input.detect !== false;

    const validated = validateCustomToolManifest(rawManifest);
    if (!validated.ok) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `Invalid custom tool manifest: ${validated.errors.join("; ")}`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }

    const manifest = validated.manifest;
    const filePath = this.resolveManifestPath(manifest.id);

    mkdirSync(this.toolsDir, { recursive: true });
    if (existsSync(filePath)) {
      const st = lstatSync(filePath);
      if (st.isSymbolicLink() || !st.isFile()) {
        throw new AnnaRpcError(
          "INVALID_PARAMS",
          `Refusing to overwrite non-regular file or symlink: ${basename(filePath)}`,
          JSON_RPC_ERRORS.INVALID_PARAMS,
        );
      }
    }

    const tmpPath = join(
      this.toolsDir,
      `.${manifest.id}.json.tmp.${process.pid}.${randomBytes(4).toString("hex")}`,
    );
    try {
      writeFileSync(tmpPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
      renameSync(tmpPath, filePath);
    } catch (err) {
      try {
        if (existsSync(tmpPath)) unlinkSync(tmpPath);
      } catch {
        // ignore temp cleanup failure
      }
      throw err;
    }

    this.statusCache.delete(manifest.id);

    const resolvedEnv = resolveCustomToolEnv(manifest);
    let applyResult: CustomToolApplyResultDTO | undefined;
    if (runApply) {
      const applyCmd = manifest.applyCmd?.trim();
      if (manifest.enabled && applyCmd) {
        const res = await this.execCommand(applyCmd, {
          timeoutMs: this.applyTimeoutMs,
          env: {
            ...(process.env as Record<string, string>),
            ...resolvedEnv,
          },
        });
        applyResult = {
          ran: true,
          ok: res.exitCode === 0 && !res.timedOut && !res.error,
          exitCode: res.exitCode,
          ...(res.stdout ? { stdout: res.stdout } : {}),
          ...(res.stderr ? { stderr: res.stderr } : {}),
          ...(res.error ? { error: res.error } : {}),
        };
      } else {
        applyResult = { ran: false, ok: true };
      }
    }

    const status: CustomToolStatusDTO = shouldDetect
      ? await this.detectTool(manifest)
      : {
          id: manifest.id,
          installed: false,
          resolvedEnv,
        };

    return {
      tool: { manifest, status },
      filePath,
      ...(applyResult ? { applyResult } : {}),
    };
  }

  /** Safely deletes `~/.anna/tools/<id>.json` with strict path-traversal & symlink protection. */
  public deleteTool(id: string): CustomToolDeleteResultDTO {
    const filePath = this.resolveManifestPath(id);
    this.statusCache.delete(id);

    if (!existsSync(filePath)) {
      return { deleted: false, id };
    }

    const st = lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `Refusing to delete non-regular file or symlink: ${basename(filePath)}`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }

    unlinkSync(filePath);
    return { deleted: true, id };
  }

  /**
   * Aggregates resolved environment variables from all `enabled === true` custom tools,
   * strictly excluding protected OS / runtime / ANNA internal security variables.
   */
  public getInjectedEnv(): Record<string, string> {
    const manifests = this.loadManifests();
    const merged: Record<string, string> = {};
    for (const manifest of manifests) {
      if (!manifest.enabled) continue;
      Object.assign(merged, resolveCustomToolEnv(manifest));
    }
    return filterSafeCustomToolEnv(merged);
  }

  /**
   * Returns a compact single-line summary of `agentHint` across all `enabled === true` tools
   * (empty string when none).
   */
  public getAgentHints(): string {
    return buildEnabledToolAgentHints(this.loadManifests());
  }
}
