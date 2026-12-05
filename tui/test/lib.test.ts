// @vitest-environment node
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  allProviders,
  apiKeyFor,
  DEFAULT_OLLAMA_HOST,
  loadConfig,
  parseEnv,
  redact,
  saveApiKeys,
} from "../src/lib/config.ts";
import {
  catalogTime,
  fetchModels,
  isOpenAIChatModel,
  type Model,
  parseOllamaModels,
  parseOpenAICompatibleModels,
  parseOpenRouterModels,
  parseXAIModels,
  sortNewestFirst,
} from "../src/lib/models.ts";
import { RunProgress } from "../src/lib/progress.ts";
import { buildBenchmarkEnv, lineSplitter, parseEvent, type RunOptions } from "../src/lib/runner.ts";
import { searchModels } from "../src/lib/search.ts";
import { supportsValidation, validateApiKey } from "../src/lib/validate.ts";

const model = (id: string, description = "", addedAt: Date | null = null): Model => ({
  id,
  name: id,
  description,
  addedAt,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("providers and config", () => {
  it("lists providers alphabetically with the ids the benchmark takes", () => {
    const providers = allProviders();
    const names = providers.map((provider) => provider.name.toLowerCase());
    expect(names).toEqual([...names].sort());
    const ids = Object.fromEntries(providers.map((provider) => [provider.name, provider.id]));
    expect(ids).toMatchObject({
      "Google (Gemini)": "google",
      "xAI (Grok)": "xai",
      "Ollama (local)": "ollama",
      "Z.ai (Coding Plan)": "zai-coding",
      "Thinking Machines Tinker": "tinker",
      MiniMax: "minimax",
      Reflection: "reflection",
    });
  });

  it("shares the Z.ai key with the Coding Plan but validates it separately", () => {
    const providers = allProviders();
    const zai = providers.find((provider) => provider.id === "zai");
    const coding = providers.find((provider) => provider.id === "zai-coding");
    expect(coding?.envKey).toBe(zai?.envKey);
    expect(coding?.key).not.toBe(zai?.key);
  });

  it("reads the legacy GEMINI_API_KEY as Google's", () => {
    const google = allProviders().find((provider) => provider.id === "google");
    expect(google && apiKeyFor({ apiKeys: { GEMINI_API_KEY: "g" }, ollamaHost: "" }, google, {})).toBe("g");
  });

  it("gives Ollama a host instead of a key, preferring the environment", () => {
    const ollama = allProviders().find((provider) => provider.id === "ollama");
    if (!ollama) throw new Error("no ollama");
    const config = { apiKeys: {}, ollamaHost: "http://dotenv:11434" };
    expect(apiKeyFor({ apiKeys: {}, ollamaHost: "" }, ollama, {})).toBe(DEFAULT_OLLAMA_HOST);
    expect(apiKeyFor(config, ollama, {})).toBe("http://dotenv:11434");
    expect(apiKeyFor(config, ollama, { OLLAMA_HOST: "http://env:11434" })).toBe("http://env:11434");
  });

  it("parses .env files", () => {
    const values = parseEnv('# comment\nOPENAI_API_KEY=sk-1\nexport ANTHROPIC_API_KEY="sk-2"\n\nBROKEN\n');
    expect(Object.fromEntries(values)).toEqual({ OPENAI_API_KEY: "sk-1", ANTHROPIC_API_KEY: "sk-2" });
  });

  it("saves keys in place, keeping comments and order", () => {
    const dir = mkdtempSync(join(tmpdir(), "tui-env-"));
    const path = join(dir, ".env");
    writeFileSync(path, "# keys\nOPENAI_API_KEY=old\nDEBUG_MODE=false\n");
    saveApiKeys({ OPENAI_API_KEY: "new", GROQ_API_KEY: "gsk" }, path);
    expect(readFileSync(path, "utf8")).toBe("# keys\nOPENAI_API_KEY=new\nDEBUG_MODE=false\nGROQ_API_KEY=gsk\n");
    expect(loadConfig(path).apiKeys).toEqual({ OPENAI_API_KEY: "new", GROQ_API_KEY: "gsk" });
  });

  it("redacts keys from messages", () => {
    expect(redact("bad key sk-123 rejected", "sk-123")).toBe("bad key [redacted] rejected");
  });
});

describe("key validation", () => {
  it("checks Anthropic keys against the models endpoint without generating tokens", async () => {
    const fetch = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    await validateApiKey("ANTHROPIC_API_KEY", "sk-ant");
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.anthropic.com/v1/models?limit=1");
    expect(init.headers).toMatchObject({ "x-api-key": "sk-ant" });
  });

  it("tells a rejected key from other failures", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 401 })),
    );
    await expect(validateApiKey("ANTHROPIC_API_KEY", "bad")).rejects.toThrow("invalid API key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 500 })),
    );
    await expect(validateApiKey("ANTHROPIC_API_KEY", "k")).rejects.toThrow("status 500");
  });

  it("uses each Z.ai plan's own endpoint", async () => {
    const fetch = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    await validateApiKey("Z_AI_API_KEY", "k");
    await validateApiKey("zai-coding", "k");
    expect(fetch.mock.calls.map((call) => (call as unknown[])[0])).toEqual([
      "https://api.z.ai/api/paas/v4/models",
      "https://api.z.ai/api/coding/paas/v4/models",
    ]);
  });

  it("knows which providers can be checked", () => {
    expect(supportsValidation("OLLAMA_HOST")).toBe(true);
    expect(supportsValidation("MINIMAX_API_KEY")).toBe(true);
    expect(supportsValidation("QWEN_API_KEY")).toBe(false);
    expect(supportsValidation("CURSOR_API_KEY")).toBe(false);
  });
});

