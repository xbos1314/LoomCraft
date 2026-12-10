import { describe, it, expect } from 'vitest';
import {
  convertMarkdownToWord,
  sanitizeDocxBaseName,
  WORD_TEMPLATES,
} from './word-converter.js';

const SAMPLE_MD = `# 织机智造平台项目方案

> 经纬交织，智造万物。本文档用于测试 **Markdown** 转 *Word* 引擎。

## 1. 核心特性

- 支持 **5 套内置格式** 一键转换下载
- 支持 AI \`md-to-word\` 技能深度润色并自动上传
  - 嵌套二级列表项
- [x] 已完成质量门禁校验
- [ ] 待赛场路演

## 2. 模块对照表

| 模块 | 技术栈 | 状态 |
| :--- | :---: | ---: |
| 智造工坊 | Vue 3 + Vite | 已上线 |
| 文档转 Word | docx + marked | 已上线 |

\`\`\`ts
export function greet(name: string) {
  return \`Hello, \${name}\`;
}
\`\`\`

---

1. 第一步：选择模板
2. 第二步：导出下载
`;

describe('Markdown to Word (.docx) Converter', () => {
  it('generates valid OOXML .docx buffers for all 5 built-in templates', async () => {
    expect(WORD_TEMPLATES.length).toBe(5);
    for (const tpl of WORD_TEMPLATES) {
      const res = await convertMarkdownToWord({
        markdown: SAMPLE_MD,
        title: '织机智造申报书.md',
        subtitle: '全国AI创新大赛路演文档',
        author: '织机团队',
        templateId: tpl.id,
        includeCover: true,
        includeHeaderFooter: true,
      });

      expect(res.template.id).toBe(tpl.id);
      expect(res.fileName).toBe('织机智造申报书.docx');
      expect(res.buffer.length).toBeGreaterThan(2000);
      // OOXML .docx is a ZIP archive starting with PK\x03\x04
      expect(res.buffer[0]).toBe(0x50);
      expect(res.buffer[1]).toBe(0x4b);
      expect(res.buffer[2]).toBe(0x03);
      expect(res.buffer[3]).toBe(0x04);
    }
  });

  it('supports disabling cover/header-footer and sanitizes filenames safely', async () => {
    expect(sanitizeDocxBaseName('  /a/b:测试*文档?.md  ')).toBe('_a_b_测试_文档_');
    const res = await convertMarkdownToWord({
      markdown: '纯文本段落测试。',
      title: '简洁纪要',
      templateId: 'unknown_fallback',
      includeCover: false,
      includeHeaderFooter: false,
    });
    expect(res.template.id).toBe('business_modern');
    expect(res.fileName).toBe('简洁纪要.docx');
    expect(res.buffer[0]).toBe(0x50);
    expect(res.buffer[1]).toBe(0x4b);
  });
});
