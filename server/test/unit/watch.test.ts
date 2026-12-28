import { describe, expect, it } from 'vitest';
import { describeItem, resolveTargets, toggleItem, triggeredItems, type WatchItem } from '../../src/watch';
import type { DiscoveredTest, PlaywrightConfig } from '../../src/types';

const CFG = '/w/playwright.config.ts';
const t = (file: string, line: number, titlePath: string[]): DiscoveredTest => ({ file, line, column: 5, title: titlePath.at(-1) as string, titlePath, describeLines: [], projects: ['chromium'] });
const config = { configPath: CFG, configDir: '/w', testDirs: ['/w/tests'], tests: [t('/w/tests/a.spec.ts', 3, ['adds']), t('/w/tests/a.spec.ts', 9, ['math', 'subtracts']), t('/w/tests/b.spec.ts', 4, ['logs in'])] } as unknown as PlaywrightConfig;
const test = (file: string, titlePath: string[]): WatchItem => ({ configPath: CFG, file, titlePath });
const whole = (file: string): WatchItem => ({ configPath: CFG, file, titlePath: null });

describe('toggleItem', () => {
  it('adds, then removes the same item', () => {
    const items: WatchItem[] = [];
    expect(toggleItem(items, test('/w/tests/a.spec.ts', ['adds']))).toBe(true);
    expect(toggleItem(items, whole('/w/tests/a.spec.ts'))).toBe(true);
    expect(toggleItem(items, test('/w/tests/a.spec.ts', ['adds']))).toBe(false);
    expect(items).toEqual([whole('/w/tests/a.spec.ts')]);
  });
});

describe('triggeredItems', () => {
  const items = [test('/w/tests/a.spec.ts', ['adds']), whole('/w/tests/b.spec.ts'), { ...whole('/x/c.spec.ts'), configPath: '/x/playwright.config.ts' }];
  it('runs what is watched in a saved test file', () => {
    expect(triggeredItems(items, config, '/w/tests/a.spec.ts')).toEqual([items[0]]);
  });
  it('runs everything of the config when another file under it is saved', () => {
    expect(triggeredItems(items, config, '/w/src/app.ts')).toEqual([items[0], items[1]]);
  });
  it('ignores files outside the config directory', () => {
    expect(triggeredItems(items, config, '/elsewhere/app.ts')).toEqual([]);
  });
});

describe('resolveTargets', () => {
  it('finds watched tests at their current lines and drops the ones that are gone', () => {
    const { targets, missing } = resolveTargets([test('/w/tests/a.spec.ts', ['math', 'subtracts']), test('/w/tests/a.spec.ts', ['renamed'])], config);
    expect(targets).toEqual([{ file: '/w/tests/a.spec.ts', line: 9 }]);
    expect(missing).toEqual([test('/w/tests/a.spec.ts', ['renamed'])]);
  });
  it('finds a watched describe at its current line, nested or not', () => {
    const nested = { ...t('/w/tests/c.spec.ts', 12, ['shop', 'cart', 'adds']), describeLines: [5, 10] };
    const shop = { ...config, tests: [...config.tests, nested] } as PlaywrightConfig;
    const group = (titlePath: string[]): WatchItem => ({ ...test('/w/tests/c.spec.ts', titlePath), group: true });
    expect(resolveTargets([group(['shop']), group(['shop', 'cart'])], shop).targets.map((x) => x.line)).toEqual([5, 10]);
    // a test's own title is not a describe
    expect(resolveTargets([group(['shop', 'cart', 'adds'])], shop).missing).toHaveLength(1);
  });
  it('lets a watched file cover its watched tests', () => {
    expect(resolveTargets([test('/w/tests/b.spec.ts', ['logs in']), whole('/w/tests/b.spec.ts')], config).targets).toEqual([{ file: '/w/tests/b.spec.ts' }]);
  });
});

describe('describeItem', () => {
  it('names a file or a test by its title path', () => {
    expect(describeItem(whole('/w/tests/a.spec.ts'), config)).toBe('tests/a.spec.ts');
    expect(describeItem(test('/w/tests/a.spec.ts', ['math', 'subtracts']), config)).toBe('tests/a.spec.ts › math › subtracts');
  });
});
