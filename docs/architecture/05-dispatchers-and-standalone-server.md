# 调度器与独立服务

> 覆盖 `src/standalone.ts`、`src/engine/bootstrap.ts`、`src/websocket/`、`src/http/`、三个业务调度器与智能体管理。
> 目标：一个进程把 HTTP、WebSocket、四类业务入口统一收口到 `AgentEngine`，没有第二个执行路径。

---

## 1. 启动顺序

`node dist/standalone.js` 的实际执行链：

```mermaid
flowchart TB
    E["loadLoomCraftEnv()<br/>读取 .env"] --> P["getServerPort() / resolveLoomCraftDataDir()"]
    P --> B["initStandaloneRuntime()"]
    B --> H["startHttpServer({ port })"]
    H --> W["startChatClawWsServer({ server, maxConnections, heartbeatInterval })"]
    W --> R["logger: listening on :port"]
    R --> S["注册 SIGINT / SIGTERM 优雅退出"]
```

`initStandaloneRuntime()` 内部按固定次序完成 6 步（`src/engine/bootstrap.ts`）：

| 步骤 | 动作 | 说明 |
|---|---|---|
| 1 | 触发 `platform.db` 建表与幂等迁移 | 通过一次 `listRoles()` 强制初始化 |
| 2 | `initAgentConfigStore()` | 把 `managed_agents` 读成内存中的名册视图 |
| 2.5 | 会话存储升级 | 把既有 journal 纳入会话目录并挂接历史消息行；已干净时是空操作 |
| 3 | 注册托管工具 | `loomcraft_miniprogram`、`loomcraft_document`、`loomcraft_memo`、内置工具 |
| 4 | 绑定多门禁管道 | `new ToolPipeline({ registry })` |
| 5 | 重建引擎单例 | 保证引擎持有刚注册的注册表 |
| 6 | 初始化内置智能体 | 为每个账号补齐内置助手；失败只告警，不阻塞启动 |

**没有任何一步依赖外部宿主**：不需要宿主进程在跑，也不需要读宿主的配置文件。

### 1.1 优雅退出

`SIGINT` / `SIGTERM` 触发 `shutdownStandaloneRuntime()`：先 `getInboxManager().reset()` 中止所有在跑的 Turn（LLM 流与工具一起断），再停 WebSocket、停 HTTP、刷盘后 `process.exit(0)`。退出码为 0，因此 `launchd` / `systemd` 的重启策略不会把它当成崩溃。

---

## 2. WebSocket 派发（`src/websocket/server.ts`）

`send_text` 与五个媒体帧最终都走同一条路：

1. 校验连接已鉴权、`agent_id` 有权访问（`canUserAccessAgentWithRbac`）、模型在角色白名单内。
2. 子进程/草稿态处理：`resolveSession()` 用 `'__new__'` 哨兵判断是否为草稿消息，命中即建会话。
3. 落会话活动与标题 → 发 `session_resolved` → 落消息 → 发 `message_sent`。
4. 派发 Turn：

```ts
await getAgentEngine().runTurn({
  accountId, agentId, text, source: 'chat', media,
  modelOverride, thinkingLevelOverride,
  onStreamDelta: (evt) => sendToClient({ type: 'stream_delta', ... }),
  onActivity: (act) => publishAgentActivity(accountId, agentId, act.status, act),
  onDeliverMessage: async (msg) => { /* messageDB + filesDB + 下发 */ },
});
```

`stop_agent` 直接调 `getAgentEngine().abortTurn(accountId, agentId)`，不再靠"发一条特殊消息给后端"。

---

## 3. 三个业务调度器

三种业务场景各有自己的提示词与落库方式，但执行内核是同一个 `runTurn`：

| 调度器 | `source` | 差量 |
|---|---|---|
| `src/miniprogram/dispatcher.ts` | `project` | 创建/修改/复刻项目；按会话判忙——新会话永远可派发，复用已有会话时才在该会话忙碌时返回 409 |
| `src/document/dispatcher.ts` | `document` | 提示词要求用 `loomcraft_document.read_content` / `write_content` 改正文，而不是让模型直接改文件 |
| `src/memo/dispatcher.ts` | `memo` | 提示词要求先 `loomcraft_memo.transcribe` 拿转写文本，再 `update` 写回整理结果 |

