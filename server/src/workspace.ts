import * as fs from 'node:fs';
import * as path from 'node:path';
import type { PlaywrightConfig, Workspace } from './types';
import { isSupported, parseVersion } from './version';

/** Any `*playwright*.config.*`, as the VS Code extension looks for: `playwright.staging.config.ts` as well as the standard name. */
const CONFIG_NAME = /playwright.*\.config\.(ts|js|mts|mjs|cts|cjs)$/;
/** The names Playwright itself looks for, in its order. */
const STANDARD_NAMES = ['ts', 'js', 'mts', 'mjs', 'cts', 'cjs'].map((ext) => `playwright.config.${ext}`);
const SKIPPED_DIRS = new Set(['node_modules', '.git', 'test-results', 'playwright-report', 'blob-report']);

/** True when the file name is one Playwright treats as a configuration file. */
export function isConfigFile(file: string): boolean {
  return CONFIG_NAME.test(path.basename(file));
}

/** Finds every Playwright config file under `root`, skipping dependency and output folders. */
export function findConfigs(root: string): string[] {
  const found: string[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop() as string;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name) && !entry.name.startsWith('.')) {
          stack.push(path.join(dir, entry.name));
        }
      } else if (entry.isFile() && CONFIG_NAME.test(entry.name)) {
        found.push(path.join(dir, entry.name));
      }
    }
  }
  return found.sort();
}

export interface ResolvedPlaywright {
  playwrightCli: string;
  playwrightVersion: { major: number; minor: number; patch: number };
  packageDir: string;
}

/** Walks upward from `configDir` to the nearest `node_modules/@playwright/test`. */
export function resolvePlaywright(configDir: string): ResolvedPlaywright | null {
  let dir = path.resolve(configDir);
  for (;;) {
    const packageDir = path.join(dir, 'node_modules', '@playwright', 'test');
    const packageJson = path.join(packageDir, 'package.json');
    if (fs.existsSync(packageJson)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(packageJson, 'utf8')) as { version?: string };
        const version = parseVersion(parsed.version ?? '');
        if (version) {
          return { playwrightCli: path.join(packageDir, 'cli.js'), playwrightVersion: version, packageDir };
        }
      } catch {
        // fall through and keep walking: a broken package.json should not hide a parent install
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** Builds the config entity, or null when no `@playwright/test` package resolves for it. */
export function buildConfig(configPath: string): PlaywrightConfig | null {
  const configDir = path.dirname(configPath);
  const resolved = resolvePlaywright(configDir);
  if (!resolved) return null;
  return {
    configPath,
    configDir,
    playwrightCli: resolved.playwrightCli,
    playwrightVersion: resolved.playwrightVersion,
    supported: isSupported(resolved.playwrightVersion),
    rootDir: null,
    testDirs: [],
    tests: [],
    discoveryState: 'idle',
    projects: [],
    selection: { projects: [], source: 'single', updatedAt: null },
    noticeKey: null,
  };
}

export function isWithin(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export const groupDirOf = (config: PlaywrightConfig) => config.groupDir ?? config.configDir;
export const isActive = (config: PlaywrightConfig) => config.supported && config.active !== false;

/** The supported configurations a developer can choose between where `config` is in use, `config` included. */
export function alternatives(workspace: Pick<Workspace, 'configs'>, config: PlaywrightConfig): PlaywrightConfig[] {
  return workspace.configs.filter((c) => c.supported && groupDirOf(c) === groupDirOf(config));
}

/** The configuration in use in the group of `config`. */
export function activeConfig(workspace: Pick<Workspace, 'configs'>, config: PlaywrightConfig): PlaywrightConfig {
  return alternatives(workspace, config).find(isActive) ?? config;
}

/**
 * Sorts configurations into groups with exactly one in use each. A folder with a standard
 * `playwright.config.*` is a group; a configuration with another name joins the nearest such
 * folder at or above it, else the group is its own folder. In use is, in this order: the one
 * that already is, the remembered one, the standard one, the first by name. The others may be
 * for provisioning or a shared environment, so nothing of them runs until they are chosen.
 */
export function groupConfigs(configs: PlaywrightConfig[], remembered: Record<string, string> = {}): void {
  const supported = configs.filter((c) => c.supported);
  const rank = (c: PlaywrightConfig) => {
    const index = STANDARD_NAMES.indexOf(path.basename(c.configPath));
    return index < 0 ? STANDARD_NAMES.length : index;
  };
  const standardDirs = supported.filter((c) => rank(c) < STANDARD_NAMES.length).map((c) => c.configDir);
  const groups = new Map<string, PlaywrightConfig[]>();
  for (const config of supported) {
    const above = standardDirs.filter((dir) => isWithin(dir, config.configDir)).sort((a, b) => b.length - a.length);
    config.groupDir = above[0] ?? config.configDir;
    groups.set(config.groupDir, [...(groups.get(config.groupDir) ?? []), config]);
  }
  for (const [dir, group] of groups) {
    const byRank = [...group].sort((a, b) => rank(a) - rank(b) || a.configPath.localeCompare(b.configPath));
    const chosen = group.find((c) => c.active === true) ?? group.find((c) => c.configPath === remembered[dir]) ?? byRank[0];
    for (const config of group) config.active = config === chosen;
  }
}

/**
 * How a configuration is called in a short list: `default` for the standard name, `staging` for
 * `playwright.staging.config.ts`, its path when that would not tell it from another of the group.
 */
export function configLabel(config: PlaywrightConfig, group: PlaywrightConfig[]): string {
  const short = (c: PlaywrightConfig) => {
    if (c.configDir !== groupDirOf(c)) return configTitle(c);
    const match = /^playwright(?:[.-](.+))?\.config\.\w+$/.exec(path.basename(c.configPath));
    return match ? match[1] ?? 'default' : path.basename(c.configPath);
  };
  const label = short(config);
  return group.some((c) => c !== config && short(c) === label) ? configTitle(config) : label;
}

/** The configuration's path within its group's folder, for messages and the picker. */
export const configTitle = (config: PlaywrightConfig) => path.relative(groupDirOf(config), config.configPath).split(path.sep).join('/');

/**
 * The configuration in use for `file`: that of the nearest group folder the file is in, else one
 * whose test directories hold the file (`configs/playwright.config.ts` with `testDir: '../tests'`).
 */
export function configForFile(workspace: Workspace, file: string): PlaywrightConfig | null {
  let best: PlaywrightConfig | null = null;
  for (const config of workspace.configs) {
    if (!isActive(config) || !isWithin(groupDirOf(config), file)) continue;
    if (!best || groupDirOf(config).length > groupDirOf(best).length) best = config;
  }
  return best ?? workspace.configs.find((config) => isActive(config) && isUnderTestDirs(config, file)) ?? null;
}

/** True when `file` lives under one of the config's discovered test directories. */
export function isUnderTestDirs(config: PlaywrightConfig, file: string): boolean {
  return config.testDirs.some((dir) => isWithin(dir, file));
}
