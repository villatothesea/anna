/**
 * Wave 3 O-P1-2: Custom Endpoint Live Probe (Connectivity + Real Tool Calling verification).
 *
 * Strict invariants (DECISIONS.md §14):
 * - NEVER silently swaps or falls back to a different model when the requested model fails.
 * - Flags `modelMismatch: true` if an upstream proxy silently substitutes another model ID.
 * - Classifies endpoint capability honestly as `"agent"` (Tool Calling verified), `"chat"`
 *   (reachable chat only), or `"failed"` (unreachable / auth / quota / model_unavailable).
 */
import { lookup as dnsLookup } from "node:dns/promises";
import type { EndpointProbeResultDTO } from "@anna/shared";
import { redactSensitiveText } from "../diagnostics/diagnostics.service.ts";

export type EndpointProbeFetch = (
  url: string,
  init: RequestInit,
) => Promise<Response>;

export type DnsLookupAllFn = (hostname: string) => Promise<Array<{ address: string }>>;

/**
 * Detects cloud instance metadata & link-local endpoints (`169.254.0.0/16`, `fe80::`,
 * `metadata.google.internal`, `100.100.100.200`) which are ALWAYS blocked even when
 * `allowPrivateEndpointProbe` is enabled for `local_owner`!
 */
export function isCloudMetadataHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return true;
  if (h === "metadata.google.internal" || h === "metadata.goog" || h === "100.100.100.200") {
    return true;
  }
  if (h.includes(":")) {
    if (h.startsWith("fe8") || h.startsWith("fe9") || h.startsWith("fea") || h.startsWith("feb")) {
      return true;
    }
    if (h.startsWith("::ffff:")) {
      const mapped = h.slice("::ffff:".length);
      if (mapped.includes(".")) return isCloudMetadataHost(mapped);
      const parts = mapped.split(":");
      if (parts.length === 2) {
        const hi = Number.parseInt(parts[0]!, 16);
        const lo = Number.parseInt(parts[1]!, 16);
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          return isCloudMetadataHost(`${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`);
        }
      }
      return true;
    }
  }
  // Check single-integer / hex IPv4 encoding of 169.254.0.0/16 (2851995648..2852061183)
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(h)) {
    const n = h.startsWith("0x") ? Number.parseInt(h.slice(2), 16) : Number(h);
    if (Number.isFinite(n)) {
      const a = (n >>> 24) & 0xff;
      const b = (n >>> 16) & 0xff;
      if (a === 169 && b === 254) return true;
      if (a === 100 && b === 100 && ((n >>> 8) & 0xff) === 100 && (n & 0xff) === 200) return true;
    }
  }
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 169 && b === 254) return true;
  }
  return false;
}

/**
 * P1-05 / R2-P1-08: Detects loopback / private / link-local / cloud metadata hosts & IPs
 * to prevent SSRF from remote callers.
 * Strictly requires `:` for IPv6 ULA (`fc`/`fd`) so real public domains like `fcm.googleapis.com` are NEVER falsely blocked!
 */
export function isPrivateOrMetadataHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return true;
  if (isCloudMetadataHost(h)) return true;
  if (h === "localhost" || h.endsWith(".localhost") || h === "::1" || h === "::" || h === "0.0.0.0") {
    return true;
  }
  // IPv6 private/link-local/IPv4-mapped checks (MUST contain `:`)
  if (h.includes(":")) {
    if (h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80:") || h.startsWith("fe8") || h.startsWith("fe9") || h.startsWith("fea") || h.startsWith("feb")) {
      return true;
    }
    if (h.startsWith("::ffff:")) {
      const mapped = h.slice("::ffff:".length);
      if (mapped.includes(".")) return isPrivateOrMetadataHost(mapped);
      // Hex IPv4-mapped form e.g. ::ffff:7f00:1
      const parts = mapped.split(":");
      if (parts.length === 2) {
        const hi = Number.parseInt(parts[0]!, 16);
        const lo = Number.parseInt(parts[1]!, 16);
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          const ipv4Str = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
          return isPrivateOrMetadataHost(ipv4Str);
        }
      }
      return true;
    }
  }
  // Block single-integer / hex / octal IPv4 obfuscations (e.g. 2130706433, 0x7f000001, 0177.0.0.1)
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(h)) return true;
  if (/^0[0-7]+\./.test(h)) return true;

  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true; // AWS/GCP/Azure IMDS 169.254.169.254
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  }
  return false;
}

