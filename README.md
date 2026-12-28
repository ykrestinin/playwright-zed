# Playwright Debugger

A [Zed](https://zed.dev) extension that runs, debugs and manages
[Playwright](https://playwright.dev) end-to-end tests from the editor.

Playwright Debugger is a fork of [Playwright Runner](https://github.com/radekBednarik/playwright-zed)
by Radek Bednarik. It adds breakpoint debugging, watch mode, a locator picker, live results
in the terminal panel, re-running failed tests, snapshot updates, a choice between several
Playwright configurations, and Playwright snippets. It ships its own language server, a fork
of Playwright Runner's, as the npm package `playwright-zed-lsp`.
Install only one of the two extensions: both start a Playwright language server on the same
files. The goal is feature parity with the
[Playwright VS Code extension](https://github.com/microsoft/playwright-vscode), delivered
through the surfaces Zed gives extensions. Progress per upstream capability is tracked in
[docs/parity.md](docs/parity.md).

Playwright Runner's documentation with screenshots, which applies to the shared features:
https://radekbednarik.github.io/playwright-zed/

**Work in progress.** Today the extension runs a test, a `describe` group or a file from
the editor, re-runs the last run, the failed tests or, on save, what you watch, picks the
Playwright configuration and projects (browsers) a run uses, shows the executing step and
per-step durations inline, shows results live in the terminal panel, records traces and
opens them in Playwright's trace viewer, runs tests in a visible browser that stays open
between runs, picks locators in it, debugs tests with breakpoints through Zed's JavaScript
debugger, and adds Playwright snippets. The remaining upstream capabilities are listed with their
status in [docs/parity.md](docs/parity.md). Expect rough edges, breaking changes between
minor versions, and gaps compared to the VS Code extension. Bug reports and feedback are
welcome in the [issue tracker](https://github.com/ykrestinin/playwright-zed/issues).

This is an independent community extension. It is not affiliated with, endorsed by, or
maintained by Microsoft or the Playwright team. "Playwright" is a trademark of Microsoft
Corporation; the name is used only to describe what this extension works with. The extension
contains no code from the Playwright projects and drives the Playwright installed in your
own workspace through its public command line.

The extension is developed with AI assistance (GitHub Spec Kit driven by Claude Code);
every change is reviewed and verified by the maintainer. Details are in
[Built with AI assistance](#built-with-ai-assistance) at the end of this document.

![Zed with a Playwright spec file: Run test and Run describe lenses above the tests, step durations at the ends of the lines and a notification with the result of the run](docs/images/lenses-and-results.jpg)

Contents: [Requirements](#requirements), [Install](#install), [What it does](#what-it-does),
[Settings](#settings), [Usage](#usage),
[Limitations and differences from the VS Code extension](#limitations-and-differences-from-the-vs-code-extension),
[Getting help](#getting-help), [Contributing and development](#contributing-and-development),
[License](#license).

## Requirements

- Zed stable 1.23 or newer.
- Node.js 22 or newer on your `PATH` (Zed may also provide its own Node).
- `@playwright/test` v1.38 or newer installed in your project, with browsers installed
  (`npx playwright install`).
- To install from source, as described below: Git, and Rust installed with
  [rustup](https://rustup.rs). Zed compiles the extension with it.

## Install

The extension is not in the Zed extension registry yet, so install it from source:

1. Clone the repository somewhere it can stay; Zed uses the extension from that folder:
   ```sh
   git clone -b own-server https://github.com/ykrestinin/playwright-zed.git
   ```
2. Add the Rust target Zed builds extensions for:
   ```sh
   rustup target add wasm32-wasip2
   ```
3. In Zed, open the command palette (`cmd-shift-p` / `ctrl-shift-p`), run
   `zed: install dev extension` and pick the cloned `playwright-zed` folder. The first build
   takes about a minute. If Playwright Runner, the project this one is based on, is
   installed, uninstall it first.
4. Add `"code_lens": "on"` to your Zed settings to see the run buttons above tests; the
   other optional settings are under [Settings](#settings).

There is nothing else to build: the extension installs its language server,
`playwright-zed-lsp`, from npm on first use. To update, run `git pull` in the folder, then
`zed: install dev extension` again and `editor: restart language server`. To change the
server itself, see [Building from the repository](#building-from-the-repository).

The restart is needed after every update or reinstall in a running Zed: it keeps the
Playwright server stopped until then, and reopening files does not help
([zed-industries/zed#60405](https://github.com/zed-industries/zed/issues/60405)). Restarting
Zed works too.

## What it does

- Detects Playwright workspaces (any `playwright.config.{ts,js,mts,mjs,cts,cjs}` with
  `@playwright/test` v1.38 or newer resolvable next to it, monorepos included), and lets you
  choose between several configurations such as `playwright.staging.config.ts` (see
  [Configurations](#configurations)).
- Runs nothing from a folder until it is trusted, because test discovery executes the
  workspace's Playwright configuration and test files. On Zed 0.218 or newer, trusting the
  folder in Zed is enough; older Zed releases get a question once per workspace and session.
- Discovers tests through Playwright's own `--list` and shows **Run test** and
  **Run describe** code lenses above each test and group.
- **Run test at cursor**, **Run describe at cursor**, **Run file**, **Re-run last** and
  **Re-run failed** as code actions (`ctrl-.` / `cmd-.`), and **Update snapshots** behind
  **More…**.
- **watch** next to a run lens re-runs that test or describe when you save.
- Picks the Playwright projects (browsers) to run in, one, several or all, from the same
  menu; the choice is remembered per config across restarts, and a folder default can be
  set in Zed settings (see [Projects](#projects)).
- Runs happen through the Playwright installed in your workspace, headless. Results arrive
  as a progress indicator, a pass/fail notification, an error marker on each failing line,
  and the full output in Zed's language server log (`dev: open language server logs`).
- While a test runs, the step that is executing right now carries a `⌛ waiting…` label at
  the end of its line; afterwards every step line shows how long it took (`2003ms`, or
  `2003ms (ran 2×)` when the line ran in two projects). The labels are inlay hints, see
  [Settings](#settings).
- With one task, a terminal tab follows every run live and takes the place of the
  notifications (see [Results in the terminal panel](#results-in-the-terminal-panel-optional)).
  Hovering over a test's title shows its last result.
- **Show last run output** opens the complete output of the latest run (the command line,
  Playwright's own report, everything the test printed) in an editor tab.
- **Show trace viewer** records a trace for every run and opens Playwright's trace viewer
  for it; **Show browser** runs tests in a visible browser window that stays open between
  runs, and **Close all browsers** closes it (see [Usage](#usage)). **Pick locator** takes a
  locator from that window into your test.
- Debugs tests with breakpoints: every Zed task that runs `npx playwright test` gets a
  **debug:** variant that runs under Zed's JavaScript debugger, and a headed debug run
  gives the browser's DevTools console Playwright's `playwright` object for trying
  locators while paused (see [Debugging with breakpoints](#debugging-with-breakpoints)).
- Playwright snippets for TypeScript, TSX and JavaScript (see [Snippets](#snippets)).

## Settings

Code lenses are off by default in Zed. To see the run buttons above tests, add to your Zed
settings:

```json
{
  "code_lens": "on"
}
```

Use `"menu"` instead to list lenses inside the code action menu.

Inlay hints are off by default in Zed as well. The executing-step label and the per-step
durations are inlay hints, so they appear only with:

```json
{
  "inlay_hints": {
    "enabled": true
  }
}
```

Both settings can live under `"languages": { "TypeScript": { ... } }` if you prefer them per
language. Without them the extension runs tests exactly the same; only the labels are absent.

Folder or team defaults for the extension's own options live in one settings block, in
`.zed/settings.json` of the repository or in your user settings. Each key applies until you
toggle the option yourself in the editor; changes take effect without a restart:

```json
{
  "lsp": {
    "playwright": {
      "settings": {
        "projects": ["chromium", "firefox"],
        "showTrace": false,
        "reuseBrowser": false
      }
    }
  }
}
```

- `projects`: the projects selected by default, see [Projects](#projects).
- `showTrace`: record and show traces by default, see [Trace viewer](#trace-viewer).
- `reuseBrowser`: show the browser by default, see
  [Show browser and close all browsers](#show-browser-and-close-all-browsers).

The extension remembers your in-editor choices in small JSON files owned by your user,
outside the repository:

| OS      | Location                                                           |
| ------- | ------------------------------------------------------------------ |
| Linux   | `$XDG_STATE_HOME` or `~/.local/state/playwright-zed-language-server/` |
| macOS   | `~/Library/Application Support/playwright-zed-language-server/`     |
| Windows | `%LOCALAPPDATA%\playwright-zed-language-server\`                    |

Set `PLAYWRIGHT_ZED_STATE_DIR` in the environment Zed starts from to move it. The folder
holds `project-selection.json`, `config-selection.json`, `trace-viewer.json`, `show-browser.json` and a `runs/`
folder with the latest run output per workspace, and `results.js` for the
[results tab](#results-in-the-terminal-panel-optional). The folder keeps Playwright Runner's
name, so choices made with Playwright Runner carry over.

## Usage

### Before the first run: test discovery

Test discovery executes the workspace's Playwright configuration and test files, so it
only runs in folders you trust.

**Zed 0.218 or newer.** Zed asks whether you trust a folder (Restricted Mode) and starts
language servers only after you do. That answer is the only question: the Playwright server
discovers tests at once and Zed remembers the trust across restarts, much like Workspace
Trust protects the upstream VS Code extension.

- To revoke trust, run `workspace: clear trusted worktrees` (it clears every trusted folder
  and restarts Zed).
- `"session": { "trust_all_worktrees": true }` in your user settings makes discovery run in
  every folder without asking, as turning off Workspace Trust does in VS Code.
- Inside a dev container Zed applies no worktree trust, so discovery runs without a question
  once you have chosen **Open in Container**.

**Older Zed releases and other editors.** The Playwright server shows one notification: it
names the folder, explains that discovery executes the workspace's Playwright configuration
and test files, and offers **Run discovery** and **Not now**. The same question appears on
any Zed release when a folder reaches the server only as a root URI rather than as a
workspace folder.

- **Run discovery** starts discovery at once; lenses and run actions appear and nothing
  asks again until Zed is restarted or the folder is closed.
- **Not now**, or closing the notification, keeps the extension idle for that folder:
  nothing from it is executed and no run actions are offered. To change your mind, open any
  file in the folder, press `ctrl-.` and choose **Playwright: Enable test discovery**.
- The answer is remembered for the editing session only; each root folder is asked
  separately. Reading the installed Playwright version never executes workspace code, so
  the "version too old" warning can appear before you answer.

### Actions

![The code action menu on a test line: four Playwright CLI tasks, then the extension's Run test at cursor, Run file, Re-run last, More and Options](docs/images/actions-menu.jpg)

The **Playwright CLI:** entries at the top come from your own tasks, see
[Three ways to run a test](#three-ways-to-run-a-test). The extension keeps the everyday
actions in the menu. **Playwright: More…** and **Playwright: Options…** open a
notification with a button for each remaining entry: rarer actions (update snapshots,
the last run's output, closing browsers) and the options (watching the test or the file, trace
viewer, browser, configuration, projects, a test's trace, picking a locator). When only one rarer action applies, it is shown in the menu itself.

![The lenses above a test: Run test, watch (on) and Options](docs/images/options-lens.jpg)

Next to every **▶ Run test** and **▶ Run describe** stand the entries about that test: **watch**
and, with **trace** on, **Show trace** when the last run recorded a trace that is not on
screen already. **⚙ Options** unfolds, in the same row, what counts for every test:

![The unfolded row: Run test, watch, Options, watch file, trace, browser, chromium, mobile, all projects, Pick locator](docs/images/options-row.jpg)

The row stays open while you switch; click **⚙ Options** again to fold it. One row is open at
a time. Zed does not wrap it, so in a narrow pane use **Playwright: Options…** in the menu,
which opens the same options as a list; close that with its **×**.

| Action                           | How                                                                                |
| -------------------------------- | ---------------------------------------------------------------------------------- |
| Run the test under the cursor    | `ctrl-.` then **Playwright: Run test at cursor**, or click the **▶ Run test** lens |
| Run a whole describe             | cursor on the `test.describe` line, same action, or **▶ Run describe**             |
| Run the whole file               | `ctrl-.` then **Playwright: Run file**                                             |
| Repeat the last run              | `ctrl-.` anywhere in the workspace, **Playwright: Re-run last**                    |
| Re-run only the failed tests     | `ctrl-.` after a run with failures, **Playwright: Re-run failed (N)**              |
| Update snapshots                 | `ctrl-.` in a test, describe or file, **More…**, **Update snapshots …**            |
| See a test's last result         | hover over the test's title line after a run                                       |
| Jump to a test by its title      | `cmd-t` (`project symbols: toggle`), type part of the title                        |
| Re-run tests on every save       | **[ ] watch** at a test or describe, or **⚙ Options**, **[ ] watch file**              |
| Pick a locator in the browser    | **⚙ Options**, **Pick locator**, click an element in the browser                    |
| Highlight a locator              | `ctrl-.` on a line with `getBy…`/`locator(…)` while a browser is open               |
| Enable discovery after "Not now" | `ctrl-.` in any file of that folder, **Playwright: Enable test discovery**         |
| Choose the configuration         | **⚙ Options**, **config: …**, when a folder has several                             |
| Choose the projects (browsers)   | `ctrl-.` in any file of the config, **Options…**, **[ ] <project>**                 |
| Run in every project             | `ctrl-.`, **Options…**, **Select all projects**                                    |
| Read the full output of a run    | `ctrl-.` after a run, **More…**, **Show last run output**                          |
| Record and show traces           | `ctrl-.` in any file of the config, **Options…**, **[ ] Show trace viewer**        |
| Open the trace of one test       | **Show trace** at the test, after a run with traces                                 |
| Watch tests in a visible browser | `ctrl-.` in any file of the config, **Options…**, **[ ] Show browser**             |
| Close the kept browser           | `ctrl-.`, **More…**, **Close all browsers**                                        |

Notes:

- Runs use the file on disk. If the buffer has unsaved changes you get a warning and the
  saved version runs.
- Starting a run while one is in progress cancels the first one.
- **Re-run failed** runs the tests that failed in the latest finished run, all in one run,
  each by its own title line (also when the error was raised in a helper file). It uses the
  projects selected now, so a test that failed only in a project you deselected since then
  runs in the selected ones.
- **Update snapshots** runs what the cursor points at with `--update-snapshots`
  (Playwright 1.50+ rewrites the snapshots that changed, older versions all of them).
  **Re-run last** after it runs without the flag, so it checks the new snapshots.
- **Hover** over a test's title line shows its latest result: per project the outcome,
  duration, retries and the first line of the error. A result stays until a later run
  covers that test, or until the file is edited (its lines may have moved).

  ![Hover over a test title: Playwright last run at 12:24:32, failed, chromium, 2ms, with the first line of the error](docs/images/hover-result.jpg)

- **Project symbols** (`cmd-t`) list every discovered test as `describe › test`, with
  `Playwright · <file>` next to it, so you can jump to a test by typing part of its title or
  file name. A test that runs in several projects is listed once.
- **Watch** keeps a test, a describe or a file on a watch list for the session. Saving a watched test
  file re-runs what is watched in it; saving any other file under the configuration's
  folder (a helper, a page object, the application) re-runs everything watched. A watched
  test is found by its title, so it is still run after its line moves; a renamed test drops
  off the list with a warning. **Playwright: Stop watching (N)** clears the list. A watch run
  starts like any other run, so it cancels a run in progress.
- **Pick locator** opens the configuration's kept browser (the one **Show browser** uses;
  it starts if needed and shows a blank page when no test has run in it yet) in Playwright's
  inspect mode. Click an element: the notification shows its locator, and **Insert at
  cursor** puts it at the cursor, which you can still move first. **Playwright: Cancel pick locator** stops it.

  ![Pick locator in the browser: the Order button is highlighted and a tooltip shows its locator, getByRole('button', { name: 'Order' })](docs/images/pick-locator.jpg)

- **Highlight locator** outlines in that browser the elements the locator on the cursor's
  line matches (the chain from `getBy…` or `locator(…)` up to the action, such as
  `getByRole('row').filter({ hasText: 'x' }).first()`). It is offered while the browser is
  open, so after a pick or a run with **Show browser** on; **Hide locator highlight** clears
  it. Upstream highlights as the cursor moves; Zed gives a language server no cursor events,
  so here it is a menu entry.
- A failing test leaves an error marker at the failing line until you edit the file or run
  again. With two or more projects, each failing project gets its own marker and the
  message starts with the project in brackets, for example `[mobile] adds numbers: ...`.
- With several configuration files, see [Configurations](#configurations) for which one is used.
- Playwright below v1.38 produces a single warning and disables running.
- A switch that also turns another option off says so in a notification. The marks in
  **Options** are always current. Zed keeps the `ctrl-.` menu itself cached per cursor
  position, so an entry such as **Re-run last** can be missing at the very same spot; move
  the cursor to another line and the menu is refetched.

### Three ways to run a test

The `ctrl-.` menu can hold entries from two sources: the extension's language server
(**Playwright: …**) and Zed tasks from your `tasks.json` (**Playwright CLI: …** with the
tasks from [Debugging with breakpoints](#debugging-with-breakpoints)). They run the same
test differently:

| Where | What runs it | What you get |
| --- | --- | --- |
| **▶ Run test** / **▶ Run describe** lens above the test | the extension | headless run; results as a notification, error markers on failing lines, step labels, traces; uses the selected projects |
| `ctrl-.` → **Playwright: Run test at cursor** | the extension | the same as the lens, from the menu |
| ▷ left of the line numbers, `ctrl-.` or `task: spawn` → **Playwright CLI: test at cursor** | a Zed task: plain `npx playwright test <file>:<line>` | Playwright's own output in Zed's terminal; no markers, step labels or traces; every project of the config unless the task passes `--project` |
| the same menus → **debug: Playwright CLI: test at cursor** | the task under Zed's JavaScript debugger | breakpoints; see [Debugging with breakpoints](#debugging-with-breakpoints) |

For everyday runs use the lens or the **Playwright:** actions. The tasks are there for
debugging and for a real terminal. The ▷ button shows tasks only, so the project picker and
the other **Playwright:** actions are in `ctrl-.`, not behind ▷. Zed lists a task and its
**debug:** variant side by side and an extension's language server cannot start a debug
session, so this split cannot be folded into one entry.

### Configurations

In a monorepo every folder with its own `playwright.config.*` works by itself: a test uses
the nearest one above it. A configuration in a folder beside its tests
(`configs/playwright.config.ts` with `testDir: '../tests'`) is found by its test directory.

A folder can also hold several, for example:

```text
e2e/playwright.config.ts
e2e/playwright.load-sessions.config.ts
e2e/playwright.provision.config.ts
e2e/playwright.staging.config.ts
```

One of them is in use at a time, and it is the standard `playwright.config.*` until you
choose another. **⚙ Options** above a test shows it as `config: default…`, and **Options…**
in the `ctrl-.` menu of any file of the folder as **Configuration: default…**; both open the
list. Every file named `*playwright*.config.*` is listed. The others are not loaded and
nothing of them runs until you choose them, since they may prepare data or point at a shared
environment.

After a switch, the run lenses, the projects, watched tests and **Re-run last** all follow
the configuration now in use, and the results tab names it with each run. A configuration
that does not load, say because an environment variable is missing, is reported with its
error and the previous one stays. The choice is remembered per folder in
`config-selection.json` under the state directory listed in [Settings](#settings).

Debugging and the other [tasks](#task-examples) do not follow this choice; give a task its
own `-c`.

### Projects

Playwright runs each test once per project of your `playwright.config.*`, and most projects
name a browser. Like the VS Code extension, the runner starts with the **first project**
selected; a configuration with a single project behaves exactly as before and shows no
picker. In any file that belongs to a configuration with two or more projects, **Options…**
in the `ctrl-.` menu lists them as `[x] chromium`, `[ ] firefox`, and so on. Choosing an
entry toggles that project; at least one stays selected. **Select all projects**
selects every one. Runs pass the selected projects to Playwright (no filter when all are
selected), the run lenses show only tests that run in a selected project, and the progress
message names the projects used.

The choice is remembered per configuration file in `project-selection.json` under the state
directory listed in [Settings](#settings). A project that disappears from the configuration
is dropped from the selection with one notice; a new project stays unselected until you
pick it.

A team default for a folder is the `projects` key of the settings block in
[Settings](#settings); it applies when you have not picked anything yet. Names the
configuration does not define produce one warning listing the available projects. This
setting is specific to the Zed extension; the upstream VS Code extension has no equivalent.

The marks in the open list show the projects now selected.

### Step labels and run output

![A spec file after a run: every step line ends with its duration in milliseconds](docs/images/step-durations.jpg)

- While a test runs, the executing step carries a `⌛ waiting…` label at the end of its
  line; afterwards every step line shows its duration. Step labels follow the file: an edit
  removes the durations of that file (their lines may have moved), the next run removes all
  of them, and closing and reopening an unedited file brings them back. Steps inside helper
  files and page objects are labelled there. The labels need inlay hints turned on, see
  [Settings](#settings).
- **Show last run output** (under **More…**) opens the complete output of the latest run in an
  editor tab. The output is written to the `runs/` folder under the state directory, one
  file per workspace, latest run only, and opened as a normal buffer. Zed keeps the tab in
  sync with the file, so the next run updates it in place. Put the cursor on a
  `tests/foo.spec.ts:12:7` reference and use `editor: open selected filename` to jump there.

### Trace viewer

![The Playwright trace viewer in front of Zed with the trace of the test that just ran](docs/images/trace-viewer.jpg)

Like the VS Code extension's **Show trace viewer** checkbox, **[ ] Show trace
viewer** (under **Options…** in the `ctrl-.` menu of any file that belongs to a Playwright configuration) makes
every run record a full [trace](https://playwright.dev/docs/trace-viewer) and opens
Playwright's own trace viewer window for it:

- Run a single test (**▶ Run test** or **Run test at cursor**) and the viewer opens with that
  test, following it while it runs and showing the final trace when it ends. Later single-test
  runs reuse the same window. If you close the window, the next trace opens a new one.
- Run several tests (**▶ Run describe**, **Run file**, **Re-run failed**) and the viewer opens
  when the run ends, with the first failed test, or the one that finished last when all passed.
- To see another test of that run, click **Show trace** at it. The test whose trace is open
  has no such entry (it returns when you close the window), nor has a test that recorded no
  trace (skipped, or not part of the run).
- When several tests failed, `f8` (`editor: go to diagnostic`) goes from one failing line to the
  next, and each failed test has its own **Show trace**.
- Choose **[x] Show trace viewer** again to turn it off: the window closes and
  runs go back to your configuration's own `trace` setting.

While it is on, runs pass `--trace on` to Playwright, so they take a little longer and
`test-results/` holds a `trace.zip` per test; Playwright manages those files, the extension
never deletes them. The viewer is started from your project's own Playwright
(`playwright show-trace`), so it needs the Chromium that `npx playwright install` provides;
if it cannot start, you get one error notification with the command, and the run itself is
unaffected.

The choice is remembered per user in `trace-viewer.json` under the state directory. A
folder or team default is the `showTrace` key of the settings block in
[Settings](#settings) and applies until you toggle the option yourself.

### Show browser and close all browsers

![A Chromium window in front of Zed with the page of the test that just ran; it stays open after the run](docs/images/show-browser.jpg)

Like the VS Code extension's **Show browser** checkbox, **[ ] Show browser** (under
**Options…** in the `ctrl-.` menu of any file that belongs to a Playwright configuration) makes every run
open a visible browser window and keeps that browser alive between runs:

- Runs go through the browser one test at a time (`--headed --workers 1`), so you can watch
  what the test does. The window stays open after the run with the last page still shown,
  and the next run continues in the same window. Close the window by hand and the next run
  opens a new one.
- **Close all browsers** (under **More…**) closes the kept browser without changing the option;
  the next run opens a fresh one. It is refused while a run is in progress.
- Choose **[x] Show browser** again to turn it off: the browser closes (after
  the current run, if one is in progress) and runs go back to headless with your
  configuration's own worker count.
- A shown run never records a trace (`--trace off`), as upstream does, and the two options
  exclude each other: turning **Show browser** on turns **Show trace viewer** off and
  closes its window; turning **Show trace viewer** on turns **Show browser** off and closes
  the kept browser. Only a folder default in settings can leave both on, and then runs
  record no trace and the first such run says so once.

Under the hood the extension starts one `playwright run-server` process per configuration
from your project's own Playwright (in its extension mode, so the browser is reused across
connections) and gives each run `PW_TEST_CONNECT_WS_ENDPOINT` and `PW_TEST_REUSE_CONTEXT=1`,
exactly the hooks the VS Code extension uses. The process ends when you close the browsers,
turn the option off, or quit Zed; if it dies on its own, a notification says so and the
next run starts a new one. If it cannot start, you get one error notification with the
command and the run does not start.

The choice is remembered per user in `show-browser.json` under the state directory. A
folder or team default is the `reuseBrowser` key (the upstream setting name) of the
settings block in [Settings](#settings) and applies until you toggle the option yourself.

### Debugging with breakpoints

![A Playwright test paused on a breakpoint in Zed: the paused line highlighted, inline values, the call stack and the debug terminal](docs/images/debug-breakpoint.jpg)

Debugging goes through Zed tasks: the extension adds a **debug:** variant to every task
whose command is `npx playwright test …`, and Zed's built-in JavaScript debugger runs it.
Add these tasks to `~/.config/zed/tasks.json` (or to `.zed/tasks.json` in your project).
The `Playwright CLI:` prefix keeps them apart from the extension's own `Playwright:`
actions in the `ctrl-.` menu (see [Three ways to run a test](#three-ways-to-run-a-test)):

```json
[
  {
    "label": "Playwright CLI: test at cursor",
    "command": "npx",
    "args": ["playwright", "test", "$ZED_FILE:$ZED_ROW"],
    "cwd": "$ZED_WORKTREE_ROOT",
    "tags": ["js-test", "ts-test", "tsx-test"]
  },
  {
    "label": "Playwright CLI: test at cursor (headed)",
    "command": "npx",
    "args": ["playwright", "test", "$ZED_FILE:$ZED_ROW", "--headed"],
    "cwd": "$ZED_WORKTREE_ROOT",
    "tags": ["js-test", "ts-test", "tsx-test"]
  }
]
```

1. Open the folder that holds `playwright.config.*` and `node_modules` in Zed. The tasks
   run `npx playwright` from the root of the opened folder; from a parent folder `npx`
   fetches a second copy of Playwright and the run fails with `No tests found`.
2. Set a breakpoint in a `.spec.ts` file (click left of the line number). A breakpoint in
   a `test.skip` or `test.fixme` test is never hit, because Playwright does not run it.
3. Put the cursor on a `test(...)` or `test.describe(...)` line, press `cmd-.`
   (`ctrl-.` on Linux) and pick **debug: Playwright CLI: test at cursor**. The debugger panel
   also lists the tasks under "New Session".

A debug run adds `--workers=1 --timeout=0` unless the task sets them, so breakpoints are
hit in order and a paused test is not killed by its timeout. Tasks with `--ui` or `--debug`
(Playwright Inspector) get no debug variant: they open their own windows.

**Trying locators while paused.** A debug run of a task with `--headed` also sets
`PWDEBUG=console` (unless the task sets `PWDEBUG` itself). While the test is paused, open
DevTools in the browser window (right-click an element, **Inspect**) and use the
`playwright` object in its Console: `playwright.generateLocator($0)` for the element
selected in Elements, `playwright.$('#id')`, `playwright.$$('li')`,
`playwright.inspect('text=Save')`, `playwright.getByRole('button', { name: 'Save' })`,
`playwright.ariaSnapshot()`. Playwright prefers user-facing locators, so
`generateLocator` answers `getByText('3')` rather than `#sum` for `<p id="sum">3</p>`.

### Task examples

A fuller `tasks.json` to copy into `.zed/tasks.json` of your project (next to
`playwright.config.*`) or into `~/.config/zed/tasks.json`. Every task whose command is
`npx playwright test` also gets a **debug:** entry, except the ones with `--ui` or
`--debug`. Tasks with `tags` are offered at a test line (▷ and `ctrl-.`); the others are in
the `task: spawn` picker (run `task: spawn` from the command palette, `cmd-shift-p`).

```json
[
  {
    "label": "Playwright CLI: test at cursor",
    "command": "npx",
    "args": ["playwright", "test", "$ZED_FILE:$ZED_ROW"],
    "cwd": "$ZED_WORKTREE_ROOT",
    "tags": ["js-test", "ts-test", "tsx-test"]
  },
  {
    "label": "Playwright CLI: test at cursor (headed)",
    "command": "npx",
    "args": ["playwright", "test", "$ZED_FILE:$ZED_ROW", "--headed"],
    "cwd": "$ZED_WORKTREE_ROOT",
    "tags": ["js-test", "ts-test", "tsx-test"]
  },
  {
    "label": "Playwright CLI: test at cursor (chromium only)",
    "command": "npx",
    "args": ["playwright", "test", "$ZED_FILE:$ZED_ROW", "--project=chromium"],
    "cwd": "$ZED_WORKTREE_ROOT",
    "tags": ["js-test", "ts-test", "tsx-test"]
  },
  {
    "label": "Playwright CLI: test at cursor (with trace)",
    "command": "npx",
    "args": ["playwright", "test", "$ZED_FILE:$ZED_ROW", "--trace", "on"],
    "cwd": "$ZED_WORKTREE_ROOT",
    "tags": ["js-test", "ts-test", "tsx-test"]
  },
  {
    "label": "Playwright CLI: current file",
    "command": "npx",
    "args": ["playwright", "test", "$ZED_FILE"],
    "cwd": "$ZED_WORKTREE_ROOT"
  },
  {
    "label": "Playwright CLI: tests matching selection",
    "command": "npx",
    "args": ["playwright", "test", "--grep", "$ZED_SELECTED_TEXT"],
    "cwd": "$ZED_WORKTREE_ROOT"
  },
  {
    "label": "Playwright CLI: last failed",
    "command": "npx",
    "args": ["playwright", "test", "--last-failed"],
    "cwd": "$ZED_WORKTREE_ROOT"
  },
  {
    "label": "Playwright CLI: all tests",
    "command": "npx",
    "args": ["playwright", "test"],
    "cwd": "$ZED_WORKTREE_ROOT"
  },
  {
    "label": "Playwright CLI: UI mode",
    "command": "npx",
    "args": ["playwright", "test", "--ui"],
    "cwd": "$ZED_WORKTREE_ROOT",
    "use_new_terminal": true
  },
  {
    "label": "Playwright CLI: show HTML report",
    "command": "npx",
    "args": ["playwright", "show-report"],
    "cwd": "$ZED_WORKTREE_ROOT",
    "use_new_terminal": true
  },
  {
    "label": "Playwright CLI: record new test (codegen)",
    "command": "npx",
    "args": ["playwright", "codegen"],
    "cwd": "$ZED_WORKTREE_ROOT",
    "use_new_terminal": true
  }
]
```

Notes:

- `--project=chromium` takes a project name from your `playwright.config.*`; the
  extension's project picker does not reach tasks.
- For another configuration add `-c`, and for a subfolder of a monorepo set `cwd`:
  `"args": ["playwright", "test", "-c", "playwright.staging.config.ts", "$ZED_FILE:$ZED_ROW"]`
  with `"cwd": "$ZED_WORKTREE_ROOT/e2e"`. The **debug:** entry takes both over.
- **Playwright CLI: tests matching selection** is listed only while text is selected, and
  works best with a test title or a tag such as `@smoke`.
- `--last-failed` needs Playwright 1.44 or newer.
- UI mode, the HTML report and codegen keep running until you close their window, hence
  `use_new_terminal`.

### Snippets

Type the prefix in a TypeScript, TSX or JavaScript file and pick the snippet from the
completion menu.

| Prefix | Inserts |
|---|---|
| `pwimport` | Import test and expect from @playwright/test |
| `pwt` | A test with the page fixture |
| `pwtapi` | An API test with the request fixture |
| `pwd` | A group of tests |
| `pwonly`, `pwskip`, `pwfixme` | `test.only`, `test.skip`, `test.fixme` |
| `pwslow` | `test.slow()`: triple the current test's timeout |
| `pwtag` | A test with a tag such as `@smoke` (run with `--grep @smoke`) |
| `pwbe` | Runs before each test |
| `pwae` | Runs after each test |
| `pwba` | Runs once before all tests |
| `pwaa` | Runs once after all tests |
| `pwstep` | A named step, shown in reports and traces |
| `pwuse` | Override options for this file or group |
| `pwpom` | A page object class |
| `pwfixture` | A custom fixture with `test.extend` |
| `pwconfig` | A complete `playwright.config` |
| `pwgoto` | Navigate to a URL |
| `pwrole` | Locate by ARIA role and accessible name |
| `pwtext` | Locate by text |
| `pwlabel` | Locate a form control by its label |
| `pwplaceholder` | Locate an input by placeholder |
| `pwtestid` | Locate by data-testid |
| `pwframe` | Work inside an iframe with `frameLocator` |
| `pwclick` | Click an element |
| `pwfill` | Fill an input |
| `pwroute` | Mock a network request with `page.route` |
| `pwresponse` | Wait for a network response with `waitForResponse` |
| `pwvisible` | Assert an element is visible |
| `pwhavetext` | Assert an element's text |
| `pwcontain` | Assert an element contains text |
| `pwattr` | Assert an element's attribute |
| `pwchecked` | Assert a checkbox or radio is checked |
| `pwhavevalue` | Assert an input's value |
| `pwcount` | Assert the number of matching elements |
| `pwurl` | Assert the page URL |
| `pwtitle` | Assert the page title |
| `pwscreenshot` | Visual comparison with a stored screenshot |
| `pwsoft` | Soft assertion (`expect.soft`): the test goes on after a failure |
| `pwpoll` | Retry a value until it matches (`expect.poll`) |
| `pwpause` | Pause and open Playwright Inspector |

### Results in the terminal panel (optional)

![The Playwright results tab: four tests with green check marks, their durations and the line 4 passed](docs/images/results-tab.jpg)

A tab in Zed's terminal panel can show the output of every run as it happens, in color, like
the Test Results panel of VS Code. An extension cannot open a terminal, so add this task to
`~/.config/zed/tasks.json` (macOS):

```json
[
  {
    "label": "Playwright results",
    "command": "node \"$HOME/Library/Application Support/playwright-zed-language-server/results.js\" \"$ZED_WORKTREE_ROOT\"",
    "cwd": "$ZED_WORKTREE_ROOT"
  }
]
```

On Linux the script is `$HOME/.local/state/playwright-zed-language-server/results.js`; the
server writes it when it starts, into the state directory listed in [Settings](#settings).

- Run `task: spawn` → **Playwright results** once and leave the tab open. Runs from the
  lenses, the menu and watch appear in it, each run on a cleared screen.
- While the tab is open, a finished run shows no notification, also when the terminal panel
  is hidden. Error markers, step labels and hover stay. Close the tab (or press `ctrl-c` in
  it) to get the notifications back.
- **Rerun task** on the tab repeats the last run started from the editor.
- Runs use Playwright's list reporter, not the reporters of your configuration, so the output
  of custom reporters is not in the tab.

### Terminal output (optional)

**Show last run output** gives you the text of the last run in an editor tab. To run a test
in a terminal without the extension, use the `Playwright CLI:` tasks
from [Debugging with breakpoints](#debugging-with-breakpoints) and pick the task itself
instead of its **debug:** variant: it runs `npx playwright test <file>:<line>` in Zed's
terminal. Zed recognises `test(` and `test.describe(` calls in TypeScript and JavaScript
files, so the ▷ button left of the line numbers, `ctrl-.` and the `task: spawn` picker
offer it.

## Limitations and differences from the VS Code extension

- The executing step is marked with a trailing label, not a highlighted line: Zed has no
  decoration API for extensions, inlay hints are the closest native surface.
- Zed has no Test Results panel an extension could fill. The closest is a terminal tab that
  you open once with a task, see
  [Results in the terminal panel](#results-in-the-terminal-panel-optional).
- Both surfaces are opt-in through Zed settings (`code_lens`, `inlay_hints`).
- "Show trace viewer" is an entry under **Options…** in the `ctrl-.` menu rather than a checkbox in a settings
  view, and the trace of a particular test is chosen with the cursor rather than in a Test
  Explorer tree, because Zed has neither. The viewer window starts with the first trace to
  show instead of before the run.
- "Show browser" and "Close all browsers" are `ctrl-.` entries for the same reason. Turning
  "Show trace viewer" on also turns "Show browser" off here, where the VS Code extension
  only has the opposite direction. While the browser is shown, the VS Code extension also
  turns video recording off; the command line has no switch for that, so a project that
  records video keeps doing so and Playwright then opens a fresh context per test instead
  of reusing one. The kept browser is closed by the action or by turning the option off;
  closing its last page by hand does not stop it (the next run simply opens a new page in
  it).
- Zed caches the `ctrl-.` menu per cursor position, so its entries can lag behind at an
  unchanged cursor; the marks in **Options** are always current.
- After an update or reinstall of the extension in the same Zed session, Zed keeps the
  Playwright server stopped until you run `editor: restart language server` (see
  [Install](#install)).
- Debugging starts from a Zed task, not from the code lenses or the `ctrl-.` code
  actions of the language server, because extension language servers cannot start a debug
  session. Locators are tried in the browser's DevTools console while paused; the VS Code
  extension's live highlighting of the locator under the cursor is not implemented.
- One [configuration](#configurations) per folder is in use at a time; the VS Code extension
  can keep several enabled.
- Test recording is not implemented yet; see [docs/parity.md](docs/parity.md) for the
  status of every upstream capability.

## Getting help

Open an issue at https://github.com/ykrestinin/playwright-zed/issues. Helpful in a
report:

- Your Zed version (`zed: about`), the extension version (`zed: extensions`), your
  operating system, and the `@playwright/test` version of the project.
- For problems with runs or discovery: the Playwright server log from
  `dev: open language server logs` (pick **Playwright**).
- For problems with the extension itself (installation, the server not starting):
  `zed: open log`.
- The `playwright.config.*` and a minimal test that shows the problem, if you can share
  them.

## Contributing and development

Everything below is for people who build or change the extension. Users do not need it.

### Building from the repository

Prerequisites: Rust with the `wasm32-wasip2` target (`rustup target add wasm32-wasip2`),
Node 22.12 or newer, Zed 1.23 or newer on the same machine as the clone (a Zed on Windows
cannot load a dev extension from a WSL path).

1. Build the server and the browser for the sample project:
   ```sh
   (cd server && npm install && npm run build)
   (cd fixtures/sample-project && npm install && npx playwright install chromium)
   ```
2. To use the local server build instead of the published npm package, set
   `PLAYWRIGHT_ZED_SERVER_ENTRY=<repo>/server/bin/playwright-zed-lsp.js`. The
   extension reads it from the shell environment Zed loads for the project, so either export
   it in your shell profile (`~/.bashrc`, `~/.profile`) or start `zed` from a shell where it
   is exported; a one-off `export` in another terminal is not enough.
3. In Zed, run `zed: install dev extension` and pick the repository root. Zed compiles the
   Rust crate; the first build takes about a minute.

After a Rust change run `zed: install dev extension` again, then
`editor: restart language server` (Zed keeps the server stopped after a reinstall, see
[Install](#install)). After a server change run `npm run build` and
`editor: restart language server`. Problems with the extension itself appear in
`zed: open log`; problems with runs appear in the Playwright server log.

### Manual testing

1. Build and point the extension at the local server as described above, then start Zed
   on the sample project with logs attached:
   ```sh
   cd fixtures/sample-project && zed --foreground .
   ```
2. `ctrl-shift-p`, run `zed: install dev extension`, choose the repository root.
3. `zed: extensions` must list **Playwright Debugger 0.11.0**.
4. `zed: open settings`, add `"code_lens": "on"`.
5. Zed 0.218+ asks whether you trust the folder; trust it. (Older Zed instead shows the
   Playwright notification for `sample-project`; click **Run discovery**.) Open
   `tests/passing.spec.ts`. Expect `▶ Run test` above each test and `▶ Run describe` above
   each group. Click the lightning bolt in the status bar, or run
   `dev: open language server logs`, pick **Playwright**: the log shows
   `discovered 20 test(s)`.
6. Run checks (`ctrl-.` opens the actions):

   | Check              | Steps                                                                                  | Expected                                                                                          |
   | ------------------ | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
   | Single test        | cursor in `adds numbers`, **Run test at cursor**                                       | progress, then "1 passed, 0 failed, 0 skipped (0.4s)"; the time is Playwright's own measurement   |
   | Failure            | `tests/failing.spec.ts`, run first test                                                | error notification with "Expected: 3", red marker on the `expect` line                            |
   | Describe           | cursor on `test.describe('math'`, **Run describe at cursor**                           | "2 passed"                                                                                        |
   | Duplicate titles   | run each `same title`                                                                  | "1 passed" each                                                                                   |
   | Real browser       | cursor on `test.describe('todomvc'` in `passing.spec.ts`, **Run describe at cursor**   | Chromium visits demo.playwright.dev, "3 passed"                                                   |
   | Real failure       | `failing.spec.ts`, run `expects a wrong heading`                                       | error notification with `Expected: "tasks"` and `Received: "todos"`                               |
   | File               | **Run file** in `passing.spec.ts`                                                      | "11 passed, 0 failed, 1 skipped"                                                                  |
   | Re-run             | in `playwright.config.ts`, **Re-run last**                                             | previous selection runs again                                                                     |
   | Cancel             | start two runs back to back                                                            | "cancelled" warning, then the second result                                                       |
   | Unsaved            | edit without saving, run                                                               | "unsaved changes" warning, saved file runs                                                        |
   | Update snapshots   | in `tests/helpers/shop.ts` change a product and save; run `product list matches the snapshot`; then **More…**, **Update snapshots of test at cursor** | fails, then passes; `products.txt` holds the new name (undo both files afterwards)                |
   | Watch              | in `playground.spec.ts`, **⚙ Options**, **[ ] watch file**, then save `tests/helpers/shop.ts`             | the three playground tests run again                                                              |
   | Pick locator       | **Options…**, **[ ] Show browser**, run `orders with a name`, then **⚙ Options**, **Pick locator** and click **Order** in the browser | notification with `getByRole('button', { name: 'Order' })`; **Insert at cursor** inserts it       |
   | Highlight locator  | after that run, cursor on the `getByLabel('Name')` line, **Highlight locator …**       | the Name field is outlined in the browser                                                         |
   | Trust remembered   | restart Zed, open the fixture                                                          | no question; lenses appear; the log shows `Zed trusts <path>; test discovery enabled without asking` |
   | Declined discovery | Zed before 0.218: restart Zed, open the fixture, click **Not now**                     | no lenses; `ctrl-.` offers only **Playwright: Enable test discovery**; using it brings the lenses |
   | No Playwright      | open a folder with a `.ts` file and no Playwright                                      | no question, no lenses, no actions, no warnings                                                   |
   | Old version        | copy the sample, set `@playwright/test` version to `1.37.1` in `node_modules`, open it | one warning naming 1.37.1 and 1.38, no actions                                                    |

### Development commands

```sh
cargo test                                    # Rust shell helpers
cargo build --release --target wasm32-wasip2  # the extension
cd server && npm run lint && npm test         # language server unit + integration tests
cd site && npm run check && npm run build     # the documentation site
```

Integration tests run real Playwright against `fixtures/sample-project`; run
`npm install && npx playwright install chromium` in that folder once. The `todomvc` tests
visit https://demo.playwright.dev/todomvc/ and need network access. Features are developed
with [GitHub Spec Kit](https://github.com/github/spec-kit); each one has its specification,
plan, tasks and verification record under `specs/`.

### Publishing

Releases of the language server (npm), the extension (Zed registry) and the documentation
site (GitHub Pages) are described in [docs/publishing.md](docs/publishing.md).

### Built with AI assistance

This extension is developed with AI assistance throughout: specification, planning, code,
tests and documentation. The workflow is [GitHub Spec Kit](https://github.com/github/spec-kit)
driven by [Claude Code](https://claude.com/claude-code) with the Claude models Fable and Opus.
Every change is reviewed by the maintainer, and automated and manual verification is recorded
per feature under `specs/`, but treat the code with the care you would give any young
AI-assisted project.

## License

MIT, see [LICENSE](LICENSE). Playwright itself is licensed separately by Microsoft under
Apache 2.0 and is not distributed with this extension.
