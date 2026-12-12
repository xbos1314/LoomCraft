# LoomCraft 架构总览

> **文档性质**：本目录描述 LoomCraft **当前代码的真实实现**，不是规划稿。所有路径、表结构、参数与环境变量均可在仓库中直接对照。
> **运行形态**：单一 Node.js 进程，`node dist/standalone.js` 即完整运行时（HTTP + WebSocket + 智能体引擎 + 六大品类构建与发布）。
> **数据目录**：默认 `~/.loomcraft`，可用 `LOOMCRAFT_DATA_DIR` 覆盖；默认端口 `9888`，可用 `LOOMCRAFT_PORT` 覆盖。

---

## 1. 设计目标

| 目标 | 落地方式 |
|---|---|
| 零外部宿主依赖 | 一个 Node 进程就是全部服务；`package.json` 不含任何宿主框架依赖 |
| 跨账号零越权 | 工具调用身份由服务端会话强注入 `ToolExecutionContext`，模型无法伪造 `accountId` |
| 模型可插拔 | 自有 `LlmProviderAdapter` 抽象，`@mariozechner/pi-ai` 收敛在单个适配器文件内 |
| 会话可回放 | Event-Sourced JSONL 事件日志与前端展示用 `messages.db` 严格分离 |
| AI 生成代码可执行但不可越权 | Custom API Worker 跑在 Node `--permission` 内核沙箱内，构建子进程剥离宿主环境变量 |
| 前端协议稳定 | HTTP 路由、WebSocket 帧格式是稳定契约，控制台与小程序的调用方式不随内核演进改变 |

---

## 2. 分层结构

```mermaid
flowchart TB
    subgraph Surfaces["入口层"]
        WEB["Web 控制台 (/web, /plaza)"]
        UI["loomcraft-ui (小程序 / APP)"]
        HTTP["HTTP API (src/http/)"]
        WS["WebSocket (src/websocket/)"]
        DISP["业务调度器 (project / document / memo dispatcher)"]
    end

    subgraph Engine["智能体内核 (src/engine/)"]
        IFACE["AgentEngine (loom-agent-engine.ts)"]
        INBOX["Inbox 并发调度 & Abort (loop/inbox-manager.ts)"]
        LOOP["AgentLoop Turn/Step 状态机 (loop/agent-loop.ts)"]
        SESS["Event-Sourced Session (session/)"]
        CTX["Context Builder (context/)"]
        LLM["LLM 适配与路由 (llm/)"]
        PIPE["工具管道 (tools/pipeline.ts)"]
    end

    subgraph Tools["受控工具与沙箱"]
        T_MP["loomcraft_miniprogram"]
        T_DOC["loomcraft_document"]
        T_MEMO["loomcraft_memo"]
        T_BUILTIN["read_skill / memory_* / read_uploaded_file / web_* / admin_exec"]
        T_MEDIA["tts_synthesize / transcribe_audio"]
        SANDBOX["Worker --permission / 脱敏 Vite 构建 / 封面截图"]
    end

    subgraph Storage["数据层 (~/.loomcraft)"]
        PDB["platform.db"]
        BDB["业务库 (projects / documents / files / messages / memos)"]
        FS["workspaces / miniprogram / documents / files / sessions"]
    end

    WEB & UI --> HTTP & WS
    HTTP & WS & DISP --> IFACE
    IFACE --> INBOX --> LOOP
    LOOP <--> SESS
    LOOP --> CTX
    LOOP <--> LLM
    LOOP --> PIPE
    PIPE --> T_MP & T_DOC & T_MEMO & T_BUILTIN & T_MEDIA
    T_MP --> SANDBOX
    Engine & Tools --> PDB & BDB & FS
```

---

## 3. 代码目录

