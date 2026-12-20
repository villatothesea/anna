/**
 * External theme token JSON loader, built-in exporter, and live file watcher for `annad`.
 *
 * Responsibilities:
 * 1. Initialize `~/.anna/themes/` on boot by exporting readable v1 reference JSON files for all
 *    built-in themes (`forest.json`, `ocean.json`, ...) and `accents.json` (never overwriting
 *    user-edited files).
 * 2. Scan and validate `~/.anna/themes/*.json` via `@anna/shared` parsers; invalid JSON or bad color
 *    tokens never throw or blank the UI — they safely fall back to built-in tokens and surface a
 *    structured `ThemeLoadErrorDTO` entry.
 * 3. Watch `~/.anna/themes/` (non-persistent, debounced) and broadcast transient `theme.catalogUpdated`
 *    events whenever users save edits or add/remove custom `.json` theme files.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { join, resolve } from "node:path";
import {
  ACCENTS_THEME_FILE_NAME,
  BUILTIN_ACCENT_THEMES,
  BUILTIN_SURFACE_THEMES,
  buildAccentsFileJson,
  buildSurfaceThemeFileJson,
  createDefaultThemeCatalog,
  mergeThemeCatalog,
  parseThemeTokenFile,
  type AccentThemeMeta,
  type SurfaceThemeMeta,
  type ThemeCatalogSnapshotDTO,
  type ThemeLoadErrorDTO,
} from "@anna/shared";
import type { EventJournal } from "../db/event-journal.ts";

const MAX_THEME_FILE_BYTES = 512 * 1024;
const DEFAULT_WATCH_DEBOUNCE_MS = 120;

export interface ThemeServiceDeps {
  themesDir: string;
  journal: EventJournal;
  debounceMs?: number;
}

export class ThemeService {
  public readonly themesDir: string;
  private readonly journal: EventJournal;
  private readonly debounceMs: number;
  private snapshot: ThemeCatalogSnapshotDTO;
  private revision = 0;
  private lastFingerprint = "";
  private watcher: FSWatcher | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(deps: ThemeServiceDeps) {
    this.themesDir = resolve(deps.themesDir);
    this.journal = deps.journal;
    this.debounceMs = Math.max(20, deps.debounceMs ?? DEFAULT_WATCH_DEBOUNCE_MS);
    this.snapshot = createDefaultThemeCatalog(this.themesDir);
  }

  /**
   * Ensures `~/.anna/themes/` exists and seeds missing built-in reference JSON files.
   * Existing files are strictly preserved so user edits are never overwritten.
   */
  public ensureBuiltinThemesExported(): { exportedFiles: string[] } {
    mkdirSync(this.themesDir, { recursive: true });
    const exportedFiles: string[] = [];

    for (const surface of BUILTIN_SURFACE_THEMES) {
      const filePath = join(this.themesDir, `${surface.id}.json`);
      if (!existsSync(filePath)) {
        const json = `${JSON.stringify(buildSurfaceThemeFileJson(surface), null, 2)}\n`;
        writeFileSync(filePath, json, "utf8");
        exportedFiles.push(filePath);
      }
    }

    const accentsPath = join(this.themesDir, ACCENTS_THEME_FILE_NAME);
    if (!existsSync(accentsPath)) {
      const json = `${JSON.stringify(buildAccentsFileJson(BUILTIN_ACCENT_THEMES), null, 2)}\n`;
      writeFileSync(accentsPath, json, "utf8");
      exportedFiles.push(accentsPath);
    }

    return { exportedFiles };
  }

  /** Initializes directory, exports missing built-ins, and loads initial catalog synchronously. */
  public initialize(): ThemeCatalogSnapshotDTO {
    try {
      this.ensureBuiltinThemesExported();
    } catch {
      // Fall back gracefully if themesDir is temporarily unwritable
    }
    return this.reload({ broadcast: false });
  }

  /** Returns the latest cached theme catalog snapshot (lazily initialized if needed). */
  public getSnapshot(): ThemeCatalogSnapshotDTO {
    if (this.revision === 0) {
      return this.initialize();
    }
    return this.snapshot;
  }

  /** Scans `~/.anna/themes/*.json`, validates every file, and optionally broadcasts `theme.catalogUpdated`. */
  public reload(options?: { broadcast?: boolean; forceBroadcast?: boolean }): ThemeCatalogSnapshotDTO {
    const externalSurfaces: SurfaceThemeMeta[] = [];
    const externalAccents: AccentThemeMeta[] = [];
    const errors: ThemeLoadErrorDTO[] = [];

    if (existsSync(this.themesDir)) {
      let entries: string[] = [];
      try {
        entries = readdirSync(this.themesDir)
          .filter((name) => !name.startsWith(".") && name.toLowerCase().endsWith(".json"))
          .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
      } catch (err) {
        errors.push({
          fileName: ".",
          filePath: this.themesDir,
          message: err instanceof Error ? err.message : String(err),
        });
      }

      for (const fileName of entries) {
        const filePath = join(this.themesDir, fileName);
        try {
          const st = statSync(filePath);
          if (!st.isFile()) continue;
          if (st.size > MAX_THEME_FILE_BYTES) {
            errors.push({
              fileName,
              filePath,
              message: `Theme file exceeds ${Math.round(MAX_THEME_FILE_BYTES / 1024)} KiB size limit`,
            });
            continue;
          }
          const rawText = readFileSync(filePath, "utf8");
          const parsed = parseThemeTokenFile(rawText, fileName, filePath);
          if (!parsed.ok) {
            errors.push(parsed.error);
            continue;
          }
          if (parsed.kind === "accents") {
            externalAccents.push(...parsed.accents);
          } else {
            externalSurfaces.push(parsed.theme);
          }
        } catch (err) {
          errors.push({
            fileName,
            filePath,
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    const nextFingerprint = JSON.stringify({
      surfaces: externalSurfaces,
      accents: externalAccents,
      errors,
    });
    const changed = nextFingerprint !== this.lastFingerprint;
    this.lastFingerprint = nextFingerprint;
    this.revision += 1;

    this.snapshot = mergeThemeCatalog({
      themesDir: this.themesDir,
      externalSurfaces,
      externalAccents,
      errors,
      revision: this.revision,
    });

    const shouldBroadcast =
      options?.forceBroadcast === true || (options?.broadcast !== false && changed);
    if (shouldBroadcast) {
      this.journal.emitTransient({
        type: "theme.catalogUpdated",
        payload: this.snapshot,
      });
    }

    return this.snapshot;
  }

  /** Starts watching `~/.anna/themes/` for live JSON edits (non-persistent; safely closes on `stop()`). */
  public startWatching(): void {
    if (this.watcher) return;
    try {
      mkdirSync(this.themesDir, { recursive: true });
      const watcher = watch(this.themesDir, { persistent: false }, (_eventType, filename) => {
        const name = typeof filename === "string" ? filename : "";
        if (name && !name.toLowerCase().endsWith(".json")) return;
        this.scheduleReload();
      });
      watcher.on("error", () => {
        // Ignore transient OS filesystem watch glitches; manual reload always works.
      });
      this.watcher = watcher;
    } catch {
      this.watcher = null;
    }
  }

  private scheduleReload(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      try {
        this.reload({ broadcast: true });
      } catch {
        // Never crash daemon on theme watch callback
      }
    }, this.debounceMs);
    this.debounceTimer.unref?.();
  }

  /** Stops watching and clears pending debounce timers. */
  public stop(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {
        // ignore close errors
      }
      this.watcher = null;
    }
  }
}
