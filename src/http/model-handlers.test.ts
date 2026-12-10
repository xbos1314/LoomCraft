import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import * as platformDB from '../db/platform.js';
import { getSecretBox, resetSecretBoxForTests } from '../engine/crypto/secret-box.js';
import {
  buildModelsOverviewPayload,
  handleModelItemCreate,
  handleModelItemDelete,
  handleModelItemUpdate,
  handleModelProviderCreate,
  handleModelProviderDelete,
  handleModelProviderUpdate,
  handleModelsOverview,
  handleModelsUpdateDefaults,
  maskApiKey,
  normalizeProviderId,
} from './model-handlers.js';

function createMockReq(body?: unknown): any {
  const payload = body === undefined ? '' : JSON.stringify(body);
  return Readable.from(payload ? [Buffer.from(payload, 'utf8')] : []);
}

function createMockRes() {
  let status = 200;
  let body = '';
  const headers: Record<string, string> = {};
  const res: any = {
    writeHead(code: number, hdrs?: Record<string, string>) {
      status = code;
      if (hdrs) Object.assign(headers, hdrs);
    },
    setHeader(k: string, v: string) {
      headers[k] = v;
    },
    end(chunk?: string | Buffer) {
      if (chunk) body += chunk.toString();
    },
    get status() {
      return status;
    },
    json() {
      return JSON.parse(body || '{}');
    },
  };
  return res;
}

function parsed(pathname: string) {
  return { pathname, searchParams: new URLSearchParams() } as any;
}

