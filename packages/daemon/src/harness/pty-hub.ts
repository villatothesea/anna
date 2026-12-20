import { existsSync } from "node:fs";
import type { AgentLogItemDTO, SubAgentDTO } from "@anna/shared";
import { AnnaRpcError, encodePtyFrame, JSON_RPC_ERRORS, PTY_FRAME_TYPE } from "@anna/shared";
import type { EventJournal } from "../db/event-journal.ts";
import type { Repositories } from "../db/repos/index.ts";
import type { AnnaSqlite } from "../db/sqlite.ts";
import type { ProcessTreeRegistry } from "./win32-job.ts";
import { buildIsolatedWorktreeEnv } from "../worktree/env-isolator.ts";
import { filterSafeCustomToolEnv } from "@anna/shared";
import { captureDirtySnapshotRef } from "../worktree/manager.ts";
import { execGit } from "../worktree/git.ts";

const MAX_RING_BYTES = 64 * 1024;
const MAX_STRUCTURED_LOGS = 200;

export type PtyFrameSink = (frame: Uint8Array, subAgentId: string) => void;

interface PtySessionState {
  subAgentId: string;
  proc: ReturnType<typeof Bun.spawn> | null;
  cols: number;
  rows: number;
  ringChunks: Uint8Array[];
  ringBytes: number;
  pendingBroadcast: Uint8Array[];
  broadcastTimer: ReturnType<typeof setTimeout> | null;
  subscribers: Set<string>;
  /** Ad-hoc takeover state for project-root fallback shells (`${projectId}-main`) without a DB sub_agent row. */
  adHocTakeover: boolean;
}

interface ResolvedPtyTarget {
  id: string;
  projectId: string;
  cwd: string;
  branch: string;
  portOffset: number;
  subAgent: SubAgentDTO | null;
}

export class PtyHub {
  private readonly sqlite: AnnaSqlite;
  private readonly repos: Repositories;
  private readonly journal: EventJournal;
  private readonly processRegistry: ProcessTreeRegistry;
  private readonly sessions = new Map<string, PtySessionState>();
  private readonly structuredLogs = new Map<string, AgentLogItemDTO[]>();
  private readonly clientSinks = new Map<string, PtyFrameSink>();
  private onInterruptTurn?: (subAgentId: string) => Promise<void>;
  private getHuacnleeCargoEnv?: () => { binDir: string; cargoHomeDir: string | null } | null;
  private getCustomToolsEnv?: () => Record<string, string>;

  constructor(
    sqlite: AnnaSqlite,
    repos: Repositories,
    journal: EventJournal,
    processRegistry: ProcessTreeRegistry,
  ) {
    this.sqlite = sqlite;
    this.repos = repos;
    this.journal = journal;
    this.processRegistry = processRegistry;
  }

  public setInterruptTurnHandler(fn: (subAgentId: string) => Promise<void>): void {
    this.onInterruptTurn = fn;
  }

  public setHuacnleeCargoEnvProvider(
    fn: () => { binDir: string; cargoHomeDir: string | null } | null,
  ): void {
    this.getHuacnleeCargoEnv = fn;
  }

  public setCustomToolsEnvProvider(fn: () => Record<string, string>): void {
    this.getCustomToolsEnv = fn;
  }

  public registerClientSink(clientId: string, sink: PtyFrameSink): void {
    this.clientSinks.set(clientId, sink);
  }

  public unregisterClientSink(clientId: string): void {
    this.clientSinks.delete(clientId);
    for (const session of this.sessions.values()) {
      session.subscribers.delete(clientId);
    }
  }

  public appendStructuredLog(subAgentId: string, log: AgentLogItemDTO): void {
    const list = this.structuredLogs.get(subAgentId) ?? [];
    list.push(log);
    if (list.length > MAX_STRUCTURED_LOGS) {
      list.splice(0, list.length - MAX_STRUCTURED_LOGS);
    }
    this.structuredLogs.set(subAgentId, list);
  }

  public getStructuredLogs(subAgentId: string): AgentLogItemDTO[] {
    return [...(this.structuredLogs.get(subAgentId) ?? [])];
  }

  private getOrCreateSessionState(subAgentId: string, cols = 120, rows = 32): PtySessionState {
    let state = this.sessions.get(subAgentId);
    if (!state) {
      state = {
        subAgentId,
        proc: null,
        cols,
        rows,
        ringChunks: [],
        ringBytes: 0,
        pendingBroadcast: [],
        broadcastTimer: null,
        subscribers: new Set<string>(),
        adHocTakeover: false,
      };
      this.sessions.set(subAgentId, state);
    }
    return state;
  }

