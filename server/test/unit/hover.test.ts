import { describe, expect, it } from 'vitest';
import { dropFileResults, formatHover, mergeResults, resultKey } from '../../src/hover';
import type { TestResultRecord } from '../../src/types';

const rec = (over: Partial<TestResultRecord>): TestResultRecord => ({
  file: '/w/a.spec.ts', line: 3, title: 't', project: null, outcome: 'passed', durationMs: 1234, retries: 0, message: null, finishedAt: '', ...over,
});

describe('mergeResults', () => {
  it('replaces a test\'s projects together and keeps other tests', () => {
    const store = new Map<string, TestResultRecord[]>();
    mergeResults(store, [rec({ project: 'chromium' }), rec({ project: 'mobile' }), rec({ line: 9 })], '2026-12-21T10:00:00Z');
    mergeResults(store, [rec({ project: 'chromium', outcome: 'failed' })], '2026-12-21T10:05:00Z');
    expect(store.get(resultKey('/w/a.spec.ts', 3))).toEqual([rec({ project: 'chromium', outcome: 'failed', finishedAt: '2026-12-21T10:05:00Z' })]);
    expect(store.get(resultKey('/w/a.spec.ts', 9))?.[0].finishedAt).toBe('2026-12-21T10:00:00Z');
  });

  it('drops a file\'s results only', () => {
    const store = new Map<string, TestResultRecord[]>();
    mergeResults(store, [rec({}), rec({ file: '/w/a.spec.ts.bak' }), rec({ file: '/w/b.spec.ts' })], 'x');
    expect(dropFileResults(store, '/w/a.spec.ts')).toBe(true);
    expect([...store.keys()].sort()).toEqual(['/w/a.spec.ts.bak:3', '/w/b.spec.ts:3']);
    expect(dropFileResults(store, '/w/a.spec.ts')).toBe(false);
  });
});

describe('formatHover', () => {
  it('lists each project with outcome, duration, retries and the error', () => {
    const text = formatHover([
      rec({ project: 'chromium', outcome: 'failed', durationMs: 87, retries: 2, message: 'Expected: 2', finishedAt: '2026-12-21T10:00:00Z' }),
      rec({ project: 'mobile', outcome: 'skipped' }),
    ]);
    expect(text).toMatch(/^\*\*Playwright: last run\*\* at \d\d:\d\d:\d\d/);
    expect(text).toContain('- ✗ failed · chromium · 87ms · 2 retries');
    expect(text).toContain('  Expected: 2');
    expect(text).toContain('- ○ skipped · mobile');
    expect(formatHover([rec({})])).toContain('- ✓ passed · 1.2s');
  });
});
