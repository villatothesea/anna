/**
 * Bridge between Daemon `scratchpad.pushed` / `anna_push_scratchpad` / `scratchpad.cleared`
 * real-time events and the standalone `ANNA SketchField` (`anna.sketchfield`) plugin.
 *
 * - If `anna.sketchfield` is installed & enabled: opens or brings to front its standalone
 *   plugin window (falling back to the right pane only when desktop windows are unavailable)
 *   and forwards the payload over `PluginRuntime.bus`.
 * - If not installed or disabled: reports a structured outcome so the workbench can show a
 *   lightweight non-blocking notice guiding the user to Settings → Plugins.
 */
import type { PluginJsonValue } from "../../../../../packages/shared/src/plugin-protocol";
import {
  normalizeScratchpadScene,
  ScratchpadSceneSchema,
  type ScratchpadPushPayload,
} from "../../../../../packages/shared/src/scratchpad";
import type { PluginManager } from "./manager";
import type { PluginRegistry } from "./registry";
import { pluginInstanceKey, type LiveInstance, type PluginRuntime } from "./runtime";

export const SKETCHFIELD_PLUGIN_ID = "anna.sketchfield";
export const SKETCHFIELD_PACKAGE_FILENAME = "anna-sketchfield.annaplugin";

export type ScratchpadIncomingEvent =
  | {
      kind: "pushed";
      payload: ScratchpadPushPayload;
      projectId?: string;
    }
  | {
      kind: "cleared";
      clearedAt: number;
    };

export type SketchFieldPushOutcome =
  | { status: "delivered"; mode: "window" | "docked"; instanceKey: string }
  | { status: "not_installed" }
  | { status: "disabled" }
  | { status: "failed"; error: string };

/**
 * Normalizes either a Daemon `ScratchpadPushPayload` (`{ scene, source, pushedAt, ... }`)
 * or raw MCP `anna_push_scratchpad` arguments (`{ title?, nodes, edges?, source?, sourceLabel? }`)
 * into a validated `ScratchpadPushPayload`. Returns `null` when `nodes` is missing or invalid.
 */
export function coerceIncomingScratchpadPushPayload(raw: unknown): ScratchpadPushPayload | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const rawScene = obj.scene && typeof obj.scene === "object" && !Array.isArray(obj.scene) ? obj.scene : obj;
  const parsed = ScratchpadSceneSchema.safeParse(rawScene);
  if (!parsed.success) return null;

  const scene = normalizeScratchpadScene(parsed.data);
  const source: "anna" | "worker" | "user" =
    obj.source === "anna" || obj.source === "worker" || obj.source === "user" ? obj.source : "anna";
  const sourceLabel =
    typeof obj.sourceLabel === "string" && obj.sourceLabel.trim() ? obj.sourceLabel.trim() : undefined;
  const id = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : undefined;
  const pushedAt =
    typeof obj.pushedAt === "number" && Number.isFinite(obj.pushedAt) ? obj.pushedAt : Date.now();
  const createdAt =
    typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt) ? obj.createdAt : undefined;
  const updatedAt =
    typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) ? obj.updatedAt : undefined;

  let viewport: ScratchpadPushPayload["viewport"];
  if (obj.viewport && typeof obj.viewport === "object" && !Array.isArray(obj.viewport)) {
    const vp = obj.viewport as Record<string, unknown>;
    if (
      typeof vp.x === "number" &&
      typeof vp.y === "number" &&
      typeof vp.zoom === "number" &&
      Number.isFinite(vp.x) &&
      Number.isFinite(vp.y) &&
      Number.isFinite(vp.zoom) &&
      vp.zoom > 0
    ) {
      viewport = { x: vp.x, y: vp.y, zoom: vp.zoom };
    }
  }

  return {
    ...(id ? { id } : {}),
    scene,
    ...(viewport ? { viewport } : {}),
    source,
    ...(sourceLabel ? { sourceLabel } : {}),
    pushedAt,
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
  };
}

