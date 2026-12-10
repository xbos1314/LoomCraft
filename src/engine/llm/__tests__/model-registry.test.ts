import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as platformDB from '../../../db/platform.js';
import { resetSecretBoxForTests, getSecretBox } from '../../crypto/secret-box.js';
import {
  getModelDefaults,
  listAgentModelOptions,
  listEnabledModels,
  resolveModelChain,
  resolveModelTarget,
  resolvePrimaryModelId,
  setModelDefaults,
  getProvider,
  resolveApiKey,
  resolveThinkingLevel,
} from '../model-registry.js';

describe('model-registry (platform.db backed)', () => {
  let tmpDir = '';
  const envKeys = ['LOOMCRAFT_DATA_DIR', 'LOOMCRAFT_MASTER_KEY', 'LOOMCRAFT_TOKEN_SECRET'] as const;
  const prevEnv: Record<string, string | undefined> = {};

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-registry-'));
    for (const key of envKeys) prevEnv[key] = process.env[key];
    process.env.LOOMCRAFT_DATA_DIR = tmpDir;
    process.env.LOOMCRAFT_MASTER_KEY = 'registry-test-master';
    delete process.env.LOOMCRAFT_TOKEN_SECRET;
    platformDB.resetPlatformDbCacheForTests();
    resetSecretBoxForTests();

    const box = getSecretBox();
    await platformDB.upsertModelProvider({
      id: 'deepseek',
      label: 'DeepSeek',
      protocol: 'anthropic-messages',
      baseUrl: 'https://api.deepseek.com/anthropic',
      apiKeyEncrypted: box.encrypt('sk-deepseek-secret'),
      apiKeyMask: box.mask('sk-deepseek-secret'),
      authHeader: true,
    });
    await platformDB.upsertModelProvider({
      id: 'minimax',
      label: 'MiniMax',
      protocol: 'anthropic-messages',
      baseUrl: 'https://api.minimaxi.com/anthropic',
      apiKeyEncrypted: box.encrypt('sk-minimax-secret'),
      apiKeyMask: box.mask('sk-minimax-secret'),
      authHeader: true,
    });
    await platformDB.upsertModelProvider({
      id: 'legacy',
      label: 'Legacy (disabled)',
      protocol: 'openai-completions',
      baseUrl: 'https://legacy.invalid',
      enabled: false,
    });

    await platformDB.upsertModelEntry({
      providerId: 'deepseek',
      modelId: 'deepseek-v4-flash',
      name: 'DeepSeek V4 Flash',
      alias: 'ds-flash',
      reasoning: true,
      contextWindow: 1048576,
      maxTokens: 131072,
    });
    await platformDB.upsertModelEntry({
      providerId: 'deepseek',
      modelId: 'deepseek-v3',
      name: 'DeepSeek V3 (retired)',
      enabled: false,
    });
    await platformDB.upsertModelEntry({
      providerId: 'minimax',
      modelId: 'MiniMax-M4',
      name: 'MiniMax M4',
      reasoning: true,
      inputModalities: ['text', 'image'],
    });
    await platformDB.upsertModelEntry({
      providerId: 'legacy',
      modelId: 'old-model',
      name: 'Old Model',
    });

    await platformDB.setPlatformSetting('model.default_primary', 'deepseek/deepseek-v4-flash');
    await platformDB.setPlatformSetting('model.default_fallbacks', [
      'minimax/MiniMax-M4',
      'deepseek/deepseek-v3',
      'legacy/old-model',
      'missing/ghost',
    ]);
    await platformDB.setPlatformSetting('model.thinking_default', 'high');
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

  it('stores API keys encrypted and never returns plaintext via records', async () => {
    const record = await getProvider('deepseek');
    expect(record?.apiKeyEncrypted.startsWith('v1:')).toBe(true);
    expect(record?.apiKeyEncrypted).not.toContain('sk-deepseek-secret');
    expect(record?.apiKeyMask).toBe('sk-d••••••cret');
    expect(resolveApiKey(record!)).toBe('sk-deepseek-secret');
  });

  it('filters disabled models and models of disabled providers out of the catalog', async () => {
    const enabled = await listEnabledModels();
    expect(enabled.map((e) => e.fullId).sort()).toEqual([
      'deepseek/deepseek-v4-flash',
      'minimax/MiniMax-M4',
    ]);

    const options = await listAgentModelOptions();
    expect(options.map((o) => o.model).sort()).toEqual([
      'deepseek/deepseek-v4-flash',
      'minimax/MiniMax-M4',
    ]);
    expect(options.find((o) => o.model === 'deepseek/deepseek-v4-flash')?.is_default).toBe(true);
    expect(options.find((o) => o.model === 'minimax/MiniMax-M4')?.supported_thinking_levels).toContain('high');
  });

  it('resolves the default primary and drops disabled/missing fallbacks', async () => {
    const defaults = await getModelDefaults();
    expect(defaults.primary).toBe('deepseek/deepseek-v4-flash');
    expect(defaults.fallbacks).toHaveLength(4);
    expect(defaults.thinkingDefault).toBe('high');

    const chain = await resolveModelChain({});
    expect(chain).toEqual(['deepseek/deepseek-v4-flash', 'minimax/MiniMax-M4']);
  });

  it('honours explicit overrides, agent model refs, and clears "__default__"', async () => {
    await platformDB.upsertManagedAgent({
      id: 'agent-milo',
      name: '织枢',
      workspaceDir: path.join(tmpDir, 'workspaces/agent-milo'),
      modelRef: 'minimax/MiniMax-M4',
    });

    expect(await resolvePrimaryModelId({ override: 'minimax/MiniMax-M4' })).toBe('minimax/MiniMax-M4');
    expect(await resolvePrimaryModelId({ agentId: 'agent-milo' })).toBe('minimax/MiniMax-M4');
    // "__default__" means "clear the override and go back to the agent/default model".
    expect(await resolvePrimaryModelId({ agentId: 'agent-milo', override: '__default__' })).toBe(
      'minimax/MiniMax-M4',
    );
    // A disabled model override must not win.
    expect(await resolvePrimaryModelId({ override: 'deepseek/deepseek-v3' })).toBe('deepseek/deepseek-v4-flash');
    // A choice the account cannot use must not win either.
    expect(await resolvePrimaryModelId({ override: 'missing/ghost' })).toBe('deepseek/deepseek-v4-flash');
  });

  it('applies RBAC model allowlists during resolution', async () => {
    await platformDB.upsertUserProfile({
      accountId: 'acc_limited',
      username: 'limited_user',
      nickname: 'Limited',
      status: 'active',
    });
    const role = await platformDB.createRole({
      code: 'limited_models',
      name: '受限模型角色',
      permissions: ['agent:chat'],
      allowedModels: ['minimax/MiniMax-M4'],
    });
    await platformDB.setUserRoles('acc_limited', [role.id]);

    // Override to a model outside the allowlist is ignored.
    expect(
      await resolvePrimaryModelId({ accountId: 'acc_limited', override: 'deepseek/deepseek-v4-flash' }),
    ).toBe('minimax/MiniMax-M4');

    const chain = await resolveModelChain({ accountId: 'acc_limited' });
    expect(chain).toEqual(['minimax/MiniMax-M4']);
  });

  it('resolves a full provider+model target with a decrypted key', async () => {
    const target = await resolveModelTarget('deepseek/deepseek-v4-flash');
    expect(target?.provider.apiKey).toBe('sk-deepseek-secret');
    expect(target?.model.contextWindow).toBe(1048576);
    expect(await resolveModelTarget('deepseek/deepseek-v3')).toBeNull();
    expect(await resolveModelTarget('legacy/old-model')).toBeNull();
    expect(await resolveModelTarget('nope/none')).toBeNull();
  });

  it('persists default changes idempotently', async () => {
    const updated = await setModelDefaults({
      primary: 'minimax/MiniMax-M4',
      fallbacks: ['deepseek/deepseek-v4-flash'],
      thinkingDefault: 'off',
    });
    expect(updated).toEqual({
      primary: 'minimax/MiniMax-M4',
      fallbacks: ['deepseek/deepseek-v4-flash'],
      thinkingDefault: 'off',
    });
    const reloaded = await getModelDefaults();
    expect(reloaded).toEqual(updated);
  });

  it('surfaces a per-model thinking default, falling back to the platform default', async () => {
    // Unset on the model → the platform default ('high', set above). Non-reasoning
    // models stay 'off' because that is the only level they can run.
    let options = await listAgentModelOptions();
    expect(options.find((o) => o.model === 'deepseek/deepseek-v4-flash')?.default_thinking_level).toBe('high');
    expect(await resolveModelTarget('deepseek/deepseek-v4-flash')).toMatchObject({
      model: { thinkingDefault: undefined },
    });

    await platformDB.upsertModelEntry({ providerId: 'deepseek', modelId: 'deepseek-v4-flash', thinkingDefault: 'low' });
    options = await listAgentModelOptions();
    expect(options.find((o) => o.model === 'deepseek/deepseek-v4-flash')?.default_thinking_level).toBe('low');
    expect((await resolveModelTarget('deepseek/deepseek-v4-flash'))?.model.thinkingDefault).toBe('low');

    // Junk in the column is ignored rather than forwarded to the provider.
    await platformDB.upsertModelEntry({ providerId: 'minimax', modelId: 'MiniMax-M4', thinkingDefault: 'TURBO' });
    expect((await resolveModelTarget('minimax/MiniMax-M4'))?.model.thinkingDefault).toBeUndefined();
    options = await listAgentModelOptions();
    expect(options.find((o) => o.model === 'minimax/MiniMax-M4')?.default_thinking_level).toBe('high');
  });

  it('resolves a turn thinking level as model default → platform default → low', async () => {
    // Model default wins.
    await platformDB.upsertModelEntry({ providerId: 'deepseek', modelId: 'deepseek-v4-flash', thinkingDefault: 'xhigh' });
    expect(await resolveThinkingLevel({ override: 'deepseek/deepseek-v4-flash' })).toBe('xhigh');

    // No model default → platform setting.
    await platformDB.upsertModelEntry({ providerId: 'deepseek', modelId: 'deepseek-v4-flash', thinkingDefault: '' });
    await platformDB.setPlatformSetting('model.thinking_default', 'medium');
    expect(await resolveThinkingLevel({ override: 'deepseek/deepseek-v4-flash' })).toBe('medium');

    // Nothing configured → `low`, the widest-support fallback.
    await platformDB.setPlatformSetting('model.thinking_default', '');
    expect(await resolveThinkingLevel({ override: 'deepseek/deepseek-v4-flash' })).toBe('low');

    // Unknown model: the registry must degrade, never throw.
    expect(await resolveThinkingLevel({ override: 'nope/nothing' })).toBe('low');
  });
});
