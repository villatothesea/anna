<p align="center">
  <img src="./assets/anna-logo-dark.svg" width="72" alt="ANNA Logo" />
</p>

<h1 align="center">ANNA</h1>

<p align="center">
  <strong>Local-first native AI orchestration workbench</strong><br />
  <code>v0.1.01</code> · Two-tier control plane · Isolated Git worktrees · Sub-20 MB native Rust UI · Optional E2EE relay
</p>

<p align="center">
  <a href="https://github.com/villatothesea/anna/actions/workflows/ci.yml"><img src="https://github.com/villatothesea/anna/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://anna.quair.one"><img src="https://img.shields.io/badge/Live_Demo-anna.quair.one-2F6F4E?style=flat" alt="Live Demo" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg?style=flat" alt="MIT License" /></a>
</p>

<p align="center">
  <a href="./README.zh-CN.md">简体中文</a> ·
  <a href="https://anna.quair.one">Live Demo</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#theme-showcase">Theme Showcase</a> ·
  <a href="#features">Features</a> ·
  <a href="#getting-started">Getting Started</a> ·
  <a href="#footprint--benchmarks">Footprint</a> ·
  <a href="#acknowledgments">Acknowledgments</a> ·
  <a href="./LICENSE">MIT License</a>
</p>

---

ANNA is a local-first orchestration workbench for running, isolating, and reviewing multiple AI coding agents from one calm native desktop app—with an optional self-hosted end-to-end encrypted relay for remote pairing.

Unlike browser-based shells or nested multi-layer agent hierarchies, ANNA keeps the architecture deliberately small: **one global orchestrator (`ANNA`) dispatching project workers in isolated Git worktrees**, powered by a decoupled local daemon (`annad`) and a **native Rust `nsh` desktop binary under 20 MB** (zero Electron, zero WebView).

---

## Architecture

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/architecture-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="assets/architecture-light.svg" />
  <img alt="ANNA Architecture" src="assets/architecture-light.svg" width="100%" />
</picture>

### Design Principles

- **Two-tier topology only**: `ANNA (global orchestrator) -> Project Workers`. No hidden middle-management "project captain" chat layers.
- **Worktree isolation by default**: Every worker edits inside its own Git worktree with Win32 Job Object process-tree tracking and port offset isolation, then lands via a controlled merge pipeline.
- **Decoupled daemon (`annad`)**: Desktop restarts, theme switches, or remote disconnects do not interrupt running agents, SQLite state, or MCP tools.
- **Single source of truth (`@anna/shared`)**: DTOs, Zod schemas, RPC contracts, state classifiers, and calendar/quota/deliverable logic live in one shared package across desktop and daemon.

---

## Theme Showcase

Six captures across five calibrated matte palettes rendered with genuine native `nsh` components — covering the main workbench, worker task checklists, cross-channel release matrix, workspace theming, calendar & agenda, and live token audit:

| **Stone Light · Workbench** | **Stone Dark · Worker & Checklist** | **Forest · Release Matrix** |
| :---: | :---: | :---: |
| <img src="assets/screenshots/demo-01-main-stone-light.png" alt="ANNA Stone Light theme — 3-pane global orchestrator workbench" width="100%" /> | <img src="assets/screenshots/demo-02-agent-stone-dark.png" alt="ANNA Stone Dark theme — Worker session with expanded task checklist" width="100%" /> | <img src="assets/screenshots/demo-03-release-forest.png" alt="ANNA Forest theme — Cross-channel release matrix and watermarks" width="100%" /> |
| 3-pane global hub with deliverables, active rounds & pending releases | `#2B2F34 + #1A1D1F` dark surface inside a worker session with expanded checklist | Sage rail with channel watermarks and cross-channel release matrix |
| **Ocean · Workspace Settings** | **Canyon · Calendar & Agenda** | **Glacier · Audit & Stats** |
| <img src="assets/screenshots/demo-04-settings-ocean.png" alt="ANNA Ocean theme — Workspace settings with live theme & layout cards" width="100%" /> | <img src="assets/screenshots/demo-05-calendar-canyon.png" alt="ANNA Canyon theme — Calendar month view and scheduled AI tasks" width="100%" /> | <img src="assets/screenshots/demo-06-audit-glacier.png" alt="ANNA Glacier theme — Token audit, cache hit rate & model stats" width="100%" /> |
| Live theme token preview, accent swatches & collapsible layout cards | Terracotta rail with month grid, lunar dates & checkable AI Auto notes | Cool dark palette showing real token telemetry, filters & throughput |

---

## Features

- **Multi-CLI Agent Drivers**: Unified adapter layer over ACP/JSONL streams for **Claude Code**, **Codex**, **OpenCode**, and **Antigravity**, with parallel Arena (Best-of-N) comparison, Fork, Retry, and stall detection.
- **Sub-20 MB Native Desktop (`nsh`)**: Compiled directly on the Rust `nsh` engine (Direct2D / DirectWrite on Windows, AppKit on macOS) with QuickJS + TSX—no bundled Chromium, no WebView tax.
- **Multi-Theme Matte Aesthetic**: **Stone Light**, **Stone Dark**, **Forest**, **Ocean**, **Canyon**, and **Glacier** (8 built-in matte palettes total) with anti-Moiré matte grain texture, collapsible settings cards, neutral tool status bars, and unified diff return stack.
- **Ephemeral `/side` Drawer**: Composer-anchored side thread for quick follow-up questions and context checks without polluting the main task conversation.
- **Visual Pin Review**: Local preview proxy with Shadow DOM pin annotations (`visualReview.*`) to point directly at UI issues and submit structured review loops back to the active worker.
- **E2EE Relay & Peer Federation**: Optional self-hosted Cloudflare Workers + SQLite Durable Objects relay (`packages/relay`) for remote pairing and peer ANNA workstation sync.
- **Plugin Host Runtime (`.annaplugin`)**: Capability-scoped native plugin host with unified 44px custom-chrome tool windows.
- **Local-First Storage**: SQLite with pure incremental migrations, separated cold JSONL event logs, and redaction-aware diagnostics export.

