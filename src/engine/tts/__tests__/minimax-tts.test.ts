import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * `tts_synthesize` replaces the legacy shell-based `minimax-tts` skill: the call
 * happens in-process, so the API key never reaches a shell and the only write
 * target is the caller's file storage. These cases pin the wire contract with
 * MiniMax (`/v1/t2a_v2`: hex audio in JSON, HTTP 402 / code 2056 = quota) and the
 * tool's error mapping.
 */

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-tts-'));
const TOUCHED_ENV = [
  'LOOMCRAFT_DATA_DIR',
  'LOOMCRAFT_TTS_API_KEY',
  'LOOMCRAFT_TTS_PAYG_API_KEY',
  'LOOMCRAFT_TTS_MODEL',
  'LOOMCRAFT_TTS_VOICE',
  'LOOMCRAFT_TTS_BASE_URL',
  'MINIMAX_API_KEY',
  'MINIMAX_PAYG_API_KEY',
];
const previousEnv: Record<string, string | undefined> = {};
for (const key of TOUCHED_ENV) {
  previousEnv[key] = process.env[key];
}
process.env.LOOMCRAFT_DATA_DIR = dataRoot;
for (const key of ['MINIMAX_API_KEY', 'MINIMAX_PAYG_API_KEY']) {
  delete process.env[key];
}

// A tiny but > MIN_AUDIO_BYTES payload so the "invalid audio" guard does not trip.
const AUDIO_HEX = 'ff'.repeat(2048);

interface FetchCall {
  url: string;
  init: { headers: Record<string, string>; body: string };
}

let calls: FetchCall[] = [];
let queued: Array<() => Response> = [];

function stubFetch() {
  vi.stubGlobal('fetch', async (url: string | URL, init: any) => {
    calls.push({ url: String(url), init: { headers: init.headers, body: String(init.body) } });
    const next = queued.shift();
    if (!next) throw new Error('no queued response');
    return next();
  });
}

function jsonResponse(payload: unknown, status = 200) {
  return () =>
    new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
}

let tts: typeof import('../minimax-tts.js');
let ttsTool: typeof import('../../tools/tts-tool.js');

beforeAll(async () => {
  tts = await import('../minimax-tts.js');
  ttsTool = await import('../../tools/tts-tool.js');
  stubFetch();
});

afterAll(() => {
  vi.unstubAllGlobals();
  for (const key of TOUCHED_ENV) {
    if (previousEnv[key] === undefined) delete process.env[key];
    else process.env[key] = previousEnv[key];
  }
  fs.rmSync(dataRoot, { recursive: true, force: true });
});

function configureTts(): void {
  process.env.LOOMCRAFT_TTS_API_KEY = 'sk-primary';
  delete process.env.LOOMCRAFT_TTS_PAYG_API_KEY;
}

function context(accountId = 'chatclaw_tts_test') {
  return {
    turnId: 'turn_1',
    step: 1,
    accountId,
    username: 'tester',
    agentId: 'milo',
    isSuperAdmin: false,
    permissions: new Set(['agent:chat']),
    workspaceDir: path.join(dataRoot, 'workspaces', 'milo'),
    signal: new AbortController().signal,
  };
}

