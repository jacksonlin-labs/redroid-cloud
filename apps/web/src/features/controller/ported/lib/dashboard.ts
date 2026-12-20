/**
 * Service entries of the Controller dashboard that the console never shows.
 * STF is retired (ADR-021). Controllers since SR-T40 no longer report
 * `services.stf`, but an older one still does while the platform is deployed
 * ahead of it or after a Controller rollback; hiding it here keeps every page
 * that reads the dashboard from listing a service nobody operates any more.
 */
const RETIRED_SERVICES: ReadonlySet<string> = new Set(["stf"]);

export function withoutRetiredServices<
  T extends { services: Record<string, unknown> },
>(dashboard: T): T {
  return {
    ...dashboard,
    services: Object.fromEntries(
      Object.entries(dashboard.services).filter(
        ([name]) => !RETIRED_SERVICES.has(name),
      ),
    ),
  };
}
