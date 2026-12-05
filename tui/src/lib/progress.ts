import { type BenchmarkEvent, samplesFor } from "./runner.ts";

export type TestStatus = "queued" | "running" | "rate-limited" | "passed" | "failed";

export interface TestProgress {
  name: string;
  /** Samples done, across every model. */
  current: number;
  /** Samples to run, across every model. */
  total: number;
  status: TestStatus;
  /** Mean pass@1 of the models that finished it, 0 to 1. */
  passAtOne: number;
  passAtTen: number;
  retryAfter: number;
  retryAttempt: number;
}

const key = (model: string | undefined, test: string) => `${model || "default"}\u0000${test}`;

/**
 * A benchmark run as its events describe it: what each category has done, what it scored, and
 * whether the run covered everything before it says it's complete.
 */
export class RunProgress {
  readonly tests: TestProgress[];
  readonly models: string[];
  totalSamples = 0;
  doneSamples = 0;
  started = false;
  providerError = "";
  error = "";
  complete = false;
  resultsSaved = "";
  /** A retry before any test started: the model check backing off. */
  startupRetry: BenchmarkEvent | null = null;
  /** When each sample finished, in ms, for the rate. */
  readonly finishedAt: number[] = [];

  private readonly progress = new Map<string, number>();
  private readonly finished = new Set<string>();
  private readonly scores = new Map<string, { one: number; ten: number; count: number }>();

  private readonly now: () => number;

  constructor(testNames: string[], models: string[], samples: number, now = () => Date.now()) {
    this.now = now;
    this.models = models.length ? models : ["default"];
    const perTest = this.models.reduce((sum, model) => sum + samplesFor(model, samples), 0);
    this.tests = testNames.map((name) => ({
      name,
      current: 0,
      total: perTest,
      status: "queued",
      passAtOne: 0,
      passAtTen: 0,
      retryAfter: 0,
      retryAttempt: 0,
    }));
    this.totalSamples = perTest * testNames.length;
  }

  test(name: string | undefined): TestProgress | undefined {
    return name ? this.tests.find((test) => test.name === name) : undefined;
  }

  get running(): TestProgress[] {
    return this.tests.filter((test) => test.status === "running" || test.status === "rate-limited");
  }

  get finishedTests(): TestProgress[] {
    return this.tests.filter((test) => test.status === "passed" || test.status === "failed");
  }

  /** Mean pass@1 of the finished categories, or null before any finishes. */
  get score(): number | null {
    const done = this.finishedTests;
    return done.length ? done.reduce((sum, test) => sum + test.passAtOne, 0) / done.length : null;
  }

  get fraction(): number {
    return this.totalSamples ? Math.min(1, this.doneSamples / this.totalSamples) : 0;
  }

  private advance(test: TestProgress, samples: number) {
    if (samples <= 0) return;
    test.current += samples;
    this.doneSamples += samples;
    const at = this.now();
    for (let index = 0; index < samples; index++) this.finishedAt.push(at);
  }

  handle(event: BenchmarkEvent) {
    const test = this.test(event.test);
    const id = key(event.model, event.test ?? "");
    switch (event.type) {
      case "test_start":
        this.started = true;
        if (test) {
          test.status = "running";
          test.retryAfter = 0;
          test.retryAttempt = 0;
        }
        break;

      case "sample_progress":
        if (test) {
          this.started = true;
          test.status = "running";
          const previous = this.progress.get(id) ?? 0;
          const sample = event.sample ?? 0;
          this.progress.set(id, Math.max(previous, sample));
          this.advance(test, sample - previous);
        }
        break;

      case "test_complete": {
        if (!test) break;
        const previous = this.progress.get(id) ?? 0;
        const total = event.total ?? 0;
        this.advance(test, total - previous);
        this.progress.set(id, Math.max(previous, total));
        const score = this.scores.get(test.name) ?? { one: 0, ten: 0, count: 0 };
        if (!this.finished.has(id)) {
          this.finished.add(id);
          score.one += event.passAtOne ?? 0;
          score.ten += event.passAtTen ?? 0;
          score.count++;
          this.scores.set(test.name, score);
        }
        test.passAtOne = score.one / score.count;
        test.passAtTen = score.ten / score.count;
        if (score.count >= this.models.length) test.status = test.passAtOne > 0 ? "passed" : "failed";
        break;
      }

      case "rate_limit": {
        const apply = (target: TestProgress) => {
          target.status = "rate-limited";
          target.retryAfter = event.retryAfter ?? 0;
          target.retryAttempt = event.retryAttempt ?? 0;
        };
        // MADMAX names the throttled category; older events apply to every active one.
        if (test) apply(test);
        else if (!this.started) this.startupRetry = event;
        else this.running.forEach(apply);
        break;
      }

      case "provider_error":
        this.providerError = event.error ?? "";
        break;

      case "error":
        this.error = event.error ?? "Benchmark failed";
        break;

      case "complete": {
        const missing = this.incomplete();
        if (missing.length) {
          this.error = `Benchmark incomplete; missing or unfinished tests: ${missing.join(", ")}`;
        } else {
          this.complete = true;
          this.resultsSaved = event.resultsSaved ?? "";
        }
        break;
      }
    }
  }

  /**
   * Categories that didn't run all their samples, or never finished. A failed category still
   * counts as complete when all of its samples ran.
   */
  incomplete(): string[] {
    return this.tests
      .filter((test) => test.current < test.total || (test.status !== "passed" && test.status !== "failed"))
      .map((test) => test.name);
  }

  /** Samples a minute over the last `window` ms. */
  rate(window = 60_000): number {
    const since = this.now() - window;
    let count = 0;
    for (let index = this.finishedAt.length - 1; index >= 0 && (this.finishedAt[index] ?? 0) >= since; index--) {
      count++;
    }
    return count * (60_000 / window);
  }

  /** Samples finished in each of the last `buckets` periods of `size` ms, oldest first. */
  history(buckets: number, size: number): number[] {
    const now = this.now();
    const counts = new Array<number>(buckets).fill(0);
    for (let index = this.finishedAt.length - 1; index >= 0; index--) {
      const age = now - (this.finishedAt[index] ?? 0);
      const bucket = buckets - 1 - Math.floor(age / size);
      if (bucket < 0) break;
      counts[bucket] = (counts[bucket] ?? 0) + 1;
    }
    return counts;
  }
}
