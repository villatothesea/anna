/**
 * Universal Four-Layer Hierarchical Memory V2 Engine (`anna_memory` 6 primitives + Runtime Reach Fence + 0-LLM Consolidate).
 *
 * Strictly deterministic — ZERO background LLM calls, ZERO embedding models:
 *  - L0 Constitution Kernel (`brain://l0/constitution/*`, hard cap <= 8 active items, frozen in SystemPrompt)
 *  - L1 Domain Packs (`brain://domain/<domain>/*`, mounted dynamically in tail `<memory_pack>`)
 *  - L2 Project Brain (`brain://project/<slug>/*`, strict per-project subtree isolation)
 *  - L3 Universal Knowledge & Experience Pool (`brain://pool/bookmarks/*`, `brain://pool/learnings/*`, `plugin://<id>/*`)
 *
 * Runtime Identity + Reach::subtree ACL is derived strictly from server-side MCP session context
 * (AsyncLocalStorage) — never trusting caller-supplied parameters.
 */
import type {
  BookmarkItem,
  GlobalMemoryItemDTO,
  MemoryConsolidateActionDTO,
  MemoryConsolidateResultDTO,
  MemoryDomain,
  MemoryLayer,
  MemoryNodeDTO,
  MemoryRecallHitDTO,
} from "@anna/shared";
import type { Repositories } from "../db/repos/index.ts";
import {
  canonicalizeMemoryUri,
  inferLayerAndScopeFromUri,
  isUriAllowedByPrefixes,
  L0_CONSTITUTION_MAX_ITEMS,
  MemoryV2Repo,
  normalizeMemoryDomain,
  normalizeMemoryScopePrefix,
} from "../db/repos/memory-v2.repo.ts";
import { McpToolError } from "../mcp/errors.ts";
import { scanGlobalMemoryContent } from "../db/memory-security.ts";
import { recordOrchV2Probe } from "../diagnostics/orch-v2-probe.ts";
import { slugify } from "../utils/id.ts";

export type MemoryCallerIdentity =
  | { kind: "anna" }
  | {
      kind: "sub_agent";
      subAgentId: string;
      projectId: string;
      projectSlug: string;
      projectDomain: MemoryDomain;
      scopedMemory: boolean;
    }
  | {
      kind: "plugin";
      pluginId: string;
      extraReadPrefixes?: string[];
    };

export interface ResolvedMemoryReach {
  readPrefixes: string[];
  writePrefixes: string[];
  canConsolidate: boolean;
}

export function resolveMemoryCallerReach(caller: MemoryCallerIdentity): ResolvedMemoryReach {
  if (caller.kind === "anna") {
    return {
      readPrefixes: ["brain://", "plugin://"],
      writePrefixes: ["brain://", "plugin://"],
      canConsolidate: true,
    };
  }
  if (caller.kind === "plugin") {
    const pid = slugify(caller.pluginId, "plugin").toLowerCase();
    const own = `plugin://${pid}/`;
    const extraReads = (caller.extraReadPrefixes ?? [])
      .map((p) => normalizeMemoryScopePrefix(p))
      .filter((p) => p.startsWith("brain://pool/") || p.startsWith(own));
    return {
      readPrefixes: Array.from(new Set([own, "brain://pool/bookmarks/", ...extraReads])),
      writePrefixes: [own],
      canConsolidate: false,
    };
  }
  // Sub-Agent Worker: strictly fenced to own project subtree + L0/domain/pool reads; writes require scopedMemory=true
  const projSlug = caller.projectSlug.trim().toLowerCase() || "default";
  const projPrefix = `brain://project/${projSlug}/`;
  const domPrefix = `brain://domain/${caller.projectDomain}/`;
  return {
    readPrefixes: [
      "brain://l0/",
      domPrefix,
      projPrefix,
      "brain://pool/bookmarks/",
      "brain://pool/learnings/",
    ],
    writePrefixes: caller.scopedMemory ? [projPrefix, "brain://pool/learnings/"] : [],
    canConsolidate: false,
  };
}

const CJK_RUN_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]+/g;

/**
 * Extracts deterministic CJK bigrams + ASCII word tokens for Jaccard similarity deduplication.
 */
export function extractSimilarityShingles(text: string): Set<string> {
  const out = new Set<string>();
  const cleaned = text.trim().toLowerCase();
  if (!cleaned) return out;

  for (const m of cleaned.matchAll(/[a-z0-9_]{2,}/g)) {
    out.add(m[0]);
  }
  for (const m of cleaned.matchAll(CJK_RUN_RE)) {
    const chars = Array.from(m[0]);
    if (chars.length === 1) {
      out.add(chars[0]!);
    } else {
      for (let i = 0; i + 1 < chars.length; i++) {
        out.add(chars[i]! + chars[i + 1]!);
      }
    }
  }
  return out;
}

