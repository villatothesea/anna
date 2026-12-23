import type { Database } from "bun:sqlite";
import {
  DEFAULT_ROLE_GROUP_SEEDS,
  DEFAULT_ROLE_PROFILE_SEEDS,
  ROLE_GROUP_CODING_ID,
  ROLE_GROUP_UNGROUPED_ID,
  normalizeBotToolPolicy,
  normalizeRoleCode,
} from "@anna/shared";
import { uuidv7 } from "../utils/id.ts";
import { syncGlobalMemoryFts } from "./repos/memory.repo.ts";
import { syncMemoryNodesFts } from "./repos/memory-v2.repo.ts";

export const SCHEMA_VERSION = 10;
/**
 * Monotonic SQLite `PRAGMA user_version` revision tracking full DDL + additive columns + FTS5
 * setup. When `PRAGMA user_version === SCHEMA_USER_VERSION` on cold boot, `runMigrationsAndSeed`
 * skips 52-table DDL re-parsing, ~110 `PRAGMA table_info` column checks, and full-table FTS5
 * rebuilds. Bump this whenever any table, column, index, or FTS5 definition changes.
 */
export const SCHEMA_USER_VERSION = 1003;

export const SCHEMA_DDL = `
-- 0. system_state (singleton)
CREATE TABLE IF NOT EXISTS system_state (
    id                      TEXT PRIMARY KEY CHECK (id = 'singleton'),
    schema_version          INTEGER NOT NULL DEFAULT 2,
    anna_cli_driver         TEXT NOT NULL DEFAULT 'claude',
    anna_external_sid       TEXT,
    anna_status             TEXT NOT NULL DEFAULT 'idle' CHECK (anna_status IN ('idle', 'running', 'paused')),
    default_cli_driver      TEXT NOT NULL DEFAULT 'claude',
    permission_mode         TEXT NOT NULL DEFAULT 'bypass',
    anna_bot_settings_json  TEXT NOT NULL DEFAULT '{}',
    settings_ext_json       TEXT NOT NULL DEFAULT '{}',
    breaker_active          INTEGER NOT NULL DEFAULT 0,
    global_memory_version   INTEGER NOT NULL DEFAULT 1,
    preferred_ide           TEXT NOT NULL DEFAULT 'vscode',
    theme                   TEXT NOT NULL DEFAULT 'light' CHECK (theme IN ('dark', 'light')),
    updated_at              INTEGER NOT NULL
);

-- 1. event_journal
CREATE TABLE IF NOT EXISTS event_journal (
    seq_id          INTEGER PRIMARY KEY AUTOINCREMENT,
    event_type      TEXT NOT NULL,
    project_id      TEXT,
    sub_agent_id    TEXT,
    meeting_id      TEXT,
    payload_json    TEXT NOT NULL,
    created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_event_journal_proj ON event_journal(project_id, seq_id);

-- 2. global_memory
CREATE TABLE IF NOT EXISTS global_memory (
    id              TEXT PRIMARY KEY,
    version_added   INTEGER NOT NULL,
    category        TEXT NOT NULL CHECK (category IN ('redline', 'preference', 'fact', 'decision_digest')),
    content         TEXT NOT NULL,
    source          TEXT NOT NULL DEFAULT 'founder',
    is_active       INTEGER NOT NULL DEFAULT 1,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_global_memory_active ON global_memory(is_active, category, created_at);

-- 2b. bot_groups (empty by default; users create groups freely; ANNA never belongs to a group)
CREATE TABLE IF NOT EXISTS bot_groups (
    id              TEXT PRIMARY KEY,
    name            TEXT NOT NULL,
    kind            TEXT NOT NULL DEFAULT 'dev' CHECK (kind IN ('dev', 'ops', 'daily')),
    sort_order      INTEGER NOT NULL DEFAULT 0,
    collapsed       INTEGER NOT NULL DEFAULT 0,
    created_at      INTEGER NOT NULL
);

-- 3. projects (Bots)
CREATE TABLE IF NOT EXISTS projects (
    id                          TEXT PRIMARY KEY,
    name                        TEXT NOT NULL,
    slug                        TEXT NOT NULL UNIQUE,
    root_path                   TEXT NOT NULL UNIQUE,
    default_branch              TEXT NOT NULL DEFAULT 'main',
    integration_branch          TEXT NOT NULL DEFAULT 'main',
    bot_kind                    TEXT NOT NULL DEFAULT 'dev' CHECK (bot_kind IN ('dev', 'ops', 'daily')),
    group_id                    TEXT REFERENCES bot_groups(id) ON DELETE SET NULL,
    sort_order                  INTEGER NOT NULL DEFAULT 0,
    avatar_id                   TEXT,
    description                 TEXT,
    system_prompt               TEXT,
    permission_policy           TEXT,
    model_config_json           TEXT,
    color                       TEXT NOT NULL,
    logo_path                   TEXT,
    orchestrator_cli            TEXT NOT NULL DEFAULT 'claude' CHECK (length(trim(orchestrator_cli)) > 0),
    orchestrator_external_sid   TEXT,
    orchestrator_status         TEXT NOT NULL DEFAULT 'idle' CHECK (orchestrator_status IN ('idle', 'running', 'waiting_decision', 'in_meeting', 'paused')),
    verify_cmd                  TEXT,
    setup_hook_cmd              TEXT,
    teardown_hook_cmd           TEXT,
    copy_untracked_json         TEXT NOT NULL DEFAULT '[".env", ".env.local", ".dev.vars"]',
    memory_version              INTEGER NOT NULL DEFAULT 1,
    stall_count                 INTEGER NOT NULL DEFAULT 0,
    cost_spent_usd              REAL NOT NULL DEFAULT 0.0,
    cost_budget_usd             REAL NOT NULL DEFAULT 0.0,
    next_port_index             INTEGER NOT NULL DEFAULT 1,
    status                      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
    pinned_at                   INTEGER,
    created_at                  INTEGER NOT NULL,
    updated_at                  INTEGER NOT NULL
);

-- 4. project_memory
CREATE TABLE IF NOT EXISTS project_memory (
    id                  TEXT PRIMARY KEY,
    project_id          TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    version_added       INTEGER NOT NULL,
    category            TEXT NOT NULL CHECK (category IN ('preference', 'redline', 'verified_fact', 'decision')),
    title               TEXT,
    content             TEXT NOT NULL,
    decided_by          TEXT NOT NULL DEFAULT 'Founder',
    source_decision_id  TEXT,
    source_meeting_id   TEXT,
    is_active           INTEGER NOT NULL DEFAULT 1,
    created_at          INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_project_memory_lookup ON project_memory(project_id, is_active, category, created_at DESC);

-- 5. execution_plans
CREATE TABLE IF NOT EXISTS execution_plans (
    id              TEXT PRIMARY KEY,
    project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title           TEXT NOT NULL,
    goal_prompt     TEXT NOT NULL,
    version         INTEGER NOT NULL DEFAULT 1,
    replan_count    INTEGER NOT NULL DEFAULT 0,
    status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'superseded', 'cancelled')),
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL
);

-- 6. plan_steps
CREATE TABLE IF NOT EXISTS plan_steps (
    id                  TEXT PRIMARY KEY,
    plan_id             TEXT NOT NULL REFERENCES execution_plans(id) ON DELETE CASCADE,
    project_id          TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    step_code           TEXT NOT NULL,
    role                TEXT NOT NULL,
    role_label          TEXT NOT NULL,
    title               TEXT NOT NULL,
    spec_md             TEXT NOT NULL,
    execution_mode      TEXT NOT NULL DEFAULT 'single' CHECK (execution_mode IN ('single', 'arena')),
    preferred_cli       TEXT NOT NULL,
    fanout_clis_json    TEXT,
    depends_on_json     TEXT NOT NULL DEFAULT '[]',
    allowed_paths_json  TEXT NOT NULL DEFAULT '["**"]',
    verify_cmd          TEXT,
    sub_agent_id        TEXT,
    arena_id            TEXT,
    sort_order          INTEGER NOT NULL DEFAULT 0,
    status              TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'ready', 'running', 'waiting', 'review', 'merged', 'discarded', 'failed')),
    created_at          INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_plan_steps_plan ON plan_steps(plan_id, sort_order);

-- 7. arena_runs
CREATE TABLE IF NOT EXISTS arena_runs (
    id                      TEXT PRIMARY KEY,
    project_id              TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    plan_step_id            TEXT REFERENCES plan_steps(id) ON DELETE SET NULL,
    role                    TEXT NOT NULL DEFAULT 'WORKER',
    role_label              TEXT NOT NULL DEFAULT '赛马实现',
    title                   TEXT NOT NULL,
    prompt_spec_md          TEXT NOT NULL,
    allowed_paths_json      TEXT NOT NULL DEFAULT '["**"]',
    verify_cmd              TEXT,
    candidate_clis_json     TEXT NOT NULL,
    status                  TEXT NOT NULL DEFAULT 'running'
                            CHECK (status IN ('running', 'comparing', 'winner_merged', 'cancelled')),
    winner_sub_agent_id     TEXT,
    created_at              INTEGER NOT NULL,
    resolved_at             INTEGER
);
CREATE INDEX IF NOT EXISTS idx_arena_runs_proj ON arena_runs(project_id, status, created_at DESC);

-- 8. sub_agents
CREATE TABLE IF NOT EXISTS sub_agents (
    id                      TEXT PRIMARY KEY,
    project_id              TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    plan_step_id            TEXT REFERENCES plan_steps(id) ON DELETE SET NULL,
    arena_id                TEXT REFERENCES arena_runs(id) ON DELETE SET NULL,
    arena_slot              INTEGER,
    parent_sub_agent_id     TEXT REFERENCES sub_agents(id) ON DELETE SET NULL,
    fork_generation         INTEGER NOT NULL DEFAULT 0,
    retry_count             INTEGER NOT NULL DEFAULT 0,
    code                    TEXT NOT NULL,
    role                    TEXT NOT NULL,
    role_label              TEXT NOT NULL,
    task_title              TEXT NOT NULL,
    task_summary            TEXT,
    task_spec_md            TEXT NOT NULL,
    worktree_path           TEXT NOT NULL,
    branch                  TEXT NOT NULL,
    base_commit             TEXT NOT NULL,
    head_commit             TEXT,
    port_offset             INTEGER NOT NULL,
    depends_on_json         TEXT NOT NULL DEFAULT '[]',
    allowed_paths_json      TEXT NOT NULL DEFAULT '["**"]',
    cli_driver              TEXT NOT NULL CHECK (length(trim(cli_driver)) > 0),
    work_mode               TEXT,
    transport_mode          TEXT NOT NULL DEFAULT 'stream_json' CHECK (transport_mode IN ('acp', 'stream_json', 'pty')),
    external_sid            TEXT,
    pid                     INTEGER,
    status                  TEXT NOT NULL DEFAULT 'queued'
                            CHECK (status IN ('queued', 'provisioning', 'running', 'waiting', 'review', 'ok', 'discarded', 'stalled', 'failed', 'pending_gc', 'archived')),
    takeover_active         INTEGER NOT NULL DEFAULT 0,
    takeover_baseline_ref   TEXT,
    bypass_orchestrator     INTEGER NOT NULL DEFAULT 0,
    agent_role              TEXT,
    merged                  INTEGER NOT NULL DEFAULT 0,
    merged_commit           TEXT,
    discarded_reason        TEXT,
    verify_passed           INTEGER,
    verify_duration_ms      INTEGER,
    stall_count             INTEGER NOT NULL DEFAULT 0,
    last_diff_hash          TEXT,
    diff_add                INTEGER NOT NULL DEFAULT 0,
    diff_del                INTEGER NOT NULL DEFAULT 0,
    scope_violations_json   TEXT NOT NULL DEFAULT '[]',
    checklist_json          TEXT NOT NULL DEFAULT '[]',
    handoff_summary_md      TEXT,
    raw_log_path            TEXT NOT NULL,
    cost_spent_usd          REAL NOT NULL DEFAULT 0.0,
    last_heartbeat_at       INTEGER NOT NULL,
    review_notified_at      INTEGER,
    last_error_category     TEXT,
    last_error_code         TEXT,
    last_error_message      TEXT,
    last_error_recovery_hint TEXT,
    last_error_at           INTEGER,
    last_error_recoverable  INTEGER,
    archived_at             INTEGER,
    created_at              INTEGER NOT NULL,
    updated_at              INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sub_agents_proj ON sub_agents(project_id, created_at);
CREATE INDEX IF NOT EXISTS idx_sub_agents_arena ON sub_agents(arena_id, arena_slot);
CREATE INDEX IF NOT EXISTS idx_sub_agents_status ON sub_agents(status);

-- 9. meetings
CREATE TABLE IF NOT EXISTS meetings (
    id                          TEXT PRIMARY KEY,
    project_id                  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    topic                       TEXT NOT NULL,
    participant_agent_ids_json  TEXT NOT NULL,
    moderator_cli               TEXT NOT NULL,
    status                      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'concluding', 'closed')),
    round_count                 INTEGER NOT NULL DEFAULT 0,
    max_rounds                  INTEGER NOT NULL DEFAULT 2,
    consensus_summary_md        TEXT,
    memory_entry_id             TEXT REFERENCES project_memory(id),
    created_at                  INTEGER NOT NULL,
    closed_at                   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_meetings_proj_status ON meetings(project_id, status);

-- 10. messages
CREATE TABLE IF NOT EXISTS messages (
    id              TEXT PRIMARY KEY,
    seq_id          INTEGER NOT NULL,
    channel         TEXT NOT NULL CHECK (channel IN ('anna', 'project', 'sub_agent', 'meeting')),
    project_id      TEXT REFERENCES projects(id) ON DELETE CASCADE,
    sub_agent_id    TEXT REFERENCES sub_agents(id) ON DELETE CASCADE,
    meeting_id      TEXT REFERENCES meetings(id) ON DELETE CASCADE,
    sender_kind     TEXT NOT NULL CHECK (sender_kind IN ('human', 'anna', 'captain', 'worker', 'system', 'decision')),
    sender_name     TEXT NOT NULL,
    subtag          TEXT,
    tone            TEXT,
    content_md      TEXT NOT NULL,
    review_loc      TEXT,
    decision_id     TEXT,
    attachments_json TEXT,
    meta_json       TEXT,
    created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_channel_feed ON messages(channel, project_id, sub_agent_id, meeting_id, seq_id);

-- 11. decision_cards
CREATE TABLE IF NOT EXISTS decision_cards (
    id                      TEXT PRIMARY KEY,
    seq_id                  INTEGER NOT NULL,
    project_id              TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    sub_agent_id            TEXT REFERENCES sub_agents(id) ON DELETE CASCADE,
    source_kind             TEXT NOT NULL CHECK (source_kind IN ('mcp_ask', 'acp_permission', 'scope_fence', 'merge_conflict', 'stall_alert', 'budget_fuse')),
    category                TEXT NOT NULL,
    risk_level              TEXT NOT NULL DEFAULT 'medium' CHECK (risk_level IN ('low', 'medium', 'high', 'critical')),
    kicker                  TEXT NOT NULL,
    title                   TEXT NOT NULL,
    description             TEXT NOT NULL,
    command_preview         TEXT,
    options_json            TEXT NOT NULL,
    recommended_option_id   TEXT,
    status                  TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'resolved', 'cancelled')),
    chosen_option_id        TEXT,
    resolved_from_channel   TEXT CHECK (resolved_from_channel IN ('anna', 'project', 'sub_agent')),
    trust_fingerprint       TEXT,
    memory_entry_id         TEXT REFERENCES project_memory(id),
    created_at              INTEGER NOT NULL,
    resolved_at             INTEGER
);
CREATE INDEX IF NOT EXISTS idx_decision_cards_pending ON decision_cards(status, project_id, created_at);

-- 12. project_trust_rules
CREATE TABLE IF NOT EXISTS project_trust_rules (
    id                  TEXT PRIMARY KEY,
    project_id          TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    trust_fingerprint   TEXT NOT NULL,
    description         TEXT NOT NULL,
    source_decision_id  TEXT REFERENCES decision_cards(id),
    created_at          INTEGER NOT NULL,
    UNIQUE(project_id, trust_fingerprint)
);

-- 13. diff_annotations
CREATE TABLE IF NOT EXISTS diff_annotations (
    id              TEXT PRIMARY KEY,
    project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    sub_agent_id    TEXT NOT NULL REFERENCES sub_agents(id) ON DELETE CASCADE,
    file_path       TEXT NOT NULL,
    hunk_header     TEXT,
    line_index      INTEGER NOT NULL,
    old_line        INTEGER,
    new_line        INTEGER,
    code_snippet    TEXT NOT NULL,
    comment_text    TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'fixing' CHECK (status IN ('fixing', 'fixed')),
    created_at      INTEGER NOT NULL,
    fixed_at        INTEGER
);
CREATE INDEX IF NOT EXISTS idx_diff_annotations_agent ON diff_annotations(sub_agent_id, file_path, status);

-- 14. characters (Sub-agent & role persona library: tag / name / description / system_prompt.
--     default_* + permission_policy are legacy columns kept for compatibility and ignored.)
CREATE TABLE IF NOT EXISTS characters (
    id                  TEXT PRIMARY KEY,
    name                TEXT NOT NULL,
    tag                 TEXT NOT NULL,
    builtin             INTEGER NOT NULL DEFAULT 0,
    system_prompt       TEXT NOT NULL,
    description         TEXT NOT NULL DEFAULT '',
    default_cli         TEXT NOT NULL DEFAULT 'claude',
    default_model_id    TEXT NOT NULL DEFAULT '',
    default_thinking    TEXT NOT NULL DEFAULT 'medium',
    default_context     TEXT NOT NULL DEFAULT '200k',
    default_fast        INTEGER NOT NULL DEFAULT 0,
    permission_policy   TEXT NOT NULL DEFAULT 'bypass',
    created_at          INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL
);

-- 15. hooks (Event-driven automation hooks)
CREATE TABLE IF NOT EXISTS hooks (
    id              TEXT PRIMARY KEY,
    scope           TEXT NOT NULL DEFAULT 'global' CHECK (scope IN ('global', 'project')),
    project_id      TEXT REFERENCES projects(id) ON DELETE CASCADE,
    name            TEXT NOT NULL,
    event           TEXT NOT NULL CHECK (event IN ('worktree.setup', 'worktree.teardown', 'subagent.done', 'subagent.stalled', 'worktree.merged', 'decision.created', 'meeting.concluded')),
    action_type     TEXT NOT NULL CHECK (action_type IN ('shell', 'powershell', 'webhook', 'notify', 'notification')),
    target_value    TEXT NOT NULL,
    enabled         INTEGER NOT NULL DEFAULT 1,
    last_run_at     INTEGER,
    last_status     TEXT NOT NULL DEFAULT 'idle' CHECK (last_status IN ('idle', 'ok', 'error')),
    last_output     TEXT,
    created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_hooks_event ON hooks(event, enabled);

-- 16. schedules & 17. schedule_runs (Croner + Heartbeat tasks + Scheduled Automations)
CREATE TABLE IF NOT EXISTS schedules (
    id                        TEXT PRIMARY KEY,
    name                      TEXT NOT NULL,
    target_kind               TEXT NOT NULL DEFAULT 'anna' CHECK (target_kind IN ('anna', 'project')),
    project_id                TEXT REFERENCES projects(id) ON DELETE CASCADE,
    trigger_kind              TEXT NOT NULL DEFAULT 'interval' CHECK (trigger_kind IN ('cron', 'interval')),
    cron_expr                 TEXT,
    interval_minutes          INTEGER,
    prompt                    TEXT NOT NULL,
    enabled                   INTEGER NOT NULL DEFAULT 1,
    precheck_cmd              TEXT,
    precheck_timeout_sec      INTEGER NOT NULL DEFAULT 60,
    missed_run_grace_minutes  INTEGER NOT NULL DEFAULT 30,
    once                      INTEGER NOT NULL DEFAULT 0,
    session_mode              TEXT NOT NULL DEFAULT 'fresh' CHECK (session_mode IN ('fresh', 'reuse')),
    results_to                TEXT NOT NULL DEFAULT 'bot',
    next_run_at               INTEGER,
    last_run_at               INTEGER,
    last_status               TEXT NOT NULL DEFAULT 'idle' CHECK (last_status IN ('idle', 'running', 'ok', 'error', 'skipped_precheck')),
    run_count                 INTEGER NOT NULL DEFAULT 0,
    created_at                INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_schedules_due ON schedules(enabled, next_run_at);

CREATE TABLE IF NOT EXISTS schedule_runs (
    id              TEXT PRIMARY KEY,
    schedule_id     TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
    status          TEXT NOT NULL CHECK (status IN ('running', 'ok', 'error', 'skipped_precheck')),
    output_summary  TEXT,
    started_at      INTEGER NOT NULL,
    finished_at     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_schedule_runs_sched ON schedule_runs(schedule_id, started_at DESC);

-- 18. cli_accounts (Single-active mutually exclusive local CLI account registry)
CREATE TABLE IF NOT EXISTS cli_accounts (
    id              TEXT PRIMARY KEY,
    cli_driver      TEXT NOT NULL CHECK (length(trim(cli_driver)) > 0),
    label           TEXT NOT NULL,
    account_email   TEXT,
    plan_label      TEXT,
    is_active       INTEGER NOT NULL DEFAULT 0,
    last_login_at   INTEGER,
    created_at      INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_cli_accounts_single_active
  ON cli_accounts(cli_driver) WHERE is_active = 1;

-- 19. calendar_events (Calendar & Agenda persistence)
CREATE TABLE IF NOT EXISTS calendar_events (
    id              TEXT PRIMARY KEY,
    date            TEXT NOT NULL,
    time            TEXT NOT NULL DEFAULT '09:00',
    title           TEXT NOT NULL,
    color           TEXT,
    tag             TEXT,
    bot_id          TEXT,
    done            INTEGER NOT NULL DEFAULT 0,
    end_date        TEXT,
    end_time        TEXT,
    all_day         INTEGER NOT NULL DEFAULT 0,
    notes_md        TEXT,
    todos_json      TEXT,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_calendar_events_date ON calendar_events(date, time);

-- 19b. bookmarks (Calendar 「收藏区」: saved articles / links / notes)
CREATE TABLE IF NOT EXISTS bookmarks (
    id              TEXT PRIMARY KEY,
    title           TEXT NOT NULL,
    category        TEXT NOT NULL DEFAULT '未分类',
    url             TEXT,
    author          TEXT,
    summary         TEXT NOT NULL DEFAULT '',
    tags_json       TEXT,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bookmarks_category ON bookmarks(category, created_at);

-- 20-21. (Retired: group_chats & group_chat_messages removed in personal edition;
--        legacy tables in existing SQLite files are left untouched and ignored harmlessly.)

-- 22. agent_turns & 23. agent_traces (v5, additive: live agent execution audit trail)
CREATE TABLE IF NOT EXISTS agent_turns (
    turn_id          TEXT PRIMARY KEY,
    scope_kind       TEXT NOT NULL,
    scope_id         TEXT NOT NULL,
    scope_name       TEXT NOT NULL DEFAULT '',
    project_id       TEXT,
    cli              TEXT NOT NULL,
    status           TEXT NOT NULL DEFAULT 'running',
    step_count       INTEGER NOT NULL DEFAULT 0,
    tool_call_count  INTEGER NOT NULL DEFAULT 0,
    started_at       INTEGER NOT NULL,
    ended_at         INTEGER,
    duration_ms      INTEGER
);
CREATE INDEX IF NOT EXISTS idx_agent_turns_started ON agent_turns(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_turns_status ON agent_turns(status);

CREATE TABLE IF NOT EXISTS agent_traces (
    seq          INTEGER PRIMARY KEY AUTOINCREMENT,
    turn_id      TEXT NOT NULL,
    item_id      TEXT NOT NULL,
    scope_kind   TEXT NOT NULL,
    scope_id     TEXT NOT NULL,
    scope_name   TEXT NOT NULL DEFAULT '',
    project_id   TEXT,
    kind         TEXT NOT NULL,
    ts           INTEGER NOT NULL,
    item_json    TEXT NOT NULL,
    UNIQUE (turn_id, item_id)
);
CREATE INDEX IF NOT EXISTS idx_agent_traces_ts ON agent_traces(ts DESC, seq DESC);
CREATE INDEX IF NOT EXISTS idx_agent_traces_scope ON agent_traces(scope_kind, scope_id, ts DESC);
CREATE INDEX IF NOT EXISTS idx_agent_traces_turn ON agent_traces(turn_id);

-- 24. chat_queue (additive: messages waiting for a conversation's running turn; the human message is
--     created only when the item is dequeued). Order: steer items first, then by ord (insertion / steer time).
CREATE TABLE IF NOT EXISTS chat_queue (
    id                TEXT PRIMARY KEY,
    conversation_key  TEXT NOT NULL,
    channel           TEXT NOT NULL CHECK (channel IN ('anna', 'project', 'sub_agent')),
    project_id        TEXT,
    sub_agent_id      TEXT,
    text              TEXT NOT NULL,
    attachments_json  TEXT,
    mentions_json     TEXT,
    sidechat_context_json TEXT,
    mode              TEXT NOT NULL DEFAULT 'queue' CHECK (mode IN ('queue', 'steer')),
    routed_from       TEXT,
    ord               INTEGER NOT NULL,
    created_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_queue_conv ON chat_queue(conversation_key, ord);

-- 25. recovery_tasks (additive: restart/crash/network auto-recovery ledger)
CREATE TABLE IF NOT EXISTS recovery_tasks (
    conversation_key  TEXT PRIMARY KEY,
    channel           TEXT NOT NULL CHECK (channel IN ('anna', 'project', 'sub_agent')),
    project_id        TEXT,
    sub_agent_id      TEXT,
    turn_id           TEXT,
    original_prompt   TEXT NOT NULL,
    external_sid      TEXT,
    worktree_path     TEXT,
    reason            TEXT NOT NULL DEFAULT 'running'
                      CHECK (reason IN ('running', 'network_disconnect', 'restart_pending')),
    status            TEXT NOT NULL DEFAULT 'active'
                      CHECK (status IN ('active', 'waiting_network', 'resuming', 'completed', 'cancelled', 'exhausted', 'failed')),
    error_reason      TEXT,
    was_replying      INTEGER NOT NULL DEFAULT 0,
    attempts          INTEGER NOT NULL DEFAULT 0,
    max_retries       INTEGER NOT NULL DEFAULT 3,
    created_at        INTEGER NOT NULL,
    updated_at        INTEGER NOT NULL,
    last_attempt_at   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_recovery_tasks_status ON recovery_tasks(status, updated_at);

-- 26. session_checkpoints (V2: 80k token rolling context distillation snapshots)
CREATE TABLE IF NOT EXISTS session_checkpoints (
    id                TEXT PRIMARY KEY,
    conversation_key  TEXT NOT NULL,
    upto_seq_id       INTEGER NOT NULL,
    trigger_tokens    INTEGER NOT NULL,
    distilled_md      TEXT NOT NULL,
    previous_sid      TEXT,
    created_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_session_checkpoints_conv
  ON session_checkpoints(conversation_key, created_at DESC);

-- 27. external_mcp_servers (Centralized external MCP server registry with group/project/agent targeting)
CREATE TABLE IF NOT EXISTS external_mcp_servers (
    id                          TEXT PRIMARY KEY,
    name                        TEXT NOT NULL UNIQUE COLLATE NOCASE,
    description                 TEXT NOT NULL DEFAULT '',
    enabled                     INTEGER NOT NULL DEFAULT 1,
    transport                   TEXT NOT NULL CHECK (transport IN ('stdio', 'http', 'sse')),
    command                     TEXT,
    args_json                   TEXT NOT NULL DEFAULT '[]',
    env_json                    TEXT NOT NULL DEFAULT '{}',
    url                         TEXT,
    headers_json                TEXT NOT NULL DEFAULT '{}',
    scope                       TEXT NOT NULL DEFAULT 'global' CHECK (scope IN ('global', 'targeted')),
    target_group_ids_json       TEXT NOT NULL DEFAULT '[]',
    target_project_ids_json     TEXT NOT NULL DEFAULT '[]',
    target_sub_agent_ids_json   TEXT NOT NULL DEFAULT '[]',
    created_at                  INTEGER NOT NULL,
    updated_at                  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_external_mcp_enabled
  ON external_mcp_servers(enabled, scope, created_at);

-- 28. deliverables (Briefing 「交付面板」: user-facing files/links/packages ready for inspection)
CREATE TABLE IF NOT EXISTS deliverables (
    id              TEXT PRIMARY KEY,
    project_id      TEXT,
    project_name    TEXT,
    sub_agent_id    TEXT,
    worker_code     TEXT,
    title           TEXT NOT NULL,
    summary         TEXT,
    path            TEXT NOT NULL,
    kind            TEXT NOT NULL DEFAULT 'other',
    status          TEXT NOT NULL DEFAULT 'pending',
    viewed_at       INTEGER,
    archived_at     INTEGER,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_deliverables_status_created
  ON deliverables(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_deliverables_project_created
  ON deliverables(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_deliverables_path
  ON deliverables(path);

-- 29. plugin_agent_profiles (Right-pane plugin assistant profiles created via host.agents.create; additive)
CREATE TABLE IF NOT EXISTS plugin_agent_profiles (
    id            TEXT PRIMARY KEY,
    plugin_id     TEXT NOT NULL,
    name          TEXT NOT NULL,
    role          TEXT,
    instructions  TEXT,
    cli_driver    TEXT,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_plugin_agent_profiles_name
  ON plugin_agent_profiles(plugin_id, name);

-- 30. plugin_agent_sessions (ISOLATED plugin-scoped conversations; never touch messages / anna:global)
CREATE TABLE IF NOT EXISTS plugin_agent_sessions (
    id            TEXT PRIMARY KEY,
    plugin_id     TEXT NOT NULL,
    agent_id      TEXT NOT NULL,
    scope_key     TEXT NOT NULL,
    title         TEXT,
    external_sid  TEXT,
    sid_cli       TEXT,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_plugin_agent_sessions_scope
  ON plugin_agent_sessions(plugin_id, agent_id, scope_key);

-- 31. plugin_agent_messages (history of plugin_agent_sessions)
CREATE TABLE IF NOT EXISTS plugin_agent_messages (
    id            TEXT PRIMARY KEY,
    session_id    TEXT NOT NULL,
    role          TEXT NOT NULL,
    text          TEXT NOT NULL,
    refs_json     TEXT,
    is_error      INTEGER NOT NULL DEFAULT 0,
    created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_plugin_agent_messages_session
  ON plugin_agent_messages(session_id, created_at);

-- 32. task_cards (Briefing V2: independent delivery-round ledger decoupled from warm sub_agent slots)
CREATE TABLE IF NOT EXISTS task_cards (
    id                      TEXT PRIMARY KEY,
    project_id              TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    seq                     INTEGER NOT NULL,
    code                    TEXT NOT NULL,
    sub_agent_id            TEXT,
    worker_code             TEXT NOT NULL DEFAULT '',
    from_card_id            TEXT,
    release_id              TEXT,
    kind                    TEXT NOT NULL DEFAULT 'code',
    title                   TEXT NOT NULL,
    goal_summary            TEXT,
    items_json              TEXT NOT NULL DEFAULT '[]',
    feedback_md             TEXT,
    status                  TEXT NOT NULL DEFAULT 'running',
    live_phase              TEXT,
    live_summary            TEXT,
    base_commit             TEXT,
    head_commit             TEXT,
    card_base_commit        TEXT,
    commits_json            TEXT NOT NULL DEFAULT '[]',
    merged_commit           TEXT,
    diff_add                INTEGER NOT NULL DEFAULT 0,
    diff_del                INTEGER NOT NULL DEFAULT 0,
    card_diff_add           INTEGER,
    card_diff_del           INTEGER,
    changed_files_json      TEXT NOT NULL DEFAULT '[]',
    verify_passed           INTEGER,
    affected_channels_json  TEXT NOT NULL DEFAULT '[]',
    released_channels_json  TEXT NOT NULL DEFAULT '[]',
    created_at              INTEGER NOT NULL,
    updated_at              INTEGER NOT NULL,
    merged_at               INTEGER,
    released_at             INTEGER,
    archived_at             INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_task_cards_project_code
  ON task_cards(project_id, code);
CREATE INDEX IF NOT EXISTS idx_task_cards_project_status
  ON task_cards(project_id, status, seq DESC);
CREATE INDEX IF NOT EXISTS idx_task_cards_subagent
  ON task_cards(sub_agent_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_task_cards_release
  ON task_cards(release_id);

-- 33. releases (Briefing V2: Commit-on-Success release ledger & R-xxx archive packages)
CREATE TABLE IF NOT EXISTS releases (
    id                      TEXT PRIMARY KEY,
    project_id              TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    seq                     INTEGER NOT NULL,
    code                    TEXT NOT NULL,
    status                  TEXT NOT NULL DEFAULT 'packaging',
    target_commit           TEXT NOT NULL,
    prev_release_commit     TEXT,
    channels_json           TEXT NOT NULL DEFAULT '[]',
    card_ids_json           TEXT NOT NULL DEFAULT '[]',
    untracked_commits_json  TEXT NOT NULL DEFAULT '[]',
    summary_md              TEXT,
    artifacts_json          TEXT NOT NULL DEFAULT '[]',
    error_message           TEXT,
    created_at              INTEGER NOT NULL,
    updated_at              INTEGER NOT NULL,
    released_at             INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_releases_project_code
  ON releases(project_id, code);
CREATE INDEX IF NOT EXISTS idx_releases_project_status
  ON releases(project_id, status, seq DESC);

-- 34. role_profiles (Unified Role & Execution Policy templates — single source of truth)
CREATE TABLE IF NOT EXISTS role_profiles (
    id                    TEXT PRIMARY KEY,
    code                  TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name                  TEXT NOT NULL,
    description           TEXT NOT NULL DEFAULT '',
    group_id              TEXT,
    group_ids_json        TEXT,
    isolation_mode        TEXT NOT NULL DEFAULT 'worktree',
    primary_model_json    TEXT NOT NULL,
    fallback_model_json   TEXT,
    role_prompt           TEXT NOT NULL DEFAULT '',
    skills_json           TEXT NOT NULL DEFAULT '[]',
    tool_policy_json      TEXT NOT NULL DEFAULT '{}',
    bypass_orchestrator   INTEGER NOT NULL DEFAULT 0,
    builtin               INTEGER NOT NULL DEFAULT 0,
    created_at            INTEGER NOT NULL,
    updated_at            INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_role_profiles_code ON role_profiles(code);

-- 34b. role_groups (Role Library category tabs: built-in 编程 + 未分组 + user custom groups)
CREATE TABLE IF NOT EXISTS role_groups (
    id                    TEXT PRIMARY KEY,
    name                  TEXT NOT NULL UNIQUE COLLATE NOCASE,
    sort_order            INTEGER NOT NULL DEFAULT 100,
    builtin               INTEGER NOT NULL DEFAULT 0,
    created_at            INTEGER NOT NULL,
    updated_at            INTEGER NOT NULL
);

-- 35. skill_groups (Custom user-defined groups for organizing Skills)
CREATE TABLE IF NOT EXISTS skill_groups (
    id                      TEXT PRIMARY KEY,               -- sgrp_<uuidv7>
    name                    TEXT NOT NULL UNIQUE COLLATE NOCASE,
    color                   TEXT,
    sort_order              INTEGER NOT NULL DEFAULT 0,
    created_at              INTEGER NOT NULL,
    updated_at              INTEGER NOT NULL
);

-- 37. managed_skills (Canonical ANNA-managed skills stored in ~/.anna/skills/<slug>/)
CREATE TABLE IF NOT EXISTS managed_skills (
    id                      TEXT PRIMARY KEY,               -- mskill_<uuidv7>
    slug                    TEXT NOT NULL UNIQUE,           -- lowercase hyphenated folder name
    name                    TEXT NOT NULL,
    description             TEXT NOT NULL DEFAULT '',
    enabled                 INTEGER NOT NULL DEFAULT 1,
    scope                   TEXT NOT NULL DEFAULT 'global' CHECK (scope IN ('global', 'targeted')),
    bindings_json           TEXT NOT NULL DEFAULT '{"groupIds":[],"projectIds":[],"subAgentIds":[]}',
    cli_targets_json        TEXT NOT NULL DEFAULT '["antigravity","codex","opencode"]',
    group_id                TEXT,
    tags_json               TEXT NOT NULL DEFAULT '[]',
    origin_kind             TEXT NOT NULL DEFAULT 'local_dir',
    source_url              TEXT,
    source_subpath          TEXT,
    tracked_ref             TEXT,
    installed_commit        TEXT,
    latest_upstream_commit  TEXT,
    skill_md_sha256         TEXT NOT NULL DEFAULT '',
    tree_digest             TEXT,
    has_scripts             INTEGER NOT NULL DEFAULT 0,
    trust_fingerprint       TEXT,
    created_at              INTEGER NOT NULL,
    updated_at              INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_managed_skills_enabled_scope ON managed_skills(enabled, scope);
CREATE INDEX IF NOT EXISTS idx_managed_skills_group ON managed_skills(group_id);

-- 38. external_skill_overrides (Non-destructive enable/target/group/tags overrides for unmanaged discovered skills)
CREATE TABLE IF NOT EXISTS external_skill_overrides (
    canonical_key           TEXT PRIMARY KEY,               -- normalized "<source>:<slug>"
    enabled                 INTEGER NOT NULL DEFAULT 1,
    cli_targets_json        TEXT,
    group_id                TEXT,
    tags_json               TEXT NOT NULL DEFAULT '[]',
    dismissed_issue_codes   TEXT NOT NULL DEFAULT '[]',
    updated_at              INTEGER NOT NULL
);

-- 39. project_release_channels (Release V2.5: per-channel independent version & Git commit watermarks)
CREATE TABLE IF NOT EXISTS project_release_channels (
    project_id              TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    channel_id              TEXT NOT NULL COLLATE NOCASE,
    display_name            TEXT NOT NULL DEFAULT '',
    mode                    TEXT NOT NULL DEFAULT 'script',
    kind                    TEXT,
    source                  TEXT NOT NULL DEFAULT 'declared',
    version                 TEXT,
    last_release_id         TEXT,
    last_release_code       TEXT,
    last_release_commit     TEXT,
    last_released_at        INTEGER,
    artifacts_json          TEXT NOT NULL DEFAULT '[]',
    retired_at              INTEGER,
    created_at              INTEGER NOT NULL,
    updated_at              INTEGER NOT NULL,
    PRIMARY KEY (project_id, channel_id)
);
CREATE INDEX IF NOT EXISTS idx_proj_release_channels_active
  ON project_release_channels(project_id, retired_at);

-- 40. agent_profiles (Wave 2 N-P0-1: Restrained Bot Profiles — ZERO hidden systemPrompt)
CREATE TABLE IF NOT EXISTS agent_profiles (
    id                      TEXT PRIMARY KEY,
    name                    TEXT NOT NULL,
    icon                    TEXT NOT NULL DEFAULT 'cpu',
    color                   TEXT NOT NULL DEFAULT '#88C0D0',
    provider                TEXT,
    model                   TEXT,
    thinking                TEXT,
    isolation_mode          TEXT NOT NULL DEFAULT 'worktree',
    bypass_orchestrator     INTEGER NOT NULL DEFAULT 0,
    tool_policy_json        TEXT NOT NULL DEFAULT '{}',
    skills_json             TEXT NOT NULL DEFAULT '[]',
    schedule_ids_json       TEXT NOT NULL DEFAULT '[]',
    notes                   TEXT NOT NULL DEFAULT '',
    is_builtin              INTEGER NOT NULL DEFAULT 0,
    created_at              INTEGER NOT NULL,
    updated_at              INTEGER NOT NULL
);

-- 41. project_team_templates (Wave 2 N-P0-1: Project-level / reusable Bot team presets)
CREATE TABLE IF NOT EXISTS project_team_templates (
    id                      TEXT PRIMARY KEY,
    project_id              TEXT REFERENCES projects(id) ON DELETE CASCADE,
    name                    TEXT NOT NULL,
    description             TEXT NOT NULL DEFAULT '',
    members_json            TEXT NOT NULL DEFAULT '[]',
    created_at              INTEGER NOT NULL,
    updated_at              INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_project_team_templates_proj
  ON project_team_templates(project_id, updated_at DESC);

-- 42. bot_scoped_memory (Wave 2 N-P0-1: Opt-in isolated private Bot notes; never pollutes global_memory)
CREATE TABLE IF NOT EXISTS bot_scoped_memory (
    id                      TEXT PRIMARY KEY,
    profile_id              TEXT NOT NULL REFERENCES agent_profiles(id) ON DELETE CASCADE,
    project_id              TEXT REFERENCES projects(id) ON DELETE CASCADE,
    content                 TEXT NOT NULL,
    created_at              INTEGER NOT NULL,
    updated_at              INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bot_scoped_memory_lookup
  ON bot_scoped_memory(profile_id, project_id, updated_at DESC);

-- 43. collab_runs (Wave 2 N-P0-2: Durable Collaboration Runs with consumer_generation fencing & nesting guard)
CREATE TABLE IF NOT EXISTS collab_runs (
    id                      TEXT PRIMARY KEY,
    project_id              TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title                   TEXT NOT NULL,
    mode                    TEXT NOT NULL DEFAULT 'supervised' CHECK (mode IN ('supervised', 'handoff')),
    status                  TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'failed', 'cancelled')),
    consumer_generation     INTEGER NOT NULL DEFAULT 1,
    max_nesting_depth       INTEGER NOT NULL DEFAULT 1,
    consecutive_failures    INTEGER NOT NULL DEFAULT 0,
    created_at              INTEGER NOT NULL,
    updated_at              INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_collab_runs_proj ON collab_runs(project_id, updated_at DESC);

-- 44. collab_dispatches (Wave 2 N-P0-2: DAG Dispatches with nesting depth & structured effects receipt)
CREATE TABLE IF NOT EXISTS collab_dispatches (
    id                      TEXT PRIMARY KEY,
    run_id                  TEXT NOT NULL REFERENCES collab_runs(id) ON DELETE CASCADE,
    project_id              TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    parent_dispatch_id      TEXT,
    origin_slot_id          TEXT,
    nesting_depth           INTEGER NOT NULL DEFAULT 1,
    target_sub_agent_id     TEXT,
    profile_id              TEXT,
    target_host_id          TEXT,
    depends_on_json         TEXT NOT NULL DEFAULT '[]',
    task_title              TEXT NOT NULL,
    prompt_md               TEXT NOT NULL,
    status                  TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dispatched', 'running', 'waiting_question', 'completed', 'failed', 'cancelled')),
    effects_json            TEXT,
    residual_resources_json TEXT NOT NULL DEFAULT '[]',
    attempt_count           INTEGER NOT NULL DEFAULT 1,
    error_message           TEXT,
    created_at              INTEGER NOT NULL,
    updated_at              INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_collab_dispatches_run ON collab_dispatches(run_id, created_at ASC);

-- 45. collab_deliveries (Wave 2 N-P0-2: Strict FIFO Delivery queue with explicit ACK & generation fencing)
CREATE TABLE IF NOT EXISTS collab_deliveries (
    seq_no                  INTEGER PRIMARY KEY AUTOINCREMENT,
    id                      TEXT NOT NULL UNIQUE,
    run_id                  TEXT NOT NULL REFERENCES collab_runs(id) ON DELETE CASCADE,
    dispatch_id             TEXT NOT NULL REFERENCES collab_dispatches(id) ON DELETE CASCADE,
    recipient_slot_id       TEXT NOT NULL DEFAULT 'anna:global',
    kind                    TEXT NOT NULL,
    payload_summary         TEXT NOT NULL,
    payload_json            TEXT NOT NULL DEFAULT '{}',
    consumer_generation     INTEGER NOT NULL DEFAULT 1,
    acked_at                INTEGER,
    acked_by                TEXT,
    created_at              INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_collab_deliveries_fifo
  ON collab_deliveries(recipient_slot_id, acked_at, seq_no ASC);

-- 46. collab_questions (Wave 2 N-P0-2: Durable ask --resume <message_id> blocking Q&A across restarts)
CREATE TABLE IF NOT EXISTS collab_questions (
    id                      TEXT PRIMARY KEY,
    run_id                  TEXT NOT NULL REFERENCES collab_runs(id) ON DELETE CASCADE,
    dispatch_id             TEXT NOT NULL REFERENCES collab_dispatches(id) ON DELETE CASCADE,
    sub_agent_id            TEXT,
    message_id              TEXT NOT NULL UNIQUE,
    question_md             TEXT NOT NULL,
    options_json            TEXT NOT NULL DEFAULT '[]',
    status                  TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'answered', 'cancelled')),
    answer_text             TEXT,
    answered_by             TEXT,
    answered_at             INTEGER,
    resumed_at              INTEGER,
    created_at              INTEGER NOT NULL,
    updated_at              INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_collab_questions_msg ON collab_questions(message_id);

-- 47. collab_federation (Wave 2 N-P0-3: Cross-host Federated Dispatches with monotonic sequence ACK checkpoints)
CREATE TABLE IF NOT EXISTS collab_federation (
    id                      TEXT PRIMARY KEY,
    dispatch_id             TEXT NOT NULL REFERENCES collab_dispatches(id) ON DELETE CASCADE,
    run_id                  TEXT NOT NULL REFERENCES collab_runs(id) ON DELETE CASCADE,
    logical_address         TEXT NOT NULL UNIQUE,
    source_host_id          TEXT NOT NULL,
    target_host_id          TEXT NOT NULL,
    remote_sub_agent_id     TEXT,
    last_acked_seq          INTEGER NOT NULL DEFAULT 0,
    remote_status           TEXT NOT NULL DEFAULT 'dispatched',
    last_sync_at            INTEGER NOT NULL,
    error_message           TEXT,
    created_at              INTEGER NOT NULL,
    updated_at              INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_collab_federation_target ON collab_federation(target_host_id, updated_at DESC);

-- 48. push_tokens (Wave 2 O-P1-1: Persisted offline Push token registrations bound per deviceId)
CREATE TABLE IF NOT EXISTS push_tokens (
    endpoint_or_token       TEXT PRIMARY KEY,
    token_id                TEXT NOT NULL UNIQUE,
    device_id               TEXT NOT NULL,
    platform                TEXT NOT NULL,
    registered_at           INTEGER NOT NULL,
    last_used_at            INTEGER
);
CREATE INDEX IF NOT EXISTS idx_push_tokens_device ON push_tokens(device_id);

-- 49. plugin_v2_consents (Wave 3 N-P1-3: Persisted Plugin Protocol 2.0 consent fingerprints across restarts)
CREATE TABLE IF NOT EXISTS plugin_v2_consents (
    canonical_id            TEXT PRIMARY KEY,
    approved_fingerprint    TEXT NOT NULL,
    approved_at             INTEGER NOT NULL
);

-- 50. plugin_v2_registrations (R2-P0-09: Persisted Plugin Protocol 2.0 registrations across daemon restarts)
CREATE TABLE IF NOT EXISTS plugin_v2_registrations (
    canonical_id            TEXT PRIMARY KEY,
    version                 TEXT NOT NULL,
    permissions_json        TEXT NOT NULL DEFAULT '[]',
    subscribed_events_json  TEXT NOT NULL DEFAULT '[]',
    tools_json              TEXT NOT NULL DEFAULT '[]',
    current_fingerprint     TEXT NOT NULL,
    updated_at              INTEGER NOT NULL
);

-- 51. join_groups (Orchestration V2: Persistent joinGroup barrier for single aggregated Auto-Wake)
CREATE TABLE IF NOT EXISTS join_groups (
    group_id                TEXT PRIMARY KEY,
    project_id              TEXT NOT NULL,
    expected_count          INTEGER NOT NULL DEFAULT 1,
    join_policy             TEXT NOT NULL DEFAULT 'all_settled',
    status                  TEXT NOT NULL DEFAULT 'open',
    settled_members_json    TEXT NOT NULL DEFAULT '[]',
    created_at              INTEGER NOT NULL,
    settled_at              INTEGER
);
CREATE INDEX IF NOT EXISTS idx_join_groups_project_status ON join_groups(project_id, status);

-- 52. memory_nodes (Memory V2: Unified L0-L3 four-layer hierarchical memory tree)
CREATE TABLE IF NOT EXISTS memory_nodes (
    id                      TEXT PRIMARY KEY,
    uri                     TEXT NOT NULL UNIQUE,
    layer                   TEXT NOT NULL CHECK (layer IN ('l0', 'l1', 'l2', 'l3')),
    scope_prefix            TEXT NOT NULL,
    domain                  TEXT,
    project_id              TEXT,
    plugin_id               TEXT,
    category                TEXT NOT NULL DEFAULT 'fact',
    title                   TEXT NOT NULL DEFAULT '',
    content                 TEXT NOT NULL,
    summary                 TEXT,
    tags_json               TEXT NOT NULL DEFAULT '[]',
    source                  TEXT NOT NULL DEFAULT 'anna',
    source_ref              TEXT,
    confidence              REAL NOT NULL DEFAULT 1.0,
    hit_count               INTEGER NOT NULL DEFAULT 0,
    last_hit_at             INTEGER,
    superseded_by           TEXT,
    expires_at              INTEGER,
    is_active               INTEGER NOT NULL DEFAULT 1,
    created_at              INTEGER NOT NULL,
    updated_at              INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memory_nodes_active_layer ON memory_nodes(is_active, layer, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_memory_nodes_scope ON memory_nodes(is_active, scope_prefix);
CREATE INDEX IF NOT EXISTS idx_memory_nodes_project ON memory_nodes(is_active, project_id);
CREATE INDEX IF NOT EXISTS idx_memory_nodes_domain ON memory_nodes(is_active, domain);
CREATE INDEX IF NOT EXISTS idx_memory_nodes_source_ref ON memory_nodes(source_ref);
CREATE INDEX IF NOT EXISTS idx_memory_nodes_expires ON memory_nodes(is_active, expires_at);
`;

