# LoomCraft（织机智造）

<p>
  <img src="docs/assets/badge-node.svg" alt="node >= 22.5" />
  <img src="docs/assets/badge-tests.svg" alt="457 tests passing" />
  <img src="docs/assets/badge-kinds.svg" alt="6 deliverable categories" />
  <img src="docs/assets/badge-license.svg" alt="MIT" />
</p>

**一句需求，或一份 PRD，换一个能扫码打开的作品。**

LoomCraft 是一个可独立运行的多用户 AI 智能体智造平台：`node dist/standalone.js` 一个进程就是完整服务——HTTP API、WebSocket 实时对话、Web 控制台、六大品类作品沙箱引擎、文档知识库、云文件交付中心与 RBAC 治理体系，不依赖外部宿主或插件框架。

> 运行开销：冷启动 **0.70s**。单次交付平均 **184s**、**约 19.8 万输入 token**。

---

## 一次真实交付长什么样

同一个账号、同一个模型（`zhipu/glm-5.3-flash`，思考强度 `high`），**2026-12-11** 一天内连续 5 个需求的记录：

| # | 用户实际输入 | 交付物 | 耗时 | 步骤 | 工具调用 | 输入 / 输出 tokens |
|---|---|---|---|---|---|---|
| 1 | 《赛场实时互动投票小程序 PRD》文档 | 扫码即用的现场投票小程序（星级评分 + 防刷票 + 实时榜单） | 235s | 15 | 18 | 273,973 / 13,241 |
| 2 | 《织机星际跃迁小游戏策划案》文档 | HTML5 Canvas 躲避小游戏（三轨切换 + 连击倍率） | 170s | 7 | 11 | 158,551 / 10,709 |
| 3 | 一段创作指令（`kind=promo`） | 动态宣传视频 + 9:16 营销海报 | 248s | 10 | 11 | 317,051 / 18,672 |
| 4 | 《2026 路演交互式演讲 PPT 方案》文档 | 交互式演讲 PPT（放映 / 缩略图 / `.pptx` 导出 / 扫码遥控） | 80s | 7 | 6 | 107,686 / 5,297 |
| 5 | 一段创作指令（`kind=scene3d`） | Three.js 3D 数字孪生展厅（多机位 + 爆炸拆解 + 热点标注） | 186s | 7 | 8 | 134,721 / 12,656 |
| | **合计 / 平均** | **5 个构建就绪成品（3 个已发布）** | **919s / 184s** | **46 / 9.2** | **54 / 10.8** | **991,982 / 60,575** |

<img src="docs/assets/delivery-duration.svg" alt="5 次真实交付的端到端耗时：80s 到 248s，平均 184s" width="780" />

<img src="docs/assets/delivery-tokens.svg" alt="同一批交付的 token 消耗：输入 991,982、输出 60,575" width="780" />

### 成功率与返工

| 指标 | 实测值 |
|---|---|
| 单轮完成率 | **5 / 5** |
| 工具调用报错 | 54 次里 3 次失败（5.6%），**全部由智能体在同一轮内重试修复** |
| 人工介入 | **0 次**，无追加追问、无人工改稿 |
| 交付形态 | 均已构建产出 `dist/` 与自动截图封面 `renders/cover.jpg`，`status` 全为 `ready`；其中 **3 个已发布**（`publish_status=published`）可公开访问，2 个小程序 / 小游戏构建就绪但**停在未发布态**，等审核放行 |

三次报错都发生在「批量写文件」这一步（一次写了 3 个文件时失败）：智能体读到报错后缩小批次重写，然后继续构建，这一轮没有中断。

### 这些数字是怎么来的

```bash
# 耗时、步数、工具调用数：直接读会话轨迹
sqlite3 ~/.loomcraft/messages.db \
  "SELECT json_extract(trace_json,'$.durationMs'),
          json_extract(trace_json,'$.summary.stepCount'),
          json_extract(trace_json,'$.summary.toolCallCount')
   FROM messages WHERE trace_json IS NOT NULL;"
```

