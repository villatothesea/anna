/**
 * Wave 3 O-P1-3: Zero-Cost Automatic Deliverable Precheck.
 *
 * Checks deliverables & verification artifacts cleanly with zero heavy dependencies:
 * - File existence & non-empty size
 * - Image magic-byte verification (PNG / JPEG / GIF / WebP / SVG)
 * - Markdown relative-link dead-link detection
 * - Unresolved placeholder markers (`TODO`, `TBD`, `PLACEHOLDER`, `FIXME`) on final deliverables
 */
import { closeSync, existsSync, openSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, isAbsolute, resolve } from "node:path";
import type {
  DeliverablePrecheckIssueDTO,
  DeliverablePrecheckResultDTO,
  DeliverablePurpose,
} from "@anna/shared";
import { isSubPathOf } from "../worktree/manager.ts";

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"]);
const MD_EXTS = new Set([".md", ".markdown"]);
const PLACEHOLDER_RE = /\b(?:TODO|TBD|FIXME|PLACEHOLDER|LOREM IPSUM)\b/;
const MD_LINK_RE = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

function hasValidImageSignature(ext: string, buf: Buffer): boolean {
  if (ext === ".png") {
    return buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  }
  if (ext === ".jpg" || ext === ".jpeg") {
    return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (ext === ".gif") {
    return buf.length >= 6 && buf.subarray(0, 4).toString("ascii") === "GIF8";
  }
  if (ext === ".webp") {
    return (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString("ascii") === "RIFF" &&
      buf.subarray(8, 12).toString("ascii") === "WEBP"
    );
  }
  if (ext === ".svg") {
    return buf.toString("utf8", 0, Math.min(buf.length, 512)).toLowerCase().includes("<svg");
  }
  return true;
}

function readFileHeaderBytes(filePath: string, maxBytes = 512): Buffer {
  const fd = openSync(filePath, "r");
  try {
    const buf = Buffer.allocUnsafe(maxBytes);
    const bytesRead = readSync(fd, buf, 0, maxBytes, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    closeSync(fd);
  }
}

function isPathWithinAllowedRoots(
  absPath: string,
  allowedRoots: readonly string[],
): boolean {
  let targetForCheck = absPath;
  if (existsSync(absPath)) {
    try {
      targetForCheck = realpathSync(absPath);
    } catch {
      return false;
    }
  } else {
    // Walk up to nearest existing ancestor to catch directory symlinks/junctions even for non-existent files
    let probe = dirname(absPath);
    while (probe && !existsSync(probe)) {
      const next = dirname(probe);
      if (next === probe) break;
      probe = next;
    }
    if (probe && existsSync(probe)) {
      try {
        const realProbe = realpathSync(probe);
        const relTail = absPath.slice(probe.length).replace(/^[\\/]+/, "");
        targetForCheck = relTail ? resolve(realProbe, relTail) : realProbe;
      } catch {
        return false;
      }
    }
  }
  return allowedRoots.some((root) => {
    if (!root) return false;
    const resolvedRoot = resolve(root);
    let realRoot = resolvedRoot;
    if (existsSync(resolvedRoot)) {
      try {
        realRoot = realpathSync(resolvedRoot);
      } catch {
        return false;
      }
    }
    // R2-P1-07: Strictly check resolved realpath inside realRoot (NEVER `|| isSubPathOf(absPath, resolvedRoot)`!)
    return isSubPathOf(targetForCheck, realRoot);
  });
}

export function runDeliverablePrecheck(input: {
  path: string;
  purpose?: DeliverablePurpose;
  baseDir?: string;
  /** P1-06: Optional allowed workspace root directories; prevents arbitrary host disk probing via RPC. */
  allowedRoots?: readonly string[];
}): DeliverablePrecheckResultDTO {
  const checkedAt = Date.now();
  const issues: DeliverablePrecheckIssueDTO[] = [];
  const rawPath = input.path.trim();
  const purpose: DeliverablePurpose = input.purpose ?? "deliverable";

  // Remote HTTP/HTTPS URLs are accepted without local disk probing
  if (/^https?:\/\//i.test(rawPath)) {
    return { passed: true, checkedAt, sizeBytes: null, issues: [] };
  }

  const absPath = isAbsolute(rawPath)
    ? resolve(rawPath)
    : resolve(input.baseDir || process.cwd(), rawPath);

  // P1-06 / R2-P1-07: Enforce workspace root fence via realpath (blocks NTFS junctions/symlinks!)
  if (input.allowedRoots && input.allowedRoots.length > 0) {
    if (!isPathWithinAllowedRoots(absPath, input.allowedRoots)) {
      issues.push({
        code: "path_outside_workspace",
        severity: "error",
        message: `Deliverable path escapes allowed project/workspace roots: ${rawPath}`,
        target: rawPath,
      });
      return { passed: false, checkedAt, sizeBytes: null, issues };
    }
  }

  if (!existsSync(absPath)) {
    issues.push({
      code: "file_missing",
      severity: "error",
      message: `Deliverable file does not exist: ${rawPath}`,
      target: rawPath,
    });
    return { passed: false, checkedAt, sizeBytes: null, issues };
  }

  let st;
  try {
    st = statSync(absPath);
  } catch {
    issues.push({
      code: "file_missing",
      severity: "error",
      message: `Deliverable file unreadable: ${rawPath}`,
      target: rawPath,
    });
    return { passed: false, checkedAt, sizeBytes: null, issues };
  }

  if (st.isDirectory()) {
    return { passed: true, checkedAt, sizeBytes: 0, issues: [] };
  }

  if (st.size === 0) {
    issues.push({
      code: "empty_file",
      severity: "error",
      message: `Deliverable file is empty (0 bytes): ${rawPath}`,
      target: rawPath,
    });
    return { passed: false, checkedAt, sizeBytes: 0, issues };
  }

  const ext = extname(absPath).toLowerCase();
  if (IMAGE_EXTS.has(ext)) {
    try {
      // P1-06: Read ONLY first 512 bytes (never load huge multi-MB/GB images into RAM!)
      const buf = readFileHeaderBytes(absPath, 512);
      if (!hasValidImageSignature(ext, buf)) {
        issues.push({
          code: "invalid_image_header",
          severity: "error",
          message: `Image file '${rawPath}' has an invalid or corrupted ${ext} header`,
          target: rawPath,
        });
      }
    } catch {
      issues.push({
        code: "invalid_image_header",
        severity: "error",
        message: `Unable to read image file '${rawPath}'`,
        target: rawPath,
      });
    }
  } else if (MD_EXTS.has(ext) && st.size <= 512 * 1024) {
    try {
      const content = readFileSync(absPath, "utf8");
      const dir = dirname(absPath);
      // 1. Check relative Markdown links
      MD_LINK_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = MD_LINK_RE.exec(content)) !== null) {
        const href = (match[1] ?? "").trim();
        if (
          !href ||
          href.startsWith("#") ||
          /^(?:https?|mailto|file|data|anna):/i.test(href)
        ) {
          continue;
        }
        const cleanHref = href.split("#")[0]?.split("?")[0] ?? "";
        if (!cleanHref) continue;
        const resolvedLink = isAbsolute(cleanHref) ? cleanHref : resolve(dir, cleanHref);
        if (input.allowedRoots && input.allowedRoots.length > 0) {
          if (!isPathWithinAllowedRoots(resolvedLink, input.allowedRoots)) {
            issues.push({
              code: "path_outside_workspace",
              severity: "error",
              message: `Relative Markdown link '${href}' escapes allowed workspace roots`,
              target: href,
            });
            continue;
          }
        }
        if (!existsSync(resolvedLink)) {
          issues.push({
            code: "broken_markdown_link",
            severity: "error",
            message: `Broken relative Markdown link '${href}' in '${rawPath}'`,
            target: href,
          });
        }
      }
      // 2. Check unresolved placeholder markers (error on final deliverables, warning on verification notes)
      if (PLACEHOLDER_RE.test(content)) {
        issues.push({
          code: "placeholder_marker",
          severity: purpose === "deliverable" ? "error" : "warning",
          message: `Markdown file '${rawPath}' contains unresolved placeholder marker (TODO/TBD/FIXME/PLACEHOLDER)`,
          target: rawPath,
        });
      }
    } catch {
      // ignore read failure
    }
  }

  const hasError = issues.some((i) => i.severity === "error");
  return {
    passed: !hasError,
    checkedAt,
    sizeBytes: st.size,
    issues,
  };
}
