import { isPresencePacket, PresencePacket, PRESENCE_PROTOCOL } from './presenceProtocol';
import { generateSourceName } from './messageUtils';

/** Internal session transport prototype, not exported from the package root. */
interface PresenceTransport {
  postMessage(packet: unknown): void;
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  close(): void;
}

export interface PresenceViewEntry {
  source: string;
  lastSeen: number;
  stale: boolean;
  self: boolean;
}

/** Resolved presence timings; the hook validates them before creating a session. */
export interface PresenceSessionOptions {
  sourceName?: string;
  heartbeatMs: number;
  staleAfterMs: number;
}

/**
 * Owns one presence connection and its timers; call dispose before replacing
 * its channel. The view republishes only when it actually changes.
 *
 * Absence of heartbeats is a hint, not proof a tab is closed: a crashed or
 * browser-frozen tab sends no goodbye, and background tabs throttle timers.
 */
export const createPresenceSession = (
  createTransport: () => PresenceTransport,
  onChange: (tabs: PresenceViewEntry[]) => void,
  onError: (error: unknown) => void,
  options: PresenceSessionOptions
) => {
  const { heartbeatMs, staleAfterMs } = options;
  const source = options.sourceName ?? generateSourceName();
  // A peer is stale after roughly two missed heartbeats, dropped after
  // staleAfterMs. With staleAfterMs <= 2 * heartbeatMs there is no stale phase.
  const staleThresholdMs = Math.min(2 * heartbeatMs, staleAfterMs);
  const sweepMs = Math.max(50, Math.min(1000, Math.floor(staleAfterMs / 4)));
  const peers = new Map<string, number>();
  let disposed = false;
  let transport: PresenceTransport | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let sweepTimer: ReturnType<typeof setInterval> | null = null;
  let selfLastSeen = Date.now();
  let lastSignature = '';

  const view = (): PresenceViewEntry[] => {
    const now = Date.now();
    const entries: PresenceViewEntry[] = [
      { source, lastSeen: selfLastSeen, stale: false, self: true },
    ];
    const sorted = [...peers.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    for (const [peerSource, lastSeen] of sorted) {
      entries.push({
        source: peerSource,
        lastSeen,
        stale: now - lastSeen > staleThresholdMs,
        self: false,
      });
    }
    return entries;
  };

  const publish = (force = false) => {
    if (disposed) return;
    const entries = view();
    const signature = JSON.stringify(entries);
    if (!force && signature === lastSignature) return;
    lastSignature = signature;
    onChange(entries);
  };

  const send = (packet: PresencePacket): boolean => {
    const current = transport;
    if (!current) return false;
    try {
      current.postMessage(packet);
      return true;
    } catch (error) {
      onError(error);
      return false;
    }
  };

  const beat = () => {
    selfLastSeen = Date.now();
    send({ protocol: PRESENCE_PROTOCOL, type: 'beat', source });
    publish();
  };

  const receive = (event: MessageEvent) => {
    if (disposed) return;
    if (!isPresencePacket(event.data)) return;
    const packet = event.data;
    // A tab that shares this tab's source name is indistinguishable from this
    // tab; its packets cannot be tracked separately.
    if (packet.source === source) return;
    if (packet.type === 'leave') {
      if (peers.delete(packet.source)) publish();
      return;
    }
    peers.set(packet.source, Date.now());
    publish();
    // A hello asks every open tab to announce itself, so the new tab learns
    // who is around without waiting a full heartbeat interval.
    if (packet.type === 'hello') send({ protocol: PRESENCE_PROTOCOL, type: 'beat', source });
  };

  const sweep = () => {
    const now = Date.now();
    for (const [peerSource, lastSeen] of peers) {
      if (now - lastSeen > staleAfterMs) peers.delete(peerSource);
    }
    // A peer crossing the stale threshold changes the view too; publish
    // decides by signature whether anything actually changed.
    publish();
  };

  const openTransport = (): PresenceTransport | null => {
    try {
      const opened = createTransport();
      opened.addEventListener('message', receive);
      transport = opened;
      return opened;
    } catch (error) {
      onError(error);
      return null;
    }
  };

  if (openTransport()) {
    heartbeatTimer = setInterval(beat, heartbeatMs);
    sweepTimer = setInterval(sweep, sweepMs);
    send({ protocol: PRESENCE_PROTOCOL, type: 'hello', source });
    publish(true);
  }

  return {
    /** This tab's identity on the presence channel. */
    getSource: () => source,
    /** True when no transport is held (creation failure). */
    isDown(): boolean {
      return transport === null;
    },
    /**
     * Stops heartbeats and closes the transport. With the default goodbye the
     * tab announces its departure first; a silent disposal leaves peers to
     * drop it after staleAfterMs, exactly like a crash.
     */
    dispose(goodbye = true): void {
      if (disposed) return;
      disposed = true;
      if (heartbeatTimer !== null) clearInterval(heartbeatTimer);
      if (sweepTimer !== null) clearInterval(sweepTimer);
      const current = transport;
      transport = null;
      if (current) {
        if (goodbye) {
          try {
            current.postMessage({ protocol: PRESENCE_PROTOCOL, type: 'leave', source });
          } catch {
            // A dead transport cannot announce the departure; peers drop this
            // tab after staleAfterMs.
          }
        }
        current.removeEventListener('message', receive);
        current.close();
      }
    },
  };
};
