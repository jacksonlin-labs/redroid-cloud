import { describe, expect, it, vi } from "vitest";

import { AuditOutboxPublisher } from "./audit-outbox.js";

const event = (id: number, attempt = 1) => ({
  id,
  eventType: "platform.audit.created",
  aggregateType: "platform_audit_event",
  aggregateId: `audit-${id}`,
  payload: { auditEventId: `audit-${id}`, correlationId: `cor-${id}` },
  attempt,
});

describe("AuditOutboxPublisher", () => {
  it("emits each claimed event before marking it published", async () => {
    const order: string[] = [];
    const store = {
      claimAuditOutbox: vi.fn().mockResolvedValue([event(1), event(2)]),
      markAuditOutboxPublished: vi.fn().mockImplementation(async (id) => {
        order.push(`published:${id}`);
      }),
      markAuditOutboxFailed: vi.fn(),
    };
    const publisher = new AuditOutboxPublisher(store, async ({ id }) => {
      order.push(`emitted:${id}`);
    });

    await expect(publisher.tick()).resolves.toBe(2);
    expect(order).toEqual([
      "emitted:1",
      "published:1",
      "emitted:2",
      "published:2",
    ]);
  });

  it("leaves retryable failures pending and dead-letters the bounded final attempt", async () => {
    const store = {
      claimAuditOutbox: vi.fn().mockResolvedValue([event(1, 2), event(2, 10)]),
      markAuditOutboxPublished: vi.fn(),
      markAuditOutboxFailed: vi.fn(),
    };
    const publisher = new AuditOutboxPublisher(store, async () => {
      throw new Error("sink unavailable");
    });

    await expect(publisher.tick()).resolves.toBe(0);
    expect(store.markAuditOutboxPublished).not.toHaveBeenCalled();
    expect(store.markAuditOutboxFailed).toHaveBeenCalledExactlyOnceWith(2);
  });

  it("does not overlap ticks", async () => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const store = {
      claimAuditOutbox: vi.fn().mockResolvedValue([event(1)]),
      markAuditOutboxPublished: vi.fn(),
      markAuditOutboxFailed: vi.fn(),
    };
    const publisher = new AuditOutboxPublisher(store, async () => blocked);

    const first = publisher.tick();
    await expect(publisher.tick()).resolves.toBe(0);
    release();
    await expect(first).resolves.toBe(1);
  });
});