export function computeJaccardSimilarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  for (const tok of smaller) {
    if (larger.has(tok)) inter += 1;
  }
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

const UI_DEV_RE =
  /(?:ui\s*测试|headless|无头|solar\s*linear|emoji|44px|自绘顶栏|nsh|<textview>|mermaid|布局|拖拽|圆角|弹窗|组件|前端|桌面端|手机端|desktop|mobile)/i;
const RELEASE_RE =
  /(?:发版|发布|打包|portable|releases\.json|strictpaths|渠道|通道|cdn|ssh|公网|安装包|apk|dmg|ota)/i;
const CODING_RE =
  /(?:worktree|主分支|git|sqlite|迁移|typecheck|bun\s+test|privateusage|内存预算|单测|死码|ts\b|rust|cargo|mcp|acp|daemon|annad|allowed_paths)/i;
const WRITING_RE = /(?:小说|写作|文风|叙事|白话|章节|人物设定|大纲|公众号|文章)/i;
const GAME_DESIGN_RE = /(?:关卡|数值|玩法|游戏策划|剧情分支|技能树|掉落)/i;
const OPS_RE = /(?:运营|取数|增长|小红书|社媒|推广|投放|留存|转化)/i;
const CONSTITUTION_CORE_RE =
  /(?:称呼|villa|整套交付|禁止.*分阶段|模型路由总红线|严禁派发.*claude|markdown.*渲染|两层架构|严禁.*主分支)/i;

/**
 * Pure deterministic classifier mapping legacy `global_memory` entries into L0 constitution
 * vs L1 domain packs (zero LLM calls).
 */
export function classifyLegacyGlobalMemory(item: Pick<GlobalMemoryItemDTO, "id" | "category" | "content" | "scopeUri" | "domain">): {
  layer: MemoryLayer;
  uri: string;
  domain: MemoryDomain | null;
} {
  if (item.scopeUri?.trim()) {
    try {
      const canonical = canonicalizeMemoryUri(item.scopeUri);
      const inferred = inferLayerAndScopeFromUri(canonical);
      return {
        layer: inferred.layer,
        uri: canonical,
        domain: item.domain ?? inferred.domain,
      };
    } catch {
      // fall through to deterministic classification
    }
  }

  const text = item.content.trim();
  const shortSlug = slugify(item.id, "mem").slice(0, 48);

  if (item.domain) {
    return {
      layer: "l1",
      uri: `brain://domain/${item.domain}/${shortSlug}`,
      domain: item.domain,
    };
  }

  // Evergreen cross-domain constitution laws stay in L0
  if (item.category === "redline" && CONSTITUTION_CORE_RE.test(text) && !UI_DEV_RE.test(text)) {
    return {
      layer: "l0",
      uri: `brain://l0/constitution/${shortSlug}`,
      domain: null,
    };
  }

  // Domain-specific engineering / creative / ops rules route to L1 domain packs (zero cross-domain bleed!)
  if (UI_DEV_RE.test(text)) {
    return { layer: "l1", uri: `brain://domain/ui_dev/${shortSlug}`, domain: "ui_dev" };
  }
  if (RELEASE_RE.test(text)) {
    return { layer: "l1", uri: `brain://domain/release/${shortSlug}`, domain: "release" };
  }
  if (CODING_RE.test(text)) {
    return { layer: "l1", uri: `brain://domain/coding/${shortSlug}`, domain: "coding" };
  }
  if (WRITING_RE.test(text)) {
    return { layer: "l1", uri: `brain://domain/writing/${shortSlug}`, domain: "writing" };
  }
  if (GAME_DESIGN_RE.test(text)) {
    return { layer: "l1", uri: `brain://domain/game_design/${shortSlug}`, domain: "game_design" };
  }
  if (OPS_RE.test(text)) {
    return { layer: "l1", uri: `brain://domain/ops/${shortSlug}`, domain: "ops" };
  }

  if (item.category === "redline" || item.category === "preference") {
    return {
      layer: "l0",
      uri: `brain://l0/constitution/${shortSlug}`,
      domain: null,
    };
  }

  return {
    layer: "l1",
    uri: `brain://domain/general/${shortSlug}`,
    domain: "general",
  };
}

const DEPRECATED_CLAUDE_ROUTING_RE =
  /(?:优先派|默认(?:使用|走|派)|主模型|prefer|default)[^\n]{0,40}\bclaude(?:[-_\s]*(?:opus|sonnet))?/i;
const ANTI_CLAUDE_REDLINE_RE =
  /(?:禁派|严禁派发|停用|到期|不再续费)[^\n]{0,40}\bclaude/i;

