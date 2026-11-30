import { describe, expect, it } from 'vitest';

describe('logger module', () => {
  // The logger is built at import with static options (REDACT paths, level); an invalid option
  // makes pino throw while the module loads, i.e. the app dies on start. The import is dynamic and
  // inside the test so that crash is a failing TEST: as a static import it only failed the file
  // load, Stryker saw 0 tests run and reported such mutants "Survived" (ai/lab3/03-review-fixes.md).
  it('loads: its static pino options are valid', async () => {
    const mod = await import('../../../src/shared/logger.js');
    expect(typeof mod.logger.info).toBe('function');
  });
});
