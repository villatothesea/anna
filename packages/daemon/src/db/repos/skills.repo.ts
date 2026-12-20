import {
  emptySkillBindings,
  normalizeSkillBindings,
  normalizeSkillCliTargets,
  normalizeSkillTags,
  type SkillBindingsDTO,
  type SkillCliTarget,
  type SkillGroupDTO,
  type SkillOriginKind,
  type SkillScope,
} from "@anna/shared";
import type { AnnaSqlite } from "../sqlite.ts";
import { uuidv7 } from "../../utils/id.ts";

export interface ManagedSkillRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  enabled: boolean;
  scope: SkillScope;
  bindings: SkillBindingsDTO;
  cliTargets: SkillCliTarget[];
  groupId: string | null;
  tags: string[];
  originKind: SkillOriginKind;
  sourceUrl: string | null;
  sourceSubpath: string | null;
  trackedRef: string | null;
  installedCommit: string | null;
  latestUpstreamCommit: string | null;
  skillMdSha256: string;
  treeDigest: string | null;
  hasScripts: boolean;
  trustFingerprint: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ExternalSkillOverrideRecord {
  canonicalKey: string;
  enabled: boolean;
  cliTargets: SkillCliTarget[] | null;
  groupId: string | null;
  tags: string[];
  dismissedIssueCodes: string[];
  updatedAt: number;
}

interface ManagedSkillRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  enabled: number;
  scope: SkillScope;
  bindings_json: string;
  cli_targets_json: string;
  group_id: string | null;
  tags_json: string;
  origin_kind: SkillOriginKind;
  source_url: string | null;
  source_subpath: string | null;
  tracked_ref: string | null;
  installed_commit: string | null;
  latest_upstream_commit: string | null;
  skill_md_sha256: string;
  tree_digest: string | null;
  has_scripts: number;
  trust_fingerprint: string | null;
  created_at: number;
  updated_at: number;
}

interface ExternalSkillOverrideRow {
  canonical_key: string;
  enabled: number;
  cli_targets_json: string | null;
  group_id: string | null;
  tags_json: string;
  dismissed_issue_codes: string;
  updated_at: number;
}

