import {
  MEMORY_DOMAINS,
  MEMORY_L0_MAX_ITEMS,
  type MemoryDomain,
  type MemoryLayer,
  type MemoryNodeDTO,
} from "./domain";

export type MemoryL3PoolKind = "bookmarks" | "learnings" | "plugins";

export interface MemoryTreeProjectHint {
  id: string;
  name: string;
  slug?: string;
}

export interface MemoryV2DomainGroup {
  domain: MemoryDomain;
  nodes: MemoryNodeDTO[];
}

export interface MemoryV2ProjectGroup {
  key: string;
  projectId: string | null;
  projectSlug: string;
  projectName: string;
  nodes: MemoryNodeDTO[];
}

export interface MemoryV2TreeSummary {
  totalActive: number;
  filteredTotal: number;
  l0Count: number;
  l0Max: number;
  l1Count: number;
  l2Count: number;
  l3Count: number;
  l3BookmarksCount: number;
  l3LearningsCount: number;
  l3PluginsCount: number;
  l0Nodes: MemoryNodeDTO[];
  l1Groups: MemoryV2DomainGroup[];
  l1DomainCounts: Record<MemoryDomain, number>;
  l2Groups: MemoryV2ProjectGroup[];
  l2ProjectCounts: Record<string, number>;
  l3Bookmarks: MemoryNodeDTO[];
  l3Learnings: MemoryNodeDTO[];
  l3Plugins: MemoryNodeDTO[];
  l3Nodes: MemoryNodeDTO[];
}

export interface BuildMemoryV2TreeOptions {
  layerFilter?: MemoryLayer | "all";
  domainFilter?: MemoryDomain | "all";
  projectFilter?: string | "all";
  poolKindFilter?: MemoryL3PoolKind | "all";
  query?: string;
  projects?: readonly MemoryTreeProjectHint[];
}

export function extractMemoryProjectSlugFromUri(uri: string): string | null {
  const m = /^brain:\/\/project\/([^/]+)/i.exec((uri ?? "").trim());
  return m ? m[1]!.toLowerCase() : null;
}

export function classifyMemoryL3PoolKind(node: Pick<MemoryNodeDTO, "uri" | "category" | "source" | "pluginId">): MemoryL3PoolKind {
  const uri = (node.uri ?? "").trim().toLowerCase();
  if (uri.startsWith("plugin://") || Boolean(node.pluginId)) {
    return "plugins";
  }
  if (
    uri.startsWith("brain://pool/bookmarks/") ||
    uri === "brain://pool/bookmarks" ||
    node.category === "bookmark" ||
    node.source === "bookmark"
  ) {
    return "bookmarks";
  }
  return "learnings";
}

export function extractMemoryNodeSlug(uri: string): string {
  const cleaned = (uri ?? "").trim().replace(/\/+$/, "");
  const idx = cleaned.lastIndexOf("/");
  return idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
}

