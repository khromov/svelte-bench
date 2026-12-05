import { type AppOptions, center, type Frame, type Key, matchesShortcut, type Rect, text, wrap } from "tui";
import { type Config, type Provider, saveApiKeys } from "./lib/config.ts";
import { fetchModels, type Model } from "./lib/models.ts";
import { discoverTests, type ExecutionMode, openResults, runBenchmark, stopAll } from "./lib/runner.ts";
import { validateApiKey } from "./lib/validate.ts";
import { providersScreen } from "./screens/providers.ts";
import { s, theme } from "./theme.ts";
import { drawHeader, drawHints, type Hint, line, rect, type Step, type Tone, toneIcon, toneStyle } from "./ui.ts";

/** What the app reaches outside itself through: swapped for fakes in tests. */
export interface Deps {
  fetchModels: (providerKey: string, apiKey: string) => Promise<Model[]>;
  validateApiKey: (providerKey: string, apiKey: string) => Promise<void>;
  saveApiKeys: (keys: Record<string, string>) => void;
  runBenchmark: typeof runBenchmark;
  openResults: () => Promise<void>;
  discoverTests: () => string[];
  env: NodeJS.ProcessEnv;
  now: () => number;
}

export const realDeps: Deps = {
  fetchModels,
  validateApiKey,
  saveApiKeys: (keys) => saveApiKeys(keys),
  runBenchmark,
  openResults,
  discoverTests: () => discoverTests(),
  env: process.env,
  now: () => Date.now(),
};

export type Validation = { state: "checking" } | { state: "valid" } | { state: "invalid"; error: string };

/** What the screens share: the configuration and what's been picked so far. */
export interface Session {
  config: Config;
  validation: Map<string, Validation>;
  provider: Provider | null;
  mode: ExecutionMode;
  models: string[];
  modelUrls: Record<string, string>;
  samples: number;
}

export interface Screen {
  step: Step;
  /** A line under the wordmark: what this screen is about. */
  detail?: () => string;
  view: (frame: Frame, body: Rect) => void;
  /** True when the screen used the key. */
  keys: (key: Key, frame: Frame) => boolean;
  hints: () => Hint[];
  /** Called when the screen is left. */
  leave?: () => void;
}

export interface Ctx {
  session: Session;
  deps: Deps;
  go: (screen: Screen) => void;
  redraw: () => void;
  quit: () => void;
  /** A short message over the hints, for a few seconds. */
  flash: (message: string, tone?: Tone) => void;
  /** Draws every `ms` while `active` says so: spinners and clocks. */
  tick: (ms: number) => void;
}

const MIN_COLUMNS = 48;
const MIN_ROWS = 14;
const DOUBLE_ESCAPE_MS = 1000;

export interface TuiApp {
  options: AppOptions;
  ctx: Ctx;
  current: () => Screen;
  /** Hooks the running app in: how to redraw and how to quit. */
  attach: (handlers: { redraw: () => void; quit: () => void }) => void;
}

export function createTui(config: Config, deps: Deps = realDeps): TuiApp {
  const session: Session = {
    config,
    validation: new Map(),
    provider: null,
    mode: "parallel",
    models: [],
    modelUrls: {},
    samples: 10,
  };
  let screen: Screen;
  let redrawApp = () => {};
  let quitApp = () => {};
  let notice: { message: string; tone: Tone; until: number } | null = null;
  let lastEscape = -Infinity;
  let timer: ReturnType<typeof setInterval> | null = null;
  let timerMs = 0;

  const ctx: Ctx = {
    session,
    deps,
    go(next) {
      screen?.leave?.();
      ctx.tick(0);
      screen = next;
      redrawApp();
    },
    redraw: () => redrawApp(),
    quit() {
      screen?.leave?.();
      ctx.tick(0);
      stopAll();
      quitApp();
    },
    flash(message, tone = "info") {
      notice = { message, tone, until: deps.now() + 3500 };
      redrawApp();
      setTimeout(() => redrawApp(), 3600).unref?.();
    },
    tick(ms) {
      if (ms === timerMs) return;
      if (timer) clearInterval(timer);
      timer = null;
      timerMs = ms;
      if (ms > 0) {
        timer = setInterval(() => redrawApp(), ms);
        timer.unref?.();
      }
    },
  };

  screen = providersScreen(ctx);

  function view(frame: Frame) {
    const area = frame.rect;
    if (area.columns < MIN_COLUMNS || area.rows < MIN_ROWS) {
      const lines = wrap(`Make the terminal at least ${MIN_COLUMNS}×${MIN_ROWS} to use sveltebench.`, area.columns - 2);
      const box = center(area, Math.min(area.columns, 46), lines.length + 2);
      text(frame, box.x, box.y, "▌svelte", s.brand);
      text(frame, box.x + 7, box.y, "bench", s.bold);
      lines.forEach((value, index) => text(frame, box.x, box.y + 2 + index, value, s.muted));
      return;
    }
    const outer = rect(area.x + 2, area.y + 1, area.columns - 4, area.rows - 1);
    const headerRows = drawHeader(frame, outer, screen.step, screen.detail?.());
    const footerRows = 2;
    const body = rect(outer.x, outer.y + headerRows, outer.columns, outer.rows - headerRows - footerRows - 1);
    screen.view(frame, body);

    const hintsY = outer.y + outer.rows - 2;
    if (notice && notice.until > deps.now()) {
      line(
        frame,
        outer.x,
        hintsY - 1,
        [
          [`${toneIcon(notice.tone)} `, toneStyle(notice.tone)],
          [notice.message, toneStyle(notice.tone)],
        ],
        rect(outer.x, hintsY - 1, outer.columns, 1),
      );
    } else {
      notice = null;
    }
    drawHints(frame, rect(outer.x, hintsY, outer.columns, 1), [...screen.hints(), ["^C", "quit"]]);
  }

  function keys(key: Key, frame: Frame): boolean {
    if (key.event === "release") return false;
    if (matchesShortcut(key, "ctrl+c")) {
      ctx.quit();
      return true;
    }
    if (screen.keys(key, frame)) {
      if (key.name !== "escape") lastEscape = -Infinity;
      return true;
    }
    if (key.name === "escape") {
      const now = deps.now();
      if (now - lastEscape <= DOUBLE_ESCAPE_MS) {
        ctx.quit();
      } else {
        lastEscape = now;
        ctx.flash("Press Esc again to quit", "info");
      }
      return true;
    }
    return false;
  }

  return {
    options: { view, keys, theme },
    ctx,
    current: () => screen,
    attach(handlers) {
      redrawApp = handlers.redraw;
      quitApp = handlers.quit;
    },
  };
}
