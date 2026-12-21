<p align="center">
  <img src="./assets/anna-logo-dark.svg" width="72" alt="ANNA Logo" />
</p>

<h1 align="center">ANNA</h1>

<p align="center">
  <strong>本地优先的原生 AI 编排工作台</strong><br />
  <code>v0.1.00</code> · 双层解耦控制面 · Git Worktree 隔离执行 · &lt; 20 MB 原生 Rust 桌面端 · 可选 E2EE 中继
</p>

<p align="center">
  <a href="./README.md">English</a> ·
  <a href="#架构总览">架构总览</a> ·
  <a href="#核心特性">核心特性</a> ·
  <a href="#体积与内存实测口径">体积与内存</a> ·
  <a href="#本地开发与构建">本地开发</a> ·
  <a href="./LICENSE">MIT 协议</a>
</p>

---

ANNA 是一个本地优先的 AI 编程代理编排工作台，让你在一个安静、克制的原生桌面端里统一调度、隔离执行并审阅多个项目 Worker，并可通过可选的自托管端到端加密中继实现远程配对。

不同于数百兆的 Electron/WebView 套壳方案，也不同于层层嵌套的复杂代理拓扑，ANNA 刻意保持精简：**全局仅保留「ANNA 单一总控 -> 项目 Worker」两层架构**，由独立常驻守护进程 `annad` 与 **不足 20 MB 的 Rust `nsh` 原生单二进制桌面端**共同驱动。

---

## 架构总览

```mermaid
flowchart TB
  subgraph Client["原生桌面客户端"]
    Desktop["桌面端 (nsh / Rust Direct2D & AppKit)<br/>< 20 MB 单二进制，零 Electron/WebView"]
  end

  subgraph Core["本地控制面 · annad (Bun + SQLite + WS JSON-RPC)"]
    Orch["ANNA 全局总控<br/>任务卡 · 审批门禁 · 全局记忆"]
    MCP["受限 MCP 网关 & 视觉批注预览代理"]
    WT["Worktree 隔离与受控合并流水线<br/>Win32 Job Object · 端口偏移隔离"]
    Plugins["原生插件宿主运行时<br/>.annaplugin 协议"]
  end

  subgraph Workers["隔离项目 Worker (Git Worktrees)"]
    W1["Worker A · wt-feature-a<br/>Claude / Codex / OpenCode / Antigravity"]
    W2["Worker B · wt-bugfix-b<br/>并行 Arena 选胜 / Fork / Retry"]
  end

  subgraph Remote["可选远程传输层"]
    Relay["E2EE 中继 (Cloudflare Workers + Durable Objects)"]
    Peer["对等 ANNA 远程节点"]
  end

  Desktop <-->|"本地 WS JSON-RPC"| Orch
  Relay <--> Orch
  Peer <-->|"节点互传与汇总"| Orch
  Orch --> WT
  Orch --> MCP
  Orch --> Plugins
  WT --> W1
  WT --> W2
```

### 核心设计原则

- **两层架构铁律**：仅保留 `ANNA 全局总控 -> 项目 Worker`，不引入冗余的中间「项目主控」对话层。
- **默认 Worktree 隔离**：每个 Worker 在独立 Git Worktree 内施工，配合 Win32 Job Object 进程树回收与端口偏移隔离，经受控合并流水线合入主干。
- **前后端双层解耦 (`annad`)**：桌面端重启、主题切换或远程断连不会中断正在运行的任务、SQLite 状态或 MCP 工具。
- **跨端单一真相源 (`@anna/shared`)**：DTO、Zod Schema、RPC 契约、状态分类、日历/配额/交付物算法统一收口，杜绝逻辑漂移。
- **纯净首装默认值**：开箱零预置演示项目、零预置角色/分组、零个人配置（Stone Light 浅色主题、深色左栏、12px 圆角、英文界面，并按 A–Z 字母序展示开源致谢清单）。

---

## 核心特性

- **多 CLI 统一驱动**：基于 ACP/JSONL 流协议适配 **Claude Code**、**Codex**、**OpenCode** 与 **Antigravity**，支持并行 Arena（Best-of-N）对比选胜、Fork、Retry 与停滞检测。
- **< 20 MB 原生桌面端 (`nsh`)**：由 Rust `nsh` 图形引擎直接绘制（Windows Direct2D / DirectWrite、macOS AppKit），配合 QuickJS + TSX，零 Electron、零 WebView。
- **Stone Light & Stone Dark 主题**：克制中性哑光质感与抗摩尔纹微纹理，统一可折叠设置卡片、中性工具状态条与 Diff 返回栈。
- **`/side` 临时旁白抽屉**：锚定在输入框上方的轻量临时对话，用于随手追问或核对上下文，不污染主任务对话流。
- **可视化钉点批注 (`visualReview.*`)**：内置本地预览代理与 Shadow DOM 钉点批注覆盖层，直接在页面上标记问题并结构化回传当前 Worker。
- **E2EE 中继与远程节点**：可选自托管 Cloudflare Workers + SQLite Durable Objects 中继（`packages/relay`），支持多台 ANNA 主机间对等互传、偏好持久化与简报聚合。
- **插件宿主运行时 (`.annaplugin`)**：能力授权隔离的原生插件宿主与统一 44px 自绘顶栏窗口规范。
- **本地优先与安全兼容**：SQLite 纯增量迁移、冷 JSONL 事件日志分离，以及支持脱敏规则的诊断包导出。

