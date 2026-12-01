import { createPresenceSession, PresenceViewEntry } from '../utils/presenceSession';

class Port {
  static bus: Port[] = [];
  listeners = new Set<(event: MessageEvent) => void>();
  posted: unknown[] = [];
  fail = false;
  closed = false;
  queued = new Set<ReturnType<typeof setTimeout>>();
  constructor() {
    Port.bus.push(this);
  }
  addEventListener(_type: 'message', listener: (event: MessageEvent) => void) {
    this.listeners.add(listener);
  }
  removeEventListener(_type: 'message', listener: (event: MessageEvent) => void) {
    this.listeners.delete(listener);
  }
  postMessage(packet: unknown) {
    if (this.fail) throw new Error('clone failed');
    // Per the HTML standard a closed channel throws InvalidStateError before
    // the message is serialized or delivered.
    if (this.closed)
      throw new DOMException('Failed to post on a closed channel', 'InvalidStateError');
    this.posted.push(packet);
    // Browser delivery is asynchronous, including replies.
    for (const peer of Port.bus) if (peer !== this && !peer.closed) peer.queue(packet);
  }
  queue(packet: unknown) {
    const timer = setTimeout(() => {
      this.queued.delete(timer);
      if (!this.closed)
        for (const listener of this.listeners) listener({ data: packet } as MessageEvent);
    }, 0);
    this.queued.add(timer);
  }
  close() {
    this.closed = true;
    for (const timer of this.queued) clearTimeout(timer);
    this.queued.clear();
  }
}

const OPTIONS = { heartbeatMs: 1000, staleAfterMs: 4000 };

const setup = (sourceName?: string) => {
  const port = new Port();
  const changed = jest.fn();
  const error = jest.fn();
  const session = createPresenceSession(() => port, changed, error, {
    ...OPTIONS,
    sourceName,
  });
  const latest = (): PresenceViewEntry[] =>
    changed.mock.calls.length ? changed.mock.calls[changed.mock.calls.length - 1][0] : [];
  return { port, changed, error, session, latest };
};

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
  Port.bus = [];
});
afterEach(() => {
  jest.useRealTimers();
});

const tick = (ms = 1) => jest.advanceTimersByTime(ms);

it('a new tab learns the open tabs immediately and every tab sees itself flagged self', () => {
  const a = setup('tab-a');
  tick();
  const b = setup('tab-b');
  tick();
  // b's hello made a answer with a beat, so both converge without waiting a
  // full heartbeat interval.
  expect(a.latest()).toEqual([
    { source: 'tab-a', lastSeen: expect.any(Number), stale: false, self: true },
    { source: 'tab-b', lastSeen: expect.any(Number), stale: false, self: false },
  ]);
  expect(b.latest()).toEqual([
    { source: 'tab-b', lastSeen: expect.any(Number), stale: false, self: true },
    { source: 'tab-a', lastSeen: expect.any(Number), stale: false, self: false },
  ]);
  a.session.dispose();
  b.session.dispose();
  expect(jest.getTimerCount()).toBe(0);
});

it('heartbeats refresh lastSeen and a silent tab goes stale, then drops after staleAfterMs', () => {
  const a = setup('tab-a');
  tick();
  const b = setup('tab-b');
  tick();
  // Freeze b: no heartbeats, no goodbye.
  b.session.dispose(false);
  tick();
  // Still fresh right after the last beat.
  expect(a.latest().find(t => t.source === 'tab-b')?.stale).toBe(false);
  // Past two missed heartbeats (stale threshold) but within staleAfterMs,
  // sampled just after a sweep republished the view.
  tick(OPTIONS.heartbeatMs * 3 + 100);
  expect(a.latest().find(t => t.source === 'tab-b')).toMatchObject({
    source: 'tab-b',
    stale: true,
    self: false,
  });
  // Past staleAfterMs the peer is dropped; only a's self entry remains.
  tick(OPTIONS.staleAfterMs);
  expect(a.latest()).toEqual([
    { source: 'tab-a', lastSeen: expect.any(Number), stale: false, self: true },
  ]);
  a.session.dispose();
});

it('a graceful dispose announces leave and peers drop the tab at once', () => {
  const a = setup('tab-a');
  tick();
  const b = setup('tab-b');
  tick();
  b.session.dispose();
  tick();
  expect(a.latest().some(t => t.source === 'tab-b')).toBe(false);
  expect(b.port.closed).toBe(true);
  a.session.dispose();
});

it('an explicit source name is used on the wire and duplicates are indistinguishable', () => {
  const a = setup('shared');
  const b = setup('shared');
  tick();
  // Same-source packets are self-filtered: neither tab lists the other.
  expect(a.latest()).toHaveLength(1);
  expect(b.latest()).toHaveLength(1);
  expect(a.latest()[0].source).toBe('shared');
  a.session.dispose();
  b.session.dispose();
});

it('ignores malformed packets', () => {
  const a = setup('tab-a');
  tick();
  const intruder = new Port();
  intruder.postMessage({ protocol: 1, type: 'beat' });
  intruder.postMessage({ protocol: 2, type: 'beat', source: 'tab-x' });
  intruder.postMessage('noise');
  intruder.postMessage({ protocol: 1, type: 'mystery', source: 'tab-x' });
  tick();
  expect(a.latest()).toHaveLength(1);
  a.session.dispose();
  intruder.close();
});

it('reports a send failure and keeps beating once the transport recovers', () => {
  const a = setup('tab-a');
  tick();
  a.port.fail = true;
  tick(OPTIONS.heartbeatMs);
  expect(a.error).toHaveBeenCalled();
  a.error.mockClear();
  a.port.fail = false;
  tick(OPTIONS.heartbeatMs);
  expect(a.error).not.toHaveBeenCalled();
  expect(a.port.posted.length).toBeGreaterThan(1);
  a.session.dispose();
});

it('dispose clears timers, detaches the listener and closes the transport', () => {
  const a = setup('tab-a');
  tick();
  a.session.dispose();
  expect(a.port.closed).toBe(true);
  expect(a.port.listeners.size).toBe(0);
  expect(jest.getTimerCount()).toBe(0);
  // Disposing twice is a no-op and posts no second goodbye.
  const goodbyes = a.port.posted.filter(p => (p as { type?: string }).type === 'leave').length;
  a.session.dispose();
  expect(a.port.posted.filter(p => (p as { type?: string }).type === 'leave').length).toBe(
    goodbyes
  );
});

it('publishes only when the view changes', () => {
  const a = setup('tab-a');
  tick();
  const calls = a.changed.mock.calls.length;
  // A sweep with no stale or expired peers must not republish.
  tick(OPTIONS.staleAfterMs / 4);
  // The heartbeat at 1000ms boundaries republishes (self lastSeen moves);
  // between heartbeats a sweep alone adds nothing.
  a.changed.mockClear();
  tick(250);
  expect(a.changed).not.toHaveBeenCalled();
  expect(calls).toBeGreaterThan(0);
  a.session.dispose();
});
