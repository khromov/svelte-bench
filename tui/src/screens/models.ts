import { findMatch, type Frame, type Key, type Rect, truncate, widthOf } from "tui";
import type { Ctx, Screen } from "../app.ts";
import { apiKeyFor } from "../lib/config.ts";
import type { Model } from "../lib/models.ts";
import { searchModels } from "../lib/search.ts";
import { s } from "../theme.ts";
import {
  digitIndex,
  drawInputBox,
  drawScrollbar,
  isSpace,
  keycap,
  line,
  moveFocus,
  numberedWindow,
  rect,
  type Segment,
  scrollTo,
  spinner,
  TextField,
  type Hint,
} from "../ui.ts";
import { benchmarkScreen } from "./benchmark.ts";
import { modeScreen } from "./mode.ts";
import { modelUrlScreen } from "./model-url.ts";

const MODE_NAMES = { parallel: "Parallel", sequential: "Sequential", madmax: "MADMAX" } as const;

export function formatDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** The model ID with the query's first match drawn as a match. */
function idSegments(id: string, query: string, base: Segment[1], match: Segment[1]): Segment[] {
  const at = query ? findMatch(id, query) : -1;
  if (at < 0) return [[id, base]];
  return [
    [id.slice(0, at), base],
    [id.slice(at, at + query.length), match],
    [id.slice(at + query.length), base],
  ];
}

