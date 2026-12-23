import type {
  CliDriverId,
  IsolationMode,
  JoinGroupPolicy,
  TaskCardChannelReleaseEntryDTO,
  TaskCardCommitEntryDTO,
  TaskCardDTO,
  TaskCardItemDTO,
  TaskCardKind,
  TaskCardLivePhase,
  TaskCardStatus,
  ThinkingLevel,
} from "@anna/shared";
import type { AnnaSqlite } from "../sqlite.ts";
import { safeJsonParse, uuidv7 } from "../../utils/id.ts";

interface TaskCardRow {
  id: string;
  project_id: string;
  seq: number;
  code: string;
  sub_agent_id: string | null;
  worker_code: string;
  from_card_id: string | null;
  release_id: string | null;
  kind: TaskCardKind;
  title: string;
  goal_summary: string | null;
  spec_md?: string | null;
  items_json: string;
  feedback_md: string | null;
  status: TaskCardStatus;
  live_phase: TaskCardLivePhase | null;
  live_summary: string | null;
  planned_role_id?: string | null;
  planned_worker_code?: string | null;
  planned_isolation_mode?: IsolationMode | null;
  planned_allowed_paths_json?: string | null;
  join_group_id?: string | null;
  join_expected_count?: number | null;
  join_policy?: string | null;
  cli_driver: CliDriverId | null;
  model_id: string | null;
  thinking: ThinkingLevel | null;
  branch: string | null;
  base_commit: string | null;
  head_commit: string | null;
  card_base_commit?: string | null;
  commits_json: string;
  commit_entries_json?: string | null;
  merged_commit: string | null;
  diff_add: number;
  diff_del: number;
  card_diff_add?: number | null;
  card_diff_del?: number | null;
  changed_files_json: string;
  verify_passed: number | null;
  affected_channels_json: string;
  released_channels_json: string;
  exempted_channels_json?: string | null;
  channel_releases_json?: string | null;
  created_at: number;
  updated_at: number;
  merged_at: number | null;
  released_at: number | null;
  archived_at: number | null;
}

export class TaskCardRepo {
  private readonly sqlite: AnnaSqlite;

  constructor(sqlite: AnnaSqlite) {
    this.sqlite = sqlite;
  }

