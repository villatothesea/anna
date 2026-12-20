import {
  LEGACY_AGENT_PROFILE_TO_ROLE_ID,
  mergeBotToolPoliciesRestrictive,
  normalizeBotToolPolicy,
  resolveRoleIdAlias,
  resolveRoleToolPolicy,
  roleProfileToAgentProfileDTO,
  type AgentProfileDTO,
  type BotToolPolicy,
  type CliDriverId,
  type IsolationMode,
  type RoleProfileDTO,
  type ThinkingLevel,
} from "@anna/shared";
import type { Repositories } from "../db/repos/index.ts";

export interface ResolvedUnifiedProfile {
  /** Canonical ID (unified `role_*` ID when backed by `role_profiles`, else legacy `prof_*` ID). */
  id: string;
  /** Unified `role_profiles.id` when backed by `role_profiles`, else null. */
  roleId: string | null;
  /** Short routing code (e.g. "REVIEWER", "ARCH-AUDITOR") when backed by `role_profiles`. */
  code: string | null;
  name: string;
  description: string;
  isolationMode: IsolationMode;
  provider: CliDriverId | null;
  model: string | null;
  thinking: ThinkingLevel | null;
  bypassOrchestrator: boolean;
  toolPolicy: BotToolPolicy;
  skills: string[];
  rolePrompt: string;
  isBuiltin: boolean;
  roleProfile: RoleProfileDTO | null;
  legacyAgentProfile: AgentProfileDTO | null;
}

/**
 * Single source of truth resolver unifying `role_profiles` and legacy `agent_profiles`
 * (including historical built-in aliases such as `prof_pr_reviewer` / `profile_pr_reviewer`).
 */
export function resolveUnifiedRoleOrProfile(
  repos: Pick<Repositories, "roleProfiles" | "agentProfiles">,
  ref: string | null | undefined,
): ResolvedUnifiedProfile | null {
  const trimmed = ref?.trim() ?? "";
  if (!trimmed) return null;

  // 1. Direct or aliased match in unified `role_profiles`
  const role = repos.roleProfiles.getByIdOrCode(trimmed);
  const isLegacyAlias = Object.prototype.hasOwnProperty.call(
    LEGACY_AGENT_PROFILE_TO_ROLE_ID,
    trimmed.toLowerCase(),
  );
  const legacyProfile = isLegacyAlias || !role ? repos.agentProfiles.getProfile(trimmed) : null;

  if (role) {
    const rolePolicy = resolveRoleToolPolicy(role);
    // Preserve fail-closed safety floor for legacy read-only aliases (e.g. `prof_release_gate`)
    // so aliasing can never accidentally escalate a read-only caller to writable.
    const effectivePolicy =
      isLegacyAlias && legacyProfile && legacyProfile.toolPolicy.allowWriteFiles === false
        ? mergeBotToolPoliciesRestrictive(rolePolicy, legacyProfile.toolPolicy)
        : rolePolicy;
    return {
      id: role.id,
      roleId: role.id,
      code: role.code,
      name: role.name,
      description: role.description,
      isolationMode: role.isolationMode,
      provider: role.primaryModel.cli,
      model: role.primaryModel.modelId,
      thinking: role.primaryModel.thinking,
      bypassOrchestrator: role.bypassOrchestrator === true,
      toolPolicy: effectivePolicy,
      skills: [...role.skills],
      rolePrompt: role.rolePrompt,
      isBuiltin: role.builtin === true,
      roleProfile: role,
      legacyAgentProfile: legacyProfile,
    };
  }

  // 2. Fallback to legacy `agent_profiles` row (e.g. direct `profile.upsert` in tests/legacy clients)
  if (legacyProfile) {
    return {
      id: legacyProfile.id,
      roleId: null,
      code: null,
      name: legacyProfile.name,
      description: legacyProfile.notes,
      isolationMode: legacyProfile.isolationMode,
      provider: legacyProfile.provider,
      model: legacyProfile.model,
      thinking: legacyProfile.thinking,
      bypassOrchestrator: legacyProfile.bypassOrchestrator,
      toolPolicy: normalizeBotToolPolicy(legacyProfile.toolPolicy),
      skills: [...legacyProfile.skills],
      rolePrompt: "",
      isBuiltin: legacyProfile.isBuiltin,
      roleProfile: null,
      legacyAgentProfile: legacyProfile,
    };
  }

  return null;
}

/**
 * Resolves the effective fail-closed `BotToolPolicy` for a SubAgent considering BOTH `roleId`
 * and `profileId` (and legacy `prof_*` aliases). When both are set, returns their restrictive
 * intersection so neither field can escalate privileges past the other.
 */
export function resolveSubAgentSecurityPolicy(
  repos: Pick<Repositories, "roleProfiles" | "agentProfiles">,
  subAgent: { roleId?: string | null; profileId?: string | null } | null | undefined,
): BotToolPolicy | null {
  if (!subAgent) return null;
  const byRole = subAgent.roleId ? resolveUnifiedRoleOrProfile(repos, subAgent.roleId) : null;
  const byProfile = subAgent.profileId ? resolveUnifiedRoleOrProfile(repos, subAgent.profileId) : null;

  if (byRole && byProfile) {
    if (byRole.id === byProfile.id && byRole.toolPolicy.allowWriteFiles === byProfile.toolPolicy.allowWriteFiles) {
      return byRole.toolPolicy;
    }
    return mergeBotToolPoliciesRestrictive(byRole.toolPolicy, byProfile.toolPolicy);
  }
  if (byRole) return byRole.toolPolicy;
  if (byProfile) return byProfile.toolPolicy;
  return null;
}

/**
 * Returns the deduplicated unified catalog of profiles projected from `role_profiles`,
 * plus any non-builtin custom `agent_profiles` not already present in `role_profiles`.
 */
export function listUnifiedAgentProfileViews(
  repos: Pick<Repositories, "roleProfiles" | "agentProfiles">,
  includeBuiltin = true,
): AgentProfileDTO[] {
  const roles = repos.roleProfiles.list();
  const seenIds = new Set<string>();
  const out: AgentProfileDTO[] = [];

  for (const role of roles) {
    if (!includeBuiltin && role.builtin) continue;
    seenIds.add(role.id.toLowerCase());
    out.push(roleProfileToAgentProfileDTO(role));
  }

  // Include any legacy custom (non-builtin) agent_profiles not yet in role_profiles
  const legacyCustom = repos.agentProfiles.listProfiles(false);
  for (const prof of legacyCustom) {
    const canonical = resolveRoleIdAlias(prof.id).toLowerCase();
    if (seenIds.has(prof.id.toLowerCase()) || seenIds.has(canonical)) continue;
    seenIds.add(prof.id.toLowerCase());
    out.push(prof);
  }

  return out;
}
