/**
 * Pure in-memory Showcase Mock Transport & curated 6-project dataset for `ANNA_SHOWCASE=1`.
 *
 * Strictly zero Bun, zero `annad`, zero WebSocket/HTTP, zero disk/SQLite reads or writes.
 * Enables instant, full-fidelity marketing screenshots and interactive theme/layout exploration.
 */

import { buildAuditStatsFromTurns } from "./auditUsage";
import { todayIsoDate } from "./defaults";
import {
  DEFAULT_FASTSH_PRESET,
  DEFAULT_ORCHESTRATION_SETTINGS,
  DEFAULT_QUOTA_DISPLAY_CONFIG,
  DEFAULT_ROLE_GROUP_SEEDS,
  DEFAULT_ROLE_PROFILE_SEEDS,
  type AgentTraceItem,
  type AgentTurnSummary,
  type AnnaClient,
  type AuditTraceEntry,
  type CalendarEvent,
  type ChatAttachment,
  type CliDriverId,
  type DaemonConnectionState,
  type DaemonDiagnosticStatus,
  type DaemonRuntimeInfo,
  type DeliverableItem,
  type ExternalMcpServerDTO,
  type FastshStatus,
  type IdeId,
  type PairedDeviceDTO,
  type ReleasePreviewRecord,
  type ReleaseRecord,
  type RemoteHostConfigDTO,
  type RemotePeerDTO,
  type SkillItem,
  type TaskCardRecord,
} from "./types";
import {
  CALENDAR_THEME_SWATCH_PALETTES,
  DEFAULT_SURFACE_THEME_ID,
  createDefaultThemeCatalog,
} from "../theme/nord";

export const SHOWCASE_PROJECT_IDS = {
  nebula: "proj-nebula",
  orbit: "proj-orbit",
  kite: "proj-kite",
  pulse: "proj-pulse",
  atlas: "proj-atlas",
  craft: "proj-craft",
} as const;

export const SHOWCASE_AGENT_IDS = {
  nebulaGpu: "sa-nebula-gpu",
  nebulaShader: "sa-nebula-shader",
  orbitRollout: "sa-orbit-rollout",
  kiteCanvas: "sa-kite-canvas",
  pulseSync: "sa-pulse-sync",
  atlasSearch: "sa-atlas-search",
  craftEditor: "sa-craft-editor",
} as const;

const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Pure-JS ASCII/UTF-8 base64 encoder (portable across QuickJS/nsh & Bun without Node Buffer). */
function encodeUtf8Base64(input: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i++) {
    let code = input.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(++i);
      const cp = 0x10000 + (((code - 0xd800) << 10) | (next - 0xdc00));
      bytes.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += B64_CHARS[(triple >> 18) & 0x3f];
    out += B64_CHARS[(triple >> 12) & 0x3f];
    out += i + 1 < bytes.length ? B64_CHARS[(triple >> 6) & 0x3f] : "=";
    out += i + 2 < bytes.length ? B64_CHARS[triple & 0x3f] : "=";
  }
  return out;
}

function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;base64,${encodeUtf8Base64(svg.trim())}`;
}

/** Six bespoke geometric SVG brand emblems (zero external assets, crisp in dark & light modes). */
export const SHOWCASE_PROJECT_LOGOS: Record<keyof typeof SHOWCASE_PROJECT_IDS, string> = {
  nebula: svgDataUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64" fill="none">
      <rect width="64" height="64" rx="16" fill="#1C2E2B"/>
      <circle cx="32" cy="32" r="21" stroke="#53B89E" stroke-width="2.2" stroke-opacity="0.35"/>
      <polygon points="32,12 49,42 15,42" fill="#2D7E69" fill-opacity="0.28" stroke="#6FE0BF" stroke-width="2.6" stroke-linejoin="round"/>
      <polygon points="32,22 41,38 23,38" fill="#E6B84C"/>
      <circle cx="32" cy="12" r="3.2" fill="#E6B84C"/>
    </svg>`,
  ),
  orbit: svgDataUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64" fill="none">
      <rect width="64" height="64" rx="16" fill="#1E2C3E"/>
      <ellipse cx="32" cy="32" rx="22" ry="11" transform="rotate(-26 32 32)" stroke="#68A8E8" stroke-width="2.6"/>
      <ellipse cx="32" cy="32" rx="22" ry="11" transform="rotate(26 32 32)" stroke="#49C3B1" stroke-width="2.2" stroke-opacity="0.72"/>
      <circle cx="32" cy="32" r="7.5" fill="#7CC0FF"/>
      <circle cx="49" cy="23" r="3.4" fill="#F2B84B"/>
    </svg>`,
  ),
  kite: svgDataUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64" fill="none">
      <rect width="64" height="64" rx="16" fill="#32242A"/>
      <polygon points="32,10 51,29 32,53 13,29" fill="#E27B58" fill-opacity="0.24" stroke="#F08D68" stroke-width="2.6" stroke-linejoin="round"/>
      <path d="M32 10V53M13 29H51" stroke="#F6C87A" stroke-width="2" stroke-opacity="0.8"/>
      <polygon points="32,19 42,29 32,39 22,29" fill="#F08D68"/>
    </svg>`,
  ),
  pulse: svgDataUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64" fill="none">
      <rect width="64" height="64" rx="16" fill="#27243D"/>
      <rect x="13" y="13" width="38" height="38" rx="11" stroke="#A792F5" stroke-width="2.2" stroke-opacity="0.45"/>
      <path d="M12 33H21L26 20L33 44L39 27L43 33H52" stroke="#C5B4FF" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="52" cy="33" r="3" fill="#63DFB8"/>
    </svg>`,
  ),
  atlas: svgDataUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64" fill="none">
      <rect width="64" height="64" rx="16" fill="#1E3036"/>
      <path d="M15 20C15 17.8 16.8 16 19 16H30V47H19C16.8 47 15 45.2 15 43V20Z" fill="#4BA3B5" fill-opacity="0.28" stroke="#6CCAE0" stroke-width="2.3"/>
      <path d="M49 20C49 17.8 47.2 16 45 16H34V47H45C47.2 47 49 45.2 49 43V20Z" fill="#4BA3B5" fill-opacity="0.18" stroke="#6CCAE0" stroke-width="2.3"/>
      <path d="M21 25H26M21 31H26M38 25H43M38 31H43" stroke="#E8C25E" stroke-width="2.2" stroke-linecap="round"/>
    </svg>`,
  ),
  craft: svgDataUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64" fill="none">
      <rect width="64" height="64" rx="16" fill="#322B22"/>
      <path d="M20 45L26 24L43 17L38 35L20 45Z" fill="#E3B35C" fill-opacity="0.25" stroke="#F0C674" stroke-width="2.5" stroke-linejoin="round"/>
      <path d="M20 45L32 33" stroke="#F0C674" stroke-width="2.3" stroke-linecap="round"/>
      <circle cx="34" cy="31" r="2.6" fill="#F0C674"/>
      <path d="M18 50H46" stroke="#8FBC8F" stroke-width="2.4" stroke-linecap="round"/>
    </svg>`,
  ),
};

interface ShowcaseDiffFileSpec {
  filePath: string;
  flag: "A" | "M" | "D";
  add: number;
  del: number;
  patch: string;
}

interface ShowcaseDiffAnnotation {
  id: string;
  filePath: string;
  lineIndex: number;
  oldLine: number | null;
  newLine: number | null;
  commentText: string;
  status: string;
  createdAt: number;
}

interface ShowcaseDiffLine {
  lineIndex: number;
  oldLine: number | null;
  newLine: number | null;
  type: "add" | "del" | "ctx";
  content: string;
  annotations: ShowcaseDiffAnnotation[];
}

interface ShowcaseDiffHunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: ShowcaseDiffLine[];
}

interface ShowcaseDiffSpec {
  subAgentId: string;
  branch: string;
  baseCommit: string;
  stats: { add: number; del: number };
  files: ShowcaseDiffFileSpec[];
  annotations: ShowcaseDiffAnnotation[];
}

const UNIFIED_HUNK_HEADER_RE = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@(.*)$/;

/**
 * Lightweight unified-diff parser for Showcase mode: extracts structured `DiffHunkDTO[]`
 * with accurate old/new line numbers + matched annotations, and emits a count-normalized
 * patch so strict unified-diff renderers always display every added/deleted/context line.
 */
export function parseShowcaseUnifiedPatch(
  patch: string,
  filePath: string,
  annotations: readonly ShowcaseDiffAnnotation[] = [],
): { hunks: ShowcaseDiffHunk[]; normalizedPatch: string } {
  const normPath = filePath.replace(/\\/g, "/");
  const fileAnns = annotations.filter((a) => a.filePath.replace(/\\/g, "/") === normPath);
  const rawLines = patch.replace(/\r\n/g, "\n").split("\n");
  const preamble: string[] = [];
  const hunks: ShowcaseDiffHunk[] = [];

  let lineCounter = 0;
  let current: {
    oldStart: number;
    newStart: number;
    tail: string;
    oldCursor: number;
    newCursor: number;
    oldCount: number;
    newCount: number;
    lines: ShowcaseDiffLine[];
  } | null = null;

  const flushCurrent = () => {
    if (!current) return;
    const header = `@@ -${current.oldStart},${current.oldCount} +${current.newStart},${current.newCount} @@${current.tail}`;
    hunks.push({
      header,
      oldStart: current.oldStart,
      oldLines: current.oldCount,
      newStart: current.newStart,
      newLines: current.newCount,
      lines: current.lines,
    });
    current = null;
  };

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i]!;
    if (i === rawLines.length - 1 && line === "") continue;

    const match = UNIFIED_HUNK_HEADER_RE.exec(line);
    if (match) {
      flushCurrent();
      const oldStart = Number(match[1] ?? 1);
      const newStart = Number(match[3] ?? 1);
      current = {
        oldStart,
        newStart,
        tail: match[5] ?? "",
        oldCursor: oldStart,
        newCursor: newStart,
        oldCount: 0,
        newCount: 0,
        lines: [],
      };
      continue;
    }

    if (!current) {
      preamble.push(line);
      continue;
    }

    if (line.startsWith("\\ No newline at end of file")) {
      continue;
    }

    const prefix = line[0];
    let type: "add" | "del" | "ctx";
    let oldLine: number | null = null;
    let newLine: number | null = null;
    let content = line;

    if (prefix === "+") {
      type = "add";
      newLine = current.newCursor++;
      current.newCount += 1;
    } else if (prefix === "-") {
      type = "del";
      oldLine = current.oldCursor++;
      current.oldCount += 1;
    } else {
      type = "ctx";
      oldLine = current.oldCursor++;
      newLine = current.newCursor++;
      current.oldCount += 1;
      current.newCount += 1;
      if (prefix !== " ") {
        content = ` ${line}`;
      }
    }

    const idx = lineCounter++;
    const matchedAnns = fileAnns.filter(
      (a) =>
        a.lineIndex === idx ||
        (newLine !== null && a.newLine === newLine) ||
        (oldLine !== null && a.oldLine === oldLine),
    );
    current.lines.push({
      lineIndex: idx,
      oldLine,
      newLine,
      type,
      content,
      annotations: matchedAnns,
    });
  }

  flushCurrent();

  const rebuilt: string[] = [...preamble];
  for (const h of hunks) {
    rebuilt.push(h.header);
    for (const ln of h.lines) {
      rebuilt.push(ln.content);
    }
  }
  return {
    hunks,
    normalizedPatch: `${rebuilt.join("\n")}\n`,
  };
}

function isoDateInCurrentMonth(dayOffsetFrom1: number): string {
  const today = todayIsoDate();
  const [yStr, mStr] = today.split("-");
  const y = Number(yStr) || 2026;
  const m = Number(mStr) || 12;
  const daysInMonth = new Date(y, m, 0).getDate();
  const clamped = Math.max(1, Math.min(daysInMonth, dayOffsetFrom1));
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(clamped).padStart(2, "0")}`;
}

function buildShowcaseCalendarEvents(): CalendarEvent[] {
  const swatches = CALENDAR_THEME_SWATCH_PALETTES[0]!.colors;
  const c = (idx: number) => swatches[idx % swatches.length]!.hex;
  const today = todayIsoDate();
  const todayDay = Math.max(1, Number(today.split("-")[2]) || 15);

  return [
    {
      id: "cal-sc-01",
      date: isoDateInCurrentMonth(2),
      endDate: isoDateInCurrentMonth(4),
      time: "全天",
      allDay: true,
      title: "Nebula v2.5 渲染管线架构评审周期",
      color: c(0),
      tag: "Milestone",
      botId: SHOWCASE_PROJECT_IDS.nebula,
      done: true,
    },
    {
      id: "cal-sc-02",
      date: isoDateInCurrentMonth(5),
      time: "10:00",
      endTime: "11:30",
      title: "Orbit 边缘网关零停机切换方案定稿",
      color: c(1),
      tag: "Review",
      botId: SHOWCASE_PROJECT_IDS.orbit,
      done: true,
    },
    {
      id: "cal-sc-03",
      date: isoDateInCurrentMonth(8),
      time: "14:30",
      endTime: "16:00",
      title: "Kite Studio 矢量吸附精度压测",
      color: c(2),
      tag: "QA",
      botId: SHOWCASE_PROJECT_IDS.kite,
      done: true,
    },
    {
      id: "cal-sc-04",
      date: isoDateInCurrentMonth(10),
      endDate: isoDateInCurrentMonth(12),
      time: "全天",
      allDay: true,
      title: "Pulse Mobile 3.2 双端封版与 TestFlight 回归",
      color: c(3),
      tag: "Release",
      botId: SHOWCASE_PROJECT_IDS.pulse,
      done: true,
    },
    {
      id: "cal-sc-05",
      date: isoDateInCurrentMonth(13),
      time: "16:00",
      endTime: "17:00",
      title: "Atlas Docs 全文检索索引增量发布",
      color: c(4),
      tag: "Ship",
      botId: SHOWCASE_PROJECT_IDS.atlas,
      done: true,
    },
    {
      id: "cal-sc-06",
      date: isoDateInCurrentMonth(Math.max(1, todayDay - 2)),
      time: "09:30",
      endTime: "10:30",
      title: "Nebula PBR 级联阴影 Shader 验收评审",
      color: c(5),
      tag: "Review",
      botId: SHOWCASE_PROJECT_IDS.nebula,
      done: true,
    },
    {
      id: "cal-sc-07",
      date: today,
      time: "10:00",
      endTime: "11:00",
      title: "Orbit Cloud 新加坡边缘节点 100% 切流决策",
      color: c(1),
      tag: "Decision",
      botId: SHOWCASE_PROJECT_IDS.orbit,
      done: false,
    },
    {
      id: "cal-sc-08",
      date: today,
      time: "14:00",
      endTime: "15:30",
      title: "Kite Studio v1.6.1 Desktop + Web 联合发版窗口",
      color: c(2),
      tag: "Release",
      botId: SHOWCASE_PROJECT_IDS.kite,
      done: false,
    },
    {
      id: "cal-sc-09",
      date: today,
      time: "17:00",
      endTime: "18:00",
      title: "Pulse Mobile iOS / Android 商店包签名验收",
      color: c(6),
      tag: "Ship",
      botId: SHOWCASE_PROJECT_IDS.pulse,
      done: false,
    },
    {
      id: "cal-sc-10",
      date: isoDateInCurrentMonth(Math.min(28, todayDay + 1)),
      time: "11:00",
      endTime: "12:00",
      title: "Craft Notes 产品发布周刊 #42 定稿审校",
      color: c(7),
      tag: "Editorial",
      botId: SHOWCASE_PROJECT_IDS.craft,
      done: false,
    },
    {
      id: "cal-sc-11",
      date: isoDateInCurrentMonth(Math.min(28, todayDay + 2)),
      endDate: isoDateInCurrentMonth(Math.min(28, todayDay + 4)),
      time: "全天",
      allDay: true,
      title: "Nebula Engine WebGPU Compute 管线基准冲刺",
      color: c(0),
      tag: "Sprint",
      botId: SHOWCASE_PROJECT_IDS.nebula,
      done: false,
    },
    {
      id: "cal-sc-12",
      date: isoDateInCurrentMonth(Math.min(28, todayDay + 3)),
      time: "15:00",
      endTime: "16:30",
      title: "跨项目 API 契约与 Telemetry 指标对齐",
      color: c(4),
      tag: "Sync",
      botId: "anna",
      done: false,
    },
    {
      id: "cal-sc-13",
      date: isoDateInCurrentMonth(Math.min(28, todayDay + 5)),
      time: "10:30",
      endTime: "11:30",
      title: "Atlas Docs v2.2 多语言交互式演练场上新",
      color: c(3),
      tag: "Docs",
      botId: SHOWCASE_PROJECT_IDS.atlas,
      done: false,
    },
    {
      id: "cal-sc-14",
      date: isoDateInCurrentMonth(26),
      time: "14:00",
      endTime: "15:30",
      title: "月底全线版本冻结与安全基线审计",
      color: c(5),
      tag: "Freeze",
      botId: "anna",
      done: false,
    },
    {
      id: "cal-sc-15",
      date: isoDateInCurrentMonth(28),
      time: "16:00",
      endTime: "17:00",
      title: "月度工程效能复盘 & 下月路线图排期",
      color: c(6),
      tag: "Retro",
      botId: "anna",
      done: false,
    },
  ];
}