export class MemoryV2Service {
  private readonly repo: MemoryV2Repo;
  private readonly repos: Pick<Repositories, "memory" | "bookmarks">;
  private readonly probeEnabled?: boolean;

  constructor(
    repo: MemoryV2Repo,
    repos: Pick<Repositories, "memory" | "bookmarks">,
    opts?: { probeEnabled?: boolean },
  ) {
    this.repo = repo;
    this.repos = repos;
    this.probeEnabled = opts?.probeEnabled;
  }

  public get repository(): MemoryV2Repo {
    return this.repo;
  }

  /**
   * Idempotent startup migration:
   *  1) Maps active `global_memory` rows into L0 constitution (hard cap <= 8) / L1 domain packs.
   *  2) Mirrors all `bookmarks` rows into `brain://pool/bookmarks/<id>` with CJK FTS5 indexing.
   */
  public migrateLegacyGlobalMemoryAndBookmarks(now = Date.now()): {
    migratedGlobalMemory: number;
    migratedBookmarks: number;
  } {
    let migratedGlobalMemory = 0;
    const legacyItems = this.repos.memory.listGlobalActive();
    for (const item of legacyItems) {
      const sourceRef = `global_memory:${item.id}`;
      if (this.repo.getBySourceRef(sourceRef)) continue;
      const cls = classifyLegacyGlobalMemory(item);
      let targetUri = cls.uri;
      let targetDomain = cls.domain;
      if (cls.layer === "l0" && this.repo.countActiveL0(now) >= L0_CONSTITUTION_MAX_ITEMS) {
        const fallbackDom: MemoryDomain = cls.domain ?? "general";
        targetDomain = fallbackDom;
        targetUri = `brain://domain/${fallbackDom}/${slugify(item.id, "mem").slice(0, 48)}`;
      }
      this.repo.upsertNode({
        uri: targetUri,
        title: item.category === "redline" ? "全局红线" : item.category === "preference" ? "用户偏好" : "事实记录",
        content: item.content,
        category: item.category,
        domain: targetDomain,
        source: item.source || "legacy_global_memory",
        sourceRef,
        skipSecurityScan: true,
        now: item.createdAt || now,
      });
      migratedGlobalMemory += 1;
    }

    let migratedBookmarks = 0;
    const bookmarks = this.repos.bookmarks.list();
    for (const bm of bookmarks) {
      if (this.syncBookmarkUpsert(bm)) {
        migratedBookmarks += 1;
      }
    }

    return { migratedGlobalMemory, migratedBookmarks };
  }

  public syncBookmarkUpsert(bm: BookmarkItem): boolean {
    const uri = `brain://pool/bookmarks/${slugify(bm.id, "bm")}`;
    const contentParts = [
      bm.title,
      bm.author ? `作者：${bm.author}` : "",
      bm.category ? `分类：${bm.category}` : "",
      bm.summary ? bm.summary : "",
      bm.url ? `链接：${bm.url}` : "",
    ].filter(Boolean);
    const content = contentParts.join("\n");
    const tags = Array.from(
      new Set([bm.category, ...(bm.tags ?? [])].map((t) => t.trim()).filter(Boolean)),
    );
    const existing = this.repo.getByUri(uri);
    if (
      existing &&
      existing.isActive &&
      existing.title === bm.title &&
      existing.content === content &&
      JSON.stringify(existing.tags) === JSON.stringify(tags)
    ) {
      return false;
    }
    this.repo.upsertNode({
      uri,
      title: bm.title,
      content,
      summary: bm.summary || bm.title,
      category: "bookmark",
      tags,
      source: "bookmark",
      sourceRef: `bookmark:${bm.id}`,
      skipSecurityScan: true,
      now: bm.updatedAt || bm.createdAt || Date.now(),
    });
    return true;
  }

  public syncBookmarkDelete(bookmarkId: string): void {
    const uri = `brain://pool/bookmarks/${slugify(bookmarkId, "bm")}`;
    this.repo.deactivateByUri(uri);
  }

  public syncLegacyGlobalMemoryUpsert(item: GlobalMemoryItemDTO): MemoryNodeDTO {
    const cls = classifyLegacyGlobalMemory(item);
    let targetUri = cls.uri;
    let targetDomain = cls.domain;
    if (cls.layer === "l0") {
      const existingByRef = this.repo.getBySourceRef(`global_memory:${item.id}`);
      if (!existingByRef && this.repo.countActiveL0() >= L0_CONSTITUTION_MAX_ITEMS) {
        const fallbackDom: MemoryDomain = cls.domain ?? "general";
        targetDomain = fallbackDom;
        targetUri = `brain://domain/${fallbackDom}/${slugify(item.id, "mem").slice(0, 48)}`;
      }
    }
    return this.repo.upsertNode({
      uri: targetUri,
      title: item.category === "redline" ? "全局红线" : item.category === "preference" ? "用户偏好" : "事实记录",
      content: item.content,
      category: item.category,
      domain: targetDomain,
      source: item.source || "founder",
      sourceRef: `global_memory:${item.id}`,
      skipSecurityScan: true,
      now: item.updatedAt || Date.now(),
    });
  }

