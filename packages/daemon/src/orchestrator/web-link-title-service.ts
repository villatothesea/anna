import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

// ============================================================================
// ANNA Daemon — Read-Only SSRF-Guarded Web Link Title Resolver (`web.resolveLinkTitle`)
// ============================================================================

export interface WebLinkTitleResult {
  url: string;
  title: string | null;
}

export interface WebLinkTitleServiceOptions {
  /** Max LRU cache entries (default 256). */
  maxCacheEntries?: number;
  /** Cache entry TTL in ms (default 30 minutes). */
  cacheTtlMs?: number;
  /** Per-request timeout in ms (default 3000ms). */
  timeoutMs?: number;
  /** Maximum HTML response bytes read before aborting the stream (default 32KB). */
  maxBodyBytes?: number;
  /** Maximum HTTP redirect hops (default 3). */
  maxRedirects?: number;
  /** Custom `fetch` implementation (for unit tests). */
  fetchFn?: typeof fetch;
  /** Custom DNS lookup implementation returning resolved IP addresses (for unit tests). */
  dnsLookupFn?: (hostname: string) => Promise<readonly string[]>;
  /** Custom clock (for deterministic TTL tests). */
  nowFn?: () => number;
}

const DEFAULT_MAX_CACHE_ENTRIES = 256;
const DEFAULT_CACHE_TTL_MS = 30 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 3000;
const DEFAULT_MAX_BODY_BYTES = 32 * 1024;
const DEFAULT_MAX_REDIRECTS = 3;
const MAX_TITLE_LENGTH = 160;

/**
 * Returns true if an IPv4 address belongs to loopback, RFC1918 private, link-local,
 * CGNAT, multicast, broadcast, or unspecified ranges.
 */
export function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split(".");
  if (parts.length !== 4) return true;
  const octets = parts.map((p) => Number.parseInt(p, 10));
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = octets as [number, number, number, number];
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 10) return true; // 10.0.0.0/8 private
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

/**
 * Returns true if an IPv6 address is loopback (`::1`), unspecified (`::`), ULA (`fc00::/7`),
 * link-local (`fe80::/10`), multicast (`ff00::/8`), or an IPv4-mapped private IPv4 address.
 */
export function isPrivateOrReservedIpv6(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0] ?? "";
  if (!ip) return true;
  if (ip === "::1" || ip === "::" || ip === "0:0:0:0:0:0:0:1" || ip === "0:0:0:0:0:0:0:0") {
    return true;
  }

  // IPv4-mapped IPv6 in dotted form (`::ffff:127.0.0.1`)
  const v4MappedDotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (v4MappedDotted) {
    return isPrivateOrReservedIpv4(v4MappedDotted[1]!);
  }
  // IPv4-mapped IPv6 in normalized hex form (`::ffff:7f00:1` or `0:0:0:0:0:ffff:7f00:1`)
  const v4MappedHex = /^(?:(?:0:){0,5}|::)ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
  if (v4MappedHex) {
    const hi = Number.parseInt(v4MappedHex[1]!, 16);
    const lo = Number.parseInt(v4MappedHex[2]!, 16);
    const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    return isPrivateOrReservedIpv4(ipv4);
  }

  const firstHextet = ip.split(":")[0] ?? "";
  if (/^[0-9a-f]{1,4}$/i.test(firstHextet)) {
    const firstVal = Number.parseInt(firstHextet, 16);
    // fc00::/7 (Unique Local Addresses)
    if ((firstVal & 0xfe00) === 0xfc00) return true;
    // fe80::/10 (Link-local)
    if ((firstVal & 0xffc0) === 0xfe80) return true;
    // ff00::/8 (Multicast)
    if ((firstVal & 0xff00) === 0xff00) return true;
  }
  return false;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.trim().replace(/^\[|\]$/g, "");
  const kind = isIP(clean);
  if (kind === 4) return isPrivateOrReservedIpv4(clean);
  if (kind === 6) return isPrivateOrReservedIpv6(clean);
  return true;
}

/**
 * Validates that `rawUrl` is a syntactically valid public `http:` or `https:` URL
 * with no credentials and no loopback/private/link-local hostnames or IP literals.
 */
