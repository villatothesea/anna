/**
 * O-P0-3: Same-port `*.localhost` Subdomain Reverse Proxy for `annad`.
 *
 * Maps `http://<subdomain>.localhost:<annadPort>/...` (and WebSocket upgrades such as Vite HMR)
 * directly to isolated Worktree dev servers on `127.0.0.1:<targetPort>` — zero admin rights,
 * zero `/etc/hosts` edits, zero extra ports.
 *
 * Security invariants:
 * - Only accepts requests from loopback IPs (`isLocalhostAddress`).
 * - Strictly pins upstream target to `127.0.0.1` (zero SSRF).
 * - Blocks proxy loops (`x-anna-proxy-hop` header or `targetPort === gatewayPort` -> 508).
 */
import { AnnaRpcError, JSON_RPC_ERRORS, type SubdomainProxyRouteDTO } from "@anna/shared";

const SUBDOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
]);

export const ANNA_PROXY_HOP_HEADER = "x-anna-proxy-hop";

/**
 * Sanitizes an arbitrary project/worker label into a valid DNS subdomain label (`[a-z0-9-]`).
 */
export function sanitizeSubdomainLabel(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63)
    .replace(/-+$/, "");
  return cleaned;
}

/**
 * Extracts `<subdomain>` from a `Host` header ending in `.localhost` (e.g. `fe-app.localhost:48219`).
 * Returns `null` for bare `localhost`, `127.0.0.1`, LAN IPs, or invalid hostnames.
 */
export function extractLocalhostSubdomain(hostHeader: string | null | undefined): string | null {
  if (!hostHeader) return null;
  const hostOnly = hostHeader.trim().toLowerCase().replace(/:\d+$/, "");
  if (!hostOnly.endsWith(".localhost")) return null;
  const sub = hostOnly.slice(0, -".localhost".length);
  if (!sub || sub.includes("..")) return null;
  const labels = sub.split(".");
  if (labels.some((l) => !SUBDOMAIN_LABEL_RE.test(l))) return null;
  return sub;
}

export interface ProxyRouteRecord {
  subdomain: string;
  targetHost: "127.0.0.1";
  targetPort: number;
  projectId: string | null;
  subAgentId: string | null;
  subAgentCode: string | null;
  serviceName: string | null;
  createdAt: number;
}

export class SubdomainProxyRegistry {
  private readonly routes = new Map<string, ProxyRouteRecord>();
  private getGatewayPort: () => number;

  constructor(getGatewayPort: () => number = () => 0) {
    this.getGatewayPort = getGatewayPort;
  }

  public setGatewayPortProvider(fn: () => number): void {
    this.getGatewayPort = fn;
  }

  private toDto(rec: ProxyRouteRecord): SubdomainProxyRouteDTO {
    const gwPort = this.getGatewayPort();
    const host = `${rec.subdomain}.localhost`;
    return {
      subdomain: rec.subdomain,
      host,
      url: gwPort > 0 ? `http://${host}:${gwPort}` : `http://${host}`,
      targetHost: rec.targetHost,
      targetPort: rec.targetPort,
      projectId: rec.projectId,
      subAgentId: rec.subAgentId,
      subAgentCode: rec.subAgentCode,
      serviceName: rec.serviceName,
      createdAt: rec.createdAt,
    };
  }

  public register(input: {
    subdomain: string;
    targetPort: number;
    projectId?: string | null;
    subAgentId?: string | null;
    subAgentCode?: string | null;
    serviceName?: string | null;
  }): SubdomainProxyRouteDTO {
    const rawSub = input.subdomain.trim().toLowerCase().replace(/\.localhost$/i, "");
    const labels = rawSub.split(".").map(sanitizeSubdomainLabel).filter(Boolean);
    const sub = labels.join(".");
    if (!sub || labels.some((l) => !SUBDOMAIN_LABEL_RE.test(l))) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `Invalid subdomain '${input.subdomain}'`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
    if (!Number.isInteger(input.targetPort) || input.targetPort < 1 || input.targetPort > 65535) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `Invalid targetPort: ${String(input.targetPort)}`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
    const gwPort = this.getGatewayPort();
    if (gwPort > 0 && input.targetPort === gwPort) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `targetPort (${input.targetPort}) cannot match annad's own listening port`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
    const rec: ProxyRouteRecord = {
      subdomain: sub,
      targetHost: "127.0.0.1",
      targetPort: input.targetPort,
      projectId: input.projectId ?? null,
      subAgentId: input.subAgentId ?? null,
      subAgentCode: input.subAgentCode ?? null,
      serviceName: input.serviceName ?? null,
      createdAt: Date.now(),
    };
    this.routes.set(sub, rec);
    return this.toDto(rec);
  }

