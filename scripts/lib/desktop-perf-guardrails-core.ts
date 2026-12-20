/**
 * Pure static 120FPS & Low-Memory Perf Guardrail scanner (zero Node-only imports so both
 * CLI scripts and QuickJS/nsh unit tests can run it).
 */

export interface PerfGuardrailViolation {
  rule: "no-new-raf" | "no-rounded-overflow-hidden" | "no-new-permanent-keepalive";
  file: string;
  line: number;
  detail: string;
}

/**
 * Audited existing non-animation JS `requestAnimationFrame(` sites (frame coalescing / layout
 * hydration only — all ticker/carousel/pane animation loops have been migrated to native
 * `createAnimatedValue` in P1 #7 & C-158).
 */
export const ALLOWED_RAF_COUNTS: Readonly<Record<string, number>> = {
  "apps/desktop/src/WorkbenchApp.tsx": 1,
  "apps/desktop/src/client/streamPacer.ts": 1,
  "apps/desktop/src/components/CalendarPane.tsx": 1,
  "apps/desktop/src/components/ChatView.tsx": 3,
  "apps/desktop/src/components/MeasuredReveal.tsx": 1,
};

/**
 * Audited existing rounded clipping shells (`borderRadius` + `overflow: "hidden"` on the same
 * style object: circular avatars, progress tracks, modals, popovers, sliding viewports).
 * New inner rounded cards MUST NOT add `overflow: "hidden"`.
 */
export const ALLOWED_ROUNDED_CLIP_COUNTS: Readonly<Record<string, number>> = {
  "apps/desktop/src/components/BootSplash.tsx": 1,
  "apps/desktop/src/components/ChatView.tsx": 13,
  "apps/desktop/src/components/ContextMenu.tsx": 1,
  "apps/desktop/src/components/DeliverablesPanel.tsx": 1,
  "apps/desktop/src/components/LeftSidebar.tsx": 1,
  "apps/desktop/src/components/MarkdownMessage.tsx": 1,
  "apps/desktop/src/components/MemoryView.tsx": 1,
  "apps/desktop/src/components/MessageQuotePills.tsx": 2,
  "apps/desktop/src/components/Modals.tsx": 3,
  "apps/desktop/src/components/ModelPicker.tsx": 1,
  "apps/desktop/src/components/SettingsAuditTab.tsx": 1,
  "apps/desktop/src/components/SettingsFastshCard.tsx": 3,
  "apps/desktop/src/components/SettingsRemoteTab.tsx": 1,
  "apps/desktop/src/components/SlidingTabs.tsx": 1,
  "apps/desktop/src/components/TerminalView.tsx": 1,
  "apps/desktop/src/components/TopBar.tsx": 6,
  "apps/desktop/src/components/calendar/CalendarViews.tsx": 1,
  "apps/desktop/src/components/calendar/EventComposer.tsx": 2,
  "apps/desktop/src/theme/nord.ts": 2,
};

/** Only high-frequency Chat / Briefing slots may use permanent `keepAliveIds` (C-050). */
export const ALLOWED_PERMANENT_KEEPALIVE_IDS: Readonly<Record<string, readonly string[]>> = {
  "apps/desktop/src/components/CenterStage.tsx": ["chat"],
  "apps/desktop/src/components/ChatView.tsx": ["global", "agent"],
  "apps/desktop/src/components/RightPane.tsx": ["overview"],
};

