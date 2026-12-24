import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { randomUUID } from 'node:crypto';
import { CLIENT_EVENTS, INCIDENT_EVENTS, SIM_EVENTS } from '@cockpit/protocol';
import type {
  Command,
  CommandAck,
  IncidentEvent,
  JoinIncidentRequest,
  LeaveIncidentRequest,
  Participant,
  PublishMessage,
  RenameParticipantRequest,
  AddIncidentPinRequest,
  RemoveIncidentPinRequest,
  SetIncidentFocusRequest,
  AddIncidentNoteRequest,
} from '@cockpit/protocol';
import type { RetainedStore } from './retained.js';
import type { FaultController } from '../control/faults.js';
import type { IncidentStore, StoredIncident } from '../incidents/store.js';
import type { BugStore } from '../control/bugs.js';

export interface SocketDeps {
  simSharedSecret: string;
  corsOrigin: string[];
  retained: RetainedStore;
  incidentStore: IncidentStore;
  bugs: BugStore;
  onCommand: (cmd: Command) => Promise<CommandAck>;
  onSimStatus: (connected: boolean) => void;
  /** Set after construction so the controller can kick sockets through the hub. */
  faults?: () => FaultController | undefined;
}

export interface SocketHub {
  io: Server;
  publish: (msg: PublishMessage) => void;
  kickClients: () => void;
  kickSimulator: () => void;
}

