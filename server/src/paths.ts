import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Failure, PlaywrightConfig, RunResult, StepEvent, TraceRecord } from './types';

export type RealpathFn = (p: string) => string;

const defaultRealpath: RealpathFn = (p) => fs.realpathSync.native(p);

/**
 * Playwright reports test files, error locations, step locations and attachments with
 * symlinks resolved (`/private/var/...` on macOS, where `/var` is a symlink), while the editor
 * and the server know the workspace by the path it was opened with (`/var/...`). The two
 * strings never compare equal, so a project reached through a symlink got no lenses, no
 * runs and no diagnostics. EditorPaths maps a resolved path back to the editor's form: for
 * every directory whose real path differs from its own spelling, a path under the real
 * directory is rewritten under the directory as the editor knows it. Paths that are already
 * in the editor's form, or outside every known directory, pass through unchanged.
 */
export class EditorPaths {
  private readonly pairs: { real: string; alias: string }[];

  constructor(dirs: Iterable<string | null | undefined>, realpath: RealpathFn = defaultRealpath) {
    const byReal = new Map<string, string>();
    for (const dir of dirs) {
      if (!dir) continue;
      let real: string;
      try {
        real = realpath(dir);
      } catch {
        continue; // a test directory that does not exist yet has nothing to map
      }
      if (real !== dir && !byReal.has(real)) byReal.set(real, dir);
    }
    // Longest real prefix first, so a nested directory with its own symlink wins.
    this.pairs = Array.from(byReal, ([real, alias]) => ({ real, alias })).sort((a, b) => b.real.length - a.real.length);
  }

  /** True when no directory is reached through a symlink: every path maps to itself. */
  get isIdentity(): boolean {
    return this.pairs.length === 0;
  }

  map(p: string): string {
    for (const { real, alias } of this.pairs) {
      if (p === real) return alias;
      if (p.startsWith(real + path.sep)) return alias + p.slice(real.length);
    }
    return p;
  }

  mapFailure(failure: Failure): Failure {
    return { ...failure, file: this.map(failure.file), testFile: this.map(failure.testFile) };
  }

  mapTrace(record: TraceRecord): TraceRecord {
    return { ...record, file: this.map(record.file), path: this.map(record.path) };
  }

  /** The run's failures and traces in the editor's form. */
  mapResult(result: RunResult): RunResult {
    if (this.isIdentity) return result;
    return {
      ...result,
      failures: result.failures.map((f) => this.mapFailure(f)),
      traces: result.traces.map((t) => this.mapTrace(t)),
      ...(result.results ? { results: result.results.map((r) => ({ ...r, file: this.map(r.file) })) } : {}),
    };
  }

  /** A step reporter event with its test, step and trace paths in the editor's form. */
  mapEvent(event: StepEvent): StepEvent {
    if (this.isIdentity) return event;
    return {
      ...event,
      test: { ...event.test, file: this.map(event.test.file) },
      ...(event.step ? { step: { ...event.step, file: this.map(event.step.file) } } : {}),
      ...(event.traceLive ? { traceLive: this.map(event.traceLive) } : {}),
      ...(event.trace ? { trace: this.map(event.trace) } : {}),
    };
  }
}

const cache = new WeakMap<PlaywrightConfig, { key: string; paths: EditorPaths }>();

/** The path mapping for one config: its directory, Playwright's rootDir and test directories. */
export function editorPathsFor(config: PlaywrightConfig, realpath?: RealpathFn): EditorPaths {
  const key = [config.configDir, config.rootDir ?? '', ...config.testDirs].join('\u0000');
  const hit = realpath ? undefined : cache.get(config);
  if (hit && hit.key === key) return hit.paths;
  const paths = new EditorPaths([config.configDir, config.rootDir, ...config.testDirs], realpath);
  if (!realpath) cache.set(config, { key, paths });
  return paths;
}
