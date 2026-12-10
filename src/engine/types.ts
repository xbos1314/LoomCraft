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
  channel: 'text' | 'thinking';
  delta: string;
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
  thinkingLevelOverride?: ThinkingLevel;
  metadata?: Record<string, unknown>;
  onStreamDelta?: (evt: TurnStreamDelta) => void;
  onActivity?: (evt: AgentActivityEvent) => void;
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
  thinkingLevel: string;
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
    pref: { model?: string; thinkingLevel?: string },
  ): Promise<void>;
}

export type { TokenUsage, ThinkingLevel };
