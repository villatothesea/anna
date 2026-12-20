import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inflateSync } from "node:zlib";
import { snapshotAndSanitizeDevDb } from "../../../scripts/snapshot-dev-db.ts";
import { EventJournal } from "../src/db/event-journal.ts";
import { AnnaSqlite } from "../src/db/sqlite.ts";
import { UpdateService } from "../src/orchestrator/update-service.ts";

const EXPECTED_ICO_SIZES = [16, 20, 24, 28, 30, 32, 36, 40, 42, 48, 56, 64, 128, 256];

interface ParsedIcoFrame {
  width: number;
  height: number;
  bytes: Buffer;
}

function parseIcoFrames(icoPath: string): ParsedIcoFrame[] {
  const buf = readFileSync(icoPath);
  expect(buf.readUInt16LE(0)).toBe(0); // reserved
  expect(buf.readUInt16LE(2)).toBe(1); // type = ICO
  const count = buf.readUInt16LE(4);
  const frames: ParsedIcoFrame[] = [];
  for (let i = 0; i < count; i++) {
    const off = 6 + i * 16;
    const w = buf[off]! === 0 ? 256 : buf[off]!;
    const h = buf[off + 1]! === 0 ? 256 : buf[off + 1]!;
    const size = buf.readUInt32LE(off + 8);
    const imgOff = buf.readUInt32LE(off + 12);
    const slice = buf.subarray(imgOff, imgOff + size);
    // Verify PNG magic signature
    expect(slice[0]).toBe(0x89);
    expect(slice[1]).toBe(0x50);
    expect(slice[2]).toBe(0x4e);
    expect(slice[3]).toBe(0x47);
    frames.push({ width: w, height: h, bytes: slice });
  }
  return frames;
}

/** Minimal PNG RGBA decoder (handles standard 8-bit truecolor+alpha PNGs from GDI+/C#). */
function decodePngAlphaMax(pngBytes: Buffer): {
  width: number;
  height: number;
  maxAlpha: number;
  opaqueCount: number;
  transparentCount: number;
  lightTileCount: number;
  darkGlyphCount: number;
  topLeft: { r: number; g: number; b: number; a: number };
  topCenter: { r: number; g: number; b: number; a: number };
  leftCenter: { r: number; g: number; b: number; a: number };
} {
  let pos = 8; // skip PNG signature
  let width = 0;
  let height = 0;
  const idatChunks: Buffer[] = [];
  while (pos + 8 <= pngBytes.length) {
    const len = pngBytes.readUInt32BE(pos);
    const type = pngBytes.subarray(pos + 4, pos + 8).toString("ascii");
    const data = pngBytes.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
    } else if (type === "IDAT") {
      idatChunks.push(data);
    } else if (type === "IEND") {
      break;
    }
    pos += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idatChunks));
  const bpp = 4;
  const stride = width * bpp;
  const recon = Buffer.alloc(height * stride);

  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
  };

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const rowStart = y * (stride + 1) + 1;
    const outRow = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[rowStart + x]!;
      const left = x >= bpp ? recon[outRow + x - bpp]! : 0;
      const up = y > 0 ? recon[outRow - stride + x]! : 0;
      const upLeft = y > 0 && x >= bpp ? recon[outRow - stride + x - bpp]! : 0;
      let cur = val;
      if (filter === 1) cur = (val + left) & 0xff;
      else if (filter === 2) cur = (val + up) & 0xff;
      else if (filter === 3) cur = (val + Math.floor((left + up) / 2)) & 0xff;
      else if (filter === 4) cur = (val + paeth(left, up, upLeft)) & 0xff;
      recon[outRow + x] = cur;
    }
  }

  let maxAlpha = 0;
  let opaqueCount = 0;
  let transparentCount = 0;
  let lightTileCount = 0;
  let darkGlyphCount = 0;
  for (let i = 0; i < recon.length; i += 4) {
    const r = recon[i]!;
    const g = recon[i + 1]!;
    const b = recon[i + 2]!;
    const a = recon[i + 3]!;
    if (a > maxAlpha) maxAlpha = a;
    if (a === 255) opaqueCount += 1;
    if (a < 16) transparentCount += 1;
    if (a === 255 && r >= 0xe2 && g >= 0xe5 && b >= 0xea) lightTileCount += 1;
    if (a === 255 && r <= 0x40 && g <= 0x46 && b <= 0x52) darkGlyphCount += 1;
  }
  const pixelAt = (x: number, y: number) => {
    const off = (y * width + x) * 4;
    return { r: recon[off]!, g: recon[off + 1]!, b: recon[off + 2]!, a: recon[off + 3]! };
  };
  const topLeft = pixelAt(0, 0);
  const topCenter = pixelAt(Math.floor(width / 2), 1);
  const leftCenter = pixelAt(1, Math.floor(height / 2));
  return {
    width,
    height,
    maxAlpha,
    opaqueCount,
    transparentCount,
    lightTileCount,
    darkGlyphCount,
    topLeft,
    topCenter,
    leftCenter,
  };
}

