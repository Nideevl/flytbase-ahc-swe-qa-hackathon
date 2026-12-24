export const ORG_ID = 'flytbase';

export type FlightStatus = 'standby' | 'taking_off' | 'in_flight' | 'landing';

export type DroneAttribute =
  | 'heartbeat'
  | 'global_position'
  | 'attitude'
  | 'battery'
  | 'flight_status'
  | 'alerts'
  | 'video';

export type DockAttribute = 'heartbeat' | 'dock';

export type TelemetryAttribute = DroneAttribute | DockAttribute;

export const DRONE_ATTRIBUTES: DroneAttribute[] = [
  'heartbeat',
  'global_position',
  'attitude',
  'battery',
  'flight_status',
  'alerts',
  'video',
];

export const DOCK_ATTRIBUTES: DockAttribute[] = ['heartbeat', 'dock'];

export function topic(orgId: string, deviceId: string, attribute: TelemetryAttribute): string {
  return `${orgId}/${deviceId}/telemetry/${attribute}`;
}

export interface ParsedTopic {
  orgId: string;
  deviceId: string;
  attribute: TelemetryAttribute;
}

export function parseTopic(t: string): ParsedTopic | null {
  const parts = t.split('/');
  if (parts.length !== 4 || parts[2] !== 'telemetry') return null;
  return { orgId: parts[0], deviceId: parts[1], attribute: parts[3] as TelemetryAttribute };
}

export interface HeartbeatPayload {
  connected: boolean;
  system_time: number;
  device_heartbeat_timestamp: number;
}

export interface GlobalPositionPayload {
  position: {
    latitude: number;
    longitude: number;
    height: number;
    elevation: number;
    gps_satellites: number;
  };
  speed: { horizontal: number; vertical: number };
  home_position: { latitude: number; longitude: number; distance: number };
  timestamp: number;
}

export interface AttitudePayload {
  roll: number;
  pitch: number;
  yaw: number;
}

export interface BatteryPayload {
  percent: number;
  voltage: number;
  temperature: number;
  remaining_flight_time: number;
}

export interface FlightStatusPayload {
  flight_status: FlightStatus;
  mode: 'auto' | 'manual';
  in_air: boolean;
  armed: boolean;
}

export interface AlertPayload {
  level: 'info' | 'warning' | 'error';
  code: string;
  message: string;
  timestamp: number;
}

export interface VideoPayload {
  enabled: boolean;
  url: string | null;
}

export type DockStatus = 'closed' | 'opening' | 'open' | 'closing';

export interface DockPayload {
  status: DockStatus;
  dock_location: { latitude: number; longitude: number; altitude: number };
  weather: {
    temperature: number;
    humidity: number;
    rainfall: number;
    wind: { speed: number; direction: number };
  };
}

export type CommandType = 'takeoff' | 'land';

export interface Command {
  deviceId: string;
  type: CommandType;
}

export interface CommandAck {
  ok: boolean;
  error?: string;
}

export interface SimControl {
  action: 'start' | 'stop' | 'reset';
  speed?: number;
}

export interface VideoControl {
  action: 'start' | 'stop';
  deviceId?: string;
}

export interface DeviceInfo {
  id: string;
  type: 'drone' | 'dock';
  name: string;
  dockId?: string;
  droneId?: string;
  lastTelemetryAt?: number;
  freshness?: TelemetryFreshness;
}

export type TelemetryFreshness =
  | 'live'
  | 'stale'
  | 'frozen'
  | 'reconnecting'
  | 'offline';

export interface DroneSnapshot {
  id: string;
  status: FlightStatus;
  latitude: number;
  longitude: number;
  height: number;
  heading: number;
  battery: number;
  lastTelemetryAt?: number;
  freshness?: TelemetryFreshness;
}

export interface SimSnapshot {
  running: boolean;
  speed: number;
  tick: number;
  drones: Record<string, DroneSnapshot>;
}

export const DEVICES_TOPIC = 'devices';

export interface AddDroneRequest {
  name?: string;
  latitude?: number;
  longitude?: number;
}

export interface PublishMessage {
  topic: string;
  payload: unknown;
}

export const CLIENT_EVENTS = {
  SUBSCRIBE: 'Subscribe',
  UNSUBSCRIBE: 'Unsubscribe',
  COMMAND: 'command',
} as const;

export const SIM_EVENTS = {
  PUBLISH: 'publish',
} as const;

