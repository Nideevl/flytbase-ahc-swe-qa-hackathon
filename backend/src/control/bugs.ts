export interface BugFlags {
  duplicateJoin: boolean;
  maskStaleTelemetry: boolean;
  dropPinBroadcast: boolean;
  omitAuditNotes: boolean;
  acceptWriteAfterClose: boolean;
}

const DEFAULT_BUGS: BugFlags = {
  duplicateJoin: false,
  maskStaleTelemetry: false,
  dropPinBroadcast: false,
  omitAuditNotes: false,
  acceptWriteAfterClose: false,
};

export class BugStore {
  private flags: BugFlags = { ...DEFAULT_BUGS };

  get(): BugFlags {
    return { ...this.flags };
  }

  update(partial: Partial<BugFlags> | undefined, reset = false): BugFlags {
    if (reset) {
      this.flags = { ...DEFAULT_BUGS };
      return this.get();
    }
    if (partial) {
      for (const key of Object.keys(DEFAULT_BUGS) as Array<keyof BugFlags>) {
        if (typeof partial[key] === 'boolean') this.flags[key] = partial[key] as boolean;
      }
    }
    return this.get();
  }
}