  public syncLegacyGlobalMemoryDeactivate(globalMemoryId: string): boolean {
    const existing = this.repo.getBySourceRef(`global_memory:${globalMemoryId}`);
    if (!existing) return false;
    return this.repo.deactivateById(existing.id);
  }

  /**
   * Projects the L0 Constitution Kernel (strictly <= 8 active items) into `GlobalMemoryItemDTO[]`
   * for byte-stable session-start freezing inside `buildAnnaGlobalSystemPrompt`.
   * When `strictMemoryInjectionGuard` is enabled (default true), filters out any flagged
   * adversarial payload (e.g. legacy or unguarded rows) before prompt injection.
   */
  public listL0AsGlobalMemoryItems(
    now = Date.now(),
    opts?: { strictMemoryInjectionGuard?: boolean },
  ): GlobalMemoryItemDTO[] {
    const strictGuard = opts?.strictMemoryInjectionGuard !== false;
    const nodes = this.repo.listActiveL0(L0_CONSTITUTION_MAX_ITEMS, now);
    const out: GlobalMemoryItemDTO[] = [];
    for (const n of nodes) {
      if (strictGuard) {
        const contentScan = scanGlobalMemoryContent(n.content);
        const titleScan = n.title ? scanGlobalMemoryContent(n.title) : { safe: true, threatCodes: [] };
        if (!contentScan.safe || !titleScan.safe) {
          console.warn(
            `[Security] strictMemoryInjectionGuard=true: skipped flagged Memory V2 L0 node (${n.uri}): ${[
              ...contentScan.threatCodes,
              ...titleScan.threatCodes,
            ].join(",")}`,
          );
          continue;
        }
      }
      out.push({
        id: n.id,
        versionAdded: 1,
        category:
          n.category === "redline" ||
          n.category === "preference" ||
          n.category === "fact" ||
          n.category === "decision_digest"
            ? n.category
            : "redline",
        content: n.content,
        source: n.source,
        isActive: n.isActive,
        scopeUri: n.uri,
        domain: n.domain,
        createdAt: n.createdAt,
        updatedAt: n.updatedAt,
      });
    }
    return out;
  }

  private assertWriteReach(reach: ResolvedMemoryReach, uri: string, caller: MemoryCallerIdentity): void {
    if (reach.writePrefixes.length === 0) {
      throw new McpToolError(
        "FORBIDDEN",
        caller.kind === "sub_agent"
          ? `当前 Worker 未开启 toolPolicy.scopedMemory，禁止写入分层记忆（目标：${uri}）。`
          : `当前身份无权写入分层记忆（目标：${uri}）。`,
        {
          details: {
            code: "MEMORY_WRITE_FORBIDDEN",
            uri,
            callerKind: caller.kind,
          },
        },
      );
    }
    if (!isUriAllowedByPrefixes(uri, reach.writePrefixes)) {
      throw new McpToolError(
        "FORBIDDEN",
        `越界写入被运行时 Reach 围栏拦截：目标 "${uri}" 不在允许写入子树 ${JSON.stringify(reach.writePrefixes)} 内。`,
        {
          details: {
            code: "MEMORY_REACH_FORBIDDEN",
            operation: "write",
            uri,
            allowedWritePrefixes: reach.writePrefixes,
          },
        },
      );
    }
  }

  private assertReadReach(reach: ResolvedMemoryReach, uriOrScope: string): void {
    const isWildcardRoot = uriOrScope === "brain://" || uriOrScope === "plugin://";
    const allowed = isWildcardRoot
      ? reach.readPrefixes.includes(uriOrScope)
      : isUriAllowedByPrefixes(uriOrScope, reach.readPrefixes) ||
        reach.readPrefixes.some((p) => p.startsWith(uriOrScope));
    if (!allowed) {
      throw new McpToolError(
        "FORBIDDEN",
        `越界读取被运行时 Reach 围栏拦截：目标 "${uriOrScope}" 不在允许读取子树 ${JSON.stringify(reach.readPrefixes)} 内。`,
        {
          details: {
            code: "MEMORY_REACH_FORBIDDEN",
            operation: "read",
            uri: uriOrScope,
            allowedReadPrefixes: reach.readPrefixes,
          },
        },
      );
    }
  }

