import { writeFileSync } from "node:fs";

import { AuthService } from "./auth/service.js";
import { MemoryAuthRepository } from "./auth/memory-repository.js";
import { createOpenApiDocument, createPlatformApp } from "./app.js";

const repository = new MemoryAuthRepository([], []);
const app = createPlatformApp({
  authService: new AuthService(repository, {
    idleTtlMs: 30 * 60_000,
    absoluteTtlMs: 8 * 60 * 60_000,
    loginRateLimitWindowMs: 15 * 60_000,
    loginRateLimitMaxAttempts: 5,
    loginRateLimitBlockMs: 15 * 60_000,
  }),
  operations: repository,
  allowedOrigins: ["https://platform.example"],
  allowedHosts: ["platform.example"],
});

const document = `${JSON.stringify(createOpenApiDocument(app), null, 2)}\n`;
writeFileSync(new URL("../openapi.json", import.meta.url), document, "utf8");
process.stdout.write("Updated apps/platform-api/openapi.json.\n");
