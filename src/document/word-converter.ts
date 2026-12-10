import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  HeadingLevel,
  Packer,
  PageBreak,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import { marked } from 'marked';
import type { Token, Tokens } from 'marked';

export type WordTemplateId =
  | 'business_modern'
  | 'official_gov'
  | 'academic_paper'
  | 'tech_manual'
  | 'minimal_clean';

export interface WordTemplateDefinition {
  id: WordTemplateId;
  name: string;
  subtitle: string;
  bestFor: string;
  accentColor: string;
  secondaryColor: string;
  fontSpec: string;
  bodyFont: string;
  headingFont: string;
  codeFont: string;
  bodySizeHalfPt: number; // Word half-points (e.g. 22 = 11pt, 24 = 12pt)
  lineSpacing: number; // 240 = single, 360 = 1.5x
  firstLineIndentTwips: number;
  tableStyle: 'tinted' | 'three_line' | 'minimal';
  coverStyle: 'modern_bar' | 'red_header' | 'academic' | 'tech_card' | 'minimal';
}

export const WORD_TEMPLATES: WordTemplateDefinition[] = [
  {
    id: 'business_modern',
    name: '商务汇报版',
    subtitle: '靛蓝现代配色 · 着色表格 · 汇报级封面',
    bestFor: '商业计划书、PRD 需求文档、比赛申报书、项目方案',
    accentColor: '1E3A8A',
    secondaryColor: '2563EB',
    fontSpec: '微软雅黑 / 苹方 · 11pt · 1.35 倍行距',
    bodyFont: 'Microsoft YaHei',
    headingFont: 'Microsoft YaHei',
    codeFont: 'Consolas',
    bodySizeHalfPt: 22,
    lineSpacing: 320,
    firstLineIndentTwips: 0,
    tableStyle: 'tinted',
    coverStyle: 'modern_bar',
  },
  {
    id: 'official_gov',
    name: '公文规范版',
    subtitle: '红头双横线 · 仿宋正文 · 首行缩进与标准页码',
    bestFor: '正式通知、申报材料、政府与国企汇报文档',
    accentColor: 'B91C1C',
    secondaryColor: '991B1B',
    fontSpec: '黑体标题 / 仿宋正文 · 12pt · 1.5 倍行距',
    bodyFont: 'FangSong',
    headingFont: 'SimHei',
    codeFont: 'Consolas',
    bodySizeHalfPt: 24,
    lineSpacing: 360,
    firstLineIndentTwips: 480,
    tableStyle: 'minimal',
    coverStyle: 'red_header',
  },
  {
    id: 'academic_paper',
    name: '学术论文版',
    subtitle: '严谨衬线字体 · 经典三线表 · 学术层次排版',
    bestFor: '论文初稿、科研实验报告、竞赛技术白皮书',
    accentColor: '1F2937',
    secondaryColor: '374151',
    fontSpec: '宋体 / Times New Roman · 11pt · 1.4 倍行距',
    bodyFont: 'SimSun',
    headingFont: 'SimHei',
    codeFont: 'Courier New',
    bodySizeHalfPt: 22,
    lineSpacing: 336,
    firstLineIndentTwips: 440,
    tableStyle: 'three_line',
    coverStyle: 'academic',
  },
  {
    id: 'tech_manual',
    name: '技术文档版',
    subtitle: '青蓝工程色系 · 高亮代码块 · API 参数表优化',
    bestFor: '系统架构设计、API 接口文档、运维与开发手册',
    accentColor: '0F766E',
    secondaryColor: '0284C7',
    fontSpec: '微软雅黑 + Consolas 等宽代码 · 10.5pt',
    bodyFont: 'Microsoft YaHei',
    headingFont: 'Microsoft YaHei',
    codeFont: 'Consolas',
    bodySizeHalfPt: 21,
    lineSpacing: 300,
    firstLineIndentTwips: 0,
    tableStyle: 'tinted',
    coverStyle: 'tech_card',
  },
  {
    id: 'minimal_clean',
    name: '极简现代版',
    subtitle: '清爽留白 · 柔和灰阶 · 轻量阅读体验',
    bestFor: '会议纪要、产品使用手册、周报与日常知识分享',
    accentColor: '111827',
    secondaryColor: '4B5563',
    fontSpec: '微软雅黑 / 苹方 · 11pt · 1.4 倍行距',
    bodyFont: 'Microsoft YaHei',
    headingFont: 'Microsoft YaHei',
    codeFont: 'Consolas',
    bodySizeHalfPt: 22,
    lineSpacing: 336,
    firstLineIndentTwips: 0,
    tableStyle: 'minimal',
    coverStyle: 'minimal',
  },
];

