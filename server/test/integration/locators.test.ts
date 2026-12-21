import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONFIG, FIXTURE, MessageType, TestClient } from './helpers';

// The browser runs headless through Playwright's own PW_DEBUG_CONTROLLER_HEADLESS (feature 009).
const SPEC = `import { test, expect } from '@playwright/test';

test('sums', async ({ page }) => {
  await page.setContent('<button>Sum</button>');
  await page.getByRole('button', { name: 'Sum' }).click();
  await page.getByRole('button', {).click();
});
`;
const L = { goodLocator: 4, badLocator: 5 };

let dir: string;
let client: TestClient;
const spec = () => path.join(dir, 'tests', 'pick.spec.ts');
const titles = async (line0: number, character = 10) => {
  const actions = await client.request<any[]>('textDocument/codeAction', {
    textDocument: { uri: `file://${spec()}` },
    range: { start: { line: line0, character }, end: { line: line0, character } },
    context: { diagnostics: [] },
  });
  return actions;
};
const logs = () => client.messages('window/logMessage').map((m) => m.params.message as string);

beforeAll(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pw-zed-locators-')));
  fs.mkdirSync(path.join(dir, 'tests'));
  fs.copyFileSync(CONFIG, path.join(dir, 'playwright.config.ts'));
  fs.symlinkSync(path.join(FIXTURE, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  fs.writeFileSync(spec(), SPEC);
  client = await TestClient.start(dir, { env: { PW_DEBUG_CONTROLLER_HEADLESS: '1' } });
  await client.waitForDiscovery();
  await client.open(spec(), 1);
});
afterAll(async () => {
  await client.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('locators', () => {
  it('offers Pick locator, and no highlight while no browser is open', async () => {
    const list = (await titles(L.goodLocator)).map((a) => a.title as string);
    expect(list).toContain('Playwright: Pick locator');
    expect(list.some((t) => t.startsWith('Playwright: Highlight locator'))).toBe(false);
  });

  it('starts picking in the kept browser, then cancels', async () => {
    const pick = (await titles(L.goodLocator)).find((a) => a.title === 'Playwright: Pick locator');
    await client.execute(pick.command.command, pick.command.arguments);
    expect(client.showMessages(MessageType.Info)).toContain('Playwright: click an element in the browser to pick its locator');
    const [status] = await client.status();
    expect(status.browserServers.map((b: any) => b.state)).toEqual(['ready']);
    expect((await titles(L.goodLocator)).map((a) => a.title)).toContain('Playwright: Cancel pick locator');

    const cancel = (await titles(L.goodLocator)).find((a) => a.title === 'Playwright: Cancel pick locator');
    await client.execute(cancel.command.command, cancel.command.arguments);
    expect(client.showMessages(MessageType.Info)).toContain('Playwright: locator pick cancelled');
    expect((await titles(L.goodLocator)).map((a) => a.title)).toContain('Playwright: Pick locator');
  });

  it('highlights the locator on the line, then hides it', async () => {
    const highlight = (await titles(L.goodLocator)).find((a) => a.title.startsWith('Playwright: Highlight locator'));
    expect(highlight.title).toBe("Playwright: Highlight locator getByRole('button', { name: 'Sum' })");
    await client.execute(highlight.command.command, highlight.command.arguments);
    expect(logs()).toContain("playwright: highlighted getByRole('button', { name: 'Sum' })");
    const hide = (await titles(L.goodLocator)).find((a) => a.title === 'Playwright: Hide locator highlight');
    await client.execute(hide.command.command, hide.command.arguments);
    expect((await titles(L.goodLocator)).some((a) => a.title === 'Playwright: Hide locator highlight')).toBe(false);
  });

  it('warns about a locator Playwright cannot parse', async () => {
    client.clear();
    await client.execute('playwright.highlightLocator', [{ uri: `file://${spec()}`, locator: "getByRole('button', {)" }]);
    expect(client.showMessages(MessageType.Warning).some((m) => m.startsWith('Playwright: could not highlight the locator'))).toBe(true);
  });
});
