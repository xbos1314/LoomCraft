# 架构与数据模型

> 本文描述运行时目录布局、各 SQLite 库的职责边界，以及必须保持稳定的 HTTP / WebSocket 契约。

---

## 1. 数据目录布局

所有运行期状态集中在 `LOOMCRAFT_DATA_DIR`（默认 `~/.loomcraft`）下，进程换机只需要搬这个目录。

| 路径 | 内容 |
|---|---|
| `platform.db` | 账号 RBAC、角色权限、智能体名册 `managed_agents`、智能体元数据、模型服务商与目录、平台设置、审计日志 |
| `messages.db` | 前端聊天窗口展示用的消息表（与会话事件日志职责分离）。除正文/附件外，还以 `turn_id` + `trace_json` 保存该回合**已脱敏、已裁剪（≤ 64 KB）**的执行轨迹摘要，历史回放无需再拉 `session.v1.jsonl` |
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

所有库统一走 Node 内置的 `node:sqlite`（WAL 模式，`synchronous = NORMAL`，`busy_timeout = 5s`），写入即提交、崩溃由 WAL 保证原子；启动时按 `CREATE TABLE IF NOT EXISTS` 幂等迁移，不引入外部迁移框架。

数据层通过 `src/db/sqlite.ts` 适配：对外暴露 sql.js 风格的 `run(sql, params)` / `exec(sql, params)`（返回 `{ columns, values }`），内部是 `DatabaseSync`。这样查询代码不必跟着引擎重写，也便于把 `exec` 的空结果行为、参数归一化（`undefined`/`boolean`/`NaN`）固定在适配层里。

### 2.1 `messages` 表增量列（执行轨迹）

| 列 | 类型 | 说明 |
|---|---|---|
| `turn_id` | `TEXT` | 产出该消息的 Turn id，用于"流式气泡 → 落库气泡"按 id 无缝交接；旧行为 `NULL` |
| `trace_json` | `TEXT` | `TurnExecutionTrace` 的 JSON（`version: 1`），由 `compactTraceForStorage()` 裁剪到 ≤ 64 KB；旧行为 `NULL` |

两列都是**纯增量**：幂等 `ALTER TABLE` 补齐，`rowToMessage()` 反序列化失败时静默降级为 `undefined`，因此旧客户端与旧消息记录完全不受影响。

---

## 3. HTTP 契约

路径与字段是稳定契约，控制台与 `loomcraft-ui` 都依赖它们。

**请求体上限**：所有入口统一走 `readBody()`（`src/http/body-limit.ts`），默认 **1 MB**；上传路径显式放宽到 **32 MB**（20 MB 文件经 base64 约 27 MB 文本），用户自定义小程序 API 代理为 **8 MB**。两处检查缺一不可——先按 `Content-Length` 预判，再在读取过程中累加字节数，因为分块传输（`Transfer-Encoding: chunked`）根本没有 `Content-Length`。超限返回 `413` 并带 `Connection: close`，让客户端关闭连接，否则未读完的剩余字节会被当成下一个请求；超限时已缓冲的分片立即丢弃，不会留在内存里。此前各 handler 各自 `body += chunk`，无一处设上限，单个请求即可把堆打满。

### 3.1 认证与账号
`POST /auth`、`POST /auth/logout`、`GET /auth/pubkey`、`GET /api/auth/me`、`POST /users/avatar`、`GET /users/info`

**凭证信封**（`src/auth/credential-key.ts` + `credential-envelope.ts`）：`POST /auth` 接受两种请求体，但不会同时接受一半一半——

| 请求体 | 条件 | 说明 |
| --- | --- | --- |
| `{ kid, credential, captcha? }` | 默认优先 | `credential` 是 `{v:1,u,p,ts,n}` 的 RSA-OAEP-256 / 3072 位密文（base64url） |
| `{ username, password, captcha? }` | 仅 `ALLOW_PLAINTEXT_LOGIN=1` | 升级兼容期保留；设为 `0` 后返回 `400 ENCRYPTION_REQUIRED` |

约定：

