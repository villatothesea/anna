/**
 * `apps/desktop/src/plugins/sdk` — the only module plugin code imports.
 * Spec: docs/PLUGIN_PROTOCOL.md
 */
export * from "./types";
export * from "./math";
export {
  ANNA_PLUGIN_CAPABILITIES,
  ANNA_PLUGIN_PROTOCOL_VERSION,
  PLUGIN_BUS_TOPICS,
  PLUGIN_PROJECT_FORMAT,
  PLUGIN_ICON_LIMITS,
  PLUGIN_SIDECHAT_LIMITS,
  validatePluginManifest,
} from "../../../../../packages/shared/src/plugin-protocol";
export {
  ACTIVE_SKILL_CLI_TARGETS,
  buildSkillMarkdownDocument,
  emptySkillBindings,
  filterSkillCatalogEntries,
  isBuiltinSkillSource,
  isProjectSkillSource,
  isValidSkillSlug,
  normalizeSkillBindings,
  normalizeSkillCliTargets,
  normalizeSkillSlug,
  normalizeSkillTags,
  parseSkillFrontmatter,
} from "../../../../../packages/shared/src/skills";
