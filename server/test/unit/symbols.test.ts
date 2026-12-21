import { describe, expect, it } from 'vitest';
import { fuzzyMatches, testSymbols } from '../../src/symbols';
import type { DiscoveredTest, PlaywrightConfig } from '../../src/types';

const t = (over: Partial<DiscoveredTest>): DiscoveredTest => ({
  file: '/w/tests/a.spec.ts', line: 3, column: 5, title: 'adds', titlePath: ['adds'], describeLines: [], projects: ['chromium'], ...over,
});
const config = (tests: DiscoveredTest[]) => ({ configDir: '/w', tests }) as unknown as PlaywrightConfig;

describe('fuzzyMatches', () => {
  it('matches characters in order, ignoring case and spaces', () => {
    expect(fuzzyMatches('mathAdd', 'Math › adds numbers')).toBe(true);
    expect(fuzzyMatches('adds num', 'adds numbers')).toBe(true);
    expect(fuzzyMatches('sda', 'adds')).toBe(false);
    expect(fuzzyMatches('', 'anything')).toBe(true);
  });
});

describe('testSymbols', () => {
  const tests = [
    t({}),
    t({ projects: ['mobile'] }), // the same test in another project
    t({ line: 9, title: 'subtracts', titlePath: ['math', 'subtracts'], describeLines: [7] }),
    t({ file: '/w/tests/login.spec.ts', line: 4, column: 1, title: 'logs in', titlePath: ['logs in'] }),
  ];

  it('lists each test once with its title path, file and position', () => {
    const symbols = testSymbols([config(tests)], '');
    expect(symbols.map((s) => [s.name, s.containerName])).toEqual([
      ['adds', 'Playwright · tests/a.spec.ts'],
      ['math › subtracts', 'Playwright · tests/a.spec.ts'],
      ['logs in', 'Playwright · tests/login.spec.ts'],
    ]);
    expect(symbols[1].location).toEqual({ uri: 'file:///w/tests/a.spec.ts', range: { start: { line: 8, character: 4 }, end: { line: 8, character: 4 } } });
  });

  it('filters by the query against the title path or the file', () => {
    expect(testSymbols([config(tests)], 'subtr').map((s) => s.name)).toEqual(['math › subtracts']);
    expect(testSymbols([config(tests)], 'login').map((s) => s.name)).toEqual(['logs in']);
    expect(testSymbols([config(tests)], 'zzz')).toEqual([]);
  });

  it('stops at the limit', () => {
    expect(testSymbols([config(tests)], '', 2)).toHaveLength(2);
  });
});
