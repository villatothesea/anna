/**
 * Wave 1 N-P0-3 (First Half): Operation-Level RBAC Permission Matrix for `rpc-router`.
 *
 * Design invariants:
 * - Single source of truth in `@anna/shared` with TypeScript compile-time exhaustiveness
 *   (`Record<RpcMethodName, RpcMethodPolicy>`): adding ANY new RPC method without classifying
 *   its RBAC policy fails `tsc --noEmit` immediately (zero unguarded endpoints).
 * - Lays the foundation for Wave 2 Bot tool gates (`bot_worker` + `allowScopes`/`denyScopes`)
 *   and granular remote-control device permissions (`remote_admin` / `remote_operator` / `remote_viewer`).
 */
import type { RemoteDeviceRole, RemoteDeviceType } from "./remote.ts";
import type { RpcMethodName } from "./rpc.ts";

export type RpcPrincipalRole =
  | "local_owner"
  | RemoteDeviceRole
  | "bot_worker"
  | "pairing_guest";

export const ALL_RPC_PRINCIPAL_ROLES: readonly RpcPrincipalRole[] = [
  "local_owner",
  "remote_admin",
  "remote_operator",
  "remote_viewer",
  "bot_worker",
  "pairing_guest",
] as const;

export type RpcOperationTier =
  | "public"
  | "read"
  | "write"
  | "execute"
  | "destructive"
  | "admin";

export interface RpcMethodPolicy {
  tier: RpcOperationTier;
  /** Operation-level permission scope (e.g. `chat:write`, `worker:control`, `system:admin`). */
  scope: string;
  /** Roles allowed by default without explicit `allowScopes` grant. */
  allowRoles: readonly RpcPrincipalRole[];
  /** When true, ONLY `local_owner` (localhost desktop/internal) may invoke this RPC. */
  localOnly?: boolean;
}

export interface RpcPrincipal {
  role: RpcPrincipalRole;
  source: "local_ws" | "lan_ws" | "relay" | "bot" | "internal";
  deviceId?: string;
  deviceType?: RemoteDeviceType;
  /** Optional explicit per-principal scope grants (Wave 2 Bot tool gate / fine-grained overrides). */
  allowScopes?: readonly string[];
  /** Optional explicit per-principal scope denials (always override role & allowScopes). */
  denyScopes?: readonly string[];
}

export interface RpcAccessDecision {
  allowed: boolean;
  method: RpcMethodName;
  role: RpcPrincipalRole;
  scope: string;
  tier: RpcOperationTier;
  localOnly: boolean;
  reason?: string;
}

export const DEFAULT_LOCAL_PRINCIPAL: RpcPrincipal = {
  role: "local_owner",
  source: "internal",
};

const R_ALL_AUTH: readonly RpcPrincipalRole[] = [
  "local_owner",
  "remote_admin",
  "remote_operator",
  "remote_viewer",
  "bot_worker",
];
const R_READ_HUMAN: readonly RpcPrincipalRole[] = [
  "local_owner",
  "remote_admin",
  "remote_operator",
  "remote_viewer",
];
const R_OPERATE_AND_BOT: readonly RpcPrincipalRole[] = [
  "local_owner",
  "remote_admin",
  "remote_operator",
  "bot_worker",
];
const R_OPERATE: readonly RpcPrincipalRole[] = [
  "local_owner",
  "remote_admin",
  "remote_operator",
];
const R_ADMIN: readonly RpcPrincipalRole[] = ["local_owner", "remote_admin"];
const R_LOCAL_ONLY: readonly RpcPrincipalRole[] = ["local_owner"];

const readAll = (scope: string): RpcMethodPolicy => ({
  tier: "read",
  scope,
  allowRoles: R_ALL_AUTH,
});
const readHuman = (scope: string): RpcMethodPolicy => ({
  tier: "read",
  scope,
  allowRoles: R_READ_HUMAN,
});
const writeOpBot = (scope: string): RpcMethodPolicy => ({
  tier: "write",
  scope,
  allowRoles: R_OPERATE_AND_BOT,
});
const writeOp = (scope: string): RpcMethodPolicy => ({
  tier: "write",
  scope,
  allowRoles: R_OPERATE,
});
const execOp = (scope: string): RpcMethodPolicy => ({
  tier: "execute",
  scope,
  allowRoles: R_OPERATE,
});
const destructiveAdmin = (scope: string): RpcMethodPolicy => ({
  tier: "destructive",
  scope,
  allowRoles: R_ADMIN,
});
const adminOp = (scope: string): RpcMethodPolicy => ({
  tier: "admin",
  scope,
  allowRoles: R_ADMIN,
});
const localAdmin = (scope: string): RpcMethodPolicy => ({
  tier: "admin",
  scope,
  allowRoles: R_LOCAL_ONLY,
  localOnly: true,
});
const localExec = (scope: string): RpcMethodPolicy => ({
  tier: "execute",
  scope,
  allowRoles: R_LOCAL_ONLY,
  localOnly: true,
});