1. **解密失败绝不回落明文**。`kid` 未知、密文损坏、`ts` 超出 ±60 秒、nonce 重放，一律 `400 CREDENTIAL_ENVELOPE_INVALID` 并带 `reason`（`unknown_kid` / `decrypt_failed` / `stale_timestamp` / `replayed` / `malformed` / `missing`）。回落等于把「发个坏密文」变成降级开关。
2. **防重放靠密文内部的 `ts` + `n`**。RSA-OAEP 每次密文都不同，所以不能比对密文，但可以原样重放；`n` 写入 `nonce-store` 的 `consumed` 表（TTL 120 秒），`ts` 限 ±60 秒。两者都在密文里，客户端改不了。
3. **解封在限流之前**。`(IP, 用户名)` 这一维的计数键必须先从密文解出用户名，所以顺序是「传输检查 → 解封 → 限流 → 人机验证 → 账密」。代价是未认证的 RSA 私钥运算，因此单独按 IP 做 120 次/分钟令牌桶（`AUTH_RATE_LIMITED`），与验证码签发桶分开。
4. **公钥分发**：`GET /auth/pubkey` 返回 `{ keys: [{ kid, alg, key, status }], default_kid, ttl }`，`kid` = SPKI DER 的 SHA-256 前 16 字节 base64url（跨副本稳定，且不会与密钥本身漂移）。`index.html` 下发时把同一份快照注入 `<script type="application/json" id="lc-cred-key">` 作为 Web 端预加载——零往返、跟随部署而非构建产物、且因为是 JSON 而非内联脚本，严格 CSP 下不需要 `unsafe-inline`。注入失败不影响登录，前端会回落接口。
5. **密钥来源**：`LOOMCRAFT_CREDENTIAL_KEY`（PEM）→ `~/.loomcraft/credential-key.pem` → 自动生成（600）。`LOOMCRAFT_CREDENTIAL_KEY_LEGACY` 与「环境变量已配置但文件仍在」两种情况都会作为 `legacy` 一并暴露，供轮换期继续解开旧 `kid`。多副本必须共用同一把，否则表现为登录随机失败。
6. **传输层**：`src/http/security.ts` 的 `isSecureRequest()` 只看 socket 对端（TLS 加密、loopback、或 `TRUST_PROXY=1` 下的 `X-Forwarded-Proto`），不看限流用的 `X-Real-IP`——否则伪造头就能冒充本机。`Secure` Cookie 按请求实际协议决定而非按环境变量，迁移期两种入口都能用；HSTS 仅在 HTTPS 且非 loopback 时下发，不含 `includeSubDomains`。

登录防人机（默认启用，`LOOMCRAFT_CAPTCHA_MODE` 默认 `slider`；可设 `off`）：

| 接口 | 作用 |
| --- | --- |
| `GET /auth/captcha/config` | 登录页策略：启用时给出画布尺寸与容差，另带 `credential_encryption: "optional" \| "required"`，`off` 时 `mode` 为 `off` |
| `GET /auth/captcha` | 签发一次挑战：`{ mode, background, piece_image, piece_y, piece_pad, piece_image_width, piece_image_height, token, width, height, piece, max_x, tolerance }`（两张 PNG data URL + HMAC 签名票据，5 分钟有效、一次性消费；拼图块图片含透明边距，前端按 `piece_pad` 回退定位）；按客户端 IP 令牌桶限流（默认 30 次/分钟），超限 `429 CAPTCHA_RATE_LIMITED` + `Retry-After` |
| `POST /auth` | 请求体见上表，可带 `captcha`：base64 的 `{token, x, duration, points}` |

`POST /auth` 的校验顺序固定为**传输检查 → 凭证解封 → 失败限流 → 人机验证 → 账密比对**。三点约定：

