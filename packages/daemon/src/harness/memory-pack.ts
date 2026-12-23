/**
 * KV-Cache Safe Dynamic `<memory_pack>` Budget Assembler.
 *
 * Strict Prefix KV-Cache iron law:
 * - NEVER modifies `SystemPrompt` across turns or domain switches (SystemPrompt freezes L0 <= 8 only).
 * - Dynamically routes & mounts L1 Domain Pack + L2 Focused Project Brain + L3 Top-K Recall snippets
 *   into a User Turn tail `<memory_pack>` delta block bounded to <= 2,000 tokens.
 * - Tracks SHA-256 fingerprint per `(scopeKey, sessionId)`: unchanged fingerprint => 0 repeated bytes sent!
 */
import type { BotKind, MemoryDomain, MemoryNodeDTO } from "@anna/shared";
import { sanitizeMemoryForPrompt, scanGlobalMemoryContent } from "../db/memory-security.ts";
import { recordOrchV2Probe } from "../diagnostics/orch-v2-probe.ts";
import type { MemoryV2Service } from "../orchestrator/memory-v2-service.ts";
import { shortHash } from "./turn-input.ts";

export const MEMORY_PACK_MAX_TOKENS = 2_000;
const MAX_TRACKED_PACK_SESSIONS = 256;
const MAX_NODE_SNIPPET_CHARS = 420;

export interface FocusedProjectMemoryHint {
  id: string;
  name: string;
  slug: string;
  botKind: BotKind;
  description?: string | null;
}

const PROMPT_WRITING_RE = /(?:小说|写作|细纲|章节|卷|散文|文学|古风|白话|剧本|故事|停云渡|人物关系|写作风格)/i;
const PROMPT_GAME_RE = /(?:游戏策划|关卡设计|数值平衡|玩法机制|技能树|副本|掉落率|rpg|roguelike)/i;
const PROMPT_RELEASE_RE = /(?:发版|打包|发布版本|渠道|正式包|local\s*full|public\s*通道|portable|cdn|上传包)/i;
const PROMPT_UI_DEV_RE = /(?:界面|ui|样式|组件|图标|弹窗|侧栏|布局|mermaid|nsh|渲染|桌面端|手机端|css|tsx|按钮|卡片|顶栏)/i;
const PROMPT_QA_RE = /(?:盲测|qa|审计|压测|代码评审|review|回归测试|验收测试)/i;
const PROMPT_OPS_RE = /(?:运营|取数|数据分析|增长|社媒|小红书|投放|转化率|周报数据)/i;
const PROMPT_CODING_RE = /(?:代码|bug|修复|重构|api|接口|数据库|sqlite|rust|typescript|单测|编译|构建|worktree|git|daemon)/i;

/**
 * Pure deterministic domain router (0 LLM calls).
 * Prevents cross-domain bleed (e.g. writing/novel sessions NEVER mount `coding`/`ui_dev` rules).
 */
export function inferActiveMemoryDomain(
  focusedProject?: FocusedProjectMemoryHint | null,
  userPrompt?: string | null,
): MemoryDomain {
  const prompt = (userPrompt ?? "").trim();
  const projText = `${focusedProject?.name ?? ""} ${focusedProject?.slug ?? ""} ${focusedProject?.description ?? ""}`;

  // Strong explicit prompt/project intent signals first
  if (PROMPT_WRITING_RE.test(prompt) || (focusedProject?.botKind === "daily" && PROMPT_WRITING_RE.test(projText))) {
    return "writing";
  }
  if (PROMPT_GAME_RE.test(prompt) || PROMPT_GAME_RE.test(projText)) {
    return "game_design";
  }
  if (PROMPT_RELEASE_RE.test(prompt)) {
    return "release";
  }
  if (PROMPT_UI_DEV_RE.test(prompt)) {
    return "ui_dev";
  }
  if (PROMPT_QA_RE.test(prompt)) {
    return "qa";
  }
  if (PROMPT_OPS_RE.test(prompt)) {
    return "ops";
  }
  if (PROMPT_CODING_RE.test(prompt)) {
    return "coding";
  }

  // Fallback to focused project botKind
  if (focusedProject?.botKind === "daily") return "writing";
  if (focusedProject?.botKind === "ops") return "ops";
  if (focusedProject?.botKind === "dev") return "coding";
  return "general";
}

/**
 * Deterministic conservative token estimator (CJK chars ≈ 1.15 tok, ASCII/Latin ≈ 0.28 tok/char).
 */
