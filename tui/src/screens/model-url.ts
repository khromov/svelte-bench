import { type Frame, type Key, type Rect, text, wrap } from "tui";
import type { Ctx, Screen } from "../app.ts";
import { s } from "../theme.ts";
import { drawInputBox, line, rect, TextField } from "../ui.ts";
import { benchmarkScreen } from "./benchmark.ts";
import { modelsScreen } from "./models.ts";

/** A Hugging Face page for `hf.co/` models; nothing for others. */
export function suggestedUrl(id: string): string {
  return id.startsWith("hf.co/") ? `https://huggingface.co/${id.slice(6).split(":")[0]}` : "";
}

export function isWebUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && url.host !== "";
  } catch {
    return false;
  }
}

/** For local models: an optional link to each model's page, shown with its results. */
export function modelUrlScreen(ctx: Ctx, ids: string[]): Screen {
  const { session } = ctx;
  const field = new TextField();
  let index = 0;
  let error = "";

  const prefill = () => field.set(session.modelUrls[ids[index] ?? ""] ?? suggestedUrl(ids[index] ?? ""));
  prefill();

  function view(frame: Frame, body: Rect) {
    const width = Math.min(body.columns, 80);
    let y = body.y;
    line(frame, body.x, y++, [
      ["Link each model to its page", s.bold],
      [`   ${index + 1} of ${ids.length}`, s.muted],
    ]);
    for (const value of wrap(
      "Optional. The report links the model's name here, so readers can find the exact weights you ran.",
      width,
    )) {
      text(frame, body.x, y++, value, s.muted);
    }
    y++;
    line(
      frame,
      body.x,
      y,
      [
        ["◆ ", s.brand],
        [ids[index] ?? "", s.peach],
      ],
      rect(body.x, y, width, 1),
    );
    y++;
    drawInputBox(frame, rect(body.x, y, width, 3), "Model page", field, {
      placeholder: "https://… (leave empty to skip)",
    });
    y += 4;
    if (error)
      line(frame, body.x, y, [
        ["✗ ", s.danger],
        [error, s.danger],
      ]);
  }

  function keys(key: Key): boolean {
    if (key.name === "enter") {
      const value = field.value.trim();
      const id = ids[index] ?? "";
      if (value && !isWebUrl(value)) {
        error = "Enter an http or https URL, or leave it empty.";
        return true;
      }
      if (value) session.modelUrls[id] = value;
      else delete session.modelUrls[id];
      error = "";
      if (++index >= ids.length) ctx.go(benchmarkScreen(ctx));
      else prefill();
      return true;
    }
    if (key.name === "escape") {
      error = "";
      if (index > 0) {
        index--;
        prefill();
      } else {
        ctx.go(modelsScreen(ctx));
      }
      return true;
    }
    if (field.edit(key)) {
      error = "";
      return true;
    }
    return false;
  }

  return {
    step: "Models",
    view,
    keys,
    hints: () => [
      ["⏎", index + 1 < ids.length ? "next" : "start run"],
      ["esc", "back"],
    ],
  };
}
