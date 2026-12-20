#!/usr/bin/env node

import { createHash } from "node:crypto";

import {
  auditEventSchema,
  catalogSchema,
  dashboardSchema,
  healthSchema,
  imageCandidateSchema,
  inventorySchema,
  instanceSchema,
  operationPageSchema,
  quarantineSchema,
  redroidImageSchema,
} from "../packages/controller-client/dist/schemas.js";

const objectArray = (property, schema) => (value) => ({
  [property]: value[property].map((item) => schema.parse(item)),
});
const parsers = {
  live: (value) => healthSchema.parse(value),
  ready: (value) => healthSchema.parse(value),
  dashboard: (value) => dashboardSchema.parse(value),
  instances: objectArray("instances", instanceSchema),
  catalog: (value) => catalogSchema.parse(value),
  operations: (value) => operationPageSchema.parse(value),
  quarantines: objectArray("quarantines", quarantineSchema),
  audit: objectArray("events", auditEventSchema),
  inventory: (value) => inventorySchema.parse(value),
  imageCandidates: objectArray("candidates", imageCandidateSchema),
  redroidImages: objectArray("images", redroidImageSchema),
};

const stable = (value) => {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, stable(value[key])]),
    );
  return value;
};

const input = await new Promise((resolve, reject) => {
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => (buffer += chunk));
  process.stdin.on("end", () => resolve(buffer));
  process.stdin.on("error", reject);
});

const values = {};
for (const line of input.trim().split("\n")) {
  const separator = line.indexOf("\t");
  if (separator < 1) throw new Error("live probe input is not key/base64 TSV");
  const key = line.slice(0, separator);
  const parse = parsers[key];
  if (!parse) throw new Error(`unknown live probe key: ${key}`);
  values[key] = parse(
    JSON.parse(
      Buffer.from(line.slice(separator + 1), "base64").toString("utf8"),
    ),
  );
}
for (const key of Object.keys(parsers))
  if (!(key in values)) throw new Error(`missing live probe key: ${key}`);

const digest = createHash("sha256")
  .update(JSON.stringify(stable(values)))
  .digest("hex");
process.stdout.write(
  `${JSON.stringify({
    contract: "controller-client-zod",
    status: "passed",
    sha256: digest,
    observationOnly: values.dashboard.observationOnly,
    services: Object.fromEntries(
      Object.entries(values.dashboard.services).map(([key, value]) => [
        key,
        value.status,
      ]),
    ),
    instances: values.instances.instances.length,
    catalog: {
      images: values.catalog.images.length,
      resourceProfiles: values.catalog.resourceProfiles.length,
      proxyProfiles: values.catalog.proxyProfiles.length,
    },
    operations: values.operations.total,
    quarantines: values.quarantines.quarantines.length,
    auditSample: values.audit.events.length,
    inventoryFindings: values.inventory.findings.length,
    imageCandidates: values.imageCandidates.candidates.length,
    redroidImages: values.redroidImages.images.length,
  })}\n`,
);
