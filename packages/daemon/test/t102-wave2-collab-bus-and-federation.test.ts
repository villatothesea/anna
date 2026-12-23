import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RpcPrincipal } from "@anna/shared";
import { createRepositories } from "../src/db/repos/index.ts";
import { AnnaSqlite } from "../src/db/sqlite.ts";
import { CollabBusService } from "../src/orchestrator/collab-bus.service.ts";

const tempDirs: string[] = [];

function createTestEnv(opts?: {
  onSendFederated?: (input: {
    targetHostId: string;
    logicalAddress: string;
    dispatchId: string;
  }) => Promise<{ accepted: boolean; ackSeq: number; remoteSubAgentId: string | null }>;
}) {
  const dir = mkdtempSync(join(tmpdir(), "anna-t98-"));
  tempDirs.push(dir);
  const dbPath = join(dir, "anna.db");
  const sqlite = new AnnaSqlite(dbPath);
  const repos = createRepositories(sqlite);
  const project = repos.projects.create({
    name: "BusTestProj",
    slug: "bus-test-proj",
    rootPath: dir,
    defaultBranch: "main",
    integrationBranch: "main",
    logoPath: null,
    orchestratorCli: "antigravity",
    color: "#88C0D0",
  });
  const bus = new CollabBusService({
    sqlite,
    federationTransport: {
      getLocalHostId: () => "host-local-win",
      sendFederatedDispatch: async (input) =>
        opts?.onSendFederated
          ? opts.onSendFederated(input)
          : { accepted: true, ackSeq: 1, remoteSubAgentId: "sa_remote_1" },
    },
  });
  return { dir, dbPath, sqlite, repos, project, bus };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Wave 2 N-P0-2 & N-P0-3: Durable Collaboration Bus & Cross-Host Federation", () => {
  test("DAG dependency unlock, FIFO Delivery ordering, consumer_generation split-brain fence & Idle-Edge delivery", async () => {
    const { sqlite, project, bus } = createTestEnv();
    try {
      const run = bus.createRun({
        projectId: project.id,
        title: "Wave 2 Architecture Delivery",
        mode: "supervised",
      });
      expect(run.consumerGeneration).toBe(1);
      expect(run.maxNestingDepth).toBe(1);

      const d1 = await bus.createDispatch({
        runId: run.id,
        taskTitle: "Design schema",
        promptMd: "Create SQLite schema",
      });
      expect(d1.blockedByDependencies).toBe(false);
      expect(d1.dispatch.status).toBe("dispatched");

      const d2 = await bus.createDispatch({
        runId: run.id,
        taskTitle: "Implement service",
        promptMd: "Build service on top of schema",
        dependsOnDispatchIds: [d1.dispatch.id],
      });
      expect(d2.blockedByDependencies).toBe(true);
      expect(d2.dispatch.status).toBe("pending");

      // Completing d1 unlocks d2 and enqueues FIFO delivery #1
      const c1 = bus.completeDispatch({
        dispatchId: d1.dispatch.id,
        summary: "Schema done",
        changedFiles: ["schema.ts"],
        verifyPassed: true,
        residualResources: [{ kind: "port", ref: "3100", note: "dev preview" }],
      });
      expect(c1.unlockedDispatchIds).toEqual([d2.dispatch.id]);
      expect(bus.getDispatch(d2.dispatch.id)?.status).toBe("dispatched");

      // Completing d2 enqueues FIFO delivery #2
      const c2 = bus.completeDispatch({
        dispatchId: d2.dispatch.id,
        summary: "Service done",
      });

      // Idle-Edge Pointer Delivery: NEVER delivers while recipient is busy
      const busyDrain = bus.drainIdleEdgePointers("anna:global", false);
      expect(busyDrain.delivered).toBe(false);
      expect(busyDrain.pointers.length).toBe(0);

      // When recipient turns idle, delivers compact pointer in strict FIFO order
      const idleDrain = bus.drainIdleEdgePointers("anna:global", true);
      expect(idleDrain.delivered).toBe(true);
      expect(idleDrain.pointers.length).toBe(1);
      expect(idleDrain.pointers[0]!.pendingCount).toBe(2);
      expect(idleDrain.pointers[0]!.nextDeliveryId).toBe(c1.delivery.id);

      // Strict FIFO order check
      const pending = bus.checkDeliveries({ runId: run.id });
      expect(pending.map((d) => d.id)).toEqual([c1.delivery.id, c2.delivery.id]);

      // Advance consumer_generation (simulating new orchestrator taking over)
      const claimed = bus.claimRunGeneration(run.id);
      expect(claimed.consumerGeneration).toBe(2);

      // Stale consumer (gen=1) is fenced off!
      expect(() =>
        bus.ackDelivery({ deliveryId: c1.delivery.id, consumerGeneration: 1 }),
      ).toThrow(/Stale consumer_generation/);

      // Current generation (gen=2) ACKs cleanly & idempotently
      const acked = bus.ackDelivery({ deliveryId: c1.delivery.id, consumerGeneration: 2 });
      expect(acked.ackedAt).not.toBeNull();
      const remaining = bus.checkDeliveries({ runId: run.id });
      expect(remaining.map((d) => d.id)).toEqual([c2.delivery.id]);
    } finally {
      sqlite.close();
    }
  });

  test("maxNestingDepth hard guardrail blocks recursive bot-to-bot spawning & 3 consecutive failures circuit-break Run", async () => {
    const { sqlite, project, bus } = createTestEnv();
    try {
      const run = bus.createRun({
        projectId: project.id,
        title: "Guarded Run",
        maxNestingDepth: 1,
      });

      const root = await bus.createDispatch({
        runId: run.id,
        taskTitle: "Top-level worker",
        promptMd: "Do work",
      });

      // Nested dispatch from a worker (depth=2 > maxNestingDepth=1) MUST be rejected
      await expect(
        bus.createDispatch({
          runId: run.id,
          parentDispatchId: root.dispatch.id,
          taskTitle: "Illegal sub-bot",
          promptMd: "Recursive spawn",
        }),
      ).rejects.toThrow(/Nesting depth guardrail exceeded/);

      // Non-orchestrator originSlotId trying to spawn also hits depth=2 guardrail
      await expect(
        bus.createDispatch({
          runId: run.id,
          originSlotId: "sa_worker_123",
          taskTitle: "Unauthorized side spawn",
          promptMd: "Sneaky spawn",
        }),
      ).rejects.toThrow(/Nesting depth guardrail exceeded/);

      // 3 consecutive failures across dispatches circuit-break the Run cleanly (duplicate fail on same dispatch is idempotent!)
      const f1 = bus.failDispatch({ dispatchId: root.dispatch.id, errorMessage: "err 1" });
      expect(f1.runCircuitBroken).toBe(false);
      // Re-failing same dispatch must be idempotent (never double-increments failure counter)
      const f1Dup = bus.failDispatch({ dispatchId: root.dispatch.id, errorMessage: "err 1 dup" });
      expect(f1Dup.runCircuitBroken).toBe(false);
      expect(bus.getRun(run.id)?.consecutiveFailures).toBe(1);

      const d2 = await bus.createDispatch({ runId: run.id, taskTitle: "Attempt 2", promptMd: "Retry 2" });
      const f2 = bus.failDispatch({ dispatchId: d2.dispatch.id, errorMessage: "err 2" });
      expect(f2.runCircuitBroken).toBe(false);
      const d3 = await bus.createDispatch({ runId: run.id, taskTitle: "Attempt 3", promptMd: "Retry 3" });
      const f3 = bus.failDispatch({ dispatchId: d3.dispatch.id, errorMessage: "err 3" });
      expect(f3.runCircuitBroken).toBe(true);
      expect(bus.getRun(run.id)?.status).toBe("failed");

      // Further dispatches on a circuit-broken run are blocked
      await expect(
        bus.createDispatch({
          runId: run.id,
          taskTitle: "After circuit break",
          promptMd: "Should fail",
        }),
      ).rejects.toThrow(/terminal status/);
    } finally {
      sqlite.close();
    }
  });

  test("ask --resume <message_id> survives SQLite close & reopen (annad hot restart)", async () => {
    const { dbPath, sqlite, project, bus } = createTestEnv();
    const run = bus.createRun({ projectId: project.id, title: "Restartable Q&A" });
    const d = await bus.createDispatch({
      runId: run.id,
      taskTitle: "Deploy config",
      promptMd: "Need region confirmation",
    });
    const { question } = bus.askQuestion({
      runId: run.id,
      dispatchId: d.dispatch.id,
      questionMd: "Target deployment region?",
      options: ["us-east", "ap-northeast"],
    });
    expect(bus.getDispatch(d.dispatch.id)?.status).toBe("waiting_question");

    // Simulate full daemon hot restart by closing and reopening SQLite
    sqlite.close();
    const sqlite2 = new AnnaSqlite(dbPath);
    try {
      const bus2 = new CollabBusService({ sqlite: sqlite2 });

      // Before answered, resume returns resumed=false
      const before = bus2.resumeQuestion(question.messageId);
      expect(before.resumed).toBe(false);

      // User answers the question
      const answered = bus2.answerQuestion({
        questionIdOrMessageId: question.messageId,
        answerText: "ap-northeast",
        answeredBy: "VILLA",
      });
      expect(answered.status).toBe("answered");

      // Resume succeeds across restart and restores dispatch to running
      const after = bus2.resumeQuestion(question.messageId);
      expect(after.resumed).toBe(true);
      expect(after.question.answerText).toBe("ap-northeast");
      expect(after.dispatch?.status).toBe("running");
    } finally {
      sqlite2.close();
    }
  });

  test("Cross-host federated dispatch enforces RBAC & monotonic sequence ACK checkpoints", async () => {
    const sentPayloads: Array<{ targetHostId: string; logicalAddress: string }> = [];
    const { sqlite, project, bus } = createTestEnv({
      onSendFederated: async (input) => {
        sentPayloads.push({
          targetHostId: input.targetHostId,
          logicalAddress: input.logicalAddress,
        });
        return { accepted: true, ackSeq: 1, remoteSubAgentId: "sa_mac_99" };
      },
    });
    try {
      const run = bus.createRun({ projectId: project.id, title: "Windows -> Mac Build" });

      // Viewer role CANNOT trigger cross-host federated dispatch
      const viewer: RpcPrincipal = { role: "remote_viewer", source: "relay", deviceId: "phone-1" };
      await expect(
        bus.createDispatch(
          {
            runId: run.id,
            taskTitle: "macOS build",
            promptMd: "Build arm64 dmg",
            targetHostId: "host-macbook-pro",
          },
          viewer,
        ),
      ).rejects.toThrow(/lacks permission|federation:execute/);

      // Local owner succeeds & creates durable federation checkpoint
      const owner: RpcPrincipal = { role: "local_owner", source: "local_ws" };
      const res = await bus.createDispatch(
        {
          runId: run.id,
          taskTitle: "macOS build",
          promptMd: "Build arm64 dmg",
          targetHostId: "host-macbook-pro",
        },
        owner,
      );
      expect(sentPayloads.length).toBe(1);
      expect(res.federation?.logicalAddress).toBe(`dispatch:${res.dispatch.id}`);
      expect(res.federation?.lastAckedSeq).toBe(1);
      expect(res.federation?.remoteSubAgentId).toBe("sa_mac_99");

      // Duplicate / stale seq=1 is idempotently ignored
      const dup = bus.syncFederationAck({
        logicalAddress: res.federation!.logicalAddress,
        seq: 1,
        remoteStatus: "running",
      });
      expect(dup.applied).toBe(false);

      // Monotonic seq=2 completion updates federation, completes dispatch & enqueues FIFO delivery
      const done = bus.syncFederationAck({
        logicalAddress: res.federation!.logicalAddress,
        seq: 2,
        remoteStatus: "completed",
        summary: "macOS arm64 build passed",
      });
      expect(done.applied).toBe(true);
      expect(done.federation.lastAckedSeq).toBe(2);
      expect(bus.getDispatch(res.dispatch.id)?.status).toBe("completed");
      expect(bus.checkDeliveries({ runId: run.id }).length).toBe(1);
    } finally {
      sqlite.close();
    }
  });
});
