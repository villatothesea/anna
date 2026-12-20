import { z } from "zod";

// ============================================================================
// Declarative Custom CLI Tool Registry Types (`~/.anna/tools/*.json`)
// ============================================================================

export type CustomToolFieldType = "toggle" | "dir" | "text" | "select";

export interface CustomToolFieldOption {
  value: string;
  label: string;
  description?: string;
  env?: Record<string, string>;
}

export interface CustomToolFieldSchema {
  key: string;
  label: string;
  type: CustomToolFieldType;
  defaultValue?: string | boolean;
  placeholder?: string;
  options?: CustomToolFieldOption[];
}

export interface CustomToolInstallCmdDTO {
  windows?: string;
  macos?: string;
  linux?: string;
}

export interface CustomToolManifestDTO {
  id: string;
  name: string;
  description?: string;
  homepage?: string;
  enabled: boolean;
  detectCmd?: string;
  versionRegex?: string;
  installCmd?: CustomToolInstallCmdDTO;
  fields?: CustomToolFieldSchema[];
  values?: Record<string, string | boolean>;
  env?: Record<string, string>;
  applyCmd?: string;
  agentHint?: string;
}

/** Alias for declarative custom CLI tool manifest definitions. */
export type CustomToolDefinitionDTO = CustomToolManifestDTO;

export interface CustomToolStatusDTO {
  id: string;
  installed: boolean;
  version?: string;
  resolvedEnv: Record<string, string>;
  lastCheckedAt?: number;
  error?: string;
}

export interface CustomToolEntryDTO {
  manifest: CustomToolManifestDTO;
  status: CustomToolStatusDTO;
}

export interface CustomToolApplyResultDTO {
  ran: boolean;
  ok: boolean;
  exitCode?: number;
  stdout?: string;
  stderr?: string;
  error?: string;
}

export interface CustomToolListResultDTO {
  tools: CustomToolEntryDTO[];
  toolsDir: string;
}

export interface CustomToolUpsertResultDTO {
  tool: CustomToolEntryDTO;
  filePath: string;
  applyResult?: CustomToolApplyResultDTO;
}

export interface CustomToolDeleteResultDTO {
  deleted: boolean;
  id: string;
}

export interface CustomToolDetectResultDTO {
  tools: CustomToolEntryDTO[];
  statuses: CustomToolStatusDTO[];
}

export type CustomToolManifestValidationResult =
  | { ok: true; manifest: CustomToolManifestDTO }
  | { ok: false; errors: string[] };

// ============================================================================
// Identifiers, Security Boundaries & Zod Schemas
// ============================================================================

/** Safe file-stem identifier for `~/.anna/tools/<id>.json` (lowercase alphanumeric, `.`, `_`, `-`). */
export const CUSTOM_TOOL_ID_PATTERN = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;
const WINDOWS_RESERVED_BASENAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const FIELD_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const TEMPLATE_PLACEHOLDER_RE = /{{\s*([A-Za-z0-9_.-]+)\s*}}/g;

/**
 * Core OS / runtime / ANNA isolation environment variables that custom CLI tools
 * must NEVER overwrite when injecting into Worker / CLI child processes.
 */
export const PROTECTED_CUSTOM_TOOL_ENV_KEYS = new Set<string>([
  "PATH",
  "PATHEXT",
  "COMSPEC",
  "SYSTEMROOT",
  "WINDIR",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "NODE_OPTIONS",
  "BUN_OPTIONS",
  "ELECTRON_RUN_AS_NODE",
  "BASH_ENV",
  "ENV",
  "PROMPT_COMMAND",
  "IFS",
  "ANNA_HOME",
  "ANNA_TOKEN",
  "ANNA_AUTH_TOKEN",
  "ANNA_RELAY_SECRET",
  "ANNA_ENDPOINT_SCRIPT",
  "ANNA_BASE_URL",
  "ANNA_ROLE",
  "ANNA_SUB_AGENT_ID",
  "ANNA_PROJECT_ROOT",
  "ANNA_WORKTREE_PATH",
  "ANNA_BRANCH",
  "ANNA_WORKTREE_BRANCH",
  "ANNA_PORT_OFFSET",
  "PORT",
  "VITE_PORT",
  "DEV_PORT",
]);

/** Validates a custom tool id against path traversal, null bytes, and Windows reserved filenames. */
export function isValidCustomToolId(id: string): boolean {
  if (typeof id !== "string" || id.length === 0 || id.length > 64) return false;
  if (id.trim() !== id) return false;
  if (id.includes("..") || id.includes("/") || id.includes("\\") || id.includes("\0")) return false;
  if (WINDOWS_RESERVED_BASENAME_RE.test(id)) return false;
  return CUSTOM_TOOL_ID_PATTERN.test(id);
}

