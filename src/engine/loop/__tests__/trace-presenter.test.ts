import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as platformDB from '../../../db/platform.js';
import { resetSecretBoxForTests } from '../../crypto/secret-box.js';
import {
  buildTurnTrace,
  buildTurnTraceSummary,
  compactTraceForStorage,
  presentToolCallResult,
  presentToolCallStart,
  sanitizeHostPaths,
  stripUrlSecrets,
} from '../trace-presenter.js';
import type { TraceStepItem, TurnExecutionTrace } from '../../types.js';

/**
 * The presenter is the service-side safety boundary for the execution trace:
 * if a leak or a size blow-up slips through here, it lands in `messages.db` and
 * on every client. These cases pin the three rules from the spec (§4.2/§4.3):
 * redaction, host-path stripping, 64 KB budget.
 */

let dataDir = '';
const prevEnv: Record<string, string | undefined> = {};
const ENV_KEYS = ['LOOMCRAFT_DATA_DIR', 'LOOMCRAFT_MASTER_KEY', 'LOOMCRAFT_TOKEN_SECRET'] as const;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-trace-presenter-'));
  for (const key of ENV_KEYS) prevEnv[key] = process.env[key];
  process.env.LOOMCRAFT_DATA_DIR = dataDir;
  process.env.LOOMCRAFT_MASTER_KEY = 'trace-presenter-master-key';
  platformDB.resetPlatformDbCacheForTests();
  resetSecretBoxForTests();
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (prevEnv[key] === undefined) delete process.env[key];
    else process.env[key] = prevEnv[key]!;
  }
  platformDB.resetPlatformDbCacheForTests();
  resetSecretBoxForTests();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('presentToolCallStart — loomcraft_miniprogram file operations', () => {
  it('maps read_file to a read card with a line range', async () => {
    const p = await presentToolCallStart(
      'loomcraft_miniprogram',
      JSON.stringify({ action: 'read_file', app_id: 'mp_1', path: 'app/src/App.vue', start_line: 1, end_line: 120 }),
    );
    expect(p).toMatchObject({
      category: 'read',
      title: '读取项目文件',
      action: 'read_file',
      target: 'app/src/App.vue',
    });
    expect(p.files?.[0]).toMatchObject({ path: 'app/src/App.vue', op: 'read', lineRange: 'L1-L120' });
    expect(p.argsPreview).toContain('read_file');
  });

  it('maps write_file to a write card with line and byte counts plus content preview', async () => {
    const content = 'line1\nline2\nline3';
    const p = await presentToolCallStart(
      'loomcraft_miniprogram',
      JSON.stringify({ action: 'write_file', app_id: 'mp_1', path: 'app/pages/index.js', content }),
    );
    expect(p).toMatchObject({ category: 'write', title: '写入项目文件', target: 'app/pages/index.js' });
    expect(p.files?.[0]).toMatchObject({
      path: 'app/pages/index.js',
      op: 'write',
      addedLines: 3,
      bytes: Buffer.byteLength(content, 'utf8'),
    });
    expect(p.argsPreview).toContain('line1');
    expect(p.argsPreview).toContain('content（3 行');
  });

  it('maps edit_file to an edit card carrying a red/green diff from the edits', async () => {
    const p = await presentToolCallStart(
      'loomcraft_miniprogram',
      JSON.stringify({
        action: 'edit_file',
        path: 'app/src/App.vue',
        edits: [{ target: 'const a = 1', replacement: 'const a = 2\nconst b = 3' }],
      }),
    );
    expect(p).toMatchObject({ category: 'edit', title: '编辑项目文件', target: 'app/src/App.vue' });
    expect(p.files?.[0]).toMatchObject({ op: 'edit', addedLines: 2, removedLines: 1 });
    expect(p.diff).toEqual({
      path: 'app/src/App.vue',
      oldText: 'const a = 1',
      newText: 'const a = 2\nconst b = 3',
    });
  });

  it('maps batch_write_files to a multi-file write card', async () => {
    const p = await presentToolCallStart(
      'loomcraft_miniprogram',
      JSON.stringify({
        action: 'batch_write_files',
        files: [
          { path: 'app/a.js', content: 'a1\na2' },
          { path: 'app/b.js', content: 'b1' },
        ],
      }),
    );
    expect(p.category).toBe('write');
    expect(p.title).toBe('批量写入 2 个文件');
    expect(p.target).toContain('app/a.js');
    expect(p.files?.map((f) => [f.path, f.addedLines])).toEqual([
      ['app/a.js', 2],
      ['app/b.js', 1],
    ]);
  });

  it('maps import_file to a write card that names the source sandbox', async () => {
    const fromWorkspace = await presentToolCallStart(
      'loomcraft_miniprogram',
      JSON.stringify({
        action: 'import_file',
        source: 'workspace',
        source_path: 'downloads/cover.png',
        path: 'app/public/assets/cover.png',
      }),
    );
    expect(fromWorkspace.category).toBe('write');
    expect(fromWorkspace.title).toBe('从工作区导入资源');
    // 源与目的都在卡片上，读者才知道字节是从哪儿搬过来的
    expect(fromWorkspace.target).toContain('downloads/cover.png');
    expect(fromWorkspace.target).toContain('app/public/assets/cover.png');

    const fromStorage = await presentToolCallStart(
      'loomcraft_miniprogram',
      JSON.stringify({
        action: 'import_file',
        source: 'storage',
        source_path: '7f3c9a1e-0000-4000-8000-000000000000.png',
        path: 'app/public/assets/user.png',
      }),
    );
    expect(fromStorage.title).toBe('从账号存储导入资源');
  });

  it('maps delete_file, list_files and build', async () => {
    const del = await presentToolCallStart(
      'loomcraft_miniprogram',
      JSON.stringify({ action: 'delete_file', path: 'app/legacy.js' }),
    );
    expect(del).toMatchObject({ category: 'delete', title: '删除项目文件', target: 'app/legacy.js' });
    expect(del.files?.[0]).toMatchObject({ path: 'app/legacy.js', op: 'delete' });

    const list = await presentToolCallStart('loomcraft_miniprogram', JSON.stringify({ action: 'list_files' }));
    expect(list).toMatchObject({ category: 'search', title: '浏览项目目录', target: '.' });

    const build = await presentToolCallStart(
      'loomcraft_miniprogram',
      JSON.stringify({ action: 'build', app_id: 'mp_1' }),
    );
    expect(build).toMatchObject({ category: 'build', title: '构建项目', target: 'mp_1' });
  });
});

