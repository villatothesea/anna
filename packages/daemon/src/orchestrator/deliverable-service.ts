import { existsSync, statSync } from "node:fs";
import {
  AnnaRpcError,
  JSON_RPC_ERRORS,
  inferDeliverableKind,
  isAbsoluteDeliverablePath,
  isDeliverableWebUrl,
  resolveDeliverableLocalPath,
  type DeliverableDTO,
  type DeliverableKind,
} from "@anna/shared";
import type { EventJournal } from "../db/event-journal.ts";
import type {
  DeliverableListFilter,
  DeliverableRepo,
} from "../db/repos/deliverable.repo.ts";
import type { ProjectRepo } from "../db/repos/project.repo.ts";
import type { SubAgentRepo } from "../db/repos/subagent.repo.ts";

export interface CreateDeliverableInput {
  title: string;
  path: string;
  summary?: string | null;
  kind?: DeliverableKind;
  projectId?: string | null;
  projectName?: string | null;
  subAgentId?: string | null;
  workerCode?: string | null;
}

function probeLocalDirectory(targetPath: string): boolean {
  const trimmed = targetPath.trim();
  if (!trimmed || /^https?:\/\//i.test(trimmed)) return false;
  let candidate = trimmed;
  if (/^file:\/\//i.test(candidate)) {
    candidate = candidate.split(/[?#]/)[0] ?? candidate;
    candidate = candidate.replace(/^file:\/\/\/?/i, "");
    try {
      candidate = decodeURIComponent(candidate);
    } catch {
      // Keep raw decoded body
    }
    if (process.platform === "win32" && /^[A-Za-z]:\//.test(candidate)) {
      candidate = candidate.replace(/\//g, "\\");
    } else if (process.platform !== "win32" && !candidate.startsWith("/")) {
      candidate = `/${candidate}`;
    }
  }
  try {
    return existsSync(candidate) && statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Briefing 「交付面板」 domain service shared by JSON-RPC (`deliverables.*`) and
 * the ANNA MCP tool (`anna_manage_deliverables`). Broadcasts real-time events
 * (`deliverable.created`, `deliverable.updated`, `deliverable.deleted`) on every mutation.
 */
export class DeliverableService {
  constructor(
    private readonly deps: {
      deliverables: DeliverableRepo;
      projects?: ProjectRepo;
      subAgents?: SubAgentRepo;
      journal: EventJournal;
    },
  ) {}

  public list(filter?: DeliverableListFilter): DeliverableDTO[] {
    return this.deps.deliverables.list(filter);
  }

  public create(input: CreateDeliverableInput): { deliverable: DeliverableDTO; created: boolean } {
    const title = input.title?.trim();
    const path = input.path?.trim();
    if (!title) {
      throw new AnnaRpcError("INVALID_PARAMS", "Deliverable title is required", JSON_RPC_ERRORS.INVALID_PARAMS);
    }
    if (!path) {
      throw new AnnaRpcError("INVALID_PARAMS", "Deliverable path is required", JSON_RPC_ERRORS.INVALID_PARAMS);
    }

    let projectId = input.projectId?.trim() || null;
    let projectName = input.projectName?.trim() || null;
    const subAgentId = input.subAgentId?.trim() || null;
    let workerCode = input.workerCode?.trim() || null;

    let subAgentWorktreePath: string | null = null;
    if (subAgentId && this.deps.subAgents) {
      const subAgent = this.deps.subAgents.getById(subAgentId);
      if (subAgent) {
        if (!workerCode) workerCode = subAgent.code;
        if (!projectId) projectId = subAgent.projectId;
        if (subAgent.worktreePath?.trim()) subAgentWorktreePath = subAgent.worktreePath.trim();
      }
    }

    let projectRootPath: string | null = null;
    if (projectId && this.deps.projects) {
      const project = this.deps.projects.getByIdOrName(projectId);
      if (project) {
        projectId = project.id;
        if (!projectName) projectName = project.name;
        if (project.rootPath?.trim()) projectRootPath = project.rootPath.trim();
      }
    } else if (projectName && this.deps.projects) {
      const project = this.deps.projects.getByIdOrName(projectName);
      if (project) {
        projectId = project.id;
        projectName = project.name;
        if (project.rootPath?.trim()) projectRootPath = project.rootPath.trim();
      }
    }

    // Resolve project-relative deliverable paths (e.g. `docs/design/demo.html`) against
    // the project root (or worktree root when only present in an unmerged worktree) so
    // reveal/open works reliably across daemon CWD & Windows Explorer.
    let normalizedPath = path;
    if (!isDeliverableWebUrl(path) && !isAbsoluteDeliverablePath(path)) {
      const candidates: string[] = [];
      if (projectRootPath) {
        candidates.push(resolveDeliverableLocalPath(path, projectRootPath));
      }
      if (subAgentWorktreePath) {
        candidates.push(resolveDeliverableLocalPath(path, subAgentWorktreePath));
      }
      const existingCandidate = candidates.find((c) => {
        try {
          return existsSync(c);
        } catch {
          return false;
        }
      });
      if (existingCandidate) {
        normalizedPath = existingCandidate;
      } else if (candidates.length > 0) {
        normalizedPath = candidates[0]!;
      }
    }

    const kind: DeliverableKind =
      input.kind ?? inferDeliverableKind(normalizedPath, probeLocalDirectory(normalizedPath));

    const { deliverable, created } = this.deps.deliverables.upsertByPath({
      title,
      path: normalizedPath,
      summary: input.summary,
      kind,
      projectId,
      projectName,
      subAgentId,
      workerCode,
    });

    this.deps.journal.append({
      type: created ? "deliverable.created" : "deliverable.updated",
      ...(deliverable.projectId ? { projectId: deliverable.projectId } : {}),
      ...(deliverable.subAgentId ? { subAgentId: deliverable.subAgentId } : {}),
      payload: { deliverable },
    });

    return { deliverable, created };
  }

  public markViewed(id: string): { deliverable: DeliverableDTO } {
    const deliverable = this.deps.deliverables.markViewed(id);
    if (!deliverable) throw notFound(id);
    this.deps.journal.append({
      type: "deliverable.updated",
      ...(deliverable.projectId ? { projectId: deliverable.projectId } : {}),
      ...(deliverable.subAgentId ? { subAgentId: deliverable.subAgentId } : {}),
      payload: { deliverable },
    });
    return { deliverable };
  }

  public archive(id: string): { deliverable: DeliverableDTO } {
    const deliverable = this.deps.deliverables.archive(id);
    if (!deliverable) throw notFound(id);
    this.deps.journal.append({
      type: "deliverable.updated",
      ...(deliverable.projectId ? { projectId: deliverable.projectId } : {}),
      ...(deliverable.subAgentId ? { subAgentId: deliverable.subAgentId } : {}),
      payload: { deliverable },
    });
    return { deliverable };
  }

  public unarchive(id: string): { deliverable: DeliverableDTO } {
    const deliverable = this.deps.deliverables.unarchive(id);
    if (!deliverable) throw notFound(id);
    this.deps.journal.append({
      type: "deliverable.updated",
      ...(deliverable.projectId ? { projectId: deliverable.projectId } : {}),
      ...(deliverable.subAgentId ? { subAgentId: deliverable.subAgentId } : {}),
      payload: { deliverable },
    });
    return { deliverable };
  }

  public archiveAll(projectId?: string): { archivedCount: number; deliverables: DeliverableDTO[] } {
    const deliverables = this.deps.deliverables.archiveAll(projectId);
    if (deliverables.length > 0) {
      this.deps.journal.append({
        type: "deliverable.updated",
        ...(projectId ? { projectId } : {}),
        payload: { deliverables },
      });
    }
    return { archivedCount: deliverables.length, deliverables };
  }

  public delete(id: string): { deleted: true; deliverableId: string } {
    const existing = this.deps.deliverables.get(id);
    if (!existing || !this.deps.deliverables.delete(id)) {
      throw notFound(id);
    }
    this.deps.journal.append({
      type: "deliverable.deleted",
      ...(existing.projectId ? { projectId: existing.projectId } : {}),
      ...(existing.subAgentId ? { subAgentId: existing.subAgentId } : {}),
      payload: { deliverableId: id },
    });
    return { deleted: true, deliverableId: id };
  }
}

function notFound(id: string): AnnaRpcError {
  return new AnnaRpcError("NOT_FOUND", `Deliverable not found: ${id}`, JSON_RPC_ERRORS.NOT_FOUND);
}
