import { expect, open, test } from "nsh/test";
import { resolveModelContextOptions } from "./ModelPicker";
import {
  computeGroupTabDragPlan,
  computeProjectHeaderToggle,
  groupSkillsForRolePicker,
  MATRIX_HEADER_HEIGHT,
  MATRIX_PROJECT_COL_WIDTH,
  MATRIX_ROLE_COL_WIDTH,
  MATRIX_ROW_HEIGHT,
  MATRIX_TOP_BAR_HEIGHT,
  ORCHESTRATION_CONTENT_PAD_X,
  ORCHESTRATION_PAGE_FLIP_DURATION_MS,
  ORCHESTRATION_PAGE_FLIP_OFFSET_PX,
} from "./SettingsOrchestrationTab";

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

function assertInsetDivider(
  divider: { x: number; y: number; width: number; height: number } | null,
  frame: { x: number; y: number; width: number; height: number },
) {
  expect(divider).not.toBeNull();
  expect(divider!.height).toBe(1);
  // Symmetrically inset (16px each side + 1px frame border), never touching outer frame borders
  const leftInset = divider!.x - frame.x;
  const rightInset = frame.x + frame.width - (divider!.x + divider!.width);
  expect(leftInset).toBeGreaterThanOrEqual(ORCHESTRATION_CONTENT_PAD_X);
  expect(rightInset).toBeGreaterThanOrEqual(ORCHESTRATION_CONTENT_PAD_X);
  expect(Math.abs(leftInset - rightInset)).toBeLessThanOrEqual(1);
}

