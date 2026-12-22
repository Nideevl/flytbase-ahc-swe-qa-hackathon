import type { TelemetryFreshness } from '@cockpit/protocol';

export const TELEMETRY_STALE_AFTER_MS = 2000;
export const TELEMETRY_FROZEN_AFTER_MS = 5000;
export const TELEMETRY_RECONNECT_GRACE_MS = 10_000;

export function computeTelemetryFreshness(
  lastPacketAt: number | null,
  socketConnected: boolean,
  nowMs: number,
  reconnectGraceMs = TELEMETRY_RECONNECT_GRACE_MS,
): TelemetryFreshness {
  if (!socketConnected) {
    if (lastPacketAt === null) return 'offline';
    const disconnectedAge = Math.max(0, nowMs - lastPacketAt);
    return disconnectedAge <= reconnectGraceMs ? 'reconnecting' : 'offline';
  }
  if (lastPacketAt === null) return 'offline';

  const age = Math.max(0, nowMs - lastPacketAt);
  if (age < TELEMETRY_STALE_AFTER_MS) return 'live';
  if (age <= TELEMETRY_FROZEN_AFTER_MS) return 'stale';
  return 'frozen';
}

export function formatTelemetryFreshness(
  freshness: TelemetryFreshness,
  lastPacketAt: number | null,
  nowMs: number,
): string {
  if (freshness === 'reconnecting') return 'RECONNECTING';
  if (freshness === 'offline') return 'OFFLINE';
  if (lastPacketAt === null) return 'OFFLINE';

  const ageSeconds = Math.max(0, Math.floor((nowMs - lastPacketAt) / 1000));
  if (freshness === 'live') return 'LIVE';
  if (freshness === 'stale') return `STALE · ${ageSeconds}s ago`;
  return `FROZEN · ${ageSeconds}s ago`;
}
