/**
 * Zero-dependency YAML Frontmatter extractor for Markdown documents (e.g. `SKILL.md`, docs).
 *
 * Extracts a leading `--- ... ---` YAML block ONLY when it sits at the very start of the
 * document and parses cleanly as valid YAML `key: value` entries — guaranteeing ordinary
 * Markdown horizontal rules (`---`) and Setext headings are never misclassified.
 */

export type FrontmatterValue =
  | { kind: "scalar"; value: string }
  | { kind: "list"; items: string[] }
  | { kind: "map"; entries: FrontmatterEntry[] };

export interface FrontmatterEntry {
  key: string;
  value: FrontmatterValue;
}

export interface ParsedMarkdownFrontmatter {
  /** Parsed top-level YAML frontmatter entries in original document order. */
  entries: FrontmatterEntry[];
  /** Raw YAML text between the opening and closing `---` lines. */
  rawFrontmatter: string;
  /** Markdown body starting immediately after the closing `---` line. */
  body: string;
}

export interface MarkdownFrontmatterExtractResult {
  frontmatter: ParsedMarkdownFrontmatter | null;
  /** Markdown body to hand to the Markdown renderer (original string when no valid frontmatter). */
  body: string;
}

const FRONTMATTER_BLOCK_RE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const YAML_KEY_LINE_RE =
  /^([ \t]*)([A-Za-z0-9_.-]+|"[^"\r\n]+"|'[^'\r\n]+')[ \t]*:(?:[ \t]+(.*)|[ \t]*)$/;
const YAML_BLOCK_SCALAR_RE = /^([>|])([+-]?)(\d*)[ \t]*(?:#.*)?$/;
const YAML_LIST_ITEM_RE = /^([ \t]*)-\s+(.*)$/;
const YAML_EMPTY_LIST_ITEM_RE = /^([ \t]*)-\s*$/;
const MAX_NESTING_DEPTH = 4;

function countIndent(line: string): number {
  let n = 0;
  while (n < line.length) {
    const ch = line[n];
    if (ch === " ") n += 1;
    else if (ch === "\t") n += 2;
    else break;
  }
  return n;
}

function stripYamlInlineComment(raw: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (quote) {
      if (ch === "\\" && quote === '"') {
        i += 1;
        continue;
      }
      if (ch === quote) {
        if (quote === "'" && raw[i + 1] === "'") {
          i += 1;
          continue;
        }
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "#" && (i === 0 || raw[i - 1] === " " || raw[i - 1] === "\t")) {
      return raw.slice(0, i).trimEnd();
    }
  }
  return raw.trimEnd();
}

function unescapeDoubleQuotedBody(body: string): string {
  let out = "";
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]!;
    if (ch === "\\" && i + 1 < body.length) {
      const next = body[i + 1]!;
      switch (next) {
        case '"':
          out += '"';
          i += 1;
          continue;
        case "\\":
          out += "\\";
          i += 1;
          continue;
        case "/":
          out += "/";
          i += 1;
          continue;
        case "n":
          out += "\n";
          i += 1;
          continue;
        case "r":
          out += "\r";
          i += 1;
          continue;
        case "t":
          out += "\t";
          i += 1;
          continue;
        case "'":
          out += "'";
          i += 1;
          continue;
        default:
          out += next;
          i += 1;
          continue;
      }
    }
    out += ch;
  }
  return out;
}