export function estimateMemoryPackTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x3400 && code <= 0x9fff) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af)
    ) {
      cjk += 1;
    } else {
      other += 1;
    }
  }
  return Math.ceil(cjk * 1.15 + other * 0.28);
}

function clipForPack(text: string, maxChars = MAX_NODE_SNIPPET_CHARS): string {
  const safe = sanitizeMemoryForPrompt(text).replace(/\s+/g, " ").trim();
  return safe.length <= maxChars ? safe : `${safe.slice(0, maxChars - 1)}…`;
}

export interface AssembledMemoryPack {
  domain: MemoryDomain;
  projectSlug: string | null;
  /** Tail `<memory_pack>` XML block, or `null` when empty OR deduplicated by identical SHA-256 fingerprint. */
  block: string | null;
  /** Full rendered block prior to dedup (for diagnostics/tests). */
  rawBlock: string | null;
  fingerprint: string | null;
  dedupHit: boolean;
  estimatedTokens: number;
  l1Count: number;
  l2Count: number;
  l3Count: number;
  /** Number of flagged L1/L2/L3 memory entries blocked by `strictMemoryInjectionGuard`. */
  blockedInjectionCount: number;
  /** Call once the turn settles with the real CLI sessionId to advance dedup fingerprint. */
  commit: (actualSessionId: string | null | undefined) => void;
}

export class MemoryPackAssembler {
  private readonly lastDeliveredHashBySession = new Map<string, string>();

  private key(scopeKey: string, sessionId: string): string {
    return `${scopeKey}\u0000${sessionId}`;
  }

  private setDeliveredHash(scopeKey: string, sessionId: string, hash: string): void {
    const k = this.key(scopeKey, sessionId);
    this.lastDeliveredHashBySession.delete(k);
    this.lastDeliveredHashBySession.set(k, hash);
    while (this.lastDeliveredHashBySession.size > MAX_TRACKED_PACK_SESSIONS) {
      const oldest = this.lastDeliveredHashBySession.keys().next().value;
      if (oldest === undefined) break;
      this.lastDeliveredHashBySession.delete(oldest);
    }
  }

  public clear(): void {
    this.lastDeliveredHashBySession.clear();
  }

