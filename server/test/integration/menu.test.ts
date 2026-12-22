import { afterEach, describe, expect, it } from 'vitest';
import { CONFIG, FIXTURE, PASSING, TestClient, uriOf } from './helpers';

// The code action menu stays short; rarer actions and toggles open as a message with buttons.
const ADDS = 2;
let client: TestClient;
const start = async (choice: string | null) => {
  client = await TestClient.start(FIXTURE, { answer: choice as any, clientInfo: { name: 'Zed', version: '1.26.0' } } as any);
  await client.waitForDiscovery();
};
const menuTitles = async (file: string, line: number) => (await client.menu(file, line)).map((a: any) => a.title);
const open = async (title: string) => {
  const entry = (await client.menu(PASSING, ADDS)).find((a: any) => a.title === title);
  await client.execute(entry.command.command, entry.command.arguments);
};
afterEach(() => client.stop());

describe('the code action menu', () => {
  it('keeps the daily actions and puts the rest behind More and Options', async () => {
    await start(null);
    expect(await menuTitles(PASSING, ADDS)).toEqual([
      'Playwright: Run test at cursor', 'Playwright: Run file', 'Playwright: [ ] Watch test at cursor', 'Playwright: Pick locator', 'Playwright: More…', 'Playwright: Options…',
    ]);
    expect(await menuTitles(CONFIG, 0)).toEqual(['Playwright: Pick locator', 'Playwright: Options…']);
  });

  it('opens Options with the current state, answers at once, and a dismissed message changes nothing', async () => {
    await start(null); // the message is never answered, as in Zed when it is dismissed
    await open('Playwright: Options…');
    expect(client.prompts().at(-1).actions.map((a: any) => a.title)).toEqual(['[ ] Show trace viewer', '[ ] Show browser', '[x] chromium', '[ ] mobile', 'Select all projects']);
    expect((await client.status())[0].showBrowser.enabled).toBe(false);
  });

  it('switches the chosen option', async () => {
    await start('[ ] mobile');
    await open('Playwright: Options…');
    await client.waitFor('window/showMessage', (p) => p.message.includes('chromium, mobile'));
    await open('Playwright: Options…');
    expect(client.prompts().at(-1).actions.map((a: any) => a.title)).toContain('[x] mobile');
  });

  it('runs the action chosen in More', async () => {
    await start('[ ] Watch file');
    await open('Playwright: More…');
    await client.waitFor('window/showMessage', (p) => p.message.startsWith('Playwright: watching tests/passing.spec.ts'));
    expect(await menuTitles(PASSING, ADDS)).toContain('Playwright: Stop watching (1)');
  });

  it('runs the submenu command from a file outside every configuration as a warning', async () => {
    await start(null);
    await client.execute('playwright.showOptions', [{ uri: uriOf('/nowhere/x.spec.ts') }]);
    expect(client.prompts()).toEqual([]);
  });
});
