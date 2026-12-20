import type { AnnotationStatus, DiffAnnotationDTO } from "@anna/shared";
import type { AnnaSqlite } from "../sqlite.ts";
import { uuidv7 } from "../../utils/id.ts";

interface DiffAnnotationRow {
  id: string;
  project_id: string;
  sub_agent_id: string;
  file_path: string;
  hunk_header: string | null;
  line_index: number;
  old_line: number | null;
  new_line: number | null;
  code_snippet: string;
  comment_text: string;
  status: AnnotationStatus;
  created_at: number;
  fixed_at: number | null;
}

export class AnnotationRepo {
  private readonly sqlite: AnnaSqlite;

  constructor(sqlite: AnnaSqlite) {
    this.sqlite = sqlite;
  }

  private map(row: DiffAnnotationRow): DiffAnnotationDTO {
    return {
      id: row.id,
      projectId: row.project_id,
      subAgentId: row.sub_agent_id,
      filePath: row.file_path,
      hunkHeader: row.hunk_header,
      lineIndex: row.line_index,
      oldLine: row.old_line,
      newLine: row.new_line,
      codeSnippet: row.code_snippet,
      commentText: row.comment_text,
      status: row.status,
      createdAt: row.created_at,
      fixedAt: row.fixed_at,
    };
  }

  public create(input: {
    projectId: string;
    subAgentId: string;
    filePath: string;
    hunkHeader?: string | null;
    lineIndex: number;
    oldLine?: number | null;
    newLine?: number | null;
    codeSnippet: string;
    commentText: string;
  }): DiffAnnotationDTO {
    const id = uuidv7("ann");
    const now = Date.now();
    this.sqlite.db
      .query(
        `INSERT INTO diff_annotations (
           id, project_id, sub_agent_id, file_path, hunk_header, line_index,
           old_line, new_line, code_snippet, comment_text, status, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'fixing', ?)`,
      )
      .run(
        id,
        input.projectId,
        input.subAgentId,
        input.filePath,
        input.hunkHeader ?? null,
        input.lineIndex,
        input.oldLine ?? null,
        input.newLine ?? null,
        input.codeSnippet,
        input.commentText,
        now,
      );
    const row = this.sqlite.db
      .query("SELECT * FROM diff_annotations WHERE id = ?")
      .get(id) as DiffAnnotationRow;
    return this.map(row);
  }

  public listBySubAgent(subAgentId: string): DiffAnnotationDTO[] {
    const rows = this.sqlite.db
      .query("SELECT * FROM diff_annotations WHERE sub_agent_id = ? ORDER BY created_at ASC")
      .all(subAgentId) as DiffAnnotationRow[];
    return rows.map((r) => this.map(r));
  }

  public listFixingBySubAgent(subAgentId: string): DiffAnnotationDTO[] {
    const rows = this.sqlite.db
      .query(
        "SELECT * FROM diff_annotations WHERE sub_agent_id = ? AND status = 'fixing' ORDER BY created_at ASC",
      )
      .all(subAgentId) as DiffAnnotationRow[];
    return rows.map((r) => this.map(r));
  }

  public markFixed(ids: string[]): string[] {
    if (ids.length === 0) return [];
    const now = Date.now();
    const fixed: string[] = [];
    const stmt = this.sqlite.db.query(
      "UPDATE diff_annotations SET status = 'fixed', fixed_at = ? WHERE id = ? AND status = 'fixing'",
    );
    for (const id of ids) {
      const res = stmt.run(now, id);
      if (res.changes > 0) fixed.push(id);
    }
    return fixed;
  }

  public clearBySubAgent(subAgentId: string): void {
    this.sqlite.db.query("DELETE FROM diff_annotations WHERE sub_agent_id = ?").run(subAgentId);
  }
}