/**
 * Exhaustive operation-level RBAC matrix covering EVERY JSON-RPC method in `RpcParamSchemas`.
 */
export const RPC_PERMISSION_MATRIX: Record<RpcMethodName, RpcMethodPolicy> = {
  // ---- system.* ----
  "system.hello": readAll("system:read"),
  "system.status": readAll("system:read"),
  "system.hotRestart": adminOp("system:admin"),
  "system.shutdownAll": localAdmin("system:shutdown"),
  "system.resumeInterruptedWorkers": execOp("worker:control"),
  "system.toggleBreaker": execOp("system:breaker"),
  "system.setTheme": writeOp("settings:theme"),
  "system.updateStatus": readHuman("system:read"),
  "system.triggerUpdate": localAdmin("system:update"),
  "system.cancelQueuedUpdate": localAdmin("system:update"),

  // ---- cli.* ----
  "cli.list": readAll("cli:read"),
  "cli.probe": execOp("cli:probe"),
  "cli.usage": readHuman("cli:read"),
  "cli.checkUpdates": readHuman("cli:read"),
  "cli.update": adminOp("cli:admin"),
  "cli.install": adminOp("cli:admin"),
  "provider.installCli": adminOp("cli:admin"),
  "cli.setDefault": adminOp("cli:admin"),
  "cli.accountStatus": readHuman("cli:read"),
  "cli.login": localAdmin("cli:auth"),
  "cli.logout": adminOp("cli:auth"),
  "cli.switchAccount": adminOp("cli:auth"),
  "cli.addAccount": localAdmin("cli:auth"),
  "cli.account.status": readHuman("cli:read"),
  "cli.account.login": localAdmin("cli:auth"),
  "cli.account.logout": adminOp("cli:auth"),
  "cli.account.switch": adminOp("cli:auth"),
  "cli.account.add": localAdmin("cli:auth"),

  // ---- project.* & bot.* & botGroup.* ----
  "project.list": readAll("project:read"),
  "project.get": readAll("project:read"),
  "project.create": adminOp("project:create"),
  "project.update": writeOp("project:write"),
  "project.reorder": writeOp("project:write"),
  "project.archive": adminOp("project:archive"),
  "project.restore": adminOp("project:archive"),
  "project.delete": destructiveAdmin("project:delete"),
  "project.setReleaseChannels": adminOp("release:admin"),
  "project.getAnnaYaml": readHuman("project:read"),
  "project.approveAnnaYaml": localAdmin("project:anna_yaml_approve"),

  "botGroup.list": readAll("project:read"),
  "botGroup.create": writeOp("project:write"),
  "botGroup.rename": writeOp("project:write"),
  "botGroup.update": writeOp("project:write"),
  "botGroup.delete": destructiveAdmin("project:delete"),
  "bot.update": writeOp("project:write"),
  "bot.archive": adminOp("project:archive"),
  "bot.restore": adminOp("project:archive"),
  "bot.delete": destructiveAdmin("project:delete"),
  "bot.stop": execOp("worker:control"),

  // ---- chat.* ----
  "chat.send": writeOpBot("chat:write"),
  "chat.newSession": writeOp("chat:session"),
  "chat.resetSession": writeOp("chat:session"),
  "chat.queue.list": readAll("chat:read"),
  "chat.queue.cancel": writeOp("chat:write"),
  "chat.queue.promote": writeOp("chat:write"),
  "chat.queue.update": writeOp("chat:write"),
  "chat.history": readAll("chat:read"),
  "chat.abort": execOp("chat:abort"),
  "chat.switchCli": writeOp("chat:session"),

  // ---- subagent.* ----
  "subagent.list": readAll("worker:read"),
  "subagent.spawn": execOp("worker:spawn"),
  "subagent.rollbackDirect": execOp("worker:control"),
  "subagent.fork": execOp("worker:spawn"),
  "subagent.retry": execOp("worker:control"),
  "subagent.discard": execOp("worker:control"),
  "subagent.control": execOp("worker:control"),
  "subagent.archive": writeOp("worker:control"),
  "subagent.archiveCompleted": writeOp("worker:control"),
  "subagent.restore": writeOp("worker:control"),
  "subagent.stop": execOp("worker:control"),
  "subagent.rename": writeOp("worker:write"),
  "subagent.setBypassOrchestrator": writeOp("worker:write"),
  "subagent.setAgentRole": writeOp("worker:write"),

  // ---- arena.* ----
  "arena.list": readAll("arena:read"),
  "arena.fanout": execOp("arena:execute"),
  "arena.compare": readAll("arena:read"),
  "arena.pickWinner": execOp("arena:execute"),
  "arena.cancel": execOp("arena:execute"),

  // ---- decision.* ----
  "decision.listPending": readAll("decision:read"),
  "decision.resolve": execOp("decision:resolve"),

  // ---- worktree.* ----
  "worktree.diff": readAll("worktree:read"),
  "worktree.annotateLine": writeOp("worktree:annotate"),
  "worktree.merge": execOp("worktree:merge"),
  "worktree.openIde": localExec("host:open_ide"),
  "worktree.inspectFence": readAll("worktree:read"),
  "worktree.listFiles": readAll("worktree:read"),
  "worktree.readFile": readAll("worktree:read"),

  // ---- terminal.* ----
  "terminal.attach": readHuman("terminal:read"),
  "terminal.detach": readHuman("terminal:read"),
  "terminal.resize": writeOp("terminal:resize"),
  "terminal.input": adminOp("terminal:input"),
  "terminal.takeover": adminOp("terminal:takeover"),
  "terminal.release": adminOp("terminal:takeover"),

  // ---- memory.* ----
  "memory.getGlobal": readAll("memory:read"),
  "memory.searchGlobal": readAll("memory:read"),
  "memory.addGlobal": writeOp("memory:write"),
  "memory.updateGlobal": writeOp("memory:write"),
  "memory.deleteGlobal": writeOp("memory:write"),
  "memory.getProject": readAll("memory:read"),
  "memory.addProject": writeOp("memory:write"),
  "memory.updateProject": writeOp("memory:write"),
  "memory.deleteProject": writeOp("memory:write"),
  "memory.v2List": readAll("memory:read"),
  "memory.v2Recall": readAll("memory:read"),
  "memory.v2Store": writeOp("memory:write"),
  "memory.v2Update": writeOp("memory:write"),
  "memory.v2Forget": writeOp("memory:write"),
  "memory.v2Consolidate": writeOp("memory:write"),

  // ---- fs.* ----
  "fs.listDrives": readHuman("fs:read"),
  "fs.listDir": readHuman("fs:read"),
  "fs.readFile": readHuman("fs:read"),
  "fs.openPath": localExec("host:open_path"),
  "web.resolveLinkTitle": readHuman("web:read"),

  // ---- scratchpad.* ----
  "scratchpad.list": readAll("scratchpad:read"),
  "scratchpad.get": readAll("scratchpad:read"),
  "scratchpad.create": writeOpBot("scratchpad:write"),
  "scratchpad.save": writeOpBot("scratchpad:write"),
  "scratchpad.delete": writeOp("scratchpad:write"),
  "scratchpad.push": writeOpBot("scratchpad:write"),
  "scratchpad.clear": writeOp("scratchpad:write"),
  "scratchpad.saveExport": localExec("fs:write"),

  // ---- clipboard & attachments ----
  "clipboard.readImage": localExec("host:clipboard"),
  "attachment.upload": writeOpBot("attachment:write"),
  "attachment.read": readAll("attachment:read"),

  // ---- mobile OTA ----
  "mobile.getVersion": readHuman("mobile:read"),
  "mobile.readWebBundleChunk": readHuman("mobile:read"),

  // ---- theme.* & settings.* & roleProfile.* ----
  "theme.list": readAll("theme:read"),
  "theme.reload": writeOp("theme:write"),
  "theme.openDir": localExec("host:open_path"),
  "settings.get": readHuman("settings:read"),
  "settings.update": adminOp("settings:admin"),
  "orchestration.listCooldowns": readHuman("settings:read"),
  "orchestration.clearCooldowns": adminOp("settings:admin"),
  "roleProfile.list": readAll("role_profile:read"),
  "roleProfile.create": adminOp("role_profile:admin"),
  "roleProfile.update": adminOp("role_profile:admin"),
  "roleProfile.batchUpdateGroups": adminOp("role_profile:admin"),
  "roleProfile.delete": destructiveAdmin("role_profile:admin"),
  "roleGroup.list": readAll("role_profile:read"),
  "roleGroup.create": adminOp("role_profile:admin"),
  "roleGroup.update": adminOp("role_profile:admin"),
  "roleGroup.reorder": adminOp("role_profile:admin"),
  "roleGroup.delete": destructiveAdmin("role_profile:admin"),
  "global.updateAvatar": writeOp("settings:theme"),

  // ---- hook.* & schedule.* ----
  "hook.list": readHuman("hook:read"),
  "hook.upsert": adminOp("hook:admin"),
  "hook.delete": destructiveAdmin("hook:admin"),
  "hook.toggle": adminOp("hook:admin"),
  "hook.test": adminOp("hook:admin"),
  "schedule.list": readAll("schedule:read"),
  "schedule.upsert": writeOp("schedule:write"),
  "schedule.delete": writeOp("schedule:write"),
  "schedule.toggle": writeOp("schedule:write"),
  "schedule.runNow": execOp("schedule:execute"),
  "schedule.runs": readAll("schedule:read"),

  // ---- audit.* ----
  "audit.list": readHuman("audit:read"),
  "audit.getDetail": readHuman("audit:read"),
  "audit.get": readHuman("audit:read"),
  "audit.stats": readHuman("audit:read"),
  "audit.usageStats": readHuman("audit:read"),

  // ---- calendar.* & bookmark.* & deliverables.* ----
  "calendar.list": readAll("calendar:read"),
  "calendar.addEvent": writeOpBot("calendar:write"),
  "calendar.toggleEvent": writeOpBot("calendar:write"),
  "calendar.deleteEvent": writeOp("calendar:write"),
  "calendar.updateEvent": writeOpBot("calendar:write"),
  "bookmark.list": readAll("bookmark:read"),
  "bookmark.add": writeOpBot("bookmark:write"),
  "bookmark.update": writeOpBot("bookmark:write"),
  "bookmark.delete": writeOp("bookmark:write"),
  "deliverables.list": readAll("deliverables:read"),
  "deliverables.create": writeOpBot("deliverables:write"),
  "deliverables.markViewed": writeOp("deliverables:write"),
  "deliverables.archive": writeOp("deliverables:write"),
  "deliverables.unarchive": writeOp("deliverables:write"),
  "deliverables.archiveAll": writeOp("deliverables:write"),
  "deliverables.delete": destructiveAdmin("deliverables:delete"),

  // ---- taskCard.* & release.* ----
  "taskCard.list": readAll("task_card:read"),
  "taskCard.get": readAll("task_card:read"),
  "taskCard.createTodo": writeOp("task_card:write"),
  "taskCard.updateTodo": writeOp("task_card:write"),
  "taskCard.discardTodo": writeOp("task_card:write"),
  "taskCard.startTodo": writeOp("task_card:write"),
  "taskCard.startTodos": writeOp("task_card:write"),
  "taskCard.archiveExempt": writeOp("task_card:write"),
  "taskCard.exempt": writeOp("task_card:write"),
  "taskCard.confirmDelivery": writeOp("task_card:write"),
  "release.list": readAll("release:read"),
  "release.preview": readAll("release:read"),
  "release.confirm": adminOp("release:execute"),
  "release.record": adminOp("release:execute"),
  "release.sniff": readHuman("release:read"),
  "release.applySniff": adminOp("release:admin"),
  "release.archive": writeOp("release:write"),
  "release.detectProfiles": readHuman("release:read"),
  "release.skipChannel": writeOp("release:write"),

  // ---- plugin.* ----
  "plugin.agent.list": readAll("plugin:read"),
  "plugin.agent.create": writeOp("plugin:write"),
  "plugin.agent.session.open": writeOpBot("plugin:chat"),
  "plugin.agent.session.send": writeOpBot("plugin:chat"),
  "plugin.agent.session.history": readAll("plugin:read"),
  "plugin.agent.session.abort": execOp("plugin:chat"),
  "plugin.package.list": readHuman("plugin:read"),
  "plugin.package.inspect": readHuman("plugin:read"),
  "plugin.package.install": localAdmin("plugin:admin"),
  "plugin.package.checkUpdates": readHuman("plugin:read"),
  "plugin.package.setEnabled": adminOp("plugin:admin"),
  "plugin.package.uninstall": localAdmin("plugin:admin"),
  "plugin.association.status": readHuman("plugin:read"),
  "plugin.association.ensure": localAdmin("plugin:admin"),

  // ---- skills.* ----
  "skills.list": readAll("skills:read"),
  "skills.catalog": readAll("skills:read"),
  "skills.inspect": readAll("skills:read"),
  "skills.previewImport": readHuman("skills:read"),
  "skills.import": adminOp("skills:admin"),
  "skills.create": adminOp("skills:admin"),
  "skills.update": adminOp("skills:admin"),
  "skills.adoptExternal": localAdmin("skills:admin"),
  "skills.sync": adminOp("skills:admin"),
  "skills.reload": writeOp("skills:write"),
  "skills.checkUpdates": readHuman("skills:read"),
  "skills.upgrade": adminOp("skills:admin"),
  "skills.delete": destructiveAdmin("skills:admin"),
  "skills.watchLease": readHuman("skills:read"),
  "skills.group.list": readAll("skills:read"),
  "skills.group.create": writeOp("skills:write"),
  "skills.group.update": writeOp("skills:write"),
  "skills.group.delete": writeOp("skills:write"),
  "skills.tags.set": writeOp("skills:write"),

  // ---- remote.* ----
  "remote.getConfig": readHuman("remote:read"),
  "remote.updateConfig": adminOp("remote:admin"),
  "remote.createPairing": adminOp("remote:admin"),
  "remote.exchangePairing": {
    tier: "public",
    scope: "remote:pair",
    allowRoles: ["local_owner", "remote_admin", "remote_operator", "pairing_guest"],
  },
  "remote.listDevices": readHuman("remote:read"),
  "remote.revokeDevice": adminOp("remote:admin"),
  "remote.setDeviceRole": adminOp("remote:admin"),
  "remote.listPeers": readHuman("remote:read"),
  "remote.addPeer": adminOp("remote:admin"),
  "remote.renamePeer": adminOp("remote:admin"),
  "remote.updatePeerPrefs": adminOp("remote:admin"),
  "remote.removePeer": adminOp("remote:admin"),
  "remote.sendToPeer": execOp("remote:peer_send"),
  "remote.getPeerSnapshot": readHuman("remote:read"),
  "remote.pingPeer": readHuman("remote:read"),
  "remote.getPeerOverview": readHuman("remote:read"),
  "remote.sendPrompt": execOp("remote:peer_send"),
  "remote.proxyCommand": execOp("remote:peer_send"),
  "remote.getPeerMainChat": readHuman("remote:read"),
  "remote.getPeerBriefing": readHuman("remote:read"),

  // ---- fastsh.* ----
  "fastsh.getStatus": readHuman("fastsh:read"),
  "fastsh.setConfig": adminOp("fastsh:admin"),
  "fastsh.install": localAdmin("fastsh:admin"),
  "fastsh.update": localAdmin("fastsh:admin"),
  "fastsh.uninstall": localAdmin("fastsh:admin"),
  "fastsh.doctor": readHuman("fastsh:read"),
  "fastsh.reloadIdleWorkers": adminOp("fastsh:admin"),

  // ---- tools.cargo.* (huacnlee/cargo managed Rust build cache) ----
  "tools.cargo.getStatus": readHuman("fastsh:read"),
  "tools.cargo.setEnabled": adminOp("fastsh:admin"),
  "tools.cargo.setConfig": adminOp("fastsh:admin"),
  "tools.cargo.install": localAdmin("fastsh:admin"),
  "tools.cargo.update": localAdmin("fastsh:admin"),
  "tools.cargo.uninstall": localAdmin("fastsh:admin"),

  // ---- tools.* custom declarative CLI tool registry (~/.anna/tools/*.json) ----
  "tools.listCustom": readHuman("tools:read"),
  "tools.upsertCustom": localAdmin("tools:admin"),
  "tools.deleteCustom": localAdmin("tools:admin"),
  "tools.detectCustom": execOp("tools:detect"),

  // ---- mcp.* ----
  "mcp.list": readHuman("mcp:read"),
  "mcp.create": adminOp("mcp:admin"),
  "mcp.update": adminOp("mcp:admin"),
  "mcp.delete": destructiveAdmin("mcp:admin"),
  "mcp.toggle": adminOp("mcp:admin"),
  "mcp.validateJson": readHuman("mcp:read"),
  "mcp.importJson": adminOp("mcp:admin"),

  // ---- proxy.* & ports.* (O-P0-3) ----
  "proxy.listRoutes": readAll("proxy:read"),
  "proxy.registerRoute": writeOp("proxy:write"),
  "proxy.unregisterRoute": writeOp("proxy:write"),
  "ports.list": readAll("ports:read"),
  "ports.kill": execOp("ports:kill"),

  // ---- rbac.* (N-P0-3) ----
  "rbac.getMatrix": readAll("rbac:read"),

  // ---- profile.* & team.* (Wave 2 N-P0-1) ----
  "profile.list": readAll("profile:read"),
  "profile.get": readAll("profile:read"),
  "profile.upsert": adminOp("profile:write"),
  "profile.delete": destructiveAdmin("profile:write"),
  "profile.listScopedMemory": readAll("profile:read"),
  "profile.writeScopedMemory": writeOpBot("profile:memory"),
  "team.list": readAll("profile:read"),
  "team.upsert": writeOp("team:write"),
  "team.delete": destructiveAdmin("team:write"),
  "team.applyToProject": execOp("worker:spawn"),
  "project.addTeamMember": adminOp("team:write"),
  "project.removeTeamMember": adminOp("team:write"),
  "subagent.setProfile": writeOp("worker:write"),

  // ---- bus.* (Wave 2 N-P0-2 & N-P0-3: Durable Collaboration Bus & Federation) ----
  "bus.createRun": execOp("bus:write"),
  "bus.listRuns": readAll("bus:read"),
  "bus.claimGeneration": execOp("bus:write"),
  "bus.dispatch": execOp("bus:dispatch"),
  "bus.listDispatches": readAll("bus:read"),
  "bus.completeDispatch": writeOpBot("bus:report"),
  "bus.failDispatch": writeOpBot("bus:report"),
  "bus.checkDeliveries": readAll("bus:read"),
  "bus.ackDelivery": execOp("bus:ack"),
  "bus.drainIdleEdge": readAll("bus:read"),
  "bus.askQuestion": writeOpBot("bus:question"),
  "bus.answerQuestion": writeOp("bus:answer"),
  "bus.resumeQuestion": writeOpBot("bus:question"),
  "bus.federationReceive": adminOp("federation:execute"),
  "bus.federationSyncAck": adminOp("federation:execute"),
  "bus.listFederations": readAll("bus:read"),

  // ---- client.* (Wave 2 O-P1-1: Presence Routing & Offline Push) ----
  "client.presence": readHuman("presence:write"),
  "client.registerPushToken": writeOp("push:register"),
  "client.unregisterPushToken": writeOp("push:register"),
  "client.presenceStatus": readHuman("presence:read"),

  // ---- Wave 3 N-P1-1 & N-P1-2: Forge, Command Cron Lock & Live Skill Guides ----
  "schedule.confirmCommand": localAdmin("automation:confirm"),
  "forge.createPr": execOp("forge:write"),
  "forge.getCiStatus": readAll("forge:read"),
  "forge.checkoutPr": execOp("forge:write"),
  "forge.safeArchiveMergedPr": execOp("forge:write"),
  "skill.getGuide": readAll("skills:read"),

  // ---- Wave 3 O-P1-2 / O-P1-3 / N-P1-3 ----
  "cli.scanExternalSessions": readHuman("cli:read"),
  "cli.importExternalSession": execOp("worker:spawn"),
  "cli.probeEndpoint": execOp("cli:probe"),
  "terminal.reportHookState": writeOpBot("terminal:hook"),
  "terminal.listHookStates": readAll("terminal:read"),
  "deliverable.precheck": readAll("deliverable:read"),
  "diagnostics.exportBundle": localAdmin("diagnostics:export"),
  "diagnostics.eventLoopLag": readHuman("diagnostics:read"),
  "plugin.v2.register": localAdmin("plugin:admin"),
  "plugin.v2.approveConsent": localAdmin("plugin:consent"),
  "plugin.v2.listTools": readAll("plugin:read"),
  "plugin.v2.invokeTool": execOp("plugin:invoke"),
  "plugin.v2.listEvents": readAll("plugin:read"),

  // ---- Ephemeral `/side` floating drawer pure-chat ----
  "sideThread.list": readAll("chat:read"),
  "sideThread.create": writeOp("chat:side_thread"),
  "sideThread.send": writeOp("chat:side_thread"),
  "sideThread.cancel": execOp("chat:side_thread"),
  "sideThread.close": writeOp("chat:side_thread"),

  // ---- Web / `nsh` Independent Visual Pin Annotator ----
  "visualReview.open": localExec("visual_review:open"),
  "visualReview.list": readHuman("visual_review:read"),
  "visualReview.discoverTargets": readHuman("visual_review:read"),
  "visualReview.submit": writeOp("visual_review:write"),
  "visualReview.close": writeOp("visual_review:write"),
};

