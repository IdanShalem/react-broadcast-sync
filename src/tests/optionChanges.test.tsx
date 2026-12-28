import { act, renderHook } from '@testing-library/react';
import { useBroadcastChannel } from '../hooks/useBroadcastChannel';
import { BroadcastMessage, BroadcastOptions } from '../types/types';

class OptionChangeChannel {
  static instances: OptionChangeChannel[] = [];
  name: string;
  closed = false;
  posted: unknown[] = [];
  listeners = new Map<string, Set<EventListener>>();

  constructor(name: string) {
    this.name = name;
    OptionChangeChannel.instances.push(this);
  }

  postMessage = jest.fn((data: unknown) => {
    if (this.closed) {
      throw new DOMException('Channel is closed', 'InvalidStateError');
    }
    this.posted.push(data);
    for (const peer of OptionChangeChannel.instances) {
      if (peer !== this && !peer.closed && peer.name === this.name) {
        const messageListeners = peer.listeners.get('message');
        if (!messageListeners) continue;
        for (const listener of messageListeners) {
          listener({ data } as MessageEvent);
        }
      }
    }
  });

  close = jest.fn(() => {
    this.closed = true;
  });

  addEventListener = jest.fn((type: string, listener: EventListener) => {
    if (!this.listeners.has(type)) {
      this.listeners.set(type, new Set());
    }
    this.listeners.get(type)!.add(listener);
  });

  removeEventListener = jest.fn((type: string, listener: EventListener) => {
    this.listeners.get(type)?.delete(listener);
  });
}

const flushMicrotasks = () => Promise.resolve().then(() => undefined);

