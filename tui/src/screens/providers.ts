import { type Frame, type Key, type Rect, text, wrap } from "tui";
import type { Ctx, Screen } from "../app.ts";
import { allProviders, apiKeyFor, OLLAMA_ENV_KEY, type Provider, requiresApiKey } from "../lib/config.ts";
import { supportsValidation } from "../lib/validate.ts";
import { palette, s } from "../theme.ts";
import {
  digitIndex,
  drawScrollbar,
  fit,
  keycap,
  line,
  moveFocus,
  numberedWindow,
  panel,
  rect,
  type Segment,
  scrollTo,
  spinner,
} from "../ui.ts";
import { apiKeyScreen } from "./api-key.ts";
import { modeScreen } from "./mode.ts";

/** Hides all but the ends of a key. */
export function maskKey(key: string): string {
  if (key.length <= 8) return "•".repeat(key.length);
  return `${key.slice(0, 4)}${"•".repeat(Math.min(12, key.length - 8))}${key.slice(-4)}`;
}

type Status = "valid" | "checking" | "invalid" | "stored" | "missing" | "local";

export function providerStatus(ctx: Ctx, provider: Provider): Status {
  const key = apiKeyFor(ctx.session.config, provider, ctx.deps.env);
  const validation = ctx.session.validation.get(provider.key);
  if (validation?.state === "valid") return "valid";
  if (validation?.state === "invalid") return "invalid";
  if (validation?.state === "checking") return "checking";
  if (!requiresApiKey(provider)) return "local";
  return key ? "stored" : "missing";
}

function statusSegments(status: Status, time: number): Segment[] {
  switch (status) {
    case "valid":
      return [
        ["✓ ", s.success],
        ["ready", s.success],
      ];
    case "checking":
      return [
        [`${spinner(time)} `, s.accent],
        ["checking", s.muted],
      ];
    case "invalid":
      return [
        ["✗ ", s.danger],
        ["key rejected", s.danger],
      ];
    case "stored":
      return [
        ["● ", s.accentSoft],
        ["key saved", s.muted],
      ];
    case "local":
      return [
        ["◌ ", s.muted],
        ["local", s.muted],
      ];
    default:
      return [
        ["○ ", s.faint],
        ["add key", s.faint],
      ];
  }
}

/** Checks every saved key once a session, all at once, so the list can say which are good. */
export function validateSavedKeys(ctx: Ctx, providers: Provider[]) {
  const { session, deps } = ctx;
  for (const provider of providers) {
    const key = apiKeyFor(session.config, provider, deps.env);
    if (!key || session.validation.has(provider.key) || !supportsValidation(provider.key)) continue;
    session.validation.set(provider.key, { state: "checking" });
    deps
      .validateApiKey(provider.key, key)
      .then(
        () => session.validation.set(provider.key, { state: "valid" }),
        (error: unknown) =>
          session.validation.set(provider.key, {
            state: "invalid",
            error: (error instanceof Error ? error.message : String(error)).replaceAll(key, "[redacted]"),
          }),
      )
      .finally(() => ctx.redraw());
  }
}

