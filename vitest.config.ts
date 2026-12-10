import { defineConfig } from 'vitest/config';

/**
 * The full suite loads the whole HTTP/WS/engine module graph, so a cold worker
 * can spend several seconds on transforms before a `beforeAll` body even starts.
 * Keep the default isolation (each file gets a clean module registry) but give
 * hooks enough headroom so parallel runs are deterministic.
 */
export default defineConfig({
  test: {
    hookTimeout: 30_000,
    testTimeout: 30_000,
  },
});