describe("model catalogs", () => {
  it("keeps OpenRouter's catalog dates and rejects implausible ones", () => {
    const models = parseOpenRouterModels({
      data: [
        { id: "a/new", name: "New", created: 1_760_000_000 },
        { id: "a/epoch", name: "Epoch", created: 1 },
        { id: "a/ms", name: "Ms", created: 1_760_000_000_000 },
      ],
    });
    expect(models[0]?.addedAt?.toISOString().slice(0, 10)).toBe("2025-10-09");
    expect(models[1]?.addedAt).toBeNull();
    expect(models[2]?.addedAt).toBeNull();
    expect(catalogTime(0)).toBeNull();
  });

  it("doesn't trust created dates from merely compatible APIs", () => {
    expect(parseOpenAICompatibleModels({ data: [{ id: "m", created: 1_760_000_000 }] })[0]?.addedAt).toBeNull();
  });

  it("keeps OpenAI chat and reasoning models only", () => {
    expect(["gpt-5", "o3-mini", "o4-mini", "chatgpt-4o-latest", "ft:gpt-4o:x"].every(isOpenAIChatModel)).toBe(true);
    expect(["gpt-image-1", "gpt-audio", "text-embedding-3-small", "whisper-1"].some(isOpenAIChatModel)).toBe(false);
  });

  it("reads xAI's language models and Ollama's installed ones", () => {
    expect(
      parseXAIModels({
        models: [
          { id: "grok-5", input_modalities: ["text"], output_modalities: ["text"] },
          { id: "grok-imagine", input_modalities: ["text"], output_modalities: ["image"] },
        ],
      }).map((m) => m.id),
    ).toEqual(["grok-5"]);
    expect(
      parseOllamaModels({
        models: [{ name: "gpt-oss:20b", details: { parameter_size: "20B", quantization_level: "MXFP4" } }],
      }),
    ).toEqual([{ id: "gpt-oss:20b", name: "gpt-oss:20b", description: "20B MXFP4", addedAt: null }]);
  });

  it("sorts newest first, then by reverse ID", () => {
    const sorted = sortNewestFirst([
      model("b"),
      model("old", "", new Date("2024-01-01")),
      model("a"),
      model("new", "", new Date("2025-01-01")),
    ]);
    expect(sorted.map((m) => m.id)).toEqual(["new", "old", "b", "a"]);
  });

  it("filters the Z.ai Coding Plan catalog to the plan's models", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ data: [{ id: "glm-5.4" }, { id: "glm-4.5" }, { id: "glm-5.3-flash" }] })),
    );
    expect((await fetchModels("zai-coding", "k")).map((m) => m.id).sort()).toEqual(["glm-5.3-flash", "glm-5.4"]);
  });

  it("lists only versioned SubQ Savant models", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ data: [{ id: "subq-savant-1.4" }, { id: "subq-savant" }, { id: "subq-lite-1.0" }] }),
      ),
    );
    expect((await fetchModels("SUBQ_API_KEY", "k")).map((m) => m.id)).toEqual(["subq-savant-1.4"]);
  });

  it("explains an unreachable Ollama server", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new TypeError("fetch failed"))),
    );
    await expect(fetchModels("OLLAMA_HOST", "http://127.0.0.1:1")).rejects.toThrow("ollama serve");
  });
});

