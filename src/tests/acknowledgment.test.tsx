import { renderHook, act } from '@testing-library/react';
import { useBroadcastChannel } from '../hooks/useBroadcastChannel';
import { BroadcastMessage } from '../types/types';
import { CHANNEL_CLOSED_ERROR } from '../utils/constants';

class MockBroadcastChannel {
  static channels: Record<string, MockBroadcastChannel[]> = {};
  /** When set, every postMessage call throws this error. */
  static postError: { name: string; message: string } | null = null;
  /** Throw postError only on the next postMessage call. */
  static failNextPost = false;

  name: string;
  _onmessage: ((event: MessageEvent) => void) | null = null;
  closed = false;
  posted: unknown[] = [];

  constructor(name: string) {
    this.name = name;
    if (!MockBroadcastChannel.channels[name]) {
      MockBroadcastChannel.channels[name] = [];
    }
    MockBroadcastChannel.channels[name].push(this);
  }

  postMessage = jest.fn((data: unknown) => {
    if (this.closed) {
      throw new DOMException('Channel is closed', 'InvalidStateError');
    }
    if (MockBroadcastChannel.postError) {
      const { name, message } = MockBroadcastChannel.postError;
      if (MockBroadcastChannel.failNextPost) {
        MockBroadcastChannel.postError = null;
        MockBroadcastChannel.failNextPost = false;
      }
      throw new DOMException(message, name);
    }
    this.posted.push(data);
    const others = MockBroadcastChannel.channels[this.name] || [];
    for (const channel of others) {
      if (channel !== this && !channel.closed && channel._onmessage) {
        if (Array.isArray(data)) {
          data.forEach(msg => channel._onmessage!({ data: msg } as MessageEvent));
        } else {
          channel._onmessage({ data } as MessageEvent);
        }
      }
    }
  });

  close = jest.fn(() => {
    this.closed = true;
    this._onmessage = null;
  });

  addEventListener = jest.fn((event: string, callback: (event: MessageEvent) => void) => {
    if (event === 'message') {
      this._onmessage = callback;
    }
  });

  removeEventListener = jest.fn((event: string, callback: (event: MessageEvent) => void) => {
    if (event === 'message' && this._onmessage === callback) {
      this._onmessage = null;
    }
  });
}

const flushMicrotasks = () => Promise.resolve().then(() => undefined);

const postedAcks = (channel: MockBroadcastChannel): BroadcastMessage[] =>
  channel.posted.filter(
    (data): data is BroadcastMessage =>
      !Array.isArray(data) &&
      typeof (data as BroadcastMessage).type === 'string' &&
      (data as BroadcastMessage).type.includes('MESSAGE_ACK')
  );