test("Settings -> Orchestration renders unified single page (Team Matrix + Global Prefs + Security Boundary), drill-down role CRUD & zero Emoji", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1280,
    height: 1600,
    platform: "windows",
  });

  await app.press("id:topbar-settings-btn");
  expect(app.layout("id:settings-tab-orchestration")).not.toBeNull();
  await app.press("id:settings-tab-orchestration");

  // Top straddling sub-tab rail is removed; unified page renders Team Matrix + Global Prefs + Security Boundary together
  expect(app.layout("id:settings-orchestration-pane")).not.toBeNull();
  expect(app.layout("id:orchestration-subtabs-strip")).toBeNull();
  expect(app.layout("id:orchestration-subtab-global")).toBeNull();
  expect(app.layout("id:orchestration-subtab-matrix")).toBeNull();
  expect(app.layout("id:orchestration-subtab-roles")).toBeNull();
  expect(app.layout("id:orchestration-subtab-projects")).toBeNull();
  expect(app.layout("id:orchestration-subtab-other")).toBeNull();

  const matrixTableInit = app.layout("id:team-matrix-table")!;
  const prefsCardInit = app.layout("id:settings-orchestration-prefs-card")!;
  const advCardInit = app.layout("id:settings-advanced-security-card")!;
  expect(matrixTableInit).not.toBeNull();
  expect(prefsCardInit).not.toBeNull();
  expect(advCardInit).not.toBeNull();
  expect(prefsCardInit.y).toBeGreaterThanOrEqual(matrixTableInit.y + matrixTableInit.height);
  expect(advCardInit.y).toBeGreaterThanOrEqual(prefsCardInit.y + prefsCardInit.height);
  expect(app.layout("id:adv-sec-private-probe-toggle")).not.toBeNull();
  expect(app.layout("id:adv-sec-memory-guard-toggle")).not.toBeNull();
  expect(app.layout("id:adv-sec-proxy-env-toggle")).not.toBeNull();

  // Retired team panel does not exist
  expect(app.layout("id:project-team-profiles-toggle")).toBeNull();

  // All 6 built-in roles rendered in frozen first column with primary model subtitle & aligned right cell rows
  for (const code of ["WORKER", "RELEASE", "UI-DESIGNER", "ARCH-AUDITOR", "REVIEWER", "OPS"]) {
    const frozenRow = app.layout(`id:matrix-role-row-${code}`);
    const cellsRow = app.layout(`id:matrix-cells-row-${code}`);
    expect(frozenRow).not.toBeNull();
    expect(cellsRow).not.toBeNull();
    expect(app.layout(`id:matrix-role-trigger-${code}`)).not.toBeNull();
    expect(app.layout(`id:matrix-role-model-${code}`)).not.toBeNull();
    expect(frozenRow!.height).toBe(MATRIX_ROW_HEIGHT);
    expect(cellsRow!.height).toBe(MATRIX_ROW_HEIGHT);
    expect(frozenRow!.y).toBe(cellsRow!.y);
  }

  // Global Orchestration Preferences work directly on the same page
  await app.press("id:orchestration-release-auto");
  expect(app.texts().join("\n")).toContain("模式 B：代码合入主干后自动触发打包与发版核销。");

  // Configurable Release Auto-Archive (default 1h -> 0 Immediate -> 6h)
  expect(app.layout("id:orchestration-release-auto-archive")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("发版成功后停留 1 小时再自动归档");
  await app.press("id:orchestration-release-auto-archive-0");
  expect(app.texts().join("\n")).toContain("发版成功后立即归档进历史记录");
  await app.press("id:orchestration-release-auto-archive-6");
  expect(app.texts().join("\n")).toContain("发版成功后停留 6 小时再自动归档");

  // Toggle Headless UI Test Redline (flat borderless row)
  expect(app.layout("id:orchestration-headless-ui-row")).not.toBeNull();
  const headlessRowStyle = app.viewStyle("id:orchestration-headless-ui-row") as Record<string, unknown> | null;
  expect(headlessRowStyle?.borderWidth).toBeUndefined();
  expect(headlessRowStyle?.backgroundColor).toBeUndefined();
  expect(headlessRowStyle?.borderRadius).toBeUndefined();
  expect(app.accessibility("id:orchestration-headless-ui-on")?.selected).toBe(true);
  await app.press("id:orchestration-headless-ui-off");
  expect(app.accessibility("id:orchestration-headless-ui-off")?.selected).toBe(true);
  await app.press("id:orchestration-headless-ui-on");

  // C-131 Role Soft-Fallback Timeout setting (default 5m -> 0 Immediate -> 10m)
  expect(app.layout("id:orchestration-role-fallback-timeout")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("超时 5 分钟未反馈后自动选用最临近的已有角色开工");
  await app.press("id:orchestration-role-fallback-timeout-0");
  expect(app.texts().join("\n")).toContain("直接选用项目内最临近的已有角色先行开工");
  await app.press("id:orchestration-role-fallback-timeout-10");
  expect(app.texts().join("\n")).toContain("超时 10 分钟未反馈后自动选用最临近的已有角色开工");

  // Concurrency limit stepper on default claude-opus-5-5 (2 -> 3) + custom limit
  expect(app.layout("id:concurrency-limit-row-claude-opus-5-5")).not.toBeNull();
  await app.press("id:concurrency-limit-inc-claude-opus-5-5");
  expect(app.texts()).toContain("3");
  await app.type("id:concurrency-limit-model-input", "gemini-4-carbon");
  await app.press("id:concurrency-limit-add-btn");
  expect(app.layout("id:concurrency-limit-row-gemini-4-carbon")).not.toBeNull();

  // Click role row -> drills down into Role Editor page; click ← 返回矩阵 -> returns to unified page
  expect(app.layout("id:matrix-role-editor-view")).toBeNull();
  await app.press("id:matrix-role-trigger-WORKER");
  expect(app.layout("id:matrix-role-editor-view")).not.toBeNull();
  expect(app.layout("id:role-editor-back-btn")).not.toBeNull();
  expect(app.layout("id:role-profile-editor")).not.toBeNull();
  await app.press("id:role-editor-back-btn");
  expect(app.layout("id:matrix-role-editor-view")).toBeNull();
  expect(app.layout("id:team-matrix-table")).not.toBeNull();

  // Clicking role row again + pressing Escape returns cleanly to matrix
  await app.press("id:matrix-role-trigger-WORKER");
  expect(app.layout("id:matrix-role-editor-view")).not.toBeNull();
  await app.keyboard.press("escape");
  expect(app.layout("id:matrix-role-editor-view")).toBeNull();
  expect(app.layout("id:team-matrix-table")).not.toBeNull();

  // Create a new custom role via built-in `+` button in frozen column header
  await app.press("id:role-profile-add-btn");
  expect(app.layout("id:matrix-role-editor-view")).not.toBeNull();
  expect(app.layout("id:role-profile-editor")).not.toBeNull();
  expect(app.layout("id:role-editor-primary-picker-btn")).not.toBeNull();
  expect(app.layout("id:role-editor-fallback-picker-btn")).not.toBeNull();

  await app.press("id:role-editor-primary-picker-btn");
  expect(app.layout("id:role-editor-primary-picker-panel")).not.toBeNull();
  await app.press("id:role-editor-primary-provider-codex");
  await app.press("id:role-editor-primary-model-gpt-5.4");
  await app.press("id:role-editor-primary-think-high");
  await app.press("id:role-editor-primary-ctx-200k");
  // Close model picker by clicking trigger again (keeping editor open)
  await app.press("id:role-editor-primary-picker-btn");
  expect(app.layout("id:role-editor-primary-picker-panel")).toBeNull();
  expect(app.layout("id:matrix-role-editor-view")).not.toBeNull();

  await app.press("id:role-editor-skills-picker-btn");
  expect(app.layout("id:role-editor-skills-picker-panel")).not.toBeNull();
  await app.type("id:role-editor-skills-search-input", "tdd");
  await app.press("id:role-editor-skill-opt-tdd");
  expect(app.layout("id:role-editor-skill-chip-tdd")).not.toBeNull();
  await app.keyboard.press("escape");
  expect(app.layout("id:role-editor-skills-picker-panel")).toBeNull();
  expect(app.layout("id:matrix-role-editor-view")).not.toBeNull();

  await app.type("id:role-editor-code-input", "QA-BOT");
  await app.type("id:role-editor-name-input", "无头测试");
  await app.press("id:role-editor-iso-direct");
  await app.press("id:role-editor-save-btn");

  expect(app.layout("id:matrix-role-editor-view")).toBeNull();
  expect(app.layout("id:matrix-role-row-QA-BOT")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("GPT-5.4 HIGH 200K");

  // Drill into QA-BOT and delete via editor header delete button
  await app.press("id:matrix-role-trigger-QA-BOT");
  expect(app.layout("id:role-editor-delete-btn")).not.toBeNull();
  await app.press("id:role-editor-delete-btn");
  expect(app.layout("id:matrix-role-editor-view")).toBeNull();
  expect(app.layout("id:matrix-role-row-QA-BOT")).toBeNull();

  // Zero Emoji across entire Orchestration UI
  expect(EMOJI_RE.test(app.texts().join(" "))).toBe(false);
});

test("C-155: Team Matrix supports group slicer (filter/rename/delete/drag), batch select zero-jump bar (move group & delete), column header 不限/N角色 toggle & horizontal scroll", async () => {
  // 1. Pure helpers verification (group drag plan + project header toggle)
  const rects = new Map([
    ["g1", { x: 0, width: 80 }],
    ["g2", { x: 82, width: 80 }],
    ["g3", { x: 164, width: 80 }],
  ]);
  const dragRight = computeGroupTabDragPlan({
    orderedIds: ["g1", "g2", "g3"],
    tabRects: rects,
    draggedId: "g1",
    dragDx: 170,
  });
  expect(dragRight.targetIndex).toBe(2);
  expect(dragRight.offsets).toEqual({ g2: -80, g3: -80 });
  expect(dragRight.nextOrder).toEqual(["g2", "g3", "g1"]);

  const dragLeft = computeGroupTabDragPlan({
    orderedIds: ["g1", "g2", "g3"],
    tabRects: rects,
    draggedId: "g3",
    dragDx: -90,
  });
  expect(dragLeft.targetIndex).toBe(1);
  expect(dragLeft.offsets).toEqual({ g2: 80 });
  expect(dragLeft.nextOrder).toEqual(["g1", "g3", "g2"]);

  const sampleRoles = [
    { id: "r1", code: "WORKER" },
    { id: "r2", code: "OPS" },
  ];
  expect(computeProjectHeaderToggle({ enabledRoles: null }, sampleRoles)).toEqual(["r1", "r2"]);
  expect(computeProjectHeaderToggle({ enabledRoles: ["r1"] }, sampleRoles)).toEqual(["r1", "r2"]);
  expect(computeProjectHeaderToggle({ enabledRoles: ["r1", "r2"] }, sampleRoles)).toBeNull();

  const app = await open("../../App.demo.tsx", {
    width: 1280,
    height: 900,
    platform: "windows",
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-orchestration");

  // 2. Group slicer uses trackless chip style (全部 + 编程, NO standalone 未分组 tab)
  const isTransparentColor = (c: unknown) =>
    c === undefined || c === null || c === "transparent" || c === "#00000000";
  expect(app.layout("id:role-group-tab-all")).not.toBeNull();
  expect(app.layout("id:role-group-tab-rgrp_coding")).not.toBeNull();
  expect(app.layout("id:role-group-tab-rgrp_ungrouped")).toBeNull();
  const groupTrackStyle = app.viewStyle("id:role-group-tabs-track") as Record<string, unknown> | null;
  expect(isTransparentColor(groupTrackStyle?.backgroundColor)).toBe(true);
  expect(app.accessibility("id:role-group-tab-all")?.selected).toBe(true);

  // 3. Ungrouped slicer toggle filters OPS only, clicking again restores all
  expect(app.layout("id:role-ungrouped-filter-btn")).not.toBeNull();
  await app.press("id:role-ungrouped-filter-btn");
  expect(app.accessibility("id:role-ungrouped-filter-btn")?.selected).toBe(true);
  expect(app.layout("id:matrix-role-row-OPS")).not.toBeNull();
  expect(app.layout("id:matrix-role-row-WORKER")).toBeNull();
  await app.press("id:role-ungrouped-filter-btn");
  expect(app.layout("id:matrix-role-row-WORKER")).not.toBeNull();

  // 4. In-place inline group creation & rename inside the chip strip (ZERO extra input rows below; Enter confirms, Esc cancels)
  const headerBeforeInline = app.layout("id:matrix-fullframe-header")!;
  await app.press("id:role-group-add-toggle");
  expect(app.layout("id:role-group-new-chip")).not.toBeNull();
  expect(app.layout("id:role-group-add-bar")).toBeNull();
  expect(app.layout("id:matrix-fullframe-header")!.height).toBe(headerBeforeInline.height);
  // Esc cancels inline creation cleanly
  await app.keyboard.press("escape");
  expect(app.layout("id:role-group-new-chip")).toBeNull();

  // Create group via inline chip + Enter
  await app.press("id:role-group-add-toggle");
  expect(app.layout("id:role-group-new-chip")).not.toBeNull();
  await app.type("id:role-group-new-input", "财务专家");
  await app.submit("id:role-group-new-input");
  expect(app.layout("id:role-group-new-chip")).toBeNull();
  expect(app.texts().join("\n")).toContain("财务专家");

  // Right-click rename turns the existing chip itself into an inline input (zero extra bar below); Esc cancels, Enter commits
  await app.press("id:role-group-tab-all");
  await app.rightClick("text:财务专家");
  await app.press("text:重命名");
  expect(app.layout("id:role-group-rename-input")).not.toBeNull();
  expect(app.layout("id:role-group-rename-bar")).toBeNull();
  expect(app.layout("id:matrix-fullframe-header")!.height).toBe(headerBeforeInline.height);
  await app.keyboard.press("escape");
  expect(app.layout("id:role-group-rename-input")).toBeNull();
  expect(app.texts().join("\n")).toContain("财务专家");

  await app.rightClick("text:财务专家");
  await app.press("text:重命名");
  await app.type("id:role-group-rename-input", "PLUS");
  await app.submit("id:role-group-rename-input");
  expect(app.layout("id:role-group-rename-input")).toBeNull();
  expect(app.texts().join("\n")).toContain("财务专家PLUS");

  await app.rightClick("text:财务专家PLUS");
  await app.press("text:删除分组");
  // C-165 P0-4: Group deletion requires in-place two-step confirmation
  expect(app.layout("id:role-group-delete-confirm")).not.toBeNull();
  await app.press("id:role-group-delete-cancel");
  expect(app.layout("id:role-group-delete-confirm")).toBeNull();
  expect(app.texts().join("\n")).toContain("财务专家PLUS");
  await app.rightClick("text:财务专家PLUS");
  await app.press("text:删除分组");
  await app.press("id:role-group-delete-confirm");
  expect(app.texts().join("\n")).not.toContain("财务专家PLUS");

  // 5. Frozen column & project column geometry alignment + 不限 / N 角色 header toggle + cell persistence
  const frozenCol = app.layout("id:team-matrix-frozen-col")!;
  const roleColHeader = app.layout("id:matrix-role-col-header")!;
  const projHeader = app.layout("id:matrix-proj-col-header-proj-app-core")!;
  const projCell = app.layout("id:matrix-cell-proj-app-core-WORKER")!;
  expect(frozenCol.width).toBe(MATRIX_ROLE_COL_WIDTH);
  expect(roleColHeader.width).toBe(MATRIX_ROLE_COL_WIDTH);
  expect(roleColHeader.height).toBe(MATRIX_HEADER_HEIGHT);
  expect(projHeader.width).toBeGreaterThanOrEqual(MATRIX_PROJECT_COL_WIDTH);
  expect(projHeader.width).toBe(projCell.width);
  expect(projHeader.x).toBe(projCell.x);

  // Initially unlimited (`不限`) -> all cells unchecked
  expect(app.texts()).toContain("不限");
  expect(String(app.accessibility("id:matrix-cell-proj-app-core-WORKER")?.checked)).toBe("false");

  // Click single cell -> immediately persists enabledRoles -> header badge switches to `1 角色`
  await app.press("id:matrix-cell-proj-app-core-WORKER");
  expect(String(app.accessibility("id:matrix-cell-proj-app-core-WORKER")?.checked)).toBe("true");
  expect(app.texts()).toContain("1 角色");

  // Click project column header -> selects all visible roles (6 角色); click again -> resets to 不限
  await app.press("id:matrix-proj-col-header-proj-app-core");
  expect(String(app.accessibility("id:matrix-cell-proj-app-core-OPS")?.checked)).toBe("true");
  expect(app.texts()).toContain("6 角色");

  await app.press("id:matrix-proj-col-header-proj-app-core");
  expect(String(app.accessibility("id:matrix-cell-proj-app-core-WORKER")?.checked)).toBe("false");
  expect(String(app.accessibility("id:matrix-cell-proj-app-core-OPS")?.checked)).toBe("false");

  // 6. Batch Select mode: 0px top-bar height jump, slides out checkboxes, supports Move to Group & Cancel
  const topBarBefore = app.layout("id:matrix-top-bar")!;
  const tableHeaderBefore = app.layout("id:team-matrix-header")!;
  expect(topBarBefore.height).toBe(MATRIX_TOP_BAR_HEIGHT);
  expect(app.layout("id:matrix-batch-bar")).toBeNull();
  expect(app.layout("id:matrix-batch-check-OPS")).toBeNull();

  await app.press("id:matrix-batch-toggle-btn");
  const topBarAfter = app.layout("id:matrix-top-bar")!;
  const tableHeaderAfter = app.layout("id:team-matrix-header")!;
  expect(app.layout("id:matrix-batch-bar")).not.toBeNull();
  expect(app.layout("id:matrix-batch-check-OPS")).not.toBeNull();
  // Zero height increase, zero vertical shift
  expect(topBarAfter.height).toBe(topBarBefore.height);
  expect(tableHeaderAfter.y).toBe(tableHeaderBefore.y);
  expect(app.texts()).toContain("已选 0 项");

  // Select OPS -> count updates to 已选 1 项 -> Move to 编程 group -> OPS now appears inside 编程 group
  await app.press("id:matrix-batch-check-OPS");
  expect(app.texts()).toContain("已选 1 项");
  await app.press("id:matrix-batch-move-group-btn");
  expect(app.layout("id:matrix-batch-move-popover")).not.toBeNull();
  await app.press("id:matrix-batch-move-opt-rgrp_coding");
  expect(app.layout("id:matrix-batch-bar")).toBeNull();

  await app.press("id:role-group-tab-rgrp_coding");
  expect(app.layout("id:matrix-role-row-OPS")).not.toBeNull();
  await app.press("id:role-group-tab-all");

  // Batch select cancel restores slicer bar cleanly
  await app.press("id:matrix-batch-toggle-btn");
  expect(app.layout("id:matrix-batch-bar")).not.toBeNull();
  await app.press("id:matrix-batch-cancel-btn");
  expect(app.layout("id:matrix-batch-bar")).toBeNull();
  expect(app.layout("id:role-group-tab-all")).not.toBeNull();

  // Batch delete requires two-step confirmation before deleting custom role
  await app.press("id:role-profile-add-btn");
  await app.type("id:role-editor-code-input", "TMP-DEL");
  await app.type("id:role-editor-name-input", "临时删除角色");
  await app.press("id:role-editor-save-btn");
  expect(app.layout("id:matrix-role-row-TMP-DEL")).not.toBeNull();
  await app.press("id:matrix-batch-toggle-btn");
  await app.press("id:matrix-batch-check-TMP-DEL");
  expect(app.texts()).toContain("已选 1 项");
  await app.press("id:matrix-batch-delete-btn");
  // First press arms confirmation without deleting yet
  expect(app.layout("id:matrix-role-row-TMP-DEL")).not.toBeNull();
  expect(app.texts()).toContain("确认删除 (1)");
  await app.press("id:matrix-batch-delete-btn");
  expect(app.layout("id:matrix-batch-bar")).toBeNull();
  expect(app.layout("id:matrix-role-row-TMP-DEL")).toBeNull();

  // 7. Single horizontal Scroll (no dual-scroll sync, no edge micro-buttons) + Row/Col Transpose (`角色 × 项目` <-> `项目 × 角色`)
  expect(app.layout("id:team-matrix-hscroll")).not.toBeNull();
  expect(app.layout("id:matrix-projects-header-hscroll")).toBeNull();
  expect(app.layout("id:team-matrix-body-hscroll")).toBeNull();
  expect(app.layout("id:matrix-hscroll-left")).toBeNull();
  expect(app.layout("id:matrix-hscroll-right")).toBeNull();

  // Transpose button toggles default (`角色 × 项目`) -> transposed (`项目 × 角色`)
  expect(app.layout("id:matrix-transpose-btn")).not.toBeNull();
  expect(app.accessibility("id:matrix-transpose-btn")?.selected).toBe(false);
  expect(app.texts()).toContain("角色 × 项目");

  await app.press("id:matrix-transpose-btn");
  expect(app.accessibility("id:matrix-transpose-btn")?.selected).toBe(true);
  expect(app.texts()).toContain("项目 × 角色");
  expect(app.layout("id:matrix-proj-col-corner")).not.toBeNull();
  expect(app.layout("id:matrix-proj-row-proj-app-core")).not.toBeNull();
  expect(app.layout("id:matrix-role-col-header-WORKER")).not.toBeNull();

  // Transposed geometry: frozen project row aligns pixel-for-pixel with its cells row, and role column header aligns with cell column
  const tProjRow = app.layout("id:matrix-proj-row-proj-app-core")!;
  const tCellsRow = app.layout("id:matrix-cells-row-proj-app-core")!;
  const tRoleHdr = app.layout("id:matrix-role-col-header-WORKER")!;
  const tCell = app.layout("id:matrix-cell-proj-app-core-WORKER")!;
  expect(tProjRow.height).toBe(MATRIX_ROW_HEIGHT);
  expect(tCellsRow.height).toBe(MATRIX_ROW_HEIGHT);
  expect(tProjRow.y).toBe(tCellsRow.y);
  expect(tRoleHdr.x).toBe(tCell.x);
  expect(tRoleHdr.width).toBe(tCell.width);

  // Transposed interactions: click frozen project row toggles select-all / unlimited; click cell toggles single role
  await app.press("id:matrix-proj-row-trigger-proj-app-core");
  expect(String(app.accessibility("id:matrix-cell-proj-app-core-WORKER")?.checked)).toBe("true");
  expect(app.texts()).toContain("6 角色");
  await app.press("id:matrix-proj-row-trigger-proj-app-core");
  expect(String(app.accessibility("id:matrix-cell-proj-app-core-WORKER")?.checked)).toBe("false");
  await app.press("id:matrix-cell-proj-app-core-WORKER");
  expect(String(app.accessibility("id:matrix-cell-proj-app-core-WORKER")?.checked)).toBe("true");
  expect(app.texts()).toContain("1 角色");
  await app.press("id:matrix-cell-proj-app-core-WORKER");

  // Transposed role column header click drills down into Role Editor and back to transposed matrix
  await app.press("id:matrix-role-col-header-WORKER");
  expect(app.layout("id:matrix-role-editor-view")).not.toBeNull();
  await app.press("id:role-editor-back-btn");
  expect(app.layout("id:matrix-role-editor-view")).toBeNull();
  expect(app.accessibility("id:matrix-transpose-btn")?.selected).toBe(true);
  expect(app.layout("id:matrix-proj-row-proj-app-core")).not.toBeNull();

  // Transposed batch select works cleanly on role column headers
  await app.press("id:matrix-batch-toggle-btn");
  expect(app.layout("id:matrix-batch-bar")).not.toBeNull();
  expect(app.layout("id:matrix-batch-check-WORKER")).not.toBeNull();
  await app.press("id:matrix-role-col-header-WORKER");
  expect(app.texts()).toContain("已选 1 项");
  await app.press("id:matrix-batch-cancel-btn");
  expect(app.layout("id:matrix-batch-bar")).toBeNull();

  // Toggle back to default (`角色 × 项目`)
  await app.press("id:matrix-transpose-btn");
  expect(app.accessibility("id:matrix-transpose-btn")?.selected).toBe(false);
  expect(app.layout("id:matrix-role-row-WORKER")).not.toBeNull();

  // Narrow viewport: single horizontal scroll moves header + body together with zero edge micro-buttons
  const narrowApp = await open("../../App.demo.tsx", {
    width: 1024,
    height: 760,
    platform: "windows",
  });
  await narrowApp.press("id:topbar-settings-btn");
  await narrowApp.press("id:settings-tab-orchestration");
  expect(narrowApp.layout("id:matrix-hscroll-left")).toBeNull();
  expect(narrowApp.layout("id:matrix-hscroll-right")).toBeNull();
  const narrowFrozenBefore = narrowApp.layout("id:team-matrix-frozen-col")!;
  await narrowApp.scroll("id:team-matrix-hscroll", 120);
  const narrowFrozenAfter = narrowApp.layout("id:team-matrix-frozen-col")!;
  const narrowProjHdr = narrowApp.layout("id:matrix-proj-col-header-proj-app-core")!;
  const narrowProjCell = narrowApp.layout("id:matrix-cell-proj-app-core-WORKER")!;
  expect(narrowFrozenAfter.x).toBe(narrowFrozenBefore.x);
  expect(Math.abs(narrowProjHdr.x - narrowProjCell.x)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(narrowProjHdr.width - narrowProjCell.width)).toBeLessThanOrEqual(0.5);
});

test("C-131: Team Matrix role toggles stay synced with ProjectSettingsModal (no team selector)", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { params: {} },
  });

  // 1. Verify NewProjectModal has no team selector
  await app.press("id:sidebar-new-project");
  await app.press("id:sidebar-add-menu-new-project");
  expect(app.layout("id:modal-new-project-card")).not.toBeNull();
  expect(app.layout("id:new-proj-team-section")).toBeNull();
  await app.press("id:modal-new-proj-cancel");

  // 2. Open Settings -> Orchestration and check WORKER + UI-DESIGNER for proj-app-core
  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-orchestration");
  expect(String(app.accessibility("id:matrix-cell-proj-app-core-WORKER")?.checked)).toBe("false");

  await app.press("id:matrix-cell-proj-app-core-WORKER");
  await app.press("id:matrix-cell-proj-app-core-UI-DESIGNER");
  expect(String(app.accessibility("id:matrix-cell-proj-app-core-WORKER")?.checked)).toBe("true");
  expect(String(app.accessibility("id:matrix-cell-proj-app-core-UI-DESIGNER")?.checked)).toBe("true");
  expect(app.texts()).toContain("2 角色");

  // Open ProjectSettingsModal to verify sync and absence of team selector
  await app.rightClick("id:sidebar-project-collapse-proj-app-core");
  await app.press("id:project-menu-settings-proj-app-core");
  expect(app.layout("id:modal-project-settings-card")).not.toBeNull();
  expect(app.layout("id:project-settings-team-section")).toBeNull();
  expect(app.layout("id:project-settings-roster-section")).not.toBeNull();
  expect(app.layout("id:project-roster-reset-all")).not.toBeNull();

  // Open override panel for UI-DESIGNER and apply custom prompt
  await app.press("id:project-role-override-btn-UI-DESIGNER");
  expect(app.layout("id:project-role-override-panel-UI-DESIGNER")).not.toBeNull();
  await app.type("id:project-role-override-prompt-UI-DESIGNER", "仅修改桌面端组件");
  await app.press("id:project-role-apply-override-UI-DESIGNER");
  expect(app.layout("id:project-role-override-panel-UI-DESIGNER")).toBeNull();
  expect(app.texts()).toContain("已覆写");

  await app.press("id:modal-project-settings-save");
  expect(app.layout("id:modal-project-settings-card")).toBeNull();
  expect(EMOJI_RE.test(app.texts().join(" "))).toBe(false);
});

