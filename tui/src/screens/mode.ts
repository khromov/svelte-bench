import { type Frame, type Key, type Rect, wrap } from "tui";
import type { Ctx, Screen } from "../app.ts";
import type { ExecutionMode } from "../lib/runner.ts";
import { s } from "../theme.ts";
import { digitIndex, fit, line, moveFocus, panel, rect, type Segment } from "../ui.ts";
import { modelsScreen } from "./models.ts";
import { providersScreen } from "./providers.ts";

interface Option {
  mode: ExecutionMode;
  name: string;
  tagline: string;
  description: string;
  /** How many things run at once, as a picture: one bar per lane. */
  lanes: number;
  badge?: string;
}

export const MODES: Option[] = [
  {
    mode: "parallel",
    name: "Parallel",
    tagline: "Samples run concurrently",
    description: "Each category's samples generate at once. Fast and gentle on rate limits.",
    lanes: 3,
    badge: "recommended",
  },
  {
    mode: "sequential",
    name: "Sequential",
    tagline: "One sample at a time",
    description: "The slowest and steadiest: easiest to follow, and kind to local models.",
    lanes: 1,
  },
  {
    mode: "madmax",
    name: "MADMAX",
    tagline: "Everything at once",
    description: "Every model, category and sample concurrent. Fastest; expect rate limits.",
    lanes: 6,
  },
];

export function modeScreen(ctx: Ctx): Screen {
  const { session } = ctx;
  let selected = Math.max(
    0,
    MODES.findIndex((option) => option.mode === session.mode),
  );

  function choose(index: number) {
    const option = MODES[index];
    if (!option) return;
    session.mode = option.mode;
    ctx.go(modelsScreen(ctx));
  }

  function lanes(option: Option, focused: boolean): Segment[] {
    const out: Segment[] = [];
    for (let lane = 0; lane < 6; lane++)
      out.push([lane < option.lanes ? "▮" : "▯", lane < option.lanes ? (focused ? s.brand : s.accentSoft) : s.track]);
    return out;
  }

  function view(frame: Frame, body: Rect) {
    line(frame, body.x, body.y, [
      ["How should ", s.bold],
      [session.provider?.name ?? "it", s.brand],
      [" run?", s.bold],
    ]);
    line(frame, body.x, body.y + 1, [["Every mode runs the same tests and scores the same way.", s.muted]]);
    const top = body.y + 3;
    const across = body.columns >= 84;
    if (across) {
      const width = Math.floor((body.columns - 4) / 3);
      MODES.forEach((option, index) => card(frame, rect(body.x + index * (width + 2), top, width, 9), option, index));
    } else {
      const height = Math.max(3, Math.min(5, Math.floor((body.rows - 3) / 3)));
      MODES.forEach((option, index) =>
        card(frame, rect(body.x, top + index * height, Math.min(body.columns, 72), height), option, index),
      );
    }
  }

  function card(frame: Frame, area: Rect, option: Option, index: number) {
    const focused = index === selected;
    const inner = panel(frame, area, "", focused);
    let y = inner.y;
    const end = inner.y + inner.rows;
    line(
      frame,
      inner.x,
      y,
      [
        [`${index + 1} `, s.keycap],
        [option.name, focused ? s.brand : s.bold],
      ],
      inner,
    );
    if (option.badge && inner.columns > option.name.length + option.badge.length + 6) {
      line(frame, inner.x + inner.columns - option.badge.length - 2, y, [
        [` ${option.badge} `, focused ? s.badge : s.muted],
      ]);
    }
    y++;
    if (y < end) line(frame, inner.x, y++, [[fit(option.tagline, inner.columns), s.text]], inner);
    if (inner.rows >= 5) {
      y++;
      for (const value of wrap(option.description, inner.columns).slice(0, Math.max(0, end - y - 1))) {
        line(frame, inner.x, y++, [[value, s.muted]], inner);
      }
      line(frame, inner.x, end - 1, [["concurrency ", s.faint], ...lanes(option, focused)], inner);
    } else if (y < end) {
      line(frame, inner.x, y, [...lanes(option, focused), ["  ", {}], [option.description, s.muted]], inner);
    }
  }

  function keys(key: Key): boolean {
    const digit = digitIndex(key, 0, MODES.length);
    if (digit >= 0) {
      choose(digit);
      return true;
    }
    const step = key.name === "left" ? "up" : key.name === "right" ? "down" : key.name;
    const moved = moveFocus({ ...key, name: step as Key["name"] }, selected, MODES.length, 1);
    if (moved !== null) {
      selected = moved;
      return true;
    }
    if (key.name === "enter" || key.name === "tab") {
      choose(selected);
      return true;
    }
    if (key.name === "escape" || key.name === "backspace") {
      ctx.go(providersScreen(ctx));
      return true;
    }
    return false;
  }

  return {
    step: "Mode",
    view,
    keys,
    hints: () => [
      ["←→", "move"],
      ["1–3", "pick"],
      ["⏎", "select"],
      ["esc", "back"],
    ],
  };
}