export type FaultKind =
  | 'socket-kick'
  | 'socket-refuse'
  | 'socket-delay'
  | 'socket-drop'
  | 'sim-offline'
  | 'video-freeze'
  | 'video-stutter'
  | 'video-degrade'
  | 'video-flicker';

export const FAULT_KINDS: FaultKind[] = [
  'socket-kick',
  'socket-refuse',
  'socket-delay',
  'socket-drop',
  'sim-offline',
  'video-freeze',
  'video-stutter',
  'video-degrade',
  'video-flicker',
];

export interface FaultRequest {
  kind: FaultKind;
  /** Video faults only: one drone, or every drone when omitted. */
  deviceId?: string;
  /** How long the fault stays active. Omitted = until cleared (kick is instantaneous). */
  seconds?: number;
  /** socket-delay: milliseconds; socket-drop: percent 0..100; video-flicker: restart period in seconds. */
  value?: number;
}

export interface ActiveFault {
  kind: FaultKind;
  deviceId?: string;
  /** Epoch ms when it clears itself, or null when it stays until cleared. */
  until: number | null;
  value?: number;
}

export type IncidentStatus = 'active' | 'ended';

export type ParticipantRole = 'commander' | 'participant';

export interface Participant {
  id: string;
  name: string;
  role: ParticipantRole;
  joinedAt: number;
  leftAt?: number;
}

export interface Incident {
  id: string;
  name: string;
  status: IncidentStatus;
  commanderId: string;
  createdAt: number;
  endedAt?: number;
  participants: Participant[];
}

export type IncidentEventType =
  | 'incident.started'
  | 'participant.joined'
  | 'participant.left'
  | 'participant.renamed'
  | 'incident.ended'
  | 'note.added'
  | 'pin.added'
  | 'pin.removed';

export interface IncidentEvent {
  /** Client actionId; used for idempotency and deduplication. */
  id: string;
  /** Server-assigned append-only sequence within the incident. */
  seq: number;
  timestamp: number;
  type: IncidentEventType;
  authorId: string;
  authorName: string;
  payload: unknown;
}

export interface StartIncidentRequest {
  actionId: string;
  name: string;
  commanderId: string;
  commanderName: string;
}

export interface JoinIncidentRequest {
  actionId: string;
  incidentId: string;
  participantId: string;
  participantName: string;
  inviteToken: string;
  commanderToken?: string;
}

export interface LeaveIncidentRequest {
  actionId: string;
  incidentId: string;
  participantId: string;
}

export interface RenameParticipantRequest {
  actionId: string;
  incidentId: string;
  participantId: string;
  name: string;
}

export interface EndIncidentRequest {
  actionId: string;
  incidentId: string;
  commanderId: string;
}

export interface IncidentSnapshot {
  incident: Incident;
  events: IncidentEvent[];
  pins: IncidentPin[];
  focusedDroneId?: string | null;
}

export interface SetIncidentFocusRequest {
  incidentId: string;
  participantId: string;
  droneId: string | null;
  commanderToken?: string;
}

export interface AddIncidentNoteRequest {
  actionId: string;
  incidentId: string;
  participantId: string;
  text: string;
}

export interface IncidentPin {
  id: string;
  incidentId: string;
  lat: number;
  lng: number;
  label: string;
  category: 'hazard' | 'target' | 'poi';
  createdBy: string;
  createdAt: number;
}

export interface AddIncidentPinRequest {
  actionId: string;
  incidentId: string;
  participantId: string;
  lat: number;
  lng: number;
  label: string;
  category: 'hazard' | 'target' | 'poi';
}

export interface RemoveIncidentPinRequest {
  actionId: string;
  incidentId: string;
  participantId: string;
  pinId: string;
}

export const INCIDENTS_TOPIC = 'incidents';

export function incidentTopic(incidentId: string): string {
  return `flytbase/incidents/${incidentId}`;
}

export const INCIDENT_EVENTS = {
  START: 'incident:start',
  JOIN: 'incident:join',
  LEAVE: 'incident:leave',
  RENAME: 'incident:rename',
  END: 'incident:end',
  SNAPSHOT: 'incident:snapshot',
  EVENT: 'incident:event',
  PIN_ADD: 'incident:pin:add',
  PIN_REMOVE: 'incident:pin:remove',
  FOCUS_SET: 'incident:focus:set',
  NOTE_ADD: 'incident:note:add',
} as const;
