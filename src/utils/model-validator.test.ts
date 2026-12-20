import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { validateModels } from "./model-validator";

const { generateCode, show } = vi.hoisted(() => ({ generateCode: vi.fn(), show: vi.fn() }));
vi.mock("../llms", () => ({ getLLMProvider: vi.fn(async () => ({ generateCode })) }));
vi.mock("../llms/ollama", () => ({ createOllamaClient: () => ({ show }) }));

beforeEach(() => {
  generateCode.mockReset();
  show.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("model validation diagnostics", () => {
  it("preserves credit failures instead of declaring the model invalid", async () => {
    const error = Object.assign(new Error("OpenRouter HTTP 402: Add credits or use a funded key"), { status: 402 });
    generateCode.mockRejectedValue(error);
    await expect(validateModels("openrouter", ["stepfun/step-5-preview"])).rejects.toBe(error);
  });

  it("keeps a genuinely unavailable model out of the valid list", async () => {
    generateCode.mockRejectedValue(Object.assign(new Error("model not found"), { status: 404 }));
    expect(await validateModels("openrouter", ["missing-model"])).toEqual([]);
  });

  it("still runs valid models when another model has a validation error", async () => {
    generateCode.mockRejectedValueOnce(new Error("connection failed")).mockResolvedValueOnce("test");
    expect(await validateModels("openrouter", ["unreachable", "working"])).toEqual(["working"]);
  });
});

describe("Ollama model validation", () => {
  it("checks that the model exists without generating", async () => {
    show.mockResolvedValue({});
    expect(await validateModels("ollama", ["medgemma2:e4b-q8_0"])).toEqual(["medgemma2:e4b-q8_0"]);
    expect(show).toHaveBeenCalledWith({ model: "medgemma2:e4b-q8_0" });
    expect(generateCode).not.toHaveBeenCalled();
  });

  it("keeps a model Ollama doesn't have out of the valid list", async () => {
    show.mockRejectedValue(Object.assign(new Error("model 'missing:latest' not found"), { status_code: 404 }));
    expect(await validateModels("ollama", ["missing:latest"])).toEqual([]);
  });

  it("preserves an unreachable host error", async () => {
    const error = new Error("fetch failed");
    show.mockRejectedValue(error);
    await expect(validateModels("ollama", ["gpt-oss:20b"])).rejects.toBe(error);
  });
});
