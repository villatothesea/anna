import type { AnnaPlugin } from "../sdk/types";

/**
 * Built-in plugins compiled directly into the desktop bundle.
 *
 * Intentionally empty by default: ANNA ships with zero built-in right-panel plugins so users
 * install plugins (such as ANNA MathField) on demand via `.annaplugin` packages into
 * `~/.anna/plugins/<pluginId>/`.
 */
export const BUILTIN_PLUGINS: readonly AnnaPlugin[] = [];
