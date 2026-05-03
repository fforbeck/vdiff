import type { LLMClient, LLMConfig, LLMProvider } from "./types.js";
import { getDefaultModel } from "./models.js";
import { OpenAIClient } from "./openai.js";
import { AnthropicClient } from "./anthropic.js";

export function createLLMClient(config: LLMConfig): LLMClient {
  const model = config.model ?? getDefaultModel(config.provider);

  switch (config.provider) {
    case "openai":
      return new OpenAIClient(config.apiKey, model);
    case "anthropic":
      return new AnthropicClient(config.apiKey, model);
    default:
      throw new Error(`Unsupported LLM provider: ${config.provider}`);
  }
}

export function detectProvider(apiKey: string): LLMProvider {
  if (apiKey.startsWith("sk-ant-")) {
    return "anthropic";
  }
  if (apiKey.startsWith("sk-")) {
    return "openai";
  }
  throw new Error(
    "Could not detect LLM provider from API key. Please set llm.provider explicitly."
  );
}
