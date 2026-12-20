import Anthropic from "@anthropic-ai/sdk";

import { AnthropicLlmTurn } from "./llm-anthropic.js";
import { OpenAiCompatibleLlmTurn } from "./llm-openai.js";
import { LlmProviderError, type LlmTurn, type LlmTurnConfig } from "./llm.js";

export const createLlmTurn = (config: LlmTurnConfig): LlmTurn => {
  if (config.provider === "anthropic") return AnthropicLlmTurn.connect(config);
  if (!config.endpoint)
    throw new LlmProviderError(
      "openai-compatible requires endpoint",
      null,
      false,
    );
  return OpenAiCompatibleLlmTurn.connect({
    apiKey: config.apiKey,
    endpoint: config.endpoint,
    modelId: config.modelId,
  });
};
