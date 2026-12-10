import { Type } from "@sinclair/typebox";
import * as memosDB from '../db/memos.js';
import { logger } from '../util/logger.js';
import { sendToClientByAccountId } from '../websocket/server.js';
import * as messageDB from '../db/message.js';
import { getUserVoiceDir } from '../media/voiceStorage.js';
import { assertPathWithin, PathSandboxError } from '../engine/tools/path-guard.js';
import { transcribeAudio } from '../engine/asr/transcriber.js';
import { payloadToToolResult, type LoomToolDefinition, type ToolExecutionContext } from '../engine/tools/types.js';

// ============ Types ============

interface MemoToolParams {
  action: "get" | "update" | "list" | "transcribe";
  /** 当前会话的账号ID */
  accountId?: string;
  /** 智能体ID */
  agentId?: string;
  /** 备忘录ID */
  memo_id?: string;
  /** 标题 */
  title?: string;
  /** 摘要 */
  summary?: string;
  /** 正文（Markdown） */
  content?: string;
  /** 关键词 */
  keywords?: string[];
  /** 页码 */
  page?: number;
  /** 每页数量 */
  page_size?: number;
  /** 语音文件路径（仅限本账号 voices 目录） */
  voice_path?: string;
  /** 转写语言（可选） */
  language?: string;
}

// ============ Schema ============

const ChatClawMemoSchema = Type.Object({
  action: Type.Union([
    Type.Literal("get"),
    Type.Literal("update"),
    Type.Literal("list"),
    Type.Literal("transcribe"),
  ]),
  /** 当前会话的账号ID */
  accountId: Type.Optional(Type.String()),
  /** 智能体ID */
  agentId: Type.Optional(Type.String()),
  /** 备忘录ID */
  memo_id: Type.Optional(Type.String()),
  /** 标题 */
  title: Type.Optional(Type.String()),
  /** 摘要 */
  summary: Type.Optional(Type.String()),
  /** 正文（Markdown） */
  content: Type.Optional(Type.String()),
  /** 关键词 */
  keywords: Type.Optional(Type.Array(Type.String())),
  /** 页码 */
  page: Type.Optional(Type.Number()),
  /** 每页数量 */
  page_size: Type.Optional(Type.Number()),
  /** 语音文件路径（仅限本账号 voices 目录） */
  voice_path: Type.Optional(Type.String()),
  /** 转写语言（可选） */
  language: Type.Optional(Type.String()),
});

// ============ Tool Registration ============

async function dispatchMemoAction(
  params: MemoToolParams,
  ctx?: ToolExecutionContext,
): Promise<any> {
  if (ctx) {
    // Server-side identity always wins over any model-supplied accountId/agentId.
    params = { ...params, accountId: ctx.accountId, agentId: ctx.agentId };
  }
  switch (params.action) {
    case "get":
      return await handleGet(params);
    case "update":
      return await handleUpdate(params);
    case "list":
      return await handleList(params);
    case "transcribe":
      return await handleTranscribe(params, ctx);
    default:
      return { error: `Unknown action: ${params.action}` };
  }
}

const MEMO_TOOL_DESCRIPTION =
  "LoomCraft 语音备忘工具：获取、更新、列出备忘录，并使用内置 ASR 将语音转写为文本。" +
  "【语音整理】请优先调用 action=transcribe（传 memo_id 或 voice_path）获取转写文本，再调用 action=update 写回整理结果，" +
  "不要自行尝试用宿主机读写工具读取语音文件。";

export function createMemoTool(): LoomToolDefinition<MemoToolParams> {
  return {
    name: "loomcraft_memo",
    description: MEMO_TOOL_DESCRIPTION,
    parameters: ChatClawMemoSchema as unknown as Record<string, unknown>,
    requiredPermissions: ["agent:chat"],
    // `list` / `transcribe` without memo_id have no ownership target; the gate skips empty ids.
    ownership: [{ paramName: "memo_id", kind: "memo" }],
    concurrency: "serial",
    async execute(params, ctx: ToolExecutionContext) {
      const bound: MemoToolParams = {
        ...params,
        accountId: ctx.accountId,
        agentId: ctx.agentId,
      };
      try {
        return payloadToToolResult(await dispatchMemoAction(bound, ctx));
      } catch (err: any) {
        logger.error(`loomcraft_memo[${params.action}] failed: ${err}`);
        return payloadToToolResult({ error: err?.message ?? String(err) });
      }
    },
  };
}

export function registerMemoTools(registry: {
  register(tool: LoomToolDefinition<any>): void;
}): void {
  registry.register(createMemoTool());
}

// ============ Handlers ============

async function handleGet(params: MemoToolParams): Promise<any> {
  const accountId = getAccountIdFromParams(params);
  const memoId = params.memo_id;

  if (!memoId) {
    return { error: "memo_id is required" };
  }

  if (!accountId) {
    return { error: "accountId is required" };
  }

  const memo = await memosDB.getMemoById(memoId);

  if (!memo) {
    return { error: `Memo not found: ${memoId}` };
  }

  // 验证归属
  if (memo.accountId !== accountId) {
    return { error: "Not authorized" };
  }

  return {
    id: memo.id,
    account_id: memo.accountId,
    agent_id: memo.agentId,
    title: memo.title,
    summary: memo.summary,
    content: memo.content,
    keywords: JSON.parse(memo.keywords || '[]'),
    voice_url: memo.voiceUrl,
    voice_path: memo.voicePath,
    original_text: memo.originalText,
    status: memo.status,
    created_at: memo.createdAt,
    updated_at: memo.updatedAt,
  };
}

