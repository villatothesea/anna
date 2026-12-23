import type {
  DecisionActionKind,
  DecisionApprovalBindingDTO,
  DecisionCardDTO,
  DecisionKind,
  DecisionOptionDTO,
  DecisionRiskLevel,
  DecisionRiskPreviewDTO,
  DecisionSourceKind,
  DecisionStatus,
} from "@anna/shared";
import type { AnnaSqlite } from "../sqlite.ts";
import { safeJsonParse, uuidv7 } from "../../utils/id.ts";

interface DecisionCardRow {
  id: string;
  seq_id: number;
  project_id: string;
  project_name?: string;
  project_color?: string;
  sub_agent_id: string | null;
  source_kind: DecisionSourceKind;
  category: string;
  risk_level: DecisionRiskLevel;
  kicker: string;
  title: string;
  description: string;
  command_preview: string | null;
  kind?: DecisionKind | null;
  action_hint?: string | null;
  action_kind?: DecisionActionKind | null;
  external_url?: string | null;
  action_instructions?: string | null;
  risk_preview_json?: string | null;
  options_json: string;
  recommended_option_id: string | null;
  status: DecisionStatus;
  chosen_option_id: string | null;
  resolved_from_channel: "anna" | "project" | "sub_agent" | null;
  trust_fingerprint: string | null;
  memory_entry_id: string | null;
  approval_binding_json?: string | null;
  approval_consumed_at?: number | null;
  created_at: number;
  resolved_at: number | null;
}

const SELECT_WITH_PROJ = `
  SELECT dc.*, p.name AS project_name, p.color AS project_color
  FROM decision_cards dc
  JOIN projects p ON p.id = dc.project_id
`;

export class DecisionRepo {
  private readonly sqlite: AnnaSqlite;

  constructor(sqlite: AnnaSqlite) {
    this.sqlite = sqlite;
  }

  private map(row: DecisionCardRow): DecisionCardDTO {
    return {
      id: row.id,
      seqId: row.seq_id,
      projectId: row.project_id,
      ...(row.project_name ? { projectName: row.project_name } : {}),
      ...(row.project_color ? { projectColor: row.project_color } : {}),
      subAgentId: row.sub_agent_id,
      sourceKind: row.source_kind,
      category: row.category,
      riskLevel: row.risk_level,
      kicker: row.kicker,
      title: row.title,
      description: row.description,
      commandPreview: row.command_preview,
      kind: row.kind === "user_action" ? "user_action" : "decision",
      ...(row.action_hint ? { actionHint: row.action_hint } : {}),
      actionKind:
        row.action_kind === "human_action" || row.action_kind === "external_link"
          ? row.action_kind
          : "decision",
      ...(row.external_url ? { externalUrl: row.external_url } : {}),
      ...(row.action_instructions ? { actionInstructions: row.action_instructions } : {}),
      ...(row.risk_preview_json
        ? { riskPreview: safeJsonParse<DecisionRiskPreviewDTO | null>(row.risk_preview_json, null) }
        : {}),
      options: safeJsonParse<DecisionOptionDTO[]>(row.options_json, []),
      recommendedOptionId: row.recommended_option_id,
      status: row.status,
      chosenOptionId: row.chosen_option_id,
      resolvedFromChannel: row.resolved_from_channel,
      trustFingerprint: row.trust_fingerprint,
      memoryEntryId: row.memory_entry_id,
      ...(row.approval_binding_json
        ? {
            approvalBinding: safeJsonParse<DecisionApprovalBindingDTO | null>(
              row.approval_binding_json,
              null,
            ),
          }
        : {}),
      ...(typeof row.approval_consumed_at === "number"
        ? { approvalConsumedAt: row.approval_consumed_at }
        : {}),
      createdAt: row.created_at,
      resolvedAt: row.resolved_at,
    };
  }

  public nextDecisionId(): string {
    const row = this.sqlite.db
      .query("SELECT COUNT(*) as cnt FROM decision_cards")
      .get() as { cnt: number };
    return `DC-${String(row.cnt + 1).padStart(2, "0")}`;
  }

  public getById(id: string): DecisionCardDTO | null {
    const row = this.sqlite.db
      .query(`${SELECT_WITH_PROJ} WHERE dc.id = ?`)
      .get(id) as DecisionCardRow | null;
    return row ? this.map(row) : null;
  }

