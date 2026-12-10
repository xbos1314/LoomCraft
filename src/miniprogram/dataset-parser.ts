import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';

export interface DatasetColumnSummary {
  name: string;
  type: 'number' | 'string' | 'date';
  nonEmptyCount: number;
  uniqueCount: number;
  min?: number;
  max?: number;
  sum?: number;
  avg?: number;
  sampleValues: Array<string | number>;
}

export interface ParsedDatasetResult {
  sourceName: string;
  sourceFormat: 'xlsx' | 'csv' | 'json' | 'markdown' | 'text';
  sheetName: string;
  availableSheets: string[];
  rowCount: number;
  columns: DatasetColumnSummary[];
  rows: Array<Record<string, string | number | null>>;
  previewRows: Array<Record<string, string | number | null>>;
  generatedAt: string;
}

function toNumberIfNumeric(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val !== 'string') return null;
  const cleaned = val.trim().replace(/[,，\s%¥$￥]/g, '');
  if (!cleaned || !/^[+-]?(\d+\.?\d*|\.\d+)$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function looksLikeDate(val: unknown): boolean {
  if (val instanceof Date) return true;
  if (typeof val !== 'string') return false;
  const s = val.trim();
  return (
    /^\d{4}[-/年]\d{1,2}([-/月]\d{1,2})?/.test(s) ||
    /^\d{4}Q[1-4]$/i.test(s) ||
    /^\d{1,2}月$/.test(s)
  );
}

function normalizeCell(raw: unknown): string | number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'boolean') return raw ? '是' : '否';
  if (raw instanceof Date) {
    return raw.toISOString().slice(0, 10);
  }
  const str = String(raw).trim();
  if (!str) return null;
  if (!looksLikeDate(str)) {
    const num = toNumberIfNumeric(str);
    if (num !== null && !/^0\d{2,}$/.test(str)) {
      return num;
    }
  }
  return str;
}

function summarizeRows(
  rawRows: Array<Record<string, unknown>>,
  meta: {
    sourceName: string;
    sourceFormat: ParsedDatasetResult['sourceFormat'];
    sheetName: string;
    availableSheets: string[];
  },
  maxRows = 2000,
): ParsedDatasetResult {
  const limited = rawRows.slice(0, maxRows);
  const colNamesSet = new Set<string>();
  for (const r of limited) {
    for (const key of Object.keys(r || {})) {
      const k = String(key).trim();
      if (k && !k.startsWith('__EMPTY')) colNamesSet.add(k);
    }
  }
  const colNames = Array.from(colNamesSet);

  const normalizedRows: Array<Record<string, string | number | null>> = limited
    .map((r) => {
      const obj: Record<string, string | number | null> = {};
      let hasAny = false;
      for (const col of colNames) {
        const val = normalizeCell((r as Record<string, unknown>)[col]);
        obj[col] = val;
        if (val !== null) hasAny = true;
      }
      return hasAny ? obj : null;
    })
    .filter((v): v is Record<string, string | number | null> => v !== null);

  const columns: DatasetColumnSummary[] = colNames.map((name) => {
    const values = normalizedRows.map((r) => r[name]).filter((v): v is string | number => v !== null);
    const numericVals = values.filter((v): v is number => typeof v === 'number');
    const dateCount = values.filter((v) => looksLikeDate(v)).length;

    let type: 'number' | 'string' | 'date' = 'string';
    if (values.length > 0 && numericVals.length >= Math.ceil(values.length * 0.7)) {
      type = 'number';
    } else if (values.length > 0 && dateCount >= Math.ceil(values.length * 0.7)) {
      type = 'date';
    }

    const unique = new Set(values.map((v) => String(v)));
    const summary: DatasetColumnSummary = {
      name,
      type,
      nonEmptyCount: values.length,
      uniqueCount: unique.size,
      sampleValues: Array.from(unique).slice(0, 5),
    };

    if (type === 'number' && numericVals.length > 0) {
      const sum = numericVals.reduce((acc, n) => acc + n, 0);
      summary.min = Math.min(...numericVals);
      summary.max = Math.max(...numericVals);
      summary.sum = Number(sum.toFixed(4));
      summary.avg = Number((sum / numericVals.length).toFixed(4));
    }
    return summary;
  });

  return {
    sourceName: meta.sourceName,
    sourceFormat: meta.sourceFormat,
    sheetName: meta.sheetName,
    availableSheets: meta.availableSheets,
    rowCount: normalizedRows.length,
    columns,
    rows: normalizedRows,
    previewRows: normalizedRows.slice(0, 20),
    generatedAt: new Date().toISOString(),
  };
}

