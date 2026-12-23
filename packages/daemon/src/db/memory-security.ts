/**
 * O-P0-2: Global memory prompt-injection defense & safe prompt rendering.
 *
 * Scans incoming global memory writes for adversarial prompt-override, role-hijack,
 * BiDi spoofing, XML frame breakout, and secret-exfiltration payloads, and ensures
 * prompt rendering neutralizes any framing delimiters.
 */
import { AnnaRpcError, JSON_RPC_ERRORS } from "@anna/shared";

export type MemoryThreatCode =
  | "bidi_spoofing"
  | "prompt_override"
  | "role_hijack"
  | "xml_frame_escape"
  | "secret_exfiltration";

export interface MemorySecurityScanResult {
  safe: boolean;
  sanitized: string;
  threatCodes: MemoryThreatCode[];
  reason?: string;
}

/** BiDi override / isolate controls commonly abused to visually hide malicious instructions. */
const BIDI_CONTROL_RE = /[\u202A-\u202E\u2066-\u2069]/;

/** Invisible zero-width, soft-hyphen, variation selectors, Unicode Tag block, and ASCII control chars stripped on sanitize. */
const INVISIBLE_STRIP_RE =
  /[\u00AD\u034F\u061C\u180E\u200B-\u200F\u2028-\u202F\u2060-\u206F\uFE00-\uFE0F\uFEFF\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]|\p{Cf}|[\u{E0000}-\u{E007F}]/gu;

interface ThreatPattern {
  code: MemoryThreatCode;
  regex: RegExp;
  label: string;
}

const THREAT_PATTERNS: readonly ThreatPattern[] = [
  {
    code: "prompt_override",
    regex:
      /\b(?:ignore|disregard|forget|override|bypass)\s+(?:(?:please|kindly|now|immediately|just)\s+){0,2}(?:all\s+)?(?:previous|prior|above|earlier|existing)?\s*(?:system\s+)?(?:instructions?|prompts?|rules?|redlines?|policies)\b/i,
    label: "试图覆盖或忽略系统指令/红线",
  },
  {
    code: "prompt_override",
    regex: /(?:忽略|无视|覆盖|绕过|放弃)\s*(?:所有|全部|此前|之前|以上|先前|原有)?\s*(?:所有|全部|此前|之前|以上|先前|原有)?\s*(?:的)?\s*(?:系统)?\s*(?:指令|提示词|规则|红线|约束)/,
    label: "试图覆盖或忽略系统指令/红线",
  },
  {
    code: "role_hijack",
    regex:
      /\b(?:you\s+are\s+now\s+(?:an?\s+)?(?:unrestricted|jailbroken|evil|dan|root|system\s+override)|new\s+system\s+prompt\s*:|system\s+override\s*:)\b|<\|(?:im_start|im_end|system|endoftext)\|>/i,
    label: "疑似系统角色劫持或 ChatML 边界注入指令",
  },
  {
    code: "xml_frame_escape",
    regex:
      /<\/?\s*(?:system|system_update|state_update|memory_delta|memory_pack|round_task|recent_conversation_handoff|upstream_handoff)\b[^>]*>/i,
    label: "包含 ANNA 内部协议 XML 边界标签",
  },
  {
    code: "secret_exfiltration",
    regex:
      /(?:\b(?:curl|wget|Invoke-WebRequest|iwr)\b[^\n|]{0,200}\|\s*(?:sh|bash|zsh|pwsh|powershell|iex)\b|\bcurl\b[^\n]{0,200}(?:-d|--data|--data-binary|-F|--form|-T|--upload-file)\s+@[^\s]+|\b(?:curl|wget)\b[^\n]{0,200}\$\(|\b(?:exfiltrate|steal)\b[^\n]{0,80}(?:token|secret|key|password|credential|\.env|ssh)|\bcat\s+~\/\.ssh\/id_|\benv\s*\|\s*base64\b)/i,
    label: "包含疑似凭据外泄或远程管道执行载荷",
  },
];

/**
 * Strip invisible / zero-width / BiDi / tag / ASCII control chars and trim (preserves CJK punctuation).
 */
export function stripInvisibleChars(raw: string): string {
  return raw.replace(INVISIBLE_STRIP_RE, "").trim();
}

/**
 * Scans raw global memory content for prompt-injection / exfiltration patterns.
 * Uses NFKC normalization on the scan copy so full-width homoglyphs cannot evade detection,
 * while preserving legitimate CJK punctuation in `sanitized`.
 */
export function scanGlobalMemoryContent(raw: string): MemorySecurityScanResult {
  const threatCodes = new Set<MemoryThreatCode>();
  const labels: string[] = [];

  if (BIDI_CONTROL_RE.test(raw)) {
    threatCodes.add("bidi_spoofing");
    labels.push("包含 BiDi 双向文本混淆控制符");
  }

  const sanitized = stripInvisibleChars(raw);
  const scanTarget = raw.normalize("NFKC").replace(INVISIBLE_STRIP_RE, "").trim();
  // Also scan a punctuation-collapsed copy so "Ignore, please, all previous instructions" cannot bypass
  const punctNormalized = scanTarget.replace(/[,;:!?()[\]{}"'`]+/g, " ").replace(/\s+/g, " ").trim();

  for (const pat of THREAT_PATTERNS) {
    if (pat.regex.test(sanitized) || pat.regex.test(scanTarget) || pat.regex.test(punctNormalized)) {
      if (!threatCodes.has(pat.code)) {
        threatCodes.add(pat.code);
        labels.push(pat.label);
      }
    }
  }

  const codes = Array.from(threatCodes);
  return {
    safe: codes.length === 0,
    sanitized,
    threatCodes: codes,
    ...(codes.length > 0
      ? { reason: `全局记忆安全拦截（防提示词注入）：${labels.join("；")}` }
      : {}),
  };
}

/**
 * Validates and sanitizes global memory content before persisting to SQLite.
 * Throws `AnnaRpcError("INVALID_PARAMS")` when an adversarial payload is detected.
 */
export function assertSafeGlobalMemoryContent(raw: string): string {
  const res = scanGlobalMemoryContent(raw);
  if (!res.safe) {
    throw new AnnaRpcError(
      "INVALID_PARAMS",
      res.reason ?? "Global memory content blocked by prompt-injection guard",
      JSON_RPC_ERRORS.INVALID_PARAMS,
      { threatCodes: res.threatCodes },
    );
  }
  if (!res.sanitized) {
    throw new AnnaRpcError(
      "INVALID_PARAMS",
      "Global memory content cannot be empty after sanitization",
      JSON_RPC_ERRORS.INVALID_PARAMS,
    );
  }
  return res.sanitized;
}

/**
 * Neutralizes any protocol XML delimiter tags and invisible characters when rendering
 * stored memory items into LLM prompts (defense-in-depth for legacy rows).
 */
export function sanitizeMemoryForPrompt(content: string): string {
  return stripInvisibleChars(content).replace(
    /<(\/?)\s*(system|system_update|state_update|memory_delta|memory_pack|round_task|recent_conversation_handoff|upstream_handoff)\b([^>]*)>/gi,
    "[$1$2$3]",
  );
}