  // ---- Primitive 1: recall ----
  public recall(
    caller: MemoryCallerIdentity,
    input: {
      query: string;
      scope?: string;
      layer?: MemoryLayer;
      domain?: MemoryDomain;
      topK?: number;
      includeInactive?: boolean;
      now?: number;
    },
  ): { hits: MemoryRecallHitDTO[]; query: string; total: number } {
    const reach = resolveMemoryCallerReach(caller);
    if (input.scope?.trim()) {
      const normScope = normalizeMemoryScopePrefix(input.scope);
      this.assertReadReach(reach, normScope);
    }
    const hits = this.repo.recall({
      query: input.query,
      readPrefixes: reach.readPrefixes,
      scope: input.scope ?? null,
      layer: input.layer ?? null,
      domain: input.domain ?? null,
      topK: input.topK ?? 5,
      includeInactive: input.includeInactive,
      now: input.now,
    });
    return { hits, query: input.query, total: hits.length };
  }

  // ---- Primitive 2: fetch ----
  public fetch(
    caller: MemoryCallerIdentity,
    input: { uri?: string; uris?: string[]; id?: string },
  ): { nodes: MemoryNodeDTO[] } {
    const reach = resolveMemoryCallerReach(caller);
    const out: MemoryNodeDTO[] = [];
    if (input.id?.trim()) {
      const node = this.repo.getById(input.id.trim());
      if (node) {
        this.assertReadReach(reach, node.uri);
        out.push(node);
      }
      return { nodes: out };
    }
    const uriList = Array.from(
      new Set([
        ...(input.uri?.trim() ? [input.uri.trim()] : []),
        ...(input.uris ?? []).map((u) => u.trim()).filter(Boolean),
      ]),
    );
    for (const rawUri of uriList) {
      const canonical = canonicalizeMemoryUri(rawUri);
      this.assertReadReach(reach, canonical);
      const node = this.repo.getByUri(canonical);
      if (node) out.push(node);
    }
    return { nodes: out };
  }

  // ---- Primitive 3: store ----
  public store(
    caller: MemoryCallerIdentity,
    input: {
      uri: string;
      content: string;
      title?: string;
      summary?: string;
      category?: string;
      domain?: MemoryDomain;
      projectId?: string | null;
      tags?: string[];
      expiresAt?: number | null;
      ttlSeconds?: number;
      confidence?: number;
      supersedesUri?: string;
      skipSecurityScan?: boolean;
      now?: number;
    },
  ): { node: MemoryNodeDTO; demotedFromL0: boolean; supersededId?: string | null } {
    const reach = resolveMemoryCallerReach(caller);
    const now = input.now ?? Date.now();
    const canonicalRequested = canonicalizeMemoryUri(input.uri);
    this.assertWriteReach(reach, canonicalRequested, caller);

    let effectiveUri = canonicalRequested;
    let demotedFromL0 = false;
    const inferred = inferLayerAndScopeFromUri(canonicalRequested);
    let effectiveDomain: MemoryDomain | null = input.domain ?? inferred.domain;

    // L0 <= 8 hard capacity guard: new entries beyond 8 auto-demote to L1 domain pack
    if (inferred.layer === "l0") {
      const existing = this.repo.getByUri(canonicalRequested);
      const activeL0Count = this.repo.countActiveL0(now);
      if ((!existing || !existing.isActive) && activeL0Count >= L0_CONSTITUTION_MAX_ITEMS) {
        const fallbackDomain: MemoryDomain = effectiveDomain ?? "general";
        const slug = canonicalRequested.split("/").pop() || `rule-${now}`;
        effectiveUri = canonicalizeMemoryUri(`brain://domain/${fallbackDomain}/${slug}`);
        effectiveDomain = fallbackDomain;
        demotedFromL0 = true;
      }
    }

    const expiresAt =
      input.expiresAt !== undefined
        ? input.expiresAt
        : typeof input.ttlSeconds === "number" && Number.isFinite(input.ttlSeconds) && input.ttlSeconds > 0
          ? now + Math.round(input.ttlSeconds * 1000)
          : null;

    const projectId =
      input.projectId !== undefined
        ? input.projectId
        : caller.kind === "sub_agent"
          ? caller.projectId
          : null;
    const pluginId = caller.kind === "plugin" ? caller.pluginId : inferred.pluginId;

    const node = this.repo.upsertNode({
      uri: effectiveUri,
      content: input.content,
      title: input.title ?? null,
      summary: input.summary ?? null,
      category: input.category ?? (inferred.layer === "l0" ? "redline" : "fact"),
      domain: effectiveDomain,
      projectId,
      pluginId,
      tags: input.tags ?? [],
      source:
        caller.kind === "anna"
          ? "anna"
          : caller.kind === "plugin"
            ? `plugin:${caller.pluginId}`
            : `worker:${caller.subAgentId}`,
      confidence: input.confidence,
      expiresAt,
      skipSecurityScan: input.skipSecurityScan,
      now,
    });

    let supersededId: string | null = null;
    if (input.supersedesUri?.trim()) {
      const oldUri = canonicalizeMemoryUri(input.supersedesUri);
      this.assertWriteReach(reach, oldUri, caller);
      const oldNode = this.repo.getByUri(oldUri);
      if (oldNode && oldNode.id !== node.id && oldNode.isActive) {
        this.repo.deactivateById(oldNode.id, { supersededBy: node.id, now });
        supersededId = oldNode.id;
      }
    }

    return { node, demotedFromL0, ...(supersededId ? { supersededId } : {}) };
  }