  public listPending(projectId?: string): DecisionCardDTO[] {
    const rows = projectId
      ? (this.sqlite.db
          .query(
            `${SELECT_WITH_PROJ} WHERE dc.status = 'pending' AND dc.project_id = ? ORDER BY dc.created_at ASC`,
          )
          .all(projectId) as DecisionCardRow[])
      : (this.sqlite.db
          .query(
            `${SELECT_WITH_PROJ} WHERE dc.status = 'pending' ORDER BY dc.created_at ASC`,
          )
          .all() as DecisionCardRow[]);
    return rows.map((r) => this.map(r));
  }

  public countPending(projectId: string): number {
    const row = this.sqlite.db
      .query("SELECT COUNT(*) as cnt FROM decision_cards WHERE status = 'pending' AND project_id = ?")
      .get(projectId) as { cnt: number };
    return row.cnt;
  }

  public create(input: {
    id?: string;
    seqId: number;
    projectId: string;
    subAgentId?: string | null;
    sourceKind: DecisionSourceKind;
    category: string;
    riskLevel?: DecisionRiskLevel;
    kicker: string;
    title: string;
    description: string;
    commandPreview?: string | null;
    kind?: DecisionKind;
    actionHint?: string | null;
    actionKind?: DecisionActionKind;
    externalUrl?: string | null;
    actionInstructions?: string | null;
    riskPreview?: DecisionRiskPreviewDTO | null;
    options: DecisionOptionDTO[];
    recommendedOptionId?: string | null;
    trustFingerprint?: string | null;
    approvalBinding?: DecisionApprovalBindingDTO | null;
  }): DecisionCardDTO {
    const id = input.id ?? this.nextDecisionId();
    const now = Date.now();
    this.sqlite.db
      .query(
        `INSERT INTO decision_cards (
           id, seq_id, project_id, sub_agent_id, source_kind, category, risk_level,
           kicker, title, description, command_preview, kind, action_hint, action_kind, external_url,
           action_instructions, risk_preview_json, options_json, recommended_option_id,
           status, trust_fingerprint, approval_binding_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
      )
      .run(
        id,
        input.seqId,
        input.projectId,
        input.subAgentId ?? null,
        input.sourceKind,
        input.category,
        input.riskLevel ?? "medium",
        input.kicker,
        input.title,
        input.description,
        input.commandPreview ?? null,
        input.kind === "user_action" ? "user_action" : "decision",
        input.actionHint ?? null,
        input.actionKind ?? "decision",
        input.externalUrl ?? null,
        input.actionInstructions ?? null,
        input.riskPreview ? JSON.stringify(input.riskPreview) : null,
        JSON.stringify(input.options),
        input.recommendedOptionId ?? null,
        input.trustFingerprint ?? null,
        input.approvalBinding ? JSON.stringify(input.approvalBinding) : null,
        now,
      );
    return this.getById(id)!;
  }

  /** Atomically marks a resolved decision card's single-use approval token as consumed. */
  public consumeApprovalToken(decisionId: string, now = Date.now()): boolean {
    const res = this.sqlite.db
      .query(
        `UPDATE decision_cards
         SET approval_consumed_at = ?
         WHERE id = ? AND status = 'resolved' AND approval_consumed_at IS NULL`,
      )
      .run(now, decisionId);
    return res.changes > 0;
  }

  public markResolved(input: {
    decisionId: string;
    chosenOptionId: string;
    resolvedFromChannel: "anna" | "project" | "sub_agent";
    memoryEntryId: string | null;
  }): boolean {
    const res = this.sqlite.db
      .query(
        `UPDATE decision_cards
         SET status = 'resolved', chosen_option_id = ?, resolved_from_channel = ?,
             memory_entry_id = ?, resolved_at = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .run(
        input.chosenOptionId,
        input.resolvedFromChannel,
        input.memoryEntryId,
        Date.now(),
        input.decisionId,
      );
    return res.changes > 0;
  }

  public hasTrustRule(projectId: string, trustFingerprint: string): boolean {
    const row = this.sqlite.db
      .query(
        "SELECT 1 FROM project_trust_rules WHERE project_id = ? AND trust_fingerprint = ? LIMIT 1",
      )
      .get(projectId, trustFingerprint);
    return row !== null;
  }

  public upsertTrustRule(input: {
    projectId: string;
    trustFingerprint: string;
    description: string;
    sourceDecisionId?: string | null;
  }): void {
    this.sqlite.db
      .query(
        `INSERT INTO project_trust_rules (id, project_id, trust_fingerprint, description, source_decision_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id, trust_fingerprint) DO UPDATE SET description = excluded.description`,
      )
      .run(
        uuidv7("trust"),
        input.projectId,
        input.trustFingerprint,
        input.description,
        input.sourceDecisionId ?? null,
        Date.now(),
      );
  }
}