export function slugifyMemorySegment(raw: string, fallback = "node"): string {
  const norm = (raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  return norm || fallback;
}

export function buildMemoryNodeUri(params: {
  layer: MemoryLayer;
  domain?: MemoryDomain | null;
  projectSlug?: string | null;
  poolKind?: "bookmarks" | "learnings";
  slug?: string;
  fallbackId?: string;
}): string {
  const seg = slugifyMemorySegment(
    params.slug || params.fallbackId || `node-${Date.now().toString(36)}`,
    "node",
  );
  switch (params.layer) {
    case "l0":
      return `brain://l0/constitution/${seg}`;
    case "l1": {
      const dom: MemoryDomain = params.domain ?? "general";
      return `brain://domain/${dom}/${seg}`;
    }
    case "l2": {
      const pSlug = slugifyMemorySegment(params.projectSlug || "default", "default");
      return `brain://project/${pSlug}/${seg}`;
    }
    case "l3":
    default: {
      const pool = params.poolKind === "bookmarks" ? "bookmarks" : "learnings";
      return `brain://pool/${pool}/${seg}`;
    }
  }
}

export function matchesMemorySearchQuery(node: MemoryNodeDTO, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  const terms = q.split(/\s+/).filter(Boolean);
  const haystack = [
    node.title,
    node.content,
    node.summary ?? "",
    node.uri,
    node.domain ?? "",
    node.category,
    node.source,
    ...node.tags,
  ]
    .join("\n")
    .toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

export function buildMemoryV2Tree(
  rawNodes: readonly MemoryNodeDTO[],
  opts?: BuildMemoryV2TreeOptions,
): MemoryV2TreeSummary {
  const activeNodes = rawNodes.filter((n) => n.isActive !== false && !n.supersededBy);
  const query = (opts?.query ?? "").trim();
  const layerFilter = opts?.layerFilter ?? "all";
  const domainFilter = opts?.domainFilter ?? "all";
  const projectFilter = opts?.projectFilter ?? "all";
  const poolKindFilter = opts?.poolKindFilter ?? "all";

  const projectById = new Map<string, MemoryTreeProjectHint>();
  const projectBySlug = new Map<string, MemoryTreeProjectHint>();
  for (const p of opts?.projects ?? []) {
    projectById.set(p.id, p);
    const s = (p.slug ?? slugifyMemorySegment(p.name, p.id)).toLowerCase();
    projectBySlug.set(s, p);
    projectBySlug.set(p.id.toLowerCase(), p);
  }

  const resolveProjectMeta = (
    node: MemoryNodeDTO,
  ): { key: string; projectId: string | null; projectSlug: string; projectName: string } => {
    const uriSlug = extractMemoryProjectSlugFromUri(node.uri);
    const byId = node.projectId ? projectById.get(node.projectId) : undefined;
    const bySlug = uriSlug ? projectBySlug.get(uriSlug) : undefined;
    const matched = byId ?? bySlug;
    if (matched) {
      const slug = (matched.slug ?? uriSlug ?? slugifyMemorySegment(matched.name, matched.id)).toLowerCase();
      return {
        key: matched.id,
        projectId: matched.id,
        projectSlug: slug,
        projectName: matched.name,
      };
    }
    const fallbackSlug = uriSlug || (node.projectId ? node.projectId.toLowerCase() : "default");
    return {
      key: node.projectId ?? fallbackSlug,
      projectId: node.projectId ?? null,
      projectSlug: fallbackSlug,
      projectName: fallbackSlug,
    };
  };

  // Global counts across all active nodes (before visual filters, for accurate capacity/badge counters)
  const l1DomainCounts = Object.fromEntries(
    MEMORY_DOMAINS.map((d) => [d, 0]),
  ) as Record<MemoryDomain, number>;
  const l2ProjectCounts: Record<string, number> = {};

  let l0Count = 0;
  let l1Count = 0;
  let l2Count = 0;
  let l3BookmarksCount = 0;
  let l3LearningsCount = 0;
  let l3PluginsCount = 0;

  for (const node of activeNodes) {
    if (node.layer === "l0") {
      l0Count += 1;
    } else if (node.layer === "l1") {
      l1Count += 1;
      const dom: MemoryDomain = node.domain ?? "general";
      l1DomainCounts[dom] = (l1DomainCounts[dom] ?? 0) + 1;
    } else if (node.layer === "l2") {
      l2Count += 1;
      const meta = resolveProjectMeta(node);
      l2ProjectCounts[meta.key] = (l2ProjectCounts[meta.key] ?? 0) + 1;
    } else {
      const kind = classifyMemoryL3PoolKind(node);
      if (kind === "bookmarks") l3BookmarksCount += 1;
      else if (kind === "plugins") l3PluginsCount += 1;
      else l3LearningsCount += 1;
    }
  }

  const l0Nodes: MemoryNodeDTO[] = [];
  const l1Map = new Map<MemoryDomain, MemoryNodeDTO[]>();
  const l2Map = new Map<string, MemoryV2ProjectGroup>();
  const l3Bookmarks: MemoryNodeDTO[] = [];
  const l3Learnings: MemoryNodeDTO[] = [];
  const l3Plugins: MemoryNodeDTO[] = [];

  for (const node of activeNodes) {
    if (layerFilter !== "all" && node.layer !== layerFilter) continue;
    if (query && !matchesMemorySearchQuery(node, query)) continue;

    if (node.layer === "l0") {
      l0Nodes.push(node);
    } else if (node.layer === "l1") {
      const dom: MemoryDomain = node.domain ?? "general";
      if (domainFilter !== "all" && dom !== domainFilter) continue;
      const list = l1Map.get(dom) ?? [];
      list.push(node);
      l1Map.set(dom, list);
    } else if (node.layer === "l2") {
      const meta = resolveProjectMeta(node);
      if (
        projectFilter !== "all" &&
        meta.key !== projectFilter &&
        meta.projectId !== projectFilter &&
        meta.projectSlug !== projectFilter.toLowerCase()
      ) {
        continue;
      }
      let grp = l2Map.get(meta.key);
      if (!grp) {
        grp = {
          key: meta.key,
          projectId: meta.projectId,
          projectSlug: meta.projectSlug,
          projectName: meta.projectName,
          nodes: [],
        };
        l2Map.set(meta.key, grp);
      }
      grp.nodes.push(node);
    } else {
      const kind = classifyMemoryL3PoolKind(node);
      if (poolKindFilter !== "all" && kind !== poolKindFilter) continue;
      if (kind === "bookmarks") l3Bookmarks.push(node);
      else if (kind === "plugins") l3Plugins.push(node);
      else l3Learnings.push(node);
    }
  }

  l0Nodes.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));

  const l1Groups: MemoryV2DomainGroup[] = [];
  for (const dom of MEMORY_DOMAINS) {
    const nodes = l1Map.get(dom);
    if (nodes && nodes.length > 0) {
      nodes.sort((a, b) => b.hitCount - a.hitCount || b.updatedAt - a.updatedAt);
      l1Groups.push({ domain: dom, nodes });
    }
  }

  const l2Groups = Array.from(l2Map.values()).sort((a, b) =>
    a.projectName.localeCompare(b.projectName),
  );
  for (const grp of l2Groups) {
    grp.nodes.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  const sortL3 = (a: MemoryNodeDTO, b: MemoryNodeDTO) =>
    b.hitCount - a.hitCount || b.updatedAt - a.updatedAt;
  l3Bookmarks.sort(sortL3);
  l3Learnings.sort(sortL3);
  l3Plugins.sort(sortL3);

  const l3Nodes = [...l3Learnings, ...l3Bookmarks, ...l3Plugins];
  const filteredL1 = l1Groups.reduce((acc, g) => acc + g.nodes.length, 0);
  const filteredL2 = l2Groups.reduce((acc, g) => acc + g.nodes.length, 0);

  return {
    totalActive: activeNodes.length,
    filteredTotal: l0Nodes.length + filteredL1 + filteredL2 + l3Nodes.length,
    l0Count,
    l0Max: MEMORY_L0_MAX_ITEMS,
    l1Count,
    l2Count,
    l3Count: l3BookmarksCount + l3LearningsCount + l3PluginsCount,
    l3BookmarksCount,
    l3LearningsCount,
    l3PluginsCount,
    l0Nodes,
    l1Groups,
    l1DomainCounts,
    l2Groups,
    l2ProjectCounts,
    l3Bookmarks,
    l3Learnings,
    l3Plugins,
    l3Nodes,
  };
}
