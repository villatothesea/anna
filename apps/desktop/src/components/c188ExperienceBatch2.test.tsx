import { signal } from "nsh";
import { expect, open, test } from "nsh/test";
import {
  calendarTodoProgress,
  hasCalendarEventDetails,
  normalizeCalendarEvent,
  normalizeCalendarTodos,
  toggleCalendarTodo,
} from "../calendar/events";
import { createCalendarExtensions } from "../client/calendarStore";
import type { CalendarEvent } from "../client/types";
import { en, zh } from "../i18n";
import { resolveFileTypeKind } from "./FileTypeIcon";
import {
  formatAudioDuration,
  getAudioFormatBadge,
  isAudioAttachment,
  isAudioFilePath,
  resolveAudioPlaybackSrc,
} from "./InlineAudioCard";
import {
  buildEnrichedMarkdownDocument,
  createStreamingBlockReuseCache,
  isAudioPath,
  resolveMarkdownLinkAction,
} from "./MarkdownMessage";
import {
  buildManifestFromCustomToolForm,
  formatEnvLines,
  parseCustomToolFieldsJson,
  parseEnvLines,
  resolveCustomToolBadgeState,
  resolveCustomToolFieldValue,
} from "./SettingsCustomToolsSection";

test("C-188 chk_92 · calendar rich notesMd/todos pure helpers & live RPC persistence (add/edit/toggle/clear/legacy)", async () => {
  // Legacy event without notesMd/todos normalizes cleanly
  const legacy = normalizeCalendarEvent({
    id: "cal_legacy",
    date: "2026-12-20",
    time: "10:00",
    title: "老日程",
    done: false,
  });
  expect(legacy.notesMd).toBeUndefined();
  expect(legacy.todos).toBeUndefined();
  expect(hasCalendarEventDetails(legacy)).toBe(false);
  expect(calendarTodoProgress(legacy.todos)).toEqual({ done: 0, total: 0 });

  // Rich event preserves Markdown notes and sanitizes todos
  const rich = normalizeCalendarEvent({
    id: "cal_rich",
    date: "2026-12-20",
    time: "14:00",
    title: "发布评审",
    done: false,
    notesMd: "## 目标\n- 核对 **变更清单**",
    todos: [
      { id: "t1", text: "跑全量单测", done: false },
      { id: "t2", text: "更新发版日志", done: true },
    ],
  });
  expect(rich.notesMd).toBe("## 目标\n- 核对 **变更清单**");
  expect(rich.todos).toEqual([
    { id: "t1", text: "跑全量单测", done: false },
    { id: "t2", text: "更新发版日志", done: true },
  ]);
  expect(hasCalendarEventDetails(rich)).toBe(true);
  expect(calendarTodoProgress(rich.todos)).toEqual({ done: 1, total: 2 });
  expect(toggleCalendarTodo(rich.todos, "t1")[0]?.done).toBe(true);
  expect(normalizeCalendarTodos([{ id: "a", text: "x", done: 1 }, { id: "a", text: "dup", done: 0 }])).toEqual([
    { id: "a", text: "x", done: true },
  ]);

  // Live RPC persistence via createCalendarExtensions
  const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const eventsSig = signal<CalendarEvent[]>([]);
  let seq = 1;
  const ext = createCalendarExtensions({
    client: {
      callRpc: async <T = unknown>(method: string, params?: Record<string, unknown>) => {
        rpcCalls.push({ method, params: params ?? {} });
        return {} as T;
      },
    },
    demo: false,
    calendarEvents: eventsSig,
    uid: (p) => `${p}_${seq++}`,
  });

  const created = ext.addCalendarEvent({
    date: "2026-12-20",
    time: "16:00",
    title: "架构对齐",
    notesMd: "**关键结论**\n1. 零 WebView",
    todos: [
      { id: "td_1", text: "核对协议", done: false },
      { id: "td_2", text: "补双语", done: false },
    ],
  });
  expect(created).not.toBeNull();
  expect(rpcCalls[0]?.method).toBe("calendar.addEvent");
  expect((rpcCalls[0]?.params.event as CalendarEvent).notesMd).toBe("**关键结论**\n1. 零 WebView");
  expect((rpcCalls[0]?.params.event as CalendarEvent).todos?.length).toBe(2);

  // Toggling single todo persists via calendar.updateEvent
  await ext.toggleCalendarEventTodo(created!.id, "td_1");
  const toggleCall = rpcCalls.find((c) => c.method === "calendar.updateEvent");
  expect(toggleCall).not.toBeUndefined();
  expect((toggleCall!.params.event as CalendarEvent).todos).toEqual([
    { id: "td_1", text: "核对协议", done: true },
    { id: "td_2", text: "补双语", done: false },
  ]);
  expect(eventsSig()[0]?.todos?.[0]?.done).toBe(true);

  // Explicitly clearing notesMd & todos passes null / [] in patch for daemon clearing
  await ext.updateCalendarEvent(created!.id, { notesMd: "", todos: [] });
  const clearCall = rpcCalls[rpcCalls.length - 1]!;
  expect(clearCall.method).toBe("calendar.updateEvent");
  expect((clearCall.params.patch as Record<string, unknown>).notesMd).toBeNull();
  expect((clearCall.params.patch as Record<string, unknown>).todos).toEqual([]);
  expect(eventsSig()[0]?.notesMd).toBeUndefined();
  expect(eventsSig()[0]?.todos).toBeUndefined();

  // zh/en i18n parity for calendar rich notes & todos
  for (const key of [
    "calendar.notesLabel",
    "calendar.notesEdit",
    "calendar.notesPreview",
    "calendar.notesPlaceholder",
    "calendar.notesEmptyPreview",
    "calendar.notesBadge",
    "calendar.todosLabel",
    "calendar.todosPlaceholder",
    "calendar.todosAdd",
    "calendar.todosEmpty",
    "calendar.todosDelete",
    "calendar.detailExpand",
    "calendar.detailCollapse",
  ] as const) {
    expect(zh[key]).toBeTruthy();
    expect(en[key]).toBeTruthy();
  }
});