/**
 * R2-P0-08 / R2-P1-08: Resolves DNS for `hostname` and verifies EVERY resolved A/AAAA IP
 * is public (blocks DNS-rebinding & wildcard domains like `127.0.0.1.nip.io`).
 */
export async function assertPublicHostDns(
  hostname: string,
  lookupFn: DnsLookupAllFn = (host) => dnsLookup(host, { all: true }),
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (isPrivateOrMetadataHost(hostname)) {
    return { ok: false, reason: `Private/loopback/metadata host '${hostname}' is forbidden` };
  }
  try {
    const records = await lookupFn(hostname);
    if (!records || records.length === 0) {
      return { ok: false, reason: `DNS resolution returned no addresses for '${hostname}'` };
    }
    for (const rec of records) {
      if (isPrivateOrMetadataHost(rec.address)) {
        return {
          ok: false,
          reason: `DNS rebinding blocked: '${hostname}' resolved to private/loopback IP '${rec.address}'`,
        };
      }
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      reason: `DNS lookup failed for '${hostname}': ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function probeCustomEndpoint(
  input: {
    baseUrl: string;
    apiKey?: string;
    model: string;
    timeoutMs?: number;
    /** P1-05 / R2-P1-08: Defaults to `false` (fail-closed SSRF guard). Local owner may opt-in to probe local Ollama/vLLM. */
    allowPrivateHosts?: boolean;
    /** Optional DNS resolver override for deterministic SSRF/DNS-rebinding tests. */
    dnsLookup?: DnsLookupAllFn;
  },
  fetchImpl: EndpointProbeFetch = fetch,
): Promise<EndpointProbeResultDTO> {
  const startedAt = Date.now();
  const base = input.baseUrl.trim().replace(/\/+$/, "");
  const endpointUrl = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(endpointUrl);
  } catch {
    return {
      capability: "failed",
      reachable: false,
      supportsToolCalling: false,
      requestedModel: input.model,
      respondedModel: null,
      modelMismatch: false,
      latencyMs: 0,
      httpStatus: null,
      errorMessage: "Invalid endpoint URL",
    };
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    return {
      capability: "failed",
      reachable: false,
      supportsToolCalling: false,
      requestedModel: input.model,
      respondedModel: null,
      modelMismatch: false,
      latencyMs: 0,
      httpStatus: null,
      errorMessage: `Unsupported protocol '${parsedUrl.protocol}' (only http/https allowed)`,
    };
  }
  // Always block cloud metadata endpoints (169.254.169.254 / link-local / metadata.google.internal)
  // even when `allowPrivateHosts` is enabled for local Ollama/LAN probing!
  if (isCloudMetadataHost(parsedUrl.hostname)) {
    return {
      capability: "failed",
      reachable: false,
      supportsToolCalling: false,
      requestedModel: input.model,
      respondedModel: null,
      modelMismatch: false,
      latencyMs: 0,
      httpStatus: null,
      errorMessage: `SSRF blocked: cloud metadata/link-local host '${parsedUrl.hostname}' is always forbidden`,
    };
  }
  const allowPrivate = input.allowPrivateHosts === true;
  if (allowPrivate && (fetchImpl === fetch || input.dnsLookup)) {
    // Still verify DNS does not resolve to cloud metadata IP even when private LAN hosts are allowed!
    if (!/^(?:localhost|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|::1$)/i.test(parsedUrl.hostname.replace(/^\[|\]$/g, ""))) {
      try {
        const lookupFn = input.dnsLookup ?? ((host: string) => dnsLookup(host, { all: true }));
        const recs = await lookupFn(parsedUrl.hostname);
        for (const rec of recs) {
          if (isCloudMetadataHost(rec.address)) {
            return {
              capability: "failed",
              reachable: false,
              supportsToolCalling: false,
              requestedModel: input.model,
              respondedModel: null,
              modelMismatch: false,
              latencyMs: 0,
              httpStatus: null,
              errorMessage: `SSRF blocked: '${parsedUrl.hostname}' resolved to cloud metadata IP '${rec.address}'`,
            };
          }
        }
      } catch {
        // non-fatal when private LAN hostname resolves via fetch
      }
    }
  }
  if (!allowPrivate) {
    if (isPrivateOrMetadataHost(parsedUrl.hostname)) {
      return {
        capability: "failed",
        reachable: false,
        supportsToolCalling: false,
        requestedModel: input.model,
        respondedModel: null,
        modelMismatch: false,
        latencyMs: 0,
        httpStatus: null,
        errorMessage: `SSRF blocked: private/loopback/metadata host '${parsedUrl.hostname}' is forbidden for non-local callers`,
      };
    }
    // Resolve DNS when hitting real network or when an explicit dnsLookup test hook is provided
    if (fetchImpl === fetch || input.dnsLookup) {
      const dnsCheck = await assertPublicHostDns(parsedUrl.hostname, input.dnsLookup);
      if (!dnsCheck.ok) {
        return {
          capability: "failed",
          reachable: false,
          supportsToolCalling: false,
          requestedModel: input.model,
          respondedModel: null,
          modelMismatch: false,
          latencyMs: 0,
          httpStatus: null,
          errorMessage: `SSRF blocked: ${dnsCheck.reason}`,
        };
      }
    }
  }
  const timeoutMs = Math.max(1000, Math.min(30_000, input.timeoutMs ?? 10_000));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...(input.apiKey?.trim() ? { authorization: `Bearer ${input.apiKey.trim()}` } : {}),
  };

  const probeBody = {
    model: input.model,
    max_tokens: 32,
    temperature: 0,
    messages: [
      {
        role: "user",
        content: "Call the tool `anna_probe_ping` with {\"ok\":true}. Do not explain.",
      },
    ],
    tools: [
      {
        type: "function",
        function: {
          name: "anna_probe_ping",
          description: "Minimal ANNA connectivity and tool-calling verification probe.",
          parameters: {
            type: "object",
            properties: {
              ok: { type: "boolean" },
            },
            required: ["ok"],
          },
        },
      },
    ],
    tool_choice: "auto",
  };

  try {
    const res = await fetchImpl(endpointUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(probeBody),
      redirect: "error",
      signal: controller.signal,
    });
    const latencyMs = Math.max(0, Date.now() - startedAt);
    const rawText = await res.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      parsed = null;
    }

    if (!res.ok) {
      const errObj = parsed?.error as { message?: string } | undefined;
      const errMsg = redactSensitiveText(errObj?.message || rawText.slice(0, 300) || `HTTP ${res.status}`).text;
      return {
        capability: "failed",
        reachable: res.status < 500,
        supportsToolCalling: false,
        requestedModel: input.model,
        respondedModel: null,
        modelMismatch: false,
        latencyMs,
        httpStatus: res.status,
        errorMessage: errMsg,
      };
    }

    const respondedModel = typeof parsed?.model === "string" ? parsed.model : null;
    const reqNorm = input.model.trim().toLowerCase();
    const resNorm = (respondedModel ?? "").trim().toLowerCase();
    // Allow versioned snapshots that start with requested model (e.g. gpt-4o -> gpt-4o-2024-11-20),
    // but flag completely different model substitutions honestly!
    const modelMismatch = Boolean(
      respondedModel && resNorm !== reqNorm && !resNorm.startsWith(`${reqNorm}-`) && !resNorm.startsWith(`${reqNorm}:`),
    );

    const choices = Array.isArray(parsed?.choices) ? (parsed!.choices as Array<Record<string, unknown>>) : [];
    const firstMsg = (choices[0]?.message ?? {}) as Record<string, unknown>;
    const toolCalls = Array.isArray(firstMsg.tool_calls) ? firstMsg.tool_calls : [];
    const supportsToolCalling = toolCalls.length > 0;

    return {
      capability: supportsToolCalling ? "agent" : "chat",
      reachable: true,
      supportsToolCalling,
      requestedModel: input.model,
      respondedModel,
      modelMismatch,
      latencyMs,
      httpStatus: res.status,
      errorMessage: modelMismatch
        ? `Upstream substituted model '${respondedModel}' for requested '${input.model}'`
        : null,
    };
  } catch (err) {
    return {
      capability: "failed",
      reachable: false,
      supportsToolCalling: false,
      requestedModel: input.model,
      respondedModel: null,
      modelMismatch: false,
      latencyMs: Math.max(0, Date.now() - startedAt),
      httpStatus: null,
      errorMessage: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}
