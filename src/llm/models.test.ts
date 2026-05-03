import { describe, it, expect } from "vitest";
import { getDefaultModel, getHighModel, listModelsFiltered, MODEL_CATALOG } from "./models.js";

describe("listModelsFiltered", () => {
  it("returns full catalog when provider omitted", () => {
    expect(listModelsFiltered()).toEqual(MODEL_CATALOG);
  });

  it("filters by provider", () => {
    const openai = listModelsFiltered("openai");
    expect(openai.every((m) => m.provider === "openai")).toBe(true);
    expect(openai.length).toBeGreaterThan(0);
  });
});

describe("getDefaultModel", () => {
  it("returns a catalog id for openai", () => {
    const id = getDefaultModel("openai");
    expect(typeof id).toBe("string");
    expect(id.length).toBeGreaterThan(0);
    expect(MODEL_CATALOG.some((m) => m.id === id && m.provider === "openai")).toBe(true);
  });

  it("returns a catalog id for anthropic", () => {
    const id = getDefaultModel("anthropic");
    expect(MODEL_CATALOG.some((m) => m.id === id && m.provider === "anthropic")).toBe(true);
  });
});

describe("getHighModel", () => {
  it("returns a high or both-tier model for each provider", () => {
    for (const provider of ["openai", "anthropic"] as const) {
      const id = getHighModel(provider);
      const entry = MODEL_CATALOG.find((m) => m.id === id);
      expect(entry).toBeDefined();
      expect(entry!.provider).toBe(provider);
      expect(["high", "both"]).toContain(entry!.recommendedLevel);
    }
  });
});
