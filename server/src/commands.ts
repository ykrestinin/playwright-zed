import * as fs from 'node:fs';
import * as path from 'node:path';
import { isTestSelected, projectArgs } from './selection';
import type { DiscoveredTest, Failure, PlaywrightConfig, ProjectSelection, TestLocation, TestTarget } from './types';

export const COMMAND_RUN_AT_CURSOR = 'playwright.runAtCursor';
export const COMMAND_RUN_FILE = 'playwright.runFile';
export const COMMAND_RERUN_LAST = 'playwright.rerunLast';
export const COMMAND_ENABLE_DISCOVERY = 'playwright.enableDiscovery';
export const COMMAND_TOGGLE_PROJECT = 'playwright.toggleProject';
export const COMMAND_SELECT_ALL_PROJECTS = 'playwright.selectAllProjects';
export const COMMAND_SHOW_LAST_RUN_OUTPUT = 'playwright.showLastRunOutput';
export const COMMAND_TOGGLE_TRACE_VIEWER = 'playwright.toggleTraceViewer';
export const COMMAND_SHOW_TRACE = 'playwright.showTrace';
export const COMMAND_TOGGLE_SHOW_BROWSER = 'playwright.toggleShowBrowser';
export const COMMAND_CLOSE_ALL_BROWSERS = 'playwright.closeAllBrowsers';
export const COMMAND_RERUN_FAILED = 'playwright.rerunFailed';
export const COMMAND_UPDATE_SNAPSHOTS = 'playwright.updateSnapshots';
export const COMMAND_TOGGLE_WATCH = 'playwright.toggleWatch';
export const COMMAND_STOP_WATCHING = 'playwright.stopWatching';
export const COMMAND_PICK_LOCATOR = 'playwright.pickLocator';
export const COMMAND_CANCEL_PICK_LOCATOR = 'playwright.cancelPickLocator';
export const COMMAND_HIGHLIGHT_LOCATOR = 'playwright.highlightLocator';
export const COMMAND_HIDE_HIGHLIGHT = 'playwright.hideHighlight';
export const COMMAND_SHOW_MORE = 'playwright.showMore';
export const COMMAND_SHOW_OPTIONS = 'playwright.showOptions';
export const COMMAND_TOGGLE_OPTIONS = 'playwright.toggleOptions';
export const COMMAND_SELECT_CONFIG = 'playwright.selectConfig';
export const ALL_COMMANDS = [
  COMMAND_RUN_AT_CURSOR,
  COMMAND_RUN_FILE,
  COMMAND_RERUN_LAST,
  COMMAND_ENABLE_DISCOVERY,
  COMMAND_TOGGLE_PROJECT,
  COMMAND_SELECT_ALL_PROJECTS,
  COMMAND_SHOW_LAST_RUN_OUTPUT,
  COMMAND_TOGGLE_TRACE_VIEWER,
  COMMAND_SHOW_TRACE,
  COMMAND_TOGGLE_SHOW_BROWSER,
  COMMAND_CLOSE_ALL_BROWSERS,
  COMMAND_RERUN_FAILED,
  COMMAND_UPDATE_SNAPSHOTS,
  COMMAND_TOGGLE_WATCH,
  COMMAND_STOP_WATCHING,
  COMMAND_PICK_LOCATOR,
  COMMAND_CANCEL_PICK_LOCATOR,
  COMMAND_HIGHLIGHT_LOCATOR,
  COMMAND_HIDE_HIGHLIGHT,
  COMMAND_SHOW_MORE,
  COMMAND_SHOW_OPTIONS,
  COMMAND_TOGGLE_OPTIONS,
  COMMAND_SELECT_CONFIG,
];

export const STEP_REPORTER_FILE = 'step-reporter.js';

/**
 * Feature 006 (research R2): the step reporter next to the built server files. Playwright splits
 * `--reporter` on commas, so a path with a comma cannot be passed and the run goes without
 * step events.
 */
export function resolveStepReporterPath(dir: string = __dirname): { path: string | null; reason: string | null } {
  const file = path.join(dir, STEP_REPORTER_FILE);
  if (file.includes(',')) return { path: null, reason: 'path contains a comma' };
  if (!fs.existsSync(file)) return { path: null, reason: 'file not found' };
  return { path: file, reason: null };
}

/**
 * Resolves what the cursor points at (data-model "TestLocation").
 *
 * 1. A test's span starts at its title line and ends on the line before the next test or
 *    describe title line in the same file; the last test's span extends to end of file.
 *    Cursor inside a span, or on the title line, means kind `test`.
 * 2. Else, cursor exactly on a describe title line means kind `describe`.
 * 3. Else kind `file`.
 *
 * `cursorLine` is 1-based.
 */
