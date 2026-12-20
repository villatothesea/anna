# @anna/relay

Paseo-style pure-relay gateway for PROJECT ANNA. Supports:
1. **Cloudflare Workers + SQLite Durable Objects (WebSocket Hibernation API)** — Free Plan compatible, zero server maintenance, custom domain support (`relay.<your-domain>`).
2. **Local / Self-Hosted Bun Relay** (`bun run start`) — 100% protocol parity for local dev or VPS deployment.

## Cloudflare Workers 一键部署（推荐）

### 1. 绑定自定义域名（可选，推荐）
打开 [`wrangler.toml`](./wrangler.toml)，取消 `routes` 注释并替换为你在 Cloudflare 托管的域名：

```toml
routes = [
  { pattern = "relay.yourdomain.com", custom_domain = true }
]
```

### 2. 登录并部署
```bash
cd packages/relay
bunx wrangler login
# 可选：为个人中继设置共享访问密钥（桌面端填入同一 Relay Secret）
bunx wrangler secret put RELAY_SECRET
# 一键部署
bunx wrangler deploy
```

部署完成后，在 ANNA 桌面端「远程连接」中填写你的中继地址（例如 `https://relay.yourdomain.com`）即可自动外连。

## 接口一览

| 路径 | 方法 | 说明 |
| --- | --- | --- |
| `/health` | `GET` | 健康检查 |
| `/host` / `/ws/host` | `WS` | Daemon 主机外连隧道（`hostId`, `hostSecret`, `hostName`, `hostPubKey`） |
| `/client` / `/ws/client` / `/ws` | `WS` | 手机/远程客户端盲转发隧道（`hostId`, `deviceToken`） |
| `/api/pair/exchange` / `/pair` | `POST` | 6 位临时配对码一次性换取 `deviceToken`（无需提供 `hostId`，换取成功后即刻作废） |
| `/api/pair/offer/:code` | `GET` | 查询 6 位临时配对码对应的主机公开元数据（不含任何私钥或 Token） |
