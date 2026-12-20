/**
 * Routes local file clicks (e.g. `.amf` in chat `FileLinkChip` or file links) to any installed &
 * enabled plugin declaring a matching `fileAssociations` (or `projectFile`) entry, switching the
 * right pane to that plugin and dispatching its `openCommand` (default `"openFile"`).
 */
import {
  matchPluginFileAssociation,
  type MatchedPluginFileAssociation,
} from "../../../../../packages/shared/src/plugin-protocol";
import { stripFileUriPath } from "../../client/localFs";
import type { PluginManager } from "./manager";
import type { PluginRuntime } from "./runtime";

export interface PluginFileAssociationBridgeDeps {
  runtime: PluginRuntime;
  manager: PluginManager;
  getWorkspaceId: () => string;
  openInSidebar: (pluginId: string) => void;
}

export interface PluginFileRouteOutcome {
  handled: boolean;
  match?: MatchedPluginFileAssociation;
  mode?: "docked" | "window";
  instanceKey?: string;
  error?: string;
}

/** Finds an enabled plugin associated with `filePath`, or `null` if none matches. */
export function findAssociatedPluginForFile(
  manager: Pick<PluginManager, "enabledPlugins">,
  filePath: string,
): MatchedPluginFileAssociation | null {
  const cleanPath = stripFileUriPath(filePath).trim();
  if (!cleanPath) return null;
  const enabled = manager.enabledPlugins();
  return matchPluginFileAssociation(
    cleanPath,
    enabled.map((entry) => ({ manifest: entry.manifest, enabled: true })),
  );
}

/**
 * Switches the right pane to the matched plugin (or focuses its live detached window), ensures the
 * plugin instance is ready, and dispatches `match.openCommand` (default `"openFile"`) with the
 * target file path.
 */
export async function routeFileToAssociatedPlugin(
  deps: PluginFileAssociationBridgeDeps,
  filePath: string,
): Promise<PluginFileRouteOutcome> {
  const cleanPath = stripFileUriPath(filePath).trim();
  if (!cleanPath) return { handled: false };
  const match = findAssociatedPluginForFile(deps.manager, cleanPath);
  if (!match) return { handled: false };

  const workspaceId = deps.getWorkspaceId()?.trim() || "anna";
  let target = deps.runtime
    .instances()
    .find(
      (li) =>
        li.pluginId === match.pluginId &&
        li.windowMode() === "window" &&
        li.status() === "ready",
    );
  let mode: "docked" | "window" = "docked";

  if (target) {
    mode = "window";
    deps.runtime.focusWindow(target.key);
  } else {
    deps.openInSidebar(match.pluginId);
    try {
      const li = await deps.runtime.open(match.pluginId, workspaceId);
      await li.ready;
      if (li.status() !== "ready") {
        return {
          handled: true,
          match,
          mode: "docked",
          instanceKey: li.key,
          error: li.error() ?? `plugin '${match.pluginId}' failed to start`,
        };
      }
      target = li;
      mode = li.windowMode() === "window" ? "window" : "docked";
    } catch (err) {
      return {
        handled: true,
        match,
        mode: "docked",
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  try {
    await deps.runtime.sendCommand(
      match.pluginId,
      {
        name: match.openCommand,
        args: { path: cleanPath, filePath: cleanPath },
      },
      { instanceKey: target.key, source: "host" },
    );
  } catch (err) {
    return {
      handled: true,
      match,
      mode,
      instanceKey: target.key,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  return {
    handled: true,
    match,
    mode,
    instanceKey: target.key,
  };
}
