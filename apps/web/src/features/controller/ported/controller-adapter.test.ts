import { beforeEach, describe, expect, it, vi } from "vitest";

import { actionInstance, renameInstance } from "./features/instances/api";
import { listOperations } from "./features/operations/api";

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

describe("ported Controller Web platform adapter", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  it("keeps the main operation model while adapting platform pagination", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        data: { operations: [{ id: "op-one" }] },
        pagination: { page: 2, pageSize: 100, total: 205 },
      }),
    );

    const result = await listOperations(
      { status: "", type: "", instanceId: "" },
      100,
    );

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/controller/operations?page=2&pageSize=100",
      expect.objectContaining({ credentials: "same-origin" }),
    );
    expect(result).toMatchObject({ total: 205, limit: 100, offset: 100 });
  });

  it("adds platform concurrency and idempotency fields to main rename", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: {} }));

    await renameInstance(
      "ins-one",
      { displayName: "Primary Android" },
      "2026-08-10T00:00:00.000Z",
      "csrf-token",
    );

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe("PATCH");
    expect(new Headers(init.headers).get("X-CSRF-Token")).toBe("csrf-token");
    expect(new Headers(init.headers).get("Idempotency-Key")).toMatch(
      /^web-rename-/,
    );
    expect(JSON.parse(String(init.body))).toEqual({
      displayName: "Primary Android",
      expectedUpdatedAt: "2026-08-10T00:00:00.000Z",
    });
  });

  it("preserves dangerous confirmation while adding the platform barrier contract", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ data: { operationId: "op-delete" } }, 202),
    );

    await actionInstance(
      "ins-one",
      "delete",
      "2026-08-10T00:00:00.000Z",
      "csrf-token",
    );

    const [path, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(path).toBe("/api/v1/controller/instances/ins-one/actions/delete");
    expect(new Headers(init.headers).get("Idempotency-Key")).toMatch(
      /^web-delete-/,
    );
    expect(JSON.parse(String(init.body))).toEqual({
      expectedUpdatedAt: "2026-08-10T00:00:00.000Z",
      confirm: "ins-one",
      acknowledgeDataLoss: true,
    });
  });
});

describe("ported Controller client CSRF recovery", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.resetModules();
  });

  const csrfRejection = () =>
    jsonResponse(
      { error: { code: "CSRF_INVALID", message: "CSRF 校验失败" } },
      403,
    );

  const tokenOf = (call: unknown[] | undefined) =>
    new Headers(
      (call?.[1] as { headers?: HeadersInit } | undefined)?.headers,
    ).get("X-CSRF-Token");

  it("retries once with a refreshed token when the server rotated it", async () => {
    vi.doMock("@/api", () => ({
      currentCsrfToken: () => null,
      refreshCsrf: async () => "rotated-token",
    }));
    const { reconfigureInstance } = await import("./features/instances/api");
    fetchMock
      .mockResolvedValueOnce(csrfRejection())
      .mockResolvedValueOnce(jsonResponse({ data: { instanceId: "ins-one" } }));

    const result = await reconfigureInstance(
      "ins-one",
      { memoryBytes: 6442450944 },
      "2026-08-23T00:00:00.000Z",
      "stale-token",
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(tokenOf(fetchMock.mock.calls[0])).toBe("stale-token");
    expect(tokenOf(fetchMock.mock.calls[1])).toBe("rotated-token");
    expect(result).toEqual({ instanceId: "ins-one" });
  });

  it("gives up after one retry instead of looping on a dead session", async () => {
    vi.doMock("@/api", () => ({
      currentCsrfToken: () => null,
      refreshCsrf: async () => "rotated-token",
    }));
    const { reconfigureInstance } = await import("./features/instances/api");
    // A fresh Response per call: a body can only be consumed once.
    fetchMock.mockImplementation(() => csrfRejection());

    await expect(
      reconfigureInstance("ins-one", { memoryBytes: 1 }, "x", "stale-token"),
    ).rejects.toMatchObject({ code: "CSRF_INVALID" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("prefers the newest observed token over the one the page mounted with", async () => {
    vi.doMock("@/api", () => ({
      currentCsrfToken: () => "newest-token",
      refreshCsrf: async () => "unused",
    }));
    const { reconfigureInstance } = await import("./features/instances/api");
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: {} }));

    await reconfigureInstance("ins-one", { pidsLimit: 4096 }, "x", "mounted");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(tokenOf(fetchMock.mock.calls[0])).toBe("newest-token");
  });
});
