# 测试与运维

> 覆盖自动化测试矩阵、端到端冒烟清单、日常启停、排障与备份。

---

## 1. 自动化测试

```bash
npm run typecheck     # tsc --noEmit
npm test              # vitest run --coverage
npm run build         # tsc → dist/
npm run build:all     # 同时构建 web/
```

当前 `src/**/*.test.ts` 共 32 个文件，按职责分组：

| 分组 | 测试文件 | 覆盖重点 |
|---|---|---|
| 模型与密钥 | `secret-box.test.ts`、`adapters.test.ts`、`model-registry.test.ts`、`model-handlers.test.ts` | 加解密与篡改检测、双协议流解析、停用过滤、`__default__` 覆盖清理、Fallback |
| 引擎与会话 | `agent-loop.test.ts`、`queue-and-steer.test.ts`、`session-compactor.test.ts`、`sessions.test.ts`、`session-service.test.ts`、`session-handlers.test.ts`、`migrate.test.ts`、`inbox-session.test.ts`、`keyed-mutex.test.ts` | 多轮工具闭环、排队与中途引导、中断、循环检测、压缩与配对完整性、草稿态会话解析、并发锁 |
| 安全 | `security-sandbox.test.ts` | 横向越权、路径穿越与软链、配置篡改、Worker `--permission`、Worker 参数与入口同源、SSRF |
| 业务 | `platform-rbac.test.ts`、`agent-handlers.test.ts`、`project-runtime-promo-remix.test.ts`、`build.test.ts`、`cover-capture.test.ts`、`dashboard-base.test.ts`、`scene3d-base.test.ts`、`tools.test.ts`、`word-converter.test.ts`、`document-share-handlers.test.ts`、`file-share-handlers.test.ts` | 角色权限、名册与克隆、六品类构建与封面、文档转 Word、分享与 ACL |
| 传输与工具 | `server.test.ts`、`activity-publisher.test.ts`、`outbound-delivery.test.ts`、`tool-result.test.ts`、`asr.test.ts`、`minimax-tts.test.ts`、`path-reconcile.test.ts` | 路由、活动广播、出站投递、工具返回包装、语音链路、路径对账 |

运行单个文件：

```bash
npx vitest run src/engine/tools/__tests__/security-sandbox.test.ts
```

**注意**：vitest 输出较长，建议先重定向到文件再读（`> /tmp/vitest.txt 2>&1`）。做冒烟时用临时端口与临时 `LOOMCRAFT_DATA_DIR`，不要占用生产端口与 `~/.loomcraft`。

---

## 2. 端到端冒烟清单

每条新功能上线前按序过一遍，全部使用**非超管的普通创作者账号**执行，才能真正验证隔离：

1. **账号**：登录、注册、改头像、退出重登；新账号自动获得隔离的内置智能体。
2. **模型**：新增/编辑/停用模型，"测试连通性"有正确延迟与结果；切换模型与切回默认都准确生效。
3. **对话**：发文字、贴图、观察 `agent_activity` 状态流转、点"停止生成"、点"新会话"。
4. **六大品类**：
   - 小程序：生成含后端持久化接口的应用 → 校验 → 构建 → 预览 → 接口读写正常，Worker 无越权报错。
   - 小游戏：生成 Canvas 游戏 → 排行榜提交与查询。
   - 数据大屏：上传 Excel/CSV → `parse_dataset` → ECharts 图表大屏。
   - 演讲 PPT：多页生成 → 预览 → 导出 `.pptx`。
   - 3D 展厅：生成场景 → 视角切换。
   - 宣传视频：动效舞台 → 导出 PNG / MP4。
5. **精修与发布**：预览区点选热改 → 提交审核 → 自动封面 → 匿名访问 `/plaza` 与公开项目。
6. **文档与备忘**：文档编辑、AI 润色转 Word 入库并推送到聊天、语音备忘转写整理。
7. **客户端**：`loomcraft-ui` 登录、聊天、广场、我的资产全部正常。

---

## 3. 日常启停

