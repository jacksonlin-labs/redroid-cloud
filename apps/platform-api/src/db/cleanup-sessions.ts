import { AuthService } from "../auth/service.js";
import {
  createArtifactRegistry,
  DEFAULT_ARTIFACT_DIR,
} from "../automation/artifacts.js";
import { createContentRegistry } from "../automation/contents.js";
import { PostgresAuthRepository } from "./postgres-auth-repository.js";

/*
 * The hourly systemd cleanup (redroid-cloud-cleanup.timer). Deployments that
 * run it set REDROID_CLOUD_IN_PROCESS_CLEANUP_ENABLED=false, so everything the
 * in-process timer in server.ts purges has to be purged here too: sessions,
 * and expired automation artifacts and uploaded contents. Each task runs even
 * when another fails; any failure fails the unit.
 */

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");
const retentionDays = Number(
  process.env.REDROID_CLOUD_SESSION_RETENTION_DAYS ?? "30",
);
if (!Number.isInteger(retentionDays) || retentionDays < 1)
  throw new Error(
    "REDROID_CLOUD_SESSION_RETENTION_DAYS must be a positive integer",
  );
const artifactDir =
  process.env.REDROID_CLOUD_ARTIFACT_DIR ?? DEFAULT_ARTIFACT_DIR;

const repository = PostgresAuthRepository.connect(url);
const failures: string[] = [];
const run = async (event: string, task: () => Promise<number>) => {
  const startedAt = Date.now();
  try {
    const deleted = await task();
    process.stdout.write(
      `${JSON.stringify({ event, status: "succeeded", mode: "external", durationMs: Date.now() - startedAt, deleted })}\n`,
    );
  } catch (error: unknown) {
    failures.push(event);
    process.stderr.write(
      `${JSON.stringify({ event, status: "failed", mode: "external", durationMs: Date.now() - startedAt, errorType: error instanceof Error ? error.name : "UnknownError", message: error instanceof Error ? error.message : String(error) })}\n`,
    );
  }
};

try {
  const now = new Date();
  const service = new AuthService(repository, {
    idleTtlMs: 1,
    absoluteTtlMs: 1,
    loginRateLimitWindowMs: 1,
    loginRateLimitMaxAttempts: 1,
    loginRateLimitBlockMs: 1,
  });
  await run("platform.session-cleanup", () =>
    service.cleanupSessions(now, retentionDays * 24 * 60 * 60_000),
  );
  await run("platform.automation-content-cleanup", () =>
    createContentRegistry(repository.client, artifactDir).purgeExpired(now),
  );
  await run("platform.artifact-cleanup", () =>
    createArtifactRegistry(repository.client, artifactDir).purgeExpired(now),
  );
} finally {
  await repository.client.end();
}
if (failures.length > 0)
  throw new Error(`cleanup failed: ${failures.join(", ")}`);