  private resolveTarget(subAgentId: string): ResolvedPtyTarget | null {
    const subAgent = this.repos.subAgents.getById(subAgentId);
    if (subAgent) {
      const project = this.repos.projects.getById(subAgent.projectId);
      const cwd =
        subAgent.worktreePath && existsSync(subAgent.worktreePath)
          ? subAgent.worktreePath
          : project?.rootPath && existsSync(project.rootPath)
            ? project.rootPath
            : process.cwd();
      return {
        id: subAgent.id,
        projectId: subAgent.projectId,
        cwd,
        branch: subAgent.branch,
        portOffset: subAgent.portOffset,
        subAgent,
      };
    }
    if (subAgentId.endsWith("-main")) {
      const projectId = subAgentId.slice(0, -"-main".length);
      const project = this.repos.projects.getById(projectId);
      if (project) {
        const cwd =
          project.rootPath && existsSync(project.rootPath) ? project.rootPath : process.cwd();
        return {
          id: subAgentId,
          projectId: project.id,
          cwd,
          branch: "main",
          portOffset: 0,
          subAgent: null,
        };
      }
    }
    return null;
  }

  private async safeCaptureSnapshotRef(dirPath: string): Promise<string | null> {
    if (!dirPath || !existsSync(dirPath)) return null;
    try {
      return await captureDirtySnapshotRef(dirPath);
    } catch {
      // Non-git directories (e.g. direct-mode writing/daily projects) or empty repos with no HEAD
      // cannot produce a git snapshot ref; skip diff baseline cleanly instead of failing PTY takeover.
      return null;
    }
  }

  private buildSyntheticSubAgent(target: ResolvedPtyTarget, takeoverActive: boolean): SubAgentDTO {
    const now = Date.now();
    return {
      id: target.id,
      projectId: target.projectId,
      color: "#88C0D0",
      planStepId: null,
      arenaId: null,
      arenaSlot: null,
      parentSubAgentId: null,
      forkGeneration: 0,
      retryCount: 0,
      code: "WORKSPACE",
      handle: "workspace",
      taskTitle: "Workspace Shell",
      taskSpecMd: "",
      worktreePath: target.cwd,
      branch: target.branch,
      baseCommit: "HEAD",
      headCommit: null,
      portOffset: target.portOffset,
      isolationMode: "direct",
      dependsOn: [],
      allowedPaths: [],
      cliDriver: "claude",
      modelId: null,
      thinking: "medium",
      transportMode: "pty",
      externalSid: null,
      pid: this.sessions.get(target.id)?.proc?.pid ?? null,
      status: takeoverActive ? "waiting" : "queued",
      takeoverActive,
      takeoverBaselineRef: null,
      bypassOrchestrator: false,
      merged: false,
      mergedCommit: null,
      discardedReason: null,
      verifyPassed: null,
      verifyDurationMs: null,
      stallCount: 0,
      lastDiffHash: null,
      diffAdd: 0,
      diffDel: 0,
      scopeViolations: [],
      handoffSummaryMd: null,
      rawLogPath: "",
      costSpentUsd: 0,
      lastHeartbeatAt: now,
      lastError: null,
      lastFailedPrompt: null,
      pendingCliHandoff: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
    };
  }

  private sendReplayToClient(clientId: string, state: PtySessionState): void {
    const sink = this.clientSinks.get(clientId);
    if (!sink) return;
    const replayFrame = encodePtyFrame(
      PTY_FRAME_TYPE.REPLAY,
      state.subAgentId,
      this.buildReplayBytes(state),
    );
    try {
      sink(replayFrame, state.subAgentId);
    } catch {
      // ignore
    }
  }

  public appendRingBufferAndBroadcast(subAgentId: string, chunk: Uint8Array): void {
    const state = this.getOrCreateSessionState(subAgentId);
    const copy = new Uint8Array(chunk);
    state.ringChunks.push(copy);
    state.ringBytes += copy.byteLength;
    while (state.ringBytes > MAX_RING_BYTES && state.ringChunks.length > 1) {
      const removed = state.ringChunks.shift()!;
      state.ringBytes -= removed.byteLength;
    }

    state.pendingBroadcast.push(copy);
    if (!state.broadcastTimer) {
      state.broadcastTimer = setTimeout(() => {
        state.broadcastTimer = null;
        this.flushStdoutFrames(state);
      }, 16);
    }
  }

