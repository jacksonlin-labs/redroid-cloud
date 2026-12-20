import type Anthropic from "@anthropic-ai/sdk";

export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5";
export const LLM_MAX_TOKENS = 16_000;

export class LlmProviderError extends Error {
  constructor(
    message: string,
    readonly cause: unknown,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "LlmProviderError";
  }
}

export type LlmStopReason = "end_turn" | "tool_use" | "max_tokens" | "refusal";

export type LlmToolUseBlock = {
  type: "tool_use";
  id: string;
  name: string;
  input: Record<string, unknown>;
};

export type LlmContentBlock =
  | { type: "text"; text: string }
  | LlmToolUseBlock
  | { type: "thinking"; thinking: string; signature: string }
  | { type: "redacted_thinking"; data: string };

export type LlmUserContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string }
  | {
      type: "tool_result";
      toolUseId: string;
      content: string;
      isError: boolean;
    };

export type LlmMessage =
  | { role: "user"; content: string | LlmUserContent[] }
  | { role: "assistant"; content: LlmContentBlock[] };

export type LlmTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

export type LlmToolResult = {
  toolUseId: string;
  content: string;
  isError: boolean;
};

export type LlmAssistantTurn = {
  stopReason: LlmStopReason;
  content: LlmContentBlock[];
  usage: { inputTokens: number; outputTokens: number };
};

export type LlmCompleteInput = {
  system?: string;
  messages: LlmMessage[];
  tools?: LlmTool[];
};

export interface LlmTurn {
  complete(input: LlmCompleteInput): Promise<LlmAssistantTurn>;
}

export const packToolResults = (
  results: readonly LlmToolResult[],
): { role: "user"; content: LlmUserContent[] } => ({
  role: "user",
  content: results.map((result) => ({
    type: "tool_result" as const,
    toolUseId: result.toolUseId,
    content: result.content,
    isError: result.isError,
  })),
});

export type LlmStopInspection =
  | { stopReason: "refusal" }
  | { stopReason: "max_tokens"; content: LlmContentBlock[] }
  | { stopReason: "tool_use"; toolUses: LlmToolUseBlock[] }
  | { stopReason: "end_turn"; content: LlmContentBlock[] };

export const readLlmStop = (turn: LlmAssistantTurn): LlmStopInspection => {
  switch (turn.stopReason) {
    case "refusal":
      return { stopReason: "refusal" };
    case "max_tokens":
      return { stopReason: "max_tokens", content: turn.content };
    case "tool_use":
      return {
        stopReason: "tool_use",
        toolUses: turn.content.filter(
          (block): block is LlmToolUseBlock => block.type === "tool_use",
        ),
      };
    case "end_turn":
      return { stopReason: "end_turn", content: turn.content };
  }
};

export const isPlainObject = (
  value: unknown,
): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export type LlmTurnConfig = {
  provider: "anthropic" | "openai-compatible";
  apiKey: string;
  modelId: string;
  endpoint: string | null;
};

export type AnthropicStreamFn = (body: Anthropic.MessageStreamParams) => {
  finalMessage: () => Promise<Anthropic.Message>;
};

export type JsonPoster = (
  url: string,
  headers: Record<string, string>,
  body: unknown,
) => Promise<unknown>;
