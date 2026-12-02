#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! Desktop shell for Roundstorm.
//!
//! The daemon is the product; this is a window around it. Everything durable —
//! rooms, transcripts, the ledger, memory, logs — lives in the daemon's SQLite
//! store, so the shell stays deliberately thin and replaceable. If Tauri turns
//! out to be the wrong choice, only this file is lost.

use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::Manager;

/// Holds the daemon child so it can be killed when the window closes. Without
/// this, quitting the app leaves an orphaned daemon holding the port and the
/// next launch silently talks to a stale build.
struct Daemon(Mutex<Option<Child>>);

const PORT: &str = "8787";

/// A fresh random token for this launch, as 64 hex characters.
///
/// It is shared with exactly two parties: the daemon, through its environment, and
/// this app's own page, through an initialization script. It is never written to the
/// daemon's log file, which other accounts on the machine may be able to read.
fn make_token() -> String {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).expect("the operating system could not provide random bytes");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn main() {
    let token = make_token();
    // Hex only, so interpolating it into a script cannot break out of the string.
    let page_script = format!("window.__ROUNDSTORM_TOKEN__ = \"{token}\";");

    tauri::Builder::default()
        // Runs in every webview before the page's own scripts, which is what makes
        // the token available to the very first request. The window itself stays
        // defined in tauri.conf.json: rebuilding it in code to use a per-window
        // script would risk the titlebar behaviour that took several rounds to fix.
        .append_invoke_initialization_script(page_script)
        .plugin(tauri_plugin_shell::init())
        .manage(Daemon(Mutex::new(None)))
        .setup(move |app| {
            // In dev the daemon is already running under `npm run dev`; starting
            // a second one would just fight over the port.
            if cfg!(debug_assertions) {
                return Ok(());
            }

            let entry = app
                .path()
                .resolve("dist-server/index.mjs", tauri::path::BaseDirectory::Resource)?;

            // Where to look when the window comes up empty. A GUI app has no
            // terminal, so discarding the daemon's output means a failure to
            // start is completely invisible — which is exactly how this went
            // wrong the first time.
            let log_path = app
                .path()
                .app_log_dir()
                .unwrap_or_else(|_| std::env::temp_dir())
                .join("roundstorm-daemon.log");
            if let Some(dir) = log_path.parent() {
                let _ = std::fs::create_dir_all(dir);
            }

            // The daemon refuses requests from origins it does not recognise, and
            // the packaged page's origin is Tauri's business, not ours: it is
            // `tauri://localhost` on macOS and Linux but `http(s)://tauri.localhost`
            // on Windows. Reading it off the real window means the allowlist is
            // right by construction instead of right by a table in a comment —
            // and getting it wrong ships a blank window.
            let origin = window_origin(app);

            match spawn_daemon(&entry, &log_path, origin.as_deref(), &token) {
                Ok(child) => {
                    app.state::<Daemon>().0.lock().unwrap().replace(child);
                }
                Err(err) => {
                    let _ = std::fs::write(
                        &log_path,
                        format!("Roundstorm could not start its daemon: {err}\n"),
                    );
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Roundstorm")
        .run(|app, event| {
            // Closing the window is not the only way out — Cmd-Q and a Dock quit
            // both bypass WindowEvent::Destroyed. Exit is the one signal that
            // covers every ordinary quit, and leaving the daemon alive means the
            // next launch silently talks to a stale build on a held port.
            if let tauri::RunEvent::Exit = event {
                if let Some(state) = app.try_state::<Daemon>() {
                    if let Some(mut child) = state.0.lock().unwrap().take() {
                        stop_daemon(&mut child);
                    }
                }
            }
        });
}

/// The origin the webview will actually send, read off the main window.
///
/// Built from scheme + host + port by hand on purpose. `Url::origin()` follows
/// the URL spec, which calls a non-special scheme like `tauri:` opaque and
/// serialises it as the literal string "null" — the one value the daemon must
/// never allowlist, since any sandboxed iframe can produce it.
fn window_origin(app: &tauri::App) -> Option<String> {
    let url = app.get_webview_window("main")?.url().ok()?;
    let host = url.host_str()?;
    Some(match url.port() {
        Some(port) => format!("{}://{}:{}", url.scheme(), host, port),
        None => format!("{}://{}", url.scheme(), host),
    })
}

fn spawn_daemon(
    entry: &std::path::Path,
    log_path: &std::path::Path,
    origin: Option<&str>,
    token: &str,
) -> std::io::Result<Child> {
    // A GUI app launched from Finder does not inherit a login shell's PATH, so
    // the usual install locations have to be probed explicitly.
    let node = which_node().ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::NotFound,
            format!("No Node {}.{}+ found. Roundstorm needs Node {}.{} or newer; \
                     set ROUNDSTORM_NODE to point at one.",
                    MIN_NODE.0, MIN_NODE.1, MIN_NODE.0, MIN_NODE.1),
        )
    })?;

    let log = std::fs::File::create(log_path)?;
    let errlog = log.try_clone()?;

    let mut cmd = Command::new(&node);
    quiet(&mut cmd);
    cmd
        // node:sqlite is still flagged experimental and prints a warning on every
        // launch. It is expected, so it should not look like a fault in the log.
        .arg("--disable-warning=ExperimentalWarning")
        .arg(plain_path(entry))
        .env("PORT", PORT)
        // The daemon exits on its own if this process dies without cleaning up
        // — a crash or a force-quit, which no exit handler can catch.
        .env("ROUNDSTORM_PARENT_PID", std::process::id().to_string())
        .env("ROUNDSTORM_ALLOWED_ORIGINS", origin.unwrap_or_default())
        // With this set the daemon refuses /api and /ws without it. See
        // server/src/http/auth.ts for what that does and does not protect against.
        .env("ROUNDSTORM_TOKEN", token)
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(errlog))
        .spawn()
}

