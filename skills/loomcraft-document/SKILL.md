---
name: loomcraft-document
description: |
  ChatClaw 云文档技能。当用户发送、创建、编辑云文档时使用。
  文档内容保存在账号目录下的 .md 文件中，智能体通过 loomcraft_document 的 read_content / write_content 托管读写正文。
---

# ChatClaw 云文档技能

## 概述

用户可以创建、发送云文档给智能体。文档正文落盘为账号目录下的 `.md` 文件，智能体通过 `loomcraft_document` 的 `read_content` / `write_content` 托管读写，无需宿主机文件工具。

## 强制规则

1. `accountId` 必须使用真实账号 ID，例如 `loomcraft_xxxxxxxxxxxxxxxx`；同时必须单独传 `agentId`。
2. **读取正文**调用 `loomcraft_document(action=read_content, document_id=...)`，**写回正文**调用 `loomcraft_document(action=write_content, document_id=..., content=...)`；两者都会校验文档归属，禁止依赖宿主机 `read` / `write` / `edit` 与绝对路径。
3. `export_word` / `upload_word` 的 `docx_path` 只能指向 `<DATA_DIR>/documents/<accountId>/` 或 `<DATA_DIR>/files/<accountId>/` 下的文件，越界会被拒绝。
4. 编辑文档时必须维护任务日志：开始标记 `running`，完成标记 `completed`，失败标记 `failed`。
5. 创建文档时传 `file_name`，不需要传后缀；传了其他后缀也会被插件替换为 `.md`。

## 工具

工具名：`loomcraft_document`，通过 `action` 参数区分操作。

### get - 获取文档详情

```json
{ "action": "get", "accountId": "loomcraft_xxxxxxxxxxxxxxxx", "agentId": "nova", "document_id": "doc_xxx" }
```

返回字段：

- `file_name`：文件名，固定 `.md` 后缀。
- `file_path`：完整文件路径。
- `summary`：文档摘要。
- `format`：固定为 `markdown`。
- `status`：状态。

### create - 创建新文档

```json
{
  "action": "create",
  "accountId": "loomcraft_xxxxxxxxxxxxxxxx",
  "agentId": "nova",
  "file_name": "周报",
  "summary": "摘要（可选）"
}
```

创建后插件会创建空白 `.md` 文件，并返回 `file_path`。同账号重名时会自动生成 `_2.md`、`_3.md`。

### list - 获取文档列表

```json
{ "action": "list", "accountId": "loomcraft_xxxxxxxxxxxxxxxx", "agentId": "nova", "page": 1, "page_size": 20 }
```

### update - 更新文档摘要

当需要更新文档摘要（summary）时使用，例如为简历补充概述：

```json
{
  "action": "update",
  "accountId": "loomcraft_xxxxxxxxxxxxxxxx",
  "agentId": "nova",
  "document_id": "doc_xxx",
  "summary": "张明，5年经验后端开发，擅长Java和微服务"
}
```

### create_task - 创建修改日志

```json
{
  "action": "create_task",
  "accountId": "loomcraft_xxxxxxxxxxxxxxxx",
  "agentId": "nova",
  "document_id": "doc_xxx",
  "task_type": "manual_update",
  "task_status": "running",
  "prompt": "开始补充会议纪要",
  "notes": "先补结构，再润色"
}
```

### update_task - 更新修改日志

```json
{
  "action": "update_task",
  "accountId": "loomcraft_xxxxxxxxxxxxxxxx",
  "agentId": "nova",
  "task_id": "dot_xxx",
  "task_status": "completed",
  "notes": "已写入最新版本"
}
```

失败时：

```json
{
  "action": "update_task",
  "accountId": "loomcraft_xxxxxxxxxxxxxxxx",
  "agentId": "nova",
  "task_id": "dot_xxx",
  "task_status": "failed",
  "error": "失败原因"
}
```

## 两种消息语义

### 上下文模式

当用户发送文档给你只是希望你了解内容时：

1. 调用 `loomcraft_document(action=get)` 获取文档元信息。
2. 调用 `loomcraft_document(action=read_content)` 读取正文。
3. 总结核心要点和可继续完善方向。
4. 询问用户是否需要修改。
5. 不要直接修改原文件。

### 编辑模式

当用户希望你直接修改文档时：

1. 调用 `loomcraft_document(action=get)` 获取 `file_path`。
2. 如果用户请求中已经给出 `task_id`，直接更新该任务状态为 `running`。
3. 如果没有 `task_id`，先调用 `loomcraft_document(action=create_task)` 创建修改日志。
4. 调用 `loomcraft_document(action=write_content)` 写回完整正文（可配合 `read_content` 的行范围读取局部修改）。
5. 完成后调用 `loomcraft_document(action=update_task)` 标记 `completed`。
6. 失败时调用 `loomcraft_document(action=update_task)` 标记 `failed` 并写入 `error`。
