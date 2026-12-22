import * as fs from 'node:fs';
import * as path from 'node:path';
import { VIEWER_BEAT_MS, liveFiles, viewerOpen, type LiveFiles } from './live';

export const FOLLOW_POLL_MS = 100;
/** Clears the screen and the scrollback: the tab shows one run, like VS Code's Test Results. */
export const CLEAR = '\u001b[H\u001b[2J\u001b[3J';
/** A tab that starts this soon after another one ended is the same tab, restarted. */
export const RESTART_MS = 2000;
export const RERUN_ANSWER_MS = 3000;

/**
 * Follows the live file: everything appended to it, and from the start again when a new run
 * replaced it (another inode; the old one stays open until then, so its number is not reused).
 * `onRun` is called before the first output of each run.
 * `skipCurrent` leaves out the run that is already there.
 */
export function follow(files: LiveFiles, write: (chunk: Buffer) => void, intervalMs = FOLLOW_POLL_MS, skipCurrent = false, onRun: () => void = () => {}): { stop(): void } {
  let fd: number | null = null;
  let inode = 0;
  let offset = 0;

  const drain = () => {
    if (fd === null) return;
    const chunk = Buffer.alloc(64 * 1024);
    for (let read; (read = fs.readSync(fd, chunk, 0, chunk.length, offset)) > 0; ) {
      offset += read;
      write(Buffer.from(chunk.subarray(0, read)));
    }
  };
  const tick = () => {
    try {
      drain();
      const current = fs.statSync(files.live).ino;
      if (fd !== null && current === inode) return;
      const next = fs.openSync(files.live, 'r');
      if (fd !== null) {
        drain();
        fs.closeSync(fd);
      }
      fd = next;
      inode = fs.fstatSync(fd).ino;
      offset = 0;
      onRun();
      drain();
    } catch {
      // no run yet
    }
  };

  if (skipCurrent) {
    try {
      fd = fs.openSync(files.live, 'r');
      const { ino, size } = fs.fstatSync(fd);
      inode = ino;
      offset = size;
    } catch {
      // no run yet
    }
  }
  tick();
  const timer = setInterval(tick, intervalMs);
  return {
    stop() {
      clearInterval(timer);
      if (fd !== null) fs.closeSync(fd);
      fd = null;
    },
  };
}

function justTouched(file: string): boolean {
  try {
    return Date.now() - fs.statSync(file).mtimeMs < RESTART_MS;
  } catch {
    return false;
  }
}

/** Entry of the "Playwright results" task: `node results.js <workspace root>`. */
export function main(stateDir: string, argv: string[] = process.argv.slice(2)): void {
  const root = path.resolve(argv[0] || process.cwd());
  const files = liveFiles(stateDir, root);
  const closed = `${files.viewer}-closed`;
  // "Rerun task" on the tab restarts this script. That is taken for what it says: repeat the
  // tests. Zed may start the new process before it ends the old one, or after.
  const restarted = viewerOpen(files) || justTouched(closed);
  const owner = `${process.pid}\n`;
  const isOwner = () => {
    try {
      return fs.readFileSync(files.viewer, 'utf8') === owner;
    } catch {
      return false;
    }
  };
  let first = true;
  const beat = () => {
    try {
      fs.mkdirSync(path.dirname(files.viewer), { recursive: true, mode: 0o700 });
      // The newest tab owns the file; an older one only keeps it fresh.
      if (first || !fs.existsSync(files.viewer)) fs.writeFileSync(files.viewer, owner, { mode: 0o600 });
      else fs.utimesSync(files.viewer, new Date(), new Date());
      first = false;
    } catch {
      // the editor then keeps its notifications
    }
  };
  process.stdout.write(`\u001b[2mPlaywright results for ${path.basename(root)}: runs started from the editor appear here. Ctrl+C closes.\u001b[0m\n\n`);
  beat();
  setInterval(beat, VIEWER_BEAT_MS);
  let answered = false;
  follow(files, (chunk) => {
    answered = true;
    process.stdout.write(chunk);
  }, FOLLOW_POLL_MS, restarted, () => process.stdout.write(CLEAR));
  if (restarted) {
    try {
      fs.writeFileSync(files.rerun, owner, { mode: 0o600 });
    } catch {
      // reported below: nothing answers
    }
    setTimeout(() => {
      if (!answered) process.stdout.write('Nothing to repeat yet: run a test from the editor first.\n\n');
    }, RERUN_ANSWER_MS);
  }
  // Another open tab of the same workspace writes the file again with its next beat.
  process.on('exit', () => {
    if (!isOwner()) return;
    try {
      fs.renameSync(files.viewer, closed);
      fs.utimesSync(closed, new Date(), new Date());
    } catch {
      fs.rmSync(files.viewer, { force: true });
    }
  });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => process.exit(0));
  process.stdout.on('error', () => process.exit(0));
}