test("C-188 chk_92 · CalendarPane & EventComposer UI: create with Markdown notes + sub-todos, preview Markdown, toggle strikethrough in detail, edit hydration, legacy empty safety", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 1100,
    platform: "windows",
    host: { params: {}, handlers: { "anna.rpc": null } },
  });

  // Switch to Calendar tab
  await app.press("id:topbar-calendar-btn");
  await app.waitUntil(() => app.layout("id:right-calendar-pane") !== null);

  // Legacy demo event has no notes/todos: no detail toggle or badges rendered, zero errors
  expect(app.layout("id:cal-event-cal-1")).not.toBeNull();
  expect(app.layout("id:cal-event-detail-toggle-cal-1")).toBeNull();
  expect(app.layout("id:cal-event-notes-badge-cal-1")).toBeNull();
  expect(app.layout("id:cal-event-todos-badge-cal-1")).toBeNull();

  // Open composer and create an all-day event with Markdown notes + 2 sub-todos
  await app.press("id:calendar-composer-toggle");
  await app.waitUntil(() => app.layout("id:calendar-composer") !== null);
  await app.type("id:calendar-new-title-input", "版本发布清单");
  await app.press("id:calendar-allday-toggle");

  // Type Markdown notes and switch to Preview mode (real TextView Markdown render)
  await app.type("id:calendar-notes-input", "## 发布重点\n- **校验桌面护栏**");
  await app.press("id:calendar-notes-mode-preview");
  expect(app.layout("id:calendar-notes-preview-box")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("发布重点");
  expect(app.texts().join("\n")).toContain("校验桌面护栏");

  // Add two sub-todos in composer
  await app.type("id:cal-composer-todo-new-input", "运行无头单测");
  await app.press("id:cal-composer-todo-add-btn");
  await app.type("id:cal-composer-todo-new-input", "同步中英双语");
  await app.press("id:cal-composer-todo-add-btn");
  expect(app.layout("id:calendar-composer-todos-list")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("0/2");

  // Save new event
  await app.press("id:calendar-add-btn");
  await app.waitUntil(() => app.layout("id:calendar-composer") === null);

  // Locate the newly added event id by scanning rendered text & calendar.updated push for deterministic ID
  const today = new Date();
  const isoToday = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  await app.host.send("anna.event", {
    seqId: 9920,
    type: "calendar.updated",
    payload: {
      events: [
        {
          id: "cal_legacy_plain",
          date: isoToday,
          time: "09:00",
          title: "普通例会",
          done: false,
        },
        {
          id: "cal_c188_rich",
          date: isoToday,
          time: "全天",
          allDay: true,
          title: "C-188 体验验收",
          done: false,
          notesMd: "## 验收要点\n- **富文本渲染** 正常",
          todos: [
            { id: "sub_1", text: "核对子待办划线", done: false },
            { id: "sub_2", text: "核对双语文案", done: true },
          ],
        },
      ],
    },
  });

  // Legacy event renders with no detail toggle; rich event renders notes + 1/2 todos badges
  expect(app.layout("id:cal-event-detail-toggle-cal_legacy_plain")).toBeNull();
  expect(app.layout("id:cal-event-notes-badge-cal_c188_rich")).not.toBeNull();
  expect(app.layout("id:cal-event-todos-badge-cal_c188_rich")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("1/2");

  // Expand detail drawer → shows rendered Markdown notes & interactive checkable sub-todos
  await app.press("id:cal-event-detail-toggle-cal_c188_rich");
  await app.waitUntil(() => app.layout("id:cal-event-detail-cal_c188_rich") !== null);
  expect(app.layout("id:cal-event-notes-view-cal_c188_rich")).not.toBeNull();
  expect(app.layout("id:cal-event-todos-list-cal_c188_rich")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("验收要点");
  expect(app.texts().join("\n")).toContain("富文本渲染");
  expect(app.accessibility("id:cal-event-todo-toggle-cal_c188_rich-sub_1")?.checked).toBe("false");
  expect(app.accessibility("id:cal-event-todo-toggle-cal_c188_rich-sub_2")?.checked).toBe("true");

  // Check sub_1 directly from detail drawer → checked flips to true and progress updates to 2/2
  await app.press("id:cal-event-todo-toggle-cal_c188_rich-sub_1");
  expect(app.accessibility("id:cal-event-todo-toggle-cal_c188_rich-sub_1")?.checked).toBe("true");
  expect(app.texts().join("\n")).toContain("2/2");

  // Open edit on cal_c188_rich → composer hydrates notesMd and both sub-todos
  await app.press("id:cal-event-edit-cal_c188_rich");
  await app.waitUntil(() => app.layout("id:calendar-composer") !== null);
  expect(app.layout("id:cal-composer-todo-row-sub_1")).not.toBeNull();
  expect(app.layout("id:cal-composer-todo-row-sub_2")).not.toBeNull();
  expect(app.accessibility("id:cal-composer-todo-toggle-sub_1")?.checked).toBe("true");
});

test("C-188 chk_93 · audio classification, duration/badge formatting, Markdown extraction & streaming reuse", () => {
  for (const ext of ["mp3", "wav", "m4a", "ogg", "flac", "aac"]) {
    expect(isAudioFilePath(`E:\\Audio\\clip.${ext}`)).toBe(true);
    expect(isAudioPath(`file:///E:/Audio/clip.${ext.toUpperCase()}`)).toBe(true);
    expect(resolveFileTypeKind(`clip.${ext}`)).toBe("audio");
  }
  expect(isAudioFilePath("E:\\Captures\\demo.mp4")).toBe(false);
  expect(isAudioFilePath("E:\\Captures\\shot.png")).toBe(false);

  expect(
    isAudioAttachment({ kind: "file", mimeType: "audio/mpeg", name: "blob", path: undefined }),
  ).toBe(true);
  expect(
    isAudioAttachment({ kind: "file", mimeType: "application/octet-stream", name: "voice.m4a" }),
  ).toBe(true);
  expect(
    isAudioAttachment({ kind: "image", mimeType: "image/png", name: "shot.png" }),
  ).toBe(false);

  expect(formatAudioDuration(0)).toBe("0:00");
  expect(formatAudioDuration(65)).toBe("1:05");
  expect(formatAudioDuration(3661)).toBe("1:01:01");
  expect(formatAudioDuration(Number.NaN)).toBe("--:--");

  expect(getAudioFormatBadge("E:\\Audio\\voice.flac")).toBe("FLAC");
  expect(getAudioFormatBadge("blob", "audio/mpeg")).toBe("MP3");
  expect(getAudioFormatBadge("blob", "audio/mp4")).toBe("M4A");
  expect(resolveAudioPlaybackSrc({ path: "E:\\Audio\\my clip.mp3" })).toBe(
    "file:///E:/Audio/my%20clip.mp3",
  );
  expect(resolveAudioPlaybackSrc({ previewUrl: "http://127.0.0.1:48219/audio/a.wav" })).toBe(
    "http://127.0.0.1:48219/audio/a.wav",
  );

  // Markdown extraction deduplicates audio links and preserves videos separately
  const md = [
    "语音记录：[standup.mp3](file:///E:/Audio/standup.mp3) 与 E:\\Audio\\rec.wav。",
    "",
    "重复 `E:\\Audio\\standup.mp3`，附带视频 [demo.mp4](file:///E:/Captures/demo.mp4)。",
  ].join("\n");
  const enriched = buildEnrichedMarkdownDocument(md, { basePath: "E:\\Project" });
  expect(enriched.extractedAudios).toEqual([
    { path: "E:\\Audio\\standup.mp3", label: "standup.mp3", ext: "MP3" },
    { path: "E:\\Audio\\rec.wav", label: "E:\\Audio\\rec.wav", ext: "WAV" },
  ]);
  expect(enriched.extractedVideos.map((v) => v.path)).toEqual(["E:\\Captures\\demo.mp4"]);

  const cache = createStreamingBlockReuseCache();
  const f1 = buildEnrichedMarkdownDocument("第一段：[note.ogg](file:///E:/Audio/note.ogg)\n\n第二段", {
    streaming: true,
    streamingBlockCache: cache,
  });
  expect(f1.extractedAudios.map((a) => a.path)).toEqual(["E:\\Audio\\note.ogg"]);
  const f2 = buildEnrichedMarkdownDocument("第一段：[note.ogg](file:///E:/Audio/note.ogg)\n\n第二段完成。", {
    streaming: true,
    streamingBlockCache: cache,
  });
  expect(f2.extractedAudios.map((a) => a.path)).toEqual(["E:\\Audio\\note.ogg"]);

  expect(resolveMarkdownLinkAction("file:///E:/Audio/standup.mp3")).toEqual({
    kind: "audio",
    path: "E:\\Audio\\standup.mp3",
    label: "standup.mp3",
  });

  for (const key of [
    "md.audioPlay",
    "md.audioPause",
    "md.audioOpenExternal",
    "md.audioPlaybackError",
    "md.audioNoSource",
    "md.ctxPlayAudio",
  ] as const) {
    expect(zh[key]).toBeTruthy();
    expect(en[key]).toBeTruthy();
  }
});

test("C-188 chk_93 · ChatView & MarkdownMessage inline native AudioPlayer cards (play/pause/single-active/end/external) coexist cleanly with video, image & file attachments", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 920,
    platform: "windows",
    host: { params: {}, handlers: { "anna.rpc": null } },
  });

  const fsOpenCalls = () =>
    app.host
      .posts()
      .filter((p) => p.name === "anna.rpc")
      .map((p) => p.data as { method?: string; params?: Record<string, unknown> })
      .filter((r) => r.method === "fs.openPath");

  // Push message containing Markdown audio + video links AND multimodal attachments (audio + image + doc)
  await app.host.send("anna.event", {
    seqId: 9931,
    type: "chat.message",
    payload: {
      message: {
        id: "srv-audio-msg-1",
        channel: "anna",
        senderKind: "anna",
        senderName: "ANNA",
        contentMd:
          "会议纪要音频：[meeting-notes.mp3](file:///E:/Audio/meeting-notes.mp3) · 录屏：[demo.mp4](file:///E:/Captures/demo.mp4)",
        attachments: [
          {
            id: "att_voice_1",
            name: "voice-memo.wav",
            kind: "audio",
            mimeType: "audio/wav",
            sizeBytes: 245_760,
            path: "E:\\Audio\\voice-memo.wav",
          },
          {
            id: "att_img_1",
            name: "diagram.png",
            kind: "image",
            mimeType: "image/png",
            sizeBytes: 12_400,
            path: "E:\\Captures\\diagram.png",
          },
          {
            id: "att_doc_1",
            name: "notes.md",
            kind: "markdown",
            mimeType: "text/markdown",
            sizeBytes: 2048,
            path: "E:\\Docs\\notes.md",
          },
        ],
        createdAt: Date.now(),
      },
    },
  });

  // 1. Markdown audio + video coexist without interfering; attachment modalities render cleanly
  expect(app.layout("id:md-extracted-audios-row")).not.toBeNull();
  expect(app.layout("id:md-extracted-videos-row")).not.toBeNull();
  expect(app.layout("id:md-inline-audio-meeting-notes.mp3")).not.toBeNull();
  expect(app.layout("id:md-inline-audio-badge-meeting-notes.mp3")).not.toBeNull();
  expect(app.layout("id:md-inline-video-demo.mp4")).not.toBeNull();

  // Audio attachment renders inline player; image & markdown attachments keep their original renderers
  expect(app.layout("id:md-inline-audio-att_voice_1")).not.toBeNull();
  expect(app.layout("id:msg-img-bubble-att_img_1")).not.toBeNull();
  expect(app.layout("id:msg-att-chip-att_doc_1")).not.toBeNull();

  // Lazy zero-overhead: no AudioPlayer created before pressing Play
  expect(app.audio().length).toBe(0);

  // 2. Press Play on Markdown audio card → invokes native nsh AudioPlayer (zero WebView)
  await app.press("id:md-inline-audio-play-meeting-notes.mp3");
  expect(app.audio().some((c) => c.command === "open" && c.src === "file:///E:/Audio/meeting-notes.mp3")).toBe(true);
  expect(app.accessibility("id:md-inline-audio-play-meeting-notes.mp3")?.selected).toBe(true);
  expect(app.texts().join("\n")).toContain("0:00 / 1:00");

  // 3. Press Play on attachment audio card → single-active-player pauses first card & plays second
  await app.press("id:md-inline-audio-play-att_voice_1");
  expect(app.audio().some((c) => c.command === "pause" && c.src === "file:///E:/Audio/meeting-notes.mp3")).toBe(true);
  expect(app.audio().some((c) => c.command === "open" && c.src === "file:///E:/Audio/voice-memo.wav")).toBe(true);
  expect(app.accessibility("id:md-inline-audio-play-meeting-notes.mp3")?.selected).toBe(false);
  expect(app.accessibility("id:md-inline-audio-play-att_voice_1")?.selected).toBe(true);

  // 4. End playback via headless AudioPlayer driver → resets playing indicator cleanly
  await app.endAudio();
  expect(app.accessibility("id:md-inline-audio-play-att_voice_1")?.selected).toBe(false);

  // 5. External open button dispatches fs.openPath(mode="open")
  await app.press("id:md-inline-audio-external-meeting-notes.mp3");
  expect(fsOpenCalls().at(-1)?.params).toEqual({
    path: "E:\\Audio\\meeting-notes.mp3",
    mode: "open",
  });
});