function stripCommentsPreserveLines(source: string): string {
  let out = "";
  let i = 0;
  const n = source.length;
  let quote: string | null = null;
  while (i < n) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (quote) {
      out += ch;
      if (ch === "\\" && i + 1 < n) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < n && source[i] !== "\n") {
        out += " ";
        i += 1;
      }
      continue;
    }
    if (ch === "/" && next === "*") {
      out += "  ";
      i += 2;
      while (i < n && !(source[i] === "*" && source[i + 1] === "/")) {
        out += source[i] === "\n" ? "\n" : " ";
        i += 1;
      }
      if (i < n) {
        out += "  ";
        i += 2;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function lineNumberAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

export function scanSourceTextForGuardrails(
  relPath: string,
  rawSource: string,
  opts?: {
    allowedRaf?: Readonly<Record<string, number>>;
    allowedRoundedClip?: Readonly<Record<string, number>>;
    allowedKeepAlive?: Readonly<Record<string, readonly string[]>>;
  },
): {
  violations: PerfGuardrailViolation[];
  rafCount: number;
  roundedClipCount: number;
  keepAliveIds: string[];
} {
  const allowedRaf = opts?.allowedRaf ?? ALLOWED_RAF_COUNTS;
  const allowedRoundedClip = opts?.allowedRoundedClip ?? ALLOWED_ROUNDED_CLIP_COUNTS;
  const allowedKeepAlive = opts?.allowedKeepAlive ?? ALLOWED_PERMANENT_KEEPALIVE_IDS;

  const clean = stripCommentsPreserveLines(rawSource);
  const rawLines = rawSource.split(/\r?\n/);
  const violations: PerfGuardrailViolation[] = [];

  // 1) JS requestAnimationFrame(
  const rafLines: number[] = [];
  const rafRe = /\brequestAnimationFrame\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = rafRe.exec(clean)) !== null) {
    rafLines.push(lineNumberAt(clean, m.index));
  }
  const maxRaf = allowedRaf[relPath] ?? 0;
  if (rafLines.length > maxRaf) {
    for (const line of rafLines.slice(maxRaf)) {
      violations.push({
        rule: "no-new-raf",
        file: relPath,
        line,
        detail: `New requestAnimationFrame( call (${rafLines.length} > allowed ${maxRaf}); use native createMotion / createAnimatedValue instead.`,
      });
    }
  }

  // 2) Same style object literal combining non-zero borderRadius + overflow: "hidden"
  const clipLines: number[] = [];
  const overflowRe = /\boverflow\s*:\s*["']hidden["']/g;
  while ((m = overflowRe.exec(clean)) !== null) {
    let depth = 0;
    let start = m.index;
    while (start > 0) {
      const ch = clean[start];
      if (ch === "}") depth += 1;
      else if (ch === "{") {
        if (depth === 0) break;
        depth -= 1;
      }
      start -= 1;
    }
    depth = 0;
    let end = m.index;
    while (end < clean.length) {
      const ch = clean[end];
      if (ch === "{") depth += 1;
      else if (ch === "}") {
        if (depth === 0) break;
        depth -= 1;
      }
      end += 1;
    }
    const block = clean.slice(start, end + 1);
    const radiusMatch = /\bborderRadius\s*:\s*([^,}\n]+)/.exec(block);
    if (!radiusMatch || radiusMatch[1]!.trim() === "0") continue;
    const line = lineNumberAt(clean, m.index);
    const prevRaw = rawLines[Math.max(0, line - 2)] ?? "";
    const curRaw = rawLines[line - 1] ?? "";
    if (
      curRaw.includes("perf-guardrail:allow-rounded-clip") ||
      prevRaw.includes("perf-guardrail:allow-rounded-clip")
    ) {
      continue;
    }
    clipLines.push(line);
  }
  const maxClip = allowedRoundedClip[relPath] ?? 0;
  if (clipLines.length > maxClip) {
    for (const line of clipLines.slice(maxClip)) {
      violations.push({
        rule: "no-rounded-overflow-hidden",
        file: relPath,
        line,
        detail: `Rounded container combines borderRadius + overflow: "hidden" (${clipLines.length} > allowed ${maxClip}); triggers D2D PushLayer offscreen surface.`,
      });
    }
  }

  // 3) Permanent (non-TTL) keepAliveIds in both object literals and JSX props
  const keepAliveIds: string[] = [];
  const kaRe = /\bkeepAliveIds\s*(?::|=\s*\{)\s*\[([^\]]*)\]/g;
  while ((m = kaRe.exec(clean)) !== null) {
    const line = lineNumberAt(clean, m.index);
    const ids = Array.from(m[1]!.matchAll(/["']([^"']+)["']/g), (x) => x[1]!);
    keepAliveIds.push(...ids);
    const allowedIds = allowedKeepAlive[relPath];
    if (!allowedIds) {
      violations.push({
        rule: "no-new-permanent-keepalive",
        file: relPath,
        line,
        detail: `New permanent keepAliveIds: [${ids.join(", ")}] is disallowed; use SlidingTabs 15s TTL keep-alive instead.`,
      });
      continue;
    }
    const disallowed = ids.filter((id) => !allowedIds.includes(id));
    if (disallowed.length > 0) {
      violations.push({
        rule: "no-new-permanent-keepalive",
        file: relPath,
        line,
        detail: `Permanent keepAliveIds contains disallowed slot(s) [${disallowed.join(", ")}] (allowed: [${allowedIds.join(", ")}]).`,
      });
    }
  }

  return {
    violations,
    rafCount: rafLines.length,
    roundedClipCount: clipLines.length,
    keepAliveIds,
  };
}
