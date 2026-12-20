import type { VisionMatchQuery, VisionPort } from "@redroid/mcp-tools";

import type { AutomationContentRegistry } from "./contents.js";

/** The vision worker refuses content bodies over 16 MiB. */
const MAX_TEMPLATE_BYTES = 16 * 1024 * 1024;

/**
 * Lets image steps and find_image name a template uploaded through
 * POST /api/v1/automation/contents. The vision worker only knows content that
 * was PUT to it, and nothing in the platform put templates there: on LAN an
 * image step could not be pointed at any template at all. When the id is a
 * platform upload, its bytes ride along as templatePng (read once per port)
 * and the HTTP port seeds the worker; other ids pass through unchanged.
 */
export const withPlatformTemplates = (
  vision: VisionPort,
  contents: AutomationContentRegistry,
  ownerUserId?: string,
): VisionPort => {
  const loaded = new Map<string, Promise<Buffer>>();
  const load = (id: string): Promise<Buffer> => {
    const key = id.toLowerCase();
    let pending = loaded.get(key);
    if (!pending) {
      pending = (async () => {
        const record = await contents.require(key, ownerUserId);
        if (record.sizeBytes > MAX_TEMPLATE_BYTES)
          throw new Error(
            `模板图 ${record.fileName} 超过 ${MAX_TEMPLATE_BYTES} 字节`,
          );
        const chunks: Buffer[] = [];
        for await (const chunk of contents.openStream(record))
          chunks.push(Buffer.from(chunk as Buffer));
        return Buffer.concat(chunks);
      })();
      loaded.set(key, pending);
      pending.catch(() => loaded.delete(key));
    }
    return pending;
  };
  const port: VisionPort = {
    async match(query: VisionMatchQuery) {
      if (
        query.templatePng ||
        !(await contents.isPlatformContent(query.templateContentId))
      )
        return vision.match(query);
      return vision.match({
        ...query,
        templatePng: await load(query.templateContentId),
      });
    },
  };
  if (vision.ocr) port.ocr = vision.ocr.bind(vision);
  return port;
};
