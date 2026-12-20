/**
 * Reactive app-wide keymap binder for plugin quick-launch shortcuts.
 * Keeps `keymap.bind(..., { when: "always", scope: "app" })` synchronized with enabled plugins'
 * resolved shortcuts (`manifest.defaultShortcut` + persisted user overrides), and pauses cleanly
 * while a Settings → 插件 shortcut recorder is actively capturing a keystroke.
 */
import { effect, keymap, untracked, type Accessor } from "nsh";
import type { PluginManager } from "./manager";

export interface BindPluginShortcutsOptions {
  manager: PluginManager;
  workspaceId: Accessor<string>;
  openInSidebar: (pluginId: string) => void;
}

/**
 * Registers reactive app-wide shortcuts for every enabled plugin that holds an effective shortcut.
 * Must be called inside a component or reactive scope so `effect` cleans up automatically.
 */
export function bindPluginShortcuts(opts: BindPluginShortcutsOptions): void {
  effect(() => {
    if (opts.manager.isRecordingShortcut()) return;
    const enabled = opts.manager.enabledPlugins();
    const resolved = opts.manager.resolvedShortcuts();
    const bindings: Record<string, () => void> = {};
    for (const entry of enabled) {
      const pid = entry.manifest.id;
      const shortcut = resolved[pid]?.shortcut;
      if (!shortcut || bindings[shortcut]) continue;
      bindings[shortcut] = () => {
        const wsId = untracked(opts.workspaceId) || "anna";
        void opts.manager.launchPluginFromShortcut(pid, {
          workspaceId: wsId,
          openInSidebar: () => opts.openInSidebar(pid),
        });
      };
    }
    if (Object.keys(bindings).length === 0) return;
    try {
      return keymap.bind(bindings, { when: "always", scope: "app" });
    } catch (err) {
      console.warn("[plugins] failed to bind plugin shortcuts", err);
      return undefined;
    }
  });
}
