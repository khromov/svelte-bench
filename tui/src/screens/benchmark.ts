import { createSpring, drawSparkline, type Frame, type Key, type Rect, text, wrap } from "tui";
import type { Ctx, Screen } from "../app.ts";
import { RunProgress, type TestProgress } from "../lib/progress.ts";
import type { RunHandle } from "../lib/runner.ts";
import { palette, s, scoreStyle } from "../theme.ts";
import {
  drawScrollbar,
  duration,
  fit,
  line,
  meter,
  panel,
  percent,
  rect,
  type Segment,
  scrollTo,
  spinner,
} from "../ui.ts";
import { MODES } from "./mode.ts";
import { providersScreen } from "./providers.ts";
import { resultsScreen } from "./results.ts";

export interface RunSummary {
  progress: RunProgress;
  elapsedMs: number;
}

function statusIcon(test: TestProgress, time: number): Segment {
  switch (test.status) {
    case "passed":
      return ["✓", s.success];
    case "failed":
      return ["✗", s.danger];
    case "running":
      return [spinner(time), s.brand];
    case "rate-limited":
      return ["◷", s.warning];
    default:
      return ["·", s.faint];
  }
}

export function benchmarkScreen(ctx: Ctx): Screen {
  const { session, deps } = ctx;
  const tests = deps.discoverTests();
  const progress = new RunProgress(tests, session.models, session.samples, deps.now);
  const started = deps.now();
  let finished = 0;
  let building = false;
  let offset = 0;
  let follow = true;
  let selected = 0;
  let page = 1;
  const bar = createSpring(0, { stiffness: 120, damping: 22 });
  const provider = session.provider;
  const mode = MODES.find((option) => option.mode === session.mode);

  const handle: RunHandle = deps.runBenchmark(
    {
      provider: provider?.id ?? "",
      models: session.models,
      modelUrls: session.modelUrls,
      apiKeys: { ...session.config.apiKeys },
      mode: session.mode,
      samples: session.samples,
    },
    (event) => {
      progress.handle(event);
      // The report builds after the benchmark says it's complete.
      if (event.type === "complete" && progress.complete) building = true;
      ctx.redraw();
    },
  );
  handle.done.then(
    () => {
      finished = deps.now();
      building = false;
      if (!progress.complete && !progress.error) {
        progress.error = "The benchmark exited without reporting that it finished.";
      }
      if (progress.complete && !progress.error) {
        ctx.go(resultsScreen(ctx, { progress, elapsedMs: finished - started }));
      } else {
        ctx.redraw();
      }
    },
    (failure: unknown) => {
      finished = deps.now();
      building = false;
      const message = failure instanceof Error ? failure.message : String(failure);
      // The event usually says it better than the exit status does.
      if (!progress.error) progress.error = message;
      ctx.redraw();
    },
  );

  const stopped = () => finished > 0;

  function activity(time: number): Segment[] {
    if (progress.error)
      return [
        ["■ ", s.danger],
        ["Stopped", s.danger],
      ];
    if (building)
      return [
        [`${spinner(time)} `, s.brand],
        ["Benchmark done · building the report…", s.text],
      ];
    if (!progress.started) {
      const retry = progress.startupRetry;
      if (retry?.retryAttempt) {
        return [
          [`${spinner(time)} `, s.warning],
          [`Checking model access · retry ${retry.retryAttempt}, waiting ${retry.retryAfter ?? 0}s`, s.warning],
        ];
      }
      return [
        [`${spinner(time)} `, s.brand],
        ["Checking model access…", s.text],
      ];
    }
    const running = progress.running;
    if (!running.length)
      return [
        [`${spinner(time)} `, s.brand],
        ["Preparing the next test…", s.text],
      ];
    if (running.length > 1) {
      const done = running.reduce((sum, test) => sum + test.current, 0);
      const total = running.reduce((sum, test) => sum + test.total, 0);
      return [
        [`${spinner(time)} `, s.brand],
        [`${running.length} tests running`, s.text],
        [` · ${done}/${total} samples`, s.muted],
      ];
    }
    const test = running[0];
    if (!test) return [];
    if (test.status === "rate-limited") {
      return [
        ["◷ ", s.warning],
        [`${test.name} rate limited`, s.warning],
        [` · retry ${test.retryAttempt} in ${test.retryAfter}s`, s.muted],
      ];
    }
    return [
      [`${spinner(time)} `, s.brand],
      [test.name, s.text],
      [` · sample ${Math.min(test.current + 1, test.total)} of ${test.total}`, s.muted],
    ];
  }

  function view(frame: Frame, body: Rect) {
    ctx.tick(stopped() ? 0 : 100);
    const now = stopped() ? finished : deps.now();
    const elapsed = now - started;
    const width = Math.min(body.columns, 120);
    bar.to(progress.fraction);
    const shown = bar.update(frame);

    // Summary card: the bar, the counts, and the clock.
    const card = panel(frame, rect(body.x, body.y, width, 6), "", !progress.error);
    const pct = percent(progress.fraction);
    line(frame, card.x, card.y, activity(frame.time), rect(card.x, card.y, card.columns - 12, 1));
    line(frame, card.x + card.columns - 8, card.y, [[duration(elapsed).padStart(8), s.muted]]);
    const meterWidth = card.columns - pct.length - 2;
    meter(frame, rect(card.x, card.y + 2, meterWidth, 1), shown, progress.error ? s.danger : s.brand);
    text(frame, card.x + card.columns - pct.length, card.y + 2, pct, progress.error ? s.danger : s.brand);

    const rate = progress.rate(120_000);
    const remaining = progress.totalSamples - progress.doneSamples;
    const eta = rate > 0 && !stopped() ? duration((remaining / rate) * 60_000) : "—";
    const score = progress.score;
    const stats: Segment[] = [
      [`${progress.doneSamples}`, s.bold],
      [`/${progress.totalSamples} samples`, s.muted],
      ["   ", {}],
      ["score ", s.muted],
      score === null ? ["—", s.faint] : [percent(score), scoreStyle(score)],
      ["   ", {}],
      ["eta ", s.muted],
      [eta, s.text],
      ["   ", {}],
      [`${rate ? rate.toFixed(1) : "0"}/min`, s.muted],
    ];
    const statsEnd = line(frame, card.x, card.y + 3, stats, card);
    const sparkWidth = card.x + card.columns - statsEnd - 3;
    if (sparkWidth >= 8) {
      const columns = Math.min(30, sparkWidth);
      drawSparkline(
        frame,
        rect(card.x + card.columns - columns, card.y + 3, columns, 1),
        progress.history(columns, 10_000),
        {
          style: { fg: palette.ember },
        },
      );
    }

    let y = body.y + 7;
    const models = session.models.length > 1 ? `${session.models.length} models` : (session.models[0] ?? "");
    line(
      frame,
      body.x + 1,
      y++,
      [
        [provider?.name ?? "", s.accent],
        ["  ·  ", s.faint],
        [models, s.text],
        ["  ·  ", s.faint],
        [mode?.name ?? "", s.muted],
        ["  ·  ", s.faint],
        [`${session.samples} samples per test`, s.muted],
      ],
      rect(body.x, y, width, 1),
    );

    // Problems first, where they can't be missed.
    const problems: string[] = [];
    if (progress.error) problems.push(progress.error);
    if (progress.providerError && !progress.error.includes(progress.providerError))
      problems.push(`Provider: ${progress.providerError}`);
    if (problems.length) {
      const lines = problems
        .flatMap((problem) => wrap(problem, width - 4))
        .slice(0, Math.max(1, Math.floor(body.rows / 3)));
      const box = panel(
        frame,
        rect(body.x, y + 1, width, lines.length + 2),
        progress.error ? "Run stopped" : "Provider warning",
        false,
      );
      lines.forEach((value, index) => text(frame, box.x, box.y + index, value, progress.error ? s.danger : s.warning));
      y += lines.length + 3;
    }

    y++;
    line(frame, body.x + 1, y, [
      ["Tests", s.bold],
      [`  ${progress.finishedTests.length}/${tests.length} done`, s.muted],
    ]);
    const list = rect(body.x, y + 1, width - 1, body.y + body.rows - y - 1);
    page = Math.max(1, list.rows);
    const firstActive = progress.tests.findIndex((test) => test.status === "running" || test.status === "rate-limited");
    if (follow && firstActive >= 0) selected = firstActive;
    offset = scrollTo(offset, selected, progress.tests.length, list.rows);
    const end = Math.min(progress.tests.length, offset + list.rows);
    const nameWidth = Math.min(18, Math.max(10, ...progress.tests.map((test) => test.name.length)) + 1);
    const tailWidth = 26;
    const miniWidth = Math.max(6, Math.min(40, list.columns - nameWidth - tailWidth - 6));
    for (let index = offset; index < end; index++) {
      const test = progress.tests[index];
      if (!test) continue;
      const rowY = list.y + index - offset;
      const active = test.status === "running" || test.status === "rate-limited";
      const x = line(frame, list.x + 1, rowY, [
        statusIcon(test, frame.time),
        [" ", {}],
        [fit(test.name, nameWidth), active ? s.bold : test.status === "queued" ? s.faint : s.text],
        [" ", {}],
      ]);
      const done = test.status === "passed" || test.status === "failed";
      meter(
        frame,
        rect(x, rowY, miniWidth, 1),
        test.total ? test.current / test.total : 0,
        done ? scoreStyle(test.passAtOne) : active ? s.brand : s.faint,
      );
      const tail: Segment[] = [
        [`  ${String(test.current).padStart(String(test.total).length)}/${test.total}`, s.muted],
      ];
      if (done) {
        tail.push(["   pass@1 ", s.faint], [percent(test.passAtOne).padStart(4), scoreStyle(test.passAtOne)]);
      } else if (test.status === "rate-limited") {
        tail.push([`   waiting ${test.retryAfter}s`, s.warning]);
      }
      line(frame, x + miniWidth, rowY, tail, list);
    }
    drawScrollbar(frame, list.x + list.columns, list.y, list.rows, offset, progress.tests.length);
  }

  function keys(key: Key): boolean {
    if (stopped() && progress.error) {
      if (key.name === "enter") {
        ctx.go(providersScreen(ctx));
        return true;
      }
      if (key.name === "char" && key.text === "q") {
        ctx.quit();
        return true;
      }
    }
    if (key.name === "up" || key.name === "down" || key.name === "pageup" || key.name === "pagedown") {
      follow = false;
      const step = key.name === "up" ? -1 : key.name === "down" ? 1 : key.name === "pageup" ? -page : page;
      selected = Math.max(0, Math.min(progress.tests.length - 1, selected + step));
      offset = scrollTo(offset, selected, progress.tests.length, page);
      return true;
    }
    if (key.name === "char" && key.text === "f") {
      follow = true;
      return true;
    }
    return false;
  }

  return {
    step: "Run",
    detail: () => (stopped() ? "The run has stopped" : "Generating and testing components"),
    view,
    keys,
    hints: () =>
      stopped() && progress.error
        ? [
            ["⏎", "new run"],
            ["q", "quit"],
          ]
        : [
            ["↑↓", "scroll"],
            ["f", "follow"],
            ["esc esc", "stop & quit"],
          ],
    leave: () => {
      ctx.tick(0);
      if (!stopped()) handle.cancel();
    },
  };
}
