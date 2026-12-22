import { create } from 'zustand';
import type { IncidentEvent, IncidentSnapshot } from '@cockpit/protocol';
import type { IncidentPin } from '@cockpit/protocol';

export type PinCategory = 'hazard' | 'target' | 'poi';

interface IncidentState {
  snapshot: IncidentSnapshot | null;
  inviteToken: string | null;
  commanderToken: string | null;
  currentParticipantId: string | null;
  pinMode: boolean;
  pinCategory: PinCategory;
  pinLabel: string;
  followCommander: boolean;
  setSnapshot: (snapshot: IncidentSnapshot) => void;
  appendEvent: (event: IncidentEvent) => void;
  setInviteToken: (token: string | null) => void;
  setCommanderToken: (token: string | null) => void;
  setCurrentParticipantId: (participantId: string | null) => void;
  setPinMode: (enabled: boolean) => void;
  setPinCategory: (category: PinCategory) => void;
  setPinLabel: (label: string) => void;
  setPins: (pins: IncidentPin[]) => void;
  setFollowCommander: (enabled: boolean) => void;
  reset: () => void;
}

export const useIncidentStore = create<IncidentState>((set, get) => ({
  snapshot: null,
  inviteToken: null,
  commanderToken: null,
  currentParticipantId: null,
  pinMode: false,
  pinCategory: 'poi',
  pinLabel: '',
  followCommander: true,

  setSnapshot(snapshot) {
    set((state) => {
      let currentParticipantId = state.currentParticipantId;
      if (!currentParticipantId) {
        currentParticipantId =
          snapshot.incident.participants.find((participant) => participant.role === 'commander')?.id
          ?? snapshot.incident.participants.find((participant) => !participant.leftAt)?.id
          ?? null;
      }
      return { snapshot, currentParticipantId };
    });
  },

  appendEvent(event) {
    const snapshot = get().snapshot;
    if (!snapshot || snapshot.events.some((existing) => existing.id === event.id)) return;
    set({
      snapshot: {
        incident: snapshot.incident,
        events: [...snapshot.events, event].sort((a, b) => a.seq - b.seq),
        pins: snapshot.pins ?? [],
        focusedDroneId: snapshot.focusedDroneId ?? null,
      },
    });
  },

  setInviteToken(inviteToken) {
    set({ inviteToken });
  },

  setCommanderToken(commanderToken) {
    set({ commanderToken });
  },

  setCurrentParticipantId(currentParticipantId) {
    set({ currentParticipantId });
  },

  setPinMode(pinMode) {
    set({ pinMode });
  },

  setPinCategory(pinCategory) {
    set({ pinCategory });
  },

  setPinLabel(pinLabel) {
    set({ pinLabel });
  },

  setPins(pins) {
    const snapshot = get().snapshot;
    if (snapshot) set({ snapshot: { ...snapshot, pins } });
  },

  setFollowCommander(followCommander) {
    set({ followCommander });
  },

  reset() {
    set({
      snapshot: null,
      inviteToken: null,
      commanderToken: null,
      currentParticipantId: null,
      pinMode: false,
      pinCategory: 'poi',
      pinLabel: '',
      followCommander: true,
    });
  },
}));
