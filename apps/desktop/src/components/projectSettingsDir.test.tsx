import { expect, open, test } from "nsh/test";
import {
  extractProjectFolderName,
  resolveDefaultBrowseDir,
  sanitizePastedProjectPath,
} from "./Modals";

test("P1-3: sanitizePastedProjectPath, extractProjectFolderName & cross-platform resolveDefaultBrowseDir", async () => {
  expect(sanitizePastedProjectPath('  "E:\\Work\\MyApp\\"  ')).toBe("E:\\Work\\MyApp");
  expect(sanitizePastedProjectPath("'/Users/alice/dev/repo///'")).toBe("/Users/alice/dev/repo");
  expect(sanitizePastedProjectPath('"C:\\"')).toBe("C:\\");
  expect(sanitizePastedProjectPath(" / ")).toBe("/");
  expect(extractProjectFolderName('"E:\\Work\\MyApp\\"')).toBe("MyApp");
  expect(extractProjectFolderName("C:\\")).toBe("");
  expect(extractProjectFolderName("/")).toBe("");

  expect(resolveDefaultBrowseDir([{ path: "/Users/alice/projects/anna" }], "/Users/alice")).toBe(
    "/Users/alice/projects",
  );
  expect(resolveDefaultBrowseDir([{ path: "D:\\Code\\Demo\\" }], "C:\\Users\\alice")).toBe(
    "D:\\Code",
  );
  expect(resolveDefaultBrowseDir([], "/Users/alice/")).toBe("/Users/alice");

  // Live NewProjectModal paste sanitizes quotes & trailing slash and auto-fills project name
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });
  await app.press("id:sidebar-new-project");
  await app.press("id:sidebar-add-menu-new-project");
  expect(app.layout("id:modal-new-project-card")).not.toBeNull();

  await app.type("id:new-proj-path-input", ' "D:\\Workspace\\AlphaApp\\" ');
  expect(app.value("id:new-proj-path-input")).toBe("D:\\Workspace\\AlphaApp");
  expect(app.value("id:new-proj-name-input")).toBe("AlphaApp");

  // Once user manually edits name, subsequent path pastes do not overwrite custom name
  await app.clear("id:new-proj-name-input");
  await app.type("id:new-proj-name-input", "CustomTitle");
  await app.clear("id:new-proj-path-input");
  await app.type("id:new-proj-path-input", '"D:\\Workspace\\BetaApp\\"');
  expect(app.value("id:new-proj-path-input")).toBe("D:\\Workspace\\BetaApp");
  expect(app.value("id:new-proj-name-input")).toBe("CustomTitle");

  await app.press("id:modal-new-proj-cancel");
});

test("ProjectSettingsModal: inline dir browser (up, drive switch, enter subdir, select), background event resilience, and save", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { params: {} },
  });

  // 1. Open ProjectSettingsModal for proj-app-core via right-click menu
  await app.rightClick("id:sidebar-project-collapse-proj-app-core");
  await app.press("id:project-menu-settings-proj-app-core");
  expect(app.layout("id:modal-project-settings-card")).not.toBeNull();

  const initialPath = app.value("id:project-settings-path-input") ?? "";
  expect(initialPath.length).toBeGreaterThan(0);

  // 2. Open inline directory browser and verify controls (up, drives, current path, select)
  await app.press("id:project-settings-browse-dir");
  expect(app.layout("id:project-settings-dir-browser")).not.toBeNull();
  expect(app.layout("id:project-settings-dir-up")).not.toBeNull();
  expect(app.layout("id:project-settings-dir-select-btn")).not.toBeNull();
  expect(app.layout("id:project-settings-dir-current")).not.toBeNull();

  // 3. Emit a background subagent.updated event while modal & dir browser are open:
  //    form edits and dirBrowserOpen MUST NOT be wiped/closed!
  await app.clear("id:project-settings-path-input");
  await app.type("id:project-settings-path-input", "C:\\workspace\\CustomDraft");
  await app.host.send("anna.event", {
    seqId: 9951,
    transient: false,
    ts: Date.now(),
    type: "subagent.updated",
    payload: {
      subAgent: {
        id: "sa-bg-tick-1",
        projectId: "proj-app-core",
        code: "BG-TICK",
        roleLabel: "背景刷新",
        taskTitle: "背景心跳更新不应冲掉项目设置弹窗",
        branch: "wt/bg-tick",
        status: "running",
        merged: false,
        cliDriver: "claude",
        diffAdd: 1,
        diffDel: 0,
        updatedAt: Date.now(),
      },
    },
  });
  expect(app.layout("id:project-settings-dir-browser")).not.toBeNull();
  expect(app.value("id:project-settings-path-input")).toBe("C:\\workspace\\CustomDraft");

  // 4. Navigate up via `^ ..` button -> parent dir of C:\workspace\project is C:\workspace
  expect(app.texts()).toContain("C:\\workspace\\project");
  await app.press("id:project-settings-dir-up");
  expect(app.texts()).toContain("C:\\workspace");

  // 5. Enter a subdirectory item (`project`) by pressing it
  if (app.layout("id:project-settings-dir-item-project")) {
    await app.press("id:project-settings-dir-item-project");
    expect(app.texts()).toContain("C:\\workspace\\project");
    await app.press("id:project-settings-dir-up");
    expect(app.texts()).toContain("C:\\workspace");
  }

  // 6. Select current directory via `选定此目录` -> updates input and closes browser
  await app.press("id:project-settings-dir-select-btn");
  expect(app.layout("id:project-settings-dir-browser")).toBeNull();
  expect(app.value("id:project-settings-path-input")).toBe("C:\\workspace");

  // 7. Re-open browser, switch drive (`C:\`), then select
  await app.press("id:project-settings-browse-dir");
  expect(app.layout("id:project-settings-dir-browser")).not.toBeNull();
  expect(app.layout("id:project-settings-dir-drive-c")).not.toBeNull();
  await app.press("id:project-settings-dir-drive-c");
  expect(app.texts()).toContain("C:\\");
  await app.press("id:project-settings-dir-select-btn");
  expect(app.layout("id:project-settings-dir-browser")).toBeNull();
  expect(app.value("id:project-settings-path-input")).toBe("C:\\");

  // 8. Manual input edit + save closes modal and persists new path in project state
  const targetDir = "C:\\workspace\\media-projects";
  await app.clear("id:project-settings-path-input");
  await app.type("id:project-settings-path-input", targetDir);
  await app.press("id:modal-project-settings-save");
  expect(app.layout("id:modal-project-settings-card")).toBeNull();

  // Re-open ProjectSettingsModal to verify saved path persisted
  await app.rightClick("id:sidebar-project-collapse-proj-app-core");
  await app.press("id:project-menu-settings-proj-app-core");
  expect(app.layout("id:modal-project-settings-card")).not.toBeNull();
  expect(app.value("id:project-settings-path-input")).toBe(targetDir);
  await app.press("id:modal-project-settings-cancel");
  expect(app.layout("id:modal-project-settings-card")).toBeNull();
});
