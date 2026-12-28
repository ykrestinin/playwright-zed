import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FIXTURE, MessageType, TestClient, removeTempProjects, trackTempDir, uriOf } from './helpers';

// A monorepo whose e2e folder holds the standard configuration beside three for other purposes.
const SELECT = 'playwright.selectConfig';
const RUN = 'playwright.runAtCursor';
let client: TestClient | undefined;
afterEach(async () => {
  await client?.stop();
  client = undefined;
  removeTempProjects();
});

const SPEC = (title: string) => `import { test } from '@playwright/test';\n\ntest('${title}', () => {});\n`;

/** Every configuration leaves `<name>.loaded` behind when Playwright loads it. */
function configFile(dir: string, file: string, body: string, before = ''): string {
  const full = path.join(dir, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(`${full}.loaded`)}, '');\n${before}\nexport default { reporter: 'list', ${body} };\n`);
  return full;
}

function monorepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-zed-configs-'));
  trackTempDir(root);
  fs.symlinkSync(path.join(FIXTURE, 'node_modules'), path.join(root, 'node_modules'), 'dir');
  const e2e = path.join(root, 'e2e');
  const spec = path.join(e2e, 'tests/one.spec.ts');
  const other = path.join(e2e, 'tests/two.spec.ts');
  const setup = path.join(e2e, 'provision/users.spec.ts');
  for (const [file, title] of [[spec, 'one'], [other, 'two'], [setup, 'users']]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, SPEC(title));
  }
  const standard = configFile(e2e, 'playwright.config.ts', "testDir: './tests'");
  const load = configFile(e2e, 'playwright.load-sessions.config.ts', "testDir: './tests'", "throw new Error('SESSION_FILE is not set');");
  const provision = configFile(e2e, 'playwright.provision.config.ts', "testDir: './provision'");
  const staging = configFile(e2e, 'playwright.staging.config.ts', "testDir: './tests', testMatch: 'one.spec.ts'");
  return { root, e2e, spec, other, setup, standard, load, provision, staging };
}

const loaded = (config: string) => fs.existsSync(`${config}.loaded`);
const start = async (root: string, stateDir?: string) => {
  client = await TestClient.start(root, { answer: null, clientInfo: { name: 'Zed', version: '1.26.0' }, ...(stateDir ? { stateDir } : {}) });
  await client.waitForDiscovery();
  return client;
};
const inUse = async (c: TestClient) => (await c.status())[0].configs.filter((x: any) => x.active).map((x: any) => path.basename(x.configPath));
const titles = async (c: TestClient, file: string) => (await c.codeActions(file, 2)).map((a: any) => a.title);

describe('several configurations in one folder', () => {
  it('uses the standard one and loads none of the others', async () => {
    const repo = monorepo();
    const c = await start(repo.root);
    expect(await inUse(c)).toEqual(['playwright.config.ts']);
    expect(await c.codeLenses(repo.spec)).toHaveLength(1);
    expect(await titles(c, repo.spec)).toContain('Playwright: Configuration: default…');
    await c.execute('playwright.toggleOptions', [{ uri: uriOf(repo.spec), line: 2 }]);
    const row = (await c.allCodeLenses(repo.spec)).find((l) => l.command.title === 'config: default…');
    c.answers.push(null);
    await c.execute(row.command.command, row.command.arguments);
    await c.waitFor('window/showMessageRequest');
    // reachable from a file only another configuration lists
    expect(await c.codeLenses(repo.setup)).toHaveLength(0);
    expect(await titles(c, repo.setup)).toContain('Playwright: Configuration: default…');
    expect([repo.standard, repo.load, repo.provision, repo.staging].map(loaded)).toEqual([true, false, false, false]);
  });

  it('switches from the list of configurations, runs with the chosen one and remembers it', async () => {
    const repo = monorepo();
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-zed-state-'));
    trackTempDir(stateDir);
    const c = await start(repo.root, stateDir);
    c.answers.push('[ ] playwright.staging.config.ts');
    await c.execute(SELECT, [{ uri: uriOf(repo.spec) }]);
    await c.waitFor('window/showMessage', (p) => p.message === 'Playwright: using playwright.staging.config.ts, 1 test(s)');
    expect(c.prompts()[0].message).toBe('Playwright: configuration for the tests of e2e');
    expect(c.prompts()[0].actions.map((a: any) => a.title)).toEqual(['[x] playwright.config.ts', '[ ] playwright.load-sessions.config.ts', '[ ] playwright.provision.config.ts', '[ ] playwright.staging.config.ts']);
    expect(await c.codeLenses(repo.other)).toHaveLength(0);
    c.clear();
    await c.execute(RUN, [{ uri: uriOf(repo.spec), line: 2 }]);
    const command = c.messages('window/logMessage').map((m) => m.params.message as string).find((m) => /run \d+ command: /.test(m));
    expect(command).toContain(`-c ${repo.staging}`);
    expect(c.showMessages(MessageType.Info).join()).toContain('1 passed');
    expect([repo.load, repo.provision].map(loaded)).toEqual([false, false]);
    await c.stop();

    expect(await inUse(await start(repo.root, stateDir))).toEqual(['playwright.staging.config.ts']);
  });

  it('keeps the current one when the chosen one does not load', async () => {
    const repo = monorepo();
    const c = await start(repo.root);
    await c.execute(SELECT, [{ uri: uriOf(repo.spec), config: 'playwright.load-sessions.config.ts' }]);
    const [message] = c.showMessages(MessageType.Error);
    expect(message).toContain('could not load playwright.load-sessions.config.ts, playwright.config.ts stays in use: ');
    expect(message).toContain('SESSION_FILE is not set');
    expect(await inUse(c)).toEqual(['playwright.config.ts']);
    expect(await c.codeLenses(repo.spec)).toHaveLength(1);
  });

  it('moves watches along, re-runs with the one in use, and says when it lacks the test', async () => {
    const repo = monorepo();
    const c = await start(repo.root);
    for (const file of [repo.spec, repo.other]) await c.execute('playwright.toggleWatch', [{ uri: uriOf(file), line: 2, scope: 'test', quiet: true }]);
    await c.execute(RUN, [{ uri: uriOf(repo.other), line: 2 }]);
    await c.execute(SELECT, [{ uri: uriOf(repo.spec), config: 'playwright.staging.config.ts' }]);
    expect(c.showMessages().at(-1)).toBe('Playwright: using playwright.staging.config.ts, 1 test(s); stopped watching tests/two.spec.ts › two, which it does not list');
    expect((await c.allCodeLenses(repo.spec)).map((l) => l.command.title)).toContain('[x] watch');
    await c.execute('playwright.rerunLast', [{ uri: uriOf(repo.other) }]);
    expect(c.showMessages(MessageType.Warning).at(-1)).toBe('Playwright: no tests in tests/two.spec.ts:3 with playwright.staging.config.ts, the configuration in use now');
    await c.execute(SELECT, [{ uri: uriOf(repo.spec), config: 'playwright.config.ts' }]);
    c.clear();
    await c.execute('playwright.rerunLast', [{ uri: uriOf(repo.other) }]);
    expect(c.showMessages(MessageType.Info).join()).toContain('1 passed');
  });

  it('offers a configuration saved later without putting it in use', async () => {
    const repo = monorepo();
    const c = await start(repo.root);
    const added = configFile(repo.e2e, 'playwright.qa.config.ts', "testDir: './tests'");
    await c.open(added);
    await c.save(added);
    await c.waitForStatus((s) => (s[0].configs.length === 5 ? true : null));
    expect(await inUse(c)).toEqual(['playwright.config.ts']);
    expect(loaded(added)).toBe(false);
  });
});

describe('a configuration beside its tests', () => {
  it('shows lenses and runs', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-zed-configs-'));
    trackTempDir(root);
    fs.symlinkSync(path.join(FIXTURE, 'node_modules'), path.join(root, 'node_modules'), 'dir');
    configFile(root, 'configs/playwright.config.ts', "testDir: '../tests'");
    const spec = path.join(root, 'tests/one.spec.ts');
    fs.mkdirSync(path.dirname(spec));
    fs.writeFileSync(spec, SPEC('one'));
    const c = await start(root);
    expect(await c.codeLenses(spec)).toHaveLength(1);
    await c.execute(RUN, [{ uri: uriOf(spec), line: 2 }]);
    expect(c.showMessages(MessageType.Info).join()).toContain('1 passed');
  });
});