export function modelsScreen(ctx: Ctx): Screen {
  const { session, deps } = ctx;
  const provider = session.provider;
  const field = new TextField();
  const marked = new Set<string>(session.models.length > 1 ? session.models : []);
  let models: Model[] = [];
  let filtered: Model[] = [];
  let loading = true;
  let error = "";
  let selected = 0;
  let offset = 0;
  let page = 10;
  /** Digits type into the search instead of picking rows. */
  let typeDigits = false;
  let alive = true;

  if (provider) {
    deps.fetchModels(provider.key, apiKeyFor(session.config, provider, deps.env)).then(
      (result) => {
        if (!alive) return;
        models = result;
        loading = false;
        refilter();
        const previous = session.models.length === 1 ? filtered.findIndex((m) => m.id === session.models[0]) : -1;
        if (previous >= 0) selected = previous;
        ctx.redraw();
      },
      (failure: unknown) => {
        if (!alive) return;
        loading = false;
        error = failure instanceof Error ? failure.message : String(failure);
        ctx.redraw();
      },
    );
  }

  function refilter() {
    filtered = searchModels(models, field.value);
    selected = 0;
    offset = 0;
  }

  /** Digits pick rows while the search is empty and nothing asked for them as text. */
  const shortcuts = () => !typeDigits && !field.value && !loading && filtered.length > 0;

  function toggle(index: number) {
    const model = filtered[index];
    if (!model) return;
    selected = index;
    if (marked.has(model.id)) marked.delete(model.id);
    else marked.add(model.id);
  }

  function run() {
    if (loading) return;
    let ids = models.filter((model) => marked.has(model.id)).map((model) => model.id);
    // Marked models that aren't in the catalog: custom IDs typed earlier.
    for (const id of marked) if (!ids.includes(id)) ids.push(id);
    if (!ids.length) {
      const focused = filtered[selected];
      const custom = field.value.trim();
      if (focused) ids = [focused.id];
      else if (custom) ids = [custom];
    }
    if (!ids.length) {
      ctx.flash("Type a model ID, or pick one from the list", "warning");
      return;
    }
    session.models = ids;
    session.modelUrls = {};
    ctx.go(provider?.id === "ollama" ? modelUrlScreen(ctx, ids) : benchmarkScreen(ctx));
  }

  function view(frame: Frame, body: Rect) {
    ctx.tick(loading ? 80 : 0);
    const width = Math.min(body.columns, 110);
    line(frame, body.x, body.y, [
      ["Pick models from ", s.bold],
      [provider?.name ?? "", s.brand],
      ["  ·  ", s.faint],
      [MODE_NAMES[session.mode], s.muted],
    ]);
    drawInputBox(frame, rect(body.x, body.y + 1, width, 3), "Search", field, {
      placeholder: loading ? "Loading the catalog…" : `Search ${models.length} models, or type any model ID`,
      prefix: ["⌕", s.accent],
    });

    // What's marked, and how Enter will read it.
    const status: Segment[] = [];
    if (marked.size) {
      status.push([`${marked.size} marked `, s.accent]);
      const names = [...marked];
      const shown = truncate(names.join(", "), Math.max(10, width - 16), "…");
      status.push([shown, s.muted]);
    } else if (!loading && !filtered.length && field.value.trim()) {
      status.push(
        ["No match in the catalog · ", s.muted],
        ["⏎", s.key],
        [" runs ", s.muted],
        [field.value.trim(), s.peach],
      );
    } else if (!loading && filtered.length) {
      status.push(
        ["⏎", s.key],
        [" runs the highlighted model · ", s.muted],
        ["space", s.key],
        [" marks several", s.muted],
      );
    }
    line(frame, body.x + 1, body.y + 4, status, rect(body.x, body.y + 4, width, 1));

    const list = rect(body.x, body.y + 6, width - 1, body.rows - 8);
    page = Math.max(1, list.rows);
    if (loading) {
      line(frame, list.x + 1, list.y, [
        [`${spinner(frame.time)} `, s.accent],
        [`Fetching ${provider?.name ?? ""} models…`, s.muted],
      ]);
      return;
    }
    if (error) {
      line(frame, list.x + 1, list.y, [
        ["✗ ", s.danger],
        ["Couldn't load the catalog", s.danger],
      ]);
      line(frame, list.x + 3, list.y + 1, [[error, s.muted]], list);
      line(
        frame,
        list.x + 3,
        list.y + 3,
        [
          ["You can still type a model ID above and press ", s.muted],
          ["⏎", s.key],
        ],
        list,
      );
      return;
    }

    offset = scrollTo(offset, selected, filtered.length, list.rows);
    const end = Math.min(filtered.length, offset + list.rows);
    const [first] = numberedWindow(offset, end, selected);
    const numbered = shortcuts();
    const query = field.value.trim();
    for (let index = offset; index < end; index++) {
      const model = filtered[index];
      if (!model) continue;
      const y = list.y + index - offset;
      const focused = index === selected;
      const isMarked = marked.has(model.id);
      const row = index - first;
      const base = focused ? s.focus : s.text;
      const date = model.addedAt ? formatDate(model.addedAt) : "";
      if (focused) line(frame, list.x, y, [[" ".repeat(list.columns), s.focus]]);
      const x = line(frame, list.x, y, [
        [focused ? "▌" : " ", base],
        [numbered && row >= 0 && row < 10 ? keycap(row) : " ", focused ? s.focus : s.keycap],
        [" ", base],
        [isMarked ? "●" : "○", focused ? s.focus : isMarked ? s.brand : s.faint],
        [" ", base],
      ]);
      const dateWidth = date ? date.length + 2 : 0;
      const idArea = rect(x, y, list.x + list.columns - x - dateWidth - 1, 1);
      const id = truncate(model.id, idArea.columns, "…");
      line(
        frame,
        x,
        y,
        idSegments(
          id,
          query,
          isMarked && !focused ? s.accent : base,
          focused ? { ...s.focus, underline: true } : s.brand,
        ),
        idArea,
      );
      const nameX = x + widthOf(id) + 2;
      if (model.name && model.name !== model.id && nameX + 4 < idArea.x + idArea.columns) {
        line(frame, nameX, y, [[model.name, focused ? s.focusMuted : s.faint]], idArea);
      }
      if (date) line(frame, list.x + list.columns - date.length - 1, y, [[date, focused ? s.focusMuted : s.faint]]);
    }
    drawScrollbar(frame, list.x + list.columns, list.y, list.rows, offset, filtered.length);

    const focusedModel = filtered[selected];
    const footerY = list.y + list.rows + 1;
    const count =
      filtered.length === models.length ? `${models.length} models` : `${filtered.length} of ${models.length}`;
    const footer: Segment[] = [[count, s.muted]];
    if (focusedModel?.description)
      footer.push(["  ·  ", s.faint], [focusedModel.description.replace(/\s+/g, " "), s.faint]);
    line(frame, body.x + 1, footerY, footer, rect(body.x, footerY, width, 1));
  }

  function keys(key: Key): boolean {
    if (key.name === "escape") {
      if (field.value) {
        field.set("");
        refilter();
      } else {
        ctx.go(modeScreen(ctx));
      }
      return true;
    }
    if (key.name === "enter") {
      run();
      return true;
    }
    if (key.name === "tab") {
      typeDigits = !typeDigits;
      return true;
    }
    if (shortcuts()) {
      const end = Math.min(filtered.length, offset + page);
      const [first, last] = numberedWindow(offset, end, selected);
      const digit = digitIndex(key, first, last);
      if (digit >= 0) {
        toggle(digit);
        return true;
      }
    }
    if (isSpace(key) && filtered.length && !loading) {
      toggle(selected);
      return true;
    }
    const moved = moveFocus(key, selected, filtered.length, page, filtered.length < 25);
    if (moved !== null && key.name !== "home" && key.name !== "end") {
      selected = moved;
      return true;
    }
    const before = field.value;
    if (field.edit(key)) {
      if (field.value !== before) refilter();
      return true;
    }
    return false;
  }

  return {
    step: "Models",
    view,
    keys,
    hints: () => [
      ["↑↓", "move"],
      [shortcuts() ? "space 1–0" : "space", "mark"],
      ...((!shortcuts() && typeDigits && !field.value ? [["tab", "number keys"]] : []) as Hint[]),
      ["⏎", "run"],
      ["esc", field.value ? "clear" : "back"],
    ],
    leave: () => {
      alive = false;
      ctx.tick(0);
    },
  };
}
