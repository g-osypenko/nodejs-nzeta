import { readFile, writeFile } from 'node:fs/promises';
import { baselineSchema, compare, toBaseline } from './coverage-ratchet.js';

/**
 * `npm run test:coverage` ends here: fails if coverage fell below the committed baseline.
 * `npm run coverage:ratchet -- --update` raises the baseline after coverage grew; it refuses to
 * lower it — accepting a drop is a manual, reviewed edit of the JSON file.
 */
const BASELINE = 'test/coverage-baseline.json';
const SUMMARY = 'reports/coverage/coverage-summary.json';

async function main(): Promise<number> {
  const update = process.argv.includes('--update');
  const current = toBaseline(JSON.parse(await readFile(SUMMARY, 'utf8')), process.cwd());
  const stored = await readFile(BASELINE, 'utf8').catch(() => null);

  if (stored === null) {
    if (!update) {
      console.error(`coverage ratchet: no ${BASELINE}; create it with --update`);
      return 1;
    }
    await writeFile(BASELINE, `${JSON.stringify(current, null, 2)}\n`);
    console.log(`coverage ratchet: baseline created (${BASELINE})`);
    return 0;
  }

  const { drops, improved } = compare(baselineSchema.parse(JSON.parse(stored)), current);
  if (drops.length > 0) {
    console.error('coverage ratchet: coverage fell below the last accepted run');
    for (const d of drops) console.error(`  ${d.target} ${d.metric}: ${d.was} % → ${d.now} %`);
    return 1;
  }
  const t = current.total;
  console.log(
    `coverage ratchet: ok (lines ${t.lines} %, branches ${t.branches} %, ` +
      `functions ${t.functions} %, statements ${t.statements} %)`,
  );
  if (update && improved) {
    await writeFile(BASELINE, `${JSON.stringify(current, null, 2)}\n`);
    console.log(`coverage ratchet: baseline raised (${BASELINE}) — commit it`);
  } else if (improved) {
    console.log('coverage ratchet: coverage grew — raise the baseline with --update');
  }
  return 0;
}

process.exitCode = await main();