function isClosedDoubleQuoted(s: string): boolean {
  if (s.length < 2 || !s.startsWith('"') || !s.endsWith('"')) return false;
  let backslashes = 0;
  for (let i = s.length - 2; i >= 0 && s[i] === "\\"; i -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 0;
}

function isClosedSingleQuoted(s: string): boolean {
  if (s.length < 2 || !s.startsWith("'") || !s.endsWith("'")) return false;
  let quotes = 0;
  for (let i = s.length - 1; i >= 1 && s[i] === "'"; i -= 1) {
    quotes += 1;
  }
  return quotes % 2 === 1;
}

export function unquoteYamlFrontmatterScalar(raw: string): string {
  const s = stripYamlInlineComment(raw).trim();
  if (isClosedDoubleQuoted(s)) {
    try {
      return JSON.parse(s) as string;
    } catch {
      return unescapeDoubleQuotedBody(s.slice(1, -1));
    }
  }
  if (isClosedSingleQuoted(s)) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  return s;
}

function unquoteYamlKey(rawKey: string): string {
  const s = rawKey.trim();
  if (isClosedDoubleQuoted(s)) return unquoteYamlFrontmatterScalar(s);
  if (isClosedSingleQuoted(s)) return s.slice(1, -1).replace(/''/g, "'");
  return s;
}

function splitTopLevelYamlComma(inner: string): string[] {
  const parts: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  let bracketDepth = 0;
  let braceDepth = 0;

  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]!;
    if (quote) {
      cur += ch;
      if (ch === "\\" && quote === '"' && i + 1 < inner.length) {
        cur += inner[i + 1]!;
        i += 1;
        continue;
      }
      if (ch === quote) {
        if (quote === "'" && inner[i + 1] === "'") {
          cur += inner[i + 1]!;
          i += 1;
          continue;
        }
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === "[") {
      bracketDepth += 1;
      cur += ch;
    } else if (ch === "]") {
      bracketDepth = Math.max(0, bracketDepth - 1);
      cur += ch;
    } else if (ch === "{") {
      braceDepth += 1;
      cur += ch;
    } else if (ch === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
      cur += ch;
    } else if (ch === "," && bracketDepth === 0 && braceDepth === 0) {
      parts.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim().length > 0) {
    parts.push(cur);
  }
  return parts;
}

function parseInlineYamlArray(raw: string): string[] {
  const cleaned = stripYamlInlineComment(raw).trim();
  const inner = cleaned.slice(1, -1).trim();
  if (!inner) return [];
  const items: string[] = [];
  for (const part of splitTopLevelYamlComma(inner)) {
    const val = unquoteYamlFrontmatterScalar(part);
    if (val.length > 0) items.push(val);
  }
  return items;
}

function parseInlineYamlFlowMap(raw: string): FrontmatterEntry[] | null {
  const cleaned = stripYamlInlineComment(raw).trim();
  const inner = cleaned.slice(1, -1).trim();
  if (!inner) return [];
  const entries: FrontmatterEntry[] = [];
  for (const part of splitTopLevelYamlComma(inner)) {
    const m = YAML_KEY_LINE_RE.exec(part.trim());
    if (!m) return null;
    const key = unquoteYamlKey(m[2]!);
    const valRaw = (m[3] ?? "").trim();
    const cleanedVal = stripYamlInlineComment(valRaw).trim();
    if (cleanedVal.startsWith("[") && cleanedVal.endsWith("]")) {
      entries.push({ key, value: { kind: "list", items: parseInlineYamlArray(cleanedVal) } });
    } else {
      entries.push({ key, value: { kind: "scalar", value: unquoteYamlFrontmatterScalar(cleanedVal) } });
    }
  }
  return entries;
}

function foldYamlBlockScalarLines(
  lines: string[],
  style: ">" | "|",
  explicitIndent?: number,
): string {
  let stripIndent = explicitIndent && explicitIndent > 0 ? explicitIndent : Infinity;
  if (stripIndent === Infinity) {
    for (const line of lines) {
      if (line.trim().length === 0) continue;
      const ind = countIndent(line);
      if (ind < stripIndent) stripIndent = ind;
    }
  }
  const stripped =
    stripIndent === Infinity
      ? lines.map(() => "")
      : lines.map((line) => {
          if (line.trim().length === 0) return "";
          // Slice up to `stripIndent` leading whitespace columns
          let cols = 0;
          let idx = 0;
          while (idx < line.length && cols < stripIndent) {
            if (line[idx] === " ") {
              cols += 1;
              idx += 1;
            } else if (line[idx] === "\t") {
              cols += 2;
              idx += 1;
            } else {
              break;
            }
          }
          return line.slice(idx);
        });

  if (style === "|") {
    return stripped.join("\n").trimEnd();
  }

  // Folded scalar (`>`): join adjacent normal lines with a single space,
  // preserve blank-line paragraph breaks and extra-indented lines verbatim.
  const out: string[] = [];
  let paragraph = "";
  let pendingBlankLine = false;

  const flushParagraph = () => {
    if (paragraph) {
      out.push(paragraph);
      paragraph = "";
    }
  };

  for (const line of stripped) {
    if (line.trim().length === 0) {
      flushParagraph();
      if (out.length > 0) pendingBlankLine = true;
      continue;
    }
    if (/^\s+/.test(line)) {
      flushParagraph();
      if (pendingBlankLine) {
        out.push("");
        pendingBlankLine = false;
      }
      out.push(line.trimEnd());
      continue;
    }
    if (pendingBlankLine) {
      out.push("");
      pendingBlankLine = false;
    }
    paragraph = paragraph ? `${paragraph} ${line.trim()}` : line.trim();
  }
  flushParagraph();
  return out.join("\n").trim();
}

function findNextSignificantLine(lines: string[], startIndex: number): number {
  let i = startIndex;
  while (i < lines.length) {
    const trimmed = lines[i]!.trim();
    if (trimmed.length > 0 && !trimmed.startsWith("#")) return i;
    i += 1;
  }
  return -1;
}

function parseYamlMappingBlock(
  lines: string[],
  startIndex: number,
  expectedIndent: number,
  depth: number,
): { entries: FrontmatterEntry[]; nextIndex: number; valid: boolean } {
  const entries: FrontmatterEntry[] = [];
  let i = startIndex;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      i += 1;
      continue;
    }

    const indent = countIndent(line);
    if (indent < expectedIndent) {
      break;
    }
    if (indent > expectedIndent) {
      // Unexpected extra indentation outside a parent scalar/block -> not clean YAML
      return { entries: [], nextIndex: i, valid: false };
    }

    const keyMatch = YAML_KEY_LINE_RE.exec(line);
    if (!keyMatch) {
      return { entries: [], nextIndex: i, valid: false };
    }

    const key = unquoteYamlKey(keyMatch[2]!);
    const rawRest = keyMatch[3] ?? "";
    const trimmedRest = rawRest.trim();
    const restNoComment = stripYamlInlineComment(trimmedRest).trim();

    // 1) Block scalar (`>`, `>-`, `>+`, `|`, `|-`, `|+`)
    const blockMatch = YAML_BLOCK_SCALAR_RE.exec(trimmedRest);
    if (blockMatch) {
      const style: ">" | "|" = blockMatch[1] === "|" ? "|" : ">";
      const indentHint = blockMatch[3] ? Number.parseInt(blockMatch[3], 10) : undefined;
      const blockLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        const nextLine = lines[i]!;
        if (nextLine.trim().length === 0) {
          blockLines.push("");
          i += 1;
          continue;
        }
        if (countIndent(nextLine) <= expectedIndent) break;
        blockLines.push(nextLine);
        i += 1;
      }
      entries.push({
        key,
        value: {
          kind: "scalar",
          value: foldYamlBlockScalarLines(
            blockLines,
            style,
            indentHint ? expectedIndent + indentHint : undefined,
          ),
        },
      });
      continue;
    }

    // 2) Inline array (`tags: [a, b]`)
    if (restNoComment.startsWith("[") && restNoComment.endsWith("]")) {
      entries.push({
        key,
        value: { kind: "list", items: parseInlineYamlArray(restNoComment) },
      });
      i += 1;
      continue;
    }

    // 3) Inline flow mapping (`metadata: { version: "1.0", homepage: "https://..." }`)
    if (restNoComment.startsWith("{") && restNoComment.endsWith("}")) {
      const parsedFlowMap = parseInlineYamlFlowMap(restNoComment);
      if (parsedFlowMap) {
        entries.push({ key, value: { kind: "map", entries: parsedFlowMap } });
        i += 1;
        continue;
      }
    }

    // 4) Empty inline value -> look ahead for block list, nested map, or indented continuation
    if (restNoComment === "") {
      i += 1;
      const nextSig = findNextSignificantLine(lines, i);
      if (nextSig < 0) {
        entries.push({ key, value: { kind: "scalar", value: "" } });
        break;
      }
      const nextLine = lines[nextSig]!;
      const nextIndent = countIndent(nextLine);

      // 4a) Block list (`- item` at `nextIndent >= expectedIndent`)
      if (
        nextIndent >= expectedIndent &&
        (YAML_LIST_ITEM_RE.test(nextLine) || YAML_EMPTY_LIST_ITEM_RE.test(nextLine))
      ) {
        const listIndent = nextIndent;
        const items: string[] = [];
        i = nextSig;
        while (i < lines.length) {
          const cur = lines[i]!;
          const curTrimmed = cur.trim();
          if (!curTrimmed || curTrimmed.startsWith("#")) {
            i += 1;
            continue;
          }
          const curIndent = countIndent(cur);
          if (curIndent < listIndent) break;
          if (curIndent === listIndent) {
            const itemMatch = YAML_LIST_ITEM_RE.exec(cur);
            if (itemMatch) {
              let itemVal = unquoteYamlFrontmatterScalar(itemMatch[2]!);
              i += 1;
              // Collect indented continuation lines of this list item
              const itemCont: string[] = [];
              while (i < lines.length) {
                const contLine = lines[i]!;
                if (contLine.trim().length === 0) break;
                if (countIndent(contLine) <= listIndent) break;
                itemCont.push(contLine.trim());
                i += 1;
              }
              if (itemCont.length > 0) {
                itemVal = `${itemVal} ${itemCont.join(" ")}`.trim();
              }
              if (itemVal.length > 0) items.push(itemVal);
              continue;
            }
            if (YAML_EMPTY_LIST_ITEM_RE.test(cur)) {
              i += 1;
              continue;
            }
            break;
          }
          break;
        }
        entries.push({ key, value: { kind: "list", items } });
        continue;
      }

      // 4b) Nested mapping (`subKey: value` at `nextIndent > expectedIndent`)
      if (nextIndent > expectedIndent && depth < MAX_NESTING_DEPTH && YAML_KEY_LINE_RE.test(nextLine)) {
        const nested = parseYamlMappingBlock(lines, nextSig, nextIndent, depth + 1);
        if (!nested.valid) {
          return { entries: [], nextIndex: nested.nextIndex, valid: false };
        }
        entries.push({ key, value: { kind: "map", entries: nested.entries } });
        i = nested.nextIndex;
        continue;
      }

      // 4c) Indented continuation text under `key:`
      if (nextIndent > expectedIndent) {
        const contLines: string[] = [];
        i = nextSig;
        while (i < lines.length) {
          const cur = lines[i]!;
          if (cur.trim().length === 0) {
            contLines.push("");
            i += 1;
            continue;
          }
          if (countIndent(cur) <= expectedIndent) break;
          contLines.push(cur);
          i += 1;
        }
        entries.push({
          key,
          value: { kind: "scalar", value: foldYamlBlockScalarLines(contLines, ">") },
        });
        continue;
      }

      // Otherwise genuinely empty scalar value
      entries.push({ key, value: { kind: "scalar", value: "" } });
      continue;
    }

    // 5) Multi-line unclosed double-quoted or single-quoted scalar
    if (
      (restNoComment.startsWith('"') && !isClosedDoubleQuoted(restNoComment)) ||
      (restNoComment.startsWith("'") && !isClosedSingleQuoted(restNoComment))
    ) {
      const quoteChar = restNoComment[0] as '"' | "'";
      const isClosed = quoteChar === '"' ? isClosedDoubleQuoted : isClosedSingleQuoted;
      let combined = trimmedRest;
      i += 1;
      while (i < lines.length) {
        const nextLine = lines[i]!;
        const nextTrim = nextLine.trim();
        combined = nextTrim.length === 0 ? `${combined}\n` : `${combined} ${nextTrim}`;
        i += 1;
        const candidate = stripYamlInlineComment(combined).trim();
        if (isClosed(candidate)) {
          combined = candidate;
          break;
        }
      }
      entries.push({
        key,
        value: { kind: "scalar", value: unquoteYamlFrontmatterScalar(combined) },
      });
      continue;
    }

    // 6) Plain or single-line quoted scalar (with optional indented continuation lines for plain scalars)
    const wasQuoted = isClosedDoubleQuoted(restNoComment) || isClosedSingleQuoted(restNoComment);
    let scalarVal = unquoteYamlFrontmatterScalar(restNoComment);
    i += 1;
    if (!wasQuoted) {
      const cont: string[] = [];
      while (i < lines.length) {
        const nextLine = lines[i]!;
        if (nextLine.trim().length === 0) break;
        if (countIndent(nextLine) <= expectedIndent) break;
        if (YAML_LIST_ITEM_RE.test(nextLine)) break;
        cont.push(stripYamlInlineComment(nextLine.trim()).trim());
        i += 1;
      }
      const nonEmptyCont = cont.filter(Boolean);
      if (nonEmptyCont.length > 0) {
        scalarVal = `${scalarVal} ${nonEmptyCont.join(" ")}`.trim();
      }
    }
    entries.push({ key, value: { kind: "scalar", value: scalarVal } });
  }

  return { entries, nextIndex: i, valid: true };
}

