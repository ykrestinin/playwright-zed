import * as path from 'node:path';
import { isWithin } from './workspace';
import type { PlaywrightConfig, TestTarget } from './types';

/**
 * One watched item: a whole test file, or one test kept by its title path, so that edits that
 * move its line do not lose it (the line is looked up in the latest discovery at run time).
 */
export interface WatchItem {
  configPath: string;
  file: string;
  /** null for a watched file. */
  titlePath: string[] | null;
}

export const sameItem = (a: WatchItem, b: WatchItem) =>
  a.configPath === b.configPath && a.file === b.file && JSON.stringify(a.titlePath) === JSON.stringify(b.titlePath);

/** Adds the item, or removes it when it is already watched. True when it is watched afterwards. */
export function toggleItem(items: WatchItem[], item: WatchItem): boolean {
  const index = items.findIndex((i) => sameItem(i, item));
  if (index >= 0) {
    items.splice(index, 1);
    return false;
  }
  items.push(item);
  return true;
}

export function describeItem(item: WatchItem, config: Pick<PlaywrightConfig, 'configDir'>): string {
  const file = path.relative(config.configDir, item.file);
  return item.titlePath ? `${file} › ${item.titlePath.join(' › ')}` : file;
}

/**
 * The items a save triggers, as upstream does: saving a test file re-runs what is watched in that
 * file; saving any other file under the configuration's directory (a helper, a page object, the
 * application) re-runs everything watched for that configuration.
 */
export function triggeredItems(items: WatchItem[], config: PlaywrightConfig, savedFile: string): WatchItem[] {
  const mine = items.filter((i) => i.configPath === config.configPath);
  if (mine.length === 0) return [];
  const isTestFile = config.tests.some((t) => t.file === savedFile);
  if (isTestFile) return mine.filter((i) => i.file === savedFile);
  return isWithin(config.configDir, savedFile) ? mine : [];
}

/**
 * Run targets for the items against the latest discovery: a watched file as a whole, a watched
 * test by its current title line. Items whose test is gone are returned in `missing`; a test
 * inside a file that is watched as a whole is covered by the file.
 */
export function resolveTargets(items: WatchItem[], config: PlaywrightConfig): { targets: TestTarget[]; missing: WatchItem[] } {
  const wholeFiles = new Set(items.filter((i) => i.titlePath === null).map((i) => i.file));
  const targets: TestTarget[] = [...wholeFiles].map((file) => ({ file }));
  const missing: WatchItem[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (item.titlePath === null || wholeFiles.has(item.file)) continue;
    const key = JSON.stringify(item.titlePath);
    const test = config.tests.find((t) => t.file === item.file && JSON.stringify(t.titlePath) === key);
    if (!test) {
      missing.push(item);
      continue;
    }
    if (seen.has(`${test.file}:${test.line}`)) continue;
    seen.add(`${test.file}:${test.line}`);
    targets.push({ file: test.file, line: test.line });
  }
  return { targets, missing };
}
