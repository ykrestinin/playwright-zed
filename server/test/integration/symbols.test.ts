import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FIXTURE, TestClient, uriOf } from './helpers';

const PASSING = path.join(FIXTURE, 'tests', 'passing.spec.ts');
let client: TestClient;

beforeAll(async () => {
  client = await TestClient.start(FIXTURE);
  await client.waitForDiscovery();
});
afterAll(async () => {
  await client.stop();
});

describe('workspace symbols', () => {
  it('lists the discovered tests, each once, and jumps to the title line', async () => {
    const all = await client.workspaceSymbols('');
    const adds = all.filter((s) => s.name === 'adds numbers');
    expect(adds).toHaveLength(1); // one entry, though the test runs in two projects
    expect(adds[0]).toMatchObject({ containerName: 'Playwright · tests/passing.spec.ts', location: { uri: uriOf(PASSING), range: { start: { line: 2 } } } });
  });

  it('filters by the query', async () => {
    const found = await client.workspaceSymbols('adds numbers');
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((s) => /a.*d.*d.*s/i.test(`${s.containerName} ${s.name}`))).toBe(true);
    expect(await client.workspaceSymbols('no such test qqq')).toEqual([]);
  });
});
