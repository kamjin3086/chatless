import os from 'node:os';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

// The forks pool defaults to availableParallelism() - 1 workers per run. Cap
// high-core hosts at 12 (min 1 so idle forks stay cheap); at 13 cores or
// fewer Vitest's own defaults stand. Watch shares the cap, raising its
// ceiling from half the cores to 12 on 14-23-core hosts. CLI flags win.
const highCoreWorkerCap =
  os.availableParallelism() > 13 ? { maxWorkers: 12, minWorkers: 1 } : {};

export default defineConfig({
  // Node rendering tests do not compile the application's Tailwind pipeline.
  css: { postcss: { plugins: [] } },
  test: {
    ...highCoreWorkerCap,
    globals: true,
    environment: 'node',
    // Streamdown imports KaTeX CSS; transform it for server-rendered UI tests.
    server: { deps: { inline: ['streamdown'] } },
    include: [
      'src/**/__tests__/**/*.test.ts',
      // Every acceptance audit, collected on every `pnpm test`.
      //
      // They used to be listed one by one, which meant a file added to docs/acceptance
      // was never transpiled by anything until a live run touched it: the file that
      // started this could not be parsed at all (biome wraps a `typeof import(...)` type with
      // a trailing comma, TypeScript accepts it, esbuild does not), and `pnpm typecheck`
      // waved it through. A test nothing collects is not a gate; a test nothing transpiles
      // is worse, because it looks like one. Env-gated files still skip themselves - they
      // just now have to parse and import first.
      'docs/acceptance/*.audit.test.ts',
      // Repo-level gates that used to be a human habit (PR title shape). Cheap,
      // deterministic, so they run with the normal suite.
      'scripts/__tests__/**/*.test.mjs',
    ],
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
