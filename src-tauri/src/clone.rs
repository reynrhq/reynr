//! Getting a repository from GitHub or another host, to begin a project with it. Git does it with
//! the login the user already has. Reynr neither asks for one nor keeps it, and runs nothing that came.

use crate::checks::kill_tree;
use crate::cli::resolved_path;
use crate::git::{git_command, run_git};
use serde::Serialize;
use std::fs;
use std::io::Read;
use std::path::Path;
use std::process::Stdio;
use std::sync::Mutex;
use tauri::ipc::Channel;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CloneProgress {
    /// "receiving", or "finishing" once everything is here.
    pub phase: &'static str,
    pub percent: u8,
}

enum Running {
    Nothing,
    /// Its process, once there is one.
    Cloning(Option<u32>),
    Stopped,
}
static RUNNING: Mutex<Running> = Mutex::new(Running::Nothing);

/// Only addresses of other computers. "ext::" would run a command, and "-" would be an option.
fn check_address(url: &str) -> Result<(), String> {
    let bad = || Err("reynr:clone-bad-address".to_string());
    if url.is_empty() || url.starts_with('-') || url.contains("::") || url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return bad();
    }
    let (host, path) = if let Some(rest) = url.strip_prefix("https://").or_else(|| url.strip_prefix("ssh://")) {
        rest.split_once('/').unwrap_or((rest, ""))
    } else if let Some((host, path)) = url.split_once(':').filter(|(host, _)| host.contains('@') && !host.contains('/')) {
        (host, path)
    } else {
        return bad();
    };
    let (user, name) = host.rsplit_once('@').unwrap_or(("", host));
    // Git would write a password into the files of the project.
    if user.contains(':') || user.len() >= 20 {
        return Err("reynr:clone-secret-in-address".to_string());
    }
    if name.is_empty() || name.starts_with('-') || path.trim_matches('/').is_empty() { bad() } else { Ok(()) }
}

fn check_name(name: &str) -> Result<(), String> {
    let bad = name.is_empty()
        || name.starts_with(['.', '-', ' '])
        || name.ends_with(['.', ' '])
        || name.chars().any(|c| c.is_control() || "/\\<>:\"|?*".contains(c));
    if bad { Err("reynr:clone-bad-name".to_string()) } else { Ok(()) }
}

fn progress_of(line: &str) -> Option<CloneProgress> {
    let (what, rest) = line.split_once(':')?;
    let phase = match what.trim() {
        "Receiving objects" => "receiving",
        "Resolving deltas" | "Updating files" => "finishing",
        _ => return None,
    };
    Some(CloneProgress { phase, percent: rest.split_once('%')?.0.trim().parse().ok()? })
}

/// Why Git could not get it, as something the user can act on.
fn refusal(said: &str) -> String {
    let has = |words: &[&str]| words.iter().any(|w| said.contains(w));
    if has(&["Host key verification failed"]) {
        return "reynr:clone-unknown-host".to_string();
    }
    if has(&["could not read Username", "could not read Password", "Authentication failed", "Permission denied", "Repository not found", "access rights", "returned error: 403"])
        || said.lines().any(|l| l.starts_with("fatal: repository ") && l.ends_with("not found"))
    {
        return "reynr:clone-no-access".to_string();
    }
    let lines: Vec<&str> = said.lines().filter(|l| !l.trim().is_empty() && !l.starts_with("Cloning into")).collect();
    format!("reynr:clone-failed: {}", lines[lines.len().saturating_sub(3)..].join("\n"))
}

fn set_running(next: Running) {
    *RUNNING.lock().unwrap_or_else(|e| e.into_inner()) = next;
}

