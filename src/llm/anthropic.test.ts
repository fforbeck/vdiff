import { describe, it, expect, vi, beforeEach } from "vitest";

const messagesCreateMock = vi.fn();

vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = {
      create: (...args: unknown[]) => messagesCreateMock(...args),
    };
    constructor(_opts: { apiKey: string }) {}
  },
}));

import { AnthropicClient } from "./anthropic.js";

describe("AnthropicClient", () => {
  beforeEach(() => {
    messagesCreateMock.mockReset();
  });

  it("splits system vs user messages and returns text content", async () => {
    messagesCreateMock.mockResolvedValue({
      content: [{ type: "text", text: "answer" }],
      stop_reason: "end_turn",
      usage: { input_tokens: 5, output_tokens: 7 },
    });

    const client = new AnthropicClient("sk-ant-test", "claude-test");
    expect(client.provider).toBe("anthropic");
    expect(client.model).toBe("claude-test");

    const result = await client.complete({
      messages: [
        { role: "system", content: "You are helpful" },
        { role: "user", content: "Hello" },
      ],
      maxTokens: 500,
    });

    expect(messagesCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "claude-test",
        max_tokens: 500,
        system: "You are helpful",
        messages: [{ role: "user", content: "Hello" }],
      })
    );

    expect(result.content).toBe("answer");
    expect(result.finishReason).toBe("stop");
    expect(result.usage).toEqual({
      promptTokens: 5,
      completionTokens: 7,
      totalTokens: 12,
    });
  });

  it("defaults max_tokens when omitted", async () => {
    messagesCreateMock.mockResolvedValue({
      content: [{ type: "text", text: "x" }],
      stop_reason: "end_turn",
      usage: { input_tokens: 1, output_tokens: 1 },
    });
    const client = new AnthropicClient("sk-ant-x");
    await client.complete({ messages: [{ role: "user", content: "u" }] });
    expect(messagesCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({ max_tokens: 4096 })
    );
  });

  it("maps stop_reason max_tokens to length", async () => {
    messagesCreateMock.mockResolvedValue({
      content: [{ type: "text", text: "t" }],
      stop_reason: "max_tokens",
      usage: { input_tokens: 1, output_tokens: 1 },
    });
    const client = new AnthropicClient("sk-ant-x");
    const result = await client.complete({ messages: [{ role: "user", content: "u" }] });
    expect(result.finishReason).toBe("length");
  });

  it("maps other stop_reason to unknown", async () => {
    messagesCreateMock.mockResolvedValue({
      content: [{ type: "text", text: "t" }],
      stop_reason: "refusal",
      usage: { input_tokens: 1, output_tokens: 1 },
    });
    const client = new AnthropicClient("sk-ant-x");
    const result = await client.complete({ messages: [{ role: "user", content: "u" }] });
    expect(result.finishReason).toBe("unknown");
  });

  it("throws when no text block in response", async () => {
    messagesCreateMock.mockResolvedValue({
      content: [{ type: "tool_use", id: "1", name: "x", input: {} }],
      stop_reason: "end_turn",
      usage: { input_tokens: 1, output_tokens: 1 },
    });
    const client = new AnthropicClient("sk-ant-x");
    await expect(client.complete({ messages: [{ role: "user", content: "u" }] })).rejects.toThrow(
      /No text response from Anthropic/
    );
  });
});