/// Minimum Node that can run the daemon, as (major, minor).
///
/// 22.16, and each step below was measured rather than remembered: `node:sqlite`
/// does not exist in 22.12 ("No such built-in module"); it loads from 22.13 but
/// without the standalone `backup()` that `sqlite/node.ts` imports, so 22.13
/// through 22.15 parse the bundle and then die on the import; 22.16.0 is the first
/// with all of it. An older Node failing late and confusingly is much worse than
/// "no suitable Node found". Keep in step with `engines` in package.json.
const MIN_NODE: (u32, u32) = (22, 16);

/// Find a Node that can actually run the daemon.
///
/// Existence is not enough. This machine had nvm versions 8.0.0, 8.6.0, 20 and
/// 22 side by side, and picking whichever the directory listing returned first
/// got Node 8 — which cannot parse ESM, so the daemon died instantly and the app
/// sat there with no window content and no explanation.
///
/// So: gather every candidate, ask each its version, and take the newest that is
/// new enough.
fn which_node() -> Option<std::path::PathBuf> {
    if let Ok(explicit) = std::env::var("ROUNDSTORM_NODE") {
        let p = std::path::PathBuf::from(explicit);
        if p.exists() {
            return Some(p);
        }
    }

    let mut best: Option<((u32, u32), std::path::PathBuf)> = None;
    for candidate in node_candidates() {
        if let Some(version) = node_version(&candidate) {
            if version >= MIN_NODE && best.as_ref().is_none_or(|(v, _)| version > *v) {
                best = Some((version, candidate));
            }
        }
    }
    best.map(|(_, p)| p)
}

/// The Node executable's file name on this platform.
const NODE_EXE: &str = if cfg!(windows) { "node.exe" } else { "node" };

fn node_candidates() -> Vec<std::path::PathBuf> {
    let mut out: Vec<std::path::PathBuf> = Vec::new();
    platform_node_candidates(&mut out);
    // A GUI app launched from Finder does not inherit a login shell's PATH, but
    // check it anyway for the case where it was launched from a terminal. On
    // Windows a GUI app does inherit PATH, so this is the usual hit there.
    // split_paths, not split(':'): Windows separates with ';' and its paths
    // themselves contain ':'.
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path) {
            out.push(dir.join(NODE_EXE));
        }
    }
    out.retain(|p| p.exists());
    out
}

/// Install locations that a GUI launch would not find through PATH.
#[cfg(not(windows))]
fn platform_node_candidates(out: &mut Vec<std::path::PathBuf>) {
    out.extend([
        "/opt/homebrew/bin/node".into(),
        "/usr/local/bin/node".into(),
        "/usr/bin/node".into(),
    ]);
    if let Ok(home) = std::env::var("HOME") {
        for base in [".nvm/versions/node", ".volta/tools/image/node", ".fnm/node-versions"] {
            if let Ok(entries) = std::fs::read_dir(std::path::Path::new(&home).join(base)) {
                for e in entries.flatten() {
                    out.push(e.path().join("bin/node"));
                    // fnm nests one level deeper.
                    out.push(e.path().join("installation/bin/node"));
                }
            }
        }
    }
}

