#!/usr/bin/env node
// Drives the DBExplorer React frontend in headless Chromium with the Wails Go
// bindings replaced by stub.js. Run from the repo root:
//
//   npx -y -p playwright@1.62.1 node .claude/skills/run-dbexplorer/driver.mjs [steps...]
//
// Steps run in order (default: connect, sql "select * from customers", shot results):
//   connect               click the stub connection in the explorer tree
//   sql <text>            replace the editor text and run it (Ctrl+Enter), wait for the grid
//   type <text>           replace the editor text without running it (then e.g. press Control+Enter)
//   shot <name>           screenshot -> $SHOTS/<name>.png (default /tmp/dbexplorer-shots)
//   click <text>          click the first element whose text is exactly <text>, else whose title or
//                         aria-label is <text> (inside an open dialog first)
//   rclick <text>         right-click the first element whose text is exactly <text> (context menus)
//   fill <label> <value>  type <value> into the form field labelled <label>, e.g. fill Password secret
//   press <key>           keyboard press, e.g. Escape, Control+Enter
//   scroll <dy>           mouse-wheel over the results grid
//   wait <ms>             sleep
//   eval <js>             evaluate in the page and print the JSON result
//
// Env: URL (default http://localhost:5177), SHOTS, ROWS (stub row count), HEADED=1.
//   REAL=1        no stub: drive `wails dev`'s browser endpoint with the live Go
//                 backend (URL defaults to http://localhost:34115)
//   CONNECTION    name of the connection `connect` clicks (default "Stub DB")
//   STUB_ENV      environment of the stub connection: dev (default), staging or prod
//   STUB_WORKSPACE_FAILURES  how many LoadWorkspace calls fail first (stub mode)
//   STUB_WORKSPACE=empty     LoadWorkspace returns a never-saved workspace (tabs: null)
//   VIEWPORT      window size, default 1500x900
//   BROWSER       chromium (default) or webkit, the engine of the real app window
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

async function loadPlaywright() {
  try {
    return await import('playwright');
  } catch {
    // `npx -p playwright` puts <cache>/node_modules/.bin on PATH but does not make
    // the package importable from a script outside that cache - resolve it from PATH.
    for (const dir of (process.env.PATH || '').split(path.delimiter)) {
      if (!dir.endsWith(path.join('node_modules', '.bin'))) continue;
      try {
        const req = createRequire(path.join(dir, '..', 'noop.js'));
        return req('playwright');
      } catch { /* keep looking */ }
    }
    throw new Error('playwright not found: run via `npx -y -p playwright@1.62.1 node driver.mjs`');
  }
}

const playwright = await loadPlaywright();
// BROWSER=webkit runs the engine the Wails window uses (WebKitGTK); default chromium.
const engine = playwright[process.env.BROWSER || 'chromium'];
const REAL = process.env.REAL === '1';
const URL = process.env.URL || (REAL ? 'http://localhost:34115' : 'http://localhost:5177');
const CONNECTION = process.env.CONNECTION || 'Stub DB';
const SHOTS = process.env.SHOTS || '/tmp/dbexplorer-shots';
fs.mkdirSync(SHOTS, { recursive: true });

let steps = process.argv.slice(2);
if (steps.length === 0) steps = ['connect', 'sql', 'select * from customers', 'shot', 'results'];

