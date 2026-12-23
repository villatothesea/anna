/**
 * Strict, allowlist-first read-only permission evaluator for ACP (`agy acp`) sessions running
 * under `permissionMode: "readOnly"`.
 *
 * Design principles:
 * 1. Allow legitimate read-only inspection (file/log reading, directory listing, search, read-only
 *    git/system/PowerShell inspection pipelines) so read-only auditors & reviewers are never
 *    aborted mid-turn by false-positive blanket denials.
 * 2. Fail-closed (deny-by-default) on EVERY file write/edit/delete/move, unknown tool, external
 *    MCP tool, output redirection, command substitution, arbitrary script/shell execution, and
 *    sensitive credential/key/ANNA-master-auth file access.
 */

export interface AcpReadOnlyToolCallLike {
  toolCallId?: string | null;
  kind?: string | null;
  name?: string | null;
  title?: string | null;
  rawInput?: unknown;
  locations?: Array<{ path?: string | null }> | null;
  content?: unknown;
}

export interface AcpReadOnlyPermissionOptionLike {
  optionId: string;
  kind: string;
  name?: string;
}

export interface AcpReadOnlyPermissionInput {
  toolCall?: AcpReadOnlyToolCallLike | null;
  options?: AcpReadOnlyPermissionOptionLike[];
  cwd?: string;
}

export interface AcpReadOnlyDecision {
  allowed: boolean;
  reason: string;
}

