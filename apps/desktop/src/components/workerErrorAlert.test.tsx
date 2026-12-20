import { expect, open, test } from "nsh/test";
import {
  BUILTIN_SURFACE_THEMES,
  BUILTIN_TRI_ROLE_PRESETS,
  contrastRatio,
  getThemePalette,
} from "../theme/nord";
import {
  DARK_SIDEBAR_SEMANTIC_COLORS,
  resolveSidebarSemanticColors,
  resolveSubAgentCardStatus,
  type SidebarSemanticTone,
} from "./LeftSidebar";
import { isStandbyWorker } from "./sidebarAgentTiers";
import { resolveWorkerErrorBadgeLabel } from "./WorkerErrorBanner";

function compositeRgbaOverHex(rgba: string, bgHex: string): string {
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(rgba.trim());
  const bgClean = bgHex.replace(/^#/, "");
  const br = parseInt(bgClean.slice(0, 2), 16);
  const bg = parseInt(bgClean.slice(2, 4), 16);
  const bb = parseInt(bgClean.slice(4, 6), 16);
  if (!m) return bgHex;
  const r = Number(m[1]);
  const g = Number(m[2]);
  const b = Number(m[3]);
  const a = m[4] !== undefined ? Number(m[4]) : 1;
  const toHex = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
  return `#${toHex(br * (1 - a) + r * a)}${toHex(bg * (1 - a) + g * a)}${toHex(bb * (1 - a) + b * a)}`;
}

function normHexRgb(color: string | null | undefined): string {
  if (!color) return "";
  const clean = color.trim().toLowerCase();
  return clean.startsWith("#") && clean.length === 9 ? clean.slice(0, 7) : clean;
}

test("C-076 · LeftSidebar semantic colors achieve WCAG AA contrast across all 8 ANNA natural themes while preserving light-rail & light-cutout contrast", () => {
  const tones: readonly SidebarSemanticTone[] = ["danger", "warn", "success", "accent"];

  // 1) All 8 dark-rail natural themes (Forest, Ocean, Canyon, Stone, Glacier, Autumn, Twilight, Dune) in light & dark modes
  expect(BUILTIN_TRI_ROLE_PRESETS.length).toBe(8);
  for (const preset of BUILTIN_TRI_ROLE_PRESETS) {
    for (const mode of ["light", "dark"] as const) {
      const pal = getThemePalette(mode, preset.id, "morning-gold", 6, {
        triRolePresetId: preset.id,
        sidebarRailStyle: "dark",
      });
      expect(pal.sidebarIsDark).toBe(true);

      for (const tone of tones) {
        const c = resolveSidebarSemanticColors(pal, tone);
        expect(c).toEqual(DARK_SIDEBAR_SEMANTIC_COLORS[tone]);
        // Direct foreground text (error summary, rename error, pending count) >= 4.5:1 WCAG AA
        expect(contrastRatio(c.fg, pal.sidebarBg)).toBeGreaterThanOrEqual(4.5);
        // Capsule text over composited translucent pill bg >= 4.5:1 WCAG AA
        const compositedPillBg = compositeRgbaOverHex(c.pillBg, pal.sidebarBg);
        expect(contrastRatio(c.fg, compositedPillBg)).toBeGreaterThanOrEqual(4.5);
        // Indicator dot >= 3.0:1 WCAG UI non-text contrast
        expect(contrastRatio(c.dot, pal.sidebarBg)).toBeGreaterThanOrEqual(3.0);
      }

      // When selected on a light-mode cutout (bgBase), danger falls back to crisp light-canvas redText
      if (mode === "light") {
        const selectedDanger = resolveSidebarSemanticColors(pal, "danger", { onLightCutout: true });
        expect(selectedDanger.fg).toBe(pal.redText);
        expect(selectedDanger.pillBg).toBe(pal.redTint);
        expect(contrastRatio(selectedDanger.fg, pal.bgBase)).toBeGreaterThanOrEqual(4.5);
      }
    }
  }

  // 2) All 8 built-in dark themes with light-rail follow mode still keep dark sidebar AA contrast
  for (const surface of BUILTIN_SURFACE_THEMES) {
    const pal = getThemePalette("dark", surface.id, "morning-gold", 6, { sidebarRailStyle: "light" });
    expect(pal.sidebarIsDark).toBe(true);
    for (const tone of tones) {
      const c = resolveSidebarSemanticColors(pal, tone);
      expect(contrastRatio(c.fg, pal.sidebarBg)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.fg, compositeRgbaOverHex(c.pillBg, pal.sidebarBg))).toBeGreaterThanOrEqual(4.5);
    }
  }

  // 3) Light sidebar (`sidebarIsDark === false`) keeps original high-contrast light semantic palette
  const lightRailPal = getThemePalette("light", "forest", "morning-gold", 6, {
    triRolePresetId: "forest",
    sidebarRailStyle: "light",
  });
  expect(lightRailPal.sidebarIsDark).toBe(false);
  const lightDanger = resolveSidebarSemanticColors(lightRailPal, "danger");
  expect(lightDanger.fg).toBe(lightRailPal.redText);
  expect(lightDanger.pillBg).toBe(lightRailPal.redTint);
  expect(lightDanger.dot).toBe(lightRailPal.red);
  expect(contrastRatio(lightDanger.fg, lightRailPal.sidebarBg)).toBeGreaterThanOrEqual(4.5);

  const lightWarn = resolveSidebarSemanticColors(lightRailPal, "warn");
  expect(lightWarn.fg).toBe(lightRailPal.amberText);
  expect(lightWarn.pillBg).toBe(lightRailPal.amberTint);
  expect(contrastRatio(lightWarn.fg, lightRailPal.bgElevated)).toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio(lightWarn.fg, lightRailPal.sidebarBg)).toBeGreaterThanOrEqual(4.0);
});

