import { z } from "zod";

export const quarantineFilterSchema = z.object({
  status: z.enum(["", "reserved", "moved", "cleaning", "cleaned", "failed"]),
});

export type QuarantineFilters = z.infer<typeof quarantineFilterSchema>;
export type QuarantineFilterInput = z.input<typeof quarantineFilterSchema>;

export const defaultQuarantineFilters: QuarantineFilters = { status: "" };
