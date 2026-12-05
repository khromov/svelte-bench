import { type ChildProcess, spawn } from "node:child_process";
import { createWriteStream, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { projectRoot } from "./config.ts";

/** What the benchmark prints, one JSON object a line, when `TUI_MODE=true` (src/utils/tui-events.ts). */
export interface BenchmarkEvent {
  type: "test_start" | "test_complete" | "sample_progress" | "rate_limit" | "provider_error" | "error" | "complete";
  test?: string;
  model?: string;
  sample?: number;
  total?: number;
  passed?: boolean;
  retryAfter?: number;
  retryAttempt?: number;
  retryDelayMs?: number;
  error?: string;
  passAtOne?: number;
  passAtTen?: number;
  resultsSaved?: string;
}

export type ExecutionMode = "parallel" | "sequential" | "madmax";

export interface RunOptions {
  /** `DEBUG_PROVIDER`: openai, anthropic, ollama... */
  provider: string;
  models: string[];
  modelUrls: Record<string, string>;
  apiKeys: Record<string, string>;
  mode: ExecutionMode;
  samples: number;
}

/** The benchmark's environment: inherited values, replaced rather than duplicated. */
export function buildBenchmarkEnv(base: NodeJS.ProcessEnv, options: RunOptions): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, ...options.apiKeys };
  env.TUI_MODE = "true";
  env.DEBUG_MODE = "true";
  env.DEBUG_PROVIDER = options.provider;
  env.DEBUG_MODEL = options.models.join(",");
  env.DEBUG_SAMPLES = String(options.samples);
  delete env.MODEL_URLS;
  if (Object.keys(options.modelUrls).length) env.MODEL_URLS = JSON.stringify(options.modelUrls);
  delete env.PARALLEL_EXECUTION;
  delete env.MADMAX_EXECUTION;
  if (options.mode === "madmax") env.MADMAX_EXECUTION = "true";
  if (options.mode === "parallel") env.PARALLEL_EXECUTION = "true";
  return env;
}

/** The benchmark's categories, as `loadTestDefinitions` finds them: folders with a prompt and a test. */
export function discoverTests(root = projectRoot): string[] {
  const dir = join(root, "src", "tests");
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .filter((name) => existsSync(join(dir, name, "prompt.md")) && existsSync(join(dir, name, "test.ts")))
      .sort();
  } catch {
    return [];
  }
}

/** Samples a model runs per test: expensive o1-pro models run one. */
export function samplesFor(model: string, samples: number): number {
  return model.startsWith("o1-pro") ? 1 : samples;
}

/** Splits a stream into lines, across chunks. */
export function lineSplitter(onLine: (line: string) => void) {
  let rest = "";
  return {
    push(chunk: string) {
      rest += chunk;
      let at: number;
      while ((at = rest.indexOf("\n")) >= 0) {
        onLine(rest.slice(0, at).replace(/\r$/, ""));
        rest = rest.slice(at + 1);
      }
    },
    end() {
      if (rest) onLine(rest);
      rest = "";
    },
  };
}

/** Reads one line of output as an event, or null when it's ordinary output. */
export function parseEvent(line: string): BenchmarkEvent | null {
  if (!line.startsWith("{")) return null;
  try {
    const value = JSON.parse(line);
    return value && typeof value.type === "string" ? (value as BenchmarkEvent) : null;
  } catch {
    return null;
  }
}

export interface RunHandle {
  /** Resolves when the benchmark exits; rejects with what went wrong. */
  done: Promise<void>;
  /** Stops the benchmark and everything it started. */
  cancel: () => void;
}

const running = new Set<ChildProcess>();

function killTree(child: ChildProcess) {
  if (child.exitCode !== null || child.pid === undefined) return;
  try {
    // The benchmark runs in its own process group: pnpm, tsx and node go together.
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
}

/** Stops every benchmark still running: on exit, so none outlives the TUI. */
export function stopAll() {
  for (const child of running) killTree(child);
}

/**
 * Runs `pnpm start` (the benchmark, then the report) with the selection in its environment,
 * and passes each event on as it comes.
 */
export function runBenchmark(options: RunOptions, onEvent: (event: BenchmarkEvent) => void): RunHandle {
  const debug = /^(1|true|yes)$/i.test(process.env.TUI_DEBUG_LOG ?? "");
  const log = debug ? createWriteStream(join(projectRoot, "tui-debug.log")) : null;
  log?.write(
    `=== TUI debug log ===\nprovider=${options.provider} models=${options.models.join(",")} mode=${options.mode} samples=${options.samples}\n` +
      `env keys set: ${Object.keys(options.apiKeys).join(", ") || "(none)"}\n\n`,
  );

  const child = spawn("pnpm", ["start"], {
    cwd: projectRoot,
    env: buildBenchmarkEnv(process.env, options),
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  running.add(child);

  const tail: string[] = [];
  let stderr = "";
  let benchmarkError = "";
  let canceled = false;

  const stdout = lineSplitter((line) => {
    const event = parseEvent(line);
    if (!event) {
      tail.push(line.slice(0, 500));
      if (tail.length > 10) tail.shift();
      log?.write(`stdout: ${line}\n`);
      return;
    }
    log?.write(`event: ${line}\n`);
    if (event.type === "error" && event.error) benchmarkError = event.error;
    onEvent(event);
  });
  child.stdout?.setEncoding("utf8").on("data", (chunk: string) => stdout.push(chunk));
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-8000);
    log?.write(`stderr: ${chunk}`);
  });

  const done = new Promise<void>((resolve, reject) => {
    child.on("error", (error) => {
      running.delete(child);
      log?.end();
      reject(new Error(`could not start the benchmark: ${error.message}`));
    });
    child.on("close", (code, signal) => {
      stdout.end();
      running.delete(child);
      log?.end(`\n=== exited code=${code} signal=${signal} ===\n`);
      if (canceled) return reject(new Error("Benchmark canceled"));
      if (code === 0) return resolve();
      if (benchmarkError) return reject(new Error(benchmarkError));
      const detail = [
        tail.length ? `stdout: ${tail.join("\n")}` : "",
        stderr.trim() ? `stderr: ${stderr.trim()}` : "",
      ].filter(Boolean);
      reject(new Error([`benchmark exited with ${signal ?? `code ${code}`}`, ...detail].join("\n")));
    });
  });

  return {
    done,
    cancel: () => {
      canceled = true;
      killTree(child);
    },
  };
}

/** The report `pnpm build` writes. */
export const reportPath = join(projectRoot, "benchmarks", "benchmark-results-merged.html");

/** Opens the generated report in the default browser. */
export function openResults(path = reportPath): Promise<void> {
  if (!existsSync(path)) return Promise.reject(new Error(`no report at ${path}; run \`pnpm build\``));
  const [command, args] =
    process.platform === "darwin"
      ? ["open", [path]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", path]]
        : ["xdg-open", [path]];
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    child.on("error", (error) => reject(new Error(`could not run ${command}: ${error.message}`)));
    child.on("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
