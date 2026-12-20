import type { BotGroupDTO, BotKind } from "@anna/shared";
import type { AnnaSqlite } from "../sqlite.ts";
import { uuidv7 } from "../../utils/id.ts";

interface BotGroupRow {
  id: string;
  name: string;
  kind: BotKind;
  sort_order: number;
  collapsed: number;
  created_at: number;
}

export class BotGroupRepo {
  private readonly sqlite: AnnaSqlite;

  constructor(sqlite: AnnaSqlite) {
    this.sqlite = sqlite;
  }

  private map(row: BotGroupRow): BotGroupDTO {
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      sortOrder: row.sort_order,
      collapsed: row.collapsed === 1,
      createdAt: row.created_at,
    };
  }

  public list(): BotGroupDTO[] {
    const rows = this.sqlite.db
      .query("SELECT * FROM bot_groups ORDER BY sort_order ASC, created_at ASC")
      .all() as BotGroupRow[];
    return rows.map((r) => this.map(r));
  }

  public getById(id: string): BotGroupDTO | null {
    const row = this.sqlite.db
      .query("SELECT * FROM bot_groups WHERE id = ?")
      .get(id) as BotGroupRow | null;
    return row ? this.map(row) : null;
  }

  public create(input: {
    id?: string;
    name: string;
    kind?: BotKind;
    collapsed?: boolean;
  }): BotGroupDTO {
    const id = input.id ?? uuidv7("grp");
    const maxRow = this.sqlite.db
      .query("SELECT COALESCE(MAX(sort_order), -1) as m FROM bot_groups")
      .get() as { m: number };
    const now = Date.now();
    this.sqlite.db
      .query(
        "INSERT INTO bot_groups (id, name, kind, sort_order, collapsed, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(id, input.name, input.kind ?? "dev", maxRow.m + 1, input.collapsed ? 1 : 0, now);
    return this.getById(id)!;
  }

  public rename(groupId: string, name: string): BotGroupDTO | null {
    const res = this.sqlite.db
      .query("UPDATE bot_groups SET name = ? WHERE id = ?")
      .run(name, groupId);
    if (res.changes === 0) return null;
    return this.getById(groupId);
  }

  public update(
    groupId: string,
    patch: { name?: string; collapsed?: boolean; sortOrder?: number },
  ): BotGroupDTO | null {
    const current = this.getById(groupId);
    if (!current) return null;
    this.sqlite.db
      .query(
        "UPDATE bot_groups SET name = ?, collapsed = ?, sort_order = ? WHERE id = ?",
      )
      .run(
        patch.name !== undefined ? patch.name : current.name,
        patch.collapsed !== undefined ? (patch.collapsed ? 1 : 0) : current.collapsed ? 1 : 0,
        patch.sortOrder !== undefined ? patch.sortOrder : current.sortOrder,
        groupId,
      );
    return this.getById(groupId);
  }

  public delete(groupId: string): boolean {
    const res = this.sqlite.db.query("DELETE FROM bot_groups WHERE id = ?").run(groupId);
    return res.changes > 0;
  }
}
