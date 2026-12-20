import { expect, test } from "nsh/test";
import type { SubAgent } from "../client/types";
import { getSidebarVisibleAgents } from "./LeftSidebar";
import {
  canFoldStandbyWorkers,
  isStandbyTierFolded,
  orderSidebarAgentsByTier,
  partitionSidebarAgentTiers,
  resolveAgentRole,
} from "./sidebarAgentTiers";

function mk(id: string, opts: Partial<SubAgent> = {}): SubAgent {
  return {
    id,
    code: id.toUpperCase(),
    status: "waiting",
    merged: false,
    isolationMode: "worktree",
    verifyPassed: null,
    ...opts,
  } as unknown as SubAgent;
}

const RUNNING = new Set<string>();
const isActive = (a: Pick<SubAgent, "id">) => RUNNING.has(a.id);

test("resolveAgentRole: daemon agentRole wins over bypassOrchestrator", () => {
  expect(resolveAgentRole({ agentRole: "companion", bypassOrchestrator: false })).toBe("companion");
  expect(resolveAgentRole({ agentRole: "worker", bypassOrchestrator: true })).toBe("worker");
});

test("resolveAgentRole: falls back to bypassOrchestrator when agentRole is absent", () => {
  expect(resolveAgentRole({ bypassOrchestrator: true })).toBe("companion");
  expect(resolveAgentRole({ bypassOrchestrator: false })).toBe("worker");
  expect(resolveAgentRole({})).toBe("worker");
  // Unknown role strings from a newer daemon are ignored rather than trusted.
  expect(resolveAgentRole({ agentRole: "captain" as never, bypassOrchestrator: true })).toBe("companion");
});

test("partitionSidebarAgentTiers: companions stay on top even when idle; review/failed stay prominent", () => {
  const list = [
    mk("run", { status: "running" }),
    mk("idle1"),
    mk("comp-idle", { agentRole: "companion" }),
    mk("rev", { status: "review" }),
    mk("fail", { status: "failed" }),
    mk("idle2"),
    mk("legacy-comp", { bypassOrchestrator: true, status: "running" }),
  ];
  RUNNING.clear();
  RUNNING.add("run");
  RUNNING.add("legacy-comp");
  const tiers = partitionSidebarAgentTiers(list, isActive);
  expect(tiers.companions.map((a) => a.id)).toEqual(["comp-idle", "legacy-comp"]);
  expect(tiers.activeWorkers.map((a) => a.id)).toEqual(["run", "rev", "fail"]);
  expect(tiers.standbyWorkers.map((a) => a.id)).toEqual(["idle1", "idle2"]);
  expect(orderSidebarAgentsByTier(tiers).map((a) => a.id)).toEqual([
    "comp-idle",
    "legacy-comp",
    "run",
    "rev",
    "fail",
    "idle1",
    "idle2",
  ]);
});

test("getSidebarVisibleAgents: companions first, then live-priority workers, archived excluded", () => {
  RUNNING.clear();
  RUNNING.add("run");
  const out = getSidebarVisibleAgents(
    [
      mk("idle"),
      mk("rev", { status: "review" }),
      mk("comp", { agentRole: "companion" }),
      mk("run", { status: "running" }),
      mk("old", { status: "ok", merged: true }),
      mk("arch-comp", { agentRole: "companion", archived: true }),
    ],
    isActive,
  );
  expect(out.map((a) => a.id)).toEqual(["comp", "run", "rev", "idle"]);
});

test("canFoldStandbyWorkers: folds >=1 standby workers whenever project has companions or active workers", () => {
  RUNNING.clear();
  const onlyIdle = partitionSidebarAgentTiers([mk("a"), mk("b"), mk("c")], isActive);
  expect(canFoldStandbyWorkers(onlyIdle)).toBe(false);

  const oneIdle = partitionSidebarAgentTiers([mk("comp", { agentRole: "companion" }), mk("a")], isActive);
  expect(canFoldStandbyWorkers(oneIdle)).toBe(true);

  const mixed = partitionSidebarAgentTiers(
    [mk("comp", { agentRole: "companion" }), mk("a"), mk("b")],
    isActive,
  );
  expect(canFoldStandbyWorkers(mixed)).toBe(true);
});

test("isStandbyTierFolded: folded by default, user override expands, selected standby worker forces open", () => {
  RUNNING.clear();
  const tiers = partitionSidebarAgentTiers(
    [mk("comp", { agentRole: "companion" }), mk("a"), mk("b")],
    isActive,
  );
  expect(isStandbyTierFolded(tiers, {})).toBe(true);
  expect(isStandbyTierFolded(tiers, { override: true })).toBe(false);
  expect(isStandbyTierFolded(tiers, { override: false })).toBe(true);
  expect(isStandbyTierFolded(tiers, { selectedAgentId: "b" })).toBe(false);
  expect(isStandbyTierFolded(tiers, { selectedAgentId: "comp" })).toBe(true);

  const notFoldable = partitionSidebarAgentTiers([mk("a"), mk("b")], isActive);
  expect(isStandbyTierFolded(notFoldable, { override: false })).toBe(false);
});

test("low-quota fork handoff: legacy failed parent with done checklist + forked child settles to standby tier", () => {
  RUNNING.clear();
  RUNNING.add("plugin-arch-f1");
  const parent = mk("plugin-arch", {
    code: "PLUGIN-ARCH",
    status: "failed",
    lastErrorCategory: "quota_exceeded",
    checklist: [
      {
        id: "chk_13",
        title: "插件机制重构",
        status: "done",
        feedback: "已完成接口设计，低额度交接至 PLUGIN-ARCH-F1",
        updatedAt: 1000,
      },
    ],
  });
  const child = mk("plugin-arch-f1", {
    code: "PLUGIN-ARCH-F1",
    status: "running",
    parentSubAgentId: "plugin-arch",
  });
  const realFailed = mk("broken", {
    code: "BROKEN",
    status: "failed",
  });

  const tiers = partitionSidebarAgentTiers([parent, child, realFailed], isActive);
  expect(tiers.activeWorkers.map((a) => a.id)).toEqual(["plugin-arch-f1", "broken"]);
  expect(tiers.standbyWorkers.map((a) => a.id)).toEqual(["plugin-arch"]);

  const ordered = getSidebarVisibleAgents([parent, realFailed, child], isActive);
  expect(ordered.map((a) => a.id)).toEqual(["plugin-arch-f1", "broken", "plugin-arch"]);
});
