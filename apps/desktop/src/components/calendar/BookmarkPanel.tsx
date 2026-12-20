/**
 * Calendar「收藏区」: category filter + keyword search, expandable summary cards with
 * clickable source links, and inline add / edit / delete (bookmark.* RPC, local fallback).
 */
import { computed, signal, Text, View } from "nsh";
import type { AnnaStore } from "../../client/annaClient";
import {
  BOOKMARK_CATEGORY_ALL,
  BOOKMARK_PRESET_CATEGORIES,
  bookmarkCategories,
  filterBookmarks,
  formatBookmarkDate,
  isOpenableUrl,
  type BookmarkItem,
} from "../../calendar/bookmarks";
import { t, type NoParamTranslationKey } from "../../i18n";
import { HOVER_TRANSITION } from "../../theme/motion";
import { calendarTint, CALENDAR_SWATCH_PALETTES, FONT_MONO, FONT_SANS, fs, lh, resolveCalendarColor } from "../../theme/nord";
import { SolarIcon } from "../Icons";
import {
  dispatchMarkdownLinkAction,
  isLocalFileReference,
  MarkdownMessage,
  openExternalWebUrl,
  resolveMarkdownLinkAction,
  type MarkdownLinkClickAction,
} from "../MarkdownMessage";
import { Chip, Field, IconButton, Notice, TextButton, type PaletteFn } from "./calendarUi";

/**
 * Opens a bookmark's target URL using the exact same routing contract as `MarkdownMessage`:
 * - `file:///` or local absolute path:
 *   - Plugin-associated files (e.g. `.amf`) -> RightPane associated plugin (`tryOpenFileWithPlugin`)
 *   - Markdown / code / plain-text -> RightPane file previewer (`openLocalFilePreview`)
 *   - Images -> `ImageLightbox`; local HTML -> default browser; videos / other files -> `openLocalFilePath`
 * - `http://`, `https://`, `mailto:` -> system browser (`openExternalWebUrl`)
 */
export function openBookmarkTarget(
  rawUrl: string,
  store: Pick<
    AnnaStore,
    | "hasPluginFileAssociation"
    | "tryOpenFileWithPlugin"
    | "openLocalFilePreview"
    | "openLocalFilePath"
    | "openLocalImageLightbox"
  >,
  externalOpener: (url: string) => Promise<boolean> = openExternalWebUrl,
): MarkdownLinkClickAction {
  const trimmed = rawUrl.trim();
  if (!isOpenableUrl(trimmed)) return { kind: "none" };
  const action = resolveMarkdownLinkAction(trimmed, undefined, {
    isPluginAssociated: (p) => store.hasPluginFileAssociation(p),
  });
  return dispatchMarkdownLinkAction(action, {
    openImage: (path, label, preferredSrc) =>
      store.openLocalImageLightbox(path, label, preferredSrc),
    openVideo: (path) => store.openLocalFilePath(path, "open"),
    openHtmlInBrowser: (path) => store.openLocalFilePath(path, "browser"),
    openPluginFile: (path) => store.tryOpenFileWithPlugin(path),
    openRightPane: (path, options) => store.openLocalFilePreview(path, options),
    openLocalFile: (path) => store.openLocalFilePath(path),
    openExternalUrl: (targetUrl) => externalOpener(targetUrl),
  });
}

/** Stable category accent drawn from the Executive CMF card. */
function categoryColor(category: string): string {
  const colors = CALENDAR_SWATCH_PALETTES[0]!.colors;
  let h = 0;
  for (const ch of category) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return colors[(h % (colors.length - 1)) + 1]!.hex;
}