export interface ConvertMarkdownToWordOptions {
  markdown: string;
  title?: string;
  subtitle?: string;
  author?: string;
  templateId?: string;
  includeCover?: boolean;
  includeHeaderFooter?: boolean;
}

export interface ConvertMarkdownToWordResult {
  buffer: Buffer;
  fileName: string;
  template: WordTemplateDefinition;
}

export function getWordTemplate(templateId?: string): WordTemplateDefinition {
  const found = WORD_TEMPLATES.find((t) => t.id === templateId);
  return found || WORD_TEMPLATES[0];
}

export function sanitizeDocxBaseName(raw: string): string {
  const stripped = String(raw || 'document')
    .trim()
    .replace(/\.(md|markdown|docx|doc)$/i, '')
    .replace(/[\\/:*?"<>|\r\n]+/g, '_')
    .trim();
  return stripped || 'document';
}

function makeFont(fontName: string) {
  return {
    name: fontName,
    eastAsia: fontName,
    ascii: fontName,
    hAnsi: fontName,
  };
}

function buildInlineRuns(
  tokens: Token[] | undefined,
  tpl: WordTemplateDefinition,
  styleOverrides: { bold?: boolean; italics?: boolean; color?: string; size?: number } = {},
): TextRun[] {
  if (!tokens || !tokens.length) return [];
  const runs: TextRun[] = [];
  const baseSize = styleOverrides.size ?? tpl.bodySizeHalfPt;
  const baseColor = styleOverrides.color ?? '1F2937';

  for (const tok of tokens) {
    switch (tok.type) {
      case 'text': {
        const textTok = tok as Tokens.Text;
        if (textTok.tokens && textTok.tokens.length) {
          runs.push(...buildInlineRuns(textTok.tokens, tpl, styleOverrides));
        } else {
          const text = decodeHtmlEntities(textTok.text || '');
          if (text) {
            runs.push(
              new TextRun({
                text,
                font: makeFont(tpl.bodyFont),
                size: baseSize,
                bold: styleOverrides.bold,
                italics: styleOverrides.italics,
                color: baseColor,
              }),
            );
          }
        }
        break;
      }
      case 'strong': {
        const strongTok = tok as Tokens.Strong;
        runs.push(...buildInlineRuns(strongTok.tokens, tpl, { ...styleOverrides, bold: true }));
        break;
      }
      case 'em': {
        const emTok = tok as Tokens.Em;
        runs.push(...buildInlineRuns(emTok.tokens, tpl, { ...styleOverrides, italics: true }));
        break;
      }
      case 'del': {
        const delTok = tok as Tokens.Del;
        const inner = decodeHtmlEntities(delTok.text || '');
        runs.push(
          new TextRun({
            text: inner,
            font: makeFont(tpl.bodyFont),
            size: baseSize,
            strike: true,
            color: '6B7280',
          }),
        );
        break;
      }
      case 'codespan': {
        const codeTok = tok as Tokens.Codespan;
        runs.push(
          new TextRun({
            text: ` ${decodeHtmlEntities(codeTok.text || '')} `,
            font: makeFont(tpl.codeFont),
            size: Math.max(18, baseSize - 2),
            color: tpl.accentColor,
            shading: {
              type: ShadingType.CLEAR,
              color: 'auto',
              fill: 'F1F5F9',
            },
          }),
        );
        break;
      }
      case 'link': {
        const linkTok = tok as Tokens.Link;
        const label = decodeHtmlEntities(linkTok.text || linkTok.href || '');
        runs.push(
          new TextRun({
            text: label,
            font: makeFont(tpl.bodyFont),
            size: baseSize,
            color: tpl.secondaryColor,
            underline: {},
          }),
        );
        break;
      }
      case 'br': {
        runs.push(new TextRun({ break: 1 }));
        break;
      }
      case 'escape': {
        const escTok = tok as Tokens.Escape;
        runs.push(
          new TextRun({
            text: decodeHtmlEntities(escTok.text || ''),
            font: makeFont(tpl.bodyFont),
            size: baseSize,
            color: baseColor,
          }),
        );
        break;
      }
      default: {
        const raw = 'text' in tok ? decodeHtmlEntities(String((tok as any).text || '')) : '';
        if (raw) {
          runs.push(
            new TextRun({
              text: raw,
              font: makeFont(tpl.bodyFont),
              size: baseSize,
              bold: styleOverrides.bold,
              italics: styleOverrides.italics,
              color: baseColor,
            }),
          );
        }
      }
    }
  }
  return runs;
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function headingLevelForDepth(depth: number) {
  switch (depth) {
    case 1:
      return HeadingLevel.HEADING_1;
    case 2:
      return HeadingLevel.HEADING_2;
    case 3:
      return HeadingLevel.HEADING_3;
    case 4:
      return HeadingLevel.HEADING_4;
    case 5:
      return HeadingLevel.HEADING_5;
    default:
      return HeadingLevel.HEADING_6;
  }
}

function headingSizeForDepth(depth: number, tpl: WordTemplateDefinition): number {
  const base = tpl.bodySizeHalfPt;
  switch (depth) {
    case 1:
      return base + 14; // ~18pt
    case 2:
      return base + 8; // ~15pt
    case 3:
      return base + 4; // ~13pt
    case 4:
      return base + 2; // ~12pt
    default:
      return base;
  }
}

function renderHeading(token: Tokens.Heading, tpl: WordTemplateDefinition): Paragraph {
  const depth = Math.min(6, Math.max(1, token.depth || 1));
  const size = headingSizeForDepth(depth, tpl);
  const color = depth <= 2 ? tpl.accentColor : tpl.secondaryColor;
  const runs = buildInlineRuns(token.tokens, tpl, {
    bold: true,
    color,
    size,
  });

  const hasBottomRule = depth === 1 && tpl.id !== 'official_gov';
  return new Paragraph({
    heading: headingLevelForDepth(depth),
    spacing: {
      before: depth === 1 ? 360 : depth === 2 ? 280 : 200,
      after: depth === 1 ? 160 : 120,
      line: tpl.lineSpacing,
    },
    border: hasBottomRule
      ? {
          bottom: {
            style: BorderStyle.SINGLE,
            size: 8,
            space: 6,
            color: tpl.accentColor,
          },
        }
      : undefined,
    children: runs.length
      ? runs
      : [
          new TextRun({
            text: decodeHtmlEntities(token.text || ''),
            font: makeFont(tpl.headingFont),
            bold: true,
            size,
            color,
          }),
        ],
  });
}

function renderCodeBlock(token: Tokens.Code, tpl: WordTemplateDefinition): Array<Paragraph> {
  const lang = (token.lang || '').trim();
  const lines = String(token.text || '').replace(/\r\n/g, '\n').split('\n');
  const out: Paragraph[] = [];
  const bgFill = tpl.id === 'tech_manual' ? 'EEF2F6' : 'F8FAFC';

  if (lang) {
    out.push(
      new Paragraph({
        spacing: { before: 160, after: 0, line: 240 },
        shading: { type: ShadingType.CLEAR, color: 'auto', fill: tpl.accentColor },
        indent: { left: 120, right: 120 },
        children: [
          new TextRun({
            text: ` ${lang.toUpperCase()} `,
            font: makeFont(tpl.codeFont),
            size: 17,
            bold: true,
            color: 'FFFFFF',
          }),
        ],
      }),
    );
  }

  const codeRuns: TextRun[] = [];
  lines.forEach((line, idx) => {
    codeRuns.push(
      new TextRun({
        text: line || ' ',
        font: makeFont(tpl.codeFont),
        size: 18,
        color: '1E293B',
      }),
    );
    if (idx < lines.length - 1) {
      codeRuns.push(new TextRun({ break: 1 }));
    }
  });

  out.push(
    new Paragraph({
      spacing: { before: lang ? 0 : 140, after: 160, line: 260 },
      indent: { left: 160, right: 120 },
      shading: { type: ShadingType.CLEAR, color: 'auto', fill: bgFill },
      border: {
        left: {
          style: BorderStyle.SINGLE,
          size: 16,
          space: 8,
          color: tpl.accentColor,
        },
        top: { style: BorderStyle.SINGLE, size: 4, space: 4, color: 'CBD5E1' },
        right: { style: BorderStyle.SINGLE, size: 4, space: 4, color: 'CBD5E1' },
        bottom: { style: BorderStyle.SINGLE, size: 4, space: 4, color: 'CBD5E1' },
      },
      children: codeRuns,
    }),
  );
  return out;
}

function renderBlockquote(token: Tokens.Blockquote, tpl: WordTemplateDefinition): Paragraph[] {
  const text = decodeHtmlEntities(token.text || '').trim();
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const bgFill = tpl.id === 'official_gov' ? 'FEF2F2' : 'F8FAFC';

  return lines.map(
    (line, idx) =>
      new Paragraph({
        spacing: {
          before: idx === 0 ? 120 : 40,
          after: idx === lines.length - 1 ? 140 : 40,
          line: tpl.lineSpacing,
        },
        indent: { left: 260, right: 160 },
        shading: { type: ShadingType.CLEAR, color: 'auto', fill: bgFill },
        border: {
          left: {
            style: BorderStyle.SINGLE,
            size: 18,
            space: 10,
            color: tpl.secondaryColor,
          },
        },
        children: [
          new TextRun({
            text: line,
            font: makeFont(tpl.bodyFont),
            size: tpl.bodySizeHalfPt - 1,
            italics: tpl.id === 'minimal_clean' || tpl.id === 'academic_paper',
            color: '374151',
          }),
        ],
      }),
  );
}

function renderTable(token: Tokens.Table, tpl: WordTemplateDefinition): Table {
  const colCount = Math.max(1, token.header?.length || 1);
  const colPct = Math.floor(100 / colCount);
  const isThreeLine = tpl.tableStyle === 'three_line';
  const isTinted = tpl.tableStyle === 'tinted';

  const makeAlign = (align?: 'center' | 'left' | 'right' | null) => {
    if (align === 'center') return AlignmentType.CENTER;
    if (align === 'right') return AlignmentType.RIGHT;
    return AlignmentType.LEFT;
  };

  const headerCells = (token.header || []).map((cell, colIdx) => {
    const align = makeAlign(token.align?.[colIdx]);
    const runs = buildInlineRuns(cell.tokens, tpl, {
      bold: true,
      color: isTinted ? 'FFFFFF' : '111827',
      size: tpl.bodySizeHalfPt - 1,
    });
    return new TableCell({
      width: { size: colPct, type: WidthType.PERCENTAGE },
      shading: isTinted
        ? { type: ShadingType.CLEAR, color: 'auto', fill: tpl.accentColor }
        : isThreeLine
          ? undefined
          : { type: ShadingType.CLEAR, color: 'auto', fill: 'F1F5F9' },
      margins: { top: 100, bottom: 100, left: 130, right: 130 },
      borders: isThreeLine
        ? {
            top: { style: BorderStyle.SINGLE, size: 12, color: '111827' },
            bottom: { style: BorderStyle.SINGLE, size: 6, color: '111827' },
            left: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
            right: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
          }
        : {
            top: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
            bottom: { style: BorderStyle.SINGLE, size: 6, color: tpl.accentColor },
            left: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
            right: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
          },
      children: [
        new Paragraph({
          alignment: align,
          spacing: { before: 20, after: 20, line: 260 },
          children: runs.length
            ? runs
            : [
                new TextRun({
                  text: decodeHtmlEntities(cell.text || ''),
                  font: makeFont(tpl.bodyFont),
                  bold: true,
                  color: isTinted ? 'FFFFFF' : '111827',
                  size: tpl.bodySizeHalfPt - 1,
                }),
              ],
        }),
      ],
    });
  });

  const rows: TableRow[] = [new TableRow({ tableHeader: true, children: headerCells })];

  (token.rows || []).forEach((row, rIdx) => {
    const isLast = rIdx === token.rows.length - 1;
    const zebraFill = isTinted && rIdx % 2 === 1 ? 'F8FAFC' : undefined;
    const cells = row.map((cell, colIdx) => {
      const align = makeAlign(token.align?.[colIdx]);
      const runs = buildInlineRuns(cell.tokens, tpl, {
        size: tpl.bodySizeHalfPt - 2,
        color: '1F2937',
      });
      return new TableCell({
        width: { size: colPct, type: WidthType.PERCENTAGE },
        shading: zebraFill ? { type: ShadingType.CLEAR, color: 'auto', fill: zebraFill } : undefined,
        margins: { top: 85, bottom: 85, left: 130, right: 130 },
        borders: isThreeLine
          ? {
              top: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
              bottom: isLast
                ? { style: BorderStyle.SINGLE, size: 12, color: '111827' }
                : { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
              left: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
              right: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
            }
          : {
              top: { style: BorderStyle.SINGLE, size: 4, color: 'E2E8F0' },
              bottom: { style: BorderStyle.SINGLE, size: 4, color: 'E2E8F0' },
              left: { style: BorderStyle.SINGLE, size: 4, color: 'E2E8F0' },
              right: { style: BorderStyle.SINGLE, size: 4, color: 'E2E8F0' },
            },
        children: [
          new Paragraph({
            alignment: align,
            spacing: { before: 20, after: 20, line: 260 },
            children: runs.length
              ? runs
              : [
                  new TextRun({
                    text: decodeHtmlEntities(cell.text || ''),
                    font: makeFont(tpl.bodyFont),
                    size: tpl.bodySizeHalfPt - 2,
                    color: '1F2937',
                  }),
                ],
          }),
        ],
      });
    });
    rows.push(new TableRow({ children: cells }));
  });

  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows,
  });
}

function renderList(token: Tokens.List, tpl: WordTemplateDefinition, level = 0): Paragraph[] {
  const out: Paragraph[] = [];
  const startNum = typeof token.start === 'number' ? token.start : 1;

  token.items.forEach((item, idx) => {
    const prefix = item.task
      ? item.checked
        ? '[已完成] '
        : '[待办] '
      : token.ordered
        ? `${startNum + idx}. `
        : level === 0
          ? '• '
          : '◦ ';

    const inlineRuns: TextRun[] = [
      new TextRun({
        text: prefix,
        font: makeFont(tpl.bodyFont),
        bold: true,
        size: tpl.bodySizeHalfPt,
        color: tpl.accentColor,
      }),
    ];

    const subLists: Tokens.List[] = [];
    for (const sub of item.tokens || []) {
      if (sub.type === 'list') {
        subLists.push(sub as Tokens.List);
      } else if (sub.type === 'text' && (sub as Tokens.Text).tokens) {
        inlineRuns.push(...buildInlineRuns((sub as Tokens.Text).tokens, tpl));
      } else if (sub.type === 'paragraph' && (sub as Tokens.Paragraph).tokens) {
        inlineRuns.push(...buildInlineRuns((sub as Tokens.Paragraph).tokens, tpl));
      } else if ('text' in sub) {
        inlineRuns.push(
          new TextRun({
            text: decodeHtmlEntities(String((sub as any).text || '')),
            font: makeFont(tpl.bodyFont),
            size: tpl.bodySizeHalfPt,
            color: '1F2937',
          }),
        );
      }
    }

    out.push(
      new Paragraph({
        indent: { left: 360 + level * 320, hanging: 220 },
        spacing: { before: 40, after: 60, line: tpl.lineSpacing },
        children: inlineRuns,
      }),
    );

    for (const subList of subLists) {
      out.push(...renderList(subList, tpl, level + 1));
    }
  });

  return out;
}

function buildCoverElements(
  title: string,
  subtitle: string,
  author: string,
  tpl: WordTemplateDefinition,
): Paragraph[] {
  const today = new Date().toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  if (tpl.coverStyle === 'red_header') {
    return [
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { before: 240, after: 120 },
        children: [
          new TextRun({
            text: '织机智造智能体创作平台 · 正式文档',
            font: makeFont(tpl.headingFont),
            bold: true,
            size: 36,
            color: tpl.accentColor,
          }),
        ],
      }),
      new Paragraph({
        border: {
          bottom: { style: BorderStyle.DOUBLE, size: 18, space: 4, color: tpl.accentColor },
        },
        spacing: { after: 360 },
        children: [],
      }),
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { before: 120, after: 180 },
        children: [
          new TextRun({
            text: title,
            font: makeFont(tpl.headingFont),
            bold: true,
            size: 40,
            color: '111827',
          }),
        ],
      }),
      ...(subtitle
        ? [
            new Paragraph({
              alignment: AlignmentType.CENTER,
              spacing: { after: 200 },
              children: [
                new TextRun({
                  text: subtitle,
                  font: makeFont(tpl.bodyFont),
                  size: 24,
                  color: '4B5563',
                }),
              ],
            }),
          ]
        : []),
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 320 },
        children: [
          new TextRun({
            text: `${author ? `拟稿人：${author}    ` : ''}日期：${today}`,
            font: makeFont(tpl.bodyFont),
            size: 22,
            color: '6B7280',
          }),
        ],
      }),
    ];
  }

  return [
    new Paragraph({
      spacing: { before: 1200, after: 140 },
      border: {
        top: { style: BorderStyle.SINGLE, size: 24, space: 12, color: tpl.accentColor },
      },
      children: [
        new TextRun({
          text: `LOOMCRAFT AI · ${tpl.name.toUpperCase()}`,
          font: makeFont(tpl.headingFont),
          bold: true,
          size: 20,
          color: tpl.secondaryColor,
        }),
      ],
    }),
    new Paragraph({
      spacing: { before: 240, after: 220 },
      children: [
        new TextRun({
          text: title,
          font: makeFont(tpl.headingFont),
          bold: true,
          size: 52,
          color: tpl.accentColor,
        }),
      ],
    }),
    ...(subtitle
      ? [
          new Paragraph({
            spacing: { before: 60, after: 360, line: 340 },
            children: [
              new TextRun({
                text: subtitle,
                font: makeFont(tpl.bodyFont),
                size: 26,
                color: '475569',
              }),
            ],
          }),
        ]
      : []),
    new Paragraph({
      spacing: { before: 1400, after: 100 },
      border: {
        top: { style: BorderStyle.SINGLE, size: 6, space: 10, color: 'CBD5E1' },
      },
      children: [
        new TextRun({
          text: author ? `作者 / 归属：${author}` : '作者 / 归属：织机智造平台成员',
          font: makeFont(tpl.bodyFont),
          size: 22,
          color: '334155',
        }),
      ],
    }),
    new Paragraph({
      spacing: { before: 40, after: 100 },
      children: [
        new TextRun({
          text: `排版模板：${tpl.name}（${tpl.fontSpec}）`,
          font: makeFont(tpl.bodyFont),
          size: 21,
          color: '64748B',
        }),
      ],
    }),
    new Paragraph({
      spacing: { before: 40, after: 100 },
      children: [
        new TextRun({
          text: `生成日期：${today}`,
          font: makeFont(tpl.bodyFont),
          size: 21,
          color: '64748B',
        }),
      ],
    }),
    new Paragraph({
      children: [new PageBreak()],
    }),
  ];
}

