import {
  LLM_MAX_TOKENS,
  LlmProviderError,
  isPlainObject,
  type JsonPoster,
  type LlmAssistantTurn,
  type LlmCompleteInput,
  type LlmContentBlock,
  type LlmMessage,
  type LlmStopReason,
  type LlmTool,
  type LlmTurn,
  type LlmUserContent,
} from "./llm.js";

/**
 * The provider's own explanation ("invalid API key", "insufficient credits",
 * "model not found"): a bare status code sends an operator to guess. The key
 * is scrubbed in case a provider echoes it back.
 */
export const providerReason = (body: string, apiKey: string): string => {
  let reason = body;
  try {
    const parsed = JSON.parse(body) as {
      error?: { message?: unknown } | string;
      message?: unknown;
    };
    const message =
      typeof parsed.error === "string"
        ? parsed.error
        : (parsed.error?.message ?? parsed.message);
    if (typeof message === "string" && message.trim() !== "") reason = message;
  } catch {
    /* not JSON: keep the raw text */
  }
  reason = reason.replace(/\s+/g, " ").trim();
  if (apiKey.length >= 8) reason = reason.split(apiKey).join("[redacted]");
  return reason === "" ? "" : `: ${reason.slice(0, 300)}`;
};

const completionsUrl = (endpoint: string): string => {
  const trimmed = endpoint.replace(/\/$/, "");
  return trimmed.endsWith("/chat/completions")
    ? trimmed
    : `${trimmed}/chat/completions`;
};

const toOpenAiTools = (tools: LlmTool[]) =>
  tools.map((tool) => ({
    type: "function" as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    },
  }));

const toOpenAiMessages = (messages: LlmMessage[]): unknown[] => {
  const out: unknown[] = [];
  for (const message of messages) {
    if (message.role === "assistant") {
      const toolCalls = message.content.filter(
        (block) => block.type === "tool_use",
      );
      const text = message.content
        .filter((block) => block.type === "text")
        .map((block) => (block.type === "text" ? block.text : ""))
        .join("");
      out.push({
        role: "assistant",
        content: text.length > 0 ? text : null,
        ...(toolCalls.length > 0
          ? {
              tool_calls: toolCalls.map((block) => ({
                id: block.id,
                type: "function",
                function: {
                  name: block.name,
                  arguments: JSON.stringify(block.input),
                },
              })),
            }
          : {}),
      });
      continue;
    }
    if (typeof message.content === "string") {
      out.push({ role: "user", content: message.content });
      continue;
    }
    const toolResults = message.content.filter(
      (block): block is Extract<LlmUserContent, { type: "tool_result" }> =>
        block.type === "tool_result",
    );
    const rest = message.content.filter(
      (block) => block.type !== "tool_result",
    );
    if (toolResults.length > 0) {
      for (const result of toolResults) {
        out.push({
          role: "tool",
          tool_call_id: result.toolUseId,
          content: result.isError ? `ERROR: ${result.content}` : result.content,
        });
      }
    }
    if (rest.length === 0) continue;
    const parts: unknown[] = [];
    for (const block of rest) {
      if (block.type === "text") {
        parts.push({ type: "text", text: block.text });
        continue;
      }
      parts.push({
        type: "image_url",
        image_url: {
          url: `data:${block.mimeType};base64,${block.data}`,
        },
      });
    }
    out.push({
      role: "user",
      content: parts,
    });
  }
  return out;
};

const readString = (value: unknown, field: string): string => {
  if (typeof value !== "string" || value.length === 0)
    throw new LlmProviderError(`OpenAI response missing ${field}`, null, false);
  return value;
};

const toStopReason = (finishReason: string | null): LlmStopReason => {
  switch (finishReason) {
    case "tool_calls":
    case "function_call":
      return "tool_use";
    case "length":
      return "max_tokens";
    case "content_filter":
      return "refusal";
    case "stop":
    case null:
      return "end_turn";
    default:
      return "end_turn";
  }
};