---

## 4. HTTP 层（`src/http/`）

| Handler | 职责 |
|---|---|
| `server.ts` | 路由分发、静态资源（`/web`、`/plaza`、六类预览前缀）、`/health` |
| `agent-handlers.ts` | 智能体名册 CRUD、克隆、审核、按账号彻底清理（含工作区目录） |
| `model-handlers.ts` | 模型服务商与目录管理、默认值与连通性探测 |
| `project-handlers.ts` | 六大品类项目的创建/修改/发布/回滚/复刻 |
| `document*` / `file*` / `memo*` | 文档、文件、备忘与分享 |
| `admin-handlers.ts` | 平台治理与审计查询 |

智能体名册与模型配置**全部落在 `platform.db`**（`managed_agents`、`model_providers`、`model_entries`、`platform_settings`），HTTP 层不再读写任何外部配置文件。修改智能体、改模型、删智能体都只影响数据库与 `workspaces/<agentId>/` 目录，不需要重启进程。

### 4.1 静态资源解析

`resolveWebDistDir()` 基于 `import.meta.url` 推导 `<repoRoot>/web/dist`，可用 `LOOMCRAFT_WEB_DIST` 覆盖。不再需要从外部配置里读插件路径。

---

## 5. 部署

### 5.1 本地/单机

```bash
cp .env.example .env      # 至少填 LOOMCRAFT_TOKEN_SECRET
npm run build:all         # tsc + web 构建
npm start                 # node dist/standalone.js
```

### 5.2 macOS 常驻（launchd）

`~/Library/LaunchAgents/ai.loomcraft.server.plist` 已按 `RunAtLoad` + `KeepAlive` 配置：

```bash
launchctl print gui/$(id -u)/ai.loomcraft.server | head -20   # 看状态
launchctl kickstart -k gui/$(id -u)/ai.loomcraft.server       # 改完代码重启
launchctl bootout gui/$(id -u)/ai.loomcraft.server            # 卸载
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/ai.loomcraft.server.plist
```

对已在运行的 label 重复 `bootstrap` 会得到 `Bootstrap failed: 5: Input/output error`，这不是权限问题，只表示"已经加载过了"。

### 5.3 容器 / systemd

进程只依赖 `LOOMCRAFT_*` 环境变量与一个可写数据目录，把 `<DATA_DIR>` 挂成卷即可；容器内置 `/health` 作为健康检查端点。

---

## 6. 实现位置

| 能力 | 文件 |
|---|---|
| 进程入口 | `src/standalone.ts` |
| 启动编排与关停 | `src/engine/bootstrap.ts` |
| WS 鉴权与派发 | `src/websocket/server.ts` |
| 活动状态广播 | `src/agent/activity-publisher.ts` |
| 出站投递 | `src/agent/outbound-delivery.ts` |
| 会话解析 | `src/session/session-service.ts`、`session-activity.ts` |
| 业务调度器 | `src/miniprogram/dispatcher.ts`、`src/document/dispatcher.ts`、`src/memo/dispatcher.ts` |
| 智能体名册 | `src/agent/agent-config-store.ts`、`src/http/agent-handlers.ts` |
| HTTP 路由 | `src/http/server.ts` |

---

## 7. 回归要点

1. `GET /health` 返回 200，重启后 PID 变化但 `last exit code = 0`。
2. 首条消息（草稿态）能拿到 `session_resolved` 并在侧栏立刻出现会话标题。
3. 被模型权限拒绝的请求不产生会话记录。
4. `stop_agent` 后 1 秒内能收到 `agent_stop_completed`，且可以立刻发下一条消息。
5. 六个品类各跑一次创建 → 构建 → 预览 → 发布，确认走的是同一个引擎而非旁路。
