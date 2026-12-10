---
name: speech-to-text
description: |
  语音转文字技能。当用户发来语音、上传录音，或要求「把这段语音转成文字」「听写 / 识别一下这个音频」时使用：
  调用托管工具 transcribe_audio 把音频转成文本。支持 mp3/wav/m4a/aac/ogg/opus/webm/flac/amr/silk，单文件 ≤25MB。
  服务端优先用远端 Whisper 端点，未配置时用本机 whisper 模型。
---

# 语音转文字（Speech to Text）

## 概述

语音识别由托管工具 `transcribe_audio` 完成：服务端自己调用识别后端，模型只负责给出「哪个文件」，
不需要也不能执行 shell 命令。音频路径被限制在当前账号的 `files/`、`voices/`、`datasets/` 与当前工作区内。

## 前置条件

由管理员在服务端二选一配置，任何一种可用时工具才会被注入：

1. **远端**（优先）：`.env` 中 `LOOMCRAFT_ASR_BASE_URL` + `LOOMCRAFT_ASR_API_KEY`
   （OpenAI Whisper 兼容端点，`POST {base}/audio/transcriptions`），可选 `LOOMCRAFT_ASR_MODEL`，默认 `whisper-1`。
2. **本机**：安装了 openai-whisper CLI（`pip3 install --user openai-whisper`），
   模型缓存在 `~/.cache/whisper/<model>.pt`，默认 `base`，可用 `LOOMCRAFT_ASR_LOCAL_MODEL` 换模型。

两端都配置时，远端失败（密钥过期、额度、5xx）会自动回退到本机模型。

## 调用方式

```json
{"file_id": "a1b2c3d4-....mp3", "language": "zh"}
```

或按绝对路径：

```json
{"path": "/Users/<user>/.loomcraft/voices/<accountId>/2026-12-10-xxx.ogg"}
```

### 参数

| 参数 | 说明 | 默认 |
|------|------|------|
| `file_id` | 本账号文件存储中的音频文件名（与 `path` 二选一） | — |
| `path` | 音频绝对路径，须在 `files/`、`voices/`、`datasets/` 或当前工作区内 | — |
| `language` | 语言代码或名称，如 `zh` / `en` / `ja` | 自动检测 |
| `prompt` | 识别提示（专有名词、人名、预期用词），≤500 字符 | 无 |
| `timeout_ms` | 超时毫秒 | 300000 |

### 返回

```json
{
  "text": "你好，我是温暖少女，语音合成已经接回来了。",
  "mode": "local",
  "model": "base",
  "duration_ms": 3400,
  "source": "file:a1b2c3d4-....mp3"
}
```

`mode` 为 `whisper` 表示走了远端端点，`local` 表示本机模型。

## 使用要点

- **先拿文件**：用户发语音消息时，音频通常在语音库里（`voices/<accountId>/`），
  文件名可从消息记录或语音列表拿到；用户上传的音频在文件存储里，直接用 `file_id`。
- **给提示能明显提升准确率**：涉及人名、公司名、产品名、专业术语时，把正确写法放进 `prompt`。
- **语言**：中文普通话一般不用传；夹杂方言、英文、日语时显式指定 `zh` / `en` / `ja` 更稳。
- **长音频**：本机模型较慢（默认 `base` 约 2~4 秒 / 10 秒音频），超过 2 分钟的录音把 `timeout_ms` 调到 300000 以上。
- **精度不够时**：换更大的本机模型（`small` / `medium` / `large`，需预先下载），或在 `.env` 配置远端端点。
  模型不是越大越好：`base` 适合日常短句，`medium` 适合会议/访谈。
- **不要重复重试**：同一个文件连续失败两次就停下来，把错误如实告诉用户。
- **不要伪造结果**：没有识别文本时不要根据上下文猜测内容。

## 错误码

| code | 含义 | 处理 |
|------|------|------|
| `ASR_NOT_CONFIGURED` | 既没有远端端点也没有本机模型 | 告知用户需管理员配置 |
| `ASR_FAILED` | 识别失败（超时、模型缺失、音频损坏） | 读 `guidance` 给出具体原因 |
| `ASR_INPUT_REQUIRED` | 既没给 `file_id` 也没给 `path` | 先向用户确认是哪个音频 |
| `PATH_DENIED` | 路径越界 | 只能用本账号存储或工作区内的文件 |
| `UNSUPPORTED_AUDIO` | 扩展名不在支持列表 | 请用户转成 mp3/wav/m4a 后再试 |
