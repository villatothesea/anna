import { registerDemoFixtures } from "./demoFixtures";
import {
  createDemoPairedDevices,
  createDemoRemoteConfig,
  createDemoRemotePeers,
  createDemoStoreSimulator,
  createInitialDemoMcpServers,
} from "./demoStoreSimulator";
import {
  createDemoFinishedTurns,
  createInitialAuditEntries,
  createInitialAuditStats,
  createInitialCalendarEvents,
  createInitialGlobalState,
  createInitialDemoMemoryV2Nodes,
  createInitialProjects,
  createInitialSettings,
  createInitialSkills,
  PROJECT_MARKDOWN_DOCS,
  READONLY_CODE_FILES,
} from "./mockData";

registerDemoFixtures({
  createInitialAuditEntries,
  createDemoFinishedTurns,
  createInitialAuditStats,
  createInitialCalendarEvents,
  createInitialSkills,
  createInitialSettings,
  createInitialGlobalState,
  createInitialDemoMemoryV2Nodes,
  createInitialProjects,
  projectMarkdownDocs: PROJECT_MARKDOWN_DOCS,
  readonlyCodeFiles: READONLY_CODE_FILES,
  createDemoRemoteConfig,
  createDemoPairedDevices,
  createDemoRemotePeers,
  createInitialDemoMcpServers,
  createDemoStoreSimulator,
});