  // ---- Primitive 3b: updateNode (in-place edit & layer/domain/project migration) ----
  public updateNode(
    caller: MemoryCallerIdentity,
    input: {
      id: string;
      uri?: string;
      title?: string;
      content?: string;
      summary?: string | null;
      category?: string;
      domain?: MemoryDomain | null;
      projectId?: string | null;
      tags?: string[];
      skipSecurityScan?: boolean;
      now?: number;
    },
  ): { node: MemoryNodeDTO; demotedFromL0: boolean; moved: boolean } {
    const reach = resolveMemoryCallerReach(caller);
    const existing = this.repo.getById(input.id.trim());
    if (!existing) {
      throw new McpToolError("NOT_FOUND", `Memory node not found: ${input.id}`);
    }
    this.assertWriteReach(reach, existing.uri, caller);

    const now = input.now ?? Date.now();
    let effectiveUri = existing.uri;
    let effectiveDomain: MemoryDomain | null | undefined = input.domain;
    let demotedFromL0 = false;

    if (input.uri?.trim()) {
      const requestedUri = canonicalizeMemoryUri(input.uri);
      this.assertWriteReach(reach, requestedUri, caller);
      const inferred = inferLayerAndScopeFromUri(requestedUri);
      effectiveUri = requestedUri;

      if (
        inferred.layer === "l0" &&
        existing.layer !== "l0" &&
        this.repo.countActiveL0(now) >= L0_CONSTITUTION_MAX_ITEMS
      ) {
        const fallbackDomain: MemoryDomain = input.domain ?? existing.domain ?? "general";
        const slug = requestedUri.split("/").pop() || existing.id;
        effectiveUri = canonicalizeMemoryUri(`brain://domain/${fallbackDomain}/${slug}`);
        effectiveDomain = fallbackDomain;
        demotedFromL0 = true;
      }
    }

    const updated = this.repo.updateNodeById(existing.id, {
      uri: effectiveUri,
      title: input.title,
      content: input.content,
      summary: input.summary,
      category: input.category,
      domain: effectiveDomain,
      projectId: input.projectId,
      tags: input.tags,
      skipSecurityScan: input.skipSecurityScan,
      now,
    });
    if (!updated) {
      throw new McpToolError("NOT_FOUND", `Memory node not found: ${input.id}`);
    }
    return {
      node: updated,
      demotedFromL0,
      moved: updated.uri !== existing.uri || updated.layer !== existing.layer,
    };
  }

  // ---- Primitive 4: forget ----
  public forget(
    caller: MemoryCallerIdentity,
    input: { uri?: string; id?: string },
  ): { forgotten: boolean; uri?: string; id?: string } {
    const reach = resolveMemoryCallerReach(caller);
    const target = input.uri?.trim()
      ? this.repo.getByUri(canonicalizeMemoryUri(input.uri))
      : input.id?.trim()
        ? this.repo.getById(input.id.trim())
        : null;
    if (!target) {
      return { forgotten: false };
    }
    this.assertWriteReach(reach, target.uri, caller);
    const ok = this.repo.deactivateById(target.id);
    return { forgotten: ok, uri: target.uri, id: target.id };
  }

  // ---- Primitive 5: list ----
  public list(
    caller: MemoryCallerIdentity,
    input?: {
      scope?: string;
      layer?: MemoryLayer;
      domain?: MemoryDomain;
      projectId?: string;
      limit?: number;
      includeInactive?: boolean;
      now?: number;
    },
  ): { nodes: MemoryNodeDTO[]; total: number } {
    const reach = resolveMemoryCallerReach(caller);
    if (input?.scope?.trim()) {
      const normScope = normalizeMemoryScopePrefix(input.scope);
      this.assertReadReach(reach, normScope);
    }
    const nodes = this.repo.listNodes({
      readPrefixes: reach.readPrefixes,
      scope: input?.scope ?? null,
      layer: input?.layer ?? null,
      domain: input?.domain ?? null,
      projectId: input?.projectId ?? null,
      includeInactive: input?.includeInactive,
      limit: input?.limit ?? 50,
      now: input?.now,
    });
    return { nodes, total: nodes.length };
  }