function scopeMatches(pattern: string, scope: string): boolean {
  const p = pattern.trim().toLowerCase();
  const s = scope.trim().toLowerCase();
  if (!p) return false;
  if (p === "*" || p === s) return true;
  if (p.endsWith(":*")) {
    return s.startsWith(p.slice(0, -1));
  }
  return false;
}

/**
 * Evaluates whether `principal` is permitted to invoke `method` under `RPC_PERMISSION_MATRIX`.
 */
export function evaluateRpcAccess(
  method: RpcMethodName,
  principal: RpcPrincipal = DEFAULT_LOCAL_PRINCIPAL,
): RpcAccessDecision {
  const policy = Object.hasOwn(RPC_PERMISSION_MATRIX, method)
    ? RPC_PERMISSION_MATRIX[method]
    : undefined;
  if (!policy) {
    return {
      allowed: false,
      method,
      role: principal.role,
      scope: "unknown",
      tier: "admin",
      localOnly: true,
      reason: `RPC '${String(method)}' has no RBAC policy (fail-closed)`,
    };
  }
  const localOnly = Boolean(policy.localOnly);

  // 1. Explicit denyScopes always win (supports Wave 2 Bot tool-gate hard denylists)
  if (principal.denyScopes?.some((pat) => scopeMatches(pat, policy.scope))) {
    return {
      allowed: false,
      method,
      role: principal.role,
      scope: policy.scope,
      tier: policy.tier,
      localOnly,
      reason: `Scope '${policy.scope}' is explicitly denied for principal role '${principal.role}'`,
    };
  }

  // 2. Local-only host-critical operations strictly require `local_owner`
  if (localOnly && principal.role !== "local_owner") {
    return {
      allowed: false,
      method,
      role: principal.role,
      scope: policy.scope,
      tier: policy.tier,
      localOnly: true,
      reason: `RPC '${method}' is restricted to local_owner (host-local only)`,
    };
  }

  // 3. Default role allowlist
  if (policy.allowRoles.includes(principal.role)) {
    return {
      allowed: true,
      method,
      role: principal.role,
      scope: policy.scope,
      tier: policy.tier,
      localOnly,
    };
  }

  // 4. Fine-grained allowScopes override (never applies to pairing_guest or localOnly)
  if (
    principal.role !== "pairing_guest" &&
    principal.allowScopes?.some((pat) => scopeMatches(pat, policy.scope))
  ) {
    return {
      allowed: true,
      method,
      role: principal.role,
      scope: policy.scope,
      tier: policy.tier,
      localOnly,
    };
  }

  return {
    allowed: false,
    method,
    role: principal.role,
    scope: policy.scope,
    tier: policy.tier,
    localOnly,
    reason: `Role '${principal.role}' lacks permission '${policy.scope}' (${policy.tier}) for RPC '${method}'`,
  };
}

/** Returns a serializable snapshot of the RBAC matrix for `rbac.getMatrix`. */
export function getSerializableRbacMatrix(): {
  roles: RpcPrincipalRole[];
  matrix: Record<
    string,
    { tier: RpcOperationTier; scope: string; allowRoles: RpcPrincipalRole[]; localOnly?: boolean }
  >;
} {
  const matrix: Record<
    string,
    { tier: RpcOperationTier; scope: string; allowRoles: RpcPrincipalRole[]; localOnly?: boolean }
  > = {};
  for (const [method, policy] of Object.entries(RPC_PERMISSION_MATRIX)) {
    matrix[method] = {
      tier: policy.tier,
      scope: policy.scope,
      allowRoles: [...policy.allowRoles],
      ...(policy.localOnly ? { localOnly: true } : {}),
    };
  }
  return {
    roles: [...ALL_RPC_PRINCIPAL_ROLES],
    matrix,
  };
}