```bash
# 状态
launchctl print gui/$(id -u)/ai.loomcraft.server | head -20

# 改完代码后重启（先构建）
npm run build:all && launchctl kickstart -k gui/$(id -u)/ai.loomcraft.server

# 健康检查（端口以 .env 为准；.env 不会自动导出到 shell，9888 只是兜底默认值）
PORT=$(sed -n 's/^LOOMCRAFT_PORT=//p' .env | tail -1); PORT=${PORT:-9888}
curl -s -o /dev/null -w '%{http_code}\n' "http://127.0.0.1:$PORT/health"
```

日志位置：

| 文件 | 内容 |
|---|---|
| `~/Library/Logs/loomcraft/server.log` | 启动、运行时信息、`[chatclaw]` 前缀的业务日志 |
| `~/Library/Logs/loomcraft/server.err.log` | 错误与 worker stderr |

---

## 4. 排障速查

| 现象 | 先看什么 | 常见原因 |
|---|---|---|
| 启动即退出 | `server.err.log` 末尾 | 端口被占（`EADDRINUSE`）、`.env` 缺 `LOOMCRAFT_TOKEN_SECRET`、数据目录不可写 |
| `Bootstrap failed: 5: Input/output error` | `launchctl print gui/$(id -u)/ai.loomcraft.server` | label 已加载；要重载先 `bootout` 再 `bootstrap` |
| 会话列表为空但智能体已回复 | 浏览器请求 `/api/sessions` 响应结构 | 前端解包层级与接口返回不匹配（接口返回 `{ success, data: [...] }`，前端应走 `sessionList()` 归一化） |
| 首条消息没有回包 | WS 帧序列 | `session_resolved` 必须在标题写入之后、模型校验通过之后发出 |
| 小程序接口 500 / `ERR_ACCESS_DENIED` | `server.err.log` 中 `[miniprogram-worker:*]` | Worker 白名单未覆盖入口路径；检查 `--allow-fs-read` 是否覆盖 `server/` |
| 构建失败 | 该项目的 `build` 输出 | 依赖不在共享池白名单、`vite.config.js` 被改写、环境中缺少必要变量 |
| 模型报"无权限" | `platform.db` 的 `user_profiles` / `user_roles` | 角色白名单不含该 `full_id`，或模型已 `enabled = 0` |

排障原则：**先只读诊断真实数据与日志**（数据库行、JSONL 事件、日志原文），确认现象再改代码。

---

## 5. 数据备份与迁移

整个运行期状态都在 `LOOMCRAFT_DATA_DIR` 一个目录里，备份即整目录拷贝：

```bash
# 停服务后整目录归档
launchctl bootout gui/$(id -u)/ai.loomcraft.server
tar -czf ~/loomcraft-backup-$(date +%F).tar.gz -C ~ .loomcraft
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/ai.loomcraft.server.plist
```

注意事项：

1. **SQLite 是 WAL 模式，`*.db` 与同目录的 `*.db-wal` / `*.db-shm` 是一组**。只拷 `.db` 会丢掉尚未 checkpoint 的事务；要么停服务后整目录拷贝（关闭连接会自动 checkpoint），要么用 `sqlite3 platform.db ".backup out.db"` 做在线一致备份。
2. `sessions/` 是模型上下文的真相来源，`messages.db` 只是展示层；两者一起备份才能完整还原会话。
3. 换机或改 `LOOMCRAFT_DATA_DIR` 后，首次启动的路径对账会重写库里的绝对路径；对账只处理能唯一确定的目标，其余保留并告警。
4. `miniprogram/_shared_build_cache/` 可以丢弃，会按需重建。

---

## 6. 性能基线

单进程独立运行时的目标值（正常配置、无并发构建时）：

| 指标 | 目标 |
|---|---|
| 冷启动到 `/health` 可用 | < 1.5 s |
| 空闲常驻内存（RSS） | < 200 MB |
| 首包框架开销 | < 30 ms |
| 外部依赖 | 仅 Node >= 22.5（内置 `node:sqlite`） |

跑长会话或大项目后 RSS 上涨属正常，只要不持续单调增长即可；持续增长优先排查工具结果未截断与会话日志未压缩。
