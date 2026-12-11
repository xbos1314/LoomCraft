import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { getMaxToolOutputBytes, getToolConcurrency } from '../../config/env.js';
import { logger } from '../../util/logger.js';
import type { LlmMessage, LlmToolDefinition, ThinkingLevel, TokenUsage } from '../llm/types.js';
import type { RoutedStreamEvent } from '../llm/router.js';
import { ShadowCompactor, buildContext, buildDeterministicSummary, estimateTokens } from '../session/compactor.js';
import { redactSecrets } from '../tools/pipeline.js';
import type { SessionStore } from '../session/session-store.js';
import type { ContentPart } from '../llm/types.js';
import type {
  AgentActivityEvent,
  DeliveredMessage,
  SteerMessage,
  ToolCallPresentation,
  TraceStepItem,
  TraceToolCallItem,
  TurnExecutionTrace,
  TurnInput,
  TurnResult,
  TurnStatus,
} from '../types.js';
import type { ToolExecResult } from '../tools/types.js';
import type { ToolArtifact, ToolExecutionContext } from '../tools/types.js';
import { sharedMutex, workspaceLockKey } from '../../util/keyed-mutex.js';
import {
  buildTurnTrace,
  compactTraceForStorage,
  presentToolCallResult,
  presentToolCallStart,
} from './trace-presenter.js';

/**
 * Tools that mutate the agent workspace. Parallel sessions of the same agent
 * share that directory, so their critical sections are serialised. Project file
 * writes go through `loomcraft_miniprogram` and are protected by the project
 * turn lock instead (never both, or the non-reentrant mutex would deadlock).
 */
const WORKSPACE_WRITE_TOOLS = new Set(['memory_append']);

export interface ToolCatalog {
  toLlmToolDefinitions(ctx: ToolExecutionContext): LlmToolDefinition[];
  get?(name: string): { concurrency?: string } | undefined;
}

export interface ToolExecutor {
  execute(params: {
    toolName: string;
    argumentsJson: string;
    ctx: ToolExecutionContext;
  }): Promise<ToolExecResult>;
}

export interface RoutedStreamer {
  streamWithFallback(params: {
    accountId?: string;
    agentId?: string;
    modelOverride?: string;
    systemPrompt: string;
    messages: LlmMessage[];
    tools: LlmToolDefinition[];
    thinkingLevel: string;
    maxTokens?: number;
    temperature?: number;
    signal: AbortSignal;
    sessionId?: string;
    onFailover?: (info: { from: string; to: string; reason: string }) => void;
  }): AsyncGenerator<RoutedStreamEvent, void, unknown>;
}

export interface AgentLoopDeps {
  router: RoutedStreamer;
  tools: ToolCatalog;
  toolExecutor: ToolExecutor;
  sessionStore: SessionStore;
  compactor?: ShadowCompactor;
  buildSystemPrompt: (params: { input: TurnInput; ctx: ToolExecutionContext }) => Promise<string> | string;
  createToolContext: (params: {
    turnId: string;
    step: number;
    input: TurnInput;
  }) => ToolExecutionContext;
  maxSteps?: number;
  turnTimeoutMs?: number;
  concurrency?: number;
  maxToolOutputBytes?: number;
  /**
   * LLM summarizer for Shadow Compaction. It receives the full turn identity so
   * the engine can reuse the same router / RBAC / failover path as the turn
   * itself instead of inventing a second LLM client.
   *
   * Omitting it keeps the loop fully functional: compaction then degrades to the
   * deterministic local digest (never to a naive head-truncation).
   */
  summarize?: (params: {
    accountId: string;
    agentId: string;
    modelOverride?: string;
    sessionId?: string;
    messages: LlmMessage[];
    instructions?: string;
    signal?: AbortSignal;
  }) => Promise<string>;
}

interface AccumulatedToolCall {
  index: number;
  id: string;
  name: string;
  argumentsJson: string;
}

const TRUNCATION_MARKER = '\n\n... [输出过长已截断，请使用行范围（start_line/end_line）分段读取] ...\n\n';

export function truncateToolOutput(content: string, maxBytes = getMaxToolOutputBytes()): string {
  const text = String(content ?? '');
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  const headBytes = Math.floor(maxBytes * 0.6);
  const tailBytes = Math.floor(maxBytes * 0.35);
  const buffer = Buffer.from(text, 'utf8');
  const head = buffer.subarray(0, headBytes).toString('utf8');
  const tail = buffer.subarray(Math.max(headBytes, buffer.length - tailBytes)).toString('utf8');
  return `${head}${TRUNCATION_MARKER}${tail}`;
}

