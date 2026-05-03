import type { LLMProvider } from "./types.js";

export interface ModelEntry {
  id: string;
  name: string;
  provider: LLMProvider;
  contextWindow: number;
  costTier: "low" | "medium" | "high";
  /** Default “thinking level” this model is intended for */
  recommendedLevel: "low" | "high" | "both";
}

export const MODEL_CATALOG: ModelEntry[] = [
  {
    id: "claude-haiku-4-5-20251001",
    name: "Claude Haiku 4.5",
    provider: "anthropic",
    contextWindow: 200_000,
    costTier: "low",
    recommendedLevel: "low",
  },
  {
    id: "claude-sonnet-4-5-20250929",
    name: "Claude Sonnet 4.5",
    provider: "anthropic",
    contextWindow: 200_000,
    costTier: "medium",
    recommendedLevel: "both",
  },
  {
    id: "claude-sonnet-4-6",
    name: "Claude Sonnet 4.6",
    provider: "anthropic",
    contextWindow: 1_000_000,
    costTier: "medium",
    recommendedLevel: "high",
  },
  {
    id: "claude-opus-4-7",
    name: "Claude Opus 4.7",
    provider: "anthropic",
    contextWindow: 1_000_000,
    costTier: "high",
    recommendedLevel: "high",
  },
  {
    id: "gpt-4o-mini",
    name: "GPT-4o mini",
    provider: "openai",
    contextWindow: 128_000,
    costTier: "low",
    recommendedLevel: "low",
  },
  {
    id: "gpt-4o",
    name: "GPT-4o",
    provider: "openai",
    contextWindow: 128_000,
    costTier: "medium",
    recommendedLevel: "high",
  },
  {
    id: "o3-mini",
    name: "o3-mini",
    provider: "openai",
    contextWindow: 128_000,
    costTier: "medium",
    recommendedLevel: "high",
  },
  {
    id: "gpt-4.1-mini",
    name: "GPT-4.1 mini",
    provider: "openai",
    contextWindow: 1_000_000,
    costTier: "low",
    recommendedLevel: "both",
  },
  {
    id: "gpt-4.1",
    name: "GPT-4.1",
    provider: "openai",
    contextWindow: 1_000_000,
    costTier: "medium",
    recommendedLevel: "high",
  },
];

function modelsFor(provider: LLMProvider): ModelEntry[] {
  return MODEL_CATALOG.filter((m) => m.provider === provider);
}

/** Default “low” / fast model for the provider (from catalog). */
export function getDefaultModel(provider: LLMProvider): string {
  const list = modelsFor(provider);
  const low = list.find((m) => m.recommendedLevel === "low");
  const both = list.find((m) => m.recommendedLevel === "both");
  return low?.id ?? both?.id ?? (provider === "anthropic" ? "claude-haiku-4-5-20251001" : "gpt-4o-mini");
}

/** Default “high” / thorough model for the provider (from catalog). */
export function getHighModel(provider: LLMProvider): string {
  const list = modelsFor(provider);
  const high = list.find((m) => m.recommendedLevel === "high");
  const both = list.find((m) => m.recommendedLevel === "both");
  return high?.id ?? both?.id ?? (provider === "anthropic" ? "claude-sonnet-4-6" : "gpt-4o");
}

export function listModelsFiltered(provider?: LLMProvider): ModelEntry[] {
  if (!provider) return [...MODEL_CATALOG];
  return modelsFor(provider);
}