  // ---- Primitive 6: consolidate (100% deterministic rules, ZERO LLM calls) ----
  public consolidate(
    caller: MemoryCallerIdentity,
    input?: {
      scope?: string;
      dryRun?: boolean;
      similarityThreshold?: number;
      now?: number;
    },
  ): MemoryConsolidateResultDTO {
    const reach = resolveMemoryCallerReach(caller);
    if (!reach.canConsolidate) {
      throw new McpToolError(
        "FORBIDDEN",
        "仅 ANNA 全局总控可执行 anna_memory(action='consolidate') 全局新陈代谢整理。",
      );
    }
    const startMs = performance.now();
    const now = input?.now ?? Date.now();
    const dryRun = input?.dryRun === true;
    const threshold =
      typeof input?.similarityThreshold === "number" &&
      Number.isFinite(input.similarityThreshold) &&
      input.similarityThreshold > 0.2 &&
      input.similarityThreshold <= 1
        ? input.similarityThreshold
        : 0.65;

    const actions: MemoryConsolidateActionDTO[] = [];
    const deactivatedIds = new Set<string>();
    const activeNodes = this.repo.listAllActiveForConsolidation(input?.scope ?? null);

    // Step 1: TTL expiry eviction
    for (const node of activeNodes) {
      if (node.expiresAt !== null && node.expiresAt <= now) {
        deactivatedIds.add(node.id);
        if (!dryRun) {
          this.repo.deactivateById(node.id, { now });
        }
        actions.push({
          kind: "expired",
          nodeId: node.id,
          uri: node.uri,
          reason: `TTL expired (expiresAt=${node.expiresAt} <= ${now})`,
        });
      }
    }

    const liveAfterExpiry = activeNodes.filter((n) => !deactivatedIds.has(n.id));

    // Step 2: Deterministic conflict supersede
    // (a) Active anti-claude routing rule supersedes stale "default/prefer claude" nodes
    const antiClaudeWinners = liveAfterExpiry
      .filter((n) => ANTI_CLAUDE_REDLINE_RE.test(n.content))
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const primaryAntiClaude = antiClaudeWinners[0] ?? null;
    if (primaryAntiClaude) {
      for (const node of liveAfterExpiry) {
        if (deactivatedIds.has(node.id) || node.id === primaryAntiClaude.id) continue;
        if (
          DEPRECATED_CLAUDE_ROUTING_RE.test(node.content) &&
          !ANTI_CLAUDE_REDLINE_RE.test(node.content)
        ) {
          deactivatedIds.add(node.id);
          if (!dryRun) {
            this.repo.deactivateById(node.id, { supersededBy: primaryAntiClaude.id, now });
          }
          actions.push({
            kind: "superseded",
            nodeId: node.id,
            uri: node.uri,
            supersededBy: primaryAntiClaude.id,
            targetUri: primaryAntiClaude.uri,
            reason: "Deprecated claude routing rule superseded by active anti-claude routing redline",
          });
        }
      }
    }

    // (b) Same normalized non-generic title inside the exact same scopePrefix -> newer supersedes older
    const GENERIC_TITLES = new Set(["", "全局红线", "用户偏好", "事实记录", "fact", "redline", "preference"]);
    const byScopeAndTitle = new Map<string, MemoryNodeDTO[]>();
    for (const node of liveAfterExpiry) {
      if (deactivatedIds.has(node.id) || node.source === "bookmark") continue;
      const normTitle = node.title.trim().toLowerCase();
      if (!normTitle || GENERIC_TITLES.has(normTitle)) continue;
      const key = `${node.scopePrefix}\u0000${normTitle}`;
      const list = byScopeAndTitle.get(key) ?? [];
      list.push(node);
      byScopeAndTitle.set(key, list);
    }
    for (const group of byScopeAndTitle.values()) {
      if (group.length < 2) continue;
      const sorted = [...group].sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
      const winner = sorted[0]!;
      for (let i = 1; i < sorted.length; i++) {
        const older = sorted[i]!;
        if (deactivatedIds.has(older.id)) continue;
        deactivatedIds.add(older.id);
        if (!dryRun) {
          this.repo.deactivateById(older.id, { supersededBy: winner.id, now });
        }
        actions.push({
          kind: "superseded",
          nodeId: older.id,
          uri: older.uri,
          supersededBy: winner.id,
          targetUri: winner.uri,
          reason: `Same title "${winner.title}" superseded by newer node`,
        });
      }
    }

    // Step 3: CJK Bigram + ASCII Jaccard similarity deduplication within same (layer, scopePrefix)
    const liveAfterSupersede = liveAfterExpiry.filter((n) => !deactivatedIds.has(n.id));
    const buckets = new Map<string, MemoryNodeDTO[]>();
    for (const node of liveAfterSupersede) {
      if (node.source === "bookmark") continue;
      const key = `${node.layer}\u0000${node.scopePrefix}`;
      const list = buckets.get(key) ?? [];
      list.push(node);
      buckets.set(key, list);
    }

    for (const bucket of buckets.values()) {
      if (bucket.length < 2) continue;
      // Sort canonical winners first: higher hitCount -> newer updatedAt -> longer informative content
      const ordered = [...bucket].sort(
        (a, b) =>
          b.hitCount - a.hitCount ||
          b.updatedAt - a.updatedAt ||
          b.content.length - a.content.length ||
          a.id.localeCompare(b.id),
      );
      const shingles = new Map<string, Set<string>>();
      for (const n of ordered) {
        shingles.set(n.id, extractSimilarityShingles(n.content));
      }

      for (let i = 0; i < ordered.length; i++) {
        const winner = ordered[i]!;
        if (deactivatedIds.has(winner.id)) continue;
        const winShingles = shingles.get(winner.id)!;
        for (let j = i + 1; j < ordered.length; j++) {
          const cand = ordered[j]!;
          if (deactivatedIds.has(cand.id)) continue;
          const sim = computeJaccardSimilarity(winShingles, shingles.get(cand.id)!);
          if (sim >= threshold) {
            deactivatedIds.add(cand.id);
            const mergedTags = Array.from(new Set([...winner.tags, ...cand.tags]));
            if (!dryRun) {
              this.repo.mergeDuplicateIntoCanonical({
                canonicalId: winner.id,
                duplicateId: cand.id,
                mergedTags,
                addedHits: cand.hitCount,
                now,
              });
            }
            actions.push({
              kind: "deduped",
              nodeId: cand.id,
              uri: cand.uri,
              supersededBy: winner.id,
              targetUri: winner.uri,
              similarity: Number(sim.toFixed(3)),
              reason: `Jaccard CJK bigram similarity ${sim.toFixed(2)} >= ${threshold}`,
            });
          }
        }
      }
    }

    // Step 4: L0 Constitution <= 8 capacity hard guard
    const liveL0 = liveAfterSupersede
      .filter((n) => n.layer === "l0" && !deactivatedIds.has(n.id))
      .sort(
        (a, b) =>
          (CONSTITUTION_CORE_RE.test(b.content) ? 1 : 0) - (CONSTITUTION_CORE_RE.test(a.content) ? 1 : 0) ||
          b.hitCount - a.hitCount ||
          a.createdAt - b.createdAt,
      );
    if (liveL0.length > L0_CONSTITUTION_MAX_ITEMS) {
      for (let i = L0_CONSTITUTION_MAX_ITEMS; i < liveL0.length; i++) {
        const overflow = liveL0[i]!;
        const cls = classifyLegacyGlobalMemory({
          id: overflow.id,
          category: "fact",
          content: overflow.content,
        });
        const targetDomain: MemoryDomain = overflow.domain ?? cls.domain ?? "general";
        let targetUri = `brain://domain/${targetDomain}/${overflow.uri.split("/").pop() || overflow.id}`;
        if (!dryRun) {
          const demoted = this.repo.demoteL0NodeToL1(overflow, targetDomain, now);
          targetUri = demoted.uri;
        }
        actions.push({
          kind: "l0_demoted",
          nodeId: overflow.id,
          uri: overflow.uri,
          targetUri,
          reason: `L0 capacity exceeded (${liveL0.length} > ${L0_CONSTITUTION_MAX_ITEMS}); demoted to L1 domain=${targetDomain}`,
        });
      }
    }

    const expiredCount = actions.filter((a) => a.kind === "expired").length;
    const supersededCount = actions.filter((a) => a.kind === "superseded").length;
    const dedupedCount = actions.filter((a) => a.kind === "deduped").length;
    const l0DemotedCount = actions.filter((a) => a.kind === "l0_demoted").length;
    const durationMs = Math.max(0.01, Math.round((performance.now() - startMs) * 100) / 100);

    if (!dryRun) {
      recordOrchV2Probe(
        {
          event: "memory_consolidate",
          deduped: dedupedCount,
          superseded: supersededCount,
          expired: expiredCount,
          l0_demoted: l0DemotedCount,
          duration_ms: durationMs,
        },
        { enabled: this.probeEnabled },
      );
    }

    return {
      dryRun,
      expiredCount,
      supersededCount,
      dedupedCount,
      l0DemotedCount,
      durationMs,
      actions,
    };
  }
}
