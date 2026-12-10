import fs from 'node:fs';
import path from 'node:path';
import * as platformDB from '../../db/platform.js';
import { logger } from '../../util/logger.js';

/**
 * Workspace-scoped long-term memory (decision D8).
 *
 * Storage layout (inside `<DATA_DIR>/workspaces/<agentId>/`):
 *   MEMORY.md
 *   memory/YYYY-MM-DD.md
 *
 * Search uses a SQLite-backed chunk index (`memory_chunks`) with local keyword
 * scoring — zero external vector database required. An `EmbeddingProvider` slot
 * is reserved for phase 2 semantic search.
 */

export interface EmbeddingProvider {
  readonly id: string;
  embed(texts: string[]): Promise<number[][]>;
}

export interface MemorySearchHit {
  filePath: string;
  chunkIndex: number;
  content: string;
  score: number;
  startLine: number;
  endLine: number;
}

export interface MemoryReadResult {
  ok: boolean;
  content?: string;
  startLine?: number;
  endLine?: number;
  totalLines?: number;
  error?: string;
}

const MAX_FILE_BYTES = 512 * 1024;
const CHUNK_LINES = 12;
const ALLOWED_ROOTS = ['MEMORY.md', 'memory'];

function containsPath(root: string, target: string): boolean {
  const resolvedRoot = path.resolve(root);
  const resolvedTarget = path.resolve(target);
  return resolvedTarget === resolvedRoot || resolvedTarget.startsWith(`${resolvedRoot}${path.sep}`);
}

function tokenize(text: string): string[] {
  const lower = String(text || '').toLowerCase();
  const latin = lower.match(/[a-z0-9_]{2,}/g) || [];
  const cjkChars = lower.match(/[\u3400-\u9fff]/g) || [];
  const bigrams: string[] = [];
  for (let i = 0; i < cjkChars.length - 1; i += 1) {
    bigrams.push(`${cjkChars[i]}${cjkChars[i + 1]}`);
  }
  return Array.from(new Set([...latin, ...bigrams]));
}

