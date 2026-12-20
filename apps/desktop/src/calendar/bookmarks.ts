/**
 * Calendar「收藏区」bookmark model — mirrors the daemon `bookmark.*` RPC contract:
 * `BookmarkItem { id, title, category, url?, author?, summary, tags?, createdAt, updatedAt }`.
 */

export interface BookmarkItem {
  id: string;
  title: string;
  category: string;
  url?: string;
  author?: string;
  summary: string;
  tags?: string[];
  createdAt: number;
  updatedAt: number;
}

export type BookmarkDraft = Pick<BookmarkItem, "title" | "category" | "summary"> &
  Partial<Pick<BookmarkItem, "url" | "author" | "tags">>;

export const BOOKMARK_PRESET_CATEGORIES: readonly string[] = [
  "Prompt",
  "AI设计",
  "生图Skill",
  "视频工作流",
  "Agent架构",
] as const;

export const BOOKMARK_CATEGORY_ALL = "__all__";

function cleanStr(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

export function normalizeTags(raw: unknown): string[] | undefined {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(/[,，#\s]+/)
      : [];
  const seen = new Set<string>();
  for (const t of list) {
    const s = typeof t === "string" ? t.trim() : "";
    if (s) seen.add(s);
  }
  return seen.size > 0 ? [...seen] : undefined;
}

/** Normalizes untrusted daemon / storage payloads; drops entries without an id or title. */
export function normalizeBookmark(raw: unknown): BookmarkItem | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = cleanStr(r.id);
  const title = cleanStr(r.title);
  if (!id || !title) return null;
  const now = Date.now();
  const createdAt = typeof r.createdAt === "number" && Number.isFinite(r.createdAt) ? r.createdAt : now;
  const updatedAt = typeof r.updatedAt === "number" && Number.isFinite(r.updatedAt) ? r.updatedAt : createdAt;
  const url = cleanStr(r.url);
  const author = cleanStr(r.author);
  const tags = normalizeTags(r.tags);
  return {
    id,
    title,
    category: cleanStr(r.category) ?? "未分类",
    summary: typeof r.summary === "string" ? r.summary : "",
    createdAt,
    updatedAt,
    ...(url ? { url } : {}),
    ...(author ? { author } : {}),
    ...(tags ? { tags } : {}),
  };
}

export function normalizeBookmarkList(raw: unknown): BookmarkItem[] {
  if (!Array.isArray(raw)) return [];
  const out: BookmarkItem[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const b = normalizeBookmark(item);
    if (b && !seen.has(b.id)) {
      seen.add(b.id);
      out.push(b);
    }
  }
  return sortBookmarks(out);
}

export function sortBookmarks(list: readonly BookmarkItem[]): BookmarkItem[] {
  return [...list].sort((a, b) => b.createdAt - a.createdAt || a.title.localeCompare(b.title));
}

/** Preset categories first, then any custom categories present in the list. */
export function bookmarkCategories(list: readonly BookmarkItem[]): string[] {
  const extra = new Set<string>();
  for (const b of list) if (!BOOKMARK_PRESET_CATEGORIES.includes(b.category)) extra.add(b.category);
  return [...BOOKMARK_PRESET_CATEGORIES, ...[...extra].sort()];
}

/** Category + case-insensitive keyword filter across title / summary / author / tags / url. */
export function filterBookmarks(
  list: readonly BookmarkItem[],
  opts: { category?: string | null; query?: string | null },
): BookmarkItem[] {
  const cat = opts.category && opts.category !== BOOKMARK_CATEGORY_ALL ? opts.category : null;
  const terms = (opts.query ?? "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  return list.filter((b) => {
    if (cat && b.category !== cat) return false;
    if (terms.length === 0) return true;
    const hay = [b.title, b.summary, b.author ?? "", b.url ?? "", b.category, ...(b.tags ?? [])]
      .join("\n")
      .toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
}

/** Web URLs (`http(s)://`, `mailto:`) and local file URLs / absolute paths (`file:///`, `C:\...`, `/...`) are openable. */
export function isOpenableUrl(url: string | undefined): url is string {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (/^(?:https?:\/\/\S+|mailto:\S+)$/i.test(trimmed)) return true;
  if (/^file:\/\/.+/i.test(trimmed)) return true;
  if (/^[A-Za-z]:[\\/].+/.test(trimmed)) return true;
  if (/^\/[^/\s].*/.test(trimmed)) return true;
  return false;
}

export function formatBookmarkDate(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** `RPC method not found` (old daemon) or no daemon at all → bookmarks run in local mode. */
export function isRpcUnsupportedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /method not found|-32601|METHOD_NOT_FOUND|not connected/i.test(msg);
}

export function createDemoBookmarks(now = Date.now()): BookmarkItem[] {
  const day = 86_400_000;
  return [
    {
      id: "bm-demo-1",
      title: "结构化 System Prompt 的分层写法",
      category: "Prompt",
      url: "https://docs.anthropic.com/",
      author: "Anthropic Docs",
      summary: "角色 → 目标 → 约束 → 输出格式四段式；把易变信息放在末尾，稳定前缀利于缓存命中。",
      tags: ["system-prompt", "caching"],
      createdAt: now - 1 * day,
      updatedAt: now - 1 * day,
    },
    {
      id: "bm-demo-2",
      title: "多 Agent 两层编排：总控 + Worker",
      category: "Agent架构",
      summary: "总控只做规划与验收，Worker 在隔离 Worktree 施工；用清单卡同步进度，避免中间层上下文膨胀。",
      tags: ["orchestration", "worktree"],
      createdAt: now - 3 * day,
      updatedAt: now - 3 * day,
    },
    {
      id: "bm-demo-3",
      title: "商务配色 CMF 与瑞士编辑风网格",
      category: "AI设计",
      url: "https://example.com/swiss-grid",
      summary: "低饱和主色 + 单一高亮信号色；12 栏网格、强对齐与克制留白。",
      createdAt: now - 6 * day,
      updatedAt: now - 6 * day,
    },
  ];
}