/// Windows install locations: the official installer (and winget), nvm-windows,
/// Volta, fnm and Scoop. Written without a Windows machine to check against, from
/// each tool's documented layout; ROUNDSTORM_NODE overrides all of it.
#[cfg(windows)]
fn platform_node_candidates(out: &mut Vec<std::path::PathBuf>) {
    use std::path::PathBuf;
    let env = |k: &str| std::env::var_os(k).map(PathBuf::from);
    let versions = |dir: PathBuf, sub: &str, out: &mut Vec<PathBuf>| {
        if let Ok(entries) = std::fs::read_dir(dir) {
            for e in entries.flatten() {
                out.push(e.path().join(sub).join("node.exe"));
            }
        }
    };
    for k in ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"] {
        if let Some(p) = env(k) {
            out.push(p.join("nodejs").join("node.exe"));
        }
    }
    // nvm-windows: the active version through its symlink, and every installed one.
    if let Some(p) = env("NVM_SYMLINK") {
        out.push(p.join("node.exe"));
    }
    if let Some(p) = env("NVM_HOME").or_else(|| env("APPDATA").map(|a| a.join("nvm"))) {
        versions(p, "", out);
    }
    if let Some(local) = env("LOCALAPPDATA") {
        versions(local.join("Volta").join("tools").join("image").join("node"), "", out);
    }
    if let Some(appdata) = env("APPDATA") {
        versions(appdata.join("fnm").join("node-versions"), "installation", out);
    }
    if let Some(home) = env("USERPROFILE") {
        out.push(home.join("scoop").join("apps").join("nodejs").join("current").join("node.exe"));
    }
}

/// Keep a child from opening a console window. The app is a GUI-subsystem binary
/// on Windows, so every console program it starts (node, taskkill) would otherwise
/// flash a window of its own.
fn quiet(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = cmd;
}

/// Stop the daemon and everything it started. On Windows killing a process does
/// not touch its children, so the brains (claude, codex, through .cmd shims) would
/// be left running against the user's account; taskkill /T takes the whole tree.
fn stop_daemon(child: &mut Child) {
    #[cfg(windows)]
    {
        let mut tk = Command::new("taskkill");
        quiet(&mut tk);
        let _ = tk.args(["/PID", &child.id().to_string(), "/T", "/F"])
            .stdout(Stdio::null()).stderr(Stdio::null()).status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// Ask a Node binary for its (major, minor). `None` if it will not answer.
fn node_version(path: &std::path::Path) -> Option<(u32, u32)> {
    let mut cmd = Command::new(path);
    quiet(&mut cmd);
    let out = cmd.arg("--version").output().ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut parts = text.trim().trim_start_matches('v').split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    Some((major, minor))
}

/// The entry path as Node can run it.
///
/// On Windows, Tauri resolves resources to verbatim paths (`\\?\C:\...`). Node
/// cannot start a main module from one: resolving it walks the path and dies on
/// `lstat 'C:'` with EISDIR, so the daemon never comes up and the window stays
/// empty. That is what the first run on a Windows runner showed. Everywhere else
/// the path is passed through untouched.
fn plain_path(path: &std::path::Path) -> std::path::PathBuf {
    match path.to_str().and_then(strip_verbatim) {
        Some(plain) => std::path::PathBuf::from(plain),
        None => path.to_path_buf(),
    }
}

/// `\\?\C:\x` → `C:\x`, `\\?\UNC\server\share\x` → `\\server\share\x`. Anything
/// else, including a verbatim path with no drive or share after the prefix, is
/// left alone (None).
fn strip_verbatim(s: &str) -> Option<String> {
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        return Some(format!(r"\\{rest}"));
    }
    let rest = s.strip_prefix(r"\\?\")?;
    let b = rest.as_bytes();
    (b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':').then(|| rest.to_string())
}

#[cfg(test)]
mod tests {
    use super::strip_verbatim;

    #[test]
    fn verbatim_paths_become_ones_node_can_run() {
        assert_eq!(
            strip_verbatim(r"\\?\C:\Users\a\AppData\Local\Roundstorm\dist-server\index.mjs").as_deref(),
            Some(r"C:\Users\a\AppData\Local\Roundstorm\dist-server\index.mjs")
        );
        assert_eq!(strip_verbatim(r"\\?\UNC\srv\share\rs\index.mjs").as_deref(), Some(r"\\srv\share\rs\index.mjs"));
    }

    #[test]
    fn other_paths_are_left_alone() {
        assert_eq!(strip_verbatim(r"C:\Program Files\Roundstorm\index.mjs"), None);
        assert_eq!(strip_verbatim("/Applications/Roundstorm.app/Contents/Resources/dist-server/index.mjs"), None);
        assert_eq!(strip_verbatim(r"\\?\Volume{0b1c}\x"), None);
        assert_eq!(strip_verbatim(r"\\server\share\x"), None);
    }
}
