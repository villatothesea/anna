import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import type { Server, ServerWebSocket } from "bun";
import {
  AnnaRpcError,
  decodePtyFrame,
  evaluateRpcAccess,
  JSON_RPC_ERRORS,
  parseHttpByteRange,
  PTY_FRAME_TYPE,
  REMOTE_PEER_PROXY_ALLOWLIST,
  type AnnaEventNotification,
  type AnnaServerEvent,
  type AnnaStatus,
  type MessageDTO,
  type RemoteDeviceType,
  type RemotePeerProjectSummaryDTO,
  type RemotePeerWorkerSummaryDTO,
  type RpcPrincipal,
} from "@anna/shared";
import {
  buildLocalRemoteBriefingPayload,
  REMOTE_BRIEFING_FETCH_STATUSES,
  type LocalBriefingPayload,
} from "../remote/peer-briefing-builder.ts";
import { getLogoMimeType, validateProjectLogoPath } from "../config/logo-detector.ts";
import { validateStreamableMediaPath } from "../worktree/fs-service.ts";
import {
  MAX_UPLOAD_ATTACHMENT_BYTES,
  saveUploadedAttachmentBytes,
} from "../orchestrator/attachment-helpers.ts";
import { formatAttachmentUploadLogLine } from "../orchestrator/attachment-transfer.ts";
import { parseBase64DataUrl } from "../utils/image-transcode.ts";
import type { EventJournal } from "../db/event-journal.ts";
import type { Repositories } from "../db/repos/index.ts";
import type { PtyHub } from "../harness/pty-hub.ts";
import type { McpGateway } from "../mcp/mcp-gateway.ts";
import { isLocalhostAddress } from "../remote/remote-auth.ts";
import type { RemoteService } from "../remote/remote-service.ts";
import { extractAuthToken, isAllowedOrigin, safeTokenEquals } from "./auth.ts";
import {
  buildMobileApkSearchCandidates,
  pickMobileRepoRoot,
  describeWebBundle,
  readMobileWebBundleChunk,
  resolveMobileApkFile,
  resolveMobileVersionInfo,
  resolveMobileWebBundleFile,
  resolveRunningMobileApkDir,
  syncMobileOtaToDir,
  type MobileApkResolverOptions,
  type MobileOtaSyncResult,
  type MobileVersionResponse,
  type MobileWebBundleChunkParams,
  type MobileWebBundleChunkResult,
} from "./mobile-apk.ts";
import type { RpcRouter } from "./rpc-router.ts";
import {
  extractLocalhostSubdomain,
  proxySubdomainHttpRequest,
  type SubdomainProxyRegistry,
} from "./subdomain-proxy.ts";
import { uuidv7 } from "../utils/id.ts";

/** Response header marking an ANNA daemon (`/health`), used by the single-instance guard. */
export const ANNA_DAEMON_HEADER = "x-anna-daemon";

export interface WsClientData {
  clientId: string;
  connectedAt: number;
  deviceId?: string;
  deviceType?: RemoteDeviceType;
  /** N-P0-3: Authenticated RPC principal for operation-level RBAC. */
  principal?: RpcPrincipal;
  /** O-P0-3: When set, this WS connection is a transparent `*.localhost` subdomain WebSocket proxy (e.g. Vite HMR). */
  proxyUpstreamUrl?: string;
  proxySubprotocol?: string;
  proxyHopCount?: number;
}

export interface HttpWsGatewayDeps {
  host: string;
  preferredPort: number;
  authToken: string;
  version: string;
  startedAt: number;
  repos: Repositories;
  journal: EventJournal;
  rpcRouter: RpcRouter;
  mcpGateway: McpGateway;
  ptyHub: PtyHub;
  proxyRegistry?: SubdomainProxyRegistry;
  annaHome?: string;
  uploadsDir?: string;
  remoteService?: RemoteService;
  mobileDistDir?: string | null;
  mobileApkOptions?: MobileApkResolverOptions | null;
  mobileApkDir?: string | null;
  /** Optional test hook to override detected client IP for non-localhost auth testing. */
  resolveRequestIp?: (req: Request, server: Server<WsClientData>) => string | null;
  /** Called whenever a paired device connects or disconnects over the direct LAN WebSocket. */
  onDevicePresenceChanged?: () => void;
  /** Wave 2 O-P1-1: Called whenever any WS client disconnects so PresenceRouter evicts stale entries. */
  onClientDisconnected?: (clientId: string) => void;
  /** Handles single-instance double-click `.annaplugin` hot-forward (`POST /api/plugins/install-intent`). */
  onPluginInstallIntent?: (
    filePath: string,
    desktopClientCount: number,
  ) => { delivered: boolean; queued: boolean; clientCount: number };
  /** Handles UI-only hot-upgrade build-meta refresh (`POST /api/system/reload-build-meta`). */
  onReloadBuildMeta?: () => Promise<unknown>;
  /** Handles full-stack upgrade / offline fallback graceful daemon shutdown (`POST /api/system/graceful-stop`). */
  onGracefulStop?: () => Promise<unknown>;
  /** Live `anna:global` main chat running state for cross-host `GET /api/remote/main-chat`. */
  getAnnaMainChatState?: () => { annaStatus: AnnaStatus; busy: boolean; queuedCount: number };
  /** Enriched local Briefing V2 snapshot for cross-host `GET /api/remote/briefing`. */
  getRemoteBriefingPayload?: () => LocalBriefingPayload;
  /** Number of short retries when a fixed `preferredPort > 0` hits `EADDRINUSE` during restart handover (default 12). */
  portRetryAttempts?: number;
  /** Delay in ms between fixed-port retries (default 200ms; 12 × 200ms = 2.4s handover window). */
  portRetryDelayMs?: number;
}

const STATIC_MIME_MAP: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

function getStaticMimeType(filePath: string): string {
  return STATIC_MIME_MAP[extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

function remoteCorsHeaders(): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
  };
}

function mediaCorsHeaders(): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, Range",
    "Access-Control-Expose-Headers":
      "Content-Length, Content-Range, Accept-Ranges, ETag, Last-Modified, X-Media-Mtime-Ms, X-Anna-Media-Endpoint",
    "X-Anna-Media-Endpoint": "1",
  };
}

/**
 * P0-04: Strips the host master `authToken` query parameter (and any raw occurrence) from JSON
 * payloads sent to non-local (`deviceId` / LAN / Relay) clients so a paired remote device can
 * NEVER recover the host's localhost-only `local_owner` bearer token from `logoUrl`/`previewUrl`.
 */
export function stripHostAuthTokenFromJson(serialized: string, authToken: string): string {
  if (!authToken || !serialized) return serialized;
  const encoded = encodeURIComponent(authToken);
  if (!serialized.includes(authToken) && !serialized.includes(encoded)) {
    return serialized;
  }
  let out = serialized;
  out = out.split(`?token=${encoded}&`).join("?");
  out = out.split(`&token=${encoded}`).join("");
  out = out.split(`?token=${encoded}`).join("");
  if (encoded !== authToken) {
    out = out.split(`?token=${authToken}&`).join("?");
    out = out.split(`&token=${authToken}`).join("");
    out = out.split(`?token=${authToken}`).join("");
  }
  // Defense-in-depth: redact any residual literal occurrence of host master authToken
  if (out.includes(authToken)) {
    out = out.split(authToken).join("[REDACTED]");
  }
  return out;
}

export class HttpWsGateway {
  private readonly deps: HttpWsGatewayDeps;
  private bindHost: string;
  private server: Server<WsClientData> | null = null;
  private readonly clients = new Map<string, ServerWebSocket<WsClientData>>();
  private readonly proxyUpstreams = new Map<string, { ws: WebSocket; pending: Array<string | Uint8Array> }>();
  private unsubscribeJournal: (() => void) | null = null;

  constructor(deps: HttpWsGatewayDeps) {
    this.deps = deps;
    this.bindHost = deps.host;
  }

  public get host(): string {
    return this.bindHost;
  }

  /** True once a graceful shutdown started (`/health` → 503 `stopping`). */
  private stopping = false;

  public setStopping(stopping: boolean): void {
    this.stopping = stopping;
  }

  public get isStopping(): boolean {
    return this.stopping;
  }

  public get port(): number {
    return this.server?.port ?? this.deps.preferredPort;
  }

  public get httpUrl(): string {
    const connectHost =
      this.bindHost === "0.0.0.0" || this.bindHost === "::" ? "127.0.0.1" : this.bindHost;
    return `http://${connectHost}:${this.port}`;
  }

  public get wsUrl(): string {
    const connectHost =
      this.bindHost === "0.0.0.0" || this.bindHost === "::" ? "127.0.0.1" : this.bindHost;
    return `ws://${connectHost}:${this.port}/ws`;
  }

