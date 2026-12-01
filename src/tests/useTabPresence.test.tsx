import React, { StrictMode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { useTabPresence } from '../hooks/useTabPresence';

class Channel {
  static ports: Channel[] = [];
  name: string;
  closed = false;
  fail = false;
  listeners = new Set<(event: MessageEvent) => void>();
  posted: unknown[] = [];
  queued = new Set<ReturnType<typeof setTimeout>>();
  constructor(name: string) {
    this.name = name;
    Channel.ports.push(this);
  }
  postMessage(packet: unknown) {
    if (this.fail) throw new Error('clone failed');
    // Per the HTML standard a closed channel throws InvalidStateError before
    // the message is serialized or delivered.
    if (this.closed)
      throw new DOMException('Failed to post on a closed channel', 'InvalidStateError');
    this.posted.push(packet);
    // Browser delivery is asynchronous, including replies.
    for (const peer of Channel.ports)
      if (peer !== this && !peer.closed && peer.name === this.name) peer.queue(packet);
  }
  queue(packet: unknown) {
    const timer = setTimeout(() => {
      this.queued.delete(timer);
      this.deliver(packet);
    }, 0);
    this.queued.add(timer);
  }
  deliver(packet: unknown) {
    if (!this.closed)
      for (const listener of this.listeners) listener({ data: packet } as MessageEvent);
  }
  addEventListener(_type: string, listener: (event: MessageEvent) => void) {
    this.listeners.add(listener);
  }
  removeEventListener(_type: string, listener: (event: MessageEvent) => void) {
    this.listeners.delete(listener);
  }
  close() {
    this.closed = true;
    for (const timer of this.queued) clearTimeout(timer);
    this.queued.clear();
  }
}

const original = global.BroadcastChannel;
beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
  Channel.ports = [];
  global.BroadcastChannel = Channel as unknown as typeof BroadcastChannel;
});
afterEach(() => {
  global.BroadcastChannel = original;
  jest.useRealTimers();
});

const tick = async (ms = 1) => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
};

it('sees itself immediately and a second hook on the channel, with count including self', async () => {
  const a = renderHook(() => useTabPresence('dashboard', { sourceName: 'tab-a' }));
  await tick();
  expect(a.result.current.count).toBe(1);
  expect(a.result.current.tabs).toEqual([
    { source: 'tab-a', lastSeen: expect.any(Number), stale: false, self: true },
  ]);
  expect(a.result.current.error).toBeNull();

  const b = renderHook(() => useTabPresence('dashboard', { sourceName: 'tab-b' }));
  await tick();
  expect(a.result.current.count).toBe(2);
  expect(b.result.current.count).toBe(2);
  expect(b.result.current.tabs.map(t => t.source)).toEqual(['tab-b', 'tab-a']);
  a.unmount();
  b.unmount();
  expect(jest.getTimerCount()).toBe(0);
});

it('StrictMode leaves one active connection and cleans every timer/listener on unmount', async () => {
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <StrictMode>{children}</StrictMode>
  );
  const a = renderHook(() => useTabPresence('dashboard'), { wrapper });
  await tick();
  expect(Channel.ports.filter(p => !p.closed)).toHaveLength(1);
  expect(a.result.current.count).toBe(1);
  const b = renderHook(() => useTabPresence('dashboard'), { wrapper });
  await tick();
  expect(Channel.ports.filter(p => !p.closed)).toHaveLength(2);
  expect(a.result.current.count).toBe(2);
  expect(b.result.current.count).toBe(2);
  a.unmount();
  b.unmount();
  expect(Channel.ports.every(p => p.closed && p.listeners.size === 0)).toBe(true);
  expect(jest.getTimerCount()).toBe(0);
});

it('unmount announces leave and peers drop the tab without waiting for the stale window', async () => {
  const a = renderHook(() =>
    useTabPresence('dashboard', { sourceName: 'tab-a', heartbeatMs: 1000, staleAfterMs: 4000 })
  );
  const b = renderHook(() =>
    useTabPresence('dashboard', { sourceName: 'tab-b', heartbeatMs: 1000, staleAfterMs: 4000 })
  );
  await tick();
  expect(a.result.current.count).toBe(2);
  b.unmount();
  await tick();
  expect(a.result.current.count).toBe(1);
  expect(a.result.current.tabs.some(t => t.source === 'tab-b')).toBe(false);
  a.unmount();
});

