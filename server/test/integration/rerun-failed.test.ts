import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONFIG, FIXTURE, TestClient, uriOf } from './helpers';

// Two files with one passing and one failing test each; the failure of b.spec.ts is raised in
// a helper file, so the re-run must target the test's own line, not the error location.
const A = `import { test, expect } from '@playwright/test';

test('a passes', async () => {
  expect(1).toBe(1);
});

test('a fails', async () => {
  expect(1).toBe(2);
});
`;
const B = `import { test } from '@playwright/test';
import { boom } from './helper';

test('b passes', async () => {});

test('b fails', async () => {
  boom();
});
`;
const HELPER = `import { expect } from '@playwright/test';
export function boom() {
  expect('helper').toBe('nope');
}
`;
const C = `import { test, expect } from '@playwright/test';

test('c fails once', async () => {
  expect(1).toBe(2);
});

test('c fails twice', async () => {
  expect(2).toBe(3);
});
`;

let dir: string;
let client: TestClient;
const file = (name: string) => path.join(dir, 'tests', name);
const runLog = async () => fs.readFileSync((await client.status())[0].outputFile, 'utf8');

beforeAll(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pw-zed-rerun-failed-')));
  fs.mkdirSync(path.join(dir, 'tests'));
  fs.copyFileSync(CONFIG, path.join(dir, 'playwright.config.ts'));
  fs.symlinkSync(path.join(FIXTURE, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  fs.writeFileSync(file('a.spec.ts'), A);
  fs.writeFileSync(file('b.spec.ts'), B);
  fs.writeFileSync(file('helper.ts'), HELPER);
  fs.writeFileSync(file('c.spec.ts'), C);
  client = await TestClient.start(dir);
  await client.waitForDiscovery();
});
afterAll(async () => {
  await client.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

const titles = async (name: string) => (await client.codeActions(file(name), 0)).map((a) => a.title);

describe('Re-run failed', () => {
  it('is not offered before a run', async () => {
    expect((await titles('a.spec.ts')).some((t) => t.startsWith('Playwright: Re-run failed'))).toBe(false);
  });

  it('re-runs only the failing tests of the last run, by their own lines', async () => {
    await client.execute('playwright.runFile', [{ uri: uriOf(file('a.spec.ts')) }]);
    await client.execute('playwright.runFile', [{ uri: uriOf(file('b.spec.ts')) }]);
    // Only the newest finished run counts: b.spec.ts had one failure.
    expect(await titles('a.spec.ts')).toContain('Playwright: Re-run failed (1)');

    await client.execute('playwright.rerunFailed', [{ uri: uriOf(file('b.spec.ts')) }]);
    const log = await runLog();
    expect(log).toMatch(/^# Playwright run \d+ \(failed, tests\/b\.spec\.ts:6\)/m);
    expect(log).toContain('tests/b.spec.ts:6');
    expect(log).not.toContain('b.spec.ts:4');
    expect(log).toMatch(/1 failed/);
  });

  it('runs several failing tests together in one run', async () => {
    await client.execute('playwright.runFile', [{ uri: uriOf(file('c.spec.ts')) }]);
    expect(await titles('c.spec.ts')).toContain('Playwright: Re-run failed (2)');
    await client.execute('playwright.rerunFailed', [{ uri: uriOf(file('c.spec.ts')) }]);
    const log = await runLog();
    expect(log).toMatch(/^# Playwright run \d+ \(failed, 2 failed tests\)/m);
    expect(log).toMatch(/tests\/c\.spec\.ts:3 tests\/c\.spec\.ts:7/);
    expect(log).toMatch(/2 failed/);
  });

  it('says so when the last run had no failures', async () => {
    await client.execute('playwright.runAtCursor', [{ uri: uriOf(file('a.spec.ts')), line: 2 }]);
    expect((await titles('a.spec.ts')).some((t) => t.startsWith('Playwright: Re-run failed'))).toBe(false);
    client.clear();
    await client.execute('playwright.rerunFailed', [{ uri: uriOf(file('a.spec.ts')) }]);
    expect(client.showMessages()).toContain('Playwright: no failed tests in the last run');
  });
});
