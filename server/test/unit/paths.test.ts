import { describe, expect, it } from 'vitest';
import { EditorPaths } from '../../src/paths';
import type { RunResult, StepEvent } from '../../src/types';

// /work is reached through a symlink to /private/work; /other is a real directory.
const realpath = (p: string) => {
  if (p === '/missing') throw new Error('ENOENT');
  return p.startsWith('/work') ? `/private${p}` : p;
};

describe('EditorPaths', () => {
  it('maps resolved paths back under the directory as the editor knows it', () => {
    const paths = new EditorPaths(['/work/project', '/work/project/tests'], realpath);
    expect(paths.isIdentity).toBe(false);
    expect(paths.map('/private/work/project/tests/a.spec.ts')).toBe('/work/project/tests/a.spec.ts');
    expect(paths.map('/private/work/project')).toBe('/work/project');
    expect(paths.map('/private/work/project/test-results/trace.zip')).toBe('/work/project/test-results/trace.zip');
  });

  it('leaves editor-form paths, unrelated paths and prefix look-alikes alone', () => {
    const paths = new EditorPaths(['/work/project'], realpath);
    expect(paths.map('/work/project/tests/a.spec.ts')).toBe('/work/project/tests/a.spec.ts');
    expect(paths.map('/other/a.spec.ts')).toBe('/other/a.spec.ts');
    expect(paths.map('/private/work/project-two/a.spec.ts')).toBe('/private/work/project-two/a.spec.ts');
  });

  it('is the identity without symlinks and skips directories that do not exist', () => {
    const paths = new EditorPaths(['/other', '/missing', null, ''], realpath);
    expect(paths.isIdentity).toBe(true);
    expect(paths.map('/other/x')).toBe('/other/x');
  });

  it('prefers the longest real prefix when a nested directory has its own symlink', () => {
    const nested = (p: string) => (p === '/a' ? '/real-a' : p === '/a/tests' ? '/elsewhere/tests' : p);
    const paths = new EditorPaths(['/a', '/a/tests'], nested);
    expect(paths.map('/elsewhere/tests/x.spec.ts')).toBe('/a/tests/x.spec.ts');
    expect(paths.map('/real-a/playwright.config.ts')).toBe('/a/playwright.config.ts');
  });

  it('maps failures, traces and step events', () => {
    const paths = new EditorPaths(['/work/p'], realpath);
    const result = {
      failures: [{ file: '/private/work/p/helpers.ts', testFile: '/private/work/p/a.spec.ts', testLine: 3, line: 9, column: 1, title: 't', project: null, message: 'm', fullMessage: 'm' }],
      traces: [{ file: '/private/work/p/a.spec.ts', line: 3, column: 1, title: 't', project: null, path: '/private/work/p/test-results/t/trace.zip', finishedAt: 1 }],
    } as unknown as RunResult;
    const mapped = paths.mapResult(result);
    expect(mapped.failures[0]).toMatchObject({ file: '/work/p/helpers.ts', testFile: '/work/p/a.spec.ts' });
    expect(mapped.traces[0]).toMatchObject({ file: '/work/p/a.spec.ts', path: '/work/p/test-results/t/trace.zip' });

    const event: StepEvent = {
      type: 'testEnd',
      test: { file: '/private/work/p/a.spec.ts', line: 3, column: 1, title: 't', project: '' },
      step: { id: 1, title: 's', category: 'test.step', file: '/private/work/p/helpers.ts', line: 9, column: 2 },
      trace: '/private/work/p/test-results/t/trace.zip',
      at: 0,
    };
    expect(paths.mapEvent(event)).toMatchObject({
      test: { file: '/work/p/a.spec.ts' },
      step: { file: '/work/p/helpers.ts' },
      trace: '/work/p/test-results/t/trace.zip',
    });
  });
});
