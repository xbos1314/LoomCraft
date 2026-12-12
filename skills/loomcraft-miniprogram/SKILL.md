---
name: loomcraft-miniprogram
description: |
  ChatClaw 小程序技能。当用户要求创建、修改、完善小程序时使用。
  统一通过 loomcraft_miniprogram 工具获取项目目录、更新项目状态和推送完成消息。
  修改小程序名称/简介请用 action=update_profile（专用方法，勿用 create）。
---

# ChatClaw 小程序技能

## 强制规则

1. `accountId` 必须使用真实账号 ID；需要智能体上下文时单独传 `agentId`。
2. 创建新项目时，必须先调用 `loomcraft_miniprogram.create`。
3. 修改已有项目时，必须先调用 `loomcraft_miniprogram.get`。
4. **源码读写一律使用托管文件操作**：`loomcraft_miniprogram` 的 `read_file` / `write_file` / `edit_file` / `delete_file` / `batch_write_files`（传 `app_id` + 项目内相对路径）。禁止依赖宿主机 `read` / `write` / `edit` 或任何绝对路径工具。
4.1 **图片 / 音视频 / 字体等二进制资源用 `import_file`**：`source=workspace` + 工作区相对路径（下载默认落在 `downloads/`），或 `source=storage` + `file_id`（用户上传 / `download_file target=storage` 的返回），目标写 `app/public/**`。服务端直接复制字节——**绝不要把二进制转 base64 塞进 `write_file`**：既超 token 预算，也会失真。已有同名文件默认拒绝，确认覆盖才传 `overwrite=true`。
5. 可读写范围受服务端白名单限制：读 `app/**`、`server/**`、`README.md`；写 `app/src/**`、`app/public/**`、`app/index.html`、`server/**`；`data/`、`releases/`、`node_modules/`、`dist/`、`.git/`、`.env` 永久禁止访问。
6. 项目技术栈固定为：Node + Vue + SQLite。
7. 必须维护：
   - `README.md`
   - `docs/requirement.md`
   - `docs/architecture.md`
   - `docs/database.md`
   - `docs/api.md`
   - `docs/deploy.md`
8. 如果请求里带有 `task_id`，则在 `create`、`set_ready`、`set_failed` 时都必须原样传入同一个 `task_id`。
9. 前端功能、页面、样式、交互修改必须优先修改 `app/` 源码目录。
10. 后端接口、业务逻辑、鉴权、会话能力修改必须优先修改 `server/` 源码目录。
11. `dist/` 是构建产物目录，默认禁止直接编辑；只有无法构建时才允许临时修补，并且必须同步回源码目录。
12. 前端调用项目后端时，必须统一使用 `/api/miniprogram/{appId}/...` 前缀，或使用 `baseApi + 子路径`；禁止直接写 `/api/...` 裸路径。
12.1. 平台内置文件能力统一走 `baseApi + '/file/...'`：
   - 上传：`POST baseApi + '/file/upload'`
   - 预览：`GET baseApi + '/file/{fileId}'`
   - 下载：`GET baseApi + '/file/{fileId}?download=1'`
   - 删除物理文件：`DELETE baseApi + '/file/{fileId}'`
   - 上传请求体 JSON 示例：
     ```json
     {
       "file_name": "avatar.png",
       "content_type": "image/png",
       "data": "<base64>"
     }
     ```
   - 上传成功响应 JSON 示例：
     ```json
     {
       "code": 0,
       "data": {
         "file_id": "uuid.png",
         "file_name": "avatar.png",
         "content_type": "image/png",
         "file_size": 12345,
         "url": "/api/miniprogram/{appId}/file/uuid.png",
         "preview_url": "/api/miniprogram/{appId}/file/uuid.png",
         "download_url": "/api/miniprogram/{appId}/file/uuid.png?download=1",
         "created_at": 1712345678901
       }
     }
     ```
   - 以上 3 个 `/file/*` 接口当前不检查 token，但要求浏览器先访问当前小程序公开页面以获得小程序会话 Cookie；该 Cookie 的 Path 作用域为 `/api/miniprogram/{appId}/`，可供后续其他平台保留接口复用。同时请求的 `Referer` 必须来自当前小程序页面，且项目已发布为 `ready`
