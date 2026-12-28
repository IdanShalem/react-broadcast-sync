import { act, renderHook } from '@testing-library/react';
import { useBroadcastChannel } from '../hooks/useBroadcastChannel';

class FailureChannel {
  static instances: FailureChannel[] = [];
  static failCreate = false;
  name: string;
  closed = false;
  failSend = false;
  listeners = new Map<string, EventListener>();
  constructor(name: string) {
    if (FailureChannel.failCreate) throw new Error('creation failure');
    this.name = name;
    FailureChannel.instances.push(this);
  }
  postMessage = jest.fn(() => {
    if (this.closed) throw new DOMException('Closed', 'InvalidStateError');
    if (this.failSend) throw new DOMException('Not cloneable', 'DataCloneError');
  });
  close = jest.fn(() => {
    this.closed = true;
  });
  addEventListener = jest.fn((name: string, listener: EventListener) => {
    this.listeners.set(name, listener);
  });
  removeEventListener = jest.fn((name: string) => {
    this.listeners.delete(name);
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  FailureChannel.instances = [];
  FailureChannel.failCreate = false;
  global.BroadcastChannel = FailureChannel as unknown as typeof BroadcastChannel;
});
afterEach(() => {
  jest.runOnlyPendingTimers();
  jest.useRealTimers();
});

test('constructor failure is reported; rerender alone does not silently recreate', () => {
  FailureChannel.failCreate = true;
  const { result, rerender, unmount } = renderHook(() => useBroadcastChannel('failure'));
  expect(result.current.error).toBe('Failed to create BroadcastChannel');
  FailureChannel.failCreate = false;
  rerender();
  expect(FailureChannel.instances).toHaveLength(0);
  unmount();
});

test('a rejected payload is not replayed or treated as a disconnected channel', () => {
  const { result } = renderHook(() => useBroadcastChannel('failure', { batchingDelayMs: 0 }));
  const channel = FailureChannel.instances[0];
  channel.failSend = true;
  act(() => result.current.postMessage('event', 'rejected'));
  expect(result.current.error).toBe('Failed to send message');
  expect(result.current.sentMessages).toHaveLength(1); // Attempt log, not delivery proof.
  channel.failSend = false;
  act(() => result.current.postMessage('event', 'accepted'));
  expect(result.current.sentMessages).toHaveLength(2);
  expect(channel.postMessage).toHaveBeenCalledTimes(2);
  expect(FailureChannel.instances).toHaveLength(1);
});

test('intentional close is not reopened by rerender or another send', () => {
  const { result, rerender } = renderHook(() =>
    useBroadcastChannel('failure', { batchingDelayMs: 0 })
  );
  act(() => result.current.closeChannel());
  rerender();
  act(() => result.current.postMessage('event', 'after close'));
  expect(FailureChannel.instances).toHaveLength(1);
  expect(FailureChannel.instances[0].postMessage).not.toHaveBeenCalled();
  expect(result.current.sentMessages).toHaveLength(0);
});

test('changing channel identity creates a new connection and closes the old one', () => {
  const { result, rerender } = renderHook(
    ({ name }) => useBroadcastChannel(name, { batchingDelayMs: 0 }),
    { initialProps: { name: 'first' } }
  );
  rerender({ name: 'second' });
  expect(FailureChannel.instances).toHaveLength(2);
  expect(FailureChannel.instances[0].closed).toBe(true);
  act(() => result.current.postMessage('event', 'new channel'));
  expect(FailureChannel.instances[1].postMessage).toHaveBeenCalledTimes(1);
});

test('messageerror has a listener that reports a read error; it is not a disconnect signal', () => {
  renderHook(() => useBroadcastChannel('failure'));
  expect(FailureChannel.instances[0].listeners.has('message')).toBe(true);
  expect(FailureChannel.instances[0].listeners.has('messageerror')).toBe(true);
});

test('a batched DataCloneError does not poison subsequent valid batched sends', async () => {
  const { result } = renderHook(() => useBroadcastChannel('failure', { batchingDelayMs: 20 }));
  const channel = FailureChannel.instances[0];

  channel.failSend = true;
  let failedSend: unknown = null;
  act(() => {
    result.current.sendMessage('event', 'uncloneable').catch(e => {
      failedSend = e;
    });
  });
  await act(async () => {
    jest.advanceTimersByTime(25);
    await Promise.resolve();
  });
  expect(failedSend).toBeInstanceOf(DOMException);
  expect((failedSend as DOMException).name).toBe('DataCloneError');
  expect(result.current.error).toBe('Failed to send message');
  expect(channel.postMessage).toHaveBeenCalledTimes(1);

  channel.failSend = false;
  let resolvedMsg: unknown = null;
  let secondError: unknown = null;
  act(() => {
    result.current.postMessage('event', 'valid-fire-and-forget');
    result.current.sendMessage('event', 'valid-promised').then(
      msg => {
        resolvedMsg = msg;
      },
      err => {
        secondError = err;
      }
    );
  });
  await act(async () => {
    jest.advanceTimersByTime(25);
    await Promise.resolve();
  });

  expect(secondError).toBeNull();
  expect(resolvedMsg).toMatchObject({ type: 'event', message: 'valid-promised' });
  expect(channel.postMessage).toHaveBeenCalledTimes(2);
  expect(result.current.error).toBeNull();
});

test('an immediate DataCloneError does not poison subsequent batched sends or close flush', async () => {
  const { result } = renderHook(() =>
    useBroadcastChannel('failure', {
      batchingDelayMs: 20,
      excludedBatchMessageTypes: ['urgent'],
    })
  );
  const channel = FailureChannel.instances[0];

  channel.failSend = true;
  act(() => {
    result.current.postMessage('urgent', 'bad-immediate');
  });
  expect(result.current.error).toBe('Failed to send message');
  expect(channel.postMessage).toHaveBeenCalledTimes(1);

  channel.failSend = false;
  let resolvedMsg: unknown = null;
  act(() => {
    result.current.sendMessage('normal', 'valid-batched').then(msg => {
      resolvedMsg = msg;
    });
  });
  await act(async () => {
    jest.advanceTimersByTime(25);
    await Promise.resolve();
  });

  expect(resolvedMsg).toMatchObject({ type: 'normal', message: 'valid-batched' });
  expect(channel.postMessage).toHaveBeenCalledTimes(2);
  expect(result.current.error).toBeNull();

  // Also ensure a failure followed by queued batch + closeChannel still flushes the valid batch.
  channel.failSend = true;
  act(() => {
    result.current.postMessage('urgent', 'bad-before-close');
  });
  channel.failSend = false;
  let closeFlushed: unknown = null;
  act(() => {
    result.current.sendMessage('normal', 'flush-on-close').then(msg => {
      closeFlushed = msg;
    });
  });
  await act(async () => {
    result.current.closeChannel();
    await Promise.resolve();
  });
  expect(closeFlushed).toMatchObject({ type: 'normal', message: 'flush-on-close' });
  expect(channel.postMessage).toHaveBeenCalledTimes(4);
});
