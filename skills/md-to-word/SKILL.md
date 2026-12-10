---
name: md-to-word
description: |
  Markdown 转 Word (.docx) 专业排版与自动上传技能。
  当用户要求将文档知识库中的 Markdown 或任意文本内容润色、重构排版、转换为标准 Word (.docx) 文档并上传回传时使用。
---

# Markdown 转 Word (.docx) 专业排版技能（md-to-word）

## 适用场景

- 用户在文档知识库中点击「AI 转换 Word 并上传」，希望智能体先对原始 Markdown 内容进行结构优化、专业润色、补充执行摘要或翻译，再生成美观的 `.docx` 文档并自动上传。
- 用户在对话中要求把任意方案、PRD、报告、论文或会议纪要转为标准 Word 文件。

## 平台内置 5 套专业 Word 排版模板（`template_id`）

| `template_id` | 模板名称 | 风格特征与推荐场景 |
| :--- | :--- | :--- |
| `business_modern` | 商务汇报版 | 靛蓝商务配色、着色表头表格、独立汇报封面（适合 PRD、商业计划书、比赛申报书） |
| `official_gov` | 公文规范版 | 红头双横线、黑体标题 + 仿宋正文、首行缩进 2 字符与标准居中页码（适合正式申报材料、汇报稿） |
| `academic_paper` | 学术论文版 | 严谨宋体/衬线排版、经典三线表、学术章节层次（适合论文初稿、科研白皮书） |
| `tech_manual` | 技术文档版 | 青蓝工程配色、高亮语言代码块、紧凑 API 表格（适合架构设计、接口文档、运维手册） |
| `minimal_clean` | 极简现代版 | 清爽留白、柔和灰阶、轻量阅读节奏（适合会议纪要、周报、产品手册） |

## 标准工作流（首选 `loomcraft_document` 原生工具）

1. **读取源文档**：若提供了 `document_id`，先调用：
   ```json
   {
     "action": "get",
     "accountId": "<真实 accountId>",
     "agentId": "<当前 agentId>",
     "document_id": "<document_id>"
   }
   ```
   获取 `file_path`、`file_name`、`summary`，并读取原始 `.md` 文件全文。
2. **更新任务状态（若有 `task_id`）**：
   ```json
   {
     "action": "update_task",
     "accountId": "<accountId>",
     "agentId": "<agentId>",
     "task_id": "<task_id>",
     "task_status": "running",
     "notes": "正在分析文档结构并执行 AI 润色与 Word 排版"
   }
   ```
3. **AI 内容润色与结构整理**：
   - 根据用户要求补齐清晰的一二三级标题、摘要表格、要点清单，去除杂乱符号。
   - 若用户要求同步更新原知识库文档，可直接写回 `file_path`；否则把润色后的完整 Markdown 传入下一步的 `custom_markdown` 参数，不破坏原稿。
4. **一键生成 `.docx` 并自动上传至用户云文件库与会话**：
   ```json
   {
     "action": "export_word",
     "accountId": "<accountId>",
     "agentId": "<agentId>",
     "document_id": "<document_id>",
     "task_id": "<task_id（可选）>",
     "template_id": "business_modern",
     "include_cover": true,
     "include_header_footer": true,
     "file_name": "优化后的文档名称.docx",
     "subtitle": "副标题或核心摘要",
     "custom_markdown": "# 润色后的完整 Markdown 内容..."
   }
   ```
   该工具会自动完成：
   - 按所选模板生成标准 Microsoft Word `.docx` 文件；
   - 上传归档到用户云文件库（`filesDB`）；
   - 向用户会话推送可点击下载的 `.docx` 文件卡片；
   - 自动将对应 `task_id` 标记为 `completed` 并记录下载地址。

## 进阶用法：自定义脚本生成后上传

如果用户需要极特殊的自定义 `.docx` 排版（例如含复杂插图），可先在 `<DATA_DIR>/documents/<accountId>/` 或 `<DATA_DIR>/files/<accountId>/` 下生成 `.docx` 文件，再调用 `upload_word` 上传回传。**`docx_path` 越界（其它任意绝对路径）会被服务端直接拒绝：**

```json
{
  "action": "upload_word",
  "accountId": "<accountId>",
  "agentId": "<agentId>",
  "document_id": "<document_id（可选）>",
  "task_id": "<task_id（可选）>",
  "docx_path": "<DATA_DIR>/documents/<accountId>/output.docx",
  "file_name": "最终交付稿.docx",
  "notes": "AI 定制排版"
}
```

## 失败处理

若转换过程中发生异常且存在 `task_id`，务必调用 `loomcraft_document(action="update_task", task_status="failed", error="原因")` 并如实向用户反馈。
