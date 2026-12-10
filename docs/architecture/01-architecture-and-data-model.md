# 架构与数据模型

> 本文描述运行时目录布局、各 SQLite 库的职责边界，以及必须保持稳定的 HTTP / WebSocket 契约。

---

## 1. 数据目录布局

所有运行期状态集中在 `LOOMCRAFT_DATA_DIR`（默认 `~/.loomcraft`）下，进程换机只需要搬这个目录。

| 路径 | 内容 |
|---|---|
| `platform.db` | 账号 RBAC、角色权限、智能体名册 `managed_agents`、智能体元数据、模型服务商与目录、平台设置、审计日志 |
| `messages.db` | 前端聊天窗口展示用的消息表（与会话事件日志职责分离） |
| `sessions.db` | 会话目录表：会话 id、标题、归属 `(accountId, agentId)`、归档状态 |
| `files.db` / `documents.db` / `memos.db` | 上传文件、云文档、语音备忘的元数据 |
| `miniprogram/projects.db` | 六大品类项目（`miniapp` / `minigame` / `dashboard` / `slides` / `scene3d` / `promo`）统一表 |
| `accounts.json` + `accounts/` | 账号索引与凭据文件 |
| `sessions/<accountId>/<agentId>/` | 会话事件日志 `meta.json` + `<sessionId>.v1.jsonl` |
| `workspaces/<agentId>/` | 智能体工作区：`IDENTITY.md`、`SOUL.md`、`AGENTS.md`、`MEMORY.md`、`memory/`、产出文件 |
| `miniprogram/<appId>/` | 单个项目的 `app/`（前端）、`server/`（自定义 API）、`data/`、`dist/`、`releases/`、`docs/` |
| `documents/<accountId>/` | 云文档 Markdown 正本 |
| `files/<accountId>/`、`voices/<accountId>/`、`datasets/<accountId>/` | 上传件、语音、数据集 |
| `pets/` | 桌面宠物状态 |
| `miniprogram/_shared_build_cache/` | 六大品类共享的 `node_modules` 池与构建缓存 |

### 1.1 路径一致性

数据库里的绝对路径会随数据目录迁移而失效，因此有三层保护：

1. **路径一律从 `resolveLoomCraftDataDir()` 派生**，代码中不出现写死的 home 路径。
2. **启动期对账**：`src/db/path-reconcile.ts` 扫描各库中越界的 `file_path` / `root_dir`，能唯一确定的目标就重写为当前规范路径，无法确定的保留原值并告警，绝不瞎猜。
3. **文档名归一化**：磁盘上被改过名（分隔符差异）的文件用 `normalizeDocumentName()` 比对，只在不产生歧义时才把行指过去。

---

## 2. SQLite 分库原则

拆库而不是单库，是因为各业务库的写入频率、备份粒度与损坏影响面完全不同：

| 库 | 写入特征 | 为什么不合并 |
|---|---|---|
| `platform.db` | 低频、强一致（权限/模型/名册） | 权限数据损坏会导致全站不可用，必须能单独备份与回滚 |
| `messages.db` | 高频追加 | 体量增长最快，单独归档/清理不影响其他业务 |
| `sessions.db` | 中频 | 会话目录需要在"清空消息"时独立操作，而事件日志在文件系统里 |
| 业务库（files/documents/memos/projects） | 中低频，结构差异大 | 各自的 schema 演进互不牵连 |

所有库统一走 `sql.js`（WASM SQLite），写操作后整库导出落盘；启动时按 `CREATE TABLE IF NOT EXISTS` 幂等迁移，不引入外部迁移框架。

---

## 3. HTTP 契约

路径与字段是稳定契约，控制台与 `loomcraft-ui` 都依赖它们。

### 3.1 认证与账号
`POST /auth/login`、`POST /auth/register`、`GET /auth/me`、`POST /auth/logout`、`POST /users/avatar`、`GET /users/info`

### 3.2 智能体与模型
- `GET /agents`、`GET /agent/models?agent_id=...`
- `GET/POST /api/agents`、`GET/PUT/DELETE /api/agents/:id`、`POST /api/agents/:id/clone`、`POST /api/agents/:id/submit-review`、`POST /api/agents/:id/review`
- `GET /api/models/overview`、`POST/PUT/DELETE /api/models/providers/:id`、`POST/PUT/DELETE /api/models/providers/:id/models/:modelId`、`PUT /api/models/defaults`、`POST /api/models/test`

