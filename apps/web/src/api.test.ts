import { beforeEach, describe, expect, it, vi } from "vitest";

const timestamp = "2026-08-20T04:00:00.000Z";

const authEnvelope = (csrfToken: string) => ({
  data: {
    profile: {
      id: "00000000-0000-4000-8000-000000000001",
      username: "admin",
      email: "admin@example.com",
      nickname: "管理员",
      status: "active",
      roles: [],
      permissions: [],
      authzVersion: 1,
    },
    session: {
      id: "00000000-0000-4000-8000-000000000002",
      state: "active",
      createdAt: timestamp,
      lastSeenAt: timestamp,
      idleExpiresAt: timestamp,
      absoluteExpiresAt: timestamp,
      authzVersion: 1,
      recentAuthenticationAt: timestamp,
      passwordChangeRequired: false,
    },
    csrfToken,
    navigation: [],
  },
});

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

describe("platform API session coordination", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("shares concurrent session reads so the server rotates CSRF only once", async () => {
    const token = "a".repeat(43);
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse(authEnvelope(token)));
    vi.stubGlobal("fetch", fetchMock);
    const { getSession } = await import("./api.js");

    const [first, second] = await Promise.all([getSession(), getSession()]);

    expect(first.csrfToken).toBe(token);
    expect(second.csrfToken).toBe(token);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refreshes a stale CSRF token and retries a mutation once", async () => {
    const staleToken = "a".repeat(43);
    const freshToken = "b".repeat(43);
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(authEnvelope(staleToken)))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              code: "CSRF_INVALID",
              message: "CSRF 校验失败",
              retryable: false,
            },
            meta: { requestId: "request-1", correlationId: "correlation-1" },
          },
          403,
        ),
      )
      .mockResolvedValueOnce(jsonResponse(authEnvelope(freshToken)))
      .mockResolvedValueOnce(jsonResponse({ data: {}, meta: {} }));
    vi.stubGlobal("fetch", fetchMock);
    const { getSession, heartbeatControl } = await import("./api.js");

    await getSession();
    await heartbeatControl("00000000-0000-4000-8000-000000000003", staleToken);

    expect(fetchMock).toHaveBeenCalledTimes(4);
    const failedHeaders = new Headers(fetchMock.mock.calls[1]?.[1]?.headers);
    const retriedHeaders = new Headers(fetchMock.mock.calls[3]?.[1]?.headers);
    expect(failedHeaders.get("X-CSRF-Token")).toBe(staleToken);
    expect(retriedHeaders.get("X-CSRF-Token")).toBe(freshToken);
  });
});

describe("automation content upload", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("sends the file as the raw body with an encoded name and CSRF", async () => {
    const content = {
      id: "00000000-0000-4000-8000-0000000000c1",
      ownerUserId: "00000000-0000-4000-8000-000000000001",
      kind: "apk",
      fileName: "测试 app.apk",
      sizeBytes: 5,
      sha256: "a".repeat(64),
      expiresAt: timestamp,
      createdAt: timestamp,
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        jsonResponse({ data: content, meta: { requestId: "r" } }, 201),
      );
    vi.stubGlobal("fetch", fetchMock);
    const { uploadAutomationContent } = await import("./api.js");
    const file = new File(
      [new Uint8Array([0x50, 0x4b, 3, 4, 0])],
      "测试 app.apk",
    );

    await expect(
      uploadAutomationContent(file, "apk", "csrf-token"),
    ).resolves.toMatchObject({ id: content.id, fileName: "测试 app.apk" });

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("/api/v1/automation/contents?kind=apk");
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe(file);
    const headers = new Headers(init?.headers);
    expect(headers.get("Content-Type")).toBe("application/octet-stream");
    expect(headers.get("X-File-Name")).toBe(encodeURIComponent("测试 app.apk"));
    expect(headers.get("X-CSRF-Token")).toBe("csrf-token");
  });
});