function renderBlocks(tokens: Token[], tpl: WordTemplateDefinition): Array<Paragraph | Table> {
  const elements: Array<Paragraph | Table> = [];

  for (const tok of tokens) {
    switch (tok.type) {
      case 'space':
        break;
      case 'heading':
        elements.push(renderHeading(tok as Tokens.Heading, tpl));
        break;
      case 'paragraph': {
        const pTok = tok as Tokens.Paragraph;
        const runs = buildInlineRuns(pTok.tokens, tpl);
        elements.push(
          new Paragraph({
            indent: tpl.firstLineIndentTwips ? { firstLine: tpl.firstLineIndentTwips } : undefined,
            spacing: { before: 60, after: 120, line: tpl.lineSpacing },
            children: runs.length
              ? runs
              : [
                  new TextRun({
                    text: decodeHtmlEntities(pTok.text || ''),
                    font: makeFont(tpl.bodyFont),
                    size: tpl.bodySizeHalfPt,
                    color: '1F2937',
                  }),
                ],
          }),
        );
        break;
      }
      case 'list':
        elements.push(...renderList(tok as Tokens.List, tpl, 0));
        break;
      case 'table':
        elements.push(renderTable(tok as Tokens.Table, tpl));
        elements.push(new Paragraph({ spacing: { after: 120 }, children: [] }));
        break;
      case 'code':
        elements.push(...renderCodeBlock(tok as Tokens.Code, tpl));
        break;
      case 'blockquote':
        elements.push(...renderBlockquote(tok as Tokens.Blockquote, tpl));
        break;
      case 'hr':
        elements.push(
          new Paragraph({
            spacing: { before: 140, after: 140 },
            border: {
              bottom: { style: BorderStyle.SINGLE, size: 8, space: 4, color: 'CBD5E1' },
            },
            children: [],
          }),
        );
        break;
      default: {
        const raw = 'text' in tok ? decodeHtmlEntities(String((tok as any).text || '')).trim() : '';
        if (raw) {
          elements.push(
            new Paragraph({
              spacing: { before: 60, after: 100, line: tpl.lineSpacing },
              children: [
                new TextRun({
                  text: raw,
                  font: makeFont(tpl.bodyFont),
                  size: tpl.bodySizeHalfPt,
                  color: '1F2937',
                }),
              ],
            }),
          );
        }
      }
    }
  }

  return elements;
}