export function BookmarkPanel(props: { store: AnnaStore; palette: PaletteFn }) {
  const { store } = props;
  const p = props.palette;
  const loc = () => store.locale();
  const label = (key: NoParamTranslationKey) => t(loc(), key);

  const query = signal("");
  const category = signal<string>(BOOKMARK_CATEGORY_ALL);
  const expanded = signal<ReadonlySet<string>>(new Set());
  const confirmDeleteId = signal<string | null>(null);

  // Form state (null = closed, "" = new, id = editing)
  const formMode = signal<string | null>(null);
  const fTitle = signal("");
  const fCategory = signal<string>(BOOKMARK_PRESET_CATEGORIES[0]!);
  const fCustomCategory = signal("");
  const fUrl = signal("");
  const fAuthor = signal("");
  const fSummary = signal("");
  const fTags = signal("");

  void store.loadBookmarks();

  const categories = computed(() => bookmarkCategories(store.bookmarks()));
  const countFor = (cat: string) =>
    cat === BOOKMARK_CATEGORY_ALL ? store.bookmarks().length : store.bookmarks().filter((b) => b.category === cat).length;
  const visible = computed(() => filterBookmarks(store.bookmarks(), { category: category(), query: query() }));

  const openForm = (item?: BookmarkItem) => {
    confirmDeleteId.set(null);
    formMode.set(item ? item.id : "");
    fTitle.set(item?.title ?? "");
    const isPreset = item ? BOOKMARK_PRESET_CATEGORIES.includes(item.category) : true;
    fCategory.set(item && isPreset ? item.category : category() !== BOOKMARK_CATEGORY_ALL ? category() : BOOKMARK_PRESET_CATEGORIES[0]!);
    fCustomCategory.set(item && !isPreset ? item.category : "");
    fUrl.set(item?.url ?? "");
    fAuthor.set(item?.author ?? "");
    fSummary.set(item?.summary ?? "");
    fTags.set((item?.tags ?? []).join(", "));
  };

  const closeForm = () => formMode.set(null);

  const canSubmit = () => fTitle().trim().length > 0;

  const submit = () => {
    if (!canSubmit()) return;
    const draft = {
      title: fTitle().trim(),
      category: fCustomCategory().trim() || fCategory(),
      url: fUrl().trim(),
      author: fAuthor().trim(),
      summary: fSummary().trim(),
      tags: fTags()
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean),
    };
    const mode = formMode();
    if (mode) void store.updateBookmark(mode, draft);
    else void store.addBookmark(draft);
    closeForm();
  };

  const toggleExpanded = (id: string) => {
    const next = new Set(expanded());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    expanded.set(next);
  };

  const noticeKey = (): NoParamTranslationKey | null => {
    const n = store.calendarNotice();
    if (n === "bookmarkLocal") return "calendar.noticeBookmarkLocal";
    if (n === "bookmarkSyncFailed") return "calendar.noticeBookmarkSync";
    return null;
  };

  return (
    <View testID="calendar-bookmarks" style={{ gap: 10 }}>
      {/* Toolbar: search + add */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Field
          palette={p}
          testID="bookmark-search-input"
          value={query}
          onChange={(v) => query.set(v)}
          placeholder={label("calendar.bmSearchPlaceholder")}
          grow
        />
        <TextButton
          palette={p}
          testID="bookmark-add-btn"
          variant="primary"
          icon="plus"
          label={label("calendar.bmAdd")}
          onPress={() => (formMode() === "" ? closeForm() : openForm())}
        />
      </View>

      {/* Category filter */}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
        <Chip
          palette={p}
          testID="bookmark-cat-all"
          label={label("calendar.bmAll")}
          trailing={String(countFor(BOOKMARK_CATEGORY_ALL))}
          active={() => category() === BOOKMARK_CATEGORY_ALL}
          onPress={() => category.set(BOOKMARK_CATEGORY_ALL)}
        />
        <Each of={categories()} key={(c) => c}>
          {(cat) => (
            <Chip
              palette={p}
              testID={`bookmark-cat-${cat()}`}
              label={cat()}
              color={resolveCalendarColor(categoryColor(cat()), p().mode)}
              trailing={String(countFor(cat()))}
              active={() => category() === cat()}
              onPress={() => category.set(category() === cat() ? BOOKMARK_CATEGORY_ALL : cat())}
            />
          )}
        </Each>
      </View>

      <If when={noticeKey()}>
        {(key) => (
          <Notice
            palette={p}
            tone="warn"
            testID="bookmark-backend-notice"
            lines={() => [label(key())]}
            dismissLabel={label("calendar.dismiss")}
            onDismiss={() => store.calendarNotice.set(null)}
          />
        )}
      </If>

      {/* Add / edit form */}
      <If when={formMode() !== null}>
        <View
          testID="bookmark-form"
          style={{ gap: 7, padding: 10, borderRadius: p().radius.md, backgroundColor: p().bgElevated }}
        >
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "700", color: p().textPrimary }}>
            {formMode() ? label("calendar.bmEditTitle") : label("calendar.bmAdd")}
          </Text>
          <Field palette={p} testID="bookmark-form-title" value={fTitle} onChange={(v) => fTitle.set(v)} placeholder={label("calendar.bmTitle")} />
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 5 }}>
            <Each of={BOOKMARK_PRESET_CATEGORIES} key={(c) => c}>
              {(cat) => (
                <Chip
                  palette={p}
                  testID={`bookmark-form-cat-${cat()}`}
                  label={cat()}
                  active={() => fCustomCategory().trim() === "" && fCategory() === cat()}
                  onPress={() => {
                    fCategory.set(cat());
                    fCustomCategory.set("");
                  }}
                />
              )}
            </Each>
            <Field
              palette={p}
              testID="bookmark-form-custom-category"
              value={fCustomCategory}
              onChange={(v) => fCustomCategory.set(v)}
              placeholder={label("calendar.bmCustomCategory")}
              grow
            />
          </View>
          <Field palette={p} testID="bookmark-form-url" value={fUrl} onChange={(v) => fUrl.set(v)} placeholder={label("calendar.bmUrl")} mono />
          <Field palette={p} testID="bookmark-form-author" value={fAuthor} onChange={(v) => fAuthor.set(v)} placeholder={label("calendar.bmAuthor")} />
          <Field
            palette={p}
            testID="bookmark-form-summary"
            value={fSummary}
            onChange={(v) => fSummary.set(v)}
            placeholder={label("calendar.bmSummary")}
            multiline
          />
          <Field palette={p} testID="bookmark-form-tags" value={fTags} onChange={(v) => fTags.set(v)} placeholder={label("calendar.bmTags")} />
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 6 }}>
            <TextButton palette={p} testID="bookmark-form-cancel" label={label("calendar.cancel")} onPress={closeForm} />
            <TextButton
              palette={p}
              testID="bookmark-form-save"
              variant="primary"
              icon="check"
              label={label("calendar.save")}
              disabled={!canSubmit()}
              onPress={submit}
            />
          </View>
        </View>
      </If>

      {/* List */}
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "700", color: p().textMuted }}>
          {label("calendar.sectionBookmarks")}
        </Text>
        <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: p().textFaint }}>
          {store.bookmarksLoading() ? label("calendar.bmLoading") : t(loc(), "calendar.bmCount", { count: visible().length })}
        </Text>
      </View>

      <If
        when={visible().length > 0}
        else={
          <View style={{ paddingVertical: 16, alignItems: "center" }}>
            <Text testID="bookmark-empty" style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: p().textMuted, textAlign: "center" }}>
              {store.bookmarks().length === 0 ? label("calendar.bmEmpty") : label("calendar.bmNoMatch")}
            </Text>
          </View>
        }
      >
        <View style={{ gap: 6 }}>
          <Each of={visible()} key={(b) => b.id}>
            {(itemAcc) => {
              const b = () => itemAcc();
              const isOpen = () => expanded().has(b().id);
              const catColor = () => resolveCalendarColor(categoryColor(b().category), p().mode);
              const hasLongSummary = () => b().summary.length > 60 || b().summary.includes("\n");
              return (
                <View
                  testID={`bookmark-item-${b().id}`}
                  selectable
                  hoverStyle={{ backgroundColor: p().bgHover }}
                  style={{
                    ...HOVER_TRANSITION,
                    gap: 5,
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    borderRadius: p().radius.md,
                    backgroundColor: p().bgSurface,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
                    <Text
                      testID={`bookmark-title-${b().id}`}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        fontFamily: FONT_SANS,
                        fontSize: fs(13),
                        fontWeight: "700",
                        lineHeight: lh(18),
                        color: p().textPrimary,
                        userSelect: "text",
                      }}
                    >
                      {b().title}
                    </Text>
                    <View
                      role="button"
                      testID={`bookmark-edit-${b().id}`}
                      onPress={() => openForm(b())}
                      hoverStyle={{ backgroundColor: p().bgActive }}
                      style={{
                        ...HOVER_TRANSITION,
                        height: 22,
                        paddingHorizontal: 6,
                        justifyContent: "center",
                        borderRadius: p().radius.sm,
                        cursor: "pointer",
                      }}
                    >
                      <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: p().textSecondary, userSelect: "none" }}>
                        {label("calendar.edit")}
                      </Text>
                    </View>
                    <IconButton
                      palette={p}
                      icon="trash"
                      size={22}
                      testID={`bookmark-delete-${b().id}`}
                      tooltip={confirmDeleteId() === b().id ? label("calendar.deleteConfirm") : label("calendar.delete")}
                      color={confirmDeleteId() === b().id ? p().red : undefined}
                      onPress={() => {
                        if (confirmDeleteId() === b().id) {
                          confirmDeleteId.set(null);
                          void store.deleteBookmark(b().id);
                        } else {
                          confirmDeleteId.set(b().id);
                        }
                      }}
                    />
                  </View>

                  <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(10),
                        fontWeight: "700",
                        color: catColor(),
                        backgroundColor: calendarTint(catColor(), 0.16),
                        paddingHorizontal: 6,
                        paddingVertical: 1,
                        borderRadius: p().radius.sm,
                        userSelect: "none",
                      }}
                    >
                      {b().category}
                    </Text>
                    <If when={b().author}>
                      {(author) => (
                        <Text
                          testID={`bookmark-author-${b().id}`}
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(11),
                            color: p().textMuted,
                            numberOfLines: 1,
                            userSelect: "text",
                          }}
                        >
                          {author()}
                        </Text>
                      )}
                    </If>
                    <View style={{ flex: 1 }} />
                    <Text
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(10),
                        color: p().textFaint,
                        fontVariant: ["tabular-nums"],
                        userSelect: "none",
                      }}
                    >
                      {formatBookmarkDate(b().createdAt)}
                    </Text>
                  </View>

                  <If when={b().url}>
                    {(url) => {
                      const canOpen = () => isOpenableUrl(url());
                      const isLocal = () => isLocalFileReference(url());
                      return (
                        <View
                          role={canOpen() ? "link" : undefined}
                          testID={`bookmark-link-${b().id}`}
                          tooltip={canOpen() ? label("calendar.bmOpen") : undefined}
                          onPress={() => {
                            if (canOpen()) openBookmarkTarget(url(), store);
                          }}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 4,
                            cursor: canOpen() ? "pointer" : "default",
                          }}
                        >
                          <SolarIcon name={isLocal() ? "file-text" : "external-link"} size={11} color={p().accentText} />
                          <Text
                            testID={`bookmark-url-text-${b().id}`}
                            style={{
                              flex: 1,
                              minWidth: 0,
                              fontFamily: FONT_MONO,
                              fontSize: fs(11),
                              color: p().accentText,
                              textDecorationLine: canOpen() ? "underline" : "none",
                              numberOfLines: 1,
                              textOverflow: "ellipsis",
                              userSelect: "text",
                            }}
                          >
                            {url()}
                          </Text>
                        </View>
                      );
                    }}
                  </If>

                  <If when={b().summary}>
                    <If
                      when={isOpen()}
                      else={
                        <Text
                          testID={`bookmark-summary-${b().id}`}
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(12),
                            lineHeight: lh(18),
                            color: p().textBody,
                            numberOfLines: 2,
                            textOverflow: "ellipsis",
                            userSelect: "text",
                          }}
                        >
                          {b().summary}
                        </Text>
                      }
                    >
                      <View testID={`bookmark-summary-${b().id}`} selectable style={{ minWidth: 0 }}>
                        <MarkdownMessage
                          markdown={() => b().summary}
                          store={store}
                          palette={p}
                          themeMode={() => p().mode}
                          locale={loc}
                          surface="compact"
                        />
                      </View>
                    </If>
                  </If>

                  <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 4 }}>
                    <Each of={b().tags ?? []} key={(tg) => tg}>
                      {(tg) => (
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(10),
                            color: p().textMuted,
                            backgroundColor: p().bgHeader,
                            paddingHorizontal: 5,
                            paddingVertical: 1,
                            borderRadius: p().radius.sm,
                            userSelect: "none",
                          }}
                        >
                          {`#${tg()}`}
                        </Text>
                      )}
                    </Each>
                    <View style={{ flex: 1 }} />
                    <If when={hasLongSummary()}>
                      <View
                        role="button"
                        testID={`bookmark-toggle-${b().id}`}
                        onPress={() => toggleExpanded(b().id)}
                        hoverStyle={{ opacity: 0.8 }}
                        style={{ flexDirection: "row", alignItems: "center", gap: 2, cursor: "pointer" }}
                      >
                        <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: p().accentText, userSelect: "none" }}>
                          {isOpen() ? label("calendar.bmCollapse") : label("calendar.bmExpand")}
                        </Text>
                        <View style={{ rotate: isOpen() ? "180deg" : "0deg" }}>
                          <SolarIcon name="chevron-down" size={11} color={p().accentText} />
                        </View>
                      </View>
                    </If>
                  </View>
                </View>
              );
            }}
          </Each>
        </View>
      </If>
    </View>
  );
}