1. **一次性票据**：挑战校验通过后立即作废（早于密码比对），否则解一次谜题就能重放试 N 个密码。因此登录失败后前端必须重新取挑战。
2. **限流键为 `IP` 与 `(IP, 用户名)`**，不按用户名单独计数——否则任何人几条错误密码即可定向锁死已知账号。锁定时长按 `lockMs × 2^超出次数` 递增，封顶 24 小时；登录成功清零。衰减窗口为 `max(2 × lockMs, 1h)`，**必须长于单次锁定**——若等于锁定周期，解锁那一刻 `now - lastAt` 正好满足重置条件，计数每轮归零，指数递增形同虚设（这是首版的实现缺陷）。默认配置下的稳态是：攻击者最多锁到 1 小时，之后等待解锁的时间本身超过衰减窗口，只能从头再来。客户端 IP 由 `resolveClientIp()`（`src/auth/client-ip.ts`）解析：`TRUST_PROXY=1` 时优先 `X-Real-IP`（覆盖写入，不可伪造），其次取 `X-Forwarded-For` **最右**一跳（`$proxy_add_x_forwarded_for` 下最左值由客户端提供），解析失败则回落 socket 对端，避免垃圾头变成无限计数桶。
3. **人机验证失败不计入失败次数**（它不是密码猜测），只返回 `code: "CAPTCHA_FAILED"` 与 `reason`；账号密码失败返回 `INVALID_CREDENTIALS` 并带 `attempts_remaining`，超阈值返回 `429 LOGIN_THROTTLED` 与 `Retry-After`。`authenticateUser` 在**用户名不存在时也执行一次等成本的 argon2 校验**（加载时预热的 dummy hash），否则「立即返回 vs 数十毫秒」的差异足以用响应耗时批量枚举账号，而限流只能限次数、抹不平耗时。

人机验证对**所有客户端一视同仁**：`LOOMCRAFT_CAPTCHA_MODE` 启用后，每次登录都要提交挑战。前端也不预加载拼图——点击「登录」后才弹窗取题，拖动拼图块或下方滑块，松手即自动提交。

签发端点的令牌桶（`src/auth/issue-rate-limit.ts`）只解决**存量与带宽**，不解决人机识别：实测签发一次约 10 ms / 29 KB（两次 PNG 渲染：一次场景底图，一次裁成拼图块），单机 CPU 打不满，它的作用是阻止单个客户端刷满 `pending` 表（`MAX_PENDING = 2000`，FIFO 淘汰会挤掉别人正在解的题）。分布式刷仍可绕开——那个面靠上限兜底，不靠速率。

挑战由 `src/auth/slider-captcha.ts` 生成：服务端程序化绘制场景（固定种子 PRNG），随机挖出缺口并给出一块内容取自该缺口的拼图块，两张图都经 `@resvg/resvg-js` 栅格化为 PNG 后以 data URL 返回（该依赖为可选，缺预编译二进制时回落内联 SVG 并告警）。拼图块的做法是**先把场景渲染成一张底图，再把它作为单个 `<image>` 放进裁剪组**：`@resvg/resvg-js` 在裁剪组里遇到「实际几何与裁剪区完全不相交」的形状时会 `unwrap()` 失败并 abort 整个进程，而一张覆盖画布的 image 永远不会命中这个缺陷。轮廓靠裁剪得到，不是把矩形画满再描边——后者会让圆形凸起两侧的角落变成不透明。**缺口位置只存在服务端内存**（`src/auth/nonce-store.ts` 的 `pending` 表，键为 nonce），token 的 payload 只有 `{v, p, k, n, e}`——签名不是加密，base64 可逆，因此票据里不放任何需要保密的字段。**它的安全边界需要如实理解**：返回的是像素，缺口位置只体现在颜色里，脚本要拿到答案得先解码 PNG 再做图像处理——栅格化不是加密，缺口仍肉眼可见，它只是拿掉了可读的结构；轨迹校验（采样点数量、耗时、单步跨度）中每个值都由客户端提供，只是对朴素脚本的减速带，不是防御。真正的防线仍是「位置容差 + 一次性票据 + 失败限流」。反代部署需设 `LOOMCRAFT_TRUST_PROXY=1`，且代理侧应覆盖式写入 `X-Forwarded-For`（`$remote_addr`），否则限流会把所有公网用户算成同一个 IP。运维细节见 README 的「登录防护」章节。

