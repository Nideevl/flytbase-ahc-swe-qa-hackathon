import type { DeviceInfo } from '@cockpit/protocol';
import { useEffect, useState } from 'react';
import { useTelemetryStore } from '../store/telemetry.store';
import { deviceRowTestId } from '../testids';
import { formatTelemetryFreshness } from '../utils/telemetryFreshness';
import { useIncidentStore } from '../store/incidentStore';

/** One row per drone, with its dock folded in: this is what an operator thinks of as "a site". */
export function DeviceList() {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const devices = useTelemetryStore((s) => s.devices);
  const selected = useTelemetryStore((s) => s.selectedDeviceId);
  const select = useTelemetryStore((s) => s.select);
  const panTo = useTelemetryStore((s) => s.panTo);
  const data = useTelemetryStore((s) => s.data);
  const docks = new Map<string, DeviceInfo>(devices.filter((d) => d.type === 'dock').map((d) => [d.id, d]));
  const drones = devices.filter((d) => d.type === 'drone');
  const setFollowCommander = useIncidentStore((s) => s.setFollowCommander);
  const isResponderRoute = /^\/incident\/[^/]+$/.test(window.location.pathname);

  return (
    <section className="panel">
      <h2>Devices</h2>
      <ul className="device-list">
        {drones.map((drone) => {
          const dock = drone.dockId ? docks.get(drone.dockId) : undefined;
          const dd = data[drone.id];
          const dockData = dock ? data[dock.id] : undefined;
          const flight = dd?.flight_status?.flight_status;
          const dockStatus = dockData?.dock?.status;
          const freshnessLabel = dd?.freshness
            ? formatTelemetryFreshness(dd.freshness, dd.lastTelemetryAt ?? null, now)
            : 'OFFLINE';
          return (
            <li
              key={drone.id}
              data-testid={deviceRowTestId(drone.id)}
              className={`device-row ${selected === drone.id ? 'selected' : ''}`}
              onClick={() => {
                if (isResponderRoute) setFollowCommander(false);
                select(drone.id);
                panTo(drone.id);
              }}
            >
              <div className="device-main">
                <span className="device-name">{drone.name}</span>
                {dock && <span className="device-sub">{dock.name}</span>}
              </div>
              <div className="device-pills">
                <span className={`pill pill-freshness-${dd?.freshness ?? 'offline'}`}>{freshnessLabel}</span>
                {dock && <span className={`pill pill-${dockStatus ?? 'unknown'}`}>dock {dockStatus ?? '—'}</span>}
                <span className={`pill pill-${flight ?? 'unknown'}`}>{flight ?? '—'}</span>
              </div>
            </li>
          );
        })}
        {drones.length === 0 && <li className="muted">No drones yet — add one from the control dashboard</li>}
      </ul>
    </section>
  );
}
