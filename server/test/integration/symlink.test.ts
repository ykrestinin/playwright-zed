import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONFIG, FIXTURE, TestClient, uriOf } from './helpers';

// A project opened through a symlink (as every temp folder on macOS is: /var -> /private/var).
// Playwright reports files with the symlink resolved; lenses, runs and diagnostics must still
// use the path the editor opened.
const SPEC_SOURCE = `import { test, expect } from '@playwright/test';

test('passes', async () => {
  expect(1).toBe(1);
});

test('fails', async () => {
  expect(1).toBe(2);
});
`;
const L = { passes: 2, fails: 6 };

let realDir: string;
let linkDir: string;
let spec: string;
let client: TestClient;

beforeAll(async () => {
  realDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pw-zed-symlink-real-')));
  fs.mkdirSync(path.join(realDir, 'tests'));
  fs.copyFileSync(CONFIG, path.join(realDir, 'playwright.config.ts'));
  fs.symlinkSync(path.join(FIXTURE, 'node_modules'), path.join(realDir, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(realDir, 'tests/link.spec.ts'), SPEC_SOURCE);
  linkDir = path.join(fs.realpathSync(os.tmpdir()), `pw-zed-symlink-link-${process.pid}`);
  fs.rmSync(linkDir, { force: true });
  fs.symlinkSync(realDir, linkDir, 'dir');
  spec = path.join(linkDir, 'tests/link.spec.ts');
  client = await TestClient.start(linkDir);
  await client.waitForDiscovery();
});
afterAll(async () => {
  await client.stop();
  fs.rmSync(linkDir, { force: true });
  fs.rmSync(realDir, { recursive: true, force: true });
});

describe('a project opened through a symlink', () => {
  it('offers lenses for its tests', async () => {
    const lenses = await client.codeLenses(spec);
    expect(lenses.map((l) => l.range.start.line).sort((a, b) => a - b)).toEqual([L.passes, L.fails]);
  });

  it('runs a test and publishes the failure under the path the editor opened', async () => {
    await client.execute('playwright.runAtCursor', [{ uri: uriOf(spec), line: L.fails }]);
    const diag = await client.waitFor('textDocument/publishDiagnostics', (p) => p.diagnostics.length > 0, 120_000);
    expect(diag.uri).toBe(uriOf(spec));
    expect(diag.diagnostics[0].range.start.line).toBe(L.fails + 1);
  });
});
