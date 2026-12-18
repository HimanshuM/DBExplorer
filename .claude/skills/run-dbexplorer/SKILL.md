---
name: run-dbexplorer
description: Run, start, launch, screenshot, or drive the DBExplorer app (Wails Go backend + React/Vite frontend). Use when asked to try the app, check how the UI or results grid looks, verify a frontend change in the running app, or run DBExplorer's tests.
---

DBExplorer is a Wails v2 desktop app: Go backend (`internal/`, `app.go`) plus a React frontend (`frontend/`). Agents drive it with `.claude/skills/run-dbexplorer/driver.mjs`, a headless-Chromium script that has two modes:

- **Real mode (`REAL=1`):** drives `wails dev`'s browser endpoint (`:34115`) with the live Go backend against a real Postgres. Use this for anything that touches Go: queries, connections, keyring, the explorer.
- **Stub mode (the default):** drives the Vite dev server (`:5177`) with the Go bindings replaced by `stub.js`, which serves 500 rows of fake data. It needs no Go build and no database, so it's the fastest way to check purely frontend changes such as the results grid, the layout or the theme.

All paths are relative to the repo root.

## Prerequisites

Node 22 (nvm), Go with `GOTOOLCHAIN=go1.26.2` (as in the `Makefile`), Docker, and Playwright's Chromium in `~/.cache/ms-playwright`. Real mode also needs the GTK/WebKitGTK 4.1 development headers (the project builds with the `webkit2_41` tag). On Ubuntu 26.04 these are:

```bash
sudo apt install libgtk-3-dev libwebkit2gtk-4.1-dev
for p in gtk+-3.0 webkit2gtk-4.1 libsoup-3.0; do printf "%s: " $p; pkg-config --modversion $p; done
```

```bash
cd frontend && npm install && cd ..
```

## Run (agent path, real backend)

Use a scratch config directory so the user's real `~/.config/db-explorer` (profiles, scripts, workspace) is never touched, and a throwaway Postgres:

```bash
S=/tmp/dbexplorer-run   # any scratch dir
docker run -d --rm --name dbexplorer-run-pg -e POSTGRES_PASSWORD=test -p 127.0.0.1:55990:5432 postgres:16-alpine
mkdir -p $S/config/db-explorer
cat > $S/config/db-explorer/profiles.json <<'JSON'
{"version":1,"profiles":[{"id":"dbexplorer-run-profile","name":"Grid Test","kind":"postgres","host":"127.0.0.1","port":55990,"user":"postgres","database":"postgres","sslMode":"disable","options":{"password":"test"}}]}
JSON
timeout 30 bash -c 'until docker exec dbexplorer-run-pg pg_isready -q 2>/dev/null; do sleep 1; done'; sleep 2
docker exec dbexplorer-run-pg psql -U postgres -qc "create table customers as select g as id, 'Customer '||g as name, (random()*10000)::numeric(10,2) as balance, now()-g*interval '1 day' as created_at, g%3=0 as active, case when g%7=0 then null else 'note '||md5(g::text) end as notes from generate_series(1,500) g;"

XDG_CONFIG_HOME=$S/config GOTOOLCHAIN=go1.26.2 nohup wails dev > $S/wails.log 2>&1 &
echo $! > $S/wails.pid
timeout 400 bash -c "until curl -sf http://localhost:34115 >/dev/null || grep -q 'Build error' $S/wails.log; do sleep 3; done"

REAL=1 CONNECTION="Grid Test" npx -y -p playwright@1.62.1 node .claude/skills/run-dbexplorer/driver.mjs \
  connect sql "select * from customers order by id" shot real-results
```

The first build takes a few minutes. On startup the app moves the profile's plaintext password into the OS keyring (service `db-explorer`, key = profile ID), and the log says `moved 1 saved passwords from the profile file to the keyring`. `wails dev` also opens a desktop window if a display is available.

To stop everything and delete the test keyring entry:

```bash
kill $(cat $S/wails.pid); sleep 3
lsof -ti:5177 -sTCP:LISTEN | xargs -r kill; lsof -ti:34115 -sTCP:LISTEN | xargs -r kill
docker stop dbexplorer-run-pg
mkdir -p cmd/zz_kclean && cat > cmd/zz_kclean/main.go <<'GO'
package main

import "dbx/internal/secrets"

func main() { _ = secrets.NewKeyringStore("db-explorer").Delete("dbexplorer-run-profile") }
GO
GOTOOLCHAIN=go1.26.2 go run ./cmd/zz_kclean; rm -rf cmd/zz_kclean
```

