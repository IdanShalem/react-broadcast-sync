import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  BroadcastActions,
  BroadcastMessage,
  BroadcastMessageMap,
  BroadcastOptions,
  LooseMessageMap,
  NoInferMessageMap,
  ClearReceivedMessagesOptions,
  ClearSentMessagesOptions,
  GetLatestMessageOptions,
  InternalMessage,
  MessageCallback,
  OnMessageMap,
  RequestMessagesHistoryOptions,
  SendMessageOptions,
} from '../types/types';
import {
  generateRandomPart,
  generateSourceName,
  isValidMessage,
  isMessageExpired,
  createMessage,
  getInternalMessageType,
  isInternalType,
  isValidInternalClearMessage,
  debounce,
} from '../utils/messageUtils';
import { debug } from '../utils/debug';
import { CHANNEL_CLOSED_ERROR, CHANNEL_NOT_SUPPORTED_ERROR } from '../utils/constants';
import {
  MESSAGES_HISTORY_REQUEST_TTL_MS,
  compareMessagesByTimestamp,
  filterIncomingHistoryMessages,
  mergeMessagesByTimestamp,
  normalizeMessagesHistoryLimit,
  selectMessagesForHistoryResponse,
} from '../utils/historyUtils';

const INTERNAL_MESSAGE_TYPES: Record<string, InternalMessage> = {
  CLEAR_SENT_MESSAGES: 'CLEAR_SENT_MESSAGES',
  PING: 'PING',
  PONG: 'PONG',
  REQUEST_MESSAGES_HISTORY: 'REQUEST_MESSAGES_HISTORY',
  MESSAGES_HISTORY_RESPONSE: 'MESSAGES_HISTORY_RESPONSE',
  MESSAGE_ACK: 'MESSAGE_ACK',
} as const;

let flushSyncFn: undefined | ((cb: () => void) => void) = undefined;
if (process.env.NODE_ENV === 'test') {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    flushSyncFn = require('react-dom').flushSync;
  } catch {
    // ignore error in test env
  }
}

/**
 * Opens a BroadcastChannel and returns its state and actions. Scoped to one component: each
 * call has its own connection and state.
 *
 * Behavior to know:
 * - Self-filtering: messages sent by this tab (same `sourceName`) are ignored. They never appear
 *   in `messages` or trigger `onMessage`; they are listed in `sentMessages`. Two tabs that share a
 *   `sourceName` will not receive each other's messages.
 * - `messages` is an event log of what other tabs sent, not current state.
 * - No automatic replay: a tab opened later only receives messages sent after it opened,
 *   unless it explicitly calls `requestMessagesHistory()`.
 * - `keepLatestMessage` keeps only the most recent received message in `messages`. It does not
 *   affect `sentMessages` and does not replay anything to new tabs.
 * - Batching: with `batchingDelayMs > 0` (default 20 ms) outgoing messages are grouped and sent
 *   together. Types in `excludedBatchMessageTypes` are sent immediately. Set it to 0 to disable.
 * - Defaults: `cleaningInterval` 1000 ms, `deduplicationTTL` 5 minutes (300000 ms),
 *   `cleanupDebounceMs` 0, `batchingDelayMs` 20 ms. Duplicates are dropped by
 *   message ID.
 * - Errors are reported through the `error` string (it clears itself after 3 seconds); the hook
 *   does not throw for channel errors. `useBroadcastProvider` (not this hook) throws when used
 *   outside a `BroadcastProvider`.
 *
 * Note: When batching is enabled (batchingDelayMs > 0), messages sent over the channel may be received as either:
 *   - a single BroadcastMessage (object), or
 *   - an array of BroadcastMessage (batch)
 *
 * The event handler in this hook supports both formats. If you listen to the channel directly, always check:
 *   if (Array.isArray(event.data)) { ... } else { ... }
 */
