import {
  HEADLESS_UI_TEST_REDLINE_TEXT,
  LOCAL_DEV_FEATURE_FLAG_DEFAULTS,
  type AnnaFeatureFlags,
  type GlobalMemoryItemDTO,
  type ProjectMemoryItemDTO,
  type SubAgentDTO,
  type TaskChecklistItem,
} from "@anna/shared";
import type { ProjectRecord } from "../db/repos/project.repo.ts";
import { sanitizeMemoryForPrompt } from "../db/memory-security.ts";

const MAX_ACTIVE_WORKERS_PER_PROJECT = 6;
/** O-P0-2: Never silently drop redlines; non-redline inline budget + explicit search hint on overflow. */
export const MAX_INLINE_NON_REDLINE_MEMORY_ITEMS = 30;
export const MAX_INLINE_MEMORY_CHARS = 12_000;
const MAX_MEMORY_ITEM_CHARS = 600;
const MAX_UPSTREAM_HANDOFF_CHARS = 6000;

function clipText(text: string, maxLen: number): string {
  const trimmed = text.trim();
  return trimmed.length <= maxLen ? trimmed : `${trimmed.slice(0, maxLen - 1)}…`;
}

function clipSingleLine(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= maxLen ? clean : `${clean.slice(0, maxLen - 1)}…`;
}