## Run (agent path, stub backend)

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
| `type <text>` | replace the editor text without running it. Follow with `press Control+Enter` when the run may stop at the confirmation dialog |
| `shot <name>` | screenshot to `$SHOTS/<name>.png` (default `/tmp/dbexplorer-shots`) |
| `click <text>` | click the first element with exactly that text, such as a column header. With a dialog open, it looks inside the dialog first |
| `press <key>` | key press, e.g. `Escape` |
| `scroll <dy>` | mouse-wheel over the results region |
| `wait <ms>` | sleep |
| `eval <js>` | evaluate in the page and print the JSON result |

Env: `REAL=1` (no stub; `URL` defaults to `http://localhost:34115`), `CONNECTION` (connection name `connect` clicks, default `Stub DB`), `URL` (default `http://localhost:5177`), `SHOTS`, `ROWS` (stub row count, default 500), `HEADED=1`.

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

Connection profiles live in `~/.config/db-explorer/profiles.json`; passwords live in the OS keyring under the service `db-explorer`.

## Test

```bash
GOTOOLCHAIN=go1.26.2 go test ./...          # api, driver, postgres, service: all ok
GOTOOLCHAIN=go1.26.2 go test -tags=integration ./internal/postgres ./internal/service   # Docker; ~3 min
GOTOOLCHAIN=go1.26.2 go test -tags keyringsmoke ./internal/secrets                      # round-trips a throwaway entry in the real OS keyring
cd frontend && npm run build                # tsc type-check + vite build
```

## Gotchas

- **Fake run statuses:** `RunQuery` finishes through events (`job:started`, `job:resultset`, `job:completed`), and the job status inside must be **`succeeded`**. If a stub sends `completed`, the status pill reads "Completed" but rows are never fetched. The pane then shows the placeholder "Result grid mount point".
- **`SaveScript` must return `{path, title}`:** the app autosaves the editor tab. If the binding returns `null`, the results pane shows `Cannot read properties of null (reading 'path')`.
- **Typing into Monaco:** Playwright's `keyboard.type()` gets mangled by autocomplete (`select * from` became `see * fromr`). The driver uses `keyboard.insertText()` and then presses Escape.
- **Importing Playwright:** `npx -p playwright node script.mjs` doesn't make `playwright` importable from a script outside the npx cache. The driver works around this by locating the package through `node_modules/.bin` on `PATH`.
- **`wails dev` rewrites `frontend/package.json.md5` when `package.json` changed:** commit it along with the dependency change.
- **Testing the write-safety net:** give the scratch profiles an `"environment"` (`"dev"`, `"staging"` or `"prod"`); pointing a Dev and a Prod profile at the same throwaway Postgres works well. Then:
  - Prod tabs start read-only, so `click Read-only` toggles "Allow writes".
  - The confirmation dialog's buttons are `Cancel` and `Run` (`Run on Prod` on Prod); `press Escape` also cancels.
  - Check the database with `docker exec dbexplorer-run-pg psql -U postgres -tAc "..."` to prove a cancelled run changed nothing.
- **Ctrl+Enter runs only the statement under the cursor** when nothing is selected, so a two-statement script typed on one line runs (and is checked) only the last statement.
- **The stub's `CheckRun` never asks for confirmation.** Stub mode can't show the safety net; use real mode for it.
- **Monaco's suggestion popup can stay open in screenshots** (e.g. an `INDEX` suggestion after `ORDER BY id`). It's harmless; add `press Escape shot <name>` if it gets in the way.

## Troubleshooting

- **`Package 'webkit2gtk-4.1' not found` / `gtk+-3.0` / `libsoup-3.0` from `wails dev`, followed by `Build error - exit status 1`:** the development headers are missing; only the runtime library is installed. An Ubuntu release upgrade removed them on this machine. Install the packages under Prerequisites.
- **`wails doctor` reports `libwebkit | Unknown | Not Found` even after installing:** this is a false alarm. Wails 2's doctor looks for the old `webkit2gtk-4.0`, which Ubuntu 26.04 doesn't ship. Check `pkg-config --modversion webkit2gtk-4.1` instead.
- **`page.goto: net::ERR_CONNECTION_REFUSED at http://localhost:34115/`:** the Go build failed, so the dev server on 34115 never started (Vite on 5177 can still be up). Read `$S/wails.log`.
