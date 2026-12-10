import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Progressive skill loading (doc 03 §4.1).
 *
 * The system prompt only carries a compact `<available_skills>` index; the agent
 * pulls a full `SKILL.md` on demand through the `read_skill` tool, which keeps
 * every turn cheap even with a large skill library.
 */

export interface SkillSummary {
  name: string;
  description: string;
  dirName: string;
  path: string;
}

interface Frontmatter {
  name?: string;
  description?: string;
  [key: string]: string | undefined;
}

const SKILL_FILE = 'SKILL.md';
const NAME_PATTERN = /^[a-zA-Z0-9_-]+$/;

export function resolveRepoRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // <root>/src/engine/context  or  <root>/dist/engine/context
  return path.resolve(here, '../../..');
}

export function resolveSkillsDir(): string {
  return path.join(resolveRepoRoot(), 'skills');
}

export function parseFrontmatter(raw: string): { frontmatter: Frontmatter; body: string } {
  const text = String(raw || '');
  if (!text.startsWith('---')) {
    return { frontmatter: {}, body: text };
  }
  const end = text.indexOf('\n---', 3);
  if (end < 0) {
    return { frontmatter: {}, body: text };
  }
  const block = text.slice(3, end).trim();
  const body = text.slice(end + 4).replace(/^\r?\n/, '');
  const frontmatter: Frontmatter = {};
  for (const line of block.split(/\r?\n/)) {
    const match = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!match) continue;
    const key = match[1].trim();
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    frontmatter[key] = value;
  }
  return { frontmatter, body };
}

let cache: { mtimeKey: string; skills: SkillSummary[] } | null = null;

function computeCacheKey(dir: string): string {
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory());
    return entries
      .map((entry) => {
        const file = path.join(dir, entry.name, SKILL_FILE);
        try {
          const stat = fs.statSync(file);
          return `${entry.name}:${stat.mtimeMs}`;
        } catch {
          return `${entry.name}:0`;
        }
      })
      .sort()
      .join('|');
  } catch {
    return '';
  }
}

export function listSkills(): SkillSummary[] {
  const dir = resolveSkillsDir();
  const cacheKey = computeCacheKey(dir);
  if (cache && cache.mtimeKey === cacheKey) return cache.skills;

  const skills: SkillSummary[] = [];
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const file = path.join(dir, entry.name, SKILL_FILE);
    try {
      const raw = fs.readFileSync(file, 'utf8');
      const { frontmatter } = parseFrontmatter(raw);
      skills.push({
        name: String(frontmatter.name || entry.name).trim(),
        description: String(frontmatter.description || '').trim(),
        dirName: entry.name,
        path: file,
      });
    } catch {
      continue;
    }
  }
  skills.sort((a, b) => a.dirName.localeCompare(b.dirName));
  cache = { mtimeKey: cacheKey, skills };
  return skills;
}

export function resetSkillsCacheForTests(): void {
  cache = null;
}

export interface ReadSkillResult {
  ok: boolean;
  name?: string;
  content?: string;
  error?: string;
}

/** Read-only accessor used by the `read_skill` builtin tool. */
export function readSkill(nameOrDir: string): ReadSkillResult {
  const key = String(nameOrDir || '').trim();
  if (!key || !NAME_PATTERN.test(key)) {
    return { ok: false, error: `非法的技能名称: ${key}` };
  }
  const skills = listSkills();
  const matched =
    skills.find((skill) => skill.dirName === key) ||
    skills.find((skill) => skill.name === key) ||
    skills.find((skill) => skill.name.toLowerCase() === key.toLowerCase());
  if (!matched) {
    return { ok: false, error: `未找到技能: ${key}` };
  }
  try {
    const raw = fs.readFileSync(matched.path, 'utf8');
    return { ok: true, name: matched.name, content: raw };
  } catch (err) {
    return { ok: false, error: `读取技能失败: ${String(err)}` };
  }
}

/** Compact index injected into the system prompt. */
export function buildSkillsPromptBlock(skills: SkillSummary[] = listSkills()): string {
  if (skills.length === 0) return '';
  const lines = skills.map((skill) => `- ${skill.name}: ${skill.description || '(无描述)'}`);
  return [
    '<available_skills>',
    ...lines,
    '</available_skills>',
    '需要使用某个技能时，调用 read_skill(name) 读取完整说明后再执行。',
  ].join('\n');
}
