import type { CliDriverId } from "./domain.ts";

/** Active CLI sync targets (Claude retired 2026-12-17; strictly excluded from write targets). */
export type SkillCliTarget = Exclude<CliDriverId, "claude">;

export const ACTIVE_SKILL_CLI_TARGETS: readonly SkillCliTarget[] = [
  "antigravity",
  "codex",
  "opencode",
] as const;

/** Backwards-compatible superset of SkillSource in domain.ts. */
export type SkillSource =
  | "anna-managed"
  | "global-agents"
  | "global-agy"
  | "global-codex"
  | "global-opencode"
  | "global-claude"
  | "project-agents"
  | "project-codex"
  | "project-opencode"
  | "project-anna"
  | "project-claude"
  | "builtin-agy"
  | "builtin-codex"
  | "builtin";

export type SkillOriginKind =
  | "local_dir"
  | "skill_md"
  | "github_repo"
  | "git_url"
  | "zip_archive"
  | "agent_authored"
  | "external_discovered"
  | "project_vcs"
  | "system_builtin";

export type SkillImportSourceKind =
  | "local_path"
  | "github"
  | "git_url"
  | "zip"
  | "skill_md";

export type SkillScope = "global" | "targeted";

export interface SkillBindingsDTO {
  groupIds: string[];
  projectIds: string[];
  subAgentIds: string[];
}