test("Settings -> Providers -> New Project Default Model uses standard ModelPicker and lists only enabled providers", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1280,
    height: 860,
    platform: "windows",
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-providers");
  expect(app.layout("id:settings-new-bot-default-toggle")).not.toBeNull();

  await app.press("id:provider-toggle-codex-off");
  await app.press("id:settings-new-bot-default-toggle");
  expect(app.layout("id:default-captain-model-model-picker")).not.toBeNull();
  expect(app.layout("id:default-captain-model-provider-antigravity")).not.toBeNull();
  expect(app.layout("id:default-captain-model-provider-claude")).not.toBeNull();
  expect(app.layout("id:default-captain-model-provider-codex")).toBeNull();

  await app.press("id:default-captain-model-provider-claude");
  await app.press("id:default-captain-model-provider-antigravity");
  expect(app.layout("id:default-captain-model-model-gemini-4-neon")).not.toBeNull();
  await app.press("id:default-captain-model-model-gemini-4-neon");
  expect(app.texts().join("\n")).toContain("Gemini 4 Neon HIGH 1M");
});

test("C-064: resolveModelContextOptions, groupSkillsForRolePicker & Composer ModelPicker CONTEXT selection", async () => {
  expect(
    resolveModelContextOptions({ id: "m1", label: "M1", contextWindows: ["200k", "1m"] }).map((o) => o.id),
  ).toEqual(["200k", "1m"]);
  expect(
    resolveModelContextOptions({ id: "m2", label: "M2", contextWindows: ["200k"] }).map((o) => o.id),
  ).toEqual(["200k"]);
  expect(
    resolveModelContextOptions({ id: "m3", label: "M3", supports1M: false }).map((o) => o.id),
  ).toEqual(["200k"]);
  expect(
    resolveModelContextOptions({ id: "m4", label: "M4", supports1M: true }).map((o) => o.id),
  ).toEqual(["200k", "1m"]);

  const grouped = groupSkillsForRolePicker({
    locale: "zh",
    query: "",
    skills: [
      { id: "b1", name: "tdd", description: "测试驱动", source: "builtin" },
      { id: "p1", name: "repo-guide", description: "项目规范", source: "project-agents" },
      { id: "g1", name: "ext-tool", description: "外部发现", source: "global-agents" },
    ],
    catalog: {
      revision: 1,
      catalogHash: "h1",
      annaSkillsDir: "",
      groups: [{ id: "grp_ops", name: "运维专项", color: null, sortOrder: 1, createdAt: 0, updatedAt: 0 }],
      allTags: [],
      summary: { total: 1, enabled: 1, managed: 1, updatesAvailable: 0, issuesCount: 0, reclaimableDuplicateBytes: 0 },
      scannedAt: 0,
      entries: [
        {
          id: "m1",
          slug: "deploy-check",
          name: "deploy-check",
          description: "发布前自检",
          managed: true,
          readOnly: false,
          enabled: true,
          source: "anna-managed",
          originKind: "local_dir",
          canonicalPath: "",
          skillMdPath: "",
          skillMdSha256: "",
          scope: "global",
          bindings: { groupIds: [], projectIds: [], subAgentIds: [] },
          groupId: "grp_ops",
          tags: [],
          cliTargets: ["antigravity"],
          cliSyncStates: [],
          hasScripts: false,
          hasOpenAiYaml: false,
          allowImplicitInvocation: true,
          updateAvailable: false,
          duplicateLocations: [],
          healthIssues: [],
          sizeBytes: 0,
          updatedAt: 0,
        },
      ],
    },
  });
  expect(grouped.map((g) => g.label)).toEqual(["运维专项", "工作区 / 项目", "内置技能", "全局发现"]);

  const app = await open("../../App.demo.tsx", {
    width: 1280,
    height: 860,
    platform: "windows",
  });
  await app.press("id:composer-model-picker-btn");
  expect(app.layout("id:paseo-model-picker")).not.toBeNull();
  expect(app.layout("id:picker-ctx-200k")).not.toBeNull();
  expect(app.layout("id:picker-ctx-1m")).not.toBeNull();
  await app.press("id:picker-ctx-200k");
  expect(app.texts().join("\n")).toContain("HIGH 200K");
  await app.press("id:picker-model-claude-haiku-4.5");
  expect(app.layout("id:picker-ctx-1m")).toBeNull();
});

