import type { ThinkingLevel, TokenUsage } from './llm/types.js';

/** Activity states broadcast to the web console / app via WebSocket. */
export type AgentActivityStatus =
  | 'idle'
  | 'thinking'
  | 'tool'
  | 'answering'
  | 'succeeded'
  | 'failed'
  | 'stopping';

export interface AgentActivityEvent {
  status: AgentActivityStatus;
  label?: string;
  toolName?: string;
  updatedAt: number;
}

export interface TurnMedia {
  type: 'image' | 'audio' | 'video' | 'file';
  fileName: string;
  filePath: string;
  mimeType: string;
}

export interface TurnStreamDelta {
  turnId: string;
  /** 1-based step the delta belongs to. Optional so旧客户端/旧调用方零改动。 */
  step?: number;
  channel: 'text' | 'thinking';
  delta: string;
}

/** 工具调用在轨迹中的语义分类（前端据此取图标与配色）。 */
export type TraceToolCategory =
  | 'read' // 读文件、读云文档、读技能、读上传件
  | 'write' // 新建/覆写/批量写入文件、写云文档
  | 'edit' // 局部替换编辑文件
  | 'delete' // 删除文件/项目/文档
  | 'search' // 列目录、记忆检索、联网搜索
  | 'build' // 校验、构建、发布、导出 Word/封面
  | 'command' // admin_exec 宿主机命令
  | 'web' // web_fetch / browser_fetch 抓网页
  | 'media' // ASR 语音转写、TTS 语音合成
  | 'memory' // 长期记忆读取/追加
  | 'other';

/** 单个文件的变更摘要；`path` 始终是相对路径或逻辑文件名。 */
export interface TraceFileChangeSummary {
  path: string;
  op: 'read' | 'write' | 'edit' | 'delete' | 'list';
  /** 如 "L1-L120" */
  lineRange?: string;
  addedLines?: number;
  removedLines?: number;
  bytes?: number;
}

/** `edit_file` 专用前后对比片段（两侧均已脱敏并截断）。 */
export interface TraceEditDiff {
  path: string;
  oldText: string;
  newText: string;
}

/** 工具调用的语义化展示模型（服务端统一生成，前端直接渲染）。 */
export interface ToolCallPresentation {
  category: TraceToolCategory;
  /** 简短中文动作标题，如 "读取文件"、"批量写入 4 个文件"。 */
  title: string;
  /** 主目标标识，如 "app/src/App.vue"、"《产品方案.md》"、"ls -la"。 */
  target?: string;
  /** 工具的细分子动作，如 loomcraft_miniprogram 的 action="edit_file"。 */
  action?: string;
  /** 涉及的文件清单（适用于单文件与 batch_write_files）。 */
  files?: TraceFileChangeSummary[];
  /** edit_file 专用前后对比片段。 */
  diff?: TraceEditDiff;
  /** 脱敏且截断的入参摘要（点击展开查看，≤ 2000 字符）。 */
  argsPreview?: string;
  /** 脱敏且截断的结果摘要（单行短提示，用于卡片副标题）。 */
  resultSummary?: string;
  /** 脱敏且截断的详细输出（点击展开查看，≤ 3000 字符）。 */
  resultPreview?: string;
}

export interface TraceToolCallItem {
  /** toolCallId */
  id: string;
  step: number;
  toolName: string;
  status: 'running' | 'success' | 'error';
  startedAt: number;
  finishedAt?: number;
  durationMs?: number;
  isError?: boolean;
  presentation: ToolCallPresentation;
}

export interface TraceStepItem {
  step: number;
  /** 本步思考文本（持久化时单步 ≤ 8000 字符，总轨迹 ≤ 16000 字符）。 */
  thinking?: string;
  thinkingDurationMs?: number;
  toolCalls: TraceToolCallItem[];
}

export interface TurnTraceSummary {
  stepCount: number;
  toolCallCount: number;
  errorCount: number;
  thinkingChars: number;
  filesRead: number;
  /** 含 write + edit + delete */
  filesWritten: number;
}

/** 一条回合的执行轨迹：实时推送与落库使用同一结构。 */
export interface TurnExecutionTrace {
  version: 1;
  turnId: string;
  model?: string;
  thinkingLevel?: string;
  status: TurnStatus | 'running';
  startedAt: number;
  finishedAt?: number;
  durationMs?: number;
  /**
   * 本回合累计的模型用量。存在这里是为了让「这次交付花了多少 token」能被
   * 逐项目核算，而不只是汇总到智能体级的 lifetime 计数上。
   */
  usage?: { inputTokens: number; outputTokens: number };
  steps: TraceStepItem[];
  summary: TurnTraceSummary;
  /** 若因超过 64 KB 预算裁剪了部分详情，标为 true。 */
  truncated?: boolean;
}

/** 单工具粒度的开始/结束事件（`started` / `finished`）。 */
export interface TurnToolEvent {
  turnId: string;
  step: number;
  phase: 'started' | 'finished';
  toolCallId: string;
  toolName: string;
  status: 'running' | 'success' | 'error';
  isError?: boolean;
  durationMs?: number;
  presentation: ToolCallPresentation;
  ts: number;
}

/** 回合生命周期事件（`start` / `end`）。 */
export interface TurnLifecycleEvent {
  turnId: string;
  phase: 'start' | 'end';
  model?: string;
  thinkingLevel?: string;
  status?: TurnStatus;
  steps?: number;
  usage?: TokenUsage;
  durationMs?: number;
  ts: number;
}

