import {
  createTextEditing,
  drawBox,
  drawMeter,
  type Frame,
  type Key,
  type Rect,
  type StyleInput,
  text,
  truncate,
  widthOf,
} from "tui";
import { palette, s } from "./theme.ts";

export type Segment = readonly [string, StyleInput?];

/**
 * Writes segments one after another on a row, clipped to the columns of `clip`: only its left and
 * right edges count. Returns the column after them.
 */
export function line(frame: Frame, x: number, y: number, segments: readonly Segment[], area?: Rect): number {
  const clip = area ? { x: area.x, y, columns: area.columns, rows: 1 } : undefined;
  let at = x;
  for (const [value, style] of segments) {
    if (clip && at >= clip.x + clip.columns) break;
    at = text(frame, at, y, value, style ?? {}, clip);
  }
  return at;
}

export function segmentsWidth(segments: readonly Segment[]): number {
  return segments.reduce((sum, [value]) => sum + widthOf(value), 0);
}

/** Writes segments ending at the right edge of `rect`. */
export function lineRight(frame: Frame, rect: Rect, y: number, segments: readonly Segment[]): number {
  const x = Math.max(rect.x, rect.x + rect.columns - segmentsWidth(segments));
  line(frame, x, y, segments, rect);
  return x;
}

export function fit(value: string, columns: number): string {
  if (columns <= 0) return "";
  const cut = truncate(value, columns, "…");
  return cut + " ".repeat(Math.max(0, columns - widthOf(cut)));
}

export function rect(x: number, y: number, columns: number, rows: number): Rect {
  return { x, y, columns: Math.max(0, columns), rows: Math.max(0, rows) };
}

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export function spinner(time: number): string {
  return SPINNER[Math.floor(time / 80) % SPINNER.length] ?? "⠋";
}

/** A rounded panel with an optional title; returns the rect inside it, padded a column. */
export function panel(frame: Frame, area: Rect, title = "", focused = false): Rect {
  const inner = drawBox(frame.cells, area, {
    border: "rounded",
    style: frame.styles.style(focused ? { fg: palette.orange } : s.rule),
    title: title ? ` ${title} ` : undefined,
    titleStyle: frame.styles.style(focused ? s.brand : s.muted),
  });
  return rect(inner.x + 1, inner.y, inner.columns - 2, inner.rows);
}

/** A horizontal rule. */
export function rule(frame: Frame, x: number, y: number, columns: number, style: StyleInput = s.rule) {
  if (columns > 0) text(frame, x, y, "─".repeat(columns), style);
}

/**
 * The Svelte "S", drawn in half blocks from a 5×6 bitmap, three rows tall. Not the logo itself:
 * a mark in its color that sits beside the wordmark.
 */
const MARK = ["▄▀▀▀▀", " ▀▀▀▄", "▀▀▀▀ "];

export function drawMark(frame: Frame, x: number, y: number) {
  MARK.forEach((row, index) => text(frame, x, y + index, row, s.brand));
}

export const STEPS = ["Provider", "Mode", "Models", "Run", "Results"] as const;
export type Step = (typeof STEPS)[number];

/** The header: the mark and wordmark, and where the run's setup is. Returns the rows it took. */
export function drawHeader(frame: Frame, area: Rect, step: Step, detail = ""): number {
  const compact = area.rows < 22 || area.columns < 60;
  const steps: Segment[] = [];
  const current = STEPS.indexOf(step);
  STEPS.forEach((name, index) => {
    if (index) steps.push([" › ", s.faint]);
    steps.push([name, index === current ? s.brand : index < current ? s.muted : s.faint]);
  });

  if (compact) {
    line(
      frame,
      area.x,
      area.y,
      [
        ["▌", s.brand],
        ["svelte", s.brand],
        ["bench", s.bold],
      ],
      area,
    );
    if (area.columns >= 60) lineRight(frame, area, area.y, steps);
    rule(frame, area.x, area.y + 1, area.columns);
    return 2;
  }

  drawMark(frame, area.x, area.y);
  const x = area.x + 7;
  line(
    frame,
    x,
    area.y,
    [
      ["svelte", s.brand],
      ["bench", s.bold],
    ],
    area,
  );
  line(
    frame,
    x,
    area.y + 1,
    [[detail || "HumanEval-style benchmarks for Svelte 5 components", s.muted]],
    rect(x, area.y + 1, area.columns - 7, 1),
  );
  const stepsWidth = segmentsWidth(steps);
  if (area.columns - 7 > stepsWidth) line(frame, x, area.y + 2, steps, area);
  rule(frame, area.x, area.y + 3, area.columns);
  return 5;
}

