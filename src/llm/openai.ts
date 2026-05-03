import OpenAI from "openai";
import type { LLMClient, LLMCompletionOptions, LLMCompletionResult } from "./types.js";

export class OpenAIClient implements LLMClient {
  private client: OpenAI;
  public readonly provider = "openai";
  public readonly model: string;

  constructor(apiKey: string, model: string = "gpt-4o") {
    this.client = new OpenAI({ apiKey });
    this.model = model;
  }

  async complete(options: LLMCompletionOptions): Promise<LLMCompletionResult> {
    const response = await this.client.chat.completions.create({
      model: this.model,
      messages: options.messages.map((m) => ({
        role: m.role,
        content: m.content,
      })),
      temperature: options.temperature ?? 0.1,
      max_tokens: options.maxTokens ?? 4096,
    });

    const choice = response.choices[0];
    if (!choice?.message?.content) {
      throw new Error("No response from OpenAI");
    }

    return {
      content: choice.message.content,
      finishReason: choice.finish_reason === "stop" ? "stop"
                  : choice.finish_reason === "length" ? "length"
                  : "unknown",
      usage: response.usage
        ? {
            promptTokens: response.usage.prompt_tokens,
            completionTokens: response.usage.completion_tokens,
            totalTokens: response.usage.total_tokens,
          }
        : undefined,
    };
  }
}