const SAFE_ENV_TEMPLATE_RE = /^\.env\.(?:example|sample|template|dist|schema)$/i;
const ENV_FILE_TOKEN_RE = /(?:^|[\s"'/\\=:,;(\[])(\.env(?:\.[a-z0-9._-]+)?)(?=$|[\s"'/\\`|,;)\]])/gi;
const SENSITIVE_PATH_PATTERNS: readonly RegExp[] = [
  /(?:^|[\s"'/\\=:,;(\[])\.ssh(?:\/|$|[\s"'`|,;)\]])/i,
  /(?:^|[\s"'/\\=:,;(\[])(?:id_rsa|id_ed25519|id_ecdsa|id_dsa)(?:\.[a-z0-9._-]+)?(?=$|[\s"'`|,;)\]])/i,
  /(?:^|[\s"'/\\=:,;(\[])[^\s"'/\\=:,;(\[]+\.(?:pem|p12|pfx|jks|keystore)(?=$|[\s"'`|,;)\]])/i,
  /(?:^|[\s"'/\\=:,;(\[])(?:[^\s"'/\\=:,;(\[]*\/[^\s"'/\\=:,;(\[]+\.key|(?:priv(?:ate)?|server|client|tls|ssl|ssh|signing|secret|master|api|rsa|ecdsa|ed25519|cert)[a-z0-9._-]*\.key)(?=$|[\s"'`|,;)\]])/i,
  /(?:^|[\s"'/\\=:,;(\[])(?:credentials\.json|service[-_]?account[^\s"'/\\]*\.json|\.npmrc|\.netrc|\.pypirc|kubeconfig|secrets?\.(?:json|ya?ml|toml|ini|txt))(?=$|[\s"'`|,;)\]])/i,
  /(?:^|[\s"'/\\=:,;(\[])(?:\.aws\/credentials|\.kube\/config|\.docker\/config\.json)(?=$|[\s"'`|,;)\]])/i,
  // R2-P0-06: Protect ANNA master auth files & SQLite DB (which carry daemon authToken / secrets),
  // while keeping `~/.anna/logs/*.log|jsonl` readable for diagnostics & performance audits.
  /(?:^|[\s"'/\\=:,;(\[])\.anna\/(?:runtime\/)?(?:daemon\.json|endpoint\.cmd|remote-auth\.json|auth[^\s"'/\\]*\.json|token[^\s"'/\\]*)(?=$|[\s"'`|,;)\]])/i,
  /(?:^|[\s"'/\\=:,;(\[])\.anna\/data(?:\/|$|[\s"'`|,;)\]])/i,
];

const SENSITIVE_PS_PROVIDER_RE =
  /(?:^|[\s"'`|,;(\[])(?:env|hkcu|hklm|hkcr|hku|hkcc|cert|alias|function|variable):/i;

/**
 * Returns true if the given path or command references a sensitive secret/credential/key file,
 * ANNA master auth/DB path, or sensitive PowerShell provider (`env:`, `hklm:`, etc.).
 */
export function isSensitiveSecretPath(text: string): boolean {
  if (!text) return false;
  const normalized = text.replace(/\\/g, "/");
  for (const m of normalized.matchAll(ENV_FILE_TOKEN_RE)) {
    const token = m[1] ?? "";
    if (token && !SAFE_ENV_TEMPLATE_RE.test(token)) {
      return true;
    }
  }
  for (const re of SENSITIVE_PATH_PATTERNS) {
    if (re.test(normalized)) return true;
  }
  if (SENSITIVE_PS_PROVIDER_RE.test(normalized)) {
    return true;
  }
  return false;
}

const MUTATING_ACP_KINDS = new Set(["edit", "delete", "move", "switch_mode"]);
const READ_ONLY_ACP_KINDS = new Set(["read", "search", "think"]);

const MUTATING_TOOL_NAMES = new Set([
  "write_file",
  "edit_file",
  "write_to_file",
  "replace_file_content",
  "multi_replace_file_content",
  "create_file",
  "delete_file",
  "remove_file",
  "move_file",
  "rename_file",
  "patch_file",
  "apply_patch",
  "notebook_edit",
  "multi_edit",
  "str_replace_editor",
  "create_directory",
  "make_dir",
  "mkdir",
  "write",
  "edit",
  "delete",
  "move",
  "patch",
  "save_file",
  "append_file",
  "truncate_file",
  "rm",
]);

const MUTATING_TOOL_NAME_PREFIX_RE =
  /^(?:write|edit|create|delete|remove|move|rename|patch|replace|append|insert|update|modify|save|set|kill|stop|start|install|uninstall)_/i;

const READ_ONLY_TOOL_NAMES = new Set([
  "read_file",
  "view_file",
  "view_file_outline",
  "view_code_item",
  "list_dir",
  "list_directory",
  "find_by_name",
  "grep_search",
  "search_files",
  "glob",
  "grep",
  "read",
  "ls",
  "stat",
  "cat",
  "head",
  "tail",
  "file_info",
  "get_file",
  "read_resource",
  "list_resources",
]);

const SHELL_TOOL_NAMES = new Set([
  "run_command",
  "bash",
  "powershell",
  "pwsh",
  "shell",
  "exec",
  "terminal",
  "execute_command",
  "cmd",
  "command_execution",
]);

const MUTATING_INPUT_KEYS = new Set([
  "content",
  "replacement",
  "edits",
  "codecontent",
  "replacementcontent",
  "replacementchunks",
  "overwrite",
  "append",
  "new_string",
  "old_string",
  "patch",
  "diff",
  "newtext",
  "targetcontent",
  "file_text",
  "create_directories",
]);

const COMMAND_INPUT_KEYS = ["CommandLine", "command", "cmd", "script", "shellCommand"] as const;

const MUTATING_OPTION_WORD_RE = /\b(?:write|edit|delete|remove|modify|overwrite|create|patch|save)\b/i;

const PURE_READ_ONLY_COMMANDS = new Set([
  // POSIX / GNU / Windows file & directory inspection
  "ls",
  "dir",
  "tree",
  "pwd",
  "cat",
  "head",
  "tail",
  "more",
  "less",
  "wc",
  "nl",
  "stat",
  "file",
  "du",
  "df",
  "realpath",
  "readlink",
  "basename",
  "dirname",
  "which",
  "where",
  "grep",
  "egrep",
  "fgrep",
  "ag",
  "ack",
  "findstr",
  "diff",
  "cmp",
  "comm",
  "strings",
  "hexdump",
  "xxd",
  "od",
  "md5sum",
  "sha256sum",
  "sha1sum",
  "shasum",
  "cksum",
  "uniq",
  "cut",
  "tr",
  "jq",
  "echo",
  "printf",
  "column",
  "fold",
  "fmt",
  "rev",
  "tac",
  // System / process / performance inspection
  "ps",
  "tasklist",
  "systeminfo",
  "ver",
  "uname",
  "hostname",
  "whoami",
  "id",
  "uptime",
  "date",
  "nproc",
  "free",
  "vmstat",
  "iostat",
  "netstat",
  "ss",
  "lsof",
  "true",
  "false",
  // Shell working-directory navigation (no filesystem mutation)
  "cd",
  "set-location",
  "sl",
  "chdir",
  "push-location",
  "pushd",
  "pop-location",
  "popd",
  // PowerShell read-only file/dir & pipeline formatting cmdlets
  "get-childitem",
  "gci",
  "get-content",
  "gc",
  "type",
  "get-item",
  "gi",
  "get-itemproperty",
  "gp",
  "get-itempropertyvalue",
  "gpv",
  "get-location",
  "gl",
  "test-path",
  "resolve-path",
  "rvpa",
  "split-path",
  "join-path",
  "get-filehash",
  "get-acl",
  "select-string",
  "sls",
  "measure-object",
  "measure",
  "format-table",
  "ft",
  "format-list",
  "fl",
  "format-wide",
  "fw",
  "format-custom",
  "out-string",
  "write-output",
  "write",
  "write-host",
  "convertto-json",
  "convertfrom-json",
  "convertto-csv",
  "convertfrom-csv",
  "compare-object",
  "get-unique",
  "gu",
  // PowerShell read-only system & diagnostic inspection cmdlets
  "get-process",
  "gps",
  "get-service",
  "gsv",
  "get-ciminstance",
  "gcim",
  "get-wmiobject",
  "gwmi",
  "get-counter",
  "get-nettcpconnection",
  "get-volume",
  "get-disk",
  "get-psdrive",
  "gdr",
  "get-date",
  "get-command",
  "gcm",
  "get-help",
  "get-host",
  "get-culture",
  "get-timezone",
  "get-module",
  "gmo",
  "get-computerinfo",
  "get-hotfix",
  "get-eventlog",
  "get-winevent",
]);

const PS_SCRIPT_BLOCK_CMDLETS = new Set([
  "where-object",
  "where",
  "?",
  "select-object",
  "select",
  "sort-object",
  "sort",
  "group-object",
  "group",
]);

const VERSION_ONLY_TOOLS = new Set([
  "node",
  "bun",
  "npm",
  "pnpm",
  "yarn",
  "cargo",
  "rustc",
  "python",
  "python3",
  "pwsh",
  "nsh",
]);

const SAFE_GIT_READ_ONLY_SUBCOMMANDS = new Set([
  "status",
  "log",
  "shortlog",
  "show",
  "diff",
  "diff-tree",
  "diff-index",
  "diff-files",
  "blame",
  "annotate",
  "grep",
  "ls-files",
  "ls-tree",
  "rev-parse",
  "rev-list",
  "merge-base",
  "describe",
  "name-rev",
  "cat-file",
  "count-objects",
  "for-each-ref",
  "show-ref",
  "check-ignore",
  "check-attr",
  "version",
  "--version",
  "help",
  "whatchanged",
  "cherry",
  "range-diff",
]);

const SAFE_PS_METHODS = new Set([
  "tolower",
  "tolowerinvariant",
  "toupper",
  "toupperinvariant",
  "trim",
  "trimstart",
  "trimend",
  "startswith",
  "endswith",
  "contains",
  "indexof",
  "lastindexof",
  "substring",
  "split",
  "replace",
  "tostring",
  "padleft",
  "padright",
  "equals",
  "compareto",
  "round",
  "floor",
  "ceiling",
  "abs",
  "min",
  "max",
  "truncate",
]);

const SAFE_PS_TYPES = new Set(["math", "int", "int32", "int64", "long", "double", "decimal", "string", "bool"]);

const SAFE_PS_HASHTABLE_KEYS = new Set([
  "name",
  "n",
  "label",
  "l",
  "expression",
  "e",
  "descending",
  "ascending",
  "width",
  "formatstring",
  "alignment",
]);

const SAFE_PS_VARS = new Set(["$_", "$psitem", "$true", "$false", "$null"]);

const FORBIDDEN_PS_BLOCK_WORDS_RE =
  /\b(?:rm|del|erase|rmdir|mv|move|cp|copy|mkdir|md|iex|icm|iwr|irm|saps|spps|kill|cmd|pwsh|powershell|bash|sh|zsh|node|bun|python|python3|git|curl|wget|eval|exec|invoke|start|stop|restart|remove|delete|write|create|rename|append|set|add|clear|export|import|register|unregister|install|uninstall|system|diagnostics|process|reflection|runtime|interop|environment|scriptblock|executioncontext|invokecommand|new-object)\b/i;

interface ParsedShellToken {
  raw: string;
  value: string;
  blockKind?: "script" | "hashtable";
}

function rec(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function hasDiffContent(content: unknown): boolean {
  if (!Array.isArray(content)) return false;
  return content.some((entry) => rec(entry)?.type === "diff");
}

function hasMutatingInputKeys(rawInput: unknown): boolean {
  const obj = rec(rawInput);
  if (!obj) return false;
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    if (MUTATING_INPUT_KEYS.has(k.trim().toLowerCase())) {
      return true;
    }
  }
  return false;
}

function extractCommandFromRawInput(rawInput: unknown): string | null {
  if (typeof rawInput === "string" && rawInput.trim()) return rawInput.trim();
  const obj = rec(rawInput);
  if (!obj) return null;
  for (const key of COMMAND_INPUT_KEYS) {
    const val = obj[key];
    if (typeof val === "string" && val.trim()) {
      return val.trim();
    }
  }
  return null;
}

function collectRawInputPaths(rawInput: unknown, locations?: Array<{ path?: string | null }> | null): string[] {
  const out: string[] = [];
  const obj = rec(rawInput);
  if (obj) {
    for (const key of [
      "path",
      "Path",
      "filePath",
      "file_path",
      "AbsolutePath",
      "DirectoryPath",
      "SearchPath",
      "SearchDirectory",
      "TargetFile",
      "targetPath",
      "cwd",
    ]) {
      const val = obj[key];
      if (typeof val === "string" && val.trim()) out.push(val.trim());
    }
    if (Array.isArray(obj.paths)) {
      for (const item of obj.paths) {
        if (typeof item === "string" && item.trim()) out.push(item.trim());
      }
    }
  }
  if (Array.isArray(locations)) {
    for (const loc of locations) {
      if (typeof loc?.path === "string" && loc.path.trim()) {
        out.push(loc.path.trim());
      }
    }
  }
  return out;
}

function matchSafeStderrRedirect(src: string, idx: number): number | null {
  // Matches literal `2>&1`, `2>/dev/null`, `2>$null`, `2>NUL` (case-insensitive),
  // requiring a clean boundary before `2>` and after the target.
  const prev = idx > 0 ? src[idx - 1]! : " ";
  if (!/[\s;|&(\[]/.test(prev)) return null;
  const tail = src.slice(idx);
  const m = /^2>\s*(?:&1|\/dev\/null|\$null|nul)(?=$|[\s;|&)\]])/i.exec(tail);
  return m ? m[0].length : null;
}

/**
 * Splits a shell command line into top-level segments separated by `|`, `&&`, `||`, `;`, or newlines,
 * while strictly rejecting output redirections (other than `2>&1` / `2>/dev/null` / `2>$null` / `2>NUL`),
 * input redirections, command substitution (`$(...)` / backticks), and background/call operator `&`.
 */
function splitAndPrecheckShellCommand(
  command: string,
): { ok: true; segments: string[] } | { ok: false; reason: string } {
  const segments: string[] = [];
  let cur = "";
  let quote: "'" | '"' | null = null;
  let braceDepth = 0;
  let parenDepth = 0;

  const pushSegment = (): boolean => {
    const trimmed = cur.trim();
    cur = "";
    if (!trimmed) return false;
    segments.push(trimmed);
    return true;
  };

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    const next = i + 1 < command.length ? command[i + 1]! : "";

    if (quote === "'") {
      cur += ch;
      if (ch === "'") {
        // PowerShell doubled single-quote escape inside single-quoted literal
        if (next === "'") {
          cur += next;
          i++;
        } else {
          quote = null;
        }
      }
      continue;
    }

    if (quote === '"') {
      if (ch === "\\" && (next === '"' || next === "\\" || next === "$")) {
        cur += ch + next;
        i++;
        continue;
      }
      if (ch === "$" && next === "(") {
        return { ok: false, reason: "command substitution '$()' is not allowed in readOnly" };
      }
      if (ch === "`") {
        return { ok: false, reason: "backtick expansion/escape is not allowed in readOnly" };
      }
      cur += ch;
      if (ch === '"') quote = null;
      continue;
    }

    // Outside quotes
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === "`") {
      return { ok: false, reason: "backtick command substitution is not allowed in readOnly" };
    }
    if (ch === "$" && next === "(") {
      return { ok: false, reason: "command substitution '$()' is not allowed in readOnly" };
    }
    if (ch === "<") {
      return { ok: false, reason: "input redirection/process substitution '<' is not allowed in readOnly" };
    }
    if (ch === "2" && next === ">") {
      const safeLen = matchSafeStderrRedirect(command, i);
      if (safeLen !== null) {
        cur += " ";
        i += safeLen - 1;
        continue;
      }
    }
    if (ch === ">") {
      return { ok: false, reason: "output redirection '>' is not allowed in readOnly" };
    }

    if (ch === "{") {
      braceDepth++;
      cur += ch;
      continue;
    }
    if (ch === "}") {
      if (braceDepth === 0) return { ok: false, reason: "unbalanced '}' in command" };
      braceDepth--;
      cur += ch;
      continue;
    }
    if (ch === "(") {
      parenDepth++;
      cur += ch;
      continue;
    }
    if (ch === ")") {
      if (parenDepth === 0) return { ok: false, reason: "unbalanced ')' in command" };
      parenDepth--;
      cur += ch;
      continue;
    }

    if (braceDepth === 0 && parenDepth === 0) {
      if (ch === "&" && next === "&") {
        if (!pushSegment()) return { ok: false, reason: "empty command segment before '&&'" };
        i++;
        continue;
      }
      if (ch === "&") {
        return { ok: false, reason: "shell call/background operator '&' is not allowed in readOnly" };
      }
      if (ch === "|" && next === "|") {
        if (!pushSegment()) return { ok: false, reason: "empty command segment before '||'" };
        i++;
        continue;
      }
      if (ch === "|") {
        if (!pushSegment()) return { ok: false, reason: "empty command segment before '|'" };
        continue;
      }
      if (ch === ";" || ch === "\n" || ch === "\r") {
        // Allow trailing semicolon/newline only if we already have >= 1 segment and rest is whitespace
        if (cur.trim().length > 0) {
          pushSegment();
        } else if (ch === ";") {
          return { ok: false, reason: "empty command segment before ';'" };
        }
        continue;
      }
    }

    cur += ch;
  }

  if (quote !== null) return { ok: false, reason: "unterminated quote in command" };
  if (braceDepth !== 0) return { ok: false, reason: "unbalanced '{' in command" };
  if (parenDepth !== 0) return { ok: false, reason: "unbalanced '(' in command" };

  if (cur.trim().length > 0) {
    segments.push(cur.trim());
  }
  if (segments.length === 0) {
    return { ok: false, reason: "empty command" };
  }
  return { ok: true, segments };
}

/**
 * Strictly validates a PowerShell `{ ... }` script block or `@{ ... }` hashtable passed to
 * `Where-Object`, `Select-Object`, `Sort-Object`, or `Group-Object`.
 * Allows only pure side-effect-free property filters, comparisons, and `[math]::*` calculations.
 */
function isSafePowerShellScriptBlock(
  body: string,
  isHashtable: boolean,
): { ok: boolean; reason: string } {
  if (isSensitiveSecretPath(body)) {
    return { ok: false, reason: "sensitive secret path inside PowerShell block" };
  }

  // Strip quoted strings & recursively validate nested `{ ... }` / `@{ ... }` blocks.
  let stripped = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    const next = i + 1 < body.length ? body[i + 1]! : "";
    if (quote === "'") {
      if (ch === "'") {
        if (next === "'") {
          i++;
        } else {
          quote = null;
          stripped += " _STR_ ";
        }
      }
      continue;
    }
    if (quote === '"') {
      if (ch === "\\" && (next === '"' || next === "\\")) {
        i++;
        continue;
      }
      if ((ch === "$" && next === "(") || ch === "`") {
        return { ok: false, reason: "command substitution inside PowerShell block string" };
      }
      if (ch === '"') {
        quote = null;
        stripped += " _STR_ ";
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "@" && next === "{") {
      const endIdx = findMatchingBrace(body, i + 1);
      if (endIdx < 0) return { ok: false, reason: "unbalanced nested hashtable" };
      const nested = isSafePowerShellScriptBlock(body.slice(i + 2, endIdx), true);
      if (!nested.ok) return nested;
      stripped += " _HASH_ ";
      i = endIdx;
      continue;
    }
    if (ch === "{") {
      const endIdx = findMatchingBrace(body, i);
      if (endIdx < 0) return { ok: false, reason: "unbalanced nested script block" };
      const nested = isSafePowerShellScriptBlock(body.slice(i + 1, endIdx), false);
      if (!nested.ok) return nested;
      stripped += " _BLOCK_ ";
      i = endIdx;
      continue;
    }
    stripped += ch;
  }
  if (quote !== null) return { ok: false, reason: "unterminated quote in PowerShell block" };

  if (/[|&<>`]|\$\(/.test(stripped)) {
    return { ok: false, reason: "forbidden shell operator inside PowerShell block" };
  }
  if (!isHashtable && stripped.includes(";")) {
    return { ok: false, reason: "statement separator ';' is not allowed inside PowerShell script block" };
  }

  // Validate type literals `[Type]` and static calls `[Type]::Method`
  for (const m of stripped.matchAll(/\[([^\]]+)\]/g)) {
    const typeName = (m[1] ?? "").trim().toLowerCase();
    if (!SAFE_PS_TYPES.has(typeName)) {
      return { ok: false, reason: `unsafe .NET type '[${m[1]}]' inside PowerShell block` };
    }
  }
  for (const m of stripped.matchAll(/::\s*([a-zA-Z_][a-zA-Z0-9_]*)/g)) {
    const method = (m[1] ?? "").toLowerCase();
    if (!SAFE_PS_METHODS.has(method)) {
      return { ok: false, reason: `unsafe static member '::${m[1]}' inside PowerShell block` };
    }
  }

  // Validate instance method calls `.Method(`
  for (const m of stripped.matchAll(/\.([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/g)) {
    const method = (m[1] ?? "").toLowerCase();
    if (!SAFE_PS_METHODS.has(method)) {
      return { ok: false, reason: `unsafe method call '.${m[1]}()' inside PowerShell block` };
    }
  }

  // Validate variables (`$_`, `$PSItem`, `$true`, `$false`, `$null` only)
  for (const m of stripped.matchAll(/\$[a-zA-Z0-9_]+/g)) {
    const v = m[0].toLowerCase();
    if (!SAFE_PS_VARS.has(v)) {
      return { ok: false, reason: `disallowed variable '${m[0]}' inside PowerShell block` };
    }
  }

  // Reject any PowerShell Verb-Noun cmdlet inside block
  if (/(?:^|[\s(,;])([a-z]+-[a-z]+)(?=$|[\s),;])/i.test(stripped)) {
    return { ok: false, reason: "cmdlet invocation is not allowed inside PowerShell block" };
  }

  // Reject dangerous keywords/aliases
  if (FORBIDDEN_PS_BLOCK_WORDS_RE.test(stripped)) {
    return { ok: false, reason: "forbidden command/keyword inside PowerShell block" };
  }

  // Reject assignments (`=`) outside hashtable `Key = Value` entries
  if (stripped.includes("=")) {
    if (!isHashtable) {
      return { ok: false, reason: "assignment '=' is not allowed inside PowerShell script block" };
    }
    const entries = stripped
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);
    for (const entry of entries) {
      const eqIdx = entry.indexOf("=");
      if (eqIdx <= 0) {
        return { ok: false, reason: "invalid hashtable entry in PowerShell block" };
      }
      const key = entry.slice(0, eqIdx).trim().toLowerCase();
      const rhs = entry.slice(eqIdx + 1);
      if (!SAFE_PS_HASHTABLE_KEYS.has(key) || rhs.includes("=")) {
        return { ok: false, reason: `disallowed hashtable assignment '${key}=' in PowerShell block` };
      }
    }
  }

  return { ok: true, reason: "safe PowerShell filter/projection block" };
}

function findMatchingBrace(src: string, openIdx: number): number {
  let depth = 0;
  let quote: "'" | '"' | null = null;
  for (let i = openIdx; i < src.length; i++) {
    const ch = src[i]!;
    const next = i + 1 < src.length ? src[i + 1]! : "";
    if (quote === "'") {
      if (ch === "'") {
        if (next === "'") i++;
        else quote = null;
      }
      continue;
    }
    if (quote === '"') {
      if (ch === "\\" && (next === '"' || next === "\\")) {
        i++;
        continue;
      }
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findMatchingParen(src: string, openIdx: number): number {
  let depth = 0;
  let quote: "'" | '"' | null = null;
  for (let i = openIdx; i < src.length; i++) {
    const ch = src[i]!;
    const next = i + 1 < src.length ? src[i + 1]! : "";
    if (quote === "'") {
      if (ch === "'") {
        if (next === "'") i++;
        else quote = null;
      }
      continue;
    }
    if (quote === '"') {
      if (ch === "\\" && (next === '"' || next === "\\")) {
        i++;
        continue;
      }
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Tokenizes one command segment into argv tokens (keeping `{...}` / `@{...}` blocks intact). */
function tokenizeCommandSegment(
  segment: string,
): { ok: true; tokens: ParsedShellToken[] } | { ok: false; reason: string } {
  const tokens: ParsedShellToken[] = [];
  let i = 0;
  const n = segment.length;

  while (i < n) {
    while (i < n && /[\s,]/.test(segment[i]!)) i++;
    if (i >= n) break;

    if (segment[i] === "@" && segment[i + 1] === "{") {
      const end = findMatchingBrace(segment, i + 1);
      if (end < 0) return { ok: false, reason: "unbalanced '@{'" };
      const raw = segment.slice(i, end + 1);
      tokens.push({ raw, value: segment.slice(i + 2, end), blockKind: "hashtable" });
      i = end + 1;
      continue;
    }
    if (segment[i] === "{") {
      const end = findMatchingBrace(segment, i);
      if (end < 0) return { ok: false, reason: "unbalanced '{'" };
      const raw = segment.slice(i, end + 1);
      tokens.push({ raw, value: segment.slice(i + 1, end), blockKind: "script" });
      i = end + 1;
      continue;
    }

    let raw = "";
    let value = "";
    let quote: "'" | '"' | null = null;
    while (i < n) {
      const ch = segment[i]!;
      const next = i + 1 < n ? segment[i + 1]! : "";
      if (quote === "'") {
        raw += ch;
        if (ch === "'") {
          if (next === "'") {
            raw += next;
            value += "'";
            i += 2;
            continue;
          }
          quote = null;
        } else {
          value += ch;
        }
        i++;
        continue;
      }
      if (quote === '"') {
        if (ch === "\\" && (next === '"' || next === "\\")) {
          raw += ch + next;
          value += next;
          i += 2;
          continue;
        }
        raw += ch;
        if (ch === '"') quote = null;
        else value += ch;
        i++;
        continue;
      }
      if (/[\s,]/.test(ch)) break;
      if (ch === "'" || ch === '"') {
        quote = ch;
        raw += ch;
        i++;
        continue;
      }
      if (ch === "(" || ch === ")" || ch === "{" || ch === "}") {
        return { ok: false, reason: `unexpected '${ch}' in command argument` };
      }
      raw += ch;
      value += ch;
      i++;
    }
    if (quote !== null) return { ok: false, reason: "unterminated quote in segment" };
    if (raw) tokens.push({ raw, value });
  }

  return { ok: true, tokens };
}

function evaluateReadOnlyGitArgs(args: string[]): AcpReadOnlyDecision {
  let idx = 0;
  while (idx < args.length) {
    const a = args[idx]!;
    if (a === "--version" || a === "-v") {
      return { allowed: true, reason: "read-only git version" };
    }
    if (a === "-C" || a === "--git-dir" || a === "--work-tree") {
      idx += 2;
      continue;
    }
    if (
      a === "--no-pager" ||
      a === "-P" ||
      a === "--literal-pathspecs" ||
      a === "--no-optional-locks" ||
      a.startsWith("--git-dir=") ||
      a.startsWith("--work-tree=")
    ) {
      idx += 1;
      continue;
    }
    if (a.startsWith("-")) {
      // Explicitly rejects `-c`, `--config-env`, `--exec-path`, `--upload-pack`, etc.
      return { allowed: false, reason: `git global option '${a}' is not allowed in readOnly` };
    }
    break;
  }

  const sub = (args[idx] ?? "").toLowerCase();
  if (!sub) return { allowed: false, reason: "missing git subcommand" };
  const subArgs = args.slice(idx + 1);

  // Guard against file-writing flags or external diff helpers on ANY git subcommand
  for (const sa of subArgs) {
    const low = sa.toLowerCase();
    if (
      low === "-o" ||
      low === "--output" ||
      low.startsWith("--output=") ||
      low === "--ext-diff" ||
      low.startsWith("--exec-path") ||
      low.startsWith("--upload-pack") ||
      low.startsWith("--receive-pack")
    ) {
      return { allowed: false, reason: `git flag '${sa}' is not allowed in readOnly` };
    }
  }

  if (SAFE_GIT_READ_ONLY_SUBCOMMANDS.has(sub)) {
    return { allowed: true, reason: `read-only git ${sub}` };
  }

  if (sub === "branch") {
    for (const sa of subArgs) {
      if (
        /^-(?:[dDmMcCf]|-[a-z-]*?(?:delete|move|copy|force|set-upstream|unset-upstream|edit-description|create))/.test(
          sa,
        )
      ) {
        return { allowed: false, reason: `mutating git branch flag '${sa}' denied in readOnly` };
      }
      if (!sa.startsWith("-")) {
        // Positional arg on `git branch` creates a new branch unless paired with `--list` / `--contains` / `--merged` / `--no-merged` / `--format` / `--sort`
        const prev = subArgs[subArgs.indexOf(sa) - 1] ?? "";
        const isReadFlagValue =
          prev === "--list" ||
          prev === "-l" ||
          prev === "--contains" ||
          prev === "--no-contains" ||
          prev === "--merged" ||
          prev === "--no-merged" ||
          prev === "--format" ||
          prev === "--sort" ||
          prev === "--points-at";
        if (!isReadFlagValue) {
          return { allowed: false, reason: "mutating git branch argument denied in readOnly" };
        }
      }
    }
    return { allowed: true, reason: "read-only git branch list" };
  }

  if (sub === "tag") {
    if (subArgs.length === 0) return { allowed: true, reason: "read-only git tag list" };
    const hasMutating = subArgs.some((sa) => /^-(?:a|s|u|d|f|m|F)|--(?:annotate|sign|delete|force|message|file)/.test(sa));
    const hasListOrVerify = subArgs.some((sa) => sa === "-l" || sa === "--list" || sa === "-v" || sa === "--verify" || sa.startsWith("--sort"));
    if (!hasMutating && hasListOrVerify) {
      return { allowed: true, reason: "read-only git tag list/verify" };
    }
    return { allowed: false, reason: "mutating git tag denied in readOnly" };
  }

  if (sub === "remote") {
    if (subArgs.length === 0 || subArgs.every((sa) => sa === "-v" || sa === "--verbose")) {
      return { allowed: true, reason: "read-only git remote list" };
    }
    const action = (subArgs[0] ?? "").toLowerCase();
    if (action === "show" || action === "get-url") {
      return { allowed: true, reason: `read-only git remote ${action}` };
    }
    return { allowed: false, reason: `mutating git remote '${action}' denied in readOnly` };
  }

  if (sub === "config") {
    const hasMutating = subArgs.some((sa) =>
      /^--(?:add|unset|unset-all|replace-all|rename-section|remove-section|edit|file)/.test(sa) ||
      sa === "-e",
    );
    const hasReadFlag = subArgs.some((sa) =>
      sa === "-l" ||
      sa === "--list" ||
      sa === "--get" ||
      sa === "--get-all" ||
      sa === "--get-regexp" ||
      sa === "--show-origin" ||
      sa === "--show-scope",
    );
    if (!hasMutating && hasReadFlag) {
      return { allowed: true, reason: "read-only git config query" };
    }
    return { allowed: false, reason: "git config write/ambiguous form denied in readOnly" };
  }

  if (sub === "stash") {
    const action = (subArgs[0] ?? "").toLowerCase();
    if (action === "list" || action === "show") {
      return { allowed: true, reason: `read-only git stash ${action}` };
    }
    return { allowed: false, reason: `mutating git stash '${action || "push"}' denied in readOnly` };
  }

  if (sub === "worktree") {
    const action = (subArgs[0] ?? "").toLowerCase();
    if (action === "list") {
      return { allowed: true, reason: "read-only git worktree list" };
    }
    return { allowed: false, reason: `mutating git worktree '${action}' denied in readOnly` };
  }

  if (sub === "submodule") {
    const action = (subArgs[0] ?? "").toLowerCase();
    if (action === "status" || action === "summary") {
      return { allowed: true, reason: `read-only git submodule ${action}` };
    }
    return { allowed: false, reason: `mutating git submodule '${action}' denied in readOnly` };
  }

  if (sub === "symbolic-ref") {
    const positional = subArgs.filter((sa) => !sa.startsWith("-"));
    const hasMutating = subArgs.some((sa) => sa === "-d" || sa === "--delete");
    if (!hasMutating && positional.length <= 1) {
      return { allowed: true, reason: "read-only git symbolic-ref" };
    }
    return { allowed: false, reason: "mutating git symbolic-ref denied in readOnly" };
  }

  return { allowed: false, reason: `git subcommand '${sub}' is not allowed in readOnly` };
}

function evaluateReadOnlyCommandSegment(segment: string, depth: number): AcpReadOnlyDecision {
  if (depth > 4) {
    return { allowed: false, reason: "nested command depth exceeded in readOnly" };
  }
  const trimmed = segment.trim();
  if (!trimmed) {
    return { allowed: false, reason: "empty command segment" };
  }
  if (isSensitiveSecretPath(trimmed)) {
    return { allowed: false, reason: "sensitive secret path blocked in readOnly" };
  }

  // Handle PowerShell parenthesized read-only property expressions like `(Get-Content foo.ts | Measure-Object -Line).Lines`
  if (trimmed.startsWith("(")) {
    const closeIdx = findMatchingParen(trimmed, 0);
    if (closeIdx < 0) {
      return { allowed: false, reason: "unbalanced '(' in command segment" };
    }
    const suffix = trimmed.slice(closeIdx + 1).trim();
    if (!/^(?:\.[a-zA-Z_][a-zA-Z0-9_]*)*$/.test(suffix)) {
      return { allowed: false, reason: "unsafe expression suffix after parenthesized command" };
    }
    const inner = trimmed.slice(1, closeIdx).trim();
    return evaluateReadOnlyShellCommandInternal(inner, depth + 1);
  }

  const tok = tokenizeCommandSegment(trimmed);
  if (!tok.ok) {
    return { allowed: false, reason: tok.reason };
  }
  if (tok.tokens.length === 0) {
    return { allowed: false, reason: "empty command" };
  }

  const first = tok.tokens[0]!;
  if (first.blockKind) {
    return { allowed: false, reason: "bare script block is not allowed in readOnly" };
  }
  // Reject path-qualified executables (`./foo`, `C:\bar\baz.exe`) and dot-sourcing (`.`)
  if (first.value === "." || first.value.includes("/") || first.value.includes("\\")) {
    return { allowed: false, reason: `path-qualified or dot-sourced command '${first.value}' is not allowed in readOnly` };
  }
  // Reject PowerShell variable assignment (`$x = ...`) or invocation (`$cmd ...`)
  if (first.value.startsWith("$") || first.value.includes("=")) {
    return { allowed: false, reason: "variable assignment/invocation is not allowed in readOnly" };
  }

  const cmdName = first.value.toLowerCase().replace(/\.exe$/i, "");
  const argTokens = tok.tokens.slice(1);
  const args = argTokens.map((t) => t.value);
  const blockTokens = argTokens.filter((t) => t.blockKind !== undefined);

  if (blockTokens.length > 0 && !PS_SCRIPT_BLOCK_CMDLETS.has(cmdName)) {
    return { allowed: false, reason: `script block is not allowed for '${cmdName}' in readOnly` };
  }

  if (PS_SCRIPT_BLOCK_CMDLETS.has(cmdName)) {
    if (cmdName === "sort") {
      if (args.some((a) => a === "-o" || a === "--output" || a.startsWith("--output="))) {
        return { allowed: false, reason: "sort output flag '-o/--output' is not allowed in readOnly" };
      }
    }
    for (const bt of blockTokens) {
      const check = isSafePowerShellScriptBlock(bt.value, bt.blockKind === "hashtable");
      if (!check.ok) {
        return { allowed: false, reason: check.reason };
      }
    }
    return { allowed: true, reason: `read-only pipeline cmdlet '${cmdName}'` };
  }

  if (PURE_READ_ONLY_COMMANDS.has(cmdName)) {
    return { allowed: true, reason: `read-only command '${cmdName}'` };
  }

  if (cmdName === "git") {
    return evaluateReadOnlyGitArgs(args);
  }

  if (cmdName === "rg") {
    if (args.some((a) => a === "--pre" || a.startsWith("--pre="))) {
      return { allowed: false, reason: "rg '--pre' preprocessor execution is not allowed in readOnly" };
    }
    return { allowed: true, reason: "read-only command 'rg'" };
  }

  if (cmdName === "fd") {
    if (args.some((a) => a === "-x" || a === "--exec" || a === "-X" || a === "--exec-batch")) {
      return { allowed: false, reason: "fd exec flag is not allowed in readOnly" };
    }
    return { allowed: true, reason: "read-only command 'fd'" };
  }

  if (cmdName === "find") {
    if (
      args.some((a) =>
        a === "-exec" ||
        a === "-execdir" ||
        a === "-ok" ||
        a === "-okdir" ||
        a === "-delete" ||
        a === "-fprint" ||
        a === "-fprint0" ||
        a === "-fprintf" ||
        a === "-fls",
      )
    ) {
      return { allowed: false, reason: "find mutating/exec flag is not allowed in readOnly" };
    }
    return { allowed: true, reason: "read-only command 'find'" };
  }

  if (cmdName === "sed") {
    const hasInPlaceOrFile = args.some(
      (a) =>
        a === "-i" ||
        a.startsWith("-i") ||
        a === "--in-place" ||
        a.startsWith("--in-place=") ||
        a === "-f" ||
        a === "--file",
    );
    const hasQuiet = args.includes("-n") || args.includes("--quiet") || args.includes("--silent");
    const exprs = args.filter((a, i) => {
      if (a === "-e") return false;
      if (i > 0 && args[i - 1] === "-e") return true;
      return !a.startsWith("-");
    });
    const scriptExpr = exprs[0] ?? "";
    if (!hasInPlaceOrFile && hasQuiet && /^[0-9,;$]+p$/.test(scriptExpr)) {
      return { allowed: true, reason: "read-only sed line-range print" };
    }
    return { allowed: false, reason: "only 'sed -n <range>p' is allowed in readOnly" };
  }

  if (cmdName === "yq") {
    if (args.some((a) => a === "-i" || a === "--inplace" || a === "--in-place")) {
      return { allowed: false, reason: "yq in-place edit flag is not allowed in readOnly" };
    }
    return { allowed: true, reason: "read-only command 'yq'" };
  }

  if (cmdName === "certutil") {
    const lowArgs = args.map((a) => a.toLowerCase());
    if (lowArgs.includes("-hashfile") && !lowArgs.some((a) => a === "-urlcache" || a === "-decode" || a === "-encode" || a === "-addstore" || a === "-delstore")) {
      return { allowed: true, reason: "read-only certutil -hashfile" };
    }
    return { allowed: false, reason: "only 'certutil -hashfile' is allowed in readOnly" };
  }

  if (cmdName === "wmic") {
    const lowArgs = args.map((a) => a.toLowerCase());
    const hasReadVerb = lowArgs.includes("get") || lowArgs.includes("list");
    const hasWriteVerb = lowArgs.some((a) => a === "call" || a === "delete" || a === "set" || a === "create");
    if (hasReadVerb && !hasWriteVerb) {
      return { allowed: true, reason: "read-only wmic query" };
    }
    return { allowed: false, reason: "only read-only wmic get/list queries are allowed in readOnly" };
  }

  if (VERSION_ONLY_TOOLS.has(cmdName)) {
    if (args.length === 1 && (args[0] === "--version" || args[0] === "-v" || args[0] === "-V")) {
      return { allowed: true, reason: `read-only version check '${cmdName} ${args[0]}'` };
    }
    return { allowed: false, reason: `executing '${cmdName}' (other than --version) is not allowed in readOnly` };
  }

  return { allowed: false, reason: `command '${cmdName}' is not allowed in readOnly` };
}

function evaluateReadOnlyShellCommandInternal(command: string, depth: number): AcpReadOnlyDecision {
  const trimmed = command.trim();
  if (!trimmed) {
    return { allowed: false, reason: "empty shell command" };
  }
  if (isSensitiveSecretPath(trimmed)) {
    return { allowed: false, reason: "sensitive secret path blocked in readOnly" };
  }
  const split = splitAndPrecheckShellCommand(trimmed);
  if (!split.ok) {
    return { allowed: false, reason: split.reason };
  }
  let lastReason = "read-only shell command";
  for (const seg of split.segments) {
    const res = evaluateReadOnlyCommandSegment(seg, depth);
    if (!res.allowed) {
      return res;
    }
    lastReason = res.reason;
  }
  return {
    allowed: true,
    reason: split.segments.length > 1 ? `read-only pipeline (${split.segments.length} stages)` : lastReason,
  };
}

/** Evaluates whether a shell command string is strictly read-only and free of write/injection/secret risks. */
export function evaluateReadOnlyShellCommand(command: string): AcpReadOnlyDecision {
  return evaluateReadOnlyShellCommandInternal(command, 0);
}

/**
 * Evaluates an ACP `session/request_permission` request under `permissionMode: "readOnly"`.
 * Assumes ANNA's own MCP tools (`isAnnaToolTitle`) have already been handled upstream.
 */
export function evaluateAcpReadOnlyPermission(
  input: AcpReadOnlyPermissionInput,
): AcpReadOnlyDecision {
  const tc = input.toolCall;
  const title = (tc?.title ?? "").trim();
  const kind = (tc?.kind ?? "").trim().toLowerCase();
  const name = (tc?.name ?? "").trim().toLowerCase();

  // 1. Hard fail-closed checks on mutating ACP kind, diff content, mutating tool names, and write payloads
  if (MUTATING_ACP_KINDS.has(kind)) {
    return { allowed: false, reason: `mutating tool kind '${kind}'` };
  }
  if (hasDiffContent(tc?.content)) {
    return { allowed: false, reason: "tool call contains file diff" };
  }
  if (name && (MUTATING_TOOL_NAMES.has(name) || MUTATING_TOOL_NAME_PREFIX_RE.test(name))) {
    return { allowed: false, reason: `mutating tool name '${name}'` };
  }
  if (hasMutatingInputKeys(tc?.rawInput)) {
    return { allowed: false, reason: "mutating tool input payload" };
  }
  if (
    input.options?.some(
      (opt) =>
        (opt.kind === "allow_once" || opt.kind === "allow_always") &&
        typeof opt.name === "string" &&
        MUTATING_OPTION_WORD_RE.test(opt.name),
    )
  ) {
    return { allowed: false, reason: "mutating permission option" };
  }

  // 2. Deny arbitrary non-ANNA MCP tools (ANNA's own MCP tools were already vetted before readOnly guard)
  if (/^MCP Tool\s+/i.test(title) || name === "call_mcp_tool") {
    return { allowed: false, reason: "non-ANNA MCP tool denied in readOnly" };
  }

  // 3. Check all explicitly supplied file paths against the sensitive secret/auth blocklist
  const extractedPaths = collectRawInputPaths(tc?.rawInput, tc?.locations);
  for (const p of extractedPaths) {
    if (isSensitiveSecretPath(p)) {
      return { allowed: false, reason: "sensitive secret path blocked in readOnly" };
    }
  }

  // 4. Shell / `run_command` execution requests ("guard the outcome, don't kill read-only tools"):
  //    Hard-block sensitive secret paths, while permitting `run_command` / shell commands so
  //    read-only auditors & reviewers can run diagnostic/inspection commands without being killed
  //    mid-turn. Explicit file write/edit/delete tools are still hard-denied above, and direct
  //    read-only Workers enforce zero workspace diff + auto-rollback at handoff time.
  const rawCommand = extractCommandFromRawInput(tc?.rawInput);
  const isExplicitShell =
    rawCommand !== null ||
    kind === "execute" ||
    (name !== "" && SHELL_TOOL_NAMES.has(name)) ||
    /^(?:Shell|Command|Bash|PowerShell|Exec):/i.test(title);

  if (isExplicitShell) {
    const candidate = rawCommand ?? title.replace(/^(?:Shell|Command|Bash|PowerShell|Exec):\s*/i, "").trim();
    if (candidate && isSensitiveSecretPath(candidate)) {
      return { allowed: false, reason: "sensitive secret path blocked in readOnly" };
    }
    return {
      allowed: true,
      reason: "read-only shell/run_command permitted (outcome enforced by direct zero-diff handoff gate)",
    };
  }

  // 5. Explicit read-only ACP kinds (`read`, `search`, `think`) or read-only tool names
  if (READ_ONLY_ACP_KINDS.has(kind) || (name !== "" && READ_ONLY_TOOL_NAMES.has(name))) {
    if (isSensitiveSecretPath(title)) {
      return { allowed: false, reason: "sensitive secret path blocked in readOnly" };
    }
    return {
      allowed: true,
      reason: READ_ONLY_ACP_KINDS.has(kind) ? `read-only ACP kind '${kind}'` : `read-only tool '${name}'`,
    };
  }

  // 6. `agy acp` out-of-workspace file read prompts (`File <path>`) when kind/name is omitted or `other`
  //    (mutating kinds, write tool names, write rawInput keys, diff blocks, and write option labels were
  //    already rejected above).
  const fileTitleMatch = /^File\s+(.+)$/i.exec(title);
  if (fileTitleMatch && (!kind || kind === "other")) {
    const filePath = fileTitleMatch[1]!.trim();
    if (!filePath || isSensitiveSecretPath(filePath)) {
      return { allowed: false, reason: "sensitive secret path blocked in readOnly" };
    }
    return { allowed: true, reason: "read-only file access" };
  }

  // 7. Explicit read-only verb titles (`Read ...`, `View ...`, `List ...`, `Search ...`, `Find ...`, `Grep ...`, `Glob ...`)
  if (/^(?:Read|View|List|Search|Find|Grep|Glob)\s+/i.test(title) && (!kind || kind === "other")) {
    if (isSensitiveSecretPath(title)) {
      return { allowed: false, reason: "sensitive secret path blocked in readOnly" };
    }
    return { allowed: true, reason: "read-only inspection action" };
  }

  // 8. Bare command title without `kind: "execute"` (e.g. `agy acp` sending `title: "Get-ChildItem -Path ..."`)
  if (title && (!kind || kind === "other") && !/(?:\.\.\.|…)\s*$/.test(title)) {
    const shellCheck = evaluateReadOnlyShellCommand(title);
    if (shellCheck.allowed) {
      return shellCheck;
    }
  }

  return { allowed: false, reason: `unverified tool '${title || name || kind || "unknown"}' denied in readOnly` };
}
