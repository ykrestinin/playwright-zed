import { afterEach, describe, expect, it } from 'vitest';
import { CONFIG, FIXTURE, PASSING, TestClient, uriOf } from './helpers';

// The code action menu stays short; rarer actions and toggles open as a message with buttons.
const ADDS = 2;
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

  const shown = () => client.prompts().map((p) => p.actions.map((a: any) => a.title));
  const promptCount = async (n: number) => { while (client.prompts().length < n) await new Promise((r) => setTimeout(r, 20)); };

  it('keeps Options open: several switches in a row, new marks each time, no extra messages', async () => {
    await start(null);
    client.answers.push('[ ] mobile', '[ ] Show browser');
    await open('Playwright: Options…');
    await promptCount(3);
    expect(shown()).toEqual([
      ['[ ] Show trace viewer', '[ ] Show browser', '[x] chromium', '[ ] mobile', 'Select all projects'],
      ['[ ] Show trace viewer', '[ ] Show browser', '[x] chromium', '[x] mobile'],
      ['[ ] Show trace viewer', '[x] Show browser', '[x] chromium', '[x] mobile'],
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

  it('offers Options as one lens next to the first run lens of a file', async () => {
    await start(null);
    const lenses = await client.allCodeLenses(PASSING);
    const options = lenses.filter((l: any) => l.command.title === '⚙ Options');
    expect(options).toHaveLength(1);
    expect(options[0].range.start.line).toBe(Math.min(...lenses.map((l: any) => l.range.start.line)));
    await client.execute(options[0].command.command, options[0].command.arguments);
    await promptCount(1);
    expect(shown()[0]).toContain('[x] chromium');
  });

  it('runs the action chosen in More', async () => {
    await start(null);
    client.answers.push('[ ] Watch file');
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
