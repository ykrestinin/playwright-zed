# Publishing

Order matters: the extension installs the language server from npm by the version pinned in
`src/lib.rs` (`PINNED_SERVER_VERSION`), so the npm package must exist before the Zed registry
PR is opened.

## 1. Publish the language server to npm

```sh
cd server
npm run lint && npm test && npm run build
npm version <x.y.z> --no-git-tag-version   # must equal PINNED_SERVER_VERSION in src/lib.rs
npm publish --access public    # package: playwright-zed-lsp
```

Publishing needs an interactive terminal: accounts with two-factor "authorization and
writes" get a one-time-code or browser prompt, and a non-interactive shell fails with
`EOTP`. Pass `--otp=<code>` or run the command in a normal terminal. npm's staged
publishing may create a public `0.0.0-stage` placeholder for a brand-new package before the
real version appears; it can be removed with `npm unpublish <package>@0.0.0-stage` within
72 hours or left alone (`latest` points at the real version).

## 2. Prepare the extension

- Set the same version in `extension.toml` (`version`) and `Cargo.toml`.
- Confirm `src/lib.rs` pins the server version just published.
- `cargo test && cargo build --release --target wasm32-wasip2`.
- `cargo +1.90 build --release --target wasm32-wasip2 --target-dir target/rust190`. The
  registry pipeline compiles with the Rust version pinned in its `.github/workflows/ci.yml`
  (1.90 on 2026-10-13), not with current stable; the project CI runs the same job. Install it
  once with `rustup toolchain install 1.90 --profile minimal --target wasm32-wasip2`.
- Run the registry's packaging CLI against the repository (same SHA as
  `ZED_EXTENSION_CLI_SHA` in that workflow file; keep the binary outside the repository):

  ```sh
  wget -q https://zed-extension-cli.nyc3.digitaloceanspaces.com/<sha>/x86_64-unknown-linux-gnu/zed-extension
  chmod +x zed-extension
  RUSTUP_TOOLCHAIN=1.90 ./zed-extension --source-dir <repo> --output-dir out --scratch-dir scratch
  cat out/manifest.json   # name, version and provides as expected
  ```

- Run the manual scenarios in `specs/001-scaffold-run-at-cursor/quickstart.md` and
  `specs/003-remember-discovery-consent/quickstart.md` as a dev extension at the commit you
  will submit. Zed's prerequisites require testing at that commit, and clearly untested
  extensions are closed without feedback.
- Verify the npm install path: run `zed: install dev extension` again after the pin bump (the
  dev extension symlinks the repository and recompiles the Rust shell only on that command),
  quit Zed, start it from a terminal where `PLAYWRIGHT_ZED_SERVER_ENTRY` is not exported, and
  confirm that `node_modules/playwright-zed-lsp/package.json` in the extension's work folder
  names the pinned version: `~/.local/share/zed/extensions/work/playwright-debugger/` on Linux,
  `~/Library/Application Support/Zed/extensions/work/playwright-debugger/` on macOS.
- Commit to `own-server`, the default branch, and tag it once the npm package exists:
  `git tag -a v<x.y.z> -m v<x.y.z> && git push origin own-server v<x.y.z>`. The repository must be public and the submitted commit must be on a branch, not detached.

## 3. Submit to the Zed registry

Rules from https://zed.dev/docs/extensions/publishing/publishing-guide, the registry's
`CONTRIBUTING.md`, `AI_POLICY.md` and its validation scripts (`src/lib/validation.js`),
read on 2026-10-13:

- Fork `zed-industries/extensions` to a personal account, not an organisation, so Zed staff
  can push fixes to the PR branch. Clone the fork. `git submodule init && git submodule
  update` is optional: the registry has well over a thousand submodules and
  `package-extensions` checks out only the changed one.
- Add this repository as a submodule with an HTTPS URL, pinned to the tagged commit:

  ```sh
  git submodule add https://github.com/ykrestinin/playwright-zed.git extensions/playwright-debugger
  git -C extensions/playwright-debugger checkout v<x.y.z>
  git add extensions/playwright-debugger
  ```

- Add the entry to `extensions.toml`. The key must equal the `id` in `extension.toml`, the
  submodule name must equal `extensions/<id>`, and `version` must match `extension.toml` at
  the submodule commit:

  ```toml
  [playwright-debugger]
  submodule = "extensions/playwright-debugger"
  version = "<x.y.z>"
  ```

