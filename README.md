<p align="center">
  <img src="./assets/anna-logo-dark.svg" width="72" alt="ANNA Logo" />
</p>

<h1 align="center">ANNA</h1>

<p align="center">
  <strong>Local-first native AI orchestration workbench</strong><br />
  <code>v0.1.00</code> · Two-tier control plane · Isolated Git worktrees · Sub-20 MB native Rust UI · Optional E2EE relay
</p>

<p align="center">
  <a href="./README.zh-CN.md">简体中文</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#features">Features</a> ·
  <a href="#getting-started">Getting Started</a> ·
  <a href="#footprint--benchmarks">Footprint</a> ·
  <a href="./LICENSE">MIT License</a>
</p>

---

ANNA is a local-first orchestration workbench for running, isolating, and reviewing multiple AI coding agents from one calm native desktop app—with an optional self-hosted end-to-end encrypted relay for remote pairing.

Unlike browser-based shells or nested multi-layer agent hierarchies, ANNA keeps the architecture deliberately small: **one global orchestrator (`ANNA`) dispatching project workers in isolated Git worktrees**, powered by a decoupled local daemon (`annad`) and a **native Rust `nsh` desktop binary under 20 MB** (zero Electron, zero WebView).

---

## Architecture

```mermaid
flowchart TB
  subgraph Client["Native Desktop Client"]
    Desktop["Desktop App (nsh / Rust Direct2D & AppKit)<br/>< 20 MB standalone binary"]
  end

  subgraph Core["Local Control Plane · annad (Bun + SQLite + WS JSON-RPC)"]
    Orch["Single Global Orchestrator (ANNA)<br/>Task Cards · Decision Gates · Global Memory"]
    MCP["Scoped MCP Gateway & Visual Review Proxy"]
    WT["Worktree Manager & Merge Pipeline<br/>Win32 Job Objects · Port Offsets"]
    Plugins["Plugin Host Runtime<br/>.annaplugin protocol"]
  end

  subgraph Workers["Isolated Project Workers (Git Worktrees)"]
    W1["Worker A · wt-feature-a<br/>Claude / Codex / OpenCode / Antigravity"]
    W2["Worker B · wt-bugfix-b<br/>Parallel Arena / Fork / Retry"]
  end

  subgraph Remote["Optional Remote Transport"]
    Relay["E2EE Relay (Cloudflare Workers + Durable Objects)"]
    Peer["Peer ANNA Nodes"]
  end

  Desktop <-->|"Local WS JSON-RPC"| Orch
  Relay <--> Orch
  Peer <-->|"Peer Federation"| Orch
  Orch --> WT
  Orch --> MCP
  Orch --> Plugins
  WT --> W1
  WT --> W2
```

### Design Principles

- **Two-tier topology only**: `ANNA (global orchestrator) -> Project Workers`. No hidden middle-management "project captain" chat layers.
- **Worktree isolation by default**: Every worker edits inside its own Git worktree with Win32 Job Object process-tree tracking and port offset isolation, then lands via a controlled merge pipeline.
- **Decoupled daemon (`annad`)**: Desktop restarts, theme switches, or remote disconnects do not interrupt running agents, SQLite state, or MCP tools.
- **Single source of truth (`@anna/shared`)**: DTOs, Zod schemas, RPC contracts, state classifiers, and calendar/quota/deliverable logic live in one shared package across desktop and daemon.
- **Clean fresh-install defaults**: Starts with zero preloaded demo projects, roles, or personal settings (Stone Light theme, dark left rail, 12px radius, English locale, alphabetical A–Z open-source notices).

---

## Features

- **Multi-CLI Agent Drivers**: Unified adapter layer over ACP/JSONL streams for **Claude Code**, **Codex**, **OpenCode**, and **Antigravity**, with parallel Arena (Best-of-N) comparison, Fork, Retry, and stall detection.
- **Sub-20 MB Native Desktop (`nsh`)**: Compiled directly on the Rust `nsh` engine (Direct2D / DirectWrite on Windows, AppKit on macOS) with QuickJS + TSX—no bundled Chromium, no WebView tax.
- **Stone Light & Stone Dark Themes**: Calm neutral matte surfaces with subtle grain texture, collapsible settings cards, neutral tool status bars, and unified diff return stack.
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
│   └── desktop/        # Native desktop client (nsh Rust D2D/DWrite + QuickJS + TSX)
├── packages/
│   ├── daemon/         # Core daemon annad (Bun + SQLite + WS JSON-RPC + MCP)
│   ├── shared/         # Shared domain types, Zod schemas, RPC & event contracts
│   └── relay/          # Optional Cloudflare Workers + Durable Objects E2EE relay
├── scripts/            # Daemon bundler, portable build, nsh patches & guardrails
├── assets/             # Logos, wordmarks & platform icons
├── LICENSE             # MIT License
└── THIRD_PARTY_NOTICES.md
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

ANNA incorporates architectural patterns and engineering mechanisms inspired by these MIT-licensed open-source projects (see [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md) for the complete alphabetical list of 18 notices):

- [`0xfe-project/eta`](https://github.com/0xfe-project/eta) — Wire protocol envelopes, ACP stdio runtime, cold JSONL storage, scoped MCP
- [`huacnlee/noop`](https://github.com/huacnlee/noop) — Decision gate lifecycle, stall detector, worktree merge pipeline, JSONL parsers
- [`stablyai/orca`](https://github.com/stablyai/orca) — Multi-CLI Arena (Best-of-N), Fork/Retry/Discard primitives, worktree hooks

---

## License

Released under the [MIT License](./LICENSE).
