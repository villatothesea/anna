<p align="center">
  <img src="./assets/anna-logo-dark.svg" width="72" alt="ANNA Logo" />
</p>

<h1 align="center">ANNA</h1>

<p align="center">
  <strong>本地优先的原生 AI 编排工作台</strong><br />
  <code>v0.1.01</code> · 双层解耦控制面 · Git Worktree 隔离执行 · &lt; 20 MB 原生 Rust 桌面端 · 可选 E2EE 中继
</p>

<p align="center">
  <a href="https://github.com/villatothesea/anna/actions/workflows/ci.yml"><img src="https://github.com/villatothesea/anna/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://anna.quair.one"><img src="https://img.shields.io/badge/Live_Demo-anna.quair.one-2F6F4E?style=flat" alt="官网 Live Demo" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg?style=flat" alt="MIT License" /></a>
</p>

<p align="center">
  <a href="./README.md">English</a> ·
  <a href="https://anna.quair.one">官网 / Live Demo</a> ·
  <a href="#架构总览">架构总览</a> ·
  <a href="#多主题实机预览">多主题预览</a> ·
  <a href="#核心特性">核心特性</a> ·
  <a href="#体积与内存实测口径">体积与内存</a> ·
  <a href="#本地开发与构建">本地开发</a> ·
  <a href="#开源致谢">开源致谢</a> ·
  <a href="./LICENSE">MIT 协议</a>
</p>

---

ANNA 是一个本地优先的 AI 编程代理编排工作台，让你在一个安静、克制的原生桌面端里统一调度、隔离执行并审阅多个项目 Worker，并可通过可选的自托管端到端加密中继实现远程配对。

不同于数百兆的 Electron/WebView 套壳方案，也不同于层层嵌套的复杂代理拓扑，ANNA 刻意保持精简：**全局仅保留「ANNA 单一总控 -> 项目 Worker」两层架构**，由独立常驻守护进程 `annad` 与 **不足 20 MB 的 Rust `nsh` 原生单二进制桌面端**共同驱动。

---

## 架构总览

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/architecture-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="assets/architecture-light.svg" />
  <img alt="ANNA Architecture" src="assets/architecture-light.svg" width="100%" />
</picture>

### 核心设计原则

- **两层架构铁律**：仅保留 `ANNA 全局总控 -> 项目 Worker`，不引入冗余的中间「项目主控」对话层。
- **默认 Worktree 隔离**：每个 Worker 在独立 Git Worktree 内施工，配合 Win32 Job Object 进程树回收与端口偏移隔离，经受控合并流水线合入主干。
- **前后端双层解耦 (`annad`)**：桌面端重启、主题切换或远程断连不会中断正在运行的任务、SQLite 状态或 MCP 工具。
- **跨端单一真相源 (`@anna/shared`)**：DTO、Zod Schema、RPC 契约、状态分类、日历/配额/交付物算法统一收口，杜绝逻辑漂移。

---

## 多主题实机预览

基于原生 `nsh` 真组件渲染的 6 张 × 5 套哑光主题实机示例图，覆盖三栏主工作台、Worker 轮次卡清单、跨端发版矩阵、工作区外观设置、日历日程与真实审计统计：

| **磐石浅色 · 三栏主界面** | **磐石深色 · Worker 与清单** | **林境 · 跨端发版矩阵** |
| :---: | :---: | :---: |
| <img src="assets/screenshots/demo-01-main-stone-light.png" alt="ANNA 磐石浅色主题 — 三栏主工作台全景" width="100%" /> | <img src="assets/screenshots/demo-02-agent-stone-dark.png" alt="ANNA 磐石深色主题 — Worker 会话与展开轮次卡清单" width="100%" /> | <img src="assets/screenshots/demo-03-release-forest.png" alt="ANNA 林境主题 — 跨端发版矩阵与通道水位" width="100%" /> |
| ANNA 主控三栏全景，含交付物、活跃轮次与待发版队列 | `#2B2F34 + #1A1D1F` 深色质感，切入 Worker 并展开任务卡 Checklist | 苔绿左栏搭配通道水位与跨端发版矩阵视图 |
| **深海 · 工作区设置** | **赤峡 · 日历与日程** | **冰川 · 审计和统计** |
| <img src="assets/screenshots/demo-04-settings-ocean.png" alt="ANNA 深海主题 — 工作区设置与折叠卡片" width="100%" /> | <img src="assets/screenshots/demo-05-calendar-canyon.png" alt="ANNA 赤峡主题 — 日历月视图与日程" width="100%" /> | <img src="assets/screenshots/demo-06-audit-glacier.png" alt="ANNA 冰川主题 — 真实 Token 审计与统计面板" width="100%" /> |
| 实时主题色板预览、强调色条与可折叠布局参数卡 | 暖调赤峡左栏搭配月视图日程、农历与 AI 定时待办 | 冷调深色配色，展示真实 Token 统计、筛选与吞吐分布 |