test("Worker error badge labels & status guards never disguise uncleared errors as standby", () => {
  expect(resolveWorkerErrorBadgeLabel("invalid_argument", "400", "zh")).toBe("请求异常 400");
  expect(resolveWorkerErrorBadgeLabel("invalid_argument", "400", "en")).toBe("Bad Request 400");
  expect(resolveWorkerErrorBadgeLabel("quota_exceeded", "429", "zh")).toBe("额度受限");
  expect(resolveWorkerErrorBadgeLabel("settle_timeout", "SETTLE_TIMEOUT", "zh")).toBe("超时中断");
  expect(resolveWorkerErrorBadgeLabel("network_error", "503", "zh")).toBe("网络超时");
  expect(resolveWorkerErrorBadgeLabel("auth_error", "401", "zh")).toBe("鉴权失效");
  expect(resolveWorkerErrorBadgeLabel("process_error", null, "zh")).toBe("执行异常");

  // Even if raw status fell back to `waiting`, an uncleared `lastError` MUST show as `error` and stay out of standby!
  const waitingWithError = {
    status: "waiting" as const,
    merged: false,
    verifyPassed: null,
    isolationMode: "worktree" as const,
    agentRole: "worker" as const,
    bypassOrchestrator: false,
    lastErrorCategory: "invalid_argument",
    lastError: {
      category: "invalid_argument",
      code: "400",
      message: "INVALID_ARGUMENT (code 400)",
      at: 1797310000000,
      recoverable: true,
    },
  };
  expect(resolveSubAgentCardStatus(waitingWithError, false)).toBe("error");
  expect(isStandbyWorker(waitingWithError, () => false)).toBe(false);

  // Fork-handed-off quota failures still settle calmly into standby
  const settledQuotaFork = {
    status: "failed" as const,
    merged: false,
    verifyPassed: null,
    isolationMode: "worktree" as const,
    agentRole: "worker" as const,
    bypassOrchestrator: false,
    lastErrorCategory: "quota_exceeded",
  };
  expect(resolveSubAgentCardStatus(settledQuotaFork, false, { hasForkHandoff: true })).toBe("waiting");
  expect(isStandbyWorker(settledQuotaFork, () => false, { hasForkHandoff: true })).toBe(true);
});

