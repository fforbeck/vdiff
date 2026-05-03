export interface LLMMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface LLMCompletionOptions {
  messages: LLMMessage[];
  temperature?: number;
  maxTokens?: number;
}

/**
 * Why the LLM stopped generating.
 * - "stop"    — natural completion (Anthropic: end_turn, OpenAI: stop)
 * - "length"  — hit max_tokens limit; response is truncated (both providers)
 * - "unknown" — unmapped stop reason
 */
export type FinishReason = "stop" | "length" | "unknown";

export interface LLMCompletionResult {
  content: string;
  finishReason: FinishReason;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
}

export interface LLMClient {
  complete(options: LLMCompletionOptions): Promise<LLMCompletionResult>;
  readonly provider: string;
  readonly model: string;
}

export type LLMProvider = "openai" | "anthropic";

export interface LLMConfig {
  provider: LLMProvider;
  apiKey: string;
  model?: string;
}
