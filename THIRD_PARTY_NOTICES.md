# Third-Party Notices

> Listed alphabetically by project name (A–Z) / 按项目名称首字母顺序排列（A–Z）

ANNA's desktop app, local daemon, mobile companion, bundled fonts/icons, and built-in managed tools include or integrate the following open-source projects:

## Agent Client Protocol SDK (@agentclientprotocol/sdk) (Apache-2.0)
- Agent Client Protocol (ACP) unified CLI agent session protocol implementation (`packages/daemon`).

## Bun (MIT)
- High-performance JavaScript / TypeScript runtime powering the local `annad` daemon.

## Capacitor (MIT)
- Cross-platform native mobile bridge and live-update wrapper runtime (`@capacitor/core`, `@capacitor/android` in `apps/mobile-demo`).

## croner (MIT)
- Lightweight zero-dependency cron scheduling expression engine (`packages/daemon`).

## FastSH (QwinkleTee/fastsh) (MIT)
- High-speed Windows Worker MCP shell runtime avoiding subshell cold-start overhead (`packages/daemon/src/fastshManager.ts`).

## Helix Mono (SIL OFL 1.1)
- Bundled open-source monospace typeface (`HelixMono-Medium.ttf`, `HelixMono-Bold.ttf`; license copy at `apps/desktop/src/assets/fonts/HelixMono-OFL.txt`) powering crisp code, metrics, and UI typography across ANNA.

## huacnlee/cargo (MIT OR Apache-2.0)
- Managed Rust Cargo fork sharing build targets and caches across Git worktrees with automatic disk footprint caps (`packages/daemon/src/cargoCacheManager.ts`).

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

## Zod (MIT)
- Runtime schema validation library for cross-client RPC payloads, configuration, and plugin manifests (`packages/shared`, `packages/daemon`).