export function providersScreen(ctx: Ctx): Screen {
  const providers = allProviders();
  const { session, deps } = ctx;
  let selected = Math.max(
    0,
    providers.findIndex((provider) => provider.key === session.provider?.key),
  );
  let offset = 0;
  let page = 10;
  validateSavedKeys(ctx, providers);

  const checking = () => [...session.validation.values()].some((v) => v.state === "checking");

  function choose(index: number) {
    const provider = providers[index];
    if (!provider) return;
    selected = index;
    // A key still being checked goes ahead: the catalog request will say if it's bad.
    const status = providerStatus(ctx, provider);
    session.provider = provider;
    if (requiresApiKey(provider) && (status === "missing" || status === "invalid")) {
      ctx.go(apiKeyScreen(ctx, provider));
      return;
    }
    if (status === "invalid") {
      // Ollama: nothing to type, so say what's wrong instead.
      const validation = session.validation.get(provider.key);
      ctx.flash(validation?.state === "invalid" ? validation.error : "Provider unavailable", "danger");
      session.validation.delete(provider.key);
      validateSavedKeys(ctx, providers);
      return;
    }
    ctx.go(modeScreen(ctx));
  }

  function view(frame: Frame, body: Rect) {
    ctx.tick(checking() ? 80 : 0);
    const wide = body.columns >= 92;
    const listWidth = wide ? Math.min(52, Math.floor(body.columns * 0.5)) : body.columns;
    const titleY = body.y;
    line(frame, body.x, titleY, [["Choose a provider", s.bold]]);
    const ready = providers.filter((provider) => {
      const status = providerStatus(ctx, provider);
      return status === "valid" || status === "stored";
    }).length;
    line(frame, body.x, titleY + 1, [[`${ready} with keys · ${providers.length} supported`, s.muted]]);

    const list = rect(body.x, titleY + 3, listWidth, body.rows - 3);
    page = Math.max(1, list.rows);
    offset = scrollTo(offset, selected, providers.length, list.rows);
    const end = Math.min(providers.length, offset + list.rows);
    const [first] = numberedWindow(offset, end, selected);

    for (let index = offset; index < end; index++) {
      const provider = providers[index];
      if (!provider) continue;
      const y = list.y + index - offset;
      const focused = index === selected;
      const row = index - first;
      const status = statusSegments(providerStatus(ctx, provider), frame.time);
      const statusWidth = 15;
      const nameWidth = list.columns - 6 - statusWidth;
      if (focused) line(frame, list.x, y, [[" ".repeat(list.columns - 1), s.focus]]);
      line(frame, list.x, y, [
        [focused ? "▌" : " ", focused ? s.focus : s.text],
        [row >= 0 && row < 10 ? keycap(row) : " ", focused ? s.focus : s.keycap],
        ["  ", focused ? s.focus : s.text],
        [fit(provider.name, nameWidth), focused ? s.focus : s.text],
      ]);
      line(
        frame,
        list.x + list.columns - statusWidth - 1,
        y,
        focused ? status.map(([value]) => [value, s.focusMuted] as Segment) : status,
      );
    }
    drawScrollbar(frame, list.x + list.columns, list.y, list.rows, offset, providers.length);

    if (wide) {
      const x = list.x + list.columns + 3;
      details(frame, rect(x, titleY, body.x + body.columns - x, Math.min(body.rows, 14)));
    }
  }

  function details(frame: Frame, area: Rect) {
    const provider = providers[selected];
    if (!provider) return;
    const inner = panel(frame, area, provider.name, true);
    const key = apiKeyFor(session.config, provider, deps.env);
    const status = providerStatus(ctx, provider);
    let y = inner.y + 1;
    const row = (label: string, value: Segment[]) => {
      line(frame, inner.x, y, [[label.padEnd(10), s.muted], ...value], inner);
      y++;
    };
    row("Provider", [[provider.id, s.peach]]);
    if (provider.envKey === OLLAMA_ENV_KEY) {
      row("Host", [[key, s.text]]);
    } else {
      row("Variable", [[provider.envKey, s.text]]);
      row("Key", key ? [[maskKey(key), s.text]] : [["not set", s.faint]]);
    }
    row("Status", statusSegments(status, frame.time));
    y++;
    const validation = session.validation.get(provider.key);
    const message =
      validation?.state === "invalid"
        ? validation.error
        : status === "missing"
          ? "Press Enter to add a key. It's checked, then saved to .env."
          : status === "stored"
            ? "This provider can't check a key without a model; it's used as saved."
            : status === "local"
              ? "Runs against your local Ollama server."
              : status === "valid"
                ? "Press Enter to set up a run."
                : "Checking the saved key…";
    for (const value of wrap(message, inner.columns).slice(0, Math.max(0, inner.y + inner.rows - y))) {
      text(frame, inner.x, y++, value, validation?.state === "invalid" ? s.danger : s.muted);
    }
  }

  function keys(key: Key): boolean {
    const end = Math.min(providers.length, offset + page);
    const [first, last] = numberedWindow(offset, end, selected);
    const digit = digitIndex(key, first, last);
    if (digit >= 0) {
      choose(digit);
      return true;
    }
    const moved = moveFocus(key, selected, providers.length, page, providers.length < 25);
    if (moved !== null) {
      selected = moved;
      return true;
    }
    if (key.name === "enter" || key.name === "right") {
      choose(selected);
      return true;
    }
    // Typeahead: a letter jumps to the next provider that starts with it.
    if (key.name === "char" && !key.ctrl && !key.alt && /^\p{L}$/u.test(key.text)) {
      const letter = key.text.toLowerCase();
      for (let step = 1; step <= providers.length; step++) {
        const index = (selected + step) % providers.length;
        if (providers[index]?.name.toLowerCase().startsWith(letter)) {
          selected = index;
          break;
        }
      }
      return true;
    }
    return false;
  }

  return {
    step: "Provider",
    view,
    keys,
    hints: () => [
      ["↑↓", "move"],
      ["1–0", "pick"],
      ["a–z", "jump"],
      ["⏎", "select"],
      ["esc esc", "quit"],
    ],
    leave: () => ctx.tick(0),
  };
}