export function attachSocket(httpServer: HttpServer, deps: SocketDeps): SocketHub {
  const origin = deps.corsOrigin.includes('*') ? '*' : deps.corsOrigin;
  const io = new Server(httpServer, { cors: { origin } });
  const incidentSnapshot = (record: StoredIncident) =>
    deps.incidentStore.snapshot(
      record,
      record.incident.status === 'ended' && deps.bugs.get().omitAuditNotes,
    );

  const faults = () => deps.faults?.();

  const publish = (msg: PublishMessage) => {
    const f = faults();
    if (f?.shouldDrop(msg.topic)) return;
    if (!msg.topic.endsWith('/alerts')) deps.retained.set(msg.topic, msg.payload);
    const emit = () => io.of('/').to(msg.topic).emit(msg.topic, msg.payload);
    const delay = f?.delayFor() ?? 0;
    if (delay > 0) setTimeout(emit, delay);
    else emit();
  };

  io.of('/').use((_socket, next) => {
    if (faults()?.socketRefused()) return next(new Error('unavailable'));
    next();
  });

  io.of('/').on('connection', (socket) => {
    const incidentMembership = new Map<string, { incidentId: string; participantId: string }>();

    const emitIncidentError = (message: string) => {
      socket.emit('incident:error', { error: message });
    };

    socket.on(INCIDENT_EVENTS.JOIN, (body: Partial<JoinIncidentRequest>) => {
      if (!body || typeof body.inviteToken !== 'string' || typeof body.incidentId !== 'string') {
        return emitIncidentError('invalid incident join request');
      }
      const record = deps.incidentStore.getByInviteToken(body.inviteToken);
      if (!record || record.incident.id !== body.incidentId) {
        return emitIncidentError('invalid incident invite');
      }
      if (record.incident.status !== 'active') {
        return emitIncidentError('incident is ended');
      }
      if (
        typeof body.participantId === 'string' &&
        body.participantId === record.incident.commanderId &&
        body.commanderToken !== record.commanderToken
      ) {
        return emitIncidentError('commander authorization required');
      }

      const actionId = typeof body.actionId === 'string' && body.actionId ? body.actionId : randomUUID();
      const existing = record.events.find((event) => event.id === actionId);
      let participant: Participant | undefined;
      let reuseExistingParticipant = false;
      const forceDuplicateJoin =
        deps.bugs.get().duplicateJoin &&
        typeof body.participantId === 'string' &&
        body.participantId !== record.incident.commanderId;
      if (!forceDuplicateJoin && existing?.type === 'participant.joined') {
        const payload = existing.payload as { participantId?: unknown };
        participant = record.incident.participants.find((item) =>
          item.id === payload.participantId,
        );
        reuseExistingParticipant = Boolean(participant);
      }

      if (!forceDuplicateJoin && !participant && typeof body.participantId === 'string' && body.participantId) {
        participant = record.incident.participants.find((item) => item.id === body.participantId);
        reuseExistingParticipant = Boolean(participant);
        if (participant?.leftAt !== undefined) {
          participant = { ...participant, leftAt: undefined };
          deps.incidentStore.updateParticipant(record, participant);
          deps.incidentStore.replace(record);
        }
      }

      if (!participant) {
        const requestedId = forceDuplicateJoin
          ? randomUUID()
          : typeof body.participantId === 'string' && body.participantId
            ? body.participantId
            : randomUUID();
        participant = {
          id: requestedId,
          name: typeof body.participantName === 'string' && body.participantName.trim()
            ? body.participantName.trim()
            : `Responder ${record.incident.participants.filter((item) => item.role === 'participant').length + 1}`,
          role: 'participant',
          joinedAt: Date.now(),
        };
        deps.incidentStore.addParticipant(record, participant);
        deps.incidentStore.replace(record);
      }

      const room = record.incident.id;
      socket.join(room);
      incidentMembership.set(socket.id, { incidentId: room, participantId: participant.id });
      socket.emit(INCIDENT_EVENTS.SNAPSHOT, incidentSnapshot(record));

      if (!reuseExistingParticipant) {
        const appended = deps.incidentStore.appendEvent(record, {
          id: actionId,
          type: 'participant.joined',
          authorId: participant.id,
          authorName: participant.name,
          payload: { participantId: participant.id, name: participant.name },
        });
        if (appended.appended) {
          io.of('/').to(room).emit(INCIDENT_EVENTS.EVENT, appended.event);
          io.of('/').to(room).emit(INCIDENT_EVENTS.SNAPSHOT, incidentSnapshot(record));
        }
      }
    });

    socket.on(INCIDENT_EVENTS.FOCUS_SET, (body: Partial<SetIncidentFocusRequest>) => {
      if (!body || typeof body.incidentId !== 'string' || typeof body.participantId !== 'string') {
        return emitIncidentError('invalid incident focus request');
      }
      const record = deps.incidentStore.getById(body.incidentId);
      if (!record) return emitIncidentError('incident not found');
      if (record.incident.status?.toLowerCase() !== 'active') {
        return emitIncidentError('incident is ended');
      }
      const membership = incidentMembership.get(socket.id);
      if (!membership || membership.incidentId !== body.incidentId || membership.participantId !== body.participantId) {
        return emitIncidentError('participant is not joined to this incident');
      }
      const participant = record.incident.participants.find(
        (item) => item.id === body.participantId && item.role === 'commander',
      );
      if (!participant) return emitIncidentError('only the commander can set focus');
      if (body.commanderToken !== record.commanderToken) {
        return emitIncidentError('commander authorization required');
      }
      if (body.droneId !== null && typeof body.droneId !== 'string') {
        return emitIncidentError('invalid drone focus');
      }
      record.focusedDroneId = body.droneId ?? null;
      deps.incidentStore.replace(record);
      io.of('/').to(record.incident.id).emit(INCIDENT_EVENTS.SNAPSHOT, incidentSnapshot(record));
    });

    socket.on(INCIDENT_EVENTS.RENAME, (body: Partial<RenameParticipantRequest>) => {
      if (!body || typeof body.incidentId !== 'string' || typeof body.participantId !== 'string') {
        return emitIncidentError('invalid incident rename request');
      }
      const record = deps.incidentStore.getById(body.incidentId);
      if (!record) return emitIncidentError('incident not found');
      if (record.incident.status !== 'active') return emitIncidentError('incident is ended');
      const membership = incidentMembership.get(socket.id);
      if (!membership || membership.participantId !== body.participantId || membership.incidentId !== body.incidentId) {
        return emitIncidentError('participant is not joined to this incident');
      }
      if (typeof body.name !== 'string' || !body.name.trim()) {
        return emitIncidentError('name is required');
      }
      const participant = record.incident.participants.find((item) => item.id === body.participantId);
      if (!participant) return emitIncidentError('participant not found');
      const previousName = participant.name;
      const updated: Participant = { ...participant, name: body.name.trim(), leftAt: undefined };
      deps.incidentStore.updateParticipant(record, updated);
      deps.incidentStore.replace(record);
      const actionId = typeof body.actionId === 'string' && body.actionId ? body.actionId : randomUUID();
      const appended = deps.incidentStore.appendEvent(record, {
        id: actionId,
        type: 'participant.renamed',
        authorId: participant.id,
        authorName: updated.name,
        payload: { participantId: participant.id, previousName, name: updated.name },
      });
      if (appended.appended) {
        io.of('/').to(record.incident.id).emit(INCIDENT_EVENTS.EVENT, appended.event);
        io.of('/').to(record.incident.id).emit(INCIDENT_EVENTS.SNAPSHOT, incidentSnapshot(record));
      }
    });

socket.on(INCIDENT_EVENTS.PIN_ADD, (body: Partial<AddIncidentPinRequest>) => {
      if (!body || typeof body.incidentId !== 'string' || typeof body.participantId !== 'string') {
        return emitIncidentError('invalid incident pin request');
      }
      const record = deps.incidentStore.getById(body.incidentId);
      if (!record) return emitIncidentError('incident not found');
      if (record.incident.status !== 'active' && !deps.bugs.get().acceptWriteAfterClose) return emitIncidentError('incident is ended');
      const participant = record.incident.participants.find((item) => item.id === body.participantId && !item.leftAt);
      if (!participant) {
        return emitIncidentError('participant is not joined to this incident');
      }
      if (!incidentMembership.has(socket.id)) {
        socket.join(record.incident.id);
        incidentMembership.set(socket.id, { incidentId: record.incident.id, participantId: participant.id });
      }
      if (!Number.isFinite(body.lat) || !Number.isFinite(body.lng)) {
        return emitIncidentError('valid pin coordinates are required');
      }
      if (!body.category || !['hazard', 'target', 'poi'].includes(body.category)) {
        return emitIncidentError('invalid pin category');
      }
      const pin = {
        id: typeof body.actionId === 'string' && body.actionId ? body.actionId : randomUUID(),
        incidentId: record.incident.id,
        lat: body.lat!,
        lng: body.lng!,
        label: typeof body.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 80) : body.category!,
        category: body.category,
        createdBy: participant.id,
        createdAt: Date.now(),
      };
      const added = deps.incidentStore.addPin(record, pin);
      deps.incidentStore.replace(record);
      if (added) {
        const timeline = deps.incidentStore.appendEvent(record, {
          id: `${pin.id}:pin-added`,
          type: 'pin.added',
          authorId: participant.id,
          authorName: participant.name,
          payload: { label: pin.label, category: pin.category },
        });
        deps.incidentStore.replace(record);
        if (timeline.appended) io.of('/').to(record.incident.id).emit(INCIDENT_EVENTS.EVENT, timeline.event);
        const snapshot = incidentSnapshot(record);
        if (deps.bugs.get().dropPinBroadcast) socket.emit(INCIDENT_EVENTS.SNAPSHOT, snapshot);
        else io.of('/').to(record.incident.id).emit(INCIDENT_EVENTS.SNAPSHOT, snapshot);
      }
    });

    socket.on(INCIDENT_EVENTS.PIN_REMOVE, (body: Partial<RemoveIncidentPinRequest>) => {
      if (!body || typeof body.incidentId !== 'string' || typeof body.participantId !== 'string' || typeof body.pinId !== 'string') {
        return emitIncidentError('invalid incident pin removal');
      }
      const record = deps.incidentStore.getById(body.incidentId);
      if (!record) return emitIncidentError('incident not found');
      if (record.incident.status !== 'active') return emitIncidentError('incident is ended');
      const participant = record.incident.participants.find((item) => item.id === body.participantId && !item.leftAt);
      if (!participant) {
        return emitIncidentError('participant is not joined to this incident');
      }
      if (!incidentMembership.has(socket.id)) {
        socket.join(record.incident.id);
        incidentMembership.set(socket.id, { incidentId: record.incident.id, participantId: participant.id });
      }
      if (deps.incidentStore.removePin(record, body.pinId)) {
        deps.incidentStore.replace(record);
        const participant = record.incident.participants.find((item) => item.id === body.participantId);
        if (participant) {
          const timeline = deps.incidentStore.appendEvent(record, {
            id: `${body.pinId}:pin-removed`,
            type: 'pin.removed',
            authorId: participant.id,
            authorName: participant.name,
            payload: { pinId: body.pinId },
          });
          deps.incidentStore.replace(record);
          if (timeline.appended) io.of('/').to(record.incident.id).emit(INCIDENT_EVENTS.EVENT, timeline.event);
        }
        io.of('/').to(record.incident.id).emit(INCIDENT_EVENTS.SNAPSHOT, incidentSnapshot(record));
      }
    });

    socket.on(INCIDENT_EVENTS.NOTE_ADD, (body: Partial<AddIncidentNoteRequest>) => {
      if (!body || typeof body.incidentId !== 'string' || typeof body.participantId !== 'string') {
        return emitIncidentError('invalid incident note request');
      }
      const record = deps.incidentStore.getById(body.incidentId);
      if (!record) return emitIncidentError('incident not found');
      if (record.incident.status !== 'active' && !deps.bugs.get().acceptWriteAfterClose) return emitIncidentError('incident is ended');
      if (!incidentMembership.has(socket.id)) {
        return emitIncidentError('participant is not joined to this incident');
      }
      const membership = incidentMembership.get(socket.id);
      if (!membership || membership.incidentId !== body.incidentId || membership.participantId !== body.participantId) {
        return emitIncidentError('participant is not joined to this incident');
      }
      const participant = record.incident.participants.find(
        (item) => item.id === body.participantId && !item.leftAt,
      );
      if (!participant) return emitIncidentError('participant is not active');
      if (typeof body.text !== 'string' || !body.text.trim()) {
        return emitIncidentError('note text is required');
      }
      const text = body.text.trim().slice(0, 300);
      const actionId = typeof body.actionId === 'string' && body.actionId ? body.actionId : randomUUID();
      const appended = deps.incidentStore.appendEvent(record, {
        id: actionId,
        type: 'note.added',
        authorId: participant.id,
        authorName: participant.name,
        payload: { text },
      });
      if (appended.appended) {
        deps.incidentStore.replace(record);
        io.of('/').to(record.incident.id).emit(INCIDENT_EVENTS.EVENT, appended.event);
        io.of('/').to(record.incident.id).emit(INCIDENT_EVENTS.SNAPSHOT, incidentSnapshot(record));
      }
    });

    const leaveIncident = (body: Partial<LeaveIncidentRequest> | undefined, disconnectActionId?: string) => {
      const membership = incidentMembership.get(socket.id);
      const incidentId = typeof body?.incidentId === 'string' ? body.incidentId : membership?.incidentId;
      const participantId = typeof body?.participantId === 'string' ? body.participantId : membership?.participantId;
      if (!incidentId || !participantId) return;
      const record = deps.incidentStore.getById(incidentId);
      if (!record) return;
      if (record.incident.status !== 'active') {
        incidentMembership.delete(socket.id);
        return;
      }
      const participant = record.incident.participants.find((item) => item.id === participantId);
      if (!participant || participant.leftAt) {
        incidentMembership.delete(socket.id);
        return;
      }
      const updated: Participant = { ...participant, leftAt: Date.now() };
      deps.incidentStore.updateParticipant(record, updated);
      deps.incidentStore.replace(record);
      const actionId = typeof body?.actionId === 'string' && body.actionId
        ? body.actionId
        : disconnectActionId ?? randomUUID();
      const appended = deps.incidentStore.appendEvent(record, {
        id: actionId,
        type: 'participant.left',
        authorId: participant.id,
        authorName: participant.name,
        payload: { participantId: participant.id, leftAt: updated.leftAt },
      });
      incidentMembership.delete(socket.id);
      socket.leave(incidentId);
      if (appended.appended) {
        io.of('/').to(incidentId).emit(INCIDENT_EVENTS.EVENT, appended.event);
        io.of('/').to(incidentId).emit(INCIDENT_EVENTS.SNAPSHOT, incidentSnapshot(record));
      }
    };

    socket.on(INCIDENT_EVENTS.LEAVE, (body: Partial<LeaveIncidentRequest>) => leaveIncident(body));

    socket.on('disconnect', () => leaveIncident(undefined, randomUUID()));

    socket.on(CLIENT_EVENTS.SUBSCRIBE, ({ topic }: { topic: string }) => {
      if (typeof topic !== 'string') return;
      socket.join(topic);
      const last = deps.retained.get(topic);
      if (last !== undefined) socket.emit(topic, last);
    });

    socket.on(CLIENT_EVENTS.UNSUBSCRIBE, ({ topic }: { topic: string }) => {
      if (typeof topic === 'string') socket.leave(topic);
    });

    socket.on(CLIENT_EVENTS.COMMAND, async (cmd: Command, ack?: (a: CommandAck) => void) => {
      const reply = (a: CommandAck) => ack?.(a);
      if (!cmd || typeof cmd.deviceId !== 'string' || typeof cmd.type !== 'string') {
        return reply({ ok: false, error: 'invalid command' });
      }
      reply(await deps.onCommand(cmd));
    });
  });

  const sim = io.of('/sim');
  sim.use((socket, next) => {
    if (socket.handshake.auth?.secret !== deps.simSharedSecret) return next(new Error('unauthorized'));
    if (faults()?.simRefused()) return next(new Error('unavailable'));
    next();
  });
  sim.on('connection', (socket) => {
    deps.onSimStatus(true);
    socket.on(SIM_EVENTS.PUBLISH, (msg: PublishMessage) => {
      if (msg && typeof msg.topic === 'string') publish(msg);
    });
    socket.on('disconnect', () => deps.onSimStatus(sim.sockets.size > 0));
  });

  return {
    io,
    publish,
    kickClients: () => io.of('/').disconnectSockets(true),
    kickSimulator: () => sim.disconnectSockets(true),
  };
}