---

## 体积与内存实测口径

我们严格区分**安装包/单二进制体积**与**运行时已提交私有内存（`PrivateUsage`）**，绝不以 `EmptyWorkingSet` 后的 `WS` 读数充当稳态内存指标。

| 指标 | 数值 | 说明 |
| --- | --- | --- |
| 桌面端单二进制 (`ANNA.exe`) | **19.7 MB**（`< 20 MB`） | Windows x64 便携版 `nsh` 原生二进制，零 Electron / WebView |
| `annad` 浸泡增量 (`ΔPriv`) | **+2.3 ~ +3.1 MiB** | `t92` G7 门禁实测（50 轮预热 + 100 轮压测，硬预算 `≤ +15 MiB`） |
| `audit.list(500)` 紧凑包体积 | **82.8 KB** | 较 `full`（`1,373.5 KB`）与 `summary`（`207.9 KB`）大幅压缩（硬预算 `≤ 120 KB`） |
| `ANNA.exe` 稳态 `Priv` 目标（3K UMA） | **约 145–165 MiB** | `3072×1920 @ 2.0×` 实测基线，含多缓冲 SwapChain / 字形纹理显存底座 |
| `annad`（`bun --smol`）稳态 `Priv` 目标 | **约 195–210 MiB** | Windows x64 空 `bun.exe` 基础开销约 `55 MB`，已强制启用 `--smol` |

> 各并发 AI CLI Worker（ACP 子进程）的内存占用独立于 ANNA 本体之外，取决于所选用的底层 CLI。

---

## 目录结构

```text
anna/
├── apps/
│   └── desktop/        # 原生桌面客户端 (nsh Rust D2D/DWrite + QuickJS + TSX)
├── packages/
│   ├── daemon/         # 核心守护进程 annad (Bun + SQLite + WS JSON-RPC + MCP)
│   ├── shared/         # 跨端共享领域类型、Zod Schema 与 RPC/事件契约
│   └── relay/          # 可选 Cloudflare Workers + Durable Objects E2EE 中继
├── scripts/            # Daemon 打包、便携版构建、nsh 补丁与量化守卫脚本
├── assets/             # LOGO、深浅字标与多平台图标
├── LICENSE             # MIT 开源协议
└── THIRD_PARTY_NOTICES.md
```

---

## 本地开发与构建

### 环境要求

- [Bun](https://bun.sh/) `>= 1.2`
- [`nsh`](https://nsh.dev/) CLI（桌面端构建与无头测试）
- Git（支持 Worktree）

### 1. 安装依赖

```bash
bun install
```

### 2. 开发启动与打包守护进程

```bash
# 开发模式
bun run dev:daemon

# 打包单文件 dist/annad.js
bun run build:daemon
```

### 3. 类型检查与无头单测

```bash
# 共享层与守护进程类型检查
bun run typecheck

# 守护进程全量无头单测（30s 超时）
bun run test

# 桌面端性能护栏检查
bun run verify:desktop-guardrails

# 桌面端类型检查与后台无头单测
cd apps/desktop
bunx tsc --noEmit
nsh test
```

### 4. 可选：部署私有 E2EE 中继

详见 [`packages/relay/README.md`](./packages/relay/README.md)，或直接运行：

```bash
cd packages/relay
bunx wrangler deploy
# 可选设置共享密钥：
bunx wrangler secret put RELAY_SECRET
```

---

## 致谢

ANNA 的部分工程机制与架构设计受以下 MIT 开源项目启发（完整的 18 项 A–Z 开源声明见 [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)）：

- [`0xfe-project/eta`](https://github.com/0xfe-project/eta) — Wire 协议信封、ACP stdio 运行时、冷 JSONL 存储、作用域 MCP
- [`huacnlee/noop`](https://github.com/huacnlee/noop) — 决策审批门禁、停滞检测、Worktree 合并流水线、JSONL 流解析器
- [`stablyai/orca`](https://github.com/stablyai/orca) — 多 CLI Arena（Best-of-N）、Fork/Retry/Discard 原语、Worktree 钩子

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
