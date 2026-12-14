import * as platformDB from '../../db/platform.js';
import * as miniprogramDB from '../../db/miniprograms.js';
import * as documentsDB from '../../db/documents.js';
import * as memosDB from '../../db/memos.js';
import { getMaxToolOutputBytes } from '../../config/env.js';
import { logger } from '../../util/logger.js';
import type { ToolExecResult, ToolExecutionContext, LoomToolDefinition } from './types.js';
import { assertPathWithin, PathSandboxError } from './path-guard.js';
import { getToolRegistry, type ToolRegistry } from './registry.js';

/**
 * Multi-gate tool pipeline (doc 04 §2):
 *
 *   AuthGate → IdentityBindGate → Ownership/PathSandboxGate → Execute → OutputGuard/AuditGate
 *
 * There is no host-level `read/write/exec` tool: everything the model can touch is
 * a registered, permission-filtered, ownership-checked, path-sandboxed tool.
 */

export type AuditWriter = (entry: {
  accountId: string;
  username?: string;
  action: string;
  targetType?: string;
  targetId?: string;
  detail?: Record<string, unknown>;
}) => Promise<void>;

export interface ToolPipelineOptions {
  registry?: ToolRegistry;
  audit?: AuditWriter;
  maxOutputBytes?: number;
}

export interface ExecuteToolParams {
  toolName: string;
  argumentsJson: string;
  ctx: ToolExecutionContext;
}

const HIGH_RISK_TOOLS = new Set(['admin_exec', 'delete_file', 'batch_write_files', 'build']);

export class ToolPipeline {
  private readonly registry: ToolRegistry;
  private readonly audit: AuditWriter;
  private readonly maxOutputBytes: number;

  constructor(options: ToolPipelineOptions = {}) {
    this.registry = options.registry || getToolRegistry();
    this.audit =
      options.audit ||
      (async (entry) => {
        await platformDB.appendAuditLog(entry);
      });
    this.maxOutputBytes = options.maxOutputBytes ?? getMaxToolOutputBytes();
  }

