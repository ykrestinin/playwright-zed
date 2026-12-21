import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONFIG, FIXTURE, TestClient, uriOf } from './helpers';

// The snapshot holds the text of value.txt, so changing that file makes the test fail until
// its snapshot is updated.
const SPEC = `import * as fs from 'node:fs';
import * as path from 'node:path';
import { test, expect } from '@playwright/test';

test('matches the stored value', async () => {
  expect(fs.readFileSync(path.join(__dirname, 'value.txt'), 'utf8')).toMatchSnapshot('value.txt');
});
`;
const LINE = 4; // 0-based title line

let dir: string;
let client: TestClient;
const spec = () => path.join(dir, 'tests', 'snap.spec.ts');
const setValue = (text: string) => fs.writeFileSync(path.join(dir, 'tests', 'value.txt'), text);
const snapshots = () => {
  const snapDir = path.join(dir, 'tests', 'snap.spec.ts-snapshots');
  return fs.existsSync(snapDir) ? fs.readdirSync(snapDir).map((f) => fs.readFileSync(path.join(snapDir, f), 'utf8')) : [];
};
const runLog = async () => fs.readFileSync((await client.status())[0].outputFile, 'utf8');
const statusOf = (log: string) => /^# status: (\w+)/m.exec(log)?.[1];

beforeAll(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pw-zed-snapshots-')));
  fs.mkdirSync(path.join(dir, 'tests'));
  fs.copyFileSync(CONFIG, path.join(dir, 'playwright.config.ts'));
  fs.symlinkSync(path.join(FIXTURE, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  fs.writeFileSync(spec(), SPEC);
  setValue('one');
  client = await TestClient.start(dir);
  await client.waitForDiscovery();
});
afterAll(async () => {
  await client.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('Update snapshots', () => {
  it('is offered for the test at the cursor and for the file', async () => {
    const at = (line: number) => client.codeActions(spec(), line).then((a) => a.map((x) => x.title));
    expect(await at(LINE)).toContain('Playwright: Update snapshots of test at cursor');
    expect(await at(0)).toContain('Playwright: Update snapshots in file');
  });

  it('writes the snapshot, then a changed value fails until the snapshot is updated', async () => {
    await client.execute('playwright.updateSnapshots', [{ uri: uriOf(spec()), line: LINE }]);
    let log = await runLog();
    expect(log).toMatch(/^# command: .*--update-snapshots/m);
    expect(statusOf(log)).toBe('passed');
    expect(snapshots()).toEqual(['one']);

    setValue('two');
    await client.execute('playwright.runAtCursor', [{ uri: uriOf(spec()), line: LINE }]);
    log = await runLog();
    expect(log).not.toMatch(/^# command: .*--update-snapshots/m);
    expect(statusOf(log)).toBe('failed');
    expect(snapshots()).toEqual(['one']);

    await client.execute('playwright.updateSnapshots', [{ uri: uriOf(spec()), line: LINE }]);
    expect(statusOf(await runLog())).toBe('passed');
    expect(snapshots()).toEqual(['two']);
  });

  it('is not repeated by Re-run last', async () => {
    setValue('three');
    await client.execute('playwright.rerunLast', [{ uri: uriOf(spec()) }]);
    const log = await runLog();
    expect(log).not.toMatch(/^# command: .*--update-snapshots/m);
    expect(statusOf(log)).toBe('failed');
  });
});
