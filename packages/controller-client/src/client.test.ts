import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { ControllerClient, ControllerClientError } from "./client.js";
import {
  fromOperationPage,
  operationTerminal,
  toOffsetPage,
} from "./adapters.js";

const json = (body: unknown, status = 200) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  );
const client = (body: unknown, status = 200) =>
  new ControllerClient({
    baseUrl: "http://controller.invalid",
    bearerToken: "test-token",
    fetch: vi.fn((_input, init) => {
      expect(init.method).toBe("GET");
      return json(body, status);
    }),
  });

describe("Controller read-only contract", () => {
  it("parses the fixture locked to the real Go handler", async () => {
    const fixture = JSON.parse(
      readFileSync(
        new URL("../fixtures/go-handler/instances.json", import.meta.url),
        "utf8",
      ),
    );
    await expect(client(fixture).listInstances()).resolves.toMatchObject([
      { id: "ins-contract", observedState: "available" },
    ]);
  });
  it("parses the OpenAPI instance envelope without inventing STF state", async () => {
    const instances = await client({
      instances: [
        {
          id: "ins-one",
          displayName: "Android 14",
          logicalSerial: "redroid-ins-one",
          desiredState: "running",
          observedState: "available",
          healthState: "healthy",
          publicationState: "published",
          publish: true,
          adbPort: 56000,
          dataPath: "/srv/redroid/instances/ins-one/data",
          projectId: 20000,
          updatedAt: "2026-08-10T00:00:00Z",
        },
      ],
    }).listInstances();
    expect(instances[0]?.observedState).toBe("available");
    expect(instances[0]).not.toHaveProperty("stf");
  });

  // A Controller older than SR-T40 is still running while the platform is
  // deployed first, and again after a Controller rollback.
  it("reads the pre-SR-T40 publication key as publish", async () => {
    const legacy = {
      id: "ins-old",
      displayName: "Android 14",
      logicalSerial: "redroid-ins-old",
      desiredState: "running",
      observedState: "available",
      healthState: "healthy",
      publicationState: "published",
      publishToStf: true,
      adbPort: 56001,
      dataPath: "/srv/redroid/instances/ins-old/data",
      projectId: 20001,
      updatedAt: "2026-08-10T00:00:00Z",
    };
    const [listed] = await client({ instances: [legacy] }).listInstances();
    expect(listed?.publish).toBe(true);
    expect(listed).not.toHaveProperty("publishToStf");
    const fetched = await client({
      ...legacy,
      publishToStf: false,
    }).getInstance("ins-old");
    expect(fetched.publish).toBe(false);
    // The new name wins when both are present.
    const [both] = await client({
      instances: [{ ...legacy, publish: false }],
    }).listInstances();
    expect(both?.publish).toBe(false);
    await expect(
      client({
        instances: [{ ...legacy, publishToStf: "yes" }],
      }).listInstances(),
    ).rejects.toMatchObject({ controllerCode: "MALFORMED_RESPONSE" });
  });

  it("rejects malformed Controller success payloads", async () => {
    await expect(
      client({ instances: [{ id: "bad id" }] }).listInstances(),
    ).rejects.toMatchObject({
      controllerCode: "MALFORMED_RESPONSE",
      platformCode: "CONTROLLER_UNAVAILABLE",
    } satisfies Partial<ControllerClientError>);
  });

  it("keeps unknown Controller errors while mapping a stable platform code", async () => {
    await expect(
      client(
        { error: { code: "FUTURE_CONTROLLER_ERROR", message: "future" } },
        409,
      ).getDashboard(),
    ).rejects.toMatchObject({
      controllerCode: "FUTURE_CONTROLLER_ERROR",
      platformCode: "CONTROLLER_OPERATION_FAILED",
      status: 409,
    } satisfies Partial<ControllerClientError>);
  });

  it("adapts page/pageSize and durable operation terminal states", () => {
    expect(toOffsetPage({ page: 3, pageSize: 20 })).toEqual({
      limit: 20,
      offset: 40,
    });
    expect(
      fromOperationPage({ operations: [], total: 41, limit: 20, offset: 40 })
        .pagination,
    ).toEqual({ page: 3, pageSize: 20, total: 41 });
    expect(operationTerminal("succeeded")).toBe(true);
    expect(operationTerminal("retry")).toBe(false);
  });

  it("encodes typed operation filters without accepting a raw query string", async () => {
    const fetch = vi.fn(async (input: string, init: RequestInit) => {
      expect(init.method).toBe("GET");
      expect(input).toBe(
        "http://controller.invalid/api/v1/operations?instanceId=ins-one&status=running&type=create&limit=20&offset=40",
      );
      return json({ operations: [], total: 0, limit: 20, offset: 40 });
    });
    const controller = new ControllerClient({
      baseUrl: "http://controller.invalid",
      bearerToken: "test-token",
      fetch,
    });
    await controller.listOperations({
      instanceId: "ins-one",
      status: "running",
      type: "create",
      limit: 20,
      offset: 40,
    });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("reads image discovery state through typed GET-only catalog methods", async () => {
    const fetch = vi.fn((input: string, init: RequestInit) => {
      expect(init.method).toBe("GET");
      const body = input.endsWith("/image-candidates")
        ? {
            candidates: [
              {
                reference: "redroid/redroid:14.0.0-latest",
                digest: `sha256:${"a".repeat(64)}`,
                repository: "redroid/redroid",
                tag: "14.0.0-latest",
                architecture: "amd64",
                os: "linux",
                sizeBytes: 1,
              },
            ],
          }
        : {
            images: [
              {
                reference: "redroid/redroid:14.0.0-latest",
                digest: `sha256:${"a".repeat(64)}`,
                repository: "redroid/redroid",
                tag: "14.0.0-latest",
                architecture: "amd64",
                os: "linux",
                sizeBytes: 1,
                lastUpdatedAt: "2026-08-10T00:00:00Z",
                inferredAndroidRelease: "14",
                inferredApiLevel: 34,
                downloadStatus: "downloaded",
                alreadyCataloged: true,
                importable: false,
              },
            ],
          };
      return json(body);
    });
    const controller = new ControllerClient({
      baseUrl: "http://controller.invalid",
      bearerToken: "test-token",
      fetch,
    });
    await expect(controller.listImageCandidates()).resolves.toHaveLength(1);
    await expect(controller.listRedroidImages()).resolves.toHaveLength(1);
    expect(fetch.mock.calls.map(([input]) => input)).toEqual([
      "http://controller.invalid/api/v1/catalog/image-candidates",
      "http://controller.invalid/api/v1/catalog/redroid-images",
    ]);
  });
});

describe("Controller mutation contract", () => {
  it("forwards the user-selected display name when creating an instance", async () => {
    const fetch = vi.fn((_input: string, init: RequestInit) => {
      expect(init.method).toBe("POST");
      expect(init.body).toBe(
        JSON.stringify({
          displayName: "Android 14镜像-Pixel 10 Pro",
          imageId: "android-14",
          resourceProfileId: "pixel-10-pro",
          publish: true,
        }),
      );
      return json(
        {
          instanceId: "ins-one",
          displayName: "Android 14镜像-Pixel 10 Pro",
          operationId: "op-one",
          logicalSerial: "rd-one",
          adbPort: 56000,
          dataPath: "/srv/redroid/instances/ins-one/data",
          projectId: 20000,
          reused: false,
        },
        202,
      );
    });
    const controller = new ControllerClient({
      baseUrl: "http://controller.invalid",
      bearerToken: "test-token",
      platformSigningKey: "platform-signing-key-0123456789abcdef",
      fetch,
    });

    await controller.createInstance(
      {
        displayName: "Android 14镜像-Pixel 10 Pro",
        imageId: "android-14",
        resourceProfileId: "pixel-10-pro",
        publish: true,
      },
      "idem-create-1",
      { actor: "user-123", correlationId: "cor-123" },
    );
  });

  it("reads a pre-SR-T40 reconfigure result and sends the new key", async () => {
    const fetch = vi.fn((_input: string, init: RequestInit) => {
      expect(init.method).toBe("PATCH");
      expect(init.body).toBe(JSON.stringify({ publish: false }));
      return json({
        instanceId: "ins-one",
        configuration: {
          hardware: {
            cpuMillicores: 2000,
            memoryBytes: 4294967296,
            memorySwapBytes: 4294967296,
            pidsLimit: 4096,
            diskBytes: 10737418240,
            inodeLimit: 100000,
            bootProfile: {
              width: 1080,
              height: 2400,
              dpi: 420,
              fps: 60,
              gpuMode: "guest",
            },
          },
          proxyProfileId: "",
          publishToStf: false,
        },
        change: { runtime: false, quota: false, publication: true },
      });
    });
    const controller = new ControllerClient({
      baseUrl: "http://controller.invalid",
      bearerToken: "test-token",
      platformSigningKey: "platform-signing-key-0123456789abcdef",
      fetch,
    });

    const result = await controller.reconfigureInstance(
      "ins-one",
      { publish: false },
      "idem-reconfigure-1",
      { actor: "user-123", correlationId: "cor-123" },
    );
    expect(result.configuration.publish).toBe(false);
    expect(result.configuration).not.toHaveProperty("publishToStf");
  });

  it("forwards catalog deletion and local image removal as separate mutations", async () => {
    const requests: Array<{ input: string; method: string; body: unknown }> =
      [];
    const fetch = vi.fn(async (input: string, init: RequestInit) => {
      requests.push({ input, method: init.method ?? "GET", body: init.body });
      if (init.method === "DELETE") return new Response(null, { status: 204 });
      return await json(
        {
          reference: "redroid/redroid:16.0.0-latest",
          status: "removed",
        },
        200,
      );
    });
    const controller = new ControllerClient({
      baseUrl: "http://controller.invalid",
      bearerToken: "test-token",
      platformSigningKey: "platform-signing-key-0123456789abcdef",
      fetch,
    });
    const identity = { actor: "user-123", correlationId: "cor-123" };

    await controller.deleteImage("android-16", "idem-delete-image-1", identity);
    await expect(
      controller.removeLocalImage(
        "redroid/redroid:16.0.0-latest",
        "idem-remove-image-1",
        identity,
      ),
    ).resolves.toMatchObject({ status: "removed" });
    expect(requests).toEqual([
      {
        input: "http://controller.invalid/api/v1/catalog/images/android-16",
        method: "DELETE",
        body: undefined,
      },
      {
        input: "http://controller.invalid/api/v1/catalog/redroid-images/remove",
        method: "POST",
        body: JSON.stringify({
          reference: "redroid/redroid:16.0.0-latest",
        }),
      },
    ]);
  });

  it("forwards a signed image download cancellation", async () => {
    const fetch = vi.fn((input: string, init: RequestInit) => {
      expect(input).toBe(
        "http://controller.invalid/api/v1/catalog/image-pulls/cancel",
      );
      expect(init.method).toBe("POST");
      expect(init.body).toBe(
        JSON.stringify({ reference: "redroid/redroid:16.0.0-latest" }),
      );
      return json(
        {
          reference: "redroid/redroid:16.0.0-latest",
          status: "canceled",
        },
        202,
      );
    });
    const controller = new ControllerClient({
      baseUrl: "http://controller.invalid",
      bearerToken: "test-token",
      platformSigningKey: "platform-signing-key-0123456789abcdef",
      fetch,
    });

    await expect(
      controller.cancelImagePull(
        "redroid/redroid:16.0.0-latest",
        "idem-cancel-pull-1",
        { actor: "user-123", correlationId: "cor-123" },
      ),
    ).resolves.toMatchObject({ status: "canceled" });
  });

  it("signs actor/source/correlation and forwards idempotency for lifecycle actions", async () => {
    const fetch = vi.fn((_input: string, init: RequestInit) => {
      expect(init.method).toBe("POST");
      const headers = new Headers(init.headers);
      expect(headers.get("Idempotency-Key")).toBe("idem-stop-1");
      expect(headers.get("X-Redroid-Actor")).toBe("user-123");
      expect(headers.get("X-Redroid-Source")).toBe("platform");
      expect(headers.get("X-Redroid-Correlation-Id")).toBe("cor-123");
      expect(headers.get("X-Redroid-Timestamp")).toBe(
        "2026-08-10T00:00:00.000Z",
      );
      expect(headers.get("X-Redroid-Signature")).toMatch(/^[0-9a-f]{64}$/);
      expect(init.body).toBe(JSON.stringify({}));
      return json(
        {
          operationId: "op-stop",
          instanceId: "ins-one",
          type: "stop",
          status: "queued",
        },
        202,
      );
    });
    const controller = new ControllerClient({
      baseUrl: "http://controller.invalid",
      bearerToken: "test-token",
      platformSigningKey: "platform-signing-key-0123456789abcdef",
      now: () => new Date("2026-08-10T00:00:00Z"),
      fetch,
    });
    await expect(
      controller.scheduleInstanceAction("ins-one", "stop", {}, "idem-stop-1", {
        actor: "user-123",
        correlationId: "cor-123",
      }),
    ).resolves.toMatchObject({ operationId: "op-stop" });
  });

  it("redacts sensitive Controller operation detail", async () => {
    const operation = await client({
      id: "op-one",
      instanceId: "ins-one",
      type: "stop",
      status: "failed",
      currentStep: "stop_container",
      stepIndex: 1,
      attempt: 1,
      maxAttempts: 3,
      lastErrorCode: "DOCKER_ERROR",
      lastErrorDetail: "token=secret /var/lib/private stack trace",
      createdAt: "2026-08-10T00:00:00Z",
      updatedAt: "2026-08-10T00:00:01Z",
    }).getOperation("op-one");
    expect(operation.lastErrorDetail).toBe(
      "Controller 操作失败，详细信息已脱敏",
    );
  });

  it("redacts sensitive quarantine and image discovery errors", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            quarantines: [
              {
                id: "quarantine-one",
                operationId: "operation-one",
                instanceId: "instance-one",
                quarantinePath: "/srv/redroid/private",
                projectId: 20_000,
                status: "failed",
                retentionUntil: "2026-08-10T00:00:00Z",
                cleanupAttempt: 1,
                cleanupMaxAttempts: 5,
                lastError: "token=secret /srv/redroid/private stack trace",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            images: [
              {
                reference: "redroid/redroid:14.0.0-latest",
                digest: `sha256:${"a".repeat(64)}`,
                repository: "redroid/redroid",
                tag: "14.0.0-latest",
                architecture: "amd64",
                os: "linux",
                sizeBytes: 1,
                lastUpdatedAt: "2026-08-10T00:00:00Z",
                inferredAndroidRelease: "14",
                inferredApiLevel: 34,
                downloadStatus: "failed",
                alreadyCataloged: false,
                importable: true,
                lastError: "authorization token leaked from /var/lib/docker",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    const client = new ControllerClient({
      baseUrl: "http://controller.invalid",
      bearerToken: "fixture-token",
      fetch,
    });
    expect((await client.listQuarantines())[0]?.lastError).toBe(
      "Controller 操作失败，详细信息已脱敏",
    );
    expect((await client.listRedroidImages())[0]?.lastError).toBe(
      "Controller 操作失败，详细信息已脱敏",
    );
  });
});
