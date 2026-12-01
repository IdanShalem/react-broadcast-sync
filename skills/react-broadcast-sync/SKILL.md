---
name: react-broadcast-sync
description: Use when adding cross-tab messaging or state sync to a React app with the react-broadcast-sync package (useBroadcastChannel, BroadcastProvider, useSyncedState, useTabPresence). Covers syncing state between tabs, giving late-opened tabs the current state, listing which tabs are open, and common mistakes.
---

# react-broadcast-sync

Cross-tab messaging for React over the browser `BroadcastChannel` API. Version 2.x. Same origin only.

## What it is and is not

- `messages` is an event log of what OTHER tabs sent. It is not current state.
- A tab never receives its own messages.
- Messages are not replayed. A tab opened later sees only messages sent after it opened.
- Deduplication is by message ID, not content.
- `useBroadcastChannel` does not replicate state automatically. `useSyncedState` (2.2.0+) requests and shares one current value per key on a separate protocol channel.
- `useTabPresence` (2.8.0+) keeps a live list of open tabs with heartbeats on its own protocol channel. A silent tab is only probably gone, never proven closed.
- The package collects no telemetry; the `telemetry` option is a deprecated no-op. Do not add it.

## Install

```bash
npm install react-broadcast-sync
```

## Recipe 1: sync a piece of state between tabs

Update local state, then send one message from the same handler. Apply incoming messages with `onMessage`.

```tsx
import { useState } from 'react';
import { useBroadcastChannel } from 'react-broadcast-sync';

function Dashboard() {
  const [filters, setFilters] = useState({ status: 'all' });

  const { postMessage } = useBroadcastChannel('dashboard', {
    onMessage: {
      'filters-update': msg => setFilters(msg.message),
    },
  });

  const updateFilters = (next: typeof filters) => {
    setFilters(next);
    postMessage('filters-update', next);
  };

  return <FilterBar value={filters} onChange={updateFilters} />;
}
```

Do NOT call `postMessage` from a `useEffect` that watches state which incoming messages also set. Tabs re-broadcast what they receive and ping-pong forever.

## Recipe 2: give a late-opened tab the current state

Because there is no replay, a new tab must ask and an existing tab must answer. This complete counter component starts at zero if nobody answers. Open it in two tabs on the same origin, increment in one, then open another tab to see it request the current value.

```tsx
import { useEffect, useRef, useState } from 'react';
import { useBroadcastChannel } from 'react-broadcast-sync';

// Keep this list stable so postMessage stays stable across renders.
const immediateMessageTypes = ['count-update', 'state-request'];

export default function Counter() {
  const [count, setCount] = useState(0);
  const countRef = useRef(count);

  const applyCount = (next: number) => {
    countRef.current = next;
    setCount(next);
  };

  const { postMessage } = useBroadcastChannel('counter', {
    excludedBatchMessageTypes: immediateMessageTypes,
    onMessage: {
      'count-update': msg => applyCount(msg.message),
      'state-request': () => postMessage('count-update', countRef.current),
    },
  });

  useEffect(() => {
    postMessage('state-request', null);
  }, [postMessage]);

  const increment = () => {
    const next = countRef.current + 1;
    applyCount(next);
    postMessage('count-update', next);
  };

  return (
    <button type="button" onClick={increment}>
      Count: {count}
    </button>
  );
}
```

The ref holds the latest applied value for replies and successive clicks, including before React renders again. Updates and requests are sent immediately in this demo. Incoming updates only apply state; they do not re-broadcast it.

**Consistency boundary:** this is an absolute-value demo for sequential edits, not an atomic multi-tab counter. Two tabs can both increment the same old value and overwrite each other's changes. The simple, unversioned request/response also has no stale-response or multi-responder handling: a delayed reply can overwrite a newer local edit, and several tabs can answer with different values. The last value received by each tab is applied; global ordering or convergence is not guaranteed. When that matters, design an application protocol with a `requestId`, a targeted reply (receiver checks the intended target), and revision/conflict rules. For atomic increments, use an authority that serializes operations or a suitable conflict-safe counter protocol; the hook does not provide one.

In development, React StrictMode re-runs mount effects, so two initialization requests and duplicate replies are expected. They are not a bug or a re-broadcast loop. In this example, applying the same count again is harmless, but duplicate initialization does not solve the consistency limits above.

## Recipe 3: latest value only

`keepLatestMessage: true` keeps ONE slot across all types. A later message of any type replaces the earlier one. It does not replay to late tabs. For latest-per-type, use separate channels or `namespace`, or read with `getLatestMessage({ type })` without `keepLatestMessage`.

## Recipe 4: stable sourceName

Leave `sourceName` unset unless you need a stable name. A unique one is generated per tab. If you set it:

- It must be unique per tab. A tab ignores messages whose `source` equals its own `sourceName`, so two tabs with the same name never hear each other.
- Do not build it inline (for example `crypto.randomUUID()` in the options). It would change every render. Create it once with `useRef` or `useState`.

