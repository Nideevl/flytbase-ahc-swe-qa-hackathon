import { Suspense, lazy, useEffect } from 'react';
import { DEVICES_TOPIC } from '@cockpit/protocol';
import type { DeviceInfo } from '@cockpit/protocol';
import { apiFetch } from '../api/client';
import { config } from '../config';
import { useDeviceSubscriptions } from '../hooks/useDeviceSubscriptions';
import { useTelemetryStore } from '../store/telemetry.store';
import { AlertToasts } from '../components/AlertToasts';
import { DeviceList } from '../components/DeviceList';
import { SocketBadge } from '../components/SocketBadge';
import { TelemetryPanel } from '../components/TelemetryPanel';
import { VideoTile } from '../components/VideoTile';
import { IncidentPanel } from '../components/IncidentPanel';
import { INCIDENT_EVENTS } from '@cockpit/protocol';
import { socketClient } from '../socket/socket-client';
import { useIncidentStore } from '../store/incidentStore';

const CesiumMap = lazy(() => import('../components/CesiumMap').then((m) => ({ default: m.CesiumMap })));

export function CockpitPage() {
  const devices = useTelemetryStore((s) => s.devices);
  const setDevices = useTelemetryStore((s) => s.setDevices);
  const selectedDeviceId = useTelemetryStore((s) => s.selectedDeviceId);
  const setSocketConnected = useTelemetryStore((s) => s.setSocketConnected);
  const refreshFreshness = useTelemetryStore((s) => s.refreshFreshness);
  const routeToken = window.location.pathname.match(/^\/incident\/([^/]+)$/)?.[1];

  useEffect(() => {
    let cancelled = false;
    const poll = async () => {
      try {
        const bugs = await apiFetch<{ maskStaleTelemetry: boolean }>('/api/debug/bugs');
        if (!cancelled) useTelemetryStore.getState().setMaskStaleTelemetry(bugs.maskStaleTelemetry);
      } catch {
        if (!cancelled) useTelemetryStore.getState().setMaskStaleTelemetry(false);
      }
    };
    void poll();
    const timer = window.setInterval(poll, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    socketClient.connect(config.apiUrl, config.orgId);
    const removeStatus = socketClient.onStatus((status) => {
      setSocketConnected(status === 'connected');
    });
    setSocketConnected(socketClient.status === 'connected');
    const freshnessTimer = window.setInterval(() => refreshFreshness(), 1000);
    const unsubscribe = socketClient.subscribe(DEVICES_TOPIC, (payload) => {
      if (Array.isArray(payload)) setDevices(payload as DeviceInfo[]);
    });
    apiFetch<{ devices: DeviceInfo[] }>('/api/devices')
      .then((res) => {
        if (useTelemetryStore.getState().devices.length === 0) setDevices(res.devices);
      })
      .catch(() => undefined);
    return () => {
      window.clearInterval(freshnessTimer);
      removeStatus();
      unsubscribe();
      socketClient.disconnect();
    };
  }, [setDevices]);

  useEffect(() => {
    const incidentState = useIncidentStore.getState();
    const snapshot = incidentState.snapshot;
    if (!snapshot || snapshot.incident.status?.toLowerCase() !== 'active') return;
    if (!incidentState.currentParticipantId) return;
    const participant = snapshot.incident.participants.find(
      (item) => item.id === incidentState.currentParticipantId,
    );
    if (participant?.role !== 'commander') return;
    socketClient.emit(INCIDENT_EVENTS.FOCUS_SET, {
      incidentId: snapshot.incident.id,
      participantId: participant.id,
      droneId: selectedDeviceId?.startsWith('drone-') ? selectedDeviceId : null,
      commanderToken: incidentState.commanderToken ?? sessionStorage.getItem(`incident:commander:${incidentState.inviteToken}`),
    });
  }, [selectedDeviceId]);

  useDeviceSubscriptions(devices, config.orgId);

  return (
    <div className="cockpit">
      <header className="cockpit-top">
        <div className="brand">FlytBase Cockpit</div>
        <div className="top-right">
          <SocketBadge />
          <a className="dashboard-link" href={`${config.apiUrl}/dashboard`} target="_blank" rel="noreferrer">
            Control panel →
          </a>
        </div>
      </header>
      <aside className="cockpit-left">
        <IncidentPanel routeToken={routeToken} />
        <DeviceList />
        <TelemetryPanel />
      </aside>
      <main className="cockpit-map">
        <Suspense fallback={<div className="map-loading">Loading map…</div>}>
          <CesiumMap />
        </Suspense>
        <VideoTile />
      </main>
      <AlertToasts />
    </div>
  );
}
