import { describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  collectCreativeCardOutputs,
  isCompanionAgentLike,
  isCreativeDeliveryCard,
  resolveTaskCardDeliveryTrack,
} from "@anna/shared";
import { createTestDaemon, createTestGitRepo, TestWsClient } from "./helpers.ts";

describe("T108: Engineering vs Creative/General Delivery Track & Standing Companion Settlement", () => {
  test("T108.1: resolveTaskCardDeliveryTrack cleanly separates engineering vs creative cards", () => {
    expect(
      resolveTaskCardDeliveryTrack(
        { kind: "code", isolationMode: "worktree" },
        { botKind: "dev", isGitRepo: true },
      ),
    ).toBe("engineering");

    expect(
      resolveTaskCardDeliveryTrack(
        { kind: "research", isolationMode: "worktree" },
        { botKind: "dev", isGitRepo: true },
      ),
    ).toBe("engineering");

    expect(
      resolveTaskCardDeliveryTrack(
        { kind: "research", isolationMode: "direct" },
        { botKind: "dev", isGitRepo: true },
      ),
    ).toBe("creative");

    expect(
      resolveTaskCardDeliveryTrack(
        { kind: "non_code", isolationMode: "direct" },
        { botKind: "daily", isGitRepo: false },
      ),
    ).toBe("creative");

    expect(
      isCreativeDeliveryCard(
        { kind: "ops", isolationMode: "direct" },
        { botKind: "ops", isGitRepo: true },
      ),
    ).toBe(true);

    expect(
      collectCreativeCardOutputs(
        {
          projectId: "p1",
          subAgentId: "sa1",
          changedFiles: ["tracks/lofi-mix.wav", "docs/notes.md"],
        },
        [
          {
            id: "del_1",
            projectId: "p1",
            subAgentId: "sa1",
            title: "Lo-Fi Master Track",
            path: "tracks/lofi-mix.wav",
            status: "ready",
          },
        ],
      ),
    ).toEqual([
      {
        path: "tracks/lofi-mix.wav",
        label: "Lo-Fi Master Track",
        kind: undefined,
        deliverableId: "del_1",
      },
      {
        path: "docs/notes.md",
        label: "notes.md",
      },
    ]);

    expect(isCompanionAgentLike({ bypassOrchestrator: true })).toBe(true);
    expect(isCompanionAgentLike({ agentRole: "companion" })).toBe(true);
    expect(isCompanionAgentLike({ bypassOrchestrator: false, agentRole: "worker" })).toBe(false);
  });

  test("T108.2: taskCard.confirmDelivery marks items done, archives exempt (never Pending Release), and returns Worker to waiting", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const musicDir = join(env.tempRoot, "MusicStudio");
      mkdirSync(musicDir, { recursive: true });
      const { project } = await client.call("project.create", {
        name: "MusicStudio",
        rootPath: musicDir,
        botKind: "daily",
      });

      const sa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "COMPOSER",
        taskTitle: "编曲与混音成品交付",
        specMd: "完成主旋律编曲与导出",
        isolationMode: "direct",
        checklist: ["完成主旋律 MIDI", "导出 WAV 母带"],
        autoStart: false,
      });

      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: sa.id,
        summaryMd: "已完成主旋律并导出 `tracks/midnight.wav`。",
        changedFiles: ["tracks/midnight.wav"],
        verifyPassed: null,
      });

      const beforeList = await client.call("taskCard.list", { projectId: project.id });
      expect(beforeList.cards).toHaveLength(1);
      const activeCard = beforeList.cards[0]!;
      expect(activeCard.status).toBe("review");
      expect(isCreativeDeliveryCard(activeCard, project)).toBe(true);

      // User clicks 「确认收货（归档）」 -> taskCard.confirmDelivery
      const confirmRes = await client.call("taskCard.confirmDelivery", {
        cardId: activeCard.id,
      });
      expect(confirmRes.card.status).toBe("archived");
      expect(confirmRes.card.releaseId).toBeNull();
      expect(confirmRes.card.archivedAt).toBeTruthy();
      expect(confirmRes.card.items.every((it) => it.checked)).toBe(true);
      expect(confirmRes.subAgent).not.toBeNull();
      expect(confirmRes.subAgent!.status).toBe("waiting");
      expect((confirmRes.subAgent!.checklist ?? []).every((it) => it.status === "done" && it.archived)).toBe(
        true,
      );

      // Must NEVER enter Pending Release (`merged_unreleased`)
      const pending = await client.call("taskCard.list", {
        projectId: project.id,
        statuses: ["merged_unreleased", "releasing"],
      });
      expect(pending.cards).toHaveLength(0);
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T108.3: Standing direct-chat companions (bypassOrchestrator / agentRole=companion) never linger pinned in Active review cards", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "CompanionGuardRepo");
      const { project } = await client.call("project.create", {
        name: "CompanionGuardRepo",
        rootPath: repoDir,
      });

      // 1) Spawning a companion directly does NOT create a lingering active card
      const companion = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "WRITER-BUDDY",
        taskTitle: "常驻写作搭子",
        specMd: "自由对话协作",
        isolationMode: "direct",
        bypassOrchestrator: true,
        agentRole: "companion",
        autoStart: false,
      });

      const cardsAfterSpawn = await client.call("taskCard.list", { projectId: project.id });
      expect(cardsAfterSpawn.cards).toHaveLength(0);

      // Even if the companion calls submitWorkerHandoff, it settles cleanly to waiting with zero review cards
      const handoffRes = await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: companion.id,
        summaryMd: "已整理完大纲。",
        changedFiles: ["drafts/outline.md"],
        verifyPassed: null,
      });
      expect(handoffRes.status).toBe("waiting");
      const cardsAfterHandoff = await client.call("taskCard.list", {
        projectId: project.id,
        statuses: ["review"],
      });
      expect(cardsAfterHandoff.cards).toHaveLength(0);

      // 2) Promoting an existing direct worker with a review card to companion settles its active review card
      const regular = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "RESEARCHER",
        taskTitle: "竞品调研",
        specMd: "输出竞品调研报告",
        isolationMode: "direct",
        checklist: ["完成竞品梳理"],
        autoStart: false,
      });
      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: regular.id,
        summaryMd: "调研报告完成",
        changedFiles: ["docs/research.md"],
        verifyPassed: null,
      });
      const reviewBefore = await client.call("taskCard.list", {
        projectId: project.id,
        statuses: ["review"],
      });
      expect(reviewBefore.cards).toHaveLength(1);

      env.daemon.lifecycleService.setAgentRole({
        subAgentId: regular.id,
        agentRole: "companion",
      });

      const reviewAfter = await client.call("taskCard.list", {
        projectId: project.id,
        statuses: ["review"],
      });
      expect(reviewAfter.cards).toHaveLength(0);
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);
});
