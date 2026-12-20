import { z } from "zod";

export const auditFilterSchema = z.object({ query: z.string() });
export type AuditFilters = z.infer<typeof auditFilterSchema>;
export type AuditFilterInput = z.input<typeof auditFilterSchema>;
export const defaultAuditFilters: AuditFilters = { query: "" };
