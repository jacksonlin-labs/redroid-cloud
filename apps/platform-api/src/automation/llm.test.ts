import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";

import { AnthropicLlmTurn, mapAnthropicError } from "./llm-anthropic.js";
import {
  clickTool,
  openaiMaxTokens,
  openaiParallelTools,
  openaiRefusal,
  openaiSingleTool,
  recordedMaxTokens,
  recordedParallelTools,
  recordedRefusal,
  recordedSingleTool,
  waitTool,
} from "./llm-fixtures.js";
import { OpenAiCompatibleLlmTurn } from "./llm-openai.js";
import {
  DEFAULT_ANTHROPIC_MODEL,
  LLM_MAX_TOKENS,
  LlmProviderError,
  packToolResults,
  readLlmStop,
  type AnthropicStreamFn,
  type JsonPoster,
  type LlmAssistantTurn,
} from "./llm.js";

const tools = [clickTool, waitTool];

const anthropicTurn = (
  message: Anthropic.Message,
): {
  turn: AnthropicLlmTurn;
  calls: Anthropic.MessageStreamParams[];
} => {
  const calls: Anthropic.MessageStreamParams[] = [];
  const stream: AnthropicStreamFn = (body) => {
    calls.push(body);
    return { finalMessage: async () => message };
  };
  return {
    turn: new AnthropicLlmTurn(stream, DEFAULT_ANTHROPIC_MODEL),
    calls,
  };
};

const openaiTurn = (
  payload: unknown,
): {
  turn: OpenAiCompatibleLlmTurn;
  calls: Array<{ url: string; headers: Record<string, string>; body: unknown }>;
} => {
  const calls: Array<{
    url: string;
    headers: Record<string, string>;
    body: unknown;
  }> = [];
  const post: JsonPoster = async (url, headers, body) => {
    calls.push({ url, headers, body });
    return payload;
  };
  return {
    turn: new OpenAiCompatibleLlmTurn(
      post,
      "https://llm.example.invalid/v1/chat/completions",
      "sk-test-key",
      "gpt-test",
    ),
    calls,
  };
};

const completeOnce = async (turn: {
  complete: (input: {
    messages: Array<{ role: "user"; content: string }>;
    tools: typeof tools;
  }) => Promise<LlmAssistantTurn>;
}) =>
  turn.complete({
    messages: [{ role: "user", content: "打开设置" }],
    tools,
  });