  public unregister(subdomain: string): boolean {
    const norm = subdomain.trim().toLowerCase().replace(/\.localhost$/i, "");
    return this.routes.delete(norm);
  }

  public unregisterBySubAgent(subAgentId: string): number {
    let removed = 0;
    for (const [sub, rec] of this.routes.entries()) {
      if (rec.subAgentId === subAgentId) {
        this.routes.delete(sub);
        removed += 1;
      }
    }
    return removed;
  }

  public resolve(subdomain: string): SubdomainProxyRouteDTO | null {
    const rec = this.routes.get(subdomain.trim().toLowerCase());
    return rec ? this.toDto(rec) : null;
  }

  public findByPort(port: number): SubdomainProxyRouteDTO | null {
    for (const rec of this.routes.values()) {
      if (rec.targetPort === port) return this.toDto(rec);
    }
    return null;
  }

  public list(filter?: { projectId?: string; subAgentId?: string }): SubdomainProxyRouteDTO[] {
    const out: SubdomainProxyRouteDTO[] = [];
    for (const rec of this.routes.values()) {
      if (filter?.projectId && rec.projectId !== filter.projectId) continue;
      if (filter?.subAgentId && rec.subAgentId !== filter.subAgentId) continue;
      out.push(this.toDto(rec));
    }
    return out.sort((a, b) => a.subdomain.localeCompare(b.subdomain));
  }
}

/**
 * Proxies an HTTP request arriving on `<subdomain>.localhost:<gwPort>` to `http://127.0.0.1:<targetPort>`.
 */
export async function proxySubdomainHttpRequest(
  req: Request,
  route: SubdomainProxyRouteDTO,
  gatewayPort: number,
): Promise<Response> {
  if (req.headers.get(ANNA_PROXY_HOP_HEADER) || (gatewayPort > 0 && route.targetPort === gatewayPort)) {
    return Response.json(
      {
        error: "Proxy loop detected",
        code: "PROXY_LOOP",
        subdomain: route.subdomain,
        targetPort: route.targetPort,
      },
      { status: 508 },
    );
  }

  const incomingUrl = new URL(req.url);
  const upstreamUrl = `http://127.0.0.1:${route.targetPort}${incomingUrl.pathname}${incomingUrl.search}`;

  const headers = new Headers();
  req.headers.forEach((val, key) => {
    if (!HOP_BY_HOP_HEADERS.has(key.toLowerCase())) {
      headers.set(key, val);
    }
  });
  headers.set("x-forwarded-host", req.headers.get("host") ?? `${route.subdomain}.localhost:${gatewayPort}`);
  headers.set("x-forwarded-proto", "http");
  headers.set(ANNA_PROXY_HOP_HEADER, "1");

  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  try {
    const upstreamRes = await fetch(upstreamUrl, {
      method: req.method,
      headers,
      body: hasBody ? req.body : undefined,
      redirect: "manual",
    });

    const resHeaders = new Headers();
    upstreamRes.headers.forEach((val, key) => {
      const lower = key.toLowerCase();
      if (!HOP_BY_HOP_HEADERS.has(lower)) {
        resHeaders.append(key, val);
      }
    });
    resHeaders.set("x-anna-proxy-target", `127.0.0.1:${route.targetPort}`);
    return new Response(upstreamRes.body, {
      status: upstreamRes.status,
      statusText: upstreamRes.statusText,
      headers: resHeaders,
    });
  } catch (err) {
    return Response.json(
      {
        error: `Upstream dev server on 127.0.0.1:${route.targetPort} is not reachable`,
        code: "UPSTREAM_UNREACHABLE",
        subdomain: route.subdomain,
        targetPort: route.targetPort,
        subAgentCode: route.subAgentCode ?? null,
        detail: err instanceof Error ? err.message : String(err),
      },
      { status: 502 },
    );
  }
}