- Sort both files, otherwise the pipeline fails:
  `corepack pnpm@11 install --frozen-lockfile && corepack pnpm@11 sort-extensions`.
- Run the registry's own validation locally before pushing (the `zed-extension` binary from
  section 2 copied to the clone root):

  ```sh
  RUSTUP_TOOLCHAIN=1.90 REF_NAME=<branch> corepack pnpm@11 package-extensions playwright-debugger
  git diff --exit-code -- extensions.toml .gitmodules   # still sorted
  ```

  Expected: `Packaging 'playwright-debugger'. Version: <x.y.z>` and no thrown error. Delete
  the binary and any `build/`, `output/`, `scratch/` directories before committing.
- Open the PR from the fork. One extension per PR, at most three open PRs per contributor,
  and answer maintainer feedback within three weeks or the PR is closed. The template has
  one checkbox (contribution guidelines read and followed). The registry's Danger run fails
  a PR that does not touch `extensions.toml` and warns on a title that starts with a
  lowercase letter, ends with punctuation or uses a Conventional Commits prefix.
- First feedback usually takes a few weeks, sometimes one to two months. A PR closed with
  little feedback nearly always violated a prerequisite: re-read them, fix, open a fresh PR.

### AI policy

The registry's https://github.com/zed-industries/extensions/blob/main/AI_POLICY.md applies
to every registry-facing action:

- The owner writes the PR title, the PR body and every comment personally, in their own
  words. Autonomous agents must not contribute to the registry, and AI-written replies must
  not be copied into the PR.
- The agent's role ends at local preparation (submodule, entry, sort, local validation) and
  verification; it hands over facts, not text to paste.
- If AI output is quoted on the registry, it goes in a quote block, labelled as AI output,
  kept short, and followed by the owner's own commentary on its relevance.
- Using AI to polish English is allowed as long as the result keeps the author's own voice.

## 4. Ship an update

Same PR rules and the same AI policy. In the extensions fork:
`git submodule update --remote extensions/playwright-debugger` (or check out the new tag in
the submodule), bump `version` in `extensions.toml` to match the new `extension.toml`, sort,
validate locally, open the PR. The version must never decrease.

## 5. Documentation

This fork is documented in `README.md`, with its pictures in `docs/images/`, and in
`docs/parity.md`. The site in `site/` and its workflow belong to Playwright Runner, which
publishes them at https://radekbednarik.github.io/playwright-zed/; this fork deploys no site.
Before adding a picture, check it for private paths and names.

## Identity

The id is `playwright-debugger` and the display name "Playwright Debugger". The id cannot
change after publication; the display name can. The registry rejects names that start with
"Zed ", end with " Zed" or contain "extension". Its prerequisites ask extensions that provide
only a language server for an `-lsp` suffix; this one also provides a debug locator and
snippets.

## Prerequisite self-check

- [ ] id `playwright-debugger`: lowercase letters, digits and hyphens only; no `zed-`
      prefix, no `-zed` suffix, no `extension`
- [ ] display name "Playwright Debugger": does not start with "Zed ", does not end with " Zed",
      does not contain "extension" in any casing
- [ ] `extension.toml` has id, name, version, schema_version (1), authors, description,
      repository
- [ ] version is plain `major.minor.patch`, equal in `extension.toml`, `Cargo.toml` and the
      registry entry at the submodule commit, and not lower than the previous registry version
- [ ] `LICENSE` (MIT) at the extension root
- [ ] no bundled language server, debug adapter or MCP server; only `npm:install` for
      `playwright-zed-lsp` in `capabilities`
- [ ] no slash commands or agent servers
- [ ] all user-facing text in English
- [ ] no Git LFS in the repository
- [ ] `cargo +1.90 build --release --target wasm32-wasip2` passes (registry toolchain)
- [ ] registry `package-extensions` run locally passes
- [ ] `extensions.toml` and `.gitmodules` sorted with `corepack pnpm@11 sort-extensions`
- [ ] submodule URL is HTTPS, repository public, submodule commit tagged and on `own-server`
- [ ] tested manually in Zed as a dev extension at the submitted commit; npm install path
      verified
- [ ] non-affiliation notice in the description and READMEs, no Playwright or Microsoft logo
- [ ] fork under the personal account; fewer than three open registry PRs
- [ ] AI policy: the owner writes the PR title, body and every comment; quoted AI output in a
      labelled quote block with the owner's commentary
- [ ] respond to maintainer feedback within three weeks
