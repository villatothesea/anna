import { expect, open, test } from "nsh/test";
import { getAuditLedgerColumns } from "./SettingsAuditTab";

test("getAuditLedgerColumns allocates balanced widths for zh and en locales", () => {
  const zh = getAuditLedgerColumns("zh");
  const en = getAuditLedgerColumns("en");

  // Time column fits 8-char HH:MM:SS in 11px monospace without truncation
  expect(zh.timeWidth).toBeGreaterThanOrEqual(60);
  expect(en.timeWidth).toBeGreaterThanOrEqual(60);

  // Agent column significantly widened for 18–24 char worker codes (e.g. FE-BRIEFING-BTN-COLOR)
  expect(zh.agentFlexBasis).toBeGreaterThanOrEqual(144);
  expect(en.agentFlexBasis).toBeGreaterThanOrEqual(144);

  // Kind column stays compact in zh (2 CJK chars) and fits "Thinking"/"Warning" in en
  expect(zh.kindWidth).toBeGreaterThanOrEqual(26);
  expect(zh.kindWidth).toBeLessThanOrEqual(34);
  expect(en.kindWidth).toBeGreaterThanOrEqual(52);

  // Status & duration columns fit "运行中"/"running" and "534ms"/"12.4s"/"12m05s"
  expect(zh.statusWidth).toBeGreaterThanOrEqual(36);
  expect(en.statusWidth).toBeGreaterThanOrEqual(46);
  expect(zh.durationWidth).toBeGreaterThanOrEqual(44);
  expect(en.durationWidth).toBeGreaterThanOrEqual(44);

  // Tool column has a reasonable flex basis to stay readable without crowding Agent/Time
  expect(zh.toolFlexBasis).toBeGreaterThanOrEqual(60);
});