describe('synthesizeSpeech', () => {
  it('requires a configured key', async () => {
    delete process.env.LOOMCRAFT_TTS_API_KEY;
    await expect(tts.synthesizeSpeech({ text: '你好' })).rejects.toMatchObject({ code: 'TTS_NOT_CONFIGURED' });
  });

  it('rejects empty and over-long text', async () => {
    configureTts();
    await expect(tts.synthesizeSpeech({ text: '   ' })).rejects.toMatchObject({ code: 'TTS_INVALID_ARGUMENT' });
    await expect(
      tts.synthesizeSpeech({ text: 'a'.repeat(tts.TTS_MAX_TEXT_LENGTH + 1) }),
    ).rejects.toMatchObject({ code: 'TTS_INVALID_ARGUMENT' });
  });

  it('decodes hex audio, sends the documented payload and defaults the voice', async () => {
    configureTts();
    calls = [];
    queued = [jsonResponse({ base_resp: { status_code: 0 }, data: { audio: AUDIO_HEX } })];

    const result = await tts.synthesizeSpeech({ text: '你好，织机智造' });

    expect(result.contentType).toBe('audio/mpeg');
    expect(result.format).toBe('mp3');
    expect(result.voiceId).toBe('Chinese (Mandarin)_Warm_Girl');
    expect(result.usedPaygKey).toBe(false);
    expect(result.buffer.length).toBe(2048);

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.minimaxi.com/v1/t2a_v2');
    expect(calls[0].init.headers.Authorization).toBe('Bearer sk-primary');
    const body = JSON.parse(calls[0].init.body);
    expect(body).toMatchObject({
      model: 'speech-2.8-hd',
      stream: false,
      voice_setting: { voice_id: 'Chinese (Mandarin)_Warm_Girl', speed: 1, pitch: 0, vol: 1 },
      audio_setting: { format: 'mp3', sample_rate: 32000, bitrate: 128000, channel: 1 },
    });
    expect(body.voice_setting.emotion).toBeUndefined();
  });

  it('retries with the pay-as-you-go key on HTTP 402', async () => {
    configureTts();
    process.env.LOOMCRAFT_TTS_PAYG_API_KEY = 'sk-payg';
    calls = [];
    queued = [
      () => new Response('quota', { status: 402 }),
      jsonResponse({ base_resp: { status_code: 0 }, data: { audio: AUDIO_HEX } }),
    ];

    const result = await tts.synthesizeSpeech({ text: '额度测试', emotion: 'happy' });

    expect(result.usedPaygKey).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[0].init.headers.Authorization).toBe('Bearer sk-primary');
    expect(calls[1].init.headers.Authorization).toBe('Bearer sk-payg');
    expect(JSON.parse(calls[1].init.body).voice_setting.emotion).toBe('happy');
  });

  it('reports quota exhaustion when no pay-as-you-go key exists', async () => {
    configureTts();
    calls = [];
    queued = [jsonResponse({ base_resp: { status_code: 2056, status_msg: 'quota' } })];
    await expect(tts.synthesizeSpeech({ text: '额度' })).rejects.toMatchObject({ code: 'TTS_QUOTA_EXCEEDED' });
  });

  it('surfaces upstream errors instead of writing a broken file', async () => {
    configureTts();
    calls = [];
    queued = [jsonResponse({ base_resp: { status_code: 1002, status_msg: 'rate limited' }, data: {} })];
    await expect(tts.synthesizeSpeech({ text: '上游报错' })).rejects.toMatchObject({ code: 'TTS_API_ERROR' });

    queued = [jsonResponse({ base_resp: { status_code: 0 }, data: { audio: 'ff' } })];
    await expect(tts.synthesizeSpeech({ text: '空音频' })).rejects.toMatchObject({ code: 'TTS_EMPTY_AUDIO' });
  });
});

describe('tts_synthesize tool', () => {
  it('is not injected when no key is configured', async () => {
    delete process.env.LOOMCRAFT_TTS_API_KEY;
    const { createBuiltinTools } = await import('../../tools/builtin-tools.js');
    const names = createBuiltinTools({ web: false, adminExec: false }).map((tool) => tool.name);
    expect(names).not.toContain('tts_synthesize');

    const result = await ttsTool.createTtsTool().execute({ text: '你好' } as any, context() as any);
    expect(result.ok).toBe(false);
    expect(result.code).toBe('TTS_NOT_CONFIGURED');
  });

  it('is injected once a key exists and stores audio under the caller account', async () => {
    configureTts();
    const { createBuiltinTools } = await import('../../tools/builtin-tools.js');
    const names = createBuiltinTools({ web: false, adminExec: false }).map((tool) => tool.name);
    expect(names).toContain('tts_synthesize');

    calls = [];
    queued = [jsonResponse({ base_resp: { status_code: 0 }, data: { audio: AUDIO_HEX } })];
    const result = await ttsTool.createTtsTool().execute(
      { text: '测试一段语音', file_name: 'greeting.mp3' } as any,
      context() as any,
    );

    expect(result.ok).toBe(true);
    const data = result.data as Record<string, unknown>;
    expect(String(data.path)).toContain(path.join(dataRoot, 'files', 'chatclaw_tts_test'));
    expect(fs.existsSync(String(data.path))).toBe(true);
    expect(fs.statSync(String(data.path)).size).toBe(2048);
    expect(String(data.url)).toContain('/files/download/chatclaw_tts_test/');
    expect(data.format).toBe('mp3');
    // The chat UI only renders an <audio> bubble for an *absolute local path*
    // inside a Markdown link; a /files/download/ URL would 401 on click.
    expect(String(data.markdown)).toBe(`[🔊 点此播放语音](${String(data.path)})`);
    expect(String(data.hint)).toContain('语音条');
    expect(String(data.hint)).toContain('401');
    // The turn loop turns this into a dedicated `content_type: "audio"` message.
    expect(result.artifacts).toMatchObject([
      { type: 'audio', fileName: 'greeting.mp3', filePath: String(data.path) },
    ]);
    // ffprobe runs against a fake payload here, so the duration is best-effort.
    expect(result.artifacts?.[0]?.durationMs === undefined || Number.isFinite(result.artifacts[0].durationMs)).toBe(true);
  });
});