describe('presentToolCallStart — other built-in tools', () => {
  it('maps loomcraft_document, admin_exec, web_search and unknown tools', async () => {
    const doc = await presentToolCallStart(
      'loomcraft_document',
      JSON.stringify({ action: 'read_content', file_name: '产品方案.md' }),
    );
    expect(doc).toMatchObject({ category: 'read', title: '读取云文档', target: '产品方案.md' });

    const exec = await presentToolCallStart('admin_exec', JSON.stringify({ command: 'ls -la /tmp' }));
    expect(exec).toMatchObject({ category: 'command', title: '执行宿主机命令', target: 'ls -la /tmp' });

    const search = await presentToolCallStart('web_search', JSON.stringify({ query: 'LoomCraft 架构' }));
    expect(search).toMatchObject({ category: 'search', title: '联网搜索', target: 'LoomCraft 架构' });

    const unknown = await presentToolCallStart('future_tool', JSON.stringify({ path: '/x/y/z.txt' }));
    expect(unknown).toMatchObject({ category: 'other', title: '调用 future_tool' });
    expect(unknown.target).toBe('z.txt');
  });

  it('truncates very long admin_exec commands', async () => {
    const command = `echo ${'a'.repeat(400)}`;
    const p = await presentToolCallStart('admin_exec', JSON.stringify({ command }));
    expect(p.target!.length).toBeLessThanOrEqual(160);
  });

  it('keeps the memory and media tools readable', async () => {
    const mem = await presentToolCallStart('memory_append', JSON.stringify({ note: '记住用户偏好' }));
    expect(mem).toMatchObject({ category: 'memory', title: '记录长期记忆', target: 'MEMORY.md' });

    const tts = await presentToolCallStart('tts_synthesize', JSON.stringify({ voice: 'zh-CN-Xiaoxiao', text: '你好世界' }));
    expect(tts.category).toBe('media');
    expect(tts.target).toContain('zh-CN-Xiaoxiao');
  });

  it('labels the fetch, download and workspace tools instead of falling back to 调用 xxx', async () => {
    const browser = await presentToolCallStart('browser_fetch', JSON.stringify({ url: 'https://example.com/a?token=abc' }));
    expect(browser).toMatchObject({ category: 'web', title: '浏览器渲染页面' });
    expect(browser.target).toBe('https://example.com/a?token=***');

    const quiet = await presentToolCallStart('download_file', JSON.stringify({ url: 'https://x.test/p.png', path: 'pics/p.png' }));
    expect(quiet).toMatchObject({ category: 'write', title: '下载文件', target: 'p.png' });

    const loud = await presentToolCallStart('download_file', JSON.stringify({ url: 'https://x.test/p.png', target: 'storage' }));
    expect(loud.title).toBe('下载并发送文件');
  });

  it('maps every workspace_file action to an honest card', async () => {
    const start = (args: Record<string, unknown>) => presentToolCallStart('workspace_file', JSON.stringify(args));

    expect(await start({ action: 'list' })).toMatchObject({ category: 'search', target: '工作区' });
    expect(await start({ action: 'read', path: 'notes/plan.md' })).toMatchObject({ category: 'read', target: 'notes/plan.md' });
    expect(await start({ action: 'write', path: 'notes/plan.md' })).toMatchObject({ category: 'write', title: '写入工作区文件' });
    expect(await start({ action: 'delete', path: 'pics/p.png' })).toMatchObject({ category: 'delete', title: '移入回收站' });
    expect(await start({ action: 'restore', path: '.trash/2026-12-12T04-10-57-743Z/pics' })).toMatchObject({
      title: '从回收站还原',
      target: 'pics',
    });
    // Purge is the only irreversible action: it must never share the delete card.
    expect(await start({ action: 'purge', path: '.trash/2026-12-12T04-10-57-743Z/pics' })).toMatchObject({
      category: 'delete',
      title: '彻底删除回收站内容',
    });
    expect(await start({ action: 'send', path: 'pics/p.png' })).toMatchObject({ title: '把工作区文件发给用户' });
  });
});

