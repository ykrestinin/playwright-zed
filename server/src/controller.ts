/**
 * A client for Playwright's debug controller: the `?debug-controller` connection of a
 * `playwright run-server` (feature 009 keeps one per configuration). It drives the recorder of
 * the server's browser: `setRecorderMode('inspecting')` opens a page if none is open and lets the
 * developer pick an element (answered by an `inspectRequested` event carrying the locator);
 * `highlight` outlines the elements a locator matches. Protocol (Playwright 1.64): JSON messages
 * `{ id, guid: 'DebugController', method, params, metadata }`, events without an id.
 */

export interface ControllerSocket {
  send(data: string): void;
  close(): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: unknown) => void) | null;
}

export type SocketFactory = (url: string) => ControllerSocket;

const defaultFactory: SocketFactory = (url) => {
  const Ctor = (globalThis as { WebSocket?: new (url: string) => ControllerSocket }).WebSocket;
  if (!Ctor) throw new Error('this Node.js has no WebSocket client (Node 22 or newer is needed)');
  return new Ctor(url);
};

export interface InspectRequested {
  selector: string;
  locator: string;
  ariaSnapshot: string;
}

export interface ControllerEvents {
  onInspect?: (event: InspectRequested) => void;
  onClose?: () => void;
}

/** `ws://host:port/path` plus the `debug-controller` query flag. */
export function controllerUrl(wsEndpoint: string): string {
  return `${wsEndpoint}${wsEndpoint.includes('?') ? '&' : '?'}debug-controller`;
}

export class DebugControllerClient {
  private nextId = 0;
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private closed = false;

  private constructor(private readonly socket: ControllerSocket, private readonly events: ControllerEvents) {}

  /** Opens the connection and initializes it for JavaScript locators. */
  static async connect(wsEndpoint: string, events: ControllerEvents = {}, factory: SocketFactory = defaultFactory, timeoutMs = 10_000): Promise<DebugControllerClient> {
    const socket = factory(controllerUrl(wsEndpoint));
    const client = new DebugControllerClient(socket, events);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no answer from ${wsEndpoint} within ${timeoutMs} ms`)), timeoutMs);
      socket.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
      socket.onerror = () => {
        clearTimeout(timer);
        reject(new Error(`could not connect to ${wsEndpoint}`));
      };
      socket.onmessage = (event) => client.handle(event.data);
      socket.onclose = () => client.handleClose();
    });
    await client.call('initialize', { codegenId: 'playwright-test', sdkLanguage: 'javascript' });
    return client;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  call(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('the debug controller connection is closed'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, guid: 'DebugController', method, params, metadata: {} }));
    });
  }

  /** `inspecting` lets the developer pick an element; `none` ends picking and hides the highlight. */
  setMode(mode: 'inspecting' | 'none', testIdAttributeName?: string): Promise<unknown> {
    return this.call('setRecorderMode', { mode, ...(testIdAttributeName ? { testIdAttributeName } : {}) });
  }

  highlight(locator: string): Promise<unknown> {
    return this.call('highlight', { selector: locator });
  }

  hideHighlight(): Promise<unknown> {
    return this.call('hideHighlight');
  }

  close(): void {
    if (this.closed) return;
    try {
      this.socket.close();
    } catch {
      // already gone
    }
    this.handleClose();
  }

  private handle(data: unknown): void {
    let message: { id?: number; method?: string; params?: unknown; result?: unknown; error?: { error?: { message?: string } } };
    try {
      message = JSON.parse(typeof data === 'string' ? data : String(data));
    } catch {
      return;
    }
    if (typeof message.id === 'number') {
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      if (message.error) waiter.reject(new Error(message.error.error?.message ?? 'debug controller error'));
      else waiter.resolve(message.result);
      return;
    }
    if (message.method === 'inspectRequested' && message.params) this.events.onInspect?.(message.params as InspectRequested);
  }

  private handleClose(): void {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.pending.values()) waiter.reject(new Error('the debug controller connection closed'));
    this.pending.clear();
    this.events.onClose?.();
  }
}

const LOCATOR_START = /\b(getBy(?:Role|Text|Label|Placeholder|AltText|Title|TestId)|locator|frameLocator)\s*\(/g;

/** The index after the parenthesis that closes the one at `open`, skipping strings; -1 when unbalanced. */
function closeParen(text: string, open: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return i + 1;
  }
  return -1;
}

/**
 * The locator chain on a line that the cursor is in (or the first one on the line), without its
 * receiver: `await page.getByRole('row').filter({ hasText: 'x' }).first().click()` gives
 * `getByRole('row').filter({ hasText: 'x' }).first()`. Calls that are not locator steps end it.
 */
export function locatorAt(line: string, character: number | null = null): string | null {
  const chains: { start: number; end: number }[] = [];
  for (const m of line.matchAll(LOCATOR_START)) {
    const start = m.index as number;
    if (chains.some((c) => start >= c.start && start < c.end)) continue;
    let end = closeParen(line, start + m[0].length - 1);
    if (end < 0) continue;
    for (;;) {
      const next = /^\s*\.\s*(getBy\w+|locator|frameLocator|filter|first|last|nth|and|or|contentFrame)\s*\(/.exec(line.slice(end));
      if (!next) break;
      const close = closeParen(line, end + next[0].length - 1);
      if (close < 0) break;
      end = close;
    }
    chains.push({ start, end });
  }
  if (chains.length === 0) return null;
  const hit = character === null ? undefined : chains.find((c) => character >= c.start && character <= c.end);
  const chain = hit ?? chains[0];
  return line.slice(chain.start, chain.end);
}
