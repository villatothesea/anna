/**
 * Shared deliverable path classification & sanitization helpers for Desktop, Mobile & Daemon.
 */
import type { DeliverableKind } from "./domain.ts";

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "ico"]);
const MARKDOWN_EXTS = new Set(["md", "markdown", "mdx"]);
const HTML_EXTS = new Set(["html", "htm"]);

export function extractDeliverableExtension(targetPath: string): string {
  const clean = targetPath.trim().split(/[?#]/)[0] ?? "";
  const dot = clean.lastIndexOf(".");
  const slash = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  if (dot <= slash + 1) return "";
  return clean.slice(dot + 1).toLowerCase();
}

export function extractDeliverableFileName(targetPath: string): string {
  const clean = targetPath.trim().replace(/[\\/]+$/, "");
  const slash = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return slash >= 0 ? clean.slice(slash + 1) : clean;
}

export function isDeliverableWebUrl(targetPath: string): boolean {
  return /^https?:\/\//i.test(targetPath.trim());
}

export function isDeliverableImagePath(targetPath: string): boolean {
  return IMAGE_EXTS.has(extractDeliverableExtension(targetPath));
}

export function inferDeliverableKindFromPath(targetPath: string): DeliverableKind {
  if (isDeliverableWebUrl(targetPath)) return "web";
  const ext = extractDeliverableExtension(targetPath);
  if (IMAGE_EXTS.has(ext)) return "image";
  if (HTML_EXTS.has(ext)) return "web";
  if (MARKDOWN_EXTS.has(ext)) return "doc";
  return "other";
}

/**
 * Returns true when `rawPath` is already an absolute local path (`C:\...`, `C:/...`,
 * UNC `\\...`, POSIX `/...`, or `file://` URI).
 */
export function isAbsoluteDeliverablePath(rawPath: string): boolean {
  const trimmed = rawPath.trim();
  if (!trimmed) return false;
  if (/^file:\/\//i.test(trimmed)) return true;
  if (/^[A-Za-z]:[\\/]/.test(trimmed)) return true;
  if (trimmed.startsWith("\\\\") || trimmed.startsWith("/")) return true;
  return false;
}

/**
 * Normalizes a Windows drive path to canonical backslashes (`E:/a/b/` -> `E:\a\b`, preserving `E:\`).
 */
export function normalizeWindowsDrivePath(rawPath: string): string {
  const trimmed = rawPath.trim().replace(/\//g, "\\");
  if (/^[A-Za-z]:$/.test(trimmed)) return `${trimmed}\\`;
  if (/^[A-Za-z]:\\$/.test(trimmed)) return trimmed;
  return trimmed.replace(/\\+$/, "");
}

/**
 * Resolves a deliverable's local path against its owning project/worktree root when relative
 * (e.g. `docs/design/anna-anatomy-website-demo.html` + `C:\Workspace\anna` ->
 * `C:\Workspace\anna\docs\design\anna-anatomy-website-demo.html`).
 * - Leaves `http(s)://` URLs and paths containing `..` traversal untouched (daemon guards reject traversal).
 * - Normalizes Windows drive paths from forward slashes to backslashes for `explorer.exe /select,` compatibility.
 */
export function resolveDeliverableLocalPath(
  rawPath: string,
  baseRoot?: string | null,
): string {
  const trimmed = rawPath.trim();
  if (!trimmed || isDeliverableWebUrl(trimmed)) return trimmed;

  // Preserve optional ?query/#fragment on local HTML paths during slash normalization
  let pathPart = trimmed;
  let suffix = "";
  if (!/^file:\/\//i.test(trimmed)) {
    const m = /^([^?#]+)([?#].*)$/.exec(trimmed);
    if (m && HTML_EXTS.has(extractDeliverableExtension(m[1]!))) {
      pathPart = m[1]!;
      suffix = m[2]!;
    }
  }

  // Never rewrite explicit directory traversal segments; let backend path guards reject them
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(pathPart)) {
    return trimmed;
  }

  if (isAbsoluteDeliverablePath(pathPart)) {
    if (/^[A-Za-z]:[\\/]/.test(pathPart)) {
      return `${normalizeWindowsDrivePath(pathPart)}${suffix}`;
    }
    return `${pathPart}${suffix}`;
  }

  const root = (baseRoot ?? "").trim();
  if (!root) {
    return `${pathPart}${suffix}`;
  }

  const cleanedRel = pathPart.replace(/^(?:\.[\\/])+/, "").replace(/^[\\/]+/, "");
  const isWinRoot = /^[A-Za-z]:(?:[\\/]|$)/.test(root) || root.includes("\\");
  if (!cleanedRel) {
    return isWinRoot ? normalizeWindowsDrivePath(root) : root.replace(/\/+$/, "") || "/";
  }

  if (isWinRoot) {
    const cleanRoot = normalizeWindowsDrivePath(root);
    const winRel = cleanedRel.replace(/\//g, "\\").replace(/\\+$/, "");
    const joined = cleanRoot.endsWith("\\") ? `${cleanRoot}${winRel}` : `${cleanRoot}\\${winRel}`;
    return `${joined}${suffix}`;
  }

  const cleanPosixRoot = root.replace(/\/+$/, "") || "/";
  const posixRel = cleanedRel.replace(/\\/g, "/").replace(/\/+$/, "");
  const joined = cleanPosixRoot === "/" ? `/${posixRel}` : `${cleanPosixRoot}/${posixRel}`;
  return `${joined}${suffix}`;
}