function buildUserContent(input: TurnInput): ContentPart[] {
  const parts: ContentPart[] = [];
  if (input.text?.trim()) parts.push({ type: 'text', text: input.text });
  for (const media of input.media || []) {
    if (media.type === 'image') {
      try {
        // Lazily read images so text-only turns never touch the filesystem.
        const data = fs.readFileSync(media.filePath);
        parts.push({
          type: 'image',
          mimeType: media.mimeType || 'image/png',
          dataBase64: data.toString('base64'),
        });
      } catch (err) {
        parts.push({ type: 'text', text: `[图片读取失败: ${media.fileName}]` });
        logger.warn(`Failed to read image ${media.filePath}: ${String(err)}`);
      }
    } else if (media.type === 'audio') {
      parts.push({ type: 'text', text: `[语音附件: ${media.fileName}]（可调用 ASR 转写工具）` });
    } else {
      parts.push({ type: 'text', text: `[附件: ${media.fileName}]（路径: ${media.filePath}）` });
    }
  }
  if (parts.length === 0) parts.push({ type: 'text', text: input.text || '' });
  return parts;
}

function canonicalArgs(raw: string): string {
  try {
    const parsed = JSON.parse(raw || '{}');
    const sort = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(sort);
      if (value && typeof value === 'object') {
        return Object.keys(value as Record<string, unknown>)
          .sort()
          .reduce<Record<string, unknown>>((acc, key) => {
            acc[key] = sort((value as Record<string, unknown>)[key]);
            return acc;
          }, {});
      }
      return value;
    };
    return JSON.stringify(sort(parsed));
  } catch {
    return String(raw || '');
  }
}

/**
 * Trace presentation must never break a turn: a presenter bug degrades to a
 * minimal, still-redacted-free card instead of failing the tool call.
 */
async function safePresentStart(
  toolName: string,
  argumentsJson: string,
): Promise<ToolCallPresentation> {
  try {
    return await presentToolCallStart(toolName, argumentsJson || '{}');
  } catch (err) {
    logger.warn(`presentToolCallStart failed for ${toolName}: ${String(err)}`);
    return { category: 'other', title: `调用 ${toolName}` };
  }
}

async function safePresentResult(params: {
  toolName: string;
  argumentsJson: string;
  content: string;
  isError: boolean;
  fallback: ToolCallPresentation;
}): Promise<ToolCallPresentation> {
  try {
    return await presentToolCallResult({
      toolName: params.toolName,
      argumentsJson: params.argumentsJson || '{}',
      content: params.content,
      isError: params.isError,
    });
  } catch (err) {
    logger.warn(`presentToolCallResult failed for ${params.toolName}: ${String(err)}`);
    return {
      ...params.fallback,
      resultSummary: params.isError ? '执行失败' : '执行完成',
    };
  }
}

/** Short status-bar label mirroring the card title/target. */
function runningLabel(presentation: ToolCallPresentation): string {
  const target = presentation.target ? ` ${presentation.target}` : '';
  return `正在${presentation.title}${target}`;
}

/**
 * Turn / Step state machine (doc 03 §2).
 *
 * One `runTurn` = one Turn; each LLM round-trip + tool round is a Step.
 */
export class AgentLoop {
  private readonly deps: AgentLoopDeps;

  constructor(deps: AgentLoopDeps) {
    this.deps = deps;
  }