fn clone_sync(url: &str, parent: &str, name: &str, protocols: &str, mut report: impl FnMut(CloneProgress)) -> Result<String, String> {
    let parent = Path::new(parent);
    if !parent.is_absolute() || !parent.is_dir() {
        return Err("reynr:not-a-folder".to_string());
    }
    let target = parent.join(name);
    if fs::symlink_metadata(&target).is_ok() {
        return Err("reynr:clone-folder-exists".to_string());
    }
    {
        let mut running = RUNNING.lock().map_err(|e| e.to_string())?;
        if !matches!(*running, Running::Nothing) {
            return Err("reynr:clone-already-running".to_string());
        }
        *running = Running::Cloning(None);
    }
    // Beside its place and not in it: what is unfinished is never taken for the project, and only
    // what was made here is removed.
    let part = parent.join(format!(".{name}.reynr-{}", uuid::Uuid::new_v4().simple()));
    let done = get(url, parent, &part, protocols, &mut report).and_then(|()| put(&part, &target));
    set_running(Running::Nothing);
    if done.is_err() {
        remove(&part);
    }
    done.map(|()| target.to_string_lossy().into_owned())
}

fn get(url: &str, parent: &Path, part: &Path, protocols: &str, report: &mut impl FnMut(CloneProgress)) -> Result<(), String> {
    let mut cmd = git_command(parent);
    cmd.args(["clone", "--progress", "--"])
        .arg(url)
        .arg(part)
        .env("PATH", resolved_path())
        .env("GIT_ALLOW_PROTOCOL", protocols)
        // Nobody could answer a question here. Its words are read below.
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    // ssh asks by itself, and on Windows would wait in a window that is not shown.
    let own_ssh = std::env::var_os("GIT_SSH_COMMAND").is_some()
        || std::env::var_os("GIT_SSH").is_some()
        || run_git(parent, &["config", "--get", "core.sshCommand"]).is_ok_and(|o| o.status.success());
    if !own_ssh {
        cmd.env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes");
    }
    #[cfg(not(target_os = "windows"))]
    {
        use std::os::unix::process::CommandExt;
        // Its own group, so that stopping it also stops what it started.
        cmd.process_group(0);
    }
    let mut child = {
        let mut running = RUNNING.lock().map_err(|e| e.to_string())?;
        if matches!(*running, Running::Stopped) {
            return Err("reynr:clone-stopped".to_string());
        }
        let child = cmd.spawn().map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => "reynr:clone-no-git".to_string(),
            _ => format!("reynr:clone-failed: {e}"),
        })?;
        *running = Running::Cloning(Some(child.id()));
        child
    };
    let mut said = String::new();
    let mut last = None;
    if let Some(mut err) = child.stderr.take() {
        let mut line = Vec::new();
        let mut bytes = [0u8; 4096];
        while let Ok(n @ 1..) = err.read(&mut bytes) {
            for &b in &bytes[..n] {
                if b != b'\r' && b != b'\n' {
                    line.push(b);
                    continue;
                }
                let text = String::from_utf8_lossy(&line).into_owned();
                line.clear();
                match progress_of(&text) {
                    Some(now) if last.as_ref() != Some(&now) => {
                        report(now.clone());
                        last = Some(now);
                    }
                    Some(_) => {}
                    // Git says little besides, and its reason comes last.
                    None if said.len() < 64 * 1024 => said = said + &text + "\n",
                    None => {}
                }
            }
        }
        said.push_str(&String::from_utf8_lossy(&line));
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    let mut running = RUNNING.lock().map_err(|e| e.to_string())?;
    if matches!(*running, Running::Stopped) {
        return Err("reynr:clone-stopped".to_string());
    }
    *running = Running::Cloning(None);
    if status.success() { Ok(()) } else { Err(refusal(&said)) }
}

fn put(part: &Path, target: &Path) -> Result<(), String> {
    // Someone else may have made a folder there meanwhile.
    if fs::symlink_metadata(target).is_ok() {
        return Err("reynr:clone-folder-exists".to_string());
    }
    // On Windows a virus scanner can hold new files for a moment.
    for _ in 0..20 {
        if fs::rename(part, target).is_ok() {
            return Ok(());
        }
        std::thread::sleep(std::time::Duration::from_millis(150));
    }
    fs::rename(part, target).map_err(|e| format!("reynr:clone-failed: {e}"))
}

