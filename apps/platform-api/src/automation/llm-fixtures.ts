import type Anthropic from "@anthropic-ai/sdk";

const usage = (inputTokens: number, outputTokens: number): Anthropic.Usage => ({
  input_tokens: inputTokens,
  output_tokens: outputTokens,
  cache_creation: null,
  cache_creation_input_tokens: null,
  cache_read_input_tokens: null,
  inference_geo: null,
  output_tokens_details: null,
  server_tool_use: null,
  service_tier: null,
});

const recorded = (
  stopReason: Anthropic.StopReason,
  content: Anthropic.ContentBlock[],
  stopDetails: Anthropic.RefusalStopDetails | null = null,
): Anthropic.Message => ({
  id: "msg_recorded",
  type: "message",
  role: "assistant",
  model: "claude-opus-5",
  content,
  stop_reason: stopReason,
  stop_sequence: null,
  stop_details: stopDetails,
  container: null,
  usage: usage(24, 18),
});

export const recordedSingleTool: Anthropic.Message = recorded("tool_use", [
  {
    type: "thinking",
    thinking: "Need to open settings.",
    signature: "sig_recorded_think",
  },
  {
    type: "tool_use",
    id: "toolu_click",
    name: "click_element",
    input: { text: "设置" },
    caller: { type: "direct" },
  },
]);

export const recordedParallelTools: Anthropic.Message = recorded("tool_use", [
  {
    type: "tool_use",
    id: "toolu_click",
    name: "click_element",
    input: { text: "设置" },
    caller: { type: "direct" },
  },
  {
    type: "tool_use",
    id: "toolu_wait",
    name: "wait_for",
    input: { text: "语言" },
    caller: { type: "direct" },
  },
]);

export const recordedMaxTokens: Anthropic.Message = recorded("max_tokens", [
  { type: "text", text: "Opening settings then", citations: null },
]);

export const recordedRefusal: Anthropic.Message = recorded("refusal", [], {
  type: "refusal",
  category: "general_harms",
  explanation: "recorded classifier refusal",
});

export const openaiSingleTool = {
  choices: [
    {
      finish_reason: "tool_calls",
      message: {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_click",
            type: "function",
            function: {
              name: "click_element",
              arguments: JSON.stringify({ text: "设置" }),
            },
          },
        ],
      },
    },
  ],
  usage: { prompt_tokens: 11, completion_tokens: 7 },
};

export const openaiParallelTools = {
  choices: [
    {
      finish_reason: "tool_calls",
      message: {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_click",
            type: "function",
            function: {
              name: "click_element",
              arguments: JSON.stringify({ text: "设置" }),
            },
          },
          {
            id: "call_wait",
            type: "function",
            function: {
              name: "wait_for",
              arguments: JSON.stringify({ text: "语言" }),
            },
          },
        ],
      },
    },
  ],
  usage: { prompt_tokens: 11, completion_tokens: 9 },
};

export const openaiMaxTokens = {
  choices: [
    {
      finish_reason: "length",
      message: { role: "assistant", content: "Opening settings then" },
    },
  ],
  usage: { prompt_tokens: 8, completion_tokens: 16 },
};

export const openaiRefusal = {
  choices: [
    {
      finish_reason: "content_filter",
      message: { role: "assistant", content: "" },
    },
  ],
  usage: { prompt_tokens: 8, completion_tokens: 0 },
};

export const clickTool = {
  name: "click_element",
  description: "Click a UI node.",
  inputSchema: {
    type: "object",
    properties: { text: { type: "string" } },
    required: ["text"],
  },
};

export const waitTool = {
  name: "wait_for",
  description: "Wait until a UI node exists.",
  inputSchema: {
    type: "object",
    properties: { text: { type: "string" } },
    required: ["text"],
  },
};