export const useBroadcastChannel = <TMap extends BroadcastMessageMap = LooseMessageMap>(
  channelName: string,
  options: BroadcastOptions<NoInferMessageMap<TMap>> = {},
  /** @internal — used by BroadcastProvider to distinguish its entry point */
  _entry: 'hook' | 'provider' = 'hook'
): BroadcastActions<TMap> => {
  // The generic only narrows the public surface; internally the wire format
  // and handling stay exactly the loose types they were before.
  const looseOptions = options as unknown as Omit<BroadcastOptions, 'onMessage'> & {
    onMessage?: MessageCallback | OnMessageMap;
  };
  const {
    sourceName,
    cleaningInterval = 1000,
    keepLatestMessage = false,
    registeredTypes = [],
    namespace = '',
    deduplicationTTL = 5 * 60 * 1000,
    cleanupDebounceMs = 0,
    batchingDelayMs = 20,
    excludedBatchMessageTypes = [],
    onMessage,
    recovery = 'auto',
    maxRecoveryAttempts = 3,
    onChannelRecovered,
    acknowledgment = false,
    ackTimeoutMs = 1000,
    maxAckRetries = 2,
    onMessageAcknowledged,
    onMessageDeliveryFailed,
  } = looseOptions;

  // State
  const [messages, setMessages] = useState<BroadcastMessage[]>([]);
  const [sentMessages, setSentMessages] = useState<BroadcastMessage[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isPingInProgress, setIsPingInProgress] = useState(false);

  // Refs
  const channel = useRef<BroadcastChannel | null>(null);
  const receivedMessageIds = useRef(new Map<string, number>());
  const activeSourcesCollector = useRef<Set<string> | null>(null);
  const batchingTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const batchingMessagesRef = useRef<BroadcastMessage[]>([]);
  const batchingErrorRef = useRef(false);
  // sendMessage promises awaiting their batch flush, keyed by message ID.
  // Settled exactly when the message is handed to the channel (resolve) or
  // provably fails to be (reject). postMessage never registers here.
  const pendingSendsRef = useRef(
    new Map<
      string,
      { resolve: (message: BroadcastMessage) => void; reject: (error: unknown) => void }
    >()
  );
  const onMessageRef = useRef<MessageCallback | OnMessageMap | undefined>(onMessage);
  onMessageRef.current = onMessage;
  const onChannelRecoveredRef = useRef<(() => void) | undefined>(onChannelRecovered);
  onChannelRecoveredRef.current = onChannelRecovered;
  // Sent messages awaiting a delivery acknowledgement from another tab,
  // keyed by message ID. Only populated with `acknowledgment: true`. The
  // sendMessage promise of a tracked send lives here until the first
  // acknowledgement or the final failed retry settles it.
  const pendingAcksRef = useRef(
    new Map<
      string,
      {
        message: BroadcastMessage;
        attempts: number;
        timer: ReturnType<typeof setTimeout> | null;
        pending?: {
          resolve: (message: BroadcastMessage) => void;
          reject: (error: unknown) => void;
        };
      }
    >()
  );
  const onMessageAcknowledgedRef = useRef(onMessageAcknowledged);
  onMessageAcknowledgedRef.current = onMessageAcknowledged;
  const onMessageDeliveryFailedRef = useRef(onMessageDeliveryFailed);
  onMessageDeliveryFailedRef.current = onMessageDeliveryFailed;
  // Consecutive automatic recovery attempts; reset by every successful send
  const recoveryAttemptsRef = useRef(0);
  // Bridge: postMessage/ping are defined before attemptAutoRecovery below
  const attemptAutoRecoveryRef = useRef<
    ((failed: BroadcastChannel, retry: () => void) => boolean) | undefined
  >(undefined);
  const messagesRef = useRef<BroadcastMessage[]>([]);
  messagesRef.current = messages;
  const sentMessagesRef = useRef<BroadcastMessage[]>([]);
  sentMessagesRef.current = sentMessages;
  // History requests issued by this tab: request ID -> issue time, accepted
  // limit, and this request's currently retained newest set (bounded by
  // limit). Newer candidates from later answers replace older retained ones.
  const pendingHistoryRequests = useRef(
    new Map<
      string,
      { requestedAt: number; limit: number; accepted: Map<string, BroadcastMessage> }
    >()
  );
  // Session-local clear barrier: replayed messages older than this are dropped
  const historyClearBarrier = useRef(0);
  // Session-local record of messages removed by a FILTERED clear: replay must
  // not resurrect exactly these, while unrelated older messages stay eligible
  const clearedMessageIds = useRef(new Set<string>());
  // Active channel listeners, tracked so close/reconnect/unmount can detach them
  const channelListenerRef = useRef<((event: MessageEvent) => void) | null>(null);
  const channelErrorListenerRef = useRef<(() => void) | null>(null);

  // Memoized values
  const source = useMemo(() => sourceName || generateSourceName(), [sourceName]);
  const internalTypes = useMemo(
    () => ({
      CLEAR_SENT_MESSAGES: getInternalMessageType(
        INTERNAL_MESSAGE_TYPES.CLEAR_SENT_MESSAGES,
        channelName,
        namespace
      ),
      PING: getInternalMessageType(INTERNAL_MESSAGE_TYPES.PING, channelName, namespace),
      PONG: getInternalMessageType(INTERNAL_MESSAGE_TYPES.PONG, channelName, namespace),
      REQUEST_MESSAGES_HISTORY: getInternalMessageType(
        INTERNAL_MESSAGE_TYPES.REQUEST_MESSAGES_HISTORY,
        channelName,
        namespace
      ),
      MESSAGES_HISTORY_RESPONSE: getInternalMessageType(
        INTERNAL_MESSAGE_TYPES.MESSAGES_HISTORY_RESPONSE,
        channelName,
        namespace
      ),
      MESSAGE_ACK: getInternalMessageType(
        INTERNAL_MESSAGE_TYPES.MESSAGE_ACK,
        channelName,
        namespace
      ),
    }),
    [channelName, namespace]
  );

  const resolvedChannelName = useMemo(() => {
    // Only append dash if namespace is non-empty
    return namespace ? `${channelName}-${namespace}` : channelName;
  }, [channelName, namespace]);

  const registeredTypesRef = useRef<string[]>(registeredTypes);
  registeredTypesRef.current = registeredTypes;

  const performCleanup = useCallback(() => {
    debug.cleanup.started();
    if (!messagesRef.current.some(isMessageExpired)) {
      debug.cleanup.completed(0);
      return;
    }
    const removedCount = messagesRef.current.filter(isMessageExpired).length;
    setMessages(prev => {
      const next = prev.filter(msg => !isMessageExpired(msg));
      return next.length === prev.length ? prev : next;
    });
    debug.cleanup.completed(removedCount);
  }, []);

  const debouncedCleanup = useMemo<{
    (...args: Parameters<typeof performCleanup>): void;
    cancel: () => void;
  }>(
    () =>
      cleanupDebounceMs > 0
        ? debounce(performCleanup, cleanupDebounceMs)
        : Object.assign((...args: Parameters<typeof performCleanup>) => performCleanup(...args), {
            cancel: () => {},
          }),
    [performCleanup, cleanupDebounceMs]
  );

  const setErrorMessage = useCallback((error: string) => {
    setError(error);
    setTimeout(() => setError(null), 3000);
  }, []);

  // Settle every sendMessage promise whose message is in `batch`: resolve when
  // the batch was handed to the channel, reject with the failure otherwise.
  const settlePendingSends = useCallback((batch: BroadcastMessage[], failure?: unknown) => {
    for (const message of batch) {
      const pending = pendingSendsRef.current.get(message.id);
      if (!pending) continue;
      pendingSendsRef.current.delete(message.id);
      if (failure === undefined) {
        pending.resolve(message);
      } else {
        pending.reject(failure);
      }
    }
  }, []);

  // End one acknowledgement wait: drop the entry, reject its sendMessage
  // promise (when the send came from sendMessage) and report the failure.
  const failAckEntry = useCallback(
    (id: string, failure: unknown) => {
      const entry = pendingAcksRef.current.get(id);
      if (!entry) return;
      if (entry.timer) clearTimeout(entry.timer);
      pendingAcksRef.current.delete(id);
      entry.pending?.reject(failure);
      try {
        onMessageDeliveryFailedRef.current?.(entry.message);
      } catch (e) {
        debug.error({
          action: 'onMessageDeliveryFailed',
          channelName: resolvedChannelName,
          originalError: e instanceof Error ? e.message : String(e),
        });
      }
    },
    [resolvedChannelName]
  );

  // (Re)arm the acknowledgement timeout of a tracked message. When it fires
  // without an acknowledgement, the SAME message object is reposted (same
  // ID, so receivers deduplicate the retry) until `maxAckRetries` is
  // exhausted. A repost on a provably dead channel goes through the same
  // one-time automatic recovery as any other send.
  const scheduleAckRetry = useCallback(
    (id: string) => {
      const entry = pendingAcksRef.current.get(id);
      if (!entry) return;
      entry.timer = setTimeout(() => {
        entry.timer = null;
        if (pendingAcksRef.current.get(id) !== entry) return;
        if (entry.attempts >= maxAckRetries) {
          failAckEntry(
            id,
            new Error(`Message was not acknowledged by any tab after ${entry.attempts + 1} sends`)
          );
          return;
        }
        const channelCurrent = channel.current;
        if (!channelCurrent) {
          failAckEntry(id, new Error(downChannelError()));
          return;
        }
        entry.attempts += 1;
        try {
          channelCurrent.postMessage(entry.message);
          recoveryAttemptsRef.current = 0;
          debug.message.sent(entry.message);
          scheduleAckRetry(id);
        } catch (e) {
          const recovered =
            isChannelClosedError(e) &&
            attemptAutoRecoveryRef.current?.(channelCurrent, () => {
              channel.current?.postMessage(entry.message);
            });
          if (recovered) {
            scheduleAckRetry(id);
            return;
          }
          failAckEntry(id, e instanceof Error ? e : new Error('Failed to send message'));
        }
      }, ackTimeoutMs);
    },
    [ackTimeoutMs, maxAckRetries, failAckEntry]
  );

  // Track a message that was just handed to the channel until another tab
  // acknowledges it. The sendMessage promise of the send (when there is one)
  // moves here and settles with the acknowledgement outcome.
  const startAckTracking = useCallback(
    (
      message: BroadcastMessage,
      pending?: {
        resolve: (message: BroadcastMessage) => void;
        reject: (error: unknown) => void;
      }
    ) => {
      pendingAcksRef.current.set(message.id, { message, attempts: 0, timer: null, pending });
      scheduleAckRetry(message.id);
    },
    [scheduleAckRetry]
  );

  // Move every message of a batch that is ABOUT to be posted into
  // acknowledgement tracking. Tracking starts before posting: with
  // synchronous delivery an acknowledgement can already arrive during
  // postMessage, and an early acknowledgement must not be missed.
  const trackBatchForAck = useCallback(
    (batch: BroadcastMessage[]) => {
      for (const message of batch) {
        const pending = pendingSendsRef.current.get(message.id);
        pendingSendsRef.current.delete(message.id);
        startAckTracking(message, pending);
      }
    },
    [startAckTracking]
  );

  // The post of a tracked batch provably failed: drop the tracking again
  // and reject the sendMessage promises with the send failure. A failed
  // send is not an acknowledgement failure, so onMessageDeliveryFailed
  // does not fire here.
  const untrackFailedBatch = useCallback((batch: BroadcastMessage[], failure: unknown) => {
    for (const message of batch) {
      const entry = pendingAcksRef.current.get(message.id);
      if (!entry) continue;
      if (entry.timer) clearTimeout(entry.timer);
      pendingAcksRef.current.delete(message.id);
      entry.pending?.reject(failure);
    }
  }, []);

  // Cut every outstanding acknowledgement wait short: after a close no
  // acknowledgement can arrive, so a wait would only fail later on a dead
  // channel.
  const rejectPendingAcks = useCallback(
    (failure: Error) => {
      for (const id of [...pendingAcksRef.current.keys()]) {
        failAckEntry(id, failure);
      }
    },
    [failAckEntry]
  );

  const ping = useCallback(
    (timeoutMs: number = 300): Promise<string[]> => {
      if (isPingInProgress) {
        debug.ping.inProgress();
        return Promise.resolve([]);
      }

      if (!channel.current) {
        const error = downChannelError();
        debug.error({
          action: 'ping',
          channelName: resolvedChannelName,
          originalError: error,
        });
        setErrorMessage(error);
        return Promise.resolve([]);
      }

      // Set synchronously before returning the promise
      if (flushSyncFn) {
        flushSyncFn(() => setIsPingInProgress(true));
      } else {
        setIsPingInProgress(true);
      }
      const collector = new Set<string>();
      activeSourcesCollector.current = collector;

      const pingChannel = channel.current;
      try {
        pingChannel.postMessage(createMessage(internalTypes.PING, null, source));
        recoveryAttemptsRef.current = 0;
        setError(null);
      } catch (e) {
        const recovered =
          isChannelClosedError(e) &&
          attemptAutoRecoveryRef.current?.(pingChannel, () => {
            channel.current?.postMessage(createMessage(internalTypes.PING, null, source));
          });
        if (!recovered) {
          activeSourcesCollector.current = null;
          setIsPingInProgress(false);
          const error = 'Failed to send ping';
          debug.error({
            action: 'ping',
            channelName: resolvedChannelName,
            originalError: e instanceof Error ? e.message : String(e),
          });
          setErrorMessage(error);
          return Promise.resolve([]);
        }
      }

      return new Promise(resolve => {
        setTimeout(() => {
          setIsPingInProgress(false);
          if (activeSourcesCollector.current === collector) {
            activeSourcesCollector.current = null;
          }
          resolve(Array.from(collector));
        }, timeoutMs);
      });
    },
    [internalTypes.PING, source, setErrorMessage, isPingInProgress, resolvedChannelName]
  );

  // Send one message right now on `channelCurrent`. On a provable channel
  // close (InvalidStateError) one automatic recovery retry is attempted.
  // Reports through `error` exactly like before; also returns the outcome so
  // sendMessage can settle its promise. Payload errors (DataCloneError) never
  // trigger recovery.
  const sendImmediately = useCallback(
    (
      channelCurrent: BroadcastChannel,
      message: BroadcastMessage,
      messageType: string
    ): { sent: boolean; failure?: unknown } => {
      try {
        channelCurrent.postMessage(message);
        recoveryAttemptsRef.current = 0;
        setError(null);
        return { sent: true };
      } catch (e) {
        const recovered =
          isChannelClosedError(e) &&
          attemptAutoRecoveryRef.current?.(channelCurrent, () => {
            channel.current?.postMessage(message);
          });
        if (recovered) {
          return { sent: true };
        }
        const error = 'Failed to send message';
        debug.error({
          action: 'postMessage',
          channelName: resolvedChannelName,
          type: messageType,
          originalError: error,
        });
        setErrorMessage(error);
        batchingErrorRef.current = true;
        return { sent: false, failure: e };
      }
    },
    [resolvedChannelName, setErrorMessage]
  );

  // Start the shared batch timer if none is running. At fire time the whole
  // queued batch is posted once; every registered sendMessage promise settles
  // with that single outcome.
  const scheduleBatchFlush = useCallback(
    (channelCurrent: BroadcastChannel, messageType: string) => {
      if (batchingTimeoutRef.current) return;
      batchingTimeoutRef.current = setTimeout(() => {
        const batch = batchingMessagesRef.current;
        batchingMessagesRef.current = [];
        batchingTimeoutRef.current = null;
        if (batchingErrorRef.current) {
          settlePendingSends(batch, new Error('Failed to send message'));
          return;
        }
        if (acknowledgment) trackBatchForAck(batch);
        try {
          channelCurrent.postMessage(batch);
          recoveryAttemptsRef.current = 0;
          setError(null);
          if (!acknowledgment) settlePendingSends(batch);
        } catch (e) {
          const recovered =
            isChannelClosedError(e) &&
            attemptAutoRecoveryRef.current?.(channelCurrent, () => {
              channel.current?.postMessage(batch);
            });
          if (recovered) {
            if (!acknowledgment) settlePendingSends(batch);
            // Tracked messages stay tracked: the recovery retry reposted
            // them and their acknowledgement waits continue.
          } else {
            const error = 'Failed to send message';
            debug.error({
              action: 'postMessage',
              channelName: resolvedChannelName,
              type: messageType,
              originalError: error,
            });
            setErrorMessage(error);
            batchingErrorRef.current = true;
            if (acknowledgment) {
              untrackFailedBatch(batch, e);
            } else {
              settlePendingSends(batch, e);
            }
          }
        }
      }, batchingDelayMs);
    },
    [
      batchingDelayMs,
      resolvedChannelName,
      setErrorMessage,
      settlePendingSends,
      acknowledgment,
      trackBatchForAck,
      untrackFailedBatch,
    ]
  );

  const postMessage = useCallback(
    (messageType: string, messageContent: any, options: SendMessageOptions = {}) => {
      const channelCurrent = channel.current;
      if (!channelCurrent) {
        const error = downChannelError();
        debug.error({
          action: 'postMessage',
          channelName: resolvedChannelName,
          type: messageType,
          originalError: error,
        });
        setErrorMessage(error);
        return;
      }

      const message = createMessage(messageType, messageContent, source, options);
      // Only batch if batchingDelayMs > 0 and messageType is not excluded
      const shouldSendImmediately =
        !batchingDelayMs || batchingDelayMs < 0 || excludedBatchMessageTypes.includes(messageType);
      if (shouldSendImmediately) {
        // Track before posting: with synchronous delivery the
        // acknowledgement can already arrive during postMessage.
        if (acknowledgment) startAckTracking(message);
        const outcome = sendImmediately(channelCurrent, message, messageType);
        if (acknowledgment && !outcome.sent) {
          untrackFailedBatch(
            [message],
            outcome.failure instanceof Error ? outcome.failure : new Error('Failed to send message')
          );
        }
      } else {
        batchingMessagesRef.current.push(message);
        scheduleBatchFlush(channelCurrent, messageType);
      }
      debug.message.sent(message);
      setSentMessages(prev => [...prev, message]);
    },
    [
      source,
      setErrorMessage,
      batchingDelayMs,
      excludedBatchMessageTypes,
      sendImmediately,
      scheduleBatchFlush,
      acknowledgment,
      startAckTracking,
      untrackFailedBatch,
    ]
  );

  // Promise-returning send: resolves with the sent message once it was handed
  // to the channel (after batching and, on a provable close, one automatic
  // recovery retry); rejects when the message provably never left - an
  // unclonable payload (DataCloneError), a closed channel with recovery
  // unavailable or exhausted, or a failed flush on close/unmount. BroadcastChannel
  // has no delivery acknowledgement, so resolution never means another tab
  // received the message. Fire-and-forget callers should still attach a
  // catch handler: an unhandled rejection is the only signal a failed
  // awaited-less send produces beyond the `error` state.
  const sendMessage = useCallback(
    (
      messageType: string,
      messageContent: any,
      options: SendMessageOptions = {}
    ): Promise<BroadcastMessage> => {
      const channelCurrent = channel.current;
      if (!channelCurrent) {
        const error = downChannelError();
        debug.error({
          action: 'sendMessage',
          channelName: resolvedChannelName,
          type: messageType,
          originalError: error,
        });
        setErrorMessage(error);
        return Promise.reject(new Error(error));
      }

      const message = createMessage(messageType, messageContent, source, options);
      // Only batch if batchingDelayMs > 0 and messageType is not excluded
      const shouldSendImmediately =
        !batchingDelayMs || batchingDelayMs < 0 || excludedBatchMessageTypes.includes(messageType);
      let result: Promise<BroadcastMessage>;
      if (shouldSendImmediately) {
        if (acknowledgment) {
          // With acknowledgement enabled the promise settles with the
          // acknowledgement outcome, not with the handoff to the channel.
          // Track before posting: with synchronous delivery the
          // acknowledgement can already arrive during postMessage.
          result = new Promise<BroadcastMessage>((resolve, reject) => {
            startAckTracking(message, { resolve, reject });
          });
          const outcome = sendImmediately(channelCurrent, message, messageType);
          if (!outcome.sent) {
            untrackFailedBatch(
              [message],
              outcome.failure instanceof Error
                ? outcome.failure
                : new Error('Failed to send message')
            );
          }
        } else {
          const outcome = sendImmediately(channelCurrent, message, messageType);
          result = outcome.sent
            ? Promise.resolve(message)
            : Promise.reject(
                outcome.failure instanceof Error
                  ? outcome.failure
                  : new Error('Failed to send message')
              );
        }
      } else {
        result = new Promise<BroadcastMessage>((resolve, reject) => {
          pendingSendsRef.current.set(message.id, { resolve, reject });
        });
        batchingMessagesRef.current.push(message);
        scheduleBatchFlush(channelCurrent, messageType);
      }
      debug.message.sent(message);
      setSentMessages(prev => [...prev, message]);
      return result;
    },
    [
      source,
      setErrorMessage,
      batchingDelayMs,
      excludedBatchMessageTypes,
      sendImmediately,
      scheduleBatchFlush,
      acknowledgment,
      startAckTracking,
      untrackFailedBatch,
    ]
  );

  const clearReceivedMessages = useCallback((options: ClearReceivedMessagesOptions = {}) => {
    const ids = options.ids ?? [];
    const types = options.types ?? [];
    const sources = options.sources ?? [];
    const hasFilters = ids.length > 0 || types.length > 0 || sources.length > 0;

    if (hasFilters) {
      // A message is removed only when it matches EVERY provided filter;
      // an empty filter array matches everything (wildcard).
      const matches = (msg: BroadcastMessage): boolean =>
        (ids.length === 0 || ids.includes(msg.id)) &&
        (types.length === 0 || types.includes(msg.type)) &&
        (sources.length === 0 || sources.includes(msg.source));
      // Remember exactly which messages this tab cleared, so a later history
      // replay cannot resurrect them. A filtered clear must NOT move the
      // time barrier: messages this tab never cleared stay replayable.
      for (const msg of messagesRef.current) {
        if (matches(msg)) clearedMessageIds.current.add(msg.id);
      }
      setMessages(prev => prev.filter(msg => !matches(msg)));
    } else {
      debug.message.allReceivedCleared();
      setMessages([]);
      // Full clear: history replayed after this point must be newer, so
      // messages this tab cleared are not resurrected by another tab's copy.
      historyClearBarrier.current = Date.now();
      clearedMessageIds.current.clear();
    }
  }, []);

  const clearSentMessages = useCallback(
    (options: ClearSentMessagesOptions = {}) => {
      const { ids = [], types = [], sync = false } = options ?? {};
      setSentMessages(prev =>
        ids.length > 0 || types.length > 0
          ? prev.filter(msg => {
              // Only consider messages from the same sender
              if (msg.source !== source) return true;

              // Decide whether this message should be cleared:
              // - If the ids array is empty, treat as wildcard (match all ids)
              // - If the types array is empty, treat as wildcard (match all types)
              const idMatches = ids.length === 0 || ids.includes(msg.id);
              const typeMatches = types.length === 0 || types.includes(msg.type);

              // Remove when BOTH criteria match (wildcards included)
              return !(idMatches && typeMatches);
            })
          : []
      );
      if (ids.length === 0 && types.length === 0) {
        debug.message.allSentCleared();
      }
      if (sync) {
        channel.current?.postMessage(
          createMessage(
            internalTypes.CLEAR_SENT_MESSAGES,
            { ids: options.ids ?? [], types: options.types ?? [] },
            source
          )
        );
      }
    },
    [source, internalTypes.CLEAR_SENT_MESSAGES]
  );

  const getLatestMessage = useCallback(
    (options: GetLatestMessageOptions = {}) => {
      const { source, type } = options;

      for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i];
        const sourceMatches = !source || msg.source === source;
        const typeMatches = !type || msg.type === type;
        if (sourceMatches && typeMatches) {
          return msg;
        }
      }

      return null;
    },
    [messages]
  );

  const requestMessagesHistory = useCallback(
    (options: RequestMessagesHistoryOptions = {}) => {
      const channelCurrent = channel.current;
      if (!channelCurrent) {
        const error = downChannelError();
        debug.error({
          action: 'requestMessagesHistory',
          channelName: resolvedChannelName,
          originalError: error,
        });
        setErrorMessage(error);
        return;
      }

      const now = Date.now();
      for (const [id, pending] of pendingHistoryRequests.current.entries()) {
        if (now - pending.requestedAt >= MESSAGES_HISTORY_REQUEST_TTL_MS) {
          pendingHistoryRequests.current.delete(id);
        }
      }

      const requestId = `${source}-${now}-${generateRandomPart()}`;
      const limit = normalizeMessagesHistoryLimit(options.limit);
      pendingHistoryRequests.current.set(requestId, {
        requestedAt: now,
        limit,
        accepted: new Map(),
      });

      try {
        channelCurrent.postMessage(
          createMessage(
            internalTypes.REQUEST_MESSAGES_HISTORY,
            {
              requestId,
              types: options.types ?? [],
              limit,
            },
            source
          )
        );
      } catch (e) {
        pendingHistoryRequests.current.delete(requestId);
        const error = 'Failed to request messages history';
        debug.error({
          action: 'requestMessagesHistory',
          channelName: resolvedChannelName,
          originalError: e instanceof Error ? e.message : String(e),
        });
        setErrorMessage(error);
      }
    },
    [source, internalTypes.REQUEST_MESSAGES_HISTORY, resolvedChannelName, setErrorMessage]
  );

  const respondToHistoryRequest = useCallback(
    (requestId: string, types: unknown, limit: unknown) => {
      const channelCurrent = channel.current;
      if (!channelCurrent) return;

      const selected = selectMessagesForHistoryResponse(
        messagesRef.current,
        sentMessagesRef.current,
        { types, limit }
      );
      if (selected.length === 0) return;

      try {
        channelCurrent.postMessage(
          createMessage(
            internalTypes.MESSAGES_HISTORY_RESPONSE,
            { requestId, messages: selected },
            source
          )
        );
      } catch (e) {
        debug.error({
          action: 'respondToHistoryRequest',
          channelName: resolvedChannelName,
          originalError: e instanceof Error ? e.message : String(e),
        });
      }
    },
    [source, internalTypes.MESSAGES_HISTORY_RESPONSE, resolvedChannelName]
  );

  const handleMessage = useCallback(
    (event: MessageEvent) => {
      try {
        const message: BroadcastMessage = event.data;
        debug.message.received(message);

        if (!isValidMessage(message)) return;
        if (message.source === source) return;
        if (isValidInternalClearMessage(message)) {
          if (message.type === internalTypes.CLEAR_SENT_MESSAGES) {
            const { ids = [], types = [] } = (message as any).message || {};

            setMessages(prev => [
              ...prev.filter(msg => {
                // Only consider messages from the same sender
                if (msg.source !== message.source) return true;

                // Decide whether this message should be cleared:
                // - If the ids array is empty, treat as wildcard (match all ids)
                // - If the types array is empty, treat as wildcard (match all types)
                const idMatches = ids.length === 0 || ids.includes(msg.id);
                const typeMatches = types.length === 0 || types.includes(msg.type);

                return !(idMatches && typeMatches);
              }),
            ]);

            return;
          }
          if (message.type === internalTypes.PING) {
            channel.current?.postMessage(createMessage(internalTypes.PONG, null, source));
            return;
          }

          if (message.type === internalTypes.PONG) {
            const pongSource = message.source;
            const collector = activeSourcesCollector.current;

            if (collector && collector.has(pongSource) === false) {
              collector.add(pongSource);
            }

            return;
          }

          if (message.type === internalTypes.MESSAGE_ACK) {
            // Delivery acknowledgement (opt-in): the first acknowledgement
            // settles the wait - resolve the sendMessage promise of the
            // send, stop its retry timer and report it. Acknowledgements
            // addressed to another tab, unknown IDs (already settled or
            // never tracked) and later duplicates are ignored.
            const payload = (message as any).message || {};
            if (payload.ackTo !== source || !Array.isArray(payload.ids)) return;
            for (const id of payload.ids) {
              if (typeof id !== 'string') continue;
              const entry = pendingAcksRef.current.get(id);
              if (!entry) continue;
              if (entry.timer) clearTimeout(entry.timer);
              pendingAcksRef.current.delete(id);
              entry.pending?.resolve(entry.message);
              try {
                onMessageAcknowledgedRef.current?.(entry.message, message.source);
              } catch (e) {
                debug.error({
                  action: 'onMessageAcknowledged',
                  channelName: resolvedChannelName,
                  originalError: e instanceof Error ? e.message : String(e),
                });
              }
            }
            return;
          }

          if (message.type === internalTypes.REQUEST_MESSAGES_HISTORY) {
            const payload = (message as any).message || {};
            if (typeof payload.requestId !== 'string' || !payload.requestId) return;
            respondToHistoryRequest(payload.requestId, payload.types, payload.limit);
            return;
          }

          if (message.type === internalTypes.MESSAGES_HISTORY_RESPONSE) {
            const payload = (message as any).message || {};
            const requestId = payload.requestId;
            const historyMessages = payload.messages;
            const pending =
              typeof requestId === 'string'
                ? pendingHistoryRequests.current.get(requestId)
                : undefined;
            if (!pending) return;
            if (!Array.isArray(historyMessages)) return;

            const candidates = filterIncomingHistoryMessages(historyMessages, {
              source,
              registeredTypes: registeredTypesRef.current,
              isDuplicate: id => receivedMessageIds.current.has(id) && !pending.accepted.has(id),
              clearBarrier: historyClearBarrier.current,
              isClearedId: id => clearedMessageIds.current.has(id),
            });
            if (candidates.length === 0) return;

            // Deterministic newest-N union: merge the answer's candidates
            // with this request's retained set, then keep the newest `limit`
            // unique messages (timestamp, then ID). A later answer carrying
            // newer messages therefore REPLACES older replayed entries of
            // this request instead of being dropped by arrival order.
            const pool = new Map(pending.accepted);
            for (const candidate of candidates) {
              pool.set(candidate.id, candidate);
            }
            const ranked = [...pool.values()].sort(compareMessagesByTimestamp);
            const topN = ranked.slice(-pending.limit);

            const previousIds = new Set(pending.accepted.keys());
            const nextIds = new Set(topN.map(msg => msg.id));
            let changed = previousIds.size !== nextIds.size;
            if (!changed) {
              for (const id of previousIds) {
                if (!nextIds.has(id)) {
                  changed = true;
                  break;
                }
              }
            }
            if (!changed) return;

            // Update dedup bookkeeping: removed entries leave the map so a
            // later answer may re-offer them; added entries join it.
            const now = Date.now();
            for (const id of previousIds) {
              if (!nextIds.has(id)) {
                receivedMessageIds.current.delete(id);
              }
            }
            for (const id of nextIds) {
              if (!previousIds.has(id)) {
                receivedMessageIds.current.set(id, now);
              }
            }
            pending.accepted = new Map(topN.map(msg => [msg.id, msg]));

            setMessages(prev => {
              // Replace only THIS request's replayed entries; live messages
              // and entries from other requests are never touched.
              const base = prev.filter(msg => !previousIds.has(msg.id));
              const merged = mergeMessagesByTimestamp(base, topN);
              return keepLatestMessage ? [merged[merged.length - 1]] : merged;
            });
            // Display-only: onMessage is intentionally never fired for replay
            return;
          }
        }
        // Delivery acknowledgement (opt-in): confirm arrival to the sender
        // before this tab's own filtering below. Acknowledgement means
        // "a tab's hook received the message", never "it was processed" -
        // a message this tab filters out (registeredTypes, expiry) is still
        // acknowledged, and a retried duplicate is acknowledged again so the
        // sender stops resending. Internal protocol messages are never
        // acknowledged.
        if (acknowledgment && !isInternalType(message.type)) {
          try {
            channel.current?.postMessage(
              createMessage(
                internalTypes.MESSAGE_ACK,
                { ids: [message.id], ackTo: message.source },
                source
              )
            );
          } catch (e) {
            debug.error({
              action: 'acknowledgeMessage',
              channelName: resolvedChannelName,
              originalError: e instanceof Error ? e.message : String(e),
            });
          }
        }
        if (
          registeredTypesRef.current.length > 0 &&
          !registeredTypesRef.current.includes(message.type)
        ) {
          debug.message.ignored(message.type);
          return;
        }
        if (isMessageExpired(message)) {
          debug.message.expired(message.id);
          return;
        }

        const now = Date.now();
        const receivedAt = receivedMessageIds.current.get(message.id);
        if (receivedAt && now - receivedAt < deduplicationTTL) {
          debug.message.duplicate(message.id);
          return;
        }

        receivedMessageIds.current.set(message.id, now);
        setMessages(prev => (keepLatestMessage ? [message] : [...prev, message]));

        try {
          const cb = onMessageRef.current;
          if (typeof cb === 'function') {
            cb(message);
          } else if (cb) {
            cb[message.type]?.(message);
          }
        } catch (e) {
          debug.error({
            action: 'onMessage',
            channelName: resolvedChannelName,
            originalError: e instanceof Error ? e.message : String(e),
          });
        }
      } catch (e) {
        const error = 'Error processing broadcast message';
        debug.error({
          action: 'handleMessage',
          channelName: resolvedChannelName,
          originalError: error,
        });
        setErrorMessage(error);
      }
    },
    [
      source,
      keepLatestMessage,
      setErrorMessage,
      internalTypes,
      deduplicationTTL,
      respondToHistoryRequest,
      acknowledgment,
      resolvedChannelName,
    ]
  );

  const flushPendingBatch = useCallback(
    (bc: BroadcastChannel) => {
      if (batchingTimeoutRef.current) {
        clearTimeout(batchingTimeoutRef.current);
        batchingTimeoutRef.current = null;
      }
      const pending = batchingMessagesRef.current;
      batchingMessagesRef.current = [];
      if (pending.length > 0 && !batchingErrorRef.current) {
        if (acknowledgment) trackBatchForAck(pending);
        try {
          bc.postMessage(pending);
          if (!acknowledgment) settlePendingSends(pending);
        } catch (e) {
          debug.error({
            action: 'flushPendingBatch',
            channelName: bc.name,
            originalError: e instanceof Error ? e.message : String(e),
          });
          if (acknowledgment) {
            untrackFailedBatch(pending, e);
          } else {
            settlePendingSends(pending, e);
          }
        }
      } else if (pending.length > 0) {
        // A previous failed send poisoned the batch: these messages are
        // dropped, so their sendMessage promises must reject, not hang.
        settlePendingSends(pending, new Error('Failed to send message'));
      }
      batchingErrorRef.current = false;
    },
    [settlePendingSends, acknowledgment, trackBatchForAck, untrackFailedBatch]
  );

  const closeChannel = useCallback(() => {
    const bc = channel.current;
    if (bc && typeof bc.close === 'function') {
      flushPendingBatch(bc);
      // After a close no acknowledgement can arrive, so cut every
      // outstanding acknowledgement wait short instead of letting it fail
      // later on the dead channel.
      rejectPendingAcks(new Error(CHANNEL_CLOSED_ERROR));
      if (channelListenerRef.current) {
        bc.removeEventListener('message', channelListenerRef.current);
      }
      if (channelErrorListenerRef.current) {
        bc.removeEventListener('messageerror', channelErrorListenerRef.current);
      }
      bc.close();
      debug.channel.closed(resolvedChannelName);
      channel.current = null;
      channelListenerRef.current = null;
      channelErrorListenerRef.current = null;
    }
  }, [flushPendingBatch, rejectPendingAcks, resolvedChannelName]);

  const openChannel = useCallback((): BroadcastChannel | null => {
    let bc: BroadcastChannel;
    try {
      bc = new BroadcastChannel(resolvedChannelName);
    } catch (e) {
      const error = 'Failed to create BroadcastChannel';
      debug.error({
        action: 'useBroadcastChannel',
        channelName: resolvedChannelName,
        originalError: e instanceof Error ? e : String(e),
      });
      setErrorMessage(error);
      return null;
    }
    const listener = (event: MessageEvent) => {
      // event.data may be a single message or an array of messages (batch)
      if (Array.isArray(event.data)) {
        event.data.forEach((message: BroadcastMessage) => {
          handleMessage({ data: message } as MessageEvent<BroadcastMessage>);
        });
      } else {
        handleMessage(event);
      }
    };
    const errorListener = () => {
      // messageerror means an incoming payload failed to deserialize.
      // It is reported, never treated as a disconnection.
      debug.error({
        action: 'messageerror',
        channelName: resolvedChannelName,
        originalError: 'Failed to deserialize an incoming message',
      });
      setErrorMessage('Failed to read an incoming message');
    };
    bc.addEventListener('message', listener);
    bc.addEventListener('messageerror', errorListener);
    channel.current = bc;
    channelListenerRef.current = listener;
    channelErrorListenerRef.current = errorListener;
    debug.channel.created(resolvedChannelName);
    return bc;
  }, [resolvedChannelName, handleMessage, setErrorMessage]);

  // InvalidStateError is the only provable closure signal: the held channel
  // object was closed (spec: postMessage throws it only on a closed channel).
  // A null ref with a working constructor means the channel was closed or
  // dropped, not that the browser lacks support - say so honestly.
  const downChannelError = (): string =>
    typeof BroadcastChannel === 'undefined' ? CHANNEL_NOT_SUPPORTED_ERROR : CHANNEL_CLOSED_ERROR;

  const isChannelClosedError = (e: unknown): boolean =>
    typeof e === 'object' && e !== null && (e as { name?: string }).name === 'InvalidStateError';

  // Automatic recovery fires only on that proof, never on payload errors or
  // silence. The failed send provably never left this channel, so retrying it
  // once on the fresh channel cannot duplicate delivery. Bounded by
  // maxRecoveryAttempts consecutive failed recoveries; explicit closeChannel() and
  // unmount never reach this path. Missed messages are never replayed.
  // Drop a provably-closed channel object (InvalidStateError evidence):
  // detach listeners and release the ref without flushing into the dead
  // transport. After the drop an explicit reconnect() can start fresh.
  const dropDeadChannel = useCallback((dead: BroadcastChannel) => {
    if (channel.current !== dead) return;
    if (channelListenerRef.current) {
      dead.removeEventListener('message', channelListenerRef.current);
    }
    if (channelErrorListenerRef.current) {
      dead.removeEventListener('messageerror', channelErrorListenerRef.current);
    }
    channel.current = null;
    channelListenerRef.current = null;
    channelErrorListenerRef.current = null;
  }, []);

  const attemptAutoRecovery = useCallback(
    (failedChannel: BroadcastChannel, retry: () => void): boolean => {
      if (recovery !== 'auto') return false;
      if (channel.current !== failedChannel) return false;
      if (recoveryAttemptsRef.current >= maxRecoveryAttempts) {
        dropDeadChannel(failedChannel);
        return false;
      }
      recoveryAttemptsRef.current += 1;
      dropDeadChannel(failedChannel);
      if (openChannel() === null) return false;
      try {
        retry();
        // The fresh channel provably works (this send just left it), so the
        // consecutive-failure streak is over.
        recoveryAttemptsRef.current = 0;
        setError(null);
      } catch (e) {
        debug.error({
          action: 'autoRecoveryRetry',
          channelName: resolvedChannelName,
          originalError: e instanceof Error ? e.message : String(e),
        });
        return false;
      }
      try {
        onChannelRecoveredRef.current?.();
      } catch (e) {
        debug.error({
          action: 'onChannelRecovered',
          channelName: resolvedChannelName,
          originalError: e instanceof Error ? e.message : String(e),
        });
      }
      return true;
    },
    [recovery, maxRecoveryAttempts, openChannel, resolvedChannelName, dropDeadChannel]
  );
  attemptAutoRecoveryRef.current = attemptAutoRecovery;

  // Explicit transport recovery only: never called automatically. A working
  // connection is never replaced, and a deliberate closeChannel() stays
  // closed until the app asks. Source identity and message logs are kept;
  // nothing is resent or replayed.
  const reconnect = useCallback((): boolean => {
    if (channel.current) return false;
    if (typeof BroadcastChannel === 'undefined') {
      setErrorMessage(CHANNEL_NOT_SUPPORTED_ERROR);
      return false;
    }
    if (openChannel() === null) return false;
    setError(null);
    return true;
  }, [openChannel, setErrorMessage]);

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') {
      const error = CHANNEL_NOT_SUPPORTED_ERROR;
      debug.error({
        action: 'useBroadcastChannel',
        channelName: resolvedChannelName,
        originalError: error,
      });
      setErrorMessage(error);
      return;
    }

    // Reuse a channel that is already open (e.g. after an explicit
    // reconnect()); this effect's cleanup owns it from here on.
    const bc = channel.current ?? openChannel();
    if (!bc) return;

    return () => {
      // Close whatever connection is current at cleanup time. A cleanup runs
      // before the next effect body, so it can never close a newer channel.
      const current = channel.current;
      if (!current) return;
      if (channelListenerRef.current) {
        current.removeEventListener('message', channelListenerRef.current);
      }
      if (channelErrorListenerRef.current) {
        current.removeEventListener('messageerror', channelErrorListenerRef.current);
      }
      // Flush while this connection is still open. A later effect may create
      // a different channel, so never carry this queue into it.
      flushPendingBatch(current);
      rejectPendingAcks(new Error(CHANNEL_CLOSED_ERROR));
      current.close();
      debug.channel.closed(resolvedChannelName);
      channel.current = null;
      channelListenerRef.current = null;
      channelErrorListenerRef.current = null;
    };
  }, [resolvedChannelName, openChannel, setErrorMessage, flushPendingBatch, rejectPendingAcks]);

  useEffect(() => {
    if (cleaningInterval <= 0) return;

    const interval = setInterval(() => {
      debouncedCleanup();
    }, cleaningInterval);

    return () => {
      clearInterval(interval);
      // Cancel any pending debounced cleanup on unmount or option change
      debouncedCleanup.cancel?.();
    };
  }, [cleaningInterval, debouncedCleanup]);

  useEffect(() => {
    const interval = setInterval(() => {
      const now = Date.now();
      for (const [key, timestamp] of receivedMessageIds.current.entries()) {
        if (now - timestamp >= deduplicationTTL) {
          receivedMessageIds.current.delete(key);
        }
      }
    }, 60 * 1000);

    return () => clearInterval(interval);
  }, [deduplicationTTL]);

  return {
    channelName: resolvedChannelName,
    messages,
    sentMessages,
    isPingInProgress,
    ping,
    postMessage,
    sendMessage,
    clearReceivedMessages,
    clearSentMessages,
    getLatestMessage,
    requestMessagesHistory,
    error,
    closeChannel,
    reconnect,
  } as unknown as BroadcastActions<TMap>;
};

export default useBroadcastChannel;