describe("search", () => {
  const models = [
    model("qwen2.5-coder:24b"),
    model("qwen2.5-coder:14b"),
    model("llama3:14b-instruct"),
    model("other", "a 14b model"),
  ];

  it("ranks an exact size ahead of nearby sizes", () => {
    expect(searchModels(models, "coder 14b")[0]?.id).toBe("qwen2.5-coder:14b");
    expect(searchModels(models, "14b")[0]?.id).not.toBe("qwen2.5-coder:24b");
  });

  it("prefers ID matches over description matches", () => {
    const ranked = searchModels(models, "14b").map((m) => m.id);
    expect(ranked.indexOf("other")).toBeGreaterThan(ranked.indexOf("qwen2.5-coder:14b"));
  });

  it("matches loosely and drops what doesn't match", () => {
    expect(searchModels(models, "qcd").map((m) => m.id)).toContain("qwen2.5-coder:14b");
    expect(searchModels(models, "zzz")).toEqual([]);
    expect(searchModels(models, "  ")).toHaveLength(models.length);
  });
});

describe("runner", () => {
  const options: RunOptions = {
    provider: "openrouter",
    models: ["a/b", "c/d"],
    modelUrls: {},
    apiKeys: { OPENROUTER_API_KEY: "tui-key" },
    mode: "sequential",
    samples: 10,
  };

  it("replaces inherited values and selects the mode", () => {
    const base = { OPENROUTER_API_KEY: "shell-key", PARALLEL_EXECUTION: "true", MODEL_URLS: "{}", PATH: "/bin" };
    const env = buildBenchmarkEnv(base, options);
    expect(env).toMatchObject({
      OPENROUTER_API_KEY: "tui-key",
      TUI_MODE: "true",
      DEBUG_MODE: "true",
      DEBUG_PROVIDER: "openrouter",
      DEBUG_MODEL: "a/b,c/d",
      DEBUG_SAMPLES: "10",
      PATH: "/bin",
    });
    expect(env.PARALLEL_EXECUTION).toBeUndefined();
    expect(env.MODEL_URLS).toBeUndefined();
    const madmax = buildBenchmarkEnv(base, { ...options, mode: "madmax", modelUrls: { "a/b": "https://x.dev" } });
    expect(madmax.MADMAX_EXECUTION).toBe("true");
    expect(madmax.PARALLEL_EXECUTION).toBeUndefined();
    expect(JSON.parse(madmax.MODEL_URLS ?? "")).toEqual({ "a/b": "https://x.dev" });
    expect(buildBenchmarkEnv({}, { ...options, mode: "parallel" }).PARALLEL_EXECUTION).toBe("true");
  });

  it("splits lines across chunks and keeps the model in events", () => {
    const lines: string[] = [];
    const splitter = lineSplitter((value) => lines.push(value));
    splitter.push('{"type":"test_start","test":"counter","mod');
    splitter.push('el":"a/b"}\r\nplain output\n');
    splitter.push("tail");
    splitter.end();
    expect(lines).toEqual(['{"type":"test_start","test":"counter","model":"a/b"}', "plain output", "tail"]);
    expect(parseEvent(lines[0] ?? "")).toEqual({ type: "test_start", test: "counter", model: "a/b" });
    expect(parseEvent("plain output")).toBeNull();
    expect(parseEvent("{not json")).toBeNull();
  });
});

