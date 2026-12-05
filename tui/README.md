# SvelteBench TUI

An interactive front end for the benchmark, built with [tui](https://github.com/vercel-labs/tui)
in TypeScript and styled after Svelte's brand: Svelte orange (`#FF3E00`) for what's active, slate
greys for everything else. Text stays in your terminal's own color, so it reads in light and dark
themes alike.

```bash
pnpm tui
```

It needs nothing beyond the project's dependencies, and Node.js 24 as the rest of the project does.
The benchmark itself runs without it; see the main README.

## The flow

| Step     | What happens                                                                                                                                                                                 |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Provider | Every provider, with whether its key is ready. Saved keys are checked in the background as the list opens; a wide terminal shows the selected provider's variable, masked key and any error. |
| API key  | Only when the provider has no key or its key was rejected. The key is masked as you type or paste, checked with one model-free request, then saved to `.env` in place, keeping its comments. |
| Mode     | Parallel (the default), Sequential or MADMAX.                                                                                                                                                |
| Models   | The provider's catalog, newest first, with OpenRouter's catalog dates. Type to search; mark several to run them together; a model ID that isn't listed runs as typed.                        |
| Run      | `pnpm start` with the selection in its environment: overall progress, rate, ETA and running score, then each test's samples and pass@1. Errors stay on screen.                               |
| Results  | The overall pass@1, each test's pass@1 and pass@10, and the report one key away.                                                                                                             |

Ollama runs add one step after the models: an optional link to each model's page, for the report.

## Keys

| Key                   | Where      | Does                                             |
| --------------------- | ---------- | ------------------------------------------------ |
| `↑` `↓` `PgUp` `PgDn` | lists      | Move                                             |
| `1`–`0`               | lists      | Pick (or mark) a visible row                     |
| `a`–`z`               | providers  | Jump to the next provider with that letter       |
| `Enter`               | everywhere | Continue                                         |
| `Space`               | models     | Mark a model; Enter runs every marked one        |
| `Tab`                 | models     | Let digits type into the search while it's empty |
| `Tab`                 | API key    | Show or hide the key                             |
| `Esc`                 | everywhere | Clear the search, or go back a step              |
| `Esc` `Esc`, `Ctrl+C` | everywhere | Quit; a running benchmark is stopped with it     |
| `f`                   | run        | Follow the running test again after scrolling    |

Number keys pick from the group of ten rows that holds the highlight, so they reach every row of a
long list. In the model list they work while the search is empty; once you type, digits go to the
search.

## How it's built

```
tui/
├── src/
│   ├── main.ts          # Entry: loads .env, runs the app, stops the benchmark on exit
│   ├── app.ts           # Screens, routing, the header and hints, Esc and Ctrl+C
│   ├── theme.ts         # Svelte brand palette and the tui theme
│   ├── ui.ts            # Drawing helpers: header, panels, meters, lists, text fields, big digits
│   ├── screens/         # providers, api-key, mode, models, model-url, benchmark, results
│   └── lib/
│       ├── config.ts    # Providers, .env reading and in-place writing
│       ├── validate.ts  # One model-free request per provider to check a key
│       ├── models.ts    # Model catalogs for every provider
│       ├── search.ts    # Model search, weighted toward exact IDs and sizes
│       ├── runner.ts    # Spawns `pnpm start`, reads its events, builds its environment
│       └── progress.ts  # Turns the benchmark's events into progress and scores
└── test/                # Vitest: the libraries, and whole flows through tui's createTestApp
```

The benchmark reports progress as one JSON event per line when `TUI_MODE=true`
([src/utils/tui-events.ts](../src/utils/tui-events.ts)). The TUI runs it with `DEBUG_MODE`,
`DEBUG_PROVIDER`, `DEBUG_MODEL`, `DEBUG_SAMPLES` and the execution mode set, so the same options
work from the command line.

Each screen draws the whole frame from its state, as tui's `runApp` expects. Screens reach the
network and the benchmark only through the `Deps` in `app.ts`, which the tests replace:

```bash
pnpm vitest run tui
```

Set `TUI_DEBUG_LOG=true` to write the benchmark's output and events to `tui-debug.log` in the
project root.
