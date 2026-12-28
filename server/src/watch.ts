import * as path from 'node:path';
import { isUnderTestDirs, isWithin } from './workspace';
import type { PlaywrightConfig, TestTarget } from './types';

/**
 * One watched item: a whole test file, or one test or describe kept by its title path, so that
 * edits that move its line do not lose it (the line is looked up in the latest discovery at run time).
 */
export interface WatchItem {
  configPath: string;
  file: string;
  /** null for a watched file. */
  titlePath: string[] | null;
  /** The title path names a describe, not a test. */
  group?: boolean;
}

export const sameItem = (a: WatchItem, b: WatchItem) =>
  a.configPath === b.configPath && a.file === b.file && !!a.group === !!b.group && JSON.stringify(a.titlePath) === JSON.stringify(b.titlePath);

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
 * file; saving any other file under the configuration's directory or test directories (a helper, a page object, the
 * application) re-runs everything watched for that configuration.
 */
export function triggeredItems(items: WatchItem[], config: PlaywrightConfig, savedFile: string): WatchItem[] {
  const mine = items.filter((i) => i.configPath === config.configPath);
  if (mine.length === 0) return [];
  const isTestFile = config.tests.some((t) => t.file === savedFile);
  if (isTestFile) return mine.filter((i) => i.file === savedFile);
  return isWithin(config.configDir, savedFile) || isUnderTestDirs(config, savedFile) ? mine : [];
}

/** The 1-based title line of the watched test or describe in the latest discovery. */
function currentLine(titlePath: string[], item: WatchItem, config: PlaywrightConfig): number | undefined {
  const key = JSON.stringify(titlePath);
  const depth = titlePath.length;
  for (const test of config.tests) {
    if (test.file !== item.file) continue;
    if (!item.group && JSON.stringify(test.titlePath) === key) return test.line;
    // A test's title path starts with its describes, whose lines are listed in the same order.
    if (item.group && test.describeLines.length >= depth && JSON.stringify(test.titlePath.slice(0, depth)) === key) return test.describeLines[depth - 1];
  }
  return undefined;
}

/**
 * Run targets for the items against the latest discovery: a watched file as a whole, a watched
 * test or describe by its current title line. Items whose test is gone are returned in `missing`; a test
 * inside a file that is watched as a whole is covered by the file.
 */
export function resolveTargets(items: WatchItem[], config: PlaywrightConfig): { targets: TestTarget[]; missing: WatchItem[] } {
  const wholeFiles = new Set(items.filter((i) => i.titlePath === null).map((i) => i.file));
  const targets: TestTarget[] = [...wholeFiles].map((file) => ({ file }));
  const missing: WatchItem[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (item.titlePath === null || wholeFiles.has(item.file)) continue;
    const line = currentLine(item.titlePath, item, config);
    if (line === undefined) {
      missing.push(item);
      continue;
    }
    if (seen.has(`${item.file}:${line}`)) continue;
    seen.add(`${item.file}:${line}`);
    targets.push({ file: item.file, line, ...(item.group ? { group: true } : {}) });
  }
  return { targets, missing };
}