### 3.3 消息与会话
- `GET /messages`、`GET /messages/sync`、`DELETE /messages?agent_id=...`
- `GET /api/sessions`（含归档）、`GET /api/agents/activity`

### 3.4 六大品类与广场
- `GET/POST /api/projects`、`GET/PUT/DELETE /api/projects/:appId`
- `POST /api/projects/:appId/build|publish|review|rollback|remix`、`GET /api/projects/:appId/cover`
- `GET /api/showcase`（`public_only=1`）、`GET /plaza`
- 静态与预览：`/web/*`、`/miniprogram/*`、`/minigame/*`、`/dashboard/*`、`/slides/*`、`/scene3d/*`、`/promo/*`

### 3.5 文档 / 文件 / 备忘 / 治理
`/api/documents/*`、`/document/*`、`/api/files/*`、`/files/*`、`/api/memos/*`、`/api/admin/*`、`/system/*`、`/health`

`GET /health` 返回进程存活与运行时模式，是外部守护与探活的唯一入口。

---

## 4. WebSocket 契约（`/ws`）

### 4.1 客户端上行

| 帧 | 字段 | 说明 |
|---|---|---|
| `send_text` | `text`、`agent_id`、`request_id`、`model?`、`thinking_level?`、`attachments?` | 发消息；`agent_id` 缺省用默认智能体 |
| `send_image` / `send_audio` / `send_voice` / `send_video` / `send_file` | 媒体描述 | 媒体消息，落库后走同一 Turn 流程 |
| `stop_agent` | `agent_id` | 中止当前 Turn，毫秒级取消 LLM 请求与工具 |
| `ping` | — | 心跳 |

### 4.2 服务端下行

| 帧 | 关键字段 | 说明 |
|---|---|---|
| `pong` | — | 心跳应答 |
| `session_resolved` | `agent_id`、`session_id`、`request_id` | 首条消息落库后回传真实会话 id，前端据此接管"草稿会话" |
| `message_sent` | `session_id`、`id`、`timestamp` 等 | 入站消息已持久化 |
| `stream_delta` | `agent_id`、`turn_id`、`channel`（`text` / `thinking`）、`delta` | 流式增量；前端同时兼容完整 `message` 落地 |
| `agent_activity` | `agent_id`、`status`、`label?`、`toolName?` | 思考 / 调工具 / 作答 / 完成状态 |
| `agent_activity_snapshot` / `agent_activity_overview_snapshot` | 快照 | 连接建立或多标签页时的状态补齐 |
| `agent_stop_completed` | `agent_id` | 中止已生效 |
| `typing_start` / `typing_stop` | `agent_id` | 打字指示 |
| `error` | `error`、`request_id?` | 错误回包 |

### 4.3 会话归属时序

首条消息可能是"草稿态"（前端还没有 session id），服务端按固定顺序保证前端不丢帧：

1. `noteSessionActivity()` 写入会话标题与活动时间；
2. 下发 `session_resolved`（此时标题已存在，前端列表可直接渲染）；
3. `messageDB.createMessage()` 落库；
4. 下发 `message_sent`；
5. 才进入 `dispatchToAgent()` 派发 Turn。

`resolveSession()` 在模型权限校验**之后**才执行，因此被拒绝的请求不会留下空会话。

---

## 5. 工作区文件约定

`workspaces/<agentId>/` 下的四个 Markdown 是提示词的一部分，由 `prompt-builder` 每步读取：

| 文件 | 作用 | 谁写 |
|---|---|---|
| `IDENTITY.md` | 名称、头像、一句话人设 | 账号创建/克隆时初始化；用户可编辑 |
| `SOUL.md` | 详细人格与表达风格 | 同上 |
| `AGENTS.md` | 工作规范、产物目录约定 | 同上 |
| `MEMORY.md` | 长期记忆摘要（注入时截断 8 KB） | 智能体通过 `memory_append` 追加 |
| `memory/YYYY-MM-DD.md` | 按日记忆流水 | 同上 |

工作区路径由服务端在 System Prompt 中声明为**只读权威路径**，`AGENTS.md` 里若出现不一致的路径，以运行时声明为准。
