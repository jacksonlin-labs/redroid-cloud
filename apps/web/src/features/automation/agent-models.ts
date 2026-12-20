/**
 * Provider presets for the Agent model page, kept out of the component so the
 * mapping to the API's provider/endpoint pair can be tested.
 */

export type ModelPresetId = "openrouter" | "anthropic" | "openai-compatible";

export type ModelPreset = {
  id: ModelPresetId;
  provider: "anthropic" | "openai-compatible";
  /** Fixed for a hosted preset; null means the operator enters it. */
  endpoint: string | null;
  defaultModelId: string;
  suggestedModelIds: readonly string[];
  keyHint: string;
};

// OpenRouter speaks the OpenAI chat-completions protocol, so the platform's
// openai-compatible adapter drives it; its model ids carry a vendor prefix.
export const MODEL_PRESETS: readonly ModelPreset[] = [
  {
    id: "openrouter",
    provider: "openai-compatible",
    endpoint: "https://openrouter.ai/api/v1",
    defaultModelId: "anthropic/claude-opus-5",
    suggestedModelIds: [
      "anthropic/claude-opus-5",
      "anthropic/claude-opus-5.5",
      "anthropic/claude-sonnet-5",
      "anthropic/claude-fable-5.1",
      "anthropic/claude-haiku-4.5",
    ],
    keyHint: "sk-or-…",
  },
  {
    id: "anthropic",
    provider: "anthropic",
    endpoint: null,
    defaultModelId: "claude-opus-5",
    suggestedModelIds: [
      "claude-opus-5",
      "claude-sonnet-5",
      "claude-fable-5-1",
      "claude-haiku-4-5",
    ],
    keyHint: "sk-ant-…",
  },
  {
    id: "openai-compatible",
    provider: "openai-compatible",
    endpoint: null,
    defaultModelId: "",
    suggestedModelIds: [],
    keyHint: "",
  },
];

export const presetById = (id: ModelPresetId): ModelPreset =>
  MODEL_PRESETS.find((preset) => preset.id === id) ?? MODEL_PRESETS[0]!;

/** Which preset an existing config was made from, for display. */
export const presetOf = (config: {
  provider: "anthropic" | "openai-compatible";
  endpoint: string | null;
}): ModelPresetId => {
  if (config.provider === "anthropic") return "anthropic";
  const endpoint = (config.endpoint ?? "").replace(/\/+$/, "");
  return endpoint === "https://openrouter.ai/api/v1"
    ? "openrouter"
    : "openai-compatible";
};

/** The create request for a preset: hosted presets pin their endpoint. */
export const createRequestFor = (
  presetId: ModelPresetId,
  input: { name: string; modelId: string; endpoint: string; apiKey: string },
) => {
  const preset = presetById(presetId);
  const endpoint = preset.endpoint ?? input.endpoint.trim();
  return {
    name: input.name.trim() || `${presetId} ${input.modelId.trim()}`,
    provider: preset.provider,
    modelId: input.modelId.trim(),
    ...(preset.provider === "openai-compatible" && endpoint
      ? { endpoint }
      : {}),
    apiKey: input.apiKey.trim(),
  };
};
