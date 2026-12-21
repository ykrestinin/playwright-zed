import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SymbolKind, type SymbolInformation } from 'vscode-languageserver/node';
import type { PlaywrightConfig } from './types';

/** True when every character of the query (spaces ignored) occurs in the text in order, case ignored. */
export function fuzzyMatches(query: string, text: string): boolean {
  const q = query.replace(/\s+/g, '').toLowerCase();
  const t = text.toLowerCase();
  let i = 0;
  for (const ch of t) {
    if (i === q.length) break;
    if (ch === q[i]) i++;
  }
  return i === q.length;
}

/**
 * The discovered tests of the given configs as workspace symbols, one per test (a test that runs
 * in several projects is listed once). The name is the title path, `describe › test`; the
 * container names the file relative to its config so the picker tells same-named tests apart.
 */
export function testSymbols(configs: PlaywrightConfig[], query: string, limit = 500): SymbolInformation[] {
  const symbols: SymbolInformation[] = [];
  const seen = new Set<string>();
  for (const config of configs) {
    for (const test of config.tests) {
      const key = `${test.file}:${test.line}:${test.column}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const name = test.titlePath.join(' › ');
      const container = `Playwright · ${path.relative(config.configDir, test.file)}`;
      if (query && !fuzzyMatches(query, name) && !fuzzyMatches(query, `${container} ${name}`)) continue;
      const line = Math.max(0, test.line - 1);
      const character = Math.max(0, test.column - 1);
      symbols.push({
        name,
        kind: SymbolKind.Method,
        containerName: container,
        location: { uri: pathToFileURL(test.file).toString(), range: { start: { line, character }, end: { line, character } } },
      });
      if (symbols.length >= limit) return symbols;
    }
  }
  return symbols;
}