async function handleUpdate(params: MemoToolParams): Promise<any> {
  const accountId = getAccountIdFromParams(params);
  const memoId = params.memo_id;

  if (!memoId) {
    return { error: "memo_id is required" };
  }

  if (!accountId) {
    return { error: "accountId is required" };
  }

  const memo = await memosDB.getMemoById(memoId);

  if (!memo) {
    return { error: `Memo not found: ${memoId}` };
  }

  // 验证归属
  if (memo.accountId !== accountId) {
    return { error: "Not authorized" };
  }

  // 构建更新参数
  const updates: memosDB.UpdateMemoParams = {
    status: 'completed',
  };

  if (params.title !== undefined) updates.title = params.title;
  if (params.summary !== undefined) updates.summary = params.summary;
  if (params.content !== undefined) updates.content = params.content;
  if (params.keywords !== undefined) updates.keywords = params.keywords;

  const updated = await memosDB.updateMemo(memoId, updates);

  if (!updated) {
    return { error: "Failed to update memo" };
  }

  // 推送整理结果给用户
  pushMemoToClient(accountId, updated);

  return {
    ok: true,
    id: updated.id,
    updated: true,
  };
}

async function handleList(params: MemoToolParams): Promise<any> {
  const accountId = getAccountIdFromParams(params);

  if (!accountId) {
    return { error: "accountId is required" };
  }

  const page = params.page || 1;
  const pageSize = params.page_size || 20;

  const result = await memosDB.queryMemos({
    accountId,
    page,
    pageSize,
  });

  return {
    data: result.data.map(formatMemo),
    total: result.total,
    page: result.page,
    page_size: result.pageSize,
    total_pages: result.totalPages,
  };
}

async function handleTranscribe(
  params: MemoToolParams,
  ctx?: ToolExecutionContext,
): Promise<any> {
  const accountId = getAccountIdFromParams(params);
  if (!accountId) {
    return { ok: false, error: "accountId is required" };
  }

  let voicePath = String(params.voice_path || '').trim();
  if (!voicePath && params.memo_id) {
    const memo = await memosDB.getMemoById(params.memo_id);
    if (!memo) return { ok: false, error: `Memo not found: ${params.memo_id}` };
    if (memo.accountId !== accountId && !ctx?.isSuperAdmin) {
      return { ok: false, code: 'PERMISSION_DENIED', error: "Not authorized" };
    }
    voicePath = String(memo.voicePath || '').trim();
  }
  if (!voicePath) {
    return { ok: false, error: "memo_id 或 voice_path 至少需要一个" };
  }

  let target: string;
  try {
    target = assertPathWithin(voicePath, [getUserVoiceDir(accountId)]);
  } catch (err) {
    return {
      ok: false,
      code: err instanceof PathSandboxError ? 'PATH_DENIED' : 'TRANSCRIBE_ERROR',
      error: `voice_path 越界：仅允许访问本账号 voices 目录（${
        err instanceof Error ? err.message : String(err)
      }）`,
    };
  }

  const result = await transcribeAudio({
    filePath: target,
    language: params.language,
    signal: ctx?.signal,
  });
  if (!result.ok) {
    return {
      ok: false,
      code: result.mode === 'unconfigured' ? 'ASR_NOT_CONFIGURED' : 'ASR_FAILED',
      mode: result.mode,
      fallback: result.fallback,
      error: result.error || result.guidance,
      guidance: result.guidance,
    };
  }
  return {
    ok: true,
    mode: result.mode,
    model: result.model,
    text: result.text,
    duration_ms: result.durationMs,
  };
}

// ============ Push to Client ============
function pushMemoToClient(accountId: string, memo: memosDB.Memo): void {
  const memoPayload = {
    memo_id: memo.id,
    title: memo.title,
    summary: memo.summary,
    content: memo.content,
  };

  sendToClientByAccountId(accountId, {
    type: "memo",
    data: {
      id: memo.id,
      agent_id: memo.agentId,
      title: memo.title,
      summary: memo.summary,
      content: memo.content,
      keywords: JSON.parse(memo.keywords || '[]'),
      voiceUrl: memo.voiceUrl,
      originalText: memo.originalText,
      createdAt: memo.createdAt,
      isMemo: true,
    },
  });

  void messageDB.createMessage({
    accountId,
    agentId: memo.agentId,
    direction: 'outbound',
    contentType: 'memo_result',
    content: JSON.stringify(memoPayload),
  }).then((savedMsg) => {
    sendToClientByAccountId(accountId, {
      type: "message",
      id: savedMsg.id,
      agent_id: memo.agentId,
      direction: 'outbound',
      contentType: 'memo_result',
      content: savedMsg.content,
      memo_id: memo.id,
      title: memo.title,
      summary: memo.summary,
      timestamp: savedMsg.createdAt,
      read: savedMsg.read,
    });
  }).catch((err) => {
    logger.error(`Failed to push memo result message: ${err}`);
  });

  logger.info(`Memo pushed to client: ${memo.id}`);
}

// ============ Helpers ============

function getAccountIdFromParams(params: MemoToolParams): string | null {
  if (!params.accountId) {
    return null;
  }
  return params.accountId.trim() || null;
}

function formatMemo(memo: memosDB.Memo) {
  return {
    id: memo.id,
    agent_id: memo.agentId,
    title: memo.title,
    summary: memo.summary,
    keywords: JSON.parse(memo.keywords || '[]'),
    voice_url: memo.voiceUrl,
    status: memo.status,
    created_at: memo.createdAt,
  };
}