/**
 * Extracts a valid leading YAML Frontmatter block (`--- ... ---`) from a Markdown document.
 *
 * Returns `{ frontmatter: null, body: markdown }` when the document does not start with a
 * valid YAML frontmatter block (so regular horizontal rules `---` are never affected).
 */
export function extractMarkdownFrontmatter(markdown: string): MarkdownFrontmatterExtractResult {
  if (!markdown) {
    return { frontmatter: null, body: markdown };
  }
  const normalized = markdown.charCodeAt(0) === 0xfeff ? markdown.slice(1) : markdown;
  if (!normalized.startsWith("---")) {
    return { frontmatter: null, body: markdown };
  }
  const match = FRONTMATTER_BLOCK_RE.exec(normalized);
  if (!match) {
    return { frontmatter: null, body: markdown };
  }
  const rawFrontmatter = match[1] ?? "";
  if (rawFrontmatter.trim().length === 0) {
    return { frontmatter: null, body: markdown };
  }

  const lines = rawFrontmatter.split(/\r?\n/);
  const parsed = parseYamlMappingBlock(lines, 0, 0, 0);
  if (!parsed.valid || parsed.entries.length === 0) {
    return { frontmatter: null, body: markdown };
  }

  const body = normalized.slice(match[0].length);
  return {
    frontmatter: {
      entries: parsed.entries,
      rawFrontmatter,
      body,
    },
    body,
  };
}
