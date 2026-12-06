import { defineConfig } from 'vitest/config';

/**
 * Three test levels (spec.md §6) as Vitest projects:
 *   unit        — no I/O, in-memory repositories           → npm test
 *   integration — Postgres in Testcontainers + app.inject  → npm run test:integration
 *   e2e         — built server process + Postgres + fetch  → npm run test:e2e
 */
export default defineConfig({
  test: {
    setupFiles: ['test/support/silence-logs.ts'],
    projects: [
      {
        extends: true,
        test: { name: 'unit', include: ['test/unit/**/*.test.ts'] },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          include: ['test/integration/**/*.test.ts'],
          globalSetup: ['test/support/postgres.global.ts'],
          testTimeout: 30_000,
          hookTimeout: 180_000,
        },
      },
      {
        extends: true,
        test: {
          name: 'e2e',
          include: ['test/e2e/**/*.test.ts'],
          globalSetup: ['test/support/postgres.global.ts'],
          testTimeout: 60_000,
          hookTimeout: 180_000,
        },
      },
    ],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // Entry points and CLIs are exercised by smoke/e2e as processes, not in-process.
      exclude: ['src/index.ts', 'src/smoke.ts', 'src/seed.ts', 'src/shared/db/migrate.ts'],
      reporter: ['text-summary', 'text', 'html', 'json-summary'],
      reportsDirectory: 'reports/coverage',
      // No fixed thresholds (Topic 7 §7.8): `npm run test:coverage` ends with a ratchet against the
      // committed test/coverage-baseline.json — coverage may not fall below the last accepted run.
    },
  },
});
