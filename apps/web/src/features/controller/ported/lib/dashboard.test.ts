import { afterEach, describe, expect, it, vi } from "vitest";

import { getControllerDashboard } from "@/api";
import { getDashboard } from "@/features/controller/ported/features/instances/api";
import { withoutRetiredServices } from "./dashboard";

// The service map a pre-SR-T40 Controller's GET /dashboard returns
// (internal/api/mutation.go before SR-T40), inside the platform `{ data }`
// envelope. Newer Controllers simply omit `stf`.
const controllerDashboard = {
  generatedAt: "2026-10-04T00:00:00.000Z",
  observationOnly: false,
  version: "redroid-cloud-1.0.0",
  services: {
    controller: { status: "healthy" },
    docker: { status: "healthy", detail: "" },
    probeAdb: {
      status: "unknown",
      detail: "Readiness probes report through instance health.",
    },
    providerAdb: {
      status: "unknown",
      detail:
        "Publication is enabled; per-instance readiness is authoritative.",
    },
    stf: {
      status: "unknown",
      detail:
        "Publication is enabled; per-instance readiness is authoritative.",
    },
    xfs: {
      status: "healthy",
      detail: "Mutation startup project-quota preflight passed.",
    },
  },
  capacity: {},
  pools: {},
  instances: {},
  operations: {},
  exceptions: { findings: 0, failedOperations: 0, failedQuarantines: 0 },
};

const visibleServices = [
  "controller",
  "docker",
  "probeAdb",
  "providerAdb",
  "xfs",
];

const serveDashboard = () => {
  const requested: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    requested.push(String(input));
    return new Response(JSON.stringify({ data: controllerDashboard }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  return requested;
};

describe("Controller dashboard services (SR-T34)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("drops only the retired stf entry", () => {
    const result = withoutRetiredServices(controllerDashboard);

    expect(Object.keys(result.services)).toEqual(visibleServices);
    expect(result.services.providerAdb).toEqual(
      controllerDashboard.services.providerAdb,
    );
    expect(result.exceptions).toEqual(controllerDashboard.exceptions);
    // The response object itself is left as it was.
    expect(controllerDashboard.services).toHaveProperty("stf");
  });

  it("is hidden from the overview page's dashboard read", async () => {
    const requested = serveDashboard();

    const dashboard = await getControllerDashboard();

    expect(requested).toEqual(["/api/v1/controller/dashboard"]);
    expect(Object.keys(dashboard.services)).toEqual(visibleServices);
  });

  it("is hidden from the instance pages' dashboard read", async () => {
    const requested = serveDashboard();

    const dashboard = await getDashboard();

    expect(requested).toEqual(["/api/v1/controller/dashboard"]);
    expect(Object.keys(dashboard.services)).toEqual(visibleServices);
  });
});