## Recipe 5: several topics

Use one channel per topic (or `namespace`) so each listener only gets its own messages. `registeredTypes` limits accepted message types.

## Common mistakes

- Treating `messages` as state. Use `useState` plus `onMessage`.
- Sending from `useEffect` on synced state (loop, see Recipe 1).
- Expecting a new tab to get past messages (see Recipe 2).
- Using the same `sourceName` in every tab.
- `cleanupDebounceMs` larger than `cleaningInterval`, which can stop expired messages from being removed.
- Expecting cross-origin delivery. `BroadcastChannel` is same origin only.
- Passing the deprecated `telemetry` option.

## Typed channels (2.5.0+)

Optional generic for compile-time message names and payloads. Declare one map per channel in a shared module and pass it to `useBroadcastChannel<T>`, `BroadcastProvider<T>` and `useBroadcastProvider<T>()`:

```ts
type CartEvents = {
  'cart:add': { productId: string; quantity: number };
  'cart:clear': undefined;
};

const { postMessage } = useBroadcastChannel<CartEvents>('cart');
postMessage('cart:add', { productId: 'p1', quantity: 2 }); // checked
postMessage('cart:clear'); // undefined payload: second argument optional
```

`onMessage` keys, `registeredTypes`, the `types` filters and `getLatestMessage({ type })` are checked against the map. Types only: no runtime validation, no wire-format change. Omitting the generic keeps the loose `string` / `any` behavior.

## Tab presence (2.8.0+)

Use `useTabPresence(channel, { namespace, heartbeatMs, staleAfterMs, sourceName })` for "which tabs are open right now". Returns `{ tabs, count, error }`: `tabs` lists this tab first (`self: true`), then peers sorted by source name, each `{ source, lastSeen, stale, self }`; `count` includes this tab. Each tab announces itself on mount and every `heartbeatMs` (default 5000) and says goodbye on unmount and `pagehide`. A peer turns `stale` after roughly two missed heartbeats and is dropped after `staleAfterMs` (default 15000, must exceed `heartbeatMs`). A crashed or browser-frozen tab sends no goodbye and background tabs throttle timers, so a missing heartbeat is a hint, not proof the tab closed; keep the defaults generous. Presence packets never reach `onMessage` or the `messages` log. No leader election, no cross-device presence, and no authentication: any tab can claim any source name. This API requires 2.8.0 or later.

## More

Full docs: https://github.com/IdanShalem/react-broadcast-sync#readme

## Current-state hook (2.2.0+)

Use `useSyncedState(channel, key, initialValue, { namespace, syncWindowMs, validate })` for a current value. Returns `[value, setter, status]`; setter returns boolean send success and supports functional updates. Failed validation/clone/send leaves local value unchanged. `status.sync()` resolves to `received`, `no-peer`, `send-failed`, `cancelled` or `unavailable`; no-peer is not authoritative absence. Initial value is only a fallback. Requests gather greatest logical clock/source version; received values are not rebroadcast. Not atomic concurrent updates, persistence, history or a security boundary. Validate application payloads, keep server authority. Channel/key/namespace changes reset this identity; changing only sync-window/validator/recovery options does not reset it. Since 2.6.0 the state channel recovers like the message hook: `recovery: 'auto'` (default) recreates a provably closed channel (InvalidStateError on send), retries that send once and resyncs so peers converge; bounded by `maxRecoveryAttempts` (default 3), `'manual'` opts out, `onRecovered` observes a successful recovery, and `status.reconnect()` explicitly recreates the channel after a creation failure or exhausted recovery and resyncs (no-op while open, never automatic). Unmount never auto-recovers; silent stalls stay undetectable. Check installed version: this API requires 2.2.0 or later, and the recovery options require 2.6.0 or later.

## Await channel handoff (2.7.0+)

Use `sendMessage` when the caller needs to know whether a message was handed to
its channel. Keep `postMessage` for the existing fire-and-forget API.

```tsx
const { sendMessage } = useBroadcastChannel('dashboard');

async function notifyFiltersChanged(next: { status: string }) {
  try {
    const sent = await sendMessage('filters-update', next);
    console.log('Handed to channel:', sent.id);
  } catch (error) {
    console.error('Could not hand message to channel:', error);
  }
}
```

- Resolves with the sent `BroadcastMessage` after channel handoff, including a
  pending batch flush. It is not an acknowledgement that another tab received or
  applied the message. There may be no other tabs.
- Rejects when handoff fails, such as an unclonable payload or an unavailable
  channel. Handle the rejection even when not awaiting the call.
- Closing the channel or unmounting first flushes pending messages. A successful
  flush resolves their promises, while a failed flush rejects them.
- Typed channel maps apply to `sendMessage` just as they do to `postMessage`.
  This API requires 2.7.0 or later.
