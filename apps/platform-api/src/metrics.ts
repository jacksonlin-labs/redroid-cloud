import type { OperationalMetricsSnapshot } from "./operations.js";

const escapeLabel = (value: string): string =>
  value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n");

export class PlatformMetricsRegistry {
  private readonly requests = new Map<
    string,
    { count: number; durationSeconds: number }
  >();
  private readonly errors = new Map<string, number>();

  observeRequest(
    method: string,
    route: string,
    status: number,
    durationSeconds: number,
  ): void {
    const key = JSON.stringify([method, route, status]);
    const current = this.requests.get(key) ?? {
      count: 0,
      durationSeconds: 0,
    };
    current.count += 1;
    current.durationSeconds += durationSeconds;
    this.requests.set(key, current);
  }

  observeError(code: string): void {
    this.errors.set(code, (this.errors.get(code) ?? 0) + 1);
  }

  render(operational: OperationalMetricsSnapshot | null): string {
    const lines = [
      "# HELP redroid_cloud_process_uptime_seconds Process uptime in seconds.",
      "# TYPE redroid_cloud_process_uptime_seconds gauge",
      `redroid_cloud_process_uptime_seconds ${process.uptime()}`,
      "# HELP redroid_cloud_process_resident_memory_bytes Resident memory in bytes.",
      "# TYPE redroid_cloud_process_resident_memory_bytes gauge",
      `redroid_cloud_process_resident_memory_bytes ${process.memoryUsage().rss}`,
      "# HELP redroid_cloud_database_metrics_available Whether PostgreSQL operational metrics were available.",
      "# TYPE redroid_cloud_database_metrics_available gauge",
      `redroid_cloud_database_metrics_available ${operational ? 1 : 0}`,
      "# HELP redroid_cloud_http_requests_total HTTP requests by method, route, and status.",
      "# TYPE redroid_cloud_http_requests_total counter",
      "# HELP redroid_cloud_http_request_duration_seconds_sum Accumulated HTTP request duration.",
      "# TYPE redroid_cloud_http_request_duration_seconds_sum counter",
      "# HELP redroid_cloud_api_errors_total API errors by stable code.",
      "# TYPE redroid_cloud_api_errors_total counter",
    ];
    if (operational)
      lines.push(
        "# HELP redroid_cloud_sessions Current web session rows by state.",
        "# TYPE redroid_cloud_sessions gauge",
        `redroid_cloud_sessions{state=\"active\"} ${operational.activeSessions}`,
        `redroid_cloud_sessions{state=\"revoked\"} ${operational.revokedSessions}`,
        `redroid_cloud_sessions{state=\"expired\"} ${operational.expiredSessions}`,
        "# HELP redroid_cloud_login_rate_limit_buckets Blocked shared login buckets.",
        "# TYPE redroid_cloud_login_rate_limit_buckets gauge",
        `redroid_cloud_login_rate_limit_buckets ${operational.blockedLoginBuckets}`,
        "# HELP redroid_cloud_audit_outbox Current audit outbox rows by state.",
        "# TYPE redroid_cloud_audit_outbox gauge",
        `redroid_cloud_audit_outbox{state=\"pending\"} ${operational.pendingOutbox}`,
        `redroid_cloud_audit_outbox{state=\"failed\"} ${operational.failedOutbox}`,
        "# HELP redroid_cloud_audit_outbox_oldest_pending_seconds Age of the oldest pending audit outbox row.",
        "# TYPE redroid_cloud_audit_outbox_oldest_pending_seconds gauge",
        `redroid_cloud_audit_outbox_oldest_pending_seconds ${operational.oldestPendingOutboxSeconds}`,
        "# HELP redroid_cloud_control_sessions Current control session rows by operational state.",
        "# TYPE redroid_cloud_control_sessions gauge",
        `redroid_cloud_control_sessions{state="active"} ${operational.activeControlSessions}`,
        `redroid_cloud_control_sessions{state="orphaned"} ${operational.orphanedControlSessions}`,
        "# HELP redroid_cloud_operations Current platform operations by operational state.",
        "# TYPE redroid_cloud_operations gauge",
        `redroid_cloud_operations{state="pending"} ${operational.pendingPlatformOperations}`,
        `redroid_cloud_operations{state="failed"} ${operational.failedPlatformOperations}`,
      );
    for (const [key, value] of [...this.requests.entries()].sort()) {
      const [method, route, status] = JSON.parse(key) as [
        string,
        string,
        number,
      ];
      const labels = `method=\"${escapeLabel(method)}\",route=\"${escapeLabel(route)}\",status=\"${status}\"`;
      lines.push(
        `redroid_cloud_http_requests_total{${labels}} ${value.count}`,
        `redroid_cloud_http_request_duration_seconds_sum{${labels}} ${value.durationSeconds}`,
      );
    }
    for (const [code, count] of [...this.errors.entries()].sort())
      lines.push(
        `redroid_cloud_api_errors_total{code="${escapeLabel(code)}"} ${count}`,
      );
    return `${lines.join("\n")}\n`;
  }
}
