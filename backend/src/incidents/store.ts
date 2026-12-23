import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import type {
  Incident,
  IncidentEvent,
  IncidentSnapshot,
  Participant,
  ParticipantRole,
  IncidentPin,
} from '@cockpit/protocol';

export interface StoredIncident {
  incident: Incident;
  inviteToken: string;
  commanderToken: string;
  events: IncidentEvent[];
  pins: IncidentPin[];
  focusedDroneId: string | null;
}

interface IncidentStoreData {
  incidents: StoredIncident[];
}

export class IncidentStore {
  constructor(private readonly filePath: string) {
    mkdirSync(dirname(filePath), { recursive: true });
  }

  private load(): IncidentStoreData {
    try {
      const data = JSON.parse(readFileSync(this.filePath, 'utf8')) as IncidentStoreData;
      if (!Array.isArray(data?.incidents)) return { incidents: [] };
      return data;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(`[incidents] could not load ${this.filePath}: ${(error as Error).message}`);
      }
      return { incidents: [] };
    }
  }

  private save(records: StoredIncident[]): void {
    const temp = `${this.filePath}.tmp`;
    writeFileSync(temp, JSON.stringify({ incidents: records }, null, 2), 'utf8');
    renameSync(temp, this.filePath);
  }

  create(input: {
    actionId: string;
    name: string;
    commanderId: string;
    commanderName: string;
  }): { record: StoredIncident; commanderToken: string } {
    const records = this.load();
    const now = Date.now();
    const commanderId = input.commanderId || randomUUID();
    const incident: Incident = {
      id: randomUUID(),
      name: input.name,
      status: 'active',
      commanderId,
      createdAt: now,
      participants: [{
        id: commanderId,
        name: input.commanderName || 'Commander',
        role: 'commander',
        joinedAt: now,
      }],
    };
    const record: StoredIncident = {
      incident,
      inviteToken: randomBytes(24).toString('base64url'),
      commanderToken: randomBytes(32).toString('base64url'),
      events: [{
        id: input.actionId || randomUUID(),
        seq: 1,
        timestamp: now,
        type: 'incident.started',
        authorId: commanderId,
        authorName: incident.participants[0].name,
        payload: { name: incident.name },
      }],
      pins: [],
      focusedDroneId: null,
    };
    records.incidents.push(record);
    this.save(records.incidents);
    return { record, commanderToken: record.commanderToken };
  }

  getByInviteToken(token: string): StoredIncident | undefined {
    return this.load().incidents.find((record) => record.inviteToken === token);
  }

  getById(id: string): StoredIncident | undefined {
    return this.load().incidents.find((record) => record.incident.id === id);
  }

  snapshot(record: StoredIncident, omitAuditNotes = false): IncidentSnapshot {
    return {
      incident: record.incident,
      events: omitAuditNotes ? record.events.filter((event) => event.type !== 'note.added') : record.events,
      pins: record.pins ?? [],
      focusedDroneId: record.focusedDroneId ?? null,
    };
  }

  appendEvent(
    record: StoredIncident,
    event: Omit<IncidentEvent, 'seq' | 'timestamp'> & { timestamp?: number },
  ): { record: StoredIncident; event: IncidentEvent; appended: boolean } {
    if (record.events.some((existing) => existing.id === event.id)) {
      return { record, event: record.events.find((existing) => existing.id === event.id)!, appended: false };
    }
    const next: IncidentEvent = {
      ...event,
      seq: record.events.reduce((max, existing) => Math.max(max, existing.seq), 0) + 1,
      timestamp: event.timestamp ?? Date.now(),
    };
    record.events.push(next);
    this.replace(record);
    return { record, event: next, appended: true };
  }

  updateParticipant(
    record: StoredIncident,
    participant: Participant,
  ): void {
    const index = record.incident.participants.findIndex((item) => item.id === participant.id);
    if (index >= 0) record.incident.participants[index] = participant;
    else record.incident.participants.push(participant);
  }

  addParticipant(record: StoredIncident, participant: Participant): void {
    if (!record.incident.participants.some((item) => item.id === participant.id)) {
      record.incident.participants.push(participant);
    }
  }

  setIncidentEnded(record: StoredIncident, endedAt: number): void {
    record.incident.status = 'ended';
    record.incident.endedAt = endedAt;
  }

  addPin(record: StoredIncident, pin: IncidentPin): boolean {
    if (!record.pins) record.pins = [];
    if (record.pins.some((existing) => existing.id === pin.id)) return false;
    record.pins.push(pin);
    return true;
  }

  removePin(record: StoredIncident, pinId: string): boolean {
    if (!record.pins) record.pins = [];
    const index = record.pins.findIndex((pin) => pin.id === pinId);
    if (index < 0) return false;
    record.pins.splice(index, 1);
    return true;
  }

  replace(record: StoredIncident): void {
    const records = this.load();
    const index = records.incidents.findIndex((item) => item.incident.id === record.incident.id);
    if (index >= 0) records.incidents[index] = record;
    else records.incidents.push(record);
    this.save(records.incidents);
  }

  participantRole(participantId: string, record: StoredIncident): ParticipantRole {
    return record.incident.commanderId === participantId ? 'commander' : 'participant';
  }
}