test("Audit ledger rows align cleanly with no truncation or horizontal overflow at 1440px, 1680px, and narrow 1024px", async () => {
  const rowId1 = "tr-demo-w1-1";
  const rowId2 = "tr-demo-ac-2";

  const inspectAt = async (width: number, height: number) => {
    const app = await open("../../App.demo.tsx", {
      width,
      height,
      platform: "windows",
    });
    await app.press("id:topbar-audit-btn");
    expect(app.layout("id:audit-ledger")).not.toBeNull();

    const row1 = app.layout(`id:audit-row-toggle-${rowId1}`);
    const time1 = app.layout(`id:audit-row-time-${rowId1}`);
    const agent1 = app.layout(`id:audit-row-agent-${rowId1}`);
    const kind1 = app.layout(`id:audit-row-kind-${rowId1}`);
    const tool1 = app.layout(`id:audit-row-tool-${rowId1}`);
    const status1 = app.layout(`id:audit-row-status-${rowId1}`);
    const duration1 = app.layout(`id:audit-row-duration-${rowId1}`);

    const time2 = app.layout(`id:audit-row-time-${rowId2}`);
    const agent2 = app.layout(`id:audit-row-agent-${rowId2}`);
    const kind2 = app.layout(`id:audit-row-kind-${rowId2}`);
    const tool2 = app.layout(`id:audit-row-tool-${rowId2}`);
    const status2 = app.layout(`id:audit-row-status-${rowId2}`);
    const duration2 = app.layout(`id:audit-row-duration-${rowId2}`);

    expect(row1 && time1 && agent1 && kind1 && tool1 && status1 && duration1).toBeTruthy();
    expect(time2 && agent2 && kind2 && tool2 && status2 && duration2).toBeTruthy();

    const cells1 = [time1!, agent1!, kind1!, tool1!, status1!, duration1!];
    // Strict left-to-right non-overlapping order
    for (let i = 0; i < cells1.length - 1; i++) {
      expect(cells1[i].x + cells1[i].width).toBeLessThanOrEqual(cells1[i + 1].x + 0.5);
    }
    // Zero horizontal overflow beyond the row container
    expect(duration1!.x + duration1!.width).toBeLessThanOrEqual(row1!.x + row1!.width + 0.5);

    // Column-to-column vertical alignment across rows
    expect(Math.abs(time1!.x - time2!.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(agent1!.x - agent2!.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(kind1!.x - kind2!.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(tool1!.x - tool2!.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(status1!.x - status2!.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(duration1!.x - duration2!.x)).toBeLessThanOrEqual(0.5);

    // Fixed columns never shrink below their configured widths
    const cols = getAuditLedgerColumns("zh");
    expect(Math.round(time1!.width)).toBe(cols.timeWidth);
    expect(Math.round(kind1!.width)).toBe(cols.kindWidth);
    expect(Math.round(status1!.width)).toBe(cols.statusWidth);
    expect(Math.round(duration1!.width)).toBe(cols.durationWidth);

    return {
      rowWidth: row1!.width,
      timeWidth: time1!.width,
      agentWidth: agent1!.width,
      kindWidth: kind1!.width,
      toolWidth: tool1!.width,
      statusWidth: status1!.width,
      durationWidth: duration1!.width,
    };
  };

  // 1. Default desktop width (1440px): Agent gets full wide allocation, Tool remains readable
  const regular = await inspectAt(1440, 900);
  expect(regular.agentWidth).toBeGreaterThanOrEqual(140);
  expect(regular.toolWidth).toBeGreaterThanOrEqual(60);

  // 2. Wider desktop width (1680px): Extra horizontal space flows into Tool column (flexGrow: 1)
  const wide = await inspectAt(1680, 900);
  expect(Math.round(wide.agentWidth)).toBe(getAuditLedgerColumns("zh").agentFlexBasis);
  expect(wide.toolWidth).toBeGreaterThan(regular.toolWidth + 40);

  // 3. Narrower desktop width (1024px): Fixed columns stay intact, Agent & Tool degrade gracefully with zero overflow
  const narrow = await inspectAt(1024, 768);
  expect(narrow.timeWidth).toBe(getAuditLedgerColumns("zh").timeWidth);
  expect(narrow.agentWidth).toBeGreaterThan(0);
  expect(narrow.toolWidth).toBeGreaterThan(0);
});

test("C-114 chk_16: Audit ledger pins telemetry bar, object/event filters, and ledger header while only rows scroll", async () => {
  // Compact viewport height so demo ledger rows overflow the body scroll container
  const app = await open("../../App.demo.tsx", {
    width: 1280,
    height: 460,
    platform: "windows",
  });

  await app.press("id:topbar-audit-btn");
  await app.waitUntil(() => app.layout("id:audit-ledger-header") !== null);

  const panel = app.layout("id:audit-tab-panel-audit");
  const telemetryBefore = app.layout("id:audit-telemetry-bar");
  const filtersBefore = app.layout("id:audit-filter-row");
  const headerBefore = app.layout("id:audit-ledger-header");
  const scrollBox = app.layout("id:right-audit-scroll");
  const firstRowBefore = app.layout("id:audit-row-tr-demo-w1-1");

  expect(panel && telemetryBefore && filtersBefore && headerBefore && scrollBox && firstRowBefore).toBeTruthy();
  if (panel && headerBefore && scrollBox) {
    // Ledger scroll container sits directly beneath the pinned header and stays within the panel viewport
    expect(scrollBox.y).toBeGreaterThanOrEqual(headerBefore.y + headerBefore.height - 1);
    expect(scrollBox.y + scrollBox.height).toBeLessThanOrEqual(panel.y + panel.height + 1);
  }

  // Scroll the ledger body downward
  await app.scroll("id:right-audit-scroll", 160);

  const telemetryAfter = app.layout("id:audit-telemetry-bar");
  const filtersAfter = app.layout("id:audit-filter-row");
  const headerAfter = app.layout("id:audit-ledger-header");
  const firstRowAfter = app.layout("id:audit-row-tr-demo-w1-1");

  expect(telemetryAfter && filtersAfter && headerAfter && firstRowAfter).toBeTruthy();
  if (telemetryBefore && telemetryAfter && filtersBefore && filtersAfter && headerBefore && headerAfter && firstRowBefore && firstRowAfter) {
    // Telemetry bar, filters, and ledger header stay strictly pinned (0px vertical shift)
    expect(Math.abs(telemetryAfter.y - telemetryBefore.y)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(filtersAfter.y - filtersBefore.y)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(headerAfter.y - headerBefore.y)).toBeLessThanOrEqual(0.5);
    // Ledger rows genuinely scrolled upward
    expect(firstRowAfter.y).toBeLessThan(firstRowBefore.y - 20);
  }
});