interface SkillGroupRow {
  id: string;
  name: string;
  color: string | null;
  sort_order: number;
  created_at: number;
  updated_at: number;
}

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapManagedRow(row: ManagedSkillRow): ManagedSkillRecord {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    enabled: row.enabled === 1,
    scope: row.scope === "targeted" ? "targeted" : "global",
    bindings: normalizeSkillBindings(parseJsonSafe(row.bindings_json, emptySkillBindings())),
    cliTargets: normalizeSkillCliTargets(parseJsonSafe<string[]>(row.cli_targets_json, [])),
    groupId: row.group_id ?? null,
    tags: normalizeSkillTags(parseJsonSafe<string[]>(row.tags_json, [])),
    originKind: row.origin_kind ?? "local_dir",
    sourceUrl: row.source_url ?? null,
    sourceSubpath: row.source_subpath ?? null,
    trackedRef: row.tracked_ref ?? null,
    installedCommit: row.installed_commit ?? null,
    latestUpstreamCommit: row.latest_upstream_commit ?? null,
    skillMdSha256: row.skill_md_sha256 ?? "",
    treeDigest: row.tree_digest ?? null,
    hasScripts: row.has_scripts === 1,
    trustFingerprint: row.trust_fingerprint ?? null,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function mapOverrideRow(row: ExternalSkillOverrideRow): ExternalSkillOverrideRecord {
  const rawTargets = row.cli_targets_json
    ? parseJsonSafe<string[]>(row.cli_targets_json, [])
    : null;
  return {
    canonicalKey: row.canonical_key,
    enabled: row.enabled === 1,
    cliTargets: rawTargets && rawTargets.length > 0 ? normalizeSkillCliTargets(rawTargets) : null,
    groupId: row.group_id ?? null,
    tags: normalizeSkillTags(parseJsonSafe<string[]>(row.tags_json, [])),
    dismissedIssueCodes: parseJsonSafe<string[]>(row.dismissed_issue_codes, []),
    updatedAt: Number(row.updated_at),
  };
}

function mapGroupRow(row: SkillGroupRow): SkillGroupDTO {
  return {
    id: row.id,
    name: row.name,
    color: row.color ?? null,
    sortOrder: Number(row.sort_order ?? 0),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export class SkillsRepo {
  constructor(private readonly sqlite: AnnaSqlite) {}

  // ---- Managed Skills ----

  public listManaged(): ManagedSkillRecord[] {
    const rows = this.sqlite.db
      .query("SELECT * FROM managed_skills ORDER BY lower(name) ASC, slug ASC")
      .all() as ManagedSkillRow[];
    return rows.map(mapManagedRow);
  }

  public getManagedById(id: string): ManagedSkillRecord | null {
    const row = this.sqlite.db
      .query("SELECT * FROM managed_skills WHERE id = ?")
      .get(id) as ManagedSkillRow | null;
    return row ? mapManagedRow(row) : null;
  }

  public getManagedBySlug(slug: string): ManagedSkillRecord | null {
    const row = this.sqlite.db
      .query("SELECT * FROM managed_skills WHERE lower(slug) = lower(?)")
      .get(slug) as ManagedSkillRow | null;
    return row ? mapManagedRow(row) : null;
  }

  public upsertManaged(input: {
    id?: string;
    slug: string;
    name: string;
    description: string;
    enabled?: boolean;
    scope?: SkillScope;
    bindings?: Partial<SkillBindingsDTO>;
    cliTargets?: SkillCliTarget[];
    groupId?: string | null;
    tags?: string[];
    originKind?: SkillOriginKind;
    sourceUrl?: string | null;
    sourceSubpath?: string | null;
    trackedRef?: string | null;
    installedCommit?: string | null;
    latestUpstreamCommit?: string | null;
    skillMdSha256: string;
    treeDigest?: string | null;
    hasScripts?: boolean;
    trustFingerprint?: string | null;
  }): ManagedSkillRecord {
    const now = Date.now();
    const existing = this.getManagedBySlug(input.slug);
    if (existing) {
      return this.updateManaged(existing.id, {
        name: input.name,
        description: input.description,
        enabled: input.enabled ?? existing.enabled,
        scope: input.scope ?? existing.scope,
        bindings: input.bindings ? normalizeSkillBindings(input.bindings) : existing.bindings,
        cliTargets: input.cliTargets
          ? normalizeSkillCliTargets(input.cliTargets)
          : existing.cliTargets,
        groupId: input.groupId !== undefined ? input.groupId : existing.groupId,
        tags: input.tags !== undefined ? normalizeSkillTags(input.tags) : existing.tags,
        originKind: input.originKind ?? existing.originKind,
        sourceUrl: input.sourceUrl !== undefined ? input.sourceUrl : existing.sourceUrl,
        sourceSubpath:
          input.sourceSubpath !== undefined ? input.sourceSubpath : existing.sourceSubpath,
        trackedRef: input.trackedRef !== undefined ? input.trackedRef : existing.trackedRef,
        installedCommit:
          input.installedCommit !== undefined ? input.installedCommit : existing.installedCommit,
        latestUpstreamCommit:
          input.latestUpstreamCommit !== undefined
            ? input.latestUpstreamCommit
            : existing.latestUpstreamCommit,
        skillMdSha256: input.skillMdSha256,
        treeDigest: input.treeDigest !== undefined ? input.treeDigest : existing.treeDigest,
        hasScripts: input.hasScripts !== undefined ? input.hasScripts : existing.hasScripts,
        trustFingerprint:
          input.trustFingerprint !== undefined ? input.trustFingerprint : existing.trustFingerprint,
      })!;
    }

    const id = input.id ?? uuidv7("mskill");
    const bindings = normalizeSkillBindings(input.bindings);
    const cliTargets = normalizeSkillCliTargets(input.cliTargets);
    const tags = normalizeSkillTags(input.tags);
    const scope: SkillScope = input.scope === "targeted" ? "targeted" : "global";

    this.sqlite.db
      .query(
        `INSERT INTO managed_skills (
          id, slug, name, description, enabled, scope, bindings_json, cli_targets_json,
          group_id, tags_json, origin_kind, source_url, source_subpath, tracked_ref,
          installed_commit, latest_upstream_commit, skill_md_sha256, tree_digest,
          has_scripts, trust_fingerprint, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.slug,
        input.name,
        input.description,
        input.enabled === false ? 0 : 1,
        scope,
        JSON.stringify(bindings),
        JSON.stringify(cliTargets),
        input.groupId ?? null,
        JSON.stringify(tags),
        input.originKind ?? "local_dir",
        input.sourceUrl ?? null,
        input.sourceSubpath ?? null,
        input.trackedRef ?? null,
        input.installedCommit ?? null,
        input.latestUpstreamCommit ?? null,
        input.skillMdSha256,
        input.treeDigest ?? null,
        input.hasScripts ? 1 : 0,
        input.trustFingerprint ?? null,
        now,
        now,
      );

    return this.getManagedById(id)!;
  }

  public updateManaged(
    id: string,
    patch: Partial<Omit<ManagedSkillRecord, "id" | "slug" | "createdAt" | "updatedAt">>,
  ): ManagedSkillRecord | null {
    const cur = this.getManagedById(id);
    if (!cur) return null;

    const next = {
      name: patch.name !== undefined ? patch.name : cur.name,
      description: patch.description !== undefined ? patch.description : cur.description,
      enabled: patch.enabled !== undefined ? patch.enabled : cur.enabled,
      scope: patch.scope !== undefined ? patch.scope : cur.scope,
      bindings:
        patch.bindings !== undefined ? normalizeSkillBindings(patch.bindings) : cur.bindings,
      cliTargets:
        patch.cliTargets !== undefined
          ? normalizeSkillCliTargets(patch.cliTargets)
          : cur.cliTargets,
      groupId: patch.groupId !== undefined ? patch.groupId : cur.groupId,
      tags: patch.tags !== undefined ? normalizeSkillTags(patch.tags) : cur.tags,
      originKind: patch.originKind !== undefined ? patch.originKind : cur.originKind,
      sourceUrl: patch.sourceUrl !== undefined ? patch.sourceUrl : cur.sourceUrl,
      sourceSubpath: patch.sourceSubpath !== undefined ? patch.sourceSubpath : cur.sourceSubpath,
      trackedRef: patch.trackedRef !== undefined ? patch.trackedRef : cur.trackedRef,
      installedCommit:
        patch.installedCommit !== undefined ? patch.installedCommit : cur.installedCommit,
      latestUpstreamCommit:
        patch.latestUpstreamCommit !== undefined
          ? patch.latestUpstreamCommit
          : cur.latestUpstreamCommit,
      skillMdSha256: patch.skillMdSha256 !== undefined ? patch.skillMdSha256 : cur.skillMdSha256,
      treeDigest: patch.treeDigest !== undefined ? patch.treeDigest : cur.treeDigest,
      hasScripts: patch.hasScripts !== undefined ? patch.hasScripts : cur.hasScripts,
      trustFingerprint:
        patch.trustFingerprint !== undefined ? patch.trustFingerprint : cur.trustFingerprint,
      updatedAt: Date.now(),
    };

    this.sqlite.db
      .query(
        `UPDATE managed_skills SET
          name = ?, description = ?, enabled = ?, scope = ?, bindings_json = ?,
          cli_targets_json = ?, group_id = ?, tags_json = ?, origin_kind = ?,
          source_url = ?, source_subpath = ?, tracked_ref = ?, installed_commit = ?,
          latest_upstream_commit = ?, skill_md_sha256 = ?, tree_digest = ?,
          has_scripts = ?, trust_fingerprint = ?, updated_at = ?
        WHERE id = ?`,
      )
      .run(
        next.name,
        next.description,
        next.enabled ? 1 : 0,
        next.scope,
        JSON.stringify(next.bindings),
        JSON.stringify(next.cliTargets),
        next.groupId,
        JSON.stringify(next.tags),
        next.originKind,
        next.sourceUrl,
        next.sourceSubpath,
        next.trackedRef,
        next.installedCommit,
        next.latestUpstreamCommit,
        next.skillMdSha256,
        next.treeDigest,
        next.hasScripts ? 1 : 0,
        next.trustFingerprint,
        next.updatedAt,
        id,
      );

    return this.getManagedById(id);
  }

  public deleteManaged(id: string): boolean {
    const res = this.sqlite.db.query("DELETE FROM managed_skills WHERE id = ?").run(id);
    return Number(res.changes ?? 0) > 0;
  }

  // ---- External Skill Overrides ----

  public listOverrides(): ExternalSkillOverrideRecord[] {
    const rows = this.sqlite.db
      .query("SELECT * FROM external_skill_overrides")
      .all() as ExternalSkillOverrideRow[];
    return rows.map(mapOverrideRow);
  }

  public getOverride(canonicalKey: string): ExternalSkillOverrideRecord | null {
    const row = this.sqlite.db
      .query("SELECT * FROM external_skill_overrides WHERE canonical_key = ?")
      .get(canonicalKey) as ExternalSkillOverrideRow | null;
    return row ? mapOverrideRow(row) : null;
  }

  public upsertOverride(
    canonicalKey: string,
    patch: {
      enabled?: boolean;
      cliTargets?: SkillCliTarget[] | null;
      groupId?: string | null;
      tags?: string[];
      dismissedIssueCodes?: string[];
    },
  ): ExternalSkillOverrideRecord {
    const existing = this.getOverride(canonicalKey);
    const now = Date.now();
    const nextEnabled = patch.enabled !== undefined ? patch.enabled : (existing?.enabled ?? true);
    const nextCliTargets =
      patch.cliTargets !== undefined
        ? patch.cliTargets
          ? normalizeSkillCliTargets(patch.cliTargets)
          : null
        : (existing?.cliTargets ?? null);
    const nextGroupId =
      patch.groupId !== undefined ? patch.groupId : (existing?.groupId ?? null);
    const nextTags =
      patch.tags !== undefined ? normalizeSkillTags(patch.tags) : (existing?.tags ?? []);
    const nextDismissed =
      patch.dismissedIssueCodes !== undefined
        ? Array.from(new Set(patch.dismissedIssueCodes))
        : (existing?.dismissedIssueCodes ?? []);

    this.sqlite.db
      .query(
        `INSERT INTO external_skill_overrides (
          canonical_key, enabled, cli_targets_json, group_id, tags_json, dismissed_issue_codes, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(canonical_key) DO UPDATE SET
          enabled = excluded.enabled,
          cli_targets_json = excluded.cli_targets_json,
          group_id = excluded.group_id,
          tags_json = excluded.tags_json,
          dismissed_issue_codes = excluded.dismissed_issue_codes,
          updated_at = excluded.updated_at`,
      )
      .run(
        canonicalKey,
        nextEnabled ? 1 : 0,
        nextCliTargets ? JSON.stringify(nextCliTargets) : null,
        nextGroupId,
        JSON.stringify(nextTags),
        JSON.stringify(nextDismissed),
        now,
      );

    return this.getOverride(canonicalKey)!;
  }

  public deleteOverride(canonicalKey: string): void {
    this.sqlite.db
      .query("DELETE FROM external_skill_overrides WHERE canonical_key = ?")
      .run(canonicalKey);
  }

  // ---- Custom Skill Groups ----

  public listGroups(): SkillGroupDTO[] {
    const rows = this.sqlite.db
      .query("SELECT * FROM skill_groups ORDER BY sort_order ASC, lower(name) ASC")
      .all() as SkillGroupRow[];
    return rows.map(mapGroupRow);
  }

  public getGroupById(id: string): SkillGroupDTO | null {
    const row = this.sqlite.db
      .query("SELECT * FROM skill_groups WHERE id = ?")
      .get(id) as SkillGroupRow | null;
    return row ? mapGroupRow(row) : null;
  }

  public getGroupByName(name: string): SkillGroupDTO | null {
    const row = this.sqlite.db
      .query("SELECT * FROM skill_groups WHERE lower(name) = lower(?)")
      .get(name.trim()) as SkillGroupRow | null;
    return row ? mapGroupRow(row) : null;
  }

  public createGroup(input: { name: string; color?: string | null }): SkillGroupDTO {
    const trimmed = input.name.trim();
    if (!trimmed) throw new Error("Skill group name cannot be empty.");
    const existing = this.getGroupByName(trimmed);
    if (existing) {
      throw new Error(`Skill group "${trimmed}" already exists.`);
    }
    const now = Date.now();
    const maxRow = this.sqlite.db
      .query("SELECT COALESCE(MAX(sort_order), -1) AS max_sort FROM skill_groups")
      .get() as { max_sort: number } | null;
    const sortOrder = Number(maxRow?.max_sort ?? -1) + 1;
    const id = uuidv7("sgrp");
    this.sqlite.db
      .query(
        `INSERT INTO skill_groups (id, name, color, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, trimmed, input.color?.trim() || null, sortOrder, now, now);
    return this.getGroupById(id)!;
  }

  public updateGroup(
    id: string,
    patch: { name?: string; color?: string | null; sortOrder?: number },
  ): SkillGroupDTO | null {
    const cur = this.getGroupById(id);
    if (!cur) return null;
    const nextName = patch.name !== undefined ? patch.name.trim() : cur.name;
    if (!nextName) throw new Error("Skill group name cannot be empty.");
    if (nextName.toLowerCase() !== cur.name.toLowerCase()) {
      const clash = this.getGroupByName(nextName);
      if (clash && clash.id !== id) {
        throw new Error(`Skill group "${nextName}" already exists.`);
      }
    }
    const nextColor = patch.color !== undefined ? (patch.color?.trim() || null) : cur.color;
    const nextOrder = patch.sortOrder !== undefined ? patch.sortOrder : cur.sortOrder;
    const now = Date.now();
    this.sqlite.db
      .query(
        `UPDATE skill_groups SET name = ?, color = ?, sort_order = ?, updated_at = ? WHERE id = ?`,
      )
      .run(nextName, nextColor, nextOrder, now, id);
    return this.getGroupById(id);
  }

  public deleteGroup(id: string): boolean {
    const cur = this.getGroupById(id);
    if (!cur) return false;
    this.sqlite.db.query("UPDATE managed_skills SET group_id = NULL WHERE group_id = ?").run(id);
    this.sqlite.db
      .query("UPDATE external_skill_overrides SET group_id = NULL WHERE group_id = ?")
      .run(id);
    const res = this.sqlite.db.query("DELETE FROM skill_groups WHERE id = ?").run(id);
    return Number(res.changes ?? 0) > 0;
  }
}