const browser = await engine.launch({ headless: !process.env.HEADED });
const [vw, vh] = (process.env.VIEWPORT || '1500x900').split('x').map(Number);
const page = await browser.newPage({ viewport: { width: vw, height: vh } });
const problems = [];
// STACKS=1 prints where each page error came from.
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}${process.env.STACKS ? `\n${e.stack}` : ''}`));
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') problems.push(`${m.type()}: ${m.text()}`);
});
if (!REAL) {
  await page.addInitScript({
    content: `window.__STUB_ROW_COUNT=${Number(process.env.ROWS) || 500};\nwindow.__STUB_ENVIRONMENT=${JSON.stringify(process.env.STUB_ENV || 'dev')};\nwindow.__STUB_WORKSPACE_FAILURES=${Number(process.env.STUB_WORKSPACE_FAILURES) || 0};\nwindow.__STUB_WORKSPACE_EMPTY=${process.env.STUB_WORKSPACE === 'empty'};\n${fs.readFileSync(path.join(here, 'stub.js'), 'utf8')}`,
  });
}
await page.goto(URL);
await page.locator('.app-shell').waitFor({ timeout: 15000 }).catch(async (err) => {
  // Say why the app didn't show.
  console.log(`the app did not load at ${URL}:\n${problems.join('\n') || '(no page errors)'}`);
  await browser.close();
  throw err;
});
// The tree (and so the connection's name) is hidden in narrow windows; don't insist on it.
await page.getByText(CONNECTION).first().waitFor({ timeout: 5000 }).catch(() => {});
console.log(`loaded ${URL}`);

try {
  for (let i = 0; i < steps.length; i++) {
    const cmd = steps[i];
    const arg = () => {
      if (i + 1 >= steps.length) throw new Error(`step "${cmd}" needs an argument`);
      return steps[++i];
    };
    switch (cmd) {
      case 'connect':
        await page.getByText(CONNECTION).first().click();
        await page.waitForTimeout(800);
        break;
      case 'sql': {
        const text = arg();
        await page.locator('.monaco-editor').first().click();
        await page.keyboard.press('Control+A');
        // insertText, not type(): Monaco autocomplete eats keystrokes from type().
        await page.keyboard.insertText(text);
        await page.keyboard.press('Escape'); // close the suggestion popup
        await page.keyboard.press('Control+Enter');
        await page.locator('.result-placeholder').waitFor({ state: 'detached', timeout: 10000 })
          .catch(() => problems.push('results did not render (placeholder still visible)'));
        await page.waitForTimeout(500);
        break;
      }
      case 'type':
        await page.locator('.monaco-editor').first().click();
        await page.keyboard.press('Control+A');
        await page.keyboard.insertText(arg());
        await page.keyboard.press('Escape');
        break;
      case 'shot': {
        const file = path.join(SHOTS, `${arg()}.png`);
        await page.screenshot({ path: file });
        console.log(`screenshot ${file}`);
        break;
      }
      case 'click': {
        // With a dialog open, look inside it first (the toolbar also has a "Cancel").
        const dialog = page.locator('[role=alertdialog], [role=dialog]');
        const scope = (await dialog.count()) > 0 ? dialog.first() : page;
        const text = arg();
        // Exact text first; icon buttons only have a title or aria-label.
        const byText = scope.getByText(text, { exact: true }).filter({ visible: true });
        const target = (await byText.count()) > 0
          ? byText.first()
          : scope.locator(`[title="${text}"], [aria-label="${text}"]`).filter({ visible: true }).first();
        await target.click({ timeout: 5000 });
        await page.waitForTimeout(400);
        break;
      }
      case 'rclick':
        await page.getByText(arg(), { exact: true }).first().click({ button: 'right', timeout: 5000 });
        await page.waitForTimeout(300);
        break;
      case 'fill': {
        const label = arg();
        await page.getByLabel(label, { exact: true }).first().fill(arg(), { timeout: 5000 });
        break;
      }
      case 'dblclick':
        await page.getByText(arg(), { exact: true }).filter({ visible: true }).first().dblclick({ timeout: 5000 });
        await page.waitForTimeout(300);
        break;
      case 'hover':
        // A CSS selector (Playwright syntax, e.g. ".pte-row >> nth=2"): moves the real mouse there.
        await page.locator(arg()).first().hover({ timeout: 5000 });
        await page.waitForTimeout(200);
        break;
      case 'rclicksel':
        // Right-clicks the first element matching a selector, with the real mouse (focus moves there).
        await page.locator(arg()).first().click({ button: 'right', timeout: 5000 });
        await page.waitForTimeout(300);
        break;
      case 'clicksel':
        // Clicks the first element matching a CSS selector, with the real mouse.
        await page.locator(arg()).first().click({ timeout: 5000 });
        await page.waitForTimeout(400);
        break;
      case 'keys':
        // Types into whatever has focus, e.g. a grid cell editor.
        await page.keyboard.insertText(arg());
        break;
      case 'press':
        await page.keyboard.press(arg());
        break;
      case 'scroll': {
        const box = await page.locator('.results-region').first().boundingBox();
        await page.mouse.move(box ? box.x + box.width / 2 : 700, box ? box.y + box.height - 60 : 780);
        await page.mouse.wheel(0, Number(arg()));
        await page.waitForTimeout(500);
        break;
      }
      case 'wait':
        await page.waitForTimeout(Number(arg()));
        break;
      case 'eval':
        console.log(JSON.stringify(await page.evaluate(arg())));
        break;
      default:
        throw new Error(`unknown step: ${cmd}`);
    }
  }
} finally {
  console.log(problems.length ? `console problems:\n${problems.join('\n')}` : 'no console errors/warnings');
  await browser.close();
}