  private map(row: TaskCardRow): TaskCardDTO {
    return {
      id: row.id,
      projectId: row.project_id,
      seq: row.seq,
      code: row.code,
      subAgentId: row.sub_agent_id ?? null,
      workerCode: row.worker_code ?? "",
      fromCardId: row.from_card_id ?? null,
      releaseId: row.release_id ?? null,
      kind: row.kind ?? "code",
      title: row.title,
      goalSummary: row.goal_summary ?? null,
      ...(row.spec_md !== undefined && row.spec_md !== null ? { specMd: row.spec_md } : {}),
      items: safeJsonParse<TaskCardItemDTO[]>(row.items_json, []),
      feedbackMd: row.feedback_md ?? null,
      status: row.status,
      livePhase: row.live_phase ?? null,
      liveSummary: row.live_summary ?? null,
      ...(row.planned_role_id ? { plannedRoleId: row.planned_role_id } : {}),
      ...(row.planned_worker_code ? { plannedWorkerCode: row.planned_worker_code } : {}),
      ...(row.planned_isolation_mode ? { plannedIsolationMode: row.planned_isolation_mode } : {}),
      ...(row.planned_allowed_paths_json
        ? { plannedAllowedPaths: safeJsonParse<string[]>(row.planned_allowed_paths_json, []) }
        : {}),
      ...(row.join_group_id?.trim() ? { joinGroupId: row.join_group_id.trim() } : {}),
      ...(typeof row.join_expected_count === "number" && row.join_expected_count > 0
        ? { joinExpectedCount: row.join_expected_count }
        : {}),
      ...(row.join_policy === "fail_fast" || row.join_policy === "all_settled"
        ? { joinPolicy: row.join_policy as JoinGroupPolicy }
        : {}),
      ...(row.cli_driver ? { cliDriver: row.cli_driver } : {}),
      ...(row.model_id !== null && row.model_id !== undefined ? { modelId: row.model_id } : {}),
      ...(row.thinking !== null && row.thinking !== undefined ? { thinking: row.thinking } : {}),
      ...(row.branch ? { branch: row.branch } : {}),
      baseCommit: row.base_commit ?? null,
      headCommit: row.head_commit ?? null,
      cardBaseCommit: row.card_base_commit ?? null,
      commits: safeJsonParse<string[]>(row.commits_json, []),
      ...(row.commit_entries_json
        ? { commitEntries: safeJsonParse<TaskCardCommitEntryDTO[]>(row.commit_entries_json, []) }
        : {}),
      mergedCommit: row.merged_commit ?? null,
      diffAdd: row.diff_add ?? 0,
      diffDel: row.diff_del ?? 0,
      cardDiffAdd: typeof row.card_diff_add === "number" ? row.card_diff_add : null,
      cardDiffDel: typeof row.card_diff_del === "number" ? row.card_diff_del : null,
      changedFiles: safeJsonParse<string[]>(row.changed_files_json, []),
      verifyPassed: row.verify_passed === null ? null : row.verify_passed === 1,
      affectedChannels: safeJsonParse<string[]>(row.affected_channels_json, []),
      releasedChannels: safeJsonParse<string[]>(row.released_channels_json, []),
      exemptedChannels: safeJsonParse<string[]>(row.exempted_channels_json, []),
      channelReleases: safeJsonParse<Record<string, TaskCardChannelReleaseEntryDTO>>(
        row.channel_releases_json,
        {},
      ),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      mergedAt: row.merged_at ?? null,
      releasedAt: row.released_at ?? null,
      archivedAt: row.archived_at ?? null,
    };
  }

  public getById(id: string): TaskCardDTO | null {
    const row = this.sqlite.db
      .query("SELECT * FROM task_cards WHERE id = ?")
      .get(id) as TaskCardRow | null;
    return row ? this.map(row) : null;
  }

  public getByCode(projectId: string, code: string): TaskCardDTO | null {
    const clean = code.trim();
    if (!clean) return null;
    const row = this.sqlite.db
      .query("SELECT * FROM task_cards WHERE project_id = ? AND UPPER(code) = UPPER(?)")
      .get(projectId, clean) as TaskCardRow | null;
    return row ? this.map(row) : null;
  }

  /** Active (unsealed) round card currently owned by this Worker slot (`running | blocked | waiting | review | failed`). */
  public findActiveBySubAgent(subAgentId: string): TaskCardDTO | null {
    const row = this.sqlite.db
      .query(
        `SELECT * FROM task_cards
          WHERE sub_agent_id = ?
            AND status IN ('running', 'blocked', 'waiting', 'review', 'failed')
          ORDER BY seq DESC, created_at DESC
          LIMIT 1`,
      )
      .get(subAgentId) as TaskCardRow | null;
    return row ? this.map(row) : null;
  }

  /** All unsealed round cards currently owned by this Worker slot (`running | blocked | waiting | review | failed`). */
  public listActiveBySubAgent(subAgentId: string): TaskCardDTO[] {
    const rows = this.sqlite.db
      .query(
        `SELECT * FROM task_cards
          WHERE sub_agent_id = ?
            AND status IN ('running', 'blocked', 'waiting', 'review', 'failed')
          ORDER BY seq DESC, created_at DESC`,
      )
      .all(subAgentId) as TaskCardRow[];
    return rows.map((r) => this.map(r));
  }

