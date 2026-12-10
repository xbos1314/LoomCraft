import { Type } from '@sinclair/typebox';

import { getTtsConfig } from '../../config/env.js';
import { resolveAudioDurationMs } from '../../media/audioDuration.js';
import { getFilePath, saveFile } from '../../media/fileStorage.js';
import { logger } from '../../util/logger.js';
import {
  TTS_BITRATES,
  TTS_EMOTIONS,
  TTS_FORMATS,
  TTS_MAX_TEXT_LENGTH,
  TTS_SAMPLE_RATES,
  TtsError,
  synthesizeSpeech,
  type TtsFormat,
} from '../tts/minimax-tts.js';
import { toolError, toolOk, type LoomToolDefinition } from './types.js';

interface TtsToolParams {
  text: string;
  voice_id?: string;
  speed?: number;
  pitch?: number;
  vol?: number;
  emotion?: string;
  format?: TtsFormat;
  sample_rate?: number;
  bitrate?: number;
  file_name?: string;
}

/**
 * `tts_synthesize` — text to speech, without giving the model a shell.
 *
 * The platform refuses to hand an agent a general shell: a shell would let the
 * model read any file the process can read and require the provider key to sit
 * in the environment. Here the vendor call happens in-process, the key never
 * leaves the server, and the only writable target is the calling account's file
 * storage.
 */
function createTtsTool(): LoomToolDefinition<TtsToolParams> {
  return {
    name: 'tts_synthesize',
    description:
      '把文本合成为语音（MiniMax speech-2.8-hd，默认温暖少女音色）。生成的音频会自动作为一条独立的语音气泡发给用户，可直接播放；回复里只需一句简短说明，不要贴链接或路径。需要“朗读/说话/发一条语音”时使用。',
    parameters: Type.Object({
      text: Type.String({
        minLength: 1,
        maxLength: TTS_MAX_TEXT_LENGTH,
        description: `要合成的文本，最长 ${TTS_MAX_TEXT_LENGTH} 字符；可用 <#0.5#> 控制停顿、用 (laughs) 等 19 种语气标签`,
      }),
      voice_id: Type.Optional(
        Type.String({ description: '音色 ID，默认 Chinese (Mandarin)_Warm_Girl（温暖少女）' }),
      ),
      speed: Type.Optional(Type.Number({ minimum: 0.5, maximum: 2, description: '语速，默认 1.0' })),
      pitch: Type.Optional(Type.Number({ minimum: -12, maximum: 12, description: '语调，默认 0' })),
      vol: Type.Optional(Type.Number({ minimum: 0.1, maximum: 10, description: '音量，默认 1.0' })),
      emotion: Type.Optional(
        Type.Union(
          TTS_EMOTIONS.map((emotion) => Type.Literal(emotion)),
          { description: '情绪，可选' },
        ),
      ),
      format: Type.Optional(
        Type.Union(TTS_FORMATS.map((format) => Type.Literal(format)), { description: '音频格式，默认 mp3' }),
      ),
      sample_rate: Type.Optional(
        Type.Union(TTS_SAMPLE_RATES.map((rate) => Type.Literal(rate)), { description: '采样率，默认 32000' }),
      ),
      bitrate: Type.Optional(
        Type.Union(TTS_BITRATES.map((rate) => Type.Literal(rate)), { description: '比特率，默认 128000' }),
      ),
      file_name: Type.Optional(Type.String({ description: '自定义文件名（不含目录），默认 speech-<时间戳>' })),
    }),
    requiredPermissions: ['agent:chat'],
    audit: true,
    concurrency: 'parallel',
    async execute(params, ctx) {
      const config = getTtsConfig();
      if (!config.enabled) {
        return toolError('语音合成未配置：请在 .env 中设置 LOOMCRAFT_TTS_API_KEY', 'TTS_NOT_CONFIGURED');
      }
      try {
        const result = await synthesizeSpeech({
          text: params.text,
          voiceId: params.voice_id,
          speed: params.speed,
          pitch: params.pitch,
          vol: params.vol,
          emotion: params.emotion,
          format: params.format,
          sampleRate: params.sample_rate,
          bitrate: params.bitrate,
        });
        const fileName = buildFileName(params.file_name, result.format);
        const stored = await saveFile(result.buffer, ctx.accountId, fileName, result.contentType);
        const absolutePath = getFilePath(stored.id, ctx.accountId);
        // ffprobe is best-effort: without it the bubble still plays and the
        // client fills the duration from the audio element's metadata.
        const durationMs = await resolveAudioDurationMs(absolutePath);
        logger.info(
          `tts_synthesize by ${ctx.username || ctx.accountId}: ${stored.fileSize} bytes, voice=${result.voiceId}` +
            `${result.usedPaygKey ? ' (payg)' : ''}`,
        );
        return {
          ...toolOk({
            path: absolutePath,
            file_id: stored.id,
            file_name: stored.fileName,
            url: stored.fileUrl,
            markdown: buildPlayMarkdown(absolutePath),
            bytes: stored.fileSize,
            duration_ms: durationMs,
            voice_id: result.voiceId,
            model: result.model,
            format: result.format,
            used_payg_key: result.usedPaygKey,
            hint:
              '语音已经作为独立的语音条发给用户了，回复里只需一句简短说明（例如“语音已发送”）；' +
              '不要再贴 url（会 401）或 markdown 链接，否则用户会看到重复的播放器。',
          }),
          // The turn loop turns this into a `content_type: "audio"` message.
          artifacts: [
            {
              type: 'audio' as const,
              filePath: absolutePath,
              fileName: stored.fileName,
              durationMs,
            },
          ],
        };
      } catch (error) {
        if (error instanceof TtsError) {
          return toolError(error.message, error.code);
        }
        return toolError(error instanceof Error ? error.message : String(error), 'TTS_FAILED');
      }
    },
  };
}

function buildFileName(requested: string | undefined, format: TtsFormat): string {
  const safeRequested = (requested || '').trim().replace(/[\\/:*?"<>|]/g, '').slice(0, 60);
  const stem = safeRequested === '' ? `speech-${Date.now()}` : safeRequested.replace(/\.[a-z0-9]+$/i, '');
  return `${stem}.${format}`;
}

/**
 * The chat UI turns a local absolute path inside a Markdown link into an
 * `<audio controls>` bubble (StudioView `classifyLocalFilePath`). A `/files/...`
 * URL is explicitly *not* treated as media, so a pasted download URL gives the
 * user a link that 401s instead of a play button.
 */
function buildPlayMarkdown(absolutePath: string): string {
  const target = absolutePath.includes(' ') ? `<${absolutePath}>` : absolutePath;
  return `[🔊 点此播放语音](${target})`;
}

export function registerTtsTool(registry: { register(tool: LoomToolDefinition<any>): void }): void {
  registry.register(createTtsTool());
}

export { createTtsTool };
