import { renderHook, act, waitFor } from '@testing-library/react';
import { useBroadcastChannel } from '../hooks/useBroadcastChannel';
import { getInternalMessageType } from '../utils/messageUtils';

let mockChannels: any[] = [];

class MockBroadcastChannel {
  static channels: Record<string, MockBroadcastChannel[]> = {};

  name: string;
  _onmessage: ((event: MessageEvent) => void) | null = null;
  closed = false;

  constructor(name: string) {
    this.name = name;
    if (!MockBroadcastChannel.channels[name]) {
      MockBroadcastChannel.channels[name] = [];
    }
    MockBroadcastChannel.channels[name].push(this);
    mockChannels.push(this); // keep your existing tracking
  }

  postMessage = jest.fn((data: any) => {
    if (this.closed) throw new DOMException('Channel is closed', 'InvalidStateError');
    const others = MockBroadcastChannel.channels[this.name] || [];
    for (const channel of others) {
      if (channel !== this && !channel.closed && channel._onmessage) {
        // Support both single and batched (array) messages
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

  get onmessage() {
    return this._onmessage;
  }
  set onmessage(fn) {
    this._onmessage = fn;
  }

  simulateMessage(data: any) {
    if (this.closed || !this._onmessage) return;
    // Support both single and batched (array) messages
    if (Array.isArray(data)) {
      data.forEach(msg => this._onmessage!({ data: msg } as MessageEvent));
    } else {
      this._onmessage({ data } as MessageEvent);
    }
  }
}

const waitForChannel = async () => {
  return new Promise<void>(resolve => {
    const checkChannel = () => {
      if (mockChannels.length > 0) {
        resolve();
      } else {
        setTimeout(checkChannel, 0);
      }
    };
    checkChannel();
  });
};

beforeAll(() => {
  global.BroadcastChannel = MockBroadcastChannel as any;
});

beforeEach(() => {
  mockChannels = [];
  MockBroadcastChannel.channels = {};
  global.BroadcastChannel = MockBroadcastChannel as any;
});

afterEach(() => {
  jest.clearAllMocks();
  global.BroadcastChannel = MockBroadcastChannel as any;
});

afterAll(() => {
  delete (global as any).BroadcastChannel;
});

describe('useBroadcastChannel', () => {
  describe('deprecated telemetry option', () => {
    it('is accepted and has no effect', async () => {
      const fetchSpy = jest.fn();
      (global as any).fetch = fetchSpy;
      const { result } = renderHook(() =>
        useBroadcastChannel('legacy-channel', { telemetry: true })
      );
      await waitForChannel();
      act(() => result.current.postMessage('test', 'message'));
      expect(fetchSpy).not.toHaveBeenCalled();
      delete (global as any).fetch;
    });
  });

  describe('Unicode channel names', () => {
    it('mounts and sends messages with a Hebrew channel and emoji namespace', () => {
      const { result: sender } = renderHook(() =>
        useBroadcastChannel('עדכונים', {
          namespace: '🌍',
          sourceName: 'sender',
          batchingDelayMs: 0,
        })
      );
      const { result: receiver } = renderHook(() =>
        useBroadcastChannel('עדכונים', {
          namespace: '🌍',
          sourceName: 'receiver',
          batchingDelayMs: 0,
        })
      );
      act(() => sender.current.postMessage('update', { value: 1 }));
      expect(receiver.current.messages).toHaveLength(1);
      expect(receiver.current.messages[0].message).toEqual({ value: 1 });
      expect(sender.current.channelName).toBe('עדכונים-🌍');
    });
  });

  describe('Core Functionality', () => {
    it('posts and receives message', async () => {
      const { result: hook1 } = renderHook(() =>
        useBroadcastChannel('test-channel', { sourceName: 'source-1' })
      );
      const { result: hook2 } = renderHook(() =>
        useBroadcastChannel('test-channel', { sourceName: 'source-2' })
      );
      await waitForChannel();

      act(() => {
        hook1.current.postMessage('greeting', { text: 'hi' });
      });

      await waitFor(() => {
        expect(hook2.current.messages.length).toBe(1);
      });

      expect(hook2.current.messages[0].message).toEqual({ text: 'hi' });
      expect(hook2.current.messages[0].source).toBe('source-1');
    });

    it('ignores self messages', async () => {
      const { result } = renderHook(() => useBroadcastChannel('test-channel'));
      await waitForChannel();

      act(() => {
        result.current.postMessage('test', 'msg');
      });

      expect(result.current.messages).toEqual([]);
      expect(result.current.sentMessages.length).toBe(1);
    });

    it('creates message with expiration duration', async () => {
      const { result } = renderHook(() => useBroadcastChannel('test-channel'));
      await waitForChannel();

      act(() => {
        result.current.postMessage('test', { data: 'test' }, { expirationDuration: 5000 });
      });

      const sentMessage = result.current.sentMessages[0];
      expect(sentMessage.expirationDate).toBeDefined();
      expect(sentMessage.expirationDate).toBeGreaterThan(Date.now());
    });
  });

  describe('Message Clearing', () => {
    it('clears a specific received message', async () => {
      const { result } = renderHook(() => useBroadcastChannel('test-channel'));
      await waitForChannel();
      const channel = mockChannels[0];

      const msg = {
        id: '123',
        type: 'greeting',
        message: 'hi',
        source: 'external',
        timestamp: Date.now(),
      };

      act(() => {
        channel.simulateMessage(msg);
      });

      expect(result.current.messages.length).toBe(1);

      act(() => {
        result.current.clearReceivedMessages({ ids: ['123'] });
      });

      expect(result.current.messages.length).toBe(0);
    });

    it('combines filters with AND, so a message must match every provided filter', async () => {
      const { result } = renderHook(() => useBroadcastChannel('test-channel'));
      await waitForChannel();
      const channel = mockChannels[0];

      act(() => {
        channel.simulateMessage({
          id: '1',
          type: 'a',
          message: 'keep-me-not',
          source: 'x',
          timestamp: Date.now(),
        });
        channel.simulateMessage({
          id: '2',
          type: 'b',
          message: 'keep-me',
          source: 'x',
          timestamp: Date.now(),
        });
        channel.simulateMessage({
          id: '3',
          type: 'a',
          message: 'keep-me-too',
          source: 'x',
          timestamp: Date.now(),
        });
      });
      expect(result.current.messages.length).toBe(3);

      act(() => {
        result.current.clearReceivedMessages({ ids: ['1'], types: ['a'] });
      });

      // Only the message matching BOTH filters is removed; type 'a' alone must not clear id '3'
      expect(result.current.messages.map(m => m.id)).toEqual(['2', '3']);
    });

    it('treats empty filter arrays as wildcards', async () => {
      const { result } = renderHook(() => useBroadcastChannel('test-channel'));
      await waitForChannel();
      const channel = mockChannels[0];

      act(() => {
        channel.simulateMessage({
          id: '1',
          type: 'a',
          message: 'gone',
          source: 'x',
          timestamp: Date.now(),
        });
        channel.simulateMessage({
          id: '2',
          type: 'b',
          message: 'stays',
          source: 'x',
          timestamp: Date.now(),
        });
      });
      expect(result.current.messages.length).toBe(2);

      act(() => {
        result.current.clearReceivedMessages({ ids: [], types: ['a'] });
      });

      expect(result.current.messages.map(m => m.id)).toEqual(['2']);
    });

    it('clears all received messages', async () => {
      const { result } = renderHook(() => useBroadcastChannel('test-channel'));
      await waitForChannel();
      const channel = mockChannels[0];

      act(() => {
        channel.simulateMessage({
          id: '1',
          type: 'a',
          message: 'a',
          source: 'x',
          timestamp: Date.now(),
        });
        channel.simulateMessage({
          id: '2',
          type: 'b',
          message: 'b',
          source: 'x',
          timestamp: Date.now(),
        });
      });

      expect(result.current.messages.length).toBe(2);

      act(() => {
        result.current.clearReceivedMessages();
      });

      expect(result.current.messages.length).toBe(0);
    });

    it('clears a specific sent message', async () => {
      const { result } = renderHook(() => useBroadcastChannel('test-channel'));
      await waitForChannel();

      act(() => {
        result.current.postMessage('test-type', { key: 'value' });
      });

      const sentId = result.current.sentMessages[0]?.id;
      expect(result.current.sentMessages.length).toBe(1);

      act(() => {
        result.current.clearSentMessages({ ids: [sentId] });
      });

      expect(result.current.sentMessages.length).toBe(0);
    });

    it('handles internal clear message (single id) from other source', async () => {
      const { result } = renderHook(() => useBroadcastChannel('test-channel'));

      await waitForChannel();

      const channel = mockChannels[0];
      const externalSource = 'external-source';

      const msg = {
        id: 'to-clear',
        type: 'test',
        message: 'should be removed',
        timestamp: Date.now(),
        source: externalSource,
      };

      const internalClear = {
        id: 'internal-id',
        type: getInternalMessageType('CLEAR_SENT_MESSAGES', 'test-channel'),
        message: { ids: ['to-clear'], types: [] },
        timestamp: Date.now(),
        source: externalSource,
      };

      act(() => {
        channel.simulateMessage(msg);
      });

      expect(result.current.messages.length).toBe(1);

      act(() => {
        channel.simulateMessage(internalClear);
      });

      expect(result.current.messages.length).toBe(0);
    });

    it('handles internal clear all messages (wildcard) from other source', async () => {
      const { result } = renderHook(() => useBroadcastChannel('test-channel'));
      await waitForChannel();
      const channel = mockChannels[0];
      const externalSource = 'external-source';

      const msg1 = {
        id: 'msg1',
        type: 'type1',
        message: 'first',
        timestamp: Date.now(),
        source: externalSource,
      };
      const msg2 = {
        id: 'msg2',
        type: 'type2',
        message: 'second',
        timestamp: Date.now(),
        source: externalSource,
      };
      const internalClear = {
        id: 'internal-id',
        type: getInternalMessageType('CLEAR_SENT_MESSAGES', 'test-channel'),
        message: { ids: [], types: [] }, // wildcard
        timestamp: Date.now(),
        source: externalSource,
      };

      act(() => {
        channel.simulateMessage(msg1);
        channel.simulateMessage(msg2);
      });

      await waitFor(() => {
        expect(result.current.messages.length).toBe(2);
      });

      act(() => {
        channel.simulateMessage(internalClear);
      });

      await waitFor(() => {
        expect(result.current.messages.length).toBe(0);
      });
    });
  });

  describe('Error Handling', () => {
    it('handles channel not available error on postMessage', () => {
      const original = global.BroadcastChannel;
      delete (global as any).BroadcastChannel;

      const { result } = renderHook(() => useBroadcastChannel('test-channel'));

      act(() => {
        result.current.postMessage('test', { a: 1 });
      });

      expect(result.current.error).toBe(
        'BroadcastChannel is not supported in this browser. Please check browser compatibility.'
      );

      global.BroadcastChannel = original;
    });

    it('sets error when BroadcastChannel is not supported on initialization', () => {
      const original = global.BroadcastChannel;
      delete (global as any).BroadcastChannel;

      const { result } = renderHook(() => useBroadcastChannel('unsupported-channel'));

      expect(result.current.error).toBe(
        'BroadcastChannel is not supported in this browser. Please check browser compatibility.'
      );
      global.BroadcastChannel = original;
    });

    it('handles error when posting message fails', async () => {
      const { result } = renderHook(() =>
        useBroadcastChannel('test-channel', { batchingDelayMs: 0 })
      );
      await waitForChannel();
      const channel = mockChannels[0];

      channel.postMessage.mockImplementationOnce(() => {
        throw new Error('Failed to post message');
      });

      act(() => {
        result.current.postMessage('test', { data: 'test' });
      });

      expect(result.current.error).toBe('Failed to send message');
    });

    it('handles error when processing message fails', async () => {
      const { result } = renderHook(() => useBroadcastChannel('test-channel'));
      await waitForChannel();
      const channel = mockChannels[0];

      const badMessage: any = {};
      Object.defineProperty(badMessage, 'id', {
        get() {
          throw new Error('fail');
        },
      });
      badMessage.type = 'test';
      badMessage.source = 'z';
      badMessage.timestamp = Date.now();

      act(() => {
        channel.simulateMessage(badMessage);
      });

      await waitFor(() => {
        expect(result.current.error).toBe('Error processing broadcast message');
      });
    });

    it('handles invalid messages', async () => {
      const { result } = renderHook(() => useBroadcastChannel('test-channel'));
      await waitForChannel();
      const channel = mockChannels[0];

      act(() => {
        channel.simulateMessage({ invalid: 'message' });
      });

      expect(result.current.messages.length).toBe(0);
    });
  });

  describe('Message Lifecycle & Cleanup', () => {
    it('handles expired messages', async () => {
      const { result } = renderHook(() => useBroadcastChannel('test-channel'));
      await waitForChannel();
      const channel = mockChannels[0];

      const expiredMessage = {
        id: 'expired-1',
        type: 'test',
        message: 'expired',
        source: 'another-tab',
        timestamp: Date.now() - 1000000,
        expirationDate: Date.now() - 1000000,
      };

      act(() => {
        channel.simulateMessage(expiredMessage);
      });

      expect(result.current.messages.length).toBe(0);
    });

    it('performs cleanup of expired messages', async () => {
      jest.useFakeTimers();
      const { result } = renderHook(() =>
        useBroadcastChannel('test-channel', { cleaningInterval: 1000 })
      );
      await waitForChannel();
      const channel = mockChannels[0];

      act(() => {
        channel.simulateMessage({
          id: 'expired-2',
          type: 'test',
          message: 'expired',
          source: 'another-tab',
          timestamp: Date.now() - 1000000,
          expirationDate: Date.now() - 1000000,
        });
      });

      act(() => {
        jest.advanceTimersByTime(1000);
      });

      expect(result.current.messages.length).toBe(0);
      jest.useRealTimers();
    });

    it('handles cleanup debounce', async () => {
      jest.useFakeTimers();
      const { result } = renderHook(() =>
        useBroadcastChannel('test-channel', {
          cleaningInterval: 1000,
          cleanupDebounceMs: 500,
        })
      );
      await waitForChannel();
      const channel = mockChannels[0];

      act(() => {
        channel.simulateMessage({
          id: 'expired-3',
          type: 'test',
          message: 'expired',
          source: 'another-tab',
          timestamp: Date.now() - 1000000,
          expirationDate: Date.now() - 1000000,
        });
      });

      act(() => {
        jest.advanceTimersByTime(1500);
      });

      expect(result.current.messages.length).toBe(0);
      jest.useRealTimers();
    });

    it('does not re-render on idle cleanup ticks when no messages are expired', async () => {
      jest.useFakeTimers();
      let renderCount = 0;
      const { result, unmount } = renderHook(() => {
        renderCount += 1;
        return useBroadcastChannel('test-channel', { cleaningInterval: 1000 });
      });
      await waitForChannel();
      const channel = mockChannels[0];

      const rendersAfterMount = renderCount;
      act(() => {
        jest.advanceTimersByTime(5000);
      });
      expect(renderCount).toBe(rendersAfterMount);

      // Receive an unexpired message and ensure idle ticks still do not re-render.
      act(() => {
        channel.simulateMessage({
          id: 'live-1',
          type: 'test',
          message: 'still-fresh',
          source: 'another-tab',
          timestamp: Date.now(),
          expirationDate: Date.now() + 2500,
        });
      });
      expect(result.current.messages).toHaveLength(1);
      const rendersAfterReceive = renderCount;

      act(() => {
        jest.advanceTimersByTime(2000);
      });
      expect(result.current.messages).toHaveLength(1);
      expect(renderCount).toBe(rendersAfterReceive);

      // Next tick passes expirationDate: message is removed once, then idle ticks stop re-rendering.
      act(() => {
        jest.advanceTimersByTime(1000);
      });
      expect(result.current.messages).toHaveLength(0);
      expect(renderCount).toBe(rendersAfterReceive + 1);

      act(() => {
        jest.advanceTimersByTime(4000);
      });
      expect(renderCount).toBe(rendersAfterReceive + 1);

      unmount();
      jest.useRealTimers();
    });

    it('applies runtime updates to cleanupDebounceMs', async () => {
      jest.useFakeTimers();
      const { result, rerender, unmount } = renderHook(
        ({ cleanupDebounceMs }) =>
          useBroadcastChannel('test-channel', {
            cleaningInterval: 1000,
            cleanupDebounceMs,
          }),
        { initialProps: { cleanupDebounceMs: 0 } }
      );
      await waitForChannel();
      const channel = mockChannels[0];

      // Switch to a 500ms debounce after initial mount.
      rerender({ cleanupDebounceMs: 500 });

      act(() => {
        channel.simulateMessage({
          id: 'debounce-update-1',
          type: 'test',
          message: 'expires-soon',
          source: 'another-tab',
          timestamp: Date.now(),
          expirationDate: Date.now() + 500,
        });
      });
      expect(result.current.messages).toHaveLength(1);

      // At 1000ms the interval fires and schedules the 500ms debounce; message not removed yet.
      act(() => {
        jest.advanceTimersByTime(1000);
      });
      expect(result.current.messages).toHaveLength(1);

      // After the 500ms debounce completes, the expired message is removed.
      act(() => {
        jest.advanceTimersByTime(500);
      });
      expect(result.current.messages).toHaveLength(0);

      unmount();
      jest.useRealTimers();
    });

    it('logs accurate removed counts when cleanup removes expired messages', async () => {
      jest.useFakeTimers();
      const { debug } = await import('../utils/debug');
      const completedSpy = jest.spyOn(debug.cleanup, 'completed');

      const { result, unmount } = renderHook(() =>
        useBroadcastChannel('test-channel', { cleaningInterval: 1000 })
      );
      await waitForChannel();
      const channel = mockChannels[0];

      const now = Date.now();
      act(() => {
        channel.simulateMessage({
          id: 'exp-1',
          type: 'test',
          message: 'first',
          source: 'another-tab',
          timestamp: now,
          expirationDate: now + 500,
        });
        channel.simulateMessage({
          id: 'exp-2',
          type: 'test',
          message: 'second',
          source: 'another-tab',
          timestamp: now,
          expirationDate: now + 500,
        });
        channel.simulateMessage({
          id: 'keep-1',
          type: 'test',
          message: 'valid',
          source: 'another-tab',
          timestamp: now,
          expirationDate: now + 10000,
        });
      });
      expect(result.current.messages).toHaveLength(3);

      act(() => {
        jest.advanceTimersByTime(1000);
      });
      expect(result.current.messages).toHaveLength(1);
      expect(completedSpy).toHaveBeenCalledWith(2);

      act(() => {
        jest.advanceTimersByTime(1000);
      });
      expect(completedSpy).toHaveBeenLastCalledWith(0);

      completedSpy.mockRestore();
      unmount();
      jest.useRealTimers();
    });

    it('handles duplicate messages within TTL', async () => {
      const { result } = renderHook(() =>
        useBroadcastChannel('test-channel', { deduplicationTTL: 5000 })
      );
      await waitForChannel();
      const channel = mockChannels[0];

      const message = {
        id: 'duplicate-1',
        type: 'test',
        message: 'duplicate',
        source: 'another-tab',
        timestamp: Date.now(),
      };

      act(() => {
        channel.simulateMessage(message);
        channel.simulateMessage(message);
      });

      expect(result.current.messages.length).toBe(1);
    });
  });

  describe('Hook Options', () => {
    it('handles registered types filtering', async () => {
      const { result } = renderHook(() =>
        useBroadcastChannel('test-channel', {
          registeredTypes: ['allowed-type'],
        })
      );
      await waitForChannel();
      const channel = mockChannels[0];

      act(() => {
        channel.simulateMessage({
          id: 'unregistered',
          type: 'unregistered-type',
          message: 'test',
          source: 'another-tab',
          timestamp: Date.now(),
        });
      });

      expect(result.current.messages.length).toBe(0);

      act(() => {
        channel.simulateMessage({
          id: 'registered',
          type: 'allowed-type',
          message: 'test',
          source: 'another-tab',
          timestamp: Date.now(),
        });
      });

      await waitFor(() => {
        expect(result.current.messages.length).toBe(1);
      });
    });

    it('handles keepLatestMessage option', async () => {
      const { result } = renderHook(() =>
        useBroadcastChannel('test-channel', { keepLatestMessage: true })
      );
      await waitForChannel();
      const channel = mockChannels[0];

      act(() => {
        channel.simulateMessage({
          id: 'msg1',
          type: 'test',
          message: 'first',
          source: 'another-tab',
          timestamp: Date.now(),
        });
        channel.simulateMessage({
          id: 'msg2',
          type: 'test',
          message: 'second',
          source: 'another-tab',
          timestamp: Date.now(),
        });
      });

      expect(result.current.messages.length).toBe(1);
      expect(result.current.messages[0].message).toBe('second');
    });
  });

  describe('getLatestMessage', () => {
    it('returns null if there are no messages', async () => {
      const { result } = renderHook(() => useBroadcastChannel('test-channel'));
      await waitForChannel();
      expect(result.current.getLatestMessage()).toBeNull();
    });

    it('returns the latest message if no options are provided', async () => {
      const { result } = renderHook(() => useBroadcastChannel('test-channel'));
      await waitForChannel();
      const channel = mockChannels[0];
      const msg1 = {
        id: '1',
        type: 'typeA',
        message: 'first',
        source: 'source1',
        timestamp: Date.now(),
      };
      const msg2 = {
        id: '2',
        type: 'typeB',
        message: 'second',
        source: 'source2',
        timestamp: Date.now() + 1,
      };
      act(() => {
        channel.simulateMessage(msg1);
        channel.simulateMessage(msg2);
      });
      expect(result.current.getLatestMessage()).toEqual(expect.objectContaining(msg2));
    });

    it('returns the latest message matching type', async () => {
      const { result } = renderHook(() => useBroadcastChannel('test-channel'));
      await waitForChannel();
      const channel = mockChannels[0];
      const msg1 = {
        id: '1',
        type: 'typeA',
        message: 'first',
        source: 'source1',
        timestamp: Date.now(),
      };
      const msg2 = {
        id: '2',
        type: 'typeB',
        message: 'second',
        source: 'source2',
        timestamp: Date.now() + 1,
      };
      const msg3 = {
        id: '3',
        type: 'typeA',
        message: 'third',
        source: 'source3',
        timestamp: Date.now() + 2,
      };
      act(() => {
        channel.simulateMessage(msg1);
        channel.simulateMessage(msg2);
        channel.simulateMessage(msg3);
      });
      expect(result.current.getLatestMessage({ type: 'typeA' })).toEqual(
        expect.objectContaining(msg3)
      );
    });

    it('returns the latest message matching source', async () => {
      const { result } = renderHook(() => useBroadcastChannel('test-channel'));
      await waitForChannel();
      const channel = mockChannels[0];
      const msg1 = {
        id: '1',
        type: 'typeA',
        message: 'first',
        source: 'source1',
        timestamp: Date.now(),
      };
      const msg2 = {
        id: '2',
        type: 'typeB',
        message: 'second',
        source: 'source2',
        timestamp: Date.now() + 1,
      };
      const msg3 = {
        id: '3',
        type: 'typeA',
        message: 'third',
        source: 'source1',
        timestamp: Date.now() + 2,
      };
      act(() => {
        channel.simulateMessage(msg1);
        channel.simulateMessage(msg2);
        channel.simulateMessage(msg3);
      });
      expect(result.current.getLatestMessage({ source: 'source1' })).toEqual(
        expect.objectContaining(msg3)
      );
    });

    it('returns the latest message matching both type and source', async () => {
      const { result } = renderHook(() => useBroadcastChannel('test-channel'));
      await waitForChannel();
      const channel = mockChannels[0];
      const msg1 = {
        id: '1',
        type: 'typeA',
        message: 'first',
        source: 'source1',
        timestamp: Date.now(),
      };
      const msg2 = {
        id: '2',
        type: 'typeB',
        message: 'second',
        source: 'source2',
        timestamp: Date.now() + 1,
      };
      const msg3 = {
        id: '3',
        type: 'typeA',
        message: 'third',
        source: 'source1',
        timestamp: Date.now() + 2,
      };
      act(() => {
        channel.simulateMessage(msg1);
        channel.simulateMessage(msg2);
        channel.simulateMessage(msg3);
      });
      expect(result.current.getLatestMessage({ type: 'typeA', source: 'source1' })).toEqual(
        expect.objectContaining(msg3)
      );
    });

    it('returns null if no message matches the filter', async () => {
      const { result } = renderHook(() => useBroadcastChannel('test-channel'));
      await waitForChannel();
      const channel = mockChannels[0];
      const msg1 = {
        id: '1',
        type: 'typeA',
        message: 'first',
        source: 'source1',
        timestamp: Date.now(),
      };
      act(() => {
        channel.simulateMessage(msg1);
      });
      expect(result.current.getLatestMessage({ type: 'typeB' })).toBeNull();
      expect(result.current.getLatestMessage({ source: 'source2' })).toBeNull();
      expect(result.current.getLatestMessage({ type: 'typeB', source: 'source2' })).toBeNull();
    });

    it('works with keepLatestMessage=true (only one message)', async () => {
      const { result } = renderHook(() =>
        useBroadcastChannel('test-channel', { keepLatestMessage: true })
      );
      await waitForChannel();
      const channel = mockChannels[0];
      const msg1 = {
        id: '1',
        type: 'typeA',
        message: 'first',
        source: 'source1',
        timestamp: Date.now(),
      };
      act(() => {
        channel.simulateMessage(msg1);
      });
      expect(result.current.getLatestMessage()).toEqual(expect.objectContaining(msg1));
    });

    it('returns the latest message in correct order (last one)', async () => {
      const { result } = renderHook(() => useBroadcastChannel('test-channel'));
      await waitForChannel();
      const channel = mockChannels[0];
      const msg1 = {
        id: '1',
        type: 'typeA',
        message: 'first',
        source: 'source1',
        timestamp: Date.now(),
      };
      const msg2 = {
        id: '2',
        type: 'typeA',
        message: 'second',
        source: 'source1',
        timestamp: Date.now() + 1,
      };
      act(() => {
        channel.simulateMessage(msg1);
        channel.simulateMessage(msg2);
      });
      expect(result.current.getLatestMessage({ type: 'typeA', source: 'source1' })).toEqual(
        expect.objectContaining(msg2)
      );
    });

    it('treats empty string filters as no filter (returns latest message)', async () => {
      const { result } = renderHook(() => useBroadcastChannel('test-channel'));
      await waitForChannel();
      const channel = mockChannels[0];
      const msg1 = {
        id: '1',
        type: 'typeA',
        message: 'first',
        source: 'source1',
        timestamp: 1000,
      };
      const msg2 = {
        id: '2',
        type: 'typeB',
        message: 'second',
        source: 'source2',
        timestamp: 2000,
      };
      act(() => {
        channel.simulateMessage(msg1);
        channel.simulateMessage(msg2);
      });
      expect(result.current.getLatestMessage({ type: '', source: '' })).toEqual(
        expect.objectContaining(msg2)
      );
    });

    it('returns the last message in array if timestamps are the same', async () => {
      jest.spyOn(Date, 'now').mockReturnValue(1000);
      const { result } = renderHook(() => useBroadcastChannel('test-channel'));
      await waitForChannel();
      const channel = mockChannels[0];
      const msg1 = {
        id: '1',
        type: 'typeA',
        message: 'first',
        source: 'source1',
        timestamp: 1000,
      };
      const msg2 = {
        id: '2',
        type: 'typeA',
        message: 'second',
        source: 'source1',
        timestamp: 1000,
      };
      act(() => {
        channel.simulateMessage(msg1);
        channel.simulateMessage(msg2);
      });
      expect(result.current.getLatestMessage({ type: 'typeA', source: 'source1' })).toEqual(
        expect.objectContaining(msg2)
      );
      jest.spyOn(Date, 'now').mockRestore?.();
    });

    it('returns the last matching message if multiple match the filters', async () => {
      const { result } = renderHook(() => useBroadcastChannel('test-channel'));
      await waitForChannel();
      const channel = mockChannels[0];
      const msg1 = {
        id: '1',
        type: 'typeA',
        message: 'first',
        source: 'source1',
        timestamp: 1000,
      };
      const msg2 = {
        id: '2',
        type: 'typeB',
        message: 'second',
        source: 'source2',
        timestamp: 2000,
      };
      const msg3 = {
        id: '3',
        type: 'typeA',
        message: 'third',
        source: 'source1',
        timestamp: 3000,
      };
      act(() => {
        channel.simulateMessage(msg1);
        channel.simulateMessage(msg2);
        channel.simulateMessage(msg3);
      });
      // msg1 and msg3 both match typeA/source1 — expect msg3
      expect(result.current.getLatestMessage({ type: 'typeA', source: 'source1' })).toEqual(
        expect.objectContaining(msg3)
      );
    });
  });

  describe('Channel Management', () => {
    it('closes the BroadcastChannel and removes event listener', async () => {
      const { unmount } = renderHook(() =>
        useBroadcastChannel('test-channel', { sourceName: 'another-tab' })
      );
      await waitForChannel();
      const channel = mockChannels[0];
      expect(channel.close).not.toHaveBeenCalled();

      unmount();
      expect(channel.close).toHaveBeenCalled();
      expect(channel.removeEventListener).toHaveBeenCalledWith('message', expect.any(Function));
    });

    it('is idempotent (safe to call multiple times)', async () => {
      const { result } = renderHook(() =>
        useBroadcastChannel('test-channel', { sourceName: 'another-tab' })
      );
      await waitForChannel();
      const channel = mockChannels[0];

      act(() => {
        result.current.closeChannel();
      });
      expect(channel.close).toHaveBeenCalledTimes(1);

      act(() => {
        result.current.closeChannel();
      });
      // Should not throw or call close again
      expect(channel.close).toHaveBeenCalledTimes(1);
    });

    it('does not send messages after closeChannel is called', async () => {
      const { result } = renderHook(() =>
        useBroadcastChannel('test-channel', { sourceName: 'another-tab' })
      );
      await waitForChannel();
      const channel = mockChannels[0];

      act(() => {
        result.current.closeChannel();
      });

      act(() => {
        result.current.postMessage('test', { data: 'should not send' });
      });
      expect(channel.postMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: 'test' })
      );
    });

    it('does not receive messages after closeChannel is called', async () => {
      const { result } = renderHook(() =>
        useBroadcastChannel('test-channel', { sourceName: 'another-tab' })
      );
      await waitForChannel();
      const channel = mockChannels[0];

      act(() => {
        result.current.closeChannel();
      });

      act(() => {
        channel.simulateMessage({
          id: 'should-not-receive',
          type: 'test',
          message: 'no',
          source: 'external',
          timestamp: Date.now(),
        });
      });
      expect(result.current.messages).toHaveLength(0);
    });
  });

  describe('Ping Functionality', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('should return empty array when BroadcastChannel is not available', async () => {
      const original = global.BroadcastChannel;
      delete (global as any).BroadcastChannel;

      const { result } = renderHook(() => useBroadcastChannel('test-channel'));

      let sources: string[] = [];
      await act(async () => {
        sources = await result.current.ping();
      });

      expect(sources).toEqual([]);
      expect(result.current.error).toBe(
        'BroadcastChannel is not supported in this browser. Please check browser compatibility.'
      );

      global.BroadcastChannel = original;
    });

    it('should collect active sources within timeout period', async () => {
      const { result: hook1 } = renderHook(() =>
        useBroadcastChannel('test-channel', { sourceName: 'source-1' })
      );
      renderHook(() => useBroadcastChannel('test-channel', { sourceName: 'source-2' }));
      renderHook(() => useBroadcastChannel('test-channel', { sourceName: 'source-3' }));

      await waitForChannel();

      let activeSources: string[] = [];
      await act(async () => {
        const pingPromise = hook1.current.ping(100);
        await Promise.resolve();
        jest.advanceTimersByTime(100);
        activeSources = await pingPromise;
      });

      expect(activeSources).toHaveLength(2);
      expect(activeSources).toContain('source-2');
      expect(activeSources).toContain('source-3');
      expect(activeSources).not.toContain('source-1');
    });

    it('should respect custom timeout duration', async () => {
      const { result: hook1 } = renderHook(() =>
        useBroadcastChannel('test-channel', { sourceName: 'source-1' })
      );
      renderHook(() => useBroadcastChannel('test-channel', { sourceName: 'source-2' }));

      await waitForChannel();

      let activeSources: string[] = [];
      await act(async () => {
        const pingPromise = hook1.current.ping(500);
        await Promise.resolve();
        jest.advanceTimersByTime(500);
        activeSources = await pingPromise;
      });

      expect(activeSources).toHaveLength(1);
      expect(activeSources).toContain('source-2');
    });

    it('should handle multiple concurrent pings', async () => {
      const { result: hook1 } = renderHook(() =>
        useBroadcastChannel('test-channel', { sourceName: 'source-1' })
      );
      const { result: hook2 } = renderHook(() =>
        useBroadcastChannel('test-channel', { sourceName: 'source-2' })
      );

      await waitForChannel();

      let sources1: string[] = [];
      let sources2: string[] = [];
      await act(async () => {
        const p1 = hook1.current.ping(200);
        const p2 = hook2.current.ping(200);
        await Promise.resolve();
        jest.advanceTimersByTime(201);
        [sources1, sources2] = await Promise.all([p1, p2]);
      });

      expect(sources1).toHaveLength(1);
      expect(sources1).toContain('source-2');
      expect(sources2).toHaveLength(1);
      expect(sources2).toContain('source-1');
    });

    it('should not collect responses after timeout', async () => {
      const { result: hook1 } = renderHook(() =>
        useBroadcastChannel('test-channel', { sourceName: 'source-1' })
      );
      renderHook(() => useBroadcastChannel('test-channel', { sourceName: 'source-2' }));

      await waitForChannel();
      const hook1Channel = mockChannels[0];

      let activeSources: string[] = [];
      await act(async () => {
        const pingPromise = hook1.current.ping(500);
        await Promise.resolve();
        // Simulate a late response after timeout
        jest.advanceTimersByTime(501);
        await Promise.resolve();
        hook1Channel.simulateMessage({
          id: 'late-pong',
          type: getInternalMessageType('PONG', 'test-channel'),
          message: null,
          source: 'source-3',
          timestamp: Date.now(),
        });
        activeSources = await pingPromise;
      });

      expect(activeSources).toHaveLength(1);
      expect(activeSources).toContain('source-2');
      expect(activeSources).not.toContain('source-3');
    });

    it('should handle closed channels during ping', async () => {
      const { result: hook1 } = renderHook(() =>
        useBroadcastChannel('test-channel', { sourceName: 'source-1' })
      );
      const { result: hook2 } = renderHook(() =>
        useBroadcastChannel('test-channel', { sourceName: 'source-2' })
      );

      await waitForChannel();

      act(() => {
        hook2.current.closeChannel();
      });

      let activeSources: string[] = [];
      await act(async () => {
        const pingPromise = hook1.current.ping(100);
        await Promise.resolve();
        jest.advanceTimersByTime(150);
        activeSources = await pingPromise;
      });

      expect(activeSources).toHaveLength(0);
    });

    it('should ignore second ping call if one is in progress', async () => {
      const { result } = renderHook(() => useBroadcastChannel('test-channel', { sourceName: 'A' }));
      renderHook(() => useBroadcastChannel('test-channel', { sourceName: 'B' }));

      await waitForChannel();

      let res1: string[] = [];
      let res2: string[] = [];
      await act(async () => {
        const p1 = result.current.ping(200);
        await Promise.resolve();
        const p2 = result.current.ping(200);
        jest.advanceTimersByTime(201);
        [res1, res2] = await Promise.all([p1, p2]);
      });

      expect(res1).toContain('B');
      expect(res2).toHaveLength(0);
    });

    it('in manual mode, reports a transient failed ping send without dropping the channel or leaving ping stuck', async () => {
      const { result } = renderHook(() =>
        useBroadcastChannel('ping-error', { sourceName: 'A', recovery: 'manual' })
      );
      renderHook(() => useBroadcastChannel('ping-error', { sourceName: 'B' }));
      const bc = mockChannels[0];
      bc.postMessage.mockImplementationOnce(() => {
        throw new Error('Transient send failure');
      });
      let failed: Promise<string[]> = Promise.resolve(['unexpected']);
      act(() => {
        expect(() => {
          failed = result.current.ping(100);
        }).not.toThrow();
      });
      expect(await failed).toEqual([]);
      expect(result.current.error).toBe('Failed to send ping');
      expect(result.current.isPingInProgress).toBe(false);
      let sources: string[] = [];
      await act(async () => {
        const retry = result.current.ping(100);
        jest.advanceTimersByTime(101);
        sources = await retry;
      });
      expect(sources).toEqual(['B']);
      expect(result.current.isPingInProgress).toBe(false);
    });

    it('in manual mode, drops a closed channel on InvalidStateError during ping so reconnect() works', async () => {
      const { result } = renderHook(() =>
        useBroadcastChannel('ping-error-closed', { sourceName: 'A', recovery: 'manual' })
      );
      renderHook(() => useBroadcastChannel('ping-error-closed', { sourceName: 'B' }));
      const bc = mockChannels[0];
      bc.postMessage.mockImplementationOnce(() => {
        throw new DOMException('Channel is closed', 'InvalidStateError');
      });
      let failed: Promise<string[]> = Promise.resolve(['unexpected']);
      act(() => {
        expect(() => {
          failed = result.current.ping(100);
        }).not.toThrow();
      });
      expect(await failed).toEqual([]);
      expect(result.current.error).toBe('Failed to send ping');
      expect(result.current.isPingInProgress).toBe(false);

      let reconnected = false;
      act(() => {
        reconnected = result.current.reconnect();
      });
      expect(reconnected).toBe(true);

      let sources: string[] = [];
      await act(async () => {
        const retry = result.current.ping(100);
        jest.advanceTimersByTime(101);
        sources = await retry;
      });
      expect(sources).toEqual(['B']);
      expect(result.current.isPingInProgress).toBe(false);
    });

    it('should expose isPingInProgress state', async () => {
      const { result } = renderHook(() =>
        useBroadcastChannel('test-channel', { sourceName: 'source-1' })
      );

      await waitForChannel();

      expect(result.current.isPingInProgress).toBe(false);

      let sources: string[] = [];
      await act(async () => {
        const pingPromise = result.current.ping(300);
        await Promise.resolve();
        expect(result.current.isPingInProgress).toBe(true);
        jest.advanceTimersByTime(301);
        sources = await pingPromise;
      });

      expect(Array.isArray(sources)).toBe(true);
      expect(result.current.isPingInProgress).toBe(false);
    });
  });

  describe('registeredTypes ref', () => {
    it('uses updated registeredTypes after re-render', async () => {
      let registeredTypes = ['error'];

      const { result, rerender } = renderHook(() =>
        useBroadcastChannel('rt-channel', { sourceName: 'hook-A', registeredTypes })
      );

      await waitForChannel();
      const channel = mockChannels[mockChannels.length - 1];

      // 'success' is not in registeredTypes yet — should be ignored
      act(() => {
        channel.simulateMessage({
          id: 'msg-1',
          type: 'success',
          message: 'first',
          source: 'other',
          timestamp: Date.now(),
        });
      });
      expect(result.current.messages).toHaveLength(0);

      // Update registeredTypes to include 'success'
      registeredTypes = ['success'];
      rerender();

      // 'success' is now accepted
      act(() => {
        channel.simulateMessage({
          id: 'msg-2',
          type: 'success',
          message: 'second',
          source: 'other',
          timestamp: Date.now(),
        });
      });
      await waitFor(() => expect(result.current.messages).toHaveLength(1));
      expect(result.current.messages[0].id).toBe('msg-2');

      // 'error' is no longer in registeredTypes — should be ignored now
      act(() => {
        channel.simulateMessage({
          id: 'msg-3',
          type: 'error',
          message: 'third',
          source: 'other',
          timestamp: Date.now(),
        });
      });
      expect(result.current.messages).toHaveLength(1);
    });

    it('accepts all types when registeredTypes is empty', async () => {
      const { result } = renderHook(() =>
        useBroadcastChannel('rt-open-channel', { sourceName: 'hook-A', registeredTypes: [] })
      );

      await waitForChannel();
      const channel = mockChannels[mockChannels.length - 1];

      act(() => {
        channel.simulateMessage({
          id: 'any-1',
          type: 'anything',
          message: 'hello',
          source: 'other',
          timestamp: Date.now(),
        });
      });

      await waitFor(() => expect(result.current.messages).toHaveLength(1));
    });
  });

  describe('onMessage callbacks', () => {
    it('catch-all callback fires for every incoming message type', async () => {
      const onMessage = jest.fn();

      const { result: hook1 } = renderHook(() =>
        useBroadcastChannel('cb-channel', { sourceName: 'A', batchingDelayMs: 0 })
      );
      renderHook(() => useBroadcastChannel('cb-channel', { sourceName: 'B', onMessage }));

      await waitForChannel();

      act(() => {
        hook1.current.postMessage('error', { msg: 'oops' });
        hook1.current.postMessage('success', { msg: 'ok' });
      });

      await waitFor(() => expect(onMessage).toHaveBeenCalledTimes(2));
      expect(onMessage.mock.calls[0][0].type).toBe('error');
      expect(onMessage.mock.calls[1][0].type).toBe('success');
    });

    it('catch-all callback receives the correct BroadcastMessage shape', async () => {
      const onMessage = jest.fn();

      const { result: hook1 } = renderHook(() =>
        useBroadcastChannel('cb-shape-channel', { sourceName: 'A', batchingDelayMs: 0 })
      );
      renderHook(() => useBroadcastChannel('cb-shape-channel', { sourceName: 'B', onMessage }));

      await waitForChannel();

      act(() => {
        hook1.current.postMessage('ping-type', { data: 42 });
      });

      await waitFor(() => expect(onMessage).toHaveBeenCalledTimes(1));

      const received = onMessage.mock.calls[0][0];
      expect(typeof received.id).toBe('string');
      expect(received.type).toBe('ping-type');
      expect(received.message).toEqual({ data: 42 });
      expect(received.source).toBe('A');
      expect(typeof received.timestamp).toBe('number');
    });

    it('type-map callback fires only for its registered type', async () => {
      const errCb = jest.fn();
      const sucCb = jest.fn();

      const { result: hook1 } = renderHook(() =>
        useBroadcastChannel('cb-map-channel', { sourceName: 'A', batchingDelayMs: 0 })
      );
      renderHook(() =>
        useBroadcastChannel('cb-map-channel', {
          sourceName: 'B',
          onMessage: { error: errCb, success: sucCb },
        })
      );

      await waitForChannel();

      act(() => {
        hook1.current.postMessage('error', { msg: 'oops' });
      });

      await waitFor(() => expect(errCb).toHaveBeenCalledTimes(1));
      expect(sucCb).not.toHaveBeenCalled();
      expect(errCb.mock.calls[0][0].type).toBe('error');

      act(() => {
        hook1.current.postMessage('success', { msg: 'done' });
      });

      await waitFor(() => expect(sucCb).toHaveBeenCalledTimes(1));
      expect(errCb).toHaveBeenCalledTimes(1);
    });

    it('type-map with no handler for a type causes no error and ignores it silently', async () => {
      const sucCb = jest.fn();

      const { result: hook1 } = renderHook(() =>
        useBroadcastChannel('cb-unhandled-channel', { sourceName: 'A', batchingDelayMs: 0 })
      );
      renderHook(() =>
        useBroadcastChannel('cb-unhandled-channel', {
          sourceName: 'B',
          onMessage: { success: sucCb },
        })
      );

      await waitForChannel();

      // 'log' has no handler registered
      act(() => {
        hook1.current.postMessage('log', { msg: 'info' });
      });

      await waitFor(() => expect(hook1.current.sentMessages).toHaveLength(1));
      expect(sucCb).not.toHaveBeenCalled();
    });

    it('callback does not fire for self-messages', async () => {
      const onMessage = jest.fn();

      const { result } = renderHook(() =>
        useBroadcastChannel('cb-self-channel', {
          sourceName: 'self',
          onMessage,
          batchingDelayMs: 0,
        })
      );

      await waitForChannel();

      act(() => {
        result.current.postMessage('test', { data: 'hi' });
      });

      expect(onMessage).not.toHaveBeenCalled();
    });

    it('callback does not fire for messages filtered by registeredTypes', async () => {
      const onMessage = jest.fn();

      const { result: hook1 } = renderHook(() =>
        useBroadcastChannel('cb-filter-channel', { sourceName: 'A', batchingDelayMs: 0 })
      );
      renderHook(() =>
        useBroadcastChannel('cb-filter-channel', {
          sourceName: 'B',
          registeredTypes: ['allowed'],
          onMessage,
        })
      );

      await waitForChannel();

      act(() => {
        hook1.current.postMessage('blocked', { msg: 'nope' });
      });

      await waitFor(() => expect(hook1.current.sentMessages).toHaveLength(1));
      expect(onMessage).not.toHaveBeenCalled();
    });

    it('callback does not fire for expired messages', async () => {
      const onMessage = jest.fn();

      const { result } = renderHook(() =>
        useBroadcastChannel('cb-expired-channel', { sourceName: 'B', onMessage })
      );

      await waitForChannel();
      const channel = mockChannels[mockChannels.length - 1];

      act(() => {
        channel.simulateMessage({
          id: 'exp-1',
          type: 'test',
          message: 'gone',
          source: 'other',
          timestamp: Date.now() - 10000,
          expirationDate: Date.now() - 1,
        });
      });

      expect(onMessage).not.toHaveBeenCalled();
      expect(result.current.messages).toHaveLength(0);
    });

    it('callback does not fire for duplicate messages within deduplicationTTL', async () => {
      const onMessage = jest.fn();

      const { result } = renderHook(() =>
        useBroadcastChannel('cb-dedup-channel', {
          sourceName: 'B',
          onMessage,
          deduplicationTTL: 60000,
        })
      );

      await waitForChannel();
      const channel = mockChannels[mockChannels.length - 1];

      const msg = {
        id: 'dup-1',
        type: 'test',
        message: 'hi',
        source: 'other',
        timestamp: Date.now(),
      };

      act(() => {
        channel.simulateMessage(msg);
      });

      await waitFor(() => expect(onMessage).toHaveBeenCalledTimes(1));

      // Same message again — should be deduplicated
      act(() => {
        channel.simulateMessage(msg);
      });

      expect(onMessage).toHaveBeenCalledTimes(1);
      expect(result.current.messages).toHaveLength(1);
    });

    it('callback fires alongside messages state — both are populated', async () => {
      const received: any[] = [];
      const onMessage = jest.fn(msg => received.push(msg));

      const { result: hook1 } = renderHook(() =>
        useBroadcastChannel('cb-state-channel', { sourceName: 'A', batchingDelayMs: 0 })
      );
      const { result: hook2 } = renderHook(() =>
        useBroadcastChannel('cb-state-channel', { sourceName: 'B', onMessage })
      );

      await waitForChannel();

      act(() => {
        hook1.current.postMessage('sync', { value: 99 });
      });

      await waitFor(() => expect(onMessage).toHaveBeenCalledTimes(1));
      expect(hook2.current.messages).toHaveLength(1);
      expect(received[0]).toBe(hook2.current.messages[0]);
    });

    it('uses the latest callback after re-render (no stale closure)', async () => {
      const firstCb = jest.fn();
      const secondCb = jest.fn();
      let onMessage: jest.Mock = firstCb;

      const { result: hook1 } = renderHook(() =>
        useBroadcastChannel('cb-stale-channel', { sourceName: 'A', batchingDelayMs: 0 })
      );
      const { rerender } = renderHook(() =>
        useBroadcastChannel('cb-stale-channel', { sourceName: 'B', onMessage })
      );

      await waitForChannel();

      // Swap callback and re-render
      onMessage = secondCb;
      rerender();

      act(() => {
        hook1.current.postMessage('event', { v: 1 });
      });

      await waitFor(() => expect(secondCb).toHaveBeenCalledTimes(1));
      expect(firstCb).not.toHaveBeenCalled();
    });

    it('callback throwing does not break messages state', async () => {
      const onMessage = jest.fn(() => {
        throw new Error('boom');
      });

      const { result: hook1 } = renderHook(() =>
        useBroadcastChannel('cb-throw-channel', { sourceName: 'A', batchingDelayMs: 0 })
      );
      const { result: hook2 } = renderHook(() =>
        useBroadcastChannel('cb-throw-channel', { sourceName: 'B', onMessage })
      );

      await waitForChannel();

      act(() => {
        hook1.current.postMessage('crash', { data: 'test' });
      });

      await waitFor(() => expect(hook2.current.messages).toHaveLength(1));
      expect(onMessage).toHaveBeenCalledTimes(1);
      expect(hook2.current.messages[0].type).toBe('crash');
    });

    it('callback fires for each message in a batch', async () => {
      const onMessage = jest.fn();
      jest.useFakeTimers();

      const { result: hook1 } = renderHook(() =>
        useBroadcastChannel('cb-batch-channel', { sourceName: 'A', batchingDelayMs: 30 })
      );
      renderHook(() => useBroadcastChannel('cb-batch-channel', { sourceName: 'B', onMessage }));

      await waitForChannel();

      act(() => {
        hook1.current.postMessage('a', { v: 1 });
        hook1.current.postMessage('b', { v: 2 });
        hook1.current.postMessage('c', { v: 3 });
        jest.advanceTimersByTime(50);
      });

      await waitFor(() => expect(onMessage).toHaveBeenCalledTimes(3));
      expect(onMessage.mock.calls.map((c: any[]) => c[0].type)).toEqual(['a', 'b', 'c']);

      jest.useRealTimers();
    });
  });

  describe('Batching', () => {
    describe('queued messages during channel cleanup', () => {
      beforeEach(() => jest.useFakeTimers());
      afterEach(() => jest.useRealTimers());

      it('flushes a pending batch before unmount closes the channel', () => {
        const { result, unmount } = renderHook(() =>
          useBroadcastChannel('queued', { sourceName: 'A', batchingDelayMs: 50 })
        );
        const { result: receiver } = renderHook(() =>
          useBroadcastChannel('queued', { sourceName: 'B' })
        );
        act(() => result.current.postMessage('update', 1));
        unmount();
        expect(receiver.current.messages.map(msg => msg.message)).toEqual([1]);
        act(() => jest.advanceTimersByTime(100));
        expect(receiver.current.messages).toHaveLength(1);
      });

      it('flushes only to the old channel before a channel-name change', () => {
        const { result, rerender } = renderHook(
          ({ name }) => useBroadcastChannel(name, { sourceName: 'A', batchingDelayMs: 50 }),
          { initialProps: { name: 'old' } }
        );
        const { result: oldReceiver } = renderHook(() =>
          useBroadcastChannel('old', { sourceName: 'B' })
        );
        const { result: newReceiver } = renderHook(() =>
          useBroadcastChannel('new', { sourceName: 'C' })
        );
        act(() => result.current.postMessage('update', 'old'));
        rerender({ name: 'new' });
        act(() => {
          result.current.postMessage('update', 'new');
          jest.advanceTimersByTime(100);
        });
        expect(oldReceiver.current.messages.map(msg => msg.message)).toEqual(['old']);
        expect(newReceiver.current.messages.map(msg => msg.message)).toEqual(['new']);
        expect(result.current.error).toBeNull();
      });

      it('flushes to the old namespace before replacing its listener', () => {
        const { result, rerender } = renderHook(
          ({ namespace }) =>
            useBroadcastChannel('queued', { namespace, sourceName: 'A', batchingDelayMs: 50 }),
          { initialProps: { namespace: 'old' } }
        );
        const oldChannel = mockChannels[0];
        const { result: receiver } = renderHook(() =>
          useBroadcastChannel('queued', { namespace: 'old', sourceName: 'B' })
        );
        act(() => result.current.postMessage('update', 1));
        rerender({ namespace: 'new' });
        expect(receiver.current.messages.map(msg => msg.message)).toEqual([1]);
        expect(oldChannel.removeEventListener).toHaveBeenCalledWith(
          'message',
          oldChannel.addEventListener.mock.calls[0][1]
        );
        expect(oldChannel.closed).toBe(true);
      });

      it('still closes and clears the timer when flushing throws', () => {
        const { result } = renderHook(() =>
          useBroadcastChannel('queued', { sourceName: 'A', batchingDelayMs: 50 })
        );
        const bc = mockChannels[0];
        bc.postMessage.mockImplementation(() => {
          throw new Error('send failed');
        });
        act(() => {
          result.current.postMessage('update', 1);
          expect(() => result.current.closeChannel()).not.toThrow();
          jest.advanceTimersByTime(100);
        });
        expect(bc.postMessage).toHaveBeenCalledTimes(1);
        expect(bc.close).toHaveBeenCalledTimes(1);
      });

      it('flushes pending messages once when explicitly closed', () => {
        const { result } = renderHook(() =>
          useBroadcastChannel('queued', { sourceName: 'A', batchingDelayMs: 50 })
        );
        const { result: receiver } = renderHook(() =>
          useBroadcastChannel('queued', { sourceName: 'B' })
        );
        act(() => {
          result.current.postMessage('update', 1);
          result.current.closeChannel();
          result.current.closeChannel();
          jest.advanceTimersByTime(100);
        });
        expect(receiver.current.messages.map(msg => msg.message)).toEqual([1]);
        expect(result.current.error).toBeNull();
      });
    });

    it('batches multiple messages sent within the delay', async () => {
      jest.useFakeTimers();
      const { result: hook1 } = renderHook(() =>
        useBroadcastChannel('batch-channel', { batchingDelayMs: 50, sourceName: 'A' })
      );
      const { result: hook2 } = renderHook(() =>
        useBroadcastChannel('batch-channel', { sourceName: 'B' })
      );
      await waitForChannel();
      act(() => {
        hook1.current.postMessage('type1', { a: 1 });
        hook1.current.postMessage('type2', { b: 2 });
      });
      // Fast-forward batching delay
      act(() => {
        jest.advanceTimersByTime(51);
      });
      // Both messages should be received as a batch (array)
      await waitFor(() => {
        expect(hook2.current.messages.length).toBe(2);
        expect(hook2.current.messages[0].type).toBe('type1');
        expect(hook2.current.messages[1].type).toBe('type2');
      });
      jest.useRealTimers();
    });

    it('excluded types are sent immediately', async () => {
      const { result: hook1 } = renderHook(() =>
        useBroadcastChannel('batch-channel', {
          batchingDelayMs: 50,
          excludedBatchMessageTypes: ['urgent'],
          sourceName: 'A',
        })
      );
      const { result: hook2 } = renderHook(() =>
        useBroadcastChannel('batch-channel', { sourceName: 'B' })
      );
      await waitForChannel();
      act(() => {
        hook1.current.postMessage('urgent', { now: true });
      });
      // Should be received immediately, not batched
      await waitFor(() => {
        expect(hook2.current.messages.length).toBe(1);
        expect(hook2.current.messages[0].type).toBe('urgent');
      });
    });

    it('flushes unsent batched messages on unmount', async () => {
      const { result, unmount } = renderHook(() =>
        useBroadcastChannel('batch-channel', { batchingDelayMs: 0, sourceName: 'A' })
      );
      const { result: hook2 } = renderHook(() =>
        useBroadcastChannel('batch-channel', { sourceName: 'B' })
      );
      await waitForChannel();
      act(() => {
        result.current.postMessage('type1', { a: 1 });
      });
      // Unmount (should not affect immediate send)
      unmount();
      await waitFor(() => {
        expect(hook2.current.messages.length).toBe(1);
        expect(hook2.current.messages[0].type).toBe('type1');
      });
    });

    it('handles both single and batch messages in the event handler', async () => {
      const { result } = renderHook(() =>
        useBroadcastChannel('batch-channel', { sourceName: 'A' })
      );
      await waitForChannel();
      const channel = mockChannels[0];
      // Simulate receiving a single message
      act(() => {
        channel.simulateMessage({
          id: '1',
          type: 'single',
          message: 'one',
          source: 'B',
          timestamp: Date.now(),
        });
      });
      // Simulate receiving a batch (array)
      act(() => {
        channel.simulateMessage([
          {
            id: '2',
            type: 'batch1',
            message: 'two',
            source: 'B',
            timestamp: Date.now(),
          },
          {
            id: '3',
            type: 'batch2',
            message: 'three',
            source: 'B',
            timestamp: Date.now(),
          },
        ]);
      });
      expect(result.current.messages.length).toBe(3);
      expect(result.current.messages[0].type).toBe('single');
      expect(result.current.messages[1].type).toBe('batch1');
      expect(result.current.messages[2].type).toBe('batch2');
    });
  });
});
