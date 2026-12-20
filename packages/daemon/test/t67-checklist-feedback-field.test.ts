import { describe, expect, test } from "bun:test";
import type { TaskChecklistItem } from "@anna/shared";
import { applyChecklistMutation, buildChecklistFromStrings } from "../src/orchestrator/task-checklist.ts";

const NOW = 1_700_000_000_000;

function seed(): TaskChecklistItem[] {
  return buildChecklistFromStrings([{ title: "新增反馈字段", summary: "清单项新增 feedback，与需求分离" }], {
    now: NOW,
  });
}

describe("checklist feedback (反馈) field", () => {
  test("legacy items without feedback stay undefined", () => {
    const items = seed();
    expect(items[0]?.feedback).toBeUndefined();
    const next = applyChecklistMutation(items, { actor: "sub_agent", updates: [{ id: "chk_1", status: "running" }] });
    expect(next[0]?.feedback).toBeUndefined();
    expect("feedback" in (next[0] ?? {})).toBe(false);
    expect(next[0]?.summary).toBe("清单项新增 feedback，与需求分离");
  });

  test("worker feedback update keeps the original summary", () => {
    const next = applyChecklistMutation(seed(), {
      actor: "sub_agent",
      updates: [{ id: "chk_1", status: "review", feedback: "已完成，typecheck 与单测全绿" }],
      now: NOW + 1,
    });
    expect(next[0]).toMatchObject({
      summary: "清单项新增 feedback，与需求分离",
      feedback: "已完成，typecheck 与单测全绿",
      status: "review",
      updatedAt: NOW + 1,
    });
  });

  test("worker cannot overwrite summary when sending feedback in the same update", () => {
    const next = applyChecklistMutation(seed(), {
      actor: "sub_agent",
      updates: [{ id: "chk_1", status: "review", summary: "被覆写的结果", feedback: "结论" }],
    });
    expect(next[0]?.summary).toBe("清单项新增 feedback，与需求分离");
    expect(next[0]?.feedback).toBe("结论");
  });

  test("ANNA may still edit summary and feedback independently", () => {
    const next = applyChecklistMutation(seed(), {
      actor: "anna",
      updates: [{ id: "chk_1", status: "done", summary: "新需求", feedback: "验收通过" }],
    });
    expect(next[0]).toMatchObject({ summary: "新需求", feedback: "验收通过", status: "done" });
  });

  test("feedback is capped to 100 chars and empty string clears it", () => {
    const long = "结".repeat(150);
    const capped = applyChecklistMutation(seed(), { actor: "sub_agent", updates: [{ id: "chk_1", feedback: long }] });
    expect([...(capped[0]?.feedback ?? "")].length).toBeLessThanOrEqual(100);
    const cleared = applyChecklistMutation(capped, { actor: "sub_agent", updates: [{ id: "chk_1", feedback: "" }] });
    expect(cleared[0]?.feedback).toBeUndefined();
    expect(cleared[0]?.summary).toBe("清单项新增 feedback，与需求分离");
  });

  test("full-list resend keeps stored summary / feedback unless explicitly passed", () => {
    const withFeedback = applyChecklistMutation(seed(), {
      actor: "sub_agent",
      updates: [{ id: "chk_1", status: "review", feedback: "结论一" }],
    });
    const resent = applyChecklistMutation(withFeedback, {
      actor: "sub_agent",
      items: [{ id: "chk_1", title: "新增反馈字段", status: "review" }],
    });
    expect(resent[0]).toMatchObject({ summary: "清单项新增 feedback，与需求分离", feedback: "结论一" });
  });

  test("add accepts feedback", () => {
    const next = applyChecklistMutation(seed(), {
      actor: "sub_agent",
      add: [{ title: "排查隐藏问题", summary: "需求", feedback: "已修复" }],
    });
    expect(next[1]).toMatchObject({ summary: "需求", feedback: "已修复", status: "running" });
  });
});