/// Git's own files are read-only, which Windows does not delete.
fn remove(part: &Path) {
    for _ in 0..10 {
        if !part.exists() || fs::remove_dir_all(part).is_ok() {
            return;
        }
        #[cfg(target_os = "windows")]
        make_writable(part);
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

#[cfg(target_os = "windows")]
fn make_writable(dir: &Path) {
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else { continue };
        if meta.is_dir() {
            make_writable(&path);
        } else if meta.permissions().readonly() {
            let mut open = meta.permissions();
            #[allow(clippy::permissions_set_readonly_false)]
            open.set_readonly(false);
            let _ = fs::set_permissions(&path, open);
        }
    }
}

/// Returns the folder it made.
#[tauri::command]
pub async fn clone_repository(url: String, parent: String, name: String, on_progress: Channel<CloneProgress>) -> Result<String, String> {
    check_address(&url)?;
    check_name(&name)?;
    tauri::async_runtime::spawn_blocking(move || {
        clone_sync(&url, &parent, &name, "https:ssh", |p| {
            let _ = on_progress.send(p);
        })
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

fn stop_sync() {
    let pid = {
        let mut running = RUNNING.lock().unwrap_or_else(|e| e.into_inner());
        match *running {
            Running::Cloning(pid) => {
                *running = Running::Stopped;
                pid
            }
            _ => None,
        }
    };
    if let Some(pid) = pid {
        kill_tree(pid);
    }
}

#[tauri::command]
pub async fn stop_clone() {
    let _ = tauri::async_runtime::spawn_blocking(stop_sync).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_only_addresses_of_other_computers() {
        for good in ["https://github.com/reynrhq/reynr", "https://me@dev.azure.com/a/_git/b", "git@github.com:reynrhq/reynr.git", "ssh://git@host:2222/a/b.git"] {
            assert_eq!(check_address(good), Ok(()), "{good}");
        }
        for bad in ["", "-u", "--upload-pack=x", "ext::sh -c touch% x", "ext::https://a/b", "file:///etc", "/etc", "../a", "http://a.b/c", "https://github.com", "https:///a", "ssh://-oProxyCommand=x/a", "git@-oProxyCommand=x:a", "https://a.b/c d", "https://a.b/c\nd", "C:\\a"] {
            assert!(check_address(bad).is_err(), "{bad}");
        }
        for secret in ["https://me:pw@github.com/a/b", "https://ghp_0123456789abcdefghij@github.com/a/b"] {
            assert_eq!(check_address(secret), Err("reynr:clone-secret-in-address".to_string()));
        }
        assert!(check_name("my-app 2").is_ok() && check_name("한글").is_ok());
        for bad in ["", ".", "..", ".git", "-x", "a/b", "a\\b", "a:b", "a.", "a "] {
            assert!(check_name(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn reads_what_git_says() {
        assert_eq!(progress_of("Receiving objects:  45% (9/20), 1.00 MiB | 2 MiB/s"), Some(CloneProgress { phase: "receiving", percent: 45 }));
        assert_eq!(progress_of("Resolving deltas: 100% (3/3), done."), Some(CloneProgress { phase: "finishing", percent: 100 }));
        assert_eq!(progress_of("remote: Counting objects:  10% (1/10)"), None);
        assert_eq!(refusal("fatal: could not read Username for 'https://github.com': terminal prompts disabled"), "reynr:clone-no-access");
        assert_eq!(refusal("remote: Repository not found.\nfatal: repository 'https://github.com/a/b/' not found"), "reynr:clone-no-access");
        assert_eq!(refusal("git@github.com: Permission denied (publickey)."), "reynr:clone-no-access");
        assert_eq!(refusal("Host key verification failed.\nfatal: Could not read from remote repository.\nPlease make sure you have the correct access rights"), "reynr:clone-unknown-host");
        assert_eq!(refusal("Cloning into 'x'...\nfatal: unable to access 'https://a.b/': Could not resolve host: a.b"), "reynr:clone-failed: fatal: unable to access 'https://a.b/': Could not resolve host: a.b");
    }

    /// One test, because only one is got at a time.
    #[test]
    fn gets_a_repository_and_leaves_nothing_when_it_fails_or_is_stopped() {
        let dir = std::env::temp_dir().join(format!("reynr-clone-{}", uuid::Uuid::new_v4()));
        let from = dir.join("from");
        let into = dir.join("받는 곳");
        fs::create_dir_all(&from).unwrap();
        fs::create_dir_all(&into).unwrap();
        let git = |args: &[&str]| assert!(run_git(&from, args).unwrap().status.success(), "{args:?}");
        git(&["init", "-q", "-b", "main"]);
        fs::write(from.join("파일.txt"), "hello").unwrap();
        git(&["add", "."]);
        git(&["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "first"]);
        let (url, place) = (from.to_string_lossy().into_owned(), into.to_string_lossy().into_owned());
        let left = || fs::read_dir(&into).unwrap().count();

        let made = clone_sync(&url, &place, "app", "file", |_| {}).unwrap();
        assert_eq!(fs::read_to_string(Path::new(&made).join("파일.txt")).unwrap(), "hello");
        assert!(run_git(Path::new(&made), &["status", "--porcelain"]).unwrap().stdout.is_empty());
        assert_eq!(left(), 1);

        fs::create_dir(into.join("mine")).unwrap();
        for taken in ["app", "mine"] {
            assert_eq!(clone_sync(&url, &place, taken, "file", |_| {}), Err("reynr:clone-folder-exists".to_string()));
        }
        assert!(clone_sync(&dir.join("none").to_string_lossy(), &place, "none", "file", |_| {}).is_err());
        // What a real address may use does not open files of this computer.
        assert!(clone_sync(&url, &place, "other", "https:ssh", |_| {}).is_err());
        assert_eq!(left(), 2, "nothing unfinished stays");

        // A server that never answers.
        let silent = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let slow = format!("http://{}/a/b", silent.local_addr().unwrap());
        let waiting = std::thread::spawn({
            let place = place.clone();
            move || clone_sync(&slow, &place, "slow", "http", |_| {})
        });
        let (mut asked, _) = silent.accept().unwrap();
        assert_eq!(clone_sync(&url, &place, "second", "file", |_| {}), Err("reynr:clone-already-running".to_string()));
        stop_sync();
        assert_eq!(waiting.join().unwrap(), Err("reynr:clone-stopped".to_string()));
        let _ = asked.read(&mut [0; 16]);
        assert_eq!(left(), 2, "nothing of a stopped one stays");
        assert!(clone_sync(&url, &place, "again", "file", |_| {}).is_ok(), "the next one starts");
        fs::remove_dir_all(&dir).unwrap();
    }

    /// Needs the network: `REYNR_NET=1 cargo test clone:: -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn gets_a_real_repository() {
        let dir = std::env::temp_dir().join(format!("reynr-clone-net-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let place = dir.to_string_lossy().into_owned();
        let mut seen = Vec::new();
        let made = clone_sync("https://github.com/octocat/Spoon-Knife", &place, "real", "https:ssh", |p| seen.push(p));
        println!("{made:?} {seen:?}");
        assert!(made.is_ok() && !seen.is_empty());
        for url in ["https://github.com/octocat/there-is-no-such-repository", "git@github.com:octocat/there-is-no-such-repository.git"] {
            let no = clone_sync(url, &place, "no", "https:ssh", |_| {});
            println!("{url}: {no:?}");
            assert!(no.is_err());
        }
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_dir_all(&dir).unwrap();
    }
}
