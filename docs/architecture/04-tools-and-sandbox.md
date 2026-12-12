# 工具管道与执行沙箱

> 覆盖 `src/engine/tools/`、`src/miniprogram/{custom-api,build,validator}.ts`、`bin/miniprogram-custom-api-worker.mjs`。
> 目标：智能体能干活，但拿不到任何越权能力——不跨账号、不出工作区、不碰宿主机 shell。

---

## 1. 多门禁管道（`src/engine/tools/pipeline.ts`）

系统里**没有**"宿主机全能工具"（没有全盘 read / write / edit / exec）。所有工具经 `ToolRegistry` 注册，每次调用串行过门禁：

```mermaid
flowchart LR
    CALL["LLM tool_call(name, args)"] --> G0["Gate 0<br/>未知/不可见工具"]
    G0 --> G1["Gate 1 AuthGate<br/>角色权限 + 超管专属"]
    G1 --> G2["Gate 2 IdentityBindGate<br/>accountId 由服务端覆写"]
    G2 --> G3A["Gate 3a OwnershipGate<br/>app_id / doc_id 归属"]
    G3A --> G3B["Gate 3b PathSandboxGate<br/>realpath 防穿越与软链"]
    G3B --> G4["Gate 4 Execute<br/>Schema 校验后执行"]
    G4 --> G5["Gate 5 OutputGuard<br/>密钥脱敏 + 32KB 截断"]
    G5 --> G5B["Gate 5b AuditGate<br/>拒绝与高危调用落审计"]
```

### 1.1 上下文由服务端注入

```ts
export interface ToolExecutionContext {
  readonly turnId: string;
  readonly step: number;
  readonly accountId: string;        // 来自已鉴权会话与智能体归属，绝不采信模型入参
  readonly username: string;
  readonly agentId: string;
  readonly isSuperAdmin: boolean;
  readonly permissions: ReadonlySet<string>;
  readonly workspaceDir: string;     // <DATA_DIR>/workspaces/<agentId>
  readonly signal: AbortSignal;
}
```

### 1.2 各门禁职责

| 门禁 | 规则 |
|---|---|
| AuthGate | `superAdminOnly` 工具（如 `admin_exec`）非超管直接拒绝；`requiredPermissions` 缺失直接拒绝；两者都写审计 |
| IdentityBindGate | 二次核验 `agentMeta.ownerAccountId === ctx.accountId`；入参里若带 `accountId` 且与 `ctx.accountId` 不符（非超管）→ 拒绝；否则强制锁定为 `ctx.accountId` 后透传 |
| OwnershipGate | 按工具的 `ownership` 声明校验 `app_id` / `document_id` / `memo_id` 归属 |
| PathSandboxGate | `assertPathWithin(targetPath, allowedRoots)`：拒绝空字节与 `..` 逃逸；对已存在路径及最近的已存在父目录做 `realpathSync`，阻断软链逃逸；要求 `resolved === root \|\| resolved.startsWith(root + sep)` |
| OutputGuard | 正则抹除 `LOOMCRAFT_TOKEN_SECRET`、`LOOMCRAFT_MASTER_KEY` 与所有已注册 Provider 的明文 Key；超过 32 KB 头尾截断 |
| AuditGate | 所有被拒调用与高危工具（`build`、`delete_file`、`admin_exec`）写 `platformDB.appendAuditLog()` |

---

## 2. 工具矩阵

| 工具 | 作用 | 普通角色 | 超管 |
|---|---|---|---|
| `loomcraft_miniprogram` | 六大品类项目：创建、读写源码、构建、发布、数据集解析 | ✅ 仅本人/获授权项目 | ✅ |
| `loomcraft_document` | 云文档：创建、读写正文、导出 Word | ✅ 仅本人/获授权文档 | ✅ |
| `loomcraft_memo` | 语音备忘：`list` / `get` / `update` / `transcribe` | ✅ 仅本人备忘 | ✅ |
| `read_skill` | 只读 `skills/<name>/SKILL.md` | ✅ | ✅ |
| `memory_search` / `memory_get` / `memory_append` | 仅当前智能体工作区 | ✅ | ✅ |
| `read_uploaded_file` | 只读本人 `files/<accountId>/`、`datasets/<accountId>/` | ✅ | ✅ |
| `tts_synthesize` | 文本转语音，写入本人文件存储 | ✅ | ✅ |
| `transcribe_audio` | 语音转文本，路径限制在本人上传/语音/工作区 | ✅ | ✅ |
| `web_search` / `web_fetch` | 需 `.env` 配置 Search Key；`web_fetch` 拦截 `127.0.0.0/8`、`10.0.0.0/8`、`169.254.0.0/16`、`172.16.0.0/12`、`192.168.0.0/16`、`::1` | ⚙️ 开关，默认关 | ⚙️ 同左 |
| `browser_fetch` | 无头 Chrome 渲染 JS 页面后转 Markdown；主文档走 DNS 校验，页面内每个子资源再经 `isPrivateHost` 逐条拦截；每次抓取独立 context，不复用登录态 | ⚙️ 检测到 Chrome 即启用 | ⚙️ 同左 |
| `download_file` | 二进制下载；20MB 上限、类型白名单（拒 HTML/SVG）、重定向逐跳 DNS 校验；**默认落工作区（用户不可见）**，`target=storage` 才进账号存储并生成图片气泡——下载与展示是两个决定 | ⚙️ 默认启用 | ⚙️ 同左 |
| `workspace_file` | 工作区 CRUD：`list` / `read` / `write` / `delete` / `restore` / `purge` / `send`，根闭包在 `ctx.workspaceDir`；`send` 是唯一的「发给用户」出口（图片走气泡、SVG 不渲染）；`SOUL.md`、`AGENTS.md`、`IDENTITY.md`、`MEMORY.md` 与 `memory/` 只读；删除移入 `.trash/` 而非 `unlink`，`restore` 可还原（默认回原位，目标已存在需 `overwrite`，被覆盖的也入回收站），`purge` 才真正 `rmSync` 且只能作用于 `.trash` 内；文本 1MB 上限；`.trash/` 自动清扫（默认 TTL 7 天 + 总量 100MB 上限，超限按最旧优先删），避免「删除只是搬家」导致磁盘只增不减 | ⚙️ 默认启用 | ⚙️ 同左 |
| `admin_exec` | 受审计的受限命令执行 | ❌ 不可见 | ⚙️ 仅 `LOOMCRAFT_ALLOW_ADMIN_EXEC=true` |

