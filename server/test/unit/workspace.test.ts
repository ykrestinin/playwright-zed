import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { activeConfig, alternatives, buildConfig, configForFile, configLabel, findConfigs, groupConfigs, isActive, isConfigFile, isUnderTestDirs, resolvePlaywright } from '../../src/workspace';
import type { PlaywrightConfig, Workspace } from '../../src/types';

let root: string;

function write(rel: string, content = '') {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return full;
}

function fakePlaywright(dirRel: string, version: string) {
  write(path.join(dirRel, 'node_modules/@playwright/test/package.json'), JSON.stringify({ name: '@playwright/test', version }));
  write(path.join(dirRel, 'node_modules/@playwright/test/cli.js'), '');
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-zed-ws-'));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('findConfigs', () => {
  it('finds every config extension and skips dependency and output folders', () => {
    const a = write('playwright.config.ts');
    const b = write('packages/web/playwright.config.mjs');
    write('node_modules/dep/playwright.config.ts');
    write('test-results/playwright.config.js');
    write('.hidden/playwright.config.js');
    write('packages/web/playwright.config.ts.bak');
    expect(findConfigs(root)).toEqual([a, b].sort());
  });
  it('returns an empty list for a folder without Playwright', () => {
    write('index.ts', 'export {}');
    expect(findConfigs(root)).toEqual([]);
  });
});

describe('resolvePlaywright', () => {
  it('walks upward to the nearest installation', () => {
    fakePlaywright('', '1.64.0');
    const configDir = path.join(root, 'packages/web');
    fs.mkdirSync(configDir, { recursive: true });
    const resolved = resolvePlaywright(configDir);
    expect(resolved?.playwrightVersion).toEqual({ major: 1, minor: 64, patch: 0 });
    expect(resolved?.playwrightCli).toBe(path.join(root, 'node_modules/@playwright/test/cli.js'));
  });
  it('prefers the closest installation', () => {
    fakePlaywright('', '1.64.0');
    fakePlaywright('packages/web', '1.40.0');
    expect(resolvePlaywright(path.join(root, 'packages/web'))?.playwrightVersion.minor).toBe(40);
  });
  it('returns null when nothing is installed', () => {
    expect(resolvePlaywright(root)).toBeNull();
  });
});

describe('buildConfig', () => {
  it('produces a supported config for 1.38+', () => {
    fakePlaywright('', '1.38.0');
    const config = buildConfig(write('playwright.config.ts'));
    expect(config).toMatchObject({
      configDir: root,
      supported: true,
      rootDir: null,
      testDirs: [],
      tests: [],
      discoveryState: 'idle',
      projects: [],
      selection: { projects: [], source: 'single', updatedAt: null },
      noticeKey: null,
    });
  });
  it('marks old versions unsupported', () => {
    fakePlaywright('', '1.37.1');
    expect(buildConfig(write('playwright.config.ts'))?.supported).toBe(false);
  });
  it('returns null without an installation', () => {
    expect(buildConfig(write('playwright.config.ts'))).toBeNull();
  });
});

describe('configForFile', () => {
  function cfg(dirRel: string, supported = true): PlaywrightConfig {
    const configDir = path.join(root, dirRel);
    return {
      configPath: path.join(configDir, 'playwright.config.ts'),
      configDir,
      playwrightCli: '',
      playwrightVersion: { major: 1, minor: 64, patch: 0 },
      supported,
      rootDir: null,
      testDirs: [path.join(configDir, 'tests')],
      tests: [],
      discoveryState: 'idle',
      projects: [],
      selection: { projects: [], source: 'single', updatedAt: null },
      noticeKey: null,
    };
  }
  it('chooses the nearest config (longest configDir prefix)', () => {
    const ws: Workspace = { rootUri: '', rootPath: root, configs: [cfg(''), cfg('packages/web')], lastRun: null, versionWarningShown: false };
    expect(configForFile(ws, path.join(root, 'packages/web/tests/a.spec.ts'))?.configDir).toBe(path.join(root, 'packages/web'));
    expect(configForFile(ws, path.join(root, 'tests/b.spec.ts'))?.configDir).toBe(root);
  });
  it('ignores unsupported configs and files outside every config', () => {
    const ws: Workspace = { rootUri: '', rootPath: root, configs: [cfg('packages/web', false)], lastRun: null, versionWarningShown: false };
    expect(configForFile(ws, path.join(root, 'packages/web/tests/a.spec.ts'))).toBeNull();
    expect(configForFile({ ...ws, configs: [cfg('packages/web')] }, path.join(root, 'other/a.spec.ts'))).toBeNull();
  });
  it('does not treat a sibling folder with a shared prefix as inside', () => {
    const ws: Workspace = { rootUri: '', rootPath: root, configs: [cfg('packages/web')], lastRun: null, versionWarningShown: false };
    expect(configForFile(ws, path.join(root, 'packages/webapp/tests/a.spec.ts'))).toBeNull();
  });
  it('isUnderTestDirs checks discovered test directories', () => {
    const c = cfg('');
    expect(isUnderTestDirs(c, path.join(root, 'tests/x.spec.ts'))).toBe(true);
    expect(isUnderTestDirs(c, path.join(root, 'src/x.ts'))).toBe(false);
  });
});

