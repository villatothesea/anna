import type { DurableObjectState, RelayWorkerEnv } from "./cf-types.ts";

export interface StoredPairingOffer {
  code: string;
  hostId: string;
  hostName: string;
  hostPubKey: string;
  expiresAt: number;
  createdAt: number;
}

const MAX_PAIRING_TTL_MS = 10 * 60 * 1000; // cap at 10 minutes
const DEFAULT_PAIRING_TTL_MS = 5 * 60 * 1000; // 5 minutes

/**
 * SQLite-backed Durable Object storing temporary 6-digit pairing codes (TTL 5m, one-time use).
 * Compatible with Cloudflare Workers Free Plan (`new_sqlite_classes`).
 */
export class PairingRegistry {
  private readonly ctx: DurableObjectState;
  private initialized = false;

  constructor(ctx: DurableObjectState, _env: RelayWorkerEnv) {
    this.ctx = ctx;
  }

  private ensureSchema(): void {
    if (this.initialized) return;
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS pairing_codes (
        code TEXT PRIMARY KEY,
        host_id TEXT NOT NULL,
        host_name TEXT NOT NULL,
        host_pub_key TEXT NOT NULL DEFAULT '',
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_pairing_expires_at ON pairing_codes(expires_at);
      CREATE INDEX IF NOT EXISTS idx_pairing_host_id ON pairing_codes(host_id);
    `);
    this.initialized = true;
  }

  private pruneExpired(now: number): void {
    this.ctx.storage.sql.exec("DELETE FROM pairing_codes WHERE expires_at <= ?", now);
  }

  public async fetch(request: Request): Promise<Response> {
    this.ensureSchema();
    const url = new URL(request.url);
    const now = Date.now();
    this.pruneExpired(now);

    if (request.method === "POST" && url.pathname === "/internal/register") {
      let body: {
        code?: string;
        hostId?: string;
        hostName?: string;
        hostPubKey?: string;
        expiresAt?: number;
      };
      try {
        body = (await request.json()) as typeof body;
      } catch {
        return Response.json({ error: "Invalid JSON body" }, { status: 400 });
      }

      const code = (body.code ?? "").trim();
      const hostId = (body.hostId ?? "").trim();
      const hostName = (body.hostName ?? "").trim() || hostId;
      const hostPubKey = (body.hostPubKey ?? "").trim();
      if (!code || !hostId) {
        return Response.json({ error: "code and hostId are required" }, { status: 400 });
      }

      const rawExpiresAt =
        typeof body.expiresAt === "number" && Number.isFinite(body.expiresAt)
          ? body.expiresAt
          : now + DEFAULT_PAIRING_TTL_MS;
      const expiresAt = Math.min(Math.max(rawExpiresAt, now + 5_000), now + MAX_PAIRING_TTL_MS);

      this.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO pairing_codes (code, host_id, host_name, host_pub_key, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        code,
        hostId,
        hostName,
        hostPubKey,
        expiresAt,
        now,
      );

      return Response.json({ ok: true, code, hostId, expiresAt }, { status: 200 });
    }

    if (request.method === "POST" && url.pathname === "/internal/resolve") {
      let body: { code?: string; consume?: boolean };
      try {
        body = (await request.json()) as typeof body;
      } catch {
        return Response.json({ error: "Invalid JSON body" }, { status: 400 });
      }

      const code = (body.code ?? "").trim();
      if (!code) {
        return Response.json({ error: "code is required" }, { status: 400 });
      }

      const rows = this.ctx.storage.sql
        .exec<{
          code: string;
          host_id: string;
          host_name: string;
          host_pub_key: string;
          expires_at: number;
          created_at: number;
        }>(
          "SELECT code, host_id, host_name, host_pub_key, expires_at, created_at FROM pairing_codes WHERE code = ? AND expires_at > ?",
          code,
          now,
        )
        .toArray();

      const row = rows[0];
      if (!row) {
        return Response.json({ error: "Invalid or expired pairing code" }, { status: 404 });
      }

      if (body.consume) {
        this.ctx.storage.sql.exec("DELETE FROM pairing_codes WHERE code = ?", code);
      }

      const offer: StoredPairingOffer = {
        code: row.code,
        hostId: row.host_id,
        hostName: row.host_name,
        hostPubKey: row.host_pub_key,
        expiresAt: row.expires_at,
        createdAt: row.created_at,
      };
      return Response.json({ ok: true, offer }, { status: 200 });
    }

    if (request.method === "POST" && url.pathname === "/internal/revoke") {
      let body: { code?: string; hostId?: string };
      try {
        body = (await request.json()) as typeof body;
      } catch {
        return Response.json({ error: "Invalid JSON body" }, { status: 400 });
      }
      if (body.code) {
        this.ctx.storage.sql.exec("DELETE FROM pairing_codes WHERE code = ?", body.code.trim());
      } else if (body.hostId) {
        this.ctx.storage.sql.exec("DELETE FROM pairing_codes WHERE host_id = ?", body.hostId.trim());
      }
      return Response.json({ ok: true }, { status: 200 });
    }

    return new Response("Not Found", { status: 404 });
  }
}
