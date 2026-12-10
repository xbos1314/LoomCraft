import { getTtsConfig } from '../../config/env.js';

/**
 * MiniMax synchronous text-to-speech (`/v1/t2a_v2`).
 *
 * The endpoint answers with hex-encoded audio inside JSON (or raw binary when the
 * gateway streams), so both shapes are normalised into one `Buffer` here. Quota
 * exhaustion (HTTP 402 or `base_resp.status_code = 2056`) is retried once with the
 * optional pay-as-you-go key, mirroring the behaviour users already rely on.
 */

export const TTS_EMOTIONS = [
  'happy',
  'sad',
  'angry',
  'fearful',
  'disgusted',
  'surprised',
  'calm',
  'fluent',
  'whisper',
] as const;

export const TTS_FORMATS = ['mp3', 'wav'] as const;
export const TTS_SAMPLE_RATES = [8000, 16000, 22050, 24000, 32000, 44100] as const;
export const TTS_BITRATES = [32000, 64000, 128000, 256000] as const;

/** Sync API ceiling is 10k characters; we stop well short to bound latency/cost. */
export const TTS_MAX_TEXT_LENGTH = 5000;

export type TtsEmotion = (typeof TTS_EMOTIONS)[number];
export type TtsFormat = (typeof TTS_FORMATS)[number];

export interface TtsSynthesisRequest {
  text: string;
  voiceId?: string;
  speed?: number;
  pitch?: number;
  vol?: number;
  emotion?: string;
  format?: TtsFormat;
  sampleRate?: number;
  bitrate?: number;
}

export interface TtsSynthesisResult {
  buffer: Buffer;
  contentType: string;
  format: TtsFormat;
  voiceId: string;
  model: string;
  usedPaygKey: boolean;
}

export type TtsErrorCode =
  | 'TTS_NOT_CONFIGURED'
  | 'TTS_INVALID_ARGUMENT'
  | 'TTS_QUOTA_EXCEEDED'
  | 'TTS_API_ERROR'
  | 'TTS_EMPTY_AUDIO';

export class TtsError extends Error {
  constructor(
    message: string,
    readonly code: TtsErrorCode,
  ) {
    super(message);
    this.name = 'TtsError';
  }
}

interface MiniMaxResponse {
  base_resp?: { status_code?: number; status_msg?: string };
  data?: { audio?: string };
}

const REQUEST_TIMEOUT_MS = 90_000;
const MIN_AUDIO_BYTES = 1000;

export async function synthesizeSpeech(request: TtsSynthesisRequest): Promise<TtsSynthesisResult> {
  const config = getTtsConfig();
  if (!config.enabled) {
    throw new TtsError('语音合成未配置（缺少 LOOMCRAFT_TTS_API_KEY）', 'TTS_NOT_CONFIGURED');
  }

  const text = String(request.text ?? '').trim();
  if (text === '') {
    throw new TtsError('text 不能为空', 'TTS_INVALID_ARGUMENT');
  }
  if (text.length > TTS_MAX_TEXT_LENGTH) {
    throw new TtsError(`text 超过 ${TTS_MAX_TEXT_LENGTH} 字符上限（当前 ${text.length}）`, 'TTS_INVALID_ARGUMENT');
  }

  const voiceId = (request.voiceId || config.defaultVoice).trim();
  const format = (request.format || 'mp3') as TtsFormat;
  if (!TTS_FORMATS.includes(format)) {
    throw new TtsError(`format 仅支持 ${TTS_FORMATS.join('/')}`, 'TTS_INVALID_ARGUMENT');
  }
  const speed = clampNumber(request.speed, 0.5, 2, 1);
  const pitch = clampNumber(request.pitch, -12, 12, 0);
  const vol = clampNumber(request.vol, 0.1, 10, 1);
  const sampleRate = pickNumber(request.sampleRate, TTS_SAMPLE_RATES, 32000);
  const bitrate = pickNumber(request.bitrate, TTS_BITRATES, 128000);
  const emotion = request.emotion?.trim();
  if (emotion !== undefined && emotion !== '' && !TTS_EMOTIONS.includes(emotion as TtsEmotion)) {
    throw new TtsError(`emotion 仅支持 ${TTS_EMOTIONS.join('/')}`, 'TTS_INVALID_ARGUMENT');
  }

  const body = {
    model: config.model,
    text,
    stream: false,
    voice_setting: {
      voice_id: voiceId,
      speed,
      vol,
      pitch,
      ...(emotion ? { emotion } : {}),
    },
    audio_setting: {
      sample_rate: sampleRate,
      bitrate,
      format,
      channel: 1,
    },
  };

  const first = await postSynthesis(config.baseUrl, config.apiKey, body);
  if (first.quotaExceeded && config.paygApiKey && config.paygApiKey !== config.apiKey) {
    const retry = await postSynthesis(config.baseUrl, config.paygApiKey, body);
    if (retry.quotaExceeded) {
      throw new TtsError('语音合成额度已用尽（含按量计费通道）', 'TTS_QUOTA_EXCEEDED');
    }
    return toResult(retry, format, voiceId, config.model, true);
  }
  if (first.quotaExceeded) {
    throw new TtsError('语音合成额度已用尽，且未配置按量计费备用 Key', 'TTS_QUOTA_EXCEEDED');
  }
  return toResult(first, format, voiceId, config.model, false);
}