export function parseSafePublicHttpUrl(rawUrl: string): URL | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 4096) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }

  const host = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!host) return null;

  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa")
  ) {
    return null;
  }

  const ipKind = isIP(host);
  if (ipKind === 4 && isPrivateOrReservedIpv4(host)) return null;
  if (ipKind === 6 && isPrivateOrReservedIpv6(host)) return null;

  // Guard against bare numeric or single-label intranet hosts without a dot (e.g. `http://intranet`)
  if (ipKind === 0 && !host.includes(".")) {
    return null;
  }

  return parsed;
}

export function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#0*39;|&#x0*27;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    });
}

function normalizeTitleText(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const decoded = decodeHtmlEntities(raw)
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (!decoded) return null;
  if (decoded.length <= MAX_TITLE_LENGTH) return decoded;
  return `${decoded.slice(0, MAX_TITLE_LENGTH - 1).trimEnd()}…`;
}

function parseMetaTagAttrs(tagBody: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(tagBody)) !== null) {
    const k = m[1]!.toLowerCase();
    const v = m[2] ?? m[3] ?? m[4] ?? "";
    attrs[k] = v;
  }
  return attrs;
}

/**
 * Extracts webpage title from an HTML head/body snippet (up to 32KB),
 * preferring `og:title` (and `twitter:title` fallback) over `<title>`.
 */
export function extractHtmlPageTitle(html: string): string | null {
  if (!html) return null;

  let ogTitle: string | null = null;
  let twitterTitle: string | null = null;

  const metaRe = /<meta\b([^>]*?)\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = metaRe.exec(html)) !== null) {
    const attrs = parseMetaTagAttrs(m[1] ?? "");
    const prop = (attrs.property ?? attrs.name ?? "").trim().toLowerCase();
    const content = attrs.content?.trim();
    if (!content) continue;
    if (prop === "og:title" && !ogTitle) {
      ogTitle = normalizeTitleText(content);
      if (ogTitle) return ogTitle;
    } else if (prop === "twitter:title" && !twitterTitle) {
      twitterTitle = normalizeTitleText(content);
    }
  }

  if (twitterTitle) return twitterTitle;

  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (titleMatch) {
    return normalizeTitleText(titleMatch[1]);
  }
  return null;
}