### 2.1 `loomcraft_miniprogram` 的文件操作

智能体要能生成全栈源码，又不能用宿主机的文件工具，所以工具自带托管读写：

| action | 参数 | 约束 |
|---|---|---|
| `read_file` | `app_id, path, start_line?, end_line?` | 只允许 `app/**`、`server/**`、`docs/**`、`data/**`（文本配置）与 `README.md`；拒绝 `data/*.db`（含 `-wal`/`-shm`）、`data/files/**`、`dist/**`、`node_modules/**`、`releases/**`、隐藏文件 |
| `write_file` | `app_id, path, content` | 只允许 `app/src/**`、`app/public/**`、`app/index.html`、`server/**`、`docs/**/*.md` 与四个基座设计配置（`data/scene-config.json`、`data/dataset.json`、`data/slides.json`、`data/storyboard.json`）；非超管禁止覆写 `app/vite.config.*`、`app/package.json`；`dist/**`、`releases/**`、数据库与上传附件一律拒绝 |
| `edit_file` | `app_id, path, edits: [{target, replacement}]` | 精确查找替换，省 Token |
| `delete_file` | `app_id, path` | 同 `write_file` 白名单，禁止删 `docs/**`、`data/**` 与入口配置 |
| `batch_write_files` | `app_id, files: [{path, content}]` | 单批 ≤ 20 文件、总量 ≤ 1 MB |
| `import_file` | `app_id, source, source_path, path, overwrite?` | 二进制资源通道：从工作区（`source=workspace`，相对路径）或账号存储（`source=storage`，`file_id`）把已存在的文件**服务端 `copyFile`** 搬进项目。目的路径走 `write_file` 同一套白名单；扩展名限定 png/jpg/webp/gif/avif/ico/bmp、mp3/wav/m4a/ogg/aac/flac、mp4/webm/mov、woff/woff2/ttf/otf、pdf（HTML/SVG 等可执行形状不在名单内）；单个 ≤ 20 MB；目标已存在须显式 `overwrite=true` |

> 路径策略只有一份实现：`src/miniprogram/project-path-policy.ts`。智能体工具（`file-ops.ts`）与源码速览面板（`storage.readProjectTextFile` / `writeProjectTextFile`）共用它，两边对同一路径必须给出同一结论。

> `import_file` 为什么必须存在：工作区（`<workspace>/`）、账号存储（`~/.loomcraft/files/`）与作品目录（`<DATA_DIR>/miniprogram/<appId>`）是三个互不相通的根，而 `write_file` 只收字符串（≤ 512 KB）。缺这条通道时，智能体下载了一张图也只能把字节 base64 塞进 JSON——既超 token 预算，又必然在编码往返中失真。`import_file` 让字节走服务端 `copyFile`，永不经过模型上下文。

其余 action：`create` / `get` / `list` / `update` / `update_profile` / `list_files` / `parse_dataset` / `validate_project` / `build` / `create_task` / `update_task` / `set_ready` / `set_failed`。

### 2.2 `loomcraft_document` 的正文操作

| action | 说明 |
|---|---|
| `read_content` | 返回 Markdown 正文，`start_line` / `end_line` 可选 |
| `write_content` | 归属校验后写回 `.md` 并更新 `documents.db` 摘要与时间 |
| `export_word` / `upload_word` | `docx_path` 必须经 `assertPathWithin` 落在 `<DATA_DIR>/documents/<accountId>/` 或 `<DATA_DIR>/files/<accountId>/` |

### 2.3 `loomcraft_memo` 的转写

