import { describe, expect, it } from 'vitest';
import { toAgentToolResult } from './tool-result.js';
import { registerMiniprogramTools } from '../miniprogram/tools.js';
import { registerDocumentTools } from '../document/tools.js';
import { registerMemoTools } from '../memo/tools.js';

describe('toAgentToolResult & tool registration contract', () => {
  it('wraps object payloads into AgentToolResult with content array and details', () => {
    const payload = { ok: true, app_id: 's3_abc', content: 'plain string field' };
    const result = toAgentToolResult(payload);
    expect(Array.isArray(result.content)).toBe(true);
    expect(result.content).toHaveLength(1);
    expect(result.content[0].type).toBe('text');
    expect(JSON.parse(result.content[0].text)).toEqual(payload);
    expect(result.details).toEqual(payload);
    // Matches the dispatch_action wrapper expectation
    expect(result.content.filter((e: any) => e.type === 'image')).toEqual([]);
  });

  it('keeps string and null payloads text-safe', () => {
    expect(toAgentToolResult('只能保存到工作区').content[0].text).toBe('只能保存到工作区');
    expect(JSON.parse(toAgentToolResult(null as any).content[0].text)).toBeNull();
  });

  it('registers the three managed tools through the engine registry', () => {
    const registered: Record<string, any> = {};
    const registry = {
      register(tool: any) {
        registered[tool.name] = tool;
      },
    };

    registerMiniprogramTools(registry);
    registerDocumentTools(registry);
    registerMemoTools(registry);

    expect(Object.keys(registered).sort()).toEqual([
      'loomcraft_document',
      'loomcraft_memo',
      'loomcraft_miniprogram',
    ]);
    for (const tool of Object.values(registered)) {
      expect(typeof tool.execute).toBe('function');
      expect(tool.parameters).toBeTruthy();
    }
  });
});