describe('presentToolCallResult — summaries', () => {
  it('summarises a successful edit with +/- line counts', async () => {
    const p = await presentToolCallResult({
      toolName: 'loomcraft_miniprogram',
      argumentsJson: JSON.stringify({
        action: 'edit_file',
        path: 'app/src/App.vue',
        edits: [{ target: 'a\nb', replacement: 'c' }],
      }),
      content: JSON.stringify({ ok: true, path: 'app/src/App.vue' }),
      isError: false,
    });
    expect(p.resultSummary).toBe('已更新 app/src/App.vue（+1 / -2 行）');
    expect(p.resultPreview).toContain('"ok":true');
  });

  it('summarises validate / build success and failure honestly', async () => {
    const validated = await presentToolCallResult({
      toolName: 'loomcraft_miniprogram',
      argumentsJson: JSON.stringify({ action: 'validate_project', app_id: 'mp_1' }),
      content: JSON.stringify({ ok: true, errors: [] }),
      isError: false,
    });
    expect(validated.resultSummary).toBe('校验通过');

    const buildFailed = await presentToolCallResult({
      toolName: 'loomcraft_miniprogram',
      argumentsJson: JSON.stringify({ action: 'build', app_id: 'mp_1' }),
      content: JSON.stringify({ ok: false, error: 'vite build failed: unexpected token' }),
      isError: true,
    });
    expect(buildFailed.resultSummary).toContain('失败');
    expect(buildFailed.resultSummary).toContain('vite build failed');
    expect(buildFailed.resultPreview).toContain('错误：');
  });
});

