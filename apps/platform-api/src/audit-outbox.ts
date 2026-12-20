export interface AuditOutboxEvent {
  id: number;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
  attempt: number;
}

export interface AuditOutboxStore {
  claimAuditOutbox(limit: number): Promise<AuditOutboxEvent[]>;
  markAuditOutboxPublished(id: number): Promise<void>;
  markAuditOutboxFailed(id: number): Promise<void>;
}

export class AuditOutboxPublisher {
  private running = false;

  constructor(
    private readonly store: AuditOutboxStore,
    private readonly emit: (event: AuditOutboxEvent) => Promise<void>,
    private readonly batchSize = 100,
    private readonly maxAttempts = 10,
  ) {}

  async tick(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const events = await this.store.claimAuditOutbox(this.batchSize);
      let published = 0;
      for (const event of events) {
        try {
          await this.emit(event);
          await this.store.markAuditOutboxPublished(event.id);
          published += 1;
        } catch {
          if (event.attempt >= this.maxAttempts)
            await this.store.markAuditOutboxFailed(event.id);
        }
      }
      return published;
    } finally {
      this.running = false;
    }
  }
}
