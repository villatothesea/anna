# Third-Party Notices

ANNA incorporates architectural patterns and engineering mechanisms inspired by the following open-source MIT-licensed projects:

## 0xfe-project/eta (MIT License)
- Wire protocol RPC/event envelope structure (`packages/client-wire-proto`)
- ACP stdio JSON-RPC runtime concepts (`packages/eta-runtime-acp`, `packages/eta-harness`)
- Cold JSONL event storage separation (`packages/eta-storage-jsonl`)
- Scoped MCP server design (`packages/eta-mcp`)

## huacnlee/noop (MIT License)
- Persistent decision gate and approval lifecycle (`src/decisions.ts`)
- Stall detector and 3-strike no-progress guard (`src/stall.ts`)
- Controlled git worktree lifecycle, isolation, and 4-step merge pipeline (`src/workspaces.ts`, `src/test-isolation.ts`, `src/merge.ts`)
- Codex and Antigravity JSONL stream output parsers (`src/codex-output.ts`, `src/agy-output.ts`)

## stablyai/orca (MIT License)
- Multi-CLI Fan-out Arena (Best-of-N) parallel comparison, winner merge, and runner-up auto-discard workflow
- Sub-agent parallel experiment primitives (`Fork` with dirty state clone, `Retry` from clean base, `Discard` cleanup)
- Automated worktree environment warm-up hooks (`.anna/setup` / `.anna/teardown` and untracked `.env` copy)