| 路径 | 职责 |
|---|---|
| `src/standalone.ts` | 进程入口：加载 `.env` → `initStandaloneRuntime()` → 启动 HTTP → 启动 WebSocket → 注册 `SIGINT`/`SIGTERM` 优雅退出 |
| `src/engine/bootstrap.ts` | 启动期编排：数据目录、`platform.db` 迁移、默认智能体、工具注册、管道与引擎单例 |
| `src/engine/loom-agent-engine.ts` | `AgentEngine` 唯一实现，所有入口只依赖它 |
| `src/engine/loop/` | Turn/Step 状态机与按 `(accountId, agentId)` 的并发锁 / `AbortController` 注册表 |
| `src/engine/session/` | JSONL 事件定义、会话存储与偏好、Shadow Compaction |
| `src/engine/context/` | System Prompt 组装与 Skills 索引加载 |
| `src/engine/memory/` | 工作区记忆读写与检索 |
| `src/engine/llm/` | 模型注册表、协议适配器、主备路由 |
| `src/engine/tools/` | 工具类型、路径守卫、多门禁管道、注册表、内置工具、TTS/ASR 工具 |
| `src/engine/crypto/` | API Key 静态加密与掩码 |
| `src/engine/asr/`、`src/engine/tts/` | 本机 Whisper 转写与 MiniMax 语音合成 |
| `src/http/` | HTTP 路由与各业务 handler |
| `src/websocket/` | WS 鉴权、消息帧、流式下发 |
| `src/db/` | 各 SQLite 库的 schema 与 CRUD |
| `src/miniprogram/` | 六大品类项目：存储、构建、校验、Worker、发布、封面、模板 |
| `src/document/`、`src/memo/`、`src/media/`、`src/auth/`、`src/system/` | 文档、备忘、媒体、账号与权限、系统监控 |
| `web/` | Vue 3 控制台与公开广场 |
| `skills/` | 智能体可 `read_skill` 按需加载的品类技能文档 |
| `bin/` | 独立小工具（账号管理、Custom API worker 脚本） |

---

## 4. 已落地的技术选择

这些选择已经体现在代码里，不是待决事项：

| 主题 | 结论 | 代码位置 |
|---|---|---|
| 进程形态 | 单进程独立服务，无插件宿主 | `src/standalone.ts` |
| LLM SDK | 自有 `LlmProviderAdapter` + `@mariozechner/pi-ai` 传输层，引用只出现在 `pi-ai-adapter.ts` | `src/engine/llm/adapters/` |
| API Key 存储 | `AES-256-GCM` 加密写入 `platform.db`，主密钥由 `LOOMCRAFT_MASTER_KEY` 提供，缺省时从 `LOOMCRAFT_TOKEN_SECRET` 经 HKDF 派生 | `src/engine/crypto/secret-box.ts` |
| 命名与端口 | 包名 `loomcraft`，数据目录 `~/.loomcraft`，默认端口 `9888`，Web 开发端口 `5278` | `package.json`、`src/config/env.ts` |
| 联网工具 | `.env` 开关控制，默认关闭；`web_fetch` 内置内网地址拦截 | `src/engine/tools/builtin-tools.ts` |
| 无头浏览器 | 检测到本机 Chrome 时注入 `browser_fetch`，复用系统 Chrome 不下载 Chromium；子资源逐个过私网拦截 | `src/engine/tools/browser-tool.ts` |
| 工作区文件 | `workspace_file` 提供 `list/read/write/delete/restore/purge/send`，根闭包为智能体工作区；身份文件与 `memory/` 只读，删除入 `.trash/`（可还原、可彻底删除，按 TTL 与容量上限自动清扫）；`send` 才是发给用户的出口 | `src/engine/tools/workspace-tool.ts` |
| 二进制下载 | `download_file` 默认落工作区（用户不可见），`target=storage` 才进账号存储并发图片气泡；20MB 上限、类型白名单、重定向逐跳校验 | `src/engine/tools/download-tool.ts` |
| 语音转写 | 优先 `.env` 配置的 Whisper 兼容接口，其次本机 Whisper，最后回退到支持音频输入的多模态模型 | `src/engine/asr/transcriber.ts` |
| 宿主机命令 | 默认对所有角色关闭；仅 `super_admin` 且 `LOOMCRAFT_ALLOW_ADMIN_EXEC=true` 时注入受审计的 `admin_exec` | `src/engine/tools/builtin-tools.ts` |
| 记忆检索 | `MEMORY.md` + `memory/*.md` + 本地全文索引，零外部向量库依赖 | `src/engine/memory/memory-store.ts` |