/** Case-insensitive check against protected OS / ANNA security environment variables. */
export function isProtectedCustomToolEnvKey(key: string): boolean {
  return PROTECTED_CUSTOM_TOOL_ENV_KEYS.has(key.trim().toUpperCase());
}

/** Strips invalid keys, empty values, null bytes, and protected core system/ANNA security vars. */
export function filterSafeCustomToolEnv(env: Record<string, string>): Record<string, string> {
  const safe: Record<string, string> = {};
  for (const [rawKey, rawVal] of Object.entries(env)) {
    const key = rawKey.trim();
    if (!key || !ENV_KEY_PATTERN.test(key)) continue;
    if (isProtectedCustomToolEnvKey(key)) continue;
    if (typeof rawVal !== "string" || rawVal.includes("\0")) continue;
    const trimmed = rawVal.trim();
    if (!trimmed) continue;
    safe[key] = trimmed;
  }
  return safe;
}

export const CustomToolIdSchema = z
  .string()
  .min(1)
  .max(64)
  .refine(isValidCustomToolId, {
    message:
      "Invalid tool id: must be lowercase alphanumeric/._- (1-64 chars), without '..' or path separators or reserved names",
  });

export const CustomToolEnvMapSchema = z.record(
  z.string().regex(ENV_KEY_PATTERN, "Invalid environment variable key"),
  z.string().max(4096).refine((v) => !v.includes("\0"), "Environment variable value must not contain null bytes"),
);

export const CustomToolFieldOptionSchema = z.object({
  value: z.string().trim().min(1).max(160),
  label: z.string().trim().min(1).max(160),
  description: z.string().max(400).optional(),
  env: CustomToolEnvMapSchema.optional(),
});

export const CustomToolFieldZodSchema = z.object({
  key: z.string().regex(FIELD_KEY_PATTERN, "Invalid field key").max(64),
  label: z.string().trim().min(1).max(120),
  type: z.enum(["toggle", "dir", "text", "select"]),
  defaultValue: z.union([z.string().max(2048), z.boolean()]).optional(),
  placeholder: z.string().max(300).optional(),
  options: z.array(CustomToolFieldOptionSchema).max(64).optional(),
});

export const CustomToolInstallCmdSchema = z.object({
  windows: z.string().max(1000).optional(),
  macos: z.string().max(1000).optional(),
  linux: z.string().max(1000).optional(),
});

export const CustomToolManifestSchema = z.object({
  id: CustomToolIdSchema,
  name: z.string().trim().min(1).max(120),
  description: z.string().max(500).optional(),
  homepage: z.string().max(500).optional(),
  enabled: z.boolean(),
  detectCmd: z.string().max(1000).optional(),
  versionRegex: z.string().max(300).optional(),
  installCmd: CustomToolInstallCmdSchema.optional(),
  fields: z.array(CustomToolFieldZodSchema).max(32).optional(),
  values: z.record(z.string().min(1).max(64), z.union([z.string().max(2048), z.boolean()])).optional(),
  env: CustomToolEnvMapSchema.optional(),
  applyCmd: z.string().max(1000).optional(),
  agentHint: z.string().max(500).optional(),
}) satisfies z.ZodType<CustomToolManifestDTO, z.ZodTypeDef, unknown>;

// ============================================================================
// Pure Validation, Template Resolution & Prompt Hint Builders
// ============================================================================

/**
 * Validates and normalizes an unknown JSON payload into a `CustomToolManifestDTO`.
 * Rejects path-traversal ids, duplicate field keys, invalid `versionRegex`, and malformed `select` options.
 */
