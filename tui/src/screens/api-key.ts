import { type Frame, type Key, type Rect, text, wrap } from "tui";
import type { Ctx, Screen } from "../app.ts";
import { type Provider, redact } from "../lib/config.ts";
import { supportsValidation } from "../lib/validate.ts";
import { s } from "../theme.ts";
import { drawInputBox, line, rect, spinner, TextField } from "../ui.ts";
import { modeScreen } from "./mode.ts";
import { providersScreen } from "./providers.ts";

/** Asks for a key when the chosen provider has none, or its saved one was rejected. */
export function apiKeyScreen(ctx: Ctx, provider: Provider): Screen {
  const { session, deps } = ctx;
  const field = new TextField();
  let error = "";
  let validating = false;
  let reveal = false;
  const rejected = session.validation.get(provider.key);

  function save(key: string) {
    session.config.apiKeys[provider.envKey] = key;
    if (supportsValidation(provider.key)) session.validation.set(provider.key, { state: "valid" });
    else session.validation.delete(provider.key);
    try {
      deps.saveApiKeys({ [provider.envKey]: key });
      ctx.flash(`${provider.name} key saved to .env`, "success");
    } catch (failure) {
      ctx.flash(`Key kept for this session; couldn't write .env: ${String(failure)}`, "warning");
    }
    ctx.go(modeScreen(ctx));
  }

  function submit() {
    const key = field.value.trim();
    if (!key) {
      error = "Paste or type a key first.";
      return;
    }
    if (!supportsValidation(provider.key)) return save(key);
    validating = true;
    error = "";
    deps.validateApiKey(provider.key, key).then(
      () => {
        validating = false;
        save(key);
      },
      (failure: unknown) => {
        validating = false;
        error = redact(failure instanceof Error ? failure.message : String(failure), key);
        ctx.redraw();
      },
    );
  }

  function view(frame: Frame, body: Rect) {
    ctx.tick(validating ? 80 : 0);
    const width = Math.min(body.columns, 72);
    let y = body.y;
    line(frame, body.x, y++, [
      ["Add your ", s.bold],
      [provider.name, s.brand],
      [" key", s.bold],
    ]);
    const intro =
      rejected?.state === "invalid"
        ? `The saved ${provider.envKey} was rejected (${rejected.error}). Enter a new one.`
        : `SvelteBench needs ${provider.envKey} to call ${provider.name}. It's checked with one request, then saved to .env in the project.`;
    for (const value of wrap(intro, width)) text(frame, body.x, y++, value, s.muted);
    y++;
    drawInputBox(frame, rect(body.x, y, width, 3), provider.envKey, field, {
      placeholder: "Paste a key…",
      mask: !reveal,
      focused: !validating,
      prefix: ["⚿", s.accent],
    });
    y += 4;
    if (validating) {
      line(frame, body.x, y, [
        [`${spinner(frame.time)} `, s.accent],
        [`Checking with ${provider.name}…`, s.muted],
      ]);
    } else if (error) {
      for (const value of wrap(`✗ ${error}`, width).slice(0, 3)) text(frame, body.x, y++, value, s.danger);
    } else if (field.value) {
      line(frame, body.x, y, [[`${[...field.value.trim()].length} characters`, s.faint]]);
    }
  }

  function keys(key: Key): boolean {
    if (validating) return key.name !== "escape";
    if (key.name === "escape") {
      ctx.go(providersScreen(ctx));
      return true;
    }
    if (key.name === "enter") {
      submit();
      return true;
    }
    if (key.name === "tab") {
      reveal = !reveal;
      return true;
    }
    if (field.edit(key)) {
      error = "";
      return true;
    }
    return false;
  }

  return {
    step: "Provider",
    view,
    keys,
    hints: () => [
      ["⏎", "check & save"],
      ["tab", reveal ? "hide" : "show"],
      ["esc", "back"],
    ],
    leave: () => ctx.tick(0),
  };
}
