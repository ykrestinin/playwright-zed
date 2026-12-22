import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { FAILING, FIXTURE, MessageType, PASSING, TestClient, uriOf } from './helpers';

const RUN_AT_CURSOR = 'playwright.runAtCursor';
const SHOW_OUTPUT = 'playwright.showLastRunOutput';
let client: TestClient;
let tab: ChildProcess | null = null;
let shown = '';

beforeAll(async () => {
  client = await TestClient.start(FIXTURE);
  await client.waitForDiscovery();
});
afterAll(async () => {
  tab?.kill();
  await client.stop();
});
beforeEach(() => {
  client.clear();
  shown = '';
});

function openTab(): void {
  const child = spawn(process.execPath, [path.join(client.stateDir, 'results.js'), FIXTURE], { stdio: ['ignore', 'pipe', 'inherit'] });
  child.stdout!.on('data', (chunk: Buffer) => {
    if (child === tab) shown += chunk.toString();
  });
  tab = child;
}
const run = (file: string, line: number) => client.execute(RUN_AT_CURSOR, [{ uri: uriOf(file), line }]);
const summaries = () => client.showMessages().filter((m) => /passed, \d+ failed/.test(m));
async function until(probe: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!probe()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}; the tab shows ${JSON.stringify(shown)}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

it('without a results tab a run ends with a notification', async () => {
  await run(PASSING, 2);
  expect(summaries()).toHaveLength(1);
});

it('an open tab shows runs in color, in place of the notification', async () => {
  openTab();
  await until(() => shown.includes('Playwright results for sample-project') && shown.includes('1 passed'), 'the last run on opening');

  shown = '';
  await run(PASSING, 2);
  await until(() => /1 passed/.test(shown), 'the passed run');
  // Each run starts on a cleared screen.
  expect(shown.startsWith('\u001b[H\u001b[2J\u001b[3J')).toBe(true);
  expect(shown).toContain('── tests/passing.spec.ts:3 [chromium]');
  expect(shown).toContain('\u001b[32m');
  expect(shown).toMatch(/✓|ok/);
  expect(summaries()).toEqual([]);

  await run(FAILING, 2);
  await until(() => /1 failed/.test(shown), 'the failed run');
  expect(summaries()).toEqual([]);
  // The marks in the editor stay, and their text and the saved output are free of color codes.
  const diagnostics = client.messages('textDocument/publishDiagnostics').flatMap((m) => m.params.diagnostics);
  expect(diagnostics.length).toBeGreaterThan(0);
  expect(JSON.stringify(diagnostics)).not.toContain('\\u001b');
  await client.execute(SHOW_OUTPUT, [{ uri: uriOf(FAILING) }]);
  const log = (await client.status())[0].outputFile as string;
  expect(fs.readFileSync(log, 'utf8')).toMatch(/1 failed/);
  expect(fs.readFileSync(log, 'utf8')).not.toContain('\u001b');
});

it.each(['before', 'after'])('"Rerun task" repeats the last run; Zed ends the old process %s the new one starts', async (order) => {
  const old = tab!;
  const ended = new Promise((r) => old.once('exit', r));
  if (order === 'before') {
    old.kill('SIGHUP');
    await ended;
  }
  shown = '';
  openTab();
  if (order === 'after') {
    setTimeout(() => old.kill('SIGHUP'), 300);
    await ended;
  }
  await until(() => /1 failed/.test(shown), 'the repeated run');
  expect(shown.match(/── /g)).toHaveLength(1); // the earlier run is not shown again
  expect(shown).toContain('\u001b[31m');
  await client.waitForStatus((s) => (s[0].marks.active.length === 0 ? true : null));
  expect(summaries()).toEqual([]);
});

it('closing the tab brings the notification back', async () => {
  const closed = new Promise((r) => tab!.once('exit', r));
  tab!.kill('SIGHUP');
  expect(await closed).toBe(0);
  tab = null;
  await run(PASSING, 2);
  expect(summaries()).toHaveLength(1);
});
