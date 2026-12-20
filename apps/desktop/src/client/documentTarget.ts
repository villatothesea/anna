import type { ChatMessage, Project, SubAgent, TalkLevel } from "./types";

export interface DocumentSourceDescriptor {
  path: string;
  name?: string;
  sourceProjectId?: string;
  sourceAgentId?: string;
}

export interface DocumentTargetContext {
  projects: readonly Project[];
  activeProjectId: string;
  talkLevel: TalkLevel;
  activeAgentId: string;
  globalMessages?: readonly ChatMessage[];
}

export type DocumentTargetReason =
  | "explicit"
  | "worktree"
  | "agent_files"
  | "agent_message"
  | "project_active_agent"
  | "fallback_current";

export interface DocumentTargetResolution {
  talkLevel: TalkLevel;
  projectId?: string;
  agentId?: string;
  /** Human-readable target label (e.g. "FE-WORKER", "写作助手", or "ANNA"). */
  label: string;
  reason: DocumentTargetReason;
}

/** Normalizes a Windows/POSIX file path or file:// URI into a comparable forward-slash key. */
export function normalizeComparePath(raw: string): string {
  let s = raw.trim();
  if (!s) return "";
  if (/^file:\/\//i.test(s)) {
    s = s.replace(/^file:\/\/\/?/i, "");
    try {
      s = decodeURIComponent(s);
    } catch {
      // Keep raw string if percent-decoding fails
    }
  }
  // Strip trailing #L... fragment or :line suffix when present on a file reference
  const hashIdx = s.indexOf("#");
  if (hashIdx > 0) {
    s = s.slice(0, hashIdx);
  }
  s = s.replace(/\\/g, "/").replace(/\/+$/, "");
  if (/^[A-Za-z]:\//.test(s) || /^[A-Za-z]:$/.test(s)) {
    s = s.toLowerCase();
  }
  return s;
}

function isPathInsideDir(fileNorm: string, dirNorm: string): boolean {
  if (!fileNorm || !dirNorm) return false;
  return fileNorm === dirNorm || fileNorm.startsWith(`${dirNorm}/`);
}

function relativeToDir(fileNorm: string, dirNorm: string): string | null {
  if (!fileNorm || !dirNorm) return null;
  if (!fileNorm.startsWith(`${dirNorm}/`)) return null;
  return fileNorm.slice(dirNorm.length + 1);
}

function baseNameOfPath(raw: string): string {
  const clean = raw.trim().replace(/[\\/]+$/, "");
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? clean;
}

/** Concise display label for a SubAgent (prefers `code`, falls back to `taskTitle` / `handle`). */
export function displayAgentLabel(agent: Pick<SubAgent, "id" | "code" | "taskTitle" | "handle">): string {
  const code = agent.code?.trim();
  if (code) return code;
  const title = agent.taskTitle?.trim();
  if (title) return title;
  const handle = agent.handle?.trim();
  if (handle) return handle;
  return agent.id;
}

