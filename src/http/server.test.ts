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