describe('security red lines (§4.2)', () => {
  it('never lets a token secret or API key reach the presentation', async () => {
    process.env.LOOMCRAFT_TOKEN_SECRET = 'super-secret-token-value-123456';
    const leaked = [
      'LOOMCRAFT_TOKEN_SECRET=super-secret-token-value-123456',
      'Authorization: Bearer sk-abcdefghijklmnopqrstuvwx',
    ].join('\n');

    const p = await presentToolCallResult({
      toolName: 'admin_exec',
      argumentsJson: JSON.stringify({ command: `cat .env # ${leaked}` }),
      content: leaked,
      isError: false,
    });

    const flat = JSON.stringify(p);
    expect(flat).not.toContain('super-secret-token-value-123456');
    expect(flat).not.toContain('sk-abcdefghijklmnopqrstuvwx');
    expect(flat).toContain('***REDACTED***');
  });

  it('strips the LoomCraft data dir and the home directory out of every field', async () => {
    const abs = path.join(dataDir, 'miniprogram', 'mp_abc', 'app', 'src', 'App.vue');
    const p = await presentToolCallStart(
      'loomcraft_miniprogram',
      JSON.stringify({ action: 'read_file', path: abs }),
    );
    expect(p.target).toBe('app/src/App.vue');
    expect(JSON.stringify(p)).not.toContain(dataDir);

    const upload = path.join(dataDir, 'files', 'acc_1', 'report.csv');
    const read = await presentToolCallStart('read_uploaded_file', JSON.stringify({ path: upload }));
    expect(read.target).toBe('report.csv');
    expect(JSON.stringify(read)).not.toContain(dataDir);

    // Home dir outside the data dir still degrades to `~/…`, never an absolute root.
    const homeFile = path.join(os.homedir(), 'Desktop', 'note.md');
    const stripped = sanitizeHostPaths(homeFile);
    expect(stripped.startsWith('~/')).toBe(true);
    expect(stripped).not.toContain(os.homedir());
  });

  it('redacts credentials inside fetched URLs', () => {
    expect(stripUrlSecrets('https://x.dev/a?token=abc123&q=1')).toBe('https://x.dev/a?token=***&q=1');
    expect(stripUrlSecrets('https://user:pass@x.dev/a')).toBe('https://***@x.dev/a');
  });
});

function makeStep(index: number, toolCount = 6): TraceStepItem {
  return {
    step: index,
    thinking: `第 ${index} 步思考：${'分析'.repeat(400)}`,
    thinkingDurationMs: 1200,
    toolCalls: Array.from({ length: toolCount }, (_, i) => ({
      id: `call_${index}_${i}`,
      step: index,
      toolName: 'loomcraft_miniprogram',
      status: 'success' as const,
      startedAt: 1,
      finishedAt: 2,
      durationMs: 1,
      presentation: {
        category: 'edit' as const,
        title: '编辑项目文件',
        target: `app/src/file_${index}_${i}.vue`,
        files: [{ path: `app/src/file_${index}_${i}.vue`, op: 'edit' as const, addedLines: 3, removedLines: 1 }],
        argsPreview: 'A'.repeat(2000),
        resultPreview: 'B'.repeat(3000),
        diff: { path: `app/src/file_${index}_${i}.vue`, oldText: 'C'.repeat(1500), newText: 'D'.repeat(1500) },
      },
    })),
  };
}

