import { randomUUID } from "node:crypto";

import type {
  VisionMatchQuery,
  VisionMatchResult,
  VisionOcrHit,
  VisionOcrQuery,
  VisionOcrResult,
  VisionPort,
} from "./ports.js";

const CONTENT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const assertContentId = (value: string, label: string): string => {
  if (!CONTENT_ID.test(value)) throw new Error(`${label} 不是有效的 UUID`);
  return value.toLowerCase();
};

export type HttpVisionPortOptions = {
  baseUrl: string;
  fetch?: typeof fetch;
  /** When true, POST /ocr is offered as VisionPort.ocr. Default off. */
  ocr?: boolean;
};

const asNumber = (value: unknown, label: string): number => {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new Error(`vision-worker 响应缺少 ${label}`);
  return value;
};

const workerError = (
  action: string,
  status: number,
  parsed: unknown,
  raw: string,
): Error => {
  const message =
    parsed &&
    typeof parsed === "object" &&
    "error" in parsed &&
    typeof parsed.error === "string"
      ? parsed.error
      : raw.slice(0, 300);
  return new Error(`vision-worker ${action}失败：HTTP ${status} ${message}`);
};

const parseJson = async (
  response: Response,
  action: string,
): Promise<unknown> => {
  const raw = await response.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new Error(
      `vision-worker 返回了非 JSON：HTTP ${response.status} ${raw.slice(0, 300)}`,
    );
  }
  if (!response.ok) throw workerError(action, response.status, parsed, raw);
  return parsed;
};

const parseOcrHit = (value: unknown, index: number): VisionOcrHit => {
  if (!value || typeof value !== "object")
    throw new Error(`vision-worker OCR hits[${index}] 不是对象`);
  const body = value as Record<string, unknown>;
  if (typeof body.text !== "string" || body.text === "")
    throw new Error(`vision-worker OCR hits[${index}] 缺少 text`);
  return {
    text: body.text,
    score: asNumber(body.score, `hits[${index}].score`),
    x: asNumber(body.x, `hits[${index}].x`),
    y: asNumber(body.y, `hits[${index}].y`),
    width: asNumber(body.width, `hits[${index}].width`),
    height: asNumber(body.height, `hits[${index}].height`),
  };
};

/**
 * Seeds PNGs with PUT /content/{id} then calls POST /match with content ids.
 * The worker never talks to the device or the bridge. OCR is the same path
 * against POST /ocr, and is omitted unless options.ocr is true.
 */
export const createHttpVisionPort = (
  options: HttpVisionPortOptions,
): VisionPort => {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const fetchImpl = options.fetch ?? fetch;

  const putContent = async (contentId: string, body: Buffer): Promise<void> => {
    const id = assertContentId(contentId, "content id");
    const response = await fetchImpl(`${baseUrl}/content/${id}`, {
      method: "PUT",
      headers: { "content-type": "image/png" },
      body: new Uint8Array(body),
    });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(
        `vision-worker 写入内容失败：HTTP ${response.status} ${text.slice(0, 300)}`,
      );
    }
  };

  const port: VisionPort = {
    async match(query: VisionMatchQuery): Promise<VisionMatchResult> {
      const screenshotContentId = assertContentId(
        query.screenshotContentId,
        "screenshotContentId",
      );
      const templateContentId = assertContentId(
        query.templateContentId,
        "templateContentId",
      );
      await putContent(screenshotContentId, query.screenshotPng);
      if (query.templatePng)
        await putContent(templateContentId, query.templatePng);
      const response = await fetchImpl(`${baseUrl}/match`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          screenshotContentId,
          templateContentId,
          method: query.method ?? "template",
          ...(query.threshold !== undefined
            ? { threshold: query.threshold }
            : {}),
          ...(query.area ? { area: query.area } : {}),
        }),
      });
      const parsed = await parseJson(response, "匹配");
      if (!parsed || typeof parsed !== "object")
        throw new Error("vision-worker 响应不是对象");
      const body = parsed as Record<string, unknown>;
      if (typeof body.score !== "number" || !Number.isFinite(body.score))
        throw new Error("vision-worker 未命中也必须返回 score");
      const method = body.method === "feature" ? "feature" : "template";
      return {
        matched: body.matched === true,
        score: body.score,
        x: asNumber(body.x, "x"),
        y: asNumber(body.y, "y"),
        width: asNumber(body.width, "width"),
        height: asNumber(body.height, "height"),
        method,
      };
    },
  };

  if (options.ocr === true) {
    port.ocr = async (query: VisionOcrQuery): Promise<VisionOcrResult> => {
      const screenshotContentId = assertContentId(
        query.screenshotContentId,
        "screenshotContentId",
      );
      await putContent(screenshotContentId, query.screenshotPng);
      const response = await fetchImpl(`${baseUrl}/ocr`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          screenshotContentId,
          ...(query.text !== undefined ? { text: query.text } : {}),
          ...(query.textContains !== undefined
            ? { textContains: query.textContains }
            : {}),
          ...(query.textMatches !== undefined
            ? { textMatches: query.textMatches }
            : {}),
          ...(query.threshold !== undefined
            ? { threshold: query.threshold }
            : {}),
          ...(query.area ? { area: query.area } : {}),
        }),
      });
      const parsed = await parseJson(response, "OCR");
      if (!parsed || typeof parsed !== "object")
        throw new Error("vision-worker OCR 响应不是对象");
      const body = parsed as Record<string, unknown>;
      if (!Array.isArray(body.hits))
        throw new Error("vision-worker OCR 响应缺少 hits");
      return { hits: body.hits.map(parseOcrHit) };
    };
  }

  return port;
};

export const newScreenshotContentId = (): string => randomUUID();
