/** Internal wire format of useTabPresence. Not exported from the package root. */
export const PRESENCE_PROTOCOL = 1;

export type PresencePacket =
  | { protocol: typeof PRESENCE_PROTOCOL; type: 'hello'; source: string }
  | { protocol: typeof PRESENCE_PROTOCOL; type: 'beat'; source: string }
  | { protocol: typeof PRESENCE_PROTOCOL; type: 'leave'; source: string };

/** Payload shape only; this neither authenticates peers nor proves a silent tab is gone. */
export const isPresencePacket = (value: unknown): value is PresencePacket => {
  if (!value || typeof value !== 'object') return false;
  const p = value as Partial<PresencePacket>;
  return (
    p.protocol === PRESENCE_PROTOCOL &&
    (p.type === 'hello' || p.type === 'beat' || p.type === 'leave') &&
    typeof p.source === 'string' &&
    p.source.length > 0
  );
};