  async execute(params: ExecuteToolParams): Promise<ToolExecResult> {
    const startedAt = Date.now();
    const { ctx } = params;
    const tool = this.registry.get(params.toolName);

    // ---- Gate 0: unknown / invisible tool ----
    if (!tool) {
      await this.writeAudit(ctx, {
        action: 'tool.denied_unknown',
        targetType: 'tool',
        targetId: params.toolName,
        detail: {},
      });
      return denied(`未注册的工具：${params.toolName}`);
    }

    // ---- Gate 1: AuthGate ----
    if (tool.superAdminOnly && !ctx.isSuperAdmin) {
      await this.writeAudit(ctx, {
        action: 'tool.denied_superadmin',
        targetType: 'tool',
        targetId: tool.name,
        detail: {},
      });
      return denied(`该工具仅超级管理员可用：${tool.name}`, 'PERMISSION_DENIED');
    }
    if (tool.requiredPermissions?.length) {
      const allowed = ctx.isSuperAdmin || ctx.permissions.has('*');
      const missing = tool.requiredPermissions.filter((perm) => !allowed && !ctx.permissions.has(perm));
      if (missing.length > 0) {
        await this.writeAudit(ctx, {
          action: 'tool.denied_permission',
          targetType: 'tool',
          targetId: tool.name,
          detail: { missing },
        });
        return denied(`权限不足：缺少 ${missing.join(', ')}`, 'PERMISSION_DENIED');
      }
    }

    // ---- argument parsing ----
    let args: Record<string, unknown>;
    try {
      const parsed = JSON.parse(params.argumentsJson || '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return denied('工具参数必须是 JSON 对象', 'INVALID_ARGUMENTS');
      }
      args = parsed as Record<string, unknown>;
    } catch {
      return denied('工具参数不是合法 JSON', 'INVALID_ARGUMENTS');
    }

    // ---- Gate 2: IdentityBindGate (horizontal privilege escalation) ----
    if (Object.prototype.hasOwnProperty.call(args, 'accountId')) {
      const declared = String(args.accountId ?? '').trim();
      if (declared && declared !== ctx.accountId && !ctx.isSuperAdmin) {
        await this.writeAudit(ctx, {
          action: 'tool.denied_identity',
          targetType: 'tool',
          targetId: tool.name,
          detail: { declaredAccountId: declared },
        });
        return denied('禁止以其他账号身份调用工具', 'PERMISSION_DENIED');
      }
      if (declared && declared !== ctx.accountId) {
        // Even super admins are pinned to the session identity for ownership-bound tools.
        args.accountId = ctx.accountId;
      }
    }
    args.accountId = ctx.accountId;
    if (Object.prototype.hasOwnProperty.call(args, 'agentId')) {
      const declaredAgent = String(args.agentId ?? '').trim();
      if (declaredAgent && declaredAgent !== ctx.agentId && !ctx.isSuperAdmin) {
        await this.writeAudit(ctx, {
          action: 'tool.denied_agent_identity',
          targetType: 'tool',
          targetId: tool.name,
          detail: { declaredAgentId: declaredAgent },
        });
        return denied('禁止以其他智能体身份调用工具', 'PERMISSION_DENIED');
      }
      args.agentId = ctx.agentId;
    }

    // ---- Gate 3a: OwnershipGate ----
    if (tool.ownership?.length) {
      for (const binding of tool.ownership) {
        const targetId = String(args[binding.paramName] ?? '').trim();
        if (!targetId) continue;
        const allowed = await this.checkOwnership(ctx, binding.kind, targetId);
        if (!allowed) {
          await this.writeAudit(ctx, {
            action: 'tool.denied_ownership',
            targetType: binding.kind,
            targetId,
            detail: { tool: tool.name },
          });
          return denied(`无权访问该${ownershipLabel(binding.kind)}：${targetId}`, 'PERMISSION_DENIED');
        }
      }
    }

    // ---- Gate 3b: PathSandboxGate ----
    if (tool.pathArgs?.length) {
      for (const argName of tool.pathArgs) {
        const rawPath = args[argName];
        if (typeof rawPath !== 'string' || !rawPath.trim()) continue;
        const roots = tool.resolvePathRoots?.(args, ctx) ?? [ctx.workspaceDir];
        try {
          args[argName] = assertPathWithin(rawPath, roots, { allowMissingLeaf: true });
        } catch (err) {
          const message = err instanceof PathSandboxError ? err.message : String(err);
          await this.writeAudit(ctx, {
            action: 'tool.denied_path',
            targetType: 'tool',
            targetId: tool.name,
            detail: { argName, path: rawPath },
          });
          return denied(`路径校验失败：${message}`, 'PATH_DENIED');
        }
      }
    }

    // ---- Gate 4: Execute ----
    let result: ToolExecResult;
    try {
      result = await tool.execute(args, ctx);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.warn(`Tool ${tool.name} threw: ${message}`);
      result = { ok: false, content: JSON.stringify({ ok: false, error: message }), isError: true, error: message };
    }

    // ---- Gate 5: OutputGuard (secret redaction + truncation) ----
    result = await this.guardOutput(result, ctx);

    // ---- Gate 5b: AuditGate ----
    if (!result.ok || tool.audit || HIGH_RISK_TOOLS.has(tool.name)) {
      await this.writeAudit(ctx, {
        action: result.ok ? 'tool.executed' : 'tool.failed',
        targetType: 'tool',
        targetId: tool.name,
        detail: { ok: result.ok, step: ctx.step, durationMs: Date.now() - startedAt },
      });
    }

    return { ...result, durationMs: Date.now() - startedAt };
  }

