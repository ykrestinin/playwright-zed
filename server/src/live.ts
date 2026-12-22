import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { OUTPUT_CAP_BYTES, RUNS_SUBDIR } from './output';

/**
 * The results tab: a task in Zed's terminal panel runs `results.js`, which follows the output of
 * every run started from the editor. Zed lets a language server neither open a terminal nor
 * write to one, so the two sides meet in files under the state directory:
 * - `runs/<key>.live`: the newest run's output as it arrives, a new file (inode) per run;
 * - `runs/<key>.viewer`: touched by an open tab every second, so the server knows it is there;
 * - `runs/<key>.rerun`: left by a tab that "Rerun task" restarted, a request to repeat the last run.
 */
export interface LiveFiles {
  live: string;
  viewer: string;
  rerun: string;
}

/** A tab that stopped touching its file for this long was killed without cleaning up. */
export const VIEWER_STALE_MS = 5000;
export const VIEWER_BEAT_MS = 1000;
/** The script the task starts; it leads to the server that ran last, wherever Zed installed it. */
export const LAUNCHER_FILE = 'results.js';

export function liveFiles(dir: string, rootPath: string): LiveFiles {
  const key = crypto.createHash('sha1').update(rootPath).digest('hex').slice(0, 16);
  const at = (extension: string) => path.join(dir, RUNS_SUBDIR, `${key}.${extension}`);
  return { live: at('live'), viewer: at('viewer'), rerun: at('rerun') };
}

export function viewerOpen(files: LiveFiles, now: number = Date.now()): boolean {
  try {
    return now - fs.statSync(files.viewer).mtimeMs < VIEWER_STALE_MS;
  } catch {
    return false;
  }
}

/** Takes the tab's request to repeat the last run, if there is a recent one; an old one is dropped. */
export function takeRerunRequest(files: LiveFiles, now: number = Date.now()): boolean {
  try {
    const { mtimeMs } = fs.statSync(files.rerun);
    fs.unlinkSync(files.rerun);
    return now - mtimeMs < VIEWER_STALE_MS;
  } catch {
    return false;
  }
}

/** Writes `<dir>/results.js`, which loads the viewer next to this module. Throws on failure. */
export function writeLauncher(dir: string, viewerScript: string = path.join(__dirname, 'results.js')): string {
  const file = path.join(dir, LAUNCHER_FILE);
  const text = `// Written by the Playwright language server; the "Playwright results" task starts it.\nrequire(${JSON.stringify(viewerScript)}).main(${JSON.stringify(dir)});\n`;
  try {
    if (fs.readFileSync(file, 'utf8') === text) return file;
  } catch {
    // not there yet
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, text, { mode: 0o600 });
  fs.renameSync(temp, file);
  return file;
}

/** One run's output on its way to the results tab. Writing never throws: a run must not fail over it. */
export class LiveRun {
  private fd: number | null = null;
  private written = 0;

  constructor(
    file: string,
    title: string,
    private readonly color: boolean,
    startedAt: Date,
    private readonly onProblem: (message: string) => void = () => {},
  ) {
    const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      this.fd = fs.openSync(temp, 'w', 0o600);
      const time = startedAt.toTimeString().slice(0, 8);
      this.write(`${color ? `\u001b[1;36m── ${title}\u001b[0m\u001b[2m  ${time}\u001b[0m` : `── ${title}  ${time}`}\n`);
      fs.renameSync(temp, file);
    } catch (error) {
      this.close();
      try {
        fs.rmSync(temp, { force: true });
      } catch {
        // it was never created
      }
      onProblem((error as Error).message);
    }
  }

  write(chunk: Buffer | string): void {
    if (this.fd === null) return;
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    try {
      if (this.written + bytes.length > OUTPUT_CAP_BYTES) {
        fs.writeSync(this.fd, '\n[output truncated]\n');
        this.close();
        return;
      }
      fs.writeSync(this.fd, bytes);
      this.written += bytes.length;
    } catch (error) {
      this.close();
      this.onProblem((error as Error).message);
    }
  }

  /** The last line of a run that Playwright could not sum up itself. */
  end(problem?: string): void {
    if (problem) this.write(`\n${this.color ? `\u001b[33m${problem}\u001b[0m` : problem}\n`);
    this.write('\n');
    this.close();
  }

  private close(): void {
    if (this.fd === null) return;
    fs.closeSync(this.fd);
    this.fd = null;
  }
}