export interface SkillGroupDTO {
  id: string;
  name: string;
  color: string | null;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

export type SkillHealthIssueCode =
  | "broken_junction"
  | "duplicate_drift"
  | "duplicate_redundant"
  | "invalid_frontmatter"
  | "shadowed_by_higher"
  | "unmanaged_conflict"
  | "legacy_claude_only";

export interface SkillHealthIssueDTO {
  code: SkillHealthIssueCode;
  severity: "info" | "warn" | "error";
  message: string;
  affectedPaths?: string[];
}

export interface SkillCliSyncStateDTO {
  cli: SkillCliTarget;
  targeted: boolean;
  active: boolean;
  linkMode: "junction" | "physical" | "builtin" | "worktree_scoped" | "missing" | "conflict";
  targetPath: string | null;
}

export interface SkillDuplicateLocationDTO {
  source: SkillSource;
  path: string;
  sha256: string;
  isJunction: boolean;
  sizeBytes?: number;
}

/** Lightweight catalog row (~500 bytes JSON; safe for Settings list & fast diffing, zero SKILL.md body). */
export interface SkillCatalogEntryDTO {
  id: string;
  slug: string;
  name: string;
  displayName?: string;
  description: string;
  shortDescription?: string;
  version?: string | null;
  homepage?: string | null;
  managed: boolean;
  readOnly: boolean;
  enabled: boolean;
  source: SkillSource;
  originKind: SkillOriginKind;
  canonicalPath: string;
  skillMdPath: string;
  skillMdSha256: string;
  treeDigest?: string | null;
  scope: SkillScope;
  bindings: SkillBindingsDTO;
  groupId: string | null;
  tags: string[];
  cliTargets: SkillCliTarget[];
  cliSyncStates: SkillCliSyncStateDTO[];
  hasScripts: boolean;
  hasOpenAiYaml: boolean;
  allowImplicitInvocation: boolean;
  sourceUrl?: string | null;
  sourceSubpath?: string | null;
  trackedRef?: string | null;
  installedCommit?: string | null;
  latestUpstreamCommit?: string | null;
  updateAvailable: boolean;
  duplicateLocations: SkillDuplicateLocationDTO[];
  healthIssues: SkillHealthIssueDTO[];
  sizeBytes: number;
  updatedAt: number;
}

export interface SkillCatalogSummaryDTO {
  total: number;
  enabled: number;
  managed: number;
  updatesAvailable: number;
  issuesCount: number;
  reclaimableDuplicateBytes: number;
}

export interface SkillCatalogSnapshotDTO {
  revision: number;
  catalogHash: string;
  annaSkillsDir: string;
  entries: SkillCatalogEntryDTO[];
  groups: SkillGroupDTO[];
  allTags: string[];
  summary: SkillCatalogSummaryDTO;
  scannedAt: number;
}

export interface SkillSecurityRiskItemDTO {
  code:
    | "bundled_executable_script"
    | "undeclared_external_mcp"
    | "suspicious_shell_pipe"
    | "credential_path_reference"
    | "hidden_unicode_or_comment_directive";
  riskLevel: "low" | "medium" | "high" | "critical";
  fileRelPath: string;
  line?: number;
  snippet: string;
  explanation: string;
}

export interface SkillSecurityScanResultDTO {
  highestRisk: "none" | "low" | "medium" | "high" | "critical";
  requiresDecisionApproval: boolean;
  executableFiles: string[];
  declaredMcpDependencies: Array<{ name: string; url?: string }>;
  risks: SkillSecurityRiskItemDTO[];
}

export interface SkillFileEntryDTO {
  relPath: string;
  sizeBytes: number;
  kind: "entrypoint" | "script" | "reference" | "asset" | "config" | "other";
}

/** On-demand full payload returned ONLY by `skills.inspect` (never broadcast in catalog). */
export interface SkillDetailDTO {
  entry: SkillCatalogEntryDTO;
  bodyMd: string;
  rawFrontmatter: string;
  files: SkillFileEntryDTO[];
  totalFolderBytes: number;
  securityScan: SkillSecurityScanResultDTO;
}

export interface SkillImportCandidateDTO {
  subpath: string;
  slug: string;
  name: string;
  description: string;
  skillMdSha256: string;
  hasScripts: boolean;
  fileCount: number;
  alreadyInstalled: boolean;
  existingSha256?: string | null;
  securityScan: SkillSecurityScanResultDTO;
}

export interface SkillImportPreviewResultDTO {
  sourceKind: SkillImportSourceKind;
  resolvedSource: string;
  trackedRef?: string | null;
  commitSha?: string | null;
  candidates: SkillImportCandidateDTO[];
  securityScan: SkillSecurityScanResultDTO;
}

export interface SkillUpdateCheckItemDTO {
  skillId: string;
  slug: string;
  currentCommit: string | null;
  latestCommit: string | null;
  hasUpdate: boolean;
  reason?: string;
}

export interface SkillReloadResultDTO {
  catalog: SkillCatalogSnapshotDTO;
  repairedLinks: number;
  removedDangling: number;
  reloadedScopeKeys: string[];
  markedRunningScopeKeys: string[];
  catalogHashChanged: boolean;
}

export interface ParsedSkillFrontmatter {
  hasFrontmatter: boolean;
  rawFrontmatter: string;
  bodyMd: string;
  name: string;
  description: string;
  shortDescription?: string;
  version?: string | null;
  homepage?: string | null;
  tags: string[];
  invalidFrontmatter: boolean;
}

const RESERVED_SLUGS = new Set([
  ".system",
  ".trash",
  ".snapshots",
  ".git",
  "con",
  "prn",
  "aux",
  "nul",
  "com1",
  "com2",
  "com3",
  "com4",
  "com5",
  "com6",
  "com7",
  "com8",
  "com9",
  "lpt1",
  "lpt2",
  "lpt3",
  "lpt4",
  "lpt5",
  "lpt6",
  "lpt7",
  "lpt8",
  "lpt9",
]);

const VALID_SKILL_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export function isValidSkillSlug(slug: string): boolean {
  if (!slug || !VALID_SKILL_SLUG_RE.test(slug)) return false;
  if (slug.includes("..") || slug.startsWith(".") || slug.endsWith(".")) return false;
  const baseName = slug.split(".")[0]?.toLowerCase() ?? slug.toLowerCase();
  if (RESERVED_SLUGS.has(slug.toLowerCase()) || RESERVED_SLUGS.has(baseName)) return false;
  return true;
}

export function normalizeSkillSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/['"`]/g, "")
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-._]+|[-._]+$/g, "")
    .replace(/\.{2,}/g, ".")
    .slice(0, 64);
  if (isValidSkillSlug(cleaned)) return cleaned;
  const fallback = `skill-${cleaned.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}`.slice(0, 64);
  if (isValidSkillSlug(fallback)) return fallback;
  return "custom-skill";
}

export function normalizeSkillTags(tags: readonly string[] | null | undefined): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim().replace(/\s+/g, " ").slice(0, 40);
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= 24) break;
  }
  return out;
}

export function normalizeSkillCliTargets(
  targets: readonly string[] | null | undefined,
): SkillCliTarget[] {
  if (!Array.isArray(targets) || targets.length === 0) {
    return [...ACTIVE_SKILL_CLI_TARGETS];
  }
  const seen = new Set<SkillCliTarget>();
  for (const t of targets) {
    if (t === "antigravity" || t === "codex" || t === "opencode") {
      seen.add(t);
    }
  }
  return seen.size > 0 ? Array.from(seen) : [...ACTIVE_SKILL_CLI_TARGETS];
}

export function emptySkillBindings(): SkillBindingsDTO {
  return { groupIds: [], projectIds: [], subAgentIds: [] };
}

