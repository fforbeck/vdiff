import Anthropic from "@anthropic-ai/sdk";
import type { LLMClient, LLMCompletionOptions, LLMCompletionResult } from "./types.js";

export class AnthropicClient implements LLMClient {
  private client: Anthropic;
  public readonly provider = "anthropic";
  public readonly model: string;

  constructor(apiKey: string, model: string = "claude-sonnet-4-20250514") {
    this.client = new Anthropic({ apiKey });
    this.model = model;
  }

  async complete(options: LLMCompletionOptions): Promise<LLMCompletionResult> {
    const systemMessage = options.messages.find((m) => m.role === "system");
    const userMessages = options.messages.filter((m) => m.role !== "system");

    const response = await this.client.messages.create({
      model: this.model,
      max_tokens: options.maxTokens ?? 4096,
      system: systemMessage?.content,
      messages: userMessages.map((m) => ({
        role: m.role as "user" | "assistant",
        content: m.content,
      })),
    });

    const textBlock = response.content.find((block) => block.type === "text");
    if (!textBlock || textBlock.type !== "text") {
      throw new Error("No text response from Anthropic");
    }

    return {
      content: textBlock.text,
      finishReason: response.stop_reason === "end_turn" ? "stop"
                  : response.stop_reason === "max_tokens" ? "length"
                  : "unknown",
      usage: {
        promptTokens: response.usage.input_tokens,
        completionTokens: response.usage.output_tokens,
        totalTokens: response.usage.input_tokens + response.usage.output_tokens,
      },
    };
  }
}