function detectCharset(contentType: string | null, previewAscii: string): string {
  const headerM = /charset\s*=\s*["']?([A-Za-z0-9._-]+)/i.exec(contentType ?? "");
  if (headerM?.[1]) return headerM[1].toLowerCase();
  const metaM = /<meta\b[^>]*charset\s*=\s*["']?([A-Za-z0-9._-]+)/i.exec(previewAscii);
  if (metaM?.[1]) return metaM[1].toLowerCase();
  return "utf-8";
}

function decodeHtmlBytes(bytes: Uint8Array, contentType: string | null): string {
  const utf8Text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  const charset = detectCharset(contentType, utf8Text.slice(0, 2048));
  if (charset === "utf-8" || charset === "utf8") return utf8Text;
  try {
    return new TextDecoder(charset, { fatal: false }).decode(bytes);
  } catch {
    return utf8Text;
  }
}

interface CacheEntry {
  title: string | null;
  expiresAt: number;
}

export class WebLinkTitleService {
  private readonly maxCacheEntries: number;
  private readonly cacheTtlMs: number;
  private readonly timeoutMs: number;
  private readonly maxBodyBytes: number;
  private readonly maxRedirects: number;
  private readonly fetchFn: typeof fetch;
  private readonly dnsLookupFn: (hostname: string) => Promise<readonly string[]>;
  private readonly nowFn: () => number;

  private readonly cache = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<WebLinkTitleResult>>();

  constructor(options: WebLinkTitleServiceOptions = {}) {
    this.maxCacheEntries = Math.max(16, options.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES);
    this.cacheTtlMs = Math.max(1000, options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS);
    this.timeoutMs = Math.max(200, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    this.maxBodyBytes = Math.max(1024, options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES);
    this.maxRedirects = Math.max(0, Math.min(5, options.maxRedirects ?? DEFAULT_MAX_REDIRECTS));
    this.fetchFn = options.fetchFn ?? fetch;
    this.dnsLookupFn =
      options.dnsLookupFn ??
      (async (hostname: string) => {
        const records = await dnsLookup(hostname, { all: true });
        return records.map((r) => r.address);
      });
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  private getCached(url: string): { hit: boolean; title: string | null } {
    const entry = this.cache.get(url);
    if (!entry) return { hit: false, title: null };
    if (entry.expiresAt <= this.nowFn()) {
      this.cache.delete(url);
      return { hit: false, title: null };
    }
    // Refresh LRU recency
    this.cache.delete(url);
    this.cache.set(url, entry);
    return { hit: true, title: entry.title };
  }

  private setCached(url: string, title: string | null): void {
    this.cache.delete(url);
    this.cache.set(url, {
      title,
      expiresAt: this.nowFn() + this.cacheTtlMs,
    });
    while (this.cache.size > this.maxCacheEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }

  private async verifyTargetSafety(parsed: URL): Promise<boolean> {
    const host = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
    if (!host) return false;
    const ipKind = isIP(host);
    if (ipKind !== 0) {
      return !isPrivateOrReservedIp(host);
    }
    try {
      const addrs = await this.dnsLookupFn(host);
      if (!addrs || addrs.length === 0) return false;
      for (const ip of addrs) {
        if (isPrivateOrReservedIp(ip)) return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  async resolve(rawUrl: string): Promise<WebLinkTitleResult> {
    const trimmed = rawUrl.trim();
    const initialParsed = parseSafePublicHttpUrl(trimmed);
    if (!initialParsed) {
      return { url: trimmed, title: null };
    }

    const cacheKey = initialParsed.href;
    const cached = this.getCached(cacheKey);
    if (cached.hit) {
      return { url: trimmed, title: cached.title };
    }

    const existingInFlight = this.inFlight.get(cacheKey);
    if (existingInFlight) {
      const res = await existingInFlight;
      return { url: trimmed, title: res.title };
    }

    const task = this.fetchAndExtractTitle(trimmed, initialParsed)
      .then((title) => {
        this.setCached(cacheKey, title);
        return { url: trimmed, title };
      })
      .catch(() => {
        this.setCached(cacheKey, null);
        return { url: trimmed, title: null };
      })
      .finally(() => {
        this.inFlight.delete(cacheKey);
      });

    this.inFlight.set(cacheKey, task);
    return task;
  }

  private async fetchAndExtractTitle(rawUrl: string, initialParsed: URL): Promise<string | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      let currentUrl = initialParsed;
      let response: Response | null = null;

      for (let hop = 0; hop <= this.maxRedirects; hop += 1) {
        const safe = await this.verifyTargetSafety(currentUrl);
        if (!safe) return null;

        const res = await this.fetchFn(currentUrl.href, {
          method: "GET",
          redirect: "manual",
          signal: controller.signal,
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 ANNA/1.0",
            Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
          },
        });

        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers.get("location");
          try {
            await res.body?.cancel();
          } catch {
            // ignore body cancel error
          }
          if (!loc || hop >= this.maxRedirects) return null;
          let nextUrl: URL;
          try {
            nextUrl = new URL(loc, currentUrl);
          } catch {
            return null;
          }
          const safeNext = parseSafePublicHttpUrl(nextUrl.href);
          if (!safeNext) return null;
          currentUrl = safeNext;
          continue;
        }

        response = res;
        break;
      }

      if (!response || !response.ok) {
        try {
          await response?.body?.cancel();
        } catch {
          // ignore
        }
        return null;
      }

      const contentType = response.headers.get("content-type");
      if (
        contentType &&
        !/text\/html|application\/xhtml\+xml|text\/plain/i.test(contentType)
      ) {
        try {
          await response.body?.cancel();
        } catch {
          // ignore
        }
        return null;
      }

      const chunks: Uint8Array[] = [];
      let totalBytes = 0;

      if (response.body && typeof response.body.getReader === "function") {
        const reader = response.body.getReader();
        try {
          while (totalBytes < this.maxBodyBytes) {
            const { done, value } = await reader.read();
            if (done || !value) break;
            const remaining = this.maxBodyBytes - totalBytes;
            if (value.byteLength > remaining) {
              chunks.push(value.subarray(0, remaining));
              totalBytes += remaining;
              break;
            }
            chunks.push(value);
            totalBytes += value.byteLength;
          }
        } finally {
          try {
            await reader.cancel();
          } catch {
            // ignore
          }
        }
      } else {
        const buf = new Uint8Array(await response.arrayBuffer());
        chunks.push(buf.subarray(0, Math.min(buf.byteLength, this.maxBodyBytes)));
        totalBytes = chunks[0]!.byteLength;
      }

      if (totalBytes === 0) return null;
      const merged = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }

      const html = decodeHtmlBytes(merged, contentType);
      return extractHtmlPageTitle(html);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      if (!controller.signal.aborted) {
        controller.abort();
      }
    }
  }
}