function buildShowcaseDiffs(now: number): Record<string, ShowcaseDiffSpec> {
  const nebulaGpuPatch1 = `diff --git a/crates/nebula-render/src/frame_graph.rs b/crates/nebula-render/src/frame_graph.rs
--- a/crates/nebula-render/src/frame_graph.rs
+++ b/crates/nebula-render/src/frame_graph.rs
@@ -118,16 +118,28 @@ impl FrameGraphCompiler {
-    pub fn emit_pass_barriers(&self, pass: &RenderPassNode, cmd: &mut CommandEncoder) {
-        for res in &pass.reads {
-            cmd.pipeline_barrier(res.handle, ResourceState::ShaderRead);
-        }
-        for res in &pass.writes {
-            cmd.pipeline_barrier(res.handle, ResourceState::RenderTarget);
-        }
+    pub fn emit_coalesced_barriers(
+        &self,
+        pass: &RenderPassNode,
+        tracker: &mut ResourceStateTracker,
+        cmd: &mut CommandEncoder,
+    ) -> usize {
+        let mut batch = SmallVec::<[BarrierDesc; 8]>::new();
+        for access in pass.resource_accesses() {
+            if let Some(transition) = tracker.transition(access.handle, access.desired_state) {
+                batch.push(transition);
+            }
+        }
+        if !batch.is_empty() {
+            cmd.pipeline_barriers(&batch);
+        }
+        batch.len()
     }
 }`;

  const nebulaGpuPatch2 = `diff --git a/crates/nebula-render/src/shaders/instanced_pbr.wgsl b/crates/nebula-render/src/shaders/instanced_pbr.wgsl
--- a/crates/nebula-render/src/shaders/instanced_pbr.wgsl
+++ b/crates/nebula-render/src/shaders/instanced_pbr.wgsl
@@ -42,10 +42,15 @@ struct InstanceData {
     @location(6) model_row_2: vec4<f32>,
+    @location(7) material_lod: vec4<f32>,
 };
 
 @vertex
 fn vs_main(v: VertexInput, inst: InstanceData) -> VertexOutput {
-    let world = mat4x4<f32>(inst.model_row_0, inst.model_row_1, inst.model_row_2, vec4<f32>(0.0, 0.0, 0.0, 1.0));
+    let world_pos = vec3<f32>(
+        dot(inst.model_row_0, vec4<f32>(v.position, 1.0)),
+        dot(inst.model_row_1, vec4<f32>(v.position, 1.0)),
+        dot(inst.model_row_2, vec4<f32>(v.position, 1.0)),
+    );
     var out: VertexOutput;
-    out.clip_pos = camera.view_proj * (world * vec4<f32>(v.position, 1.0));
+    out.clip_pos = camera.view_proj * vec4<f32>(world_pos, 1.0);
+    out.lod_bias = inst.material_lod.x;
     return out;
 }`;

  const nebulaShaderPatch1 = `diff --git a/crates/nebula-render/src/cascade_shadow.rs b/crates/nebula-render/src/cascade_shadow.rs
--- a/crates/nebula-render/src/cascade_shadow.rs
+++ b/crates/nebula-render/src/cascade_shadow.rs
@@ -64,12 +64,21 @@ pub fn compute_cascade_splits(near: f32, far: f32, count: usize, lambda: f32) ->
-    let mut splits = Vec::with_capacity(count);
+    let mut splits = Vec::with_capacity(count.max(1));
+    let safe_near = near.max(0.01);
+    let safe_far = far.max(safe_near + 1.0);
     for i in 1..=count {
         let p = i as f32 / count as f32;
-        let log_split = near * (far / near).powf(p);
-        let lin_split = near + (far - near) * p;
+        let log_split = safe_near * (safe_far / safe_near).powf(p);
+        let lin_split = safe_near + (safe_far - safe_near) * p;
         splits.push(lin_split + lambda * (log_split - lin_split));
     }
     splits
 }`;

  const nebulaShaderPatch2 = `diff --git a/crates/nebula-render/src/shader_cache.rs b/crates/nebula-render/src/shader_cache.rs
--- a/crates/nebula-render/src/shader_cache.rs
+++ b/crates/nebula-render/src/shader_cache.rs
@@ -28,7 +28,15 @@ impl ShaderHotCache {
-    pub fn invalidate_all(&mut self) {
-        self.compiled.clear();
+    pub fn invalidate_module(&mut self, module_hash: u64) -> usize {
+        let before = self.compiled.len();
+        self.compiled.retain(|_, entry| !entry.depends_on(module_hash));
+        let evicted = before - self.compiled.len();
+        self.metrics.record_partial_eviction(evicted);
+        evicted
     }
 }`;

  const orbitPatch1 = `diff --git a/services/gateway/src/rollout_controller.ts b/services/gateway/src/rollout_controller.ts
--- a/services/gateway/src/rollout_controller.ts
+++ b/services/gateway/src/rollout_controller.ts
@@ -88,12 +88,24 @@ export class CanaryRolloutController {
-  async promoteWeight(region: string, targetPct: number): Promise<void> {
-    await this.edgeStore.setWeight(region, targetPct);
+  async promoteWeight(region: string, targetPct: number): Promise<RolloutReceipt> {
+    const health = await this.telemetry.probeRegionSlo(region, { windowSec: 120 });
+    if (health.p99Ms > this.policy.maxP99Ms || health.errorRate > this.policy.maxErrorRate) {
+      await this.rollbackSnapshot(region);
+      throw new RolloutGuardError(\`SLO guard tripped in \${region}: p99=\${health.p99Ms}ms\`);
+    }
+    const snapshotId = await this.edgeStore.captureSnapshot(region);
+    await this.edgeStore.setWeightAtomic(region, clampPct(targetPct));
+    return { region, targetPct, snapshotId, verifiedAt: Date.now() };
   }
 }`;

  const orbitPatch2 = `diff --git a/deploy/helm/orbit-gateway/values.yaml b/deploy/helm/orbit-gateway/values.yaml
--- a/deploy/helm/orbit-gateway/values.yaml
+++ b/deploy/helm/orbit-gateway/values.yaml
@@ -18,6 +18,11 @@ rollout:
   strategy: blueGreen
-  drainTimeoutSec: 15
+  drainTimeoutSec: 30
+  circuitBreaker:
+    maxP99Ms: 18
+    maxErrorRate: 0.002
+    rollbackRetentionMin: 15`;

  const kitePatch1 = `diff --git a/packages/canvas-core/src/boolean_ops.ts b/packages/canvas-core/src/boolean_ops.ts
--- a/packages/canvas-core/src/boolean_ops.ts
+++ b/packages/canvas-core/src/boolean_ops.ts
@@ -51,10 +51,19 @@ export function computeUnionPath(a: BezierPath, b: BezierPath): BezierPath {
-  const polyA = flattenCurve(a, 0.5);
-  const polyB = flattenCurve(b, 0.5);
-  return rebuildBezier(clipPolygons(polyA, polyB, "union"));
+  const boundsA = computePathBounds(a);
+  const boundsB = computePathBounds(b);
+  if (!boundsIntersect(boundsA, boundsB)) {
+    return mergeDisjointPaths(a, b);
+  }
+  const tolerance = adaptiveTolerance(boundsA, boundsB);
+  const polyA = flattenCurve(a, tolerance);
+  const polyB = flattenCurve(b, tolerance);
+  return rebuildCubicBezier(clipPolygons(polyA, polyB, "union"), tolerance);
 }`;

  const kitePatch2 = `diff --git a/packages/canvas-core/src/snap_grid.ts b/packages/canvas-core/src/snap_grid.ts
--- a/packages/canvas-core/src/snap_grid.ts
+++ b/packages/canvas-core/src/snap_grid.ts
@@ -19,7 +19,12 @@ export function solveSnapDelta(box: Rect, guides: readonly GuideLine[], threshol
-  return { dx: bestX, dy: bestY, matched: [] };
+  return {
+    dx: Math.abs(bestX) <= threshold ? bestX : 0,
+    dy: Math.abs(bestY) <= threshold ? bestY : 0,
+    matched: activeGuides,
+    distancePx: Math.hypot(bestX, bestY),
+  };
 }`;

  const pulsePatch1 = `diff --git a/apps/mobile/src/sync/offlineQueue.ts b/apps/mobile/src/sync/offlineQueue.ts
--- a/apps/mobile/src/sync/offlineQueue.ts
+++ b/apps/mobile/src/sync/offlineQueue.ts
@@ -34,9 +34,18 @@ export class OfflineSyncQueue {
-  async flush(): Promise<void> {
-    for (const item of this.pending) {
-      await this.transport.send(item);
+  async flush(): Promise<FlushSummary> {
+    const batch = this.pending.splice(0, 24);
+    if (batch.length === 0) return { sent: 0, deferred: 0 };
+    try {
+      await this.transport.sendBatch(batch, { idempotencyKey: batch[0]!.id });
+      return { sent: batch.length, deferred: this.pending.length };
+    } catch (err) {
+      this.pending.unshift(...batch);
+      this.scheduleBackoff();
+      throw err;
     }
   }
 }`;

  const pulsePatch2 = `diff --git a/apps/mobile/ios/PulsePushService.swift b/apps/mobile/ios/PulsePushService.swift
--- a/apps/mobile/ios/PulsePushService.swift
+++ b/apps/mobile/ios/PulsePushService.swift
@@ -22,6 +22,12 @@ final class PulsePushService: UNNotificationServiceExtension {
     override func didReceive(_ request: UNNotificationRequest, withContentHandler handler: @escaping (UNNotificationContent) -> Void) {
-        handler(request.content)
+        let enriched = (request.content.mutableCopy() as? UNMutableNotificationContent) ?? UNMutableNotificationContent()
+        if let badgeCount = PulseLocalCache.shared.unreadCountFastPath() {
+            enriched.badge = NSNumber(value: badgeCount)
+        }
+        handler(enriched)
     }
 }`;

  const atlasPatch = `diff --git a/src/search/oramaIndex.ts b/src/search/oramaIndex.ts
--- a/src/search/oramaIndex.ts
+++ b/src/search/oramaIndex.ts
@@ -14,6 +14,12 @@ export async function buildDocsSearchIndex(entries: readonly DocPage[]) {
   const db = await create({
     schema: { title: "string", section: "string", body: "string", locale: "enum" },
+    components: {
+      tokenizer: {
+        stemming: true,
+        stopWords: false,
+      },
+    },
   });
   return db;
 }`;

  const map: Record<string, ShowcaseDiffSpec> = {
    [SHOWCASE_AGENT_IDS.nebulaGpu]: {
      subAgentId: SHOWCASE_AGENT_IDS.nebulaGpu,
      branch: "wt/nebula-gpu-framegraph",
      baseCommit: "8f3a10c",
      stats: { add: 246, del: 74 },
      files: [
        {
          filePath: "crates/nebula-render/src/frame_graph.rs",
          flag: "M",
          add: 158,
          del: 48,
          patch: nebulaGpuPatch1,
        },
        {
          filePath: "crates/nebula-render/src/shaders/instanced_pbr.wgsl",
          flag: "M",
          add: 88,
          del: 26,
          patch: nebulaGpuPatch2,
        },
      ],
      annotations: [
        {
          id: "ann-nebula-1",
          filePath: "crates/nebula-render/src/frame_graph.rs",
          lineIndex: 125,
          oldLine: null,
          newLine: 126,
          commentText: "SmallVec<8> 避免了热路径上的堆分配，顺便在 D3D12 后端核对一下 split barrier 兼容。",
          status: "sent",
          createdAt: now - 14 * 60_000,
        },
      ],
    },
    [SHOWCASE_AGENT_IDS.nebulaShader]: {
      subAgentId: SHOWCASE_AGENT_IDS.nebulaShader,
      branch: "wt/nebula-pbr-cascades",
      baseCommit: "8f3a10c",
      stats: { add: 184, del: 62 },
      files: [
        {
          filePath: "crates/nebula-render/src/cascade_shadow.rs",
          flag: "M",
          add: 112,
          del: 38,
          patch: nebulaShaderPatch1,
        },
        {
          filePath: "crates/nebula-render/src/shader_cache.rs",
          flag: "M",
          add: 72,
          del: 24,
          patch: nebulaShaderPatch2,
        },
      ],
      annotations: [
        {
          id: "ann-nebula-2",
          filePath: "crates/nebula-render/src/shader_cache.rs",
          lineIndex: 31,
          oldLine: null,
          newLine: 32,
          commentText: "局部模块失效后热重载耗时从 420ms 降至 34ms，已验证通过。",
          status: "fixed",
          createdAt: now - 42 * 60_000,
        },
      ],
    },
    [SHOWCASE_AGENT_IDS.orbitRollout]: {
      subAgentId: SHOWCASE_AGENT_IDS.orbitRollout,
      branch: "wt/orbit-zero-downtime-canary",
      baseCommit: "4c9b2e1",
      stats: { add: 198, del: 41 },
      files: [
        {
          filePath: "services/gateway/src/rollout_controller.ts",
          flag: "M",
          add: 142,
          del: 29,
          patch: orbitPatch1,
        },
        {
          filePath: "deploy/helm/orbit-gateway/values.yaml",
          flag: "M",
          add: 56,
          del: 12,
          patch: orbitPatch2,
        },
      ],
      annotations: [],
    },
    [SHOWCASE_AGENT_IDS.kiteCanvas]: {
      subAgentId: SHOWCASE_AGENT_IDS.kiteCanvas,
      branch: "wt/kite-boolean-snap",
      baseCommit: "a21d09f",
      stats: { add: 312, del: 118 },
      files: [
        {
          filePath: "packages/canvas-core/src/boolean_ops.ts",
          flag: "M",
          add: 196,
          del: 72,
          patch: kitePatch1,
        },
        {
          filePath: "packages/canvas-core/src/snap_grid.ts",
          flag: "M",
          add: 116,
          del: 46,
          patch: kitePatch2,
        },
      ],
      annotations: [],
    },
    [SHOWCASE_AGENT_IDS.pulseSync]: {
      subAgentId: SHOWCASE_AGENT_IDS.pulseSync,
      branch: "wt/pulse-offline-push",
      baseCommit: "e17f44a",
      stats: { add: 224, del: 59 },
      files: [
        {
          filePath: "apps/mobile/src/sync/offlineQueue.ts",
          flag: "M",
          add: 148,
          del: 41,
          patch: pulsePatch1,
        },
        {
          filePath: "apps/mobile/ios/PulsePushService.swift",
          flag: "M",
          add: 76,
          del: 18,
          patch: pulsePatch2,
        },
      ],
      annotations: [],
    },
    [SHOWCASE_AGENT_IDS.atlasSearch]: {
      subAgentId: SHOWCASE_AGENT_IDS.atlasSearch,
      branch: "wt/atlas-orama-search",
      baseCommit: "7b5c912",
      stats: { add: 92, del: 18 },
      files: [
        {
          filePath: "src/search/oramaIndex.ts",
          flag: "M",
          add: 92,
          del: 18,
          patch: atlasPatch,
        },
      ],
      annotations: [],
    },
  };

  return map;
}

function buildShowcaseVirtualFiles(): Record<
  string,
  { name: string; kind: "md" | "code"; language: string; content: string }
> {
  return {
    "docs/nebula-render-architecture-review.md": {
      name: "nebula-render-architecture-review.md",
      kind: "md",
      language: "markdown",
      content: `# Nebula Engine 渲染管线架构评审报告

> 评审版本：**v2.5-rc1** · 负责 Worker：\`GPU-OPT\` / \`SHADER-QA\` · 状态：**核心指标全部达标**

## 1. 核心优化结论

通过将逐资源即时屏障替换为 **FrameGraph 批量屏障合并（Coalesced Barriers）**，并结合 **DrawIndirect 实例化合批**，在 4K / 120Hz 复杂城市场景中显著降低了 GPU 管线气泡与驱动提交开销：

| 评测维度 | 优化前 (v2.4) | 优化后 (v2.5-rc1) | 提升幅度 |
| --- | --- | --- | --- |
| 单帧 DrawCall 次数 | 1,840 | **214** | **-88.4%** |
| Frame P99 渲染耗时 | 11.8 ms | **6.2 ms** | **-47.5%** |
| Pipeline Barrier 次数 / 帧 | 68 | **14** | **-79.4%** |
| 着色器热重载耗时 | 420 ms | **34 ms** | **-91.9%** |

## 2. 管线拓扑结构

\`\`\`text
Scene Cull (Compute) ──▶ DrawIndirect Buffer ──▶ Coalesced Barrier
                                                       │
Shadow Cascades (4x) ──▶ G-Buffer Instanced PBR ───────┴──▶ ToneMap & Present
\`\`\`

## 3. 风险与后续动作

- **Vulkan / D3D12 同步验证**：Validation Layer 零警告通过，下一步合入 \`C-041\` 后触发 Nightly 回归。
- **显存常驻预算**：临时 RenderTarget 复用率提升至 91%，4K 显存峰值下降 148 MB。
`,
    },
    "prototypes/kite-canvas-interactive-preview.html": {
      name: "kite-canvas-interactive-preview.html",
      kind: "code",
      language: "html",
      content: `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <title>Kite Studio · 约束吸附与布尔运算交互原型</title>
    <style>
      :root { --bg: #16231f; --panel: #1d2c27; --accent: #d9ae3e; --ink: #f2f5f4; }
      body { margin: 0; font-family: system-ui, sans-serif; background: var(--bg); color: var(--ink); }
      .stage { display: grid; grid-template-columns: 240px 1fr; height: 100vh; }
      .sidebar { padding: 20px; background: var(--panel); border-right: 1px solid #2b3f38; }
      .canvas { position: relative; display: grid; place-items: center; }
      .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; background: var(--accent); color: #111816; font-weight: 700; font-size: 12px; }
    </style>
  </head>
  <body>
    <main class="stage">
      <aside class="sidebar">
        <span class="badge">Kite Studio v1.6.1</span>
        <h3>布尔运算模式</h3>
        <ul>
          <li>Union · 合并路径</li>
          <li>Subtract · 差集裁剪</li>
          <li>Intersect · 交集轮廓</li>
          <li>Snap Grid · 4px 智能吸附</li>
        </ul>
      </aside>
      <section class="canvas">
        <svg width="420" height="280" viewBox="0 0 420 280">
          <rect x="64" y="54" width="160" height="140" rx="20" fill="#2f7d63" fill-opacity="0.45" stroke="#6fe0bf" stroke-width="2" />
          <circle cx="246" cy="144" r="76" fill="#d9ae3e" fill-opacity="0.35" stroke="#f0c674" stroke-width="2" />
          <line x1="224" y1="20" x2="224" y2="260" stroke="#e27b58" stroke-dasharray="4 4" />
        </svg>
      </section>
    </main>
  </body>
</html>
`,
    },
    "reports/orbit-gateway-perf-benchmark.md": {
      name: "orbit-gateway-perf-benchmark.md",
      kind: "md",
      language: "markdown",
      content: `# Orbit Cloud 边缘网关零停机压测对比报告

> 测试节点：**Singapore-Edge-01 / Tokyo-Edge-02** · 并发模型：**12,000 RPS 持续 15 分钟**

## 压测对比汇总

| 指标 | 基线 (v1.9.1) | 灰度版本 (v1.9.2-canary) | 门禁要求 | 结论 |
| --- | --- | --- | --- | --- |
| P50 端到端延迟 | 4.8 ms | **3.9 ms** | ≤ 6.0 ms | PASS |
| P99 端到端延迟 | 16.2 ms | **11.4 ms** | ≤ 18.0 ms | PASS |
| 蓝绿切流期间 5xx | 0.012% | **0.000%** | ≤ 0.002% | PASS |
| 单 Pod 常驻内存 | 142 MB | **118 MB** | ≤ 160 MB | PASS |

## 建议

新加坡节点 20% 流量已稳定运行 45 分钟，零连接重置（TCP RST = 0），建议通过待拍板决策卡将灰度权重直接提升至 **100%** 并保留 15 分钟自动回滚快照。
`,
    },
  };
}

export interface ShowcaseDataset {
  now: number;
  snapshot: Record<string, unknown>;
  chatHistory: Record<string, Array<Record<string, unknown>>>;
  diffs: Record<string, ShowcaseDiffSpec>;
  commitToAgent: Record<string, string>;
  usage: Record<string, Record<string, unknown>>;
  auditEntries: AuditTraceEntry[];
  auditFinishedTurns: AgentTurnSummary[];
  virtualFiles: Record<
    string,
    { name: string; kind: "md" | "code"; language: string; content: string }
  >;
  remoteConfig: RemoteHostConfigDTO;
  remoteDevices: PairedDeviceDTO[];
  remotePeers: RemotePeerDTO[];
  fastshStatus: FastshStatus;
  mcpServers: ExternalMcpServerDTO[];
  bookmarks: Array<Record<string, unknown>>;
}

const SHOWCASE_MIN_MS = 60_000;
const SHOWCASE_HOUR_MS = 60 * SHOWCASE_MIN_MS;
const SHOWCASE_DAY_MS = 24 * SHOWCASE_HOUR_MS;

