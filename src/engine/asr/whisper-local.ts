import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { getAsrLocalConfig } from '../../config/env.js';
import { logger } from '../../util/logger.js';

/**
 * On-box Whisper backend (decision D6).
 *
 * Agents never get a shell, so transcription runs here instead: the server
 * picks the binary, the argv is fixed, and the audio path has already been
 * sandboxed by the caller.
 *
 * `execFile` is used deliberately — no shell, no interpolation, no globbing.
 */

export interface LocalTranscribeInput {
  filePath: string;
  language?: string;
  /** Free-text hint used as `--initial_prompt` (names, jargon, expected wording). */
  prompt?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface LocalTranscribeResult {
  ok: boolean;
  text?: string;
  model?: string;
  durationMs?: number;
  error?: string;
  guidance?: string;
}

const DEFAULT_TIMEOUT_MS = 300_000;
const MAX_STDERR_CHARS = 400;

/** whisper accepts both codes (`zh`) and names (`Chinese`); `auto` means "detect". */
function normalizeLanguage(language: string | undefined): string {
  const value = (language || '').trim();
  if (value === '' || /^(auto|detect|自动)$/i.test(value)) return '';
  return value;
}

function pythonEnv(): NodeJS.ProcessEnv {
  const pathValue = process.env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin';
  const withBrew = pathValue.includes('/opt/homebrew/bin')
    ? pathValue
    : `/opt/homebrew/bin:/usr/local/bin:${pathValue}`;
  return {
    PATH: withBrew,
    HOME: os.homedir(),
    LANG: process.env.LANG || 'en_US.UTF-8',
    PYTHONIOENCODING: 'utf-8',
    PYTHONUNBUFFERED: '1',
  } as NodeJS.ProcessEnv;
}

function run(
  bin: string,
  args: string[],
  options: { timeoutMs: number; signal?: AbortSignal },
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      {
        timeout: options.timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        env: pythonEnv(),
        signal: options.signal,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(Object.assign(error, { stderr: String(stderr || '') }));
          return;
        }
        resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
      },
    );
  });
}

export async function transcribeWithLocalWhisper(
  input: LocalTranscribeInput,
): Promise<LocalTranscribeResult> {
  const config = getAsrLocalConfig();
  if (!config.enabled) {
    return {
      ok: false,
      error: '未找到本地 whisper 可执行文件',
      guidance:
        '安装方式：`pip3 install --user openai-whisper`，或设置 LOOMCRAFT_ASR_LOCAL_BIN 指向 whisper 可执行文件。',
    };
  }
  if (!config.modelReady) {
    return {
      ok: false,
      model: config.model,
      error: `本地 whisper 模型 ${config.model} 尚未下载（期望 ${config.modelPath}）`,
      guidance: `先执行一次 \`whisper --model ${config.model} --help\` 或转写任意音频以下载模型（约 ${
        config.model === 'tiny' ? '75MB' : config.model === 'base' ? '150MB' : config.model === 'small' ? '500MB' : '1.5GB'
      }），也可把 LOOMCRAFT_ASR_LOCAL_MODEL 换成已缓存的模型。`,
    };
  }

  const startedAt = Date.now();
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-asr-'));
  const language = normalizeLanguage(input.language);
  const args = [
    input.filePath,
    '--model',
    config.model,
    '--output_format',
    'txt',
    '--output_dir',
    outDir,
    '--task',
    'transcribe',
    '--verbose',
    'False',
    '--fp16',
    'False',
    // Long Mandarin audio tends to loop back on itself without this.
    '--condition_on_previous_text',
    'False',
  ];
  if (language !== '') args.push('--language', language);
  if (input.prompt && input.prompt.trim() !== '') args.push('--initial_prompt', input.prompt.trim());

  try {
    const { stderr } = await run(config.bin, args, {
      timeoutMs: input.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      signal: input.signal,
    });
    const outFile = path.join(outDir, `${path.basename(input.filePath, path.extname(input.filePath))}.txt`);
    let text: string;
    try {
      text = fs.readFileSync(outFile, 'utf8').trim();
    } catch {
      // Exit code 0 but no transcript on disk: report what the CLI actually ran into.
      return {
        ok: false,
        model: config.model,
        durationMs: Date.now() - startedAt,
        error: '本地 whisper 未生成转写结果文件',
        guidance: stderr.trim().slice(-MAX_STDERR_CHARS) || undefined,
      };
    }
    if (text === '') {
      return {
        ok: false,
        model: config.model,
        durationMs: Date.now() - startedAt,
        error: '本地 whisper 未识别出文本（音频可能为静音或过短）',
      };
    }
    return {
      ok: true,
      text,
      model: config.model,
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    const err = error as NodeJS.ErrnoException & { stderr?: string; killed?: boolean; signal?: string };
    const stderr = String(err.stderr || '').trim().slice(-MAX_STDERR_CHARS);
    const reason =
      err.killed && err.signal
        ? `本地 whisper 执行超时或被取消（${err.signal}）`
        : err.code === 'ENOENT'
          ? '本地 whisper 可执行文件不可用'
          : `本地 whisper 执行失败：${err.message}`;
    logger.warn(`local whisper failed: ${reason}${stderr ? ` | ${stderr}` : ''}`);
    return {
      ok: false,
      model: config.model,
      durationMs: Date.now() - startedAt,
      error: reason,
      guidance: stderr || undefined,
    };
  } finally {
    fs.rm(outDir, { recursive: true, force: true }, () => undefined);
  }
}