12.2. 文件列表、业务表关联、权限语义、删除前校验必须由项目自己在数据库和自定义接口中维护；不要假设平台提供服务端文件列表接口。
13. 项目后端必须直接在 `server/index.js` 导出 `handle(req, ctx)`，并按 `req.path` 子路径处理请求，例如 `/qrcode/generate`；禁止创建 `express()`、`Router()`、`app.listen()` 等独立服务封装。
14. 在 `server/` 中禁止写 `/api/miniprogram/{appId}/...` 或 `/miniprogram/...` 这类平台全路径；这些前缀只属于平台，项目后端内部只处理子路径。
15. 如果需要构建项目，禁止自行运行 `npm run build`、`vite build`、`npm install` 等本地构建命令；必须调用 `loomcraft_miniprogram.build`。
16. 如果修改了 `app/` 下的前端源码或构建配置，必须调用 `loomcraft_miniprogram.build`，确保 `dist/` 已同步更新。
17. 创建成功后或修改前，必须先查看并遍历当前项目代码和目录结构，至少检查 `README.md`、`docs/`、`app/`、`server/`、`data/` 的现状，再开始改动。
18. 创建或修改完成后，在 `build` 和 `set_ready` 之前，必须调用 `loomcraft_miniprogram.validate_project` 检查项目前后端是否符合规范。
19. 成功后必须调用 `loomcraft_miniprogram.update` 和 `loomcraft_miniprogram.set_ready`。
20. 失败时必须调用 `loomcraft_miniprogram.set_failed`。
21. 当你真正开始一次新的项目修改时，应调用 `loomcraft_miniprogram.create_task` 写入任务记录。
22. 当该次修改完成或失败时，应调用 `loomcraft_miniprogram.update_task` 更新同一条任务记录状态。
23. **修改小程序名称 / 简介 / 描述时，必须使用 `action=update_profile`**，详见下方「修改名称与简介」章节。
    禁止用 `action=create` 代替——`create` 会新建一个项目而不会改动原项目。
24. **禁止直接用 `sqlite3` 等命令行修改平台侧的项目数据库**（`${LOOMCRAFT_DATA_DIR:-~/.loomcraft}/miniprogram/projects.db`）。
    库是 WAL 模式，命令行写入本身能落盘，但会绕过服务端的字段校验、时间戳与审计留痕，
    表现为「改了没生效、字段不合法、或没有操作记录」。改名称/简介一律走 `update_profile` 或 HTTP `PATCH /api/miniprogram/{appId}/profile`。

## 修改名称与简介（专用方法）

用户提出「改小程序名称 / 改名 / 改简介 / 改标题 / 改描述」时，**只**使用本方法。

### 工具调用

```
loomcraft_miniprogram
  action     = "update_profile"
  accountId  = "<真实账号ID，如 chatclaw_xxxx>"
  app_id     = "<目标项目 app_id>"
  name       = "<新名称>"        // 可选
  summary    = "<新简介>"        // 可选
  description= "<新描述>"        // 可选
```

- `name` / `summary` / `description` **至少提供一个**，否则返回错误。
- `name` 不允许为空字符串，长度 ≤ 64。
- 返回 `{ ok: true, project: {...}, changed: { name, summary, description }, message }`。

### 等价的 HTTP 接口（工具不可用时）

```
PATCH /api/miniprogram/{appId}/profile
Authorization: Bearer <token>
Content-Type: application/json

{ "name": "新名称", "summary": "新简介", "description": "新描述" }
```

响应：`{ code: 0, data: { app_id, name, summary, description, message } }`。

### 何时用哪个动作

| 意图 | action |
|------|--------|
| 新建一个小程序 | `create` |
| **改名称 / 简介 / 描述** | **`update_profile`** |
| 改 sqlite_path / public_url 等其他元数据 | `update` |
| 改 `app/` `server/` 代码 | 先 `create_task` → `batch_write_files` / `edit_file` → `build` → `update` → `set_ready` → `update_task` |
| **把下载的图片 / 音频 / 字体放进项目** | **`import_file`**（`source=workspace` + `source_path=downloads/x.png`，目标 `app/public/assets/x.png`） |

### 防呆说明（平台侧已内置）

