import { useEffect, useMemo, useRef, useState } from 'react';
import type { IncidentEvent, IncidentSnapshot } from '@cockpit/protocol';
import { INCIDENT_EVENTS } from '@cockpit/protocol';
import { apiFetch } from '../api/client';
import { config } from '../config';
import { socketClient } from '../socket/socket-client';
import { useIncidentStore } from '../store/incidentStore';
import { useTelemetryStore } from '../store/telemetry.store';
import { formatTelemetryFreshness } from '../utils/telemetryFreshness';

interface IncidentPanelProps {
  routeToken?: string;
  onStarted?: () => void;
}

function formatElapsed(createdAt: number, endedAt?: number): string {
  const elapsed = Math.max(0, (endedAt ?? Date.now()) - createdAt);
  const totalSeconds = Math.floor(elapsed / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [hours, minutes, seconds].map((value) => String(value).padStart(2, '0')).join(':');
}

function formatTimelineEvent(event: IncidentEvent): string {
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  switch (event.type) {
    case 'incident.started':
      return `${event.authorName} started the incident`;
    case 'participant.joined':
      return `${event.authorName} joined`;
    case 'participant.left':
      return `${event.authorName} left`;
    case 'participant.renamed':
      return `${event.authorName} renamed a participant`;
    case 'incident.ended':
      return `${event.authorName} ended the incident`;
    case 'note.added':
      return `${event.authorName}: "${String(payload.text ?? '')}"`;
    case 'pin.added': {
      const category = String(payload.category ?? 'poi');
      const label = payload.label ? ` "${String(payload.label)}"` : '';
      return `${event.authorName} dropped ${category.charAt(0).toUpperCase()}${category.slice(1)} pin${label}`;
    }
    case 'pin.removed':
      return `${event.authorName} removed a map pin`;
    default:
      return `${event.authorName}: ${event.type}`;
  }
}

export function IncidentPanel({ routeToken }: IncidentPanelProps) {
  const snapshot = useIncidentStore((s) => s.snapshot);
  const inviteToken = useIncidentStore((s) => s.inviteToken);
  const commanderToken = useIncidentStore((s) => s.commanderToken);
  const currentParticipantId = useIncidentStore((s) => s.currentParticipantId);
  const setSnapshot = useIncidentStore((s) => s.setSnapshot);
  const appendEvent = useIncidentStore((s) => s.appendEvent);
  const setInviteToken = useIncidentStore((s) => s.setInviteToken);
  const setCommanderToken = useIncidentStore((s) => s.setCommanderToken);
  const setCurrentParticipantId = useIncidentStore((s) => s.setCurrentParticipantId);
  const pinMode = useIncidentStore((s) => s.pinMode);
  const pinCategory = useIncidentStore((s) => s.pinCategory);
  const pinLabel = useIncidentStore((s) => s.pinLabel);
  const setPinMode = useIncidentStore((s) => s.setPinMode);
  const setPinCategory = useIncidentStore((s) => s.setPinCategory);
  const setPinLabel = useIncidentStore((s) => s.setPinLabel);
  const followCommander = useIncidentStore((s) => s.followCommander);
  const setFollowCommander = useIncidentStore((s) => s.setFollowCommander);
  const selectedDeviceId = useTelemetryStore((s) => s.selectedDeviceId);
  const devices = useTelemetryStore((s) => s.devices);
  const telemetryData = useTelemetryStore((s) => s.data);
  const [rename, setRename] = useState('');
  const [note, setNote] = useState('');
  const [now, setNow] = useState(Date.now());
  const [error, setError] = useState('');
  const timelineRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!routeToken || !followCommander) return;
    const focusedDroneId = useIncidentStore.getState().snapshot?.focusedDroneId;
    if (focusedDroneId) {
      useTelemetryStore.getState().select(focusedDroneId);
      useTelemetryStore.getState().panTo(focusedDroneId);
    }
  }, [routeToken, followCommander, snapshot?.focusedDroneId]);

  useEffect(() => {
    let cancelled = false;
    const removeSnapshot = socketClient.on(INCIDENT_EVENTS.SNAPSHOT, (payload) => {
      if (!cancelled) setSnapshot(payload as IncidentSnapshot);
    });
    const removeEvent = socketClient.on(INCIDENT_EVENTS.EVENT, (payload) => {
      if (!cancelled) appendEvent(payload as IncidentEvent);
    });
    const removeError = socketClient.on('incident:error', (payload) => {
      if (!cancelled) setError((payload as { error?: string }).error ?? 'Incident error');
    });
    return () => {
      cancelled = true;
      removeSnapshot();
      removeEvent();
      removeError();
    };
  }, [appendEvent, setSnapshot]);

  useEffect(() => {
    if (routeToken) return;
    const rejoinCommander = () => {
      const active = useIncidentStore.getState();
      const currentSnapshot = active.snapshot;
      if (!currentSnapshot || currentSnapshot.incident.status?.toLowerCase() !== 'active') return;
      if (!active.currentParticipantId || !active.commanderToken || !active.inviteToken) return;
      socketClient.emit(INCIDENT_EVENTS.JOIN, {
        actionId: sessionStorage.getItem(`incident:join:${active.inviteToken}`) ?? crypto.randomUUID(),
        incidentId: currentSnapshot.incident.id,
        participantId: active.currentParticipantId,
        participantName: 'Commander',
        inviteToken: active.inviteToken,
        commanderToken: active.commanderToken,
      });
    };
    rejoinCommander();
    const removeStatus = socketClient.onStatus((status) => {
      if (status === 'connected') rejoinCommander();
    });
    return removeStatus;
  }, [routeToken, snapshot?.incident.id, snapshot?.incident.status]);

  useEffect(() => {
    if (!routeToken) return;
    let cancelled = false;
    let joinActionId = sessionStorage.getItem(`incident:join:${routeToken}`);
    if (!joinActionId) {
      joinActionId = crypto.randomUUID();
      sessionStorage.setItem(`incident:join:${routeToken}`, joinActionId);
    }
    const participantIdKey = `incident:participant:${routeToken}`;
    let participantId = sessionStorage.getItem(participantIdKey);
    if (!participantId) {
      participantId = crypto.randomUUID();
      sessionStorage.setItem(participantIdKey, participantId);
    }

    const joinAfterConnect = () => {
      const incidentId = useIncidentStore.getState().snapshot?.incident.id;
      if (!incidentId) return;
      setCurrentParticipantId(participantId);
      socketClient.emit(INCIDENT_EVENTS.JOIN, {
        actionId: joinActionId,
        incidentId,
        participantId,
        participantName: '',
        inviteToken: routeToken,
      });
    };

    setInviteToken(routeToken);
    const savedCommanderToken = sessionStorage.getItem(`incident:commander:${routeToken}`);
    if (savedCommanderToken) setCommanderToken(savedCommanderToken);
    apiFetch<IncidentSnapshot>(`/api/incidents/${routeToken}`)
      .then((loaded) => {
        if (cancelled) return;
        setSnapshot(loaded);
        joinAfterConnect();
      })
      .catch((e: Error) => setError(e.message));

    const removeStatus = socketClient.onStatus((status) => {
      if (status === 'connected') joinAfterConnect();
    });

    return () => {
      cancelled = true;
      removeStatus();
      const active = useIncidentStore.getState();
      if (active.snapshot?.incident.status === 'active' && active.currentParticipantId) {
        socketClient.emit(INCIDENT_EVENTS.LEAVE, {
          actionId: crypto.randomUUID(),
          incidentId: active.snapshot.incident.id,
          participantId: active.currentParticipantId,
        });
      }
    };
  }, [routeToken, appendEvent, setCurrentParticipantId, setInviteToken, setSnapshot]);

  const orderedEvents = useMemo(
    () => snapshot ? [...snapshot.events].sort((a, b) => a.seq - b.seq) : [],
    [snapshot],
  );

  useEffect(() => {
    if (timelineRef.current) {
      timelineRef.current.scrollTop = timelineRef.current.scrollHeight;
    }
  }, [orderedEvents]);

  const startIncident = async () => {
    setError('');
    try {
      const created = await apiFetch<{
        incident: IncidentSnapshot['incident'];
        commanderToken: string;
        inviteUrl: string;
      }>('/api/incidents', {
        method: 'POST',
        body: {
          actionId: crypto.randomUUID(),
          name: 'Live Incident',
          commanderId: crypto.randomUUID(),
          commanderName: 'Commander',
        },
      });
      const token = created.inviteUrl.split('/').pop();
      if (!token) throw new Error('invite token missing');
      setInviteToken(token);
      setCommanderToken(created.commanderToken);
      sessionStorage.setItem(`incident:commander:${token}`, created.commanderToken);
      setCurrentParticipantId(created.incident.commanderId);
      setSnapshot({ incident: created.incident, pins: [], focusedDroneId: null, events: [{
        id: 'incident.started',
        seq: 1,
        timestamp: created.incident.createdAt,
        type: 'incident.started',
        authorId: created.incident.commanderId,
        authorName: 'Commander',
        payload: { name: created.incident.name },
      }] });
      socketClient.emit(INCIDENT_EVENTS.JOIN, {
        actionId: crypto.randomUUID(),
        incidentId: created.incident.id,
        participantId: created.incident.commanderId,
        participantName: 'Commander',
        inviteToken: token,
        commanderToken: created.commanderToken,
      });
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const endIncident = async () => {
    if (!snapshot || !inviteToken) return;
    setError('');
    try {
      const ended = await apiFetch<IncidentSnapshot>(`/api/incidents/${inviteToken}/end`, {
        method: 'POST',
        body: {
          actionId: crypto.randomUUID(),
          commanderToken: commanderToken ?? sessionStorage.getItem(`incident:commander:${inviteToken}`),
        },
      });
      setSnapshot(ended);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const renameParticipant = () => {
    if (!snapshot || !currentParticipantId || !rename.trim()) return;
    socketClient.emit(INCIDENT_EVENTS.RENAME, {
      actionId: crypto.randomUUID(),
      incidentId: snapshot.incident.id,
      participantId: currentParticipantId,
      name: rename.trim(),
    });
    setRename('');
  };

  const sendNote = () => {
    if (!snapshot || !currentParticipantId || !note.trim()) return;
    socketClient.emit(INCIDENT_EVENTS.NOTE_ADD, {
      actionId: crypto.randomUUID(),
      incidentId: snapshot.incident.id,
      participantId: currentParticipantId,
      text: note.trim(),
    });
    setNote('');
  };

  const removePin = (pinId: string) => {
    if (!snapshot || !currentParticipantId) return;
    socketClient.emit(INCIDENT_EVENTS.PIN_REMOVE, {
      actionId: crypto.randomUUID(),
      incidentId: snapshot.incident.id,
      participantId: currentParticipantId,
      pinId,
    });
  };

  if (!snapshot) {
    if (routeToken) return (
      <aside className="incident-panel panel">
        <div className="incident-panel-header"><h2>Incident Room</h2></div>
        {error ? <div className="incident-error">{error}</div> : <div className="muted">Joining incident…</div>}
      </aside>
    );
    return (
      <aside className="incident-start panel">
        <button className="btn btn-primary incident-start-button" onClick={startIncident}>Start Incident</button>
        {error && <div className="incident-error">{error}</div>}
      </aside>
    );
  }

  const incident = snapshot.incident;
  const ended = incident.status === 'ended';
  const selectedDevice = devices.find((device) => device.id === selectedDeviceId);
  const selectedDroneId = selectedDevice?.type === 'drone'
    ? selectedDevice.id
    : selectedDevice?.droneId;
  const selectedDroneData = selectedDroneId ? telemetryData[selectedDroneId] : undefined;
  const freshness = selectedDroneData?.freshness ?? 'offline';
  const freshnessLabel = formatTelemetryFreshness(
    freshness,
    selectedDroneData?.lastTelemetryAt ?? null,
    now,
  );
  const inviteUrl = `${window.location.origin}/incident/${inviteToken ?? ''}`;
  const activeParticipants = incident.participants.filter((participant) => !participant.leftAt);
  const disconnectedParticipants = incident.participants.filter((participant) => participant.leftAt);

  return (
    <aside className="incident-panel panel">
      {ended && <div className="readonly-banner">Read-Only Incident Record</div>}
      <div className="incident-panel-header">
        <h2>Incident Room</h2>
        <div className="incident-header-pills">
          <span className={`pill telemetry-freshness-${freshness}`}>{freshnessLabel}</span>
          <span className={`incident-status incident-status-${incident.status}`}>
            {incident.status.toUpperCase()}
          </span>
        </div>
      </div>
      <div className="incident-name">{incident.name}</div>
      {freshness === 'stale' && <div className="telemetry-inline-warning">Telemetry delayed</div>}
      {freshness === 'frozen' && <div className="telemetry-inline-warning">Telemetry frozen — last known values</div>}
      {freshness === 'reconnecting' && <div className="telemetry-status-banner telemetry-status-reconnecting">Reconnecting — telemetry paused</div>}
      {freshness === 'offline' && <div className="telemetry-status-banner telemetry-status-offline">Offline — telemetry unavailable</div>}
      <div className="incident-elapsed">
        <span>Elapsed</span>
        <strong>{formatElapsed(incident.createdAt, incident.endedAt)}</strong>
      </div>
      {inviteToken && (
        <button
          className="invite-link"
          title="Copy invite link"
          onClick={() => navigator.clipboard?.writeText(inviteUrl)}
        >
          <span>Invite</span>
          <code>{inviteUrl}</code>
          <span>Copy</span>
        </button>
      )}

      {!ended && routeToken && (
        <div className="follow-commander">
          <label>
            <input
              type="checkbox"
              checked={followCommander}
              onChange={(event) => {
                const enabled = event.target.checked;
                setFollowCommander(enabled);
                if (enabled && snapshot.focusedDroneId) {
                  useTelemetryStore.getState().select(snapshot.focusedDroneId);
                  useTelemetryStore.getState().panTo(snapshot.focusedDroneId);
                }
              }}
            />
            Follow Commander
          </label>
          <span>Commander viewing: {snapshot.focusedDroneId ? `Drone ${snapshot.focusedDroneId.replace(/^drone-/, '')}` : 'None'}</span>
        </div>
      )}

      {!ended && routeToken && (
        <div className="rename-row">
          <input
            aria-label="Display name"
            value={rename}
            placeholder="Display name"
            onChange={(event) => setRename(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') renameParticipant();
            }}
          />
          <button className="btn-small btn-ghost" onClick={renameParticipant}>Rename</button>
        </div>
      )}

      <div className="participant-section">
        <h3>Active</h3>
        {activeParticipants.map((participant) => (
          <div className="participant-row" key={participant.id}>
            <span className="participant-dot" />
            <span>{participant.name}</span>
            {participant.role === 'commander' && <span className="pill">Commander</span>}
          </div>
        ))}
      </div>
      {disconnectedParticipants.length > 0 && (
        <div className="participant-section">
          <h3>Disconnected</h3>
          {disconnectedParticipants.map((participant) => (
            <div className="participant-row participant-disconnected" key={participant.id}>
              <span className="participant-dot" />
              <span>{participant.name}</span>
            </div>
          ))}
        </div>
      )}

      {!ended && (
        <div className="pin-controls">
          <button
            className={`btn btn-small ${pinMode ? 'btn-primary' : 'btn-ghost'}`}
            onClick={() => setPinMode(!pinMode)}
          >
            {pinMode ? 'Cancel Pin' : 'Drop Pin'}
          </button>
          {pinMode && (
            <>
              <select
                aria-label="Pin category"
                value={pinCategory}
                onChange={(event) => setPinCategory(event.target.value as 'hazard' | 'target' | 'poi')}
              >
                <option value="hazard">Hazard</option>
                <option value="target">Target</option>
                <option value="poi">POI</option>
              </select>
              <input
                aria-label="Pin label"
                value={pinLabel}
                placeholder="Optional label"
                maxLength={80}
                onChange={(event) => setPinLabel(event.target.value)}
              />
            </>
          )}
        </div>
      )}

      {(snapshot.pins ?? []).length > 0 && (
        <div className="pin-list">
          <h3>Map pins</h3>
          {(snapshot.pins ?? []).map((pin) => (
            <div className="pin-row" key={pin.id}>
              <span className={`pin-category pin-category-${pin.category}`} />
              <span className="pin-label">{pin.label}</span>
              {!ended && (
                <button
                  className="pin-delete"
                  aria-label={`Delete ${pin.label}`}
                  onClick={() => removePin(pin.id)}
                >
                  ×
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {!ended && commanderToken && (
        <button className="btn btn-danger end-incident" onClick={endIncident}>End Incident</button>
      )}

      <div className="timeline-section">
        <h3>Timeline &amp; Notes</h3>
        <div className="timeline-list" ref={timelineRef}>
          {orderedEvents.map((event) => (
            <div className="timeline-row" key={event.id}>
              <time>{new Date(event.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time>
              <span>{formatTimelineEvent(event)}</span>
            </div>
          ))}
        </div>
        {!ended && (
          <div className="note-input-row">
            <input
              aria-label="Add incident note"
              value={note}
              placeholder="Add incident note…"
              maxLength={300}
              onChange={(event) => setNote(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') sendNote();
              }}
            />
            <button className="btn-small btn-ghost" onClick={sendNote}>Send</button>
          </div>
        )}
      </div>
      {error && <div className="incident-error">{error}</div>}
    </aside>
  );
}