describe('runtime option changes without channel teardown', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    OptionChangeChannel.instances = [];
    global.BroadcastChannel = OptionChangeChannel as unknown as typeof BroadcastChannel;
  });

  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  test('changing keepLatestMessage, deduplicationTTL, ackTimeoutMs, maxAckRetries, and acknowledgment keeps the channel open', () => {
    const { result, rerender, unmount } = renderHook(
      (options: BroadcastOptions) =>
        useBroadcastChannel('option-channel', {
          batchingDelayMs: 0,
          sourceName: 'tab-a',
          ...options,
        }),
      {
        initialProps: {
          keepLatestMessage: false,
          deduplicationTTL: 60000,
          acknowledgment: false,
          ackTimeoutMs: 1000,
          maxAckRetries: 2,
        } as BroadcastOptions,
      }
    );

    expect(OptionChangeChannel.instances).toHaveLength(1);
    const original = OptionChangeChannel.instances[0];

    rerender({
      keepLatestMessage: true,
      deduplicationTTL: 5000,
      acknowledgment: true,
      ackTimeoutMs: 2500,
      maxAckRetries: 4,
    });

    expect(OptionChangeChannel.instances).toHaveLength(1);
    expect(original.close).not.toHaveBeenCalled();
    expect(original.closed).toBe(false);

    // Updated keepLatestMessage=true takes effect on the existing channel without reopening.
    const peer = new OptionChangeChannel('option-channel');
    const msg1: BroadcastMessage = {
      id: 'msg-1',
      type: 'update',
      message: 'first',
      timestamp: Date.now(),
      source: 'tab-b',
    };
    const msg2: BroadcastMessage = {
      id: 'msg-2',
      type: 'update',
      message: 'second',
      timestamp: Date.now() + 1,
      source: 'tab-b',
    };
    act(() => {
      peer.postMessage(msg1);
      peer.postMessage(msg2);
    });

    expect(result.current.messages).toHaveLength(1);
    expect(result.current.messages[0].id).toBe('msg-2');
    // Updated acknowledgment=true also took effect: the hook sent ACKs back to tab-b.
    const ackPosts = original.posted.filter(
      data =>
        !Array.isArray(data) &&
        typeof (data as BroadcastMessage).type === 'string' &&
        (data as BroadcastMessage).type.includes('MESSAGE_ACK')
    );
    expect(ackPosts).toHaveLength(2);

    // Updated deduplicationTTL=5000 takes effect: after 6000ms the same ID is accepted again.
    act(() => {
      jest.advanceTimersByTime(6000);
      peer.postMessage({ ...msg2, message: 'second-redelivered', timestamp: Date.now() });
    });
    expect(result.current.messages).toHaveLength(1);
    expect(result.current.messages[0].id).toBe('msg-2');
    expect(result.current.messages[0].message).toBe('second-redelivered');

    unmount();
  });

  test('runtime option changes preserve pending ACK waits instead of rejecting them', async () => {
    const onMessageDeliveryFailed = jest.fn();
    const { result, rerender, unmount } = renderHook(
      (options: BroadcastOptions) =>
        useBroadcastChannel('ack-option-change', {
          batchingDelayMs: 0,
          sourceName: 'tab-a',
          acknowledgment: true,
          onMessageDeliveryFailed,
          ...options,
        }),
      {
        initialProps: {
          keepLatestMessage: false,
          deduplicationTTL: 60000,
          ackTimeoutMs: 5000,
          maxAckRetries: 2,
          acknowledgment: true,
        } as BroadcastOptions,
      }
    );

    expect(OptionChangeChannel.instances).toHaveLength(1);
    const senderChannel = OptionChangeChannel.instances[0];

    let settled: { kind: 'resolved' | 'rejected'; value?: unknown } | null = null;
    act(() => {
      result.current.sendMessage('order', { id: 42 }).then(
        value => {
          settled = { kind: 'resolved', value };
        },
        err => {
          settled = { kind: 'rejected', value: err };
        }
      );
    });
    await flushMicrotasks();
    expect(settled).toBeNull();

    // Change every runtime option while the ACK is still pending.
    rerender({
      keepLatestMessage: true,
      deduplicationTTL: 1000,
      ackTimeoutMs: 10000,
      maxAckRetries: 5,
      acknowledgment: false,
    });
    await flushMicrotasks();

    // Channel stayed open and pending ACK was NOT rejected.
    expect(OptionChangeChannel.instances).toHaveLength(1);
    expect(senderChannel.closed).toBe(false);
    expect(settled).toBeNull();
    expect(onMessageDeliveryFailed).not.toHaveBeenCalled();

    // A peer connects and acknowledges the in-flight message on the same channel.
    const sent = senderChannel.posted[0] as BroadcastMessage;
    const ackHook = renderHook(() =>
      useBroadcastChannel('ack-option-change', {
        batchingDelayMs: 0,
        sourceName: 'tab-b',
        acknowledgment: true,
      })
    );
    const peerChannel = OptionChangeChannel.instances[1];
    // Deliver the original message to tab-b so it replies with a valid internal MESSAGE_ACK.
    act(() => {
      for (const listener of peerChannel.listeners.get('message') ?? []) {
        listener({ data: sent } as MessageEvent);
      }
    });
    await flushMicrotasks();

    expect(settled).not.toBeNull();
    expect(settled!.kind).toBe('resolved');
    expect((settled!.value as BroadcastMessage).id).toBe(sent.id);
    expect(onMessageDeliveryFailed).not.toHaveBeenCalled();

    ackHook.unmount();
    unmount();
  });

  test('changing runtime options never reopens a deliberately closed channel', () => {
    const { result, rerender, unmount } = renderHook(
      (options: BroadcastOptions) =>
        useBroadcastChannel('closed-option-change', {
          batchingDelayMs: 0,
          sourceName: 'tab-a',
          ...options,
        }),
      {
        initialProps: {
          keepLatestMessage: false,
          deduplicationTTL: 60000,
          acknowledgment: false,
          ackTimeoutMs: 1000,
          maxAckRetries: 2,
        } as BroadcastOptions,
      }
    );

    expect(OptionChangeChannel.instances).toHaveLength(1);
    act(() => {
      result.current.closeChannel();
    });
    expect(OptionChangeChannel.instances[0].closed).toBe(true);

    rerender({
      keepLatestMessage: true,
      deduplicationTTL: 1000,
      acknowledgment: true,
      ackTimeoutMs: 2000,
      maxAckRetries: 5,
    });

    expect(OptionChangeChannel.instances).toHaveLength(1);
    act(() => {
      result.current.postMessage('event', 'still-closed');
    });
    expect(result.current.error).toBe(
      'BroadcastChannel is closed. Call reconnect() to open it again.'
    );
    expect(OptionChangeChannel.instances).toHaveLength(1);

    unmount();
  });
});
