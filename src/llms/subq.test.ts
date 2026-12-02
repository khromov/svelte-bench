// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getLLMProvider } from "./index";
import { SubQProvider } from "./subq";
import { DEFAULT_SYSTEM_PROMPT, DEFAULT_SYSTEM_PROMPT_WITH_CONTEXT } from "../utils/prompt";

const fetchMock = vi.fn();

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.stubEnv("SUBQ_API_KEY", "test-subq-key");
  vi.stubEnv("OPENAI_ORG_ID", "unrelated-org");
  vi.stubEnv("OPENAI_PROJECT_ID", "unrelated-project");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("SubQ Savant provider", () => {
  it("requires a separate SubQ credential", () => {
    vi.stubEnv("SUBQ_API_KEY", "");
    expect(() => new SubQProvider()).toThrow("SUBQ_API_KEY");
  });

  it("uses the documented endpoint and keeps fixed temperature and reasoning out of the request", async () => {
    fetchMock.mockImplementation(() =>
      json({
        choices: [{ message: { content: "<p>Hello</p>", reasoning_content: "reasoning" } }],
      }),
    );
    const provider = await getLLMProvider("subq:subq-savant-1.4");
    expect(provider.name).toBe("SubQ");
    expect(provider.fixedTemperature).toBe(1);
    expect(provider.getModelIdentifier()).toBe("subq-savant-1.4");
    expect(await provider.generateCode("Build a component", 0, "Optional Svelte docs")).toBe("<p>Hello</p>");
    const [url, options] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("https://api.subq.ai/v1/chat/completions");
    const headers = new Headers(options.headers);
    expect(headers.get("Authorization")).toBe("Bearer test-subq-key");
    expect(headers.has("OpenAI-Organization")).toBe(false);
    expect(headers.has("OpenAI-Project")).toBe(false);
    expect(JSON.parse(options.body)).toEqual({
      model: "subq-savant-1.4",
      max_tokens: 16384,
      messages: [
        { role: "system", content: DEFAULT_SYSTEM_PROMPT_WITH_CONTEXT },
        { role: "user", content: "Optional Svelte docs" },
        { role: "user", content: "Build a component" },
      ],
    });
    await provider.generateCode("No context");
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).messages).toEqual([
      { role: "system", content: DEFAULT_SYSTEM_PROMPT },
      { role: "user", content: "No context" },
    ]);
  });

  it("filters the authenticated catalog to reproducible Savant versions", async () => {
    fetchMock.mockResolvedValue(
      json({
        data: [
          { id: "subq-savant-1.4" },
          { id: "subq-snap-1.2" },
          { id: "subq-savant-latest" },
          { id: "subq-savant-2.0.1" },
        ],
      }),
    );
    expect(await new SubQProvider().getModels()).toEqual(["subq-savant-1.4", "subq-savant-2.0.1"]);
    expect(String(fetchMock.mock.calls[0][0])).toBe("https://api.subq.ai/v1/models");
  });

  it("reports an exhausted output budget without passing reasoning to the evaluator", async () => {
    fetchMock.mockResolvedValue(
      json({
        choices: [{ finish_reason: "length", message: { content: null, reasoning_content: "reasoning" } }],
      }),
    );
    await expect(new SubQProvider().generateCode("Prompt")).rejects.toMatchObject({
      name: "NonRetryableError",
      message: "SubQ exhausted the output budget before returning an answer",
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([401, 429, 503])("keeps HTTP %s but strips provider error payloads", async (status) => {
    fetchMock.mockResolvedValue(json({ error: { message: "sensitive payload" } }, status));
    await expect(new SubQProvider().generateCode("Prompt")).rejects.toMatchObject({
      name: status === 401 ? "NonRetryableError" : "Error",
      status,
      message: `SubQ request failed (HTTP ${status})`,
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
