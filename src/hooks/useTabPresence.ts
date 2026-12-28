import { useEffect, useRef, useState } from 'react';
import {
  createPresenceSession,
  PresenceSessionOptions,
  PresenceViewEntry,
} from '../utils/presenceSession';
import { generateSourceName } from '../utils/messageUtils';

export interface TabPresenceOptions {
  /** Channel namespace for isolation (default: '') */
  namespace?: string;

  /**
   * Interval between this tab's heartbeats in milliseconds (default: 5000).
   * Background tabs throttle timers, so keep this generous.
   */
  heartbeatMs?: number;

  /**
   * Drop a tab with no heartbeat for this long in milliseconds (default:
   * 15000). Must be greater than heartbeatMs; a tab is shown as stale after
   * roughly two missed heartbeats.
   */
  staleAfterMs?: number;

  /**
   * Custom identity for this tab on the presence channel (default: a
   * generated `tab-xxxxxxxx` name, stable for the mounted component). Two
   * tabs sharing a source name cannot tell each other apart.
   */
  sourceName?: string;
}

export type TabPresenceEntry = PresenceViewEntry;

export interface TabPresenceResult {
  /** Open tabs on the channel: this tab first (`self: true`), then peers by source name. */
  tabs: TabPresenceEntry[];

  /** tabs.length, including this tab. */
  count: number;

  /** Current error state */
  error: string | null;
}

/**
 * Live list of the tabs currently open on a channel, built on heartbeats.
 *
 * Each tab announces itself on mount and every `heartbeatMs`, and says
 * goodbye on unmount and `pagehide`. A tab that stops beating is shown as
 * stale (after roughly two missed heartbeats) and dropped after
 * `staleAfterMs`. A crashed or browser-frozen tab sends no goodbye, so
 * absence of heartbeats is only a hint, not proof the tab is closed.
 *
 * The hook opens its own reserved protocol channel; presence packets never
 * reach `onMessage` or the `messages` log of `useBroadcastChannel`. The raw
 * transport name is reserved and is not a public API.
 */
export const useTabPresence = (
  channel: string,
  options: TabPresenceOptions = {}
): TabPresenceResult => {
  const namespace = options.namespace ?? '';
  const heartbeatMs = options.heartbeatMs ?? 5000;
  const staleAfterMs = options.staleAfterMs ?? 15000;
  const identity = JSON.stringify([channel, namespace, options.sourceName ?? null]);
  // One identity per mounted component, stable across StrictMode remounts and
  // option-only rerenders; an explicit sourceName participates in `identity`.
  const generatedSource = useRef<string | null>(null);
  if (generatedSource.current === null) generatedSource.current = generateSourceName();
  const source = options.sourceName ?? generatedSource.current;

  const [view, setView] = useState<{
    identity: string;
    tabs: PresenceViewEntry[];
    error: string | null;
  }>({ identity, tabs: [], error: null });

  useEffect(() => {
    let alive = true;
    setView({ identity, tabs: [], error: null });
    const reportError = (error: unknown) => {
      if (alive)
        setView(current => ({
          ...current,
          error: error instanceof Error ? error.message : String(error),
        }));
    };
    const valid =
      Boolean(channel) &&
      Number.isFinite(heartbeatMs) &&
      heartbeatMs > 0 &&
      Number.isFinite(staleAfterMs) &&
      staleAfterMs > heartbeatMs;
    if (!valid) {
      reportError(new Error('Invalid presence channel, heartbeatMs or staleAfterMs'));
      return () => {
        alive = false;
      };
    }
    if (typeof BroadcastChannel === 'undefined') {
      reportError(new Error('BroadcastChannel is unavailable'));
      return () => {
        alive = false;
      };
    }
    const sessionOptions: PresenceSessionOptions = {
      heartbeatMs,
      staleAfterMs,
      sourceName: source,
    };
    const startSession = () =>
      createPresenceSession(
        () =>
          new BroadcastChannel(
            `react-broadcast-sync:presence:v1:${JSON.stringify([channel, namespace])}`
          ),
        tabs => {
          if (alive) setView(current => ({ ...current, identity, tabs }));
        },
        reportError,
        sessionOptions
      );
    let session = startSession();
    const onPageHide = () => session.dispose();
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted || !alive) return;
      session.dispose();
      setView({ identity, tabs: [], error: null });
      session = startSession();
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', onPageHide);
      window.addEventListener('pageshow', onPageShow);
    }
    return () => {
      alive = false;
      if (typeof window !== 'undefined') {
        window.removeEventListener('pagehide', onPageHide);
        window.removeEventListener('pageshow', onPageShow);
      }
      session.dispose();
    };
  }, [channel, namespace, heartbeatMs, staleAfterMs, identity, source]);

  const active = view.identity === identity;
  const tabs = active ? view.tabs : [];
  return { tabs, count: tabs.length, error: active ? view.error : null };
};
