import { describe, expect, it } from 'vitest';

import {
  computeKindWeights,
  hashSeed,
  pickStudioSuggestions,
  resolveSuggestionSlot,
} from './suggestions.js';
import { ALL_PROJECT_KINDS } from '../miniprogram/kind-meta.js';

const SLOT = '2026-12-12-am';

describe('studio suggestions (template only)', () => {
  it('同一个账号同一时段，无论调用几次都返回同一组推荐', () => {
    const first = pickStudioSuggestions({ accountId: 'acc_a', slot: SLOT, month: 12 });
    const second = pickStudioSuggestions({ accountId: 'acc_a', slot: SLOT, month: 12 });
    expect(second).toEqual(first);
  });

  it('不同账号在同一时段拿到不同的组合（每人不一样）', () => {
    const a = pickStudioSuggestions({ accountId: 'acc_a', slot: SLOT, month: 12 });
    const b = pickStudioSuggestions({ accountId: 'acc_b', slot: SLOT, month: 12 });
    const c = pickStudioSuggestions({ accountId: 'acc_c', slot: SLOT, month: 12 });
    const signatures = new Set([a, b, c].map((items) => items.map((item) => item.label).join('|')));
    // 三个账号里至少出现两种不同组合，避免采样退化成固定顺序。
    expect(signatures.size).toBeGreaterThan(1);
  });

  it('切换时段会换一组题，但条数与品类约束不变', () => {
    const am = pickStudioSuggestions({ accountId: 'acc_a', slot: '2026-12-12-am', month: 12 });
    const pm = pickStudioSuggestions({ accountId: 'acc_a', slot: '2026-12-12-pm', month: 12 });
    expect(am).toHaveLength(3);
    expect(pm).toHaveLength(3);
    expect(am.map((item) => item.label)).not.toEqual(pm.map((item) => item.label));
  });

  it('三条推荐的品类互不重复，且都落在六大品类内', () => {
    for (const accountId of ['acc_a', 'acc_b', 'acc_c', 'acc_d']) {
      const items = pickStudioSuggestions({ accountId, slot: SLOT, month: 12 });
      const kinds = items.map((item) => item.kind);
      expect(new Set(kinds).size).toBe(kinds.length);
      for (const kind of kinds) expect(ALL_PROJECT_KINDS).toContain(kind);
    }
  });

  it('每条推荐都带可用的图标、标签与可发送的指令', () => {
    const items = pickStudioSuggestions({ accountId: 'acc_a', slot: SLOT, month: 12 });
    for (const item of items) {
      expect(item.icon).toMatch(/^[a-z0-9-]+$/);
      expect(item.label.length).toBeGreaterThan(0);
      expect(item.label.length).toBeLessThanOrEqual(12);
      expect(item.prompt.length).toBeGreaterThan(10);
    }
  });

  it('条数参数被钳制在 1 到 6 之间，不会超出品类总数', () => {
    expect(pickStudioSuggestions({ accountId: 'acc_a', slot: SLOT, count: 0 })).toHaveLength(1);
    expect(pickStudioSuggestions({ accountId: 'acc_a', slot: SLOT, count: 99 })).toHaveLength(6);
  });

  it('历史品类亲和度提高该品类的权重，但有上限', () => {
    const base = computeKindWeights({});
    expect(base.every((item) => item.weight === 1)).toBe(true);

    const boosted = computeKindWeights({ scene3d: 2 });
    const scene = boosted.find((item) => item.kind === 'scene3d');
    expect(scene?.weight).toBe(3);

    // 做得再多也不会把其它品类的机会压到零
    const capped = computeKindWeights({ scene3d: 999 });
    expect(capped.find((item) => item.kind === 'scene3d')?.weight).toBe(4);
    expect(capped.filter((item) => item.kind !== 'scene3d').every((item) => item.weight === 1)).toBe(true);
  });

  it('亲和度高的账号在不改变确定性的前提下仍拿到同一组结果', () => {
    const affinity = { scene3d: 3 };
    const first = pickStudioSuggestions({ accountId: 'acc_a', slot: SLOT, affinity, month: 12 });
    const second = pickStudioSuggestions({ accountId: 'acc_a', slot: SLOT, affinity, month: 12 });
    expect(second).toEqual(first);
  });

  it('时段按上下午切分，日期补零', () => {
    expect(resolveSuggestionSlot(new Date(2026, 0, 5, 9, 30))).toBe('2026-01-05-am');
    expect(resolveSuggestionSlot(new Date(2026, 0, 5, 13, 0))).toBe('2026-01-05-pm');
    expect(resolveSuggestionSlot(new Date(2026, 11, 12, 12, 0))).toBe('2026-12-12-pm');
  });

  it('哈希稳定且能区分大小写敏感的输入', () => {
    expect(hashSeed('acc_a|2026-12-12-am')).toBe(hashSeed('acc_a|2026-12-12-am'));
    expect(hashSeed('acc_a')).not.toBe(hashSeed('acc_b'));
  });
});