  private flushStdoutFrames(state: PtySessionState): void {
    if (state.pendingBroadcast.length === 0) return;
    const totalLen = state.pendingBroadcast.reduce((sum, c) => sum + c.byteLength, 0);
    const merged = new Uint8Array(totalLen);
    let offset = 0;
    for (const c of state.pendingBroadcast) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    state.pendingBroadcast = [];

    const frame = encodePtyFrame(PTY_FRAME_TYPE.STDOUT, state.subAgentId, merged);
    for (const clientId of state.subscribers) {
      const sink = this.clientSinks.get(clientId);
      if (sink) {
        try {
          sink(frame, state.subAgentId);
        } catch {
          // ignore sink errors
        }
      }
    }
  }

  private buildReplayBytes(state: PtySessionState): Uint8Array {
    const merged = new Uint8Array(state.ringBytes);
    let offset = 0;
    for (const c of state.ringChunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    return merged;
  }

  private ensurePtySpawned(target: ResolvedPtyTarget, cols: number, rows: number): PtySessionState {
    const state = this.getOrCreateSessionState(target.id, cols, rows);
    if (state.proc && state.proc.exitCode === null) {
      return state;
    }

    const project = this.repos.projects.getById(target.projectId);
    const cwd =
      target.cwd && existsSync(target.cwd)
        ? target.cwd
        : project?.rootPath && existsSync(project.rootPath)
          ? project.rootPath
          : process.cwd();
    if (!existsSync(cwd)) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `工作目录不存在，无法启动 PTY 终端: ${cwd}`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }

    const cargoEnv = this.getHuacnleeCargoEnv?.();
    const customToolsEnv = this.getCustomToolsEnv?.();
    const baseEnv = project
      ? buildIsolatedWorktreeEnv(project, cwd, target.branch, target.portOffset, undefined, {
          huacnleeCargoBinDir: cargoEnv?.binDir,
          huacnleeCargoHomeDir: cargoEnv?.cargoHomeDir,
          customToolsEnv,
        })
      : {
          ...(process.env as Record<string, string>),
          ...(customToolsEnv ? filterSafeCustomToolEnv(customToolsEnv) : {}),
        };
    // Interactive human PTY should not inherit batch/CI non-color overrides
    // P1-15: Inject ANNA_TERMINAL_ID so CLI hooks inside the embedded terminal can report state cleanly.
    const env: Record<string, string> = {
      ...baseEnv,
      ANNA_TERMINAL_ID: target.id,
    };
    delete env.CI;
    delete env.NO_COLOR;
    delete env.FORCE_COLOR;
    delete env.GIT_TERMINAL_PROMPT;

    const candidates: string[][] = [];
    if (process.platform === "win32") {
      const pwshPath = Bun.which("pwsh");
      if (pwshPath) {
        candidates.push([pwshPath, "-NoLogo"]);
      }
      const winPsPath = Bun.which("powershell.exe") ?? "powershell.exe";
      candidates.push([
        winPsPath,
        "-NoLogo",
        "-NoExit",
        "-Command",
        "[Console]::InputEncoding=[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); $OutputEncoding=[System.Text.UTF8Encoding]::new($false)",
      ]);
    } else {
      const bashPath = Bun.which("bash");
      if (bashPath) candidates.push([bashPath]);
      candidates.push(["/bin/sh"]);
    }

    let proc: ReturnType<typeof Bun.spawn> | null = null;
    let lastSpawnErr: unknown = null;
    for (const shellArgs of candidates) {
      try {
        const candidateProc = Bun.spawn(shellArgs, {
          cwd,
          env,
          terminal: {
            cols,
            rows,
            data: (_term, chunk: Uint8Array) => {
              this.appendRingBufferAndBroadcast(target.id, chunk);
            },
          },
        });
        if (!candidateProc.terminal) {
          try {
            candidateProc.kill();
          } catch {
            // ignore
          }
          lastSpawnErr = new Error(`Shell "${shellArgs[0]}" did not allocate a PTY handle`);
          continue;
        }
        proc = candidateProc;
        break;
      } catch (err) {
        lastSpawnErr = err;
      }
    }

    if (!proc) {
      const reason = lastSpawnErr instanceof Error ? lastSpawnErr.message : String(lastSpawnErr ?? "unknown error");
      throw new AnnaRpcError(
        "INTERNAL_ERROR",
        `启动交互式 PTY 终端失败 (${cwd}): ${reason}`,
        JSON_RPC_ERRORS.INTERNAL_ERROR,
      );
    }

    state.proc = proc;
    state.cols = cols;
    state.rows = rows;
    this.processRegistry.attach(target.id, proc.pid);

    void proc.exited.then((code) => {
      if (state.proc !== proc) return;
      state.proc = null;
      if (this.sessions.get(target.id) !== state) return;
      let stillTakenOver = false;
      try {
        stillTakenOver = target.subAgent
          ? Boolean(this.repos.subAgents.getById(target.id)?.takeoverActive)
          : state.adHocTakeover;
      } catch {
        // SQLite may already be closed during daemon shutdown
        return;
      }
      if (stillTakenOver) {
        const msg = `\r\n\x1b[33m[pty]\x1b[0m 终端进程已退出 (code=${code ?? "unknown"})\r\n`;
        this.appendRingBufferAndBroadcast(target.id, new TextEncoder().encode(msg));
      }
    });

    return state;
  }

