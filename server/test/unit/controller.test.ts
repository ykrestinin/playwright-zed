import { describe, expect, it } from 'vitest';
import { controllerUrl, DebugControllerClient, locatorAt, type ControllerSocket } from '../../src/controller';

/** A socket that answers every call with an empty result, or with an error for `highlight` of "bad". */
function fakeSocket(sent: any[]): { factory: (url: string) => ControllerSocket; socket: () => ControllerSocket; urls: string[] } {
  let current: ControllerSocket;
  const urls: string[] = [];
  const factory = (url: string) => {
    urls.push(url);
    const socket: ControllerSocket = {
      onopen: null, onmessage: null, onerror: null, onclose: null,
      send(data) {
        const msg = JSON.parse(data);
        sent.push(msg);
        const reply = msg.method === 'highlight' && msg.params.selector === 'bad' ? { id: msg.id, error: { error: { message: 'Unexpected token' } } } : { id: msg.id, result: {} };
        queueMicrotask(() => socket.onmessage?.({ data: JSON.stringify(reply) }));
      },
      close() { queueMicrotask(() => socket.onclose?.({})); },
    };
    current = socket;
    queueMicrotask(() => socket.onopen?.({}));
    return socket;
  };
  return { factory, socket: () => current, urls };
}

describe('DebugControllerClient', () => {
  it('connects with the debug-controller flag, initializes and sends calls to the DebugController guid', async () => {
    const sent: any[] = [];
    const fake = fakeSocket(sent);
    const client = await DebugControllerClient.connect('ws://127.0.0.1:1/abc', {}, fake.factory);
    await client.setMode('inspecting');
    await client.highlight("getByRole('button')");
    expect(fake.urls).toEqual(['ws://127.0.0.1:1/abc?debug-controller']);
    expect(sent.map((m) => [m.guid, m.method, m.params])).toEqual([
      ['DebugController', 'initialize', { codegenId: 'playwright-test', sdkLanguage: 'javascript' }],
      ['DebugController', 'setRecorderMode', { mode: 'inspecting' }],
      ['DebugController', 'highlight', { selector: "getByRole('button')" }],
    ]);
    await expect(client.highlight('bad')).rejects.toThrow('Unexpected token');
  });

  it('reports picked locators and the end of the connection, and refuses calls after it', async () => {
    const fake = fakeSocket([]);
    const picked: string[] = [];
    let closed = 0;
    const client = await DebugControllerClient.connect('ws://h/p', { onInspect: (e) => picked.push(e.locator), onClose: () => closed++ }, fake.factory);
    fake.socket().onmessage?.({ data: JSON.stringify({ guid: 'DebugController', method: 'inspectRequested', params: { selector: 'internal:role=button', locator: "getByRole('button')", ariaSnapshot: '' } }) });
    expect(picked).toEqual(["getByRole('button')"]);
    client.close();
    await Promise.resolve();
    expect(closed).toBe(1);
    expect(client.isClosed).toBe(true);
    await expect(client.hideHighlight()).rejects.toThrow('closed');
  });

  it('builds the controller URL', () => {
    expect(controllerUrl('ws://h:1/x')).toBe('ws://h:1/x?debug-controller');
    expect(controllerUrl('ws://h:1/x?a=1')).toBe('ws://h:1/x?a=1&debug-controller');
  });
});

describe('locatorAt', () => {
  it('takes the locator chain without its receiver and the action', () => {
    expect(locatorAt("  await page.getByRole('row').filter({ hasText: 'x' }).first().click();")).toBe("getByRole('row').filter({ hasText: 'x' }).first()");
    expect(locatorAt("await expect(page.locator('#sum')).toHaveText('3');")).toBe("locator('#sum')");
    expect(locatorAt("this.page.getByTestId('save')")).toBe("getByTestId('save')");
  });

  it('keeps parentheses and quotes inside strings', () => {
    expect(locatorAt(`page.getByText('a (b) "c"').click()`)).toBe(`getByText('a (b) "c"')`);
  });

  it('picks the chain under the cursor, else the first', () => {
    const line = "await page.getByLabel('Name').fill(await page.getByText('x').textContent());";
    expect(locatorAt(line, line.indexOf("getByText") + 3)).toBe("getByText('x')");
    expect(locatorAt(line, 0)).toBe("getByLabel('Name')");
  });

  it('finds nothing without a locator or with an unbalanced call', () => {
    expect(locatorAt("await page.goto('/');")).toBeNull();
    expect(locatorAt("page.getByRole('button',")).toBeNull();
  });
});
