import { describe, expect, it } from 'vitest';
import fs from 'node:fs';

const serverSource = fs.readFileSync(new URL('./server.ts', import.meta.url), 'utf8');
const websocketSource = fs.readFileSync(new URL('../websocket/server.ts', import.meta.url), 'utf8');
const petHandlerSource = fs.readFileSync(new URL('../pets/http-handlers.ts', import.meta.url), 'utf8');

describe('files batch delete route', () => {
  it('routes POST /files/batch-delete to an authenticated batch delete handler', () => {
    expect(serverSource).toContain('parsedUrl.pathname === "/files/batch-delete" && req.method === "POST"');
    expect(serverSource).toContain('await handleBatchDeleteFiles(res, req, ctx)');
  });

  it('validates file_ids and returns deleted and failed ids', () => {
    expect(serverSource).toContain('async function handleBatchDeleteFiles');
    expect(serverSource).toContain('parseBody<{ file_ids?: unknown }>');
    expect(serverSource).toContain('Array.isArray(body.file_ids)');
    expect(serverSource).toContain('fileStorage.deleteLocalFile(fileId, fileRecord.accountId)');
    expect(serverSource).toContain('await filesDB.deleteFileRecordByFileId(fileId)');
    expect(serverSource).toContain('sendJson(res, 200, { deleted, failed })');
  });
});

describe('请求体大小上限', () => {
  it('默认 1 MB，上传路径显式放宽', () => {
    expect(serverSource).toContain('parseBody<UploadBody>(req, UPLOAD_BODY_LIMIT)');
    expect(serverSource).toContain('export async function parseBody<T>(req: http.IncomingMessage, limit: number = DEFAULT_BODY_LIMIT)');
    // 413 之后必须让客户端关连接，否则未读完的剩余字节会被当成下一个请求
    expect(serverSource).toContain('if (err.statusCode === 413) res.setHeader("Connection", "close")');
  });
});

describe('登录凭证信封接线', () => {
  it('暴露公钥、按信封解密、并在页面上注入快照', () => {
    expect(serverSource).toContain('parsedUrl.pathname === "/auth/pubkey"');
    expect(serverSource).toContain('openCredentialEnvelope({ kid: body.kid, credential: body.credential })');
    expect(serverSource).toContain('code: "ENCRYPTION_REQUIRED"');
    // 注入走静态资源管线的 transform 钩子，这样 ETag 基于注入后的内容
    expect(serverSource).toContain('transform: injectCredentialKeys');
  });

  it('会话 Cookie 与安全头按连接类型决定', () => {
    expect(serverSource).toContain('buildAuthCookie(token, isTransportSecure(req))');
    expect(serverSource).toContain('buildClearedAuthCookie(isTransportSecure(req))');
    expect(serverSource).toContain('applySecurityHeaders(res, req)');
  });
});

describe('Codex 接入移除与智能体活动广播', () => {
  it('已移除 /codex/* 路由与 subscribe_codex_* 协议，保留智能体实时活动广播', () => {
    expect(serverSource).not.toContain('/codex/projects');
    expect(websocketSource).not.toContain('subscribe_codex_session');
    expect(websocketSource).not.toContain('subscribe_codex_overview');
    expect(websocketSource).toContain('agent_activity_overview_snapshot');
    expect(websocketSource).toContain('agentActivityPublisher.subscribe');
  });
});

describe('账号宠物资源接口', () => {
  it('提供账号宠物列表、选择、manifest 和不可变公开帧图路由', () => {
    expect(serverSource).toContain('parsedUrl.pathname === "/pets" && req.method === "GET"');
    expect(serverSource).toContain('parsedUrl.pathname === "/pets/selected" && req.method === "PUT"');
    expect(serverSource).toContain('parsedUrl.pathname.match(/^\\/pets\\/[^/]+\\/manifest$/)');
    expect(serverSource).toContain('parsedUrl.pathname.match(/^\\/pets\\/assets\\/[^/]+$/)');
    expect(petHandlerSource).toContain('Cache-Control", "public, max-age=86400, must-revalidate"');
  });
});

describe('宣传片渲染的异步任务接线', () => {
  const projectHandlersSource = fs.readFileSync(new URL('./project-handlers.ts', import.meta.url), 'utf8');

  it('视频渲染立刻返回 202 + job_id，不再同步等完 140 秒', () => {
    // 分钟级的同步请求会被 nginx 的 proxy_read_timeout 提前切断，前端看到 504
    expect(projectHandlersSource).toContain('startPromoRenderJob({');
    expect(projectHandlersSource).toContain('sendJson(res, 202, {');
    expect(projectHandlersSource).toContain('kind: \'video\'');
  });

  it('提供按 job_id 轮询与 current 复用查询的只读接口', () => {
    expect(serverSource).toContain('parsedUrl.pathname.match(/^\\/api\\/promo\\/[^/]+\\/render-jobs\\/[^/]+$/) && req.method === "GET"');
    expect(serverSource).toContain('await handlePromoRenderJobGet(res, req, parsedUrl, ctx)');
    expect(projectHandlersSource).toContain("if (jobId === 'current')");
    expect(projectHandlersSource).toContain("reason: 'render_job_not_found'");
  });
});