interface SynthesisAttempt {
  audio: Buffer;
  quotaExceeded: boolean;
}

async function postSynthesis(
  baseUrl: string,
  apiKey: string,
  body: Record<string, unknown>,
): Promise<SynthesisAttempt> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${baseUrl}/v1/t2a_v2`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'MM-API-Source': 'LoomCraft',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const contentType = response.headers.get('content-type') || '';
    const isJson = contentType.includes('json') || contentType.includes('text');

    if (response.status === 402) {
      return { audio: Buffer.alloc(0), quotaExceeded: true };
    }
    if (!response.ok) {
      const detail = (await safeText(response)).slice(0, 400);
      throw new TtsError(`语音合成服务返回 HTTP ${response.status}${detail ? `：${detail}` : ''}`, 'TTS_API_ERROR');
    }

    if (isJson) {
      const payload = (await response.json()) as MiniMaxResponse;
      const statusCode = payload.base_resp?.status_code ?? 0;
      if (statusCode === 2056) {
        return { audio: Buffer.alloc(0), quotaExceeded: true };
      }
      if (statusCode !== 0) {
        throw new TtsError(
          `语音合成失败（${statusCode}）：${payload.base_resp?.status_msg || 'unknown error'}`,
          'TTS_API_ERROR',
        );
      }
      const hex = payload.data?.audio;
      if (!hex) {
        throw new TtsError('语音合成响应缺少音频数据', 'TTS_EMPTY_AUDIO');
      }
      return { audio: Buffer.from(hex, 'hex'), quotaExceeded: false };
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    return { audio: buffer, quotaExceeded: false };
  } catch (error) {
    if (error instanceof TtsError) {
      throw error;
    }
    if (error instanceof Error && error.name === 'AbortError') {
      throw new TtsError('语音合成请求超时', 'TTS_API_ERROR');
    }
    throw new TtsError(`语音合成请求失败：${String(error)}`, 'TTS_API_ERROR');
  } finally {
    clearTimeout(timer);
  }
}

function toResult(
  attempt: SynthesisAttempt,
  format: TtsFormat,
  voiceId: string,
  model: string,
  usedPaygKey: boolean,
): TtsSynthesisResult {
  if (attempt.audio.length < MIN_AUDIO_BYTES) {
    throw new TtsError(`音频数据异常（仅 ${attempt.audio.length} 字节）`, 'TTS_EMPTY_AUDIO');
  }
  return {
    buffer: attempt.audio,
    contentType: format === 'wav' ? 'audio/wav' : 'audio/mpeg',
    format,
    voiceId,
    model,
    usedPaygKey,
  };
}

async function safeText(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch {
    return '';
  }
}

function clampNumber(raw: number | undefined, min: number, max: number, fallback: number): number {
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(Math.max(value, min), max);
}

function pickNumber<T extends number>(raw: number | undefined, allowed: readonly T[], fallback: T): T {
  const value = Number(raw);
  return allowed.includes(value as T) ? (value as T) : fallback;
}