function ensureColumn(db: Database, table: string, column: string, definition: string): void {
  const cols = db.query(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function readExistingSchemaVersion(db: Database): number | null {
  const hasTable = db
    .query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'system_state' LIMIT 1")
    .get();
  if (!hasTable) return null;
  const row = db
    .query("SELECT schema_version FROM system_state WHERE id = 'singleton'")
    .get() as { schema_version: number } | null;
  return row ? Number(row.schema_version) : null;
}

export function runMigrationsAndSeed(db: Database): void {
  const userVerRow = db.query("PRAGMA user_version").get() as { user_version?: number } | null;
  const currentUserVersion = Number(userVerRow?.user_version ?? 0);
  const previousSchemaVersion = readExistingSchemaVersion(db);
  const schemaAlreadyCurrent =
    currentUserVersion === SCHEMA_USER_VERSION &&
    previousSchemaVersion !== null &&
    previousSchemaVersion >= SCHEMA_VERSION;

  if (!schemaAlreadyCurrent) {
    db.exec(SCHEMA_DDL);

    // Additive migrations for existing v1 databases
    ensureColumn(db, "system_state", "permission_mode", "TEXT NOT NULL DEFAULT 'bypass'");
  ensureColumn(db, "system_state", "anna_bot_settings_json", "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn(db, "system_state", "settings_ext_json", "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn(db, "projects", "bot_kind", "TEXT NOT NULL DEFAULT 'dev'");
  ensureColumn(db, "projects", "group_id", "TEXT");
  ensureColumn(db, "projects", "avatar_id", "TEXT");
  ensureColumn(db, "projects", "system_prompt", "TEXT");
  ensureColumn(db, "projects", "model_config_json", "TEXT");
  ensureColumn(db, "messages", "attachments_json", "TEXT");
  // Characters decoupled from CLI/model: persona-only (tag / name / description / systemPrompt)
  ensureColumn(db, "characters", "description", "TEXT NOT NULL DEFAULT ''");

  // Additive v6: which CLI produced the persisted conversation sid (NULL = legacy → assume current CLI)
  ensureColumn(db, "system_state", "anna_external_sid_cli", "TEXT");
  ensureColumn(db, "system_state", "anna_pending_cli_handoff_json", "TEXT");
  ensureColumn(db, "system_state", "anna_last_error_json", "TEXT");
  ensureColumn(db, "system_state", "anna_last_failed_prompt", "TEXT");
  ensureColumn(db, "projects", "orchestrator_external_sid_cli", "TEXT");
  // Additive v6: native token usage per agent turn (NULL = the CLI did not report that field)
  ensureColumn(db, "agent_turns", "model_id", "TEXT");
  ensureColumn(db, "agent_turns", "input_tokens", "INTEGER");
  ensureColumn(db, "agent_turns", "cache_creation_tokens", "INTEGER");
  ensureColumn(db, "agent_turns", "cache_read_tokens", "INTEGER");
  ensureColumn(db, "agent_turns", "output_tokens", "INTEGER");
  ensureColumn(db, "agent_turns", "thinking_tokens", "INTEGER");
  ensureColumn(db, "agent_turns", "cache_hit_pct", "REAL");
  db.exec("CREATE INDEX IF NOT EXISTS idx_agent_turns_scope ON agent_turns(scope_kind, scope_id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_agent_turns_cli ON agent_turns(cli)");
  // Additive v7: per sub-agent model / thinking (NULL = inherit the project bot's model on the same CLI)
  ensureColumn(db, "sub_agents", "model_id", "TEXT");
  ensureColumn(db, "sub_agents", "thinking", "TEXT");
  // Additive v8: optional per-project description and permission_policy override (NULL = inherit global)
  ensureColumn(db, "projects", "description", "TEXT");
  ensureColumn(db, "projects", "permission_policy", "TEXT");
  // Additive: project pin timestamp (NULL = unpinned, ms epoch = pinned)
  ensureColumn(db, "projects", "pinned_at", "INTEGER");
  // Additive: explicit user drag-reorder sort order (0 = default/unassigned, >= 1 = user-ordered)
  ensureColumn(db, "projects", "sort_order", "INTEGER NOT NULL DEFAULT 0");
  // Additive Briefing V2: project-scoped monotonic card/release sequence counters & multi-channel release list
  ensureColumn(db, "projects", "next_card_seq", "INTEGER NOT NULL DEFAULT 1");
  ensureColumn(db, "projects", "next_release_seq", "INTEGER NOT NULL DEFAULT 1");
  ensureColumn(db, "projects", "release_channels_json", "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, "projects", "release_profiles_json", "TEXT NOT NULL DEFAULT '[]'");
  // Additive Three-Tier Orchestration: per-project role roster (NULL enabled_roles = all global roles enabled)
  ensureColumn(db, "projects", "enabled_roles_json", "TEXT");
  ensureColumn(db, "projects", "role_overrides_json", "TEXT NOT NULL DEFAULT '{}'");
  // Additive Briefing V2: structured release profiles, agent-driven release tracking & manual/24h archive timestamp
  ensureColumn(db, "releases", "profile_id", "TEXT");
  ensureColumn(db, "releases", "profile_name", "TEXT");
  ensureColumn(db, "releases", "profile_mode", "TEXT");
  ensureColumn(db, "releases", "release_agent_id", "TEXT");
  ensureColumn(db, "releases", "live_summary", "TEXT");
  ensureColumn(db, "releases", "archived_at", "INTEGER");
  ensureColumn(db, "releases", "profile_kind", "TEXT");
  ensureColumn(db, "releases", "settles_cards", "INTEGER");
  ensureColumn(db, "task_cards", "commit_entries_json", "TEXT");
  // Additive official CLI context occupancy tracking on ANNA global session
  ensureColumn(db, "system_state", "anna_context_tokens", "INTEGER");
  ensureColumn(db, "system_state", "anna_context_window", "INTEGER");
  // Additive Briefing V2: live progress phase/summary mirrored from anna_post_update
  ensureColumn(db, "task_cards", "live_phase", "TEXT");
  ensureColumn(db, "task_cards", "live_summary", "TEXT");

  // Additive v9: V2 tri-modal workspace isolation, @-Handoff relay & 80k context distillation
  ensureColumn(db, "sub_agents", "isolation_mode", "TEXT NOT NULL DEFAULT 'worktree'");
  ensureColumn(db, "sub_agents", "direct_backup_path", "TEXT");
  ensureColumn(db, "sub_agents", "handoff_from_ids_json", "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, "sub_agents", "archived_at", "INTEGER");
  ensureColumn(db, "sub_agents", "review_notified_at", "INTEGER");
  ensureColumn(db, "sub_agents", "last_error_category", "TEXT");
  ensureColumn(db, "sub_agents", "last_error_code", "TEXT");
  ensureColumn(db, "sub_agents", "last_error_message", "TEXT");
  ensureColumn(db, "sub_agents", "last_error_recovery_hint", "TEXT");
  ensureColumn(db, "sub_agents", "last_error_at", "INTEGER");
  ensureColumn(db, "sub_agents", "last_error_recoverable", "INTEGER");
  ensureColumn(db, "sub_agents", "bypass_orchestrator", "INTEGER NOT NULL DEFAULT 0");
  // Explicit agent role ('companion' | 'worker'); NULL = inferred from bypass_orchestrator (backward compatible).
  ensureColumn(db, "sub_agents", "agent_role", "TEXT");
  ensureColumn(db, "sub_agents", "checklist_json", "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, "sub_agents", "task_summary", "TEXT");
  ensureColumn(db, "sub_agents", "interrupted_at", "INTEGER");
  ensureColumn(db, "sub_agents", "interrupted_prompt", "TEXT");
  ensureColumn(db, "sub_agents", "external_sid_cli", "TEXT");
  ensureColumn(db, "sub_agents", "pending_cli_handoff_json", "TEXT");
  ensureColumn(db, "sub_agents", "last_failed_prompt", "TEXT");
  // Additive Three-Tier Orchestration: bound role profile, static resolved role prompt & concurrency fallback reason
  ensureColumn(db, "sub_agents", "role_profile_id", "TEXT");
  ensureColumn(db, "sub_agents", "resolved_role_prompt", "TEXT");
  ensureColumn(db, "sub_agents", "fallback_reason", "TEXT");
  // Additive: active release binding (suppresses duplicate C-xxx cards) & official CLI context occupancy
  ensureColumn(db, "sub_agents", "active_release_id", "TEXT");
  ensureColumn(db, "sub_agents", "context_tokens", "INTEGER");
  ensureColumn(db, "sub_agents", "context_window", "INTEGER");
  // Additive (C-028): consecutive daemon-restart auto-resume safety valve (streak per round key).
  ensureColumn(db, "sub_agents", "restart_resume_streak", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "sub_agents", "restart_resume_round_key", "TEXT");
  // Additive (C-237): persists whether an interrupted turn had already entered `replying` state.
  ensureColumn(db, "recovery_tasks", "was_replying", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "task_cards", "live_phase", "TEXT");
  ensureColumn(db, "task_cards", "live_summary", "TEXT");
  ensureColumn(db, "task_cards", "cli_driver", "TEXT");
  ensureColumn(db, "task_cards", "model_id", "TEXT");
  ensureColumn(db, "task_cards", "thinking", "TEXT");
  ensureColumn(db, "task_cards", "branch", "TEXT");
  ensureColumn(db, "plan_steps", "isolation_mode", "TEXT NOT NULL DEFAULT 'worktree'");

  // Additive: cross-day / all-day calendar events (NULL end = same-day / open-ended)
  ensureColumn(db, "calendar_events", "end_date", "TEXT");
  ensureColumn(db, "calendar_events", "end_time", "TEXT");
  ensureColumn(db, "calendar_events", "all_day", "INTEGER NOT NULL DEFAULT 0");
  // Additive (C-184): rich Markdown notes & checkable sub-todo checklist on calendar events
  ensureColumn(db, "calendar_events", "notes_md", "TEXT");
  ensureColumn(db, "calendar_events", "todos_json", "TEXT");

  // Additive: Skills grouping & multi-tag columns (idempotent for future upgrades)
  ensureColumn(db, "managed_skills", "group_id", "TEXT");
  ensureColumn(db, "managed_skills", "tags_json", "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, "external_skill_overrides", "group_id", "TEXT");
  ensureColumn(db, "external_skill_overrides", "tags_json", "TEXT NOT NULL DEFAULT '[]'");

  // Additive v4 schedule automation columns
  ensureColumn(db, "schedules", "precheck_cmd", "TEXT");
  ensureColumn(db, "schedules", "precheck_timeout_sec", "INTEGER NOT NULL DEFAULT 60");
  ensureColumn(db, "schedules", "missed_run_grace_minutes", "INTEGER NOT NULL DEFAULT 30");
  ensureColumn(db, "schedules", "once", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "schedules", "session_mode", "TEXT NOT NULL DEFAULT 'fresh'");
  ensureColumn(db, "schedules", "results_to", "TEXT NOT NULL DEFAULT 'bot'");

  // Additive Release V2.5: release version/settlement metadata & per-channel card exemption/receipts
  ensureColumn(db, "releases", "version", "TEXT");
  ensureColumn(db, "releases", "settlement_kind", "TEXT NOT NULL DEFAULT 'build'");
  ensureColumn(db, "releases", "recorded_by", "TEXT");
  ensureColumn(db, "task_cards", "exempted_channels_json", "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, "task_cards", "channel_releases_json", "TEXT NOT NULL DEFAULT '{}'");

  // Additive (C-092): per-card net diff baseline & stats (NULL on legacy cards → fallback to diff_add/diff_del)
  ensureColumn(db, "task_cards", "card_base_commit", "TEXT");
  ensureColumn(db, "task_cards", "card_diff_add", "INTEGER");
  ensureColumn(db, "task_cards", "card_diff_del", "INTEGER");
  // Additive (C-245): Todo C-card planning fields (created without spawning an Agent; applied on one-click start)
  ensureColumn(db, "task_cards", "spec_md", "TEXT");
  ensureColumn(db, "task_cards", "planned_role_id", "TEXT");
  ensureColumn(db, "task_cards", "planned_worker_code", "TEXT");
  ensureColumn(db, "task_cards", "planned_isolation_mode", "TEXT");
  ensureColumn(db, "task_cards", "planned_allowed_paths_json", "TEXT");

  // Additive Wave 1 O-P0-1: human_action / external_link handover & structured high-risk preview
  ensureColumn(db, "decision_cards", "action_kind", "TEXT NOT NULL DEFAULT 'decision'");
  ensureColumn(db, "decision_cards", "external_url", "TEXT");
  ensureColumn(db, "decision_cards", "action_instructions", "TEXT");
  ensureColumn(db, "decision_cards", "risk_preview_json", "TEXT");
  // Additive (C-184): user_action external-blocker decision protocol (`kind` & `action_hint`)
  ensureColumn(db, "decision_cards", "kind", "TEXT NOT NULL DEFAULT 'decision'");
  ensureColumn(db, "decision_cards", "action_hint", "TEXT");
  // Additive (C-266 / Orch V2): hash-bound single-use approval payload & consumption timestamp
  ensureColumn(db, "decision_cards", "approval_binding_json", "TEXT");
  ensureColumn(db, "decision_cards", "approval_consumed_at", "INTEGER");
  // Additive (C-266 / Orch V2): joinGroup barrier columns on sub_agents & task_cards
  ensureColumn(db, "sub_agents", "join_group_id", "TEXT");
  ensureColumn(db, "sub_agents", "join_expected_count", "INTEGER");
  ensureColumn(db, "sub_agents", "join_policy", "TEXT");
  ensureColumn(db, "task_cards", "join_group_id", "TEXT");
  ensureColumn(db, "task_cards", "join_expected_count", "INTEGER");
  ensureColumn(db, "task_cards", "join_policy", "TEXT");
  // Additive (C-266 / Memory V2): scope_uri & domain hints on legacy global_memory
  ensureColumn(db, "global_memory", "scope_uri", "TEXT");
  ensureColumn(db, "global_memory", "domain", "TEXT");

  // Additive Wave 1 O-P0-3: per-project approved anna.yaml SHA-256 confirmation digest
  ensureColumn(db, "projects", "anna_yaml_approved_sha256", "TEXT");
  // Additive Wave 2 N-P0-1: AgentProfile binding on Worker/Bot slots
  ensureColumn(db, "sub_agents", "profile_id", "TEXT");
  // Additive C-113: Unified role_profiles execution sandbox & scopedMemory policy columns
  ensureColumn(db, "role_profiles", "tool_policy_json", "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn(db, "role_profiles", "bypass_orchestrator", "INTEGER NOT NULL DEFAULT 0");
  // Additive C-119: Role Library grouping & project bound team template ID
  ensureColumn(db, "role_profiles", "group_id", "TEXT");
  // Additive C-131: Multi-group many-to-many membership JSON (`groupIds: string[]`)
  ensureColumn(db, "role_profiles", "group_ids_json", "TEXT");
  // Additive C-189: Role-level directory/domain allowlist JSON (`allowedPaths: string[]`)
  ensureColumn(db, "role_profiles", "allowed_paths_json", "TEXT");
  ensureColumn(db, "projects", "active_team_id", "TEXT");
  // Additive Wave 3 P0-07: Mandatory repo automation script lock for external Fork PR worktrees
  ensureColumn(db, "sub_agents", "automation_locked", "INTEGER NOT NULL DEFAULT 0");
  // Additive Wave 3 N-P1-1: 0-Token Command Cron + human confirmation lock
  ensureColumn(db, "schedules", "kind", "TEXT NOT NULL DEFAULT 'agent'");
  ensureColumn(db, "schedules", "command_cmd", "TEXT");
  ensureColumn(db, "schedules", "approved_command_sha256", "TEXT");
  ensureColumn(db, "schedules", "requires_human_confirmation", "INTEGER NOT NULL DEFAULT 0");
  // Additive Wave 3 O-P1-3: Deliverables purpose layering & zero-cost auto-precheck JSON
  ensureColumn(db, "deliverables", "purpose", "TEXT NOT NULL DEFAULT 'deliverable'");
  ensureColumn(db, "deliverables", "precheck_json", "TEXT");
  // Additive (C-293): per-worker CLI work mode (e.g. code / work / plan / build)
  ensureColumn(db, "sub_agents", "work_mode", "TEXT");
  // Additive C-175: carry clamped right-panel PluginSidechatContext across queued/steered chat turns
  ensureColumn(db, "chat_queue", "sidechat_context_json", "TEXT");

  // Upgrade legacy schedules / schedule_runs CHECK constraints so 'skipped_precheck' is accepted safely
  const schedMeta = db
    .query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'schedules'")
    .get() as { sql: string } | null;
  if (schedMeta?.sql && !schedMeta.sql.includes("skipped_precheck")) {
    db.exec("PRAGMA foreign_keys = OFF;");
    try {
      db.exec(`
        BEGIN IMMEDIATE;
        CREATE TABLE schedules_v4 (
            id                        TEXT PRIMARY KEY,
            name                      TEXT NOT NULL,
            target_kind               TEXT NOT NULL DEFAULT 'anna' CHECK (target_kind IN ('anna', 'project')),
            project_id                TEXT REFERENCES projects(id) ON DELETE CASCADE,
            trigger_kind              TEXT NOT NULL DEFAULT 'interval' CHECK (trigger_kind IN ('cron', 'interval')),
            cron_expr                 TEXT,
            interval_minutes          INTEGER,
            prompt                    TEXT NOT NULL,
            enabled                   INTEGER NOT NULL DEFAULT 1,
            precheck_cmd              TEXT,
            precheck_timeout_sec      INTEGER NOT NULL DEFAULT 60,
            missed_run_grace_minutes  INTEGER NOT NULL DEFAULT 30,
            once                      INTEGER NOT NULL DEFAULT 0,
            session_mode              TEXT NOT NULL DEFAULT 'fresh' CHECK (session_mode IN ('fresh', 'reuse')),
            results_to                TEXT NOT NULL DEFAULT 'bot',
            next_run_at               INTEGER,
            last_run_at               INTEGER,
            last_status               TEXT NOT NULL DEFAULT 'idle' CHECK (last_status IN ('idle', 'running', 'ok', 'error', 'skipped_precheck')),
            run_count                 INTEGER NOT NULL DEFAULT 0,
            created_at                INTEGER NOT NULL
        );
        INSERT INTO schedules_v4 (
            id, name, target_kind, project_id, trigger_kind, cron_expr, interval_minutes, prompt, enabled,
            precheck_cmd, precheck_timeout_sec, missed_run_grace_minutes, once, session_mode, results_to,
            next_run_at, last_run_at, last_status, run_count, created_at
        )
        SELECT
            id, name, target_kind, project_id, trigger_kind, cron_expr, interval_minutes, prompt, enabled,
            precheck_cmd, COALESCE(precheck_timeout_sec, 60), COALESCE(missed_run_grace_minutes, 30),
            COALESCE(once, 0), COALESCE(session_mode, 'fresh'), COALESCE(results_to, 'bot'),
            next_run_at, last_run_at, last_status, run_count, created_at
        FROM schedules;
        DROP TABLE schedules;
        ALTER TABLE schedules_v4 RENAME TO schedules;
        CREATE INDEX IF NOT EXISTS idx_schedules_due ON schedules(enabled, next_run_at);
        COMMIT;
      `);
    } catch (err) {
      db.exec("ROLLBACK;");
      throw err;
    } finally {
      db.exec("PRAGMA foreign_keys = ON;");
    }
  }

  const runsMeta = db
    .query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'schedule_runs'")
    .get() as { sql: string } | null;
    if (runsMeta?.sql && !runsMeta.sql.includes("skipped_precheck")) {
    db.exec("PRAGMA foreign_keys = OFF;");
    try {
      db.exec(`
        BEGIN IMMEDIATE;
        CREATE TABLE schedule_runs_v4 (
            id              TEXT PRIMARY KEY,
            schedule_id     TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
            status          TEXT NOT NULL CHECK (status IN ('running', 'ok', 'error', 'skipped_precheck')),
            output_summary  TEXT,
            started_at      INTEGER NOT NULL,
            finished_at     INTEGER
        );
        INSERT INTO schedule_runs_v4 (id, schedule_id, status, output_summary, started_at, finished_at)
        SELECT id, schedule_id, status, output_summary, started_at, finished_at FROM schedule_runs;
        DROP TABLE schedule_runs;
        ALTER TABLE schedule_runs_v4 RENAME TO schedule_runs;
        CREATE INDEX IF NOT EXISTS idx_schedule_runs_sched ON schedule_runs(schedule_id, started_at DESC);
        COMMIT;
      `);
    } catch (err) {
      db.exec("ROLLBACK;");
      throw err;
    } finally {
      db.exec("PRAGMA foreign_keys = ON;");
    }
  }

  // Additive non-destructive widening of legacy 4-CLI CHECK constraints on projects/sub_agents/cli_accounts
  // so expanded CLIs (grok/devin/omp/pi/gemini/qwen/kimi) persist cleanly while preserving all columns, indexes, and `.prev` compatibility.
  migrateWidenedCliDriverChecks(db);
  }

  const now = Date.now();

  if (!schemaAlreadyCurrent && previousSchemaVersion !== null && previousSchemaVersion < 10) {
    // Additive-only idempotent SQLite v10 migration for existing pre-v10 databases:
    // retires residual Tier-2 `channel='project'` queue/recovery state without dropping any
    // legacy tables, columns, or narrowing CHECK constraints (100% `.prev` rollback compatible).
    migrateToSchemaV10(db, now);
  }

  const existing = schemaAlreadyCurrent
    ? ({ id: "singleton" } as { id: string })
    : (db
        .query("SELECT id FROM system_state WHERE id = 'singleton'")
        .get() as { id: string } | null);
  const isFreshDb = !existing;

  if (isFreshDb) {
    // Fresh install (v0.1.00+): start with truly empty role_profiles & role_groups
    // (zero pre-seeded business roles/groups), while marking historical one-time role
    // migrations complete so subsequent restarts never retroactively seed them.
    const freshExt = JSON.stringify({
      roleProfilesSeeded: true,
      releaseRoleDefaultMigratedV2: true,
      releaseRoleDefaultMigratedV3: true,
      roleProfilesToolPolicyMigratedV1: true,
      roleGroupsAndOpsMigratedV1: true,
      roleProfilesMultiGroupMigratedV1: true,
      roleProfilesClaudeCleanupMigratedV4: true,
    });
    db.query(
      `INSERT INTO system_state (
        id, schema_version, anna_cli_driver, anna_status, default_cli_driver,
        permission_mode, anna_bot_settings_json, settings_ext_json,
        breaker_active, global_memory_version, preferred_ide, theme, updated_at
      ) VALUES ('singleton', ?, 'claude', 'idle', 'claude', 'bypass', '{}', ?, 0, 1, 'vscode', 'light', ?)`,
    ).run(SCHEMA_VERSION, freshExt, now);
  } else if (!schemaAlreadyCurrent) {
    db.query("UPDATE system_state SET schema_version = ? WHERE id = 'singleton'").run(
      SCHEMA_VERSION,
    );
  }

  // Clean up legacy pending stall_alert cards and duplicate pending decision cards on startup.
  cleanupLegacyAndDuplicatePendingDecisions(db, now);

  // Reserve global `@anna` handle for top-level orchestrator by migrating any legacy `slug = 'anna'` project.
  migrateReservedAnnaProjectSlugs(db, now);

  if (!schemaAlreadyCurrent) {
    const memCount = db
      .query("SELECT COUNT(*) as cnt FROM global_memory WHERE is_active = 1")
      .get() as { cnt: number };

    if (memCount.cnt === 0) {
      const defaultRedlines: Array<{ category: "redline" | "preference"; content: string }> = [
        {
          category: "redline",
          content: "ANNA 统筹拆解与验收，严禁直接在主分支改写业务源码；一切编码修改必须在隔离 Git Worktree 中由子代理完成。",
        },
        {
          category: "redline",
          content: "子代理必须严格遵守 allowed_paths 作用域围栏，未经用户拍板严禁擅自引入重型三方依赖或执行破坏性 Git/磁盘命令。",
        },
      ];
      const stmt = db.query(
        `INSERT INTO global_memory (id, version_added, category, content, source, is_active, created_at, updated_at)
         VALUES (?, 1, ?, ?, 'founder', 1, ?, ?)`,
      );
      for (const item of defaultRedlines) {
        stmt.run(uuidv7("gmem"), item.category, item.content, now, now);
      }
    }
  }

  // Existing DB upgrade path ONLY: never auto-seed preset roles/groups on a fresh empty DB,
  // and strictly preserve existing users' roles, groups, and customizations across upgrades.
  if (!isFreshDb) {
    const extRow = db
      .query("SELECT settings_ext_json FROM system_state WHERE id = 'singleton'")
      .get() as { settings_ext_json?: string | null } | null;
    let extObj: Record<string, unknown> = {};
    try {
      extObj = extRow?.settings_ext_json ? (JSON.parse(extRow.settings_ext_json) as Record<string, unknown>) : {};
    } catch {
      extObj = {};
    }
    const needsAnyRoleMigration =
      extObj.releaseRoleDefaultMigratedV2 !== true ||
      extObj.releaseRoleDefaultMigratedV3 !== true ||
      extObj.roleProfilesToolPolicyMigratedV1 !== true ||
      extObj.roleGroupsAndOpsMigratedV1 !== true ||
      extObj.roleProfilesMultiGroupMigratedV1 !== true ||
      extObj.roleProfilesClaudeCleanupMigratedV4 !== true ||
      extObj.roleProfilesSeeded !== true;
    const roleCount = needsAnyRoleMigration
      ? (db.query("SELECT COUNT(*) as cnt FROM role_profiles").get() as { cnt: number })
      : { cnt: 0 };

    let extChanged = false;
    if (extObj.releaseRoleDefaultMigratedV2 !== true) {
      // One-time non-destructive upgrade for existing DBs where built-in `role_release` still holds
      // the legacy untouched Claude Sonnet default: move to Gemini 4 Neon Medium (preserve user edits).
      const relRow = db
        .query("SELECT primary_model_json, fallback_model_json FROM role_profiles WHERE id = 'role_release' AND builtin = 1")
        .get() as { primary_model_json?: string; fallback_model_json?: string | null } | null;
      if (relRow?.primary_model_json) {
        try {
          const parsed = JSON.parse(relRow.primary_model_json) as {
            cli?: string;
            modelId?: string;
            thinking?: string;
          };
          if (
            parsed.cli === "claude" &&
            parsed.modelId === "claude-sonnet-5-5" &&
            parsed.thinking === "medium"
          ) {
            db.query(
              "UPDATE role_profiles SET primary_model_json = ?, fallback_model_json = ?, isolation_mode = 'direct', updated_at = ? WHERE id = 'role_release'",
            ).run(
              JSON.stringify({ cli: "antigravity", modelId: "gemini-4-neon", thinking: "medium" }),
              JSON.stringify({ cli: "claude", modelId: "claude-sonnet-5-5", thinking: "medium" }),
              now,
            );
          }
        } catch {
          // ignore malformed json
        }
      }
      extObj.releaseRoleDefaultMigratedV2 = true;
      extChanged = true;
    }

    if (extObj.releaseRoleDefaultMigratedV3 !== true) {
      // One-time non-destructive upgrade for existing DBs where built-in `role_release` still holds
      // an untouched legacy default (`claude/claude-sonnet-5-5/medium` or `antigravity/gemini-4-neon/medium`):
      // move to Gemini Helium High while strictly preserving any user-customized model selection.
      const relRow = db
        .query("SELECT primary_model_json, fallback_model_json FROM role_profiles WHERE id = 'role_release' AND builtin = 1")
        .get() as { primary_model_json?: string; fallback_model_json?: string | null } | null;
      if (relRow?.primary_model_json) {
        try {
          const parsed = JSON.parse(relRow.primary_model_json) as {
            cli?: string;
            modelId?: string;
            thinking?: string;
          };
          const isUntouchedLegacyPrimary =
            (parsed.cli === "antigravity" &&
              parsed.modelId === "gemini-4-neon" &&
              parsed.thinking === "medium") ||
            (parsed.cli === "claude" &&
              parsed.modelId === "claude-sonnet-5-5" &&
              parsed.thinking === "medium");
          if (isUntouchedLegacyPrimary) {
            let nextFallbackJson = relRow.fallback_model_json ?? null;
            const defaultFallbackJson = JSON.stringify({
              cli: "antigravity",
              modelId: "gemini-4-neon",
              thinking: "high",
            });
            if (!nextFallbackJson) {
              nextFallbackJson = defaultFallbackJson;
            } else {
              try {
                const parsedFb = JSON.parse(nextFallbackJson) as {
                  cli?: string;
                  modelId?: string;
                  thinking?: string;
                };
                if (
                  parsedFb.cli === "claude" &&
                  parsedFb.modelId === "claude-sonnet-5-5" &&
                  parsedFb.thinking === "medium"
                ) {
                  nextFallbackJson = defaultFallbackJson;
                }
              } catch {
                // keep existing fallback_model_json as-is
              }
            }
            db.query(
              "UPDATE role_profiles SET primary_model_json = ?, fallback_model_json = ?, isolation_mode = 'direct', updated_at = ? WHERE id = 'role_release'",
            ).run(
              JSON.stringify({ cli: "antigravity", modelId: "gemini-helium", thinking: "high" }),
              nextFallbackJson,
              now,
            );
          }
        } catch {
          // ignore malformed json
        }
      }
      extObj.releaseRoleDefaultMigratedV3 = true;
      extChanged = true;
    }

    if (extObj.roleProfilesToolPolicyMigratedV1 !== true) {
      // One-time non-destructive backfill: populate default toolPolicy on untouched built-in roles
      // (especially read-only sandbox for ARCH-AUDITOR & REVIEWER) and import any legacy custom agent_profiles.
      const backfillStmt = db.query(
        `UPDATE role_profiles
         SET tool_policy_json = ?, updated_at = ?
         WHERE id = ? AND (tool_policy_json IS NULL OR tool_policy_json = '' OR tool_policy_json = '{}')`,
      );
      for (const seed of DEFAULT_ROLE_PROFILE_SEEDS) {
        backfillStmt.run(JSON.stringify(normalizeBotToolPolicy(seed.toolPolicy)), now, seed.id);
      }

      // Import custom (non-builtin) legacy agent_profiles into unified role_profiles so zero user custom presets are lost.
      const legacyCustomProfiles = db
        .query("SELECT * FROM agent_profiles WHERE is_builtin = 0 ORDER BY created_at ASC")
        .all() as Array<{
        id: string;
        name: string;
        provider: string | null;
        model: string | null;
        thinking: string | null;
        isolation_mode: string;
        bypass_orchestrator: number;
        tool_policy_json: string;
        skills_json: string;
        notes: string;
        created_at: number;
        updated_at: number;
      }>;
      for (const lp of legacyCustomProfiles) {
        const exists = db
          .query("SELECT id FROM role_profiles WHERE id = ? LIMIT 1")
          .get(lp.id) as { id: string } | null;
        if (exists) continue;
        let baseCode = normalizeRoleCode(lp.name || lp.id);
        let code = baseCode;
        let suffix = 1;
        while (
          db
            .query("SELECT id FROM role_profiles WHERE LOWER(code) = LOWER(?) LIMIT 1")
            .get(code)
        ) {
          code = `${baseCode.slice(0, 28)}-${++suffix}`;
        }
        const primaryModel = {
          cli:
            lp.provider === "claude" ||
            lp.provider === "antigravity" ||
            lp.provider === "codex" ||
            lp.provider === "opencode"
              ? lp.provider
              : "antigravity",
          modelId: lp.model?.trim() || "gemini-4-neon",
          thinking:
            lp.thinking === "off" ||
            lp.thinking === "low" ||
            lp.thinking === "medium" ||
            lp.thinking === "high" ||
            lp.thinking === "extra"
              ? lp.thinking
              : "high",
        };
        let parsedPolicy: Record<string, unknown> = {};
        try {
          parsedPolicy = lp.tool_policy_json ? (JSON.parse(lp.tool_policy_json) as Record<string, unknown>) : {};
        } catch {
          parsedPolicy = {};
        }
        db.query(
          `INSERT OR IGNORE INTO role_profiles (
             id, code, name, description, isolation_mode,
             primary_model_json, fallback_model_json, role_prompt, skills_json,
             tool_policy_json, bypass_orchestrator, builtin, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, NULL, '', ?, ?, ?, 0, ?, ?)`,
        ).run(
          lp.id,
          code,
          lp.name,
          lp.notes ?? "",
          lp.isolation_mode === "direct" ? "direct" : "worktree",
          JSON.stringify(primaryModel),
          lp.skills_json || "[]",
          JSON.stringify(normalizeBotToolPolicy(parsedPolicy)),
          lp.bypass_orchestrator === 1 ? 1 : 0,
          lp.created_at || now,
          lp.updated_at || now,
        );
      }

      extObj.roleProfilesToolPolicyMigratedV1 = true;
      extChanged = true;
    }

    if (extObj.roleGroupsAndOpsMigratedV1 !== true) {
      // One-time non-destructive C-119 upgrade (only when upgrading an existing DB with roles):
      // 1) Ensure built-in role_groups (编程 + 未分组) exist.
      // 2) Assign the 5 built-in engineering roles to `rgrp_coding` if still unset.
      // 3) Seed built-in `OPS` (运营专员) role into `未分组` if absent.
      if (roleCount.cnt > 0) {
        const insertRoleGroup = db.query(
          `INSERT OR IGNORE INTO role_groups (id, name, sort_order, builtin, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        );
        for (const grp of DEFAULT_ROLE_GROUP_SEEDS) {
          insertRoleGroup.run(grp.id, grp.name, grp.sortOrder, grp.builtin ? 1 : 0, now, now);
        }
        const backfillGroupStmt = db.query(
          `UPDATE role_profiles
           SET group_id = ?, updated_at = ?
           WHERE id = ? AND (group_id IS NULL OR TRIM(group_id) = '')`,
        );
        for (const seed of DEFAULT_ROLE_PROFILE_SEEDS) {
          if (seed.groupId === ROLE_GROUP_CODING_ID) {
            backfillGroupStmt.run(ROLE_GROUP_CODING_ID, now, seed.id);
          }
        }
        const opsSeed = DEFAULT_ROLE_PROFILE_SEEDS.find((s) => s.id === "role_ops");
        if (opsSeed) {
          db.query(
            `INSERT OR IGNORE INTO role_profiles (
               id, code, name, description, group_id, isolation_mode,
               primary_model_json, fallback_model_json, role_prompt, skills_json,
               tool_policy_json, bypass_orchestrator, builtin, created_at, updated_at
             ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            opsSeed.id,
            opsSeed.code,
            opsSeed.name,
            opsSeed.description,
            opsSeed.isolationMode,
            JSON.stringify(opsSeed.primaryModel),
            opsSeed.fallbackModel ? JSON.stringify(opsSeed.fallbackModel) : null,
            opsSeed.rolePrompt,
            JSON.stringify(opsSeed.skills),
            JSON.stringify(normalizeBotToolPolicy(opsSeed.toolPolicy)),
            opsSeed.bypassOrchestrator ? 1 : 0,
            opsSeed.builtin ? 1 : 0,
            now,
            now,
          );
        }
      }
      extObj.roleGroupsAndOpsMigratedV1 = true;
      extChanged = true;
    }

    if (extObj.roleProfilesMultiGroupMigratedV1 !== true) {
      // One-time non-destructive C-131 backfill: populate `group_ids_json` from legacy `group_id`.
      const legacyRows = db
        .query("SELECT id, group_id FROM role_profiles WHERE group_ids_json IS NULL")
        .all() as Array<{ id: string; group_id: string | null }>;
      const backfillMultiStmt = db.query(
        "UPDATE role_profiles SET group_ids_json = ?, updated_at = ? WHERE id = ?",
      );
      for (const row of legacyRows) {
        const gid = row.group_id?.trim() ?? "";
        const ids = gid && gid !== ROLE_GROUP_UNGROUPED_ID ? [gid] : [];
        backfillMultiStmt.run(JSON.stringify(ids), now, row.id);
      }
      extObj.roleProfilesMultiGroupMigratedV1 = true;
      extChanged = true;
    }

    if (extObj.roleProfilesClaudeCleanupMigratedV4 !== true) {
      // One-time non-destructive C-266 cleanup: migrate untouched built-in role rows that still
      // reference retired `claude/claude-opus-5-5` or `claude/claude-sonnet-5-5` defaults onto the
      // active Antigravity routing ladder.
      const LEGACY_CLAUDE_MODELS = new Set(["claude-opus-5-5", "claude-sonnet-5-5"]);
      const isLegacyClaudeTarget = (rawJson: string | null | undefined): boolean => {
        if (!rawJson) return false;
        try {
          const parsed = JSON.parse(rawJson) as { cli?: string; modelId?: string };
          return parsed.cli === "claude" && typeof parsed.modelId === "string" && LEGACY_CLAUDE_MODELS.has(parsed.modelId);
        } catch {
          return false;
        }
      };
      for (const seed of DEFAULT_ROLE_PROFILE_SEEDS) {
        const row = db
          .query("SELECT primary_model_json, fallback_model_json FROM role_profiles WHERE id = ? AND builtin = 1")
          .get(seed.id) as { primary_model_json?: string; fallback_model_json?: string | null } | null;
        if (!row) continue;
        const nextPrimary = isLegacyClaudeTarget(row.primary_model_json)
          ? JSON.stringify(seed.primaryModel)
          : row.primary_model_json ?? JSON.stringify(seed.primaryModel);
        const nextFallback = isLegacyClaudeTarget(row.fallback_model_json)
          ? (seed.fallbackModel ? JSON.stringify(seed.fallbackModel) : null)
          : (row.fallback_model_json ?? null);
        if (nextPrimary !== row.primary_model_json || nextFallback !== (row.fallback_model_json ?? null)) {
          db.query(
            "UPDATE role_profiles SET primary_model_json = ?, fallback_model_json = ?, updated_at = ? WHERE id = ?",
          ).run(nextPrimary, nextFallback, now, seed.id);
        }
      }
      extObj.roleProfilesClaudeCleanupMigratedV4 = true;
      extChanged = true;
    }

    if (extObj.roleProfilesSeeded !== true) {
      extObj.roleProfilesSeeded = true;
      extChanged = true;
    }

    if (extChanged) {
      db.query("UPDATE system_state SET settings_ext_json = ?, updated_at = ? WHERE id = 'singleton'").run(
        JSON.stringify(extObj),
        now,
      );
    }
  }

  if (!schemaAlreadyCurrent) {
    // Additive O-P0-2: ensure FTS5 global_memory search index is created & backfilled idempotently
    syncGlobalMemoryFts(db);
    // Additive C-266 (Memory V2): ensure FTS5 memory_nodes search index is created & backfilled idempotently
    syncMemoryNodesFts(db);
    db.exec(`PRAGMA user_version = ${SCHEMA_USER_VERSION};`);
  }
}

/**
 * Explicit opt-in helper to seed built-in `role_groups` and `role_profiles` (never invoked
 * automatically during fresh DB initialization; used by explicit callers & legacy/policy test fixtures).
 */
export function seedDefaultRoleProfilesAndGroups(db: Database, now = Date.now()): void {
  const insertRoleGroup = db.query(
    `INSERT OR IGNORE INTO role_groups (id, name, sort_order, builtin, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  for (const grp of DEFAULT_ROLE_GROUP_SEEDS) {
    insertRoleGroup.run(grp.id, grp.name, grp.sortOrder, grp.builtin ? 1 : 0, now, now);
  }
  const insertRole = db.query(
    `INSERT OR IGNORE INTO role_profiles (
       id, code, name, description, group_id, group_ids_json, isolation_mode,
       primary_model_json, fallback_model_json, role_prompt, skills_json,
       tool_policy_json, bypass_orchestrator, builtin, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const seed of DEFAULT_ROLE_PROFILE_SEEDS) {
    insertRole.run(
      seed.id,
      seed.code,
      seed.name,
      seed.description,
      seed.groupId === ROLE_GROUP_UNGROUPED_ID ? null : seed.groupId,
      JSON.stringify(seed.groupIds),
      seed.isolationMode,
      JSON.stringify(seed.primaryModel),
      seed.fallbackModel ? JSON.stringify(seed.fallbackModel) : null,
      seed.rolePrompt,
      JSON.stringify(seed.skills),
      JSON.stringify(normalizeBotToolPolicy(seed.toolPolicy)),
      seed.bypassOrchestrator ? 1 : 0,
      seed.builtin ? 1 : 0,
      now,
      now,
    );
  }
}

/**
 * Startup migration cleanup for decision_cards:
 * 1. Auto-cancel legacy pending `stall_alert` cards left over from old StallDetector builds.
 * 2. For duplicate pending decision cards sharing `(project_id, sub_agent_id, title)`, keep
 *    only the newest row and cancel the older duplicates so briefing and topbar counts stay clean.
 */
export function cleanupLegacyAndDuplicatePendingDecisions(
  db: Database,
  now = Date.now(),
): {
  cancelledStallAlerts: number;
  cancelledProjectBudgetCards: number;
  cancelledDuplicates: number;
} {
  // Fast read-only indexed scan first: when 0 pending cards exist (the common boot case),
  // avoid issuing write transactions/WAL writes altogether.
  const allPending = db
    .query(
      `SELECT id, project_id, COALESCE(sub_agent_id, '') AS sub_key, title, source_kind, options_json
       FROM decision_cards
       WHERE status = 'pending'
       ORDER BY created_at DESC, seq_id DESC, rowid DESC`,
    )
    .all() as Array<{
    id: string;
    project_id: string;
    sub_key: string;
    title: string;
    source_kind: string;
    options_json: string;
  }>;

  if (allPending.length === 0) {
    return { cancelledStallAlerts: 0, cancelledProjectBudgetCards: 0, cancelledDuplicates: 0 };
  }

  let cancelledStallAlerts = 0;
  let cancelledProjectBudgetCards = 0;
  const remaining: typeof allPending = [];
  const cancelStmt = db.query(
    `UPDATE decision_cards
     SET status = 'cancelled', resolved_at = COALESCE(resolved_at, ?)
     WHERE id = ? AND status = 'pending'`,
  );

  for (const row of allPending) {
    if (row.source_kind === "stall_alert") {
      cancelledStallAlerts += cancelStmt.run(now, row.id).changes;
    } else if (row.source_kind === "budget_fuse" && row.options_json.includes("raise_budget_5")) {
      cancelledProjectBudgetCards += cancelStmt.run(now, row.id).changes;
    } else {
      remaining.push(row);
    }
  }

  const seen = new Set<string>();
  const duplicateIds: string[] = [];
  for (const row of remaining) {
    const key = `${row.project_id}\u0000${row.sub_key}\u0000${row.title.trim()}`;
    if (seen.has(key)) {
      duplicateIds.push(row.id);
    } else {
      seen.add(key);
    }
  }

  for (const id of duplicateIds) {
    cancelStmt.run(now, id);
  }

  return {
    cancelledStallAlerts,
    cancelledProjectBudgetCards,
    cancelledDuplicates: duplicateIds.length,
  };
}

/**
 * Idempotent startup migration: reserves the global `@anna` handle for the top-level orchestrator.
 * Any managed project row currently occupying `slug = 'anna'` (case-insensitive) is safely migrated
 * to `'project-anna'` (or `'project-anna-2'`, `'project-anna-3'`, ... when a collision exists).
 */
export function migrateReservedAnnaProjectSlugs(
  db: Database,
  now = Date.now(),
): Array<{ id: string; oldSlug: string; newSlug: string }> {
  const conflicting = db
    .query("SELECT id, slug FROM projects WHERE LOWER(slug) = 'anna' ORDER BY created_at ASC, rowid ASC")
    .all() as Array<{ id: string; slug: string }>;

  if (conflicting.length === 0) return [];

  const migrated: Array<{ id: string; oldSlug: string; newSlug: string }> = [];
  const existsStmt = db.query("SELECT 1 FROM projects WHERE LOWER(slug) = LOWER(?) LIMIT 1");
  const updateStmt = db.query("UPDATE projects SET slug = ?, updated_at = ? WHERE id = ?");

  for (const row of conflicting) {
    let candidate = "project-anna";
    let suffix = 1;
    while (existsStmt.get(candidate)) {
      suffix++;
      candidate = `project-anna-${suffix}`;
    }
    updateStmt.run(candidate, now, row.id);
    migrated.push({ id: row.id, oldSlug: row.slug, newSlug: candidate });
  }

  return migrated;
}

export interface SchemaV10MigrationResult {
  cancelledRecoveryTasks: number;
  migratedChatQueueItems: number;
  resetProjects: number;
}

/**
 * Pure additive & idempotent SQLite v10 migration for the two-tier architecture foundation:
 * 1. Cancels residual unfinished `recovery_tasks` rows on retired `channel = 'project'`.
 * 2. Moves residual unconsumed `chat_queue` rows on `channel = 'project'` into `anna:global`
 *    (`channel = 'anna'`), preserving order and prepending `[项目: <name>]` context.
 * 3. Resets `projects.orchestrator_external_sid = NULL`, `orchestrator_external_sid_cli = NULL`,
 *    and `orchestrator_status = 'idle'` (keeping all legacy columns intact for `.prev` rollback).
 *
 * Strictly additive-only: NEVER drops legacy tables/columns or narrows CHECK constraints.
 */
export function migrateToSchemaV10(db: Database, now = Date.now()): SchemaV10MigrationResult {
  const runTx = db.transaction((): SchemaV10MigrationResult => {
    const recoveryRes = db
      .query(
        `UPDATE recovery_tasks
         SET status = 'cancelled',
             error_reason = COALESCE(error_reason, 'Retired tier-2 project channel (SQLite v10 migration)'),
             updated_at = ?
         WHERE channel = 'project'
           AND status NOT IN ('completed', 'cancelled')`,
      )
      .run(now);

    const projectQueueRows = db
      .query(
        `SELECT q.id, q.project_id, q.text, p.name AS project_name
         FROM chat_queue q
         LEFT JOIN projects p ON p.id = q.project_id
         WHERE q.channel = 'project'
         ORDER BY q.ord ASC, q.created_at ASC`,
      )
      .all() as Array<{
      id: string;
      project_id: string | null;
      text: string;
      project_name: string | null;
    }>;

    let migratedChatQueueItems = 0;
    if (projectQueueRows.length > 0) {
      const updateQueueStmt = db.query(
        `UPDATE chat_queue
         SET channel = 'anna',
             conversation_key = 'anna:global',
             text = ?
         WHERE id = ?`,
      );
      for (const row of projectQueueRows) {
        const label = row.project_name?.trim() || row.project_id?.trim() || "";
        const prefix = label ? `[项目: ${label}]` : "";
        const nextText =
          prefix && !row.text.trimStart().startsWith(prefix)
            ? `${prefix}\n${row.text}`
            : row.text;
        const res = updateQueueStmt.run(nextText, row.id);
        migratedChatQueueItems += res.changes;
      }
    }

    const resetRes = db
      .query(
        `UPDATE projects
         SET orchestrator_external_sid = NULL,
             orchestrator_external_sid_cli = NULL,
             orchestrator_status = 'idle',
             updated_at = ?
         WHERE orchestrator_external_sid IS NOT NULL
            OR orchestrator_external_sid_cli IS NOT NULL
            OR orchestrator_status <> 'idle'`,
      )
      .run(now);

    return {
      cancelledRecoveryTasks: recoveryRes.changes,
      migratedChatQueueItems,
      resetProjects: resetRes.changes,
    };
  });

  return runTx();
}

const LEGACY_CLI_DRIVER_CHECK_RE =
  /CHECK\s*\(\s*(orchestrator_cli|cli_driver)\s+IN\s*\([^)]*'claude'[^)]*\)\s*\)/gi;

/**
 * Idempotent non-destructive SQLite migration that widens legacy 4-CLI `CHECK (... IN ('claude', ...))`
 * constraints on `projects`, `sub_agents`, and `cli_accounts` to `CHECK (length(trim(...)) > 0)`
 * while preserving every column (including additive columns), row, index, trigger, and `.prev` compatibility.
 */
export function migrateWidenedCliDriverChecks(db: Database): void {
  const tables = ["projects", "sub_agents", "cli_accounts"] as const;
  for (const table of tables) {
    const meta = db
      .query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(table) as { sql: string } | null;
    if (!meta?.sql || !LEGACY_CLI_DRIVER_CHECK_RE.test(meta.sql)) {
      LEGACY_CLI_DRIVER_CHECK_RE.lastIndex = 0;
      continue;
    }
    LEGACY_CLI_DRIVER_CHECK_RE.lastIndex = 0;

    const tempTable = `${table}_v_cli_expand`;
    const widenedSql = meta.sql
      .replace(
        new RegExp(`^CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?["'\`]?${table}["'\`]?`, "i"),
        `CREATE TABLE ${tempTable}`,
      )
      .replace(LEGACY_CLI_DRIVER_CHECK_RE, "CHECK (length(trim($1)) > 0)");

    const cols = (db.query(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(
      (c) => `"${c.name.replace(/"/g, '""')}"`,
    );
    if (cols.length === 0) continue;
    const colList = cols.join(", ");

    const indexSqls = (
      db
        .query("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL")
        .all(table) as Array<{ sql: string }>
    ).map((r) => r.sql);
    const triggerSqls = (
      db
        .query("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ? AND sql IS NOT NULL")
        .all(table) as Array<{ sql: string }>
    ).map((r) => r.sql);

    db.exec("PRAGMA foreign_keys = OFF;");
    try {
      db.exec("BEGIN IMMEDIATE;");
      db.exec(`DROP TABLE IF EXISTS ${tempTable};`);
      db.exec(widenedSql);
      db.exec(`INSERT INTO ${tempTable} (${colList}) SELECT ${colList} FROM ${table};`);
      db.exec(`DROP TABLE ${table};`);
      db.exec(`ALTER TABLE ${tempTable} RENAME TO ${table};`);
      for (const idxSql of indexSqls) {
        db.exec(idxSql);
      }
      for (const trgSql of triggerSqls) {
        db.exec(trgSql);
      }
      db.exec("COMMIT;");
    } catch (err) {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // ignore rollback error
      }
      throw err;
    } finally {
      db.exec("PRAGMA foreign_keys = ON;");
    }
  }
}
