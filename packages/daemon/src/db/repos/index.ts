import type { AnnaSqlite } from "../sqlite.ts";
import { SettingsRepo } from "./settings.repo.ts";
import { MemoryRepo } from "./memory.repo.ts";
import { MemoryV2Repo } from "./memory-v2.repo.ts";
import { ProjectRepo } from "./project.repo.ts";
import { PlanRepo } from "./plan.repo.ts";
import { ArenaRepo } from "./arena.repo.ts";
import { SubAgentRepo } from "./subagent.repo.ts";
import { MessageRepo } from "./message.repo.ts";
import { DecisionRepo } from "./decision.repo.ts";
import { AnnotationRepo } from "./annotation.repo.ts";
import { BotGroupRepo } from "./bot-group.repo.ts";
import { HookRepo } from "./hook.repo.ts";
import { ScheduleRepo } from "./schedule.repo.ts";
import { CliAccountRepo } from "./cli-account.repo.ts";
import { CalendarRepo } from "./calendar.repo.ts";
import { BookmarkRepo } from "./bookmark.repo.ts";
import { DeliverableRepo } from "./deliverable.repo.ts";
import { AgentTraceRepo } from "./agent-trace.repo.ts";
import { ChatQueueRepo } from "./chat-queue.repo.ts";
import { RecoveryRepo } from "./recovery.repo.ts";
import { ExternalMcpRepo } from "./external-mcp.repo.ts";
import { TaskCardRepo } from "./task-card.repo.ts";
import { ReleaseRepo } from "./release.repo.ts";
import { RoleProfileRepo } from "./role-profile.repo.ts";
import { SkillsRepo } from "./skills.repo.ts";
import { ReleaseChannelRepo } from "./release-channel.repo.ts";
import { AgentProfileRepo } from "./agent-profile.repo.ts";

export interface Repositories {
  settings: SettingsRepo;
  memory: MemoryRepo;
  memoryV2: MemoryV2Repo;
  projects: ProjectRepo;
  plans: PlanRepo;
  arenas: ArenaRepo;
  subAgents: SubAgentRepo;
  messages: MessageRepo;
  decisions: DecisionRepo;
  annotations: AnnotationRepo;
  botGroups: BotGroupRepo;
  hooks: HookRepo;
  schedules: ScheduleRepo;
  cliAccounts: CliAccountRepo;
  calendar: CalendarRepo;
  bookmarks: BookmarkRepo;
  deliverables: DeliverableRepo;
  agentTraces: AgentTraceRepo;
  chatQueue: ChatQueueRepo;
  recovery: RecoveryRepo;
  externalMcpServers: ExternalMcpRepo;
  taskCards: TaskCardRepo;
  releases: ReleaseRepo;
  roleProfiles: RoleProfileRepo;
  skills: SkillsRepo;
  releaseChannels: ReleaseChannelRepo;
  agentProfiles: AgentProfileRepo;
}

export function createRepositories(sqlite: AnnaSqlite): Repositories {
  return {
    settings: new SettingsRepo(sqlite),
    memory: new MemoryRepo(sqlite),
    memoryV2: new MemoryV2Repo(sqlite),
    projects: new ProjectRepo(sqlite),
    plans: new PlanRepo(sqlite),
    arenas: new ArenaRepo(sqlite),
    subAgents: new SubAgentRepo(sqlite),
    messages: new MessageRepo(sqlite),
    decisions: new DecisionRepo(sqlite),
    annotations: new AnnotationRepo(sqlite),
    botGroups: new BotGroupRepo(sqlite),
    hooks: new HookRepo(sqlite),
    schedules: new ScheduleRepo(sqlite),
    cliAccounts: new CliAccountRepo(sqlite),
    calendar: new CalendarRepo(sqlite),
    bookmarks: new BookmarkRepo(sqlite),
    deliverables: new DeliverableRepo(sqlite),
    agentTraces: new AgentTraceRepo(sqlite),
    chatQueue: new ChatQueueRepo(sqlite),
    recovery: new RecoveryRepo(sqlite),
    externalMcpServers: new ExternalMcpRepo(sqlite),
    taskCards: new TaskCardRepo(sqlite),
    releases: new ReleaseRepo(sqlite),
    roleProfiles: new RoleProfileRepo(sqlite),
    skills: new SkillsRepo(sqlite),
    releaseChannels: new ReleaseChannelRepo(sqlite),
    agentProfiles: new AgentProfileRepo(sqlite),
  };
}

export * from "./settings.repo.ts";
export * from "./memory.repo.ts";
export * from "./memory-v2.repo.ts";
export * from "./project.repo.ts";
export * from "./plan.repo.ts";
export * from "./arena.repo.ts";
export * from "./subagent.repo.ts";
export * from "./message.repo.ts";
export * from "./decision.repo.ts";
export * from "./annotation.repo.ts";
export * from "./bot-group.repo.ts";
export * from "./hook.repo.ts";
export * from "./schedule.repo.ts";
export * from "./cli-account.repo.ts";
export * from "./calendar.repo.ts";
export * from "./bookmark.repo.ts";
export * from "./deliverable.repo.ts";
export * from "./agent-trace.repo.ts";
export * from "./chat-queue.repo.ts";
export * from "./recovery.repo.ts";
export * from "./external-mcp.repo.ts";
export * from "./task-card.repo.ts";
export * from "./release.repo.ts";
export * from "./role-profile.repo.ts";
export * from "./skills.repo.ts";
export * from "./release-channel.repo.ts";
export * from "./agent-profile.repo.ts";