test("Headless UI E2E: suppresses top-right error popup, surfaces red Solar warning icon on Briefing V2 card + LeftSidebar badge, and recovers in-place", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 960,
    platform: "windows",
  });

  // 1. Create an active round card bound to subAgent d-1, then emit a Worker failure event
  const now = Date.now();
  await app.host.send("anna.event", {
    seqId: 9950,
    type: "taskCard.created",
    payload: {
      card: {
        id: "tc_err_1",
        projectId: "proj-app-core",
        seq: 9,
        code: "C-009",
        subAgentId: "d-1",
        workerCode: "BACKEND-1",
        fromCardId: null,
        releaseId: null,
        kind: "code",
        title: "校验异常无弹窗红标告警",
        goalSummary: "用简报卡红标替代右上角弹窗",
        items: [{ id: "i1", title: "触发异常态", checked: false, updatedAt: now }],
        feedbackMd: null,
        livePhase: "failed",
        liveSummary: "INVALID_ARGUMENT (code 400): tool_use mismatch",
        status: "failed",
        baseCommit: "aaaa1111",
        headCommit: null,
        commits: [],
        mergedCommit: null,
        diffAdd: 0,
        diffDel: 0,
        changedFiles: [],
        verifyPassed: false,
        affectedChannels: [],
        releasedChannels: [],
        branch: "wt/backend-err",
        isolationMode: "worktree",
        cliDriver: "antigravity",
        modelId: "gemini-4-neon",
        thinking: "high",
        allowedPaths: [],
        createdAt: now - 5_000,
        updatedAt: now,
        mergedAt: null,
        releasedAt: null,
        archivedAt: null,
      },
    },
  });

  await app.host.send("anna.event", {
    seqId: 9951,
    type: "subagent.updated",
    projectId: "proj-app-core",
    payload: {
      subAgent: {
        id: "d-1",
        projectId: "proj-app-core",
        code: "BACKEND-1",
        status: "failed",
        lastErrorCategory: "invalid_argument",
        lastErrorMessage: "INVALID_ARGUMENT (code 400): tool_use mismatch",
        lastErrorAt: 1797310001000,
        lastError: {
          category: "invalid_argument",
          code: "400",
          message: "INVALID_ARGUMENT (code 400): tool_use mismatch",
          recoveryHint: "建议携带 freshSession: true 重建会话续跑。",
          at: 1797310001000,
          recoverable: true,
        },
      },
    },
  });

  // Top-right Worker error popup/toast MUST NOT exist
  expect(app.layout("id:worker-error-toast-host")).toBeNull();
  expect(app.layout("id:worker-error-toast-d-1")).toBeNull();

  // LeftSidebar error visuals remain intact with high-contrast luminous dark-rail colors
  expect(app.layout("id:sidebar-agent-error-dot-d-1")).not.toBeNull();
  expect(app.layout("id:sidebar-agent-status-d-1")).not.toBeNull();
  expect(app.layout("id:sidebar-agent-error-summary-d-1")).not.toBeNull();
  // 1a. Default Forest Dark (`sidebarIsDark: true`): luminous coral dot `#fca5a5`, translucent bright-red pill,
  //     and luminous amber pending-decisions banner.
  expect(normHexRgb(app.viewStyle("id:sidebar-agent-error-dot-d-1")?.backgroundColor)).toBe(
    DARK_SIDEBAR_SEMANTIC_COLORS.danger.dot.toLowerCase(),
  );
  expect(normHexRgb(app.viewStyle("id:sidebar-agent-status-d-1")?.backgroundColor)).toBe("#ef4444");
  expect(normHexRgb(app.viewStyle("id:sidebar-pending-decisions-pill")?.backgroundColor)).toBe("#f59e0b");

  // 1b. Switch to Forest Light (`mode: "light"`, `sidebarIsDark: true`, `#3B564D`):
  //     - Unselected failed row on dark forest rail uses luminous coral `#fca5a5` & bright translucent red/amber pills
  //     - Selecting the failed row moves it onto the light concave cutout (`#E3EAE7`) -> switches to light-canvas `#c24a54`
  //     - Returning to ANNA restores luminous coral `#fca5a5` on the dark forest rail
  await app.press("id:topbar-theme-toggle");
  expect(normHexRgb(app.viewStyle("id:sidebar-agent-error-dot-d-1")?.backgroundColor)).toBe(
    DARK_SIDEBAR_SEMANTIC_COLORS.danger.dot.toLowerCase(),
  );
  expect(normHexRgb(app.viewStyle("id:sidebar-agent-status-d-1")?.backgroundColor)).toBe("#ef4444");
  expect(normHexRgb(app.viewStyle("id:sidebar-pending-decisions-pill")?.backgroundColor)).toBe("#f59e0b");

  await app.press("id:subagent-d-1");
  expect(normHexRgb(app.viewStyle("id:sidebar-agent-error-dot-d-1")?.backgroundColor)).toBe("#c24a54");
  await app.press("id:sidebar-card-anna");
  expect(normHexRgb(app.viewStyle("id:sidebar-agent-error-dot-d-1")?.backgroundColor)).toBe(
    DARK_SIDEBAR_SEMANTIC_COLORS.danger.dot.toLowerCase(),
  );

  // 1c. Switch Left Rail to Light (`sidebarIsDark: false`): preserves crisp light-canvas red (`#c24a54`)
  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-guardrails");
  await app.press("id:settings-rail-light");
  expect(normHexRgb(app.viewStyle("id:sidebar-agent-error-dot-d-1")?.backgroundColor)).toBe("#c24a54");
  await app.press("id:settings-rail-dark");
  await app.press("id:topbar-settings-btn");
  await app.press("id:topbar-theme-toggle");

  // Briefing V2 round card shows the red Solar warning icon (no emoji)
  expect(app.layout("id:briefing-v2-status-failed-tc_err_1")).not.toBeNull();
  expect(app.layout("id:briefing-v2-spinner-tc_err_1")).toBeNull();

  // Expanding the failed round card reveals structured error detail + recovery hint
  await app.press("id:briefing-v2-card-row-tc_err_1");
  expect(app.layout("id:briefing-v2-card-error-detail-tc_err_1")).not.toBeNull();
  const textsAfter400 = app.texts().join("\n");
  expect(textsAfter400).toContain("请求异常 400");
  expect(textsAfter400).toContain("INVALID_ARGUMENT (code 400): tool_use mismatch");
  expect(textsAfter400).toContain("freshSession: true");

  // 2. When the Worker recovers and resumes running on the SAME card, red icon switches back to spinner
  await app.host.send("anna.event", {
    seqId: 9953,
    type: "subagent.updated",
    projectId: "proj-app-core",
    payload: {
      subAgent: {
        id: "d-1",
        projectId: "proj-app-core",
        code: "BACKEND-1",
        status: "running",
        lastErrorCategory: null,
        lastErrorMessage: null,
        lastErrorRecoveryHint: null,
        lastErrorAt: null,
        lastError: null,
      },
    },
  });
  await app.host.send("anna.event", {
    seqId: 9954,
    type: "taskCard.updated",
    payload: {
      card: {
        id: "tc_err_1",
        projectId: "proj-app-core",
        seq: 9,
        code: "C-009",
        subAgentId: "d-1",
        workerCode: "BACKEND-1",
        fromCardId: null,
        releaseId: null,
        kind: "code",
        title: "校验异常无弹窗红标告警",
        goalSummary: "用简报卡红标替代右上角弹窗",
        items: [{ id: "i1", title: "触发异常态", checked: false, updatedAt: now + 1000 }],
        feedbackMd: null,
        livePhase: "coding",
        liveSummary: "已恢复续跑",
        status: "running",
        baseCommit: "aaaa1111",
        headCommit: null,
        commits: [],
        mergedCommit: null,
        diffAdd: 0,
        diffDel: 0,
        changedFiles: [],
        verifyPassed: null,
        affectedChannels: [],
        releasedChannels: [],
        branch: "wt/backend-err",
        isolationMode: "worktree",
        cliDriver: "antigravity",
        modelId: "gemini-4-neon",
        thinking: "high",
        allowedPaths: [],
        createdAt: now - 5_000,
        updatedAt: now + 1000,
        mergedAt: null,
        releasedAt: null,
        archivedAt: null,
      },
    },
  });

  expect(app.layout("id:sidebar-agent-error-dot-d-1")).toBeNull();
  expect(app.layout("id:sidebar-agent-error-summary-d-1")).toBeNull();
  expect(app.layout("id:briefing-v2-status-failed-tc_err_1")).toBeNull();
  expect(app.layout("id:briefing-v2-spinner-tc_err_1")).not.toBeNull();
  expect(app.layout("id:briefing-v2-card-error-detail-tc_err_1")).toBeNull();
});
