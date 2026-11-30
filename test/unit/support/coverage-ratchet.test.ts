import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compare, toBaseline, type Pcts } from '../../support/coverage-ratchet.js';

const p = (lines: number, branches = lines): Pcts => ({
  lines,
  statements: lines,
  functions: lines,
  branches,
});
const m = (lines: number, branches = lines): Record<string, { pct: number }> => ({
  lines: { pct: lines },
  statements: { pct: lines },
  functions: { pct: lines },
  branches: { pct: branches },
});

describe('coverage ratchet', () => {
  it('reads an Istanbul summary into repo-relative, slash-separated keys', () => {
    const root = join('/repo');
    const summary = {
      total: m(90, 80),
      [join(root, 'src', 'b.ts')]: m(70),
      [join(root, 'src', 'a.ts')]: m(100),
    };
    expect(toBaseline(summary, root)).toEqual({
      total: p(90, 80),
      files: { 'src/a.ts': p(100), 'src/b.ts': p(70) },
    });
    expect(() => toBaseline({ [join(root, 'a.ts')]: m(1) }, root)).toThrow('no "total"');
  });

  it('equal run passes and is not an improvement', () => {
    const base = { total: p(90), files: { 'src/a.ts': p(100) } };
    expect(compare(base, structuredClone(base))).toEqual({ drops: [], improved: false });
  });

  it('a drop in one file fails even when the total grew', () => {
    const base = { total: p(90), files: { 'src/a.ts': p(100), 'src/b.ts': p(50) } };
    const now = { total: p(91), files: { 'src/a.ts': p(100, 99.5), 'src/b.ts': p(60) } };
    expect(compare(base, now)).toEqual({
      drops: [{ target: 'src/a.ts', metric: 'branches', was: 100, now: 99.5 }],
      improved: true,
    });
  });

  it('a total drop fails; deleted files no longer count; new files only signal an update', () => {
    const base = { total: p(90), files: { 'src/gone.ts': p(100) } };
    expect(compare(base, { total: p(89.99, 90), files: {} }).drops).toEqual([
      { target: 'total', metric: 'lines', was: 90, now: 89.99 },
      { target: 'total', metric: 'statements', was: 90, now: 89.99 },
      { target: 'total', metric: 'functions', was: 90, now: 89.99 },
    ]);
    expect(compare(base, { total: p(90), files: { 'src/new.ts': p(10) } })).toEqual({
      drops: [],
      improved: true,
    });
  });
});