/** 上下文窗口占用（只读，纯增量帧）。 */
export interface ContextUsageEvent {
  agentId: string;
  sessionId: string;
  estimatedTokens: number;
  contextWindow: number;
  /** estimatedTokens / contextWindow，保留两位小数。 */
  usageRatio: number;
}

/** 自动压缩完成（纯增量帧；summary 已脱敏、已截断）。 */
export interface SessionCompactedEvent {
  agentId: string;
  sessionId: string;
  beforeTokens: number;
  afterTokens: number;
  summaryPreview: string;
}

export interface DeliveredAttachment {
  type: string;
  fileName: string;
  filePath: string;
  contentType?: string;
  /** Duration in milliseconds, carried through to the audio message row. */
  durationMs?: number;
  /** Optional caption/transcript stored as the message content. */
  caption?: string;
}

export interface DeliveredMessage {
  text: string;
  attachments?: DeliveredAttachment[];
  kind?: 'block' | 'final';
  /** 产出该消息的回合 id，可空（兼容旧调用方）。 */
  turnId?: string;
  /** 已脱敏、已裁剪的执行轨迹，可空（纯闲聊无需展示）。 */
  trace?: TurnExecutionTrace;
}

export interface SteerAttachmentMeta {
  type?: string;
  fileUrl: string;
  coverUrl?: string;
  fileName?: string;
  fileSize?: number;
  contentType?: string;
  fileId?: string;
}

export interface SteerMessage {
  id: string;
  requestId?: string;
  text: string;
  displayText?: string;
  media?: TurnMedia[];
  attachments?: SteerAttachmentMeta[];
  enqueuedAt: number;
}

export interface QueuedTurnSummary {
  id: string;
  requestId: string;
  text: string;
  displayText: string;
  attachmentCount: number;
  model?: string;
  enqueuedAt: number;
}

export interface SessionQueueSnapshot {
  accountId: string;
  agentId: string;
  sessionId: string;
  running: boolean;
  paused: boolean;
  queued: QueuedTurnSummary[];
  pendingSteers: Array<{
    id: string;
    requestId?: string;
    text: string;
    displayText: string;
    enqueuedAt: number;
  }>;
}

export interface TurnInput {
  accountId: string;
  agentId: string;
  /**
   * Explicit conversation. Omitted means "the agent's latest session", which is
   * what legacy clients and non-chat surfaces do.
   */
  sessionId?: string;
  /**
   * Project this turn operates on. Two sessions must never edit the same project
   * concurrently, so the engine serialises those turns on this key.
   */
  projectId?: string;
  text: string;
  source: 'chat' | 'project' | 'document' | 'memo' | 'system';
  media?: TurnMedia[];
  /** `'__default__'` explicitly clears a previous session model override. */
  modelOverride?: string;
  metadata?: Record<string, unknown>;
  onStreamDelta?: (evt: TurnStreamDelta) => void;
  onActivity?: (evt: AgentActivityEvent) => void;
  /** Turn 生命周期（start/end），用于实时轨迹卡片与落库。 */
  onTurnEvent?: (evt: TurnLifecycleEvent) => void;
  /** 单工具粒度的开始/结束事件。 */
  onToolEvent?: (evt: TurnToolEvent) => void;
  /**
   * 上下文窗口占用变化（每步组装上下文后触发）。纯增量回调：旧的调用方不实现即可，
   * 不影响任何既有语义。
   */
  onContextUsage?: (evt: ContextUsageEvent) => void;
  /** 自动压缩完成（摘要已脱敏）。纯增量回调。 */
  onSessionCompacted?: (evt: SessionCompactedEvent) => void;
  onDeliverMessage?: (msg: DeliveredMessage) => Promise<void>;
  /** Pulls any mid-turn user steering messages queued for this session. */
  drainSteerMessages?: () => SteerMessage[];
  /** Invoked when mid-turn steering messages are injected into the active turn. */
  onSteerApplied?: (steers: SteerMessage[], step: number) => Promise<void> | void;
}

export type TurnStatus = 'completed' | 'aborted' | 'failed' | 'max_steps_reached' | 'max_tokens';

export interface TurnResult {
  turnId: string;
  /** Conversation that actually ran (resolved even when the caller omitted one). */
  sessionId?: string;
  status: TurnStatus;
  finalText: string;
  steps: number;
  usage: { inputTokens: number; outputTokens: number };
  error?: string;
  modelId?: string;
}

export interface AgentSessionPreference {
  model: string;
}

export interface AgentEngine {
  runTurn(input: TurnInput): Promise<TurnResult>;
  abortTurn(accountId: string, agentId: string, sessionId?: string): boolean;
  isBusy(accountId: string, agentId: string, sessionId?: string): boolean;
  /** Conversations of this agent currently running a turn (optional capability). */
  runningSessionIds?(accountId: string, agentId: string): string[];
  /** Inject a mid-turn steering message into an active turn (returns null if session is idle). */
  pushSteer?(
    accountId: string,
    agentId: string,
    sessionId: string,
    steer: Omit<SteerMessage, 'id' | 'enqueuedAt'>,
  ): SteerMessage | null;
  /** Snapshot of queued turns and pending mid-turn steering messages for a session. */
  getQueueSnapshot?(accountId: string, agentId: string, sessionId: string): SessionQueueSnapshot;
  resetSession(accountId: string, agentId: string): Promise<void>;
  getSessionPreference(accountId: string, agentId: string): Promise<AgentSessionPreference>;
  setSessionPreference(
    accountId: string,
    agentId: string,
    pref: { model?: string },
  ): Promise<void>;
}

export type { TokenUsage, ThinkingLevel };
