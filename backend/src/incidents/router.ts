import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import type { StartIncidentRequest } from '@cockpit/protocol';
import type { Server } from 'socket.io';
import { IncidentStore } from './store.js';
import { INCIDENT_EVENTS } from '@cockpit/protocol';
import type { BugStore } from '../control/bugs.js';

export function incidentsRouter(store: IncidentStore, io: Server, bugs?: BugStore): Router {
  const r = Router();

  r.post('/', (req, res) => {
    const body = (req.body ?? {}) as Partial<StartIncidentRequest>;
    const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : 'Untitled Incident';
    const commanderId = typeof body.commanderId === 'string' && body.commanderId
      ? body.commanderId
      : randomUUID();
    const commanderName = typeof body.commanderName === 'string' && body.commanderName.trim()
      ? body.commanderName.trim()
      : 'Commander';
    const actionId = typeof body.actionId === 'string' && body.actionId ? body.actionId : randomUUID();
    const { record, commanderToken } = store.create({ actionId, name, commanderId, commanderName });
    res.status(201).json({
      incident: record.incident,
      commanderToken,
      inviteUrl: `/join/${record.inviteToken}`,
    });
  });

  r.get('/:token', (req, res) => {
    const record = store.getByInviteToken(req.params.token);
    if (!record) return res.status(404).json({ error: 'incident not found' });
    return res.json(store.snapshot(record, Boolean(record.incident.status === 'ended' && bugs?.get().omitAuditNotes)));
  });

  r.post('/:token/end', (req, res) => {
    const record = store.getByInviteToken(req.params.token);
    if (!record) return res.status(404).json({ error: 'incident not found' });

    const body = (req.body ?? {}) as { commanderToken?: unknown; actionId?: unknown };
    const headerToken = req.get('x-commander-token');
    const commanderToken = typeof body.commanderToken === 'string'
      ? body.commanderToken
      : headerToken;
    if (!commanderToken || commanderToken !== record.commanderToken) {
      return res.status(403).json({ error: 'commander authorization required' });
    }
    if (record.incident.status === 'ended') {
      return res.json(store.snapshot(record, Boolean(bugs?.get().omitAuditNotes)));
    }

    const endedAt = Date.now();
    store.setIncidentEnded(record, endedAt);
    store.replace(record);
    const commander = record.incident.participants.find((participant) => participant.id === record.incident.commanderId);
    const actionId = typeof body.actionId === 'string' && body.actionId ? body.actionId : randomUUID();
    const appended = store.appendEvent(record, {
      id: actionId,
      type: 'incident.ended',
      authorId: record.incident.commanderId,
      authorName: commander?.name ?? 'Commander',
      payload: { endedAt },
      timestamp: endedAt,
    });
    const snapshot = store.snapshot(record, Boolean(bugs?.get().omitAuditNotes));
    io.of('/').to(record.incident.id).emit(INCIDENT_EVENTS.SNAPSHOT, snapshot);
    io.of('/').to(record.incident.id).emit(INCIDENT_EVENTS.EVENT, appended.event);
    return res.json(snapshot);
  });

  return r;
}
