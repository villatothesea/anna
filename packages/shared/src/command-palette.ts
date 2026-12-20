/**
 * Wave 3 O-P1-3: Global `Ctrl+K` Command Palette Search Engine.
 * Reuses `zh-pinyin.ts` (zero deps, QuickJS + Bun compatible) to search across:
 * Projects, Workers, historical `C-xxx` Task Cards, Files, and Quick Actions.
 */
import { compareZhCnBase, extractZhPinyinInitials } from "./zh-pinyin";

export type CommandPaletteItemKind = "project" | "worker" | "card" | "file" | "action";

export interface CommandPaletteItem {
  id: string;
  kind: CommandPaletteItemKind;
  title: string;
  subtitle?: string;
  badge?: string;
  keywords?: string[];
  projectId?: string;
  subAgentId?: string;
  cardCode?: string;
  filePath?: string;
  actionId?: string;
}

export interface CommandPaletteMatch {
  item: CommandPaletteItem;
  score: number;
}

function isSubsequence(needle: string, haystack: string): boolean {
  if (!needle) return true;
  let ni = 0;
  for (let hi = 0; hi < haystack.length && ni < needle.length; hi += 1) {
    if (haystack[hi] === needle[ni]) ni += 1;
  }
  return ni === needle.length;
}

/**
 * Ranks command palette items by exact code/title match, prefix match, substring match,
 * zh-CN pinyin initials match, and subsequence match.
 */
export function searchCommandPalette(
  items: readonly CommandPaletteItem[],
  rawQuery: string,
  limit = 24,
): CommandPaletteMatch[] {
  const q = rawQuery.trim().toLowerCase();
  const capped = Math.max(1, Math.min(100, limit));
  if (!q) {
    return items.slice(0, capped).map((item, idx) => ({ item, score: 1000 - idx }));
  }

  const qCompact = q.replace(/\s+/g, "");
  const matches: CommandPaletteMatch[] = [];

  for (const item of items) {
    const titleLower = item.title.toLowerCase();
    const subtitleLower = (item.subtitle ?? "").toLowerCase();
    const badgeLower = (item.badge ?? "").toLowerCase();
    const cardLower = (item.cardCode ?? "").toLowerCase();
    const keywordsLower = (item.keywords ?? []).join(" ").toLowerCase();
    const combined = `${titleLower} ${cardLower} ${badgeLower} ${subtitleLower} ${keywordsLower}`;

    let score = 0;
    if (cardLower && cardLower === q) {
      score = 1200;
    } else if (titleLower === q) {
      score = 1100;
    } else if (cardLower && cardLower.startsWith(q)) {
      score = 980;
    } else if (titleLower.startsWith(q)) {
      score = 920;
    } else if (titleLower.includes(q)) {
      score = 800;
    } else if (combined.includes(q)) {
      score = 680;
    } else {
      const initials = extractZhPinyinInitials(`${item.title} ${item.subtitle ?? ""}`);
      if (initials.startsWith(qCompact)) {
        score = 760;
      } else if (initials.includes(qCompact)) {
        score = 640;
      } else if (qCompact.length >= 2 && isSubsequence(qCompact, initials)) {
        score = 520;
      } else if (qCompact.length >= 2 && isSubsequence(qCompact, combined.replace(/\s+/g, ""))) {
        score = 440;
      }
    }

    if (score > 0) {
      matches.push({ item, score });
    }
  }

  matches.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return compareZhCnBase(a.item.title, b.item.title);
  });

  return matches.slice(0, capped);
}
