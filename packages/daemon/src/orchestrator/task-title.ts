/**
 * Pure task-intent title normalization for the right-hand task list.
 * Ensures every displayed `taskTitle` / `step.title` / arena `title` is a concise,
 * single-sentence intent summary rather than a multi-line prompt, redline clause,
 * prerequisite reading block, or markdown section header.
 */

const MAX_TASK_TITLE_LENGTH = 80;
const MIN_SENTENCE_CUT_LENGTH = 6;
const MIN_CLAUSE_CUT_RATIO = 0.5;

/**
 * Exact section/template headings (after stripping markdown & trailing punctuation/colons)
 * that should be skipped when scanning for the actual task intent.
 */
const BOILERPLATE_EXACT_TITLES = new Set([
  "必须先读与绝对红线",
  "必须先读",
  "绝对红线",
  "先完整阅读",
  "前置阅读",
  "必守红线",
  "必守红线与历史拍板决议",
  "历史拍板决议",
  "红线",
  "红线约束",
  "注意事项",
  "注意",
  "统一构建/测试工具",
  "统一构建与测试工具",
  "严格隔离测试环境变量",
  "现象与已知根因线索",
  "现象与根因",
  "已知根因线索",
  "执行步骤与技术要求",
  "执行步骤",
  "技术要求",
  "具体要求",
  "任务规格书",
  "任务规格",
  "任务说明",
  "背景",
  "背景说明",
  "背景与目标",
  "工作摘要",
  "交付摘要",
  "验证结果",
  "验证要求",
  "验收标准",
  "修改范围",
  "路径范围",
  "notes",
  "note",
  "summary",
  "verification",
  "background",
  "context",
  "requirements",
  "redline",
  "redlines",
  "rules",
  "constraints",
  "prerequisites",
  "must read",
  "important",
  "warning",
  "caution",
  "task spec",
  "deliverables",
  "acceptance criteria",
  "steps",
  "execution steps",
]);

/**
 * Prefix patterns that mark template / redline / prerequisite lines inside multi-line inputs.
 */
const BOILERPLATE_PREFIX_PATTERNS: readonly RegExp[] = [
  /^(?:必须先读与绝对红线|必须先读|绝对红线|先完整阅读|前置阅读|必守红线|红线约束|红线|注意事项|统一构建[\/与]测试工具|严格隔离测试环境变量|现象与已知根因线索|执行步骤与技术要求|任务规格书|工作摘要|交付摘要|验证结果)(?:\s|[:：\-—，,、]|$)/i,
  /^(?:严格限定修改范围|严禁触碰|严禁直接|绝对禁止|请先完整阅读|请先阅读)/,
  /^(?:严禁)(?:\s|[:：，,、]|$)/,
  /^(?:notes?|summary|verification|redlines?|prerequisites?|must\s+read|important|warning|caution)\s*[:：\-—]/i,
];