`transcribe` 传入 `memo_id` 或 `voice_path`，优先走 `.env` 的 Whisper 兼容接口，其次本机 Whisper（`LOOMCRAFT_ASR_LOCAL_BIN` / `_MODEL`），最后若当前模型 `input_modalities` 含 `audio`，直接把音频作为 `ContentPart(audio)` 交给模型。三条路都不通时返回明确的配置引导，不静默失败。

---

## 3. AI 生成代码的执行面沙箱

### 3.1 Custom API Worker（`src/miniprogram/custom-api.ts`）

每个项目的 `server/index.js` 跑在独立子进程里，靠 Node 内核权限模型兜底：

```ts
// 路径一律来自 getMiniprogramProjectPaths()，与入口文件解析同源
const args = [
  '--permission',
  `--allow-fs-read=${paths.rootDir}`,
  `--allow-fs-read=${path.dirname(workerScriptPath)}`,
  `--allow-fs-read=${sharedNodeModulesDir}`,
  `--allow-fs-write=${paths.dataDir}`,
  '--max-old-space-size=256',
  workerScriptPath,
];
```

| 加固点 | 效果 |
|---|---|
| 环境变量白名单（不 `...process.env`） | 只传 `PATH` / `NODE_ENV` / `TZ` / `MINIPROGRAM_APP_ID` / `MINIPROGRAM_ENTRY_PATH` / `MINIPROGRAM_DATA_DIR`；宿主密钥在子进程中为 `undefined` |
| `--permission`（不配 `--allow-child-process` / `--allow-worker`） | `require('child_process')`、`worker_threads`、读项目外文件（含 `/etc/passwd`、`~/.loomcraft/.env`）全部抛 `ERR_ACCESS_DENIED` |
| 路径来源单一 | 白名单与入口路径都取 `getMiniprogramProjectPaths()`，数据库里的 `root_dir` 漂移不会让入口落在白名单外 |
| 资源上限 | `--max-old-space-size=256`；单次请求 15s 超时，超时杀进程并重建 |
| 静态门禁（`validator.ts`） | 扫描 `server/**`，拦截 `child_process`、`node:vm`、`node:worker_threads`、`node:cluster`、`node:inspector`、`process.binding`、`process.dlopen`、`eval(`、`new Function(` |

### 3.2 构建进程（`src/miniprogram/build.ts`）

| 加固点 | 做法 |
|---|---|
| 环境隔离 | 构建子进程只传 `PATH`、`HOME=<临时目录>`、`NPM_CONFIG_CACHE`、`NODE_ENV=development`，不透传任何密钥 |
| 依赖白名单 | 非超管项目的依赖必须是共享池 `SHARED_POOL_DEPS` 的子集，禁止安装并执行来路不明包的 `postinstall` |
| 配置锁定 | 构建前强制校验并覆写为安全 `vite.config.js`（`base: './'`，无自定义插件与 Node 脚本） |
| 例外通道 | 确有业务需要新前端包时，由管理员在共享池或 `.env` 白名单统一放行 |

---

## 4. 实现位置

| 能力 | 文件 |
|---|---|
| 类型与上下文 | `src/engine/tools/types.ts` |
| 路径与 SSRF 守卫 | `src/engine/tools/path-guard.ts` |
| 门禁管道与脱敏 | `src/engine/tools/pipeline.ts` |
| 注册表 | `src/engine/tools/registry.ts` |
| 内置工具 | `src/engine/tools/builtin-tools.ts` |
| 语音 | `src/engine/tools/tts-tool.ts`、`asr-tool.ts`、`src/engine/asr/`、`src/engine/tts/` |
| 托管项目工具 | `src/miniprogram/tools.ts` |
| 托管文档工具 | `src/document/tools.ts` |
| 备忘工具 | `src/memo/tools.ts` |
| Worker 沙箱 | `src/miniprogram/custom-api.ts`、`bin/miniprogram-custom-api-worker.mjs` |
| 构建加固 | `src/miniprogram/build.ts` |
| 静态校验 | `src/miniprogram/validator.ts` |

---

## 5. 安全回归测试（`src/engine/tools/__tests__/security-sandbox.test.ts`）

必须全绿的红线用例：

1. **横向越权**：A 账号智能体传 `accountId: B` 或 B 的 `app_id` / `document_id` 调用三个托管工具 → 全部 403 / `PERMISSION_DENIED` 并落审计。
2. **路径穿越与软链**：`read_file(path: "../../platform.db")` 或项目内软链指向 `~/.loomcraft/.env` → 被 PathSandboxGate 拦截。
3. **配置篡改**：非超管 `write_file("app/vite.config.js")` 或写 `data/app.db` → 拒绝。
4. **Worker 逃逸**：测试项目 `server/index.js` 中读 `process.env.LOOMCRAFT_TOKEN_SECRET`、读 `/etc/passwd`、`require('child_process')` → 环境变量 `undefined`，其余全部 `ERR_ACCESS_DENIED`。
5. **Worker 参数与入口同源**：即使数据库里 `root_dir` 指向不存在的旧路径，构造出的 `--allow-fs-read` 仍覆盖真实入口。
6. **正常闭环**：普通 `creator` 账号仅用白名单工具跑通"创建项目 → `batch_write_files` 写前后端 → `validate_project` → `build` → 访问接口与预览"。