describe('model-handlers (platform.db backed)', () => {
  let tmpDir = '';
  const envKeys = ['LOOMCRAFT_DATA_DIR', 'LOOMCRAFT_MASTER_KEY', 'LOOMCRAFT_TOKEN_SECRET'] as const;
  const prevEnv: Record<string, string | undefined> = {};

  const adminCtx = { accountId: 'acc_admin_model_test', username: 'admin_test' } as any;
  const memberCtx = { accountId: 'acc_member_model_test', username: 'member_test' } as any;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-model-test-'));
    for (const key of envKeys) prevEnv[key] = process.env[key];
    process.env.LOOMCRAFT_DATA_DIR = tmpDir;
    process.env.LOOMCRAFT_MASTER_KEY = 'model-handlers-test-master';
    delete process.env.LOOMCRAFT_TOKEN_SECRET;
    platformDB.resetPlatformDbCacheForTests();
    resetSecretBoxForTests();

    const box = getSecretBox();
    await platformDB.upsertModelProvider({
      id: 'minimax',
      label: 'MiniMax',
      protocol: 'anthropic-messages',
      baseUrl: 'https://api.minimaxi.com/anthropic',
      apiKeyEncrypted: box.encrypt('sk-minimax-secret-9876'),
      apiKeyMask: box.mask('sk-minimax-secret-9876'),
      authHeader: true,
    });
    await platformDB.upsertModelEntry({
      providerId: 'minimax',
      modelId: 'MiniMax-M3',
      name: 'MiniMax-M3',
      reasoning: true,
      inputModalities: ['text', 'image'],
      contextWindow: 1000000,
      maxTokens: 131072,
    });
    await platformDB.setPlatformSetting('model.default_primary', 'minimax/MiniMax-M3');
    await platformDB.setPlatformSetting('model.default_fallbacks', []);
    await platformDB.setPlatformSetting('model.thinking_default', 'medium');
    await platformDB.upsertManagedAgent({
      id: 'nova',
      name: '玄枢',
      workspaceDir: path.join(tmpDir, 'workspaces/nova'),
      modelRef: 'minimax/MiniMax-M3',
    });

    await platformDB.upsertUserProfile({
      accountId: adminCtx.accountId,
      username: adminCtx.username,
      nickname: 'Admin',
      status: 'active',
    });
    await platformDB.setUserRoles(adminCtx.accountId, ['role_super_admin']);

    await platformDB.upsertUserProfile({
      accountId: memberCtx.accountId,
      username: memberCtx.username,
      nickname: 'Member',
      status: 'active',
    });
    await platformDB.setUserRoles(memberCtx.accountId, ['role_member']);
  });

  afterEach(() => {
    for (const key of envKeys) {
      if (prevEnv[key] === undefined) delete process.env[key];
      else process.env[key] = prevEnv[key]!;
    }
    platformDB.resetPlatformDbCacheForTests();
    resetSecretBoxForTests();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('masks api keys and normalizes provider ids safely', () => {
    expect(maskApiKey('')).toBe('');
    expect(maskApiKey('123456')).toBe('12••••');
    expect(maskApiKey('sk-1234567890abcd')).toBe('sk-1••••••abcd');
    expect(normalizeProviderId('  OpenAI_Gateway! ')).toBe('openai_gateway');
  });

  it('denies non-admin members without model:manage permission', async () => {
    const res = createMockRes();
    await handleModelsOverview(res, createMockReq(), memberCtx);
    expect(res.status).toBe(403);
  });

  it('returns masked overview and supports full provider + model + defaults lifecycle', async () => {
    const resOverview = createMockRes();
    await handleModelsOverview(resOverview, createMockReq(), adminCtx);
    expect(resOverview.status).toBe(200);
    const ov = resOverview.json().data;
    expect(ov.providers).toHaveLength(1);
    expect(ov.providers[0].apiKeyMasked).toBe('sk-m••••••9876');
    expect(ov.providers[0].hasApiKey).toBe(true);
    expect(ov.providers[0].models[0].isPrimary).toBe(true);
    expect(ov.providers[0].models[0].boundAgents[0].id).toBe('nova');

    const resCreateProv = createMockRes();
    await handleModelProviderCreate(
      resCreateProv,
      createMockReq({
        id: 'deepseek',
        baseUrl: 'https://api.deepseek.com/anthropic/',
        apiKey: 'sk-deepseek-secret-5555',
        api: 'anthropic-messages',
        authHeader: true,
        models: [
          {
            id: 'deepseek-v4-flash',
            name: 'DeepSeek V4 Flash',
            reasoning: true,
            contextWindow: 1048576,
            maxTokens: 131072,
          },
        ],
      }),
      adminCtx,
    );
    expect(resCreateProv.status).toBe(201);
    expect(resCreateProv.json().data.stats.providerCount).toBe(2);
    expect(resCreateProv.json().data.stats.modelCount).toBe(2);

    // The key is encrypted at rest, never stored in plaintext.
    const providerRecord = await platformDB.getModelProvider('deepseek');
    expect(providerRecord?.apiKeyEncrypted).not.toContain('sk-deepseek-secret-5555');
    expect(providerRecord?.apiKeyEncrypted.startsWith('v1:')).toBe(true);

    const resUpdProv = createMockRes();
    await handleModelProviderUpdate(
      resUpdProv,
      createMockReq({ baseUrl: 'https://api.deepseek.com/v1', api: 'openai-completions', apiKey: '' }),
      parsed('/api/models/providers/deepseek'),
      adminCtx,
    );
    expect(resUpdProv.status).toBe(200);
    const afterUpdate = await platformDB.getModelProvider('deepseek');
    expect(getSecretBox().decrypt(afterUpdate!.apiKeyEncrypted)).toBe('sk-deepseek-secret-5555');
    expect(afterUpdate?.protocol).toBe('openai-completions');

    const resAddModel = createMockRes();
    await handleModelItemCreate(
      resAddModel,
      createMockReq({
        id: 'deepseek-v4-pro',
        name: 'DeepSeek V4 Pro',
        alias: 'ds-pro',
        reasoning: true,
        input: ['text', 'image'],
        contextWindow: 1048576,
        maxTokens: 131072,
      }),
      parsed('/api/models/providers/deepseek/models'),
      adminCtx,
    );
    expect(resAddModel.status).toBe(201);
    expect(resAddModel.json().data.stats.modelCount).toBe(3);

    const resDefaults = createMockRes();
    await handleModelsUpdateDefaults(
      resDefaults,
      createMockReq({
        primary: 'minimax/MiniMax-M3',
        fallbacks: ['deepseek/deepseek-v4-pro'],
        thinkingDefault: 'high',
      }),
      adminCtx,
    );
    expect(resDefaults.status).toBe(200);
    expect(resDefaults.json().data.defaults.fallbacks).toEqual(['deepseek/deepseek-v4-pro']);
    expect(resDefaults.json().data.defaults.thinkingDefault).toBe('high');

    const resDisablePrimary = createMockRes();
    await handleModelItemUpdate(
      resDisablePrimary,
      createMockReq({ enabled: false }),
      parsed('/api/models/providers/minimax/models/MiniMax-M3'),
      adminCtx,
    );
    expect(resDisablePrimary.status).toBe(400);

    const resDelBoundProv = createMockRes();
    await handleModelProviderDelete(
      resDelBoundProv,
      createMockReq(),
      parsed('/api/models/providers/minimax'),
      adminCtx,
    );
    expect(resDelBoundProv.status).toBe(409);

    const resDelModel = createMockRes();
    await handleModelItemDelete(
      resDelModel,
      createMockReq(),
      parsed('/api/models/providers/deepseek/models/deepseek-v4-pro'),
      adminCtx,
    );
    expect(resDelModel.status).toBe(200);
    expect(resDelModel.json().data.defaults.fallbacks).toEqual([]);

    const resDelProv = createMockRes();
    await handleModelProviderDelete(
      resDelProv,
      createMockReq(),
      parsed('/api/models/providers/deepseek'),
      adminCtx,
    );
    expect(resDelProv.status).toBe(200);
    expect(resDelProv.json().data.providers).toHaveLength(1);
  });

  it('strictly hides disabled models from the overview and options', async () => {
    const resDisable = createMockRes();
    await handleModelItemUpdate(
      resDisable,
      createMockReq({ enabled: false }),
      parsed('/api/models/providers/deepseek/models/whatever'),
      adminCtx,
    );
    expect(resDisable.status).toBe(404);

    const payload = await buildModelsOverviewPayload();
    expect(payload.stats.providerCount).toBe(1);
    expect(payload.stats.modelCount).toBe(1);
  });

  it('builds accurate stats from an empty catalog', async () => {
    await platformDB.deleteModelProvider('minimax');
    await platformDB.setPlatformSetting('model.default_primary', '');
    const payload = await buildModelsOverviewPayload();
    expect(payload.stats.providerCount).toBe(0);
    expect(payload.stats.modelCount).toBe(0);
  });

  it('round-trips the per-model thinking default through create / update / overview', async () => {
    const resCreate = createMockRes();
    await handleModelItemCreate(
      resCreate,
      createMockReq({
        id: 'MiniMax-M3-turbo',
        name: 'MiniMax M3 Turbo',
        reasoning: true,
        thinkingDefault: 'minimal',
      }),
      parsed('/api/models/providers/minimax/models'),
      adminCtx,
    );
    expect(resCreate.status).toBe(201);
    const created = resCreate
      .json()
      .data.providers[0].models.find((m: any) => m.id === 'MiniMax-M3-turbo');
    expect(created.thinkingDefault).toBe('minimal');
    expect((await platformDB.getModelEntry('minimax/MiniMax-M3-turbo'))?.thinkingDefault).toBe('minimal');

    // 'auto' / empty / null all mean "inherit" and must clear the value.
    for (const clearing of ['auto', '', null]) {
      const resClear = createMockRes();
      await handleModelItemUpdate(
        resClear,
        createMockReq({ thinkingDefault: clearing }),
        parsed('/api/models/providers/minimax/models/MiniMax-M3-turbo'),
        adminCtx,
      );
      expect(resClear.status).toBe(200);
      expect((await platformDB.getModelEntry('minimax/MiniMax-M3-turbo'))?.thinkingDefault).toBe('');
    }

    // Unknown values are dropped instead of being persisted for the provider.
    const resJunk = createMockRes();
    await handleModelItemUpdate(
      resJunk,
      createMockReq({ thinkingDefault: 'ultra' }),
      parsed('/api/models/providers/minimax/models/MiniMax-M3-turbo'),
      adminCtx,
    );
    expect(resJunk.status).toBe(200);
    expect((await platformDB.getModelEntry('minimax/MiniMax-M3-turbo'))?.thinkingDefault).toBe('');

    // A non-reasoning model can only run at `off`, so the field stays empty.
    const resPlain = createMockRes();
    await handleModelItemCreate(
      resPlain,
      createMockReq({ id: 'plain-text', name: 'Plain', reasoning: false, thinkingDefault: 'high' }),
      parsed('/api/models/providers/minimax/models'),
      adminCtx,
    );
    expect(resPlain.status).toBe(201);
    expect((await platformDB.getModelEntry('minimax/plain-text'))?.thinkingDefault).toBe('');
  });
});
