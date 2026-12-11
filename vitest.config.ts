import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    // R12: el wasm de Swift aborta en Node 25 sin Liftoff-only (ver src/lang/treeSitter.ts)
    pool: 'forks',
    execArgv: ['--liftoff-only'],
  },
});
