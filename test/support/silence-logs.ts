// Tests assert behaviour, not log output; set TEST_LOG_LEVEL=debug to see logs while debugging.
// Set through the environment, before anything imports src/shared/logger.ts (the logger reads
// LOG_LEVEL when it is created). This file must NOT import the logger: a mutant that makes pino
// throw at import (e.g. a redact path → "") crashed this setup, ran 0 tests, and Stryker reported
// it "Survived" (testsCompleted: 0) — ai/lab3/03-review-fixes.md.
process.env['LOG_LEVEL'] = process.env['TEST_LOG_LEVEL'] ?? 'silent';