  public start(): { port: number; httpUrl: string; wsUrl: string } {
    const startWithPort = (port: number) =>
      Bun.serve<WsClientData>({
        hostname: this.bindHost,
        port,
        idleTimeout: 255, // Keep long-running MCP tool calls (e.g. anna_ask_decision) alive!
        maxRequestBodySize: 128 * 1024 * 1024, // Support large binary attachment uploads via HTTP
        fetch: (req, server) => this.handleFetch(req, server),
        websocket: {
          maxPayloadLength: 256 * 1024 * 1024, // Support unrestricted 4K/multi-monitor image attachments up to 256MB
          open: (ws) => {
            if (ws.data.proxyUpstreamUrl) {
              this.openProxyWebSocket(ws);
              return;
            }
            this.clients.set(ws.data.clientId, ws);
            this.deps.ptyHub.registerClientSink(ws.data.clientId, (frame) => {
              if (ws.readyState === 1) {
                ws.sendBinary(frame);
              }
            });
            if (ws.data.deviceId) {
              this.deps.onDevicePresenceChanged?.();
            }
          },
          close: (ws) => {
            if (ws.data.proxyUpstreamUrl) {
              this.closeProxyWebSocket(ws.data.clientId);
              return;
            }
            this.clients.delete(ws.data.clientId);
            this.deps.ptyHub.unregisterClientSink(ws.data.clientId);
            this.deps.onClientDisconnected?.(ws.data.clientId);
            if (ws.data.deviceId) {
              this.deps.onDevicePresenceChanged?.();
            }
          },
          message: (ws, message) => {
            if (ws.data.proxyUpstreamUrl) {
              this.forwardProxyWsMessage(ws.data.clientId, message);
              return;
            }
            if (typeof message === "string") {
              void this.handleTextRpc(ws, message);
            } else {
              this.handleBinaryPty(ws, message);
            }
          },
        },
      });

    const bindFixedPortWithRetry = (port: number): Server<WsClientData> => {
      const maxRetries = Math.max(0, Math.floor(this.deps.portRetryAttempts ?? 12));
      const delayMs = Math.max(0, Math.floor(this.deps.portRetryDelayMs ?? 200));
      let lastErr: unknown = null;
      const sleepBuf = delayMs > 0 ? new Int32Array(new SharedArrayBuffer(4)) : null;

      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
          return startWithPort(port);
        } catch (err) {
          lastErr = err;
          const code = (err as { code?: unknown } | null)?.code;
          const msg = err instanceof Error ? err.message : String(err);
          const isAddrInUse =
            code === "EADDRINUSE" ||
            /EADDRINUSE|address.*in\s*use|port\s*\d+\s*in\s*use|failed to start server/i.test(msg);
          if (!isAddrInUse || attempt === maxRetries) {
            break;
          }
          if (sleepBuf && delayMs > 0) {
            Atomics.wait(sleepBuf, 0, 0, delayMs);
          }
        }
      }
      throw lastErr;
    };

    if (this.deps.preferredPort > 0) {
      try {
        this.server = bindFixedPortWithRetry(this.deps.preferredPort);
      } catch (err) {
        console.warn(
          `[annad] Preferred port ${this.deps.preferredPort} remained occupied after handover retries; falling back to ephemeral port:`,
          err instanceof Error ? err.message : String(err),
        );
        // Fallback to OS-assigned free port if preferred port (e.g. 48219) is permanently occupied
        this.server = startWithPort(0);
      }
    } else {
      this.server = startWithPort(0);
    }

    if (!this.unsubscribeJournal) {
      this.unsubscribeJournal = this.deps.journal.subscribe((event) => {
        this.broadcastEvent(event);
      });
    }

    return {
      port: this.port,
      httpUrl: this.httpUrl,
      wsUrl: this.wsUrl,
    };
  }

  public rebindHost(nextHost: string): { port: number; httpUrl: string; wsUrl: string } {
    if (this.bindHost === nextHost && this.server) {
      return { port: this.port, httpUrl: this.httpUrl, wsUrl: this.wsUrl };
    }
    const previousPort = this.port;
    this.bindHost = nextHost;
    if (!this.server) {
      return { port: previousPort, httpUrl: this.httpUrl, wsUrl: this.wsUrl };
    }
    let hadDevice = false;
    for (const ws of this.clients.values()) {
      if (ws.data.deviceId) hadDevice = true;
      try {
        ws.close(1012, "Gateway rebinding");
      } catch {
        // ignore
      }
    }
    this.clients.clear();
    if (hadDevice) {
      this.deps.onDevicePresenceChanged?.();
    }
    this.server.stop(true);
    this.server = null;
    this.deps.preferredPort = previousPort;
    return this.start();
  }

  public getActiveDeviceConnectedAt(deviceId: string): number | null {
    let latest: number | null = null;
    for (const ws of this.clients.values()) {
      if (ws.data.deviceId === deviceId && ws.readyState === 1) {
        if (latest === null || ws.data.connectedAt > latest) {
          latest = ws.data.connectedAt;
        }
      }
    }
    return latest;
  }

  public disconnectDevice(deviceId: string): number {
    let closed = 0;
    for (const [clientId, ws] of this.clients.entries()) {
      if (ws.data.deviceId === deviceId) {
        this.clients.delete(clientId);
        this.deps.ptyHub.unregisterClientSink(clientId);
        this.deps.onClientDisconnected?.(clientId);
        try {
          ws.close(4401, "Device revoked");
        } catch {
          // ignore
        }
        closed += 1;
      }
    }
    if (closed > 0) {
      this.deps.onDevicePresenceChanged?.();
    }
    return closed;
  }

  public stop(): void {
    if (this.unsubscribeJournal) {
      this.unsubscribeJournal();
      this.unsubscribeJournal = null;
    }
    for (const ws of this.clients.values()) {
      try {
        ws.close(1001, "Daemon shutting down");
      } catch {
        // ignore
      }
    }
    this.clients.clear();
    for (const [cid] of this.proxyUpstreams) {
      this.closeProxyWebSocket(cid);
    }
    this.proxyUpstreams.clear();
    if (this.server) {
      this.server.stop(true);
      this.server = null;
    }
  }

  /** Number of currently connected local ANNA desktop WS clients (excludes remote mobile/peer devices). */
  get localDesktopClientCount(): number {
    let count = 0;
    for (const ws of this.clients.values()) {
      if (!ws.data.deviceId) count++;
    }
    return count;
  }

  private authenticateRequest(
    req: Request,
    server: Server<WsClientData>,
  ):
    | {
        ok: true;
        kind: "local" | "device";
        deviceId?: string;
        deviceType?: RemoteDeviceType;
        principal: RpcPrincipal;
      }
    | { ok: false } {
    const ip = this.deps.resolveRequestIp
      ? this.deps.resolveRequestIp(req, server)
      : (server.requestIP(req)?.address ?? null);
    const isLocal = isLocalhostAddress(ip);
    const token = extractAuthToken(req);

    // Paired device token is accepted on both localhost and LAN
    if (token && this.deps.remoteService) {
      const device = this.deps.remoteService.verifyDeviceToken(token);
      if (device) {
        return {
          ok: true,
          kind: "device",
          deviceId: device.id,
          deviceType: device.deviceType,
          principal: {
            role: device.role ?? "remote_admin",
            source: "lan_ws",
            deviceId: device.id,
            deviceType: device.deviceType,
          },
        };
      }
    }

    // Daemon internal authToken is strictly restricted to localhost callers
    if (isLocal && safeTokenEquals(this.deps.authToken, token)) {
      return {
        ok: true,
        kind: "local",
        principal: { role: "local_owner", source: "local_ws" },
      };
    }

    return { ok: false };
  }

  private serveMobileStatic(pathname: string): Response {
    const mobileDist = this.deps.mobileDistDir;
    if (!mobileDist || !existsSync(mobileDist)) {
      return new Response(
        "ANNA Mobile UI (apps/mobile-demo/dist) is not built on this host yet.",
        {
          status: 404,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        },
      );
    }
    const rootDir = resolve(mobileDist);
    let relPath = pathname.slice("/m".length);
    if (relPath.startsWith("/")) relPath = relPath.slice(1);
    if (!relPath) relPath = "index.html";
    if (relPath.includes("..") || relPath.includes("\\")) {
      return new Response("Invalid path", { status: 400 });
    }

    let targetPath = resolve(join(rootDir, relPath));
    const normalizedRoot = rootDir.toLowerCase();
    const normalizedTarget = targetPath.toLowerCase();
    if (
      normalizedTarget !== normalizedRoot &&
      !normalizedTarget.startsWith((rootDir + sep).toLowerCase())
    ) {
      return new Response("Forbidden", { status: 403 });
    }

    if (!existsSync(targetPath) || statSync(targetPath).isDirectory()) {
      // SPA fallback for client-side routes without file extensions
      if (!extname(relPath)) {
        targetPath = resolve(join(rootDir, "index.html"));
      }
      if (!existsSync(targetPath) || statSync(targetPath).isDirectory()) {
        return new Response("Not Found", { status: 404 });
      }
    }

    const bytes = readFileSync(targetPath);
    return new Response(bytes, {
      status: 200,
      headers: {
        "Content-Type": getStaticMimeType(targetPath),
        "Cache-Control": targetPath.endsWith("index.html") ? "no-cache" : "public, max-age=300",
      },
    });
  }

  private getMobileApkOptions(): MobileApkResolverOptions {
    if (this.deps.mobileApkOptions) {
      return this.deps.mobileApkOptions;
    }
    const runtimeDir = import.meta.dir;
    const devRepoRoot = resolve(runtimeDir, "../../../..");
    if (this.deps.mobileApkDir) {
      return {
        repoRoot: devRepoRoot,
        candidates: [
          {
            apkPath: join(this.deps.mobileApkDir, "ANNA-Mobile.apk"),
            versionJsonPath: join(this.deps.mobileApkDir, "version.json"),
          },
        ],
      };
    }
    const fallbackRepoRoots = [
      this.readPortableSourceRepoPath(runtimeDir),
      ...this.listManagedMobileRepoRoots(),
    ].filter((root): root is string => typeof root === "string" && root.length > 0);
    return {
      repoRoot: pickMobileRepoRoot([devRepoRoot, ...fallbackRepoRoots], devRepoRoot),
      candidates: buildMobileApkSearchCandidates({
        runtimeDir,
        envApkDir: process.env.ANNA_MOBILE_APK_DIR ?? null,
        cwd: process.cwd(),
        devRepoRoot,
        fallbackRepoRoots,
      }),
    };
  }

  /** Portable builds ship `nsh/build-meta.json` (next to annad.js) recording the source repo path. */
  private readPortableSourceRepoPath(runtimeDir: string): string | null {
    const metaPaths = [process.env.ANNA_BUILD_META, join(runtimeDir, "build-meta.json")];
    for (const metaPath of metaPaths) {
      if (!metaPath) continue;
      try {
        if (!existsSync(metaPath)) continue;
        const parsed = JSON.parse(readFileSync(metaPath, "utf8")) as { sourceRepoPath?: unknown };
        if (typeof parsed.sourceRepoPath === "string" && parsed.sourceRepoPath.trim()) {
          return resolve(parsed.sourceRepoPath.trim());
        }
      } catch {
        // ignore unreadable/malformed build meta
      }
    }
    return null;
  }

  /** Managed project roots that look like the ANNA repo (ANNA in name/path or has apps/mobile-demo). */
  private listManagedMobileRepoRoots(): string[] {
    try {
      const scored: Array<{ root: string; score: number }> = [];
      for (const project of this.deps.repos.projects.list()) {
        const root = project.rootPath?.trim();
        if (!root) continue;
        const hasMobileDemo = existsSync(join(root, "apps", "mobile-demo"));
        const mentionsAnna = /anna/i.test(project.name) || /anna/i.test(root);
        if (!hasMobileDemo && !mentionsAnna) continue;
        scored.push({ root, score: (hasMobileDemo ? 2 : 0) + (mentionsAnna ? 1 : 0) });
      }
      // Stable sort keeps the store's (pinned/sort_order) order among equal scores.
      return scored.sort((a, b) => b.score - a.score).map((item) => item.root);
    } catch {
      return [];
    }
  }

  /** Resolves the active portable / configured `dist/mobile` directory targeted by automatic mobile-ota sync. */
  public getMobileOtaSyncTargetDir(): string | null {
    return resolveRunningMobileApkDir({
      runtimeDir: import.meta.dir,
      explicitMobileApkDir: this.deps.mobileApkDir,
      envApkDir: process.env.ANNA_MOBILE_APK_DIR ?? null,
    });
  }

  /**
   * Checks managed ANNA project repos & portable source repo for a newer `dist/mobile/version.json`
   * (`webBundleBuiltAt`) and atomically syncs `web-bundle.zip` + `version.json` to the running
   * portable `mobileApkDir` so mobile devices immediately see freshly built OTA bundles.
   */
  public syncMobileOtaIfNewer(): MobileOtaSyncResult | null {
    if (this.deps.mobileApkOptions && !this.deps.mobileApkDir) {
      return null;
    }
    const targetDir = this.getMobileOtaSyncTargetDir();
    if (!targetDir) return null;
    const runtimeDir = import.meta.dir;
    const sourceRepoRoots = [
      this.readPortableSourceRepoPath(runtimeDir),
      ...this.listManagedMobileRepoRoots(),
    ].filter((root): root is string => typeof root === "string" && root.length > 0);
    if (sourceRepoRoots.length === 0) return null;
    try {
      const res = syncMobileOtaToDir({
        sourceDirs: sourceRepoRoots.map((root) => join(root, "dist", "mobile")),
        targetDir,
      });
      if (res.synced) {
        console.info(
          `[annad] [mobile-ota] synced newer bundle (${res.sourceBuiltAt ?? "unknown"}) from ${res.sourceDir} -> ${res.targetDir}`,
        );
      }
      return res;
    } catch (err) {
      console.warn(
        `[annad] [mobile-ota] auto-sync to ${targetDir} failed:`,
        err instanceof Error ? err.message : String(err),
      );
      return null;
    }
  }

  /** Same JSON as `GET /api/mobile/version`; backs WS RPC `mobile.getVersion` (LAN + relay). */
  public getMobileVersionInfo(): MobileVersionResponse {
    this.syncMobileOtaIfNewer();
    return resolveMobileVersionInfo(this.getMobileApkOptions());
  }

  /** Backs WS RPC `mobile.readWebBundleChunk` (relay-safe chunked hot-update download). */
  public readMobileWebBundleChunk(params: MobileWebBundleChunkParams): MobileWebBundleChunkResult {
    this.syncMobileOtaIfNewer();
    return readMobileWebBundleChunk(this.getMobileApkOptions(), params);
  }

  private serveMobileApkVersion(method: string): Response {
    const payload = this.getMobileVersionInfo();
    const headers: Record<string, string> = {
      ...remoteCorsHeaders(),
      "Cache-Control": "no-store",
    };
    if (method === "HEAD") {
      return new Response(null, {
        status: 200,
        headers: { ...headers, "Content-Type": "application/json; charset=utf-8" },
      });
    }
    return Response.json(payload, { status: 200, headers });
  }

  private serveMobileApkDownload(method: string): Response {
    const apkFile = resolveMobileApkFile(this.getMobileApkOptions());
    if (!apkFile) {
      return Response.json(
        { error: "APK not built yet" },
        {
          status: 404,
          headers: {
            ...remoteCorsHeaders(),
            "Cache-Control": "no-store",
          },
        },
      );
    }
    const headers: Record<string, string> = {
      ...remoteCorsHeaders(),
      "Content-Type": "application/vnd.android.package-archive",
      "Content-Disposition": 'attachment; filename="ANNA-Mobile.apk"',
      "Content-Length": String(apkFile.sizeBytes),
      "Cache-Control": "no-store",
    };
    if (method === "HEAD") {
      return new Response(null, { status: 200, headers });
    }
    return new Response(Bun.file(apkFile.apkPath), { status: 200, headers });
  }

  private serveMobileWebBundleDownload(method: string): Response {
    this.syncMobileOtaIfNewer();
    const bundleFile = resolveMobileWebBundleFile(this.getMobileApkOptions());
    if (!bundleFile) {
      return Response.json(
        { error: "Web bundle not built yet", code: "WEB_BUNDLE_NOT_FOUND" },
        { status: 404, headers: { ...remoteCorsHeaders(), "Cache-Control": "no-store" } },
      );
    }
    // Cached (size+mtime keyed) descriptor, so the header always matches `webBundleSha256`.
    const bundle = describeWebBundle(bundleFile);
    const headers: Record<string, string> = {
      ...remoteCorsHeaders(),
      "Access-Control-Expose-Headers": "Content-Length, X-Web-Bundle-Sha256, X-Web-Bundle-Version",
      "Content-Type": "application/zip",
      "Content-Disposition": 'attachment; filename="web-bundle.zip"',
      "Content-Length": String(bundleFile.sizeBytes),
      "Cache-Control": "no-store",
      "X-Web-Bundle-Sha256": bundle.sha256,
      // Header values must be ASCII; non-ASCII versions stay available via `mobile.getVersion`.
      ...(/^[\x20-\x7e]+$/.test(bundle.version) ? { "X-Web-Bundle-Version": bundle.version } : {}),
    };
    if (method === "HEAD") {
      return new Response(null, { status: 200, headers });
    }
    return new Response(Bun.file(bundleFile.zipPath), { status: 200, headers });
  }

  private openProxyWebSocket(clientWs: ServerWebSocket<WsClientData>): void {
    const targetUrl = clientWs.data.proxyUpstreamUrl;
    if (!targetUrl) return;
    const clientId = clientWs.data.clientId;
    const nextHop = String((clientWs.data.proxyHopCount ?? 0) + 1);
    try {
      const wsOpts: Record<string, unknown> = {
        headers: { "x-anna-proxy-hop": nextHop },
      };
      if (clientWs.data.proxySubprotocol) {
        wsOpts.protocols = [clientWs.data.proxySubprotocol];
      }
      const upstream = new (WebSocket as unknown as new (url: string, opts?: unknown) => WebSocket)(
        targetUrl,
        wsOpts,
      );
      const entry = { ws: upstream, pending: [] as Array<string | Uint8Array> };
      this.proxyUpstreams.set(clientId, entry);
      upstream.addEventListener("open", () => {
        for (const msg of entry.pending) {
          try {
            upstream.send(msg);
          } catch {
            // ignore
          }
        }
        entry.pending = [];
      });
      upstream.addEventListener("message", (ev) => {
        if (clientWs.readyState !== 1) return;
        try {
          if (typeof ev.data === "string") {
            clientWs.sendText(ev.data);
          } else if (ev.data instanceof ArrayBuffer) {
            clientWs.sendBinary(new Uint8Array(ev.data));
          } else if (ArrayBuffer.isView(ev.data)) {
            clientWs.sendBinary(new Uint8Array(ev.data.buffer, ev.data.byteOffset, ev.data.byteLength));
          }
        } catch {
          // ignore broken client
        }
      });
      upstream.addEventListener("close", (ev) => {
        this.proxyUpstreams.delete(clientId);
        try {
          clientWs.close(ev.code || 1000, ev.reason || "Upstream closed");
        } catch {
          // ignore
        }
      });
      upstream.addEventListener("error", () => {
        this.proxyUpstreams.delete(clientId);
        try {
          clientWs.close(1011, "Upstream WebSocket error");
        } catch {
          // ignore
        }
      });
    } catch {
      try {
        clientWs.close(1011, "Failed to open upstream WebSocket");
      } catch {
        // ignore
      }
    }
  }

  private forwardProxyWsMessage(clientId: string, message: string | Buffer | Uint8Array): void {
    const entry = this.proxyUpstreams.get(clientId);
    if (!entry) return;
    const payload = typeof message === "string" ? message : new Uint8Array(message);
    if (entry.ws.readyState === WebSocket.OPEN) {
      try {
        entry.ws.send(payload);
      } catch {
        // ignore
      }
    } else if (entry.ws.readyState === WebSocket.CONNECTING) {
      if (entry.pending.length < 64) {
        entry.pending.push(payload);
      }
    }
  }

  private closeProxyWebSocket(clientId: string): void {
    const entry = this.proxyUpstreams.get(clientId);
    if (!entry) return;
    this.proxyUpstreams.delete(clientId);
    try {
      entry.ws.close(1000, "Client closed");
    } catch {
      // ignore
    }
  }

  private async handleFetch(
    req: Request,
    server: Server<WsClientData>,
  ): Promise<Response | undefined> {
    const url = new URL(req.url);

    // 0. O-P0-3: Same-port `*.localhost` Subdomain Reverse Proxy (loopback callers only)
    const subdomain = extractLocalhostSubdomain(req.headers.get("host"));
    if (subdomain && this.deps.proxyRegistry) {
      const ip = this.deps.resolveRequestIp
        ? this.deps.resolveRequestIp(req, server)
        : (server.requestIP(req)?.address ?? null);
      if (!isLocalhostAddress(ip)) {
        return Response.json(
          { error: "Subdomain reverse proxy is restricted to localhost clients" },
          { status: 403 },
        );
      }
      const route = this.deps.proxyRegistry.resolve(subdomain);
      if (!route) {
        const active = this.deps.proxyRegistry.list();
        return Response.json(
          {
            error: `No active *.localhost proxy route for '${subdomain}.localhost'`,
            code: "PROXY_ROUTE_NOT_FOUND",
            activeRoutes: active.map((r) => ({
              subdomain: r.subdomain,
              url: r.url,
              targetPort: r.targetPort,
              subAgentCode: r.subAgentCode ?? null,
            })),
          },
          { status: 404 },
        );
      }
      if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
        // R2-P1-04: Enforce strict hop-count (>= 1), self-loop, and localhost Origin checks on WS subdomain proxy
        const hopCount = Number.parseInt(req.headers.get("x-anna-proxy-hop") ?? "0", 10);
        if (Number.isFinite(hopCount) && hopCount >= 1) {
          return Response.json(
            { error: "Subdomain WebSocket proxy loop detected", code: "PROXY_LOOP_DETECTED" },
            { status: 508 },
          );
        }
        if (route.targetPort === this.port) {
          return Response.json(
            { error: "Refusing to proxy WebSocket to ANNA daemon self port", code: "PROXY_SELF_LOOP" },
            { status: 400 },
          );
        }
        const wsOrigin = req.headers.get("origin");
        if (wsOrigin) {
          let originAllowed = false;
          try {
            const parsedOrigin = new URL(wsOrigin);
            const h = parsedOrigin.hostname.toLowerCase();
            originAllowed =
              h === "localhost" ||
              h.endsWith(".localhost") ||
              h === "127.0.0.1" ||
              h === "::1" ||
              h === "[::1]";
          } catch {
            originAllowed = false;
          }
          if (!originAllowed) {
            return new Response("Forbidden WebSocket proxy origin", { status: 403 });
          }
        }
        const upstreamWsUrl = `ws://127.0.0.1:${route.targetPort}${url.pathname}${url.search}`;
        const subproto = req.headers.get("sec-websocket-protocol")?.split(",")[0]?.trim() || undefined;
        const upgraded = server.upgrade(req, {
          data: {
            clientId: uuidv7("pws"),
            connectedAt: Date.now(),
            proxyUpstreamUrl: upstreamWsUrl,
            proxyHopCount: Number.isFinite(hopCount) ? hopCount : 0,
            ...(subproto ? { proxySubprotocol: subproto } : {}),
          },
          ...(subproto ? { headers: { "Sec-WebSocket-Protocol": subproto } } : {}),
        });
        if (upgraded) return undefined;
        return new Response("WebSocket proxy upgrade failed", { status: 400 });
      }
      return proxySubdomainHttpRequest(req, route, this.port);
    }

    // 0a. CORS preflight for remote pairing/API, mobile APK update, and media stream endpoints
    if (req.method === "OPTIONS" && url.pathname === "/api/media/stream") {
      return new Response(null, { status: 204, headers: mediaCorsHeaders() });
    }
    if (
      req.method === "OPTIONS" &&
      (url.pathname.startsWith("/api/remote/") || url.pathname.startsWith("/api/mobile/"))
    ) {
      return new Response(null, { status: 204, headers: remoteCorsHeaders() });
    }

    // 0b. Mobile Remote Web UI static mount (/m and /m/*)
    if (
      (url.pathname === "/m" || url.pathname.startsWith("/m/")) &&
      (req.method === "GET" || req.method === "HEAD")
    ) {
      return this.serveMobileStatic(url.pathname);
    }

    // 0b-2. Mobile APK OTA version check & streaming download endpoints
    if (
      url.pathname === "/api/mobile/version" &&
      (req.method === "GET" || req.method === "HEAD")
    ) {
      return this.serveMobileApkVersion(req.method);
    }
    if (
      (url.pathname === "/api/mobile/ANNA-Mobile.apk" ||
        url.pathname === "/api/mobile/download" ||
        url.pathname === "/api/mobile/apk") &&
      (req.method === "GET" || req.method === "HEAD")
    ) {
      return this.serveMobileApkDownload(req.method);
    }
    if (
      url.pathname === "/api/mobile/web-bundle.zip" &&
      (req.method === "GET" || req.method === "HEAD")
    ) {
      return this.serveMobileWebBundleDownload(req.method);
    }

    // 0c. Public pairing code exchange endpoint (POST /api/remote/pair)
    //     Allows LAN mobile/desktop clients to exchange a one-time 6-digit pairingCode for a deviceToken.
    if (url.pathname === "/api/remote/pair" && req.method === "POST") {
      if (!this.deps.remoteService) {
        return Response.json(
          { error: "Remote pairing unavailable" },
          { status: 503, headers: remoteCorsHeaders() },
        );
      }
      let body: {
        pairingCode?: string;
        deviceName?: string;
        deviceType?: "mobile" | "desktop";
        clientId?: string;
      };
      try {
        body = (await req.json()) as {
          pairingCode?: string;
          deviceName?: string;
          deviceType?: "mobile" | "desktop";
          clientId?: string;
        };
      } catch {
        return Response.json(
          { error: "Invalid JSON body" },
          { status: 400, headers: remoteCorsHeaders() },
        );
      }
      if (!body.pairingCode || typeof body.pairingCode !== "string") {
        return Response.json(
          { error: "pairingCode is required" },
          { status: 400, headers: remoteCorsHeaders() },
        );
      }
      try {
        const result = this.deps.remoteService.exchangePairing({
          pairingCode: body.pairingCode,
          deviceName: body.deviceName,
          deviceType: body.deviceType,
          clientId: typeof body.clientId === "string" ? body.clientId : undefined,
        });
        return Response.json(result, { status: 200, headers: remoteCorsHeaders() });
      } catch (err) {
        const status = err instanceof AnnaRpcError && err.annaCode === "CONFLICT" ? 409 : 401;
        return Response.json(
          { error: err instanceof Error ? err.message : String(err) },
          { status, headers: remoteCorsHeaders() },
        );
      }
    }

    // 0d. Authenticated cross-host overview endpoint (GET /api/remote/overview)
    if (url.pathname === "/api/remote/overview" && req.method === "GET") {
      const auth = this.authenticateRequest(req, server);
      if (!auth.ok) {
        return Response.json(
          { error: "Unauthorized" },
          { status: 401, headers: remoteCorsHeaders() },
        );
      }
      const access = evaluateRpcAccess("project.list", auth.principal);
      if (!access.allowed) {
        return Response.json(
          { error: access.reason ?? "Forbidden" },
          { status: 403, headers: remoteCorsHeaders() },
        );
      }
      const activeStatuses = new Set(["running", "provisioning", "waiting", "review", "blocked"]);
      const rawProjects = this.deps.repos.projects.list(false);
      const rawSubAgents = this.deps.repos.subAgents.list({ includeArchived: false });
      const workers: RemotePeerWorkerSummaryDTO[] = rawSubAgents.map((sa) => ({
        id: sa.id,
        projectId: sa.projectId,
        code: sa.code,
        role: sa.roleId ?? sa.agentRole ?? "worker",
        status: sa.status,
        taskTitle: sa.taskTitle,
      }));
      const projects: RemotePeerProjectSummaryDTO[] = rawProjects.map((p) => {
        const pWorkers = workers.filter((w) => w.projectId === p.id);
        return {
          id: p.id,
          name: p.name,
          status: p.status,
          color: p.color,
          activeWorkers: pWorkers.filter((w) => activeStatuses.has(w.status)).length,
          totalWorkers: pWorkers.length,
        };
      });
      const activeWorkersCount = workers.filter((w) => activeStatuses.has(w.status)).length;
      const remoteCfg = this.deps.remoteService?.getConfig();
      const payload = {
        ok: true,
        hostId: remoteCfg?.hostId ?? "",
        hostName: remoteCfg?.hostName ?? "",
        version: this.deps.version,
        uptimeMs: Date.now() - this.deps.startedAt,
        pid: process.pid,
        projects,
        workers,
        activeWorkersCount,
      };
      const serialized = JSON.stringify(payload);
      const safeBody =
        auth.principal.role === "local_owner"
          ? serialized
          : stripHostAuthTokenFromJson(serialized, this.deps.authToken);
      return new Response(safeBody, {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          ...remoteCorsHeaders(),
        },
      });
    }

    // 0e. Authenticated cross-host prompt dispatch endpoint (POST /api/remote/prompt)
    if (url.pathname === "/api/remote/prompt" && req.method === "POST") {
      const auth = this.authenticateRequest(req, server);
      if (!auth.ok) {
        return Response.json(
          { ok: false, error: "Unauthorized" },
          { status: 401, headers: remoteCorsHeaders() },
        );
      }
      const access = evaluateRpcAccess("chat.send", auth.principal);
      if (!access.allowed) {
        return Response.json(
          { ok: false, error: access.reason ?? "Forbidden" },
          { status: 403, headers: remoteCorsHeaders() },
        );
      }
      let body: {
        prompt?: string;
        projectId?: string;
        subAgentId?: string;
        channel?: "anna" | "project" | "sub_agent";
        deliveryMode?: "queue" | "steer";
      };
      try {
        body = (await req.json()) as typeof body;
      } catch {
        return Response.json(
          { ok: false, error: "Invalid JSON body" },
          { status: 400, headers: remoteCorsHeaders() },
        );
      }
      const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
      if (!prompt) {
        return Response.json(
          { ok: false, error: "prompt is required" },
          { status: 400, headers: remoteCorsHeaders() },
        );
      }
      const channel =
        body.channel ??
        (body.subAgentId ? "sub_agent" : body.projectId ? "project" : "anna");
      const rpcRaw = JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "chat.send",
        params: {
          channel,
          ...(body.projectId ? { projectId: body.projectId } : {}),
          ...(body.subAgentId ? { subAgentId: body.subAgentId } : {}),
          text: prompt,
          ...(body.deliveryMode ? { deliveryMode: body.deliveryMode } : {}),
        },
      });
      const rpcResp = (await this.deps.rpcRouter.dispatchRaw(rpcRaw, {
        clientId: uuidv7("remote_prompt"),
        principal: auth.principal,
      })) as {
        result?: {
          turnId?: string | null;
          queued?: unknown;
          message?: { contentMd?: string } | null;
        };
        error?: { message?: string; code?: number };
      };
      if (rpcResp.error) {
        const status =
          rpcResp.error.code === JSON_RPC_ERRORS.UNAUTHORIZED
            ? 401
            : rpcResp.error.code === JSON_RPC_ERRORS.FORBIDDEN
              ? 403
              : rpcResp.error.code === JSON_RPC_ERRORS.NOT_FOUND
                ? 404
                : 400;
        return Response.json(
          { ok: false, error: rpcResp.error.message ?? "Remote prompt failed" },
          { status, headers: remoteCorsHeaders() },
        );
      }
      const result = rpcResp.result ?? {};
      const replyPreview =
        typeof result.message?.contentMd === "string"
          ? result.message.contentMd.slice(0, 240)
          : null;
      const serialized = JSON.stringify({
        ok: true,
        turnId: result.turnId ?? null,
        queued: Boolean(result.queued),
        replyPreview,
      });
      const safeBody =
        auth.principal.role === "local_owner"
          ? serialized
          : stripHostAuthTokenFromJson(serialized, this.deps.authToken);
      return new Response(safeBody, {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          ...remoteCorsHeaders(),
        },
      });
    }

    // 0f. Authenticated cross-host allowlisted RPC proxy endpoint (POST /api/remote/rpc)
    if (url.pathname === "/api/remote/rpc" && req.method === "POST") {
      const auth = this.authenticateRequest(req, server);
      if (!auth.ok) {
        return Response.json(
          { ok: false, error: "Unauthorized" },
          { status: 401, headers: remoteCorsHeaders() },
        );
      }
      let body: { method?: string; params?: Record<string, unknown> };
      try {
        body = (await req.json()) as typeof body;
      } catch {
        return Response.json(
          { ok: false, error: "Invalid JSON body" },
          { status: 400, headers: remoteCorsHeaders() },
        );
      }
      const method = typeof body.method === "string" ? body.method.trim() : "";
      if (!method || !(REMOTE_PEER_PROXY_ALLOWLIST as readonly string[]).includes(method)) {
        return Response.json(
          { ok: false, error: `Forbidden or unsupported remote RPC method: ${method}` },
          { status: 403, headers: remoteCorsHeaders() },
        );
      }
      const rpcRaw = JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: body.params ?? {},
      });
      const rpcResp = (await this.deps.rpcRouter.dispatchRaw(rpcRaw, {
        clientId: uuidv7("remote_rpc"),
        principal: auth.principal,
      })) as {
        result?: unknown;
        error?: { message?: string; code?: number };
      };
      if (rpcResp.error) {
        const status =
          rpcResp.error.code === JSON_RPC_ERRORS.UNAUTHORIZED
            ? 401
            : rpcResp.error.code === JSON_RPC_ERRORS.FORBIDDEN
              ? 403
              : 400;
        return Response.json(
          { ok: false, error: rpcResp.error.message ?? "Remote RPC error" },
          { status, headers: remoteCorsHeaders() },
        );
      }
      const serialized = JSON.stringify({ ok: true, result: rpcResp.result });
      const safeBody =
        auth.principal.role === "local_owner"
          ? serialized
          : stripHostAuthTokenFromJson(serialized, this.deps.authToken);
      return new Response(safeBody, {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          ...remoteCorsHeaders(),
        },
      });
    }

    // 0g. Authenticated cross-host `anna:global` main chat history & status endpoint (GET /api/remote/main-chat)
    if (url.pathname === "/api/remote/main-chat" && req.method === "GET") {
      const auth = this.authenticateRequest(req, server);
      if (!auth.ok) {
        return Response.json(
          { ok: false, error: "Unauthorized" },
          { status: 401, headers: remoteCorsHeaders() },
        );
      }
      const access = evaluateRpcAccess("chat.history", auth.principal);
      if (!access.allowed) {
        return Response.json(
          { ok: false, error: access.reason ?? "Forbidden" },
          { status: 403, headers: remoteCorsHeaders() },
        );
      }
      const rawLimit = Number.parseInt(url.searchParams.get("limit") ?? "50", 10);
      const limit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, rawLimit)) : 50;
      const rawBeforeSeqId = url.searchParams.get("beforeSeqId");
      const parsedBefore = rawBeforeSeqId ? Number.parseInt(rawBeforeSeqId, 10) : NaN;
      const beforeSeqId = Number.isFinite(parsedBefore) && parsedBefore > 0 ? parsedBefore : undefined;

      const rpcRaw = JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "chat.history",
        params: {
          channel: "anna",
          limit,
          ...(beforeSeqId !== undefined ? { beforeSeqId } : {}),
        },
      });
      const rpcResp = (await this.deps.rpcRouter.dispatchRaw(rpcRaw, {
        clientId: uuidv7("remote_main_chat"),
        principal: auth.principal,
      })) as {
        result?: { messages?: MessageDTO[]; hasMore?: boolean };
        error?: { message?: string; code?: number };
      };
      if (rpcResp.error) {
        const status =
          rpcResp.error.code === JSON_RPC_ERRORS.UNAUTHORIZED
            ? 401
            : rpcResp.error.code === JSON_RPC_ERRORS.FORBIDDEN
              ? 403
              : 400;
        return Response.json(
          { ok: false, error: rpcResp.error.message ?? "Remote main chat query failed" },
          { status, headers: remoteCorsHeaders() },
        );
      }

      const mainState = this.deps.getAnnaMainChatState
        ? this.deps.getAnnaMainChatState()
        : (() => {
            const annaStatus = this.deps.repos.settings.get().annaStatus;
            const queuedCount = this.deps.repos.chatQueue.count("anna:global");
            return { annaStatus, busy: annaStatus === "running", queuedCount };
          })();
      const remoteCfg = this.deps.remoteService?.getConfig();
      const serialized = JSON.stringify({
        ok: true,
        hostId: remoteCfg?.hostId ?? "",
        hostName: remoteCfg?.hostName ?? "",
        version: this.deps.version,
        annaStatus: mainState.annaStatus,
        busy: mainState.busy,
        queuedCount: mainState.queuedCount,
        messages: Array.isArray(rpcResp.result?.messages) ? rpcResp.result.messages : [],
        hasMore: Boolean(rpcResp.result?.hasMore),
      });
      const safeBody =
        auth.principal.role === "local_owner"
          ? serialized
          : stripHostAuthTokenFromJson(serialized, this.deps.authToken);
      return new Response(safeBody, {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          ...remoteCorsHeaders(),
        },
      });
    }

    // 0h. Authenticated cross-host Briefing V2 snapshot endpoint (GET /api/remote/briefing)
    if (url.pathname === "/api/remote/briefing" && req.method === "GET") {
      const auth = this.authenticateRequest(req, server);
      if (!auth.ok) {
        return Response.json(
          { ok: false, error: "Unauthorized" },
          { status: 401, headers: remoteCorsHeaders() },
        );
      }
      const projAccess = evaluateRpcAccess("project.list", auth.principal);
      if (!projAccess.allowed) {
        return Response.json(
          { ok: false, error: projAccess.reason ?? "Forbidden" },
          { status: 403, headers: remoteCorsHeaders() },
        );
      }
      const cardAccess = evaluateRpcAccess("taskCard.list", auth.principal);
      if (!cardAccess.allowed) {
        return Response.json(
          { ok: false, error: cardAccess.reason ?? "Forbidden" },
          { status: 403, headers: remoteCorsHeaders() },
        );
      }
      const briefingPayload = this.deps.getRemoteBriefingPayload
        ? this.deps.getRemoteBriefingPayload()
        : buildLocalRemoteBriefingPayload({
            projects: this.deps.repos.projects.list(false).map((p) => ({
              id: p.id,
              name: p.name,
              color: p.color,
              status: p.status,
            })),
            cards: this.deps.repos.taskCards.list({
              statuses: [...REMOTE_BRIEFING_FETCH_STATUSES],
              limit: 200,
            }),
            releases: this.deps.repos.releases.list({ limit: 50 }),
          });
      const remoteCfg = this.deps.remoteService?.getConfig();
      const serialized = JSON.stringify({
        ok: true,
        hostId: remoteCfg?.hostId ?? "",
        hostName: remoteCfg?.hostName ?? "",
        version: this.deps.version,
        fetchedAt: Date.now(),
        ...briefingPayload,
      });
      const safeBody =
        auth.principal.role === "local_owner"
          ? serialized
          : stripHostAuthTokenFromJson(serialized, this.deps.authToken);
      return new Response(safeBody, {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          ...remoteCorsHeaders(),
        },
      });
    }

    // 1. Embedded MCP Streamable HTTP endpoint (authenticated via ?st=<session_token>)
    if (url.pathname === "/mcp") {
      return this.deps.mcpGateway.handleHttpRequest(req);
    }

    // 1b. P0-10 / R2-P1-05: Loopback-only JSON-RPC HTTP endpoint (POST /rpc) for headless `anna` CLI
    if (url.pathname === "/rpc" && req.method === "POST") {
      const ip = this.deps.resolveRequestIp
        ? this.deps.resolveRequestIp(req, server)
        : (server.requestIP(req)?.address ?? null);
      if (!isLocalhostAddress(ip)) {
        return Response.json(
          { error: "HTTP /rpc endpoint is restricted to localhost clients" },
          { status: 403 },
        );
      }
      const origin = req.headers.get("origin");
      if (origin && !isAllowedOrigin(origin)) {
        return Response.json({ error: "Forbidden origin" }, { status: 403 });
      }
      const contentType = (req.headers.get("content-type") ?? "").toLowerCase();
      if (contentType && !contentType.includes("application/json")) {
        return Response.json(
          { error: "Unsupported Media Type: expected application/json" },
          { status: 415 },
        );
      }
      const auth = this.authenticateRequest(req, server);
      if (!auth.ok) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }
      const MAX_RPC_BODY_BYTES = 2 * 1024 * 1024;
      const contentLength = Number.parseInt(req.headers.get("content-length") ?? "", 10);
      if (Number.isFinite(contentLength) && contentLength > MAX_RPC_BODY_BYTES) {
        return Response.json({ error: "Payload Too Large" }, { status: 413 });
      }
      let rawText: string;
      try {
        rawText = await req.text();
      } catch {
        return Response.json({ error: "Invalid request body" }, { status: 400 });
      }
      if (Buffer.byteLength(rawText, "utf8") > MAX_RPC_BODY_BYTES) {
        return Response.json({ error: "Payload Too Large" }, { status: 413 });
      }
      const rpcResp = await this.deps.rpcRouter.dispatchRaw(rawText, {
        clientId: uuidv7("http_rpc"),
        principal: auth.principal,
      });
      const serialized = JSON.stringify(rpcResp);
      const safeBody =
        auth.principal.role === "local_owner"
          ? serialized
          : stripHostAuthTokenFromJson(serialized, this.deps.authToken);
      return new Response(safeBody, {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      });
    }

    // 2. WebSocket Upgrade endpoint (/ws)
    if (url.pathname === "/ws") {
      const auth = this.authenticateRequest(req, server);
      const origin = req.headers.get("origin");
      if (!auth.ok) {
        if (!isAllowedOrigin(origin)) {
          return new Response("Forbidden origin", { status: 403 });
        }
        return new Response("Unauthorized", { status: 401 });
      }
      // Local authToken connections keep strict origin guard; paired deviceToken allows mobile/LAN web origins
      if (auth.kind === "local" && !isAllowedOrigin(origin)) {
        return new Response("Forbidden origin", { status: 403 });
      }

      const upgraded = server.upgrade(req, {
        data: {
          clientId: uuidv7("ws"),
          connectedAt: Date.now(),
          deviceId: auth.deviceId,
          deviceType: auth.deviceType,
          principal: auth.principal,
        },
      });
      if (upgraded) return undefined;
      return new Response("WebSocket upgrade failed", { status: 400 });
    }

    // 3. Authenticated health check endpoint (/health)
    if (url.pathname === "/health" && req.method === "GET") {
      if (this.stopping) {
        // Graceful shutdown in flight: identify as annad but report unavailable, so clients and a
        // restarting successor wait for the release instead of treating us as the live instance.
        return Response.json(
          { ok: false, stopping: true, pid: process.pid },
          { status: 503, headers: { [ANNA_DAEMON_HEADER]: "1", "x-anna-daemon-state": "stopping" } },
        );
      }
      const auth = this.authenticateRequest(req, server);
      if (!auth.ok) {
        // Identifies the port owner as an annad (no secrets) so a second `annad` start can back off.
        return Response.json({ error: "Unauthorized" }, { status: 401, headers: { [ANNA_DAEMON_HEADER]: "1" } });
      }
      const activeStatuses = new Set(["running", "provisioning", "waiting", "review", "blocked"]);
      let projectCount = 0;
      let activeWorkersCount = 0;
      try {
        projectCount = this.deps.repos.projects.list(false).length;
        activeWorkersCount = this.deps.repos.subAgents
          .list({ includeArchived: false })
          .filter((sa) => activeStatuses.has(sa.status)).length;
      } catch {
        // non-fatal during startup/teardown
      }
      const remoteCfg = this.deps.remoteService?.getConfig();
      return Response.json({
        ok: true,
        pid: process.pid,
        port: this.port,
        version: this.deps.version,
        uptimeMs: Date.now() - this.deps.startedAt,
        ...(remoteCfg ? { hostId: remoteCfg.hostId, hostName: remoteCfg.hostName } : {}),
        projectCount,
        activeWorkersCount,
      });
    }

    // 4. Authenticated project logo static stream (/assets/project-logo/:projectId)
    if (url.pathname.startsWith("/assets/project-logo/") && req.method === "GET") {
      const auth = this.authenticateRequest(req, server);
      if (!auth.ok) {
        return new Response("Unauthorized", { status: 401 });
      }
      const projectId = decodeURIComponent(
        url.pathname.slice("/assets/project-logo/".length),
      );
      const project = this.deps.repos.projects.getById(projectId);
      if (!project || !project.logoPath) {
        return new Response("Logo not found", { status: 404 });
      }
      // R2-P0-01: Enforce image extension allowlist, magic-byte validation, and %ANNA_HOME% realpath isolation
      const logoCheck = validateProjectLogoPath({
        logoPath: project.logoPath,
        projectRootPath: project.rootPath,
        annaHome: this.deps.annaHome,
        uploadsDir: this.deps.uploadsDir,
        callerIsLocalOwner: true,
      });
      if (!logoCheck.ok) {
        return new Response("Forbidden or invalid logo file", { status: 403 });
      }
      const bytes = readFileSync(logoCheck.realPath);
      const headers: Record<string, string> = {
        "Content-Type": getLogoMimeType(logoCheck.realPath),
        "Cache-Control": "private, max-age=300",
        "X-Content-Type-Options": "nosniff",
      };
      if (logoCheck.ext === ".svg") {
        headers["Content-Security-Policy"] = "sandbox";
      }
      return new Response(bytes, { status: 200, headers });
    }

    // 4b. Authenticated loopback single-instance `.annaplugin` hot-forward endpoint
    if (url.pathname === "/api/plugins/install-intent" && req.method === "POST") {
      const auth = this.authenticateRequest(req, server);
      if (!auth.ok) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }
      if (auth.principal.role !== "local_owner") {
        return Response.json(
          { error: "Forbidden: local_owner required for /api/plugins/install-intent" },
          { status: 403 },
        );
      }
      if (!this.deps.onPluginInstallIntent) {
        return Response.json({ error: "Plugin installer unavailable" }, { status: 404 });
      }
      let body: { filePath?: unknown };
      try {
        body = (await req.json()) as { filePath?: unknown };
      } catch {
        return Response.json({ error: "Invalid JSON body" }, { status: 400 });
      }
      const filePath = typeof body?.filePath === "string" ? body.filePath.trim() : "";
      if (!filePath) {
        return Response.json({ error: "filePath is required" }, { status: 400 });
      }
      const result = this.deps.onPluginInstallIntent(filePath, this.localDesktopClientCount);
      return Response.json({ ok: true, ...result });
    }

    // 4c. Authenticated UI-only hot-upgrade build-meta reload (POST /api/system/reload-build-meta)
    if (url.pathname === "/api/system/reload-build-meta" && req.method === "POST") {
      const auth = this.authenticateRequest(req, server);
      if (!auth.ok) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }
      if (auth.principal.role !== "local_owner") {
        return Response.json(
          { error: "Forbidden: local_owner required for /api/system/reload-build-meta" },
          { status: 403 },
        );
      }
      if (!this.deps.onReloadBuildMeta) {
        return Response.json({ error: "Reload build-meta unavailable" }, { status: 404 });
      }
      const status = await this.deps.onReloadBuildMeta();
      return Response.json({ ok: true, status });
    }

    // 4d. Authenticated full-stack upgrade / offline fallback graceful stop (POST /api/system/graceful-stop)
    if (url.pathname === "/api/system/graceful-stop" && req.method === "POST") {
      const auth = this.authenticateRequest(req, server);
      if (!auth.ok) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }
      if (auth.principal.role !== "local_owner") {
        return Response.json(
          { error: "Forbidden: local_owner required for /api/system/graceful-stop" },
          { status: 403 },
        );
      }
      if (!this.deps.onGracefulStop) {
        return Response.json({ error: "Graceful stop unavailable" }, { status: 404 });
      }
      const result = await this.deps.onGracefulStop();
      return Response.json({ ok: true, result });
    }

    // 5a. Authenticated attachment upload endpoint (POST /assets/uploads)
    //     Bypasses native WebSocket frame caps (e.g. nsh's 8 MiB client limit) and auto-transcodes BMP → PNG.
    if (url.pathname === "/assets/uploads" && req.method === "POST") {
      const uploadStartedAt = Date.now();
      const auth = this.authenticateRequest(req, server);
      if (!auth.ok) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }
      const uploadAccess = evaluateRpcAccess("attachment.upload", auth.principal);
      if (!uploadAccess.allowed) {
        return Response.json(
          { error: uploadAccess.reason ?? "Forbidden: attachment.upload denied" },
          { status: 403 },
        );
      }
      if (!this.deps.uploadsDir) {
        return Response.json({ error: "Uploads unavailable" }, { status: 404 });
      }

      const contentType = (req.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
      const contentLengthHeader = Number(req.headers.get("content-length") ?? "0");
      // JSON base64 payloads inflate ~33%, so allow 1.4x header headroom before checking decoded byte size.
      const maxWireBytes =
        contentType === "application/json"
          ? Math.ceil(MAX_UPLOAD_ATTACHMENT_BYTES * 1.4) + 64 * 1024
          : MAX_UPLOAD_ATTACHMENT_BYTES;
      if (Number.isFinite(contentLengthHeader) && contentLengthHeader > maxWireBytes) {
        return Response.json(
          {
            error: `Attachment exceeds ${Math.round(MAX_UPLOAD_ATTACHMENT_BYTES / (1024 * 1024))} MiB limit`,
            code: "ATTACHMENT_TOO_LARGE",
            limitBytes: MAX_UPLOAD_ATTACHMENT_BYTES,
          },
          { status: 413 },
        );
      }

      let rawBytes: Uint8Array;
      let attName =
        url.searchParams.get("name") ||
        req.headers.get("x-attachment-name") ||
        "upload.bin";
      let attId =
        url.searchParams.get("id") ||
        req.headers.get("x-attachment-id") ||
        uuidv7("att");
      let attMime =
        url.searchParams.get("mimeType") ||
        req.headers.get("x-attachment-mime") ||
        (contentType && contentType !== "application/json" && contentType !== "application/octet-stream"
          ? contentType
          : "application/octet-stream");

      try {
        if (contentType === "application/json") {
          const body = (await req.json()) as {
            id?: string;
            name?: string;
            mimeType?: string;
            dataUrl?: string;
          };
          if (typeof body.name === "string" && body.name.trim()) attName = body.name.trim();
          if (typeof body.id === "string" && body.id.trim()) attId = body.id.trim();
          if (typeof body.mimeType === "string" && body.mimeType.trim()) attMime = body.mimeType.trim();
          const parsed = typeof body.dataUrl === "string" ? parseBase64DataUrl(body.dataUrl) : null;
          if (!parsed) {
            return Response.json({ error: "Invalid attachment dataUrl" }, { status: 400 });
          }
          rawBytes = parsed.bytes;
          if (attMime === "application/octet-stream" && parsed.mimeType) {
            attMime = parsed.mimeType;
          }
        } else {
          const ab = await req.arrayBuffer();
          rawBytes = new Uint8Array(ab);
        }
      } catch {
        return Response.json({ error: "Failed to read attachment payload" }, { status: 400 });
      }

      if (rawBytes.byteLength === 0) {
        return Response.json({ error: "Empty attachment payload" }, { status: 400 });
      }
      if (rawBytes.byteLength > MAX_UPLOAD_ATTACHMENT_BYTES) {
        return Response.json(
          {
            error: `Attachment exceeds ${Math.round(MAX_UPLOAD_ATTACHMENT_BYTES / (1024 * 1024))} MiB limit`,
            code: "ATTACHMENT_TOO_LARGE",
            limitBytes: MAX_UPLOAD_ATTACHMENT_BYTES,
          },
          { status: 413 },
        );
      }

      const saved = saveUploadedAttachmentBytes(
        this.deps.uploadsDir,
        rawBytes,
        { id: attId, name: attName, mimeType: attMime },
        // P0-04: Never embed host master authToken in previewUrl returned to non-local paired devices!
        auth.kind === "local"
          ? { httpUrl: this.httpUrl, authToken: this.deps.authToken }
          : undefined,
      );
      const durationMs = Math.max(0, Date.now() - uploadStartedAt);
      const speedMBps =
        durationMs > 0
          ? Number(((saved.sizeBytes / (1024 * 1024)) / (durationMs / 1000)).toFixed(2))
          : null;
      console.log(
        formatAttachmentUploadLogLine({
          channel: auth.kind === "local" ? "local" : "lan",
          via: "http",
          uploadId: attId,
          name: saved.name,
          bytes: saved.sizeBytes,
          chunks: 1,
          durationMs,
          speedMBps,
        }),
      );
      return Response.json({ ok: true, attachment: saved }, { status: 200 });
    }

    // 5b. Authenticated uploaded / clipboard image preview stream (/assets/uploads/:filename)
    if (url.pathname.startsWith("/assets/uploads/") && req.method === "GET") {
      const auth = this.authenticateRequest(req, server);
      if (!auth.ok) {
        return new Response("Unauthorized", { status: 401 });
      }
      if (!this.deps.uploadsDir) {
        return new Response("Uploads unavailable", { status: 404 });
      }
      const rawName = decodeURIComponent(url.pathname.slice("/assets/uploads/".length));
      if (!rawName || rawName.includes("/") || rawName.includes("\\") || rawName.includes("..")) {
        return new Response("Invalid filename", { status: 400 });
      }
      const rootDir = resolve(this.deps.uploadsDir);
      const targetPath = resolve(join(rootDir, rawName));
      if (!targetPath.toLowerCase().startsWith((rootDir + sep).toLowerCase()) || !existsSync(targetPath)) {
        return new Response("Upload not found", { status: 404 });
      }
      const bytes = readFileSync(targetPath);
      return new Response(bytes, {
        status: 200,
        headers: {
          "Content-Type": getLogoMimeType(targetPath),
          "Cache-Control": "private, max-age=300",
        },
      });
    }

    // 5c. Authenticated HTTP Range (206) media stream endpoint (/api/media/stream)
    //     Streams validated local images & videos directly from disk without buffering into memory or WS.
    if (
      url.pathname === "/api/media/stream" &&
      (req.method === "GET" || req.method === "HEAD")
    ) {
      const auth = this.authenticateRequest(req, server);
      if (!auth.ok) {
        return Response.json(
          { error: "Unauthorized", code: "UNAUTHORIZED" },
          { status: 401, headers: { ...mediaCorsHeaders(), "Cache-Control": "no-store" } },
        );
      }
      const mediaAccess = evaluateRpcAccess("fs.readFile", auth.principal);
      if (!mediaAccess.allowed) {
        return Response.json(
          { error: mediaAccess.reason ?? "Forbidden: media stream denied", code: "FORBIDDEN" },
          { status: 403, headers: { ...mediaCorsHeaders(), "Cache-Control": "no-store" } },
        );
      }
      const rawPath = url.searchParams.get("path")?.trim() ?? "";
      if (!rawPath) {
        return Response.json(
          { error: "Missing required 'path' query parameter", code: "MEDIA_MISSING_PATH" },
          { status: 400, headers: { ...mediaCorsHeaders(), "Cache-Control": "no-store" } },
        );
      }
      const check = validateStreamableMediaPath({
        rawPath,
        annaHome: this.deps.annaHome,
        uploadsDir: this.deps.uploadsDir,
        callerRole: auth.principal.role,
      });
      if (!check.ok) {
        return Response.json(
          { error: check.reason, code: check.code },
          { status: check.status, headers: { ...mediaCorsHeaders(), "Cache-Control": "no-store" } },
        );
      }

      const headers: Record<string, string> = {
        ...mediaCorsHeaders(),
        "Content-Type": check.mimeType,
        "Accept-Ranges": "bytes",
        "X-Content-Type-Options": "nosniff",
        ETag: `W/"${check.sizeBytes}-${check.mtimeMs}"`,
        "Last-Modified": new Date(check.mtimeMs).toUTCString(),
        "X-Media-Mtime-Ms": String(check.mtimeMs),
        "Cache-Control": url.searchParams.has("v") ? "private, max-age=300" : "private, no-cache",
      };
      if (check.ext === ".svg") {
        headers["Content-Security-Policy"] = "sandbox";
      }

      const parsedRange = parseHttpByteRange(req.headers.get("range"), check.sizeBytes);
      if (parsedRange.kind === "unsatisfiable") {
        return new Response("Range Not Satisfiable", {
          status: 416,
          headers: {
            ...mediaCorsHeaders(),
            "Accept-Ranges": "bytes",
            "Content-Range": `bytes */${check.sizeBytes}`,
            "Cache-Control": "no-store",
          },
        });
      }
      if (parsedRange.kind === "partial") {
        headers["Content-Range"] =
          `bytes ${parsedRange.start}-${parsedRange.end}/${check.sizeBytes}`;
        headers["Content-Length"] = String(parsedRange.length);
        if (req.method === "HEAD") {
          return new Response(null, { status: 206, headers });
        }
        return new Response(
          Bun.file(check.realPath).slice(parsedRange.start, parsedRange.end + 1),
          { status: 206, headers },
        );
      }

      headers["Content-Length"] = String(check.sizeBytes);
      if (req.method === "HEAD") {
        return new Response(null, { status: 200, headers });
      }
      return new Response(Bun.file(check.realPath), { status: 200, headers });
    }

    return new Response("Not Found", { status: 404 });
  }

  private resolveLiveWsPrincipal(ws: ServerWebSocket<WsClientData>): RpcPrincipal | null {
    if (ws.data.deviceId && this.deps.remoteService) {
      if (!this.deps.remoteService.isDeviceActive(ws.data.deviceId)) {
        try {
          ws.close(4401, "Device revoked");
        } catch {
          // ignore
        }
        return null;
      }
      const liveRole = this.deps.remoteService.getDeviceRole(ws.data.deviceId);
      return {
        role: liveRole,
        source: "lan_ws",
        deviceId: ws.data.deviceId,
        ...(ws.data.deviceType ? { deviceType: ws.data.deviceType } : {}),
      };
    }
    return ws.data.principal ?? null;
  }

  private async handleTextRpc(
    ws: ServerWebSocket<WsClientData>,
    rawText: string,
  ): Promise<void> {
    // Refresh live role & revocation status for paired devices so `remote.setDeviceRole`/`revokeDevice` take effect immediately.
    const principal = this.resolveLiveWsPrincipal(ws);
    if (!principal) {
      let reqId: string | number | null = null;
      try {
        const parsed = JSON.parse(rawText) as { id?: string | number | null };
        if (typeof parsed?.id === "string" || typeof parsed?.id === "number") reqId = parsed.id;
      } catch {
        // ignore
      }
      if (ws.readyState === 1) {
        ws.sendText(
          JSON.stringify({
            jsonrpc: "2.0",
            id: reqId,
            error: {
              code: JSON_RPC_ERRORS.UNAUTHORIZED,
              message: "Device revoked or unauthenticated",
              data: { annaCode: "UNAUTHORIZED" },
            },
          }),
        );
      }
      return;
    }
    const response = await this.deps.rpcRouter.dispatchRaw(rawText, {
      clientId: ws.data.clientId,
      principal,
    });
    if (ws.readyState === 1) {
      const serialized = JSON.stringify(response);
      ws.sendText(
        principal.role === "local_owner"
          ? serialized
          : stripHostAuthTokenFromJson(serialized, this.deps.authToken),
      );
    }
  }

  private handleBinaryPty(
    ws: ServerWebSocket<WsClientData>,
    raw: Buffer | Uint8Array | ArrayBuffer,
  ): void {
    // P0-05: Enforce live RBAC (`terminal.input`) on binary PTY frames before writing to PtyHub!
    const principal = this.resolveLiveWsPrincipal(ws);
    if (!principal) return;
    const access = evaluateRpcAccess("terminal.input", principal);
    if (!access.allowed) return;
    try {
      const bytes =
        raw instanceof Uint8Array ? raw : new Uint8Array(raw as ArrayBuffer);
      const frame = decodePtyFrame(bytes);
      if (frame.frameType === PTY_FRAME_TYPE.STDIN) {
        // Strictly gated inside PtyHub: ignored unless subAgent.takeoverActive === true
        this.deps.ptyHub.writeInput(frame.subAgentId, frame.payload);
      }
    } catch {
      // ignore malformed binary frames
    }
  }

  private broadcastEvent(event: AnnaServerEvent): void {
    if (this.clients.size === 0) return;
    const notif: AnnaEventNotification = {
      jsonrpc: "2.0",
      method: "anna.event",
      params: event,
    };
    const payload = JSON.stringify(notif);
    let sanitizedPayload: string | null = null;
    for (const ws of this.clients.values()) {
      if (ws.readyState === 1) {
        try {
          if (ws.data.deviceId || ws.data.principal?.role !== "local_owner") {
            if (sanitizedPayload === null) {
              sanitizedPayload = stripHostAuthTokenFromJson(payload, this.deps.authToken);
            }
            ws.sendText(sanitizedPayload);
          } else {
            ws.sendText(payload);
          }
        } catch {
          // ignore broken pipe
        }
      }
    }
  }
}
