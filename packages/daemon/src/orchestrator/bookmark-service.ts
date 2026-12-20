import { AnnaRpcError, JSON_RPC_ERRORS, type BookmarkItem } from "@anna/shared";
import type { EventJournal } from "../db/event-journal.ts";
import type { BookmarkInput, BookmarkPatch, BookmarkRepo } from "../db/repos/bookmark.repo.ts";

/**
 * Calendar 「收藏区」 mutations shared by the JSON-RPC surface (`bookmark.*`) and the ANNA global MCP
 * tool (`anna_manage_bookmarks`). Every mutation broadcasts the full list as `bookmark.updated`.
 */
export class BookmarkService {
  constructor(private readonly deps: { bookmarks: BookmarkRepo; journal: EventJournal }) {}

  public list(category?: string): BookmarkItem[] {
    return this.deps.bookmarks.list(category);
  }

  public add(input: BookmarkInput): { bookmark: BookmarkItem; bookmarks: BookmarkItem[] } {
    const bookmark = this.deps.bookmarks.add(input);
    return { bookmark, bookmarks: this.broadcast() };
  }

  public update(bookmarkId: string, patch: BookmarkPatch): { bookmark: BookmarkItem; bookmarks: BookmarkItem[] } {
    const bookmark = this.deps.bookmarks.update(bookmarkId, patch);
    if (!bookmark) throw notFound(bookmarkId);
    return { bookmark, bookmarks: this.broadcast() };
  }

  public delete(bookmarkId: string): { deleted: true; bookmarkId: string; bookmarks: BookmarkItem[] } {
    if (!this.deps.bookmarks.delete(bookmarkId)) throw notFound(bookmarkId);
    return { deleted: true, bookmarkId, bookmarks: this.broadcast() };
  }

  private broadcast(): BookmarkItem[] {
    const bookmarks = this.deps.bookmarks.list();
    this.deps.journal.append({ type: "bookmark.updated", payload: { bookmarks } });
    return bookmarks;
  }
}

function notFound(bookmarkId: string): AnnaRpcError {
  return new AnnaRpcError("NOT_FOUND", `Bookmark not found: ${bookmarkId}`, JSON_RPC_ERRORS.NOT_FOUND);
}
