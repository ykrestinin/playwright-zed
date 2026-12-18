//! Zed extension shell for Playwright.
//!
//! The shell has one job: make sure the `playwright-zed-language-server` npm package is
//! installed in the extension's work directory and tell Zed how to start it for TypeScript,
//! TSX and JavaScript worktrees. All Playwright logic lives in that server.
//!
//! Pure helpers (`version_differs`, `server_entry`, `dev_server_entry_from_env`) are covered
//! by `cargo test` on the host; the `zed_extension_api` crate compiles on the host as well.

pub mod debug_locator;

/// npm package that contains the language server.
pub const SERVER_PACKAGE: &str = "playwright-zed-language-server";

/// Server version this shell was built against. Bump together with `server/package.json`.
pub const PINNED_SERVER_VERSION: &str = "0.8.0";

/// Environment variable that points at a local server entry during development.
pub const DEV_SERVER_ENTRY_VAR: &str = "PLAYWRIGHT_ZED_SERVER_ENTRY";

/// Returns true when the installed server version is missing or differs from the pin.
pub fn version_differs(installed: Option<&str>, pinned: &str) -> bool {
    match installed {
        None => true,
        Some(v) => v != pinned,
    }
}

/// Path of the server entry script inside the extension work directory.
pub fn server_entry(workdir: &str) -> String {
    let workdir = workdir.trim_end_matches('/');
    format!(
        "{workdir}/node_modules/{SERVER_PACKAGE}/bin/{SERVER_PACKAGE}.js"
    )
}

/// Feature 005: the `lsp.playwright.settings` object is forwarded to the server as its
/// workspace configuration. Only a JSON object is meaningful there; anything else (a user
/// typo such as `"settings": 5`) is dropped so the server sees "no settings".
pub fn forward_settings(
    settings: Option<zed_extension_api::serde_json::Value>,
) -> Option<zed_extension_api::serde_json::Value> {
    settings.filter(|value| value.is_object())
}

