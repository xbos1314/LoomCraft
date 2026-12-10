---
name: minimax-tts
description: |
  语音合成技能（MiniMax speech-2.8-hd）。当用户要求「用语音说」「读给我听」「发一条语音」时使用：
  调用托管工具 tts_synthesize 把文本合成为音频，音频会自动作为一条独立的语音气泡发给用户，可直接播放。
  默认音色：Chinese (Mandarin)_Warm_Girl（温暖少女）。
---

# 语音合成（MiniMax TTS）

## 概述

文本转语音由托管工具 `tts_synthesize` 完成：合成在服务端进行，密钥不下发给模型，
音频写入当前账号的文件存储。

**调用即发送。** 工具产出的音频会作为一条独立的语音消息（`content_type: "audio"`）
推送到对话里：带播放按钮、波形和时长，用户点一下就能听。
所以**回复正文只需要一句简短说明**（例如「语音已发送，听听看」），
不要贴地址、路径或 Markdown 链接——否则用户会看到重复的播放器。

## 前置条件

由管理员在服务端 `.env` 配置 `LOOMCRAFT_TTS_API_KEY`（可选 `LOOMCRAFT_TTS_PAYG_API_KEY` 作为额度用尽后的备用通道）。
未配置时工具不会被注入，也不要用其它方式绕过（例如尝试执行 shell 命令）。

## 调用方式

```json
{"text": "你好，欢迎使用织机智造", "emotion": "happy"}
```

### 参数

| 参数 | 说明 | 取值范围 | 默认 |
|------|------|----------|------|
| `text` | 要合成的文本（必填） | 1 ~ 5000 字符 | — |
| `voice_id` | 音色 ID | 见下方音色列表 | `Chinese (Mandarin)_Warm_Girl` |
| `speed` | 语速 | 0.5 ~ 2.0 | 1.0 |
| `pitch` | 语调 | -12 ~ 12 | 0 |
| `vol` | 音量 | 0.1 ~ 10 | 1.0 |
| `emotion` | 情绪 | happy / sad / angry / fearful / disgusted / surprised / calm / fluent / whisper | 无 |
| `format` | 音频格式 | mp3 / wav | mp3 |
| `sample_rate` | 采样率 | 8000 / 16000 / 22050 / 24000 / 32000 / 44100 | 32000 |
| `bitrate` | 比特率 | 32000 / 64000 / 128000 / 256000 | 128000 |
| `file_name` | 自定义文件名（不含目录） | — | `speech-<时间戳>` |

### 返回

调用成功即代表语音已进入对话（作为独立的语音气泡）。字段说明见文末「返回字段」。

## 把语音发给用户

**正确**：只写一句说明，语音条由平台自动发送。

```markdown
语音已发送，听听看～
```

**错误**：把返回值里的 `url`、`markdown` 或 `path` 贴进回复。

```markdown
❌ 点此收听：/files/download/chatclaw_xxx/7480700c-....mp3
❌ 🔊 [点此播放语音](/Users/xxx/.loomcraft/files/chatclaw_xxx/7480700c-....mp3)
```

原因：`/files/download/...` 是受保护下载接口，需要下载令牌，裸贴给用户点开就是 401；
再贴一次本地路径链接，则会在语音条之外多出一个播放器，同一段话出现两份。
`url` / `path` 只适合程序内部调用。

不要尝试用 shell 处理该文件。

## 返回字段（供程序判断，不要展示给用户）

```json
{
  "path": "/Users/<user>/.loomcraft/files/<accountId>/<uuid>.mp3",
  "file_id": "<uuid>.mp3",
  "file_name": "<uuid>.mp3",
  "url": "/files/download/<accountId>/<uuid>.mp3",
  "markdown": "[🔊 点此播放语音](/Users/<user>/.loomcraft/files/<accountId>/<uuid>.mp3)",
  "bytes": 84213,
  "duration_ms": 3200,
  "voice_id": "Chinese (Mandarin)_Warm_Girl",
  "model": "speech-2.8-hd",
  "format": "mp3",
  "used_payg_key": false
}
```

`duration_ms` 由服务端探测（ffprobe），探测失败时该字段缺省，前端会从音频元数据补齐。
回复里**不需要**重复这些字段。

## 文本标签规则

