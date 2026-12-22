import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONFIG, FIXTURE, TestClient, uriOf } from './helpers';

const A = `import { test, expect } from '@playwright/test';
import { value } from './value';

test('watched', async () => {
  expect(value).toBe(1);
});

test('not watched', async () => {
  expect(1).toBe(1);
});
`;
const L = { watched: 3, notWatched: 7 };

// Two tests in a describe, one of them watched on its own as well, and one test outside.
const B = `import { test, expect } from '@playwright/test';
test.describe('group', () => {
  test('one', async () => { expect(1).toBe(1); });
  test('two', async () => { expect(2).toBe(2); });
});
test('outside', async () => { expect(3).toBe(3); });
`;

let dir: string;
let client: TestClient;
const file = (name: string) => path.join(dir, 'tests', name);
const runLog = async () => fs.readFileSync((await client.status())[0].outputFile, 'utf8');
const header = (log: string) => /^# Playwright run (\d+) \((\w+), ([^)]*)\)/m.exec(log);
const titles = async (line0: number) => (await client.codeActions(file('a.spec.ts'), line0)).map((a) => a.title as string);

/** Saves a file as the editor does, then waits for the watch run it triggers to finish. */
async function saveAndWaitForRun(name: string, previousRunId: string | undefined): Promise<string> {
  await client.open(file(name), 1);
  await client.save(file(name));
  for (let i = 0; i < 600; i++) {
    const log = await runLog().catch(() => '');
    const h = header(log);
    if (h && h[1] !== previousRunId && h[2] === 'watch' && !/^# status: running/m.test(log)) return log;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('no watch run');
}

beforeAll(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pw-zed-watch-')));
  fs.mkdirSync(path.join(dir, 'tests'));
  fs.copyFileSync(CONFIG, path.join(dir, 'playwright.config.ts'));
  fs.symlinkSync(path.join(FIXTURE, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  fs.writeFileSync(file('a.spec.ts'), A);
  fs.writeFileSync(file('b.spec.ts'), B);
  fs.writeFileSync(file('value.ts'), 'export const value = 1;\n');
  client = await TestClient.start(dir);
  await client.waitForDiscovery();
});
afterAll(async () => {
  await client.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('watch', () => {
  it('offers toggles for the test at the cursor and the file', async () => {
    expect(await titles(L.watched)).toEqual(expect.arrayContaining(['Playwright: [ ] Watch "watched"', 'Playwright: [ ] Watch file']));
    expect((await titles(0)).some((t) => t.includes('Watch "'))).toBe(false);
  });

  it('re-runs a watched test when its file is saved, at its new line', async () => {
    await client.execute('playwright.toggleWatch', [{ uri: uriOf(file('a.spec.ts')), line: L.watched, scope: 'test' }]);
    expect(await titles(L.watched)).toEqual(expect.arrayContaining(['Playwright: [x] Watch "watched"', 'Playwright: Stop watching (1)']));
    fs.writeFileSync(file('a.spec.ts'), `// moved down\n${A}`);
    const log = await saveAndWaitForRun('a.spec.ts', undefined);
    expect(header(log)?.[3]).toBe('tests/a.spec.ts:5');
    expect(log).toMatch(/^# status: passed/m);
  });

  it('re-runs everything watched when a helper is saved', async () => {
    const previous = header(await runLog())?.[1];
    fs.writeFileSync(file('value.ts'), 'export const value = 2;\n');
    const log = await saveAndWaitForRun('value.ts', previous);
    expect(header(log)?.[3]).toBe('tests/a.spec.ts:5');
    expect(log).toMatch(/^# status: failed/m);
  });

  it('re-runs a watched describe, alone and together with a test inside it', async () => {
    await client.execute('playwright.stopWatching', [{ uri: uriOf(file('a.spec.ts')) }]);
    const uri = uriOf(file('b.spec.ts'));
    await client.execute('playwright.toggleWatch', [{ uri, line: 1, scope: 'test' }]);
    const first = await saveAndWaitForRun('b.spec.ts', header(await runLog().catch(() => ''))?.[1]);
    expect(header(first)?.[3]).toBe('tests/b.spec.ts:2');
    expect(first).toMatch(/^# status: passed/m);
    expect(first).toMatch(/2 passed/);

    await client.execute('playwright.toggleWatch', [{ uri, line: 2, scope: 'test' }]);
    const both = await saveAndWaitForRun('b.spec.ts', header(first)?.[1]);
    expect(header(both)?.[3]).toBe('2 watched targets');
    expect(both).toMatch(/2 passed/);
  });

  it('stops watching', async () => {
    await client.execute('playwright.stopWatching', [{ uri: uriOf(file('a.spec.ts')) }]);
    expect((await titles(L.watched + 1)).some((t) => t.startsWith('Playwright: Stop watching'))).toBe(false);
    const previous = header(await runLog())?.[1];
    await client.open(file('value.ts'), 1);
    await client.save(file('value.ts'));
    await new Promise((r) => setTimeout(r, 1500));
    expect(header(await runLog())?.[1]).toBe(previous);
  });
});