### 3.2 智能体与模型
- `GET /agents`、`GET /agent/models?agent_id=...`
- `GET/POST /api/agents`、`GET/PUT/DELETE /api/agents/:id`、`POST /api/agents/:id/clone`、`POST /api/agents/:id/submit-review`、`POST /api/agents/:id/review`
- `GET /api/models/overview`、`POST/PUT/DELETE /api/models/providers/:id`、`POST/PUT/DELETE /api/models/providers/:id/models/:modelId`、`PUT /api/models/defaults`、`POST /api/models/test`

### 3.3 消息与会话
- `GET /messages`、`GET /messages/sync`、`DELETE /messages?agent_id=...`
- `GET /api/sessions`（含归档）、`GET /api/agents/activity`
- `GET /api/sessions/:id/live-trace?agent_id=...`：进行中回合的内存轨迹快照（刷新/切会话恢复用）。严格校验 `requireAuth` + 智能体 RBAC + 会话归属，按 `(accountId, agentId, sessionId)` 三元组隔离；会话空闲或已结束返回 `data.live = null`，读到他人会话返回 404。同时在 `/sessions/:id/live-trace`（无 `/api` 前缀）提供同义路由。
- `GET /api/sessions/:id/context?agent_id=...&model=...`：只读的上下文预算（自动压缩状态），返回 `{ estimated_tokens, context_window, usage_ratio, threshold_ratio, checkpoint_count, last_compacted_at }`。阈值默认 0.75，`context_window` 由 `resolveContextWindow()` 按 `model` 覆盖 → 会话偏好 → 智能体 `model_ref` → 平台默认解析出**真实窗口**（而非固定 128000）。隔离与 `live-trace` 完全一致（RBAC + 会话归属 + 三元组），未知或他人会话一律 404。同样支持 `/sessions/:id/context` 无前缀路由。

### 3.4 六大品类与广场
- `GET/POST /api/projects`、`GET/PUT/DELETE /api/projects/:appId`
- `POST /api/projects/:appId/build|publish|review|rollback|remix`、`GET /api/projects/:appId/cover`
- `GET /api/showcase`（`public_only=1`）、`GET /plaza`
- 静态与预览：`/web/*`、`/miniprogram/*`、`/minigame/*`、`/dashboard/*`、`/slides/*`、`/scene3d/*`、`/promo/*`

### 3.5 文档 / 文件 / 备忘 / 治理
`/api/documents/*`、`/document/*`、`/api/files/*`、`/files/*`、`/api/memos/*`、`/api/admin/*`、`/system/*`、`/health`

`GET /health` 返回进程存活与运行时模式，是外部守护与探活的唯一入口。

**审计日志访问控制**：`GET /api/admin/audit-logs` 由独立权限 `audit:view` 门禁，与 `system:view` 分离——审核员持有 `system:view` 只能看到概览里的近期留痕摘要，进入审计日志页需要 `audit:view`（默认仅超级管理员的 `*` 覆盖）。查询参数：`page`、`page_size`、`q`（模糊匹配操作人 / 动作 / 对象 ID / 详情 JSON）、`action`（精确动作码）、`action_prefix`（按 `前缀.` 归类，与 `action` 互斥且精确值优先）、`start_time` / `end_time`（毫秒或 ISO 字符串）。响应附 `actions` 动作清单（含出现次数），前端据此生成类别与动作筛选下拉，不在前端硬编码枚举。

**审计日志清理**：`POST /api/admin/audit-logs/batch-delete`，请求体 `{ ids: string[] }`，由独立权限 `audit:manage` 门禁——**持有 `audit:view` 不等于可以删**。约束与语义：

- 单次 1–200 条，空选择或超出上限直接 400，不静默截断；重复与空白 id 自动去重。
- 物理删除、不可恢复，前端必须二次确认。
- 删除动作本身写入一条 `platform.audit_purge` 留痕（含操作人、删除条数、被删 id 前 100 个），**该动作的记录被删除接口永久跳过**（`skipped[].reason = 'protected'`），否则清理行为可被自我抹除，等于给洗痕迹留后门。
- 不存在的 id 归入 `skipped[].reason = 'not_found'`，不报错，保证接口幂等。
- 留痕写入失败不回滚已完成的删除，响应以 `traced: false` 如实告知并记 error 日志。

---

## 4. WebSocket 契约（`/ws`）

### 4.1 连接与鉴权

