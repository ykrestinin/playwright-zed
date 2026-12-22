import { afterEach, describe, expect, it } from 'vitest';
import { CONFIG, FIXTURE, PASSING, TestClient, uriOf } from './helpers';

// The code action menu stays short; rarer actions and toggles open as a message with buttons.
const ADDS = 2;
const WATCH = ['[ ] Watch "adds numbers"', '[ ] Watch file'];
let client: TestClient;
const start = async (choice: null) => {
  client = await TestClient.start(FIXTURE, { answer: choice, clientInfo: { name: 'Zed', version: '1.26.0' } });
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
      'Playwright: Run test at cursor', 'Playwright: Run file', 'Playwright: Update snapshots of test at cursor', 'Playwright: Options…',
    ]);
    expect(await menuTitles(CONFIG, 0)).toEqual(['Playwright: Options…']);
  });

  it('opens Options with the current state, answers at once, and a dismissed message changes nothing', async () => {
    await start(null); // the message is never answered, as in Zed when it is dismissed
    await open('Playwright: Options…');
    expect(client.prompts().at(-1).actions.map((a: any) => a.title)).toEqual([...WATCH, '[ ] Show trace viewer', '[ ] Show browser', '[x] chromium', '[ ] mobile', 'Select all projects', 'Pick locator']);
    expect((await client.status())[0].showBrowser.enabled).toBe(false);
  });

  const shown = () => client.prompts().map((p) => p.actions.map((a: any) => a.title));
  const promptCount = async (n: number) => { while (client.prompts().length < n) await new Promise((r) => setTimeout(r, 20)); };

  it('keeps Options open: several switches in a row, new marks each time, no extra messages', async () => {
    await start(null);
    client.answers.push('[ ] mobile', '[ ] Show browser');
    await open('Playwright: Options…');
    await promptCount(3);
    expect(shown()).toEqual([
      [...WATCH, '[ ] Show trace viewer', '[ ] Show browser', '[x] chromium', '[ ] mobile', 'Select all projects', 'Pick locator'],
      [...WATCH, '[ ] Show trace viewer', '[ ] Show browser', '[x] chromium', '[x] mobile', 'Pick locator'],
      [...WATCH, '[ ] Show trace viewer', '[x] Show browser', '[x] chromium', '[x] mobile', 'Pick locator'],
    ]);
    expect(client.showMessages()).toEqual([]);
    expect((await client.status())[0].showBrowser.enabled).toBe(true);
  });

  it('shows one Options list at a time, and a new one after it was closed', async () => {
    await start(null); // the message stays open
    await open('Playwright: Options…');
    await open('Playwright: Options…');
    await client.status();
    expect(client.prompts()).toHaveLength(1);
    await client.stop();

    await start(null);
    client.answers.push(null); // closed
    await open('Playwright: Options…');
    await client.status();
    await open('Playwright: Options…');
    await promptCount(2);
  });

  it('ignores an outdated button and shows the current state instead', async () => {
    await start(null);
    client.answers.push('[x] mobile'); // as if mobile had been switched off meanwhile
    await open('Playwright: Options…');
    await promptCount(2);
    expect(shown()[1]).toEqual(shown()[0]);
  });

  it('offers Options next to every test and describe, about that one', async () => {
    await start(null);
    const lenses = await client.allCodeLenses(PASSING);
    const lines = (title: string) => lenses.filter((l: any) => l.command.title === title).map((l: any) => l.range.start.line);
    expect(lines('⚙ Options').length).toBeGreaterThan(1);
    expect(lines('⚙ Options').sort((a, b) => a - b)).toEqual([...lines('▶ Run test'), ...lines('▶ Run describe')].sort((a, b) => a - b));

    await client.menu(PASSING, ADDS + 1, 2); // the editor reports the cursor
    const [first, second] = lenses.filter((l: any) => l.command.title === '⚙ Options');
    await client.execute(second.command.command, second.command.arguments);
    await promptCount(1);
    const watched = shown()[0].find((t: string) => t.includes('Watch "'));
    expect(watched).toBeDefined();
    expect(watched).not.toBe(WATCH[0]);
    expect(client.prompts()[0].message).toBe('Playwright: options for all tests; only Watch "…" is for this test');

    // One list at a time: another test's button says why nothing opens, the same one stays quiet.
    await client.execute(second.command.command, second.command.arguments);
    expect(client.showMessages()).toEqual([]);
    await client.execute(first.command.command, first.command.arguments);
    await client.status();
    expect(client.showMessages()).toEqual(['Playwright: Options is already open for another place; close it first']);
    expect(client.prompts()).toHaveLength(1);
  });

  it('watches a whole describe from its Options', async () => {
    await start(null);
    const lenses = await client.allCodeLenses(PASSING);
    const line = lenses.find((l: any) => l.command.title === '▶ Run describe').range.start.line;
    const lens = lenses.find((l: any) => l.command.title === '⚙ Options' && l.range.start.line === line);
    client.answers.push('[ ] Watch describe "math"');
    await client.execute(lens.command.command, lens.command.arguments);
    await promptCount(2);
    expect(client.prompts()[0].message).toBe('Playwright: options for all tests; only Watch describe "…" is for this describe');
    expect(shown()[1]).toContain('[x] Watch describe "math"');
  });

  it('switches watching from Options without a message', async () => {
    await start(null);
    client.answers.push('[ ] Watch file');
    await open('Playwright: Options…');
    await promptCount(2);
    expect(shown()[1]).toContain('[x] Watch file');
    expect(client.showMessages()).toEqual([]);
    expect(await menuTitles(PASSING, ADDS)).toContain('Playwright: Stop watching (1)');
  });

  it('runs the submenu command from a file outside every configuration as a warning', async () => {
    await start(null);
    await client.execute('playwright.showOptions', [{ uri: uriOf('/nowhere/x.spec.ts') }]);
    expect(client.prompts()).toEqual([]);
  });
});
