/**
 * Centralized Feature Flags for ANNA V2 Rollout (Orchestration V2, Memory V2, Zero-Copy Forward, Dev Probe).
 *
 * Single-trunk release discipline:
 * - Local dev & local beta portable builds default all V2 flags to `true` so daily dogfooding
 *   and probe telemetry work out of the box.
 * - Public external release builds (`ANNA_PUBLIC_RELEASE=1`, `ANNA_RELEASE_CHANNEL=public`,
 *   `build-meta.json` `releaseChannel: "public"`, or build-time `globalThis.__ANNA_PUBLIC_RELEASE__ = true`)
 *   default all V2 flags to `false`, silently routing through the stable V1 path with 0 probe writes.
 * - Once V2 has soaked locally and is ready for public release, flip the desired entry in
 *   `PUBLIC_RELEASE_FEATURE_FLAG_DEFAULTS` from `false` to `true` (1-line release toggle).
 *
 * Runtime portable across Bun, Node, QuickJS (`nsh` desktop), and browsers (zero Node-only imports).
 */

export interface AnnaFeatureFlags {
  /** Orchestration V2: joinGroup barrier, ResultEnvelope evidence gate, 429 cooldown hot-fallback, async script release, formal channel hash approval lock. */
  v2Orchestration: boolean;
  /** Memory V2: L0-L3 hierarchical SQLite+FTS5 tree, `anna_memory` 6 primitives, bookmarks FTS5 sync, tail `<memory_pack>`. */
  v2Memory: boolean;
  /** Zero-copy worker reply forwarding (`anna_forward_message` MCP tool + desktop collapsible ForwardedMessageCard). */
  v2ForwardCard: boolean;
  /** Zero-raw-text numeric dev probe telemetry (`~/.anna/logs/orch-v2-probe.jsonl`). */
  v2Probe: boolean;
}

export type AnnaFeatureFlagKey = keyof AnnaFeatureFlags;

/**
 * Public external release defaults (`ANNA_PUBLIC_RELEASE=1` / `releaseChannel === "public"`).
 * Flip a flag here to `true` when ready to graduate that V2 capability into public builds.
 */
export const PUBLIC_RELEASE_FEATURE_FLAG_DEFAULTS: Readonly<AnnaFeatureFlags> = Object.freeze({
  v2Orchestration: false,
  v2Memory: false,
  v2ForwardCard: false,
  v2Probe: false,
});

/**
 * Local dev & local beta portable defaults (non-public builds).
 */
export const LOCAL_DEV_FEATURE_FLAG_DEFAULTS: Readonly<AnnaFeatureFlags> = Object.freeze({
  v2Orchestration: true,
  v2Memory: true,
  v2ForwardCard: true,
  v2Probe: true,
});

export const ANNA_FEATURE_FLAG_ENV_KEYS = Object.freeze({
  publicRelease: "ANNA_PUBLIC_RELEASE",
  releaseChannel: "ANNA_RELEASE_CHANNEL",
  v2Orchestration: "ANNA_FF_V2_ORCHESTRATION",
  v2Memory: "ANNA_FF_V2_MEMORY",
  v2ForwardCard: "ANNA_FF_V2_FORWARD_CARD",
  v2Probe: "ANNA_FF_V2_PROBE",
  v2ProbeLegacy: "ANNA_ORCH_V2_PROBE",
} as const);

export interface ResolveAnnaFeatureFlagsOptions {
  /** Environment variable map (defaults to `globalThis.process?.env` when available). */
  env?: Record<string, string | undefined>;
  /** Explicit override for whether this runtime is a public external release build. */
  isPublicRelease?: boolean;
  /** True when `nsh/build-meta.json` stamps `releaseChannel: "public"`. */
  buildMetaPublic?: boolean;
  /** Highest-precedence explicit per-flag overrides (tests / daemon options / runtime config). */
  overrides?: Partial<AnnaFeatureFlags>;
}