export function resolveTestLocation(tests: DiscoveredTest[], file: string, cursorLine: number): TestLocation {
  const inFile = tests.filter((t) => t.file === file);
  const testLines = Array.from(new Set(inFile.map((t) => t.line))).sort((a, b) => a - b);
  const describeLines = new Set(inFile.flatMap((t) => t.describeLines));

  let enclosingTestLine: number | null = null;
  for (const line of testLines) {
    if (line <= cursorLine) enclosingTestLine = line;
    else break;
  }

  if (enclosingTestLine !== null) {
    // A describe title strictly between the test line and the cursor ends the test's span.
    let boundaryCrossed = false;
    for (const d of describeLines) {
      if (d > enclosingTestLine && d <= cursorLine) {
        boundaryCrossed = true;
        break;
      }
    }
    if (!boundaryCrossed) return { kind: 'test', file, line: enclosingTestLine };
  }

  if (describeLines.has(cursorLine)) return { kind: 'describe', file, line: cursorLine };
  return { kind: 'file', file, line: null };
}

/**
 * CLI arguments for a run, per contracts/playwright-cli.md and feature 005's
 * contracts/project-selection.md: `--project <name>` per selected project unless every
 * project of the config is selected. Feature 008: `--trace on` when the trace viewer is on.
 * Feature 009: `--headed --workers 1 --trace off` when the browser is shown (contract
 * section 4); `trace` is ignored then, since a shown run never records a trace.
 */
export function buildRunArgs(location: TestLocation, config: PlaywrightConfig, projects: string[] = [], reporterPath: string | null = null, trace = false, showBrowser = false, updateSnapshots = false): string[] {
  let target = path.relative(config.configDir, location.file);
  if (location.kind !== 'file' && location.line !== null) target = `${target}:${location.line}`;
  const also = (location.also ?? []).map((t) => (t.line === undefined ? path.relative(config.configDir, t.file) : `${path.relative(config.configDir, t.file)}:${t.line}`));
  const reporters = reporterPath ? `list,json,${reporterPath}` : 'list,json';
  const extras = showBrowser ? ['--headed', '--workers', '1', '--trace', 'off'] : trace ? ['--trace', 'on'] : [];
  // Without a value `--update-snapshots` means `changed` on Playwright 1.50+ and `all` before; it goes last, so no argument is taken for its value.
  const update = updateSnapshots ? ['--update-snapshots'] : [];
  return ['test', target, ...also, '-c', config.configPath, `--reporter=${reporters}`, ...projectArgs(projects, config.projects ?? []), ...extras, ...update];
}

/** The run's target for messages and the run log: `file`, `file:line`, `<n> failed tests` or `<n> watched targets`. */
export function describeTarget(location: TestLocation, config: PlaywrightConfig, trigger?: string): string {
  if (location.also && location.also.length > 0) return `${location.also.length + 1} ${trigger === 'watch' ? 'watched targets' : 'failed tests'}`;
  const displayFile = path.relative(config.configDir, location.file);
  return location.line === null ? displayFile : `${displayFile}:${location.line}`;
}

/** Distinct failing tests of a run, in report order, as `file:line` targets. */
export function failedTargets(failures: Failure[]): TestTarget[] {
  const seen = new Set<string>();
  const targets: TestTarget[] = [];
  for (const f of failures) {
    const key = `${f.testFile}:${f.testLine}`;
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push({ file: f.testFile, line: f.testLine });
  }
  return targets;
}

function locationOf(target: TestTarget): TestLocation {
  if (target.line === undefined) return { kind: 'file', file: target.file, line: null };
  return { kind: target.group ? 'describe' : 'test', file: target.file, line: target.line };
}

/** A location that runs every target together: the first by its own kind, the rest through `also`. */
export function locationForTargets(targets: TestTarget[]): TestLocation {
  const [first, ...rest] = targets;
  return { ...locationOf(first), ...(rest.length > 0 ? { also: rest } : {}) };
}

/**
 * Number of discovered specs a location selects, used for progress messages. With a selection,
 * only specs that run in at least one selected project count; the count never multiplies by
 * the number of projects, and a test covered by several targets (a watched test inside a watched
 * describe) counts once, as it runs once.
 */
export function countSelectedTests(tests: DiscoveredTest[], location: TestLocation, selection?: ProjectSelection): number {
  const covers = (l: TestLocation, t: DiscoveredTest) =>
    t.file === l.file && (l.kind === 'file' || (l.kind === 'test' ? t.line === l.line : t.describeLines.includes(l.line as number)));
  const locations = [location, ...(location.also ?? []).map(locationOf)];
  return tests.filter((t) => (!selection || isTestSelected(t, selection)) && locations.some((l) => covers(l, t))).length;
}
