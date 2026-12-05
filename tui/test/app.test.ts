// @vitest-environment node
import { createTestApp } from "tui";
import { describe, expect, it, vi } from "vitest";
import { createTui, type Deps } from "../src/app.ts";
import type { Config } from "../src/lib/config.ts";
import type { Model } from "../src/lib/models.ts";
import type { BenchmarkEvent, RunOptions } from "../src/lib/runner.ts";

const TESTS = ["counter", "each"];
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup(
  options: { config?: Partial<Config>; models?: Model[]; deps?: Partial<Deps>; columns?: number; rows?: number } = {},
) {
  let now = 1_000;
  const runs: {
    options: RunOptions;
    emit: (event: BenchmarkEvent) => void;
    finish: (error?: Error) => void;
    cancel: ReturnType<typeof vi.fn>;
  }[] = [];
  const quit = vi.fn();
  const deps: Deps = {
    fetchModels: vi.fn(
      async () =>
        options.models ?? [
          { id: "vendor/alpha", name: "Alpha", description: "", addedAt: new Date("2026-03-01") },
          { id: "vendor/beta", name: "Beta", description: "", addedAt: null },
          { id: "vendor/gamma-14b", name: "Gamma", description: "", addedAt: null },
        ],
    ),
    validateApiKey: vi.fn(async () => {}),
    saveApiKeys: vi.fn(),
    runBenchmark: vi.fn((runOptions: RunOptions, onEvent: (event: BenchmarkEvent) => void) => {
      let resolve = () => {};
      let reject = (_: Error) => {};
      const done = new Promise<void>((yes, no) => {
        resolve = yes;
        reject = no;
      });
      const cancel = vi.fn();
      runs.push({ options: runOptions, emit: onEvent, finish: (error) => (error ? reject(error) : resolve()), cancel });
      return { done, cancel };
    }),
    openResults: vi.fn(async () => {}),
    discoverTests: () => TESTS,
    env: {},
    now: () => now,
    ...options.deps,
  };
  const config: Config = { apiKeys: { OPENROUTER_API_KEY: "sk-or-secret" }, ollamaHost: "", ...options.config };
  const tui = createTui(config, deps);
  const app = createTestApp({ ...tui.options, columns: options.columns ?? 100, rows: options.rows ?? 32 });
  tui.attach({
    redraw: () => {
      app.frame.redraw();
      app.settle();
    },
    quit,
  });
  app.settle();
  const text = () => app.screen().join("\n");
  const focusedRow = () =>
    app
      .screen()
      .slice(3)
      .find((row) => row.includes("▌")) ?? "";
  /** Moves the provider list to a provider by name. */
  const pickProvider = async (name: string) => {
    await flush();
    for (let step = 0; step < 30 && !focusedRow().includes(name); step++) app.press("down");
    app.press("enter");
    await flush();
  };
  return { app, tui, deps, runs, quit, config, text, focusedRow, pickProvider, advance: (ms: number) => (now += ms) };
}

