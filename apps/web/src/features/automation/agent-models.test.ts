import { describe, expect, it } from "vitest";

import { createRequestFor, presetById, presetOf } from "./agent-models";

describe("Agent model presets", () => {
  it("drives OpenRouter through the openai-compatible adapter with its endpoint pinned", () => {
    expect(
      createRequestFor("openrouter", {
        name: "",
        modelId: " anthropic/claude-opus-5 ",
        endpoint: "https://ignored.example",
        apiKey: " sk-or-v1-abcdefghijklmnop ",
      }),
    ).toEqual({
      name: "openrouter anthropic/claude-opus-5",
      provider: "openai-compatible",
      modelId: "anthropic/claude-opus-5",
      endpoint: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-v1-abcdefghijklmnop",
    });
    expect(presetById("openrouter").defaultModelId).toBe(
      "anthropic/claude-opus-5",
    );
  });

  it("sends no endpoint for Anthropic and the operator's for a custom provider", () => {
    expect(
      createRequestFor("anthropic", {
        name: "direct",
        modelId: "claude-opus-5",
        endpoint: "https://ignored.example",
        apiKey: "sk-ant-abcdefghijklmnop",
      }),
    ).toEqual({
      name: "direct",
      provider: "anthropic",
      modelId: "claude-opus-5",
      apiKey: "sk-ant-abcdefghijklmnop",
    });
    expect(
      createRequestFor("openai-compatible", {
        name: "local",
        modelId: "qwen",
        endpoint: " https://llm.example/v1 ",
        apiKey: "k".repeat(20),
      }),
    ).toMatchObject({ endpoint: "https://llm.example/v1" });
  });

  it("recognises an existing OpenRouter config", () => {
    expect(
      presetOf({
        provider: "openai-compatible",
        endpoint: "https://openrouter.ai/api/v1/",
      }),
    ).toBe("openrouter");
    expect(presetOf({ provider: "anthropic", endpoint: null })).toBe(
      "anthropic",
    );
    expect(
      presetOf({ provider: "openai-compatible", endpoint: "https://x/v1" }),
    ).toBe("openai-compatible");
  });
});
