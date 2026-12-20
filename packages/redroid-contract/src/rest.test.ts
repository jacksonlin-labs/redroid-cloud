import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  stfApiErrorResponseSchema,
  stfDeviceSchema,
  stfLiveDeviceObservationSchema,
} from "./rest.js";

function fixture(path: string): unknown {
  const url = new URL(`../fixtures/v3.7.9/rest/${path}`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8")) as unknown;
}

describe("STF v3.7.9 redacted REST fixtures", () => {
  it("freezes the four guarded stale-device delete query", () => {
    const value = fixture("devices/delete-stale.contract.redacted.json") as {
      request: { method: string; query: Record<string, string> };
    };
    expect(value.request.method).toBe("DELETE");
    expect(value.request.query).toEqual({
      present: "false",
      booked: "false",
      annotated: "false",
      controlled: "false",
    });
  });
  it("parses the normalized device list fixture", () => {
    const value = fixture("devices/list.success.redacted.json") as {
      devices: unknown[];
    };
    expect(
      value.devices.map((device) => stfDeviceSchema.parse(device)),
    ).toHaveLength(1);
  });

  it("parses the redacted live STF acquire conflict response", () => {
    const value = fixture("live-redacted/raw/acquire.conflict.response.json");
    expect(stfApiErrorResponseSchema.parse(value).description).toBe(
      "Device is being used or not available",
    );
  });

  /**
   * STF's group REST API is gone from the platform, but this 409 body is not:
   * mapError in the Bridge turns any STF 409 into GROUP_SCHEDULE_CONFLICT and
   * normalizeConflicts reads exactly these fields out of it. The schema that
   * used to guard the shape went with the group contracts, so the recorded
   * response is asserted structurally instead — if a future STF moves any of
   * these fields, this fails and names the consumer.
   */
  it("freezes the 409 conflict wire shape the Bridge still parses", () => {
    const value = fixture(
      "live-redacted/raw/group-device.conflict.response.json",
    ) as {
      conflicts: Array<{
        devices: string[];
        date: { start: string; stop: string };
        group: string;
        owner: { name: string };
      }>;
    };
    const [conflict] = value.conflicts;
    expect(conflict?.devices).toEqual(["127.0.0.1:56000"]);
    expect(Date.parse(conflict!.date.start)).not.toBeNaN();
    expect(Date.parse(conflict!.date.stop)).not.toBeNaN();
    expect(typeof conflict?.group).toBe("string");
    expect(typeof conflict?.owner.name).toBe("string");
  });

  it("parses each normalized live device lifecycle observation", () => {
    const value = fixture("live-redacted/normalized/device.lifecycle.json") as {
      observations: unknown[];
    };
    expect(
      value.observations.map((observation) =>
        stfLiveDeviceObservationSchema.parse(observation),
      ),
    ).toEqual([
      expect.objectContaining({
        device: expect.objectContaining({ using: false }),
      }),
      expect.objectContaining({
        device: expect.objectContaining({ using: true }),
      }),
      expect.objectContaining({
        device: expect.objectContaining({ using: false }),
      }),
    ]);
  });
});
