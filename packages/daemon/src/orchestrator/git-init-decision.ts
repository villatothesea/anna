/**
 * 「此目录不是 Git 仓库」 decision card: a populated non-git folder is never initialized silently.
 * The user picks 「初始化 Git」 (safe init, see `safeInitProjectGit`) or 「暂不初始化」.
 */
import type { DecisionCardDTO, DecisionOptionDTO } from "@anna/shared";
import type { RequestDecisionInput } from "./decision-gate.ts";
import {
  ANNA_INITIAL_COMMIT_MESSAGE,
  GIT_INIT_MAX_FILES,
  type GitInitPreview,
  type SafeGitInitResult,
} from "../worktree/manager.ts";

export const GIT_INIT_DECISION_CATEGORY = "Git 初始化";
export const GIT_INIT_CONFIRM_OPTION = "git_init_confirm";
export const GIT_INIT_SKIP_OPTION = "git_init_skip";
export const GIT_INIT_DECISION_TITLE = "此目录不是 Git 仓库";

/** Fail-fast message of sub-agent / arena spawning while a dev project has no git yet. */
export const GIT_NOT_READY_MESSAGE =
  "项目尚未初始化 Git，等待拍板：请在决策卡「此目录不是 Git 仓库」中选择「初始化 Git」后再派发 Worktree 子代理（ANNA 可先直接只读分析，或将该目录改为日常非代码项目）。";

export function isGitInitDecisionCard(card: Pick<DecisionCardDTO, "category" | "options">): boolean {
  return (
    card.category === GIT_INIT_DECISION_CATEGORY &&
    card.options.some((o) => o.id === GIT_INIT_CONFIRM_OPTION)
  );
}

function fmtTop(top: Array<{ name: string; count: number }>): string {
  return top.map((t) => `${t.name}（${t.count}）`).join("、");
}

export function buildGitInitDecisionInput(input: {
  projectId: string;
  rootPath: string;
  preview?: GitInitPreview | null;
  note?: string;
}): RequestDecisionInput {
  const p = input.preview ?? null;
  const lines = [
    `\`${input.rootPath}\` 还不是 Git 仓库（或尚无任何提交）。代码开发项目的隔离 Worker 需要基于 Git Worktree 运行：初始化前无法派发 Worktree 子代理 / 赛马，但 ANNA 仍可直接分析目录或以直聊模式协助。`,
  ];
  if (p) {
    if (p.userFileCount === 0) {
      lines.push(
        `按${p.gitignoreExists ? "已有的 .gitignore" : " ANNA 默认 .gitignore（node_modules、构建产物、.env 等）"}过滤后，当前有 0 个待提交的用户文件（仅将${p.gitignoreExists ? "沿用已有 .gitignore" : "写入默认 .gitignore"}并完成首次提交）。`,
      );
    } else {
      lines.push(
        `按${p.gitignoreExists ? "已有的 .gitignore" : " ANNA 默认 .gitignore（node_modules、构建产物、.env 等）"}过滤后，首次提交将包含 ${p.count} 个文件（其中用户文件 ${p.userFileCount} 个）${p.topLevel.length ? `；顶层：${fmtTop(p.topLevel)}` : ""}。`,
      );
    }
    if (p.secretFiles.length > 0) {
      lines.push(`⚠ 检测到疑似密钥文件：${p.secretFiles.slice(0, 5).join("、")} —— 初始化会被拒绝，请先加入 .gitignore。`);
    }
    if (p.overLimit) {
      lines.push(`⚠ 文件数超过 ${GIT_INIT_MAX_FILES} 上限 —— 初始化会被拒绝，请先把大目录加入 .gitignore。`);
    }
  }
  if (input.note) lines.push(input.note);

  const options: DecisionOptionDTO[] = [
    {
      id: GIT_INIT_CONFIRM_OPTION,
      label: "初始化 Git（写入 .gitignore 并提交）",
      sub: "git init -b main；仅在缺少时写入默认 .gitignore；git add -A；首次提交（超量或含密钥则中止，不提交）",
      rec: true,
    },
    {
      id: GIT_INIT_SKIP_OPTION,
      label: "暂不初始化",
      sub: "保持目录原样；Worktree 隔离派发不可用，ANNA 仍可直接只读分析",
    },
  ];

  return {
    projectId: input.projectId,
    sourceKind: "mcp_ask",
    category: GIT_INIT_DECISION_CATEGORY,
    riskLevel: "medium",
    title: GIT_INIT_DECISION_TITLE,
    description: lines.join("\n"),
    commandPreview: `git init -b main && git add -A && git commit -m "${ANNA_INITIAL_COMMIT_MESSAGE}"`,
    options,
  };
}

/** System message after the user's choice / the init attempt. */
export function describeGitInitOutcome(
  res: SafeGitInitResult,
): { tone: "green" | "amber" | "red"; contentMd: string } {
  if (res.ok) {
    if (res.alreadyReady) {
      return { tone: "green", contentMd: "Git 仓库已就绪（已有提交，未做任何改动）。现在可以派发子代理。" };
    }
    return {
      tone: "green",
      contentMd: `Git 已初始化：首次提交 \`${ANNA_INITIAL_COMMIT_MESSAGE}\` 包含 ${res.committedCount} 个文件（分支 ${res.defaultBranch}，HEAD ${res.headCommit.slice(0, 8)}）${res.wroteGitignore ? "，已写入默认 .gitignore" : "，沿用已有 .gitignore"}。现在可以派发子代理。`,
    };
  }
  const lines = [`Git 初始化已中止：${res.message}`];
  if (res.reason === "secret_files" || res.reason === "too_many_files") {
    const suggest =
      res.reason === "secret_files"
        ? res.secretFiles
        : res.topLevel.filter((t) => t.name.endsWith("/")).slice(0, 5).map((t) => t.name);
    if (res.topLevel.length > 0) lines.push(`待提交文件分布：${fmtTop(res.topLevel)}。`);
    if (suggest.length > 0) {
      lines.push("建议在 .gitignore 中加入（确认不需要版本管理后）：", "```gitignore", ...suggest, "```");
    }
    lines.push("调整 .gitignore 后，再次派发 Worktree 子代理即会重新发起初始化决策。");
  }
  return { tone: res.reason === "secret_files" ? "red" : "amber", contentMd: lines.join("\n") };
}
