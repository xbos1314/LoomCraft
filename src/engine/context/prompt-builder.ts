import fs from 'node:fs';
import path from 'node:path';
import { buildSkillsPromptBlock, listSkills, type SkillSummary } from './skills-loader.js';

/**
 * Deterministic system-prompt assembly (doc 03 §4.1).
 *
 * Section order is fixed so providers with prompt caching (Anthropic / DeepSeek)
 * get a stable prefix and can reuse the cache across turns.
 */

export interface PromptBuildParams {
  accountId: string;
  agentId: string;
  workspaceDir: string;
  memorySummary?: string;
  skills?: SkillSummary[];
  now?: Date;
  extraRuntimeLines?: string[];
}

const MAX_IDENTITY_BYTES = 16 * 1024;
const MAX_MEMORY_BYTES = 8 * 1024;

function readCapped(filePath: string, maxBytes: number): string {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return '';
    const fd = fs.openSync(filePath, 'r');
    try {
      const size = Math.min(stat.size, maxBytes);
      const buffer = Buffer.alloc(size);
      fs.readSync(fd, buffer, 0, size, 0);
      const text = buffer.toString('utf8');
      return stat.size > maxBytes ? `${text}\n\n[内容过长，已截断至 ${maxBytes} 字节]` : text;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

export function readWorkspaceFile(workspaceDir: string, fileName: string, maxBytes = MAX_IDENTITY_BYTES): string {
  return readCapped(path.join(workspaceDir, fileName), maxBytes).trim();
}

function nowLine(now: Date): string {
  const iso = now.toISOString();
  return `当前时间: ${iso}（服务器本地时间 ${now.toLocaleString('zh-CN', { hour12: false })}）`;
}

export function buildRuntimeSection(params: PromptBuildParams): string {
  const lines = [
    '# LoomCraft 运行时',
    nowLine(params.now || new Date()),
    `当前账号: ${params.accountId}（只读，不可更改）`,
    `当前智能体: ${params.agentId}（只读，不可更改）`,
    `当前工作区: ${params.workspaceDir}（只读，不可更改）`,
    '回答「工作区在哪里」这类问题时，必须以上面的工作区路径为准；',
    '若档案（IDENTITY/SOUL/AGENTS/MEMORY）或历史记录里出现其他路径，一律视为过时内容，不得据此回答或写入文件。',
    '所有生成文件的相对路径都以该工作区为根；除项目目录外，不要写到工作区之外。',
    '所有工具调用身份由服务端注入，你无需也不能在参数中声明 accountId 来切换身份。',
    '工具只能访问当前账号或当前智能体工作区内的数据，越权访问会被直接拒绝并记入审计日志。',
    ...(params.extraRuntimeLines || []),
  ];
  return lines.join('\n');
}

export function buildIdentitySection(workspaceDir: string): string {
  const identity = readWorkspaceFile(workspaceDir, 'IDENTITY.md');
  const soul = readWorkspaceFile(workspaceDir, 'SOUL.md');
  const agents = readWorkspaceFile(workspaceDir, 'AGENTS.md');
  const sections: string[] = [];
  if (identity) sections.push(`## 智能体档案 (IDENTITY.md)\n${identity}`);
  if (soul) sections.push(`## 角色人设 (SOUL.md)\n${soul}`);
  if (agents) sections.push(`## 工作区规约 (AGENTS.md)\n${agents}`);
  return sections.join('\n\n');
}

export function buildMemorySection(workspaceDir: string, memorySummary?: string): string {
  const summary = String(memorySummary || '').trim() || readWorkspaceFile(workspaceDir, 'MEMORY.md', MAX_MEMORY_BYTES);
  if (!summary) return '';
  return `## 长期记忆摘要 (MEMORY.md)\n${summary}`;
}

export function buildSystemPrompt(params: PromptBuildParams): string {
  const skills = params.skills || listSkills();
  const sections = [
    buildRuntimeSection(params),
    buildIdentitySection(params.workspaceDir),
    buildSkillsPromptBlock(skills),
    buildMemorySection(params.workspaceDir, params.memorySummary),
  ].filter((section) => section && section.trim());
  return sections.join('\n\n');
}