function stripLineMarkdown(line: string): string {
  let s = line.trim();
  if (!s) return "";

  // Skip code fence delimiters & horizontal rules
  if (/^`{3,}/.test(s) || /^~{3,}/.test(s) || /^[-*_=]{3,}$/.test(s)) {
    return "";
  }

  // Strip leading blockquotes, markdown headings, and list prefixes (can be nested e.g. `## 1. foo`)
  let prev = "";
  while (s !== prev) {
    prev = s;
    s = s
      .replace(/^>\s*/, "")
      .replace(/^#{1,6}\s+/, "")
      .replace(/^[-*•]\s+/, "")
      .replace(/^\d+[.)、]\s+/, "")
      .trim();
  }

  // Strip inline markdown: links, bold, code, strikethrough
  s = s
    .replace(/\[([^\]]+)\]\((?:[^()\s]+|\([^()]*\))*\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1");

  // Normalize internal whitespace
  return s.replace(/[\t ]+/g, " ").trim();
}

function isBoilerplateLine(cleanedLine: string, isMultiLine: boolean): boolean {
  if (!cleanedLine) return true;

  // Strip decorative wrappers like 【...】 or [...] or trailing colons for exact heading check
  const bare = cleanedLine
    .replace(/^[【\[（(]+/, "")
    .replace(/[】\]）)]+$/, "")
    .replace(/[:：\-—]+$/, "")
    .trim()
    .toLowerCase();

  if (BOILERPLATE_EXACT_TITLES.has(bare)) {
    return true;
  }

  if (isMultiLine) {
    for (const pattern of BOILERPLATE_PREFIX_PATTERNS) {
      if (pattern.test(cleanedLine)) {
        return true;
      }
    }
  }

  return false;
}

function safeSliceByCodePoints(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const chars = Array.from(text);
  let out = "";
  for (const ch of chars) {
    if (out.length + ch.length > maxChars) break;
    out += ch;
  }
  return out;
}

function condenseToSingleSentence(line: string, maxLength = MAX_TASK_TITLE_LENGTH): string {
  const trimmed = line.trim();
  if (trimmed.length <= maxLength) {
    return trimmed;
  }

  // 1. Prefer cutting at the first sentence boundary (。；！？ or ASCII . ; ! ? followed by space/end)
  const sentenceEndMatch = trimmed.match(/[。；！？]|[.!?](?=\s|$)|;(?=\s|$)/);
  if (sentenceEndMatch && typeof sentenceEndMatch.index === "number") {
    const endIdx = sentenceEndMatch.index;
    const punct = sentenceEndMatch[0];
    const candidate =
      punct === "？" || punct === "?" || punct === "！" || punct === "!"
        ? trimmed.slice(0, endIdx + punct.length).trim()
        : trimmed.slice(0, endIdx).trim();
    if (candidate.length >= MIN_SENTENCE_CUT_LENGTH && candidate.length <= maxLength) {
      return candidate;
    }
  }

  // 2. Otherwise try to cut cleanly at a clause / word boundary in the latter half of the budget
  const budget = maxLength - 1; // reserve 1 char for ellipsis
  const head = safeSliceByCodePoints(trimmed, budget);
  const minClausePos = Math.floor(budget * MIN_CLAUSE_CUT_RATIO);
  const clauseRegex = /[，,、：:]|\s+[-—]\s+|\s+/g;
  let lastClausePos = -1;
  let m: RegExpExecArray | null;
  while ((m = clauseRegex.exec(head)) !== null) {
    if (m.index >= minClausePos) {
      lastClausePos = m.index;
    }
  }

  if (lastClausePos >= minClausePos) {
    return `${head.slice(0, lastClausePos).trimEnd()}…`;
  }

  return `${head.trimEnd()}…`;
}

/**
 * Returns true if the input consists solely of empty lines, code fences,
 * or known redline/boilerplate template headings with no substantive intent.
 */
export function isPureBoilerplateTitle(rawTitle: string): boolean {
  const raw = typeof rawTitle === "string" ? rawTitle : "";
  const rawLines = raw.split(/\r?\n/);
  const cleanedLines: string[] = [];
  const nonFenceLines: string[] = [];
  let inCodeFence = false;

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (/^`{3,}/.test(trimmed) || /^~{3,}/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    const cleaned = stripLineMarkdown(rawLine);
    if (!cleaned) continue;
    cleanedLines.push(cleaned);
    if (!inCodeFence) {
      nonFenceLines.push(cleaned);
    }
  }

  const scanLines = nonFenceLines.length > 0 ? nonFenceLines : cleanedLines;
  if (scanLines.length === 0) return true;
  const isMultiLine = scanLines.length > 1;
  return !scanLines.some((line) => !isBoilerplateLine(line, isMultiLine));
}

/**
 * Normalizes a raw task title into a concise, single-sentence intent summary suitable
 * for display in the task list.
 */
export function normalizeTaskIntentTitle(rawTitle: string, fallback?: string): string {
  const raw = typeof rawTitle === "string" ? rawTitle : "";
  const rawLines = raw.split(/\r?\n/);
  const cleanedLines: string[] = [];
  const nonFenceLines: string[] = [];
  let inCodeFence = false;

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (/^`{3,}/.test(trimmed) || /^~{3,}/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    const cleaned = stripLineMarkdown(rawLine);
    if (!cleaned) continue;
    cleanedLines.push(cleaned);
    if (!inCodeFence) {
      nonFenceLines.push(cleaned);
    }
  }

  const scanLines = nonFenceLines.length > 0 ? nonFenceLines : cleanedLines;
  const isMultiLine = scanLines.length > 1;
  const candidate = scanLines.find((line) => !isBoilerplateLine(line, isMultiLine));

  if (candidate) {
    return condenseToSingleSentence(candidate);
  }

  const fallbackText = typeof fallback === "string" ? stripLineMarkdown(fallback) : "";
  if (fallbackText) {
    return condenseToSingleSentence(fallbackText);
  }

  if (scanLines.length > 0) {
    return condenseToSingleSentence(scanLines[0]!);
  }

  return "";
}

export const MAX_CARD_SUMMARY_LENGTH = 100;

/**
 * Normalizes a human-readable expanded summary for task cards / checklist items:
 * - Strips fenced code blocks, Markdown headings/lists/bold/links/code, and redline/prompt boilerplate.
 * - Collapses substantive lines into clean prose.
 * - Strictly caps the output to `maxChars` Unicode code points (default 100).
 * - Returns `undefined` when empty or pure boilerplate.
 */
export function normalizeCardSummary(
  raw: string | null | undefined,
  maxChars = MAX_CARD_SUMMARY_LENGTH,
): string | undefined {
  if (typeof raw !== "string") return undefined;
  const limit = Math.max(1, Math.floor(maxChars));
  const rawLines = raw.split(/\r?\n/);
  const substantiveLines: string[] = [];
  let inCodeFence = false;

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (/^`{3,}/.test(trimmed) || /^~{3,}/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;
    const cleaned = stripLineMarkdown(rawLine);
    if (!cleaned) continue;
    substantiveLines.push(cleaned);
  }

  if (substantiveLines.length === 0) return undefined;
  const isMultiLine = substantiveLines.length > 1;
  const filtered = substantiveLines.filter((line) => !isBoilerplateLine(line, isMultiLine));
  if (filtered.length === 0) return undefined;

  const joined = filtered.join(" ").replace(/\s+/g, " ").trim();
  if (!joined) return undefined;

  const codePoints = Array.from(joined);
  if (codePoints.length <= limit) {
    return joined;
  }

  if (limit === 1) return "…";

  const budget = limit - 1; // reserve 1 code point for ellipsis
  const head = codePoints.slice(0, budget).join("");
  const minCutPos = Math.floor(head.length * 0.55);
  const boundaryRe = /[。；！？，,、：:]|\s+/g;
  let lastBoundary = -1;
  let m: RegExpExecArray | null;
  while ((m = boundaryRe.exec(head)) !== null) {
    if (m.index >= minCutPos) {
      lastBoundary = m.index;
    }
  }

  const clipped = lastBoundary >= minCutPos ? head.slice(0, lastBoundary).trimEnd() : head.trimEnd();
  return clipped ? `${clipped}…` : `${head.trimEnd()}…`;
}
