# LoomCraft（织机智造）

**LoomCraft** 是一个可独立运行的**多用户 AI 智能体智造平台**：单进程 Node 服务即可提供 HTTP API、WebSocket 实时对话、Web 控制台、六大品类 AI 作品沙箱引擎、文档知识库、云文件交付中心与 RBAC 治理体系，并配套移动/小程序客户端 `loomcraft-ui`。

LoomCraft 是完全独立的单进程服务，**不依赖任何外部宿主或插件框架**：`node dist/standalone.js` 就是完整服务，零插件、零宿主配置、冷启动 < 1.5s、常驻内存 < 200MB。

---

## 核心特性

- **自主 Agent 内核**：Turn/Step 状态机 `AgentLoop`、Event-Sourced JSONL 会话（`session.v1.jsonl`）+ Shadow Compaction、SQLite FTS 长期记忆、多协议 LLM 适配层。
- **六大品类 AI 智造工坊**：自然语言驱动生成、校验、独立构建与实时预览：
  - AI 全栈小程序（Vue 3 + Vite + 独立 Node Worker 后端 + SQLite）
  - AI HTML5 小游戏（内置排行榜与音效 SDK）
  - AI 可视化数据大屏（Vue 3 + Apache ECharts）
  - AI 交互式演讲 PPT（遥控翻页与 `.pptx` 导出）
  - AI 3D 数字孪生展厅（Three.js）
  - AI 动态宣传视频与海报（Headless Chrome + FFmpeg）
- **发布审核与公开广场**：版本快照、待审发布队列、一键回滚、构建自动截取真实封面，免登录体验入口 `/plaza`。
- **文档知识库 & 云文件交付**：Markdown 协同编辑、一键转 Word（`.docx`）、AI 润色改稿、多模态预览与链接/二维码分享。
- **权限与治理**：多用户账号级隔离、RBAC 权限矩阵、智能体独立工作区、模型服务商与主备路由管理。
- **原生账号级安全边界**：所有工具调用由服务端强制注入身份，5 道门禁（Auth → IdentityBind → Ownership/PathSandbox → Execute → OutputGuard/Audit）；AI 生成的后端代码运行在 Node `--permission` 沙箱内。

### 工具与技能

| 工具 | 说明 |
|---|---|
| `loomcraft_miniprogram` | 六大品类作品创建/构建/发布 + 托管源码读写（`read_file` / `write_file` / `edit_file` / `delete_file` / `batch_write_files`） |
| `loomcraft_document` | 云文档元数据、正文读写（`read_content` / `write_content`）、Markdown → Word |
| `loomcraft_memo` | 语音备忘管理 + 内置 ASR 转写（`transcribe`） |
| `read_skill` / `memory_search` / `memory_get` / `memory_append` / `read_uploaded_file` | 渐进式技能加载、长期记忆与上传文件读取 |
| `web_search` / `web_fetch` | 可选联网（默认关闭，需配置搜索 Key，`web_fetch` 内置 SSRF 拦截） |
| `transcribe_audio` | 可选语音转文字（远端 Whisper 兼容端点优先，未配置时用本机 `whisper` 模型；路径限制在账号存储/工作区内） |
| `tts_synthesize` | 可选语音合成（MiniMax `speech-2.8-hd`，配置 `LOOMCRAFT_TTS_API_KEY` 后注入；产物以 `content_type: "audio"` 语音气泡自动发到对话，音频落账号文件存储） |
| `admin_exec` | 可选宿主机 Shell（默认关闭，仅 `super_admin` + `LOOMCRAFT_ALLOW_ADMIN_EXEC=true`） |

技能包位于 `skills/`：`loomcraft-miniprogram`、`loomcraft-dashboard`、`loomcraft-minigame`、`loomcraft-document`、`loomcraft-memo`、`md-to-word`、`minimax-tts`、`speech-to-text`。

---

## 环境要求

- **Node.js** >= 22（推荐 24 LTS）
- **可选外部工具**：
  - `ffmpeg`（视频封面提取与宣传视频合成）
  - Chrome / Chromium（作品封面截图与视频导出，可用 `CHROME_BIN` 指定）

---

## 快速开始

### 1. 安装依赖

```bash
npm install
npm --prefix web install
```

### 2. 配置环境变量

