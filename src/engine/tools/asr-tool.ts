import path from 'node:path';
import { Type } from '@sinclair/typebox';

import { resolveLoomCraftDataDir } from '../../config/env.js';
import { getFilePath } from '../../media/fileStorage.js';
import { logger } from '../../util/logger.js';
import {
  MAX_AUDIO_BYTES,
  isAsrConfigured,
  isSupportedAudioFile,
  transcribeAudio,
} from '../asr/transcriber.js';
import { assertPathWithin, PathSandboxError } from './path-guard.js';
import { toolError, toolOk, type LoomToolDefinition, type ToolExecutionContext } from './types.js';

interface AsrToolParams {
  file_id?: string;
  path?: string;
  language?: string;
  prompt?: string;
  timeout_ms?: number;
}

/**
 * `transcribe_audio` — speech to text, without giving the model a shell.
 *
 * A general-purpose shell would require `python3`, `ffmpeg` and `whisper` to be
 * reachable from arbitrary prompts. Here the server owns the invocation: the
 * model only names a file it already has access to, the path is sandboxed to the
 * caller's own uploads / voice notes / workspace, and argv is fixed by
 * `whisper-local.ts`.
 */
function audioRoots(accountId: string, workspaceDir: string): string[] {
  const dataDir = resolveLoomCraftDataDir();
  return [
    path.join(dataDir, 'files', accountId),
    path.join(dataDir, 'voices', accountId),
    path.join(dataDir, 'datasets', accountId),
    workspaceDir,
  ];
}

function createAsrTool(): LoomToolDefinition<AsrToolParams> {
  return {
    name: 'transcribe_audio',
    description:
      '把语音文件转成文字（默认自动识别语言，支持 mp3/wav/m4a/ogg/opus/webm/flac/amr/silk，≤25MB）。用户发来语音、上传录音、或需要“听写/识别这段话”时使用；返回识别文本。',
    parameters: Type.Object({
      file_id: Type.Optional(
        Type.String({ description: '已上传音频在本账号文件存储中的文件名/file_id（与 path 二选一）' }),
      ),
      path: Type.Optional(
        Type.String({
          description: '音频绝对路径，必须位于本账号 files/、voices/、datasets/ 或当前工作区内（与 file_id 二选一）',
        }),
      ),
      language: Type.Optional(
        Type.String({ description: '语言代码或名称，如 zh / en / ja；默认自动检测' }),
      ),
      prompt: Type.Optional(
        Type.String({ maxLength: 500, description: '识别提示：专有名词、人名、预期用词，可显著提升准确率' }),
      ),
      timeout_ms: Type.Optional(
        Type.Number({ minimum: 5_000, maximum: 900_000, description: '超时毫秒，默认 300000（本地模型较慢时调大）' }),
      ),
    }),
    requiredPermissions: ['agent:chat'],
    audit: true,
    concurrency: 'serial',
    pathArgs: ['path'],
    resolvePathRoots: (_params, ctx) => audioRoots(ctx.accountId, ctx.workspaceDir),
    async execute(params, ctx) {
      const fileId = String(params.file_id || '').trim();
      const rawPath = String(params.path || '').trim();
      if (fileId === '' && rawPath === '') {
        return toolError('file_id 与 path 至少提供一个', 'ASR_INPUT_REQUIRED');
      }

      let target: string;
      try {
        if (fileId !== '') {
          // A file_id is a bare name inside the account's own storage — never a path.
          if (fileId !== path.basename(fileId)) {
            return toolError('file_id 只能是文件名，不能包含目录', 'PATH_DENIED');
          }
          target = getFilePath(fileId, ctx.accountId);
        } else {
          const absolute = path.isAbsolute(rawPath) ? rawPath : path.join(ctx.workspaceDir, rawPath);
          target = assertPathWithin(absolute, audioRoots(ctx.accountId, ctx.workspaceDir));
        }
      } catch (err) {
        const denied = err instanceof PathSandboxError;
        return toolError(
          denied
            ? `音频路径越界：仅允许本账号 files/、voices/、datasets/ 与当前工作区（${err instanceof Error ? err.message : String(err)}）`
            : err instanceof Error
              ? err.message
              : String(err),
          denied ? 'PATH_DENIED' : 'ASR_FAILED',
        );
      }

      if (!isSupportedAudioFile(target)) {
        return toolError(
          `不支持的音频格式：${path.extname(target) || '(无扩展名)'}（支持 mp3/wav/m4a/aac/ogg/opus/webm/flac/mp4/amr/silk）`,
          'UNSUPPORTED_AUDIO',
        );
      }

      const result = await transcribeAudio({
        filePath: target,
        language: params.language,
        prompt: params.prompt,
        timeoutMs: params.timeout_ms,
        signal: ctx.signal,
      });

      if (!result.ok) {
        const code = result.mode === 'unconfigured' ? 'ASR_NOT_CONFIGURED' : 'ASR_FAILED';
        return toolError(result.error || result.guidance || '语音转写失败', code);
      }

      logger.info(
        `transcribe_audio by ${ctx.username || ctx.accountId}: ${result.mode}/${result.model} ` +
          `${result.text?.length ?? 0} chars in ${result.durationMs ?? 0}ms`,
      );
      return toolOk({
        text: result.text,
        mode: result.mode,
        model: result.model,
        duration_ms: result.durationMs,
        source: fileId !== '' ? `file:${fileId}` : target,
        max_bytes: MAX_AUDIO_BYTES,
      });
    },
  };
}

export function registerAsrTool(registry: { register(tool: LoomToolDefinition<any>): void }): void {
  registry.register(createAsrTool());
}

export { createAsrTool, isAsrConfigured };