- **耗时** = 该轮 `turn_start` → `turn_end`，取自 `trace_json.durationMs`
- **token** = 该轮最后一个 `assistant_step` 的累计 `usage`（每步都会重发上下文，所以输入天然远大于输出）。这是用量口径，折算费用请按所用服务商单价算
- **步数 / 工具调用** = `trace_json.summary`，报错数同源

---

## 生成之后：版本、审核、发布、回滚

构建完成只是中间态。从产物到对外可用，中间是平台内的几个显式操作：

- **每次构建留一个 revision**：工坊里可实时预览当前版本，本机历史里单个项目累计到 **77 个版本**，改坏了翻回上一版即可，不用重跑生成。
- **发布要过审核**：`miniprogram_releases` 记录 `version + status`（`pending_review` / `approved` / `rejected`），有发布权限的人审过才对外可见。前面 5 个成品里 3 个已发布、2 个仍是未发布态，就是这道闸门的结果。
- **回滚 = 把旧 revision 重新发布**：几秒钟，不产生新的 token 消耗。
- **封面取自产物本身**：构建完成后由 Headless Chrome 打开产物截图生成 `renders/cover.jpg`，广场列表显示的就是作品真实首屏。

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
- **发布与公开广场**：待审发布队列、一键回滚、免登录体验入口 `/plaza`，列表里是每个作品的真实封面。
- **文档知识库 & 云文件交付**：Markdown 协同编辑、一键转 Word（`.docx`）、AI 润色改稿、多模态预览与链接/二维码分享。
- **权限与治理**：多用户账号级隔离、RBAC 权限矩阵、智能体独立工作区、模型服务商与主备路由管理。
- **账号级安全边界**：所有工具调用由服务端强制注入身份，5 道门禁（Auth → IdentityBind → Ownership/PathSandbox → Execute → OutputGuard/Audit）；AI 生成的后端代码运行在 Node `--permission` 沙箱内。
- **登录防护**：默认启用自托管滑块验证码（服务端绘制并栅格化为图片，不向任何第三方发请求）+ IP/账号双维度失败限流 + 可选的凭证信封加密（浏览器用 RSA-OAEP 加密账号密码，零第三方依赖），详见[登录防护](#登录防护传输凭证加密人机验证失败限流)。

### 工具与技能

| 工具 | 说明 |
|---|---|
| `loomcraft_miniprogram` | 六大品类作品创建/构建/发布 + 托管源码读写（`read_file` / `write_file` / `edit_file` / `delete_file` / `batch_write_files`）+ 二进制资源导入（`import_file`：从工作区或账号存储把图片/音视频/字体搬进 `app/public/`，服务端直接复制字节，不经模型上下文） |
| `loomcraft_document` | 云文档元数据、正文读写（`read_content` / `write_content`）、Markdown → Word |
| `loomcraft_memo` | 语音备忘管理 + 内置 ASR 转写（`transcribe`） |
| `read_skill` / `memory_search` / `memory_get` / `memory_append` / `read_uploaded_file` | 渐进式技能加载、长期记忆与上传文件读取 |
| `web_search` / `web_fetch` | 可选联网（默认关闭，需配置搜索 Key，`web_fetch` 内置 SSRF 拦截） |
| `browser_fetch` | 可选无头浏览器渲染（检测到本机 Chrome 即启用，`LOOMCRAFT_BROWSER_ENABLED=false` 可关）：把 JS 渲染页面转成 Markdown，子资源同样过内网拦截；看不到需登录内容 |
| `download_file` | 下载公网图片/PDF/Office/压缩包/音视频（默认启用，`LOOMCRAFT_DOWNLOAD_ENABLED=false` 可关）：**默认落智能体工作区，不打扰用户**；`target=storage` 才存入账号文件存储并把图片作为图片气泡发出；20MB 上限 + 类型白名单 + 重定向逐跳 SSRF 校验 |
| `workspace_file` | 智能体工作区的文件操作（默认启用，`LOOMCRAFT_WORKSPACE_ENABLED=false` 可关）：`list` / `read` / `write` / `delete` / `restore` / `purge` / `send`，根固定为 `<DATA_DIR>/workspaces/<agentId>`；`send` 才是「发给用户」的动作（图片走气泡）；身份文件与 `memory/` 只读，文本 1MB 上限；删除移入 `.trash/` 后可 `restore` 还原、`purge` 彻底删除，回收站默认保留 7 天 / 上限 100MB（`LOOMCRAFT_WORKSPACE_TRASH_TTL_DAYS` / `_MAX_MB`），超限按最旧优先清理 |
| `transcribe_audio` | 可选语音转文字（远端 Whisper 兼容端点优先，未配置时用本机 `whisper` 模型；路径限制在账号存储/工作区内） |
| `tts_synthesize` | 可选语音合成（MiniMax `speech-2.8-hd`，配置 `LOOMCRAFT_TTS_API_KEY` 后注入；产物以 `content_type: "audio"` 语音气泡自动发到对话，音频落账号文件存储） |
| `admin_exec` | 可选宿主机 Shell（默认关闭，仅 `super_admin` + `LOOMCRAFT_ALLOW_ADMIN_EXEC=true`） |

技能包位于 `skills/`：`loomcraft-miniprogram`、`loomcraft-dashboard`、`loomcraft-minigame`、`loomcraft-document`、`loomcraft-memo`、`md-to-word`、`minimax-tts`、`speech-to-text`。

---

## 环境要求

- **Node.js** >= 22.5（`node:sqlite` 自 22.5 起提供；推荐 24 LTS）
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

> 登录人机验证默认开启（`LOOMCRAFT_CAPTCHA_MODE=slider`）。填好账号密码点「登录」后弹出滑块拼图窗口，拖动拼图块或下方滑块，松手自动验证并登录。在 HTTPS 或 localhost 下，账号密码还会先用服务端公钥加密再提交。详见[登录防护](#登录防护传输凭证加密人机验证失败限流)。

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
3. 进入「模型管理」新增模型服务商与模型，点击「测试连通性」。推理模型可在同一弹窗里设置**默认思考强度**，该模型每次对话都按此档位运行；未设置时取「全局默认思考强度」（初始 `low`）。思考强度只在模型与全局两处配置，会话与智能体不单独设置。
4. 在「AI 智造工坊」开始对话与创作。

---

## 从 npm 包安装（可选）

包里已包含编译后的服务端 `dist/` 与 Web 控制台 `web/dist/`，装完直接跑：

```bash
npm i -g loomcraft
LOOMCRAFT_TOKEN_SECRET=$(openssl rand -hex 32) loomcraft   # 等价于 node dist/standalone.js
```

> `.env` 是从**包安装目录**读取的，不是当前工作目录；用环境变量传配置更省事。数据目录仍然是 `~/.loomcraft`（`LOOMCRAFT_DATA_DIR` 可覆盖）。

---

## Docker 部署

```bash
cp .env.example .env    # 填写 LOOMCRAFT_TOKEN_SECRET
docker compose up -d    # 默认映射 9888（compose 内固定，不受 .env 的 LOOMCRAFT_PORT 影响），数据持久化在 loomcraft-data 卷
```

容器以非 root 用户运行，数据目录挂载于 `/data`（对应 `LOOMCRAFT_DATA_DIR=/data`）。

---

## 登录防护（传输、凭证加密、人机验证、失败限流）

`POST /auth` 是平台唯一的口令入口，因此在比对密码之前先过四道闸门。

### 校验顺序

```
POST /auth
  ├─ 0. 传输检查   明文非本机且 REQUIRE_HTTPS=1 → 400 HTTPS_REQUIRED
  ├─ 1. 凭证解封   密文无效/超时/重放 → 400 CREDENTIAL_ENVELOPE_INVALID
  ├─ 2. 失败限流   已锁定 → 429 LOGIN_THROTTLED（带 Retry-After）
  ├─ 3. 人机验证   未通过 → 400 CAPTCHA_FAILED（reason: missing / malformed / invalid / expired / replayed / trajectory）
  └─ 4. 账密比对   失败 → 401 INVALID_CREDENTIALS（带 attempts_remaining）
```

顺序是刻意的：**限流在账密之前**，被锁的客户端无法通过响应差异判断用户名是否存在。凭证解封必须在限流之前——不先解出账号，就无从计算 `(IP, 用户名)` 这一维的计数。

### 凭证信封加密（应用层）

传输保密由 TLS 承担；应用层信封加密是**纵深防御**，缩小 TLS 终止点之后的泄露面——反向代理的 `access.log`、API 网关、浏览器扩展、前端错误上报 SDK。它不能替代 HTTPS：能改页面脚本的攻击者，同样能把公钥换掉。

**算法**：RSA-OAEP，SHA-256，MGF1-SHA256，3072 位（单次可加密 318 字节）。公钥以 SPKI base64url 下发，浏览器用 `crypto.subtle.importKey('spki', …)` 直接导入，**零依赖**。

**流程**

1. 页面加载时拿到公钥（见下）；
2. 提交前把 `{"v":1,"u":账号,"p":密码,"ts":毫秒时间戳,"n":随机数}` 整体加密，请求体变成 `{ kid, credential }`，账号密码字段不再出现在明文里；
3. 服务端按 `kid` 选私钥解密，校验时效与一次性；
4. 解出来的账号密码走原有的限流、人机验证、argon2 比对。

**公钥分发**

- `GET /auth/pubkey` 是**唯一权威**：`{ keys: [{ kid, alg, key, status }], default_kid, ttl }`。
- 服务端返回 `index.html` 时把同一份快照注入 `<script type="application/json" id="lc-cred-key">`，前端优先读它。三个好处：零额外往返；公钥跟随部署而不是跟随构建产物（`index.html` 是 `no-store`，bundle 会被缓存数周）；轮换密钥不用重新构建前端。
- 用 `application/json` 而不是内联脚本，浏览器不会执行它，**严格 CSP 下也不需要 `unsafe-inline`**。
- 注入只是预加载：快照缺失或 `kid` 过期时，前端会回落 `/auth/pubkey` 并自动重试一次。

**防重放**（必须有）

RSA-OAEP 每次加密结果不同，所以密文不能被比对，但**可以被原样重放**。没有时效校验的话，抓到一次登录请求就等于拿到一把永久钥匙。因此：

- `ts` 与服务端时间差必须 ≤ 60 秒；
- `n` 写入现有的一次性 nonce 表（TTL 120 秒），重复即拒；
- 两者都在密文内部，攻击者改不了。

**失败策略**

解密失败、`kid` 未知、超时、重放，**一律 400，绝不回落明文分支**——回落等于给攻击者一个降级开关。前端在没有安全上下文时直接禁用登录按钮并说明原因，**不会**退化成 jsencrypt / node-forge 那类纯 JS 实现：它们固定 PKCS#1 v1.5 填充，有已知攻击面，比不做更糟。

**密钥管理**

| 来源 | 说明 |
|---|---|
| `LOOMCRAFT_CREDENTIAL_KEY` | 私钥 PEM（支持 `\n` 转义，方便 compose / k8s secret） |
| `~/.loomcraft/credential-key.pem` | 未配置环境变量时读取；不存在则自动生成（权限 600） |
| `LOOMCRAFT_CREDENTIAL_KEY_LEGACY` | 轮换期保留的旧私钥，继续服务持有旧 `kid` 的页面 |

- **多实例必须共用同一把私钥**，否则负载均衡会把请求打到解不开的副本上，表现为「登录随机失败」。
- 轮换：把新私钥写进 `LOOMCRAFT_CREDENTIAL_KEY`，旧私钥移到 `LOOMCRAFT_CREDENTIAL_KEY_LEGACY`，等存量页面自然过期后再删。
- 启动日志会打印生效的 `kid` 与来源，`source … (generated)` 表示是自动生成的。

### 人机验证：自托管滑块拼图

服务端按请求程序化绘制场景（色块与线条，无外链图片），随机挖出一个缺口，同时给出一块内容取自缺口的拼图块。两张图都在服务端**栅格化为 PNG**，以 data URL 返回。拖动拼图块本身、或拖动下方滑块带动它，把拼图块送进缺口即可。

- 实现：`src/auth/slider-captcha.ts`（服务端）+ `web/src/components/SliderCaptcha.vue`（前端）
- 交互：登录页不预先显示验证码。填好账号密码点「登录」后弹出验证窗口，**松手即自动提交**，无需再点一次。拼图块与下方滑块都能拖，两者各自的行程尺度不同（滑块走完整条轨道，拼图块只走缺口那一段），但都 1:1 跟手
- 依赖：`@resvg/resvg-js`（可选，预编译二进制，MPL-2.0，见 `THIRD-PARTY-NOTICES.md`）。**不向 Google / Cloudflare 等第三方发送任何请求**，内网与私有化环境完全可用；所在平台没有预编译包时自动回落到内联 SVG，功能不受影响（但防护降级，启动日志会告警）
- 容差：`LOOMCRAFT_CAPTCHA_SLIDER_TOLERANCE`，默认 1.6%（320px 轨道约 5px），盲猜命中率约 1/60

**机制**

- 挑战由 `GET /auth/captcha` 签发，返回 `{ mode, background, piece_image, piece_y, piece_pad, piece_image_width, piece_image_height, token, width, height, piece, max_x, tolerance }`；`token` 为 `base64url(payload).hmac`（密钥由 `LOOMCRAFT_TOKEN_SECRET` 经 HKDF 派生），默认 5 分钟有效。拼图块图片带一圈透明边距（`piece_pad`），前端定位时按同一边距回退，保证与缺口对齐
- **token 里不含答案**：payload 只有 `{v, p, k, n, e}`（格式版本、用途、题型、一次性 nonce、过期时间），缺口位置存在服务端内存里，按 `n` 取回。签名只保证不可篡改，**不是加密**——base64 是可逆的，所以任何不能公开的字段都不放进去
- **一次性消费**：校验通过立即作废，防止「解一次谜题、重放试 N 个密码」。因此登录失败后前端会重新取挑战
- 验证码失败**不计入**登录失败次数——它不是密码猜测，计入会让攻击者用垃圾票据锁死已知账号
- **签发限流**：`GET /auth/captcha` 按客户端 IP 做令牌桶限流，默认 30 次/分钟（`LOOMCRAFT_CAPTCHA_ISSUE_PER_MINUTE`，`0` 关闭），超限返回 `429 CAPTCHA_RATE_LIMITED` 与 `Retry-After`。这是**卫生措施，不是防御**：实测签发一次约 10 ms / 29 KB（两张 PNG），单机 CPU 打不满；它挡住的是「一个客户端把未解挑战表刷满、挤掉别人正在解的题」和带宽/日志放大

**安全边界**

- 返回的是像素图，不是矢量标记：缺口位置只体现在像素颜色里，脚本要拿到答案得先解码 PNG 再做图像处理，用正则读 `x="210"` 那条路已经不通。**栅格化不是加密**——缺口依然肉眼可见，它只是拿掉了可读的结构
- 它挡住的是**没有 SVG/CV 处理能力的脚本化撞库**，以及每一次尝试都要付一次往返（由失败限流计数）
- 轨迹校验（采样点数量、耗时、单步跨度）只是对朴素脚本的减速带，**不是防御**：里面每个值都由客户端提供，可以伪造
- 实际防线是「位置容差 + 一次性票据 + 失败限流」三者叠加

### 失败限流

按 **客户端 IP** 与 **(IP, 用户名) 组合** 两个维度计数，**不按用户名单独计**——只按用户名计的话，任何人几条错误密码就能把任意已知账号锁死（跨 IP 的拒绝服务）。

**锁定时长阶梯**（默认 `MAX_FAILS=5`、`LOCK_MS=15 分钟`）：

| 连续失败次数 | 锁定时长 |
|---|---|
| 5 | 15 分钟 |
| 6 | 30 分钟 |
| 7 | 1 小时 |
| 8 及以上 | 继续翻倍，封顶 24 小时 |

| 项 | 行为 |
|---|---|
| 升级条件 | 锁定期内无法提交（提前返回 429），所以升级只发生在「解锁后立刻又来」的情形 |
| 衰减 | 距上次失败超过 `max(2 × 锁定, 1 小时)` 且锁已解除，计数从零开始。窗口必须**长于**单次锁定，否则解锁瞬间就满足重置条件，阶梯永远爬不上去 |
| 稳态 | 默认配置下攻击者最多锁到 1 小时：解锁后马上再来会升级，但升到 1 小时后，等待解锁的时间本身就超过衰减窗口，计数归零。试错周期从 15 分钟拉长到约 105 分钟 |
| 清零 | 登录成功，或服务重启（计数在内存中） |
| 时序 | 用户名不存在时也执行一次等成本的哈希校验，避免用响应耗时枚举账号 |

### 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `LOOMCRAFT_CAPTCHA_MODE` | `slider` | `slider` 滑块拼图；`off` 只保留账密 + 限流。接受 `slider/slide/puzzle/on/true/1/yes/enabled` 与 `off/none/false/0/no/disabled`，**非法值会告警并回落 `slider`** |
| `LOOMCRAFT_CAPTCHA_SLIDER_TOLERANCE` | `1.6` | 滑块允许的水平误差（轨道百分比，0.2–10）。320px 轨道下 1.6% ≈ 5px |
| `LOOMCRAFT_CAPTCHA_TTL_SECONDS` | `300` | 挑战有效期（30–3600 秒） |
| `LOOMCRAFT_CAPTCHA_ISSUE_PER_MINUTE` | `30` | 单个客户端每分钟可取的挑战数（0–600，`0` 关闭限流）。桶容量等于速率，即「一次 30 张，之后每 2 秒 1 张」 |
| `LOOMCRAFT_LOGIN_MAX_FAILS` | `5` | 触发首次锁定的连续失败次数（1–100） |
| `LOOMCRAFT_LOGIN_LOCK_MS` | `900000` | 基础锁定时长（≥1000 毫秒），后续失败翻倍 |
| `LOOMCRAFT_TRUST_PROXY` | `0` | 反代/隧道后设为 `1`，从 `X-Forwarded-For` 取客户端 IP |
| `LOOMCRAFT_CREDENTIAL_KEY` | 空 | 凭证信封的 RSA 私钥（PEM）。为空时读取 `~/.loomcraft/credential-key.pem`，不存在则自动生成。**多实例必须填同一把** |
| `LOOMCRAFT_CREDENTIAL_KEY_LEGACY` | 空 | 轮换期保留的旧私钥，继续解开旧 `kid` 的密文 |
| `LOOMCRAFT_ALLOW_PLAINTEXT_LOGIN` | `1` | 是否仍接受明文的 `username` / `password`。全量 HTTPS 后设为 `0`，此后只收密文 |
| `LOOMCRAFT_REQUIRE_HTTPS` | `0` | 设为 `1` 后，非 HTTPS 的 `POST /auth` 直接拒绝（**本机 loopback 永久豁免**，本地开发不受影响） |

> 数值型变量超出上述范围时不会报错，而是**静默回落到默认值**；启动日志里打印的是实际生效值，可用它核对。

服务启动时会打印当前策略，便于确认配置真的生效：

```
login captcha: slider (every login needs a challenge) | issue: 30/min | throttle: 5 failures -> 15m lock
```

### 按访问方式的预期

只要 `LOOMCRAFT_CAPTCHA_MODE=slider`，**任何来源的登录都要过滑块**，不区分公网、局域网或本机。凭证加密则取决于浏览器是否提供安全上下文（HTTPS 或 localhost）：

| 访问方式 | 验证码 | 凭证加密 |
|---|---|---|
| `https://<域名>` | 弹出 | 加密（`crypto.subtle` 可用） |
| `http://localhost` / `http://127.0.0.1` | 弹出 | 加密（浏览器把 loopback 视为安全上下文） |
| `http://<局域网IP>` | 弹出 | **不可用**——浏览器在非安全上下文不暴露 `crypto.subtle`。`ALLOW_PLAINTEXT_LOGIN=1` 时明文提交并在控制台告警；设为 `0` 后登录按钮禁用并提示改用 HTTPS |
| `http://<公网IP 或明文域名>` | 弹出 | 同上。明文传密码本身就不应使用，请补 TLS |

### 反向代理 / 隧道部署

反代后服务端看到的对端是代理自身，必须让真实 IP 传进来，否则**限流会把所有公网用户算成同一个 IP**，任何人 5 次错误密码就能锁住全站。

两步配置：

```bash
# 1. .env
LOOMCRAFT_TRUST_PROXY=1
```

```nginx
# 2. 代理侧：覆盖写入，而非追加
location / {
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header Host $host;
    proxy_pass http://127.0.0.1:9888;
}
```

> 服务端取值顺序：`X-Real-IP` 优先，其次 `X-Forwarded-For` 的**最右**一跳。
>
> - `X-Real-IP` 由 `proxy_set_header` **覆盖**写入，客户端伪造不了，所以最可信
> - `X-Forwarded-For` 在 `$proxy_add_x_forwarded_for` 下是**追加**模式，最左值是客户端自带的，所以取最右值（代理自己看到的对端）
> - 头缺失或解析不出 IP 时回落到 socket 对端地址，而不是拿一段垃圾字符串当计数键
>
> 即便如此，仍建议上面这样用 `$remote_addr` 覆盖写入两个头：语义最清晰，也不依赖服务端的取值策略。

前置代理时还应注意：**上游端口不要直接对公网放行**。若 `http://<公网IP>:9888` 可直连，攻击者既能绕过 TLS 明文传密码，也能伪造 `X-Real-IP` / `X-Forwarded-For` 绕过限流。请用安全组或防火墙只允许代理访问该端口。

### 压缩与缓存

静态资源由服务进程自己处理，反代不做也已经是压缩 + 可缓存的：

- **预压缩**：`/web/` 下的 JS/CSS 在首次读取时生成 brotli(q5) 与 gzip(6) 两份副本并驻留内存，按 `Accept-Encoding` 选择。主包 822 KB → **235 KB**（brotli，−72%），CSS 154 KB → 25 KB。生成一次约 28 ms，之后不再重复。
- **ETag + 304**：带 `If-None-Match` 的二次请求返回 `304` 与 0 字节。文件名带内容 hash 的 `/assets/*` 使用 `Cache-Control: public, max-age=31536000, immutable`，浏览器在有效期内连条件请求都不发；`/vendor/*` 无 hash，用 7 天 TTL 配合 ETag；`index.html` 是 `no-cache`，每次校验、命中即 304。
- **不再每请求读盘**：原先每个静态请求都会 `readFileSync` 整个 822 KB 并阻塞事件循环，现在文件内容（含压缩副本）缓存在内存，只在 mtime/size 变化时重读。

反代侧再加 gzip 是**兜底**，对 API 的 JSON 响应仍然有用（服务端只压缩静态资源）。nginx 的 `gzip_types` 默认只含 `text/html`，所以不配的话 HTML 会压、JS/CSS 不会——如果哪天直连上游端口，就是这个症状：

```nginx
gzip on;
gzip_vary on;          # 让 CDN 按 Accept-Encoding 分版本缓存
gzip_proxied any;      # 默认 off 时，带 Via 头的回源请求不压缩
gzip_comp_level 6;
gzip_min_length 1024;
gzip_types text/plain text/css application/json application/javascript
           text/xml application/xml application/xml+rss text/javascript
           application/wasm image/svg+xml;
```

`gzip_proxied` 与 `gzip_vary` 是一对：前者决定要不要压回源响应，后者决定缓存能否区分两种编码。只配第一个而不配 `Vary`，中间的 CDN 可能把 gzip 版本发给不支持压缩的客户端。

验证：

```bash
curl -sI -H "Accept-Encoding: gzip, br" https://<域名>/web/assets/<hash>.js \
  | grep -iE "content-encoding|cache-control|etag"
# 期望 content-encoding 为 br 或 gzip，cache-control 含 immutable，且有 etag
```

### 启用 TLS（推荐）

凭证加密依赖浏览器的安全上下文，而安全上下文只认 HTTPS 与 loopback。所以局域网 IP 访问想要加密，就得给反代配上证书。

Caddy 最省事——公网域名自动签证书，局域网用内置 CA：

```caddyfile
# 公网域名
loomcraft.example.com {
    reverse_proxy 127.0.0.1:9888 {
        header_up X-Real-IP {remote_host}
        header_up X-Forwarded-For {remote_host}
    }
}

# 局域网 / 内网 IP（Caddy 本地 CA，客户端信任一次即可）
https://192.168.1.20 {
    tls internal
    reverse_proxy 127.0.0.1:9888 {
        header_up X-Real-IP {remote_host}
        header_up X-Forwarded-For {remote_host}
    }
}
```

配套设置：

```bash
LOOMCRAFT_TRUST_PROXY=1          # 取真实客户端 IP，否则限流会把所有人算成一个 IP
LOOMCRAFT_ALLOW_PLAINTEXT_LOGIN=0  # 全量切到 HTTPS 后关闭明文登录
LOOMCRAFT_REQUIRE_HTTPS=1        # 非 HTTPS 的登录请求直接拒绝（本机豁免）
```

> HSTS 由服务端在 HTTPS 请求上自动下发（`max-age=15552000`，不含 `includeSubDomains`——自托管域名下的兄弟主机不归我们管）。`Secure` Cookie 按请求实际协议决定，而不是按环境变量，这样迁移期两种入口都能用。

### 忘记密码 / 被锁住怎么办

| 情况 | 处理 |
|---|---|
| 自己输错太多次被锁 | 等待倒计时结束，或重启服务（计数在内存中，重启即清空） |
| 验证码一直不过 | 滑块拼图只需拖到缺口位置，误差 5px 内都算通过；连不上时刷新页面重新取题 |
| 登录按钮变灰、提示需要 HTTPS | 页面在非安全上下文（如 `http://192.168.x.x`）打开，浏览器不提供加密能力。改用 `https://` 或 `localhost` |
| 提示「登录凭证已过期」 | 页面持有的公钥 `kid` 已被轮换。刷新页面即可；前端也会自动重取一次 |
| 需要重置密码 | `node bin/loomcraft-account.js reset-password <用户名> <新密码>`（执行后若登录仍旧，重启服务重新加载账号索引） |

### 从旧版本升级

验证码**默认开启**，这是本版本唯一会让存量部署「感知到」的行为变化：任何访问方式（公网、局域网、本机）登录时都会先弹出滑块验证窗口。

不需要验证的部署（例如前面已有统一网关做防护）可关掉：

```bash
LOOMCRAFT_CAPTCHA_MODE=off
```

凭证加密**不会**让存量部署登不上：`LOOMCRAFT_ALLOW_PLAINTEXT_LOGIN` 默认是 `1`，HTTPS 与 localhost 下的页面自动改用密文，其余入口继续走明文。等所有客户端都通过 HTTPS 访问后，再把它设为 `0` 收口。

---

## 数据目录

默认 `~/.loomcraft`（可用 `LOOMCRAFT_DATA_DIR` 覆盖）：

```
~/.loomcraft/
├── platform.db          # 用户 / RBAC / 智能体配置 / 加密模型服务商 / 审计
├── accounts.json        # 账号索引（唯一事实源）
├── credential-key.pem   # 登录凭证信封的 RSA 私钥（600，未配置环境变量时自动生成）
├── projects.db documents.db files.db messages.db memos.db
├── workspaces/<agentId>/   # SOUL.md AGENTS.md IDENTITY.md MEMORY.md memory/
├── miniprogram/<appId>/    # 六大品类项目（app/ server/ data/ dist/）
├── documents/<accountId>/  files/<accountId>/  voices/<accountId>/  datasets/<accountId>/
└── sessions/               # Event-Sourced JSONL 会话日志
```

> 模型 API Key 经 AES-256-GCM（HKDF 派生密钥）加密后存入 `platform.db`，明文永不落库、永不写日志。
>
> 各库为 SQLite WAL 模式：同目录下的 `*.db-wal` / `*.db-shm` 属于数据库本体，备份或迁移时需与 `.db` 一起处理（停服务后整目录拷贝，或 `sqlite3 <db> ".backup <out>"` 在线备份）。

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
