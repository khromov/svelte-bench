import { type Frame, type Key, type Rect, text } from "tui";
import type { Ctx, Screen } from "../app.ts";
import { s, scoreStyle } from "../theme.ts";
import {
  bigTextWidth,
  digitIndex,
  drawBigText,
  drawScrollbar,
  duration,
  fit,
  keycap,
  line,
  meter,
  moveFocus,
  panel,
  percent,
  rect,
  type Segment,
  spinner,
} from "../ui.ts";
import type { RunSummary } from "./benchmark.ts";
import { MODES } from "./mode.ts";
import { providersScreen } from "./providers.ts";

const ACTIONS = ["Open the report", "Run another benchmark", "Quit"] as const;

export function resultsScreen(ctx: Ctx, summary: RunSummary): Screen {
  const { session, deps } = ctx;
  const { progress } = summary;
  let selected = 0;
  let opening = false;
  let offset = 0;
  let page = 1;
  const tests = progress.tests;
  const score = progress.score ?? 0;
  const passed = tests.filter((test) => test.status === "passed").length;
  const best = [...tests].sort((a, b) => b.passAtOne - a.passAtOne)[0];
  const worst = [...tests].sort((a, b) => a.passAtOne - b.passAtOne)[0];

  function act(index: number) {
    selected = index;
    if (index === 0) {
      opening = true;
      deps
        .openResults()
        .then(
          () => ctx.flash("Opened the report in your browser", "success"),
          (failure: unknown) =>
            ctx.flash(
              `Couldn't open the report: ${failure instanceof Error ? failure.message : String(failure)}`,
              "danger",
            ),
        )
        .finally(() => {
          opening = false;
          ctx.redraw();
        });
    } else if (index === 1) {
      ctx.go(providersScreen(ctx));
    } else {
      ctx.quit();
    }
  }

  function view(frame: Frame, body: Rect) {
    ctx.tick(opening ? 80 : 0);
    const width = Math.min(body.columns, 110);
    const label = percent(score);

    // The score, big, beside what was run.
    const hero = panel(frame, rect(body.x, body.y, Math.max(bigTextWidth(label) + 6, 22), 7), "pass@1", true);
    drawBigText(
      frame,
      hero.x + Math.floor((hero.columns - bigTextWidth(label)) / 2),
      hero.y + 1,
      label,
      scoreStyle(score),
    );
    const x = body.x + Math.max(bigTextWidth(label) + 6, 22) + 3;
    const facts: Segment[][] = [
      [
        ["✓ ", s.success],
        ["Benchmark complete", s.bold],
        [`  in ${duration(summary.elapsedMs)}`, s.muted],
      ],
      [
        ["Provider  ", s.muted],
        [session.provider?.name ?? "", s.accent],
      ],
      [
        ["Models    ", s.muted],
        [session.models.join(", "), s.text],
      ],
      [
        ["Mode      ", s.muted],
        [MODES.find((m) => m.mode === session.mode)?.name ?? "", s.text],
        [`  ·  ${progress.doneSamples} samples`, s.muted],
      ],
      [
        ["Passed    ", s.muted],
        [`${passed} of ${tests.length} tests`, s.text],
        ["  (at least one correct sample)", s.faint],
      ],
    ];
    if (best && worst && best !== worst) {
      facts.push([
        ["Range     ", s.muted],
        [`${worst.name} ${percent(worst.passAtOne)}`, scoreStyle(worst.passAtOne)],
        [" → ", s.faint],
        [`${best.name} ${percent(best.passAtOne)}`, scoreStyle(best.passAtOne)],
      ]);
    }
    facts.forEach((segments, index) =>
      line(frame, x, body.y + index, segments, rect(x, body.y + index, body.x + width - x, 1)),
    );

    // Actions.
    let y = body.y + 8;
    ACTIONS.forEach((action, index) => {
      const focused = index === selected;
      const busy = index === 0 && opening;
      const label = busy ? `${action}  ${spinner(frame.time)}` : action;
      const cellWidth = 28;
      const cx = body.x + index * (cellWidth + 2);
      if (cx + cellWidth > body.x + width) return;
      line(frame, cx, y, [
        [focused ? "▌" : " ", focused ? s.focus : {}],
        [keycap(index), focused ? s.focus : s.keycap],
        [" ", focused ? s.focus : {}],
        [fit(label, cellWidth - 3), focused ? s.focus : s.text],
      ]);
    });

    // Every test, best first.
    y += 2;
    line(frame, body.x + 1, y, [
      ["Tests", s.bold],
      ["  pass@1, then pass@10 across samples", s.muted],
    ]);
    const list = rect(body.x, y + 1, width - 1, body.y + body.rows - y - 1);
    page = Math.max(1, list.rows);
    offset = Math.max(0, Math.min(offset, tests.length - list.rows));
    const ranked = [...tests].sort((a, b) => b.passAtOne - a.passAtOne || a.name.localeCompare(b.name));
    const nameWidth = Math.min(18, Math.max(10, ...tests.map((test) => test.name.length)) + 1);
    const barWidth = Math.max(8, Math.min(48, list.columns - nameWidth - 24));
    for (let index = 0; index < list.rows && offset + index < ranked.length; index++) {
      const test = ranked[offset + index];
      if (!test) continue;
      const rowY = list.y + index;
      const style = scoreStyle(test.passAtOne);
      const at = line(frame, list.x + 1, rowY, [
        [test.status === "passed" ? "✓" : "✗", test.status === "passed" ? s.success : s.danger],
        [" ", {}],
        [fit(test.name, nameWidth), s.text],
        [" ", {}],
      ]);
      meter(frame, rect(at, rowY, barWidth, 1), test.passAtOne, style);
      line(
        frame,
        at + barWidth,
        rowY,
        [
          [`  ${percent(test.passAtOne).padStart(4)}`, style],
          [`   ${percent(test.passAtTen).padStart(4)}`, s.muted],
        ],
        list,
      );
    }
    drawScrollbar(frame, list.x + list.columns, list.y, list.rows, offset, tests.length);
    if (progress.resultsSaved) {
      text(
        frame,
        body.x + 1,
        body.y + body.rows - 1,
        `Saved ${progress.resultsSaved}`,
        s.faint,
        rect(body.x, 0, width, body.rows + body.y),
      );
    }
  }

  function keys(key: Key): boolean {
    if (opening) return key.name !== "escape";
    const digit = digitIndex(key, 0, ACTIONS.length);
    if (digit >= 0) {
      act(digit);
      return true;
    }
    if (key.name === "left" || key.name === "right") {
      selected = (selected + (key.name === "left" ? ACTIONS.length - 1 : 1)) % ACTIONS.length;
      return true;
    }
    if (key.name === "enter") {
      act(selected);
      return true;
    }
    if (key.name === "char" && key.text === "q" && !key.ctrl) {
      ctx.quit();
      return true;
    }
    if (key.name === "up" || key.name === "down" || key.name === "pageup" || key.name === "pagedown") {
      const moved = moveFocus(key, offset, Math.max(1, tests.length - page + 1), page, false);
      offset = moved ?? offset;
      return true;
    }
    return false;
  }

  return {
    step: "Results",
    detail: () => "Scores are pass@k, as in HumanEval",
    view,
    keys,
    hints: () => [
      ["←→", "move"],
      ["1–3", "pick"],
      ["⏎", "select"],
      ["↑↓", "scroll tests"],
      ["q", "quit"],
    ],
    leave: () => ctx.tick(0),
  };
}
