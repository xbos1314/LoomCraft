import fs from 'node:fs';
import path from 'node:path';
import { getAsrConfig, getAsrLocalConfig } from '../../config/env.js';
import { logger } from '../../util/logger.js';
import { transcribeWithLocalWhisper } from './whisper-local.js';

/**
 * Speech-to-text (decision D6), two backends behind one entry point:
 *
 *   1. `whisper` — a remote OpenAI Whisper compatible endpoint
 *      (`LOOMCRAFT_ASR_BASE_URL` + `LOOMCRAFT_ASR_API_KEY`), tried first;
 *   2. `local` — the on-box `whisper` CLI, used when no endpoint is configured
 *      or when the endpoint fails (expired key, quota, 5xx).
 *
 * When neither is usable the caller gets `mode: 'unconfigured'` plus a hint and
 * may fall back to sending the audio part to a multimodal model.
 */

export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 60_000;

export type AsrMode = 'whisper' | 'local' | 'unconfigured' | 'failed';

export interface TranscribeInput {
  filePath: string;
  mimeType?: string;
  language?: string;
  /** Optional hint for the local model (names, jargon). */
  prompt?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface TranscribeResult {
  ok: boolean;
  mode: AsrMode;
  text?: string;
  model?: string;
  durationMs?: number;
  /** What the caller should do next when `ok === false`. */
  fallback: 'multimodal' | null;
  error?: string;
  guidance?: string;
}

const MIME_BY_EXT: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.webm': 'audio/webm',
  '.flac': 'audio/flac',
  '.mp4': 'audio/mp4',
  '.amr': 'audio/amr',
  '.silk': 'audio/silk',
};

export function guessAudioMimeType(filePath: string): string {
  return MIME_BY_EXT[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

export function isSupportedAudioFile(filePath: string): boolean {
  return path.extname(filePath).toLowerCase() in MIME_BY_EXT;
}

const CONFIG_GUIDANCE =
  '未配置语音转写服务：请在 .env 中设置 LOOMCRAFT_ASR_BASE_URL / LOOMCRAFT_ASR_API_KEY / LOOMCRAFT_ASR_MODEL' +
  '（OpenAI Whisper 兼容端点），或安装本地 whisper（`pip3 install --user openai-whisper`），' +
  '或切换到支持音频输入的多模态模型后重试。';

/** True when a remote Whisper-compatible endpoint is configured. */
export function isAsrRemoteConfigured(): boolean {
  return getAsrConfig().enabled;
}

/** True when at least one backend (remote or on-box) can transcribe. */
export function isAsrConfigured(): boolean {
  return getAsrConfig().enabled || getAsrLocalConfig().enabled;
}

function unconfigured(): TranscribeResult {
  return { ok: false, mode: 'unconfigured', fallback: 'multimodal', guidance: CONFIG_GUIDANCE };
}

interface AudioFile {
  filePath: string;
  size: number;
}

function inspectAudio(filePath: string): { ok: true; file: AudioFile } | { ok: false; result: TranscribeResult } {
  const trimmed = String(filePath || '').trim();
  if (!trimmed) {
    return { ok: false, result: { ok: false, mode: 'failed', fallback: 'multimodal', error: '语音文件路径为空' } };
  }
  try {
    const stat = fs.statSync(trimmed);
    if (!stat.isFile()) {
      return { ok: false, result: { ok: false, mode: 'failed', fallback: 'multimodal', error: '语音文件不存在' } };
    }
    if (stat.size > MAX_AUDIO_BYTES) {
      return {
        ok: false,
        result: { ok: false, mode: 'failed', fallback: 'multimodal', error: '语音文件超过 25MB，无法转写' },
      };
    }
    return { ok: true, file: { filePath: trimmed, size: stat.size } };
  } catch (err) {
    return {
      ok: false,
      result: {
        ok: false,
        mode: 'failed',
        fallback: 'multimodal',
        error: `读取语音文件失败：${err instanceof Error ? err.message : String(err)}`,
      },
    };
  }
}

async function transcribeRemote(file: AudioFile, input: TranscribeInput): Promise<TranscribeResult> {
  const config = getAsrConfig();
  const startedAt = Date.now();
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  input.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const buffer = fs.readFileSync(file.filePath);
    const form = new FormData();
    form.append('model', config.model);
    if (input.language) form.append('language', input.language);
    form.append(
      'file',
      new Blob([new Uint8Array(buffer)], { type: input.mimeType || guessAudioMimeType(file.filePath) }),
      path.basename(file.filePath),
    );

    const response = await fetch(`${config.baseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.apiKey}` },
      body: form,
      signal: controller.signal,
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 300);
      logger.warn(`ASR request failed: HTTP ${response.status} ${detail}`);
      return {
        ok: false,
        mode: 'failed',
        fallback: 'multimodal',
        model: config.model,
        durationMs: Date.now() - startedAt,
        error: `语音转写服务返回 HTTP ${response.status}`,
        guidance: '可改用支持音频输入的多模态模型识别该语音。',
      };
    }
    const payload = (await response.json().catch(() => null)) as { text?: string } | null;
    const text = String(payload?.text ?? '').trim();
    if (!text) {
      return {
        ok: false,
        mode: 'failed',
        fallback: 'multimodal',
        model: config.model,
        durationMs: Date.now() - startedAt,
        error: '语音转写服务未返回文本',
      };
    }
    return {
      ok: true,
      mode: 'whisper',
      text,
      model: config.model,
      durationMs: Date.now() - startedAt,
      fallback: null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn(`ASR request error: ${message}`);
    return {
      ok: false,
      mode: 'failed',
      fallback: 'multimodal',
      model: config.model,
      durationMs: Date.now() - startedAt,
      error: `语音转写请求失败：${message}`,
      guidance: '可改用支持音频输入的多模态模型识别该语音。',
    };
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener('abort', onAbort);
  }
}

async function transcribeLocal(file: AudioFile, input: TranscribeInput): Promise<TranscribeResult> {
  const result = await transcribeWithLocalWhisper({
    filePath: file.filePath,
    language: input.language,
    prompt: input.prompt,
    timeoutMs: input.timeoutMs,
    signal: input.signal,
  });
  if (!result.ok) {
    return {
      ok: false,
      mode: 'failed',
      fallback: 'multimodal',
      model: result.model,
      durationMs: result.durationMs,
      error: result.error,
      guidance: result.guidance,
    };
  }
  return {
    ok: true,
    mode: 'local',
    text: result.text,
    model: result.model,
    durationMs: result.durationMs,
    fallback: null,
  };
}

export async function transcribeAudio(input: TranscribeInput): Promise<TranscribeResult> {
  const remote = getAsrConfig();
  const local = getAsrLocalConfig();
  if (!remote.enabled && !local.enabled) return unconfigured();

  const inspected = inspectAudio(input.filePath);
  if (!inspected.ok) return inspected.result;
  const file = inspected.file;

  if (!remote.enabled) return transcribeLocal(file, input);

  const remoteResult = await transcribeRemote(file, input);
  if (remoteResult.ok || !local.enabled) return remoteResult;

  logger.warn('remote ASR unavailable, retrying with the local whisper model');
  const localResult = await transcribeLocal(file, input);
  if (localResult.ok) return localResult;
  return {
    ...remoteResult,
    error: `${remoteResult.error ?? '远端转写失败'}；本地转写同样失败：${localResult.error ?? '未知错误'}`,
    guidance: localResult.guidance || remoteResult.guidance,
  };
}
