import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  ChatAttachmentDTO,
  ChatChannel,
  MessageDTO,
  MessageSenderKind,
  MessageTone,
} from "@anna/shared";
import type { AnnaSqlite } from "../sqlite.ts";
import { safeJsonParse, uuidv7 } from "../../utils/id.ts";

const DATA_IMAGE_RE = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i;

function extForMime(mime: string): string {
  const sub = mime.toLowerCase().split("/")[1] ?? "png";
  if (sub === "jpeg") return "jpg";
  if (sub.includes("svg")) return "svg";
  return sub.replace(/[^a-z0-9]/g, "") || "png";
}

function offloadInlineAttachments(
  attachments: ChatAttachmentDTO[] | undefined,
  uploadsDir: string | undefined,
): { attachments: ChatAttachmentDTO[] | undefined; changed: boolean } {
  if (!attachments || attachments.length === 0) {
    return { attachments, changed: false };
  }
  let changed = false;
  const out = attachments.map((att) => {
    const raw = (att as { dataUrl?: unknown }).dataUrl;
    if (typeof raw !== "string" || !DATA_IMAGE_RE.test(raw)) {
      return att;
    }
    const match = DATA_IMAGE_RE.exec(raw);
    if (!match) {
      return att;
    }
    changed = true;
    const mime = match[1]!;
    const b64 = match[2]!.replace(/\s+/g, "");
    let localPath = att.path;
    let sizeBytes = att.sizeBytes;
    if (!localPath && uploadsDir) {
      try {
        const buf = Buffer.from(b64, "base64");
        sizeBytes = buf.byteLength;
        const hash = createHash("sha256").update(buf).digest("hex").slice(0, 20);
        mkdirSync(uploadsDir, { recursive: true });
        const fileName = `inline-${hash}.${extForMime(mime)}`;
        const abs = join(uploadsDir, fileName);
        if (!existsSync(abs)) {
          writeFileSync(abs, buf);
        }
        localPath = abs;
      } catch {
        // best-effort disk offload; still drop bloated inline base64 from SQLite
      }
    }
    const { dataUrl: _drop, ...rest } = att;
    return {
      ...rest,
      mimeType: rest.mimeType || mime,
      ...(localPath ? { path: localPath } : {}),
      ...(sizeBytes !== undefined ? { sizeBytes } : {}),
    };
  });
  return { attachments: out, changed };
}

interface MessageRow {
  id: string;
  seq_id: number;
  channel: ChatChannel;
  project_id: string | null;
  sub_agent_id: string | null;
  meeting_id: string | null;
  sender_kind: MessageSenderKind;
  sender_name: string;
  subtag: string | null;
  tone: MessageTone | null;
  content_md: string;
  review_loc: string | null;
  decision_id: string | null;
  attachments_json: string | null;
  meta_json: string | null;
  created_at: number;
}

export interface CreateMessageInput {
  id?: string;
  seqId: number;
  channel: ChatChannel;
  projectId?: string | null;
  subAgentId?: string | null;
  meetingId?: string | null;
  senderKind: MessageSenderKind;
  senderName: string;
  subtag?: string | null;
  tone?: MessageTone | null;
  contentMd: string;
  reviewLoc?: string | null;
  decisionId?: string | null;
  attachments?: ChatAttachmentDTO[];
  meta?: Record<string, unknown> | null;
}

export class MessageRepo {
  private readonly sqlite: AnnaSqlite;
  private uploadsDir?: string;

  constructor(sqlite: AnnaSqlite, uploadsDir?: string) {
    this.sqlite = sqlite;
    this.uploadsDir = uploadsDir;
  }

  public setUploadsDir(dir: string): void {
    this.uploadsDir = dir;
  }

  private map(row: MessageRow): MessageDTO {
    return {
      id: row.id,
      seqId: row.seq_id,
      channel: row.channel,
      projectId: row.project_id,
      subAgentId: row.sub_agent_id,
      meetingId: row.meeting_id,
      senderKind: row.sender_kind,
      senderName: row.sender_name,
      subtag: row.subtag,
      tone: row.tone,
      contentMd: row.content_md,
      reviewLoc: row.review_loc,
      decisionId: row.decision_id,
      ...(row.attachments_json
        ? { attachments: safeJsonParse<ChatAttachmentDTO[]>(row.attachments_json, []) }
        : {}),
      meta: row.meta_json ? safeJsonParse<Record<string, unknown>>(row.meta_json, {}) : null,
      createdAt: row.created_at,
    };
  }