  private async checkOwnership(
    ctx: ToolExecutionContext,
    kind: 'project' | 'document' | 'memo',
    targetId: string,
  ): Promise<boolean> {
    try {
      if (kind === 'project') {
        const project = await miniprogramDB.getMiniprogramByAppId(targetId);
        if (!project) return true; // not created yet: tools return "not found" themselves
        // 写权只属于作者与管理员（超管 / project:manage_all）。ACL 授权只开放访问，
        // 不构成写权限——这与 HTTP 层 getUserProjectAccessLevel 的口径必须一致。
        const isAdmin = ctx.isSuperAdmin || ctx.permissions.has('project:manage_all') || ctx.permissions.has('*');
        return project.accountId === ctx.accountId || isAdmin;
      }
      if (kind === 'document') {
        const doc = await documentsDB.getDocumentById(targetId);
        if (!doc) return true;
        return doc.accountId === ctx.accountId || ctx.isSuperAdmin;
      }
      const memo = await memosDB.getMemoById(targetId);
      if (!memo) return true;
      return memo.accountId === ctx.accountId || ctx.isSuperAdmin;
    } catch (err) {
      logger.warn(`Ownership check failed for ${kind}/${targetId}: ${String(err)}`);
      return false;
    }
  }

  private async guardOutput(result: ToolExecResult, ctx: ToolExecutionContext): Promise<ToolExecResult> {
    let content = String(result.content ?? '');
    content = await redactSecrets(content);
    if (Buffer.byteLength(content, 'utf8') > this.maxOutputBytes) {
      const buffer = Buffer.from(content, 'utf8');
      const head = buffer.subarray(0, Math.floor(this.maxOutputBytes * 0.6)).toString('utf8');
      const tail = buffer
        .subarray(buffer.length - Math.floor(this.maxOutputBytes * 0.35))
        .toString('utf8');
      content = `${head}\n\n... [输出过长已截断，请使用行范围分段读取] ...\n\n${tail}`;
    }
    return { ...result, content };
  }

  private async writeAudit(
    ctx: ToolExecutionContext,
    entry: {
      action: string;
      targetType?: string;
      targetId?: string;
      detail?: Record<string, unknown>;
    },
  ): Promise<void> {
    try {
      await this.audit({
        accountId: ctx.accountId,
        username: ctx.username,
        action: entry.action,
        targetType: entry.targetType,
        targetId: entry.targetId,
        detail: { ...entry.detail, turnId: ctx.turnId, agentId: ctx.agentId },
      });
    } catch (err) {
      logger.warn(`Failed to write tool audit log: ${String(err)}`);
    }
  }
}

function ownershipLabel(kind: 'project' | 'document' | 'memo'): string {
  if (kind === 'project') return '项目';
  if (kind === 'document') return '文档';
  return '备忘';
}

function denied(message: string, code = 'PERMISSION_DENIED'): ToolExecResult {
  return {
    ok: false,
    content: JSON.stringify({ ok: false, error: message, code }, null, 2),
    isError: true,
    error: message,
    code,
  };
}

/** Mask any secret that leaked into tool output. */
export async function redactSecrets(text: string): Promise<string> {
  let out = text;
  const secrets = new Set<string>();
  for (const key of ['LOOMCRAFT_TOKEN_SECRET', 'LOOMCRAFT_MASTER_KEY', 'LOOMCRAFT_DOWNLOAD_SECRET']) {
    const value = (process.env[key] || '').trim();
    if (value.length >= 8) secrets.add(value);
  }
  try {
    const providers = await platformDB.listModelProviders();
    const { resolveApiKey } = await import('../llm/model-registry.js');
    for (const provider of providers) {
      const key = resolveApiKey(provider);
      if (key && key.length >= 8) secrets.add(key);
    }
  } catch {
    // provider lookup failures must never break tool output
  }
  for (const secret of secrets) {
    if (out.includes(secret)) {
      out = out.split(secret).join('***REDACTED***');
    }
  }
  return out.replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, 'sk-***REDACTED***');
}

let singleton: ToolPipeline | null = null;

export function getToolPipeline(): ToolPipeline {
  if (!singleton) singleton = new ToolPipeline();
  return singleton;
}

export function setToolPipeline(pipeline: ToolPipeline | null): void {
  singleton = pipeline;
}