浏览器无法在 WebSocket 握手时设置自定义头，所以凭证走**子协议**：客户端把 `['lc.v1', 'lc.token.<jwt>']` 放进 `Sec-WebSocket-Protocol`，服务端从 `lc.token.` 前缀取出 JWT，并在 101 响应里回 `lc.v1`。

不放 query 的原因很直接：URL 会进 nginx 的 access/error log、`Referer` 以及各级代理的追踪记录，等于把 7 天有效的会话凭证写进磁盘。

旧客户端仍可用 `/ws?token=<jwt>` 连接——服务端保留回落并打一条 `deprecated` 警告，这样一次部署不会踢掉从旧 bundle 加载的页面。反代需要透传 `Sec-WebSocket-Protocol`（nginx 默认转发，无需额外配置）。

### 4.2 客户端上行

| 帧 | 字段 | 说明 |
|---|---|---|
| `send_text` | `text`、`agent_id`、`request_id`、`model?`、`attachments?` | 发消息；`agent_id` 缺省用默认智能体。`thinking_level` / `thinking_effort` 仍可发送但会被忽略（思考强度只由模型与全局配置决定） |
| `send_image` / `send_audio` / `send_voice` / `send_video` / `send_file` | 媒体描述 | 媒体消息，落库后走同一 Turn 流程 |
| `stop_agent` | `agent_id` | 中止当前 Turn，毫秒级取消 LLM 请求与工具 |
| `ping` | — | 心跳 |

### 4.3 服务端下行

| 帧 | 关键字段 | 说明 |
|---|---|---|
| `pong` | — | 心跳应答 |
| `session_resolved` | `agent_id`、`session_id`、`request_id` | 首条消息落库后回传真实会话 id，前端据此接管"草稿会话" |
| `message_sent` | `session_id`、`id`、`timestamp` 等 | 入站消息已持久化 |
| `stream_delta` | `agent_id`、`turn_id`、`step?`、`channel`（`text` / `thinking`）、`delta` | 流式增量；前端同时兼容完整 `message` 落地。`step` 为纯增量字段，用于把增量归到具体步 |
| `turn_start` | `agent_id`、`session_id`、`turn_id`、`model?`、`thinking_level?` | Turn 开始（执行轨迹卡片初始化） |
| `tool_call_started` / `tool_call_finished` | `agent_id`、`session_id`、`turn_id`、`step`、`tool_call_id`、`tool_name`、`status`、`is_error?`、`duration_ms?`、`presentation` | 单工具粒度事件；`presentation` 为服务端已脱敏、已剥离宿主机路径的语义化展示模型 |
| `turn_end` | `agent_id`、`session_id`、`turn_id`、`status`、`steps`、`duration_ms` | Turn 结束；最终 `message` 会紧随其后携带 `trace` |
| `context_usage` | `agent_id`、`session_id`、`estimated_tokens`、`context_window`、`usage_ratio` | 只读上下文占用（每步组装上下文后推送）；`context_window` 是当前模型的真实窗口。纯增量帧，旧客户端忽略 |
| `session_compacted` | `agent_id`、`session_id`、`before_tokens`、`after_tokens`、`summary_preview` | 自动压缩落地，前端据此弹"上下文已自动压缩：98K → 18K"轻提示；`summary_preview` 已脱敏。纯增量帧 |
| `message` | `id`、`session_id`、`contentType`、`content`、`fileUrl?`、`attachments?`、**`turn_id?`**、**`trace?`** | 出站/入站消息落地；`turn_id`/`trace` 为纯增量字段，旧客户端忽略 |
| `agent_activity` | `agent_id`、`status`、`label?`、`toolName?` | 思考 / 调工具 / 作答 / 完成状态（`label` 现为具体动作，如「正在编辑 app/src/App.vue」） |
| `agent_activity_snapshot` / `agent_activity_overview_snapshot` | 快照 | 连接建立或多标签页时的状态补齐 |
| `agent_stop_completed` | `agent_id` | 中止已生效 |
| `typing_start` / `typing_stop` | `agent_id` | 打字指示 |
| `error` | `error`、`request_id?` | 错误回包 |

### 4.4 会话归属时序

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
