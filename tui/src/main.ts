import { runApp } from "tui";
import { createTui } from "./app.ts";
import { loadConfig } from "./lib/config.ts";
import { stopAll } from "./lib/runner.ts";

if (!process.stdin.isTTY || !process.stdout.isTTY) {
  console.error(
    "The SvelteBench TUI needs an interactive terminal.\n" +
      "To run the benchmark without it, use the environment variables, e.g.:\n" +
      "  DEBUG_MODE=true DEBUG_PROVIDER=ollama DEBUG_MODEL=<model> pnpm run-tests",
  );
  process.exit(1);
}

const tui = createTui(loadConfig());
const app = runApp(tui.options);
tui.attach({ redraw: app.redraw, quit: () => app.exit(0) });

// A benchmark never outlives the TUI, however it ends.
process.on("exit", stopAll);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    stopAll();
    app.exit(130);
  });
}
