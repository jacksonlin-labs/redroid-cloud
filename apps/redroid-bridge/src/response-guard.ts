import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * One JSON line for a request that could not be answered: the event, the
 * method and the path without its query (which can carry a download token),
 * the error's code and a bounded message. Never a body.
 */
export const logResponseFailure = (
  event: string,
  error: unknown,
  response: ServerResponse,
  request?: Pick<IncomingMessage, "method" | "url">,
): void => {
  const code = (error as { code?: unknown })?.code;
  process.stdout.write(
    `${JSON.stringify({
      event,
      ...(request
        ? {
            method: request.method ?? null,
            path: (request.url ?? "").split("?", 1)[0],
          }
        : {}),
      headersSent: response.headersSent,
      code: typeof code === "string" ? code : null,
      message: error instanceof Error ? error.message.slice(0, 256) : null,
    })}\n`,
  );
};

/**
 * A handler that fails after its response headers went out cannot answer
 * with an error any more: a second `writeHead` throws ERR_HTTP_HEADERS_SENT,
 * and one throw that escapes the request listener ends the bridge for every
 * user. This is the only way out of that state: log what failed and destroy
 * the response, so the client sees a truncated reply instead of a wrong one.
 *
 * Seen on LAN (SR-T37): `pipeline(file, response)` rejects with
 * ERR_STREAM_PREMATURE_CLOSE when nginx closes the upstream socket right
 * after the last byte — about 1 in 200 downloads on Linux, every byte
 * delivered.
 *
 * Returns false when the headers have not been sent: the caller still owns
 * the response and answers normally.
 */
export const abortStartedResponse = (
  response: ServerResponse,
  event: string,
  error: unknown,
  request?: Pick<IncomingMessage, "method" | "url">,
): boolean => {
  if (!response.headersSent) return false;
  logResponseFailure(event, error, response, request);
  response.destroy();
  return true;
};
