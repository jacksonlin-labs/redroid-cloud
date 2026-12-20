import { createHash } from "node:crypto";
import { appendFile } from "node:fs/promises";
import http from "node:http";

const host = process.env.RC_ALERT_EVIDENCE_HOST ?? "127.0.0.1";
const port = Number(process.env.RC_ALERT_EVIDENCE_PORT ?? "9201");
const output = process.env.RC_ALERT_EVIDENCE_OUTPUT;
if (host !== "127.0.0.1" || port !== 9201)
  throw new Error("alert evidence receiver must bind 127.0.0.1:9201");
if (!output?.startsWith("/var/backups/redroid-cloud/"))
  throw new Error("alert evidence output must be below Phase 6 backup root");

const server = http.createServer((request, response) => {
  if (request.method === "GET" && request.url === "/health") {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end('{"status":"ok"}\n');
    return;
  }
  if (request.method !== "POST" || request.url !== "/alerts") {
    response.writeHead(404).end();
    return;
  }
  const chunks = [];
  let size = 0;
  request.on("data", (chunk) => {
    size += chunk.length;
    if (size > 262_144) request.destroy();
    else chunks.push(chunk);
  });
  request.on("end", async () => {
    try {
      const raw = Buffer.concat(chunks);
      const body = JSON.parse(raw.toString("utf8"));
      const alerts = Array.isArray(body.alerts)
        ? body.alerts.map((alert) => ({
            status: alert.status,
            labels: alert.labels,
            annotations: alert.annotations,
            startsAt: alert.startsAt,
            endsAt: alert.endsAt,
            fingerprint: alert.fingerprint,
          }))
        : [];
      await appendFile(
        output,
        `${JSON.stringify({
          receivedAt: new Date().toISOString(),
          status: body.status,
          receiver: body.receiver,
          alerts,
          bodySha256: createHash("sha256").update(raw).digest("hex"),
        })}\n`,
        { mode: 0o600 },
      );
      response.writeHead(200).end();
    } catch {
      response.writeHead(400).end();
    }
  });
});

server.listen(port, host);
const shutdown = () => server.close(() => process.exit(0));
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
