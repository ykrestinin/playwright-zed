//! Debug locator: turns `npx playwright test ...` tasks into debug sessions.
//!
//! Zed asks every locator about every task that applies to the current buffer. For
//! Playwright test tasks this returns a launch configuration for Zed's built-in JavaScript
//! debugger (vscode-js-debug). The debugger runs the same command and auto-attaches to the
//! Node processes Playwright starts, so breakpoints in `.spec.ts` files are hit.
//!
//! A task with `--headed` also gets `PWDEBUG=console`: while the test is paused on a
//! breakpoint, the browser's DevTools console has Playwright's `playwright` object
//! (`playwright.$`, `playwright.inspect`, `playwright.generateLocator($0)`, `getByRole` and
//! the other locator methods) for trying out locators against the live page.
//!
//! `npm`, `pnpm` and `yarn` tasks are left to Zed's built-in Node locator.

use zed_extension_api::{serde_json, TaskTemplate};

/// Name of Zed's built-in JavaScript debug adapter.
pub const JS_ADAPTER: &str = "JavaScript";

/// Arguments that make no sense under a debugger: they open their own UIs.
const UNSUPPORTED_ARGS: &[&str] = &["--ui", "--debug"];

/// Added for a debug run unless the task sets them: one worker so breakpoints hit
/// predictably, no test timeout so a test is not killed while paused.
const DEBUG_ARGS: &[(&str, &[&str])] = &[
    ("--workers=1", &["--workers", "-j"]),
    ("--timeout=0", &["--timeout"]),
];

/// Returns true for `npx playwright test ...`.
pub fn is_playwright_test(command: &str, args: &[String]) -> bool {
    let program = command.rsplit('/').next().unwrap_or(command);
    if program != "npx" {
        return false;
    }
    let rest: Vec<&str> = args
        .iter()
        .map(String::as_str)
        .skip_while(|a| a.starts_with('-')) // e.g. `npx --yes playwright test`
        .collect();
    rest.first() == Some(&"playwright") && rest.get(1) == Some(&"test")
}

fn has_flag(args: &[String], names: &[&str]) -> bool {
    args.iter().any(|a| {
        names
            .iter()
            .any(|name| a == name || a.starts_with(&format!("{name}=")) || (name.len() == 2 && a.starts_with(name) && a.len() > 2))
    })
}

/// Builds the vscode-js-debug launch configuration for a Playwright test task, or `None`
/// when the task is not one we can debug.
pub fn debug_config(task: &TaskTemplate) -> Option<serde_json::Value> {
    if !is_playwright_test(&task.command, &task.args) {
        return None;
    }
    if task.args.iter().any(|a| UNSUPPORTED_ARGS.contains(&a.as_str())) {
        return None;
    }

    let mut runtime_args = task.args.clone();
    for (arg, names) in DEBUG_ARGS {
        if !has_flag(&runtime_args, names) {
            runtime_args.push((*arg).to_string());
        }
    }

    let mut env: serde_json::Map<String, serde_json::Value> = task
        .env
        .iter()
        .map(|(k, v)| (k.clone(), serde_json::Value::String(v.clone())))
        .collect();
    if has_flag(&task.args, &["--headed"]) && !env.contains_key("PWDEBUG") {
        env.insert("PWDEBUG".into(), serde_json::Value::String("console".into()));
    }

    let mut config = serde_json::json!({
        "type": "pwa-node",
        "request": "launch",
        "runtimeExecutable": task.command,
        "runtimeArgs": runtime_args,
        "env": env,
        "console": "integratedTerminal",
        "autoAttachChildProcesses": true,
        "skipFiles": ["<node_internals>/**", "**/node_modules/playwright*/**"],
    });
    if let Some(cwd) = &task.cwd {
        config["cwd"] = serde_json::Value::String(cwd.clone());
    }
    Some(config)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn task(command: &str, args: &[&str]) -> TaskTemplate {
        TaskTemplate {
            label: "t".into(),
            command: command.into(),
            args: args.iter().map(|s| s.to_string()).collect(),
            env: vec![("FOO".into(), "bar".into())],
            cwd: Some("$ZED_WORKTREE_ROOT".into()),
        }
    }

    fn args_of(cfg: &serde_json::Value) -> Vec<String> {
        serde_json::from_value(cfg["runtimeArgs"].clone()).unwrap()
    }

    const LINE: &str = "$ZED_FILE:$ZED_ROW";

    #[test]
    fn builds_launch_config() {
        let cfg = debug_config(&task("npx", &["playwright", "test", LINE])).unwrap();
        assert_eq!(cfg["type"], "pwa-node");
        assert_eq!(cfg["runtimeExecutable"], "npx");
        assert_eq!(args_of(&cfg), ["playwright", "test", LINE, "--workers=1", "--timeout=0"]);
        assert_eq!(cfg["cwd"], "$ZED_WORKTREE_ROOT");
        assert_eq!(cfg["env"]["FOO"], "bar");
        assert!(cfg["env"].get("PWDEBUG").is_none());
        assert_eq!(cfg["autoAttachChildProcesses"], true);
    }

    #[test]
    fn recognises_npx_playwright_test() {
        assert!(debug_config(&task("npx", &["playwright", "test", "a.spec.ts:3"])).is_some());
        assert!(debug_config(&task("npx", &["--yes", "playwright", "test"])).is_some());
        assert!(debug_config(&task("/opt/homebrew/bin/npx", &["playwright", "test"])).is_some());
    }

    #[test]
    fn ignores_other_tasks() {
        assert!(debug_config(&task("npx", &["playwright", "codegen"])).is_none());
        assert!(debug_config(&task("npx", &["playwright", "show-report"])).is_none());
        assert!(debug_config(&task("sh", &["script.sh", "playwright", "test"])).is_none());
        assert!(debug_config(&task("npx", &["vitest", "run"])).is_none());
        assert!(debug_config(&task("cargo", &["test"])).is_none());
    }

    #[test]
    fn skips_ui_and_inspector_modes() {
        assert!(debug_config(&task("npx", &["playwright", "test", "--ui"])).is_none());
        assert!(debug_config(&task("npx", &["playwright", "test", LINE, "--debug"])).is_none());
    }

    #[test]
    fn keeps_user_workers_and_timeout_in_every_form() {
        for given in [
            vec!["--workers=4"],
            vec!["--workers", "4"],
            vec!["-j", "4"],
            vec!["-j4"],
        ] {
            let mut args = vec!["playwright", "test"];
            args.extend(given);
            let cfg = debug_config(&task("npx", &args)).unwrap();
            assert!(!args_of(&cfg).contains(&"--workers=1".to_string()), "{args:?}");
        }
        let cfg = debug_config(&task("npx", &["playwright", "test", "--timeout", "5000"])).unwrap();
        assert!(!args_of(&cfg).contains(&"--timeout=0".to_string()));
    }

    #[test]
    fn headed_runs_get_the_console_api() {
        let cfg = debug_config(&task("npx", &["playwright", "test", LINE, "--headed"])).unwrap();
        assert_eq!(cfg["env"]["PWDEBUG"], "console");
        assert_eq!(cfg["env"]["FOO"], "bar");
    }

    #[test]
    fn user_pwdebug_wins() {
        let mut t = task("npx", &["playwright", "test", "--headed"]);
        t.env.push(("PWDEBUG".into(), "0".into()));
        let cfg = debug_config(&t).unwrap();
        assert_eq!(cfg["env"]["PWDEBUG"], "0");
    }
}