---

## Footprint & Benchmarks

We separate **binary size** from **runtime committed private memory (`PrivateUsage`)** and never treat `EmptyWorkingSet`-flushed `WS` numbers as steady-state RAM.

| Metric | Value | Notes |
| --- | --- | --- |
| Desktop binary (`ANNA.exe`) | **19.7 MB** (`< 20 MB`) | Portable Windows x64 `nsh` binary; zero Electron / WebView |
| `annad` idle-to-soak delta (`ΔPriv`) | **+2.3 ~ +3.1 MiB** | Verified by `t92` G7 gate (50 warmup + 100 RPC soak rounds, budget `≤ +15 MiB`) |
| `audit.list(500)` compact RPC payload | **82.8 KB** | Down from `1,373.5 KB` (`full`) and `207.9 KB` (`summary`); budget `≤ 120 KB` |
| Desktop `ANNA.exe` steady-state `Priv` target (3K UMA) | **~145–165 MiB** | Measured at `3072×1920 @ 2.0×` including SwapChain/glyph GPU surfaces |
| `annad` (`bun --smol`) steady-state `Priv` target | **~195–210 MiB** | Windows x64 `bun.exe` carries a ~55 MB base runtime footprint; forced `--smol` |

> Running AI CLI workers (ACP subprocesses) accounts for separate memory outside ANNA itself depending on which agent CLI you use.

---

## Repository Structure

```text
anna/
├── apps/
│   └── desktop/            # Native desktop client (nsh Rust D2D/DWrite + QuickJS + TSX)
├── packages/
│   ├── daemon/             # Core daemon annad (Bun + SQLite + WS JSON-RPC + MCP)
│   ├── shared/             # Shared domain types, Zod schemas, RPC & event contracts
│   └── relay/              # Optional Cloudflare Workers + Durable Objects E2EE relay
├── scripts/                # Daemon bundler, portable build, nsh patches & guardrails
├── assets/
│   ├── architecture-*.svg  # Dual-theme vector architecture diagrams (light & dark)
│   ├── screenshots/        # 6 real-component captures across 5 themes (Stone, Forest, Ocean, Canyon, Glacier)
│   └── anna-*.{svg,png,ico,icns}
├── LICENSE                 # MIT License
└── THIRD_PARTY_NOTICES.md  # Alphabetical A–Z notices (15 dependencies, assets & tools)
```

---

## Getting Started

### Prerequisites

- [Bun](https://bun.sh/) `>= 1.2`
- [`nsh`](https://nsh.dev/) CLI (for building and testing the native desktop app)
- Git (with worktree support)

### 1. Install Dependencies

```bash
bun install
```

### 2. Run or Bundle the Daemon

```bash
# Dev mode
bun run dev:daemon

# Bundle single-file annad.js to dist/annad.js
bun run build:daemon
```

### 3. Typecheck & Run Headless Tests

```bash
# Shared + Daemon typecheck
bun run typecheck

# Daemon unit tests (headless, 30s timeout)
bun run test

# Desktop perf guardrail check
bun run verify:desktop-guardrails

# Desktop typecheck & headless tests
cd apps/desktop
bunx tsc --noEmit
nsh test
```

### 4. Optional: Self-Host the E2EE Relay

See [`packages/relay/README.md`](./packages/relay/README.md) or run:

```bash
cd packages/relay
bunx wrangler deploy
# Optional shared secret:
bunx wrangler secret put RELAY_SECRET
```

---

## Acknowledgments

ANNA includes or integrates **15 open-source dependencies, bundled assets, and managed tools**. See [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md) for the complete alphabetical (A–Z) list and license details:

| Project | License | Role |
| --- | --- | --- |
| Agent Client Protocol SDK (`@agentclientprotocol/sdk`) | Apache-2.0 | Unified ACP CLI agent session protocol (`packages/daemon`) |
| Bun | MIT | JavaScript / TypeScript runtime powering `annad` |
| Capacitor | MIT | Mobile companion native bridge runtime (`@capacitor/core`, `@capacitor/android`) |
| croner | MIT | Zero-dependency cron expression engine (`packages/daemon`) |
| FastSH (`QwinkleTee/fastsh`) | MIT | High-speed Windows Worker MCP shell runtime |
| Helix Mono | SIL OFL 1.1 | Bundled monospace typeface (`Medium` / `Bold`) |
| `huacnlee/cargo` | MIT OR Apache-2.0 | Managed Rust Cargo fork for shared worktree build caches |
| jsQR | Apache-2.0 | Local QR code decoder for mobile LAN/relay pairing |
| Model Context Protocol SDK (`@modelcontextprotocol/sdk`) | MIT | MCP tool gateway and bidirectional transport (`packages/daemon`) |
| nsh | Apache-2.0 | Rust native desktop rendering & UI framework (`apps/desktop`) |
| parse-diff | MIT | Structured Unified Diff patch parser (`packages/daemon`) |
| React | MIT | Mobile companion UI framework (`react`, `react-dom`) |
| Solar Icons | CC BY 4.0 | Solar Linear 24×24 SVG icon set by 480 Design |
| SQLite | Public Domain | Embedded transactional SQL engine via `bun:sqlite` WAL |
| Zod | MIT | Runtime schema validation (`packages/shared`, `packages/daemon`) |

---

## License

Released under the [MIT License](./LICENSE).