export function createShowcaseDataset(now = Date.now()): ShowcaseDataset {
  const min = SHOWCASE_MIN_MS;
  const hour = SHOWCASE_HOUR_MS;
  const day = SHOWCASE_DAY_MS;

  const botGroups = [
    { id: "grp-core", name: "核心引擎与基建", kind: "dev", collapsed: false, sortOrder: 0 },
    { id: "grp-apps", name: "跨端产品", kind: "dev", collapsed: false, sortOrder: 1 },
    { id: "grp-content", name: "内容与日常", kind: "daily", collapsed: false, sortOrder: 2 },
  ];

  const cliSupply = [
    {
      id: "antigravity",
      installed: true,
      ready: true,
      executablePath: "C:\\Users\\studio\\.local\\bin\\agy.exe",
      version: "0.42.1",
      defaultModelId: "gemini-4-neon",
      models: [
        {
          id: "gemini-4-neon",
          label: "Gemini 4 Neon",
          badge: "主力",
          thinkingLevels: ["low", "medium", "high"],
          contextWindows: ["200k", "1m"],
          supports1M: true,
          contextWindowTokens: 1_000_000,
        },
        {
          id: "gemini-4-carbon",
          label: "Gemini 4 Carbon",
          badge: "架构",
          thinkingLevels: ["medium", "high", "extra"],
          contextWindows: ["200k", "1m"],
          supports1M: true,
          contextWindowTokens: 1_000_000,
        },
        {
          id: "gemini-4-flash",
          label: "Gemini 4 Flash",
          badge: "极速",
          thinkingLevels: ["off", "low", "medium"],
          contextWindows: ["200k"],
          supports1M: false,
          contextWindowTokens: 200_000,
        },
      ],
    },
    {
      id: "codex",
      installed: true,
      ready: true,
      executablePath: "C:\\Users\\studio\\.local\\bin\\codex.exe",
      version: "0.28.4",
      defaultModelId: "gpt-5.4",
      models: [
        {
          id: "gpt-5.4",
          label: "GPT-5.4",
          badge: "代码",
          thinkingLevels: ["low", "medium", "high", "extra"],
          contextWindows: ["200k"],
          supports1M: false,
          contextWindowTokens: 200_000,
        },
        {
          id: "gpt-5.4-codex",
          label: "GPT-5.4 Codex",
          badge: "工程",
          thinkingLevels: ["low", "medium", "high", "extra"],
          contextWindows: ["200k"],
          supports1M: false,
          contextWindowTokens: 200_000,
        },
        {
          id: "gpt-5.4-mini",
          label: "GPT-5.4 Mini",
          badge: "轻量",
          thinkingLevels: ["off", "low", "medium"],
          contextWindows: ["200k"],
          supports1M: false,
          contextWindowTokens: 200_000,
        },
      ],
    },
    {
      id: "opencode",
      installed: true,
      ready: true,
      executablePath: "C:\\Users\\studio\\.local\\bin\\opencode.exe",
      version: "1.3.0",
      defaultModelId: "deepseek-r2",
      models: [
        {
          id: "deepseek-r2",
          label: "DeepSeek R2",
          badge: "推理",
          thinkingLevels: ["low", "medium", "high"],
          contextWindows: ["200k"],
          supports1M: false,
          contextWindowTokens: 200_000,
        },
        {
          id: "qwen3-coder",
          label: "Qwen3 Coder",
          badge: "编码",
          thinkingLevels: ["off", "low", "medium", "high"],
          contextWindows: ["200k"],
          supports1M: false,
          contextWindowTokens: 200_000,
        },
        {
          id: "glm-4.7",
          label: "GLM-4.7",
          badge: "均衡",
          thinkingLevels: ["off", "low", "medium"],
          contextWindows: ["200k"],
          supports1M: false,
          contextWindowTokens: 200_000,
        },
        {
          id: "kimi-k2.5",
          label: "Kimi K2.5",
          badge: "长文",
          thinkingLevels: ["low", "medium", "high"],
          contextWindows: ["200k"],
          supports1M: false,
          contextWindowTokens: 200_000,
        },
      ],
    },
    {
      id: "claude",
      installed: true,
      ready: true,
      executablePath: "C:\\Users\\studio\\.local\\bin\\claude.exe",
      version: "v2.1.12",
      defaultModelId: "claude-opus-4-6",
      models: [
        {
          id: "claude-opus-4-6",
          label: "Claude Opus 4.6",
          badge: "主力",
          thinkingLevels: ["low", "medium", "high", "extra"],
          contextWindows: ["200k", "1m"],
          supports1M: true,
          contextWindowTokens: 1_000_000,
        },
        {
          id: "claude-sonnet-4-6",
          label: "Claude Sonnet 4.6",
          badge: "均衡",
          thinkingLevels: ["low", "medium", "high"],
          contextWindows: ["200k", "1m"],
          supports1M: true,
          contextWindowTokens: 1_000_000,
        },
        {
          id: "claude-haiku-4-5",
          label: "Claude Haiku 4.5",
          badge: "极速",
          thinkingLevels: ["off", "low", "medium"],
          contextWindows: ["200k"],
          supports1M: false,
          contextWindowTokens: 200_000,
        },
      ],
    },
  ];

  const cliAccounts: Record<string, Array<Record<string, unknown>>> = {
    antigravity: [
      {
        id: "acct-agy-1",
        label: "Studio Ultra",
        accountEmail: "studio@example.com",
        planLabel: "Google AI Ultra",
        isActive: true,
        lastLoginAt: now - 3 * hour,
      },
    ],
    claude: [
      {
        id: "acct-claude-1",
        label: "Studio Max",
        accountEmail: "claude@example.com",
        planLabel: "Claude Max",
        isActive: true,
        lastLoginAt: now - 2 * hour,
      },
    ],
    codex: [
      {
        id: "acct-codex-1",
        label: "Eng Pro",
        accountEmail: "eng@example.com",
        planLabel: "ChatGPT Pro",
        isActive: true,
        lastLoginAt: now - 5 * hour,
      },
    ],
    opencode: [
      {
        id: "acct-opencode-1",
        label: "Local ACP",
        accountEmail: "studio@opencode.dev",
        planLabel: "OpenCode ACP",
        isActive: true,
        lastLoginAt: now - 4 * hour,
      },
    ],
  };

  const projects: Array<Record<string, unknown>> = [
    {
      id: SHOWCASE_PROJECT_IDS.nebula,
      handle: "nebula-engine",
      name: "Nebula Engine",
      rootPath: "D:/Workspace/nebula-engine",
      botKind: "dev",
      groupId: "grp-core",
      sortOrder: 0,
      pinned: true,
      pinnedAt: now - 10 * day,
      orchestratorCli: "antigravity",
      avatarId: "bot-01",
      logoUrl: SHOWCASE_PROJECT_LOGOS.nebula,
      modelConfig: {
        modelId: "gemini-4-neon",
        thinking: "high",
        context: "1m",
        fast: false,
        accentIndex: 0,
        enableWorktree: true,
        enableHeartbeat: true,
        enableMemoryDocs: true,
        logoMode: "auto",
      },
      costSpentUsd: 2.14,
      costBudgetUsd: 15,
      memoryVersion: 18,
      isGitRepo: true,
      hasPortablePackager: false,
      releaseChannels: ["sdk", "cli"],
      releaseProfiles: [
        {
          id: "sdk",
          name: "Rust / WebGPU SDK",
          description: "核心渲染引擎 Crate 与 WGSL 着色器包",
          mode: "script",
          kind: "public",
          settlesCards: true,
          paths: ["crates/**"],
        },
        {
          id: "cli",
          name: "Nebula CLI 工具链",
          description: "离线 Shader 编译与场景诊断 CLI",
          mode: "script",
          kind: "local",
          settlesCards: true,
          paths: ["cli/**"],
        },
      ],
      releaseSync: {
        headCommit: "8f3a10c",
        hasManifest: true,
        sniffAvailable: false,
        channels: [
          {
            id: "sdk",
            name: "Rust / WebGPU SDK",
            description: "核心渲染引擎 Crate",
            mode: "script",
            kind: "public",
            source: "declared",
            version: "2.4.0",
            lastReleaseCode: "R-014",
            lastReleaseCommit: "8f3a10c",
            lastReleasedAt: now - 30 * hour,
            behindCards: 0,
            behindCommits: 0,
            untrackedAffectingCommits: 0,
            state: "synced",
          },
          {
            id: "cli",
            name: "Nebula CLI 工具链",
            description: "离线 Shader 编译 CLI",
            mode: "script",
            kind: "local",
            source: "declared",
            version: "2.4.0",
            lastReleaseCode: "R-014",
            lastReleaseCommit: "8f3a10c",
            lastReleasedAt: now - 30 * hour,
            behindCards: 0,
            behindCommits: 0,
            untrackedAffectingCommits: 0,
            state: "synced",
          },
        ],
      },
      subAgents: [
        {
          id: SHOWCASE_AGENT_IDS.nebulaGpu,
          handle: "gpu-opt",
          code: "GPU-OPT",
          taskTitle: "优化 WebGPU 实例化渲染管线与 FrameGraph 屏障合并",
          taskSummary: "合并 FrameGraph 管线屏障并落地 DrawIndirect 实例化批处理，P99 帧时降至 6.2ms",
          branch: "wt/nebula-gpu-framegraph",
          worktreePath: "D:/Workspace/nebula-engine/.worktrees/wt-gpu-opt",
          portOffset: 10100,
          isolationMode: "worktree",
          cliDriver: "antigravity",
          modelId: "gemini-4-neon",
          thinking: "high",
          context: "1m",
          fastMode: false,
          status: "running",
          contextTokens: 78_400,
          contextWindow: 1_000_000,
          diffAdd: 246,
          diffDel: 74,
          verifyPassed: true,
          allowedPaths: ["crates/nebula-render/**"],
          checklist: [
            { id: "chk-n1", title: "重构 FrameGraph 资源状态追踪器", status: "done", updatedAt: now - 45 * min },
            { id: "chk-n2", title: "实现 DrawIndirect 实例化合批管线", status: "done", updatedAt: now - 18 * min },
            { id: "chk-n3", title: "验证 Vulkan & D3D12 屏障同步无竞争", status: "running", updatedAt: now - 3 * min },
          ],
          createdAt: now - 95 * min,
          updatedAt: now - 2 * min,
        },
        {
          id: SHOWCASE_AGENT_IDS.nebulaShader,
          handle: "shader-qa",
          code: "SHADER-QA",
          taskTitle: "统一 PBR 阴影级联采样与热重载缓存",
          taskSummary: "修复远裁剪面级联分裂精度，着色器局部失效热重载提速至 34ms",
          branch: "wt/nebula-pbr-cascades",
          worktreePath: "D:/Workspace/nebula-engine/.worktrees/wt-shader-qa",
          portOffset: 10200,
          isolationMode: "worktree",
          cliDriver: "codex",
          modelId: "gpt-5.4",
          thinking: "high",
          context: "200k",
          fastMode: false,
          status: "review",
          contextTokens: 54_200,
          contextWindow: 200_000,
          diffAdd: 184,
          diffDel: 62,
          verifyPassed: true,
          verifyDurationMs: 14_800,
          allowedPaths: ["crates/nebula-render/**"],
          checklist: [
            { id: "chk-ns1", title: "修复对数/线性混合级联边界保护", status: "review", updatedAt: now - 36 * min },
            { id: "chk-ns2", title: "实现按模块哈希的局部着色器缓存失效", status: "review", updatedAt: now - 22 * min },
            { id: "chk-ns3", title: "跑通 4K 渲染回归测试与快照比对", status: "review", updatedAt: now - 12 * min },
          ],
          createdAt: now - 140 * min,
          updatedAt: now - 11 * min,
        },
      ],
    },
    {
      id: SHOWCASE_PROJECT_IDS.orbit,
      handle: "orbit-cloud",
      name: "Orbit Cloud",
      rootPath: "D:/Workspace/orbit-cloud",
      botKind: "dev",
      groupId: "grp-core",
      sortOrder: 1,
      pinned: true,
      pinnedAt: now - 8 * day,
      orchestratorCli: "antigravity",
      avatarId: "bot-03",
      logoUrl: SHOWCASE_PROJECT_LOGOS.orbit,
      modelConfig: {
        modelId: "gemini-4-carbon",
        thinking: "high",
        context: "1m",
        fast: false,
        accentIndex: 1,
        enableWorktree: true,
        enableHeartbeat: true,
        enableMemoryDocs: true,
        logoMode: "auto",
      },
      costSpentUsd: 1.48,
      costBudgetUsd: 12,
      memoryVersion: 14,
      isGitRepo: true,
      releaseChannels: ["edge-gateway"],
      releaseProfiles: [
        {
          id: "edge-gateway",
          name: "Edge Gateway 镜像",
          description: "全球边缘节点 Helm Chart 与容器镜像",
          mode: "script",
          kind: "public",
          settlesCards: true,
          paths: ["services/gateway/**", "deploy/**"],
        },
      ],
      releaseSync: {
        headCommit: "4c9b2e1",
        hasManifest: true,
        sniffAvailable: false,
        channels: [
          {
            id: "edge-gateway",
            name: "Edge Gateway 镜像",
            description: "边缘网关容器镜像",
            mode: "script",
            kind: "public",
            source: "declared",
            version: "1.9.2",
            lastReleaseCode: "R-009",
            lastReleaseCommit: "4c9b2e1",
            lastReleasedAt: now - 42 * hour,
            behindCards: 0,
            behindCommits: 0,
            untrackedAffectingCommits: 0,
            state: "synced",
          },
        ],
      },
      subAgents: [
        {
          id: SHOWCASE_AGENT_IDS.orbitRollout,
          handle: "gw-ops",
          code: "GW-OPS",
          taskTitle: "实现零停机蓝绿切换与边缘限流器熔断",
          taskSummary: "原子权重切换 + 120s SLO 自动熔断，新加坡节点 20% 灰度压测零 5xx",
          branch: "wt/orbit-zero-downtime-canary",
          worktreePath: "D:/Workspace/orbit-cloud/.worktrees/wt-gw-ops",
          portOffset: 10300,
          isolationMode: "worktree",
          cliDriver: "antigravity",
          modelId: "gemini-4-carbon",
          thinking: "high",
          context: "1m",
          fastMode: false,
          status: "running",
          contextTokens: 92_100,
          contextWindow: 1_000_000,
          diffAdd: 198,
          diffDel: 41,
          verifyPassed: true,
          allowedPaths: ["services/gateway/**", "deploy/**"],
          checklist: [
            { id: "chk-o1", title: "落地原子权重切换与自动快照", status: "done", updatedAt: now - 52 * min },
            { id: "chk-o2", title: "新加坡节点 20% 流量 12k RPS 压测", status: "running", updatedAt: now - 6 * min },
            { id: "chk-o3", title: "等待决策拍板后切换 100% 流量", status: "pending", updatedAt: now - 6 * min },
          ],
          createdAt: now - 110 * min,
          updatedAt: now - 4 * min,
        },
      ],
    },
    {
      id: SHOWCASE_PROJECT_IDS.kite,
      handle: "kite-studio",
      name: "Kite Studio",
      rootPath: "D:/Workspace/kite-studio",
      botKind: "dev",
      groupId: "grp-apps",
      sortOrder: 0,
      pinned: false,
      orchestratorCli: "antigravity",
      avatarId: "bot-05",
      logoUrl: SHOWCASE_PROJECT_LOGOS.kite,
      modelConfig: {
        modelId: "gemini-4-neon",
        thinking: "medium",
        context: "200k",
        fast: false,
        accentIndex: 2,
        enableWorktree: true,
        enableHeartbeat: false,
        enableMemoryDocs: true,
        logoMode: "auto",
      },
      costSpentUsd: 0.72,
      costBudgetUsd: 10,
      memoryVersion: 11,
      isGitRepo: true,
      releaseChannels: ["desktop", "web", "preview"],
      releaseProfiles: [
        {
          id: "desktop",
          name: "桌面端安装包",
          description: "Windows / macOS 原生设计器",
          mode: "script",
          kind: "public",
          settlesCards: true,
          paths: ["apps/desktop/**", "packages/canvas-core/**"],
        },
        {
          id: "web",
          name: "Web 协作画布",
          description: "浏览器实时协同预览端",
          mode: "script",
          kind: "public",
          settlesCards: true,
          paths: ["apps/web/**", "packages/canvas-core/**"],
        },
        {
          id: "preview",
          name: "DEV 预览构建",
          description: "内部试玩与设计走查包",
          mode: "script",
          kind: "preview",
          settlesCards: false,
        },
      ],
      releaseSync: {
        headCommit: "c71e8a4",
        hasManifest: true,
        sniffAvailable: false,
        channels: [
          {
            id: "desktop",
            name: "桌面端安装包",
            description: "Windows / macOS 原生设计器",
            mode: "script",
            kind: "public",
            source: "declared",
            version: "1.6.0",
            lastReleaseCode: "R-006",
            lastReleaseCommit: "a21d09f",
            lastReleasedAt: now - 3 * day,
            behindCards: 1,
            behindCommits: 3,
            untrackedAffectingCommits: 0,
            state: "behind",
          },
          {
            id: "web",
            name: "Web 协作画布",
            description: "浏览器实时协同预览端",
            mode: "script",
            kind: "public",
            source: "declared",
            version: "1.6.0",
            lastReleaseCode: "R-006",
            lastReleaseCommit: "a21d09f",
            lastReleasedAt: now - 3 * day,
            behindCards: 1,
            behindCommits: 3,
            untrackedAffectingCommits: 0,
            state: "behind",
          },
        ],
      },
      subAgents: [
        {
          id: SHOWCASE_AGENT_IDS.kiteCanvas,
          handle: "canvas-fe",
          code: "CANVAS-FE",
          taskTitle: "矢量布尔运算与约束吸附引擎重构",
          taskSummary: "包围盒早退优化与 4px 智能吸附求解已合入主分支，待发布双端",
          branch: "wt/kite-boolean-snap",
          worktreePath: "D:/Workspace/kite-studio/.worktrees/wt-canvas-fe",
          portOffset: 10400,
          isolationMode: "worktree",
          cliDriver: "antigravity",
          modelId: "gemini-4-neon",
          thinking: "medium",
          context: "200k",
          fastMode: false,
          status: "waiting",
          merged: false,
          contextTokens: 41_600,
          contextWindow: 200_000,
          diffAdd: 312,
          diffDel: 118,
          verifyPassed: true,
          allowedPaths: ["packages/canvas-core/**"],
          checklist: [
            { id: "chk-k1", title: "Bezier 布尔并集与包围盒早退剪枝", status: "done", updatedAt: now - 3 * hour },
            { id: "chk-k2", title: "4px 约束吸附导轨求解器重构", status: "done", updatedAt: now - 2 * hour },
          ],
          createdAt: now - 5 * hour,
          updatedAt: now - 90 * min,
        },
      ],
    },
    {
      id: SHOWCASE_PROJECT_IDS.pulse,
      handle: "pulse-mobile",
      name: "Pulse Mobile",
      rootPath: "D:/Workspace/pulse-mobile",
      botKind: "dev",
      groupId: "grp-apps",
      sortOrder: 1,
      pinned: false,
      orchestratorCli: "codex",
      avatarId: "bot-08",
      logoUrl: SHOWCASE_PROJECT_LOGOS.pulse,
      modelConfig: {
        modelId: "gpt-5.4",
        thinking: "medium",
        context: "200k",
        fast: false,
        accentIndex: 3,
        enableWorktree: true,
        enableHeartbeat: false,
        enableMemoryDocs: true,
        logoMode: "auto",
      },
      costSpentUsd: 0.36,
      costBudgetUsd: 10,
      memoryVersion: 9,
      isGitRepo: true,
      releaseChannels: ["ios", "android"],
      releaseProfiles: [
        {
          id: "ios",
          name: "iOS App Store",
          description: "TestFlight 与 App Store 正式包",
          mode: "agent",
          kind: "public",
          settlesCards: true,
          paths: ["apps/mobile/ios/**", "apps/mobile/src/**"],
        },
        {
          id: "android",
          name: "Android APK",
          description: "Google Play 与直装签名包",
          mode: "script",
          kind: "public",
          settlesCards: true,
          paths: ["apps/mobile/android/**", "apps/mobile/src/**"],
        },
      ],
      releaseSync: {
        headCommit: "f93c71b",
        hasManifest: true,
        sniffAvailable: false,
        channels: [
          {
            id: "ios",
            name: "iOS App Store",
            description: "TestFlight 与正式包",
            mode: "agent",
            kind: "public",
            source: "declared",
            version: "3.2.0",
            lastReleaseCode: "R-011",
            lastReleaseCommit: "e17f44a",
            lastReleasedAt: now - 4 * day,
            behindCards: 2,
            behindCommits: 5,
            untrackedAffectingCommits: 0,
            state: "behind",
          },
          {
            id: "android",
            name: "Android APK",
            description: "签名安装包",
            mode: "script",
            kind: "public",
            source: "declared",
            version: "3.2.0",
            lastReleaseCode: "R-011",
            lastReleaseCommit: "e17f44a",
            lastReleasedAt: now - 4 * day,
            behindCards: 2,
            behindCommits: 5,
            untrackedAffectingCommits: 0,
            state: "behind",
          },
        ],
      },
      subAgents: [
        {
          id: SHOWCASE_AGENT_IDS.pulseSync,
          handle: "mobile-fe",
          code: "MOBILE-FE",
          taskTitle: "离线同步队列与 iOS/Android 推送冷启动优化",
          taskSummary: "批量幂等队列与 NotificationService 快捷角标已合入，待发 iOS & Android 双端",
          branch: "wt/pulse-offline-push",
          worktreePath: "D:/Workspace/pulse-mobile/.worktrees/wt-mobile-fe",
          portOffset: 10500,
          isolationMode: "worktree",
          cliDriver: "codex",
          modelId: "gpt-5.4",
          thinking: "medium",
          context: "200k",
          fastMode: false,
          status: "ok",
          merged: true,
          contextTokens: 32_800,
          contextWindow: 200_000,
          diffAdd: 224,
          diffDel: 59,
          verifyPassed: true,
          allowedPaths: ["apps/mobile/**"],
          checklist: [
            { id: "chk-p1", title: "离线同步队列幂等批量重试", status: "done", updatedAt: now - 4 * hour },
            { id: "chk-p2", title: "iOS / Android 推送冷启动路径精简", status: "done", updatedAt: now - 3 * hour },
          ],
          createdAt: now - 6 * hour,
          updatedAt: now - 3 * hour,
        },
      ],
    },
    {
      id: SHOWCASE_PROJECT_IDS.atlas,
      handle: "atlas-docs",
      name: "Atlas Docs",
      rootPath: "D:/Workspace/atlas-docs",
      botKind: "dev",
      groupId: "grp-content",
      sortOrder: 0,
      pinned: false,
      orchestratorCli: "antigravity",
      avatarId: "bot-11",
      logoUrl: SHOWCASE_PROJECT_LOGOS.atlas,
      modelConfig: {
        modelId: "gemini-4-flash",
        thinking: "low",
        context: "200k",
        fast: true,
        accentIndex: 4,
        enableWorktree: true,
        enableHeartbeat: false,
        enableMemoryDocs: true,
        logoMode: "auto",
      },
      costSpentUsd: 0.11,
      costBudgetUsd: 5,
      memoryVersion: 6,
      isGitRepo: true,
      releaseChannels: ["web"],
      releaseProfiles: [
        {
          id: "web",
          name: "文档站线上部署",
          description: "静态站点与全文检索索引发布",
          mode: "script",
          kind: "public",
          settlesCards: true,
          paths: ["docs/**", "src/**"],
        },
      ],
      releaseSync: {
        headCommit: "7b5c912",
        hasManifest: true,
        sniffAvailable: false,
        channels: [
          {
            id: "web",
            name: "文档站线上部署",
            description: "静态站点与检索索引",
            mode: "script",
            kind: "public",
            source: "declared",
            version: "2.1.4",
            lastReleaseCode: "R-018",
            lastReleaseCommit: "7b5c912",
            lastReleasedAt: now - 28 * hour,
            behindCards: 0,
            behindCommits: 0,
            untrackedAffectingCommits: 0,
            state: "synced",
          },
        ],
      },
      subAgents: [
        {
          id: SHOWCASE_AGENT_IDS.atlasSearch,
          handle: "docs-eng",
          code: "DOCS-ENG",
          taskTitle: "多语言全文检索索引与 OpenAPI 自动生成",
          taskSummary: "Orama 词干分词索引构建完成，线上 v2.1.4 已同步",
          branch: "wt/atlas-orama-search",
          worktreePath: "D:/Workspace/atlas-docs/.worktrees/wt-docs-eng",
          portOffset: 10600,
          isolationMode: "worktree",
          cliDriver: "antigravity",
          modelId: "gemini-4-flash",
          thinking: "low",
          context: "200k",
          fastMode: true,
          status: "waiting",
          contextTokens: 18_500,
          contextWindow: 200_000,
          diffAdd: 92,
          diffDel: 18,
          verifyPassed: true,
          allowedPaths: ["src/**", "docs/**"],
          checklist: [
            { id: "chk-a1", title: "构建中英文双语 Orama 倒排索引", status: "done", updatedAt: now - 29 * hour },
          ],
          createdAt: now - 32 * hour,
          updatedAt: now - 28 * hour,
        },
      ],
    },
    {
      id: SHOWCASE_PROJECT_IDS.craft,
      handle: "craft-notes",
      name: "Craft Notes",
      rootPath: "D:/Workspace/craft-notes",
      botKind: "daily",
      groupId: "grp-content",
      sortOrder: 1,
      pinned: false,
      orchestratorCli: "antigravity",
      avatarId: "bot-14",
      logoUrl: SHOWCASE_PROJECT_LOGOS.craft,
      modelConfig: {
        modelId: "gemini-4-neon",
        thinking: "low",
        context: "200k",
        fast: false,
        accentIndex: 5,
        enableWorktree: false,
        enableHeartbeat: false,
        enableMemoryDocs: true,
        logoMode: "auto",
      },
      costSpentUsd: 0.05,
      costBudgetUsd: 5,
      memoryVersion: 4,
      isGitRepo: false,
      releaseChannels: [],
      releaseProfiles: [],
      subAgents: [
        {
          id: SHOWCASE_AGENT_IDS.craftEditor,
          handle: "editor",
          code: "EDITOR",
          agentRole: "companion",
          bypassOrchestrator: true,
          taskTitle: "产品发布周刊与设计方法论长文润色",
          taskSummary: "第 42 期产品设计周刊初稿与配图提纲已整理完成",
          branch: "direct",
          portOffset: 0,
          isolationMode: "direct",
          cliDriver: "antigravity",
          modelId: "gemini-4-neon",
          thinking: "low",
          context: "200k",
          fastMode: false,
          status: "waiting",
          contextTokens: 14_200,
          contextWindow: 200_000,
          diffAdd: 0,
          diffDel: 0,
          allowedPaths: ["**"],
          checklist: [],
          createdAt: now - 2 * day,
          updatedAt: now - 4 * hour,
        },
      ],
    },
  ];

  // 3 active round cards + 3 pending-release cards + 4 archived routine cards
  const taskCards: TaskCardRecord[] = [
    {
      id: "tc-nebula-042",
      projectId: SHOWCASE_PROJECT_IDS.nebula,
      seq: 42,
      code: "C-042",
      subAgentId: SHOWCASE_AGENT_IDS.nebulaGpu,
      workerCode: "GPU-OPT",
      fromCardId: null,
      releaseId: null,
      kind: "code",
      title: "优化 WebGPU 实例化渲染管线与 FrameGraph 屏障合并",
      goalSummary: "将单帧 Pipeline Barrier 由 68 次合并至 14 次，并落地 DrawIndirect 实例化批处理",
      items: [
        {
          id: "chk-n1",
          title: "重构 FrameGraph 资源状态追踪器",
          checked: true,
          updatedAt: now - 45 * min,
        },
        {
          id: "chk-n2",
          title: "实现 DrawIndirect 实例化合批管线",
          checked: true,
          updatedAt: now - 18 * min,
        },
        {
          id: "chk-n3",
          title: "验证 Vulkan & D3D12 屏障同步无竞争",
          checked: false,
          updatedAt: now - 3 * min,
        },
      ],
      feedbackMd: null,
      status: "running",
      livePhase: "coding",
      liveSummary: "已完成 DrawIndirect 批处理合批，正在校验 Vulkan/D3D12 屏障依赖",
      baseCommit: "8f3a10c",
      headCommit: "d41e9a2",
      cardBaseCommit: "8f3a10c",
      commits: ["d41e9a2"],
      mergedCommit: null,
      diffAdd: 246,
      diffDel: 74,
      cardDiffAdd: 246,
      cardDiffDel: 74,
      changedFiles: [
        "crates/nebula-render/src/frame_graph.rs",
        "crates/nebula-render/src/shaders/instanced_pbr.wgsl",
      ],
      verifyPassed: null,
      affectedChannels: ["sdk"],
      releasedChannels: [],
      branch: "wt/nebula-gpu-framegraph",
      isolationMode: "worktree",
      cliDriver: "antigravity",
      modelId: "gemini-4-neon",
      thinking: "high",
      createdAt: now - 95 * min,
      updatedAt: now - 2 * min,
      mergedAt: null,
      releasedAt: null,
      archivedAt: null,
    },
    {
      id: "tc-nebula-041",
      projectId: SHOWCASE_PROJECT_IDS.nebula,
      seq: 41,
      code: "C-041",
      subAgentId: SHOWCASE_AGENT_IDS.nebulaShader,
      workerCode: "SHADER-QA",
      fromCardId: null,
      releaseId: null,
      kind: "code",
      title: "统一 PBR 阴影级联采样与热重载缓存",
      goalSummary: "保护近/远裁剪面级联分裂并按模块依赖哈希局部失效着色器缓存",
      items: [
        {
          id: "chk-ns1",
          title: "修复对数/线性混合级联边界保护",
          checked: true,
          updatedAt: now - 36 * min,
        },
        {
          id: "chk-ns2",
          title: "实现按模块哈希的局部着色器缓存失效",
          checked: true,
          updatedAt: now - 22 * min,
        },
        {
          id: "chk-ns3",
          title: "跑通 4K 渲染回归测试与快照比对",
          checked: true,
          updatedAt: now - 12 * min,
        },
      ],
      feedbackMd:
        "- 完成 PBR 阴影级联近/远裁剪面保护与按模块哈希的局部缓存失效\n- 热重载耗时由 420ms 降至 34ms，16 组 4K 离屏回归验证全绿",
      status: "review",
      livePhase: "testing",
      liveSummary: "已提交交付并跑通 4K 离屏快照校验，等待合入验收",
      baseCommit: "8f3a10c",
      headCommit: "b72c4e8",
      cardBaseCommit: "8f3a10c",
      commits: ["b72c4e8"],
      mergedCommit: null,
      diffAdd: 184,
      diffDel: 62,
      cardDiffAdd: 184,
      cardDiffDel: 62,
      changedFiles: [
        "crates/nebula-render/src/cascade_shadow.rs",
        "crates/nebula-render/src/shader_cache.rs",
      ],
      verifyPassed: true,
      affectedChannels: ["sdk"],
      releasedChannels: [],
      branch: "wt/nebula-pbr-cascades",
      isolationMode: "worktree",
      cliDriver: "codex",
      modelId: "gpt-5.4",
      thinking: "high",
      createdAt: now - 140 * min,
      updatedAt: now - 11 * min,
      mergedAt: null,
      releasedAt: null,
      archivedAt: null,
    },
    {
      id: "tc-orbit-028",
      projectId: SHOWCASE_PROJECT_IDS.orbit,
      seq: 28,
      code: "C-028",
      subAgentId: SHOWCASE_AGENT_IDS.orbitRollout,
      workerCode: "GW-OPS",
      fromCardId: null,
      releaseId: null,
      kind: "code",
      title: "实现零停机蓝绿切换与边缘限流器熔断",
      goalSummary: "原子化灰度权重切换并接入 120s SLO 自动回滚保护",
      items: [
        {
          id: "chk-o1",
          title: "落地原子权重切换与自动快照",
          checked: true,
          updatedAt: now - 52 * min,
        },
        {
          id: "chk-o2",
          title: "新加坡节点 20% 流量 12k RPS 压测",
          checked: true,
          updatedAt: now - 6 * min,
        },
        {
          id: "chk-o3",
          title: "等待决策拍板后切换 100% 流量",
          checked: false,
          updatedAt: now - 6 * min,
        },
      ],
      feedbackMd: null,
      status: "running",
      livePhase: "testing",
      liveSummary: "灰度权重 20% 流量压测通过，P99 延迟稳定在 11.4ms",
      baseCommit: "4c9b2e1",
      headCommit: "9e1a6b3",
      cardBaseCommit: "4c9b2e1",
      commits: ["9e1a6b3"],
      mergedCommit: null,
      diffAdd: 198,
      diffDel: 41,
      cardDiffAdd: 198,
      cardDiffDel: 41,
      changedFiles: [
        "services/gateway/src/rollout_controller.ts",
        "deploy/helm/orbit-gateway/values.yaml",
      ],
      verifyPassed: true,
      affectedChannels: ["edge-gateway"],
      releasedChannels: [],
      branch: "wt/orbit-zero-downtime-canary",
      isolationMode: "worktree",
      cliDriver: "antigravity",
      modelId: "gemini-4-carbon",
      thinking: "high",
      createdAt: now - 110 * min,
      updatedAt: now - 4 * min,
      mergedAt: null,
      releasedAt: null,
      archivedAt: null,
    },
    // Pending Release cards (Kite Studio + Pulse Mobile)
    {
      id: "tc-kite-019",
      projectId: SHOWCASE_PROJECT_IDS.kite,
      seq: 19,
      code: "C-019",
      subAgentId: SHOWCASE_AGENT_IDS.kiteCanvas,
      workerCode: "CANVAS-FE",
      fromCardId: null,
      releaseId: null,
      kind: "code",
      title: "矢量布尔运算与 4px 智能约束吸附重构",
      goalSummary: "引入包围盒早退剪枝与自适应曲线细分容差，复杂画板拖拽稳定 120FPS",
      items: [
        { id: "chk-k1", title: "Bezier 布尔并集与包围盒早退剪枝", checked: true, updatedAt: now - 3 * hour },
        { id: "chk-k2", title: "4px 约束吸附导轨求解器重构", checked: true, updatedAt: now - 2 * hour },
      ],
      feedbackMd: "矢量布尔引擎与吸附求解重构已合入主分支，准备打包 Desktop + Web v1.6.1。",
      status: "merged_unreleased",
      baseCommit: "a21d09f",
      headCommit: "c71e8a4",
      cardBaseCommit: "a21d09f",
      commits: ["c71e8a4"],
      mergedCommit: "c71e8a4",
      diffAdd: 312,
      diffDel: 118,
      cardDiffAdd: 312,
      cardDiffDel: 118,
      changedFiles: [
        "packages/canvas-core/src/boolean_ops.ts",
        "packages/canvas-core/src/snap_grid.ts",
      ],
      verifyPassed: true,
      affectedChannels: ["desktop", "web"],
      releasedChannels: [],
      branch: "wt/kite-boolean-snap",
      isolationMode: "worktree",
      cliDriver: "antigravity",
      modelId: "gemini-4-neon",
      thinking: "medium",
      createdAt: now - 5 * hour,
      updatedAt: now - 90 * min,
      mergedAt: now - 90 * min,
      releasedAt: null,
      archivedAt: null,
    },
    {
      id: "tc-pulse-034",
      projectId: SHOWCASE_PROJECT_IDS.pulse,
      seq: 34,
      code: "C-034",
      subAgentId: SHOWCASE_AGENT_IDS.pulseSync,
      workerCode: "MOBILE-FE",
      fromCardId: null,
      releaseId: null,
      kind: "code",
      title: "离线同步队列幂等批量重试与指数退避",
      goalSummary: "弱网环境自动合并 24 条变更批量提交，零重复写入",
      items: [
        { id: "chk-p1", title: "离线队列幂等批次发送与失败回滚", checked: true, updatedAt: now - 4 * hour },
      ],
      feedbackMd: "批量幂等队列单测与弱网回放全绿，已合入集成主干。",
      status: "merged_unreleased",
      baseCommit: "e17f44a",
      headCommit: "d82a10e",
      cardBaseCommit: "e17f44a",
      commits: ["d82a10e"],
      mergedCommit: "d82a10e",
      diffAdd: 148,
      diffDel: 41,
      cardDiffAdd: 148,
      cardDiffDel: 41,
      changedFiles: ["apps/mobile/src/sync/offlineQueue.ts"],
      verifyPassed: true,
      affectedChannels: ["ios", "android"],
      releasedChannels: [],
      branch: "wt/pulse-offline-push",
      isolationMode: "worktree",
      cliDriver: "codex",
      modelId: "gpt-5.4",
      thinking: "medium",
      createdAt: now - 6 * hour,
      updatedAt: now - 3 * hour,
      mergedAt: now - 3 * hour,
      releasedAt: null,
      archivedAt: null,
    },
    {
      id: "tc-pulse-035",
      projectId: SHOWCASE_PROJECT_IDS.pulse,
      seq: 35,
      code: "C-035",
      subAgentId: SHOWCASE_AGENT_IDS.pulseSync,
      workerCode: "MOBILE-FE",
      fromCardId: "tc-pulse-034",
      releaseId: null,
      kind: "code",
      title: "iOS / Android 推送冷启动首屏耗时优化",
      goalSummary: "快捷缓存角标与延迟初始化非核心 SDK，冷启动缩短 340ms",
      items: [
        { id: "chk-p2", title: "iOS NotificationService 快速路径角标读取", checked: true, updatedAt: now - 2 * hour },
      ],
      feedbackMd: "双端冷启动 P90 降至 610ms，待打包 v3.2.1 提审。",
      status: "merged_unreleased",
      baseCommit: "d82a10e",
      headCommit: "f93c71b",
      cardBaseCommit: "d82a10e",
      commits: ["f93c71b"],
      mergedCommit: "f93c71b",
      diffAdd: 76,
      diffDel: 18,
      cardDiffAdd: 76,
      cardDiffDel: 18,
      changedFiles: ["apps/mobile/ios/PulsePushService.swift"],
      verifyPassed: true,
      affectedChannels: ["ios", "android"],
      releasedChannels: [],
      branch: "wt/pulse-offline-push",
      isolationMode: "worktree",
      cliDriver: "codex",
      modelId: "gpt-5.4",
      thinking: "medium",
      createdAt: now - 3 * hour,
      updatedAt: now - 2 * hour,
      mergedAt: now - 2 * hour,
      releasedAt: null,
      archivedAt: null,
    },
    // Archived routine / docs / daily cards in Historical Archive
    {
      id: "tc-nebula-039",
      projectId: SHOWCASE_PROJECT_IDS.nebula,
      seq: 39,
      code: "C-039",
      subAgentId: SHOWCASE_AGENT_IDS.nebulaGpu,
      workerCode: "GPU-OPT",
      fromCardId: null,
      releaseId: null,
      kind: "non_code",
      title: "补充 WebGPU RenderPass 内存生命周期规范与避坑指南",
      goalSummary: "沉淀 RenderTarget 复用约定与屏障调试工具用法",
      items: [],
      feedbackMd: "已更新 docs/render-pass-lifecycle.md 并校验示例代码。",
      status: "archived",
      baseCommit: "7a1c02b",
      headCommit: "802f9d1",
      commits: ["802f9d1"],
      mergedCommit: "802f9d1",
      diffAdd: 118,
      diffDel: 12,
      changedFiles: ["docs/render-pass-lifecycle.md"],
      verifyPassed: true,
      affectedChannels: [],
      releasedChannels: [],
      createdAt: now - 26 * hour,
      updatedAt: now - 25 * hour,
      mergedAt: now - 25 * hour,
      releasedAt: null,
      archivedAt: now - 25 * hour,
    },
    {
      id: "tc-atlas-022",
      projectId: SHOWCASE_PROJECT_IDS.atlas,
      seq: 22,
      code: "C-022",
      subAgentId: SHOWCASE_AGENT_IDS.atlasSearch,
      workerCode: "DOCS-ENG",
      fromCardId: null,
      releaseId: null,
      kind: "non_code",
      title: "补齐中英文 OpenAPI 3.1 鉴权示例与错误码速查表",
      goalSummary: "统一双语 SDK 快速上手章节",
      items: [],
      feedbackMd: "双语文档链接校验 0 断链，已归档。",
      status: "archived",
      baseCommit: "6a4d22e",
      headCommit: "7b5c912",
      commits: ["7b5c912"],
      mergedCommit: "7b5c912",
      diffAdd: 92,
      diffDel: 18,
      changedFiles: ["src/search/oramaIndex.ts", "docs/api-errors.md"],
      verifyPassed: true,
      affectedChannels: [],
      releasedChannels: [],
      createdAt: now - 34 * hour,
      updatedAt: now - 31 * hour,
      mergedAt: now - 31 * hour,
      releasedAt: null,
      archivedAt: now - 31 * hour,
    },
    {
      id: "tc-craft-012",
      projectId: SHOWCASE_PROJECT_IDS.craft,
      seq: 12,
      code: "C-012",
      subAgentId: SHOWCASE_AGENT_IDS.craftEditor,
      workerCode: "EDITOR",
      fromCardId: null,
      releaseId: null,
      kind: "non_code",
      title: "Q4 设计系统演进专栏终稿定稿与双语摘要",
      goalSummary: "整理自然撞色主题与低噪信息密度方法论文章",
      items: [],
      feedbackMd: "终稿 4,200 字及双语导语已定稿归档。",
      status: "archived",
      baseCommit: null,
      headCommit: null,
      commits: [],
      mergedCommit: null,
      diffAdd: 0,
      diffDel: 0,
      changedFiles: [],
      verifyPassed: true,
      affectedChannels: [],
      releasedChannels: [],
      createdAt: now - 52 * hour,
      updatedAt: now - 48 * hour,
      mergedAt: null,
      releasedAt: null,
      archivedAt: now - 48 * hour,
    },
  ];

  // Historical archived R-xxx releases (archivedAt set so they populate Historical Archive cleanly)
  const releases: ReleaseRecord[] = [
    {
      id: "rel-atlas-018",
      projectId: SHOWCASE_PROJECT_IDS.atlas,
      seq: 18,
      code: "R-018",
      status: "released",
      profileId: "web",
      profileName: "文档站线上部署",
      profileMode: "script",
      profileKind: "public",
      settlesCards: true,
      version: "2.1.4",
      settlementKind: "build",
      recordedBy: "anna",
      targetCommit: "7b5c912",
      prevReleaseCommit: "6a4d22e",
      channels: ["web"],
      cardIds: ["tc-atlas-022"],
      untrackedCommits: [],
      summaryMd: "上线 Orama 中英文全文检索索引，首屏检索响应降至 12ms。",
      artifacts: [],
      errorMessage: null,
      createdAt: now - 28 * hour,
      updatedAt: now - 28 * hour,
      releasedAt: now - 28 * hour,
      archivedAt: now - 27 * hour,
    },
    {
      id: "rel-nebula-014",
      projectId: SHOWCASE_PROJECT_IDS.nebula,
      seq: 14,
      code: "R-014",
      status: "released",
      profileId: "sdk",
      profileName: "Rust / WebGPU SDK",
      profileMode: "script",
      profileKind: "public",
      settlesCards: true,
      version: "2.4.0",
      settlementKind: "build",
      recordedBy: "anna",
      targetCommit: "8f3a10c",
      prevReleaseCommit: "5d1e8b0",
      channels: ["sdk", "cli"],
      cardIds: [],
      untrackedCommits: [],
      summaryMd: "发布 v2.4.0 稳定版：支持多线程命令录制与 WGSL 校验管线。",
      artifacts: [],
      errorMessage: null,
      createdAt: now - 30 * hour,
      updatedAt: now - 30 * hour,
      releasedAt: now - 30 * hour,
      archivedAt: now - 29 * hour,
    },
    {
      id: "rel-orbit-009",
      projectId: SHOWCASE_PROJECT_IDS.orbit,
      seq: 9,
      code: "R-009",
      status: "released",
      profileId: "edge-gateway",
      profileName: "Edge Gateway 镜像",
      profileMode: "script",
      profileKind: "public",
      settlesCards: true,
      version: "1.9.2",
      settlementKind: "build",
      recordedBy: "anna",
      targetCommit: "4c9b2e1",
      prevReleaseCommit: "2e7b11c",
      channels: ["edge-gateway"],
      cardIds: [],
      untrackedCommits: [],
      summaryMd: "亚太与欧洲 14 个边缘 POP 节点升级 HTTP/3 QUIC 连接池。",
      artifacts: [],
      errorMessage: null,
      createdAt: now - 42 * hour,
      updatedAt: now - 42 * hour,
      releasedAt: now - 42 * hour,
      archivedAt: now - 41 * hour,
    },
    {
      id: "rel-kite-006",
      projectId: SHOWCASE_PROJECT_IDS.kite,
      seq: 6,
      code: "R-006",
      status: "released",
      profileId: "desktop",
      profileName: "桌面端安装包",
      profileMode: "script",
      profileKind: "public",
      settlesCards: true,
      version: "1.6.0",
      settlementKind: "build",
      recordedBy: "anna",
      targetCommit: "a21d09f",
      prevReleaseCommit: "9b2a41c",
      channels: ["desktop", "web"],
      cardIds: [],
      untrackedCommits: [],
      summaryMd: "Kite Studio 1.6.0 正式发布：支持变量字体与双端组件库同步。",
      artifacts: [],
      errorMessage: null,
      createdAt: now - 3 * day,
      updatedAt: now - 3 * day,
      releasedAt: now - 3 * day,
      archivedAt: now - 3 * day + hour,
    },
    {
      id: "rel-pulse-011",
      projectId: SHOWCASE_PROJECT_IDS.pulse,
      seq: 11,
      code: "R-011",
      status: "released",
      profileId: "ios",
      profileName: "iOS App Store",
      profileMode: "agent",
      profileKind: "public",
      settlesCards: true,
      version: "3.2.0",
      settlementKind: "record",
      recordedBy: "anna",
      targetCommit: "e17f44a",
      prevReleaseCommit: "c03d991",
      channels: ["ios", "android"],
      cardIds: [],
      untrackedCommits: [],
      summaryMd: "Pulse Mobile 3.2.0 双端上架：新增实时脉搏卡片与深色主题同步。",
      artifacts: [],
      errorMessage: null,
      createdAt: now - 4 * day,
      updatedAt: now - 4 * day,
      releasedAt: now - 4 * day,
      archivedAt: now - 4 * day + hour,
    },
  ];

  // 3 pending deliverables (Architecture Review Doc, Interactive Prototype Web, Performance Benchmark Report) + 1 archived
  const deliverables: DeliverableItem[] = [
    {
      id: "deliv-sc-1",
      projectId: SHOWCASE_PROJECT_IDS.nebula,
      projectName: "Nebula Engine",
      subAgentId: SHOWCASE_AGENT_IDS.nebulaGpu,
      workerCode: "GPU-OPT",
      title: "Nebula Engine 渲染管线架构评审报告",
      summary: "FrameGraph 屏障合并与 DrawIndirect 合批实测：P99 帧时 11.8ms → 6.2ms",
      path: "docs/nebula-render-architecture-review.md",
      kind: "doc",
      status: "pending",
      viewedAt: null,
      archivedAt: null,
      createdAt: now - 16 * min,
      updatedAt: now - 16 * min,
    },
    {
      id: "deliv-sc-2",
      projectId: SHOWCASE_PROJECT_IDS.kite,
      projectName: "Kite Studio",
      subAgentId: SHOWCASE_AGENT_IDS.kiteCanvas,
      workerCode: "CANVAS-FE",
      title: "Kite Studio 约束吸附交互原型页",
      summary: "包含布尔并集轮廓预览与 4px 导轨吸附交互演示（可直接预览源码）",
      path: "prototypes/kite-canvas-interactive-preview.html",
      kind: "web",
      status: "pending",
      viewedAt: null,
      archivedAt: null,
      createdAt: now - 48 * min,
      updatedAt: now - 48 * min,
    },
    {
      id: "deliv-sc-3",
      projectId: SHOWCASE_PROJECT_IDS.orbit,
      projectName: "Orbit Cloud",
      subAgentId: SHOWCASE_AGENT_IDS.orbitRollout,
      workerCode: "GW-OPS",
      title: "Orbit 边缘网关零停机压测对比报告",
      summary: "12,000 RPS 连续压测对比：P99 11.4ms、蓝绿切换 0.000% 5xx、内存 -17%",
      path: "reports/orbit-gateway-perf-benchmark.md",
      kind: "doc",
      status: "pending",
      viewedAt: now - 25 * min,
      archivedAt: null,
      createdAt: now - 65 * min,
      updatedAt: now - 25 * min,
    },
    {
      id: "deliv-sc-4",
      projectId: SHOWCASE_PROJECT_IDS.atlas,
      projectName: "Atlas Docs",
      subAgentId: SHOWCASE_AGENT_IDS.atlasSearch,
      workerCode: "DOCS-ENG",
      title: "Atlas Docs v2.1.4 检索索引验收清单",
      summary: "双语词干分词覆盖率与死链扫描报告",
      path: "docs/nebula-render-architecture-review.md",
      kind: "doc",
      status: "archived",
      viewedAt: now - 28 * hour,
      archivedAt: now - 27 * hour,
      createdAt: now - 29 * hour,
      updatedAt: now - 27 * hour,
    },
  ];

  // 1 Pending Decision Card (Orbit Cloud canary rollout)
  const pendingDecisions: Array<Record<string, unknown>> = [
    {
      id: "dec-orbit-canary",
      projectId: SHOWCASE_PROJECT_IDS.orbit,
      subAgentId: SHOWCASE_AGENT_IDS.orbitRollout,
      kicker: "ORBIT CLOUD · GW-OPS",
      title: "将新加坡边缘节点灰度比例从 20% 提升至 100%？",
      description:
        "12,000 RPS 连续压测 45 分钟，P99 延迟稳定在 11.4ms（阈值 18ms），蓝绿切换期间 5xx 为 0.000%，内存较基线下降 24 MB。",
      commandPreview: "orbit-ctl rollout promote --region sg-edge-01 --weight 100 --keep-snapshot 15m",
      status: "pending",
      chosenOptionId: null,
      resolvedAt: null,
      createdAt: now - 5 * min,
      options: [
        {
          id: "promote-100",
          label: "立即切至 100% 并保留 15 分钟回滚快照",
          sub: "推荐 · 指标全绿，SLO 熔断器持续守护",
          rec: true,
        },
        {
          id: "hold-50",
          label: "先切至 50% 观察 1 小时",
          sub: "稳健步进 · 适合高峰前二次确认",
        },
        {
          id: "pause-export",
          label: "保持 20% 并导出火焰图",
          sub: "暂缓放量 · 仅追加采样分析",
        },
      ],
    },
  ];

  const makeTrace = (
    turnId: string,
    _scope: { kind: "anna" | "subagent"; id: string; name: string; projectId: string | null },
    tools: Array<{ toolName: string; summary: string; durationMs: number }>,
    baseTs: number,
  ): AgentTraceItem[] =>
    tools.map((tool, i) => ({
      id: `${turnId}-tr-${i + 1}`,
      turnId,
      ts: baseTs + i * 900,
      kind: "tool",
      title: tool.toolName,
      detail: tool.summary,
      toolName: tool.toolName,
      result: tool.summary,
      status: "ok",
      durationMs: tool.durationMs,
    }));

  // Global ANNA conversation (5 crisp turns including table, code block, Auto-Wake bar, tool traces)
  const annaMessages: Array<Record<string, unknown>> = [
    {
      id: "msg-anna-1",
      seqId: 101,
      channel: "anna",
      senderKind: "human",
      senderName: "你",
      subtag: "",
      contentMd: "同步一下今天 Nebula、Orbit 和跨端产品的并行进度，顺便把架构评审和压测报告注册成交付物。",
      createdAt: now - 42 * min,
    },
    {
      id: "msg-anna-2",
      seqId: 102,
      channel: "anna",
      senderKind: "anna",
      senderName: "ANNA",
      subtag: "Global Console",
      contentMd: `已汇总各项目实时状态，并将 3 份交付物同步至右侧简报：

| 项目 | 活跃 Worker | 当前阶段 | 核心指标 |
| --- | --- | --- | --- |
| **Nebula Engine** | \`GPU-OPT\` · \`SHADER-QA\` | 运行中 + 待验收 | P99 帧时 **6.2ms**（-47.5%） |
| **Orbit Cloud** | \`GW-OPS\` | 20% 灰度压测通过 | 12k RPS · **0.000% 5xx** |
| **Kite Studio** | \`CANVAS-FE\` | 已合入待发版 | Desktop + Web 2 端待发 |
| **Pulse Mobile** | \`MOBILE-FE\` | 已合入待发版 | iOS + Android 2 端待发 |

核心屏障合并已收口为单次批量提交，避免渲染热路径上的多余同步：

\`\`\`rust
if !batch.is_empty() {
    cmd.pipeline_barriers(&batch);
}
\`\`\`

右侧 **交付物** 区域已置顶架构评审报告、交互原型页与网关压测对比报告，点开即可直接预览。`,
      createdAt: now - 40 * min,
      meta: {
        cli: "antigravity",
        modelId: "gemini-4-neon",
        thinking: "high",
        turnId: "turn-anna-1",
        traceTurnId: "turn-anna-1",
        traceStepCount: 3,
        traceToolCount: 3,
        trace: makeTrace(
          "turn-anna-1",
          { kind: "anna", id: "anna", name: "ANNA", projectId: null },
          [
            { toolName: "anna_list_workers", summary: "读取 6 个项目下 7 个 Worker 实时状态", durationMs: 120 },
            { toolName: "anna_register_deliverable", summary: "登记架构评审报告与压测对比报告 (3 项)", durationMs: 85 },
            { toolName: "anna_read_release_sync", summary: "核对多端通道水位与待发卡片", durationMs: 94 },
          ],
          now - 41 * min,
        ),
      },
    },
    {
      id: "msg-anna-3",
      seqId: 103,
      channel: "anna",
      senderKind: "anna",
      senderName: "ANNA",
      subtag: "Auto-Wake",
      projectId: SHOWCASE_PROJECT_IDS.nebula,
      contentMd:
        "SHADER-QA 已完成 C-041（统一 PBR 阴影级联采样与热重载缓存），16 组 4K 离屏回归全绿，已进入待验收队列。",
      createdAt: now - 14 * min,
      meta: {
        cli: "antigravity",
        modelId: "gemini-4-neon",
        thinking: "low",
        routedFrom: "subagent_autowake",
        visibility: "collapsed",
        backgroundAutoWake: true,
        autoWakeSummary: "SHADER-QA 提交 C-041 交付（+184 / -62），16 组 4K 离屏回归全绿，等待合入验收",
        autoWakeCardCodes: ["C-041"],
        projectId: SHOWCASE_PROJECT_IDS.nebula,
        projectName: "Nebula Engine",
      },
    },
    {
      id: "msg-anna-4",
      seqId: 104,
      channel: "anna",
      senderKind: "human",
      senderName: "你",
      subtag: "",
      contentMd: "Kite Studio 和 Pulse Mobile 今天下午准备一起发版，帮我确认下待发通道和 Orbit 的放量时机。",
      createdAt: now - 8 * min,
    },
    {
      id: "msg-anna-5",
      seqId: 105,
      channel: "anna",
      senderKind: "anna",
      senderName: "ANNA",
      subtag: "Global Console",
      contentMd: `双端发版前检查已完成，**均满足一键发版条件**：

- **Kite Studio (\`v1.6.0 → v1.6.1\`)**：包含 \`C-019\`（布尔引擎 + 4px 吸附重构），受影响通道为 **桌面端安装包** 与 **Web 协作画布**，右侧简报点击「去发版」即可分别或并行触发。
- **Pulse Mobile (\`v3.2.0 → v3.2.1\`)**：包含 \`C-034\` / \`C-035\`（离线批量同步 + 推送冷启动优化），**iOS App Store** 与 **Android APK** 双端同步待发。
- **Orbit Cloud**：新加坡边缘节点 20% 流量压测零报错，下方已弹出放量决策卡，拍板后我将直接通知 \`GW-OPS\` 推进至 100%。`,
      createdAt: now - 6 * min,
      meta: {
        cli: "antigravity",
        modelId: "gemini-4-neon",
        thinking: "high",
        turnId: "turn-anna-2",
        traceTurnId: "turn-anna-2",
        traceStepCount: 2,
        traceToolCount: 2,
        trace: makeTrace(
          "turn-anna-2",
          { kind: "anna", id: "anna", name: "ANNA", projectId: null },
          [
            { toolName: "release.preview", summary: "预检 Kite Studio (2 通道) & Pulse Mobile (2 通道)", durationMs: 140 },
            { toolName: "telemetry.probeRegionSlo", summary: "读取 Orbit sg-edge-01 最近 45 分钟 P99/5xx", durationMs: 110 },
          ],
          now - 7 * min,
        ),
      },
    },
  ];

  // Rich 3~5 turn conversations for every Worker
  const chatHistory: Record<string, Array<Record<string, unknown>>> = {
    anna: annaMessages,
    [`subagent:${SHOWCASE_AGENT_IDS.nebulaGpu}`]: [
      {
        id: "msg-ng-1",
        seqId: 201,
        channel: "sub_agent",
        projectId: SHOWCASE_PROJECT_IDS.nebula,
        subAgentId: SHOWCASE_AGENT_IDS.nebulaGpu,
        senderKind: "human",
        senderName: "ANNA",
        subtag: "Dispatch",
        contentMd: "请在 `wt/nebula-gpu-framegraph` 中合并 FrameGraph 屏障并启用 DrawIndirect 实例化合批，目标 4K P99 ≤ 7ms。",
        createdAt: now - 90 * min,
      },
      {
        id: "msg-ng-2",
        seqId: 202,
        channel: "sub_agent",
        projectId: SHOWCASE_PROJECT_IDS.nebula,
        subAgentId: SHOWCASE_AGENT_IDS.nebulaGpu,
        senderKind: "worker",
        senderName: "GPU-OPT",
        subtag: "Nebula Engine",
        contentMd: `已完成热点采样，原管线每帧触发 **68 次独立 \`pipeline_barrier\`**，占驱动 CPU 时间的 31%。

我先重构了 \`ResourceStateTracker\`，用栈上 \`SmallVec<[BarrierDesc; 8]>\` 聚合相邻读/写转换：

\`\`\`rust
for access in pass.resource_accesses() {
    if let Some(transition) = tracker.transition(access.handle, access.desired_state) {
        batch.push(transition);
    }
}
\`\`\`

接下来接入 \`instanced_pbr.wgsl\` 的间接绘制合批。`,
        createdAt: now - 50 * min,
        meta: {
          cli: "antigravity",
          modelId: "gemini-4-neon",
          thinking: "high",
          trace: makeTrace(
            "turn-ng-1",
            {
              kind: "subagent",
              id: SHOWCASE_AGENT_IDS.nebulaGpu,
              name: "GPU-OPT",
              projectId: SHOWCASE_PROJECT_IDS.nebula,
            },
            [
              { toolName: "fastsh.run", summary: "cargo bench --bench frame_graph_4k", durationMs: 1840 },
              { toolName: "edit_file", summary: "更新 crates/nebula-render/src/frame_graph.rs", durationMs: 65 },
            ],
            now - 52 * min,
          ),
        },
      },
      {
        id: "msg-ng-3",
        seqId: 203,
        channel: "sub_agent",
        projectId: SHOWCASE_PROJECT_IDS.nebula,
        subAgentId: SHOWCASE_AGENT_IDS.nebulaGpu,
        senderKind: "human",
        senderName: "你",
        subtag: "",
        contentMd: "顺手对比一下 Vulkan 和 D3D12 两个后端的显存和 P99 指标。",
        createdAt: now - 22 * min,
      },
      {
        id: "msg-ng-4",
        seqId: 204,
        channel: "sub_agent",
        projectId: SHOWCASE_PROJECT_IDS.nebula,
        subAgentId: SHOWCASE_AGENT_IDS.nebulaGpu,
        senderKind: "worker",
        senderName: "GPU-OPT",
        subtag: "Nebula Engine",
        contentMd: `双后端 4K 城市场景实测结果如下：

| 后端 | DrawCalls | P99 帧时 | 临时 RT 显存峰值 |
| --- | --- | --- | --- |
| **Vulkan 1.3** | 214 | **6.1 ms** | 312 MB |
| **Direct3D 12** | 214 | **6.2 ms** | 318 MB |

当前正在跑最后 300 帧 Validation Layer 同步回归，完成后立即提审。`,
        createdAt: now - 12 * min,
        meta: {
          cli: "antigravity",
          modelId: "gemini-4-neon",
          thinking: "high",
        },
      },
    ],
    [`subagent:${SHOWCASE_AGENT_IDS.nebulaShader}`]: [
      {
        id: "msg-ns-1",
        seqId: 211,
        channel: "sub_agent",
        projectId: SHOWCASE_PROJECT_IDS.nebula,
        subAgentId: SHOWCASE_AGENT_IDS.nebulaShader,
        senderKind: "human",
        senderName: "ANNA",
        subtag: "Dispatch",
        contentMd: "修复 PBR 级联阴影近平面边界闪烁，并把着色器热重载从全量失效改为模块级局部失效。",
        createdAt: now - 135 * min,
      },
      {
        id: "msg-ns-2",
        seqId: 212,
        channel: "sub_agent",
        projectId: SHOWCASE_PROJECT_IDS.nebula,
        subAgentId: SHOWCASE_AGENT_IDS.nebulaShader,
        senderKind: "worker",
        senderName: "SHADER-QA",
        subtag: "Nebula Engine",
        contentMd: `已定位根因：当相机动态贴近室内墙面时 \`near\` 被推至 \`0.002\`，导致对数分裂出现极薄切片。

已增加 \`safe_near = near.max(0.01)\` 保护，并给 \`ShaderHotCache\` 加入了模块依赖哈希索引，修改 \`pbr_common.wgsl\` 时热重载耗时从 **420ms → 34ms**。`,
        createdAt: now - 45 * min,
        meta: {
          cli: "codex",
          modelId: "gpt-5.4",
          thinking: "high",
        },
      },
      {
        id: "msg-ns-3",
        seqId: 213,
        channel: "sub_agent",
        projectId: SHOWCASE_PROJECT_IDS.nebula,
        subAgentId: SHOWCASE_AGENT_IDS.nebulaShader,
        senderKind: "worker",
        senderName: "SHADER-QA",
        subtag: "Handoff",
        contentMd: `**C-041 交付自验完成**：
- \`cargo test -p nebula-render -- --nocapture\` 全部通过（48/48）
- 16 组 4K 离屏 PBR 黄金图比对 SSIM ≥ **0.9994**
- Diff 已就绪，可直接在右侧代码评审面板查看修改明细并合入。`,
        createdAt: now - 13 * min,
        meta: {
          cli: "codex",
          modelId: "gpt-5.4",
          thinking: "high",
        },
      },
    ],
    [`subagent:${SHOWCASE_AGENT_IDS.orbitRollout}`]: [
      {
        id: "msg-or-1",
        seqId: 221,
        channel: "sub_agent",
        projectId: SHOWCASE_PROJECT_IDS.orbit,
        subAgentId: SHOWCASE_AGENT_IDS.orbitRollout,
        senderKind: "human",
        senderName: "ANNA",
        subtag: "Dispatch",
        contentMd: "为 Orbit 边缘网关补齐蓝绿原子权重切换与 120s SLO 自动熔断，并在新加坡节点跑 20% 流量压测。",
        createdAt: now - 105 * min,
      },
      {
        id: "msg-or-2",
        seqId: 222,
        channel: "sub_agent",
        projectId: SHOWCASE_PROJECT_IDS.orbit,
        subAgentId: SHOWCASE_AGENT_IDS.orbitRollout,
        senderKind: "worker",
        senderName: "GW-OPS",
        subtag: "Orbit Cloud",
        contentMd: `已完成 \`CanaryRolloutController.promoteWeight\` 的原子切换与快照留存逻辑，并把 Helm \`drainTimeoutSec\` 从 15s 提升至 30s，避免长连接被强拆：

\`\`\`yaml
rollout:
  strategy: blueGreen
  drainTimeoutSec: 30
  circuitBreaker:
    maxP99Ms: 18
    maxErrorRate: 0.002
\`\`\``,
        createdAt: now - 55 * min,
        meta: {
          cli: "antigravity",
          modelId: "gemini-4-carbon",
          thinking: "high",
        },
      },
      {
        id: "msg-or-3",
        seqId: 223,
        channel: "sub_agent",
        projectId: SHOWCASE_PROJECT_IDS.orbit,
        subAgentId: SHOWCASE_AGENT_IDS.orbitRollout,
        senderKind: "worker",
        senderName: "GW-OPS",
        subtag: "Orbit Cloud",
        contentMd: `新加坡边缘节点 20% 流量 12,000 RPS 压测已持续 45 分钟，P99 **11.4ms**、5xx **0.000%**、内存下降 24MB。已发起全量切流决策卡，等待拍板后执行 100% 切流。`,
        createdAt: now - 5 * min,
        meta: {
          cli: "antigravity",
          modelId: "gemini-4-carbon",
          thinking: "high",
        },
      },
    ],
    [`subagent:${SHOWCASE_AGENT_IDS.kiteCanvas}`]: [
      {
        id: "msg-kc-1",
        seqId: 231,
        channel: "sub_agent",
        projectId: SHOWCASE_PROJECT_IDS.kite,
        subAgentId: SHOWCASE_AGENT_IDS.kiteCanvas,
        senderKind: "human",
        senderName: "你",
        subtag: "",
        contentMd: "多图层同时拖拽时布尔预览偶尔掉帧，帮我重构一下路径合并和 4px 吸附求解。",
        createdAt: now - 4 * hour,
      },
      {
        id: "msg-kc-2",
        seqId: 232,
        channel: "sub_agent",
        projectId: SHOWCASE_PROJECT_IDS.kite,
        subAgentId: SHOWCASE_AGENT_IDS.kiteCanvas,
        senderKind: "worker",
        senderName: "CANVAS-FE",
        subtag: "Kite Studio",
        contentMd: `已给 \`computeUnionPath\` 增加包围盒不相交早退分支，并根据视口缩放比计算自适应曲线细分容差：

| 图层数 | 重构前耗时 | 重构后耗时 |
| --- | --- | --- |
| 50 个复合路径 | 14.6 ms | **2.1 ms** |
| 200 个复合路径 | 58.2 ms | **5.4 ms** |

\`C-019\` 已合入主分支，交互原型 HTML 也已登记至交付物面板。`,
        createdAt: now - 95 * min,
        meta: {
          cli: "antigravity",
          modelId: "gemini-4-neon",
          thinking: "medium",
        },
      },
    ],
    [`subagent:${SHOWCASE_AGENT_IDS.pulseSync}`]: [
      {
        id: "msg-ps-1",
        seqId: 241,
        channel: "sub_agent",
        projectId: SHOWCASE_PROJECT_IDS.pulse,
        subAgentId: SHOWCASE_AGENT_IDS.pulseSync,
        senderKind: "human",
        senderName: "ANNA",
        subtag: "Dispatch",
        contentMd: "优化 Pulse Mobile 弱网离线同步与 iOS/Android 推送冷启动耗时。",
        createdAt: now - 5 * hour,
      },
      {
        id: "msg-ps-2",
        seqId: 242,
        channel: "sub_agent",
        projectId: SHOWCASE_PROJECT_IDS.pulse,
        subAgentId: SHOWCASE_AGENT_IDS.pulseSync,
        senderKind: "worker",
        senderName: "MOBILE-FE",
        subtag: "Pulse Mobile",
        contentMd: `已完成两轮合入（\`C-034\` + \`C-035\`）：
1. \`OfflineSyncQueue\` 改为 24 条幂等批次发送，失败自动回插队列并指数退避；
2. \`PulsePushService.swift\` 使用本地快路径读取未读角标，双端冷启动 P90 缩短 **340ms**。

当前 iOS & Android 双端通道已就绪，可随时发版 v3.2.1。`,
        createdAt: now - 2 * hour,
        meta: {
          cli: "codex",
          modelId: "gpt-5.4",
          thinking: "medium",
        },
      },
    ],
    [`subagent:${SHOWCASE_AGENT_IDS.atlasSearch}`]: [
      {
        id: "msg-as-1",
        seqId: 251,
        channel: "sub_agent",
        projectId: SHOWCASE_PROJECT_IDS.atlas,
        subAgentId: SHOWCASE_AGENT_IDS.atlasSearch,
        senderKind: "human",
        senderName: "你",
        subtag: "",
        contentMd: "帮我升级 Atlas Docs 的全文检索，让中英文 API 关键词都能毫秒级命中。",
        createdAt: now - 31 * hour,
      },
      {
        id: "msg-as-2",
        seqId: 252,
        channel: "sub_agent",
        projectId: SHOWCASE_PROJECT_IDS.atlas,
        subAgentId: SHOWCASE_AGENT_IDS.atlasSearch,
        senderKind: "worker",
        senderName: "DOCS-ENG",
        subtag: "Atlas Docs",
        contentMd: `已启用 Orama 词干分词索引并完成 OpenAPI 3.1 文档自动生成，线上 **v2.1.4 (R-018)** 已同步，平均检索响应 12ms。随时待命下一批文档需求。`,
        createdAt: now - 28 * hour,
        meta: {
          cli: "antigravity",
          modelId: "gemini-4-flash",
          thinking: "low",
        },
      },
    ],
    [`subagent:${SHOWCASE_AGENT_IDS.craftEditor}`]: [
      {
        id: "msg-ce-1",
        seqId: 261,
        channel: "sub_agent",
        projectId: SHOWCASE_PROJECT_IDS.craft,
        subAgentId: SHOWCASE_AGENT_IDS.craftEditor,
        senderKind: "human",
        senderName: "你",
        subtag: "",
        contentMd: "这周第 42 期产品周刊我想写「高密度工具软件如何保持呼吸感」，帮我列一版克制的结构提纲。",
        createdAt: now - 5 * hour,
      },
      {
        id: "msg-ce-2",
        seqId: 262,
        channel: "sub_agent",
        projectId: SHOWCASE_PROJECT_IDS.craft,
        subAgentId: SHOWCASE_AGENT_IDS.craftEditor,
        senderKind: "worker",
        senderName: "EDITOR",
        subtag: "Craft Notes",
        contentMd: `这是一版面向设计师与工程师读者的 3 段式提纲：

| 章节 | 核心论点 | 配图建议 |
| --- | --- | --- |
| **一、克制的色彩层级** | 用低饱和结构栏托底，让强调色只出现在状态与主操作 | 林境 / 深海双主题对比图 |
| **二、信息密度与留白** | 把过程折叠、把结论置顶，减少视线来回跳转 | 简报 V2 卡片展开前后 |
| **三、无感交互的物理感** | 120FPS 惯性滚动与像素对齐，减少长期使用的视觉疲劳 | 侧栏拖拽与过渡动效示意 |

需要的话我可以接着把导语和第一章正文润色成双语版。`,
        createdAt: now - 4 * hour,
        meta: {
          cli: "antigravity",
          modelId: "gemini-4-neon",
          thinking: "low",
        },
      },
    ],
  };

  const usage: Record<string, Record<string, unknown>> = {
    antigravity: {
      available: true,
      source: "agy_cli_usage",
      fiveHourPct: 22,
      fiveHourSummary: "78% remaining · 3h 18m reset",
      fiveHourReset: "3h 18m",
      weeklyPct: 16,
      weeklySummary: "84% remaining · 4d 11h reset",
      weeklyReset: "4d 11h",
      checkedAt: now - 30_000,
      buckets: [
        {
          id: "gemini-4-neon",
          groupName: "Gemini 4",
          label: "Gemini 4 Neon",
          window: "5h",
          usedPct: 22,
          remainingPct: 78,
          resetTime: null,
          resetLabel: "3h 18m",
          summary: "78% remaining",
        },
        {
          id: "gemini-4-flash",
          groupName: "Gemini 4",
          label: "Gemini 4 Flash",
          window: "weekly",
          usedPct: 4,
          remainingPct: 96,
          resetTime: null,
          resetLabel: "4d 11h",
          summary: "96% remaining",
        },
      ],
    },
    claude: {
      available: true,
      source: "claude_cli_usage",
      fiveHourPct: 26,
      fiveHourSummary: "74% remaining · 2h 42m reset",
      fiveHourReset: "2h 42m",
      weeklyPct: 19,
      weeklySummary: "81% remaining · 3d 14h reset",
      weeklyReset: "3d 14h",
      checkedAt: now - 30_000,
      buckets: [
        {
          id: "claude-5h",
          groupName: "Claude Code",
          label: "Claude 5h",
          window: "5h",
          usedPct: 26,
          remainingPct: 74,
          resetTime: null,
          resetLabel: "2h 42m",
          summary: "74% remaining",
        },
        {
          id: "claude-weekly",
          groupName: "Claude Code",
          label: "Claude Weekly",
          window: "weekly",
          usedPct: 19,
          remainingPct: 81,
          resetTime: null,
          resetLabel: "3d 14h",
          summary: "81% remaining",
        },
      ],
    },
    codex: {
      available: true,
      source: "claude_cli_usage",
      fiveHourPct: 8,
      fiveHourSummary: "92% remaining · 4h 05m reset",
      fiveHourReset: "4h 05m",
      weeklyPct: 12,
      weeklySummary: "88% remaining · 5d 02h reset",
      weeklyReset: "5d 02h",
      checkedAt: now - 30_000,
      buckets: [
        {
          id: "codex-5h",
          groupName: "Codex",
          label: "Codex 5h",
          window: "5h",
          usedPct: 8,
          remainingPct: 92,
          resetTime: null,
          resetLabel: "4h 05m",
          summary: "92% remaining",
        },
        {
          id: "codex-weekly",
          groupName: "Codex",
          label: "Codex Weekly",
          window: "weekly",
          usedPct: 12,
          remainingPct: 88,
          resetTime: null,
          resetLabel: "5d 02h",
          summary: "88% remaining",
        },
      ],
    },
  };

  const globalMemory = [
    {
      id: "gmem-1",
      category: "preference",
      content: "面向用户的回复保持简洁高信噪比，优先呈现量化指标与结论表格。",
      versionAdded: 12,
      createdAt: now - 6 * day,
    },
    {
      id: "gmem-2",
      category: "redline",
      content: "所有桌面端与渲染测试一律无头静默运行，严禁弹出前台窗口或抢占焦点。",
      versionAdded: 18,
      createdAt: now - 4 * day,
    },
    {
      id: "gmem-3",
      category: "preference",
      content: "常规开发任务默认使用 Gemini 4 Neon，架构审计与压测评估使用 Gemini 4 Carbon。",
      versionAdded: 21,
      createdAt: now - 2 * day,
    },
  ];

  const hooks = [
    {
      id: "hk-1",
      name: "Worktree 创建后同步依赖缓存",
      scope: "global",
      event: "worktree.setup",
      actionType: "powershell",
      targetValue: "scripts/sync-worktree-cache.ps1",
      enabled: true,
      lastRunAt: now - 95 * min,
      lastStatus: "ok",
      lastOutput: "Synced Cargo & Bun cache in 0.42s",
    },
    {
      id: "hk-2",
      name: "待拍板决策桌面通知",
      scope: "global",
      event: "decision.created",
      actionType: "notification",
      targetValue: "desktop-toast",
      enabled: true,
      lastRunAt: now - 5 * min,
      lastStatus: "ok",
      lastOutput: "Notified dec-orbit-canary",
    },
  ];

  const schedules = [
    {
      id: "sch-1",
      name: "每日晨间跨项目简报汇总",
      targetKind: "anna",
      triggerKind: "cron",
      cronExpr: "0 9 * * 1-5",
      prompt: "汇总昨日已合入任务卡与今日待发版通道水位，输出精简晨报。",
      enabled: true,
      sessionMode: "reuse",
      resultsTo: "debrief",
      lastRunAt: now - 6 * hour,
      lastStatus: "ok",
      nextRunAt: now + 18 * hour,
      runCount: 24,
    },
    {
      id: "sch-2",
      name: "Nebula 夜间 4K 渲染回归巡检",
      targetKind: "project",
      projectId: SHOWCASE_PROJECT_IDS.nebula,
      triggerKind: "cron",
      cronExpr: "30 2 * * *",
      prompt: "拉取主干最新提交运行无头 4K 渲染基准，若 P99 > 7.5ms 自动告警。",
      enabled: true,
      sessionMode: "fresh",
      resultsTo: "bot",
      lastRunAt: now - 12 * hour,
      lastStatus: "ok",
      nextRunAt: now + 12 * hour,
      runCount: 15,
    },
  ];

  const skills: SkillItem[] = [
    {
      id: "sk-render-bench",
      name: "render-bench",
      description: "无头离屏 GPU 帧时与屏障采样分析技能",
      source: "project-agents",
      path: "D:/Workspace/nebula-engine/.agents/skills/render-bench/SKILL.md",
    },
    {
      id: "sk-zero-downtime",
      name: "zero-downtime-rollout",
      description: "边缘网关蓝绿切流与 SLO 自动熔断检查清单",
      source: "global-agents",
      path: "~/.agents/skills/zero-downtime-rollout/SKILL.md",
    },
    {
      id: "sk-release-notes",
      name: "release-notes-composer",
      description: "根据已合入 C-xxx 卡片自动生成中英文发布日志",
      source: "anna-managed",
      path: "~/.agents/skills/release-notes-composer/SKILL.md",
    },
  ];

  const auditFinishedTurns: AgentTurnSummary[] = [
    {
      turnId: "turn-anna-1",
      scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
      cli: "antigravity",
      modelId: "gemini-4-neon",
      status: "ok",
      startedAt: now - 41 * min,
      endedAt: now - 40 * min,
      durationMs: 6_420,
      stepCount: 3,
      toolCallCount: 3,
      usage: {
        inputTokens: 18_400,
        cacheCreationTokens: 0,
        cacheReadTokens: 12_000,
        outputTokens: 1_240,
      },
      cacheHitPct: 40,
      stopReason: "end_turn",
      exitCode: 0,
      processAlive: false,
    },
    {
      turnId: "turn-ng-1",
      scope: {
        kind: "subagent",
        id: SHOWCASE_AGENT_IDS.nebulaGpu,
        name: "GPU-OPT",
        projectId: SHOWCASE_PROJECT_IDS.nebula,
      },
      cli: "antigravity",
      modelId: "gemini-4-neon",
      status: "ok",
      startedAt: now - 52 * min,
      endedAt: now - 50 * min,
      durationMs: 42_100,
      stepCount: 6,
      toolCallCount: 5,
      usage: {
        inputTokens: 64_200,
        cacheCreationTokens: 0,
        cacheReadTokens: 48_000,
        outputTokens: 4_850,
      },
      cacheHitPct: 43,
      stopReason: "end_turn",
      exitCode: 0,
      processAlive: false,
    },
    {
      turnId: "turn-ns-1",
      scope: {
        kind: "subagent",
        id: SHOWCASE_AGENT_IDS.nebulaShader,
        name: "SHADER-QA",
        projectId: SHOWCASE_PROJECT_IDS.nebula,
      },
      cli: "codex",
      modelId: "gpt-5.4",
      status: "ok",
      startedAt: now - 48 * min,
      endedAt: now - 45 * min,
      durationMs: 36_800,
      stepCount: 5,
      toolCallCount: 4,
      usage: {
        inputTokens: 42_100,
        cacheCreationTokens: 0,
        cacheReadTokens: 28_000,
        outputTokens: 3_620,
      },
      cacheHitPct: 40,
      stopReason: "end_turn",
      exitCode: 0,
      processAlive: false,
    },
    {
      turnId: "turn-or-1",
      scope: {
        kind: "subagent",
        id: SHOWCASE_AGENT_IDS.orbitRollout,
        name: "GW-OPS",
        projectId: SHOWCASE_PROJECT_IDS.orbit,
      },
      cli: "antigravity",
      modelId: "gemini-4-carbon",
      status: "ok",
      startedAt: now - 58 * min,
      endedAt: now - 55 * min,
      durationMs: 51_300,
      stepCount: 7,
      toolCallCount: 6,
      usage: {
        inputTokens: 78_900,
        cacheCreationTokens: 0,
        cacheReadTokens: 56_000,
        outputTokens: 5_120,
      },
      cacheHitPct: 42,
      stopReason: "end_turn",
      exitCode: 0,
      processAlive: false,
    },
  ];

  const auditEntries: AuditTraceEntry[] = [
    {
      scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
      item: {
        id: "aud-1",
        turnId: "turn-anna-1",
        ts: now - 41 * min,
        kind: "tool",
        status: "ok",
        title: "anna_register_deliverable",
        toolName: "anna_register_deliverable",
        detail: "登记架构评审报告与压测对比报告 (3 项)",
        durationMs: 85,
      },
    },
    {
      scope: {
        kind: "subagent",
        id: SHOWCASE_AGENT_IDS.nebulaGpu,
        name: "GPU-OPT",
        projectId: SHOWCASE_PROJECT_IDS.nebula,
      },
      item: {
        id: "aud-2",
        turnId: "turn-ng-1",
        ts: now - 51 * min,
        kind: "tool",
        status: "ok",
        title: "fastsh.run",
        toolName: "fastsh.run",
        detail: "cargo bench --bench frame_graph_4k (P99 6.2ms)",
        durationMs: 1840,
      },
    },
    {
      scope: {
        kind: "subagent",
        id: SHOWCASE_AGENT_IDS.orbitRollout,
        name: "GW-OPS",
        projectId: SHOWCASE_PROJECT_IDS.orbit,
      },
      item: {
        id: "aud-3",
        turnId: "turn-or-1",
        ts: now - 10 * min,
        kind: "tool",
        status: "ok",
        title: "anna_ask_decision",
        toolName: "anna_ask_decision",
        detail: "发起新加坡边缘节点 100% 切流拍板卡",
        durationMs: 42,
      },
    },
  ];

  const diffs = buildShowcaseDiffs(now);
  const commitToAgent: Record<string, string> = {
    d41e9a2: SHOWCASE_AGENT_IDS.nebulaGpu,
    b72c4e8: SHOWCASE_AGENT_IDS.nebulaShader,
    "9e1a6b3": SHOWCASE_AGENT_IDS.orbitRollout,
    c71e8a4: SHOWCASE_AGENT_IDS.kiteCanvas,
    d82a10e: SHOWCASE_AGENT_IDS.pulseSync,
    f93c71b: SHOWCASE_AGENT_IDS.pulseSync,
    "7b5c912": SHOWCASE_AGENT_IDS.atlasSearch,
    "802f9d1": SHOWCASE_AGENT_IDS.nebulaGpu,
  };

  const snapshot: Record<string, unknown> = {
    systemState: {
      breakerActive: false,
      globalMemoryVersion: 24,
      annaCliDriver: "antigravity",
      annaContextTokens: 68_200,
      annaContextWindow: 1_000_000,
      annaBotSettings: {
        cli: "antigravity",
        modelId: "gemini-4-neon",
        thinking: "high",
        context: "1m",
        fast: false,
      },
    },
    settings: {
      surfaceTheme: DEFAULT_SURFACE_THEME_ID,
      accentTheme: "coral-orange",
      cornerRadius: 6,
      cornerStyle: "rounded",
      locale: "zh",
      userName: "",
      showProcessInChat: false,
      uiAnimationsEnabled: true,
      chatRailPosition: "right",
      fileClickAction: "reveal",
      closeWindowAction: "close_directly",
      defaultBusySendMode: "queue",
      diffStatDisplay: "card",
      releaseAutoArchiveHours: 1,
      allowPrivateEndpointProbe: false,
      strictMemoryInjectionGuard: true,
      allowProxyEnvInAnnaYaml: false,
      antigravityUsageQuotaEnabled: true,
      quotaDisplay: DEFAULT_QUOTA_DISPLAY_CONFIG,
      preferredIde: "vscode",
      globalBudgetLimitUsd: 50,
      defaultProjectBudgetUsd: 15,
      budgetControlEnabled: false,
      budgetCliDrivers: [],
      favoriteModels: [
        "antigravity:gemini-4-neon",
        "antigravity:gemini-4-carbon",
        "claude:claude-opus-4-6",
        "codex:gpt-5.4",
      ],
      providerConfigs: {},
      defaultCaptainModel: {
        cli: "antigravity",
        modelId: "gemini-4-neon",
        thinking: "high",
        context: "1m",
        fast: false,
      },
      orchestrationSettings: DEFAULT_ORCHESTRATION_SETTINGS,
    },
    cliSupply,
    cliAccounts,
    roleProfiles: DEFAULT_ROLE_PROFILE_SEEDS,
    roleGroups: DEFAULT_ROLE_GROUP_SEEDS,
    botGroups,
    projects,
    recentAnnaMessages: annaMessages,
    projectRecentMessages: {},
    pendingDecisions,
    globalMemory,
    hooks,
    schedules,
    calendarEvents: buildShowcaseCalendarEvents(),
    deliverables,
    taskCards,
    releases,
    skills,
    chatQueues: {},
    activeStreams: [],
  };

  const remoteConfig: RemoteHostConfigDTO = {
    hostId: "host-showcase-win11",
    hostName: "STUDIO-WORKSTATION",
    hostPubKey: "ed25519:showcase-public-key-demo",
    e2eeEnabled: true,
    lanEnabled: true,
    lanPort: 48219,
    lanUrls: ["http://192.168.10.24:48219"],
    relayEnabled: true,
    relayUrl: "wss://relay.example.com",
    relayUrls: ["wss://relay.example.com"],
    preferredRelayUrl: "wss://relay.example.com",
    activeRelayUrl: "wss://relay.example.com",
    relaySecretConfigured: true,
    relayStatus: "connected",
    relayError: null,
    pairedDevicesCount: 1,
    mobileUrl: "https://m.example.com/#showcase",
  };

  const remoteDevices: PairedDeviceDTO[] = [
    {
      id: "dev-iphone-16",
      name: "iPhone 16 Pro",
      deviceType: "mobile",
      online: true,
      transport: "relay",
      createdAt: now - 5 * day,
      lastSeenAt: now - 12 * min,
      revokedAt: null,
      tokenPreview: "anna_dev_...8f2a",
    },
  ];

  const remotePeers: RemotePeerDTO[] = [
    {
      id: "peer-mac-studio",
      hostId: "host-mac-studio",
      hostName: "Mac Studio M4 Ultra",
      connectionMode: "lan",
      lanUrl: "ws://192.168.10.31:48219",
      relayUrl: null,
      status: "online",
      activeTransport: "lan",
      lastSeenAt: now - 2 * min,
      lastError: null,
      projectCount: 2,
      activeWorkerCount: 1,
      createdAt: now - 7 * day,
    },
  ];

  const fastshStatus: FastshStatus = {
    supported: true,
    enabled: true,
    installed: true,
    source: "managed",
    binaryPath: "C:\\Users\\studio\\.anna\\bin\\fastsh.exe",
    version: "1.6.2",
    latestVersion: "1.6.2",
    updateAvailable: false,
    updateLabel: null,
    checkedAt: now - hour,
    checkError: null,
    managedPath: "C:\\Users\\studio\\.anna\\bin\\fastsh.exe",
    customBinaryPath: null,
    preset: DEFAULT_FASTSH_PRESET,
    fenceToWorktree: true,
    maxOutputBytes: 12000,
    disableCache: false,
    noBuiltin: "",
    fallbackEncoding: "utf-8",
    extraArgs: [],
    configHash: "showcase-fastsh-v1",
    pendingRunningWorkers: 0,
    lastError: null,
    installing: false,
    installProgress: null,
  };

  const mcpServers: ExternalMcpServerDTO[] = [
    {
      id: "mcp-github",
      name: "github-enterprise",
      description: "Issue / PR 查询与分支保护检查（只读）",
      enabled: true,
      transport: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-github"],
      env: {},
      url: null,
      headers: {},
      scope: "global",
      bindings: { groupIds: [], projectIds: [], subAgentIds: [] },
      createdAt: now - 10 * day,
      updatedAt: now - 2 * day,
    },
    {
      id: "mcp-metrics",
      name: "orbit-telemetry",
      description: "边缘节点 SLO 与 P99 延迟只读查询",
      enabled: true,
      transport: "http",
      command: null,
      args: [],
      env: {},
      url: "https://telemetry.orbit.internal/mcp",
      headers: {},
      scope: "targeted",
      bindings: { groupIds: [], projectIds: [SHOWCASE_PROJECT_IDS.orbit], subAgentIds: [] },
      createdAt: now - 8 * day,
      updatedAt: now - day,
    },
  ];

  const bookmarks: Array<Record<string, unknown>> = [
    {
      id: "bm-1",
      title: "WebGPU Synchronization & Barriers Guide",
      url: "https://gpuweb.github.io/gpuweb/",
      category: "Engineering",
      createdAt: now - 3 * day,
    },
    {
      id: "bm-2",
      title: "Orbit Edge SLO Dashboard",
      url: "https://status.orbit.example/sg-edge-01",
      category: "Ops",
      createdAt: now - 2 * day,
    },
  ];

  return {
    now,
    snapshot,
    chatHistory,
    diffs,
    commitToAgent,
    usage,
    auditEntries,
    auditFinishedTurns,
    virtualFiles: buildShowcaseVirtualFiles(),
    remoteConfig,
    remoteDevices,
    remotePeers,
    fastshStatus,
    mcpServers,
    bookmarks,
  };
}