describe("the TUI", () => {
  it("walks from provider to results", async () => {
    const t = setup();
    await flush();
    expect(t.text()).toContain("Choose a provider");
    await t.pickProvider("OpenRouter");
    expect(t.tui.current().step).toBe("Mode");
    expect(t.text()).toContain("Parallel");
    t.app.press("2");
    await flush();
    expect(t.tui.current().step).toBe("Models");
    expect(t.text()).toContain("vendor/alpha");
    expect(t.text()).toContain("2026-03-01");

    t.app.press("enter");
    await flush();
    expect(t.tui.current().step).toBe("Run");
    const run = t.runs[0];
    expect(run?.options).toMatchObject({
      provider: "openrouter",
      models: ["vendor/alpha"],
      mode: "sequential",
      samples: 10,
    });
    expect(run?.options.apiKeys.OPENROUTER_API_KEY).toBe("sk-or-secret");

    for (const test of TESTS) {
      run?.emit({ type: "test_start", test, model: "vendor/alpha" });
      run?.emit({ type: "sample_progress", test, model: "vendor/alpha", sample: 5, total: 10 });
    }
    expect(t.text()).toContain("10/20 samples");
    for (const test of TESTS) {
      run?.emit({
        type: "test_complete",
        test,
        model: "vendor/alpha",
        total: 10,
        passAtOne: test === "counter" ? 0.9 : 0.3,
        passAtTen: 1,
      });
    }
    expect(t.text()).toContain("60%");
    run?.emit({ type: "complete", resultsSaved: "benchmarks/x.json" });
    run?.finish();
    await flush();
    expect(t.tui.current().step).toBe("Results");
    expect(t.text()).toContain("Benchmark complete");
    expect(t.text()).toMatch(/counter.*90%/);

    t.app.press("1");
    await flush();
    expect(t.deps.openResults).toHaveBeenCalled();
    t.app.press("2");
    expect(t.tui.current().step).toBe("Provider");
  });

  it("marks several models and runs them in catalog order", async () => {
    const t = setup();
    await t.pickProvider("OpenRouter");
    t.app.press("enter");
    await flush();
    t.app.press("3");
    t.app.press("1");
    expect(t.text()).toContain("2 marked");
    t.app.type("beta");
    expect(t.text()).toContain("2 marked");
    t.app.press("space");
    t.app.press("enter");
    expect(t.runs[0]?.options.models).toEqual(["vendor/alpha", "vendor/beta", "vendor/gamma-14b"]);
  });

  it("types digits into the search once a query is started", async () => {
    const t = setup();
    await t.pickProvider("OpenRouter");
    t.app.press("enter");
    await flush();
    t.app.type("gamma-14");
    expect(t.text()).toContain("gamma-14");
    expect(t.text()).not.toContain("marked");
    t.app.press("escape");
    expect(t.tui.current().step).toBe("Models");
    t.app.press("escape");
    expect(t.tui.current().step).toBe("Mode");
  });

  it("runs a model ID that isn't in the catalog", async () => {
    const t = setup();
    await t.pickProvider("OpenRouter");
    t.app.press("enter");
    await flush();
    t.app.type("someone/custom-model");
    expect(t.text()).toContain("No match in the catalog");
    t.app.press("enter");
    expect(t.runs[0]?.options.models).toEqual(["someone/custom-model"]);
  });

  it("keeps a query typed while the catalog loads", async () => {
    let resolve: (models: Model[]) => void = () => {};
    const t = setup({ deps: { fetchModels: vi.fn(() => new Promise<Model[]>((yes) => (resolve = yes))) } });
    await t.pickProvider("OpenRouter");
    t.app.press("enter");
    t.app.input("\x1b[200~beta\x1b[201~");
    resolve([
      { id: "a/alpha", name: "", description: "", addedAt: null },
      { id: "a/beta", name: "", description: "", addedAt: null },
    ]);
    await flush();
    expect(t.text()).toContain("a/beta");
    expect(t.text()).not.toContain("a/alpha");
  });

  it("asks for a missing key, checks it, and saves it without showing it", async () => {
    const t = setup();
    await t.pickProvider("Cohere");
    expect(t.text()).toContain("COHERE_API_KEY");
    t.app.input("\x1b[200~co-secret-123\x1b[201~");
    expect(t.text()).not.toContain("co-secret-123");
    expect(t.text()).toContain("•••");
    t.app.press("enter");
    await flush();
    expect(t.deps.validateApiKey).toHaveBeenCalledWith("COHERE_API_KEY", "co-secret-123");
    expect(t.deps.saveApiKeys).toHaveBeenCalledWith({ COHERE_API_KEY: "co-secret-123" });
    expect(t.config.apiKeys.COHERE_API_KEY).toBe("co-secret-123");
    expect(t.tui.current().step).toBe("Mode");
  });

  it("shows why a key was rejected, without the key", async () => {
    const t = setup({
      deps: { validateApiKey: vi.fn(async (_: string, key: string) => Promise.reject(new Error(`bad key ${key}`))) },
    });
    await flush();
    await t.pickProvider("Cohere");
    t.app.type("co-secret-123");
    t.app.press("enter");
    await flush();
    expect(t.text()).toContain("bad key [redacted]");
    expect(t.text()).not.toContain("co-secret-123");
    expect(t.tui.current().step).toBe("Provider");
  });

  it("marks saved keys as checked, and asks again for a rejected one", async () => {
    const t = setup({
      config: { apiKeys: { OPENROUTER_API_KEY: "ok", GROQ_API_KEY: "bad" } },
      deps: {
        validateApiKey: vi.fn(async (provider: string) =>
          provider === "GROQ_API_KEY" ? Promise.reject(new Error("invalid API key")) : undefined,
        ),
      },
    });
    await flush();
    expect(t.text()).toMatch(/OpenRouter\s+✓ ready/);
    expect(t.text()).toMatch(/Groq\s+✗ key rejected/);
    await t.pickProvider("Groq");
    expect(t.text()).toContain("was rejected");
  });

  it("skips the key prompt for Ollama and asks for model pages", async () => {
    const t = setup();
    await flush();
    await t.pickProvider("Ollama");
    expect(t.tui.current().step).toBe("Mode");
    t.app.press("enter");
    await flush();
    t.app.press("1");
    t.app.press("enter");
    expect(t.text()).toContain("Model page");
    t.app.type("not a url");
    t.app.press("enter");
    expect(t.text()).toContain("http or https");
    t.app.press("ctrl+u");
    t.app.type("https://example.com/alpha");
    t.app.press("enter");
    expect(t.runs[0]?.options.modelUrls).toEqual({ "vendor/alpha": "https://example.com/alpha" });
  });

  it("numbers the visible rows, following the scroll", async () => {
    const t = setup({ rows: 20 });
    await flush();
    for (let step = 0; step < 15; step++) t.app.press("down");
    // The group of ten that holds the focus is numbered, so the keys reach rows past the first ten.
    const numbered = t.app
      .screen()
      .slice(3)
      .map((row) => /^\s+▌?(\d)\s{2}(\S.*?)\s{2,}/.exec(row))
      .filter((match) => match !== null);
    expect(numbered.length).toBeGreaterThan(0);
    const [, digit = "", name = ""] = numbered[0] ?? [];
    t.app.press(digit);
    await flush();
    expect(t.text()).not.toContain("Choose a provider");
    expect(t.text()).toContain(name.replace(/ \(.*\)$/, ""));
  });

  it("jumps by first letter", async () => {
    const t = setup();
    t.app.press("m");
    expect(t.focusedRow()).toContain("Meta");
    t.app.press("m");
    expect(t.focusedRow()).toContain("MiniMax");
  });

  it("keeps a failed run on screen with its error", async () => {
    const t = setup();
    await t.pickProvider("OpenRouter");
    t.app.press("enter");
    await flush();
    t.app.press("enter");
    const run = t.runs[0];
    run?.emit({ type: "provider_error", error: "openrouter/vendor/alpha (generation): 402 Payment Required" });
    run?.emit({ type: "complete" });
    run?.finish();
    await flush();
    expect(t.tui.current().step).toBe("Run");
    expect(t.text()).toContain("Benchmark incomplete");
    expect(t.text()).toContain("402 Payment Required");
    t.app.press("enter");
    expect(t.tui.current().step).toBe("Provider");
  });

  it("stops the benchmark when the TUI quits", async () => {
    const t = setup();
    await t.pickProvider("OpenRouter");
    t.app.press("enter");
    await flush();
    t.app.press("enter");
    t.app.press("ctrl+c");
    expect(t.quit).toHaveBeenCalled();
    expect(t.runs[0]?.cancel).toHaveBeenCalled();
  });

  it("quits on a double Esc", async () => {
    const t = setup();
    t.app.press("escape");
    expect(t.quit).not.toHaveBeenCalled();
    expect(t.text()).toContain("Press Esc again to quit");
    t.app.press("escape");
    expect(t.quit).toHaveBeenCalled();
  });

  it("asks for a bigger terminal when it doesn't fit", () => {
    const t = setup({ columns: 40, rows: 10 });
    expect(t.text()).toContain("at least");
  });
});
