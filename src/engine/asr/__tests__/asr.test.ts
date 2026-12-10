import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * `transcribe_audio` replaces the legacy shell-based `speech-to-text` skill.
 * The legacy path shelled out to `python3 scripts/transcribe.py`, which this
 * platform never allows; here the server owns the invocation and the model only
 * names a file it can already reach.
 *
 * These cases pin: backend selection (remote → local fallback), the exact argv
 * handed to the on-box whisper CLI, the "model not downloaded" fast-fail, and
 * the tool's path sandbox + error mapping.
 */

const { execFileMock } = vi.hoisted(() => ({ execFileMock: vi.fn() }));
vi.mock('node:child_process', () => ({ execFile: execFileMock }));

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-asr-'));
const cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-asr-cache-'));
const mockFilesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-asr-files-'));
const modelDir = path.join(cacheRoot, 'whisper');
fs.mkdirSync(modelDir, { recursive: true });
fs.writeFileSync(path.join(modelDir, 'base.pt'), 'stub');

vi.mock('../../../media/fileStorage.js', () => ({
  getFilePath: (fileId: string, accountId: string) => path.join(mockFilesDir, accountId, fileId),
}));

const TOUCHED_ENV = [
  'LOOMCRAFT_DATA_DIR',
  'XDG_CACHE_HOME',
  'LOOMCRAFT_ASR_BASE_URL',
  'LOOMCRAFT_ASR_API_KEY',
  'LOOMCRAFT_ASR_MODEL',
  'LOOMCRAFT_ASR_LOCAL_BIN',
  'LOOMCRAFT_ASR_LOCAL_MODEL',
];
const previousEnv: Record<string, string | undefined> = {};
for (const key of TOUCHED_ENV) previousEnv[key] = process.env[key];

process.env.LOOMCRAFT_DATA_DIR = dataRoot;
process.env.XDG_CACHE_HOME = cacheRoot;
process.env.LOOMCRAFT_ASR_LOCAL_BIN = '/bin/echo';
process.env.LOOMCRAFT_ASR_LOCAL_MODEL = 'base';
delete process.env.LOOMCRAFT_ASR_BASE_URL;
delete process.env.LOOMCRAFT_ASR_API_KEY;

const { transcribeAudio, isAsrConfigured, isAsrRemoteConfigured } = await import('../transcriber.js');
const { createAsrTool } = await import('../../tools/asr-tool.js');

const workspaceDir = path.join(dataRoot, 'workspaces', 'milo');
const accountFiles = path.join(dataRoot, 'files', 'chatclaw_test');
fs.mkdirSync(workspaceDir, { recursive: true });
fs.mkdirSync(accountFiles, { recursive: true });

/** A file that looks like audio and is big enough to be plausible. */
function writeAudio(dir: string, name: string): string {
  const target = path.join(dir, name);
  fs.writeFileSync(target, Buffer.alloc(4096, 0x30));
  return target;
}

/** Fake whisper: writes the transcript where the real CLI would put it. */
function stubLocalWhisper(transcript: string) {
  execFileMock.mockImplementation((_bin: string, args: string[], _opts: unknown, cb: Function) => {
    const outIndex = args.indexOf('--output_dir');
    const outDir = outIndex >= 0 ? args[outIndex + 1] : '';
    const input = args[0];
    if (outDir) {
      const stem = path.basename(input, path.extname(input));
      fs.writeFileSync(path.join(outDir, `${stem}.txt`), transcript);
    }
    cb(null, '', '');
  });
}

function makeCtx(accountId = 'chatclaw_test') {
  return {
    turnId: 'turn-1',
    step: 1,
    accountId,
    username: 'tester',
    agentId: 'milo',
    isSuperAdmin: false,
    permissions: new Set(['agent:chat']),
    workspaceDir,
    signal: new AbortController().signal,
  };
}