const parseToolArguments = (raw: string): Record<string, unknown> => {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isPlainObject(parsed)) return parsed;
  } catch (error) {
    throw new LlmProviderError(
      "OpenAI tool arguments are not JSON",
      error,
      false,
    );
  }
  throw new LlmProviderError(
    "OpenAI tool arguments are not an object",
    null,
    false,
  );
};

const toTurn = (payload: unknown): LlmAssistantTurn => {
  if (!isPlainObject(payload))
    throw new LlmProviderError("OpenAI response is not an object", null, false);
  const choices = payload.choices;
  if (!Array.isArray(choices) || !isPlainObject(choices[0]))
    throw new LlmProviderError("OpenAI response missing choices", null, false);
  const choice = choices[0];
  const finishReason =
    typeof choice.finish_reason === "string" ? choice.finish_reason : null;
  const stopReason = toStopReason(finishReason);
  const message = isPlainObject(choice.message) ? choice.message : {};
  const content: LlmContentBlock[] = [];
  if (typeof message.content === "string" && message.content.length > 0)
    content.push({ type: "text", text: message.content });
  const toolCalls = message.tool_calls;
  if (Array.isArray(toolCalls)) {
    for (const call of toolCalls) {
      if (!isPlainObject(call))
        throw new LlmProviderError(
          "OpenAI tool_call is not an object",
          null,
          false,
        );
      const fn = isPlainObject(call.function) ? call.function : {};
      content.push({
        type: "tool_use",
        id: readString(call.id, "tool_call.id"),
        name: readString(fn.name, "tool_call.function.name"),
        input: parseToolArguments(
          readString(fn.arguments, "tool_call.function.arguments"),
        ),
      });
    }
  }
  const usage = isPlainObject(payload.usage) ? payload.usage : {};
  return {
    stopReason,
    content,
    usage: {
      inputTokens:
        typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : 0,
      outputTokens:
        typeof usage.completion_tokens === "number"
          ? usage.completion_tokens
          : 0,
    },
  };
};

export class OpenAiCompatibleLlmTurn implements LlmTurn {
  constructor(
    private readonly post: JsonPoster,
    private readonly url: string,
    private readonly apiKey: string,
    private readonly model: string,
  ) {}

  static connect(config: {
    apiKey: string;
    endpoint: string;
    modelId: string;
  }): OpenAiCompatibleLlmTurn {
    return new OpenAiCompatibleLlmTurn(
      async (url, headers, body) => {
        const response = await fetch(url, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        });
        const text = await response.text();
        if (!response.ok)
          throw new LlmProviderError(
            `OpenAI-compatible provider returned ${response.status}${providerReason(text, config.apiKey)}`,
            null,
            response.status === 429,
          );
        try {
          return JSON.parse(text) as unknown;
        } catch (error) {
          throw new LlmProviderError(
            "OpenAI-compatible provider returned non-JSON",
            error,
            false,
          );
        }
      },
      completionsUrl(config.endpoint),
      config.apiKey,
      config.modelId,
    );
  }

  async complete(input: LlmCompleteInput): Promise<LlmAssistantTurn> {
    const messages: unknown[] = [];
    if (input.system) messages.push({ role: "system", content: input.system });
    messages.push(...toOpenAiMessages(input.messages));
    const body = {
      model: this.model,
      max_tokens: LLM_MAX_TOKENS,
      messages,
      ...(input.tools && input.tools.length > 0
        ? { tools: toOpenAiTools(input.tools) }
        : {}),
    };
    try {
      const payload = await this.post(
        this.url,
        {
          authorization: `Bearer ${this.apiKey}`,
          "content-type": "application/json",
        },
        body,
      );
      return toTurn(payload);
    } catch (error) {
      if (error instanceof LlmProviderError) throw error;
      throw new LlmProviderError("LLM provider unreachable", error, true);
    }
  }
}
