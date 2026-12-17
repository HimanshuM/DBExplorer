---
name: run-dbexplorer
description: Run, start, launch, screenshot, or drive the DBExplorer app (Wails Go backend + React/Vite frontend). Use when asked to try the app, check how the UI or results grid looks, verify a frontend change in the running app, or run DBExplorer's tests.
---

DBExplorer is a Wails v2 desktop app: Go backend (`internal/`, `app.go`) plus a React frontend (`frontend/`). On this machine, an agent drives it like this: start the Vite dev server, then run `.claude/skills/run-dbexplorer/driver.mjs`. That script loads the **real frontend** in headless Chromium, with the Wails Go bindings replaced by fake ones in `stub.js`. The stub serves 500 rows of fake data, so you can check the UI and the results grid without the Go side or a database.

All paths are relative to the repo root.

## What this covers and what it doesn't

- **Covered:** all frontend code. That includes React components, the Monaco editor, `resultTable.tsx` with `@agility-workbench/react-grid`, the theme and the layout. Most UI PRs touch only this.
- **Not covered:** the Go query path and the Wails event bridge. The full desktop app (`wails dev`, `make dev`) does **not compile here**, because the GTK and WebKit development headers are missing (see Troubleshooting). For Go changes, use `go test`.

## Prerequisites

Node 22 (nvm), Go with `GOTOOLCHAIN=go1.26.2` (as in the `Makefile`), and Playwright's Chromium in `~/.cache/ms-playwright` (already present here).

```bash
cd frontend && npm install && cd ..
```

## Run (agent path)

1. Start the frontend dev server (port 5177, set in `vite.config.ts` / `wails.json`):

```bash
cd frontend && nohup npm run dev > /tmp/dbexplorer-vite.log 2>&1 &
timeout 30 bash -c 'until curl -sf http://localhost:5177 >/dev/null; do sleep 1; done' && echo vite-up
```

2. Drive it. With no arguments, the driver connects, runs `select * from customers` and saves a screenshot to `/tmp/dbexplorer-shots/results.png`:

```bash
npx -y -p playwright@1.62.1 node .claude/skills/run-dbexplorer/driver.mjs
```

You can also give it a list of steps:

```bash
npx -y -p playwright@1.62.1 node .claude/skills/run-dbexplorer/driver.mjs \
  connect sql "select * from customers" scroll 2000 shot scrolled \
  click balance shot header-click eval "document.querySelectorAll('[role=row]').length"
```

| step | what it does |
|---|---|
| `connect` | click the "Stub DB" connection in the explorer tree |
| `sql <text>` | replace the editor text, run it (Ctrl+Enter), wait for the grid |
| `shot <name>` | screenshot to `$SHOTS/<name>.png` (default `/tmp/dbexplorer-shots`) |
| `click <text>` | click the first element with exactly that text, such as a column header |
| `press <key>` | key press, e.g. `Escape` |
| `scroll <dy>` | mouse-wheel over the results region |
| `wait <ms>` | sleep |
| `eval <js>` | evaluate in the page and print the JSON result |

Env: `URL` (default `http://localhost:5177`), `SHOTS`, `ROWS` (stub row count, default 500), `HEADED=1`.

The driver ends by printing either `no console errors/warnings` or the list of problems it saw. **Open the screenshot with Read and look at it.**

3. Stop the dev server:

```bash
lsof -ti:5177 -sTCP:LISTEN | xargs -r kill
```

### Changing the fake data

Edit `stub.js`:
- `schema.columns` sets the column names and types. The `category` value must be `number`, `bool` or `datetime`; anything else renders as a string.
- `rows` sets the row data.
- `handlers` sets what each binding returns.

When a binding has no handler, it returns `null` and logs `stub missing <API> <fn>` as a warning, which the driver prints. Add a handler when a flow needs one. The signatures are in `frontend/wailsjs/go/api/*.d.ts`, and the data shapes are in `frontend/wailsjs/go/models.ts`.

## Run (human path)

```bash
make dev   # GOTOOLCHAIN=go1.26.2 wails dev -> opens a desktop window, plus http://localhost:34115 with live Go bindings
```

This needs the GTK and WebKit headers, which this machine doesn't have. Connection profiles live in `~/.config/db-explorer/profiles.json`. If you want a run that doesn't touch them, set `XDG_CONFIG_HOME=<scratch dir>`.

## Test

```bash
GOTOOLCHAIN=go1.26.2 go test ./...          # api, driver, postgres, service: all ok
cd frontend && npm run build                # tsc type-check + vite build
```

## Gotchas

- **Fake run statuses:** `RunQuery` finishes through events (`job:started`, `job:resultset`, `job:completed`), and the job status inside must be **`succeeded`**. If a stub sends `completed`, the status pill reads "Completed" but rows are never fetched. The pane then shows the placeholder "Result grid mount point".
- **`SaveScript` must return `{path, title}`:** the app autosaves the editor tab. If the binding returns `null`, the results pane shows `Cannot read properties of null (reading 'path')`.
- **Typing into Monaco:** Playwright's `keyboard.type()` gets mangled by autocomplete (`select * from` became `see * fromr`). The driver uses `keyboard.insertText()` and then presses Escape.
- **Importing Playwright:** `npx -p playwright node script.mjs` doesn't make `playwright` importable from a script outside the npx cache. The driver works around this by locating the package through `node_modules/.bin` on `PATH`.
- **`wails dev` rewrites `frontend/package.json.md5`:** expect it to show as modified in git afterwards.

## Troubleshooting

- **`Package 'webkit2gtk-4.1' not found` / `gtk+-3.0` / `libsoup-3.0` from `wails dev`, followed by `Build error - exit status 1`:** only the runtime library (`libwebkit2gtk-4.1-0`) is installed, not the development headers. Without sudo, use the agent path above. With sudo, the missing packages are probably `libgtk-3-dev libwebkit2gtk-4.1-dev`; that hasn't been verified on this machine.
- **`page.goto: net::ERR_CONNECTION_REFUSED at http://localhost:34115/`:** `wails dev` failed to build, so 34115 never started listening (Vite on 5177 is up, though). Point the driver at 5177, which is its default.
