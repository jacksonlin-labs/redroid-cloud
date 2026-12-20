export * from "./bridge-status.js";
export * from "./server.js";

export const stfBridgeVersion = {
  service: "redroid-bridge",
  runtime: "node22",
  stfCompatibility: "3.7.9",
  phase: 3,
} as const;