---

## 核心特性

- **多 CLI 统一驱动**：基于 ACP/JSONL 流协议适配 **Claude Code**、**Codex**、**OpenCode** 与 **Antigravity**，支持并行 Arena（Best-of-N）对比选胜、Fork、Retry 与停滞检测。
- **< 20 MB 原生桌面端 (`nsh`)**：由 Rust `nsh` 图形引擎直接绘制（Windows Direct2D / DirectWrite、macOS AppKit），配合 QuickJS + TSX，零 Electron、零 WebView。
- **多套克制哑光主题**：内置 **磐石浅色（Stone Light）**、**磐石深色（Stone Dark）**、**林境（Forest）**、**深海（Ocean）**、**赤峡（Canyon）** 与 **冰川（Glacier）**（共 8 套内置哑光主题），抗摩尔纹微纹理、统一可折叠设置卡片、中性工具状态条与 Diff 返回栈。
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
│   └── desktop/            # 原生桌面客户端 (nsh Rust D2D/DWrite + QuickJS + TSX)
├── packages/
│   ├── daemon/             # 核心守护进程 annad (Bun + SQLite + WS JSON-RPC + MCP)
│   ├── shared/             # 跨端共享领域类型、Zod Schema 与 RPC/事件契约
│   └── relay/              # 可选 Cloudflare Workers + Durable Objects E2EE 中继
├── scripts/                # Daemon 打包、便携版构建、nsh 补丁与量化守卫脚本
├── assets/
│   ├── architecture-*.svg  # 深浅双版矢量架构图（自动适配 GitHub 主题）
│   ├── screenshots/        # 6 张 × 5 套主题真组件示例截图（磐石浅/深、林境、深海、赤峡、冰川）
│   └── anna-*.{svg,png,ico,icns}
├── LICENSE                 # MIT 开源协议
└── THIRD_PARTY_NOTICES.md  # 按 A–Z 排列的 15 项真实开源依赖/资产/工具声明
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

## 开源致谢

ANNA 的桌面端、本地守护进程、移动端伴侣、内嵌字体/图标及内置托管工具包含或集成了以下 **15 项真实开源项目**，完整按 A–Z 排序的许可声明见 [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)：

| 项目 | 协议 | 用途 |
| --- | --- | --- |
| Agent Client Protocol SDK (`@agentclientprotocol/sdk`) | Apache-2.0 | 统一 CLI 代理会话协议实现（`packages/daemon`） |
| Bun | MIT | 本地守护进程 `annad` 运行时 |
| Capacitor | MIT | 移动端伴侣跨平台原生桥接运行时（`@capacitor/core`、`@capacitor/android`） |
| croner | MIT | 零依赖定时任务表达式引擎（`packages/daemon`） |
| FastSH (`QwinkleTee/fastsh`) | MIT | Windows Worker 极速命令执行与检索 MCP 运行时 |
| Helix Mono | SIL OFL 1.1 | 内嵌开源等宽字体（`Medium` / `Bold`） |
| `huacnlee/cargo` | MIT OR Apache-2.0 | 面向多 Git Worktree 共享编译缓存的托管 Cargo 工具 |
| jsQR | Apache-2.0 | 移动端局域网/中继配对二维码本地解码库 |
| Model Context Protocol SDK (`@modelcontextprotocol/sdk`) | MIT | MCP 工具网关与双向传输协议栈（`packages/daemon`） |
| nsh | Apache-2.0 | Rust 原生桌面渲染与跨平台 UI 框架（`apps/desktop`） |
| parse-diff | MIT | Unified Diff 补丁结构化解析库（`packages/daemon`） |
| React | MIT | 移动端伴侣遥控器界面框架（`react`、`react-dom`） |
| Solar Icons | CC BY 4.0 | Solar Linear 24×24 矢量单色图标库（480 Design） |
| SQLite | Public Domain | 基于 `bun:sqlite` WAL 模式的嵌入式事务数据库 |
| Zod | MIT | 跨端 RPC、配置与插件清单运行时校验库（`packages/shared`、`packages/daemon`） |

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
