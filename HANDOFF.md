# Handoff: debug locator experiment in Playwright Runner

Work in progress on branch `debug-locator` of the fork `ykrestinin/playwright-zed`
(upstream: `radekBednarik/playwright-zed`). Not meant for upstream as is; remove this file
before opening a PR.

## Goal

Merge the debug locator and snippets from Playwright Debugger
(`ykrestinin/playwright-debugger`, folder `extension/`) into Playwright Runner, so one
extension gives both the LSP features (run, results, traces) and breakpoint debugging.

## Done

- `src/debug_locator.rs`: pure `debug_config(&TaskTemplate)` with unit tests, declared as
  `pub mod debug_locator;` in `src/lib.rs`. `cargo test` passes (15 tests, 7 of them new).
  - Recognises `npx playwright test …` (also `npx --yes …`, absolute npx path). This also
    matches the tasks recipe in this repo's README (`npx playwright test $ZED_FILE:$ZED_ROW`).
  - Skips `--ui` and `--debug`.
  - Adds `--workers=1 --timeout=0` unless the task sets them (`--workers=N`,
    `--workers N`, `-j N`, `-jN`, `--timeout …`).
  - New: tasks with `--headed` get `PWDEBUG=console` (unless the task sets PWDEBUG), so the
    browser's DevTools console has Playwright's `playwright` object while paused:
    `playwright.$(sel)`, `$$`, `inspect(sel)`, `generateLocator($0)`, `ariaSnapshot()`,
    `getByRole(...)` etc. Checked in Playwright 1.66 sources (`coreBundle.js`,
    `_exposeConsoleApi`): PWDEBUG=console only installs the console API, it does NOT make
    the browser headed or change timeouts; `--headed` and `--timeout=0` handle that.

## Not done yet

1. Wire it up: in `mod extension` (src/lib.rs) implement `dap_locator_create_scenario` (return `None` unless adapter is
   `debug_locator::JS_ADAPTER`; wrap the config in `DebugScenario { label: resolved_label,
   adapter, build: None, config: config.to_string(), tcp_connection: None }`) and
   `run_dap_locator` (return an error, no build step).
2. `extension.toml`: add `[debug_locators.playwright]`, and snippets
   (`snippets = ["./snippets/typescript.json", "./snippets/tsx.json",
   "./snippets/javascript.json"]`, copy the files from playwright-debugger `extension/snippets/`).
3. `cargo test && cargo build --release --target wasm32-wasip2`; server:
   `cd server && npm install && npm run build`.
4. Try in Zed: uninstall the Playwright Debugger dev extension first (two locators would
   offer Debug twice), install this repo as a dev extension, debug a test, then debug a
   `--headed` task and try `playwright.generateLocator($0)` in the browser DevTools.
5. Update `docs/parity.md` (breakpoint debugging, tune locators while paused) and README.

## Context

- Licence: Playwright Runner is MIT (Copyright (c) 2026 Radek Bednarik). Keep the notice.
- Issue proposing collaboration: radekBednarik/playwright-zed#24 (no reply yet).
- Playwright Debugger registry PR: zed-industries/extensions#8709. Pending: CLA
  (https://zed.dev/cla, then comment `@cla-bot check`) and the owner's own PR description
  update about snippets. The registry AI policy requires PR text and replies written by
  the human, and forbids agent-opened PRs.
- Git identity in these repos: `Yury Krestinin <24547493+ykrestinin@users.noreply.github.com>`
  (set per repo). GitHub account for this work: `ykrestinin`; `ddcYkrest` is the work
  account, do not use it here.
- Preference: do not drive Zed through computer use; give step-by-step instructions and
  read Zed's log (`~/Library/Logs/Zed/Zed.log` on macOS) instead.

## New machine setup

```sh
git clone https://github.com/ykrestinin/playwright-debugger.git playwright-for-zed
git clone -b debug-locator https://github.com/ykrestinin/playwright-zed.git
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh   # Rust; Zed adds wasm32-wasip2
gh auth login                                                     # as ykrestinin
cd playwright-for-zed/example && npm install && npx playwright install chromium
```

Restart Zed after installing Rust so it sees `rustc` on PATH.
