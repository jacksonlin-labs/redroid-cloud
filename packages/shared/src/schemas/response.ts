import { z } from "zod";

import { errorCodeSchema } from "../errors.js";

export const responseMetaSchema = z.object({
  requestId: z.string().min(1),
  correlationId: z.string().min(1),
});

export const paginationSchema = z.object({
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  total: z.number().int().nonnegative(),
});

export const apiSuccessSchema = <T extends z.ZodType>(data: T) =>
  z.object({ data, meta: responseMetaSchema });

export const apiListSuccessSchema = <T extends z.ZodType>(item: T) =>
  z.object({
    data: z.array(item),
    pagination: paginationSchema,
    meta: responseMetaSchema,
  });

export const apiErrorSchema = z.object({
  error: z.object({
    code: errorCodeSchema,
    message: z.string().min(1),
    details: z.record(z.string(), z.unknown()).optional(),
    retryable: z.boolean(),
  }),
  meta: responseMetaSchema,
});

export type ResponseMeta = z.infer<typeof responseMetaSchema>;
export type Pagination = z.infer<typeof paginationSchema>;
export type ApiSuccess<T> = { data: T; meta: ResponseMeta };
export type ApiListSuccess<T> = {
  data: T[];
  pagination: Pagination;
  meta: ResponseMeta;
};
export type ApiError = z.infer<typeof apiErrorSchema>;
