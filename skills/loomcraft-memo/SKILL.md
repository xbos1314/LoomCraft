---
name: loomcraft-memo
description: |
  ChatClaw 语音备忘技能。当用户录制语音备忘时，智能体负责整理备忘内容。
  用户说「整理备忘」「查看备忘」或智能体收到备忘消息时使用。
---

# ChatClaw 语音备忘技能

## 概述

用户可以录制语音备忘，智能体负责调用工具整理备忘内容。

## 强制规则

**accountId 必须使用真实账号 ID，例如 `loomcraft_xxxxxxxxxxxxxxxx`。**

## 工具

工具名：`loomcraft_memo`，通过 `action` 参数区分操作。

---

### get - 获取备忘详情

```json
{ "action": "get", "accountId": "loomcraft_xxxxxxxxxxxxxxxx", "memo_id": "memo-xxx" }
```

**返回字段说明：**
- `voice_path`：语音文件的本地路径，可用于读取
- `voice_url`：语音文件的访问 URL
- `status`：processing（处理中）/ completed（已完成）/ failed（失败）

**智能体需要自行完成语音识别和 AI 整理。**

---

### update - 更新备忘

```json
{
  "action": "update",
  "accountId": "loomcraft_xxxxxxxxxxxxxxxx",
  "memo_id": "memo-xxx",
  "title": "下午3点开会",
  "summary": "记得带项目文档",
  "content": "## 会议\n\n- 时间：下午3点\n- 地点：会议室A",
  "keywords": ["会议", "文档"]
}
```

**调用此工具后，整理结果会自动推送给用户。**

---

### list - 获取备忘列表

```json
{ "action": "list", "accountId": "loomcraft_xxxxxxxxxxxxxxxx", "page": 1, "page_size": 20 }
```

---

## 整理流程

当收到用户发送的语音备忘消息时：

1. 调用 `loomcraft_memo(action=get)` 获取备忘详情
2. 调用 `loomcraft_memo(action=transcribe, memo_id=...)` 获取语音转写文本（平台内置 ASR，无需自行调用外部服务，也无需宿主机读取 `voice_path`）
3. 如果返回 `code=ASR_NOT_CONFIGURED` 或 `fallback=multimodal`，说明未配置独立 ASR 端点：请按返回的 `guidance` 引导管理员配置 `LOOMCRAFT_ASR_*`，或改用支持音频输入的多模态模型
4. **AI 整理**：提取 title/summary/content/keywords
5. 调用 `loomcraft_memo(action=update)` 提交结果

**注意：`transcribe` 仅允许访问当前账号的 `voices/` 目录；传其他路径会被 `PATH_DENIED` 拒绝。**

## 消息格式

备忘消息的 content 字段格式为：

```
[语音备忘] memo_id: xxx
```

智能体需要理解这是请求整理的信号。
