import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LiveRun, VIEWER_STALE_MS, liveFiles, viewerOpen, takeRerunRequest, writeLauncher } from '../../src/live';
import { follow } from '../../src/results';

let dir: string;
let stop: (() => void) | null = null;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-zed-live-'));
});
afterEach(() => {
  stop?.();
  stop = null;
  fs.rmSync(dir, { recursive: true, force: true });
});

const at = new Date('2026-12-22T10:00:00');
const until = async (probe: () => boolean) => {
  for (let i = 0; i < 200 && !probe(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(probe()).toBe(true);
};

describe('the live file and its follower', () => {
  it('delivers a run as it is written, then the next run, losing nothing of the first', async () => {
    const files = liveFiles(dir, '/w');
    let seen = '';
    const follower = follow(files, (chunk) => (seen += chunk.toString()), 20);
    stop = () => follower.stop();
    const first = new LiveRun(files.live, 'a.spec.ts:3', false, at);
    await until(() => seen === '── a.spec.ts:3  10:00:00\n');
    first.write('one\n');
    await until(() => seen.endsWith('one\n'));
    first.write(Buffer.from('two\n'));
    first.end();
    new LiveRun(files.live, 'b.spec.ts', false, at).end('Cancelled by a newer run.');
    await until(() => seen.includes('Cancelled'));
    expect(seen).toBe('── a.spec.ts:3  10:00:00\none\ntwo\n\n── b.spec.ts  10:00:00\n\nCancelled by a newer run.\n\n');
    expect(fs.readdirSync(path.dirname(files.live))).toEqual([path.basename(files.live)]);
  });

  it('reports a file it cannot write and lets the run go on', () => {
    fs.writeFileSync(path.join(dir, 'runs'), 'in the way');
    const problems: string[] = [];
    const run = new LiveRun(liveFiles(dir, '/w').live, 't', false, at, (m) => problems.push(m));
    run.write('x');
    run.end();
    expect(problems).toHaveLength(1);
  });
});

describe('viewerOpen', () => {
  it('needs a file that was touched lately', () => {
    const files = liveFiles(dir, '/w');
    expect(viewerOpen(files)).toBe(false);
    fs.mkdirSync(path.dirname(files.viewer));
    fs.writeFileSync(files.viewer, '1\n');
    expect(viewerOpen(files)).toBe(true);
    expect(viewerOpen(files, Date.now() + VIEWER_STALE_MS + 1000)).toBe(false);
    expect(viewerOpen(liveFiles(dir, '/other'))).toBe(false);
  });
});

describe('takeRerunRequest', () => {
  it('takes a recent request once and drops an old one', () => {
    const files = liveFiles(dir, '/w');
    expect(takeRerunRequest(files)).toBe(false);
    fs.mkdirSync(path.dirname(files.rerun));
    fs.writeFileSync(files.rerun, '');
    expect(takeRerunRequest(files)).toBe(true);
    expect(takeRerunRequest(files)).toBe(false);
    fs.writeFileSync(files.rerun, '');
    expect(takeRerunRequest(files, Date.now() + VIEWER_STALE_MS + 1000)).toBe(false);
    expect(fs.existsSync(files.rerun)).toBe(false);
  });
});

describe('writeLauncher', () => {
  it('leads to the viewer of this server and replaces an older one', () => {
    const file = writeLauncher(dir, '/old/results.js');
    expect(writeLauncher(dir, '/new/results.js')).toBe(file);
    expect(fs.readFileSync(file, 'utf8')).toContain('require("/new/results.js").main(');
    expect(fs.readdirSync(dir)).toEqual(['results.js']);
  });
});
