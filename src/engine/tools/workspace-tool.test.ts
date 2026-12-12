import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createWorkspaceFileTool, isWorkspaceFileEnabled } from './workspace-tool.js';
import type { ToolExecutionContext } from './types.js';
import type { WorkspaceFileParams } from './workspace-tool.js';

const tempDirs: string[] = [];

afterEach(() => {
  delete process.env.LOOMCRAFT_WORKSPACE_ENABLED;
  delete process.env.LOOMCRAFT_WORKSPACE_TRASH_TTL_DAYS;
  delete process.env.LOOMCRAFT_WORKSPACE_TRASH_MAX_MB;
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** A workspace shaped like the real one: persona files, memory store, some scratch. */
function makeWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-ws-'));
  tempDirs.push(dir);
  fs.writeFileSync(path.join(dir, 'SOUL.md'), '# 我的灵魂\n');
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# 协作规则\n');
  fs.writeFileSync(path.join(dir, 'IDENTITY.md'), '# 身份\n');
  fs.writeFileSync(path.join(dir, 'MEMORY.md'), '# 长期记忆\n');
  fs.mkdirSync(path.join(dir, 'memory'));
  fs.writeFileSync(path.join(dir, 'memory', '2026-12-12.md'), '## 日志\n');
  fs.mkdirSync(path.join(dir, 'assets'));
  fs.writeFileSync(path.join(dir, 'assets', 'cover.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
  return dir;
}

function ctx(workspaceDir: string): ToolExecutionContext {
  return {
    turnId: 'turn_1',
    step: 1,
    accountId: 'acc_1',
    username: 'tester',
    agentId: 'agent_1',
    isSuperAdmin: false,
    permissions: new Set(['agent:chat']),
    workspaceDir,
    signal: new AbortController().signal,
  };
}

async function run(workspaceDir: string, params: WorkspaceFileParams, options?: { saveFileImpl?: any }) {
  return createWorkspaceFileTool(options).execute(params, ctx(workspaceDir));
}

/** Capture what `send` hands to account storage without touching it. */
function stubSaveFile() {
  const calls: Array<{ bytes: number; fileName: string; contentType: string }> = [];
  return {
    calls,
    impl: async (buffer: Buffer, _accountId: string, fileName: string, contentType: string) => {
      calls.push({ bytes: buffer.length, fileName, contentType });
      return {
        id: `file_${calls.length}.${fileName.split('.').pop()}`,
        fileName,
        fileSize: buffer.length,
        fileUrl: `/files/download/acc_1/file_${calls.length}`,
      } as any;
    },
  };
}

describe('workspace_file — list', () => {
  it('列出工作区根目录，含身份文件与目录', async () => {
    const ws = makeWorkspace();
    const result = await run(ws, { action: 'list' });

    expect(result.ok).toBe(true);
    const data = result.data as { entries: Array<{ path: string; type: string }> };
    const paths = data.entries.map((entry) => entry.path);
    expect(paths).toContain('SOUL.md');
    expect(paths).toContain('MEMORY.md');
    expect(paths).toContain('memory');
    expect(paths).toContain('assets');
    expect(data.entries.find((entry) => entry.path === 'memory')?.type).toBe('dir');
  });

  it('按 depth 递归展开子目录', async () => {
    const ws = makeWorkspace();
    const result = await run(ws, { action: 'list', depth: 2 });

    expect(result.ok).toBe(true);
    const paths = (result.data as { entries: Array<{ path: string }> }).entries.map((entry) => entry.path);
    expect(paths).toContain('memory/2026-12-12.md');
    expect(paths).toContain('assets/cover.png');
  });

  it('不暴露回收站目录', async () => {
    const ws = makeWorkspace();
    fs.mkdirSync(path.join(ws, '.trash', '2026-12-12T00-00-00-000Z'), { recursive: true });

    const result = await run(ws, { action: 'list', depth: 3 });
    const paths = (result.data as { entries: Array<{ path: string }> }).entries.map((entry) => entry.path);
    expect(paths.some((entry) => entry.startsWith('.trash'))).toBe(false);
  });

  it('路径是文件时返回该文件本身而不是报错', async () => {
    const ws = makeWorkspace();
    const result = await run(ws, { action: 'list', path: 'MEMORY.md' });

    expect(result.ok).toBe(true);
    expect((result.data as { entries: Array<{ path: string }> }).entries[0].path).toBe('MEMORY.md');
  });

  it('拒绝越界路径', async () => {
    const ws = makeWorkspace();
    const result = await run(ws, { action: 'list', path: '../../etc' });

    expect(result.ok).toBe(false);
    expect(result.code).toBe('PATH_DENIED');
  });

  it('不存在的路径返回 NOT_FOUND', async () => {
    const ws = makeWorkspace();
    const result = await run(ws, { action: 'list', path: 'nope' });

    expect(result.ok).toBe(false);
    expect(result.code).toBe('NOT_FOUND');
  });
});

describe('workspace_file — read', () => {
  it('读文本文件并按行截取', async () => {
    const ws = makeWorkspace();
    fs.writeFileSync(path.join(ws, 'notes.md'), 'line1\nline2\nline3\n');

    const result = await run(ws, { action: 'read', path: 'notes.md', start_line: 2, end_line: 3 });

    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({ content: 'line2\nline3', total_lines: 4, binary: false });
  });

  it('二进制文件只返回元数据，不返回内容', async () => {
    const ws = makeWorkspace();
    const result = await run(ws, { action: 'read', path: 'assets/cover.png' });

    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({ binary: true, content: null, bytes: 6 });
  });

  it('身份文件可以读', async () => {
    const ws = makeWorkspace();
    const result = await run(ws, { action: 'read', path: 'SOUL.md' });

    expect(result.ok).toBe(true);
    expect((result.data as { content: string }).content).toContain('我的灵魂');
  });

  it('目录当文件读时报错', async () => {
    const ws = makeWorkspace();
    const result = await run(ws, { action: 'read', path: 'assets' });

    expect(result.ok).toBe(false);
    expect(result.code).toBe('IS_DIRECTORY');
  });
});

describe('workspace_file — write', () => {
  it('新建文本文件并自动建目录', async () => {
    const ws = makeWorkspace();
    const result = await run(ws, { action: 'write', path: 'drafts/plan/step-1.md', content: '# 步骤一\n' });

    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({ path: 'drafts/plan/step-1.md', created: true, overwritten: false });
    expect(fs.readFileSync(path.join(ws, 'drafts/plan/step-1.md'), 'utf8')).toBe('# 步骤一\n');
  });

  it('已存在文件默认不覆盖', async () => {
    const ws = makeWorkspace();
    fs.writeFileSync(path.join(ws, 'notes.md'), 'old');
    const result = await run(ws, { action: 'write', path: 'notes.md', content: 'new' });

    expect(result.ok).toBe(false);
    expect(result.code).toBe('ALREADY_EXISTS');
    expect(fs.readFileSync(path.join(ws, 'notes.md'), 'utf8')).toBe('old');
  });

  it('overwrite=true 时覆盖', async () => {
    const ws = makeWorkspace();
    fs.writeFileSync(path.join(ws, 'notes.md'), 'old');
    const result = await run(ws, { action: 'write', path: 'notes.md', content: 'new', overwrite: true });

    expect(result.ok).toBe(true);
    expect(fs.readFileSync(path.join(ws, 'notes.md'), 'utf8')).toBe('new');
  });

  it('拒绝改写身份文件与记忆目录', async () => {
    const ws = makeWorkspace();

    for (const target of ['SOUL.md', 'IDENTITY.md', 'MEMORY.md', 'memory/2026-12-12.md', 'memory/new.md']) {
      const result = await run(ws, { action: 'write', path: target, content: 'x', overwrite: true });
      expect(result.ok, `应拒绝写入 ${target}`).toBe(false);
      expect(result.code, target).toBe('PROTECTED_PATH');
    }
    expect(fs.readFileSync(path.join(ws, 'SOUL.md'), 'utf8')).toContain('我的灵魂');
  });

  it('拒绝用文本覆盖二进制文件', async () => {
    const ws = makeWorkspace();
    const result = await run(ws, { action: 'write', path: 'assets/cover.png', content: 'oops', overwrite: true });

    expect(result.ok).toBe(false);
    expect(result.code).toBe('PATH_DENIED');
    expect(fs.readFileSync(path.join(ws, 'assets/cover.png')).length).toBe(6);
  });

  it('拒绝超过 1MB 的内容', async () => {
    const ws = makeWorkspace();
    const result = await run(ws, { action: 'write', path: 'big.txt', content: 'x'.repeat(1024 * 1024 + 1) });

    expect(result.ok).toBe(false);
    expect(result.code).toBe('TOO_LARGE');
    expect(fs.existsSync(path.join(ws, 'big.txt'))).toBe(false);
  });

  it('缺少 content 时报参数错误', async () => {
    const ws = makeWorkspace();
    const result = await run(ws, { action: 'write', path: 'a.txt' });

    expect(result.ok).toBe(false);
    expect(result.code).toBe('INVALID_ARGUMENTS');
  });

  it('拒绝越界写', async () => {
    const ws = makeWorkspace();
    const result = await run(ws, { action: 'write', path: '../escape.txt', content: 'x' });

    expect(result.ok).toBe(false);
    expect(result.code).toBe('PATH_DENIED');
  });
});

describe('workspace_file — delete', () => {
  it('删除实际是移入回收站，文件仍可找回', async () => {
    const ws = makeWorkspace();
    const result = await run(ws, { action: 'delete', path: 'assets/cover.png' });

    expect(result.ok).toBe(true);
    const movedTo = (result.data as { moved_to: string }).moved_to;
    expect(movedTo.startsWith('.trash/')).toBe(true);
    expect(fs.existsSync(path.join(ws, 'assets/cover.png'))).toBe(false);
    expect(fs.existsSync(path.join(ws, movedTo))).toBe(true);
  });

  it('可以删除整个目录', async () => {
    const ws = makeWorkspace();
    const result = await run(ws, { action: 'delete', path: 'assets' });

    expect(result.ok).toBe(true);
    expect(fs.existsSync(path.join(ws, 'assets'))).toBe(false);
  });

  it('拒绝删除身份文件与记忆目录', async () => {
    const ws = makeWorkspace();
    for (const target of ['SOUL.md', 'MEMORY.md', 'memory']) {
      const result = await run(ws, { action: 'delete', path: target });
      expect(result.ok, target).toBe(false);
      expect(result.code, target).toBe('PROTECTED_PATH');
    }
    expect(fs.existsSync(path.join(ws, 'SOUL.md'))).toBe(true);
    expect(fs.existsSync(path.join(ws, 'memory'))).toBe(true);
  });

  it('拒绝删除工作区根目录', async () => {
    const ws = makeWorkspace();
    const result = await run(ws, { action: 'delete', path: '' });

    expect(result.ok).toBe(false);
    expect(['INVALID_ARGUMENTS', 'NOT_FOUND', 'PATH_DENIED']).toContain(result.code);
    expect(fs.existsSync(path.join(ws, 'SOUL.md'))).toBe(true);
  });

  it('删除不存在的文件返回 NOT_FOUND', async () => {
    const ws = makeWorkspace();
    const result = await run(ws, { action: 'delete', path: 'missing.txt' });

    expect(result.ok).toBe(false);
    expect(result.code).toBe('NOT_FOUND');
  });
});

describe('workspace_file — 回收站保留策略', () => {
  /** A batch directory as `delete` would have left it, with a backdated mtime. */
  function seedTrashBatch(ws: string, stamp: string, bytes: number, ageDays: number): string {
    const dir = path.join(ws, '.trash', stamp);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'blob.bin'), Buffer.alloc(bytes, 0x41));
    const when = new Date(Date.now() - ageDays * 86400000);
    fs.utimesSync(dir, when, when);
    return dir;
  }

  it('超过保留期的批次会被自动清掉', async () => {
    const ws = makeWorkspace();
    const old = seedTrashBatch(ws, '2026-01-01T00-00-00-000Z', 2048, 10);
    const fresh = seedTrashBatch(ws, '2099-01-01T00-00-00-000Z', 512, 0);

    await run(ws, { action: 'list' });

    expect(fs.existsSync(old)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true);
  });

  it('保留期为 0 时只按容量上限清理', async () => {
    process.env.LOOMCRAFT_WORKSPACE_TRASH_TTL_DAYS = '0';
    const ws = makeWorkspace();
    const ancient = seedTrashBatch(ws, '2020-01-01T00-00-00-000Z', 512, 400);

    await run(ws, { action: 'list' });

    expect(fs.existsSync(ancient)).toBe(true);
  });

  it('超过容量上限时按最旧优先清理', async () => {
    process.env.LOOMCRAFT_WORKSPACE_TRASH_TTL_DAYS = '0';
    process.env.LOOMCRAFT_WORKSPACE_TRASH_MAX_MB = '0.005'; // ≈5KB: 6KB total, one batch must go
    const ws = makeWorkspace();
    const oldest = seedTrashBatch(ws, '2026-02-01T00-00-00-000Z', 2048, 300);
    const newer = seedTrashBatch(ws, '2026-03-01T00-00-00-000Z', 2048, 200);

    // The sweep after `delete` is what pushes the trash over the cap.
    fs.writeFileSync(path.join(ws, 'big.bin'), Buffer.alloc(2048, 0x42));
    const result = await run(ws, { action: 'delete', path: 'big.bin' });

    expect(result.ok).toBe(true);
    expect(fs.existsSync(oldest)).toBe(false);
    expect(fs.existsSync(newer)).toBe(true);

    const trash = (result.data as { trash: { batches: number; purged_now: number } }).trash;
    expect(trash.purged_now).toBe(1);
    expect(trash.batches).toBe(2);
  });

  it('删除结果里带上回收站的真实占用', async () => {
    const ws = makeWorkspace();
    const result = await run(ws, { action: 'delete', path: 'assets/cover.png' });
    const trash = (result.data as { trash: { batches: number; bytes: number; ttl_days: number } })
      .trash;

    expect(trash.batches).toBe(1);
    expect(trash.bytes).toBe(6);
    expect(trash.ttl_days).toBe(7);
  });
});

describe('workspace_file — 回收站还原与彻底删除', () => {
  /** Deletes `path` and returns the `.trash/...` location the tool reported. */
  async function deleteAndGetTrashPath(ws: string, target: string): Promise<string> {
    const result = await run(ws, { action: 'delete', path: target });
    expect(result.ok).toBe(true);
    return (result.data as { moved_to: string }).moved_to;
  }

  it('list path=.trash 能看到批次，root 列表里带回收站摘要', async () => {
    const ws = makeWorkspace();
    const movedTo = await deleteAndGetTrashPath(ws, 'assets/cover.png');

    const trashList = await run(ws, { action: 'list', path: '.trash', depth: 3 });
    expect(trashList.ok).toBe(true);
    const paths = (trashList.data as { entries: Array<{ path: string }> }).entries.map((e) => e.path);
    expect(paths).toContain(movedTo);

    const rootList = await run(ws, { action: 'list' });
    const summary = (rootList.data as { trash: { batches: number; bytes: number } }).trash;
    expect(summary.batches).toBe(1);
    expect(summary.bytes).toBe(6);
    // The trash must still stay out of the normal listing.
    const rootPaths = (rootList.data as { entries: Array<{ path: string }> }).entries.map((e) => e.path);
    expect(rootPaths).not.toContain('.trash');
  });

  it('restore 默认还原到被删除时的原位置', async () => {
    const ws = makeWorkspace();
    const movedTo = await deleteAndGetTrashPath(ws, 'assets/cover.png');

    const result = await run(ws, { action: 'restore', path: movedTo });

    expect(result.ok).toBe(true);
    expect((result.data as { restored_to: string }).restored_to).toBe('assets/cover.png');
    expect(fs.existsSync(path.join(ws, 'assets/cover.png'))).toBe(true);
    expect(fs.existsSync(path.join(ws, movedTo))).toBe(false);
  });

  it('restore_to 可改到别的目录，父目录自动创建', async () => {
    const ws = makeWorkspace();
    const movedTo = await deleteAndGetTrashPath(ws, 'assets/cover.png');

    const result = await run(ws, { action: 'restore', path: movedTo, restore_to: 'restored/img/cover.png' });

    expect(result.ok).toBe(true);
    expect(fs.existsSync(path.join(ws, 'restored/img/cover.png'))).toBe(true);
  });

  it('目标已存在时拒绝还原，overwrite=true 时把旧的也移入回收站', async () => {
    const ws = makeWorkspace();
    const movedTo = await deleteAndGetTrashPath(ws, 'assets/cover.png');
    fs.writeFileSync(path.join(ws, 'assets/cover.png'), 'new content');

    const blocked = await run(ws, { action: 'restore', path: movedTo });
    expect(blocked.ok).toBe(false);
    expect(blocked.code).toBe('TARGET_EXISTS');
    expect(fs.readFileSync(path.join(ws, 'assets/cover.png'), 'utf8')).toBe('new content');

    const forced = await run(ws, { action: 'restore', path: movedTo, overwrite: true });
    expect(forced.ok).toBe(true);
    expect(fs.readFileSync(path.join(ws, 'assets/cover.png')).length).toBe(6);
    // The overwritten file is not gone: it went to the trash as well.
    const list = await run(ws, { action: 'list', path: '.trash', depth: 3 });
    expect((list.data as { count: number }).count).toBeGreaterThan(1);
  });

  it('拒绝还原回收站外的路径，也拒绝还原到身份文件', async () => {
    const ws = makeWorkspace();
    const outside = await run(ws, { action: 'restore', path: 'assets/cover.png' });
    expect(outside.ok).toBe(false);
    expect(outside.code).toBe('INVALID_ARGUMENTS');

    const movedTo = await deleteAndGetTrashPath(ws, 'assets/cover.png');
    const ontoPersona = await run(ws, { action: 'restore', path: movedTo, restore_to: 'SOUL.md' });
    expect(ontoPersona.ok).toBe(false);
    expect(ontoPersona.code).toBe('PROTECTED_PATH');
    expect(fs.readFileSync(path.join(ws, 'SOUL.md'), 'utf8')).toBe('# 我的灵魂\n');
  });

  it('purge 单条彻底删除并返回释放的空间', async () => {
    const ws = makeWorkspace();
    const movedTo = await deleteAndGetTrashPath(ws, 'assets/cover.png');

    const result = await run(ws, { action: 'purge', path: movedTo });

    expect(result.ok).toBe(true);
    expect((result.data as { freed_bytes: number }).freed_bytes).toBe(6);
    expect(fs.existsSync(path.join(ws, movedTo))).toBe(false);
  });

  it('省略 path 时 purge 清空整个回收站', async () => {
    const ws = makeWorkspace();
    await deleteAndGetTrashPath(ws, 'assets/cover.png');
    fs.writeFileSync(path.join(ws, 'scratch.txt'), 'junk');
    await deleteAndGetTrashPath(ws, 'scratch.txt');

    const result = await run(ws, { action: 'purge' });

    expect(result.ok).toBe(true);
    expect((result.data as { freed_bytes: number }).freed_bytes).toBe(10);
    expect(fs.existsSync(path.join(ws, '.trash'))).toBe(false);

    // Deleting again after a full purge must still work (the directory is recreated).
    const again = await run(ws, { action: 'delete', path: 'assets' });
    expect(again.ok).toBe(true);
    expect(fs.existsSync(path.join(ws, '.trash'))).toBe(true);
  });

  it('purge 不能作用于回收站外', async () => {
    const ws = makeWorkspace();
    const result = await run(ws, { action: 'purge', path: 'assets/cover.png' });

    expect(result.ok).toBe(false);
    expect(result.code).toBe('PATH_DENIED');
    expect(fs.existsSync(path.join(ws, 'assets/cover.png'))).toBe(true);
  });

  it('回收站为空时 list path=.trash 返回空列表而非报错', async () => {
    const ws = makeWorkspace();
    const result = await run(ws, { action: 'list', path: '.trash' });

    expect(result.ok).toBe(true);
    expect((result.data as { count: number }).count).toBe(0);
  });
});

describe('workspace_file — send', () => {
  it('图片发送后作为图片气泡，并带上 caption', async () => {
    const ws = makeWorkspace();
    const saver = stubSaveFile();

    const result = await run(
      ws,
      { action: 'send', path: 'assets/cover.png', caption: '昆明湖' },
      { saveFileImpl: saver.impl },
    );

    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({ path: 'assets/cover.png', sent_to_user: true, content_type: 'image/png' });
    expect(saver.calls[0]).toMatchObject({ bytes: 6, fileName: 'cover.png', contentType: 'image/png' });
    expect(result.artifacts).toHaveLength(1);
    expect(result.artifacts?.[0]).toMatchObject({ type: 'image', fileName: 'cover.png', caption: '昆明湖' });
  });

  it('非图片发送成功但不产生气泡', async () => {
    const ws = makeWorkspace();
    const saver = stubSaveFile();
    fs.writeFileSync(path.join(ws, 'report.pdf'), Buffer.from([0x25, 0x50, 0x44, 0x46]));

    const result = await run(ws, { action: 'send', path: 'report.pdf' }, { saveFileImpl: saver.impl });

    expect(result.ok).toBe(true);
    expect(result.artifacts).toBeUndefined();
    expect((result.data as { file_id: string }).file_id).toBeDefined();
    expect(saver.calls[0].contentType).toBe('application/pdf');
  });

  it('SVG 存得下也不作为气泡渲染', async () => {
    const ws = makeWorkspace();
    const saver = stubSaveFile();
    fs.writeFileSync(path.join(ws, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>');

    const result = await run(ws, { action: 'send', path: 'icon.svg' }, { saveFileImpl: saver.impl });

    expect(result.ok).toBe(true);
    expect(result.artifacts).toBeUndefined();
    expect(saver.calls[0].contentType).toBe('image/svg+xml');
  });

  it('拒绝发送目录与回收站文件', async () => {
    const ws = makeWorkspace();
    const saver = stubSaveFile();

    const dir = await run(ws, { action: 'send', path: 'assets' }, { saveFileImpl: saver.impl });
    expect(dir.ok).toBe(false);
    expect(dir.code).toBe('IS_DIRECTORY');

    await run(ws, { action: 'delete', path: 'assets/cover.png' });
    const trashed = (fs.readdirSync(path.join(ws, '.trash'))[0] ?? '') as string;
    const trash = await run(
      ws,
      { action: 'send', path: `.trash/${trashed}/assets/cover.png` },
      { saveFileImpl: saver.impl },
    );
    expect(trash.ok).toBe(false);
    expect(trash.code).toBe('PATH_DENIED');
  });

  it('发送不存在的文件返回 NOT_FOUND', async () => {
    const ws = makeWorkspace();
    const saver = stubSaveFile();

    const result = await run(ws, { action: 'send', path: 'nope.png' }, { saveFileImpl: saver.impl });

    expect(result.ok).toBe(false);
    expect(result.code).toBe('NOT_FOUND');
    expect(saver.calls).toHaveLength(0);
  });
});

describe('workspace_file — 开关与工具定义', () => {
  it('工具具备路径门与串行约束', () => {
    const tool = createWorkspaceFileTool();
    expect(tool.name).toBe('workspace_file');
    expect(tool.pathArgs).toEqual(['path']);
    expect(tool.concurrency).toBe('serial');
    expect(tool.audit).toBe(true);
    expect(tool.resolvePathRoots?.({}, ctx('/tmp/ws'))).toEqual(['/tmp/ws']);
  });

  it('LOOMCRAFT_WORKSPACE_ENABLED=false 时关闭', () => {
    expect(isWorkspaceFileEnabled()).toBe(true);
    process.env.LOOMCRAFT_WORKSPACE_ENABLED = 'false';
    expect(isWorkspaceFileEnabled()).toBe(false);
    process.env.LOOMCRAFT_WORKSPACE_ENABLED = 'off';
    expect(isWorkspaceFileEnabled()).toBe(false);
    process.env.LOOMCRAFT_WORKSPACE_ENABLED = 'true';
    expect(isWorkspaceFileEnabled()).toBe(true);
  });
});
