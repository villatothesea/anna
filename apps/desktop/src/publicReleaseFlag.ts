/**
 * Build-time channel marker stamped by `scripts/package-portable.ps1 -PublicRelease`.
 *
 * Defaults to `false` in source for local dev / beta builds. During `-PublicRelease` packaging,
 * `package-portable.ps1` sets this to `true` before `nsh build --release` (and restores the
 * source file in `finally`) so Frame 0 on desktop resolves all V2 feature flags to `false`
 * BEFORE `system.hello` returns (zero flash of V2 views or badges).
 */
export const ANNA_PUBLIC_RELEASE_BUILD = false;

if (ANNA_PUBLIC_RELEASE_BUILD) {
  (globalThis as { __ANNA_PUBLIC_RELEASE__?: boolean }).__ANNA_PUBLIC_RELEASE__ = true;
}
