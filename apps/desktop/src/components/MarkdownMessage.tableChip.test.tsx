import { expect, open, test } from "nsh/test";
import { getThemePalette } from "../theme/nord";
import { buildFileLinkStyles, buildMarkdownTextViewStyles } from "./MarkdownMessage";

test("C-246: table styles enforce minWidth/flexShrink/overflow containment without rounded overflow clipping", () => {
  const palette = getThemePalette("dark", "stone", "cobalt-blue", 6);
  for (const surface of ["default", "bubble", "compact"] as const) {
    const styles = buildMarkdownTextViewStyles(palette, surface);
    const tableCell = styles.tableCell as Record<string, unknown>;
    const tableHeaderCell = styles.tableHeaderCell as Record<string, unknown>;
    const tableGrid = styles.tableGrid as Record<string, unknown>;
    const table = styles.table as Record<string, unknown>;
    const tableScroll = styles.tableScroll as Record<string, unknown>;

    expect(tableGrid.borderRadius).toBe(0);
    expect(table.minWidth).toBe(0);
    expect(tableScroll.minWidth).toBe(0);
    expect(tableCell.minWidth).toBe(0);
    expect(tableCell.flexShrink).toBe(1);
    expect(tableCell.overflow).toBe("hidden");
    expect(tableHeaderCell.minWidth).toBe(0);
    expect(tableHeaderCell.flexShrink).toBe(1);
    expect(tableHeaderCell.overflow).toBe("hidden");

    const chipTable = buildFileLinkStyles(palette, surface === "compact", { inTable: true });
    expect(chipTable.container.minWidth).toBe(0);
    expect(chipTable.container.maxWidth).toBe("100%");
    expect(chipTable.container.flexShrink).toBe(1);
    expect(chipTable.container.overflow).toBe("hidden");
    expect(chipTable.text.minWidth).toBe(0);
    expect(chipTable.text.flexShrink).toBe(1);
    expect(chipTable.text.numberOfLines).toBe(1);
  }
});

test("C-246 UI: Markdown table file path chips stay strictly bounded inside column and wide table fits inside container", async () => {
  const app = await open("./MarkdownMessage.tableChip.fixture.tsx", {
    width: 800,
    height: 600,
    platform: "windows",
  });

  for (const w of [520, 360] as const) {
    await app.press(`id:tbl-w-${w}`);
    const box = app.layout("id:table-fixture-box");
    const md = app.layout("id:table-fixture-md");
    const ciChip = app.layout("id:md-file-link-.github_workflows_ci.yml");
    const mdChip = app.layout("id:md-file-link-apps_desktop_src_components_MarkdownMessage.tsx");

    expect(box && md && ciChip && mdChip).toBeTruthy();
    if (box && md && ciChip && mdChip) {
      // Chips must never extend beyond the markdown container right edge
      expect(ciChip.x + ciChip.width).toBeLessThanOrEqual(md.x + md.width + 1);
      expect(mdChip.x + mdChip.width).toBeLessThanOrEqual(md.x + md.width + 1);
      // Long path chip shrinks well below its uncontained intrinsic width (331px before fix)
      expect(mdChip.width).toBeLessThanOrEqual(240);
      if (w >= 520) {
        // At normal 520px chat width, column 1 chips fit inside column 1 without shooting into column 2
        expect(ciChip.width).toBeLessThanOrEqual(md.width * 0.58);
        expect(mdChip.width).toBeLessThanOrEqual(md.width * 0.58);
      }
    }
  }
});
