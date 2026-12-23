import type { DemoStoreSimulator, DemoStoreSimulatorContext } from "./demoStoreSimulator";
import type {
  AgentTurnSummary,
  AnnaSettings,
  AuditStats,
  AuditTraceEntry,
  CalendarEvent,
  ExternalMcpServerDTO,
  GlobalOrchestratorState,
  MemoryNodeDTO,
  PairedDeviceDTO,
  Project,
  ProjectCodeFile,
  ProjectMarkdownDoc,
  RemoteHostConfigDTO,
  RemotePeerDTO,
  SkillItem,
} from "./types";

/**
 * Pluggable registry for demo/offline fixture builders (`mockData.ts`) and offline store
 * simulators (`demoStoreSimulator.ts`).
 * Production `App.tsx` never imports `registerDemoFixtures.ts`, `mockData.ts`, or
 * `demoStoreSimulator.ts`, keeping demo datasets & simulator handlers completely out of
 * the production `bundle.nshc` bytecode.
 */
export interface DemoFixtures {
  createInitialAuditEntries: () => AuditTraceEntry[];
  createDemoFinishedTurns: () => AgentTurnSummary[];
  createInitialAuditStats: (finished?: AgentTurnSummary[]) => AuditStats;
  createInitialCalendarEvents: () => CalendarEvent[];
  createInitialSkills: () => SkillItem[];
  createInitialSettings: () => AnnaSettings;
  createInitialGlobalState: () => GlobalOrchestratorState;
  createInitialProjects: () => Project[];
  projectMarkdownDocs: readonly ProjectMarkdownDoc[];
  readonlyCodeFiles: readonly ProjectCodeFile[];
  createDemoRemoteConfig?: () => RemoteHostConfigDTO;
  createDemoPairedDevices?: () => PairedDeviceDTO[];
  createDemoRemotePeers?: () => RemotePeerDTO[];
  createInitialDemoMcpServers?: () => ExternalMcpServerDTO[];
  createInitialDemoMemoryV2Nodes?: () => MemoryNodeDTO[];
  createDemoStoreSimulator?: (ctx: DemoStoreSimulatorContext) => DemoStoreSimulator;
}

let activeDemoFixtures: DemoFixtures | null = null;

export function registerDemoFixtures(fixtures: DemoFixtures): void {
  activeDemoFixtures = fixtures;
}

export function getDemoFixtures(): DemoFixtures | null {
  return activeDemoFixtures;
}