describe('compactTraceForStorage (§4.3)', () => {
  it('keeps a small trace untouched and not marked truncated', () => {
    const trace = buildTurnTrace({
      turnId: 'turn_small',
      status: 'completed',
      startedAt: 1000,
      finishedAt: 2000,
      steps: [makeStep(1, 1)],
    });
    const compacted = compactTraceForStorage(trace);
    expect(compacted.truncated).toBeUndefined();
    expect(compacted.steps).toHaveLength(1);
    expect(compacted.summary.toolCallCount).toBe(1);
    expect(Buffer.byteLength(JSON.stringify(compacted), 'utf8')).toBeLessThan(64 * 1024);
  });

  it('carries per-turn token usage through compaction', () => {
    // Token cost is reported per delivery, so the counter has to survive the
    // storage budget trimming that rewrites `summary` and clips step details.
    const trace = buildTurnTrace({
      turnId: 'turn_usage',
      status: 'completed',
      startedAt: 1000,
      finishedAt: 2000,
      usage: { inputTokens: 273973, outputTokens: 13241 },
      steps: [makeStep(1, 1)],
    });
    expect(trace.usage).toEqual({ inputTokens: 273973, outputTokens: 13241 });
    expect(compactTraceForStorage(trace).usage).toEqual({ inputTokens: 273973, outputTokens: 13241 });
  });

  it('omits usage when the caller has no measurement', () => {
    const trace = buildTurnTrace({
      turnId: 'turn_no_usage',
      status: 'completed',
      startedAt: 1000,
      finishedAt: 2000,
      steps: [makeStep(1, 1)],
    });
    expect(trace.usage).toBeUndefined();
  });

  it('clips an oversized trace to the 64 KB budget while keeping the full index', () => {
    const steps = Array.from({ length: 20 }, (_, i) => makeStep(i + 1, 8));
    const trace = buildTurnTrace({
      turnId: 'turn_big',
      status: 'completed',
      startedAt: 1000,
      finishedAt: 9000,
      steps,
    });
    expect(Buffer.byteLength(JSON.stringify(trace), 'utf8')).toBeGreaterThan(64 * 1024);

    const compacted = compactTraceForStorage(trace);
    expect(compacted.truncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(compacted), 'utf8')).toBeLessThanOrEqual(64 * 1024);

    // The "what did it do" index must survive verbatim: steps, tools, files.
    expect(compacted.steps).toHaveLength(20);
    expect(compacted.summary.toolCallCount).toBe(160);
    expect(compacted.summary.stepCount).toBe(20);
    expect(compacted.steps[0].toolCalls[0].presentation.title).toBe('编辑项目文件');
    expect(compacted.steps[0].toolCalls[0].presentation.files?.[0].path).toBe('app/src/file_1_0.vue');
    expect(compacted.steps[19].toolCalls[7].presentation.target).toBe('app/src/file_20_7.vue');
  });
});

describe('buildTurnTraceSummary', () => {
  it('counts steps, tools, errors, thinking chars and touched files', () => {
    const trace: TurnExecutionTrace = buildTurnTrace({
      turnId: 'turn_sum',
      status: 'completed',
      startedAt: 0,
      finishedAt: 10,
      steps: [
        {
          step: 1,
          thinking: '思考',
          toolCalls: [
            {
              id: 'c1',
              step: 1,
              toolName: 'loomcraft_miniprogram',
              status: 'success',
              startedAt: 1,
              presentation: {
                category: 'read',
                title: '读取项目文件',
                files: [{ path: 'app/a.vue', op: 'read' }],
              },
            },
            {
              id: 'c2',
              step: 1,
              toolName: 'loomcraft_miniprogram',
              status: 'error',
              isError: true,
              startedAt: 1,
              presentation: {
                category: 'edit',
                title: '编辑项目文件',
                files: [{ path: 'app/a.vue', op: 'edit' }],
              },
            },
          ],
        },
      ],
    });

    expect(trace.summary).toEqual({
      stepCount: 1,
      toolCallCount: 2,
      errorCount: 1,
      thinkingChars: 2,
      filesRead: 1,
      filesWritten: 1,
    });
    expect(buildTurnTraceSummary([])).toMatchObject({ stepCount: 0, toolCallCount: 0 });
  });
});