export function validateCustomToolManifest(raw: unknown): CustomToolManifestValidationResult {
  const parsed = CustomToolManifestSchema.safeParse(raw);
  if (!parsed.success) {
    const errors = parsed.error.issues.map((issue) => {
      const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
      return `${path}${issue.message}`;
    });
    return { ok: false, errors };
  }

  const manifest = parsed.data;
  const errors: string[] = [];

  if (manifest.versionRegex !== undefined && manifest.versionRegex.trim().length > 0) {
    try {
      // Verify the regex compiles cleanly before persisting.
      new RegExp(manifest.versionRegex);
    } catch (err) {
      errors.push(`versionRegex: invalid regular expression (${err instanceof Error ? err.message : String(err)})`);
    }
  }

  if (manifest.fields && manifest.fields.length > 0) {
    const seenKeys = new Set<string>();
    for (const field of manifest.fields) {
      if (seenKeys.has(field.key)) {
        errors.push(`fields.${field.key}: duplicate field key`);
      } else {
        seenKeys.add(field.key);
      }
      if (field.type === "select") {
        if (!field.options || field.options.length === 0) {
          errors.push(`fields.${field.key}: select field requires at least one option`);
        } else {
          const seenOptValues = new Set<string>();
          for (const opt of field.options) {
            if (seenOptValues.has(opt.value)) {
              errors.push(`fields.${field.key}.options: duplicate option value '${opt.value}'`);
            } else {
              seenOptValues.add(opt.value);
            }
          }
        }
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return { ok: true, manifest };
}

function formatTemplateFieldValue(value: string | boolean | undefined): string {
  if (typeof value === "boolean") {
    return value ? "1" : "";
  }
  if (typeof value === "string") {
    return value.trim();
  }
  return "";
}

function expandEnvTemplate(
  template: string,
  values: Record<string, string | boolean | undefined>,
): string {
  return template
    .replace(TEMPLATE_PLACEHOLDER_RE, (_match, key: string) => formatTemplateFieldValue(values[key]))
    .trim();
}

/**
 * Resolves a manifest's effective environment variables:
 * 1. Computes effective field values (`field.defaultValue` overlaid by `manifest.values`).
 * 2. Expands `{{fieldKey}}` placeholders in `manifest.env` (booleans: `true` -> `"1"`, `false` -> `""`).
 * 3. Merges `options[].env` from active `select` fields (also expanding `{{fieldKey}}` templates);
 *    an empty resolved string clears/omits that key.
 * 4. Drops empty values, invalid env keys, and (by default) protected system/ANNA security variables.
 */
export function resolveCustomToolEnv(
  manifest: CustomToolManifestDTO,
  options?: { includeProtected?: boolean },
): Record<string, string> {
  const effectiveValues: Record<string, string | boolean | undefined> = {};

  for (const field of manifest.fields ?? []) {
    if (field.defaultValue !== undefined) {
      effectiveValues[field.key] = field.defaultValue;
    }
  }
  for (const [key, val] of Object.entries(manifest.values ?? {})) {
    if (val !== undefined) {
      effectiveValues[key] = val;
    }
  }

  const resolved: Record<string, string> = {};
  const applyEntry = (rawKey: string, rawTemplate: string): void => {
    const key = rawKey.trim();
    if (!key || !ENV_KEY_PATTERN.test(key)) return;
    if (!options?.includeProtected && isProtectedCustomToolEnvKey(key)) return;
    if (typeof rawTemplate !== "string" || rawTemplate.includes("\0")) return;
    const expanded = expandEnvTemplate(rawTemplate, effectiveValues);
    if (!expanded) {
      delete resolved[key];
    } else {
      resolved[key] = expanded;
    }
  };

  for (const [key, template] of Object.entries(manifest.env ?? {})) {
    applyEntry(key, template);
  }

  for (const field of manifest.fields ?? []) {
    if (field.type !== "select" || !field.options?.length) continue;
    const activeVal = effectiveValues[field.key];
    if (typeof activeVal !== "string" || !activeVal.trim()) continue;
    const matchedOption = field.options.find((opt) => opt.value === activeVal);
    if (!matchedOption?.env) continue;
    for (const [key, template] of Object.entries(matchedOption.env)) {
      applyEntry(key, template);
    }
  }

  return resolved;
}

const MAX_SINGLE_TOOL_HINT_CHARS = 200;

/**
 * Builds a deterministic, compact one-line summary of `agentHint` across all enabled tools
 * for injection into Worker prompt context (empty string when no enabled tools declare hints).
 */
export function buildEnabledToolAgentHints(manifests: readonly CustomToolManifestDTO[]): string {
  const enabledWithHints = manifests
    .filter((m) => m.enabled && typeof m.agentHint === "string" && m.agentHint.trim().length > 0)
    .sort((a, b) => a.id.localeCompare(b.id));

  if (enabledWithHints.length === 0) return "";

  const segments = enabledWithHints.map((m) => {
    const normalizedHint = m.agentHint!.replace(/\s+/g, " ").trim();
    const clippedHint =
      normalizedHint.length > MAX_SINGLE_TOOL_HINT_CHARS
        ? `${normalizedHint.slice(0, MAX_SINGLE_TOOL_HINT_CHARS - 1)}…`
        : normalizedHint;
    const label = m.name.trim() || m.id;
    return `${label}: ${clippedHint}`;
  });

  return segments.join("; ");
}

/** Extracts a clean version string from `detectCmd` output using optional `versionRegex` or SemVer fallback. */
export function extractCustomToolVersion(output: string, versionRegex?: string): string | undefined {
  const cleaned = output.trim();
  if (!cleaned) return undefined;

  if (versionRegex?.trim()) {
    try {
      const re = new RegExp(versionRegex);
      const m = cleaned.match(re);
      const captured = (m?.[1] ?? m?.[0])?.trim();
      if (captured) return captured.slice(0, 80);
    } catch {
      // Fall through to generic version extraction
    }
  }

  const semverMatch = cleaned.match(/\bv?(\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?)\b/);
  if (semverMatch?.[1]) {
    return semverMatch[1].slice(0, 80);
  }

  const firstLine = cleaned.split(/\r?\n/, 1)[0]?.trim();
  return firstLine ? firstLine.slice(0, 80) : undefined;
}
