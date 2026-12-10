#!/usr/bin/env node
/**
 * Standalone CLI helper for LoomCraft agents using the md-to-word skill.
 * Usage:
 *   node skills/md-to-word/scripts/md-to-word.mjs <input.md> <output.docx> [template_id]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distConverter = path.resolve(__dirname, '../../../dist/document/word-converter.js');

async function main() {
  const [, , inputPath, outputPath, templateId = 'business_modern'] = process.argv;
  if (!inputPath || !outputPath) {
    console.error('Usage: node md-to-word.mjs <input.md> <output.docx> [template_id]');
    process.exit(1);
  }
  const { convertMarkdownToWord } = await import(distConverter);
  const markdown = fs.readFileSync(inputPath, 'utf-8');
  const title = path.basename(inputPath, path.extname(inputPath));
  const res = await convertMarkdownToWord({
    markdown,
    title,
    templateId,
    includeCover: true,
    includeHeaderFooter: true,
  });
  fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
  fs.writeFileSync(outputPath, res.buffer);
  console.log(JSON.stringify({ ok: true, output: path.resolve(outputPath), template: res.template.id, bytes: res.buffer.length }));
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