- **停顿**：`<#0.5#>`，单位秒，范围 0.01 ~ 99.99；必须夹在两段可发音文本之间，不可连用。
- **语气词**（仅 speech-2.8-hd / turbo，共 19 种）：`(laughs)` `(chuckle)` `(coughs)` `(clear-throat)` `(groans)` `(breath)` `(pant)` `(inhale)` `(exhale)` `(gasps)` `(sniffs)` `(sighs)` `(snorts)` `(burps)` `(lip-smacking)` `(sneezes)` `(humming)` `(hissing)` `(emm)`

格式要求（错误写法会被逐字读出）：

| 写法 | 结果 |
|---|---|
| `今天是不是很开心呀(laughs)，当然了！` | ✅ 正确 |
| `今天是不是很开心呀 (laughs)，当然了！` | ❌ 标签前有空格 |
| `(breath)这份名单……` | ✅ 句首使用 |
| `名单(pause)被人划掉` | ❌ `pause` 不在 19 种标签内 |

## 音色列表（节选）

### 中文 · 女声

| voice_id | 名称 |
|---|---|
| `female-shaonv` / `female-yujie` | 少女 / 御姐 |
| `female-chengshu` / `female-tianmei` | 成熟女性 / 甜美女性 |
| `Chinese (Mandarin)_Warm_Girl` | 温暖少女（默认） |
| `Chinese (Mandarin)_Warm_Bestie` | 温暖闺蜜 |
| `Chinese (Mandarin)_Sweet_Lady` | 甜美女声 |
| `Chinese (Mandarin)_News_Anchor` | 新闻女声 |
| `Chinese (Mandarin)_Gentle_Senior` | 温柔学姐 |
| `Chinese (Mandarin)_Crisp_Girl` | 清脆少女 |
| `Chinese (Mandarin)_Soft_Girl` | 柔和少女 |

### 中文 · 男声

| voice_id | 名称 |
|---|---|
| `male-qn-qingse` / `male-qn-jingying` | 青涩 / 精英青年 |
| `male-qn-badao` / `male-qn-daxuesheng` | 霸道 / 青年大学生 |
| `Chinese (Mandarin)_Gentleman` | 温润男声 |
| `Chinese (Mandarin)_Male_Announcer` | 播报男声 |
| `Chinese (Mandarin)_Southern_Young_Man` | 南方小哥 |
| `Chinese (Mandarin)_Gentle_Youth` | 温润青年 |
| `Chinese (Mandarin)_Radio_Host` | 电台男主播 |

### 中文 · 特殊音色

| voice_id | 名称 |
|---|---|
| `clever_boy` / `cute_boy` / `lovely_girl` | 聪明男童 / 可爱男童 / 萌萌女童 |
| `junlang_nanyou` / `chunzhen_xuedi` | 俊朗男友 / 纯真学弟 |
| `lengdan_xiongzhang` / `badao_shaoye` | 冷淡学长 / 霸道少爷 |
| `qiaopi_mengmei` / `wumei_yujie` / `diadia_xuemei` / `danya_xuejie` | 俏皮萌妹 / 妩媚御姐 / 嗲嗲学妹 / 淡雅学姐 |
| `Chinese (Mandarin)_Reliable_Executive` | 沉稳高管 |
| `Chinese (Mandarin)_Kind-hearted_Antie` | 热心大婶 |
| `Chinese (Mandarin)_Humorous_Elder` / `Chinese (Mandarin)_Kind-hearted_Elder` | 搞笑大爷 / 花甲奶奶 |
| `Robot_Armor` / `cartoon_pig` | 机械战甲 / 卡通猪小琪 |

### 英文

| voice_id | 名称 |
|---|---|
| `English_Trustworthy_Man` / `English_Graceful_Lady` | Trustworthy Man / Graceful Lady |
| `English_Aussie_Bloke` / `English_Whispering_girl` | Aussie Bloke / Whispering girl |
| `English_Diligent_Man` / `English_Gentle-voiced_man` | Diligent Man / Gentle-voiced man |
| `Sweet_Girl` / `Attractive_Girl` / `Serene_Woman` | Sweet Girl / Attractive Girl / Serene Woman |
| `Santa_Claus` / `Grinch` / `Rudolph` / `Arnold` | 圣诞/角色音色 |

## 注意事项

- 一次调用只合成一段文本；长内容分段合成再依次播放。
- 需要「读给我听」但用户没指定音色时，直接用默认温暖少女音。
- 合成失败会返回错误码：`TTS_NOT_CONFIGURED`（未配密钥）、`TTS_QUOTA_EXCEEDED`（额度用尽）、`TTS_API_ERROR`（上游报错）。把错误如实告诉用户，不要反复重试同一段文本。