describe("run progress", () => {
  it("aggregates progress and scores across models", () => {
    const progress = new RunProgress(["counter", "each"], ["a", "b"], 10);
    expect(progress.totalSamples).toBe(40);
    progress.handle({ type: "test_start", test: "counter", model: "a" });
    progress.handle({ type: "sample_progress", test: "counter", model: "a", sample: 4 });
    progress.handle({ type: "sample_progress", test: "counter", model: "b", sample: 2 });
    expect(progress.doneSamples).toBe(6);
    progress.handle({ type: "test_complete", test: "counter", model: "a", total: 10, passAtOne: 0.8 });
    expect(progress.test("counter")?.status).toBe("running");
    progress.handle({ type: "test_complete", test: "counter", model: "b", total: 10, passAtOne: 0.4 });
    expect(progress.test("counter")).toMatchObject({ status: "passed", current: 20 });
    expect(progress.test("counter")?.passAtOne).toBeCloseTo(0.6);
    // A repeated completion doesn't count twice.
    progress.handle({ type: "test_complete", test: "counter", model: "b", total: 10, passAtOne: 0.4 });
    expect(progress.doneSamples).toBe(20);
    expect(progress.score).toBeCloseTo(0.6);
  });

  it("rejects a completion that didn't cover every test", () => {
    const progress = new RunProgress(["counter", "each"], ["a"], 10);
    progress.handle({ type: "test_complete", test: "counter", model: "a", total: 10, passAtOne: 1 });
    progress.handle({ type: "complete" });
    expect(progress.complete).toBe(false);
    expect(progress.error).toContain("each");
  });

  it("accepts categories that failed after running every sample", () => {
    const progress = new RunProgress(["counter"], ["a"], 10);
    progress.handle({ type: "test_complete", test: "counter", model: "a", total: 10, passAtOne: 0 });
    progress.handle({ type: "complete" });
    expect(progress.test("counter")?.status).toBe("failed");
    expect(progress.complete).toBe(true);
  });

  it("runs one sample for o1-pro models", () => {
    expect(new RunProgress(["counter"], ["o1-pro", "gpt-5"], 10).totalSamples).toBe(11);
  });

  it("shows retries while the model is being checked, and per test afterwards", () => {
    const progress = new RunProgress(["counter", "each"], ["a"], 10);
    progress.handle({ type: "rate_limit", retryAttempt: 2, retryAfter: 8 });
    expect(progress.startupRetry?.retryAttempt).toBe(2);
    progress.handle({ type: "test_start", test: "counter", model: "a" });
    progress.handle({ type: "rate_limit", retryAttempt: 1, retryAfter: 3 });
    expect(progress.test("counter")).toMatchObject({ status: "rate-limited", retryAfter: 3 });
    expect(progress.test("each")?.status).toBe("queued");
  });

  it("measures the rate of finished samples", () => {
    let now = 0;
    const progress = new RunProgress(["counter"], ["a"], 10, () => now);
    progress.handle({ type: "sample_progress", test: "counter", model: "a", sample: 3 });
    now = 30_000;
    progress.handle({ type: "sample_progress", test: "counter", model: "a", sample: 6 });
    expect(progress.rate(60_000)).toBe(6);
    expect(progress.history(4, 10_000)).toEqual([3, 0, 0, 3]);
  });
});