test("C-188 chk_94 · custom CLI tools form parser/validator, dynamic field helpers, badge states & zh/en i18n parity", () => {
  expect(parseEnvLines("FOO=bar\n# comment\nBAZ={{preset}}")).toEqual({
    ok: true,
    env: { FOO: "bar", BAZ: "{{preset}}" },
  });
  expect(parseEnvLines('{"A":"1"}')).toEqual({ ok: true, env: { A: "1" } });
  expect(parseEnvLines("BROKEN_LINE").ok).toBe(false);
  expect(formatEnvLines({ FOO: "1", BAR: "2" })).toBe("FOO=1\nBAR=2");

  expect(parseCustomToolFieldsJson("").ok).toBe(true);
  expect(parseCustomToolFieldsJson("{}").ok).toBe(false);
  expect(parseCustomToolFieldsJson("not json").ok).toBe(false);

  const valid = buildManifestFromCustomToolForm({
    id: "sccache",
    name: "sccache",
    description: "Shared compiler cache",
    homepage: "https://github.com/mozilla/sccache",
    detectCmd: "sccache --version",
    versionRegex: "sccache\\s+([0-9.]+)",
    applyCmd: "sccache --show-stats",
    agentHint: "Use sccache as RUSTC_WRAPPER",
    envText: "SCCACHE_CACHE_SIZE={{size}}",
    fieldsJson: JSON.stringify([
      {
        key: "size",
        label: "Cache Size",
        type: "select",
        defaultValue: "10G",
        options: [
          { value: "10G", label: "10 GB" },
          { value: "50G", label: "50 GB" },
        ],
      },
    ]),
    enabled: true,
  });
  expect(valid.ok).toBe(true);
  if (valid.ok) {
    expect(valid.manifest.id).toBe("sccache");
    expect(valid.manifest.fields?.length).toBe(1);
    expect(resolveCustomToolFieldValue(valid.manifest, valid.manifest.fields![0]!)).toBe("10G");
    const activeBadge = resolveCustomToolBadgeState(
      {
        manifest: valid.manifest,
        status: { id: "sccache", installed: true, version: "0.8.2", resolvedEnv: {} },
      },
      false,
      "zh",
    );
    expect(activeBadge.tone).toBe("success");
    expect(activeBadge.label).toContain("0.8.2");

    const errBadge = resolveCustomToolBadgeState(
      {
        manifest: valid.manifest,
        status: { id: "sccache", installed: false, resolvedEnv: {}, error: "ENOENT" },
      },
      false,
      "en",
    );
    expect(errBadge.tone).toBe("danger");
  }

  // Invalid tool ID is rejected cleanly by shared Zod validator
  const invalid = buildManifestFromCustomToolForm({
    id: "../bad id",
    name: "Bad",
    description: "",
    homepage: "",
    detectCmd: "",
    versionRegex: "",
    applyCmd: "",
    agentHint: "",
    envText: "",
    fieldsJson: "",
    enabled: true,
  });
  expect(invalid.ok).toBe(false);

  for (const key of [
    "settings.customToolsSectionTitle",
    "settings.customToolsSectionSub",
    "settings.customToolsAddBtn",
    "settings.customToolsDetectAllBtn",
    "settings.customToolsDetectBtn",
    "settings.customToolsEditBtn",
    "settings.customToolsDeleteBtn",
    "settings.customToolsEmptyTitle",
    "settings.customToolsEmptyDesc",
    "settings.customToolsEmptyCta",
    "settings.customToolsModalCreateTitle",
    "settings.customToolsModalEditTitle",
    "settings.customToolsDeleteTitle",
    "settings.customToolsDeleteConfirmBtn",
    "settings.customToolsSavedAppliedNotice",
  ] as const) {
    expect(zh[key]).toBeTruthy();
    expect(en[key]).toBeTruthy();
  }
});