describe('acknowledgment (opt-in delivery acknowledgement)', () => {
  beforeEach(() => {
    MockBroadcastChannel.channels = {};
    MockBroadcastChannel.postError = null;
    MockBroadcastChannel.failNextPost = false;
    (globalThis as any).BroadcastChannel = MockBroadcastChannel;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('resolves sendMessage on the first acknowledgement and reports it', async () => {
    const acknowledged: { message: BroadcastMessage; ackedBy: string }[] = [];
    const sender = renderHook(() =>
      useBroadcastChannel('ack-resolve', {
        batchingDelayMs: 0,
        sourceName: 'tab-a',
        acknowledgment: true,
        onMessageAcknowledged: (message, ackedBy) => acknowledged.push({ message, ackedBy }),
      })
    );
    renderHook(() =>
      useBroadcastChannel('ack-resolve', {
        batchingDelayMs: 0,
        sourceName: 'tab-b',
        acknowledgment: true,
      })
    );

    let settled: { kind: 'resolved' | 'rejected'; value?: unknown } | null = null;
    await act(async () => {
      await sender.result.current.sendMessage('cart-updated', { count: 2 }).then(
        value => (settled = { kind: 'resolved', value }),
        error => (settled = { kind: 'rejected', value: error })
      );
    });

    expect(settled).not.toBeNull();
    expect(settled!.kind).toBe('resolved');
    const message = settled!.value as BroadcastMessage;
    expect(message.type).toBe('cart-updated');
    expect(message.source).toBe('tab-a');
    expect(acknowledged).toHaveLength(1);
    expect(acknowledged[0].message.id).toBe(message.id);
    expect(acknowledged[0].ackedBy).toBe('tab-b');
  });

  it('waits for the acknowledgement instead of settling on channel handoff', async () => {
    const { result } = renderHook(() =>
      useBroadcastChannel('ack-wait', {
        batchingDelayMs: 0,
        sourceName: 'tab-a',
        acknowledgment: true,
        ackTimeoutMs: 5000,
      })
    );

    let settled = false;
    act(() => {
      result.current.sendMessage('hello', { v: 1 }).then(
        () => (settled = true),
        () => (settled = true)
      );
    });
    await flushMicrotasks();

    // The message already left the channel, but no tab acknowledged it.
    const channel = MockBroadcastChannel.channels['ack-wait'][0];
    expect(channel.posted).toHaveLength(1);
    expect(settled).toBe(false);
  });

  it('reposts the same message ID on each retry and fails after maxAckRetries', async () => {
    jest.useFakeTimers();
    const failed: BroadcastMessage[] = [];
    const { result } = renderHook(() =>
      useBroadcastChannel('ack-retry', {
        batchingDelayMs: 0,
        sourceName: 'tab-a',
        acknowledgment: true,
        ackTimeoutMs: 500,
        maxAckRetries: 2,
        onMessageDeliveryFailed: message => failed.push(message),
      })
    );

    let rejection: unknown = null;
    let promise!: Promise<BroadcastMessage>;
    act(() => {
      promise = result.current.sendMessage('sync', { v: 1 });
      promise.catch(e => (rejection = e));
    });
    await flushMicrotasks();

    const channel = MockBroadcastChannel.channels['ack-retry'][0];
    expect(channel.posted).toHaveLength(1);

    await act(async () => {
      jest.advanceTimersByTime(500);
      await flushMicrotasks();
    });
    expect(channel.posted).toHaveLength(2);
    expect(rejection).toBeNull();

    await act(async () => {
      jest.advanceTimersByTime(500);
      await flushMicrotasks();
    });
    expect(channel.posted).toHaveLength(3);
    expect(rejection).toBeNull();

    await act(async () => {
      jest.advanceTimersByTime(500);
      await flushMicrotasks();
    });
    expect(channel.posted).toHaveLength(3);
    expect(rejection).toBeInstanceOf(Error);
    expect((rejection as Error).message).toBe(
      'Message was not acknowledged by any tab after 3 sends'
    );
    expect(failed).toHaveLength(1);

    // Every send carried the same message ID, so receivers deduplicate retries.
    const ids = channel.posted.map(data => (data as BroadcastMessage).id);
    expect(new Set(ids).size).toBe(1);
    expect(failed[0].id).toBe(ids[0]);
  });

  it('acknowledges a retried duplicate again without delivering it twice', async () => {
    const received: BroadcastMessage[] = [];
    renderHook(() =>
      useBroadcastChannel('ack-dupe', {
        batchingDelayMs: 0,
        sourceName: 'tab-b',
        acknowledgment: true,
        onMessage: message => received.push(message),
      })
    );
    renderHook(() =>
      useBroadcastChannel('ack-dupe', {
        batchingDelayMs: 0,
        sourceName: 'tab-a',
        acknowledgment: true,
      })
    );
    const receiverChannel = MockBroadcastChannel.channels['ack-dupe'][0];
    const senderChannel = MockBroadcastChannel.channels['ack-dupe'][1];

    // A message arrives twice, as a resent retry would.
    const message: BroadcastMessage = {
      id: 'msg-1',
      type: 'cart-updated',
      message: { count: 2 },
      timestamp: Date.now(),
      source: 'tab-a',
    };
    act(() => {
      senderChannel.postMessage(message);
      senderChannel.postMessage(message);
    });

    expect(received).toHaveLength(1);
    // Both arrivals were acknowledged, so the sender stops resending.
    const acks = postedAcks(receiverChannel);
    expect(acks).toHaveLength(2);
    expect((acks[0].message as { ids: string[] }).ids).toEqual(['msg-1']);
    expect((acks[0].message as { ackTo: string }).ackTo).toBe('tab-a');
  });

  it('is off by default: no acknowledgement is sent and sendMessage resolves on handoff', async () => {
    const receiver = renderHook(() =>
      useBroadcastChannel('ack-default', { batchingDelayMs: 0, sourceName: 'tab-b' })
    );
    const { result } = renderHook(() =>
      useBroadcastChannel('ack-default', { batchingDelayMs: 0, sourceName: 'tab-a' })
    );
    const receiverChannel = MockBroadcastChannel.channels['ack-default'][0];

    let resolved = false;
    await act(async () => {
      await result.current.sendMessage('hello', { v: 1 }).then(() => (resolved = true));
    });

    expect(resolved).toBe(true);
    expect(postedAcks(receiverChannel)).toHaveLength(0);
    expect(receiver.result.current.messages).toHaveLength(1);
  });

  it('acknowledges arrival even when the receiver filters the message out', async () => {
    renderHook(() =>
      useBroadcastChannel('ack-filtered', {
        batchingDelayMs: 0,
        sourceName: 'tab-b',
        acknowledgment: true,
        registeredTypes: ['other-type'],
      })
    );
    const { result } = renderHook(() =>
      useBroadcastChannel('ack-filtered', {
        batchingDelayMs: 0,
        sourceName: 'tab-a',
        acknowledgment: true,
      })
    );

    let settled: string | null = null;
    await act(async () => {
      await result.current.sendMessage('cart-updated', { count: 1 }).then(
        () => (settled = 'resolved'),
        () => (settled = 'rejected')
      );
    });

    expect(settled).toBe('resolved');
  });

  it('retries and then fails when the only receiver never acknowledges', async () => {
    jest.useFakeTimers();
    // A receiver without acknowledgment enabled: it gets the message (and
    // deduplicates the retries) but never answers.
    const receiver = renderHook(() =>
      useBroadcastChannel('ack-mixed', { batchingDelayMs: 0, sourceName: 'tab-b' })
    );
    const { result } = renderHook(() =>
      useBroadcastChannel('ack-mixed', {
        batchingDelayMs: 0,
        sourceName: 'tab-a',
        acknowledgment: true,
        ackTimeoutMs: 500,
        maxAckRetries: 1,
      })
    );

    let settled: string | null = null;
    let promise!: Promise<BroadcastMessage>;
    act(() => {
      promise = result.current.sendMessage('hello', { v: 1 });
      promise.then(
        () => (settled = 'resolved'),
        () => (settled = 'rejected')
      );
    });
    await flushMicrotasks();

    await act(async () => {
      jest.advanceTimersByTime(1000);
      await flushMicrotasks();
    });

    expect(settled).toBe('rejected');
    // One delivery; the retry was deduplicated by message ID.
    expect(receiver.result.current.messages).toHaveLength(1);
  });

  it('rejects a pending acknowledgement wait on closeChannel', async () => {
    const failed: BroadcastMessage[] = [];
    const { result } = renderHook(() =>
      useBroadcastChannel('ack-close', {
        batchingDelayMs: 0,
        sourceName: 'tab-a',
        acknowledgment: true,
        ackTimeoutMs: 5000,
        onMessageDeliveryFailed: message => failed.push(message),
      })
    );

    let rejection: unknown = null;
    let promise!: Promise<BroadcastMessage>;
    act(() => {
      promise = result.current.sendMessage('hello', { v: 1 });
      promise.catch(e => (rejection = e));
    });
    await flushMicrotasks();

    act(() => {
      result.current.closeChannel();
    });
    await flushMicrotasks();

    expect(rejection).toBeInstanceOf(Error);
    expect((rejection as Error).message).toBe(CHANNEL_CLOSED_ERROR);
    expect(failed).toHaveLength(1);
  });

  it('never acknowledges internal protocol messages', async () => {
    jest.useFakeTimers();
    const receiver = renderHook(() =>
      useBroadcastChannel('ack-internal', {
        batchingDelayMs: 0,
        sourceName: 'tab-b',
        acknowledgment: true,
      })
    );
    const { result } = renderHook(() =>
      useBroadcastChannel('ack-internal', {
        batchingDelayMs: 0,
        sourceName: 'tab-a',
        acknowledgment: true,
      })
    );
    const receiverChannel = MockBroadcastChannel.channels['ack-internal'][0];

    let sources: string[] = [];
    await act(async () => {
      const pending = result.current.ping(50);
      jest.advanceTimersByTime(60);
      sources = await pending;
    });

    expect(sources).toEqual(['tab-b']);
    // The receiver answered the PING with a PONG but acknowledged nothing.
    expect(receiverChannel.posted.length).toBeGreaterThan(0);
    expect(postedAcks(receiverChannel)).toHaveLength(0);
    expect(receiver.result.current.messages).toHaveLength(0);
  });

  it('resolves a batched sendMessage on the acknowledgement after the flush', async () => {
    jest.useFakeTimers();
    renderHook(() =>
      useBroadcastChannel('ack-batch', {
        batchingDelayMs: 20,
        sourceName: 'tab-b',
        acknowledgment: true,
      })
    );
    const { result } = renderHook(() =>
      useBroadcastChannel('ack-batch', {
        batchingDelayMs: 20,
        sourceName: 'tab-a',
        acknowledgment: true,
        ackTimeoutMs: 5000,
      })
    );

    let settled: string | null = null;
    let promise!: Promise<BroadcastMessage>;
    act(() => {
      promise = result.current.sendMessage('cart-updated', { count: 3 });
      promise.then(
        () => (settled = 'resolved'),
        () => (settled = 'rejected')
      );
    });
    await flushMicrotasks();
    expect(settled).toBeNull();

    await act(async () => {
      jest.advanceTimersByTime(25);
      await flushMicrotasks();
    });

    expect(settled).toBe('resolved');
    const senderChannel = MockBroadcastChannel.channels['ack-batch'][1];
    // One batch with the message; the acknowledgement arrived before any retry.
    expect(senderChannel.posted).toHaveLength(1);
    expect(Array.isArray(senderChannel.posted[0])).toBe(true);
  });
});