export type Hint = readonly [keys: string, label: string];

/** The key hints at the bottom, dropping the last ones that don't fit. */
export function drawHints(frame: Frame, area: Rect, hints: readonly Hint[]) {
  let x = area.x;
  for (const [keys, label] of hints) {
    const width = widthOf(keys) + 1 + widthOf(label) + 3;
    if (x + width - 3 > area.x + area.columns) break;
    x = line(
      frame,
      x,
      area.y,
      [
        [keys, s.key],
        [" ", {}],
        [label, s.muted],
        ["   ", {}],
      ],
      area,
    );
  }
}

export type Tone = "info" | "success" | "warning" | "danger";

export function toneStyle(tone: Tone): StyleInput {
  return tone === "success" ? s.success : tone === "warning" ? s.warning : tone === "danger" ? s.danger : s.accent;
}

export function toneIcon(tone: Tone): string {
  return tone === "success" ? "✓" : tone === "warning" ? "!" : tone === "danger" ? "✗" : "●";
}

/** A one-line keycap for numbered rows: `1`…`9`, `0`. */
export const LIST_KEYS = "1234567890";

export function keycap(row: number): string {
  return row >= 0 && row < LIST_KEYS.length ? (LIST_KEYS[row] ?? " ") : " ";
}

/** The index a digit picks among rows `start` to `end`, or -1. */
export function digitIndex(key: Key, start: number, end: number): number {
  if (key.name !== "char" || key.ctrl || key.alt || key.text.length !== 1) return -1;
  const row = LIST_KEYS.indexOf(key.text);
  const index = start + row;
  return row >= 0 && index < end ? index : -1;
}

/** Keeps the focused row in view: the first visible row, given the last one. */
export function scrollTo(offset: number, selected: number, count: number, rows: number): number {
  const size = Math.min(count, Math.max(0, rows));
  return Math.max(0, Math.min(Math.max(offset, selected - size + 1), selected, count - size));
}

/** The group of ten visible rows that holds the focused one, numbered 1–0. */
export function numberedWindow(start: number, end: number, selected: number): [number, number] {
  const first = start + Math.floor(Math.max(0, selected - start) / LIST_KEYS.length) * LIST_KEYS.length;
  return [first, Math.min(first + LIST_KEYS.length, end)];
}

/** Where Up, Down, the page keys, Home and End move a list's focus; null when the key isn't one. */
export function moveFocus(key: Key, selected: number, count: number, page: number, wrap = true): number | null {
  if (!count) return null;
  const last = count - 1;
  switch (key.name) {
    case "up":
      return selected > 0 ? selected - 1 : wrap ? last : 0;
    case "down":
      return selected < last ? selected + 1 : wrap ? 0 : last;
    case "pageup":
      return Math.max(0, selected - Math.max(1, page));
    case "pagedown":
      return Math.min(last, selected + Math.max(1, page));
    case "home":
      return 0;
    case "end":
      return last;
    default:
      return null;
  }
}

/** A thin scrollbar: the track in faint grey, the thumb in orange. */
export function drawScrollbar(frame: Frame, x: number, y: number, rows: number, offset: number, total: number) {
  if (total <= rows || rows <= 0) return;
  const size = Math.max(1, Math.round((rows * rows) / total));
  const top = Math.round(((rows - size) * offset) / Math.max(1, total - rows));
  for (let row = 0; row < rows; row++) {
    const thumb = row >= top && row < top + size;
    text(frame, x, y + row, thumb ? "┃" : "│", thumb ? s.brand : s.track);
  }
}

export function isChar(key: Key, value: string): boolean {
  return key.name === "char" && key.text === value && !key.ctrl && !key.alt;
}

export const isSpace = (key: Key) => key.base === "space" && !key.ctrl && !key.alt;

/** One line of text being typed: shell-style editing, a whole paste at once. */
export class TextField {
  value = "";
  cursor = 0;
  private readonly editing = createTextEditing();

  constructor(value = "") {
    this.set(value);
  }

  set(value: string) {
    this.value = value;
    this.cursor = value.length;
  }

