/**
 * Pure helpers that turn official CLI auth/status output into compact, human-readable
 * account metadata (email + subscription tier label). No I/O, no credential files.
 */
/**
 * Placeholder "email" older daemon builds stored for Antigravity before any real
 * account data existed. It is not an account and must never be shown.
 */
export const LEGACY_AGY_PLACEHOLDER_EMAIL = "原生 CLI 已托管";

export function isLegacyPlaceholderEmail(email: string | null | undefined): boolean {
  return typeof email === "string" && email.trim() === LEGACY_AGY_PLACEHOLDER_EMAIL;
}

const KNOWN_PLAN_WORDS: Record<string, string> = {
  pro: "Pro",
  max: "Max",
  free: "Free",
  team: "Team",
  enterprise: "Enterprise",
  plus: "Plus",
  business: "Business",
  edu: "Edu",
  premium: "Premium",
  ultra: "Ultra",
};

/**
 * Maps a raw plan/tier identifier reported by a CLI to a short display label.
 *
 * - Claude `claude auth status` → `planTier: "max_5x"` → `Max 5x`, `max_20x` → `Max 20x`,
 *   `pro` → `Pro`, `default_claude_max_20x` → `Max 20x`.
 * - Already human labels (e.g. Antigravity ACP tier `Google AI Ultra`) pass through unchanged.
 * - Empty / unusable input → `null`.
 */
export function formatCliPlanLabel(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/^["']+|["')\]]+$/g, "").trim();
  if (!trimmed) return null;

  // Already human-readable (contains whitespace or uppercase) → keep as reported.
  if (/\s/.test(trimmed) || /[A-Z]/.test(trimmed)) return trimmed;

  const id = trimmed
    .toLowerCase()
    .replace(/^default[_-]/, "")
    .replace(/^claude[_-]/, "");

  const maxMultiplier = id.match(/^max[_-]?(\d+)x$/);
  if (maxMultiplier?.[1]) return `Max ${maxMultiplier[1]}x`;

  const words = id.split(/[_-]+/).filter(Boolean);
  if (words.length === 0) return null;
  return words
    .map((w) => {
      if (KNOWN_PLAN_WORDS[w]) return KNOWN_PLAN_WORDS[w];
      if (/^\d+x$/.test(w)) return w;
      if (w === "ai") return "AI";
      return w.charAt(0).toUpperCase() + w.slice(1);
    })
    .join(" ");
}

/**
 * Parses `codex login status` output (official, read-only). Codex never reports an email or plan;
 * it only says whether (and how) the CLI is signed in.
 *   - `Logged in using ChatGPT`               → signed in (ChatGPT)
 *   - `Logged in using an API key - sk-…`     → signed in (API key; key is never kept)
 *   - `Not logged in` / non-zero exit         → signed out
 */
export function parseCodexLoginStatus(
  raw: string,
  exitCode: number,
): { loggedIn: boolean; authMethod: "ChatGPT" | "API key" | null } {
  const lower = raw.toLowerCase();
  if (lower.includes("not logged in") || lower.includes("logged out")) {
    return { loggedIn: false, authMethod: null };
  }
  if (/logged in/i.test(raw)) {
    if (/chatgpt/i.test(raw)) return { loggedIn: true, authMethod: "ChatGPT" };
    if (/api[\s_-]?key/i.test(raw)) return { loggedIn: true, authMethod: "API key" };
    return { loggedIn: exitCode === 0, authMethod: null };
  }
  return { loggedIn: false, authMethod: null };
}

/** True when a status probe was killed by our own timeout (state is unknown, not "logged out"). */
export function isProbeTimeout(res: { exitCode: number; stderr: string }): boolean {
  return res.exitCode === 124 && /^Timed out after/i.test(res.stderr);
}

/**
 * True ONLY when `agy login --status` output explicitly states the user is signed/logged out.
 * Abnormal non-zero exit codes with empty/error output must NOT wipe an existing active login.
 */
export function isExplicitAgyLoggedOutOutput(raw: string): boolean {
  return /not\s+(?:signed|logged)\s+in|signed\s+out|logged\s+out|unauthenticated|no\s+active\s+(?:account|session)/i.test(
    raw,
  );
}

/**
 * Parses `agy login --status` output (official, read-only; exit 0 if signed in, 1 otherwise).
 * Never touches credential files.
 *   - `Signed in as dev@example.com (Google OAuth).`  → signed in, email + auth method
 *   - non-zero exit / "not signed in"                → signed out
 */
export function parseAgyLoginStatus(
  raw: string,
  exitCode: number,
): { loggedIn: boolean; email: string | null; authMethod: string | null } {
  if (exitCode !== 0 || /not\s+(signed|logged)\s+in|signed\s+out|logged\s+out/i.test(raw)) {
    return { loggedIn: false, email: null, authMethod: null };
  }
  const m = raw.match(/signed\s+in\s+as\s+([^\s()]+@[^\s()]+?)\.?(?:\s*\(([^)]+)\))?\.?\s*$/im);
  if (!m) return { loggedIn: /signed\s+in/i.test(raw), email: null, authMethod: null };
  return { loggedIn: true, email: m[1] ?? null, authMethod: m[2]?.trim() || null };
}

/**
 * Parses `grok models` authentication banner (official, read-only):
 *   - `You are logged in with grok.com.` → signed in
 *   - `You are not authenticated.`       → signed out (note: `grok models` exits 0 even when signed out!)
 */
export function parseGrokLoginStatus(
  raw: string,
  exitCode: number,
): { loggedIn: boolean; authMethod: string | null } {
  const lower = raw.toLowerCase();
  if (
    exitCode !== 0 ||
    lower.includes("not authenticated") ||
    lower.includes("not logged in") ||
    lower.includes("logged out")
  ) {
    return { loggedIn: false, authMethod: null };
  }
  const m = raw.match(/logged\s+in\s+with\s+([^\r\n.]+(?:\.[^\r\n.]+)?)/i);
  if (m?.[1]) {
    return { loggedIn: true, authMethod: m[1].trim() };
  }
  if (/logged\s+in|authenticated/i.test(raw)) {
    return { loggedIn: true, authMethod: null };
  }
  return { loggedIn: false, authMethod: null };
}

/**
 * Parses `devin auth status` output (official, read-only):
 *   Logged in (via Devin).
 *   Email: villa@example.com
 *   Tier:  Devin Free
 */
export function parseDevinAuthStatus(
  raw: string,
  exitCode: number,
): { loggedIn: boolean; email: string | null; plan: string | null } {
  const lower = raw.toLowerCase();
  if (
    exitCode !== 0 ||
    lower.includes("not logged in") ||
    lower.includes("logged out") ||
    lower.includes("not authenticated")
  ) {
    return { loggedIn: false, email: null, plan: null };
  }
  if (!/logged\s+in/i.test(raw)) {
    return { loggedIn: false, email: null, plan: null };
  }
  const emailMatch = raw.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  const tierMatch = raw.match(/^\s*Tier:\s*(.+)$/im) ?? raw.match(/^\s*Plan:\s*(.+)$/im);
  return {
    loggedIn: true,
    email: emailMatch ? emailMatch[0] : null,
    plan: tierMatch?.[1]?.trim() || null,
  };
}