describe('several configurations', () => {
  const make = (...files: string[]) => {
    fakePlaywright('', '1.64.0');
    return files.map((f) => buildConfig(write(f)) as PlaywrightConfig);
  };
  const names = (configs: PlaywrightConfig[]) => configs.map((c) => path.relative(root, c.configPath));
  const ws = (configs: PlaywrightConfig[]) => ({ configs }) as unknown as Workspace;

  it('recognizes other names than the standard one', () => {
    for (const name of ['playwright.config.ts', 'playwright.staging.config.ts', 'playwright.load-sessions.config.mjs', 'playwright-ct.config.js', 'e2e.playwright.config.ts']) expect(isConfigFile(name), name).toBe(true);
    for (const name of ['oxlint.config.ts', 'playwright.staging.ts', 'playwright.config.ts.bak', 'tsconfig.json']) expect(isConfigFile(name), name).toBe(false);
  });

  it('uses the standard one of a folder, else the first by name', () => {
    const configs = make('e2e/playwright.provision.config.ts', 'e2e/playwright.config.js', 'e2e/playwright.config.ts', 'api/playwright.b.config.ts', 'api/playwright.a.config.ts');
    groupConfigs(configs);
    expect(names(configs.filter(isActive))).toEqual(['e2e/playwright.config.ts', 'api/playwright.a.config.ts']);
  });

  it('uses the remembered one while it exists, and keeps the one in use', () => {
    const configs = make('playwright.config.ts', 'playwright.staging.config.ts');
    groupConfigs(configs, { [root]: configs[1].configPath });
    expect(names(configs.filter(isActive))).toEqual(['playwright.staging.config.ts']);
    groupConfigs(configs, {});
    expect(names(configs.filter(isActive))).toEqual(['playwright.staging.config.ts']);
    const again = make('playwright.config.ts');
    groupConfigs(again, { [root]: path.join(root, 'playwright.deleted.config.ts') });
    expect(names(again.filter(isActive))).toEqual(['playwright.config.ts']);
  });

  it('keeps the configurations of a monorepo apart, and adds a subfolder of variants to its parent', () => {
    const configs = make('playwright.config.ts', 'apps/shop/playwright.config.ts', 'apps/shop/configs/playwright.staging.config.ts');
    groupConfigs(configs);
    expect(names(configs.filter(isActive))).toEqual(['playwright.config.ts', 'apps/shop/playwright.config.ts']);
    expect(names(alternatives(ws(configs), configs[1]))).toEqual(['apps/shop/playwright.config.ts', 'apps/shop/configs/playwright.staging.config.ts']);
    configs[1].active = false;
    configs[2].active = true;
    expect(configForFile(ws(configs), path.join(root, 'apps/shop/tests/a.spec.ts'))).toBe(configs[2]);
    expect(activeConfig(ws(configs), configs[1])).toBe(configs[2]);
  });

  it('finds a configuration by its test directories when it lies beside the tests', () => {
    const configs = make('configs/playwright.config.ts');
    groupConfigs(configs);
    configs[0].testDirs = [path.join(root, 'tests')];
    expect(configForFile(ws(configs), path.join(root, 'tests/a.spec.ts'))).toBe(configs[0]);
    expect(configForFile(ws(configs), path.join(root, 'src/app.ts'))).toBeNull();
  });

  it('labels them shortly, and by file name when two labels would be equal', () => {
    const configs = make('playwright.config.ts', 'playwright.load-sessions.config.ts', 'playwright-ct.config.ts', 'configs/playwright.staging.config.ts');
    groupConfigs(configs);
    expect(configs.map((c) => configLabel(c, configs))).toEqual(['default', 'load-sessions', 'ct', 'configs/playwright.staging.config.ts']);
    const twins = make('x/playwright.config.ts', 'x/playwright.config.js');
    groupConfigs(twins);
    expect(twins.map((c) => configLabel(c, twins))).toEqual(['playwright.config.ts', 'playwright.config.js']);
  });
});
