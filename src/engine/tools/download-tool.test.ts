import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createDownloadFileTool, fetchAsset, isDownloadEnabled } from './download-tool.js';
import type { LocalFileInfo } from '../../media/fileStorage.js';
import type { ToolExecutionContext } from './types.js';

const PUBLIC_URL = 'https://198.51.100.7/assets/cover.png';
const PRIVATE_URL = 'https://169.254.169.254/latest/meta-data';

const tempDirs: string[] = [];

afterEach(() => {
  delete process.env.LOOMCRAFT_DOWNLOAD_ENABLED;
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function fakeWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-dl-'));
  tempDirs.push(dir);
  return dir;
}

/** Default sink is now the workspace, so even "happy path" tests need a temp dir. */
function fakeContext(workspaceDir = fakeWorkspace()): ToolExecutionContext {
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

interface FakeResponseConfig {
  status?: number;
  contentType?: string;
  body?: Uint8Array;
  contentLength?: number;
  location?: string;
  disposition?: string;
}

function response(config: FakeResponseConfig = {}): Response {
  const body = config.body ?? new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const headers: Record<string, string> = {
    'content-type': config.contentType ?? 'image/png',
  };
  if (config.contentLength !== undefined) headers['content-length'] = String(config.contentLength);
  if (config.location) headers.location = config.location;
  if (config.disposition) headers['content-disposition'] = config.disposition;
  const status = config.status ?? 200;
  // 30x must carry no body for the redirect branch.
  if (status >= 300 && status < 400) {
    return new Response(null, { status, headers });
  }
  return new Response(body, { status, headers });
}

function stubSaveFile() {
  const calls: Array<{ accountId: string; fileName: string; contentType: string; bytes: number }> = [];
  const impl = async (
    buffer: Buffer,
    accountId: string,
    fileName: string,
    contentType: string,
  ): Promise<LocalFileInfo> => {
    calls.push({ accountId, fileName, contentType, bytes: buffer.length });
    return {
      id: `file_${calls.length}.png`,
      fileName,
      fileUrl: `/files/download/${accountId}/file_${calls.length}.png`,
      fileSize: buffer.length,
      contentType,
      createdAt: Date.now(),
    };
  };
  return { impl, calls };
}

describe('download_file 下载与保存', () => {
  it('默认落工作区，不产生任何气泡', async () => {
    const workspace = fakeWorkspace();
    const saver = stubSaveFile();
    const tool = createDownloadFileTool({
      fetchImpl: async () => response({ contentType: 'image/png' }),
      saveFileImpl: saver.impl,
    });

    const result = await tool.execute({ url: PUBLIC_URL }, fakeContext(workspace));
    expect(result.ok).toBe(true);
    const data = result.data as Record<string, any>;
    expect(data.saved_to).toBe('workspace');
    expect(data.path).toBe(path.join(workspace, 'downloads/cover.png'));
    // 同一次下载给出两种写法：绝对路径给人看，相对路径直接喂给 import_file
    expect(data.relative_path).toBe('downloads/cover.png');
    expect(result.artifacts).toBeUndefined();
    // Downloading must not touch account storage: that is the "send" decision.
    expect(saver.calls).toHaveLength(0);
  });

  it('target=storage 时图片作为图片气泡返回', async () => {
    const saver = stubSaveFile();
    const tool = createDownloadFileTool({
      fetchImpl: async () => response({ contentType: 'image/png' }),
      saveFileImpl: saver.impl,
    });

    const result = await tool.execute({ url: PUBLIC_URL, target: 'storage' }, fakeContext());
    expect(result.ok).toBe(true);
    const data = result.data as Record<string, any>;
    expect(data.saved_to).toBe('storage');
    expect(data.content_type).toBe('image/png');
    expect(data.bytes).toBe(4);
    expect(data.file_name).toBe('cover.png');
    expect(saver.calls[0].accountId).toBe('acc_1');

    expect(result.artifacts).toHaveLength(1);
    expect(result.artifacts?.[0].type).toBe('image');
  });

  it('target=storage 时非图片文件不产生气泡，只返回 file_id', async () => {
    const saver = stubSaveFile();
    const tool = createDownloadFileTool({
      fetchImpl: async () =>
        response({ contentType: 'application/pdf', body: new Uint8Array([0x25, 0x50, 0x44, 0x46]) }),
      saveFileImpl: saver.impl,
    });

    const result = await tool.execute({ url: PUBLIC_URL, target: 'storage' }, fakeContext());
    expect(result.ok).toBe(true);
    expect(result.artifacts).toBeUndefined();
    expect((result.data as Record<string, any>).file_id).toBeDefined();
  });

  it('优先使用响应头里的文件名并做字符清洗', async () => {
    const saver = stubSaveFile();
    const tool = createDownloadFileTool({
      fetchImpl: async () =>
        response({
          contentType: 'image/webp',
          disposition: 'attachment; filename="a b:c*d.webp"',
        }),
      saveFileImpl: saver.impl,
    });

    await tool.execute({ url: PUBLIC_URL, target: 'storage' }, fakeContext());
    expect(saver.calls[0].fileName).toBe('a b_c_d.webp');
  });

  it('URL 没有扩展名时按 content-type 补齐', async () => {
    const saver = stubSaveFile();
    const tool = createDownloadFileTool({
      fetchImpl: async () => response({ contentType: 'image/webp' }),
      saveFileImpl: saver.impl,
    });

    await tool.execute({ url: 'https://198.51.100.7/image?id=42', target: 'storage' }, fakeContext());
    expect(saver.calls[0].fileName).toBe('image.webp');
  });

  it('workspace 模式写入指定相对路径', async () => {
    const workspace = fakeWorkspace();
    const tool = createDownloadFileTool({
      fetchImpl: async () => response({ contentType: 'image/png' }),
    });

    const result = await tool.execute(
      { url: PUBLIC_URL, target: 'workspace', path: 'assets/img/cover.png' },
      fakeContext(workspace),
    );
    expect(result.ok).toBe(true);
    const target = path.join(workspace, 'assets/img/cover.png');
    expect(fs.existsSync(target)).toBe(true);
    expect(fs.readFileSync(target).length).toBe(4);
  });

  it('workspace 模式省略 path 时落在 downloads/<文件名>', async () => {
    const workspace = fakeWorkspace();
    const tool = createDownloadFileTool({
      fetchImpl: async () => response({ contentType: 'image/png' }),
    });

    await tool.execute({ url: PUBLIC_URL, target: 'workspace' }, fakeContext(workspace));
    expect(fs.existsSync(path.join(workspace, 'downloads/cover.png'))).toBe(true);
  });
});

describe('download_file 安全边界', () => {
  it('拒绝私网直链且不发请求', async () => {
    let called = 0;
    const tool = createDownloadFileTool({
      fetchImpl: async () => {
        called += 1;
        return response();
      },
      saveFileImpl: stubSaveFile().impl,
    });

    const result = await tool.execute({ url: PRIVATE_URL }, fakeContext());
    expect(result.ok).toBe(false);
    expect(result.code).toBe('BLOCKED_PRIVATE_ADDRESS');
    expect(called).toBe(0);
  });

  it('重定向到私网地址时终止', async () => {
    const tool = createDownloadFileTool({
      fetchImpl: async () => response({ status: 302, location: PRIVATE_URL }),
      saveFileImpl: stubSaveFile().impl,
    });

    const result = await tool.execute({ url: PUBLIC_URL }, fakeContext());
    expect(result.ok).toBe(false);
    expect(result.code).toBe('BLOCKED_PRIVATE_ADDRESS');
  });

  it('跳数超过上限时报 TOO_MANY_REDIRECTS', async () => {
    let hop = 0;
    const tool = createDownloadFileTool({
      fetchImpl: async () => {
        hop += 1;
        return response({ status: 302, location: `https://198.51.100.7/hop${hop}` });
      },
      saveFileImpl: stubSaveFile().impl,
    });

    const result = await tool.execute({ url: PUBLIC_URL }, fakeContext());
    expect(result.ok).toBe(false);
    expect(result.code).toBe('TOO_MANY_REDIRECTS');
  });

  it('重定向到公网地址时正常跟随', async () => {
    let call = 0;
    const saver = stubSaveFile();
    const tool = createDownloadFileTool({
      fetchImpl: async () => {
        call += 1;
        if (call === 1) return response({ status: 302, location: 'https://198.51.100.9/final.png' });
        return response({ contentType: 'image/png' });
      },
      saveFileImpl: saver.impl,
    });

    const result = await tool.execute({ url: PUBLIC_URL }, fakeContext());
    expect(result.ok).toBe(true);
    expect((result.data as Record<string, any>).source_url).toBe('https://198.51.100.9/final.png');
  });

  it('拒绝 HTML 与 SVG，避免把脚本存成可渲染资源', async () => {
    for (const contentType of ['text/html', 'image/svg+xml']) {
      const tool = createDownloadFileTool({
        fetchImpl: async () => response({ contentType }),
        saveFileImpl: stubSaveFile().impl,
      });
      const result = await tool.execute({ url: PUBLIC_URL }, fakeContext());
      expect(result.ok).toBe(false);
      expect(result.code).toBe('UNSUPPORTED_CONTENT');
    }
  });

  it('超过体积上限时报 TOO_LARGE', async () => {
    const tool = createDownloadFileTool({
      fetchImpl: async () =>
        response({ contentType: 'image/png', contentLength: 64 * 1024 * 1024 }),
      saveFileImpl: stubSaveFile().impl,
    });

    const result = await tool.execute({ url: PUBLIC_URL }, fakeContext());
    expect(result.ok).toBe(false);
    expect(result.code).toBe('TOO_LARGE');
  });

  it('workspace 路径越界被拒绝', async () => {
    const workspace = fakeWorkspace();
    const tool = createDownloadFileTool({
      fetchImpl: async () => response({ contentType: 'image/png' }),
    });

    const result = await tool.execute(
      { url: PUBLIC_URL, target: 'workspace', path: '../../escape.png' },
      fakeContext(workspace),
    );
    expect(result.ok).toBe(false);
    expect(result.code).toBe('WRITE_DENIED');
    expect(fs.existsSync(path.join(workspace, '../../escape.png'))).toBe(false);
  });

  it('非 2xx 返回 DOWNLOAD_HTTP_STATUS', async () => {
    const tool = createDownloadFileTool({
      fetchImpl: async () => response({ status: 404, contentType: 'text/plain' }),
      saveFileImpl: stubSaveFile().impl,
    });

    const result = await tool.execute({ url: PUBLIC_URL }, fakeContext());
    expect(result.ok).toBe(false);
    expect(result.code).toBe('DOWNLOAD_HTTP_STATUS');
  });
});

describe('download_file 配置与底层', () => {
  it('LOOMCRAFT_DOWNLOAD_ENABLED=false 时关闭', () => {
    process.env.LOOMCRAFT_DOWNLOAD_ENABLED = 'false';
    expect(isDownloadEnabled()).toBe(false);
    process.env.LOOMCRAFT_DOWNLOAD_ENABLED = 'true';
    expect(isDownloadEnabled()).toBe(true);
  });

  it('fetchAsset 返回实际字节与最终地址', async () => {
    const asset = await fetchAsset(PUBLIC_URL, {
      fetchImpl: async () => response({ contentType: 'image/gif', body: new Uint8Array([1, 2, 3]) }),
    });
    expect(asset.buffer.length).toBe(3);
    expect(asset.contentType).toBe('image/gif');
    expect(asset.finalUrl).toBe(PUBLIC_URL);
  });

  it('连接抖动时重试一次并成功', async () => {
    let calls = 0;
    const tool = createDownloadFileTool({
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) {
          throw Object.assign(new TypeError('fetch failed'), {
            cause: { code: 'UND_ERR_CONNECT_TIMEOUT' },
          });
        }
        return response({ contentType: 'image/png' });
      },
      saveFileImpl: stubSaveFile().impl,
    });

    const result = await tool.execute({ url: PUBLIC_URL }, fakeContext());
    expect(result.ok).toBe(true);
    expect(calls).toBe(2);
  });

  it('确定性错误（404）不重试', async () => {
    let calls = 0;
    const tool = createDownloadFileTool({
      fetchImpl: async () => {
        calls += 1;
        return response({ status: 404 });
      },
      saveFileImpl: stubSaveFile().impl,
    });

    const result = await tool.execute({ url: PUBLIC_URL }, fakeContext());
    expect(result.ok).toBe(false);
    expect(calls).toBe(1);
  });
});