/**
 * Pure in-memory `AnnaClient` transport for `ANNA_SHOWCASE=1`.
 * Never opens sockets, never invokes `fetch`, never spawns `bun` / `annad`, and never touches disk.
 */
export function createShowcaseMockTransport(opts?: { now?: number }): AnnaClient {
  const data = createShowcaseDataset(opts?.now ?? Date.now());
  let seqId = 600;
  let connected = false;
  let eventHandler: ((ev: unknown) => void) | null = null;
  const replyTimers = new Set<ReturnType<typeof setTimeout>>();

  const settingsRef = data.snapshot.settings as Record<string, unknown>;
  const projectsRef = data.snapshot.projects as Array<Record<string, unknown>>;
  const taskCardsRef = data.snapshot.taskCards as TaskCardRecord[];
  const releasesRef = data.snapshot.releases as ReleaseRecord[];
  const deliverablesRef = data.snapshot.deliverables as DeliverableItem[];
  const calendarRef = data.snapshot.calendarEvents as CalendarEvent[];
  const pendingDecisionsRef = data.snapshot.pendingDecisions as Array<Record<string, unknown>>;
  const globalMemoryRef = data.snapshot.globalMemory as Array<Record<string, unknown>>;
  const botGroupsRef = data.snapshot.botGroups as Array<Record<string, unknown>>;
  const systemStateRef = data.snapshot.systemState as Record<string, unknown>;

  const runtimeInfo: DaemonRuntimeInfo = {
    pid: 24801,
    port: 0,
    wsUrl: "showcase://memory/anna",
    version: "0.9.8-showcase",
    seqId,
    syncMode: "full_snapshot",
    osPlatform: "win32",
    osRelease: "10.0.26100",
    osArch: "x64",
  };

  function emit(type: string, payload: Record<string, unknown>, extra?: Record<string, unknown>) {
    if (!connected || !eventHandler) return;
    seqId += 1;
    runtimeInfo.seqId = seqId;
    eventHandler({
      type,
      seqId,
      ...(extra ?? {}),
      payload,
    });
  }

  function findDiff(subAgentId?: string, commitSha?: string): ShowcaseDiffSpec {
    if (commitSha && data.commitToAgent[commitSha]) {
      const mapped = data.diffs[data.commitToAgent[commitSha]!];
      if (mapped) return mapped;
    }
    if (subAgentId && data.diffs[subAgentId]) {
      return data.diffs[subAgentId]!;
    }
    return data.diffs[SHOWCASE_AGENT_IDS.nebulaGpu]!;
  }

  function buildWorktreeDiffResponse(subAgentId?: string, commitSha?: string) {
    const spec = findDiff(subAgentId, commitSha);
    const parsedFiles = spec.files.map((f) => {
      const { hunks, normalizedPatch } = parseShowcaseUnifiedPatch(
        f.patch,
        f.filePath,
        spec.annotations,
      );
      const normPath = f.filePath.replace(/\\/g, "/");
      const fixingAnnotationsCount = spec.annotations.filter(
        (a) => a.filePath.replace(/\\/g, "/") === normPath && a.status === "fixing",
      ).length;
      return {
        dto: {
          filePath: f.filePath,
          flag: f.flag,
          add: f.add,
          del: f.del,
          scopeViolated: false,
          fixingAnnotationsCount,
          hunks,
        },
        normalizedPatch,
      };
    });
    return {
      subAgentId: subAgentId || spec.subAgentId,
      branch: spec.branch,
      baseCommit: spec.baseCommit,
      rawPatch: parsedFiles.map((f) => f.normalizedPatch).join(""),
      stats: { ...spec.stats },
      files: parsedFiles.map((f) => f.dto),
      scopeViolations: [],
      annotations: spec.annotations.slice(),
    };
  }

  function buildReleasePreview(projectId: string, profileId?: string): ReleasePreviewRecord {
    const proj = projectsRef.find((p) => String(p.id) === projectId);
    const pendingCards = taskCardsRef.filter(
      (c) => c.projectId === projectId && (c.status === "merged_unreleased" || c.status === "releasing"),
    );
    const sync = proj?.releaseSync as
      | {
          headCommit?: string | null;
          channels?: Array<{ id: string; lastReleaseCommit?: string | null; lastReleaseCode?: string | null }>;
        }
      | undefined;
    const configured = Array.isArray(proj?.releaseChannels)
      ? (proj.releaseChannels as string[])
      : [];
    const targetChannels = profileId ? [profileId] : configured;
    return {
      projectId,
      projectName: String(proj?.name ?? projectId),
      headCommit: sync?.headCommit ?? "HEAD",
      lastReleaseCommit: sync?.channels?.[0]?.lastReleaseCommit ?? null,
      lastReleaseCode: sync?.channels?.[0]?.lastReleaseCode ?? null,
      configuredChannels: targetChannels,
      inferredChannels: targetChannels,
      cards: pendingCards,
      untrackedCommits: [],
      canRelease: pendingCards.length > 0 || configured.length > 0,
    };
  }

  function settleShowcaseRelease(projectId: string, profileId?: string, versionOverride?: string) {
    const proj = projectsRef.find((p) => String(p.id) === projectId);
    const profiles = Array.isArray(proj?.releaseProfiles)
      ? (proj.releaseProfiles as Array<{ id: string; name: string; mode: string; kind?: string; settlesCards?: boolean }>)
      : [];
    const chosenProfile = profileId ? profiles.find((p) => p.id === profileId) : profiles[0];
    const isPreview = chosenProfile?.kind === "preview" || chosenProfile?.settlesCards === false;
    const nowTs = Date.now();
    const nextSeq = releasesRef.reduce((m, r) => Math.max(m, r.seq), 0) + 1;
    const code = `R-${String(nextSeq).padStart(3, "0")}`;
    const channelIds = chosenProfile
      ? [chosenProfile.id]
      : Array.isArray(proj?.releaseChannels)
        ? (proj.releaseChannels as string[])
        : ["release"];
    const pendingCards = isPreview
      ? []
      : taskCardsRef.filter(
          (c) => c.projectId === projectId && (c.status === "merged_unreleased" || c.status === "releasing"),
        );
    const rel: ReleaseRecord = {
      id: `rel-sc-${nextSeq}`,
      projectId,
      seq: nextSeq,
      code,
      status: "released",
      profileId: chosenProfile?.id ?? channelIds[0] ?? null,
      profileName: chosenProfile?.name ?? channelIds[0] ?? "Release",
      profileMode: (chosenProfile?.mode as ReleaseRecord["profileMode"]) ?? "script",
      profileKind: (chosenProfile?.kind as ReleaseRecord["profileKind"]) ?? "public",
      settlesCards: !isPreview,
      version: versionOverride || "1.6.1",
      settlementKind: "build",
      recordedBy: "anna",
      targetCommit: ((proj?.releaseSync as { headCommit?: string } | undefined)?.headCommit) ?? "HEAD",
      prevReleaseCommit: null,
      channels: channelIds,
      cardIds: pendingCards.map((c) => c.id),
      untrackedCommits: [],
      summaryMd: `Showcase 内存演示发布完成（${chosenProfile?.name ?? channelIds.join(", ")}）。`,
      artifacts: [],
      errorMessage: null,
      createdAt: nowTs,
      updatedAt: nowTs,
      releasedAt: nowTs,
      archivedAt: null,
    };
    releasesRef.unshift(rel);
    const archivedCardIds: string[] = [];
    if (!isPreview) {
      for (const c of pendingCards) {
        c.releasedChannels = Array.from(new Set([...c.releasedChannels, ...channelIds]));
        const allCovered =
          c.affectedChannels.length === 0 ||
          c.affectedChannels.every((ch) => c.releasedChannels.includes(ch));
        if (allCovered) {
          c.status = "released";
          c.releaseId = rel.id;
          c.releasedAt = nowTs;
          c.archivedAt = nowTs;
          c.updatedAt = nowTs;
          archivedCardIds.push(c.id);
        }
      }
      const sync = proj?.releaseSync as
        | { headCommit?: string; channels?: Array<Record<string, unknown>> }
        | undefined;
      if (sync?.channels) {
        for (const ch of sync.channels) {
          if (channelIds.includes(String(ch.id))) {
            ch.state = "synced";
            ch.behindCards = 0;
            ch.behindCommits = 0;
            ch.lastReleaseCode = rel.code;
            ch.lastReleaseCommit = sync.headCommit ?? rel.targetCommit;
            ch.lastReleasedAt = nowTs;
            if (rel.version) ch.version = rel.version;
          }
        }
      }
    }
    emit("release.completed", { release: rel, archivedCardIds });
    if (proj) {
      emit("project.updated", { project: proj });
    }
    return { release: rel, archivedCardIds };
  }

  function handleChatSend(params: Record<string, unknown>) {
    const channel = params.channel === "sub_agent" ? "sub_agent" : "anna";
    const projectId = typeof params.projectId === "string" ? params.projectId : undefined;
    const subAgentId = typeof params.subAgentId === "string" ? params.subAgentId : undefined;
    const text = typeof params.text === "string" ? params.text : "";
    const convKey = channel === "sub_agent" && subAgentId ? `subagent:${subAgentId}` : "anna";
    const nowTs = Date.now();
    seqId += 1;
    const humanMsg: Record<string, unknown> = {
      id: `msg-sc-human-${seqId}`,
      seqId,
      channel,
      ...(projectId ? { projectId } : {}),
      ...(subAgentId ? { subAgentId } : {}),
      senderKind: "human",
      senderName: "你",
      subtag: "",
      contentMd: text,
      createdAt: nowTs,
    };
    const list = data.chatHistory[convKey] ?? (data.chatHistory[convKey] = []);
    list.push(humanMsg);
    emit("chat.message", humanMsg, {
      ...(projectId ? { projectId } : {}),
      ...(subAgentId ? { subAgentId } : {}),
    });

    const timer = setTimeout(() => {
      replyTimers.delete(timer);
      if (!connected) return;
      seqId += 1;
      const isWorker = channel === "sub_agent";
      const replyMsg: Record<string, unknown> = {
        id: `msg-sc-reply-${seqId}`,
        seqId,
        channel,
        ...(projectId ? { projectId } : {}),
        ...(subAgentId ? { subAgentId } : {}),
        senderKind: isWorker ? "worker" : "anna",
        senderName: isWorker ? "WORKER" : "ANNA",
        subtag: isWorker ? "Showcase Worker" : "Global Console",
        contentMd: isWorker
          ? `收到指令：「${text.slice(0, 80)}」。当前为 **Showcase 纯前端演示模式**，所有交互均在内存中即时响应，零后台进程与磁盘写入。`
          : `已收到：「${text.slice(0, 80)}」。\n\n当前运行于 **ANNA Showcase 纯前端模式**——你可以自由切换 8 套自然撞色主题、16 色彩虹强调色、明暗模式、中英文、简报 V2、代码 Diff 与 8 色日历来截取不同风格的宣传图。`,
        createdAt: Date.now(),
        meta: {
          cli: "antigravity",
          modelId: "gemini-4-neon",
          thinking: "high",
        },
      };
      list.push(replyMsg);
      emit("chat.message", replyMsg, {
        ...(projectId ? { projectId } : {}),
        ...(subAgentId ? { subAgentId } : {}),
      });
    }, 320);
    replyTimers.add(timer);
    return { message: humanMsg, turnId: null, queued: null };
  }

  function handleRpcSync(method: string, params: Record<string, unknown> = {}): unknown {
    switch (method) {
      case "system.hello":
        return {
          daemonVersion: "0.9.8-showcase",
          pid: runtimeInfo.pid,
          port: 0,
          instanceId: "showcase-memory-inst-1",
          osPlatform: "win32",
          osRelease: "10.0.26100",
          osArch: "x64",
          currentSeqId: seqId,
          syncMode: "full_snapshot",
          snapshot: data.snapshot,
        };

      case "system.status": {
        const status: DaemonDiagnosticStatus = {
          pid: runtimeInfo.pid,
          port: 0,
          uptimeMs: 7_420_000,
          sqliteWalSeq: seqId,
          activeProcesses: 2,
          mcpToolsCount: 14,
          breakerActive: Boolean(systemStateRef.breakerActive),
          totalCostUsd: 4.86,
          version: "0.9.8-showcase",
          osPlatform: "win32",
          osRelease: "10.0.26100",
          osArch: "x64",
          host: "127.0.0.1",
          wsUrl: runtimeInfo.wsUrl,
          instanceId: "showcase-memory-inst-1",
          startedAt: data.now - 7_420_000,
          annaRunning: false,
          mcpHealthy: true,
          mcpActiveSessions: 3,
          mcpHandshakedSessions: 3,
          mcpTotalRequests: 248,
          mcpTotalToolCalls: 94,
          mcpLastError: null,
          warmAcpSessions: 3,
          runningWorkersCount: 2,
          runningWorkers: [
            {
              id: SHOWCASE_AGENT_IDS.nebulaGpu,
              code: "GPU-OPT",
              projectId: SHOWCASE_PROJECT_IDS.nebula,
              projectName: "Nebula Engine",
              taskTitle: "优化 WebGPU 实例化渲染管线与 FrameGraph 屏障合并",
              cliDriver: "antigravity",
            },
            {
              id: SHOWCASE_AGENT_IDS.orbitRollout,
              code: "GW-OPS",
              projectId: SHOWCASE_PROJECT_IDS.orbit,
              projectName: "Orbit Cloud",
              taskTitle: "实现零停机蓝绿切换与边缘限流器熔断",
              cliDriver: "antigravity",
            },
          ],
          interruptedWorkersCount: 0,
          interruptedWorkers: [],
          lastRefreshedAt: Date.now(),
        };
        return status;
      }

      case "system.setTheme":
        return { ok: true };

      case "system.toggleBreaker": {
        const next = Boolean(params.active);
        systemStateRef.breakerActive = next;
        emit("system.breakerChanged", { breakerActive: next });
        return { ok: true, breakerActive: next };
      }

      case "system.checkUpdate":
      case "system.updateStatus":
        return {
          supported: true,
          available: false,
          updating: false,
          currentCommit: "9a4f2c1",
          latestCommit: "9a4f2c1",
          latestSubject: "feat(desktop): natural contrasting theme system",
          sourceRepoPath: null,
          installDir: null,
        };

      case "theme.list":
      case "theme.reload":
        return {
          ...createDefaultThemeCatalog(),
          themesDir: "showcase://themes",
          loadedAt: Date.now(),
          revision: 1,
        };

      case "theme.openDir":
        return { opened: true, path: "showcase://themes" };

      case "settings.update": {
        Object.assign(settingsRef, params);
        return { ok: true, settings: { ...settingsRef } };
      }

      case "chat.history": {
        const channel = params.channel === "sub_agent" ? "sub_agent" : "anna";
        const subAgentId = typeof params.subAgentId === "string" ? params.subAgentId : "";
        const key = channel === "sub_agent" && subAgentId ? `subagent:${subAgentId}` : "anna";
        const list = data.chatHistory[key] ?? [];
        return { messages: list.slice(), hasMore: false };
      }

      case "chat.send":
        return handleChatSend(params);

      case "chat.abort":
        return { ok: true };

      case "chat.queue.list":
        return { queues: {} };

      case "chat.queue.promote":
      case "chat.queue.cancel":
      case "chat.queue.edit":
        return { promoted: false, items: [] };

      case "cli.usage": {
        const checkedAt = Date.now();
        return {
          antigravityUsageQuotaEnabled: settingsRef.antigravityUsageQuotaEnabled !== false,
          usage: {
            antigravity: { ...data.usage.antigravity, checkedAt },
            claude: { ...data.usage.claude, checkedAt },
            codex: { ...data.usage.codex, checkedAt },
          },
        };
      }

      case "cli.list":
        return { drivers: data.snapshot.cliSupply };

      case "cli.checkUpdates":
        return { updates: [] };

      case "cli.setDefault": {
        const scope = typeof params.scope === "string" ? params.scope : "";
        const cli = typeof params.cli === "string" ? params.cli : "";
        if (scope === "provider" && cli) {
          const patch =
            params.patch && typeof params.patch === "object"
              ? (params.patch as Record<string, unknown>)
              : {};
          const prevConfigs =
            settingsRef.providerConfigs && typeof settingsRef.providerConfigs === "object"
              ? (settingsRef.providerConfigs as Record<string, Record<string, unknown>>)
              : {};
          settingsRef.providerConfigs = {
            ...prevConfigs,
            [cli]: {
              ...(prevConfigs[cli] ?? {}),
              ...(typeof patch.enabled === "boolean" ? { enabled: patch.enabled } : {}),
              ...(typeof patch.extraArgs === "string" ? { extraArgs: patch.extraArgs } : {}),
              ...(typeof patch.defaultModelId === "string" ? { defaultModelId: patch.defaultModelId } : {}),
              ...(typeof patch.defaultThinking === "string" ? { defaultThinking: patch.defaultThinking } : {}),
              ...(typeof patch.defaultContext === "string" ? { defaultContext: patch.defaultContext } : {}),
              ...(typeof patch.defaultFast === "boolean" ? { defaultFast: patch.defaultFast } : {}),
            },
          };
          return { ok: true, settings: { ...settingsRef } };
        }
        if (scope === "global_default" && cli) {
          settingsRef.defaultCliDriver = cli;
          return { ok: true, settings: { ...settingsRef } };
        }
        if (scope === "anna" && cli) {
          systemStateRef.annaCliDriver = cli;
          const prevAnna =
            systemStateRef.annaBotSettings && typeof systemStateRef.annaBotSettings === "object"
              ? (systemStateRef.annaBotSettings as Record<string, unknown>)
              : {};
          systemStateRef.annaBotSettings = {
            ...prevAnna,
            cli,
            ...(typeof params.modelId === "string" ? { modelId: params.modelId } : {}),
            ...(typeof params.thinking === "string" ? { thinking: params.thinking } : {}),
            ...(typeof params.context === "string"
              ? { context: params.context }
              : typeof params.contextWindow === "string"
                ? { context: params.contextWindow }
                : {}),
            ...(typeof params.fast === "boolean"
              ? { fast: params.fast }
              : typeof params.fastMode === "boolean"
                ? { fast: params.fastMode }
                : {}),
          };
          return { ok: true, settings: { ...settingsRef } };
        }
        return { ok: true };
      }

      case "worktree.diff":
        return buildWorktreeDiffResponse(
          typeof params.subAgentId === "string" ? params.subAgentId : undefined,
          typeof params.commitSha === "string" ? params.commitSha : undefined,
        );

      case "worktree.annotateLine": {
        const subAgentId = typeof params.subAgentId === "string" ? params.subAgentId : "";
        const spec = findDiff(subAgentId);
        spec.annotations.push({
          id: `ann-sc-${Date.now()}`,
          filePath: String(params.filePath ?? spec.files[0]?.filePath ?? ""),
          lineIndex: Number(params.lineIndex ?? 0),
          oldLine: typeof params.oldLine === "number" ? params.oldLine : null,
          newLine: typeof params.newLine === "number" ? params.newLine : Number(params.line ?? 1),
          commentText: String(params.commentText ?? params.body ?? ""),
          status: "sent",
          createdAt: Date.now(),
        });
        return { ok: true };
      }

      case "taskCard.list":
        return { cards: taskCardsRef.slice() };

      case "taskCard.archiveExempt": {
        const cardId = String(params.cardId ?? "");
        const card = taskCardsRef.find((c) => c.id === cardId);
        if (card) {
          card.status = "archived";
          card.archivedAt = Date.now();
          card.updatedAt = Date.now();
          emit("taskCard.updated", { card });
        }
        return { card: card ?? taskCardsRef[0] };
      }

      case "taskCard.confirmDelivery": {
        const cardId = String(params.cardId ?? "");
        const card = taskCardsRef.find((c) => c.id === cardId);
        const now = Date.now();
        let matchedAgent: Record<string, unknown> | null = null;
        if (card) {
          card.status = "archived";
          card.archivedAt = now;
          card.updatedAt = now;
          card.releaseId = null;
          card.livePhase = null;
          card.liveSummary = null;
          card.items = card.items.map((it) => ({ ...it, checked: true, updatedAt: now }));
          emit("taskCard.updated", { card });
          if (card.subAgentId) {
            for (const proj of projectsRef) {
              const list = Array.isArray(proj.subAgents)
                ? (proj.subAgents as Array<Record<string, unknown>>)
                : [];
              const sa = list.find((a) => String(a.id ?? "") === card.subAgentId);
              if (sa) {
                sa.status = "waiting";
                if (Array.isArray(sa.checklist)) {
                  sa.checklist = (sa.checklist as Array<Record<string, unknown>>).map((it) =>
                    it.archived
                      ? it
                      : { ...it, status: "done", archived: true, archivedAt: now, updatedAt: now },
                  );
                }
                matchedAgent = sa;
                emit("subagent.updated", { subAgent: sa });
                break;
              }
            }
          }
        }
        return { card: card ?? taskCardsRef[0], subAgent: matchedAgent };
      }

      case "release.list":
        return { releases: releasesRef.slice() };

      case "release.preview":
        return buildReleasePreview(
          String(params.projectId ?? SHOWCASE_PROJECT_IDS.kite),
          typeof params.profileId === "string" ? params.profileId : undefined,
        );

      case "release.create":
      case "release.confirm":
      case "release.record":
        return settleShowcaseRelease(
          String(params.projectId ?? SHOWCASE_PROJECT_IDS.kite),
          typeof params.profileId === "string"
            ? params.profileId
            : typeof params.channelId === "string"
              ? params.channelId
              : undefined,
          typeof params.version === "string" ? params.version : undefined,
        );

      case "release.archive": {
        const releaseId = String(params.releaseId ?? "");
        const rel = releasesRef.find((r) => r.id === releaseId);
        if (rel) {
          rel.archivedAt = Date.now();
          rel.updatedAt = Date.now();
          emit("release.updated", { release: rel });
        }
        return { release: rel ?? releasesRef[0] };
      }

      case "deliverables.list":
        return { deliverables: deliverablesRef.slice() };

      case "deliverables.markViewed": {
        const id = String(params.id ?? "");
        const item = deliverablesRef.find((d) => d.id === id);
        if (item) {
          item.viewedAt = item.viewedAt ?? Date.now();
          item.updatedAt = Date.now();
        }
        return { deliverable: item };
      }

      case "deliverables.archive": {
        const id = String(params.id ?? "");
        const item = deliverablesRef.find((d) => d.id === id);
        if (item) {
          item.status = "archived";
          item.archivedAt = Date.now();
          item.updatedAt = Date.now();
        }
        return { deliverable: item };
      }

      case "deliverables.unarchive": {
        const id = String(params.id ?? "");
        const item = deliverablesRef.find((d) => d.id === id);
        if (item) {
          item.status = "pending";
          item.archivedAt = null;
          item.updatedAt = Date.now();
        }
        return { deliverable: item };
      }

      case "deliverables.archiveAll": {
        const nowTs = Date.now();
        let count = 0;
        for (const d of deliverablesRef) {
          if (d.status === "pending") {
            d.status = "archived";
            d.archivedAt = nowTs;
            d.updatedAt = nowTs;
            count += 1;
          }
        }
        return { archivedCount: count, deliverables: deliverablesRef.slice() };
      }

      case "deliverables.delete": {
        const id = String(params.id ?? params.deliverableId ?? "");
        const idx = deliverablesRef.findIndex((d) => d.id === id);
        if (idx >= 0) deliverablesRef.splice(idx, 1);
        return { deleted: true, deliverableId: id };
      }

      case "decision.resolve": {
        const decisionId = String(params.decisionId ?? "");
        const chosenId = String(params.chosenOptionId ?? params.optionId ?? "");
        const card = pendingDecisionsRef.find((c) => String(c.id) === decisionId);
        if (card) {
          card.status = "resolved";
          card.chosenOptionId = chosenId;
          card.resolvedAt = Date.now();
        }
        return { status: "resolved", card };
      }

      case "calendar.addEvent": {
        const ev = params.event as CalendarEvent | undefined;
        if (ev && ev.id && !calendarRef.some((x) => x.id === ev.id)) {
          calendarRef.push(ev);
        }
        return { ok: true, events: calendarRef.slice() };
      }

      case "calendar.updateEvent": {
        const id = String(params.eventId ?? "");
        const merged = params.event as CalendarEvent | undefined;
        const idx = calendarRef.findIndex((x) => x.id === id);
        if (idx >= 0 && merged) {
          calendarRef[idx] = { ...calendarRef[idx]!, ...merged };
        }
        return { ok: true, events: calendarRef.slice() };
      }

      case "calendar.toggleEvent": {
        const id = String(params.eventId ?? "");
        const item = calendarRef.find((x) => x.id === id);
        if (item) item.done = !item.done;
        return { ok: true };
      }

      case "calendar.deleteEvent": {
        const id = String(params.eventId ?? "");
        const idx = calendarRef.findIndex((x) => x.id === id);
        if (idx >= 0) calendarRef.splice(idx, 1);
        return { ok: true };
      }

      case "bookmark.list":
        return { bookmarks: data.bookmarks.slice() };

      case "bookmark.add": {
        const b = (params.bookmark ?? params) as Record<string, unknown>;
        const rec = { id: String(b.id ?? `bm-${Date.now()}`), ...b };
        data.bookmarks.unshift(rec);
        return { bookmark: rec, bookmarks: data.bookmarks.slice() };
      }

      case "bookmark.delete": {
        const id = String(params.bookmarkId ?? params.id ?? "");
        const idx = data.bookmarks.findIndex((x) => String(x.id) === id);
        if (idx >= 0) data.bookmarks.splice(idx, 1);
        return { ok: true, bookmarks: data.bookmarks.slice() };
      }

      case "fs.readFile": {
        const reqPath = String(params.path ?? "").replace(/\\/g, "/");
        for (const [key, vf] of Object.entries(data.virtualFiles)) {
          if (reqPath === key || reqPath.endsWith(`/${key}`) || reqPath.endsWith(vf.name)) {
            return {
              path: key,
              name: vf.name,
              kind: vf.kind,
              content: vf.content,
              language: vf.language,
            };
          }
        }
        return {
          path: reqPath || "README.md",
          name: (reqPath.split("/").pop() || "README.md"),
          kind: "md",
          content: `# Showcase Preview\n\n虚拟文件 \`${reqPath}\`（纯前端内存演示模式，未访问本地磁盘）。`,
          language: "markdown",
        };
      }

      case "fs.openPath":
        return {
          ok: true,
          path: String(params.path ?? ""),
          mode: String(params.mode ?? "reveal"),
          isDirectory: false,
        };

      case "fs.listDrives":
        return { drives: [{ path: "D:/" }] };

      case "fs.listDir": {
        const dirPath = String(params.path ?? "").replace(/\\/g, "/");
        if (dirPath.includes("nebula-engine")) {
          return {
            path: dirPath,
            entries: [
              { name: "crates", isDir: true, path: `${dirPath}/crates` },
              { name: "docs", isDir: true, path: `${dirPath}/docs` },
              { name: "docs/nebula-render-architecture-review.md", isDir: false, path: "docs/nebula-render-architecture-review.md" },
              { name: "Cargo.toml", isDir: false, path: `${dirPath}/Cargo.toml` },
            ],
          };
        }
        return {
          path: dirPath,
          entries: [
            { name: "src", isDir: true, path: `${dirPath}/src` },
            { name: "docs", isDir: true, path: `${dirPath}/docs` },
            { name: "README.md", isDir: false, path: `${dirPath}/README.md` },
          ],
        };
      }

      case "audit.stats":
      case "audit.usageStats":
        return buildAuditStatsFromTurns(data.auditFinishedTurns, undefined, []);

      case "audit.list":
        return { items: data.auditEntries.slice(), hasMore: false };

      case "memory.getGlobal":
        return { version: 24, items: globalMemoryRef.slice() };

      case "memory.addGlobal": {
        const item = {
          id: `gmem-${Date.now()}`,
          category: String(params.category ?? "preference"),
          content: String(params.content ?? ""),
          versionAdded: 25,
          createdAt: Date.now(),
        };
        globalMemoryRef.push(item);
        return { version: 25, item };
      }

      case "memory.deleteGlobal": {
        const id = String(params.id ?? "");
        const idx = globalMemoryRef.findIndex((x) => String(x.id) === id);
        if (idx >= 0) globalMemoryRef.splice(idx, 1);
        return { ok: true };
      }

      case "memory.getProject":
        return {
          version: 12,
          items: [
            {
              id: "pmem-1",
              category: "verified_fact",
              content: "所有业务改动必须在隔离 Git Worktree 中验证通过后再合入主干。",
              versionAdded: 10,
              createdAt: data.now - 3 * SHOWCASE_DAY_MS,
            },
          ],
        };

      case "skills.list":
        return { skills: data.snapshot.skills };

      case "remote.getConfig":
        return { config: { ...data.remoteConfig } };

      case "remote.listDevices":
        return { devices: data.remoteDevices.slice() };

      case "remote.listPeers":
        return { peers: data.remotePeers.slice() };

      case "remote.pingPeer": {
        const pid = String(params.peerId ?? "");
        const peer = data.remotePeers.find((p) => p.id === pid) ?? data.remotePeers[0];
        if (!peer) return { ok: false, latencyMs: null, error: "Peer not found" };
        const updated = { ...peer, status: "online" as const, latencyMs: 12, lastSeenAt: Date.now(), lastError: null };
        return { peer: updated, ok: true, latencyMs: 12, error: null };
      }

      case "remote.getPeerOverview": {
        const pid = String(params.peerId ?? "");
        const peer = data.remotePeers.find((p) => p.id === pid) ?? data.remotePeers[0];
        return {
          overview: {
            peerId: pid,
            hostId: peer?.hostId ?? "host_showcase_peer",
            hostName: peer?.hostName ?? "Remote ANNA",
            customName: peer?.customName ?? null,
            status: peer?.status ?? "online",
            activeTransport: peer?.activeTransport ?? "lan",
            fetchedAt: Date.now(),
            health: {
              ok: (peer?.status ?? "online") === "online",
              version: peer?.remoteVersion ?? "0.14.2",
              uptimeMs: 3_600_000,
              latencyMs: peer?.latencyMs ?? 12,
            },
            projects: [],
            workers: [],
            activeWorkersCount: peer?.activeWorkersCount ?? peer?.activeWorkerCount ?? 0,
          },
        };
      }

      case "remote.sendPrompt": {
        const pid = String(params.peerId ?? "");
        const prompt = String(params.prompt ?? "");
        const peer = data.remotePeers.find((p) => p.id === pid);
        return {
          ok: true,
          peerId: pid,
          hostId: peer?.hostId,
          hostName: peer?.hostName,
          turnId: `turn_sc_${Date.now().toString(36)}`,
          queued: false,
          replyPreview: prompt.slice(0, 80),
          error: null,
        };
      }

      case "fastsh.getStatus":
        return { ...data.fastshStatus };

      case "tools.cargo.getStatus":
      case "tools.cargo.setConfig": {
        const cargoHomeDir =
          typeof params.cargoHomeDir === "string" && params.cargoHomeDir.trim()
            ? params.cargoHomeDir.trim()
            : null;
        return {
          supported: true,
          enabled: false,
          installed: false,
          cargoHomeDir,
          effectiveTargetsDir: cargoHomeDir
            ? `${cargoHomeDir.replace(/[\\/]+$/, "")}\\targets`
            : "C:\\Users\\demo\\.cargo\\targets",
          resolvedTargetsDir: null,
          binaryPath: null,
          managedPath: "C:\\Users\\demo\\.anna\\tools\\huacnlee-cargo\\cargo.exe",
          managedDir: "C:\\Users\\demo\\.anna\\tools\\huacnlee-cargo",
          version: null,
          rawVersionOutput: null,
          latestVersion: "0.103.0-3",
          releaseUrl: "https://github.com/huacnlee/cargo/releases/tag/v0.103.0-3",
          repoUrl: "https://github.com/huacnlee/cargo",
          updateAvailable: false,
          updateLabel: null,
          checkedAt: Date.now(),
          checkError: null,
          installing: false,
          installProgress: null,
          lastError: null,
        };
      }

      case "mcp.list":
        return { servers: data.mcpServers.slice() };

      case "botGroup.update": {
        const gid = String(params.groupId ?? "");
        const grp = botGroupsRef.find((g) => String(g.id) === gid);
        if (grp && typeof params.collapsed === "boolean") {
          grp.collapsed = params.collapsed;
        }
        return { ok: true, groups: botGroupsRef.slice() };
      }

      case "plugin.package.list":
        return { packages: [], plugins: [] };

      case "plugin.association.status":
      case "plugin.association.ensure":
        return { supported: true, registered: true };

      case "plugin.agent.list":
        return { agents: [], canCreate: false };

      default:
        return { ok: true };
    }
  }

  return {
    get wsUrl() {
      return runtimeInfo.wsUrl;
    },
    getRuntimeInfo() {
      return runtimeInfo;
    },
    getLastConnectError() {
      return null;
    },
    getHttpConnection() {
      return null;
    },
    async uploadAttachment(att: ChatAttachment): Promise<ChatAttachment> {
      return att;
    },
    async connect(
      onStateChange: (state: DaemonConnectionState) => void,
      onServerEvent?: (event: unknown) => void,
    ): Promise<DaemonConnectionState> {
      connected = true;
      eventHandler = onServerEvent ?? null;
      onStateChange("connected");
      return "connected";
    },
    disconnect() {
      connected = false;
      eventHandler = null;
      for (const t of replyTimers) {
        clearTimeout(t);
      }
      replyTimers.clear();
    },
    sendRpc(method: string, params: Record<string, unknown>): boolean {
      if (!connected) return false;
      try {
        handleRpcSync(method, params);
        return true;
      } catch {
        return false;
      }
    },
    callRpc<T = unknown>(
      method: string,
      params: Record<string, unknown> = {},
    ): Promise<T> {
      if (!connected) {
        return Promise.reject(new Error(`Showcase transport disconnected: ${method}`));
      }
      return Promise.resolve(handleRpcSync(method, params) as T);
    },
    async openInIde(_ide: IdeId, _projectPath: string, _relativeFilePath: string, _line?: number): Promise<boolean> {
      return true;
    },
    hookList: (scope?: string) => {
      handleRpcSync("hook.list", scope ? { scope } : {});
      return true;
    },
    hookUpsert: (rule) => {
      handleRpcSync("hook.upsert", { rule });
      return true;
    },
    hookDelete: (hookId) => {
      handleRpcSync("hook.delete", { hookId });
      return true;
    },
    hookToggle: (hookId, enabled) => {
      handleRpcSync("hook.toggle", { hookId, enabled });
      return true;
    },
    hookTest: (hookId) => {
      handleRpcSync("hook.test", { hookId });
      return true;
    },
    scheduleList: () => true,
    scheduleUpsert: () => true,
    scheduleDelete: () => true,
    scheduleToggle: () => true,
    scheduleRunNow: () => true,
    cliAccountStatus: (_cli: CliDriverId) => true,
    cliLogin: (_cli: CliDriverId) => true,
    cliLogout: (_cli: CliDriverId) => true,
    cliSwitchAccount: (_cli: CliDriverId) => true,
    cliAddAccount: (_cli: CliDriverId) => true,
  };
}
