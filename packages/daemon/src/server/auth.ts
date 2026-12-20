import { timingSafeEqual } from "node:crypto";

export function safeTokenEquals(expected: string, candidate: string | null | undefined): boolean {
  if (!candidate) return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(candidate, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function extractAuthToken(req: Request): string | null {
  const auth = req.headers.get("authorization");
  if (auth && auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  const url = new URL(req.url);
  return url.searchParams.get("token");
}

/**
 * Guard against cross-site WebSocket hijacking from browser web pages.
 * Only empty Origin, `nsh://*`, or `file://*` are allowed; `http://*` and `https://*` are rejected with 403.
 */
export function isAllowedOrigin(origin: string | null): boolean {
  if (!origin || origin.trim() === "") return true;
  const lower = origin.trim().toLowerCase();
  if (lower.startsWith("nsh://") || lower.startsWith("file://")) {
    return true;
  }
  return false;
}
