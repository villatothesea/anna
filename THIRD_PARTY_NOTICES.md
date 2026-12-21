# Third-Party Notices

> Listed alphabetically by project name (A–Z) / 按项目名称首字母顺序排列（A–Z）

ANNA's desktop app, local daemon, mobile companion, bundled fonts/icons, built-in recommended tools, and architectural acknowledgements include, integrate, or credit the following open-source projects:

## Agent Client Protocol SDK (@agentclientprotocol/sdk) (Apache-2.0)
- Agent Client Protocol (ACP) unified CLI agent session protocol implementation (`packages/daemon`).

## Bun (MIT)
- High-performance JavaScript / TypeScript runtime powering the local `annad` daemon.

## Capacitor (MIT)
- Cross-platform native mobile bridge and live-update wrapper runtime (`@capacitor/core`, `@capacitor/android` in `apps/mobile-demo`).

## croner (MIT)
- Lightweight zero-dependency cron scheduling expression engine (`packages/daemon`).

## eta (0xfe-project/eta) (MIT)
- Architectural reference for wire protocol RPC/event envelope structure (`packages/client-wire-proto`), ACP stdio JSON-RPC runtime concepts (`packages/eta-runtime-acp`, `packages/eta-harness`), cold JSONL event storage separation (`packages/eta-storage-jsonl`), and scoped MCP server design (`packages/eta-mcp`).

## FastSH (QwinkleTee/fastsh) (MIT)
- High-speed Windows Worker MCP shell runtime avoiding subshell cold-start overhead (`packages/daemon/src/fastshManager.ts`).

## Helix Mono (SIL OFL 1.1)
- Bundled open-source monospace typeface (`HelixMono-Medium.ttf`, `HelixMono-Bold.ttf`; license copy at `apps/desktop/src/assets/fonts/HelixMono-OFL.txt`) powering crisp code, metrics, and UI typography across ANNA.

## huacnlee/cargo (MIT OR Apache-2.0)
- Managed Rust Cargo fork sharing build targets and caches across Git worktrees with automatic disk footprint caps (`packages/daemon/src/cargoCacheManager.ts`).

## huacnlee/noop (MIT)
- Architectural reference for persistent decision gates and approval lifecycle (`src/decisions.ts`), stall detection and 3-strike no-progress guard (`src/stall.ts`), controlled git worktree lifecycle and 4-step merge pipeline (`src/workspaces.ts`, `src/test-isolation.ts`, `src/merge.ts`), and Codex / Antigravity JSONL stream output parsers (`src/codex-output.ts`, `src/agy-output.ts`).

## jsQR (Apache-2.0)
- Local QR code decoder for mobile LAN and relay pairing (`apps/mobile-demo`).

## Model Context Protocol SDK (@modelcontextprotocol/sdk) (MIT)
- Model Context Protocol (MCP) tool gateway and bidirectional transport stack (`packages/daemon`).

## nsh (Apache-2.0)
- Rust native desktop rendering & UI framework providing Direct2D / DirectWrite / GPUI high-FPS drawing and a lean QuickJS runtime (`apps/desktop`).

## parse-diff (MIT)
- Structured Unified Diff patch parser library (`packages/daemon`).

## React (MIT)
- UI framework powering the mobile companion remote (`react`, `react-dom` in `apps/mobile-demo`).

## Solar Icons (CC BY 4.0)
- Solar Linear 24×24 SVG icon set by 480 Design (`apps/desktop/src/assets/icons/`, `apps/desktop/src/components/Icons.tsx`) powering ANNA's monochrome UI iconography.

## SQLite (Public Domain)
- Embedded transactional SQL database engine (via `bun:sqlite` WAL mode) storing local workspace state, memory, and event journals.

## stablyai/orca (MIT)
- Architectural reference for multi-CLI Fan-out Arena (Best-of-N) parallel comparison, winner merge, and runner-up auto-discard workflow; sub-agent parallel experiment primitives (`Fork`, `Retry`, `Discard`); and automated worktree environment warm-up hooks (`.anna/setup` / `.anna/teardown` and untracked `.env` copy).

## Zod (MIT)
- Runtime schema validation library for cross-client RPC payloads, configuration, and plugin manifests (`packages/shared`, `packages/daemon`).