  public create(input: CreateMessageInput): MessageDTO {
    const id = input.id ?? uuidv7("msg");
    const now = Date.now();
    const { attachments: cleanedAttachments } = offloadInlineAttachments(
      input.attachments,
      this.uploadsDir,
    );
    this.sqlite.db
      .query(
        `INSERT INTO messages (
           id, seq_id, channel, project_id, sub_agent_id, meeting_id,
           sender_kind, sender_name, subtag, tone, content_md,
           review_loc, decision_id, attachments_json, meta_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.seqId,
        input.channel,
        input.projectId ?? null,
        input.subAgentId ?? null,
        input.meetingId ?? null,
        input.senderKind,
        input.senderName,
        input.subtag ?? null,
        input.tone ?? null,
        input.contentMd,
        input.reviewLoc ?? null,
        input.decisionId ?? null,
        cleanedAttachments && cleanedAttachments.length > 0
          ? JSON.stringify(cleanedAttachments)
          : null,
        input.meta ? JSON.stringify(input.meta) : null,
        now,
      );
    const row = this.sqlite.db
      .query("SELECT * FROM messages WHERE id = ?")
      .get(id) as MessageRow;
    return this.map(row);
  }

  /**
   * Losslessly migrates historical inline `data:image/...;base64` blobs out of `messages.attachments_json`
   * onto `uploads/` on disk so legacy SQLite files shrink and stop bloating memory.
   */
  public offloadLegacyInlineAttachments(uploadsDir = this.uploadsDir, batchLimit = 200): number {
    if (!uploadsDir) {
      return 0;
    }
    const rows = this.sqlite.db
      .query(
        `SELECT id, attachments_json FROM messages
         WHERE attachments_json IS NOT NULL
           AND LENGTH(attachments_json) > 4096
           AND attachments_json LIKE '%data:image/%base64,%'
         LIMIT ?`,
      )
      .all(batchLimit) as Array<{ id: string; attachments_json: string }>;
    if (rows.length === 0) {
      return 0;
    }
    let migrated = 0;
    const updateStmt = this.sqlite.db.query("UPDATE messages SET attachments_json = ? WHERE id = ?");
    for (const row of rows) {
      const parsed = safeJsonParse<ChatAttachmentDTO[]>(row.attachments_json, []);
      const { attachments, changed } = offloadInlineAttachments(parsed, uploadsDir);
      if (changed && attachments) {
        updateStmt.run(JSON.stringify(attachments), row.id);
        migrated++;
      }
    }
    return migrated;
  }

  /**
   * Idempotently strips redundant `$.trace` step arrays from legacy `messages.meta_json` rows
   * while preserving compact `traceTurnId`, `traceStepCount`, and `traceToolCount` fields.
   */
  public stripLegacyMetaTraceBatch(batchLimit = 200): number {
    const limit = Math.max(1, Math.min(1000, Math.floor(batchLimit)));
    const rows = this.sqlite.db
      .query(
        `SELECT id, meta_json FROM messages
         WHERE meta_json IS NOT NULL
           AND meta_json LIKE '%"trace"%'
         LIMIT ?`,
      )
      .all(limit) as Array<{ id: string; meta_json: string }>;
    if (rows.length === 0) return 0;

    let cleaned = 0;
    const updateStmt = this.sqlite.db.query("UPDATE messages SET meta_json = ? WHERE id = ?");
    this.sqlite.transaction(() => {
      for (const row of rows) {
        const parsed = safeJsonParse<Record<string, unknown> | null>(row.meta_json, null);
        if (!parsed || !("trace" in parsed)) continue;
        const { trace, ...rest } = parsed;
        if (Array.isArray(trace) && trace.length > 0) {
          if (typeof rest.traceStepCount !== "number") {
            rest.traceStepCount = trace.length;
          }
          if (typeof rest.traceToolCount !== "number") {
            let toolCount = 0;
            for (const item of trace) {
              if (item && typeof item === "object" && (item as { kind?: unknown }).kind === "tool") {
                toolCount += 1;
              }
            }
            rest.traceToolCount = toolCount;
          }
        }
        const nextJson = Object.keys(rest).length > 0 ? JSON.stringify(rest) : null;
        updateStmt.run(nextJson, row.id);
        cleaned += 1;
      }
    });
    return cleaned;
  }

  public listHistory(query: {
    channel: ChatChannel;
    projectId?: string;
    subAgentId?: string;
    meetingId?: string;
    beforeSeqId?: number;
    limit?: number;
  }): { messages: MessageDTO[]; hasMore: boolean } {
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
    const clauses: string[] = ["channel = ?"];
    const params: Array<string | number> = [query.channel];

    if (query.channel === "project" && query.projectId) {
      clauses.push("project_id = ?");
      params.push(query.projectId);
    } else if (query.channel === "sub_agent" && query.subAgentId) {
      clauses.push("sub_agent_id = ?");
      params.push(query.subAgentId);
    } else if (query.channel === "meeting" && query.meetingId) {
      clauses.push("meeting_id = ?");
      params.push(query.meetingId);
    }

    if (query.beforeSeqId !== undefined) {
      clauses.push("seq_id < ?");
      params.push(query.beforeSeqId);
    }

    const rows = this.sqlite.db
      .query(
        `SELECT * FROM messages WHERE ${clauses.join(" AND ")} ORDER BY seq_id DESC LIMIT ?`,
      )
      .all(...params, limit + 1) as MessageRow[];

    const hasMore = rows.length > limit;
    const sliced = hasMore ? rows.slice(0, limit) : rows;
    return {
      messages: sliced.reverse().map((r) => this.map(r)),
      hasMore,
    };
  }

  /**
   * Newest `perProject` project-channel messages of each given project whose sender is one of
   * `senderKinds`, oldest first per project. One indexed `LIMIT` query per project
   * (`idx_messages_channel_feed` prefix); projects without matches are omitted.
   */
  public listRecentByProject(
    projectIds: string[],
    perProject: number,
    senderKinds: MessageSenderKind[],
    options?: { includeHandoffCards?: boolean },
  ): Record<string, MessageDTO[]> {
    const out: Record<string, MessageDTO[]> = {};
    const limit = Math.max(1, Math.min(50, Math.floor(perProject)));
    if (projectIds.length === 0 || senderKinds.length === 0) return out;
    const senderClause = options?.includeHandoffCards
      ? `(sender_kind IN (SELECT value FROM json_each(?)) OR (sender_kind = 'system' AND subtag = 'handoff_delivery'))`
      : `sender_kind IN (SELECT value FROM json_each(?))`;
    const senderKindsJson = JSON.stringify(senderKinds);
    const stmt = this.sqlite.db.query(
      `SELECT * FROM messages
       WHERE channel = 'project' AND project_id = ? AND ${senderClause}
       ORDER BY seq_id DESC LIMIT ?`,
    );
    for (const projectId of projectIds) {
      const rows = stmt.all(projectId, senderKindsJson, limit) as MessageRow[];
      if (rows.length > 0) out[projectId] = rows.reverse().map((r) => this.map(r));
    }
    return out;
  }

  /**
   * Lists messages in a conversation strictly newer than `afterSeqId` (oldest first),
   * used by ContextDistiller for rolling 80k-token distillation.
   */
  public listAfterSeqId(query: {
    channel: ChatChannel;
    projectId?: string | null;
    subAgentId?: string | null;
    afterSeqId: number;
    limit?: number;
  }): MessageDTO[] {
    const limit = Math.min(Math.max(query.limit ?? 200, 1), 500);
    const clauses: string[] = ["channel = ?", "seq_id > ?"];
    const params: Array<string | number> = [query.channel, query.afterSeqId];
    if (query.channel === "project" && query.projectId) {
      clauses.push("project_id = ?");
      params.push(query.projectId);
    } else if (query.channel === "sub_agent" && query.subAgentId) {
      clauses.push("sub_agent_id = ?");
      params.push(query.subAgentId);
    }
    const rows = this.sqlite.db
      .query(
        `SELECT * FROM messages WHERE ${clauses.join(" AND ")} ORDER BY seq_id ASC LIMIT ?`,
      )
      .all(...params, limit) as MessageRow[];
    return rows.map((r) => this.map(r));
  }

  /**
   * Read-only paginated + keyword-searchable thread history query (C-131 `anna_read_thread`).
   * Always returns messages in chronological oldest-first order.
   */
  public readThreadMessages(input: {
    channel: "anna" | "project" | "sub_agent";
    projectId?: string;
    subAgentId?: string;
    beforeSeqId?: number;
    afterSeqId?: number;
    query?: string;
    limit?: number;
  }): {
    messages: MessageDTO[];
    hasMore: boolean;
    oldestSeqId: number | null;
    newestSeqId: number | null;
  } {
    const limit = Math.min(Math.max(Math.floor(input.limit ?? 20), 1), 50);
    const clauses: string[] = ["channel = ?"];
    const params: Array<string | number> = [input.channel];

    if (input.channel === "project" && input.projectId) {
      clauses.push("project_id = ?");
      params.push(input.projectId);
    } else if (input.channel === "sub_agent" && input.subAgentId) {
      clauses.push("sub_agent_id = ?");
      params.push(input.subAgentId);
    }

    if (input.beforeSeqId !== undefined) {
      clauses.push("seq_id < ?");
      params.push(Math.floor(input.beforeSeqId));
    }
    if (input.afterSeqId !== undefined) {
      clauses.push("seq_id > ?");
      params.push(Math.floor(input.afterSeqId));
    }

    const trimmedQuery = input.query?.trim() ?? "";
    if (trimmedQuery.length > 0) {
      const escaped = trimmedQuery.replace(/[\\%_]/g, "\\$&");
      const pattern = `%${escaped}%`;
      clauses.push(
        "(LOWER(content_md) LIKE LOWER(?) ESCAPE '\\' OR LOWER(sender_name) LIKE LOWER(?) ESCAPE '\\' OR LOWER(COALESCE(subtag, '')) LIKE LOWER(?) ESCAPE '\\')",
      );
      params.push(pattern, pattern, pattern);
    }

    const forwardPaging = input.afterSeqId !== undefined && input.beforeSeqId === undefined;
    const orderDir = forwardPaging ? "ASC" : "DESC";
    const rows = this.sqlite.db
      .query(
        `SELECT * FROM messages WHERE ${clauses.join(" AND ")} ORDER BY seq_id ${orderDir} LIMIT ?`,
      )
      .all(...params, limit + 1) as MessageRow[];

    const hasMore = rows.length > limit;
    const sliced = hasMore ? rows.slice(0, limit) : rows;
    const ordered = forwardPaging ? sliced : sliced.reverse();
    const messages = ordered.map((r) => this.map(r));
    return {
      messages,
      hasMore,
      oldestSeqId: messages[0]?.seqId ?? null,
      newestSeqId: messages[messages.length - 1]?.seqId ?? null,
    };
  }

  /**
   * Zero-copy lookup of a Worker's specific (by `seqId`) or latest non-empty assistant reply
   * for `anna_forward_message`.
   */
  public findSubAgentMessageForForward(subAgentId: string, seqId?: number): MessageDTO | null {
    if (typeof seqId === "number" && Number.isFinite(seqId) && seqId > 0) {
      const row = this.sqlite.db
        .query(
          `SELECT * FROM messages
           WHERE channel = 'sub_agent' AND sub_agent_id = ? AND seq_id = ?
           LIMIT 1`,
        )
        .get(subAgentId, Math.floor(seqId)) as MessageRow | null;
      return row ? this.map(row) : null;
    }
    const row = this.sqlite.db
      .query(
        `SELECT * FROM messages
         WHERE channel = 'sub_agent'
           AND sub_agent_id = ?
           AND sender_kind = 'worker'
           AND TRIM(content_md) <> ''
         ORDER BY seq_id DESC
         LIMIT 1`,
      )
      .get(subAgentId) as MessageRow | null;
    return row ? this.map(row) : null;
  }
}