describe("T18 LLM adapters", () => {
  it("maps a recorded single tool_use after reading stop_reason", async () => {
    const { turn, calls } = anthropicTurn(recordedSingleTool);
    const result = await completeOnce(turn);
    const inspected = readLlmStop(result);
    expect(inspected.stopReason).toBe("tool_use");
    if (inspected.stopReason !== "tool_use")
      throw new Error("expected tool_use");
    expect(inspected.toolUses).toEqual([
      {
        type: "tool_use",
        id: "toolu_click",
        name: "click_element",
        input: { text: "设置" },
      },
    ]);
    expect(calls[0]).toMatchObject({
      model: DEFAULT_ANTHROPIC_MODEL,
      max_tokens: LLM_MAX_TOKENS,
      thinking: { type: "adaptive" },
      output_config: { effort: "high" },
    });
    expect(JSON.stringify(calls[0])).not.toContain("budget_tokens");
    expect(calls[0]?.max_tokens).toBeGreaterThanOrEqual(16_000);
  });

  it("merges parallel tool results into one user message, including a failed tool", async () => {
    const packed = packToolResults([
      { toolUseId: "toolu_click", content: "clicked", isError: false },
      { toolUseId: "toolu_wait", content: "element gone", isError: true },
    ]);
    expect(packed).toEqual({
      role: "user",
      content: [
        {
          type: "tool_result",
          toolUseId: "toolu_click",
          content: "clicked",
          isError: false,
        },
        {
          type: "tool_result",
          toolUseId: "toolu_wait",
          content: "element gone",
          isError: true,
        },
      ],
    });

    const { turn, calls } = anthropicTurn(recordedParallelTools);
    const first = await completeOnce(turn);
    const inspected = readLlmStop(first);
    expect(inspected.stopReason).toBe("tool_use");
    if (inspected.stopReason !== "tool_use")
      throw new Error("expected tool_use");
    expect(inspected.toolUses).toHaveLength(2);

    await turn.complete({
      messages: [
        { role: "user", content: "打开设置" },
        { role: "assistant", content: first.content },
        packed,
      ],
      tools,
    });
    const followUp = calls[1];
    expect(followUp?.messages).toHaveLength(3);
    const userResults = followUp?.messages[2];
    expect(userResults).toEqual({
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_click",
          content: "clicked",
          is_error: false,
        },
        {
          type: "tool_result",
          tool_use_id: "toolu_wait",
          content: "element gone",
          is_error: true,
        },
      ],
    });
  });

  it("surfaces max_tokens and refusal from recorded Anthropic messages before content", async () => {
    const truncated = await completeOnce(anthropicTurn(recordedMaxTokens).turn);
    expect(readLlmStop(truncated)).toEqual({
      stopReason: "max_tokens",
      content: [{ type: "text", text: "Opening settings then" }],
    });
    const refused = await completeOnce(anthropicTurn(recordedRefusal).turn);
    expect(readLlmStop(refused)).toEqual({ stopReason: "refusal" });
  });

  it("maps OpenAI-compatible recorded fixtures the same way", async () => {
    const single = await completeOnce(openaiTurn(openaiSingleTool).turn);
    const singleStop = readLlmStop(single);
    expect(singleStop.stopReason).toBe("tool_use");
    if (singleStop.stopReason !== "tool_use")
      throw new Error("expected tool_use");
    expect(singleStop.toolUses).toEqual([
      {
        type: "tool_use",
        id: "call_click",
        name: "click_element",
        input: { text: "设置" },
      },
    ]);

    const { turn, calls } = openaiTurn(openaiParallelTools);
    const parallel = await completeOnce(turn);
    const parallelStop = readLlmStop(parallel);
    expect(parallelStop.stopReason).toBe("tool_use");
    if (parallelStop.stopReason !== "tool_use")
      throw new Error("expected tool_use");
    expect(parallelStop.toolUses).toHaveLength(2);
    const packed = packToolResults(
      parallelStop.toolUses.map((block, index) => ({
        toolUseId: block.id,
        content: index === 1 ? "element gone" : "clicked",
        isError: index === 1,
      })),
    );
    expect(packed.role).toBe("user");
    if (packed.role !== "user" || typeof packed.content === "string")
      throw new Error("expected packed tool results");
    expect(packed.content).toHaveLength(2);
    await turn.complete({
      messages: [
        { role: "user", content: "打开设置" },
        { role: "assistant", content: parallel.content },
        packed,
      ],
      tools,
    });
    const followUp = calls[1]?.body;
    expect(followUp).toMatchObject({
      model: "gpt-test",
      max_tokens: LLM_MAX_TOKENS,
    });
    const sentMessages = (followUp as { messages: Array<{ role: string }> })
      .messages;
    expect(
      sentMessages.filter((message) => message.role === "tool"),
    ).toHaveLength(2);

    expect(
      readLlmStop(await completeOnce(openaiTurn(openaiMaxTokens).turn)),
    ).toEqual({
      stopReason: "max_tokens",
      content: [{ type: "text", text: "Opening settings then" }],
    });
    expect(
      readLlmStop(await completeOnce(openaiTurn(openaiRefusal).turn)),
    ).toEqual({ stopReason: "refusal" });
  });

  it("maps Anthropic.RateLimitError without string matching", () => {
    const mapped = mapAnthropicError(
      new Anthropic.RateLimitError(
        429,
        { message: "slow down" },
        undefined,
        new Headers(),
      ),
    );
    expect(mapped).toBeInstanceOf(LlmProviderError);
    expect(mapped.retryable).toBe(true);
    expect(mapped.message).toBe("LLM rate limited");
  });
});

describe("provider error reasons", () => {
  it("keeps the provider's message and scrubs the key", async () => {
    const { providerReason } = await import("./llm-openai.js");
    const key = "sk-or-v1-0123456789abcdef";
    expect(
      providerReason(
        JSON.stringify({
          error: { message: "Insufficient credits", code: 402 },
        }),
        key,
      ),
    ).toBe(": Insufficient credits");
    expect(
      providerReason(
        JSON.stringify({ error: { message: `No auth for key ${key}` } }),
        key,
      ),
    ).toBe(": No auth for key [redacted]");
    expect(providerReason("upstream timed out", key)).toBe(
      ": upstream timed out",
    );
    expect(providerReason("", key)).toBe("");
  });
});