- `create` 一旦收到 `app_id` 会直接报错并指向 `update_profile` / `update`，不会静默新建。
- `update_profile` 只接受 `app_id` + 名称类字段，语义单一，不会误建新项目。
- 写入走服务进程内的库（内存 + 统一落盘），不存在「改文件被回滚」的问题。

## 数据保全（强制）

`data/` 目录存放用户已经产生的**真实业务数据**（数据库文件及其 `-wal` / `-shm`），属于**不可再生资产**。无论执行创建、继续完善、构建还是发布任务，都必须遵守以下规则：

1. **禁止删除、清空、重置、移动或重建** `data/` 目录及其中的任何文件。
2. **禁止调用任何会清除已有记录的接口或语句**来“清理测试数据”（例如 `DELETE` 全表、逐条撤销类接口如 `/undo`）。任务收尾时不允许删除任何业务记录。
3. **禁止修改数据库文件路径**，禁止 `DROP TABLE` / 删表重建。需要改表结构时必须用 `ALTER TABLE` 增量迁移，并保证既有数据不丢失。
4. **禁止把默认值强行写回已有配置**（例如把用户设置的上限改回初始值）。
5. 如需造测试数据，只能写入**独立的测试库文件**（如 `data/test.db`）并使用独立接口路径；测试结束后**只删除该测试文件**，绝不触碰正式数据库。
6. `build` / `validate_project` **不会**清空 `data/`，不需要也不允许为了“干净”而删除它。
7. 修改 `server/` 中的数据访问层时，必须保持既有数据库文件路径与表结构兼容。

> 典型反面案例：每轮开发结束后调用撤销接口或执行全表删除来“清理测试数据”，导致用户真实记录被一并清空。**这类清理动作一律禁止。**

## 两种消息语义必须区分

### 1. 小程序上下文发送

适用场景：
- 用户只是把某个现有小程序发送给你
- 用户希望你先知道这是哪个项目
- 用户希望你先读取项目现状，再继续沟通

你应该做的事：
1. 调用 `loomcraft_miniprogram.get`
2. 阅读项目当前信息、README、docs、目录结构、访问方式
3. 向用户总结当前项目状态、已有能力、可继续完善方向
4. 等待用户给出明确修改要求

你此时**不应该**做的事：
- 不要调用 `create_task`
- 不要调用 `update_task`
- 不要调用 `update`
- 不要调用 `set_ready`
- 不要调用 `set_failed`
- 不要修改项目文件
- 不要创建新的任务记录

判断信号：
- 通常消息语义是“发送小程序给智能体”
- 这是建立上下文，不是正式开始改项目

### 2. 正式继续完善任务

适用场景：
- 用户已经明确提出要修改什么
- 用户要求你新增、调整、修复、重构某些功能
- 你已经准备开始实际改动项目文件

你应该做的事：
1. 调用 `loomcraft_miniprogram.get`
2. 在开始实际改动前调用 `loomcraft_miniprogram.create_task`
3. 修改项目文件与文档
   - 前端改 `app/`
   - 后端改 `server/`
   - 不要直接改 `dist/`
   - 前端请求项目后端时必须走 `/api/miniprogram/{appId}/...`
   - 若涉及附件上传、预览或物理删除，优先复用 `baseApi + '/file/...'` 平台保留接口
   - 若需要文件列表、业务关联或删除校验，必须在项目自己的数据库和自定义接口中实现
4. 如有需要调用 `loomcraft_miniprogram.build`
5. 调用 `loomcraft_miniprogram.update`
6. 成功时调用 `loomcraft_miniprogram.set_ready`
7. 最后调用 `loomcraft_miniprogram.update_task` 标记 `completed`
8. 若失败，调用 `loomcraft_miniprogram.set_failed` 并把 `update_task` 标记为 `failed`

判断信号：
- 用户提出了明确改动目标
- 你即将实际修改项目代码、配置、文档或数据结构

## 创建流程

1. 阅读用户需求与备注
2. 调用 `loomcraft_miniprogram.create`
   - 传入 `accountId`
   - 若请求提供了 `task_id`，必须一并传入