test("C-133: NewProjectModal optional collapsible Project Roles persists enabledRoles reflected in Team Matrix badges", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { params: {} },
  });

  // 1. Open NewProjectModal -> Project Roles is collapsed & unlimited by default
  await app.press("id:sidebar-new-project");
  await app.press("id:sidebar-add-menu-new-project");
  expect(app.layout("id:modal-new-project-card")).not.toBeNull();
  expect(app.layout("id:new-proj-roles-section")).not.toBeNull();
  expect(app.layout("id:new-proj-roles-toggle")).not.toBeNull();
  expect(app.layout("id:new-proj-roles-panel")).toBeNull();
  expect(app.layout("id:new-proj-roles-clear")).toBeNull();
  expect(String(app.accessibility("id:new-proj-roles-toggle")?.expanded)).toBe("false");
  expect(app.texts()).toContain("项目角色（可选）");
  expect(app.texts()).toContain("不限 · 按默认规则派工");

  // 2. Create project WITHOUT selecting any roles -> enabledRoles = null (不限)
  await app.type("id:new-proj-name-input", "Alpha-Unlimited");
  await app.press("id:new-proj-confirm-btn");
  expect(app.layout("id:modal-new-project-card")).toBeNull();

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-orchestration");
  const unlimitedTexts = app.texts();
  expect(unlimitedTexts).toContain("Alpha-Unlimited");
  expect(unlimitedTexts.some((txt) => /^\d+ 角色$/.test(txt))).toBe(false);
  await app.press("id:topbar-settings-btn");

  // 3. Re-open NewProjectModal -> select WORKER + OPS -> submit Beta-Scoped
  await app.press("id:sidebar-new-project");
  await app.press("id:sidebar-add-menu-new-project");
  await app.press("id:new-proj-roles-toggle");
  await app.press("id:new-proj-role-group-rgrp_coding");
  expect(app.texts()).toContain("已选 5 个角色");
  await app.press("id:new-proj-role-group-rgrp_coding");
  expect(app.texts()).toContain("不限 · 按默认规则派工");
  await app.press("id:new-proj-role-WORKER");
  await app.press("id:new-proj-role-OPS");
  expect(app.texts()).toContain("已选 2 个角色");
  await app.type("id:new-proj-name-input", "Beta-Scoped");
  await app.press("id:new-proj-confirm-btn");
  expect(app.layout("id:modal-new-project-card")).toBeNull();

  // Verify Beta-Scoped persisted enabledRoles (2 角色) in Team Matrix
  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-orchestration");
  const scopedTexts = app.texts();
  expect(scopedTexts).toContain("Beta-Scoped");
  expect(scopedTexts).toContain("2 角色");
  expect(EMOJI_RE.test(scopedTexts.join(" "))).toBe(false);
});