  /** Most recent card ever created by this Worker slot (used for `fromCardId` lineage). */
  public findLatestBySubAgent(subAgentId: string): TaskCardDTO | null {
    const row = this.sqlite.db
      .query(
        `SELECT * FROM task_cards
          WHERE sub_agent_id = ?
          ORDER BY seq DESC, created_at DESC
          LIMIT 1`,
      )
      .get(subAgentId) as TaskCardRow | null;
    return row ? this.map(row) : null;
  }

  public findByProjectAndMergedCommit(projectId: string, mergedCommit: string): TaskCardDTO | null {
    const trimmed = mergedCommit.trim();
    if (!trimmed) return null;
    const row = this.sqlite.db
      .query(
        `SELECT * FROM task_cards
          WHERE project_id = ? AND merged_commit = ?
          ORDER BY seq ASC, created_at ASC
          LIMIT 1`,
      )
      .get(projectId, trimmed) as TaskCardRow | null;
    return row ? this.map(row) : null;
  }

  public list(filter?: {
    projectId?: string;
    statuses?: TaskCardStatus[];
    releaseId?: string;
    limit?: number;
  }): TaskCardDTO[] {
    const where: string[] = [];
    const args: Array<string | number> = [];
    if (filter?.projectId) {
      where.push("project_id = ?");
      args.push(filter.projectId);
    }
    if (filter?.releaseId) {
      where.push("release_id = ?");
      args.push(filter.releaseId);
    }
    if (filter?.statuses && filter.statuses.length > 0) {
      // One stable statement for any status set (keeps Bun's bounded query() cache from churning).
      where.push("status IN (SELECT value FROM json_each(?))");
      args.push(JSON.stringify(filter.statuses));
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    // Bound `LIMIT ?` (-1 = unlimited) instead of inlining the number into the SQL text.
    const limit = filter?.limit ? Math.max(1, Math.min(500, Math.floor(filter.limit))) : -1;
    const rows = this.sqlite.db
      .query(`SELECT * FROM task_cards ${whereSql} ORDER BY updated_at DESC, seq DESC LIMIT ?`)
      .all(...args, limit) as TaskCardRow[];
    return rows.map((r) => this.map(r));
  }

  /**
   * Bounded `system.hello` snapshot query: always includes every active / unsealed / unreleased
   * card, plus only the newest `historicalLimit` archived/released cards (older history loads on
   * demand via `taskCard.list`). Uses two fixed cached statements.
   */
  public listForSnapshot(historicalLimit = 30): TaskCardDTO[] {
    const activeRows = this.sqlite.db
      .query(
        `SELECT * FROM task_cards
          WHERE status IN ('todo', 'running', 'blocked', 'waiting', 'review', 'failed', 'releasing', 'merged_unreleased')
          ORDER BY updated_at DESC, seq DESC`,
      )
      .all() as TaskCardRow[];
    const cappedHistorical = Math.max(0, Math.min(200, Math.floor(historicalLimit)));
    const historicalRows =
      cappedHistorical > 0
        ? (this.sqlite.db
            .query(
              `SELECT * FROM task_cards
                WHERE status NOT IN ('todo', 'running', 'blocked', 'waiting', 'review', 'failed', 'releasing', 'merged_unreleased')
                ORDER BY updated_at DESC, seq DESC
                LIMIT ?`,
            )
            .all(cappedHistorical) as TaskCardRow[])
        : [];
    const combined = [...activeRows, ...historicalRows].map((r) => this.map(r));
    combined.sort((a, b) => (b.updatedAt - a.updatedAt) || (b.seq - a.seq));
    return combined;
  }

  public listMergedUnreleased(projectId: string): TaskCardDTO[] {
    const rows = this.sqlite.db
      .query(
        `SELECT * FROM task_cards
          WHERE project_id = ? AND status = 'merged_unreleased'
          ORDER BY seq ASC`,
      )
      .all(projectId) as TaskCardRow[];
    return rows.map((r) => this.map(r));
  }

  public countByProjectAndStatus(projectId: string, statuses: TaskCardStatus[]): number {
    if (statuses.length === 0) return 0;
    const row = this.sqlite.db
      .query(
        `SELECT COUNT(*) AS cnt FROM task_cards
          WHERE project_id = ? AND status IN (SELECT value FROM json_each(?))`,
      )
      .get(projectId, JSON.stringify(statuses)) as { cnt?: number } | null;
    return Number(row?.cnt ?? 0);
  }

  public create(input: {
    projectId: string;
    seq: number;
    code: string;
    subAgentId?: string | null;
    workerCode: string;
    fromCardId?: string | null;
    releaseId?: string | null;
    kind?: TaskCardKind;
    title: string;
    goalSummary?: string | null;
    specMd?: string | null;
    items?: TaskCardItemDTO[];
    feedbackMd?: string | null;
    status?: TaskCardStatus;
    livePhase?: TaskCardLivePhase | null;
    liveSummary?: string | null;
    plannedRoleId?: string | null;
    plannedWorkerCode?: string | null;
    plannedIsolationMode?: IsolationMode | null;
    plannedAllowedPaths?: string[] | null;
    joinGroupId?: string | null;
    joinExpectedCount?: number | null;
    joinPolicy?: JoinGroupPolicy | null;
    cliDriver?: CliDriverId | null;
    modelId?: string | null;
    thinking?: ThinkingLevel | null;
    branch?: string | null;
    baseCommit?: string | null;
    headCommit?: string | null;
    cardBaseCommit?: string | null;
    commits?: string[];
    mergedCommit?: string | null;
    diffAdd?: number;
    diffDel?: number;
    cardDiffAdd?: number | null;
    cardDiffDel?: number | null;
    changedFiles?: string[];
    verifyPassed?: boolean | null;
    affectedChannels?: string[];
    releasedChannels?: string[];
    exemptedChannels?: string[];
    channelReleases?: Record<string, TaskCardChannelReleaseEntryDTO>;
    mergedAt?: number | null;
    releasedAt?: number | null;
    archivedAt?: number | null;
  }): TaskCardDTO {
    const now = Date.now();
    const id = `tc_${uuidv7()}`;
    this.sqlite.db
      .query(
        `INSERT INTO task_cards (
           id, project_id, seq, code, sub_agent_id, worker_code, from_card_id, release_id,
           kind, title, goal_summary, spec_md, items_json, feedback_md, status, live_phase, live_summary,
           planned_role_id, planned_worker_code, planned_isolation_mode, planned_allowed_paths_json,
           join_group_id, join_expected_count, join_policy,
           cli_driver, model_id, thinking, branch,
           base_commit, head_commit, card_base_commit, commits_json, merged_commit,
           diff_add, diff_del, card_diff_add, card_diff_del, changed_files_json, verify_passed,
           affected_channels_json, released_channels_json,
           exempted_channels_json, channel_releases_json,
           created_at, updated_at, merged_at, released_at, archived_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.projectId,
        input.seq,
        input.code,
        input.subAgentId ?? null,
        input.workerCode,
        input.fromCardId ?? null,
        input.releaseId ?? null,
        input.kind ?? "code",
        input.title,
        input.goalSummary ?? null,
        input.specMd ?? null,
        JSON.stringify(input.items ?? []),
        input.feedbackMd ?? null,
        input.status ?? "running",
        input.livePhase ?? null,
        input.liveSummary ?? null,
        input.plannedRoleId ?? null,
        input.plannedWorkerCode ?? null,
        input.plannedIsolationMode ?? null,
        input.plannedAllowedPaths && input.plannedAllowedPaths.length > 0
          ? JSON.stringify(input.plannedAllowedPaths)
          : null,
        input.joinGroupId?.trim() || null,
        typeof input.joinExpectedCount === "number" && input.joinExpectedCount > 0
          ? Math.floor(input.joinExpectedCount)
          : null,
        input.joinPolicy ?? null,
        input.cliDriver ?? null,
        input.modelId ?? null,
        input.thinking ?? null,
        input.branch ?? null,
        input.baseCommit ?? null,
        input.headCommit ?? null,
        input.cardBaseCommit ?? null,
        JSON.stringify(input.commits ?? []),
        input.mergedCommit ?? null,
        input.diffAdd ?? 0,
        input.diffDel ?? 0,
        input.cardDiffAdd ?? null,
        input.cardDiffDel ?? null,
        JSON.stringify(input.changedFiles ?? []),
        input.verifyPassed === undefined || input.verifyPassed === null
          ? null
          : input.verifyPassed
            ? 1
            : 0,
        JSON.stringify(input.affectedChannels ?? []),
        JSON.stringify(input.releasedChannels ?? []),
        JSON.stringify(input.exemptedChannels ?? []),
        JSON.stringify(input.channelReleases ?? {}),
        now,
        now,
        input.mergedAt ?? null,
        input.releasedAt ?? null,
        input.archivedAt ?? null,
      );
    return this.getById(id)!;
  }

  public update(
    id: string,
    patch: Partial<{
      subAgentId: string | null;
      workerCode: string;
      fromCardId: string | null;
      releaseId: string | null;
      kind: TaskCardKind;
      title: string;
      goalSummary: string | null;
      specMd: string | null;
      items: TaskCardItemDTO[];
      feedbackMd: string | null;
      status: TaskCardStatus;
      livePhase: TaskCardLivePhase | null;
      liveSummary: string | null;
      plannedRoleId: string | null;
      plannedWorkerCode: string | null;
      plannedIsolationMode: IsolationMode | null;
      plannedAllowedPaths: string[] | null;
      cliDriver: CliDriverId | null;
      modelId: string | null;
      thinking: ThinkingLevel | null;
      branch: string | null;
      baseCommit: string | null;
      headCommit: string | null;
      cardBaseCommit: string | null;
      commits: string[];
      commitEntries: TaskCardCommitEntryDTO[];
      mergedCommit: string | null;
      diffAdd: number;
      diffDel: number;
      cardDiffAdd: number | null;
      cardDiffDel: number | null;
      changedFiles: string[];
      verifyPassed: boolean | null;
      affectedChannels: string[];
      releasedChannels: string[];
      exemptedChannels: string[];
      channelReleases: Record<string, TaskCardChannelReleaseEntryDTO>;
      mergedAt: number | null;
      releasedAt: number | null;
      archivedAt: number | null;
    }>,
  ): TaskCardDTO | null {
    const cur = this.getById(id);
    if (!cur) return null;
    const now = Date.now();
    this.sqlite.db
      .query(
        `UPDATE task_cards SET
           sub_agent_id = ?,
           worker_code = ?,
           from_card_id = ?,
           release_id = ?,
           kind = ?,
           title = ?,
           goal_summary = ?,
           spec_md = ?,
           items_json = ?,
           feedback_md = ?,
           status = ?,
           live_phase = ?,
           live_summary = ?,
           planned_role_id = ?,
           planned_worker_code = ?,
           planned_isolation_mode = ?,
           planned_allowed_paths_json = ?,
           cli_driver = ?,
           model_id = ?,
           thinking = ?,
           branch = ?,
           base_commit = ?,
           head_commit = ?,
           card_base_commit = ?,
           commits_json = ?,
           commit_entries_json = ?,
           merged_commit = ?,
           diff_add = ?,
           diff_del = ?,
           card_diff_add = ?,
           card_diff_del = ?,
           changed_files_json = ?,
           verify_passed = ?,
           affected_channels_json = ?,
           released_channels_json = ?,
           exempted_channels_json = ?,
           channel_releases_json = ?,
           updated_at = ?,
           merged_at = ?,
           released_at = ?,
           archived_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.subAgentId !== undefined ? patch.subAgentId : cur.subAgentId,
        patch.workerCode ?? cur.workerCode,
        patch.fromCardId !== undefined ? patch.fromCardId : cur.fromCardId,
        patch.releaseId !== undefined ? patch.releaseId : cur.releaseId,
        patch.kind ?? cur.kind,
        patch.title ?? cur.title,
        patch.goalSummary !== undefined ? patch.goalSummary : cur.goalSummary,
        patch.specMd !== undefined ? patch.specMd : (cur.specMd ?? null),
        JSON.stringify(patch.items ?? cur.items),
        patch.feedbackMd !== undefined ? patch.feedbackMd : cur.feedbackMd,
        patch.status ?? cur.status,
        patch.livePhase !== undefined ? patch.livePhase : (cur.livePhase ?? null),
        patch.liveSummary !== undefined ? patch.liveSummary : (cur.liveSummary ?? null),
        patch.plannedRoleId !== undefined ? patch.plannedRoleId : (cur.plannedRoleId ?? null),
        patch.plannedWorkerCode !== undefined
          ? patch.plannedWorkerCode
          : (cur.plannedWorkerCode ?? null),
        patch.plannedIsolationMode !== undefined
          ? patch.plannedIsolationMode
          : (cur.plannedIsolationMode ?? null),
        patch.plannedAllowedPaths !== undefined
          ? patch.plannedAllowedPaths && patch.plannedAllowedPaths.length > 0
            ? JSON.stringify(patch.plannedAllowedPaths)
            : null
          : cur.plannedAllowedPaths && cur.plannedAllowedPaths.length > 0
            ? JSON.stringify(cur.plannedAllowedPaths)
            : null,
        patch.cliDriver !== undefined ? patch.cliDriver : (cur.cliDriver ?? null),
        patch.modelId !== undefined ? patch.modelId : (cur.modelId ?? null),
        patch.thinking !== undefined ? patch.thinking : (cur.thinking ?? null),
        patch.branch !== undefined ? patch.branch : (cur.branch ?? null),
        patch.baseCommit !== undefined ? patch.baseCommit : cur.baseCommit,
        patch.headCommit !== undefined ? patch.headCommit : cur.headCommit,
        patch.cardBaseCommit !== undefined ? patch.cardBaseCommit : (cur.cardBaseCommit ?? null),
        JSON.stringify(patch.commits ?? cur.commits),
        patch.commitEntries !== undefined
          ? JSON.stringify(patch.commitEntries)
          : cur.commitEntries !== undefined
            ? JSON.stringify(cur.commitEntries)
            : null,
        patch.mergedCommit !== undefined ? patch.mergedCommit : cur.mergedCommit,
        patch.diffAdd ?? cur.diffAdd,
        patch.diffDel ?? cur.diffDel,
        patch.cardDiffAdd !== undefined ? patch.cardDiffAdd : (cur.cardDiffAdd ?? null),
        patch.cardDiffDel !== undefined ? patch.cardDiffDel : (cur.cardDiffDel ?? null),
        JSON.stringify(patch.changedFiles ?? cur.changedFiles),
        patch.verifyPassed !== undefined
          ? patch.verifyPassed === null
            ? null
            : patch.verifyPassed
              ? 1
              : 0
          : cur.verifyPassed === null
            ? null
            : cur.verifyPassed
              ? 1
              : 0,
        JSON.stringify(patch.affectedChannels ?? cur.affectedChannels),
        JSON.stringify(patch.releasedChannels ?? cur.releasedChannels),
        JSON.stringify(patch.exemptedChannels ?? cur.exemptedChannels ?? []),
        JSON.stringify(patch.channelReleases ?? cur.channelReleases ?? {}),
        now,
        patch.mergedAt !== undefined ? patch.mergedAt : cur.mergedAt,
        patch.releasedAt !== undefined ? patch.releasedAt : cur.releasedAt,
        patch.archivedAt !== undefined ? patch.archivedAt : cur.archivedAt,
        id,
      );
    return this.getById(id);
  }
}