describe("T39: DEV Read-Only WAL Snapshot Isolation, DEV Update Guard & 14-Frame HD ICO Verification", () => {
  test("T39.1: snapshotAndSanitizeDevDb performs zero-write WAL snapshot & 7-step sanitization without touching prod DB", () => {
    const tmp = mkdtempSync(join(tmpdir(), "anna-t39-snap-"));
    try {
      const prodDbPath = join(tmp, "prod", "anna.sqlite");
      const devDbPath = join(tmp, "dev", "anna.sqlite");
      const prodSqlite = new AnnaSqlite(prodDbPath);

      const now = Date.now();
      // Seed active production state including WAL writes
      prodSqlite.db.exec(
        `UPDATE system_state SET anna_status = 'running', anna_external_sid = 'prod-anna-sid', breaker_active = 1;`,
      );
      prodSqlite.db
        .query(
          `INSERT INTO projects (id, name, slug, root_path, default_branch, integration_branch, color, orchestrator_cli, orchestrator_external_sid, orchestrator_status, next_port_index, status, created_at, updated_at)
           VALUES ('proj-1', 'ProdApp', 'prodapp', 'C:/repo', 'main', 'main', '#88C0D0', 'claude', 'prod-cap-sid', 'running', 10, 'active', ?, ?)`,
        )
        .run(now, now);
      prodSqlite.db
        .query(
          `INSERT INTO messages (id, seq_id, channel, project_id, sender_kind, sender_name, content_md, created_at)
           VALUES ('msg-1', 1, 'project', 'proj-1', 'human', 'YOU', '保留历史对话', ?)`,
        )
        .run(now);
      prodSqlite.db
        .query(
          `INSERT INTO sub_agents (id, project_id, code, role, role_label, task_title, task_spec_md, worktree_path, branch, base_commit, port_offset, cli_driver, external_sid, pid, status, takeover_active, merged, raw_log_path, last_heartbeat_at, created_at, updated_at)
           VALUES
             ('sa-run', 'proj-1', 'W1', 'WORKER', '开发', 't1', 's1', 'C:/repo/.worktrees/w1', 'wt/w1', 'abc', 100, 'claude', 'sid-w1', 99999, 'running', 1, 0, 'l1', ?, ?, ?),
             ('sa-gc-merged', 'proj-1', 'W2', 'WORKER', '开发', 't2', 's2', 'C:/repo/.worktrees/w2', 'wt/w2', 'abc', 200, 'claude', 'sid-w2', 88888, 'pending_gc', 0, 1, 'l2', ?, ?, ?),
             ('sa-gc-disc', 'proj-1', 'W3', 'WORKER', '开发', 't3', 's3', 'C:/repo/.worktrees/w3', 'wt/w3', 'abc', 300, 'claude', 'sid-w3', 77777, 'pending_gc', 0, 0, 'l3', ?, ?, ?)`,
        )
        .run(now, now, now, now, now, now, now, now, now);
      prodSqlite.db
        .query(
          `INSERT INTO recovery_tasks (conversation_key, channel, project_id, original_prompt, reason, status, created_at, updated_at)
           VALUES ('project:proj-1', 'project', 'proj-1', 'resume me', 'running', 'active', ?, ?)`,
        )
        .run(now, now);
      prodSqlite.db
        .query(
          `INSERT INTO chat_queue (id, conversation_key, channel, project_id, text, mode, ord, created_at)
           VALUES ('q-1', 'project:proj-1', 'project', 'proj-1', 'queued msg', 'queue', 1, ?)`,
        )
        .run(now);
      prodSqlite.db
        .query(
          `INSERT INTO agent_turns (turn_id, scope_kind, scope_id, scope_name, project_id, cli, status, started_at)
           VALUES ('turn-1', 'bot', 'proj-1', 'ProdApp', 'proj-1', 'claude', 'running', ?)`,
        )
        .run(now);
      prodSqlite.db
        .query(
          `INSERT INTO schedules (id, name, target_kind, project_id, trigger_kind, interval_minutes, prompt, enabled, created_at)
           VALUES ('sch-1', 'Heartbeat', 'project', 'proj-1', 'interval', 15, 'check', 1, ?)`,
        )
        .run(now);
      prodSqlite.db
        .query(
          `INSERT INTO hooks (id, scope, project_id, name, event, action_type, target_value, enabled, created_at)
           VALUES ('hk-1', 'project', 'proj-1', 'Notify', 'subagent.done', 'notify', 'done', 1, ?)`,
        )
        .run(now);

      // Keep prodSqlite OPEN in WAL mode while snapshotting (simulates live running production ANNA!)
      const prodStatBefore = statSync(prodDbPath);
      const res = snapshotAndSanitizeDevDb({ prodDbPath, devDbPath });
      expect(res.copied).toBe(true);

      // Assert prod DB was NOT mutated
      const prodStatAfter = statSync(prodDbPath);
      expect(prodStatAfter.mtimeMs).toBe(prodStatBefore.mtimeMs);
      const prodRecCount = (prodSqlite.db.query("SELECT COUNT(*) AS c FROM recovery_tasks").get() as { c: number }).c;
      expect(prodRecCount).toBe(1);

      // Inspect sanitized DEV DB
      const devDb = new Database(devDbPath, { readonly: true });
      try {
        const sys = devDb.query("SELECT anna_status, anna_external_sid, breaker_active FROM system_state").get() as {
          anna_status: string;
          anna_external_sid: string | null;
          breaker_active: number;
        };
        expect(sys).toEqual({ anna_status: "idle", anna_external_sid: null, breaker_active: 0 });

        const proj = devDb
          .query("SELECT name, orchestrator_status, orchestrator_external_sid, next_port_index FROM projects WHERE id = 'proj-1'")
          .get() as { name: string; orchestrator_status: string; orchestrator_external_sid: string | null; next_port_index: number };
        expect(proj).toEqual({
          name: "ProdApp",
          orchestrator_status: "idle",
          orchestrator_external_sid: null,
          next_port_index: 60,
        });

        // History preserved!
        const msg = devDb.query("SELECT content_md FROM messages WHERE id = 'msg-1'").get() as { content_md: string };
        expect(msg.content_md).toBe("保留历史对话");

        // Recovery & chat_queue cleared!
        expect((devDb.query("SELECT COUNT(*) AS c FROM recovery_tasks").get() as { c: number }).c).toBe(0);
        expect((devDb.query("SELECT COUNT(*) AS c FROM chat_queue").get() as { c: number }).c).toBe(0);

        // Sub-agents sanitized!
        const saRows = devDb.query("SELECT id, status, pid, external_sid, takeover_active FROM sub_agents ORDER BY id").all() as Array<{
          id: string;
          status: string;
          pid: number | null;
          external_sid: string | null;
          takeover_active: number;
        }>;
        expect(saRows).toEqual([
          { id: "sa-gc-disc", status: "discarded", pid: null, external_sid: null, takeover_active: 0 },
          { id: "sa-gc-merged", status: "ok", pid: null, external_sid: null, takeover_active: 0 },
          { id: "sa-run", status: "waiting", pid: null, external_sid: null, takeover_active: 0 },
        ]);

        // Running turns aborted, schedules & hooks paused
        const turn = devDb.query("SELECT status, ended_at FROM agent_turns WHERE turn_id = 'turn-1'").get() as {
          status: string;
          ended_at: number | null;
        };
        expect(turn.status).toBe("aborted");
        expect(turn.ended_at).not.toBeNull();
        expect((devDb.query("SELECT enabled FROM schedules WHERE id = 'sch-1'").get() as { enabled: number }).enabled).toBe(0);
        expect((devDb.query("SELECT enabled FROM hooks WHERE id = 'hk-1'").get() as { enabled: number }).enabled).toBe(0);
      } finally {
        devDb.close();
      }
      prodSqlite.close();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("T39.2: ANNA_DEV_MODE=1 disables UpdateService self-update (supported=false, triggerUpdate throws)", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "anna-t39-upd-"));
    const prevDev = process.env.ANNA_DEV_MODE;
    try {
      const dbPath = join(tmp, "anna.sqlite");
      const metaPath = join(tmp, "build-meta.json");
      writeFileSync(
        metaPath,
        JSON.stringify({ buildCommit: "abc1234", builtAt: "2026-01-01T00:00:00Z", sourceRepoPath: tmp, installDir: tmp }),
        "utf8",
      );
      const sqlite = new AnnaSqlite(dbPath);
      const journal = new EventJournal(sqlite);
      const svc = new UpdateService({ journal, buildMetaPath: metaPath });

      process.env.ANNA_DEV_MODE = "1";
      const status = await svc.checkStatus(false);
      expect(status.supported).toBe(false);
      expect(status.available).toBe(false);
      expect(() => svc.triggerUpdate()).toThrow(/DEV mode/i);
      sqlite.close();
    } finally {
      if (prevDev === undefined) delete process.env.ANNA_DEV_MODE;
      else process.env.ANNA_DEV_MODE = prevDev;
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("T39.3: assets/anna-icon.ico and assets/anna-dev-icon.ico contain exact 14 Nord Light (#ECEFF4) PNG frames with crisp stems across Task Manager & Taskbar sizes", () => {
    const repoRoot = resolve(import.meta.dir, "../../..");
    const prodIco = join(repoRoot, "assets", "anna-icon.ico");
    const devIco = join(repoRoot, "assets", "anna-dev-icon.ico");

    for (const icoPath of [prodIco, devIco]) {
      const frames = parseIcoFrames(icoPath);
      expect(frames.length).toBe(14);
      expect(frames.map((f) => f.width)).toEqual(EXPECTED_ICO_SIZES);
      expect(frames.map((f) => f.height)).toEqual(EXPECTED_ICO_SIZES);

      // Verify Task Manager (16/24/32/48), Taskbar (30/36), and high-res (256) frames all have
      // a rounded Nord Light (#ECEFF4) background tile (transparent outer corners, opaque light interior)
      // + crisp dark (#2E3440) glyph pixels
      for (const targetSize of [16, 24, 30, 32, 36, 48, 256]) {
        const frame = frames.find((f) => f.width === targetSize)!;
        const decoded = decodePngAlphaMax(frame.bytes);
        expect(decoded.width).toBe(targetSize);
        expect(decoded.height).toBe(targetSize);
        expect(decoded.maxAlpha).toBe(255);
        expect(decoded.topLeft.a).toBeLessThan(32);
        expect(decoded.topCenter).toEqual({ r: 0xec, g: 0xef, b: 0xf4, a: 255 });
        expect(decoded.leftCenter).toEqual({ r: 0xec, g: 0xef, b: 0xf4, a: 255 });
        expect(decoded.transparentCount).toBeGreaterThanOrEqual(4);
        expect(decoded.opaqueCount).toBeGreaterThan(targetSize * targetSize * 0.85);
        expect(decoded.lightTileCount).toBeGreaterThan(targetSize * 2);
        expect(decoded.darkGlyphCount).toBeGreaterThan(targetSize * 2);
      }
    }
  });

  if (process.platform === "win32") {
    test("T39.4: win-icon-tools embeds standard 32-bit DIB (<=64px) + PNG (>=128px) PE resources and upgrade/rollback refresh Windows Shell icon cache", () => {
      const repoRoot = resolve(import.meta.dir, "../../..");
      const winIconTools = join(repoRoot, "scripts", "lib", "win-icon-tools.ps1");
      const prodIco = join(repoRoot, "assets", "anna-icon.ico");
      const devIco = join(repoRoot, "assets", "anna-dev-icon.ico");
      const upgradeScript = readFileSync(join(repoRoot, "scripts", "upgrade-portable.ps1"), "utf8");
      const rollbackScript = readFileSync(join(repoRoot, "scripts", "rollback-portable.ps1"), "utf8");
      expect(upgradeScript).toContain("Refresh-WindowsShellIconCache");
      expect(rollbackScript).toContain("Refresh-WindowsShellIconCache");

      const tmp = mkdtempSync(join(tmpdir(), "anna-t39-pe-icon-"));
      try {
        const stubSource = join(process.env.SystemRoot || "C:\\Windows", "System32", "where.exe");
        const prodExe = join(tmp, "ANNA-stub.exe");
        const devExe = join(tmp, "ANNA-DEV-stub.exe");
        writeFileSync(prodExe, readFileSync(stubSource));
        writeFileSync(devExe, readFileSync(stubSource));

        const psCmd = [
          `$ErrorActionPreference = 'Stop'`,
          `. '${winIconTools.replace(/'/g, "''")}'`,
          `Embed-WindowsIcon -ExePath '${prodExe.replace(/'/g, "''")}' -IcoPath '${prodIco.replace(/'/g, "''")}'`,
          `$m1 = Assert-EmbeddedWindowsIcon -ExePath '${prodExe.replace(/'/g, "''")}'`,
          `Write-Host "PROD:$m1"`,
          `Embed-WindowsIcon -ExePath '${devExe.replace(/'/g, "''")}' -IcoPath '${devIco.replace(/'/g, "''")}'`,
          `$m2 = Assert-EmbeddedWindowsIcon -ExePath '${devExe.replace(/'/g, "''")}'`,
          `Write-Host "DEV:$m2"`,
        ].join("; ");

        const res = Bun.spawnSync(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", psCmd]);
        const stdout = res.stdout.toString("utf8");
        const stderr = res.stderr.toString("utf8");
        expect(res.exitCode, `stderr=${stderr}\nstdout=${stdout}`).toBe(0);
        expect(stdout).toContain("PROD:verified 14 frames (12 DIB <=64px, 2 PNG >=128px; LoadImageW + PrivateExtractIconsW OK)");
        expect(stdout).toContain("DEV:verified 14 frames (12 DIB <=64px, 2 PNG >=128px; LoadImageW + PrivateExtractIconsW OK)");
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    });
  }
});