test("C-163: Unified single-page Orchestration frame geometry & horizontal push-slide drill-down editor motion (zero mid-glide commits)", async () => {
  expect(ORCHESTRATION_CONTENT_PAD_X).toBe(16);
  expect(ORCHESTRATION_PAGE_FLIP_OFFSET_PX).toBeGreaterThanOrEqual(18);
  expect(ORCHESTRATION_PAGE_FLIP_OFFSET_PX).toBeLessThanOrEqual(24);
  expect(ORCHESTRATION_PAGE_FLIP_DURATION_MS).toBeGreaterThanOrEqual(200);
  expect(ORCHESTRATION_PAGE_FLIP_DURATION_MS).toBeLessThanOrEqual(240);

  const app = await open("../../App.demo.tsx", {
    width: 1280,
    height: 1600,
    platform: "windows",
    reducedMotion: false,
    clock: {},
  });

  await app.press("id:topbar-settings-btn");
  await app.wait(300);
  await app.press("id:settings-tab-orchestration");
  await app.wait(300);

  const settingsTabsTrack = app.layout("id:settings-tabs-track")!;
  const frame = app.layout("id:orchestration-full-frame")!;
  expect(app.layout("id:orchestration-subtabs-rail")).toBeNull();
  expect(app.layout("id:orchestration-subtabs-strip")).toBeNull();
  expect(Math.abs(frame.x - settingsTabsTrack.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(frame.width - settingsTabsTrack.width)).toBeLessThanOrEqual(1);
  assertInsetDivider(app.layout("id:matrix-header-divider"), frame);
  assertInsetDivider(app.layout("id:orchestration-sections-divider"), frame);
  assertInsetDivider(app.layout("id:orchestration-global-security-divider"), frame);

  const clock = app.clock!;
  clock.pause();

  // Drill-down horizontal push-slide: matrix -> editor (right) & back (left) with 0 mid-glide commits
  expect(app.accessibility("id:matrix-drill-stage")?.value).toBe("matrix:none:idle");
  await app.press("id:matrix-role-trigger-WORKER");
  expect(app.accessibility("id:matrix-drill-stage")?.value).toBe("editor:right:flipping");
  const afterDrillLaunch = app.workCounts();
  await clock.runFor(120);
  const midDrill = app.workCounts();
  expect(midDrill.commits - afterDrillLaunch.commits).toBe(0);
  expect(midDrill.layouts - afterDrillLaunch.layouts).toBe(0);
  expect(midDrill.mountItems - afterDrillLaunch.mountItems).toBe(0);
  await clock.runFor(140);
  expect(app.accessibility("id:matrix-drill-stage")?.value).toBe("editor:right:idle");
  expect(app.layout("id:matrix-drill-slot-matrix")).toBeNull();
  expect(app.layout("id:role-editor-back-btn")).not.toBeNull();

  // Back to unified page push-slides left and settles cleanly
  await app.press("id:role-editor-back-btn");
  expect(app.accessibility("id:matrix-drill-stage")?.value).toBe("matrix:left:flipping");
  await clock.runFor(260);
  expect(app.accessibility("id:matrix-drill-stage")?.value).toBe("matrix:left:idle");
  expect(app.layout("id:matrix-drill-slot-editor")).toBeNull();
  expect(app.layout("id:team-matrix-table")).not.toBeNull();
  expect(app.layout("id:settings-orchestration-prefs-card")).not.toBeNull();
  clock.resume();

  // Reduced-motion instant drill-down
  const reducedApp = await open("../../App.demo.tsx", {
    width: 1280,
    height: 860,
    platform: "windows",
    reducedMotion: true,
    clock: {},
  });
  await reducedApp.press("id:topbar-settings-btn");
  await reducedApp.press("id:settings-tab-orchestration");
  const rClock = reducedApp.clock!;
  rClock.pause();
  await reducedApp.press("id:matrix-role-trigger-WORKER");
  expect(reducedApp.accessibility("id:matrix-drill-stage")?.value).toBe("editor:right:idle");
  expect(reducedApp.layout("id:matrix-drill-slot-matrix")).toBeNull();
  expect(reducedApp.layout("id:matrix-role-editor-view")).not.toBeNull();
  rClock.resume();
});

test("C-165 P1-1: concurrency limit model picker dropdown, lowercase normalization & 24x24 controls", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-orchestration");
  await app.waitUntil(() => app.layout("id:concurrency-limit-model-picker-btn") !== null);

  // Open enabled-provider model dropdown and pick a model
  await app.press("id:concurrency-limit-model-picker-btn");
  expect(app.layout("id:concurrency-limit-model-picker-panel")).not.toBeNull();
  await app.press("id:concurrency-limit-opt-gpt-5.4");
  expect(app.layout("id:concurrency-limit-model-picker-panel")).toBeNull();
  expect(app.value("id:concurrency-limit-model-input")).toBe("gpt-5.4");

  // Add the picked model rule and verify 24x24 stepper & remove hit targets
  await app.press("id:concurrency-limit-add-btn");
  const decBox = app.layout("id:concurrency-limit-dec-gpt-5.4");
  const incBox = app.layout("id:concurrency-limit-inc-gpt-5.4");
  const delBox = app.layout("id:concurrency-limit-del-gpt-5.4");
  expect(decBox && decBox.width >= 24 && decBox.height >= 24).toBe(true);
  expect(incBox && incBox.width >= 24 && incBox.height >= 24).toBe(true);
  expect(delBox && delBox.width >= 24 && delBox.height >= 24).toBe(true);

  // Custom mixed-case model ID is trimmed and lowercased on add
  await app.type("id:concurrency-limit-model-input", "  My-Custom-Model  ");
  await app.press("id:concurrency-limit-add-btn");
  expect(app.layout("id:concurrency-limit-del-my-custom-model")).not.toBeNull();
});
