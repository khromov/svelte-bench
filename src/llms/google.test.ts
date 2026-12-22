// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GoogleGenAIProvider } from "./google";
import { DEFAULT_SYSTEM_PROMPT, DEFAULT_SYSTEM_PROMPT_WITH_CONTEXT } from "../utils/prompt";

const request = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubEnv("GOOGLE_API_KEY", "");
  vi.stubEnv("GEMINI_API_KEY", "fallback");
  vi.stubEnv("GOOGLE_GEMINI_BASE_URL", undefined);
  vi.stubEnv("GOOGLE_GENAI_USE_VERTEXAI", undefined);
  vi.stubEnv("GOOGLE_GENAI_USE_ENTERPRISE", undefined);
  vi.stubEnv("GOOGLE_VERTEX_BASE_URL", undefined);
  vi.stubGlobal("fetch", request);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  request.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("sends the default prompt without a temperature and returns only visible text from the first candidate", async () => {
  request.mockResolvedValueOnce(
    Response.json({
      candidates: [
        {
          content: {
            parts: [
              { text: "private", thought: true },
              { text: "<p>" },
              { inlineData: {} },
              { text: "hello</p>", thoughtSignature: "sig" },
            ],
          },
        },
        { content: { parts: [{ text: "other" }] } },
      ],
    }),
  );
  const provider = new GoogleGenAIProvider();
  expect(await provider.generateCode("task")).toBe("<p>hello</p>");
  const [url, init] = request.mock.calls[0];
  expect(String(url)).toBe("https://generativelanguage.googleapis.com/v1/models/gemini-2.0-flash-exp:generateContent");
  expect(init?.method).toBe("POST");
  const headers = new Headers(init?.headers);
  expect(headers.get("x-goog-api-key")).toBe("fallback");
  expect(headers.get("content-type")).toBe("application/json");
  expect(JSON.parse(String(init?.body))).toEqual({
    contents: [{ role: "user", parts: [{ text: DEFAULT_SYSTEM_PROMPT + "\n\ntask" }] }],
  });
});

it.each(["models/test", "tunedModels/test"])(
  "preserves %s, context, zero temperature and key precedence",
  async (model) => {
    vi.stubEnv("GOOGLE_API_KEY", "primary");
    request.mockResolvedValueOnce(Response.json({ promptFeedback: { blockReason: "SAFETY" } }));
    const provider = new GoogleGenAIProvider(model);
    expect(provider.getModelIdentifier()).toBe(model);
    expect(await provider.generateCode("task", 0, "docs")).toBe("");
    const [url, init] = request.mock.calls[0];
    expect(String(url)).toBe("https://generativelanguage.googleapis.com/v1/" + model + ":generateContent");
    expect(new Headers(init?.headers).get("x-goog-api-key")).toBe("primary");
    expect(JSON.parse(String(init?.body))).toEqual({
      contents: [{ role: "user", parts: [{ text: DEFAULT_SYSTEM_PROMPT_WITH_CONTEXT + "\n\ndocs\n\ntask" }] }],
      generationConfig: { temperature: 0 },
    });
  },
);

it("leaves retries to the benchmark and preserves API errors", async () => {
  const error = { error: { code: 429, message: "quota", status: "RESOURCE_EXHAUSTED" } };
  request.mockResolvedValueOnce(Response.json(error, { status: 429 }));
  await expect(new GoogleGenAIProvider().generateCode("task")).rejects.toThrow(
    "Failed to generate code: " + JSON.stringify(error),
  );
  expect(request).toHaveBeenCalledTimes(1);
});

it("preserves status information for plain text errors", async () => {
  request.mockResolvedValueOnce(new Response("busy", { status: 503, statusText: "Unavailable" }));
  await expect(new GoogleGenAIProvider().generateCode("task")).rejects.toThrow(
    JSON.stringify({ error: { message: "busy", code: 503, status: "Unavailable" } }),
  );
});

it("rejects invalid model paths before sending a request", async () => {
  await expect(new GoogleGenAIProvider("../test").generateCode("task")).rejects.toThrow("invalid model parameter");
  expect(request).not.toHaveBeenCalled();
});

it("supports a custom Gemini API base URL", async () => {
  vi.stubEnv("GOOGLE_GEMINI_BASE_URL", "https://example.org/proxy/");
  request.mockResolvedValueOnce(Response.json({}));
  await new GoogleGenAIProvider("test").generateCode("task");
  expect(request.mock.calls[0][0]).toBe("https://example.org/proxy/v1/models/test:generateContent");
});

it("keeps API-key Vertex requests on the publisher endpoint", async () => {
  vi.stubEnv("GOOGLE_GENAI_USE_VERTEXAI", "true");
  request.mockResolvedValueOnce(Response.json({}));
  await new GoogleGenAIProvider("test").generateCode("task");
  expect(request.mock.calls[0][0]).toBe(
    "https://aiplatform.googleapis.com/v1beta1/publishers/google/models/test:generateContent",
  );
});
