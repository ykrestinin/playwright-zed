# Playwright Debugger

Fork of Radek Bednarik's Playwright Runner (`radekBednarik/playwright-zed`), id
`playwright-debugger`. Work happens on `own-server`, the default branch; `main` stays a copy
of the original. Zed extension that mirrors the Playwright VS Code extension. Rust/WASM shell at the root,
Node language server in `server/`, sample project in `fixtures/sample-project/`.

## Governance and workflow

- Constitution: `.specify/memory/constitution.md` (binding; Zed publishing rules win).
- Features follow Spec Kit: `specs/<nnn>-<name>/` holds spec, plan, research, contracts,
  tasks, quickstart and the verification record. Parity with upstream is tracked in
  `docs/parity.md`.
- Never bundle the language server; the shell installs `playwright-zed-lsp`
  from npm. `npm publish` and anything else outward-facing needs the owner's explicit OK.
- The documentation site (`site/`) and `.github/workflows/docs-site.yml` are the original
  project's; this fork documents itself in `README.md` and does not publish a site.

## Commands

```sh
cargo test && cargo build --release --target wasm32-wasip2
cd server && npm run lint && npm test && npm run build     # needs Chromium + network for fixture
cd site && npm ci && npm run check && npm run build         # documentation site (Node 24+)
```

## Memory

These files record the original project (its releases, registry PR #7975, machines). They
explain why the code is as it is; their state and next steps do not apply to this fork.

@.claude/memory/playwright-zed-project.md
@.claude/memory/new-machine-setup.md
@.claude/memory/dev-environment-linux-zed.md
