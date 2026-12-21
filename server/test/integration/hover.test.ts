import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONFIG, FIXTURE, TestClient, uriOf } from './helpers';

const SPEC = `import { test, expect } from '@playwright/test';

test('passes', async () => {
  expect(1).toBe(1);
});

test('fails', async () => {
  expect(1).toBe(2);
});
`;
const L = { passes: 2, fails: 6 };

let dir: string;
let client: TestClient;
const spec = () => path.join(dir, 'tests', 'hover.spec.ts');
const hoverText = async (line0: number) => (await client.hover(spec(), line0))?.contents?.value as string | undefined;

beforeAll(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pw-zed-hover-')));
  fs.mkdirSync(path.join(dir, 'tests'));
  fs.copyFileSync(CONFIG, path.join(dir, 'playwright.config.ts'));
  fs.symlinkSync(path.join(FIXTURE, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  fs.writeFileSync(spec(), SPEC);
  client = await TestClient.start(dir);
  await client.waitForDiscovery();
});
afterAll(async () => {
  await client.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('hover with the last result', () => {
  it('shows nothing before a run', async () => {
    expect(await client.hover(spec(), L.passes)).toBeNull();
  });

  it('shows each test\'s result on its title line after a run', async () => {
    await client.execute('playwright.runFile', [{ uri: uriOf(spec()) }]);
    expect(await hoverText(L.passes)).toMatch(/✓ passed · chromium · \d+(ms|\.\ds)/);
    const failed = await hoverText(L.fails);
    expect(failed).toMatch(/✗ failed · chromium/);
    expect(failed).toContain('expect(received).toBe(expected)');
    expect(await client.hover(spec(), L.fails + 1)).toBeNull();
  });

  it('keeps a test\'s result when a later run covers another test', async () => {
    await client.execute('playwright.runAtCursor', [{ uri: uriOf(spec()), line: L.passes }]);
    expect(await hoverText(L.fails)).toMatch(/✗ failed/);
  });

  it('drops the file\'s results when it is edited', async () => {
    await client.open(spec(), 1);
    await client.change(spec(), 2, SPEC);
    expect(await client.hover(spec(), L.passes)).toBeNull();
  });
});