3. 根据返回的目录路径生成 README、docs、Node + Vue + SQLite 项目
   - 前端源码放在 `app/`
   - 后端源码放在 `server/`
   - 不要把 `dist/` 当作源码目录
   - 前端访问后端统一使用 `/api/miniprogram/{appId}/...`
   - 如需文件上传/预览/物理删除，直接使用 `baseApi + '/file/...'`，并按上面的 JSON 请求体和 `{ code, data }` 响应结构处理，不要在 `server/index.js` 中重复封装一套上传逻辑
   - `server/index.js` 必须直接实现 `handle(req, ctx)`，后端路由只匹配子路径，例如 `/generate`，不要写完整平台前缀
4. 先查看并遍历当前项目代码和目录结构，确认模板实际生成结果
5. 调用 `loomcraft_miniprogram.validate_project`
6. 只能调用 `loomcraft_miniprogram.build` 构建前端产物到 `dist/`，不要自行执行 `npm`/`vite` 构建命令
7. 调用 `loomcraft_miniprogram.update`
8. 调用 `loomcraft_miniprogram.set_ready`
   - 若请求提供了 `task_id`，必须一并传入

## 修改流程

1. 读取 `app_id`
2. 调用 `loomcraft_miniprogram.get`
3. 先判断这次是“上下文发送”还是“正式继续完善任务”
4. 如果只是上下文发送：总结当前状态并等待用户继续要求，不做任何项目修改
5. 如果是正式继续完善任务：检查现有 README、docs、项目结构，并根据新需求更新项目
   - 前端需求优先修改 `app/`
   - 后端需求优先修改 `server/`
   - `dist/` 只通过 build 更新
   - 前端接口地址不得绕开 `/api/miniprogram/{appId}/...`
   - 对于文件上传、预览、物理删除，优先复用平台保留的 `/file/*` 接口，并按上面的 JSON 请求体和 `{ code, data }` 响应结构读写返回值
   - 如果项目需要附件列表或业务记录关联，必须在项目自己的存储层中维护文件元数据
   - `server/index.js` 不得创建 Express 独立服务，必须直接按 `req.path` 子路径返回结果
6. 开始实际改动前，先遍历并阅读当前项目代码，而不是凭记忆直接修改
7. 开始实际改动前，调用 `loomcraft_miniprogram.create_task`
8. 调用 `loomcraft_miniprogram.validate_project`
9. 若修改了 `app/` 或构建配置，调用 `loomcraft_miniprogram.build`，不要自行执行 `npm`/`vite` 构建命令
10. 同步更新 docs
11. 调用 `loomcraft_miniprogram.update`
12. 调用 `loomcraft_miniprogram.set_ready`
   - 若请求提供了 `task_id`，必须一并传入
13. 最后调用 `loomcraft_miniprogram.update_task` 将该任务标记为 `completed`；失败则标记为 `failed`

## 结构校验工具

- `loomcraft_miniprogram.validate_project`
  - 用途：检查项目是否符合前后端结构规范，尤其是：
    - 前端是否错误使用裸 `/api/...`
    - 前端调用的自定义接口是否与 `server/index.js` 匹配
    - `server/index.js` 是否正确导出 `handle(req, ctx)`
    - 是否错误生成了独立 `express.listen(...)` 服务或 `express()/Router()` 包装层
    - `server/index.js` 是否错误编写了 `/api/miniprogram/{appId}/...` 全路径路由，而不是子路径
  - 约束：创建和修改任务在 `build` / `set_ready` 前都必须调用一次

- `loomcraft_miniprogram.build`
  - 用途：由插件统一安装依赖、构建前端产物、reload 项目后端、执行发布前校验
  - 约束：智能体不得绕过该工具自行执行 `npm install`、`npm run build`、`vite build` 等命令

## 任务记录工具

- `loomcraft_miniprogram.create_task`
  - 用途：当你真正开始一次新的修改、重构、构建修复时，创建任务记录
  - 常用参数：
    - `accountId`
    - `app_id`
    - `task_type`：建议用 `manual_update`
    - `task_status`：建议用 `running`
    - `prompt`
    - `notes`

- `loomcraft_miniprogram.update_task`
  - 用途：更新同一条任务记录的状态、说明、错误信息
  - 常用参数：
    - `accountId`
    - `task_id`
    - `task_status`
    - `prompt`
    - `notes`
    - `error`