export async function convertMarkdownToWord(
  options: ConvertMarkdownToWordOptions,
): Promise<ConvertMarkdownToWordResult> {
  const tpl = getWordTemplate(options.templateId);
  const baseName = sanitizeDocxBaseName(options.title || 'document');
  const title = options.title?.replace(/\.(md|markdown)$/i, '').trim() || baseName;
  const subtitle = (options.subtitle || '').trim();
  const author = (options.author || '').trim();
  const includeCover = options.includeCover !== false;
  const includeHeaderFooter = options.includeHeaderFooter !== false;

  const tokens = marked.lexer(String(options.markdown || ''), { gfm: true, breaks: false });
  const children: Array<Paragraph | Table> = [];

  if (includeCover) {
    children.push(...buildCoverElements(title, subtitle, author, tpl));
  }

  const bodyElements = renderBlocks(tokens, tpl);
  if (bodyElements.length) {
    children.push(...bodyElements);
  } else {
    children.push(
      new Paragraph({
        children: [
          new TextRun({
            text: '（空白文档）',
            font: makeFont(tpl.bodyFont),
            size: tpl.bodySizeHalfPt,
            color: '6B7280',
          }),
        ],
      }),
    );
  }

  const doc = new Document({
    creator: author || '织机智造 AI 智能体创作平台',
    title,
    description: subtitle || `由织机智造平台（${tpl.name}）自动生成`,
    sections: [
      {
        properties: {
          page: {
            margin: {
              top: 1440,
              right: 1440,
              bottom: 1440,
              left: 1440,
            },
          },
        },
        headers: includeHeaderFooter
          ? {
              default: new Header({
                children: [
                  new Paragraph({
                    alignment: AlignmentType.RIGHT,
                    border: {
                      bottom: { style: BorderStyle.SINGLE, size: 4, space: 4, color: 'E2E8F0' },
                    },
                    children: [
                      new TextRun({
                        text: `${title} · 织机智造`,
                        font: makeFont(tpl.bodyFont),
                        size: 18,
                        color: '94A3B8',
                      }),
                    ],
                  }),
                ],
              }),
            }
          : undefined,
        footers: includeHeaderFooter
          ? {
              default: new Footer({
                children: [
                  new Paragraph({
                    alignment: AlignmentType.CENTER,
                    children: [
                      new TextRun({
                        text: tpl.id === 'official_gov' ? '— 第 ' : '第 ',
                        font: makeFont(tpl.bodyFont),
                        size: 18,
                        color: '64748B',
                      }),
                      new TextRun({
                        children: [PageNumber.CURRENT],
                        font: makeFont(tpl.bodyFont),
                        size: 18,
                        color: '64748B',
                      }),
                      new TextRun({
                        text: tpl.id === 'official_gov' ? ' 页 / 共 ' : ' / ',
                        font: makeFont(tpl.bodyFont),
                        size: 18,
                        color: '64748B',
                      }),
                      new TextRun({
                        children: [PageNumber.TOTAL_PAGES],
                        font: makeFont(tpl.bodyFont),
                        size: 18,
                        color: '64748B',
                      }),
                      new TextRun({
                        text: tpl.id === 'official_gov' ? ' 页 —' : ' 页',
                        font: makeFont(tpl.bodyFont),
                        size: 18,
                        color: '64748B',
                      }),
                    ],
                  }),
                ],
              }),
            }
          : undefined,
        children,
      },
    ],
  });

  const buffer = await Packer.toBuffer(doc);
  return {
    buffer,
    fileName: `${baseName}.docx`,
    template: tpl,
  };
}
