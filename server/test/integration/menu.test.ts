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

  it('shows one Options window at a time and says so for another place', async () => {
    await start(null);
    await client.execute('playwright.showOptions', [{ uri: uriOf(PASSING), line: ADDS, character: 0 }]);
    await client.execute('playwright.showOptions', [{ uri: uriOf(PASSING), line: ADDS + 20, character: 0 }]);
    await client.status();
    expect(client.showMessages()).toEqual(['Playwright: Options is already open for another place; close it first']);
    expect(client.prompts()).toHaveLength(1);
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

describe('options in the lens row', () => {
  /** Lens titles per line, as Zed shows them in one row. */
  const rows = async () => {
    const byLine = new Map<number, any[]>();
    for (const l of await client.allCodeLenses(PASSING)) byLine.set(l.range.start.line, [...(byLine.get(l.range.start.line) ?? []), l]);
    return byLine;
  };
  const row = async (line: number) => ((await rows()).get(line) ?? []).map((l) => l.command.title);
  const click = async (line: number, title: string) => {
    const lens = ((await rows()).get(line) ?? []).find((l) => l.command.title === title);
    expect(lens, `${title} on line ${line}`).toBeDefined();
    await client.execute(lens.command.command, lens.command.arguments);
  };
  const DESCRIBE = 12;

  it('unfolds under every test and describe, one at a time, without a window', async () => {
    await start(null);
    for (const [, lenses] of await rows()) expect(lenses.map((l) => l.command.title)).toEqual([expect.stringMatching(/^▶ Run (test|describe)$/), '[ ] watch', '⚙ Options']);

    client.clear();
    await click(ADDS, '⚙ Options');
    await client.waitFor('workspace/codeLens/refresh');
    expect(await row(ADDS)).toEqual(['▶ Run test', '[ ] watch', '⚙ Options ▾', '[ ] watch file', '[ ] trace', '[ ] browser', '[x] chromium', '[ ] mobile', 'all projects', 'Pick locator']);

    await click(DESCRIBE, '⚙ Options');
    expect(await row(ADDS)).toEqual(['▶ Run test', '[ ] watch', '⚙ Options']);
    expect((await row(DESCRIBE)).slice(0, 3)).toEqual(['▶ Run describe', '[ ] watch', '⚙ Options ▾']);

    await click(DESCRIBE, '⚙ Options ▾');
    expect(await row(DESCRIBE)).toEqual(['▶ Run describe', '[ ] watch', '⚙ Options']);
    expect(client.prompts()).toEqual([]);
  });

  it('watches a test without unfolding anything', async () => {
    await start(null);
    client.clear();
    await click(ADDS, '[ ] watch');
    await client.waitFor('workspace/codeLens/refresh');
    expect(await row(ADDS)).toEqual(['▶ Run test', '[x] watch', '⚙ Options']);
    expect(await row(DESCRIBE)).toEqual(['▶ Run describe', '[ ] watch', '⚙ Options']);
  });

  it('switches in place: new marks, still unfolded, no message', async () => {
    await start(null);
    await click(DESCRIBE, '⚙ Options');
    for (const title of ['[ ] watch', '[ ] browser', '[ ] mobile']) {
      client.clear();
      await click(DESCRIBE, title);
      await client.waitFor('workspace/codeLens/refresh');
      expect(client.showMessages()).toEqual([]);
    }
    expect(await row(DESCRIBE)).toEqual(['▶ Run describe', '[x] watch', '⚙ Options ▾', '[ ] watch file', '[ ] trace', '[x] browser', '[x] chromium', '[x] mobile', 'Pick locator']);
    expect(await menuTitles(PASSING, ADDS)).toContain('Playwright: Stop watching (1)');
  });
});