  public attach(
    clientId: string,
    subAgentId: string,
    cols = 120,
    rows = 32,
  ): { attached: true; takeoverActive: boolean; structuredLogs: AgentLogItemDTO[] } {
    const target = this.resolveTarget(subAgentId);
    if (!target) {
      throw new AnnaRpcError("NOT_FOUND", `Sub-agent not found: ${subAgentId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    const state = this.getOrCreateSessionState(subAgentId, cols, rows);
    state.subscribers.add(clientId);

    // Immediately send 0x03 PTY_REPLAY frame to this client
    this.sendReplayToClient(clientId, state);

    const takeoverActive = target.subAgent ? target.subAgent.takeoverActive : state.adHocTakeover;
    if (takeoverActive) {
      this.ensurePtySpawned(target, cols, rows);
    }

    return {
      attached: true,
      takeoverActive,
      structuredLogs: this.getStructuredLogs(subAgentId),
    };
  }

  public detach(clientId: string, subAgentId: string): { detached: true } {
    const state = this.sessions.get(subAgentId);
    if (state) {
      state.subscribers.delete(clientId);
    }
    return { detached: true };
  }

  public resize(subAgentId: string, cols: number, rows: number): { resized: true } {
    const state = this.sessions.get(subAgentId);
    if (state) {
      state.cols = cols;
      state.rows = rows;
      try {
        state.proc?.terminal?.resize(cols, rows);
      } catch {
        // ignore resize errors on exited terminal
      }
    }
    return { resized: true };
  }

  /**
   * Write user stdin bytes into ConPTY ONLY when takeover is active!
   */
  public writeInput(subAgentId: string, data: Uint8Array | string): boolean {
    const target = this.resolveTarget(subAgentId);
    if (!target) return false;
    const existingState = this.sessions.get(subAgentId);
    const takeoverActive = target.subAgent
      ? target.subAgent.takeoverActive
      : Boolean(existingState?.adHocTakeover);
    if (!takeoverActive) {
      return false;
    }
    const state = this.ensurePtySpawned(target, existingState?.cols ?? 120, existingState?.rows ?? 32);
    if (!state.proc?.terminal) return false;
    state.proc.terminal.write(data);
    return true;
  }

  public async takeover(
    subAgentId: string,
    cols = 120,
    rows = 32,
    clientId?: string,
  ): Promise<{ subAgent: SubAgentDTO }> {
    const target = this.resolveTarget(subAgentId);
    if (!target) {
      throw new AnnaRpcError("NOT_FOUND", `Sub-agent not found: ${subAgentId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }

    const state = this.getOrCreateSessionState(subAgentId, cols, rows);
    const alreadyRunning = Boolean(state.proc && state.proc.exitCode === null);
    if (clientId) {
      state.subscribers.add(clientId);
    }

    if (!target.subAgent) {
      this.ensurePtySpawned(target, cols, rows);
      state.adHocTakeover = true;
      if (clientId && alreadyRunning) {
        this.sendReplayToClient(clientId, state);
      }
      return { subAgent: this.buildSyntheticSubAgent(target, true) };
    }

    const subAgent = target.subAgent;
    if (this.onInterruptTurn) {
      await this.onInterruptTurn(subAgentId);
    }

    const baselineRef = await this.safeCaptureSnapshotRef(target.cwd);

    // Spawn ConPTY BEFORE persisting takeoverActive=true so a spawn failure never leaves
    // SQLite stuck in takeoverActive=true without a live terminal process.
    this.ensurePtySpawned(target, cols, rows);

    let updated: SubAgentDTO;
    try {
      updated = this.sqlite.transaction(() => {
        const sa = this.repos.subAgents.update(subAgentId, {
          takeoverActive: true,
          takeoverBaselineRef: baselineRef,
          status: subAgent.status === "running" ? "waiting" : subAgent.status,
        })!;
        this.journal.append({
          type: "subagent.updated",
          projectId: sa.projectId,
          subAgentId: sa.id,
          payload: { subAgent: sa },
        });
        return sa;
      });
    } catch (err) {
      if (!alreadyRunning) {
        this.closeSession(subAgentId);
      }
      throw err;
    }

    if (clientId && alreadyRunning) {
      this.sendReplayToClient(clientId, state);
    }

    return { subAgent: updated };
  }

  public async release(subAgentId: string): Promise<{
    subAgent: SubAgentDTO;
    humanDiffSummary: string;
    newMemoryVersion: number;
  }> {
    const target = this.resolveTarget(subAgentId);
    if (!target) {
      throw new AnnaRpcError("NOT_FOUND", `Sub-agent not found: ${subAgentId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    if (!target.subAgent) {
      const state = this.sessions.get(subAgentId);
      if (state) state.adHocTakeover = false;
      this.closeSession(subAgentId);
      const proj = this.repos.projects.getById(target.projectId);
      return {
        subAgent: this.buildSyntheticSubAgent(target, false),
        humanDiffSummary: "已关闭项目工作区交互终端。",
        newMemoryVersion: proj?.memoryVersion ?? 1,
      };
    }
    const subAgent = target.subAgent;

    let humanDiffSummary = "人工接管期间未产生代码改动。";
    if (subAgent.takeoverBaselineRef && existsSync(target.cwd)) {
      const currentSnapshot = await this.safeCaptureSnapshotRef(target.cwd);
      if (currentSnapshot) {
        try {
          const diffStat = await execGit(
            target.cwd,
            ["diff", "--stat", subAgent.takeoverBaselineRef, currentSnapshot],
            { allowFailure: true },
          );
          if (diffStat.exitCode === 0 && diffStat.stdout.trim()) {
            humanDiffSummary = diffStat.stdout.trim();
          }
        } catch {
          // Non-git directory or unavailable git binary — fall back to default summary cleanly
        }
      }
    }

    const project = this.repos.projects.getById(subAgent.projectId);
    const projectLabel = project?.name ?? subAgent.projectId;
    const result = this.sqlite.transaction(() => {
      const nextVer = this.repos.projects.incrementMemoryVersion(subAgent.projectId);
      const memItem = this.repos.memory.addProject({
        projectId: subAgent.projectId,
        versionAdded: nextVer,
        category: "verified_fact",
        title: `Founder 人工接管改动 (${subAgent.code})`,
        content: humanDiffSummary,
        decidedBy: "Founder 人工接管",
      });

      const updated = this.repos.subAgents.update(subAgentId, {
        takeoverActive: false,
        takeoverBaselineRef: null,
      })!;

      this.journal.append({
        type: "memory.projectUpdated",
        projectId: subAgent.projectId,
        payload: {
          projectId: subAgent.projectId,
          version: nextVer,
          item: memItem,
        },
      });

      const placeholderSeq = this.journal.getLatestSeqId() + 1;
      const handbackMsg = this.repos.messages.create({
        seqId: placeholderSeq,
        channel: "anna",
        projectId: subAgent.projectId,
        subAgentId: subAgent.id,
        senderKind: "system",
        senderName: "SYSTEM · 人工接管交还",
        subtag: projectLabel,
        tone: "green",
        contentMd: `[${projectLabel}] 已交还 **${subAgent.code}** 控制权，人工改动摘要已写入项目记忆 v${nextVer}：\n\`\`\`\n${humanDiffSummary}\n\`\`\``,
      });
      const msgEv = this.journal.append({
        type: "chat.message",
        projectId: subAgent.projectId,
        subAgentId: subAgent.id,
        payload: { message: handbackMsg },
      });
      this.sqlite.db
        .query("UPDATE messages SET seq_id = ? WHERE id = ?")
        .run(msgEv.seqId, handbackMsg.id);

      this.journal.append({
        type: "subagent.updated",
        projectId: updated.projectId,
        subAgentId: updated.id,
        payload: { subAgent: updated },
      });

      return { subAgent: updated, humanDiffSummary, newMemoryVersion: nextVer };
    });

    return result;
  }

  public closeSession(subAgentId: string): void {
    const state = this.sessions.get(subAgentId);
    if (!state) return;
    if (state.broadcastTimer) clearTimeout(state.broadcastTimer);
    try {
      state.proc?.terminal?.close();
    } catch {
      // ignore
    }
    try {
      state.proc?.kill();
    } catch {
      // ignore
    }
    this.sessions.delete(subAgentId);
  }

  public closeAll(): void {
    for (const id of Array.from(this.sessions.keys())) {
      this.closeSession(id);
    }
  }
}
