import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { AnnaDaemon } from "../src/daemon.ts";
import { seedDefaultRoleProfilesAndGroups } from "../src/db/schema.ts";
import { enforceSpawnWorkerBoundaryGuardrail } from "../src/orchestrator/mcp-bridge.ts";
import { McpToolError } from "../src/mcp/errors.ts";
import { createTempDir, createTestGitRepo } from "./helpers.ts";

const activeDaemons: AnnaDaemon[] = [];
const tempDirs: string[] = [];

async function bootDaemon(prefix: string): Promise<{ daemon: AnnaDaemon; tempRoot: string }> {
  const tempRoot = createTempDir(prefix);
  tempDirs.push(tempRoot);
  const daemon = new AnnaDaemon({
    annaHome: `${tempRoot}/.anna`,
    port: 0,
    startBackgroundTimers: false,
    writeDiscoveryFile: false,
  });
  daemon.start();
  activeDaemons.push(daemon);
  return { daemon, tempRoot };
}

afterEach(async () => {
  while (activeDaemons.length) {
    await activeDaemons.pop()?.stop();
  }
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe("t113: Remote Peer Custom Naming & Orchestration Role/Model Hard Guardrail", () => {
  test("Remote peer preserves user customName ('mac') across remote.getConfig sync and supports remote.renamePeer", async () => {
    const { daemon: localDaemon } = await bootDaemon("anna-peer-local-");
    const { daemon: remoteDaemon } = await bootDaemon("anna-peer-mac-");

    // Remote host's real hostName is "MacBook-Pro.local"
    remoteDaemon.remoteService.updateConfig({
      hostName: "MacBook-Pro.local",
      lanEnabled: true,
    });
    const pairing = remoteDaemon.remoteService.createPairing();

    // User adds peer with custom name "mac"
    const added = await localDaemon.remotePeerManager.addPeer({
      connectionMode: "lan",
      hostName: "mac",
      customName: "mac",
      lanUrl: remoteDaemon.gateway.httpUrl,
      pairingCode: pairing.pairingCode,
      autoConnect: true,
    });

    // After connecting & hydrating remote.getConfig, customName MUST stay "mac" while hostName reflects real host!
    expect(added.peer.customName).toBe("mac");
    expect(added.peer.hostName).toBe("MacBook-Pro.local");
    expect(added.peer.status).toBe("online");

    // Listing peers returns persisted customName
    const listed = localDaemon.remotePeerManager.listPeers();
    expect(listed[0]?.customName).toBe("mac");
    expect(listed[0]?.hostName).toBe("MacBook-Pro.local");

    // User renames connected peer anytime via renamePeer
    const renamed = localDaemon.remotePeerManager.renamePeer(added.peer.id, "office-mac");
    expect(renamed.peer.customName).toBe("office-mac");
    expect(renamed.peer.hostName).toBe("MacBook-Pro.local");

    // Clearing customName (null / empty) falls back cleanly to null
    const cleared = localDaemon.remotePeerManager.renamePeer(added.peer.id, "");
    expect(cleared.peer.customName).toBeNull();
    expect(cleared.peer.hostName).toBe("MacBook-Pro.local");
  }, 30_000);

  test("enforceSpawnWorkerBoundaryGuardrail hard-blocks out-of-policy roleId and unauthorized model overrides", async () => {
    const { daemon, tempRoot } = await bootDaemon("anna-guardrail-");
    seedDefaultRoleProfilesAndGroups(daemon.sqlite.db);
    const repoPath = await createTestGitRepo(tempRoot, "guarded-repo");
    const created = await daemon.projectService.createProject({
      name: "GuardedProj",
      rootPath: repoPath,
      enabledRoles: ["role_worker", "role_reviewer"],
    });
    const project = daemon.repos.projects.getById(created.id)!;

    // 1. Omitting roleId when project has non-empty enabledRoles -> hard-blocked
    let err1: unknown = null;
    try {
      enforceSpawnWorkerBoundaryGuardrail({
        repos: daemon.repos,
        project,
      });
    } catch (e) {
      err1 = e;
    }
    expect(err1).toBeInstanceOf(McpToolError);
    expect((err1 as McpToolError).details?.code).toBe("ROLE_BOUNDARY_VIOLATION");
    expect((err1 as McpToolError).details?.violation).toBe("role_required");

    // 2. Passing unselected role OPS -> hard-blocked
    let err2: unknown = null;
    try {
      enforceSpawnWorkerBoundaryGuardrail({
        repos: daemon.repos,
        project,
        roleId: "OPS",
      });
    } catch (e) {
      err2 = e;
    }
    expect(err2).toBeInstanceOf(McpToolError);
    expect((err2 as McpToolError).details?.code).toBe("ROLE_BOUNDARY_VIOLATION");
    expect((err2 as McpToolError).details?.violation).toBe("role_not_enabled");

    // 3. Passing enabled role WORKER with NO override -> allowed
    expect(
      enforceSpawnWorkerBoundaryGuardrail({
        repos: daemon.repos,
        project,
        roleId: "WORKER",
      }),
    ).toEqual({ overrideApproved: false });

    // 4. Passing WORKER with its own primaryModel -> allowed
    const workerRole = daemon.repos.roleProfiles.getById("role_worker")!;
    expect(
      enforceSpawnWorkerBoundaryGuardrail({
        repos: daemon.repos,
        project,
        roleId: "WORKER",
        explicitCliDriver: workerRole.primaryModel.cli,
        explicitModelId: workerRole.primaryModel.modelId,
      }),
    ).toEqual({ overrideApproved: false });

    // 5. Passing WORKER with unauthorized cliDriver / modelId override -> hard-blocked
    let err5: unknown = null;
    try {
      enforceSpawnWorkerBoundaryGuardrail({
        repos: daemon.repos,
        project,
        roleId: "WORKER",
        explicitCliDriver: "opencode",
        explicitModelId: "unauthorized-rogue-model",
      });
    } catch (e) {
      err5 = e;
    }
    expect(err5).toBeInstanceOf(McpToolError);
    expect((err5 as McpToolError).details?.code).toBe("MODEL_OVERRIDE_NOT_ALLOWED");
    expect((err5 as McpToolError).details?.violation).toBe("model_override_not_allowed");

    // 6. Pending decision card CANNOT authorize override
    const pendingCard = daemon.repos.decisions.create({
      seqId: 1,
      projectId: project.id,
      sourceKind: "mcp_ask",
      category: "override",
      riskLevel: "medium",
      kicker: "OVERRIDE",
      title: "允许越界角色 OPS",
      description: "测试待审批卡片",
      options: [
        { id: "approve", label: "同意", sub: "允许本次越界派单" },
        { id: "reject", label: "拒绝", sub: "拒绝越界派单" },
      ],
    });
    expect(() =>
      enforceSpawnWorkerBoundaryGuardrail({
        repos: daemon.repos,
        project,
        roleId: "OPS",
        approvedDecisionId: pendingCard.id,
      }),
    ).toThrow(/尚未获得用户批准/);

    // 7. Rejected decision card CANNOT authorize override
    await daemon.decisionGate.resolveDecision({
      decisionId: pendingCard.id,
      optionId: "reject",
      resolvedFromChannel: "anna",
      callerRole: "local_owner",
      skipAnnaWake: true,
    });
    expect(() =>
      enforceSpawnWorkerBoundaryGuardrail({
        repos: daemon.repos,
        project,
        roleId: "OPS",
        approvedDecisionId: pendingCard.id,
      }),
    ).toThrow(/已被用户拒绝/);

    // 8. User-approved decision card ALLOWS both out-of-policy role AND model override
    const approvedCard = daemon.repos.decisions.create({
      seqId: 2,
      projectId: project.id,
      sourceKind: "mcp_ask",
      category: "override",
      riskLevel: "medium",
      kicker: "OVERRIDE",
      title: "允许临时覆写",
      description: "测试已批准卡片",
      options: [
        { id: "approve", label: "同意", sub: "允许临时覆写" },
        { id: "reject", label: "拒绝", sub: "拒绝覆写" },
      ],
    });
    await daemon.decisionGate.resolveDecision({
      decisionId: approvedCard.id,
      optionId: "approve",
      resolvedFromChannel: "anna",
      callerRole: "local_owner",
      skipAnnaWake: true,
    });
    expect(
      enforceSpawnWorkerBoundaryGuardrail({
        repos: daemon.repos,
        project,
        roleId: "OPS",
        explicitCliDriver: "opencode",
        explicitModelId: "custom-approved-model",
        approvedDecisionId: approvedCard.id,
      }),
    ).toEqual({ overrideApproved: true });
  }, 30_000);
});