export function normalizeSkillBindings(
  bindings?: Partial<SkillBindingsDTO> | null,
): SkillBindingsDTO {
  const dedupe = (arr: unknown): string[] => {
    if (!Array.isArray(arr)) return [];
    return Array.from(
      new Set(arr.filter((v): v is string => typeof v === "string" && v.trim().length > 0).map((v) => v.trim())),
    );
  };
  return {
    groupIds: dedupe(bindings?.groupIds),
    projectIds: dedupe(bindings?.projectIds),
    subAgentIds: dedupe(bindings?.subAgentIds),
  };
}

function unquoteYamlScalar(raw: string): string {
  const s = raw.trim();
  if (s.length >= 2) {
    if (s.startsWith('"') && s.endsWith('"')) {
      try {
        return JSON.parse(s) as string;
      } catch {
        return s.slice(1, -1).replace(/\\"/g, '"').replace(/\\n/g, "\n");
      }
    }
    if (s.startsWith("'") && s.endsWith("'")) {
      return s.slice(1, -1).replace(/''/g, "'");
    }
  }
  return s;
}

function parseInlineYamlList(raw: string): string[] {
  const inner = raw.trim().replace(/^\[/, "").replace(/\]$/, "").trim();
  if (!inner) return [];
  const items: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (quote) {
      if (ch === quote && inner[i - 1] !== "\\") {
        quote = null;
      }
      cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === ",") {
      const val = unquoteYamlScalar(cur);
      if (val) items.push(val);
      cur = "";
    } else {
      cur += ch;
    }
  }
  const last = unquoteYamlScalar(cur);
  if (last) items.push(last);
  return items;
}

function foldYamlBlockLines(lines: string[], style: ">" | "|"): string {
  // Trim common leading indentation from non-empty lines
  let minIndent = Infinity;
  for (const line of lines) {
    if (line.trim().length === 0) continue;
    const m = line.match(/^(\s*)/);
    const indent = m?.[1]?.length ?? 0;
    if (indent < minIndent) minIndent = indent;
  }
  const stripped =
    minIndent === Infinity
      ? lines.map(() => "")
      : lines.map((l) => (l.trim().length === 0 ? "" : l.slice(minIndent)));

  if (style === "|") {
    return stripped.join("\n").trim();
  }

  // Folded scalar (`>` / `>-` / `>+`): join adjacent non-empty lines with a single space,
  // preserve paragraph breaks (empty lines) and extra-indented lines.
  const out: string[] = [];
  let paragraph = "";
  const flushParagraph = () => {
    if (paragraph) {
      out.push(paragraph);
      paragraph = "";
    }
  };
  for (const line of stripped) {
    if (line.trim().length === 0) {
      flushParagraph();
    } else if (/^\s+/.test(line)) {
      flushParagraph();
      out.push(line.trimEnd());
    } else {
      paragraph = paragraph ? `${paragraph} ${line.trim()}` : line.trim();
    }
  }
  flushParagraph();
  return out.join("\n").trim();
}

/**
 * Zero-dependency YAML frontmatter parser supporting block scalars (`>`, `>-`, `|+`, `|`, `|-`),
 * indented continuation lines, inline/block lists, and nested `metadata:` sub-keys.
 */