  public assembleForTurn(input: {
    memoryV2: MemoryV2Service;
    scopeKey: string;
    sessionId: string | null | undefined;
    isFreshSession?: boolean;
    focusedProject?: FocusedProjectMemoryHint | null;
    userPrompt: string;
    explicitDomain?: MemoryDomain | null;
    l0Chars?: number;
    maxTokens?: number;
    /** When true (default), scans L1/L2/L3 candidates before prompt injection and skips flagged injection payloads. */
    strictMemoryInjectionGuard?: boolean;
    probeEnabled?: boolean;
    now?: number;
  }): AssembledMemoryPack {
    const now = input.now ?? Date.now();
    const strictGuard = input.strictMemoryInjectionGuard !== false;
    const maxTokens = Math.max(200, Math.min(MEMORY_PACK_MAX_TOKENS, input.maxTokens ?? MEMORY_PACK_MAX_TOKENS));
    const domain = input.explicitDomain ?? inferActiveMemoryDomain(input.focusedProject, input.userPrompt);
    const projectSlug = input.focusedProject?.slug?.trim().toLowerCase() || null;

    // 1. L1 Domain Pack — strictly scoped to active domain (zero cross-domain bleed!)
    const l1Nodes: MemoryNodeDTO[] = input.memoryV2.list(
      { kind: "anna" },
      { scope: `brain://domain/${domain}/`, layer: "l1", limit: 16, now },
    ).nodes;

    // 2. L2 Project Brain — strictly scoped to focused project subtree (zero cross-project bleed!)
    const l2Nodes: MemoryNodeDTO[] = projectSlug
      ? input.memoryV2.list(
          { kind: "anna" },
          { scope: `brain://project/${projectSlug}/`, layer: "l2", limit: 12, now },
        ).nodes
      : [];

    // 3. L3 Pool Top-K Recall — fast CJK FTS5 recall from bookmarks + learnings based on current user prompt
    const l3Hits =
      input.userPrompt.trim().length >= 2
        ? input.memoryV2.recall(
            { kind: "anna" },
            { query: input.userPrompt, scope: "brain://pool/", topK: 4, now },
          ).hits
        : [];

    const headerAttr = `domain="${domain}"${projectSlug ? ` project="${projectSlug}"` : ""}`;
    const headerLine = `<memory_pack ${headerAttr}>`;
    const footerLine = "</memory_pack>";
    const baseTokens = estimateMemoryPackTokens(`${headerLine}\n${footerLine}`);
    let usedTokens = baseTokens;

    let blockedInjectionCount = 0;
    const isSafeForInjection = (uri: string, ...texts: Array<string | null | undefined>): boolean => {
      if (!strictGuard) return true;
      for (const raw of texts) {
        if (!raw || !raw.trim()) continue;
        const scan = scanGlobalMemoryContent(raw);
        if (!scan.safe) {
          blockedInjectionCount += 1;
          console.warn(
            `[Security] strictMemoryInjectionGuard=true: blocked flagged Memory V2 entry (${uri}) from <memory_pack> (${scan.threatCodes.join(",")})`,
          );
          return false;
        }
      }
      return true;
    };

    const l1Lines: string[] = [];
    for (const node of l1Nodes) {
      if (!isSafeForInjection(node.uri, node.title, node.content)) continue;
      const line = `- [${node.uri}] ${clipForPack(node.content)}`;
      const cost = estimateMemoryPackTokens(line);
      if (usedTokens + cost > maxTokens) break;
      l1Lines.push(line);
      usedTokens += cost;
    }

    const l2Lines: string[] = [];
    for (const node of l2Nodes) {
      if (!isSafeForInjection(node.uri, node.title, node.content)) continue;
      const titlePrefix = node.title ? `${node.title}: ` : "";
      const line = `- [${node.uri}] ${clipForPack(`${titlePrefix}${node.content}`)}`;
      const cost = estimateMemoryPackTokens(line);
      if (usedTokens + cost > maxTokens) break;
      l2Lines.push(line);
      usedTokens += cost;
    }

    const l3Lines: string[] = [];
    for (const hit of l3Hits) {
      if (!isSafeForInjection(hit.node.uri, hit.node.title, hit.node.content, hit.snippet)) continue;
      const line = `- [${hit.node.uri}] ${clipForPack(hit.snippet, 220)}`;
      const cost = estimateMemoryPackTokens(line);
      if (usedTokens + cost > maxTokens) break;
      l3Lines.push(line);
      usedTokens += cost;
    }

    const hasAnyContent = l1Lines.length > 0 || l2Lines.length > 0 || l3Lines.length > 0;
    let rawBlock: string | null = null;
    if (hasAnyContent) {
      const sections: string[] = [headerLine];
      if (l1Lines.length > 0) {
        sections.push(`[L1 Domain: ${domain}]`, ...l1Lines);
      }
      if (l2Lines.length > 0) {
        sections.push(`[L2 Project: ${projectSlug}]`, ...l2Lines);
      }
      if (l3Lines.length > 0) {
        sections.push("[L3 Pool Recall]", ...l3Lines);
      }
      sections.push(footerLine);
      rawBlock = sections.join("\n");
    }

    const fingerprint = rawBlock ? shortHash(rawBlock) : null;
    const sid = input.sessionId?.trim() || null;
    const prevHash = !input.isFreshSession && sid ? this.lastDeliveredHashBySession.get(this.key(input.scopeKey, sid)) : undefined;
    const dedupHit = Boolean(fingerprint !== null && prevHash !== undefined && prevHash === fingerprint);
    const block = dedupHit ? null : rawBlock;

    recordOrchV2Probe(
      {
        event: "memory_pack_assembled",
        l0_chars: input.l0Chars ?? 0,
        memory_pack_chars: block ? block.length : 0,
        memory_pack_dedup_hit: dedupHit ? 1 : 0,
        l1_count: l1Lines.length,
        l2_count: l2Lines.length,
        l3_count: l3Lines.length,
        domain,
      },
      { enabled: input.probeEnabled },
    );

    return {
      domain,
      projectSlug,
      block,
      rawBlock,
      fingerprint,
      dedupHit,
      estimatedTokens: rawBlock ? estimateMemoryPackTokens(rawBlock) : 0,
      l1Count: l1Lines.length,
      l2Count: l2Lines.length,
      l3Count: l3Lines.length,
      blockedInjectionCount,
      commit: (actualSid) => {
        const targetSid = actualSid?.trim() || sid;
        if (!targetSid || !fingerprint || input.isFreshSession) return;
        this.setDeliveredHash(input.scopeKey, targetSid, fingerprint);
      },
    };
  }
}

export const sharedMemoryPackAssembler = new MemoryPackAssembler();