  async runTurn(input: TurnInput, options: { signal?: AbortSignal } = {}): Promise<TurnResult> {
    const turnId = `turn_${Date.now().toString(36)}_${randomUUID().replace(/-/g, '').slice(0, 6)}`;
    const turnStartedAt = Date.now();
    const store = this.deps.sessionStore;
    // Files produced by tools this turn that must reach the user as their own
    // chat message (voice bubble, image…). Keyed by path to stay idempotent when
    // the model retries a tool call.
    const turnArtifacts = new Map<string, ToolArtifact>();
    const { meta, sessionId } = await store.ensureSession(input.accountId, input.agentId, input.sessionId);
    const appendEvent = (event: Parameters<typeof store.appendEvent>[2]) =>
      store.appendEvent(input.accountId, input.agentId, event, sessionId);

    // ---- model / thinking preference resolution ----
    let modelOverride = meta.modelOverride;
    if (input.modelOverride !== undefined) {
      const requested = String(input.modelOverride || '').trim();
      modelOverride = requested === '__default__' ? '' : requested;
      await store.setPreference(input.accountId, input.agentId, { model: input.modelOverride });
    }
    // Thinking depth is resolved from configuration only — the model's own
    // default, then the platform default. Neither the session nor the caller
    // can override it: a per-chat switch made every trace ambiguous and the
    // agent-level field never reached the model at all.
    const thinkingLevel = await this.thinkingLevelFor(input, modelOverride);

    // ---- real context window of the effective model (doc 03 §2.3) ----
    // Resolved ONCE per turn (and refreshed when the router fails over) so that
    // context assembly and compaction always agree on the same budget: a 32K
    // model must compact at ~24K, a 200K model at 150K — never at a hardcoded
    // 96K derived from 128000.
    let turnContextWindow = await this.contextWindowFor(input, modelOverride);
    /** Set by the failover callback so the next step re-resolves the window. */
    let pendingContextWindowModel = '';

    // ---- local abort controller: external signal OR turn timeout ----
    const localController = new AbortController();
    const abortExternal = () => localController.abort();
    options.signal?.addEventListener('abort', abortExternal, { once: true });
    if (options.signal?.aborted) localController.abort();
    const timeoutMs = this.deps.turnTimeoutMs ?? 15 * 60 * 1000;
    const timer = setTimeout(() => {
      if (!localController.signal.aborted) {
        logger.warn(`Turn ${turnId} exceeded ${timeoutMs}ms, aborting`);
        localController.abort();
      }
    }, timeoutMs);
    timer.unref?.();

    const emitActivity = (status: AgentActivityEvent['status'], extra?: Partial<AgentActivityEvent>) => {
      input.onActivity?.({ status, updatedAt: Date.now(), ...extra });
    };

    await appendEvent({
      type: 'turn_start',
      turnId,
      source: input.source,
      model: modelOverride || '(resolved)',
      thinkingLevel,
      ts: Date.now(),
    });
    input.onTurnEvent?.({
      turnId,
      phase: 'start',
      model: modelOverride || undefined,
      thinkingLevel,
      ts: turnStartedAt,
    });
    await appendEvent({
      type: 'user_message',
      turnId,
      content: buildUserContent(input),
      ts: Date.now(),
    });

    let steps = 0;
    let finalText = '';
    let status: TurnStatus = 'completed';
    let errorMessage: string | undefined;
    let lastModelId = '';
    let executedToolCalls = 0;
    let thinkingExhaustedRetries = 0;
    let nextStepThinkingLevelOverride: string | null = null;
    let transientRecoveryPrompt: string | null = null;
    /** Per-step thinking/tool accumulation for the execution trace. */
    const traceSteps: TraceStepItem[] = [];
    const usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
    const loopGuard = new Map<string, { count: number; lastError: boolean }>();
    const maxSteps = this.deps.maxSteps ?? 40;

    const consumeSteers = async (step: number): Promise<boolean> => {
      if (!input.drainSteerMessages || localController.signal.aborted) return false;
      const steers = input.drainSteerMessages();
      if (!steers || steers.length === 0) return false;
      const steerParts: ContentPart[] = [];
      for (const steer of steers) {
        const prefix = steers.length > 1 ? '[用户中途引导]' : '[用户中途引导，请立即结合此最新指令调整后续操作]';
        const body = `${prefix}\n${steer.text}`;
        const builtParts = buildUserContent({ ...input, text: body, media: steer.media });
        steerParts.push(...builtParts);
      }
      await appendEvent({
        type: 'user_message',
        turnId,
        content: steerParts,
        ts: Date.now(),
      });
      if (input.onSteerApplied) {
        try {
          await input.onSteerApplied(steers, step);
        } catch (err) {
          logger.warn(`onSteerApplied failed: ${String(err)}`);
        }
      }
      emitActivity('thinking', { label: '已收到用户中途引导，正在调整执行方向' });
      return true;
    };

    try {
      for (let step = 1; step <= maxSteps; step += 1) {
        steps = step;
        if (localController.signal.aborted) {
          status = 'aborted';
          break;
        }

        emitActivity(step === 1 ? 'thinking' : 'thinking');
        const ctx = this.deps.createToolContext({ turnId, step, input });
        const systemPrompt = await this.deps.buildSystemPrompt({ input, ctx });
        const events = await store.readSessionEvents(input.accountId, input.agentId, sessionId);

        if (pendingContextWindowModel) {
          turnContextWindow = await this.contextWindowForModel(pendingContextWindowModel, turnContextWindow);
          pendingContextWindowModel = '';
        }

        // Context assembly + shadow compaction. The same `turnContextWindow` is
        // used for the trigger check and for the compaction itself.
        const built = buildContext({
          events,
          systemPrompt,
          contextWindow: turnContextWindow,
          currentTurnId: turnId,
        });
        let messages = built.messages;
        let contextTokens = built.totalEstimatedTokens;
        if (built.needsCompaction && this.deps.compactor) {
          const compacted = await this.deps.compactor.compact({
            events,
            systemPrompt,
            contextWindow: turnContextWindow,
            keepRecentTurns: 3,
            currentTurnId: turnId,
            redact: redactSecrets,
            summarize: async ({ messages: oldMessages, instructions }) => {
              // No summarizer configured ⇒ deterministic local digest. Either
              // way compaction must never break the turn.
              if (!this.deps.summarize) return buildDeterministicSummary(oldMessages);
              return this.deps.summarize({
                accountId: input.accountId,
                agentId: input.agentId,
                modelOverride: modelOverride || undefined,
                sessionId,
                messages: oldMessages,
                instructions,
                signal: localController.signal,
              });
            },
          });
          messages = compacted.messages;
          contextTokens = compacted.estimatedTokens + estimateTokens(systemPrompt);
          if (compacted.checkpoint) {
            const beforeTokens = built.totalEstimatedTokens;
            await appendEvent({
              type: 'compaction_checkpoint',
              summary: compacted.checkpoint.summary,
              coveredUntilLine: compacted.checkpoint.coveredUntilLine,
              estimatedTokens: compacted.checkpoint.estimatedTokens,
              ts: Date.now(),
            });
            emitActivity('thinking', { label: '上下文超过窗口阈值，已生成压缩检查点' });
            this.emitSessionCompacted(input, {
              agentId: input.agentId,
              sessionId,
              beforeTokens,
              afterTokens: contextTokens,
              summaryPreview: compacted.checkpoint.summary.slice(0, 200),
            });
          }
        }
        this.emitContextUsage(input, {
          agentId: input.agentId,
          sessionId,
          estimatedTokens: contextTokens,
          contextWindow: turnContextWindow,
        });

        const toolDefs = this.deps.tools.toLlmToolDefinitions(ctx);
        const assistantParts: ContentPart[] = [];
        const toolCalls = new Map<number, AccumulatedToolCall>();
        let thinkingBuffer = '';
        let textBuffer = '';
        let thinkingStartedAt = 0;
        let thinkingEndedAt = 0;
        const markThinkingEnd = () => {
          if (thinkingStartedAt && !thinkingEndedAt) thinkingEndedAt = Date.now();
        };
        let stopReason = 'end_turn';
        let stepFailed: string | undefined;
        const effectiveStepThinkingLevel = nextStepThinkingLevelOverride ?? thinkingLevel;
        nextStepThinkingLevelOverride = null;
        const stepMessages: LlmMessage[] = transientRecoveryPrompt
          ? [
              ...messages,
              {
                role: 'user',
                content: [{ type: 'text', text: transientRecoveryPrompt }],
              },
            ]
          : messages;
        transientRecoveryPrompt = null;

        for await (const routed of this.deps.router.streamWithFallback({
          accountId: input.accountId,
          agentId: input.agentId,
          modelOverride: modelOverride || undefined,
          systemPrompt,
          messages: stepMessages,
          tools: toolDefs,
          thinkingLevel: effectiveStepThinkingLevel,
          signal: localController.signal,
          sessionId: sessionId,
          onFailover: (info) => {
            emitActivity('thinking', { label: '主模型限流或不可用，已自动切换备用模型' });
            logger.warn(`LLM failover: ${info.from} -> ${info.to} (${info.reason})`);
            // The fallback model may have a different window; re-resolve it so
            // the next step's compaction budget matches the model actually used.
            pendingContextWindowModel = info.to;
          },
        })) {
          lastModelId = routed.modelId || lastModelId;
          const event = routed.event;
          if (event.type === 'thinking_delta') {
            if (!thinkingStartedAt) thinkingStartedAt = Date.now();
            thinkingBuffer += event.delta;
            input.onStreamDelta?.({ turnId, step, channel: 'thinking', delta: event.delta });
          } else if (event.type === 'text_delta') {
            markThinkingEnd();
            emitActivity('answering');
            textBuffer += event.delta;
            input.onStreamDelta?.({ turnId, step, channel: 'text', delta: event.delta });
          } else if (event.type === 'tool_call_start') {
            markThinkingEnd();
            toolCalls.set(event.index, {
              index: event.index,
              id: event.id,
              name: event.name,
              argumentsJson: '',
            });
          } else if (event.type === 'tool_call_delta') {
            const current = toolCalls.get(event.index);
            if (current) current.argumentsJson += event.argumentsDelta;
          } else if (event.type === 'tool_call_end') {
            toolCalls.set(event.index, {
              index: event.index,
              id: event.id,
              name: event.name,
              argumentsJson: event.argumentsJson,
            });
          } else if (event.type === 'usage') {
            usage.inputTokens += event.inputTokens;
            usage.outputTokens += event.outputTokens;
          } else if (event.type === 'done') {
            stopReason = event.stopReason;
            if (event.stopReason === 'error') stepFailed = event.error || '模型请求失败';
          }
        }

        if (thinkingBuffer) {
          assistantParts.push({ type: 'thinking', thinking: thinkingBuffer });
        }
        if (textBuffer) {
          finalText = textBuffer;
          assistantParts.push({ type: 'text', text: textBuffer });
        }
        const orderedCalls = Array.from(toolCalls.values()).sort((a, b) => a.index - b.index);
        for (const call of orderedCalls) {
          assistantParts.push({
            type: 'tool_call',
            id: call.id,
            name: call.name,
            argumentsJson: call.argumentsJson || '{}',
          });
        }

        const isThinkingExhausted =
          !stepFailed &&
          stopReason === 'max_tokens' &&
          textBuffer.trim().length === 0 &&
          orderedCalls.length === 0;

        if (stopReason === 'max_tokens') {
          logger.warn(
            `Turn ${turnId} step ${step} hit max_tokens (model=${lastModelId || 'unknown'}, thinkingChars=${thinkingBuffer.length}, textChars=${textBuffer.length}, toolCalls=${orderedCalls.length}, outputTokens=${usage.outputTokens})`,
          );
        }

        // Auto-recovery (at most once per turn): when reasoning burns the entire
        // max_tokens budget with zero text and zero tool calls, skip polluting the
        // session journal with the wasted thinking blob and retry with thinking
        // downgraded so the model can act directly.
        if (isThinkingExhausted && !localController.signal.aborted && thinkingExhaustedRetries < 1 && step < maxSteps) {
          thinkingExhaustedRetries += 1;
          nextStepThinkingLevelOverride = 'off';
          transientRecoveryPrompt =
            '[系统提示] 上一步思考内容过长耗尽了 max_tokens 预算，未能输出正文或发起工具调用。请大幅压缩思考过程，直接调用工具执行或给出简洁回复。';
          emitActivity('thinking', { label: '思考耗尽输出预算，正在降级思考强度重试' });
          continue;
        }

        await appendEvent({
          type: 'assistant_step',
          turnId,
          step,
          content: assistantParts,
          stopReason,
          model: lastModelId,
          usage: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens },
          ts: Date.now(),
        });

        // Trace step is created only for steps that survive the recovery retry
        // above: a wasted 50k-char thinking blob must not be persisted.
        markThinkingEnd();
        const traceStep: TraceStepItem = {
          step,
          thinking: thinkingBuffer.trim() ? thinkingBuffer : undefined,
          thinkingDurationMs: thinkingStartedAt ? Math.max(0, (thinkingEndedAt || Date.now()) - thinkingStartedAt) : undefined,
          toolCalls: [],
        };
        traceSteps.push(traceStep);

        if (stepFailed) {
          status = localController.signal.aborted ? 'aborted' : 'failed';
          errorMessage = stepFailed;
          break;
        }
        if (stopReason === 'aborted') {
          status = 'aborted';
          break;
        }
        if (orderedCalls.length === 0) {
          // Pre-Finish check: if the user sent mid-turn guidance while the model
          // was writing its final reply, absorb it and run another step instead
          // of dropping the steering instruction.
          if (!localController.signal.aborted && step < maxSteps && (await consumeSteers(step))) {
            continue;
          }
          if (stopReason === 'max_tokens') {
            status = 'max_tokens';
            errorMessage =
              textBuffer.trim().length === 0
                ? '思考阶段耗尽了 max_tokens 输出预算，未能生成回复或工具调用'
                : '模型输出触达 max_tokens 上限被截断';
          } else {
            status = 'completed';
          }
          break;
        }
        if (step === maxSteps) {
          status = 'max_steps_reached';
          break;
        }

        // ---- tool phase ----
        executedToolCalls += orderedCalls.length;
        emitActivity('tool', { label: `执行 ${orderedCalls.length} 个工具调用` });
        const results = await this.executeToolCalls({
          calls: orderedCalls,
          ctx,
          input,
          localSignal: localController.signal,
          loopGuard,
          traceStep,
        });

        for (const result of results) {
          await appendEvent({
            type: 'tool_result',
            turnId,
            step,
            toolCallId: result.id,
            toolName: result.name,
            content: result.content,
            isError: result.isError,
            durationMs: result.durationMs,
            ts: Date.now(),
          });
          for (const artifact of result.artifacts) {
            if (!turnArtifacts.has(artifact.filePath)) turnArtifacts.set(artifact.filePath, artifact);
          }
        }

        if (localController.signal.aborted) {
          status = 'aborted';
          break;
        }

        // Loop guard: 3 identical failing calls => nudge the model to change strategy.
        const repeated = results.find((result) => {
          const key = `${result.name}:${canonicalArgs(result.argumentsJson)}`;
          const entry = loopGuard.get(key);
          return result.isError && entry && entry.count >= 3;
        });
        if (repeated) {
          await appendEvent({
            type: 'user_message',
            turnId,
            content: [
              {
                type: 'text',
                text: `[系统提示] 你已连续 3 次以完全相同的参数调用工具「${repeated.name}」并得到相同错误。请换一种思路（检查参数、改用 read_file 分段读取或如实向用户汇报失败原因），不要继续重复调用。`,
              },
            ],
            ts: Date.now(),
          });
        }

        // Pre-Next-Step check: inject any mid-turn user steering right after tool
        // results so the model sees the updated guidance on its very next step.
        await consumeSteers(step);
      }
    } catch (err) {
      status = 'failed';
      errorMessage = err instanceof Error ? err.message : String(err);
      logger.error(`Turn ${turnId} failed: ${errorMessage}`);
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abortExternal);
    }

    if (localController.signal.aborted && status !== 'aborted' && status !== 'failed') {
      status = 'aborted';
    }

    const attachments = [...turnArtifacts.values()].map((artifact) => ({
      type: artifact.type,
      fileName: artifact.fileName,
      filePath: artifact.filePath,
      durationMs: artifact.durationMs,
      caption: artifact.caption,
    }));
    const hasFinalText = finalText.trim().length > 0;
    const hasAttachments = attachments.length > 0;

    // Never report an empty no-op turn as completed.
    if (status === 'completed' && !hasFinalText && !hasAttachments && executedToolCalls === 0) {
      status = 'failed';
      errorMessage = errorMessage || '模型本轮返回了空内容，未执行任何操作';
    }

    const turnFinishedAt = Date.now();
    await appendEvent({
      type: 'turn_end',
      turnId,
      status,
      error: errorMessage,
      ts: turnFinishedAt,
    });
    await store.recordUsage(input.accountId, input.agentId, usage);

    // A trace only exists when the turn actually thought or called a tool: a
    // plain chit-chat reply must not pay any storage/rendering cost.
    let trace: TurnExecutionTrace | undefined;
    if (traceSteps.some((step) => Boolean(step.thinking) || step.toolCalls.length > 0)) {
      try {
        trace = compactTraceForStorage(
          buildTurnTrace({
            turnId,
            model: lastModelId,
            thinkingLevel,
            status,
            startedAt: turnStartedAt,
            finishedAt: turnFinishedAt,
            usage: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens },
            steps: traceSteps,
          }),
        );
      } catch (err) {
        logger.warn(`Failed to build execution trace for ${turnId}: ${String(err)}`);
      }
    }

    input.onTurnEvent?.({
      turnId,
      phase: 'end',
      model: lastModelId || undefined,
      thinkingLevel,
      status,
      steps,
      usage: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens },
      durationMs: Math.max(0, turnFinishedAt - turnStartedAt),
      ts: turnFinishedAt,
    });

    if (input.onDeliverMessage) {
      let deliverable: DeliveredMessage;
      if (hasFinalText || hasAttachments) {
        let deliveredText = hasAttachments
          ? stripArtifactLinks(finalText, attachments.map((a) => a.filePath))
          : finalText;
        if (status === 'max_tokens') {
          const truncationNotice =
            '> ⚠️ 本轮输出已触达模型最大输出上限（max_tokens）被截断，可回复「继续」或在「模型管理」调大该模型的最大输出 Token。';
          deliveredText = deliveredText.trim()
            ? `${deliveredText}\n\n${truncationNotice}`
            : truncationNotice;
        }
        deliverable = {
          text: deliveredText,
          attachments: hasAttachments ? attachments : undefined,
          kind: 'final',
          turnId,
          trace,
        };
      } else {
        let fallbackText: string;
        if (status === 'max_tokens') {
          fallbackText =
            `本轮模型输出触达 max_tokens 上限${usage.outputTokens > 0 ? `（本次输出 ${usage.outputTokens} tokens）` : ''}，` +
            `思考阶段耗尽了全部预算，未能生成回复或执行操作。请在「模型管理」调大该模型的最大输出 Token（推理模型建议 ≥ 32K/64K），或切换模型后重试。`;
        } else if (status === 'failed') {
          fallbackText = `抱歉，本次执行失败：${errorMessage || '未知错误'}`;
        } else if (status === 'aborted') {
          fallbackText = '已停止生成。';
        } else if (status === 'max_steps_reached') {
          fallbackText = '已达到最大执行步数，任务可能尚未完成，请补充指令后继续。';
        } else {
          fallbackText = `已执行完 ${executedToolCalls} 个工具操作，模型未附带额外文字总结。`;
        }
        deliverable = {
          text: fallbackText,
          kind: 'final',
          turnId,
          trace,
        };
      }
      try {
        await input.onDeliverMessage(deliverable);
      } catch (err) {
        logger.error(`Failed to deliver turn result: ${String(err)}`);
      }
    }

    const finalActivityStatus =
      status === 'failed' || status === 'max_tokens'
        ? 'failed'
        : status === 'aborted'
          ? 'idle'
          : 'succeeded';
    emitActivity(
      finalActivityStatus,
      finalActivityStatus === 'failed' ? { label: errorMessage } : undefined,
    );

    return {
      turnId,
      sessionId,
      status,
      finalText,
      steps,
      usage: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens },
      error: errorMessage,
      modelId: lastModelId,
    };
  }

  private async contextWindowFor(input: TurnInput, modelOverride: string): Promise<number> {
    try {
      const { resolveContextWindow } = await import('../llm/model-registry.js');
      return await resolveContextWindow({
        accountId: input.accountId,
        agentId: input.agentId,
        override: modelOverride || undefined,
      });
    } catch {
      return 128000;
    }
  }

  /**
   * Thinking level the turn runs at: the model's own default, else the platform
   * default, else `low`. Delegated to the registry so the dropdown, the turn and
   * the trace all read the same rule.
   */
  private async thinkingLevelFor(input: TurnInput, modelOverride: string): Promise<ThinkingLevel> {
    try {
      const { resolveThinkingLevel } = await import('../llm/model-registry.js');
      return await resolveThinkingLevel({
        accountId: input.accountId,
        agentId: input.agentId,
        override: modelOverride || undefined,
      });
    } catch {
      return 'low';
    }
  }

  /** Window of an explicitly named model (used after a failover). */
  private async contextWindowForModel(modelId: string, fallback: number): Promise<number> {
    try {
      const { resolveModelTarget } = await import('../llm/model-registry.js');
      const target = await resolveModelTarget(modelId);
      const window = target?.model.contextWindow;
      return typeof window === 'number' && window > 0 ? window : fallback;
    } catch {
      return fallback;
    }
  }

  /** Read-only context badge push; a listener bug must never break the turn. */
  private emitContextUsage(
    input: TurnInput,
    params: { agentId: string; sessionId: string; estimatedTokens: number; contextWindow: number },
  ): void {
    if (!input.onContextUsage) return;
    const contextWindow = Math.max(1, Math.floor(params.contextWindow || 1));
    const estimatedTokens = Math.max(0, Math.round(params.estimatedTokens || 0));
    try {
      input.onContextUsage({
        agentId: params.agentId,
        sessionId: params.sessionId,
        estimatedTokens,
        contextWindow,
        usageRatio: Math.round((estimatedTokens / contextWindow) * 100) / 100,
      });
    } catch (err) {
      logger.warn(`onContextUsage failed: ${String(err)}`);
    }
  }

  private emitSessionCompacted(
    input: TurnInput,
    params: {
      agentId: string;
      sessionId: string;
      beforeTokens: number;
      afterTokens: number;
      summaryPreview: string;
    },
  ): void {
    if (!input.onSessionCompacted) return;
    try {
      input.onSessionCompacted({
        agentId: params.agentId,
        sessionId: params.sessionId,
        beforeTokens: Math.max(0, Math.round(params.beforeTokens || 0)),
        afterTokens: Math.max(0, Math.round(params.afterTokens || 0)),
        summaryPreview: String(params.summaryPreview || '').slice(0, 200),
      });
    } catch (err) {
      logger.warn(`onSessionCompacted failed: ${String(err)}`);
    }
  }

  private async executeToolCalls(params: {
    calls: AccumulatedToolCall[];
    ctx: ToolExecutionContext;
    input: TurnInput;
    localSignal: AbortSignal;
    loopGuard: Map<string, { count: number; lastError: boolean }>;
    traceStep?: TraceStepItem;
  }): Promise<
    Array<{
      id: string;
      name: string;
      content: string;
      isError: boolean;
      durationMs: number;
      argumentsJson: string;
      artifacts: ToolArtifact[];
    }>
  > {
    const { calls, ctx, localSignal, loopGuard, traceStep } = params;
    const concurrency = Math.max(1, this.deps.concurrency ?? getToolConcurrency());
    const results: Array<{
      id: string;
      name: string;
      content: string;
      isError: boolean;
      durationMs: number;
      argumentsJson: string;
      artifacts: ToolArtifact[];
    }> = new Array(calls.length);

    const runOne = async (call: AccumulatedToolCall, index: number): Promise<void> => {
      const startedAt = Date.now();
      // Presentation is built (and fully redacted) *before* execution so the UI
      // can show "editing app/src/App.vue" while the tool is still running.
      const startPresentation = await safePresentStart(call.name, call.argumentsJson);
      const traceItem: TraceToolCallItem | null = traceStep
        ? {
            id: call.id,
            step: ctx.step,
            toolName: call.name,
            status: 'running',
            startedAt,
            presentation: startPresentation,
          }
        : null;
      if (traceStep && traceItem) traceStep.toolCalls.push(traceItem);
      params.input.onToolEvent?.({
        turnId: ctx.turnId,
        step: ctx.step,
        phase: 'started',
        toolCallId: call.id,
        toolName: call.name,
        status: 'running',
        presentation: startPresentation,
        ts: startedAt,
      });
      params.input.onActivity?.({
        status: 'tool',
        label: runningLabel(startPresentation),
        toolName: call.name,
        updatedAt: startedAt,
      });

      let result: ToolExecResult;
      if (localSignal.aborted) {
        result = {
          ok: false,
          content: JSON.stringify({ ok: false, error: '已取消执行' }),
          isError: true,
          error: '已取消执行',
        };
      } else {
        try {
          const execute = () =>
            this.deps.toolExecutor.execute({
              toolName: call.name,
              argumentsJson: call.argumentsJson || '{}',
              ctx: { ...ctx, step: ctx.step, signal: localSignal },
            });
          result = WORKSPACE_WRITE_TOOLS.has(call.name)
            ? await sharedMutex.runExclusive(workspaceLockKey(ctx.agentId), execute, {
                label: '智能体工作区',
                timeoutMs: 60_000,
              })
            : await execute();
        } catch (err) {
          result = {
            ok: false,
            content: JSON.stringify({
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            }),
            isError: true,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }
      const content = truncateToolOutput(result.content, this.deps.maxToolOutputBytes);
      const isError = Boolean(result.isError || !result.ok);
      const finishedAt = Date.now();
      const durationMs = finishedAt - startedAt;
      const finalPresentation = await safePresentResult({
        toolName: call.name,
        argumentsJson: call.argumentsJson,
        content,
        isError,
        fallback: startPresentation,
      });

      if (traceItem) {
        traceItem.status = isError ? 'error' : 'success';
        traceItem.isError = isError;
        traceItem.finishedAt = finishedAt;
        traceItem.durationMs = durationMs;
        traceItem.presentation = finalPresentation;
      }
      params.input.onToolEvent?.({
        turnId: ctx.turnId,
        step: ctx.step,
        phase: 'finished',
        toolCallId: call.id,
        toolName: call.name,
        status: isError ? 'error' : 'success',
        isError,
        durationMs,
        presentation: finalPresentation,
        ts: finishedAt,
      });

      const key = `${call.name}:${canonicalArgs(call.argumentsJson)}`;
      const entry = loopGuard.get(key);
      if (entry) {
        entry.count += 1;
        entry.lastError = isError;
      } else {
        loopGuard.set(key, { count: 1, lastError: isError });
      }
      results[index] = {
        id: call.id,
        name: call.name,
        content,
        isError,
        durationMs,
        argumentsJson: call.argumentsJson,
        // Artifacts are only meaningful for successful calls; a failed tool must
        // not leave half-written files in the user's chat.
        artifacts: isError ? [] : result.artifacts ?? [],
      };
    };

    const serialIndices: number[] = [];
    const parallelIndices: number[] = [];
    calls.forEach((call, index) => {
      const tool = this.deps.tools.get?.(call.name);
      if (tool?.concurrency === 'serial') serialIndices.push(index);
      else parallelIndices.push(index);
    });

    for (const index of serialIndices) {
      await runOne(calls[index], index);
    }

    for (let i = 0; i < parallelIndices.length; i += concurrency) {
      const batch = parallelIndices.slice(i, i + concurrency);
      await Promise.all(batch.map((index) => runOne(calls[index], index)));
      if (localSignal.aborted) break;
    }

    return results.filter(Boolean);
  }
}

/**
 * When a tool already delivered a file as its own chat message, drop the
 * matching Markdown link / bare path from the text bubble. Without this the
 * user sees the voice bubble *and* a second, link-rendered player for the same
 * file — the exact duplication a dedicated attachment is meant to remove.
 */
function stripArtifactLinks(text: string, filePaths: string[]): string {
  if (!text || filePaths.length === 0) return text;
  let out = text;
  for (const filePath of filePaths) {
    const escaped = filePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // `[label](path)` / `![alt](path)`, with optional angle brackets.
    out = out.replace(new RegExp(`!?\\[[^\\]]*\\]\\(\\s*<?${escaped}>?\\s*\\)`, 'g'), '');
    // `[label]: path` reference style
    out = out.replace(new RegExp(`^\\s*!?\\[[^\\]]*\\]:\\s*<?${escaped}>?\\s*$`, 'gm'), '');
    // A bare path, optionally wrapped in angle brackets or backticks.
    out = out.replace(new RegExp('`?<?' + escaped + '>?`?', 'g'), '');
  }
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