/// Extracts the development override from a shell environment, ignoring empty values.
pub fn dev_server_entry_from_env(env: &[(String, String)]) -> Option<String> {
    env.iter()
        .find(|(key, _)| key == DEV_SERVER_ENTRY_VAR)
        .map(|(_, value)| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_differs_when_nothing_installed() {
        assert!(version_differs(None, "0.1.0"));
    }

    #[test]
    fn version_does_not_differ_when_equal() {
        assert!(!version_differs(Some("0.1.0"), "0.1.0"));
    }

    #[test]
    fn version_differs_when_other_version_installed() {
        assert!(version_differs(Some("0.0.9"), "0.1.0"));
    }

    #[test]
    fn server_entry_points_into_node_modules() {
        assert_eq!(
            server_entry("/work/dir"),
            "/work/dir/node_modules/playwright-zed-language-server/bin/playwright-zed-language-server.js"
        );
    }

    #[test]
    fn server_entry_tolerates_trailing_slash() {
        assert_eq!(server_entry("/work/dir/"), server_entry("/work/dir"));
    }

    #[test]
    fn settings_are_forwarded_only_when_they_are_an_object() {
        use zed_extension_api::serde_json::json;
        assert_eq!(forward_settings(None), None);
        assert_eq!(forward_settings(Some(json!(5))), None);
        assert_eq!(forward_settings(Some(json!(["chromium"]))), None);
        let object = json!({ "projects": ["chromium", "mobile"] });
        assert_eq!(forward_settings(Some(object.clone())), Some(object));
    }

    #[test]
    fn dev_override_is_read_from_shell_env() {
        let env = vec![
            ("PATH".to_string(), "/usr/bin".to_string()),
            (DEV_SERVER_ENTRY_VAR.to_string(), " /repo/server/bin/x.js ".to_string()),
        ];
        assert_eq!(
            dev_server_entry_from_env(&env).as_deref(),
            Some("/repo/server/bin/x.js")
        );
    }

    #[test]
    fn dev_override_ignores_empty_value() {
        let env = vec![(DEV_SERVER_ENTRY_VAR.to_string(), "   ".to_string())];
        assert_eq!(dev_server_entry_from_env(&env), None);
        assert_eq!(dev_server_entry_from_env(&[]), None);
    }
}

/// The snippet files are plain JSON that Zed reads at load time; a broken file only shows
/// up as missing completions. These checks run in `cargo test`, and so in CI.
#[cfg(test)]
mod snippet_tests {
    use std::collections::BTreeSet;
    use zed_extension_api::serde_json::{self, Value};

    const FILES: &[(&str, &str)] = &[
        ("typescript", include_str!("../snippets/typescript.json")),
        ("tsx", include_str!("../snippets/tsx.json")),
        ("javascript", include_str!("../snippets/javascript.json")),
    ];

    fn prefixes(name: &str, text: &str) -> BTreeSet<String> {
        let value: Value = serde_json::from_str(text)
            .unwrap_or_else(|e| panic!("snippets/{name}.json is not valid JSON: {e}"));
        let object = value.as_object().expect("a snippet file is a JSON object");
        let mut seen = BTreeSet::new();
        for (key, snippet) in object {
            let prefix = snippet["prefix"]
                .as_str()
                .unwrap_or_else(|| panic!("{name}: {key} has no string prefix"));
            assert!(prefix.starts_with("pw"), "{name}: {key} prefix {prefix} lacks pw");
            assert!(
                snippet["body"].as_array().is_some_and(|b| !b.is_empty()
                    && b.iter().all(Value::is_string)),
                "{name}: {key} body must be a non-empty array of strings"
            );
            assert!(snippet["description"].is_string(), "{name}: {key} has no description");
            assert!(seen.insert(prefix.to_string()), "{name}: prefix {prefix} is used twice");
        }
        seen
    }

    #[test]
    fn snippet_files_are_valid_and_offer_the_same_prefixes() {
        let sets: Vec<_> = FILES.iter().map(|(n, t)| (n, prefixes(n, t))).collect();
        for (name, set) in &sets[1..] {
            assert_eq!(set, &sets[0].1, "{name} and typescript offer different snippets");
        }
    }

    #[test]
    fn manifest_declares_every_snippet_file() {
        let manifest = include_str!("../extension.toml");
        for (name, _) in FILES {
            assert!(
                manifest.contains(&format!("\"./snippets/{name}.json\"")),
                "extension.toml does not list snippets/{name}.json"
            );
        }
    }
}

mod extension {
    use super::{
        dev_server_entry_from_env, forward_settings, server_entry, version_differs,
        PINNED_SERVER_VERSION, SERVER_PACKAGE,
    };
    use super::debug_locator::{debug_config, JS_ADAPTER};
    use std::fs;
    use zed_extension_api::{
        self as zed, DebugScenario, LanguageServerId, LanguageServerInstallationStatus, Result,
        TaskTemplate,
    };

    struct PlaywrightExtension {
        server_entry: Option<String>,
        checked_latest: bool,
    }

    impl PlaywrightExtension {
        fn node_path(&self, worktree: &zed::Worktree) -> Result<String> {
            if let Ok(path) = zed::node_binary_path() {
                return Ok(path);
            }
            worktree.which("node").ok_or_else(|| {
                "Node.js was not found on PATH; Playwright needs Node to run".to_string()
            })
        }

        fn resolve_server_entry(
            &mut self,
            id: &LanguageServerId,
            worktree: &zed::Worktree,
        ) -> Result<String> {
            // The WASI sandbox only preopens the extension work directory, so the override
            // path cannot be inspected from here. Pass it through; a wrong path surfaces as
            // Node's own "Cannot find module" error in Zed's language server status.
            if let Some(entry) = dev_server_entry_from_env(&worktree.shell_env()) {
                println!(
                    "playwright: using development language server from {} ({entry})",
                    super::DEV_SERVER_ENTRY_VAR
                );
                return Ok(entry);
            }

            if let Some(entry) = &self.server_entry {
                if fs::metadata(entry).is_ok() {
                    return Ok(entry.clone());
                }
            }

            zed::set_language_server_installation_status(
                id,
                &LanguageServerInstallationStatus::CheckingForUpdate,
            );
            let installed = zed::npm_package_installed_version(SERVER_PACKAGE)?;
            if version_differs(installed.as_deref(), PINNED_SERVER_VERSION) {
                zed::set_language_server_installation_status(
                    id,
                    &LanguageServerInstallationStatus::Downloading,
                );
                if let Err(error) = zed::npm_install_package(SERVER_PACKAGE, PINNED_SERVER_VERSION)
                {
                    let message = format!(
                        "npm install {SERVER_PACKAGE}@{PINNED_SERVER_VERSION} failed: {error}"
                    );
                    zed::set_language_server_installation_status(
                        id,
                        &LanguageServerInstallationStatus::Failed(message.clone()),
                    );
                    return Err(message);
                }
            }
            zed::set_language_server_installation_status(id, &LanguageServerInstallationStatus::None);

            if !self.checked_latest {
                self.checked_latest = true;
                if let Ok(latest) = zed::npm_package_latest_version(SERVER_PACKAGE) {
                    if latest != PINNED_SERVER_VERSION {
                        println!(
                            "playwright: server {SERVER_PACKAGE}@{latest} is available; this extension pins {PINNED_SERVER_VERSION}"
                        );
                    }
                }
            }

            let workdir = std::env::current_dir()
                .map_err(|e| format!("cannot determine extension work directory: {e}"))?;
            let entry = server_entry(&workdir.to_string_lossy());
            if fs::metadata(&entry).is_err() {
                return Err(format!(
                    "language server entry {entry} is missing after npm install {SERVER_PACKAGE}@{PINNED_SERVER_VERSION}"
                ));
            }
            self.server_entry = Some(entry.clone());
            Ok(entry)
        }
    }

    impl zed::Extension for PlaywrightExtension {
        fn new() -> Self {
            PlaywrightExtension {
                server_entry: None,
                checked_latest: false,
            }
        }

        fn language_server_command(
            &mut self,
            language_server_id: &LanguageServerId,
            worktree: &zed::Worktree,
        ) -> Result<zed::Command> {
            let node = self.node_path(worktree)?;
            let entry = self.resolve_server_entry(language_server_id, worktree)?;
            Ok(zed::Command {
                command: node,
                args: vec![entry, "--stdio".to_string()],
                env: Vec::new(),
            })
        }

        /// Feature 005: `lsp.playwright.settings` from the user's or the project's Zed
        /// settings becomes the server's `workspace/configuration` answer and is pushed
        /// again through `workspace/didChangeConfiguration` whenever it changes.
        fn language_server_workspace_configuration(
            &mut self,
            _language_server_id: &LanguageServerId,
            worktree: &zed::Worktree,
        ) -> Result<Option<zed::serde_json::Value>> {
            let settings = zed::settings::LspSettings::for_worktree("playwright", worktree)?;
            Ok(forward_settings(settings.settings))
        }

        /// Debug locator: offers a JavaScript debug session for `npx playwright test ...`
        /// tasks. Other adapters and other tasks are left to Zed's own locators.
        fn dap_locator_create_scenario(
            &mut self,
            _locator_name: String,
            build_task: TaskTemplate,
            resolved_label: String,
            debug_adapter_name: String,
        ) -> Option<DebugScenario> {
            if debug_adapter_name != JS_ADAPTER {
                return None;
            }
            let config = debug_config(&build_task)?;
            Some(DebugScenario {
                label: resolved_label,
                adapter: debug_adapter_name,
                build: None,
                config: config.to_string(),
                tcp_connection: None,
            })
        }

        /// The scenario above carries no build step, so Zed never calls this.
        fn run_dap_locator(
            &mut self,
            _locator_name: String,
            _build_task: TaskTemplate,
        ) -> Result<zed::DebugRequest> {
            Err("the Playwright debug locator does not use a build step".into())
        }
    }

    zed::register_extension!(PlaywrightExtension);
}