it('pagehide announces leave to the remaining tabs', async () => {
  const a = renderHook(() =>
    useTabPresence('dashboard', { sourceName: 'tab-a', heartbeatMs: 1000, staleAfterMs: 4000 })
  );
  const b = renderHook(() =>
    useTabPresence('dashboard', { sourceName: 'tab-b', heartbeatMs: 1000, staleAfterMs: 4000 })
  );
  await tick();
  expect(a.result.current.count).toBe(2);
  act(() => {
    window.dispatchEvent(new Event('pagehide'));
  });
  // Both hooks share this jsdom window, so both disposed and posted a goodbye.
  const goodbyes = (port: Channel) =>
    port.posted.filter(p => (p as { type?: string }).type === 'leave');
  expect(goodbyes(Channel.ports[0])).toHaveLength(1);
  expect(goodbyes(Channel.ports[1])).toHaveLength(1);
  expect(Channel.ports.every(p => p.closed)).toBe(true);
  a.unmount();
  b.unmount();
  expect(jest.getTimerCount()).toBe(0);
});

it('drops a crashed tab after staleAfterMs without a goodbye', async () => {
  const a = renderHook(() =>
    useTabPresence('dashboard', { sourceName: 'tab-a', heartbeatMs: 1000, staleAfterMs: 3000 })
  );
  renderHook(() =>
    useTabPresence('dashboard', { sourceName: 'tab-b', heartbeatMs: 1000, staleAfterMs: 3000 })
  );
  await tick();
  expect(a.result.current.count).toBe(2);
  // Crash tab-b out of band: close its channel without unmounting the hook,
  // so no leave packet and no more heartbeats ever leave it.
  const crashed = Channel.ports.find(p => !p.closed && p !== Channel.ports[0])!;
  crashed.close();
  await tick(2300);
  expect(a.result.current.tabs.find(t => t.source === 'tab-b')?.stale).toBe(true);
  await tick(2000);
  expect(a.result.current.count).toBe(1);
  a.unmount();
});

it('reports invalid options and opens no channel', async () => {
  const bad = renderHook(() =>
    useTabPresence('dashboard', { staleAfterMs: 1000, heartbeatMs: 5000 })
  );
  expect(bad.result.current.error).toBe('Invalid presence channel, heartbeatMs or staleAfterMs');
  expect(bad.result.current.count).toBe(0);
  const empty = renderHook(() => useTabPresence(''));
  expect(empty.result.current.error).toBe('Invalid presence channel, heartbeatMs or staleAfterMs');
  expect(Channel.ports).toHaveLength(0);
  bad.unmount();
  empty.unmount();
});

it('channel or namespace changes reset the session and close the old channel', async () => {
  const hook = renderHook(({ channel }) => useTabPresence(channel, { sourceName: 'tab-a' }), {
    initialProps: { channel: 'one' },
  });
  await tick();
  expect(hook.result.current.count).toBe(1);
  hook.rerender({ channel: 'two' });
  await tick();
  expect(Channel.ports[0].closed).toBe(true);
  expect(Channel.ports.filter(p => !p.closed)).toHaveLength(1);
  expect(hook.result.current.count).toBe(1);
  expect(hook.result.current.error).toBeNull();
  hook.unmount();
  expect(jest.getTimerCount()).toBe(0);
});

it('isolates namespaces on the same channel name', async () => {
  const a = renderHook(() =>
    useTabPresence('dashboard', { namespace: 'one', sourceName: 'tab-a' })
  );
  const b = renderHook(() =>
    useTabPresence('dashboard', { namespace: 'two', sourceName: 'tab-b' })
  );
  await tick();
  expect(a.result.current.count).toBe(1);
  expect(b.result.current.count).toBe(1);
  a.unmount();
  b.unmount();
});
