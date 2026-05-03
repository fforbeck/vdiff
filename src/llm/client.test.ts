import { describe, it, expect, vi, beforeEach } from "vitest";
import type { LLMConfig, LLMProvider } from "./types.js";

const OpenAIClientMock = vi.hoisted(() =>
  vi.fn(function OpenAICtor(this: { provider: string; model: string }, apiKey: string, model: string) {
    this.provider = "openai";
    this.model = model;
    void apiKey;
  })
);

const AnthropicClientMock = vi.hoisted(() =>
  vi.fn(function AnthropicCtor(this: { provider: string; model: string }, apiKey: string, model: string) {
    this.provider = "anthropic";
    this.model = model;
    void apiKey;
  })
);

const getDefaultModelMock = vi.hoisted(() =>
  vi.fn((provider: LLMProvider) =>
    provider === "openai" ? "catalog-openai-default" : "catalog-anthropic-default"
  )
);

vi.mock("./openai.js", () => ({ OpenAIClient: OpenAIClientMock }));
vi.mock("./anthropic.js", () => ({ AnthropicClient: AnthropicClientMock }));
vi.mock("./models.js", () => ({ getDefaultModel: getDefaultModelMock }));

import { createLLMClient, detectProvider } from "./client.js";

describe("detectProvider", () => {
  it("detects anthropic when key starts with sk-ant-", () => {
    expect(detectProvider("sk-ant-api03-xx")).toBe("anthropic");
  });

  it("detects openai when key starts with sk- but not sk-ant-", () => {
    expect(detectProvider("sk-proj-abcd")).toBe("openai");
  });

  it("throws when prefix is unrecognized", () => {
    expect(() => detectProvider("Bearer xyz")).toThrow(/Could not detect LLM provider/);
  });
});

describe("createLLMClient", () => {
  beforeEach(() => {
    OpenAIClientMock.mockClear();
    AnthropicClientMock.mockClear();
    getDefaultModelMock.mockClear();
  });

  it("constructs OpenAIClient with explicit model", () => {
    const cfg: LLMConfig = { provider: "openai", apiKey: "sk-k", model: "gpt-4o" };
    const client = createLLMClient(cfg);
    expect(OpenAIClientMock).toHaveBeenCalledWith("sk-k", "gpt-4o");
    expect(client.provider).toBe("openai");
    expect(client.model).toBe("gpt-4o");
    expect(getDefaultModelMock).not.toHaveBeenCalled();
  });

  it("uses catalog default model when model omitted", () => {
    const cfg: LLMConfig = { provider: "anthropic", apiKey: "sk-ant-k" };
    const client = createLLMClient(cfg);
    expect(getDefaultModelMock).toHaveBeenCalledWith("anthropic");
    expect(AnthropicClientMock).toHaveBeenCalledWith("sk-ant-k", "catalog-anthropic-default");
    expect(client.model).toBe("catalog-anthropic-default");
  });

  it("throws for unsupported provider", () => {
    const cfg = {
      provider: "other",
      apiKey: "sk-x",
      model: "m",
    } as unknown as LLMConfig;
    expect(() => createLLMClient(cfg)).toThrow(/Unsupported LLM provider: other/);
  });
});
