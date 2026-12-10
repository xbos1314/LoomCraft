import { describe, expect, it } from 'vitest';
import {
  computeDepsHash,
  extractAllDeps,
  isSatisfiedBySharedPool,
  SHARED_POOL_DEPS,
} from './build.js';
import { ALL_PROJECT_KINDS, getProjectKindMeta, isProjectKind, normalizeProjectKind } from './kind-meta.js';

describe('miniprogram fast build helpers', () => {
  it('recognizes standard MiniApp, MiniGame, Dashboard, Slides, Scene3D, and Promo deps as pool-compatible', () => {
    expect(
      isSatisfiedBySharedPool({
        vue: '^3.5.13',
        '@vitejs/plugin-vue': '^5.2.1',
        vite: '^6.0.0',
      }),
    ).toBe(true);

    expect(
      isSatisfiedBySharedPool({
        vue: '^3.5.13',
        echarts: '^5.6.0',
        pptxgenjs: '^3.12.0',
        '@vitejs/plugin-vue': '^5.2.1',
        vite: '^6.0.0',
      }),
    ).toBe(true);

    expect(
      isSatisfiedBySharedPool({
        vue: '^3.5.13',
        three: '^0.172.0',
        '@vitejs/plugin-vue': '^5.2.1',
        vite: '^6.0.0',
      }),
    ).toBe(true);

    expect(isSatisfiedBySharedPool({ vite: '^6.0.0' })).toBe(true);
  });

  it('provides consistent metadata for all 6 project kinds', () => {
    expect(ALL_PROJECT_KINDS).toEqual(['miniapp', 'minigame', 'dashboard', 'slides', 'scene3d', 'promo']);
    for (const kind of ALL_PROJECT_KINDS) {
      expect(isProjectKind(kind)).toBe(true);
      expect(normalizeProjectKind(kind)).toBe(kind);
      const meta = getProjectKindMeta(kind);
      expect(meta.idPrefix).toMatch(/^[a-z0-9]{2,4}$/);
      expect(meta.routePrefix.startsWith('/')).toBe(true);
      expect(meta.apiPrefixBase.startsWith('/api/')).toBe(true);
    }
    expect(normalizeProjectKind('unknown')).toBe('miniapp');
  });

  it('falls back to local npm install when custom deps or mismatched majors are requested', () => {
    expect(isSatisfiedBySharedPool({})).toBe(false);
    expect(
      isSatisfiedBySharedPool({
        vue: '^3.5.13',
        'canvas-confetti': '^1.9.3',
      }),
    ).toBe(false);
    expect(
      isSatisfiedBySharedPool({
        vite: '^5.4.10',
      }),
    ).toBe(false);
  });

  it('computes identical deps hash regardless of key order', () => {
    const h1 = computeDepsHash({ vue: '^3.5.13', vite: '^6.0.0' });
    const h2 = computeDepsHash({ vite: '^6.0.0', vue: '^3.5.13' });
    expect(h1).toBe(h2);
    expect(h1).not.toBe(computeDepsHash({ ...SHARED_POOL_DEPS }));
  });

  it('extracts merged dependencies and devDependencies cleanly', () => {
    const merged = extractAllDeps({
      dependencies: { vue: '^3.5.13' },
      devDependencies: { vite: '^6.0.0', '@vitejs/plugin-vue': '^5.2.1' },
    });
    expect(merged).toEqual({
      vue: '^3.5.13',
      vite: '^6.0.0',
      '@vitejs/plugin-vue': '^5.2.1',
    });
    expect(extractAllDeps({ dependencies: {} })).toEqual({});
  });
});
