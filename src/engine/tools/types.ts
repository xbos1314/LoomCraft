/** Tool contracts shared by the pipeline, registry and built-in tools. */

export interface ToolExecutionContext {
  readonly turnId: string;
  readonly step: number;
  /** Injected by the authenticated session — never taken from model arguments. */
  readonly accountId: string;
  readonly username: string;
  readonly agentId: string;
  readonly isSuperAdmin: boolean;
  readonly permissions: ReadonlySet<string>;
  /** `<DATA_DIR>/workspaces/<agentId>` */
  readonly workspaceDir: string;
  readonly signal: AbortSignal;
}

/**
 * A file a tool produced that should reach the user as its own chat message
 * (a voice bubble, an image, …) instead of only being described in text.
 * The turn loop collects these and hands them to the surface's delivery
 * adapter, which owns storage, persistence and the websocket frame.
 */
export interface ToolArtifact {
  type: 'audio' | 'image' | 'video' | 'file';
  /** Absolute path inside the caller's storage; the adapter re-homes it. */
  filePath: string;
  fileName: string;
  /** Duration in milliseconds, when the producer knows it. */
  durationMs?: number;
  /** Short caption/transcript carried by the artifact message rather than the text bubble. */
  caption?: string;
}

export interface ToolExecResult {
  ok: boolean;
  /** Text handed back to the model (JSON encoded when structured). */
  content: string;
  isError?: boolean;
  error?: string;
  code?: string;
  durationMs?: number;
  data?: unknown;
  /** Deliverables to surface in chat as dedicated messages. */
  artifacts?: ToolArtifact[];
}

export type ToolConcurrency = 'parallel' | 'serial';

export interface LoomToolDefinition<TParams = Record<string, unknown>> {
  name: string;
  description: string;
  /** JSON Schema (TypeBox generated). */
  parameters: Record<string, unknown>;
  requiredPermissions?: string[];
  superAdminOnly?: boolean;
  /** `serial` for write/build operations that must not interleave. */
  concurrency?: ToolConcurrency;
  /** Tools that should always be audited even on success. */
  audit?: boolean;
  /** Argument names that must resolve inside `resolvePathRoots()`. */
  pathArgs?: string[];
  /** Absolute roots a path argument is allowed to resolve into. */
  resolvePathRoots?: (params: Record<string, unknown>, ctx: ToolExecutionContext) => string[];
  /** Ownership targets verified by the pipeline before execution. */
  ownership?: Array<{
    paramName: string;
    kind: 'project' | 'document' | 'memo';
  }>;
  execute(params: TParams, ctx: ToolExecutionContext): Promise<ToolExecResult>;
}

export function toolOk(data: unknown): ToolExecResult {
  let content: string;
  if (typeof data === 'string') {
    content = data;
  } else {
    try {
      content = JSON.stringify(data ?? null, null, 2);
    } catch {
      content = String(data);
    }
  }
  return { ok: true, content, data };
}

/**
 * Adapt a legacy business-tool payload (`{ ok, error, ... }`) to `ToolExecResult`.
 * Payloads that only carry `error` (no `ok` field) are treated as failures.
 */
export function payloadToToolResult(payload: unknown): ToolExecResult {
  let content: string;
  if (typeof payload === 'string') {
    content = payload;
  } else {
    try {
      content = JSON.stringify(payload ?? null, null, 2);
    } catch {
      content = String(payload);
    }
  }
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const record = payload as Record<string, unknown>;
    const explicitOk = typeof record.ok === 'boolean' ? record.ok : undefined;
    const message = typeof record.error === 'string' ? record.error : undefined;
    const failed = explicitOk === false || (explicitOk === undefined && Boolean(message));
    if (failed) {
      return {
        ok: false,
        content,
        isError: true,
        error: message || '工具执行失败',
        code: typeof record.code === 'string' ? record.code : 'TOOL_ERROR',
        data: payload,
      };
    }
  }
  return { ok: true, content, data: payload };
}

export function toolError(message: string, code = 'TOOL_ERROR'): ToolExecResult {  return {
    ok: false,
    content: JSON.stringify({ ok: false, error: message, code }, null, 2),
    isError: true,
    error: message,
    code,
  };
}

export function hasToolPermission(ctx: ToolExecutionContext, tool: LoomToolDefinition): boolean {
  if (tool.superAdminOnly && !ctx.isSuperAdmin) return false;
  if (!tool.requiredPermissions || tool.requiredPermissions.length === 0) return true;
  if (ctx.isSuperAdmin || ctx.permissions.has('*')) return true;
  return tool.requiredPermissions.every((perm) => ctx.permissions.has(perm));
}