export function parseSkillFrontmatter(raw: string, fallbackName: string): ParsedSkillFrontmatter {
  const normalized = raw.replace(/^\uFEFF/, "");
  const fmMatch = normalized.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  const hasFrontmatter = Boolean(fmMatch);
  const rawFrontmatter = fmMatch?.[1] ?? "";
  const bodyMd = hasFrontmatter ? normalized.slice(fmMatch![0].length) : normalized;

  let name = fallbackName;
  let description = "";
  let shortDescription: string | undefined;
  let version: string | null = null;
  let homepage: string | null = null;
  let tags: string[] = [];
  let invalidFrontmatter = false;

  if (hasFrontmatter && rawFrontmatter.trim().length > 0) {
    const lines = rawFrontmatter.split(/\r?\n/);
    const kv = new Map<string, string>();
    const metaKv = new Map<string, string>();
    const listFields = new Map<string, string[]>();

    let i = 0;
    while (i < lines.length) {
      const line = lines[i]!;
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) {
        i++;
        continue;
      }

      // Top-level key (zero leading indent)
      const topMatch = line.match(/^([A-Za-z0-9_-]+)[ \t]*:[ \t]*(.*)$/);
      if (!topMatch) {
        i++;
        continue;
      }

      const key = topMatch[1]!.toLowerCase();
      const rest = topMatch[2]!.trim();

      // Nested metadata block (`metadata:` with empty rest)
      if (key === "metadata" && rest === "") {
        i++;
        while (i < lines.length) {
          const subLine = lines[i]!;
          if (subLine.trim().length > 0 && !/^\s+/.test(subLine)) break;
          const subMatch = subLine.match(/^\s+([A-Za-z0-9_-]+)[ \t]*:[ \t]*(.*)$/);
          if (subMatch) {
            const subKey = subMatch[1]!.toLowerCase();
            const subRest = subMatch[2]!.trim();
            if (/^[>|][+-]?\d*$/.test(subRest)) {
              const style: ">" | "|" = subRest.startsWith("|") ? "|" : ">";
              const blockLines: string[] = [];
              const baseIndent = (subLine.match(/^(\s*)/)?.[1]?.length ?? 2) + 1;
              i++;
              while (i < lines.length) {
                const nextLine = lines[i]!;
                if (nextLine.trim().length === 0) {
                  blockLines.push("");
                  i++;
                  continue;
                }
                const nextIndent = nextLine.match(/^(\s*)/)?.[1]?.length ?? 0;
                if (nextIndent < baseIndent) break;
                blockLines.push(nextLine);
                i++;
              }
              metaKv.set(subKey, foldYamlBlockLines(blockLines, style));
              continue;
            }
            metaKv.set(subKey, unquoteYamlScalar(subRest));
          }
          i++;
        }
        continue;
      }

      // Block scalar (`>`, `>-`, `>+`, `|`, `|-`, `|+`)
      if (/^[>|][+-]?\d*$/.test(rest)) {
        const style: ">" | "|" = rest.startsWith("|") ? "|" : ">";
        const blockLines: string[] = [];
        i++;
        while (i < lines.length) {
          const nextLine = lines[i]!;
          if (nextLine.trim().length === 0) {
            blockLines.push("");
            i++;
            continue;
          }
          if (!/^\s+/.test(nextLine)) break;
          blockLines.push(nextLine);
          i++;
        }
        kv.set(key, foldYamlBlockLines(blockLines, style));
        continue;
      }

      // Inline array (`tags: [a, b]`)
      if (rest.startsWith("[") && rest.endsWith("]")) {
        listFields.set(key, parseInlineYamlList(rest));
        i++;
        continue;
      }

      // Empty value followed by block list (`- item`) or indented continuation lines
      if (rest === "") {
        const collectedList: string[] = [];
        const continuation: string[] = [];
        i++;
        while (i < lines.length) {
          const nextLine = lines[i]!;
          if (nextLine.trim().length === 0) {
            i++;
            continue;
          }
          const listItem = nextLine.match(/^\s*-\s+(.*)$/);
          if (listItem) {
            collectedList.push(unquoteYamlScalar(listItem[1]!));
            i++;
            continue;
          }
          if (/^\s+/.test(nextLine)) {
            continuation.push(nextLine);
            i++;
            continue;
          }
          break;
        }
        if (collectedList.length > 0) {
          listFields.set(key, collectedList);
        } else if (continuation.length > 0) {
          kv.set(key, foldYamlBlockLines(continuation, ">"));
        }
        continue;
      }

      // Plain or quoted scalar, possibly followed by indented continuation lines
      let val = unquoteYamlScalar(rest);
      i++;
      const cont: string[] = [];
      while (i < lines.length) {
        const nextLine = lines[i]!;
        if (nextLine.trim().length === 0) break;
        if (!/^\s+/.test(nextLine)) break;
        if (/^\s*-\s+/.test(nextLine)) break;
        cont.push(nextLine.trim());
        i++;
      }
      if (cont.length > 0) {
        val = `${val} ${cont.join(" ")}`.trim();
      }
      kv.set(key, val);
    }

    const parsedName = kv.get("name")?.trim();
    if (parsedName) name = parsedName;

    const parsedDesc = kv.get("description")?.trim();
    if (parsedDesc) description = parsedDesc;

    shortDescription =
      kv.get("short-description")?.trim() ||
      metaKv.get("short-description")?.trim() ||
      metaKv.get("short_description")?.trim() ||
      undefined;

    version = kv.get("version")?.trim() || metaKv.get("version")?.trim() || null;
    homepage = kv.get("homepage")?.trim() || metaKv.get("homepage")?.trim() || null;

    const rawTags = listFields.get("tags") ?? (kv.get("tags") ? kv.get("tags")!.split(",") : []);
    tags = normalizeSkillTags(rawTags);

    if (!parsedName && !parsedDesc) {
      invalidFrontmatter = true;
    }
  } else if (normalized.startsWith("---")) {
    // Unclosed frontmatter fence
    invalidFrontmatter = true;
  }

  if (!description) {
    const bodyLines = bodyMd
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith("#") && !l.startsWith("```") && !l.startsWith("---"));
    description = (bodyLines[0] ?? `Skill ${name}`).slice(0, 360);
  }

  return {
    hasFrontmatter,
    rawFrontmatter,
    bodyMd,
    name,
    description: description.replace(/\s+\n/g, "\n").trim(),
    shortDescription,
    version,
    homepage,
    tags,
    invalidFrontmatter,
  };
}

