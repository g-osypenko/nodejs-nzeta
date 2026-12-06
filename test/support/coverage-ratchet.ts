import { relative, sep } from 'node:path';
import { z } from 'zod';

/**
 * Coverage ratchet (Topic 7 §7.8): no fixed threshold, only "not lower than the last accepted
 * run". The baseline is committed; it moves up when coverage grows and never moves down by itself.
 */

export const METRICS = ['lines', 'statements', 'functions', 'branches'] as const;
export type Metric = (typeof METRICS)[number];
export type Pcts = Record<Metric, number>;

export interface Baseline {
  total: Pcts;
  files: Record<string, Pcts>;
}

const metric = z.object({ pct: z.number() });
const entry = z.object({
  lines: metric,
  statements: metric,
  functions: metric,
  branches: metric,
});
/** Shape of Istanbul's `coverage-summary.json` (the `json-summary` reporter). */
const summarySchema = z.record(z.string(), entry);

const pctsSchema = z.object({
  lines: z.number(),
  statements: z.number(),
  functions: z.number(),
  branches: z.number(),
});
export const baselineSchema = z.object({
  total: pctsSchema,
  files: z.record(z.string(), pctsSchema),
});

const pctsOf = (e: z.infer<typeof entry>): Pcts => ({
  lines: e.lines.pct,
  statements: e.statements.pct,
  functions: e.functions.pct,
  branches: e.branches.pct,
});

/** Turns a coverage summary into a baseline with repo-relative, slash-separated file keys. */
export function toBaseline(summary: unknown, root: string): Baseline {
  const parsed = summarySchema.parse(summary);
  const { total, ...files } = parsed;
  if (!total) throw new Error('coverage summary has no "total" entry');
  const out: Baseline = { total: pctsOf(total), files: {} };
  for (const [file, e] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
    out.files[relative(root, file).split(sep).join('/')] = pctsOf(e);
  }
  return out;
}

export interface Drop {
  target: string; // "total" or a file path
  metric: Metric;
  was: number;
  now: number;
}

export interface RatchetResult {
  drops: Drop[];
  /** Something grew: the baseline can be raised (`--update`). */
  improved: boolean;
}

/**
 * Compares the current run with the baseline. Files that are new have no history yet; files that
 * were deleted no longer count. A file present in both may not lose coverage on any metric.
 */
export function compare(baseline: Baseline, current: Baseline): RatchetResult {
  const drops: Drop[] = [];
  let improved = false;
  const check = (target: string, was: Pcts, now: Pcts): void => {
    for (const m of METRICS) {
      if (now[m] < was[m]) drops.push({ target, metric: m, was: was[m], now: now[m] });
      else if (now[m] > was[m]) improved = true;
    }
  };
  check('total', baseline.total, current.total);
  for (const [file, was] of Object.entries(baseline.files)) {
    const now = current.files[file];
    if (now) check(file, was, now);
  }
  if (Object.keys(current.files).some((f) => !(f in baseline.files))) improved = true;
  return { drops, improved };
}