```bash
cp .env.example .env
# 至少填写 LOOMCRAFT_TOKEN_SECRET（openssl rand -hex 32）
```

### 3. 构建并启动

```bash
npm run build:all   # 服务端 tsc + Web 控制台 Vite 构建
npm start           # node dist/standalone.js，端口取 .env 的 LOOMCRAFT_PORT（未设置时 9888）
```

开发模式（服务端热重载）：

```bash
npm run dev
```

### 4. 首次使用

1. 浏览器打开 `http://127.0.0.1:<LOOMCRAFT_PORT>/web/`（`LOOMCRAFT_PORT` 未设置时默认 `9888`）。
2. 用 `node bin/loomcraft-account.js create` 创建首个账号，并在 RBAC 中授予 `super_admin`。
3. 进入「模型管理」新增模型服务商与模型，点击「测试连通性」。
4. 在「AI 智造工坊」开始对话与创作。

---

## Docker 部署

```bash
cp .env.example .env    # 填写 LOOMCRAFT_TOKEN_SECRET
docker compose up -d    # 默认映射 9888（compose 内固定，不受 .env 的 LOOMCRAFT_PORT 影响），数据持久化在 loomcraft-data 卷
```

容器以非 root 用户运行，数据目录挂载于 `/data`（对应 `LOOMCRAFT_DATA_DIR=/data`）。

---

## 数据目录

默认 `~/.loomcraft`（可用 `LOOMCRAFT_DATA_DIR` 覆盖）：

```
~/.loomcraft/
├── platform.db          # 用户 / RBAC / 智能体配置 / 加密模型服务商 / 审计
├── accounts.json        # 账号索引（唯一事实源）
├── projects.db documents.db files.db messages.db memos.db
├── workspaces/<agentId>/   # SOUL.md AGENTS.md IDENTITY.md MEMORY.md memory/
├── miniprogram/<appId>/    # 六大品类项目（app/ server/ data/ dist/）
├── documents/<accountId>/  files/<accountId>/  voices/<accountId>/  datasets/<accountId>/
└── sessions/               # Event-Sourced JSONL 会话日志
```

> 模型 API Key 经 AES-256-GCM（HKDF 派生密钥）加密后存入 `platform.db`，明文永不落库、永不写日志。

---

## 架构文档

当前实现的完整说明见 [`docs/architecture/`](docs/architecture/00-overview.md)：运行时分层、数据模型、LLM 适配、Agent Loop、工具沙箱、部署与运维。

## 常用命令

| 命令 | 说明 |
|---|---|
| `npm run typecheck` | TypeScript 类型检查 |
| `npm run build` | 编译服务端到 `dist/` |
| `npm --prefix web run build` | 构建 Web 控制台 |
| `npm run build:all` | 服务端 + Web 全量构建 |
| `npm test` | Vitest 全量单测（含安全红线对抗用例） |
| `npm start` | 启动独立服务 |

---

## 重启与停止

修改后端 `src/` 代码后必须重新编译再重启（运行的是 `dist/`）；只改 `web/` 前端、`skills/` 技能文档或 `~/.loomcraft` 下的数据时不需要重启。

```bash
npm run build && npm start          # 重启（端口取 .env 的 LOOMCRAFT_PORT）

PORT=$(sed -n 's/^LOOMCRAFT_PORT=//p' .env | tail -1); PORT=${PORT:-9888}
kill $(lsof -t -iTCP:$PORT -sTCP:LISTEN)   # 停止
```

默认端口 `9888`，可通过 `.env` 中的 `LOOMCRAFT_PORT` 按需调整。注意 `.env` 不会被自动导出到 shell，上面的命令显式从 `.env` 取值；直接 `curl`/`kill` 写 `9888` 在覆盖过端口的机器上会打空。

重启会断开所有 `/ws` 连接并打断进行中的智能体回合，详见 [`AGENTS.md`](AGENTS.md)。

---

## 文档

- 开发与运维约定（启动/重启/数据目录）：[`AGENTS.md`](AGENTS.md)
- 架构与实现文档：[`docs/architecture/00-overview.md`](docs/architecture/00-overview.md)
- 宠物包创作规范：[`docs/pets/creating-pets.md`](docs/pets/creating-pets.md)

## License

MIT