  /** Applies a key; true when it changed the text or moved the cursor. */
  edit(key: Key): boolean {
    if (key.name === "char" && (key.ctrl || key.alt) && !/^[a-z]$/.test(key.base)) return false;
    const next = this.editing.edit({ value: this.value, cursor: this.cursor }, key);
    if (!next) return false;
    this.value = next.value;
    this.cursor = next.cursor;
    return true;
  }
}

/**
 * Draws a field's text on one row with the terminal cursor in it, scrolled to keep the cursor in
 * view. `mask` draws each character as a dot, for keys.
 */
export function drawFieldText(
  frame: Frame,
  area: Rect,
  field: TextField,
  options: { placeholder?: string; mask?: boolean; focused?: boolean; style?: StyleInput } = {},
) {
  const { placeholder = "", mask = false, focused = true, style = {} } = options;
  if (!field.value) {
    if (placeholder) text(frame, area.x, area.y, truncate(placeholder, area.columns, "…"), s.faint, area);
    if (focused) frame.cursor = { x: area.x, y: area.y };
    return;
  }
  const shown = mask ? "•".repeat([...field.value].length) : field.value;
  const before = mask ? [...field.value.slice(0, field.cursor)].length : widthOf(field.value.slice(0, field.cursor));
  const offset = Math.max(0, before - area.columns + 1);
  const visible = mask ? shown.slice(offset, offset + area.columns) : sliceColumns(shown, offset, area.columns);
  text(frame, area.x, area.y, visible, style, area);
  if (focused) frame.cursor = { x: area.x + before - offset, y: area.y };
}

function sliceColumns(value: string, from: number, columns: number): string {
  let out = "";
  let at = 0;
  for (const char of value) {
    const width = widthOf(char);
    if (at >= from && at + width <= from + columns) out += char;
    at += width;
  }
  return out;
}

/** A labelled input in a rounded box, three rows tall. */
export function drawInputBox(
  frame: Frame,
  area: Rect,
  label: string,
  field: TextField,
  options: { placeholder?: string; mask?: boolean; focused?: boolean; prefix?: Segment } = {},
) {
  const inner = panel(frame, rect(area.x, area.y, area.columns, 3), label, options.focused ?? true);
  let x = inner.x;
  if (options.prefix) x = line(frame, x, inner.y, [options.prefix, [" ", {}]]);
  drawFieldText(frame, rect(x, inner.y, inner.x + inner.columns - x, 1), field, options);
}

/** A bar for 0–1, in eighths of a cell. */
export function meter(frame: Frame, area: Rect, value: number, style: StyleInput = s.brand) {
  drawMeter(frame, area, Math.max(0, Math.min(1, value)), { style, track: s.track });
}

export function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

export function duration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** Big digits, 3×5 pixels each, drawn three rows tall in half blocks. */
const GLYPHS: Record<string, string[]> = {
  "0": ["###", "#.#", "#.#", "#.#", "###"],
  "1": [".#.", "##.", ".#.", ".#.", "###"],
  "2": ["###", "..#", "###", "#..", "###"],
  "3": ["###", "..#", ".##", "..#", "###"],
  "4": ["#.#", "#.#", "###", "..#", "..#"],
  "5": ["###", "#..", "###", "..#", "###"],
  "6": ["###", "#..", "###", "#.#", "###"],
  "7": ["###", "..#", ".#.", ".#.", ".#."],
  "8": ["###", "#.#", "###", "#.#", "###"],
  "9": ["###", "#.#", "###", "..#", "###"],
  "%": ["#.#", "..#", ".#.", "#..", "#.#"],
  "-": ["...", "...", "###", "...", "..."],
};

export function bigTextWidth(value: string): number {
  return Math.max(0, value.length * 4 - 1);
}

export function drawBigText(frame: Frame, x: number, y: number, value: string, style: StyleInput) {
  let at = x;
  for (const char of value) {
    const glyph = GLYPHS[char] ?? GLYPHS["-"] ?? [];
    for (let row = 0; row < 3; row++) {
      let out = "";
      for (let column = 0; column < 3; column++) {
        const top = glyph[row * 2]?.[column] === "#";
        const bottom = glyph[row * 2 + 1]?.[column] === "#";
        out += top && bottom ? "█" : top ? "▀" : bottom ? "▄" : " ";
      }
      text(frame, at, y + row, out, style);
    }
    at += 4;
  }
}