export interface SketchFieldBridgeDeps {
  registry: PluginRegistry;
  runtime: PluginRuntime;
  manager: PluginManager;
  getWorkspaceId: () => string;
  openInSidebar: (pluginId: string) => void;
  /** Optional live-daemon rescan hook invoked only when `anna.sketchfield` is not yet registered. */
  refreshInstalled?: () => Promise<void>;
}

/**
 * Handles a `scratchpad.pushed` / `anna_push_scratchpad` event by locating `anna.sketchfield`,
 * opening or focusing its standalone plugin window, and forwarding the scene over the plugin bus.
 */
export async function deliverScratchpadPushToSketchField(
  deps: SketchFieldBridgeDeps,
  event: Extract<ScratchpadIncomingEvent, { kind: "pushed" }>,
): Promise<SketchFieldPushOutcome> {
  let entry = deps.registry.get(SKETCHFIELD_PLUGIN_ID);
  if (!entry && deps.refreshInstalled) {
    try {
      await deps.refreshInstalled();
    } catch {
      // ignore rescan failures and fall through to not_installed
    }
    entry = deps.registry.get(SKETCHFIELD_PLUGIN_ID);
  }

  if (!entry) {
    return { status: "not_installed" };
  }

  if (!deps.manager.isEnabled(SKETCHFIELD_PLUGIN_ID)) {
    return { status: "disabled" };
  }

  let target: LiveInstance | undefined = deps.runtime
    .instances()
    .find(
      (li) =>
        li.pluginId === SKETCHFIELD_PLUGIN_ID &&
        li.windowMode() === "window" &&
        li.status() === "ready",
    );
  let mode: "window" | "docked" = "window";

  if (target) {
    deps.runtime.focusWindow(target.key);
  } else {
    const workspaceId = event.projectId?.trim() || deps.getWorkspaceId() || "anna";
    if (deps.runtime.windowAvailable()) {
      const opened = await deps.runtime.openInWindow(SKETCHFIELD_PLUGIN_ID, workspaceId);
      const li = deps.runtime.getInstance(pluginInstanceKey(SKETCHFIELD_PLUGIN_ID, workspaceId));
      if (opened && li && li.status() === "ready") {
        target = li;
        mode = "window";
      }
    }

    if (!target) {
      try {
        const li = await deps.runtime.open(SKETCHFIELD_PLUGIN_ID, workspaceId);
        await li.ready;
        if (li.status() !== "ready") {
          return {
            status: "failed",
            error: li.error() ?? `plugin '${SKETCHFIELD_PLUGIN_ID}' failed to start`,
          };
        }
        target = li;
        mode = li.windowMode() === "window" ? "window" : "docked";
        if (mode === "docked") {
          deps.openInSidebar(SKETCHFIELD_PLUGIN_ID);
        } else {
          deps.runtime.focusWindow(li.key);
        }
      } catch (err) {
        return {
          status: "failed",
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }
  }

  deps.runtime.bus.publish({
    topic: "scratchpad.pushed",
    source: event.payload.source === "user" ? "host" : "daemon",
    pluginId: SKETCHFIELD_PLUGIN_ID,
    instanceKey: target.key,
    payload: event.payload as unknown as PluginJsonValue,
  });

  return { status: "delivered", mode, instanceKey: target.key };
}

/**
 * Forwards `scratchpad.cleared` to any already-running `anna.sketchfield` instances
 * (does not spawn a new window when SketchField is closed).
 */
export function deliverScratchpadClearToSketchField(
  runtime: PluginRuntime,
  clearedAt = Date.now(),
): number {
  const targets = runtime
    .instances()
    .filter((li) => li.pluginId === SKETCHFIELD_PLUGIN_ID && li.status() === "ready");
  for (const li of targets) {
    runtime.bus.publish({
      topic: "scratchpad.cleared",
      source: "daemon",
      pluginId: SKETCHFIELD_PLUGIN_ID,
      instanceKey: li.key,
      payload: { clearedAt },
    });
  }
  return targets.length;
}
