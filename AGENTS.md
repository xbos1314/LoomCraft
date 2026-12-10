# LoomCraft 开发指南

LoomCraft 是**独立服务**：`node dist/standalone.js` 即完整运行时（HTTP + WebSocket + 智能体引擎 + 六大品类构建发布），不依赖任何外部宿主或插件框架。代码默认端口 `9888`（可在 `.env` 中通过 `LOOMCRAFT_PORT` 覆盖，例如生产环境沿用既有端口）。数据目录 `~/.loomcraft`（可用 `LOOMCRAFT_DATA_DIR` 覆盖）。

## 启动与重启

- 后端 TypeScript 代码改动后必须重新编译再重启（`src/` 不等于运行时，跑的是 `dist/`）：

```bash
npm run build        # tsc → dist/
npm start            # node dist/standalone.js
```

- 开发期可免编译热重载：

```bash
npm run dev          # tsx watch src/standalone.ts
```

- 停止服务 / 端口自检：`.env` **不会被自动导出到 shell**（dotenv 只在 Node 进程内加载），`9888` 只是代码里的兜底默认值。所以先用下面的方式取值，再用 `$PORT`：

```bash
PORT=$(sed -n 's/^LOOMCRAFT_PORT=//p' .env | tail -1); PORT=${PORT:-9888}
curl -s -o /dev/null -w "%{http_code}\n" "http://127.0.0.1:$PORT/health"   # 应为 200；000 说明端口不对，以 .env 为准
kill $(lsof -t -iTCP:$PORT -sTCP:LISTEN)
```

- 本地联调一律走 `npm start` / `npm run dev`；生产守护用 `launchd` / `systemd` / `docker compose up -d`，不要在两者之外自行 `nohup` 拉进程。
- 仅修改 `web/` 前端源码并重新构建（`npm --prefix web run build`）时，**无需重启服务**，刷新浏览器即可生效（`/web/` 静态目录每次请求时解析）。
- 仅变更宠物帧图或 `manifest.json`、`skills/` 下的 `SKILL.md`、`~/.loomcraft` 下的业务数据时，都不需要重启。

## 生产常驻（launchd）

守护配置：`~/Library/LaunchAgents/ai.loomcraft.server.plist`（`KeepAlive` + `RunAtLoad`，日志写 `~/Library/Logs/loomcraft/`）。

```bash
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/ai.loomcraft.server.plist   # 安装并启动
launchctl print gui/$(id -u)/ai.loomcraft.server | grep -E "state|pid"              # 查看状态
launchctl bootout gui/$(id -u)/ai.loomcraft.server                                  # 停用
```

注意：若工程位于外置存储卷，开机时若该卷尚未挂载，`KeepAlive` 会反复重试失败；如需开机自启，请先将外置卷设为自动挂载或把服务部署在本地系统盘。

## 重启影响与状态处理

- 重启服务会断开所有 `/ws` 长连接，并打断进行中的智能体回合（含子智能体与工具调用）。
- 服务恢复后，不得自行推断、恢复或宣称被打断任务的执行状态；会话与智能体状态以用户确认的结果为准。
- 重启前请确认没有正在进行的作品构建（Vite 构建与封面截图会被中断，留下半成品 `dist/`）。

## 配置与敏感信息

- 所有密钥、域名、端口与本地路径必须通过 `.env`（参照 `.env.example`）配置，禁止将真实域名、私钥、Token、手机号或本机绝对路径硬编码到源码与文档中。
- 模型 API Key 只经 `LOOMCRAFT_MASTER_KEY` 派生的 AES-256-GCM 加密后存入 `platform.db`，不落明文、不进日志。
- 改 `LOOMCRAFT_TOKEN_SECRET` 会让所有已登录会话立即失效；改 `LOOMCRAFT_MASTER_KEY` 会使已加密的模型 Key 无法解密，需在「模型管理」重新录入。

## 数据目录

| 内容 | 路径 |
| --- | --- |
| 平台库（账号/角色/智能体/模型/审计） | `<DATA_DIR>/platform.db` |
| 智能体工作区（`SOUL.md` / `MEMORY.md` / `memory/`） | `<DATA_DIR>/workspaces/<agentId>/` |
| 会话事件日志（JSONL） | `<DATA_DIR>/sessions/<accountId>/<agentId>/` |
| 小程序 / 3D 展厅 / 数据看板工程 | `<DATA_DIR>/miniprogram/<appId>/` |
| 文档与上传文件 | `<DATA_DIR>/documents/<accountId>/`、`<DATA_DIR>/files/<accountId>/` |
| 宠物包 | `<DATA_DIR>/pets/<accountId>/<petId>/` 与包内 `assets/pets/<petId>/` |

## 宠物包创建与更新

- 创建、裁剪、导入或修改宠物前，必须先阅读并遵守 [`docs/pets/creating-pets.md`](docs/pets/creating-pets.md)。
- 宠物资源按账号目录实时扫描；仅变更宠物帧图或 `manifest.json` 时，不得为了使其生效而重启服务。

## 参考文档

- 部署与运行：[`README.md`](README.md)
- 架构与实现：[`docs/architecture/`](docs/architecture/00-overview.md)（运行时分层、数据模型、LLM、Agent Loop、工具沙箱、部署运维）