export function parseFeatureFlagBool(raw: unknown): boolean | undefined {
  if (typeof raw === "boolean") return raw;
  if (typeof raw !== "string") return undefined;
  const norm = raw.trim().toLowerCase();
  if (!norm) return undefined;
  if (norm === "1" || norm === "true" || norm === "yes" || norm === "on") return true;
  if (norm === "0" || norm === "false" || norm === "no" || norm === "off") return false;
  return undefined;
}

function readAmbientEnv(): Record<string, string | undefined> | undefined {
  const g = globalThis as { process?: { env?: Record<string, string | undefined> } };
  return g.process?.env;
}

function readBuildTimePublicFlag(): boolean {
  const g = globalThis as { __ANNA_PUBLIC_RELEASE__?: unknown };
  return g.__ANNA_PUBLIC_RELEASE__ === true;
}

/**
 * Determines whether the current runtime is a public external release build.
 * Precedence: explicit `isPublicRelease` -> env `ANNA_PUBLIC_RELEASE` -> env `ANNA_RELEASE_CHANNEL`
 * -> `buildMetaPublic` -> build-time `globalThis.__ANNA_PUBLIC_RELEASE__` -> `false` (local dev/beta).
 */
export function isPublicReleaseBuild(opts?: ResolveAnnaFeatureFlagsOptions): boolean {
  if (typeof opts?.isPublicRelease === "boolean") {
    return opts.isPublicRelease;
  }
  const env = opts?.env ?? readAmbientEnv();
  if (env) {
    const explicitPublic = parseFeatureFlagBool(env[ANNA_FEATURE_FLAG_ENV_KEYS.publicRelease]);
    if (explicitPublic !== undefined) return explicitPublic;
    const channel = env[ANNA_FEATURE_FLAG_ENV_KEYS.releaseChannel]?.trim().toLowerCase();
    if (channel === "public" || channel === "release") return true;
    if (channel === "local" || channel === "dev" || channel === "beta") return false;
  }
  if (opts?.buildMetaPublic === true) {
    return true;
  }
  return readBuildTimePublicFlag();
}

/**
 * Resolves effective ANNA V2 feature flags with strict precedence:
 *   1. `opts.overrides[flag]` (explicit code/test override)
 *   2. Per-flag env override (`ANNA_FF_V2_*`, plus legacy `ANNA_ORCH_V2_PROBE` for `v2Probe`)
 *   3. Build-channel default (`PUBLIC_RELEASE_FEATURE_FLAG_DEFAULTS` vs `LOCAL_DEV_FEATURE_FLAG_DEFAULTS`)
 */
export function resolveAnnaFeatureFlags(opts?: ResolveAnnaFeatureFlagsOptions): AnnaFeatureFlags {
  const env = opts?.env ?? readAmbientEnv();
  const base = isPublicReleaseBuild(opts)
    ? PUBLIC_RELEASE_FEATURE_FLAG_DEFAULTS
    : LOCAL_DEV_FEATURE_FLAG_DEFAULTS;

  const envOrch = parseFeatureFlagBool(env?.[ANNA_FEATURE_FLAG_ENV_KEYS.v2Orchestration]);
  const envMem = parseFeatureFlagBool(env?.[ANNA_FEATURE_FLAG_ENV_KEYS.v2Memory]);
  const envFwd = parseFeatureFlagBool(env?.[ANNA_FEATURE_FLAG_ENV_KEYS.v2ForwardCard]);
  const envProbe =
    parseFeatureFlagBool(env?.[ANNA_FEATURE_FLAG_ENV_KEYS.v2Probe]) ??
    parseFeatureFlagBool(env?.[ANNA_FEATURE_FLAG_ENV_KEYS.v2ProbeLegacy]);

  return {
    v2Orchestration: opts?.overrides?.v2Orchestration ?? envOrch ?? base.v2Orchestration,
    v2Memory: opts?.overrides?.v2Memory ?? envMem ?? base.v2Memory,
    v2ForwardCard: opts?.overrides?.v2ForwardCard ?? envFwd ?? base.v2ForwardCard,
    v2Probe: opts?.overrides?.v2Probe ?? envProbe ?? base.v2Probe,
  };
}