/** Truncates a target label for compact menu display (e.g. "发送到会话 (写作助手)"). */
export function formatShortTargetLabel(label: string, maxChars = 18): string {
  const clean = label.trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function messageMentionsDocument(
  msg: ChatMessage,
  docNorm: string,
  relPaths: readonly string[],
): boolean {
  if (msg.kind === "human") return false;

  if (msg.attachments && msg.attachments.length > 0) {
    for (const att of msg.attachments) {
      if (att.path) {
        const attNorm = normalizeComparePath(att.path);
        if (attNorm && (attNorm === docNorm || relPaths.some((r) => attNorm.endsWith(`/${r}`)))) {
          return true;
        }
      }
    }
  }

  const rawText = msg.text;
  if (!rawText) return false;
  const normText = rawText.replace(/\\/g, "/").toLowerCase();
  const docLower = docNorm.toLowerCase();
  if (docLower && normText.includes(docLower)) {
    return true;
  }
  // Also match URL-encoded or slash-normalized relative paths when sufficiently specific (contains `/`)
  for (const rel of relPaths) {
    const relLower = rel.toLowerCase();
    if (relLower.includes("/") && normText.includes(relLower)) {
      return true;
    }
  }
  return false;
}

function findAgentById(
  projects: readonly Project[],
  agentId: string,
  preferredProjectId?: string,
): { project: Project; agent: SubAgent } | null {
  if (preferredProjectId) {
    const pref = projects.find((p) => p.id === preferredProjectId);
    const hit = pref?.agents.find((a) => a.id === agentId && !a.discarded);
    if (pref && hit) return { project: pref, agent: hit };
  }
  for (const p of projects) {
    const hit = p.agents.find((a) => a.id === agentId && !a.discarded);
    if (hit) return { project: p, agent: hit };
  }
  return null;
}

/**
 * Multi-level resolution to locate which Agent produced or owns a right-pane document:
 * 1. Explicit source metadata (`sourceAgentId` / `sourceProjectId`) recorded when opening the doc.
 * 2. Longest-prefix match against any non-discarded SubAgent's `worktreePath`.
 * 3. Match against SubAgent's changed `files` list.
 * 4. Match against SubAgent's `directMessages` (or project/global messages carrying `agentId` / `handoffCard`) mentioning or attaching the file.
 * 5. Project-level fallback: active direct/selected/recent agent under the owning project.
 * 6. Graceful fallback to the current active session (or ANNA global).
 */
export function resolveDocumentTargetAgent(
  doc: DocumentSourceDescriptor,
  ctx: DocumentTargetContext,
): DocumentTargetResolution {
  const { projects, activeProjectId, talkLevel, activeAgentId, globalMessages } = ctx;
  const docNorm = normalizeComparePath(doc.path);

  // 1. Explicit source metadata
  if (doc.sourceAgentId) {
    if (doc.sourceAgentId === "anna") {
      return {
        talkLevel: "global",
        label: "ANNA",
        reason: "explicit",
      };
    }
    const found = findAgentById(projects, doc.sourceAgentId, doc.sourceProjectId);
    if (found) {
      return {
        talkLevel: "agent",
        projectId: found.project.id,
        agentId: found.agent.id,
        label: displayAgentLabel(found.agent),
        reason: "explicit",
      };
    }
  }

  // 2. Worktree path longest-prefix match
  if (docNorm) {
    let bestWt: { project: Project; agent: SubAgent; len: number } | null = null;
    for (const p of projects) {
      for (const a of p.agents) {
        if (a.discarded || !a.worktreePath) continue;
        const wtNorm = normalizeComparePath(a.worktreePath);
        if (!wtNorm || !isPathInsideDir(docNorm, wtNorm)) continue;
        const len = wtNorm.length;
        if (
          !bestWt ||
          len > bestWt.len ||
          (len === bestWt.len &&
            Number(Boolean(a.archived)) < Number(Boolean(bestWt.agent.archived))) ||
          (len === bestWt.len &&
            Boolean(a.archived) === Boolean(bestWt.agent.archived) &&
            (a.updatedAt ?? 0) > (bestWt.agent.updatedAt ?? 0))
        ) {
          bestWt = { project: p, agent: a, len };
        }
      }
    }
    if (bestWt) {
      return {
        talkLevel: "agent",
        projectId: bestWt.project.id,
        agentId: bestWt.agent.id,
        label: displayAgentLabel(bestWt.agent),
        reason: "worktree",
      };
    }
  }

  // Compute candidate relative paths per project for steps 3 & 4
  if (docNorm) {
    // 3. Match against SubAgent changed `files`
    let bestFileMatch: { project: Project; agent: SubAgent } | null = null;
    for (const p of projects) {
      const projNorm = normalizeComparePath(p.path);
      const relToProj = relativeToDir(docNorm, projNorm);
      for (const a of p.agents) {
        if (a.discarded || !a.files || a.files.length === 0) continue;
        const wtNorm = a.worktreePath ? normalizeComparePath(a.worktreePath) : "";
        const relToWt = wtNorm ? relativeToDir(docNorm, wtNorm) : null;
        const matched = a.files.some((f) => {
          const fNorm = normalizeComparePath(f.path);
          if (!fNorm) return false;
          if (fNorm === docNorm) return true;
          if (relToWt && fNorm.toLowerCase() === relToWt.toLowerCase()) return true;
          if (relToProj && fNorm.toLowerCase() === relToProj.toLowerCase()) return true;
          return false;
        });
        if (!matched) continue;
        if (
          !bestFileMatch ||
          Number(Boolean(a.archived)) < Number(Boolean(bestFileMatch.agent.archived)) ||
          (Boolean(a.archived) === Boolean(bestFileMatch.agent.archived) &&
            (a.updatedAt ?? 0) > (bestFileMatch.agent.updatedAt ?? 0))
        ) {
          bestFileMatch = { project: p, agent: a };
        }
      }
    }
    if (bestFileMatch) {
      return {
        talkLevel: "agent",
        projectId: bestFileMatch.project.id,
        agentId: bestFileMatch.agent.id,
        label: displayAgentLabel(bestFileMatch.agent),
        reason: "agent_files",
      };
    }

    // 4. Match against SubAgent directMessages & project/global messages mentioning the document
    const msgMatchHolder: { best: { project: Project; agent: SubAgent; ts: number } | null } = {
      best: null,
    };
    const considerMsgHit = (project: Project, agent: SubAgent, ts: number) => {
      if (agent.discarded) return;
      const cur = msgMatchHolder.best;
      if (
        !cur ||
        Number(Boolean(agent.archived)) < Number(Boolean(cur.agent.archived)) ||
        (Boolean(agent.archived) === Boolean(cur.agent.archived) && ts >= cur.ts)
      ) {
        msgMatchHolder.best = { project, agent, ts };
      }
    };

    for (const p of projects) {
      const projNorm = normalizeComparePath(p.path);
      const relToProj = relativeToDir(docNorm, projNorm);
      for (const a of p.agents) {
        if (a.discarded) continue;
        const wtNorm = a.worktreePath ? normalizeComparePath(a.worktreePath) : "";
        const relToWt = wtNorm ? relativeToDir(docNorm, wtNorm) : null;
        const relPaths = [relToWt, relToProj].filter((x): x is string => Boolean(x));
        for (let i = a.directMessages.length - 1; i >= 0; i -= 1) {
          const msg = a.directMessages[i]!;
          if (messageMentionsDocument(msg, docNorm, relPaths)) {
            considerMsgHit(p, a, msg.createdAt ?? i);
            break;
          }
        }
      }
      // Also scan project.messages carrying an explicit agentId or handoffCard
      const projRelPaths = relToProj ? [relToProj] : [];
      for (let i = p.messages.length - 1; i >= 0; i -= 1) {
        const msg = p.messages[i]!;
        const targetAgentId = msg.handoffCard?.subAgentId ?? msg.agentId;
        if (!targetAgentId) continue;
        if (messageMentionsDocument(msg, docNorm, projRelPaths)) {
          const hit = p.agents.find((a) => a.id === targetAgentId && !a.discarded);
          if (hit) {
            considerMsgHit(p, hit, msg.createdAt ?? i);
          }
        }
      }
    }

    // Scan global ANNA messages with handoffCard / agentId mentioning the file
    if (globalMessages && globalMessages.length > 0) {
      for (let i = globalMessages.length - 1; i >= 0; i -= 1) {
        const msg = globalMessages[i]!;
        const targetAgentId = msg.handoffCard?.subAgentId ?? msg.agentId;
        if (!targetAgentId) continue;
        const found = findAgentById(projects, targetAgentId, msg.handoffCard?.projectId ?? msg.projectId);
        if (!found) continue;
        const projNorm = normalizeComparePath(found.project.path);
        const relToProj = relativeToDir(docNorm, projNorm);
        const relPaths = relToProj ? [relToProj] : [];
        if (messageMentionsDocument(msg, docNorm, relPaths)) {
          considerMsgHit(found.project, found.agent, msg.createdAt ?? i);
        }
      }
    }

    if (msgMatchHolder.best) {
      return {
        talkLevel: "agent",
        projectId: msgMatchHolder.best.project.id,
        agentId: msgMatchHolder.best.agent.id,
        label: displayAgentLabel(msgMatchHolder.best.agent),
        reason: "agent_message",
      };
    }
  }

  // 5. Project-level fallback (explicit sourceProjectId or longest project.path prefix)
  let owningProject: Project | null = null;
  if (doc.sourceProjectId) {
    owningProject = projects.find((p) => p.id === doc.sourceProjectId) ?? null;
  }
  if (!owningProject && docNorm) {
    let bestProjLen = -1;
    for (const p of projects) {
      const pNorm = normalizeComparePath(p.path);
      if (pNorm && isPathInsideDir(docNorm, pNorm) && pNorm.length > bestProjLen) {
        bestProjLen = pNorm.length;
        owningProject = p;
      }
    }
  }

  if (owningProject) {
    const activeAgents = owningProject.agents.filter((a) => !a.archived && !a.discarded);
    if (activeAgents.length === 1) {
      const only = activeAgents[0]!;
      return {
        talkLevel: "agent",
        projectId: owningProject.id,
        agentId: only.id,
        label: displayAgentLabel(only),
        reason: "project_active_agent",
      };
    }
    const directAgents = activeAgents.filter((a) => a.bypassOrchestrator);
    if (directAgents.length > 0) {
      const preferred =
        directAgents.find((a) => a.id === owningProject!.selectedAgentId) ??
        [...directAgents].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0]!;
      return {
        talkLevel: "agent",
        projectId: owningProject.id,
        agentId: preferred.id,
        label: displayAgentLabel(preferred),
        reason: "project_active_agent",
      };
    }
  }

  // 6. Graceful fallback to current active session
  if (talkLevel === "agent" && activeAgentId) {
    const cur = findAgentById(projects, activeAgentId, activeProjectId);
    if (cur) {
      return {
        talkLevel: "agent",
        projectId: cur.project.id,
        agentId: cur.agent.id,
        label: displayAgentLabel(cur.agent),
        reason: "fallback_current",
      };
    }
  }

  return {
    talkLevel: "global",
    label: "ANNA",
    reason: "fallback_current",
  };
}

