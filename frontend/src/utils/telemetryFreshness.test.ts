import { describe, expect, it } from 'vitest';
import {
  computeTelemetryFreshness,
  formatTelemetryFreshness,
} from './telemetryFreshness';

describe('computeTelemetryFreshness', () => {
  it('uses exact stale and frozen thresholds', () => {
    expect(computeTelemetryFreshness(8000, true, 9999)).toBe('live');
    expect(computeTelemetryFreshness(8000, true, 10000)).toBe('stale');
    expect(computeTelemetryFreshness(8000, true, 10001)).toBe('stale');
    expect(computeTelemetryFreshness(8000, true, 12000)).toBe('stale');
    expect(computeTelemetryFreshness(8000, true, 13000)).toBe('stale');
    expect(computeTelemetryFreshness(8000, true, 13001)).toBe('frozen');
  });

  it('handles disconnected and never-received telemetry', () => {
    expect(computeTelemetryFreshness(9000, false, 10000)).toBe('reconnecting');
    expect(computeTelemetryFreshness(9000, false, 19001)).toBe('offline');
    expect(computeTelemetryFreshness(null, false, 10000)).toBe('offline');
    expect(computeTelemetryFreshness(null, true, 10000)).toBe('offline');
  });

  it('formats labels and ages', () => {
    expect(formatTelemetryFreshness('live', 9900, 10000)).toBe('LIVE');
    expect(formatTelemetryFreshness('stale', 7000, 10000)).toBe('STALE · 3s ago');
    expect(formatTelemetryFreshness('frozen', 2000, 10000)).toBe('FROZEN · 8s ago');
    expect(formatTelemetryFreshness('reconnecting', 9000, 10000)).toBe('RECONNECTING');
    expect(formatTelemetryFreshness('offline', null, 10000)).toBe('OFFLINE');
  });
});
