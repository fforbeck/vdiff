import { describe, it, expect, vi, beforeEach } from "vitest";

const createMock = vi.fn();

vi.mock("openai", () => ({
  default: class {
    chat = {
      completions: {
        create: (...args: unknown[]) => createMock(...args),
      },
    };
    constructor(_opts: { apiKey: string }) {}
  },
}));

import { OpenAIClient } from "./openai.js";

describe("OpenAIClient", () => {
  beforeEach(() => {
    createMock.mockReset();
  });

  it("returns mapped content, stop finishReason, and usage", async () => {
    createMock.mockResolvedValue({
      choices: [
        {
          message: { content: "ok" },
          finish_reason: "stop",
        },
      ],
      usage: {
        prompt_tokens: 10,
        completion_tokens: 20,
        total_tokens: 30,
      },
    });

    const client = new OpenAIClient("sk-test", "gpt-4o-mini");
    expect(client.provider).toBe("openai");
    expect(client.model).toBe("gpt-4o-mini");

    const result = await client.complete({
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "hi" },
      ],
      temperature: 0.2,
      maxTokens: 100,
    });

    expect(result.content).toBe("ok");
    expect(result.finishReason).toBe("stop");
    expect(result.usage).toEqual({
      promptTokens: 10,
      completionTokens: 20,
      totalTokens: 30,
    });

    expect(createMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "gpt-4o-mini",
        temperature: 0.2,
        max_tokens: 100,
        messages: [
          { role: "system", content: "sys" },
          { role: "user", content: "hi" },
        ],
      })
    );
  });

  it("defaults temperature and max_tokens when omitted", async () => {
    createMock.mockResolvedValue({
      choices: [{ message: { content: "x" }, finish_reason: "stop" }],
    });
    const client = new OpenAIClient("sk-x");
    await client.complete({ messages: [{ role: "user", content: "u" }] });
    expect(createMock).toHaveBeenCalledWith(
      expect.objectContaining({
        temperature: 0.1,
        max_tokens: 4096,
      })
    );
  });

  it("maps finish_reason length and unknown", async () => {
    createMock.mockResolvedValueOnce({
      choices: [{ message: { content: "a" }, finish_reason: "length" }],
    });
    createMock.mockResolvedValueOnce({
      choices: [{ message: { content: "b" }, finish_reason: "tool_calls" }],
    });

    const client = new OpenAIClient("sk-x");
    expect((await client.complete({ messages: [] })).finishReason).toBe("length");
    expect((await client.complete({ messages: [] })).finishReason).toBe("unknown");
  });

  it("omits usage when API returns none", async () => {
    createMock.mockResolvedValue({
      choices: [{ message: { content: "z" }, finish_reason: "stop" }],
      usage: undefined,
    });
    const client = new OpenAIClient("sk-x");
    const result = await client.complete({ messages: [] });
    expect(result.usage).toBeUndefined();
  });

  it("throws when choice has no message content", async () => {
    createMock.mockResolvedValue({
      choices: [{ message: {}, finish_reason: "stop" }],
    });
    const client = new OpenAIClient("sk-x");
    await expect(client.complete({ messages: [] })).rejects.toThrow(/No response from OpenAI/);
  });
});
