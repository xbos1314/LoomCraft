#!/usr/bin/env node
/**
 * Parse Excel (.xlsx/.xls), CSV, TSV, JSON, Markdown tables, or key-value text
 * into a structured LoomDataV dataset.json with inferred column types & summary stats.
 *
 * Usage:
 *   node skills/loomcraft-dashboard/scripts/parse-dataset.mjs <inputPath> [outputJsonPath] [sheetName]
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const XLSX = require('xlsx');

const [, , inputPath, outputPath, preferredSheet] = process.argv;

if (!inputPath) {
  console.error('Usage: node parse-dataset.mjs <inputPath> [outputJsonPath] [sheetName]');
  process.exit(1);
}

const resolvedInput = path.resolve(inputPath);
if (!fs.existsSync(resolvedInput)) {
  console.error(`File not found: ${resolvedInput}`);
  process.exit(1);
}

function toNumberIfNumeric(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val !== 'string') return null;
  const cleaned = val.trim().replace(/[,，\s%¥$￥]/g, '');
  if (!cleaned || !/^[+-]?(\d+\.?\d*|\.\d+)$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function looksLikeDate(val) {
  if (val instanceof Date) return true;
  if (typeof val !== 'string') return false;
  const s = val.trim();
  return /^\d{4}[-/年]\d{1,2}([-/月]\d{1,2})?/.test(s) || /^\d{4}Q[1-4]$/i.test(s) || /^\d{1,2}月$/.test(s);
}

function normalizeCell(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'boolean') return raw ? '是' : '否';
  if (raw instanceof Date) return raw.toISOString().slice(0, 10);
  const str = String(raw).trim();
  if (!str) return null;
  if (!looksLikeDate(str)) {
    const num = toNumberIfNumeric(str);
    if (num !== null && !/^0\d{2,}$/.test(str)) return num;
  }
  return str;
}

const ext = path.extname(resolvedInput).toLowerCase();
let rawRows = [];
let sheetName = 'default';
let availableSheets = ['default'];
let sourceFormat = 'text';

if (['.xlsx', '.xls', '.xlsm', '.ods'].includes(ext)) {
  sourceFormat = 'xlsx';
  const wb = XLSX.read(fs.readFileSync(resolvedInput), { type: 'buffer', cellDates: true });
  availableSheets = wb.SheetNames || [];
  sheetName = preferredSheet && availableSheets.includes(preferredSheet) ? preferredSheet : availableSheets[0] || 'Sheet1';
  rawRows = wb.Sheets[sheetName] ? XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { defval: '' }) : [];
} else if (ext === '.json') {
  sourceFormat = 'json';
  const parsed = JSON.parse(fs.readFileSync(resolvedInput, 'utf8'));
  rawRows = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.rows) ? parsed.rows : Array.isArray(parsed?.data) ? parsed.data : [];
} else {
  sourceFormat = 'csv';
  const wb = XLSX.read(fs.readFileSync(resolvedInput, 'utf8'), { type: 'string' });
  availableSheets = wb.SheetNames || ['Sheet1'];
  sheetName = availableSheets[0] || 'Sheet1';
  rawRows = wb.Sheets[sheetName] ? XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { defval: '' }) : [];
}

const limited = rawRows.slice(0, 2000);
const colNames = Array.from(
  new Set(limited.flatMap((r) => Object.keys(r || {}).map((k) => k.trim()).filter((k) => k && !k.startsWith('__EMPTY')))),
);
const rows = limited
  .map((r) => {
    const obj = {};
    let hasAny = false;
    for (const c of colNames) {
      const v = normalizeCell(r[c]);
      obj[c] = v;
      if (v !== null) hasAny = true;
    }
    return hasAny ? obj : null;
  })
  .filter(Boolean);

const columns = colNames.map((name) => {
  const vals = rows.map((r) => r[name]).filter((v) => v !== null);
  const nums = vals.filter((v) => typeof v === 'number');
  const dates = vals.filter((v) => looksLikeDate(v)).length;
  const type = vals.length && nums.length >= Math.ceil(vals.length * 0.7) ? 'number' : vals.length && dates >= Math.ceil(vals.length * 0.7) ? 'date' : 'string';
  const unique = new Set(vals.map(String));
  const col = { name, type, nonEmptyCount: vals.length, uniqueCount: unique.size, sampleValues: Array.from(unique).slice(0, 5) };
  if (type === 'number' && nums.length) {
    const sum = nums.reduce((a, b) => a + b, 0);
    col.min = Math.min(...nums);
    col.max = Math.max(...nums);
    col.sum = Number(sum.toFixed(4));
    col.avg = Number((sum / nums.length).toFixed(4));
  }
  return col;
});

const result = {
  sourceName: path.basename(resolvedInput),
  sourceFormat,
  sheetName,
  availableSheets,
  rowCount: rows.length,
  columns,
  rows,
  previewRows: rows.slice(0, 20),
  generatedAt: new Date().toISOString(),
};

if (outputPath) {
  const out = path.resolve(outputPath);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(result, null, 2), 'utf8');
  console.log(JSON.stringify({ ok: true, outputPath: out, rowCount: result.rowCount, columns: result.columns }, null, 2));
} else {
  console.log(JSON.stringify({ ok: true, rowCount: result.rowCount, columns: result.columns, previewRows: result.previewRows }, null, 2));
}