---

## 5. 文档索引

| 编号 | 文档 | 内容 |
|---|---|---|
| 00 | 本文件 | 全局视图、目录结构、技术选择、环境变量 |
| 01 | [架构与数据模型](./01-architecture-and-data-model.md) | 数据目录布局、SQLite schema 边界、HTTP/WS 契约 |
| 02 | [LLM 适配与模型注册](./02-llm-and-model-registry.md) | 模型表结构、加密、适配器、路由与 Fallback |
| 03 | [Agent Loop 与会话](./03-agent-loop-and-sessions.md) | Turn/Step 状态机、JSONL 会话、压缩、Prompt 与记忆 |
| 04 | [工具管道与沙箱](./04-tools-and-sandbox.md) | 多门禁、工具矩阵、Worker `--permission`、构建加固 |
| 05 | [调度器与独立服务](./05-dispatchers-and-standalone-server.md) | 启动顺序、WS 派发、调度器、智能体管理、部署 |
| 06 | [测试与运维](./06-testing-and-operations.md) | 测试矩阵、冒烟清单、启停、排障、备份 |

---

## 6. 环境变量

| 变量 | 默认值 | 作用 |
|---|---|---|
| `LOOMCRAFT_PORT` | `9888` | HTTP/WS 监听端口 |
| `LOOMCRAFT_DATA_DIR` / `LOOMCRAFT_STATE_DIR` | `~/.loomcraft` | 数据根目录 |
| `LOOMCRAFT_TOKEN_SECRET` | — | 登录态签名密钥；未配 `LOOMCRAFT_MASTER_KEY` 时也用于派生加密主密钥 |
| `LOOMCRAFT_MASTER_KEY` | — | API Key 加密主密钥（32 字节） |
| `LOOMCRAFT_PUBLIC_ORIGIN` | — | 对外访问源，用于拼接公开链接 |
| `LOOMCRAFT_CORS_ORIGINS` | — | 允许跨域的来源列表 |
| `LOOMCRAFT_WEB_DIST` | `<repoRoot>/web/dist` | 控制台静态资源目录 |
| `LOOMCRAFT_MAX_AGENT_STEPS` | `40` | 单 Turn 最大步数 |
| `LOOMCRAFT_TURN_TIMEOUT_MS` | `900000` | 单 Turn 总超时 |
| `LOOMCRAFT_TOOL_CONCURRENCY` | `4` | 同一步内并行工具数上限 |
| `LOOMCRAFT_MAX_TOOL_OUTPUT_BYTES` | `32768` | 工具结果截断阈值 |
| `LOOMCRAFT_MAX_CONNECTIONS` / `LOOMCRAFT_HEARTBEAT_INTERVAL` | `200` / `30000` | WS 连接与心跳 |
| `LOOMCRAFT_ALLOW_ADMIN_EXEC` | `false` | 是否向超管注入 `admin_exec` |
| `LOOMCRAFT_SEARCH_PROVIDER` / `_BASE_URL` / `_API_KEY` | — | 联网检索工具开关与凭据 |
| `LOOMCRAFT_ASR_*` | — | 转写服务与模型 |
| `LOOMCRAFT_ASR_LOCAL_BIN` / `_MODEL` | — | 本机 Whisper 可执行文件与模型 |
| `LOOMCRAFT_TTS_*` | — | 语音合成凭据、模型与音色 |
| `LOOMCRAFT_DEFAULT_AGENT_ID` | `nova` | 新账号初始化时使用的官方模板智能体 |
| `LOOMCRAFT_ENABLE_DEMO_SEED` / `LOOMCRAFT_DEMO_PASSWORD` | — | 演示数据种子与演示账号口令 |
| `LOOMCRAFT_DOWNLOAD_SECRET` | — | 下载链接签名密钥 |