/**
 * Generates clean, valid SKILL.md text with safe block-scalar YAML frontmatter.
 */
export function buildSkillMarkdownDocument(input: {
  name: string;
  description: string;
  bodyMd: string;
  version?: string | null;
  tags?: string[];
}): string {
  const rawBody = input.bodyMd.replace(/^\uFEFF/, "");
  const cleanBody = rawBody
    .replace(/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n)?/, "")
    .trimStart();

  const safeName = JSON.stringify(input.name.trim());
  const descLines = input.description
    .replace(/\r\n/g, "\n")
    .trim()
    .split("\n");

  const fmLines: string[] = ["---", `name: ${safeName}`];
  if (descLines.length > 1 || input.description.includes(":") || input.description.includes('"')) {
    fmLines.push("description: >-");
    for (const line of descLines) {
      fmLines.push(`  ${line.trimEnd()}`);
    }
  } else {
    fmLines.push(`description: ${JSON.stringify(descLines[0] ?? "")}`);
  }
  if (input.version?.trim()) {
    fmLines.push(`version: ${JSON.stringify(input.version.trim())}`);
  }
  const cleanTags = normalizeSkillTags(input.tags);
  if (cleanTags.length > 0) {
    fmLines.push(`tags: [${cleanTags.map((t) => JSON.stringify(t)).join(", ")}]`);
  }
  fmLines.push("---", "");

  return `${fmLines.join("\n")}${cleanBody.length > 0 ? `${cleanBody}\n` : ""}`;
}

export type SkillCategoryFilter =
  | "all"
  | "managed"
  | "project"
  | "discovered"
  | "issues"
  | "builtin";

export interface SkillCatalogFilterInput {
  query?: string;
  category?: SkillCategoryFilter;
  groupId?: string | null; // "__ungrouped__" means groupId === null
  tag?: string | null;
  cli?: SkillCliTarget | "all";
}

export function isProjectSkillSource(source: SkillSource): boolean {
  return (
    source === "project-agents" ||
    source === "project-codex" ||
    source === "project-opencode" ||
    source === "project-anna" ||
    source === "project-claude"
  );
}

export function isBuiltinSkillSource(source: SkillSource): boolean {
  return source === "builtin-agy" || source === "builtin-codex" || source === "builtin";
}

/**
 * Shared pure catalog filter consumed by both Desktop and Mobile panels (Single Source of Truth).
 */
export function filterSkillCatalogEntries(
  entries: readonly SkillCatalogEntryDTO[],
  filter: SkillCatalogFilterInput,
): SkillCatalogEntryDTO[] {
  const q = (filter.query ?? "").trim().toLowerCase();
  const category = filter.category ?? "all";
  const groupId = filter.groupId ?? null;
  const tagLower = filter.tag ? filter.tag.trim().toLowerCase() : null;
  const cli = filter.cli ?? "all";

  return entries.filter((entry) => {
    if (category === "managed" && !entry.managed) return false;
    if (category === "project" && !isProjectSkillSource(entry.source)) return false;
    if (
      category === "discovered" &&
      (entry.managed || isProjectSkillSource(entry.source) || isBuiltinSkillSource(entry.source))
    ) {
      return false;
    }
    if (
      category === "issues" &&
      entry.healthIssues.length === 0 &&
      !entry.updateAvailable
    ) {
      return false;
    }
    if (category === "builtin" && !isBuiltinSkillSource(entry.source)) return false;

    if (groupId === "__ungrouped__") {
      if (entry.groupId !== null) return false;
    } else if (groupId) {
      if (entry.groupId !== groupId) return false;
    }

    if (tagLower) {
      const hasTag = entry.tags.some((t) => t.toLowerCase() === tagLower);
      if (!hasTag) return false;
    }

    if (cli !== "all") {
      const activeOrTargeted = entry.cliSyncStates.some((s) => s.cli === cli && (s.active || s.targeted));
      if (!activeOrTargeted) return false;
    }

    if (q) {
      const hay = [
        entry.name,
        entry.slug,
        entry.displayName ?? "",
        entry.description,
        entry.shortDescription ?? "",
        entry.source,
        ...entry.tags,
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }

    return true;
  });
}