export function todayStamp(now = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export class MemoryStore {
  readonly workspaceDir: string;
  private embeddingProvider?: EmbeddingProvider;

  constructor(workspaceDir: string, embeddingProvider?: EmbeddingProvider) {
    this.workspaceDir = workspaceDir;
    this.embeddingProvider = embeddingProvider;
  }

  /** Reserved for phase 2 semantic retrieval. */
  setEmbeddingProvider(provider: EmbeddingProvider | undefined): void {
    this.embeddingProvider = provider;
  }

  getEmbeddingProvider(): EmbeddingProvider | undefined {
    return this.embeddingProvider;
  }

  ensureLayout(): void {
    fs.mkdirSync(path.join(this.workspaceDir, 'memory'), { recursive: true });
    const memoryFile = path.join(this.workspaceDir, 'MEMORY.md');
    if (!fs.existsSync(memoryFile)) {
      fs.writeFileSync(
        memoryFile,
        '# 长期记忆\n\n> 由智能体在 `memory_append` 工具写入，可手工整理。\n',
        'utf8',
      );
    }
  }

  private resolveSafePath(relPath: string): string {
    const raw = String(relPath || '').trim().replace(/^\/+/, '');
    if (!raw || raw.includes('\0')) {
      throw new Error('非法的记忆文件路径');
    }
    const normalized = raw.replace(/\\/g, '/');
    const allowed =
      normalized === 'MEMORY.md' || normalized.startsWith('memory/');
    if (!allowed) {
      throw new Error(`记忆工具仅可访问 MEMORY.md 与 memory/ 目录：${raw}`);
    }
    if (normalized.split('/').includes('..')) {
      throw new Error('非法的记忆文件路径');
    }
    const target = path.join(this.workspaceDir, normalized);
    if (!containsPath(this.workspaceDir, target)) {
      throw new Error('非法的记忆文件路径');
    }
    let realRoot = path.resolve(this.workspaceDir);
    try {
      realRoot = fs.realpathSync(this.workspaceDir);
    } catch {
      // workspace may not exist yet; keep the lexical root
    }
    let realTargetRoot = realRoot;
    try {
      realTargetRoot = fs.realpathSync(path.dirname(target));
    } catch {
      // parent may not exist yet, handled by the lexical check above
    }
    if (!containsPath(realRoot, realTargetRoot)) {
      throw new Error('非法的记忆文件路径（软链逃逸）');
    }
    return target;
  }

  readFile(relPath: string, startLine?: number, endLine?: number): MemoryReadResult {
    let target: string;
    try {
      target = this.resolveSafePath(relPath);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    try {
      if (!fs.existsSync(target)) return { ok: false, error: `文件不存在: ${relPath}` };
      const stat = fs.statSync(target);
      if (!stat.isFile()) return { ok: false, error: `不是文件: ${relPath}` };
      if (stat.size > MAX_FILE_BYTES) return { ok: false, error: '记忆文件过大，请使用行范围读取' };
      const lines = fs.readFileSync(target, 'utf8').split(/\r?\n/);
      const total = lines.length;
      const from = Math.min(Math.max(1, startLine ?? 1), Math.max(1, total));
      const to = Math.min(Math.max(from, endLine ?? total), total);
      return {
        ok: true,
        content: lines.slice(from - 1, to).join('\n'),
        startLine: from,
        endLine: to,
        totalLines: total,
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  appendNote(note: string, now = new Date()): { ok: boolean; filePath: string; line?: string } {
    this.ensureLayout();
    const stamp = todayStamp(now);
    const relPath = `memory/${stamp}.md`;
    const target = path.join(this.workspaceDir, relPath);
    const time = now.toLocaleTimeString('zh-CN', { hour12: false });
    const line = `- [${time}] ${String(note || '').trim().replace(/\s+/g, ' ')}`;
    const header = fs.existsSync(target) ? '' : `# ${stamp} 记忆日志\n\n`;
    fs.appendFileSync(target, `${header}${line}\n`, 'utf8');
    return { ok: true, filePath: relPath, line };
  }

  /** Collect all memory files (MEMORY.md + memory/*.md) inside the workspace. */
  listMemoryFiles(): Array<{ relPath: string; fullPath: string; mtimeMs: number }> {
    const out: Array<{ relPath: string; fullPath: string; mtimeMs: number }> = [];
    const memoryFile = path.join(this.workspaceDir, 'MEMORY.md');
    try {
      const stat = fs.statSync(memoryFile);
      if (stat.isFile()) out.push({ relPath: 'MEMORY.md', fullPath: memoryFile, mtimeMs: stat.mtimeMs });
    } catch {
      // ignore
    }
    const memoryDir = path.join(this.workspaceDir, 'memory');
    try {
      for (const entry of fs.readdirSync(memoryDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
        const full = path.join(memoryDir, entry.name);
        const stat = fs.statSync(full);
        out.push({ relPath: `memory/${entry.name}`, fullPath: full, mtimeMs: stat.mtimeMs });
      }
    } catch {
      // ignore
    }
    return out;
  }

  /** Rebuild the SQLite chunk index when files changed. */
  async reindex(agentId: string): Promise<{ indexed: number }> {
    const files = this.listMemoryFiles();
    const existing = await platformDB.listMemoryChunks(agentId);
    const signature = (items: Array<{ filePath: string; mtimeMs: number }>) =>
      items.map((item) => `${item.filePath}:${Math.floor(item.mtimeMs)}`).sort().join('|');
    const nextSig = signature(files.map((file) => ({ filePath: file.relPath, mtimeMs: file.mtimeMs })));
    const prevSig = signature(existing.map((chunk) => ({
      filePath: chunk.filePath,
      mtimeMs: chunk.mtimeMs,
    })));
    if (existing.length > 0 && nextSig === prevSig) {
      return { indexed: existing.length };
    }

    const chunks: Array<{ filePath: string; chunkIndex: number; content: string; mtimeMs: number }> = [];
    for (const file of files) {
      try {
        const stat = fs.statSync(file.fullPath);
        if (stat.size > MAX_FILE_BYTES) continue;
        const lines = fs.readFileSync(file.fullPath, 'utf8').split(/\r?\n/);
        for (let start = 0; start < lines.length; start += CHUNK_LINES) {
          const slice = lines.slice(start, start + CHUNK_LINES).join('\n').trim();
          if (!slice) continue;
          chunks.push({
            filePath: file.relPath,
            chunkIndex: Math.floor(start / CHUNK_LINES),
            content: slice,
            mtimeMs: file.mtimeMs,
          });
        }
      } catch (err) {
        logger.warn(`Failed to index memory file ${file.relPath}: ${String(err)}`);
      }
    }
    await platformDB.replaceMemoryChunks(agentId, chunks);
    return { indexed: chunks.length };
  }

  async search(agentId: string, query: string, limit = 5): Promise<MemorySearchHit[]> {
    const tokens = tokenize(query);
    if (tokens.length === 0) return [];
    await this.reindex(agentId);
    const chunks = await platformDB.listMemoryChunks(agentId);
    const scored: MemorySearchHit[] = [];
    for (const chunk of chunks) {
      const haystack = chunk.content.toLowerCase();
      let score = 0;
      for (const token of tokens) {
        const occurrences = haystack.split(token).length - 1;
        if (occurrences > 0) score += occurrences * (token.length > 3 ? 2 : 1);
      }
      if (score <= 0) continue;
      if (chunk.filePath === 'MEMORY.md') score *= 1.25;
      const lineCount = chunk.content.split('\n').length;
      scored.push({
        filePath: chunk.filePath,
        chunkIndex: chunk.chunkIndex,
        content: chunk.content,
        score: Number(score.toFixed(3)),
        startLine: chunk.chunkIndex * CHUNK_LINES + 1,
        endLine: chunk.chunkIndex * CHUNK_LINES + lineCount,
      });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, Math.max(1, Math.min(20, limit)));
  }

  /** Summary block injected into the system prompt (bounded). */
  readMemorySummary(maxBytes = 8 * 1024): string {
    try {
      const content = fs.readFileSync(path.join(this.workspaceDir, 'MEMORY.md'), 'utf8');
      return content.length > maxBytes ? `${content.slice(0, maxBytes)}\n[已截断]` : content;
    } catch {
      return '';
    }
  }
}

export function createMemoryStore(workspaceDir: string, provider?: EmbeddingProvider): MemoryStore {
  return new MemoryStore(workspaceDir, provider);
}