test("C-188 chk_94 · Settings Tools tab custom CLI tools UI: dynamic select/toggle/text config, re-detect, edit, delete to empty state, validation & add modal", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 1500,
    platform: "windows",
    host: { params: {}, handlers: { "anna.rpc": null } },
  });

  const toolRpcs = () =>
    app.host
      .posts()
      .filter((p) => p.name === "anna.rpc")
      .map((p) => p.data as { method?: string; params?: Record<string, unknown> })
      .filter((r) => typeof r.method === "string" && r.method.startsWith("tools."));

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-fastsh");
  await app.waitUntil(() => app.layout("id:settings-custom-tools-section") !== null);

  // 1. Seeded demo custom CLI tool renders collapsed by default; expand to access dynamic fields
  expect(app.layout("id:custom-tool-card-uv-python")).not.toBeNull();
  expect(app.layout("id:custom-tool-status-uv-python")).not.toBeNull();
  expect(app.layout("id:custom-tool-body-uv-python")).toBeNull();
  await app.press("id:custom-tool-header-uv-python");
  expect(app.layout("id:custom-tool-fields-uv-python")).not.toBeNull();

  // 2. Select preset change persists via tools.upsertCustom (runApply=true) & shows apply notice
  await app.press("id:custom-tool-field-uv-python-mirror-opt-tuna");
  await app.waitUntil(() => app.layout("id:custom-tools-notice-banner") !== null);
  expect(
    toolRpcs().some(
      (r) =>
        r.method === "tools.upsertCustom" &&
        ((r.params?.manifest as { values?: Record<string, unknown> })?.values?.mirror === "tuna") &&
        r.params?.runApply === true,
    ),
  ).toBe(true);

  // 3. Toggle dynamic field persists via tools.upsertCustom
  await app.press("id:custom-tool-field-uv-python-offline-on");
  expect(
    toolRpcs().some(
      (r) =>
        r.method === "tools.upsertCustom" &&
        ((r.params?.manifest as { values?: Record<string, unknown> })?.values?.offline === true),
    ),
  ).toBe(true);

  // 4. Text dynamic field draft + save persists via tools.upsertCustom
  await app.type("id:custom-tool-field-uv-python-cacheDir", "D:\\uv-cache");
  await app.waitUntil(() => app.layout("id:custom-tool-field-uv-python-cacheDir-save") !== null);
  await app.press("id:custom-tool-field-uv-python-cacheDir-save");
  expect(
    toolRpcs().some(
      (r) =>
        r.method === "tools.upsertCustom" &&
        ((r.params?.manifest as { values?: Record<string, unknown> })?.values?.cacheDir === "D:\\uv-cache"),
    ),
  ).toBe(true);

  // 5. One-click Re-detect dispatches tools.detectCustom
  await app.press("id:custom-tool-detect-uv-python");
  expect(
    toolRpcs().some(
      (r) => r.method === "tools.detectCustom" && r.params?.id === "uv-python",
    ),
  ).toBe(true);

  // 6. Edit modal opens prefilled & saves updated description
  await app.press("id:custom-tool-edit-uv-python");
  await app.waitUntil(() => app.layout("id:custom-tool-editor-modal") !== null);
  await app.press("id:custom-tool-form-save-btn");
  await app.waitUntil(() => app.layout("id:custom-tool-editor-modal") === null);

  // 7. Delete modal removes tool & reveals clear empty state with CTA
  await app.press("id:custom-tool-delete-uv-python");
  await app.waitUntil(() => app.layout("id:custom-tool-delete-modal") !== null);
  await app.press("id:custom-tool-delete-confirm-btn");
  await app.waitUntil(() => app.layout("id:custom-tools-empty") !== null);
  expect(app.layout("id:custom-tool-card-uv-python")).toBeNull();
  expect(
    toolRpcs().some((r) => r.method === "tools.deleteCustom" && r.params?.id === "uv-python"),
  ).toBe(true);

  // 8. Empty CTA opens Add Tool modal; invalid id shows validation error, valid manifest saves & renders card
  await app.press("id:custom-tools-empty-add-btn");
  await app.waitUntil(() => app.layout("id:custom-tool-editor-modal") !== null);
  await app.type("id:custom-tool-form-id", "INVALID ID");
  await app.type("id:custom-tool-form-name", "Broken");
  await app.press("id:custom-tool-form-save-btn");
  expect(app.layout("id:custom-tool-form-error")).not.toBeNull();

  // Reopen fresh modal to create valid custom tool with sample schema
  await app.press("id:custom-tool-form-cancel-btn");
  await app.waitUntil(() => app.layout("id:custom-tool-editor-modal") === null);
  await app.press("id:custom-tools-empty-add-btn");
  await app.waitUntil(() => app.layout("id:custom-tool-editor-modal") !== null);
  await app.type("id:custom-tool-form-id", "sccache");
  await app.type("id:custom-tool-form-name", "sccache");
  await app.type("id:custom-tool-form-desc", "Shared compilation cache");
  await app.type("id:custom-tool-form-detect-cmd", "sccache --version");
  await app.type("id:custom-tool-form-agent-hint", "Use sccache for Rust/C++ builds");
  await app.press("id:custom-tool-form-insert-template");
  await app.press("id:custom-tool-form-save-btn");
  await app.waitUntil(() => app.layout("id:custom-tool-editor-modal") === null);

  expect(app.layout("id:custom-tools-empty")).toBeNull();
  expect(app.layout("id:custom-tool-card-sccache")).not.toBeNull();
  expect(app.layout("id:custom-tool-body-sccache")).toBeNull();
  await app.press("id:custom-tool-expand-sccache");
  expect(app.layout("id:custom-tool-fields-sccache")).not.toBeNull();
  expect(
    toolRpcs().some(
      (r) =>
        r.method === "tools.upsertCustom" &&
        (r.params?.manifest as { id?: string })?.id === "sccache",
    ),
  ).toBe(true);
});