export interface FormatDocumentQuoteInput {
  path: string;
  name?: string;
  line?: number;
  endLine?: number;
  selectedText?: string;
}

/**
 * Formats a right-pane document selection (or whole-document reference when no selection exists)
 * for insertion into the target session's quote strip / composer.
 */
export function formatDocumentQuoteForChat(input: FormatDocumentQuoteInput): string {
  const cleanPath = input.path.trim();
  const docName = input.name?.trim() || baseNameOfPath(cleanPath) || cleanPath;
  let lineSuffix = "";
  if (typeof input.line === "number" && Number.isFinite(input.line) && input.line > 0) {
    const start = Math.floor(input.line);
    if (
      typeof input.endLine === "number" &&
      Number.isFinite(input.endLine) &&
      Math.floor(input.endLine) > start
    ) {
      lineSuffix = `#L${start}-L${Math.floor(input.endLine)}`;
    } else {
      lineSuffix = `#L${start}`;
    }
  }
  const hasDistinctPath = Boolean(cleanPath && cleanPath !== docName);
  const header = hasDistinctPath
    ? `\`${docName}${lineSuffix}\` (\`${cleanPath}\`)`
    : `\`${docName}${lineSuffix}\``;
  const sel = input.selectedText?.trim() ?? "";
  if (!sel) return header;
  return `${header}\n${sel}`;
}