function parseDelimitedLine(line: string, delimiter: string): string[] {
  if (delimiter === '\t') return line.split('\t').map((c) => c.trim());
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

export function parseDatasetFromText(
  rawText: string,
  sourceName = 'pasted-data.txt',
): ParsedDatasetResult {
  const text = String(rawText || '').replace(/^\uFEFF/, '').trim();
  if (!text) {
    return summarizeRows([], {
      sourceName,
      sourceFormat: 'text',
      sheetName: 'default',
      availableSheets: ['default'],
    });
  }

  // 1. Try JSON array / object with rows
  if ((text.startsWith('[') && text.endsWith(']')) || (text.startsWith('{') && text.endsWith('}'))) {
    try {
      const parsed = JSON.parse(text);
      const arr = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.rows)
          ? parsed.rows
          : Array.isArray(parsed?.data)
            ? parsed.data
            : null;
      if (arr && arr.length > 0 && typeof arr[0] === 'object') {
        return summarizeRows(arr, {
          sourceName,
          sourceFormat: 'json',
          sheetName: 'json',
          availableSheets: ['json'],
        });
      }
    } catch {
      // fall through
    }
  }

  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // 2. Markdown pipe table
  if (lines.length >= 2 && lines[0].includes('|') && /^\s*\|?[\s:-]+\|/.test(lines[1])) {
    const headers = lines[0]
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((h) => h.trim())
      .filter(Boolean);
    const rows: Array<Record<string, unknown>> = [];
    for (let i = 2; i < lines.length; i++) {
      if (!lines[i].includes('|')) continue;
      const cells = lines[i]
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((c) => c.trim());
      const obj: Record<string, unknown> = {};
      headers.forEach((h, idx) => {
        obj[h] = cells[idx] ?? '';
      });
      rows.push(obj);
    }
    return summarizeRows(rows, {
      sourceName,
      sourceFormat: 'markdown',
      sheetName: 'table',
      availableSheets: ['table'],
    });
  }

  // 3. CSV / TSV / semicolon / Chinese comma delimited text
  const sampleLine = lines[0];
  let delimiter = '';
  if (sampleLine.includes('\t')) delimiter = '\t';
  else if (sampleLine.includes(',')) delimiter = ',';
  else if (sampleLine.includes('，')) delimiter = '，';
  else if (sampleLine.includes(';')) delimiter = ';';

  if (delimiter && lines.length >= 2) {
    const headers = parseDelimitedLine(lines[0], delimiter).map((h, idx) => h || `列${idx + 1}`);
    const rows: Array<Record<string, unknown>> = [];
    for (let i = 1; i < lines.length; i++) {
      const cells = parseDelimitedLine(lines[i], delimiter);
      if (cells.length === 1 && !cells[0]) continue;
      const obj: Record<string, unknown> = {};
      headers.forEach((h, idx) => {
        obj[h] = cells[idx] ?? '';
      });
      rows.push(obj);
    }
    return summarizeRows(rows, {
      sourceName,
      sourceFormat: 'csv',
      sheetName: 'csv',
      availableSheets: ['csv'],
    });
  }

  // 4. Key: Value or Key Value lines (e.g. "华东区: 1280" / "1月 320万")
  const kvRows: Array<Record<string, unknown>> = [];
  for (const line of lines) {
    const kv = line.match(/^([^:：\t]+?)\s*[:：]\s*(.+)$/);
    if (kv) {
      kvRows.push({ 指标项: kv[1].trim(), 数值: kv[2].trim() });
      continue;
    }
    const parts = line.split(/\s{2,}/).filter(Boolean);
    if (parts.length >= 2) {
      kvRows.push({ 指标项: parts[0], 数值: parts[1], 备注: parts.slice(2).join(' ') });
    }
  }
  if (kvRows.length > 0) {
    return summarizeRows(kvRows, {
      sourceName,
      sourceFormat: 'text',
      sheetName: 'text',
      availableSheets: ['text'],
    });
  }

  return summarizeRows(
    lines.map((line, index) => ({ 序号: index + 1, 内容: line })),
    {
      sourceName,
      sourceFormat: 'text',
      sheetName: 'text',
      availableSheets: ['text'],
    },
  );
}

export function parseDatasetFromBuffer(
  buffer: Buffer,
  fileName: string,
  preferredSheet?: string,
): ParsedDatasetResult {
  const ext = path.extname(fileName || '').toLowerCase();
  if (ext === '.xlsx' || ext === '.xls' || ext === '.xlsm' || ext === '.ods') {
    const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
    const sheets = workbook.SheetNames || [];
    const targetSheet =
      preferredSheet && sheets.includes(preferredSheet) ? preferredSheet : sheets[0] || 'Sheet1';
    const sheet = workbook.Sheets[targetSheet];
    const rows = sheet ? (XLSX.utils.sheet_to_json(sheet, { defval: '' }) as Array<Record<string, unknown>>) : [];
    return summarizeRows(rows, {
      sourceName: path.basename(fileName),
      sourceFormat: 'xlsx',
      sheetName: targetSheet,
      availableSheets: sheets,
    });
  }

  const text = buffer.toString('utf8');
  return parseDatasetFromText(text, path.basename(fileName || 'data.csv'));
}

export function parseDatasetFromFile(filePath: string, preferredSheet?: string): ParsedDatasetResult {
  if (!fs.existsSync(filePath)) {
    throw new Error(`数据文件不存在: ${filePath}`);
  }
  const buffer = fs.readFileSync(filePath);
  return parseDatasetFromBuffer(buffer, path.basename(filePath), preferredSheet);
}
