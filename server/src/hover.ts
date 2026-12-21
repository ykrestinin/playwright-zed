import type { TestOutcome, TestResultRecord } from './types';

export const resultKey = (file: string, line: number) => `${file}:${line}`;

/**
 * Stores a run's results under each test's `file:line`, replacing what an earlier run left for
 * the same test (all its projects at once), and keeping results of tests this run did not touch.
 */
export function mergeResults(store: Map<string, TestResultRecord[]>, records: TestResultRecord[], finishedAt: string): void {
  const byTest = new Map<string, TestResultRecord[]>();
  for (const record of records) {
    const key = resultKey(record.file, record.line);
    const list = byTest.get(key) ?? [];
    list.push({ ...record, finishedAt });
    byTest.set(key, list);
  }
  for (const [key, list] of byTest) store.set(key, list);
}

/** Drops every stored result of a file; its lines may have moved. True when something went. */
export function dropFileResults(store: Map<string, TestResultRecord[]>, file: string): boolean {
  let dropped = false;
  for (const key of store.keys()) {
    if (key.startsWith(`${file}:`) && /^\d+$/.test(key.slice(file.length + 1))) {
      store.delete(key);
      dropped = true;
    }
  }
  return dropped;
}

const ICONS: Record<TestOutcome, string> = { passed: '✓', failed: '✗', flaky: '⚠', skipped: '○' };

function formatDuration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toTimeString().slice(0, 8);
}

/** Markdown for the hover over a test's title line: one line per project, the error below a failure. */
export function formatHover(records: TestResultRecord[]): string {
  const lines = [`**Playwright: last run** at ${formatTime(records[0].finishedAt)}`, ''];
  for (const r of records) {
    const parts = [`${ICONS[r.outcome]} ${r.outcome}`];
    if (r.project) parts.push(r.project);
    if (r.outcome !== 'skipped') parts.push(formatDuration(r.durationMs));
    if (r.retries > 0) parts.push(`${r.retries} ${r.retries === 1 ? 'retry' : 'retries'}`);
    lines.push(`- ${parts.join(' · ')}`);
    if (r.message) lines.push('', '  ```', `  ${r.message}`, '  ```');
  }
  return lines.join('\n');
}