beforeEach(() => {
  execFileMock.mockReset();
  delete process.env.LOOMCRAFT_ASR_BASE_URL;
  delete process.env.LOOMCRAFT_ASR_API_KEY;
  process.env.LOOMCRAFT_ASR_LOCAL_BIN = '/bin/echo';
  process.env.LOOMCRAFT_ASR_LOCAL_MODEL = 'base';
});

afterAll(() => {
  for (const key of TOUCHED_ENV) {
    const value = previousEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('backend selection', () => {
  it('advertises the on-box backend when a whisper binary and model exist', () => {
    expect(isAsrConfigured()).toBe(true);
    expect(isAsrRemoteConfigured()).toBe(false);
  });

  it('uses the local model and passes a fixed argv', async () => {
    stubLocalWhisper('你好，我是温暖少女。');
    const target = writeAudio(accountFiles, 'voice.mp3');

    const result = await transcribeAudio({ filePath: target, language: 'zh', prompt: '织机智造' });

    expect(result.ok).toBe(true);
    expect(result.mode).toBe('local');
    expect(result.text).toBe('你好，我是温暖少女。');
    const [bin, args] = execFileMock.mock.calls[0];
    expect(bin).toBe('/bin/echo');
    expect(args[0]).toBe(target);
    expect(args).toContain('--model');
    expect(args[args.indexOf('--model') + 1]).toBe('base');
    expect(args[args.indexOf('--language') + 1]).toBe('zh');
    expect(args[args.indexOf('--initial_prompt') + 1]).toBe('织机智造');
    expect(args).toContain('--condition_on_previous_text');
    expect(args[args.indexOf('--output_format') + 1]).toBe('txt');
  });

  it('omits --language when the caller asks for auto detection', async () => {
    stubLocalWhisper('hello');
    const target = writeAudio(accountFiles, 'auto.mp3');

    await transcribeAudio({ filePath: target, language: 'auto' });

    const args = execFileMock.mock.calls[0][1] as string[];
    expect(args).not.toContain('--language');
  });

  it('prefers the remote endpoint and never spawns whisper when it succeeds', async () => {
    process.env.LOOMCRAFT_ASR_BASE_URL = 'https://asr.example.com/v1';
    process.env.LOOMCRAFT_ASR_API_KEY = 'k-test';
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ text: '远端结果' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const target = writeAudio(accountFiles, 'remote.mp3');

    const result = await transcribeAudio({ filePath: target });

    expect(result.ok).toBe(true);
    expect(result.mode).toBe('whisper');
    expect(result.text).toBe('远端结果');
    expect(execFileMock).not.toHaveBeenCalled();
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://asr.example.com/v1/audio/transcriptions');
    vi.unstubAllGlobals();
  });

  it('falls back to the local model when the remote endpoint fails', async () => {
    process.env.LOOMCRAFT_ASR_BASE_URL = 'https://asr.example.com/v1';
    process.env.LOOMCRAFT_ASR_API_KEY = 'k-expired';
    vi.stubGlobal('fetch', vi.fn(async () => new Response('quota', { status: 402 })));
    stubLocalWhisper('本地兜底结果');
    const target = writeAudio(accountFiles, 'fallback.mp3');

    const result = await transcribeAudio({ filePath: target });

    expect(result.ok).toBe(true);
    expect(result.mode).toBe('local');
    expect(result.text).toBe('本地兜底结果');
    expect(execFileMock).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it('does not download a missing model mid-call — it fails fast with a hint', async () => {
    process.env.LOOMCRAFT_ASR_LOCAL_MODEL = 'tiny-not-downloaded';
    const target = writeAudio(accountFiles, 'missing-model.mp3');

    const result = await transcribeAudio({ filePath: target });

    expect(result.ok).toBe(false);
    expect(result.mode).toBe('failed');
    expect(result.guidance).toContain('whisper --model tiny-not-downloaded');
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it('surfaces the stderr tail when whisper exits non-zero', async () => {
    execFileMock.mockImplementation((_bin: string, _args: string[], _opts: unknown, cb: Function) => {
      const error = Object.assign(new Error('Command failed: whisper'), { code: 1 });
      cb(error, '', 'ffmpeg: could not decode audio');
    });
    const target = writeAudio(accountFiles, 'broken.mp3');

    const result = await transcribeAudio({ filePath: target });

    expect(result.ok).toBe(false);
    expect(result.mode).toBe('failed');
    expect(result.error).toContain('本地 whisper 执行失败');
    expect(result.guidance).toContain('could not decode audio');
  });

  it('reports unconfigured when the local backend is pinned off and no endpoint exists', async () => {
    process.env.LOOMCRAFT_ASR_LOCAL_BIN = 'none';
    const target = writeAudio(accountFiles, 'nope.mp3');

    const result = await transcribeAudio({ filePath: target });

    expect(result.ok).toBe(false);
    expect(result.mode).toBe('unconfigured');
    expect(result.fallback).toBe('multimodal');
    expect(result.guidance).toContain('LOOMCRAFT_ASR_BASE_URL');
    expect(execFileMock).not.toHaveBeenCalled();
  });
});

describe('transcribe_audio tool', () => {
  const tool = createAsrTool();

  it('is registered under the expected name with a sandboxed path arg', () => {
    expect(tool.name).toBe('transcribe_audio');
    expect(tool.pathArgs).toEqual(['path']);
    expect(tool.concurrency).toBe('serial');
    expect(tool.resolvePathRoots?.({}, makeCtx())).toEqual(
      expect.arrayContaining([accountFiles, path.join(dataRoot, 'voices', 'chatclaw_test'), workspaceDir]),
    );
  });

  it('requires one of file_id / path', async () => {
    const result = await tool.execute({}, makeCtx());
    expect(result.ok).toBe(false);
    expect(result.code).toBe('ASR_INPUT_REQUIRED');
  });

  it('rejects a file_id that tries to escape the account storage', async () => {
    const result = await tool.execute({ file_id: '../../etc/passwd.mp3' }, makeCtx());
    expect(result.ok).toBe(false);
    expect(result.code).toBe('PATH_DENIED');
  });

  it('rejects an absolute path outside the caller’s roots', async () => {
    const result = await tool.execute({ path: '/etc/hosts.mp3' }, makeCtx());
    expect(result.ok).toBe(false);
    expect(result.code).toBe('PATH_DENIED');
  });

  it('rejects non-audio extensions', async () => {
    const target = path.join(accountFiles, 'notes.txt');
    fs.writeFileSync(target, 'hello');
    const result = await tool.execute({ path: target }, makeCtx());
    expect(result.ok).toBe(false);
    expect(result.code).toBe('UNSUPPORTED_AUDIO');
  });

  it('transcribes a voice note in the workspace and returns text', async () => {
    stubLocalWhisper('会议改到明天下午三点。');
    const target = writeAudio(workspaceDir, 'memo.ogg');

    const result = await tool.execute({ path: target, language: 'zh' }, makeCtx());

    expect(result.ok).toBe(true);
    const data = result.data as { text: string; mode: string; source: string };
    expect(data.text).toBe('会议改到明天下午三点。');
    expect(data.mode).toBe('local');
    expect(data.source).toBe(target);
  });

  it('resolves a file_id inside the caller’s own storage', async () => {
    stubLocalWhisper('来自文件存储。');
    const ownedDir = path.join(mockFilesDir, 'chatclaw_test');
    fs.mkdirSync(ownedDir, { recursive: true });
    const target = writeAudio(ownedDir, 'uploaded.m4a');

    const result = await tool.execute({ file_id: 'uploaded.m4a' }, makeCtx());

    expect(result.ok).toBe(true);
    expect((result.data as { text: string }).text).toBe('来自文件存储。');
    expect(execFileMock.mock.calls[0][1][0]).toBe(target);
  });

  it('maps a missing audio file to ASR_FAILED', async () => {
    const result = await tool.execute({ file_id: 'missing.mp3' }, makeCtx());
    expect(result.ok).toBe(false);
    expect(result.code).toBe('ASR_FAILED');
  });
});
