/**
 * Wave 3 O-P1-2: On-demand External CLI Session Scanner & Importer.
 *
 * Scans local session directories for Codex / OpenCode / Antigravity on demand (ZERO background
 * watchers, NEVER reads or touches OAuth credentials) and deduplicates against existing ANNA
 * Workers so users can import an in-progress terminal session as a `direct` warm slot in one click.
 */
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { CliDriverId, ExternalCliSessionCandidateDTO } from "@anna/shared";

/** P1-12: Strict externalSid validation blocking leading `-` CLI flag injection, path traversal (`..`, `/`, `\`) & shell metachars. */
export function isValidExternalSessionId(sid: string): boolean {
  const trimmed = sid.trim();
  if (!trimmed || trimmed.startsWith("-") || trimmed.includes("..") || trimmed.includes("/") || trimmed.includes("\\")) {
    return false;
  }
  return /^[A-Za-z0-9._:@-]{4,160}$/.test(trimmed);
}

function readCodexSessionMeta(filePath: string): { id?: string; cwd?: string } {
  try {
    const fd = openSync(filePath, "r");
    try {
      const buf = Buffer.allocUnsafe(2048);
      const n = readSync(fd, buf, 0, 2048, 0);
      const firstLine = buf.subarray(0, n).toString("utf8").split(/\r?\n/)[0]?.trim();
      if (!firstLine) return {};
      const parsed = JSON.parse(firstLine) as {
        type?: string;
        payload?: { id?: string; cwd?: string };
        id?: string;
        cwd?: string;
      };
      const id =
        typeof parsed?.payload?.id === "string"
          ? parsed.payload.id.trim()
          : typeof parsed?.id === "string"
            ? parsed.id.trim()
            : undefined;
      const cwd =
        typeof parsed?.payload?.cwd === "string"
          ? parsed.payload.cwd.trim()
          : typeof parsed?.cwd === "string"
            ? parsed.cwd.trim()
            : undefined;
      return { id, cwd };
    } finally {
      closeSync(fd);
    }
  } catch {
    return {};
  }
}

function collectCodexJsonlFiles(
  rootDir: string,
  maxDepth = 3,
): Array<{ name: string; fullPath: string; mtimeMs: number }> {
  const out: Array<{ name: string; fullPath: string; mtimeMs: number }> = [];
  const walk = (dir: string, depth: number) => {
    for (const entry of safeReadDir(dir)) {
      if (!entry.isDir && entry.name.endsWith(".jsonl")) {
        out.push({ name: entry.name, fullPath: entry.fullPath, mtimeMs: entry.mtimeMs });
      } else if (entry.isDir && depth < maxDepth && !entry.name.startsWith(".")) {
        walk(entry.fullPath, depth + 1);
      }
    }
  };
  walk(rootDir, 0);
  return out;
}

export interface ExternalSessionScanOptions {
  homeDir?: string;
  cliDriver?: CliDriverId;
  existingExternalSids?: ReadonlySet<string>;
  limit?: number;
}

function safeReadDir(dir: string): Array<{ name: string; fullPath: string; mtimeMs: number; isDir: boolean }> {
  if (!existsSync(dir)) return [];
  try {
    const out: Array<{ name: string; fullPath: string; mtimeMs: number; isDir: boolean }> = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name);
      try {
        const st = statSync(fullPath);
        out.push({
          name: entry.name,
          fullPath,
          mtimeMs: st.mtimeMs,
          isDir: entry.isDirectory(),
        });
      } catch {
        // skip unreadable entry
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function scanExternalCliSessions(
  options?: ExternalSessionScanOptions,
): ExternalCliSessionCandidateDTO[] {
  const home = options?.homeDir || homedir();
  const existing = options?.existingExternalSids ?? new Set<string>();
  const filterCli = options?.cliDriver;
  const limit = Math.max(1, Math.min(100, options?.limit ?? 30));
  const candidates: ExternalCliSessionCandidateDTO[] = [];

  // 1. Antigravity (`~/.gemini/antigravity-cli/brain/<conversation-id>`)
  if (!filterCli || filterCli === "antigravity") {
    const agyBrainDir = join(home, ".gemini", "antigravity-cli", "brain");
    for (const entry of safeReadDir(agyBrainDir)) {
      if (!entry.isDir) continue;
      const sid = entry.name.trim();
      if (!sid || sid.startsWith(".")) continue;
      candidates.push({
        externalSid: sid,
        cliDriver: "antigravity",
        title: `Antigravity 会话 ${sid.slice(0, 8)}`,
        cwd: null,
        sourcePath: entry.fullPath,
        updatedAt: Math.floor(entry.mtimeMs),
        alreadyImported: existing.has(sid),
      });
    }
  }

  // 2. Codex (`~/.codex/sessions/<id>.jsonl` or nested `YYYY/MM/DD/rollout-*.jsonl` up to depth 3)
  if (!filterCli || filterCli === "codex") {
    const codexRoot = join(home, ".codex", "sessions");
    for (const file of collectCodexJsonlFiles(codexRoot, 3)) {
      const meta = readCodexSessionMeta(file.fullPath);
      const sid = meta.id && isValidExternalSessionId(meta.id) ? meta.id : basename(file.name, ".jsonl");
      if (!isValidExternalSessionId(sid)) continue;
      candidates.push({
        externalSid: sid,
        cliDriver: "codex",
        title: `Codex 会话 ${sid.slice(0, 12)}`,
        cwd: meta.cwd ?? null,
        sourcePath: file.fullPath,
        updatedAt: Math.floor(file.mtimeMs),
        alreadyImported: existing.has(sid),
      });
    }
  }

  // 3. OpenCode (`~/.local/share/opencode/storage/session` or `~/.opencode/sessions`)
  if (!filterCli || filterCli === "opencode") {
    const openCodeDirs = [
      join(home, ".local", "share", "opencode", "storage", "session"),
      join(home, ".opencode", "sessions"),
    ];
    for (const dir of openCodeDirs) {
      for (const entry of safeReadDir(dir)) {
        const sid = entry.name.replace(/\.json$/i, "").trim();
        if (!sid || sid.startsWith(".")) continue;
        candidates.push({
          externalSid: sid,
          cliDriver: "opencode",
          title: `OpenCode 会话 ${sid.slice(0, 12)}`,
          cwd: null,
          sourcePath: entry.fullPath,
          updatedAt: Math.floor(entry.mtimeMs),
          alreadyImported: existing.has(sid),
        });
      }
    }
  }

  // Deduplicate by (cliDriver, externalSid) keeping newest updatedAt
  const dedup = new Map<string, ExternalCliSessionCandidateDTO>();
  for (const item of candidates) {
    const key = `${item.cliDriver}:${item.externalSid}`;
    const prev = dedup.get(key);
    if (!prev || item.updatedAt > prev.updatedAt) {
      dedup.set(key, item);
    }
  }

  return [...dedup.values()]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, limit);
}
