import Anthropic from "@anthropic-ai/sdk";

import {
  DEFAULT_ANTHROPIC_MODEL,
  LLM_MAX_TOKENS,
  LlmProviderError,
  isPlainObject,
  type AnthropicStreamFn,
  type LlmAssistantTurn,
  type LlmCompleteInput,
  type LlmContentBlock,
  type LlmMessage,
  type LlmStopReason,
  type LlmTool,
  type LlmTurn,
  type LlmUserContent,
} from "./llm.js";

const toStopReason = (reason: Anthropic.StopReason | null): LlmStopReason => {
  if (reason === null)
    throw new LlmProviderError("LLM response missing stop_reason", null, false);
  switch (reason) {
    case "tool_use":
    case "end_turn":
    case "max_tokens":
    case "refusal":
      return reason;
    case "stop_sequence":
    case "pause_turn":
      return "end_turn";
    case "model_context_window_exceeded":
      return "max_tokens";
  }
};

const toToolInput = (value: unknown): Record<string, unknown> => {
  if (isPlainObject(value)) return value;
  throw new LlmProviderError("tool_use input is not an object", null, false);
};

const toContent = (blocks: Anthropic.ContentBlock[]): LlmContentBlock[] => {
  const content: LlmContentBlock[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case "text":
        content.push({ type: "text", text: block.text });
        break;
      case "thinking":
        content.push({
          type: "thinking",
          thinking: block.thinking,
          signature: block.signature,
        });
        break;
      case "redacted_thinking":
        content.push({ type: "redacted_thinking", data: block.data });
        break;
      case "tool_use":
        content.push({
          type: "tool_use",
          id: block.id,
          name: block.name,
          input: toToolInput(block.input),
        });
        break;
      default:
        throw new LlmProviderError(
          `unsupported Anthropic content block: ${block.type}`,
          null,
          false,
        );
    }
  }
  return content;
};

const toAnthropicTool = (tool: LlmTool): Anthropic.Tool => {
  if (tool.inputSchema.type !== "object")
    throw new LlmProviderError(
      `tool ${tool.name} inputSchema.type must be object`,
      null,
      false,
    );
  const required = tool.inputSchema.required;
  return {
    name: tool.name,
    description: tool.description,
    input_schema: {
      type: "object",
      properties: tool.inputSchema.properties ?? {},
      ...(Array.isArray(required)
        ? {
            required: required.filter(
              (item): item is string => typeof item === "string",
            ),
          }
        : {}),
    },
  };
};

const ANTHROPIC_IMAGE_MIME = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
] as const;

type AnthropicImageMime = (typeof ANTHROPIC_IMAGE_MIME)[number];

const toAnthropicImageMime = (value: string): AnthropicImageMime => {
  for (const mime of ANTHROPIC_IMAGE_MIME) {
    if (mime === value) return mime;
  }
  throw new LlmProviderError(
    `unsupported image mime type: ${value}`,
    null,
    false,
  );
};

const toUserBlocks = (
  content: LlmUserContent[],
): Anthropic.ContentBlockParam[] =>
  content.map((block) => {
    switch (block.type) {
      case "text":
        return { type: "text", text: block.text };
      case "image":
        return {
          type: "image",
          source: {
            type: "base64",
            media_type: toAnthropicImageMime(block.mimeType),
            data: block.data,
          },
        };
      case "tool_result":
        return {
          type: "tool_result",
          tool_use_id: block.toolUseId,
          content: block.content,
          is_error: block.isError,
        };
    }
  });

const toAssistantBlocks = (
  content: LlmContentBlock[],
): Anthropic.ContentBlockParam[] =>
  content.map((block) => {
    switch (block.type) {
      case "text":
        return { type: "text", text: block.text };
      case "thinking":
        return {
          type: "thinking",
          thinking: block.thinking,
          signature: block.signature,
        };
      case "redacted_thinking":
        return { type: "redacted_thinking", data: block.data };
      case "tool_use":
        return {
          type: "tool_use",
          id: block.id,
          name: block.name,
          input: block.input,
        };
    }
  });

const toAnthropicMessages = (
  messages: LlmMessage[],
): Anthropic.MessageParam[] =>
  messages.map((message) => {
    if (message.role === "user") {
      return {
        role: "user",
        content:
          typeof message.content === "string"
            ? message.content
            : toUserBlocks(message.content),
      };
    }
    return { role: "assistant", content: toAssistantBlocks(message.content) };
  });

export const mapAnthropicError = (error: unknown): LlmProviderError => {
  if (error instanceof LlmProviderError) return error;
  if (error instanceof Anthropic.RateLimitError)
    return new LlmProviderError("LLM rate limited", error, true);
  if (error instanceof Anthropic.APIConnectionError)
    return new LlmProviderError("LLM provider unreachable", error, true);
  if (error instanceof Anthropic.APIError)
    return new LlmProviderError("LLM provider error", error, false);
  return new LlmProviderError("LLM provider error", error, false);
};

export class AnthropicLlmTurn implements LlmTurn {
  constructor(
    private readonly stream: AnthropicStreamFn,
    private readonly model: string,
  ) {}

  static connect(config: {
    apiKey: string;
    endpoint: string | null;
    modelId: string;
  }): AnthropicLlmTurn {
    const client = new Anthropic({
      apiKey: config.apiKey,
      ...(config.endpoint ? { baseURL: config.endpoint } : {}),
    });
    return new AnthropicLlmTurn(
      (body) => client.messages.stream(body),
      config.modelId || DEFAULT_ANTHROPIC_MODEL,
    );
  }

  async complete(input: LlmCompleteInput): Promise<LlmAssistantTurn> {
    const body: Anthropic.MessageStreamParams = {
      model: this.model,
      max_tokens: LLM_MAX_TOKENS,
      thinking: { type: "adaptive" },
      output_config: { effort: "high" },
      messages: toAnthropicMessages(input.messages),
      ...(input.system ? { system: input.system } : {}),
      ...(input.tools && input.tools.length > 0
        ? { tools: input.tools.map(toAnthropicTool) }
        : {}),
    };
    try {
      const message = await this.stream(body).finalMessage();
      const stopReason = toStopReason(message.stop_reason);
      return {
        stopReason,
        content: toContent(message.content),
        usage: {
          inputTokens: message.usage.input_tokens,
          outputTokens: message.usage.output_tokens,
        },
      };
    } catch (error) {
      throw mapAnthropicError(error);
    }
  }
}
