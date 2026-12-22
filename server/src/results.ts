import * as fs from 'node:fs';
import * as path from 'node:path';
import { VIEWER_BEAT_MS, liveFiles, type LiveFiles } from './live';

export const FOLLOW_POLL_MS = 100;

/**
 * Follows the live file: everything appended to it, and from the start again when a new run
 * replaced it (another inode; the old one stays open until then, so its number is not reused).
 */
export function follow(files: LiveFiles, write: (chunk: Buffer) => void, intervalMs = FOLLOW_POLL_MS): { stop(): void } {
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
      drain();
    } catch {
      // no run yet
    }
  };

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

/** Entry of the "Playwright results" task: `node results.js <workspace root>`. */
export function main(stateDir: string, argv: string[] = process.argv.slice(2)): void {
  const root = path.resolve(argv[0] || process.cwd());
  const files = liveFiles(stateDir, root);
  const beat = () => {
    try {
      fs.mkdirSync(path.dirname(files.viewer), { recursive: true, mode: 0o700 });
      fs.writeFileSync(files.viewer, `${process.pid}\n`, { mode: 0o600 });
    } catch {
      // the editor then keeps its notifications
    }
  };
  process.stdout.write(`\u001b[2mPlaywright results for ${path.basename(root)}: runs started from the editor appear here. Ctrl+C closes.\u001b[0m\n\n`);
  beat();
  setInterval(beat, VIEWER_BEAT_MS);
  follow(files, (chunk) => process.stdout.write(chunk));
  // Another open tab of the same workspace writes the file again with its next beat.
  process.on('exit', () => fs.rmSync(files.viewer, { force: true }));
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => process.exit(0));
  process.stdout.on('error', () => process.exit(0));
}