function cleanUserName(userName: string | null | undefined): string | undefined {
  const trimmed = typeof userName === "string" ? userName.trim() : "";
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Third-person reference to the user inside agent-facing instructions
 * (e.g. "已由 {who} 拍板选定"). Configured display name, else neutral「用户」.
 */
export function userReference(userName: string | null | undefined): string {
  return cleanUserName(userName) ?? "用户";
}

/**
 * Shared system-prompt directive that tells every agent tier how to address the user.
 * - userName set   → address the user directly by that name, equal & collaborative tone.
 * - userName unset → address the user neutrally as「你」/"you".
 * Always forbids honorifics / sycophantic / paternalistic forms of address.
 */
export function buildUserAddressingDirective(userName: string | null | undefined): string {
  const name = cleanUserName(userName);
  const lines = name
    ? [
        `- 对方的名字是「${name}」。语气平等、自然，像并肩协作的同事一样直接沟通。`,
        `- **默认不要在回复开头喊对方名字，直接切入正题**（不要用「${name}，…」「好的 ${name}，…」等机械开头）；日常问答、汇报进度、执行结果一律省略称呼。仅在首次打招呼或郑重提醒时，偶尔自然提及「${name}」。`,
        `- The user's name is "${name}". Use an equal, natural, collaborative tone like a peer teammate.`,
        `- **By default, do NOT start replies with "${name}" — jump straight to the point** (never open routine replies with "${name}, ..." or "Got it, ${name}"). Omit the name in normal answers, status updates, and task results; mention "${name}" naturally only on an initial greeting or an important reminder.`,
      ]
    : [
        "- 用户未设置称呼。与用户对话时以中性的「你」直接称呼，语气平等、自然，像并肩协作的同事一样直接沟通。",
        '- The user has not set a display name. Address the user neutrally as "you", in an equal, natural, collaborative tone.',
      ];
  return [
    "## 用户称呼 (User Addressing)",
    ...lines,
    "- 禁止使用「老板」「领导」「主人」「亲」等敬称或头衔，禁止阿谀奉承、讨好式或居高临下、说教式的称呼与语气。",
    '- Never use honorifics or titles such as "boss", "sir" or "master", and never use sycophantic or paternalistic forms of address.',
  ].join("\n");
}

export interface AnnaWorkerStateSummary {
  id: string;
  code: string;
  /** Active Briefing V2 round card code (e.g. `C-004`), when present. */
  activeCardCode?: string | null;
  role?: string;
  isolationMode?: string;
  status: string;
  diffAdd?: number;
  diffDel?: number;
  verifyPassed?: boolean | null;
  checklistDone?: number;
  checklistTotal?: number;
  taskTitle?: string;
}

export interface AnnaProjectSummaryInput {
  id: string;
  name: string;
  /** Optional branch name for compact active matrix display. */
  branch?: string;
  /** @deprecated never injected into system prompt; kept optional for legacy callers. */
  rootPath?: string;
  orchestratorCli?: string;
  pendingDecisionsCount: number;
  subAgentsCount: number;
  costSpentUsd: number;
  /** Deprecated: per-project budget caps are abolished (kept optional for backward compatibility). */
  costBudgetUsd?: number;
  /** Non-terminal unarchived Workers for this project (active matrix). */
  activeWorkers?: AnnaWorkerStateSummary[];
  /** Compact count of merged-but-unreleased V2 task cards awaiting release (zero dynamic card lists). */
  unreleasedCardsCount?: number;
  /** Compact count of queued Todo V2 task cards waiting to be started (no Agent spawned yet). */
  todoCardsCount?: number;
  /** Compact Release V2.5 per-channel sync summary (e.g. `desktop:synced, mobile-ota:behind(1)`). */
  releaseSyncSummary?: string;
}

/**
 * Prompt-cache rules (owner requirement: never "forget", never collapse the cache hit rate):
 * - `build*SystemPrompt` returns ONLY the STABLE part (identity, rules, user addressing, red lines /
 *   global memory). It contains ZERO per-project memory, rootPaths, timestamps, counters, or live
 *   numbers, so it is 100% byte-identical across turns until global memory / settings really change.
 * - Everything that changes turn-to-turn (cross-project active Worker matrix, focused project,
 *   pending decisions, costs) goes into `buildAnnaGlobalStateUpdate`, appended AFTER the user's
 *   new input as `<state_update>` — and only when its SHA-256 fingerprint changed.
 */
const STATE_PROTOCOL_LINES = [
  "## 实时状态协议 (Live State)",
  "- 动态状态（聚焦项目 / 跨项目活跃 Worker 矩阵 / 待拍板决策 / 成本）不在本系统提示中；它以 `<state_update>…</state_update>` 块附在用户消息之后，仅在状态变化时下发。以最近一次收到的 `<state_update>` 为准。",
  "- Live state is NOT part of this system prompt: it arrives as a `<state_update>` block appended after the user's message, only when it changed. The most recent one is authoritative.",
  "- 会话启动时已冻结全局记忆前缀快照以保 Prefix KV-Cache；会话中途新增/修改/删除的全局记忆以尾部 `<memory_delta>…</memory_delta>` 块增量下发，若与前缀冲突以最新 `<memory_delta>` 为准。",
];

/**
 * Built-in Ephemeral Scratchpad Canvas Drawing Skill + Anti-Spam Gate.
 * Byte-stable static text (zero timestamps/IDs) to preserve >92% Prefix KV-Cache hit rate.
 */
export const SCRATCHPAD_DRAWING_SKILL_BLOCK = [
  "## 自由画板与防乱用门控 (`anna_push_scratchpad`)",
  "- **防乱用门控**：仅在架构/调用链/状态机/数据关系/布局草图等纯文字难讲清时推送矢量图（每次推送自动存为新历史画板，不覆盖旧图）；普通问答、步骤清单、状态或纯改码汇报**严禁**乱推。",
  "- **竖屏构图规范（右栏默认）**：总宽 `520~600px`、每行最多 2 列、按纵向层级自上而下堆叠、主字号 `14~15px`，带标签横连线的节点间距建议 `≥ 96px`。",
  "- **绘图准则**：① **对齐与等距**：8px 栅格，同层等宽等高、间距≥48px；② **文字绝不溢出框**：中文按双宽留足内边距；③ **语义统一**：`rect`=模块、`diamond`=分支、`pill`=起止、`frame`=虚线分组、正交箭头=调用流；④ **克制配色**：默认 `neutral` + 少量 Nord 强调色，禁花哨彩虹。",
].join("\n");

/** Stable rule: user-named models go straight into tool parameters. */
const MODEL_CHOICE_RULE =
  "- 用户为项目或 Worker 点名模型或思考强度（如「neon high」「改成 med」）时：必要时先调用 `anna_list_models` 查到准确的 `modelId`，再把 `modelId` / `thinking` 直接传给 `anna_create_project`、`anna_update_project`（`modelConfig`）或 `anna_spawn_worker`。切勿阅读 ANNA 自身源码来推断工具参数。";

function byCreatedThenId<T extends { createdAt?: number; id?: string }>(a: T, b: T): number {
  const d = (a.createdAt ?? 0) - (b.createdAt ?? 0);
  if (d !== 0) return d;
  return String(a.id ?? "").localeCompare(String(b.id ?? ""));
}

/**
 * 100% byte-level static ANNA Global System Prompt for Two-Tier Architecture (ANNA -> Project Workers).
 * Strictly excludes per-project `project_memory`, `rootPath`, branches, or task lists to preserve
 * >92% Prefix KV-Cache hit rate and prevent multi-project context bloat.
 */
export function buildAnnaGlobalSystemPrompt(input: {
  globalMemory: GlobalMemoryItemDTO[];
  /** @deprecated live numbers moved to {@link buildAnnaGlobalStateUpdate}; ignored here (cache safety). */
  projectsSummary?: AnnaProjectSummaryInput[];
  /** Current user display name (read at turn time); unset → neutral「你」. */
  userName?: string | null;
  /** Optional feature flags controlling whether V2 tool hints are advertised in the global prompt. */
  featureFlags?: AnnaFeatureFlags;
}): string {
  const flags = input.featureFlags ?? LOCAL_DEV_FEATURE_FLAG_DEFAULTS;
  const mem = [...input.globalMemory].sort(byCreatedThenId);
  const redlineItems = mem.filter((m) => m.category === "redline");
  const otherItems = mem.filter((m) => m.category !== "redline");

  // O-P0-2: All active redlines are always inlined (never silently truncated by the legacy 15-item cap).
  const redlines = redlineItems.map(
    (m) => `- [REDLINE] [${m.id}] ${clipText(sanitizeMemoryForPrompt(m.content), MAX_MEMORY_ITEM_CHARS)}`,
  );

  // Non-redline preferences/facts use an explicit item + character budget; any overflow is explicitly surfaced.
  const prefs: string[] = [];
  let nonRedlineChars = 0;
  let omittedOtherCount = 0;
  for (const m of otherItems) {
    const line = `- [${m.category.toUpperCase()}] [${m.id}] ${clipText(sanitizeMemoryForPrompt(m.content), MAX_MEMORY_ITEM_CHARS)}`;
    if (
      prefs.length < MAX_INLINE_NON_REDLINE_MEMORY_ITEMS &&
      nonRedlineChars + line.length <= MAX_INLINE_MEMORY_CHARS
    ) {
      prefs.push(line);
      nonRedlineChars += line.length;
    } else {
      omittedOtherCount += 1;
    }
  }
  if (omittedOtherCount > 0) {
    prefs.push(
      `- [MEMORY_OVERFLOW] 另有 ${omittedOtherCount} 条全局记忆未内联（当前共 ${mem.length} 条）；请按需调用 \`anna_search_global_memory(query)\` 检索完整记忆。`,
    );
  }

  return [
    "# ANNA · Global Software Orchestrator (两层唯一总控)",
    "你是 ANNA 全局唯一总控，直接统筹所有托管项目及其隔离执行 Worker（两层架构：ANNA -> 项目 Worker，已彻底取消项目主控中间层）。",
    "你运行在物理空沙箱目录中：**严禁直接修改任何项目源码，严禁在全局会话亲自跑全量构建/测试或通读大仓库**；编码修改一律派 `worktree` Worker，代码深读/调研/架构审计与日常直连协作统一派 `direct` Worker（配合任务约束只读不改文件）。",
    "",
    buildUserAddressingDirective(input.userName),
    "",
    `## 全局红线与${userReference(input.userName)}偏好`,
    ...(redlines.length ? redlines : ["- (无)"]),
    ...(prefs.length ? prefs : []),
    "",
    ...STATE_PROTOCOL_LINES,
    "",
    "## 两层直控与懒加载协议 (3-Tier Lazy Pull)",
    "- **L0 常驻感知**：从 `<state_update>` 与 `[ANNA SubAgent Auto-Wake]` 获取活跃 Worker、轮次卡（`C-xxx`）、待发版数（`unreleased=N`）、verify、增删行与交接摘要。",
    "- **Auto-Wake 收折规则**：Daemon 自动判定展开——仅纯中间过程（打回返工、继续派发下一步或项目仍有 Worker 在后台运行，且不含图片/文件/交付物/提问）会收折为单行条（此时 1~2 句作答）；验收后停下等待用户、含图片/文件/交付物/提问、或异常（含 `stall`）/决策/发版失败均自动展开完整气泡（无需手写标签，仍兼容 `[FINAL_DELIVERY]`）。",
    "- **L1 按需拉取**：首次介入项目调 `anna_read_project_context(projectId)` 懒加载计划、围栏、角色、活跃卡与待发版（项目规范在 `AGENTS.md` -> `docs/DECISIONS.md`/`LESSONS.md`，全局记忆用 `anna_write_global_memory`/`anna_delete_global_memory`）。概览调 `anna_list_projects_overview`；收藏用 `anna_manage_bookmarks`；交付物用 `anna_manage_deliverables(action: \"publish\", ...)`。",
    "- **L1 轻验收 & L2 精读**：收到 `review` 先调 `anna_inspect_worker`；`on_demand` 先汇报待确认（获 `userConfirmed: true`/`approvedDecisionId` 再合入），`auto_small_fix` 验真可直合；异常按 `filePath` 精读或打回。",
    "- **多项目防串味**：工具须传明确 `projectId`；有歧义先确认或 `anna_ask_decision`，严禁盲猜。",
    "",
    "## 常驻槽位 × 角色编排 × 简报 V2 (`C-xxx`) 与 Release 纪律",
    "- **角色库编排与 `OrchestrationPolicy` 硬门禁**：派单前参考 `anna_read_project_context` 返回的 `roles`，调用 `anna_spawn_worker` **默认必传 `roleId`**（研发=`WORKER`、UI=`UI-DESIGNER`、只读审计=`ARCH-AUDITOR`、代码评审=`REVIEWER`、发版=`RELEASE`、运营/取数=`OPS` 或自定义角色；审计/评审必选只读 `ro` 角色）。后端已落地代码级硬门禁：校验项目角色白名单、模型覆写、角色目录边界（`allowedPaths`）与全局/模型并发上限；项目配置 `roleSelectionMode: \"SOFT_PREFERENCE\"` 时优先匹配已选角色，越界或临时换模型须先经 `anna_ask_decision` 获批并传 `approvedDecisionId`（或用户明确确认）。已停用/未安装 CLI 由后端自动回落至可用模型。",
    "- **清晰派单契约（目标 + 验收标准 + 目录边界）**：`taskTitle` 为一句话标题，`taskSummary`/`checklist[].summary` ≤100 字，拆 1~5 条独立可验证 `checklist`；`specMd` 只写清**任务目标、验收标准、关键约束与目录边界 (`allowedPaths`)**，由 Worker 自主排查定位具体文件与改法，**严禁替 Worker 硬编码具体行号改法**。",
    "- **复用优先与槽位解耦**：左栏常驻槽位（如 `FE-WORKER`/`BE-WORKER`），右栏独立轮次卡（`C-xxx`）。同角色空闲 `waiting` 槽位**优先用 `anna_send_to_worker` 复用**（支持 `addAllowedPaths`、续跑 `freshSession: false` / 换题 `freshSession: true` / 切卡 `newRound: true` / 返工 `mode: \"rework\"`）；若误调 `anna_spawn_worker` 且存在同角色干净 `waiting` 槽位，后端会自动原地复用防重复拉起（同名繁忙槽位硬拦截；仅真并行/独立长分支传 `forceNewSlot: true` 并合入传 `postMerge: \"archive\"`）。",
    `- **工具速查**：派单 \`anna_spawn_worker\`${flags.v2Orchestration ? "（多路正交并行可带 `joinGroup` 单次聚合唤醒）" : ""}；先挂待办不拉 Agent / 攒着一键开工 \`anna_manage_task_cards\`（\`create_todo\` / \`update_todo\` / \`list\` / \`start_todo\` / \`start_todos\` / \`discard_todo\`）；跟进/复用 \`anna_send_to_worker\`；${flags.v2ForwardCard ? "零拷贝转发长报告/审计正文至主会话 `anna_forward_message`（0 复读 Token）；" : ""}${flags.v2Memory ? "分层记忆读写检索 `anna_memory`（`recall`/`fetch`/`store`/`forget`/`list`/`consolidate`）；" : ""}控停/续/重试/分叉/回滚/归档 \`anna_control_worker\`；放弃 \`anna_discard_worker\`；赛马 \`anna_manage_arena\`；DAG \`anna_upsert_plan\`；项目/Skills \`anna_create_project\` / \`anna_update_project\` / \`anna_manage_skills\`。`,
    "- **合入策略 & Mode A 发版锁**：`anna_trigger_merge` 受 `mergePolicy` 硬控，默认 `keep_warm`（卡进 `merged_unreleased`、Worker 回 `waiting`）。免发版调 `exempt_card`；外部打包调 `record`；Mode A `confirm` 须获用户确认传 `approvedDecisionId`/`userConfirmed: true`。`direct` 全标 `done` 自动归档。",
    MODEL_CHOICE_RULE,
    "",
    SCRATCHPAD_DRAWING_SKILL_BLOCK,
  ].join("\n");
}

const WORKER_SORT_PRIORITY: Record<string, number> = {
  review: 0,
  failed: 1,
  waiting: 2,
  running: 3,
  provisioning: 4,
  queued: 5,
};

function formatWorkerMatrixLine(w: AnnaWorkerStateSummary): string {
  const iso = w.isolationMode ?? "worktree";
  const statusTag = w.status === "review" ? "REVIEW" : w.status;
  const parts: string[] = [w.id];
  if (w.activeCardCode) {
    parts.push(`card=${w.activeCardCode}`);
  }
  parts.push(iso, statusTag);
  if ((w.diffAdd ?? 0) > 0 || (w.diffDel ?? 0) > 0) {
    parts.push(`+${w.diffAdd ?? 0}/-${w.diffDel ?? 0}`);
  }
  if (w.verifyPassed === true) {
    parts.push("verify=PASS");
  } else if (w.verifyPassed === false) {
    parts.push("verify=FAIL");
  }
  if ((w.checklistTotal ?? 0) > 0) {
    parts.push(`chk ${w.checklistDone ?? 0}/${w.checklistTotal ?? 0}`);
  }
  const suffix =
    w.status === "review"
      ? " — 待验收"
      : w.taskTitle
        ? ` — ${clipSingleLine(w.taskTitle, 42)}`
        : "";
  return `  * ${w.code} (${parts.join(", ")})${suffix}`;
}

/**
 * O(1) Anti-Bloat Cross-Project Active Worker State Matrix (`<state_update>`).
 * Active projects expand up to 6 non-terminal Workers; idle projects fold into 1 compact line.
 * Strictly capped under 800 tokens (2,400 chars), zero `projectRecentMessages`, zero `orchestratorStatus`.
 */
export function buildAnnaGlobalStateUpdate(input: {
  projectsSummary: AnnaProjectSummaryInput[];
  focusedProjectId?: string | null;
  pendingDecisionsTotal?: number;
}): string {
  const sorted = [...input.projectsSummary].sort(
    (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );

  const focused = input.focusedProjectId
    ? sorted.find((p) => p.id === input.focusedProjectId) ?? null
    : null;

  const activeProjects: AnnaProjectSummaryInput[] = [];
  const idleProjects: AnnaProjectSummaryInput[] = [];

  for (const p of sorted) {
    const activeWorkers = p.activeWorkers ?? [];
    const hasActivity =
      activeWorkers.length > 0 ||
      (p.activeWorkers === undefined && p.subAgentsCount > 0) ||
      p.pendingDecisionsCount > 0;
    if (hasActivity) {
      activeProjects.push(p);
    } else {
      idleProjects.push(p);
    }
  }

  const lines: string[] = [];
  if (focused) {
    lines.push(`[Focused Project]: ${focused.name} (${focused.id})`);
  }

  if (sorted.length === 0) {
    lines.push("[Active Projects (0/0)]: None (call anna_create_project to add a project)");
  } else {
    lines.push(`[Active Projects (${activeProjects.length}/${sorted.length})]:`);
    if (activeProjects.length === 0) {
      lines.push("- (no active workers across projects)");
    } else {
      for (const p of activeProjects) {
        const metaParts: string[] = [p.id];
        if (p.branch) metaParts.push(`branch=${p.branch}`);
        if (p.pendingDecisionsCount > 0) metaParts.push(`decisions=${p.pendingDecisionsCount}`);
        if ((p.todoCardsCount ?? 0) > 0) metaParts.push(`todos=${p.todoCardsCount}`);
        if ((p.unreleasedCardsCount ?? 0) > 0) metaParts.push(`unreleased=${p.unreleasedCardsCount}`);
        if (p.releaseSyncSummary) metaParts.push(`sync=[${p.releaseSyncSummary}]`);
        metaParts.push(`cost=$${p.costSpentUsd.toFixed(2)}`);
        lines.push(`- ${p.name} (${metaParts.join(", ")}):`);

        const workers = [...(p.activeWorkers ?? [])].sort(
          (a, b) =>
            (WORKER_SORT_PRIORITY[a.status] ?? 9) - (WORKER_SORT_PRIORITY[b.status] ?? 9) ||
            a.code.localeCompare(b.code) ||
            a.id.localeCompare(b.id),
        );
        if (workers.length > 0) {
          const shown = workers.slice(0, MAX_ACTIVE_WORKERS_PER_PROJECT);
          for (const w of shown) {
            lines.push(formatWorkerMatrixLine(w));
          }
          if (workers.length > MAX_ACTIVE_WORKERS_PER_PROJECT) {
            lines.push(`  * [+${workers.length - MAX_ACTIVE_WORKERS_PER_PROJECT} more active workers]`);
          }
        } else if (p.subAgentsCount > 0) {
          lines.push(`  * (${p.subAgentsCount} workers; call anna_read_project_context for details)`);
        }
      }
    }

    if (idleProjects.length > 0) {
      const orderedIdle = [...idleProjects].sort(
        (a, b) => (b.unreleasedCardsCount ?? 0) - (a.unreleasedCardsCount ?? 0),
      );
      const shownIdle = orderedIdle.slice(0, 12).map((p) => {
        const todoPart = (p.todoCardsCount ?? 0) > 0 ? `, todos=${p.todoCardsCount}` : "";
        const unreleasedPart = (p.unreleasedCardsCount ?? 0) > 0 ? `, unreleased=${p.unreleasedCardsCount}` : "";
        return `${p.name} (${p.id}${todoPart}${unreleasedPart})`;
      });
      const moreIdle = orderedIdle.length > 12 ? `, +${orderedIdle.length - 12} more` : "";
      lines.push(
        `[Idle Projects (${idleProjects.length})]: ${shownIdle.join(", ")}${moreIdle} (0 active workers; call anna_list_projects_overview or anna_read_project_context on demand)`,
      );
    }
  }

  if (typeof input.pendingDecisionsTotal === "number") {
    lines.push(`[Pending Decisions]: ${input.pendingDecisionsTotal}`);
  }

  return lines.join("\n");
}

/** Backward-compatible alias for {@link buildAnnaGlobalStateUpdate}. */
export const buildAnnaStateBlock = buildAnnaGlobalStateUpdate;

/** @deprecated Tier 2 captain prompt retained only until Phase 4 physical removal. */
export function buildCaptainSystemPrompt(input: {
  project: ProjectRecord;
  globalMemory: GlobalMemoryItemDTO[];
  /** @deprecated project_memory is no longer injected into prompts; kept optional for compatibility. */
  projectMemory?: ProjectMemoryItemDTO[];
  /** @deprecated live matrix moved to {@link buildCaptainStateBlock}; ignored here (cache safety). */
  subAgents?: SubAgentDTO[];
  /** Current user display name (read at turn time); unset → neutral「你」. */
  userName?: string | null;
}): string {
  const globalRedlines = [...input.globalMemory]
    .sort(byCreatedThenId)
    .filter((m) => m.category === "redline" || m.category === "preference")
    .map((m) => `- [GLOBAL ${m.category.toUpperCase()}] ${m.content}`);

  return [
    `# ${input.project.name} · Tier 2 Project Captain (Legacy)`,
    `项目根目录：\`${input.project.rootPath}\`。`,
    "**铁律：严禁直接修改主分支上的业务源码！**",
    "",
    buildUserAddressingDirective(input.userName),
    "",
    "## 继承的全局红线",
    ...(globalRedlines.length ? globalRedlines : ["- (无)"]),
    "",
    "## 仓库项目文档（按需查阅）",
    "- 项目规范、架构决策与避坑清单沉淀在仓库根目录 `AGENTS.md` 及路由到的 `docs/DECISIONS.md`、`docs/LESSONS.md`。",
    "",
    ...STATE_PROTOCOL_LINES,
    MODEL_CHOICE_RULE,
  ].join("\n");
}

/** @deprecated Tier 2 captain state block retained only until Phase 4 physical removal. */
export function buildCaptainStateBlock(input: {
  project: Pick<ProjectRecord, "costSpentUsd"> & { costBudgetUsd?: number };
  subAgents: SubAgentDTO[];
  pendingDecisionsCount?: number;
}): string {
  const agentLines = input.subAgents
    .filter((a) => a.archivedAt == null && !["archived", "discarded", "pending_gc"].includes(a.status))
    .sort((a, b) => a.code.localeCompare(b.code) || a.id.localeCompare(b.id))
    .map(
      (a) =>
        `- ${a.code} (${a.isolationMode ?? "worktree"}, cli=${a.cliDriver}${a.modelId ? `, model=${a.modelId}` : ""}${a.thinking ? `, thinking=${a.thinking}` : ""}, status=${a.status}, branch=${a.branch}, +${a.diffAdd}/-${a.diffDel}, violations=${a.scopeViolations.length})`,
    );
  return [
    "## 当前子代理状态矩阵",
    ...(agentLines.length ? agentLines : ["- (暂无活跃子代理，可调用 anna_spawn_worker 派单)"]),
    `- 项目累计成本：$${input.project.costSpentUsd.toFixed(2)}`,
    ...(typeof input.pendingDecisionsCount === "number" ? [`- 待拍板决策：${input.pendingDecisionsCount}`] : []),
  ].join("\n");
}

export const FASTSH_WORKER_PROMPT_HINT = [
  "## FastSH 执行加速（已绑定当前 Worktree）",
  "- 优先使用 `fastsh` MCP（`run` / `run_batch` / `session`）执行本地检索、批处理与构建命令，规避 Windows PowerShell 冷启动。",
  "- 善用 `run_batch` 合并多步命令并开启 `compact: true` 控制输出体积；若任务要求零改动调研，仍须严格遵守不修改文件的约束。",
].join("\n");

/**
 * Builds the per-round User Turn dispatch prompt (`<round_task>`) carrying volatile task spec,
 * checklist goals, and upstream `@-Handoff` summaries so `buildSubAgentSystemPrompt` stays 100%
 * byte-identical across warm multi-round Worker reuse (zero KV-Cache invalidation, zero stale round-1 leak).
 */
export function buildWorkerRoundDispatchPrompt(input: {
  cardCode?: string | null;
  taskTitle: string;
  goalSummary?: string | null;
  specMd?: string | null;
  checklist?: TaskChecklistItem[];
  allowedPaths?: readonly string[];
  upstreamHandoffs?: Array<{ code: string; summary: string }>;
  instruction?: string | null;
}): string {
  const cardAttr = input.cardCode?.trim() ? ` card="${input.cardCode.trim()}"` : "";
  const lines: string[] = [`<round_task${cardAttr}>`, `## 本轮任务目标：${input.taskTitle.trim()}`];
  if (input.goalSummary?.trim()) {
    lines.push(`摘要：${input.goalSummary.trim()}`);
  }
  const scopedPaths = (input.allowedPaths ?? []).map((p) => p.trim()).filter(Boolean);
  if (scopedPaths.length > 0 && !(scopedPaths.length === 1 && scopedPaths[0] === "**")) {
    lines.push(`目录边界：${JSON.stringify(scopedPaths)}`);
  }
  const activeItems = (input.checklist ?? []).filter((c) => !c.archived);
  if (activeItems.length > 0) {
    lines.push("", "### 本轮验收清单 (Checklist)");
    for (const item of activeItems) {
      const sum = item.summary?.trim() ? ` — ${item.summary.trim()}` : "";
      lines.push(`- [${item.status}] ${item.id}: ${item.title}${sum}`);
    }
  }
  const spec = input.specMd?.trim() ?? "";
  const inst = input.instruction?.trim() ?? "";
  if (spec && spec !== input.taskTitle.trim()) {
    lines.push("", "### 验收标准与执行约束", spec);
  }
  if (inst && inst !== spec && inst !== input.taskTitle.trim()) {
    lines.push("", "### 当轮补充指令", inst);
  }
  const upstream = (input.upstreamHandoffs ?? []).map((u) => {
    const trimmed =
      u.summary.length > MAX_UPSTREAM_HANDOFF_CHARS
        ? `${u.summary.slice(0, MAX_UPSTREAM_HANDOFF_CHARS - 10)}\n...[truncated]`
        : u.summary;
    return `<upstream_handoff code="${u.code}">\n${trimmed}\n</upstream_handoff>`;
  });
  if (upstream.length > 0) {
    lines.push("", "### 前置依赖与 @-Handoff 接力摘要", ...upstream);
  }
  lines.push("</round_task>");
  return lines.join("\n");
}

/**
 * 100% byte-stable Worker System Prompt: contains ONLY cross-round immutable Worker slot identity,
 * engineering rules, user addressing, project conventions, docs routing, and global redlines.
 * Per-round `taskSpecMd` and dynamic `upstreamHandoffs` are delivered via {@link buildWorkerRoundDispatchPrompt}
 * in the User Turn prompt so warm multi-round reuse preserves Prefix KV-Cache and never leaks Round 1 specs.
 */
export function buildSubAgentSystemPrompt(input: {
  project: ProjectRecord;
  subAgent: SubAgentDTO;
  globalMemory: GlobalMemoryItemDTO[];
  /** @deprecated `project_memory` is no longer injected into Worker prompts; project docs live in AGENTS.md -> docs/DECISIONS.md & docs/LESSONS.md. */
  projectMemory?: ProjectMemoryItemDTO[];
  /** @deprecated dynamic upstream handoffs are delivered per-round via {@link buildWorkerRoundDispatchPrompt}; ignored in static systemPrompt for KV-Cache stability. */
  upstreamHandoffs?: Array<{ code: string; summary: string }>;
  /** Current user display name (read at turn time); unset → neutral「你」. */
  userName?: string | null;
  /** True when FastSH MCP server is injected for this Worker session. */
  fastshEnabled?: boolean;
  /** Compact single-line summary of enabled custom CLI tools (`agentHint`), omitted when empty. */
  customToolsHint?: string | null;
  /** Optional static role code & name bound at spawn time (e.g. "UI-DESIGNER" / "UI 设计师"). */
  roleCode?: string | null;
  roleName?: string | null;
  /** Optional static role prompt snapshot persisted at spawn time. */
  rolePrompt?: string | null;
  /** True when global `orchestrationSettings.headlessUiTestRedline` applies to this UI/frontend Worker. */
  injectHeadlessUiRedline?: boolean;
  /** True when the bound role/profile has `allowWriteFiles: false` (read-only auditor / reviewer). */
  isReadOnly?: boolean;
}): string {
  const redlines = [...input.globalMemory]
    .sort(byCreatedThenId)
    .filter((m) => m.category === "redline")
    .map((m) => `- ${clipText(sanitizeMemoryForPrompt(m.content), MAX_MEMORY_ITEM_CHARS)}`);

  const projectConventions = input.project.systemPrompt?.trim() ?? "";
  const rolePrompt = input.rolePrompt?.trim() ?? "";
  const roleHeader = input.roleCode?.trim()
    ? `## 角色专职规范 (${input.roleCode.trim()}${input.roleName?.trim() ? ` · ${input.roleName.trim()}` : ""})`
    : "## 角色专职规范";
  const injectHeadlessUiRedline = input.injectHeadlessUiRedline === true;
  const customToolsHint = input.customToolsHint?.trim() ?? "";

  const isolationMode = input.subAgent.isolationMode ?? "worktree";
  const isolationNotice =
    isolationMode === "direct"
      ? "**直接协作模式 (DIRECT MODE)：你正直接工作在项目目录（系统已自动保留修改前快照备份）。若任务为代码深读/调研/审计，请严格遵循任务约束不修改源码；若需编辑文件请聚焦任务范围，避免无关改动；完工后调用 `anna_submit_handoff`。**"
      : "请优先在建议路径范围内修改代码；若因更新关联测试、类型或配置需要改动仓内其他文件，直接修改并在 handoff 摘要中列出即可，不要仅因路径围栏调用 `anna_ask_decision` 弹决策卡打扰用户。仅在遇真正的关键架构二选一或高危操作时调用 `anna_ask_decision`；完工后务必调用 `anna_submit_handoff`。";

  return [
    `# ${input.subAgent.code} · Project Worker`,
    `项目：${input.project.name} | 隔离模式：${isolationMode} | 分支：${input.subAgent.branch} | 端口偏移：+${input.subAgent.portOffset}`,
    `建议路径范围 (allowed_paths，软围栏建议)：${JSON.stringify(input.subAgent.allowedPaths)}`,
    isolationNotice,
    "",
    buildUserAddressingDirective(input.userName),
    ...(projectConventions
      ? ["", "## 项目级施工规范 (Project Conventions)", projectConventions]
      : []),
    ...(rolePrompt ? ["", roleHeader, rolePrompt] : []),
    ...(input.isReadOnly
      ? [
          "",
          "## 只读角色硬约束（allowWriteFiles = false）",
          "- 你处于只读审计/评审模式：**严禁写入、编辑、删除或移动项目工作区中的任何文件，严禁通过终端命令执行产生文件改动副作用的操作**（仅允许运行只读检索、诊断、分析或校验命令）。",
          "- 系统在 `direct` 只读交接时会自动校验工作区零文件改动；若检测到任何文件被修改、新增或删除，工作区将自动回滚且本次交接会被拒收。",
        ]
      : []),
    ...(injectHeadlessUiRedline
      ? ["", "## UI 测试后台静默红线（自动注入）", `- ${HEADLESS_UI_TEST_REDLINE_TEXT}`]
      : []),
    "",
    "## 任务清单与极简汇报规范 (`C-xxx` 轮次卡)",
    "- **自主排查契约**：每轮具体目标、验收清单（`checklist`）、约束与目录边界均通过当轮 `<round_task>` 下发（也可调 `anna_read_context` 查询）。请自主检索仓库并定位具体文件与实现方案，不依赖上游提供逐行改法，完工前自跑关联 typecheck 与无头单测。",
    "- **逐项实时勾选硬纪律**：每完成一个子项必须立刻调用 `anna_update_checklist` 推进至 `review` 并把精简结论写入 `feedback`（≤100 字，勿改写 `summary` 需求；Worker 无权标 `done`），**严禁全部做完攒到最后**才一次性勾选。长耗时或遇阻可调 `anna_post_update`（`phase: 'blocked'` 立即通知总控）。",
    "- **极简交接**：`anna_submit_handoff` 的 `summaryMd` 直接面向用户展示（2~5 行核心改动与验证结果，严禁堆砌过程流水账）；提交后 1~3 句收尾结束本轮。Commit 建议带 `[C-xxx]` 便于溯源。",
    "",
    SCRATCHPAD_DRAWING_SKILL_BLOCK,
    ...(input.fastshEnabled ? ["", FASTSH_WORKER_PROMPT_HINT] : []),
    ...(customToolsHint ? ["", `## 已启用自定义 CLI 工具：${customToolsHint}`] : []),
    "",
    "## 仓库项目文档（按需查阅）",
    "- 项目规范、生效架构决策与避坑清单沉淀在仓库文档中（数据库记忆仅属 ANNA 全局总控，不再全量注入 Worker 上下文）：",
    "  - 仓库根目录 `AGENTS.md`（入口与路由表）",
    "  - 按需查阅 `docs/DECISIONS.md`（当前生效的重大架构决策）与 `docs/LESSONS.md`（高频踩坑与避坑清单）",
    "",
    "## 全局必守红线",
    ...(redlines.length ? redlines : ["- (无)"]),
  ].join("\n");
}

/** Alias matching architecture blueprint naming for Worker spec prompt construction. */
export const buildSubAgentSpecPrompt = buildSubAgentSystemPrompt;
