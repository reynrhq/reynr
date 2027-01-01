//! What the graph can do with branches and commits. Nothing here throws work away: the files are
//! saved first, a commit that others may have is never rewritten, and nothing is pushed by force.

use crate::git::{create_checkpoint_internal, git_command, git_error, nul_fields, push_branch, run_git};
use crate::history::repo_root;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Output;

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum GitAction {
    BranchNew { name: String, at: String, switch: bool },
    /// A branch of this repository, or one of another that gets a branch here.
    Switch { name: String, remote: bool },
    BranchRename { name: String, to: String },
    BranchDelete { name: String },
    Fetch,
    Pull,
    Push,
    /// `target` is a full ref name.
    Merge { target: String },
    Rebase { target: String },
    CherryPick { id: String },
    Revert { id: String },
    Continue,
    Abort,
}

/// Something that stopped at files that both sides changed.
#[derive(Debug, Clone, PartialEq, Hash, Serialize)]
pub struct Doing {
    /// "merge", "rebase", "cherry-pick" or "revert".
    pub kind: &'static str,
    pub conflicts: Vec<String>,
    /// Those that still hold the marks Git wrote into them.
    pub unsolved: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Place {
    /// The full name of the branch, or a commit without one.
    head: String,
    branches: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitUndo {
    before: Place,
    after: Place,
    /// Of a branch that was deleted, or renamed from the first to the second.
    upstream: Option<(String, String)>,
    renamed: Option<(String, String)>,
}

#[derive(Debug, Serialize)]
pub struct ActResult {
    /// It has not ended: these files have to be solved first.
    pub doing: Option<Doing>,
    pub undo: Option<GitUndo>,
}

#[derive(Debug, Default, Serialize)]
pub struct Preview {
    /// Titles of the commits it is about, newest first, and how many there are.
    pub commits: Vec<String>,
    pub count: usize,
    pub files: usize,
    /// Files that both sides changed in the same place.
    pub conflicts: Vec<String>,
    /// Others may have commits that would be rewritten.
    pub pushed: bool,
    /// There are changes that are not committed.
    pub dirty: bool,
}

fn quiet(dir: &Path, args: &[&str]) -> Result<Output, String> {
    git_command(dir)
        .args(["-c", "merge.autoStash=false", "-c", "rebase.autoStash=false"])
        .args(args)
        // Nobody could answer: neither an editor nor a question for a password is shown.
        .env("GIT_EDITOR", "true")
        .env("GIT_SEQUENCE_EDITOR", "true")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|e| format!("Failed to run git: {e}"))
}

/// New branches and commits on the remotes, looked for without being asked. So it stays out of the way:
/// no window asks for a login, nothing is deleted, and what an agent fetched last is not replaced.
pub fn look(project_dir: &Path) -> Result<(), String> {
    let out = git_command(project_dir)
        .args(["-c", "credential.interactive=false", "fetch", "--all", "--no-write-fetch-head", "--no-auto-gc"])
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .env("SSH_ASKPASS_REQUIRE", "never")
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|e| format!("Failed to run git: {e}"))?;
    ran(out)
}

fn text(dir: &Path, args: &[&str]) -> Result<String, String> {
    let out = run_git(dir, args)?;
    if out.status.success() { Ok(String::from_utf8_lossy(&out.stdout).trim().to_string()) } else { Err(git_error(&out)) }
}

fn ran(out: Output) -> Result<(), String> {
    if out.status.success() { Ok(()) } else { Err(git_error(&out)) }
}

/// Where Git keeps its own files, which is elsewhere in a separate worktree.
fn git_paths<const N: usize>(dir: &Path, names: [&str; N]) -> Option<[PathBuf; N]> {
    let mut args = vec!["rev-parse"];
    for name in names {
        args.extend(["--git-path", name]);
    }
    let out = text(dir, &args).ok()?;
    let paths: Vec<PathBuf> = out.lines().map(|l| dir.join(l)).collect();
    paths.try_into().ok()
}

/// The marks alone on their lines, as Git writes them.
fn has_marks(path: &Path) -> bool {
    std::fs::read(path).is_ok_and(|bytes| {
        let text = String::from_utf8_lossy(&bytes);
        text.lines().any(|l| l.starts_with("<<<<<<< ")) && text.lines().any(|l| l.starts_with(">>>>>>> "))
    })
}

pub fn doing(dir: &Path) -> Option<Doing> {
    let [merge, pick, revert, rebase, apply] =
        git_paths(dir, ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"])?;
    // While rebasing the others can be there as well.
    let kind = if rebase.exists() || apply.exists() {
        "rebase"
    } else if merge.exists() {
        "merge"
    } else if pick.exists() {
        "cherry-pick"
    } else if revert.exists() {
        "revert"
    } else {
        return None;
    };
    let root = repo_root(dir)?;
    let out = run_git(&root, &["-c", "diff.autoRefreshIndex=false", "diff", "--name-only", "--diff-filter=U", "-z"]).ok()?;
    let conflicts = nul_fields(&out.stdout);
    let unsolved = conflicts.iter().filter(|p| has_marks(&root.join(p))).cloned().collect();
    Some(Doing { kind, conflicts, unsolved })
}

fn place(dir: &Path) -> Result<Place, String> {
    let list = text(dir, &["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/"])?;
    let branches = list.lines().filter_map(|l| l.split_once(' ')).map(|(a, b)| (a.to_string(), b.to_string())).collect();
    // Git leaves the branch while it rebases, and comes back to it.
    let rebased = git_paths(dir, ["rebase-merge/head-name", "rebase-apply/head-name"])
        .and_then(|paths| paths.iter().find_map(|p| std::fs::read_to_string(p).ok()))
        .map(|s| s.trim().to_string());
    let head = match rebased {
        Some(name) => name,
        None => text(dir, &["symbolic-ref", "-q", "HEAD"]).or_else(|_| text(dir, &["rev-parse", "--verify", "-q", "HEAD"])).unwrap_or_default(),
    };
    Ok(Place { head, branches })
}

fn is_dirty(dir: &Path) -> Result<bool, String> {
    Ok(!text(dir, &["status", "--porcelain", "--untracked-files=no"])?.is_empty())
}

fn commit_of(dir: &Path, name: &str) -> Result<String, String> {
    let known = name.starts_with("refs/heads/") || name.starts_with("refs/remotes/") || name.starts_with("refs/tags/");
    let id = matches!(name.len(), 40 | 64) && name.bytes().all(|b| b.is_ascii_hexdigit());
    if !known && !id {
        return Err("reynr:git-target-gone".to_string());
    }
    text(dir, &["rev-parse", "--verify", "-q", &format!("{name}^{{commit}}")]).map_err(|_| "reynr:git-target-gone".to_string())
}

fn check_name(dir: &Path, name: &str) -> Result<(), String> {
    let fine = !name.starts_with('-') && run_git(dir, &["check-ref-format", "--branch", name])?.status.success();
    if !fine {
        return Err("reynr:branch-name-bad".to_string());
    }
    if run_git(dir, &["show-ref", "--verify", "-q", &format!("refs/heads/{name}")])?.status.success() {
        return Err("reynr:branch-exists".to_string());
    }
    Ok(())
}

fn upstream_of(dir: &Path, branch: &str) -> Option<String> {
    text(dir, &["rev-parse", "--abbrev-ref", &format!("{branch}@{{upstream}}")]).ok().filter(|s| !s.is_empty())
}

fn is_ancestor(dir: &Path, a: &str, b: &str) -> Result<bool, String> {
    Ok(run_git(dir, &["merge-base", "--is-ancestor", a, b])?.status.success())
}

/// Commits that rebasing onto `target` would write anew, and whether any was pushed.
fn rewritten(dir: &Path, target: &str) -> Result<bool, String> {
    let not = format!("^{target}");
    let all = text(dir, &["rev-list", "--count", "HEAD", &not])?;
    let own = text(dir, &["rev-list", "--count", "HEAD", &not, "--not", "--remotes"])?;
    Ok(all != own)
}

fn save(dir: &Path, what: &str) -> Result<(), String> {
    create_checkpoint_internal(dir, &format!("{what} 전 자동 백업")).map(|_| ()).map_err(|e| format!("reynr:git-backup-failed: {e}"))
}

fn needs_clean(dir: &Path) -> Result<(), String> {
    if is_dirty(dir)? { Err("reynr:uncommitted-changes".to_string()) } else { Ok(()) }
}

pub fn act(project_dir: &Path, action: &GitAction) -> Result<ActResult, String> {
    let root = repo_root(project_dir).ok_or("reynr:not-a-git-repo")?;
    let dir = root.as_path();
    let now = doing(dir);
    if now.is_some() && !matches!(action, GitAction::Continue | GitAction::Abort | GitAction::Fetch) {
        return Err("reynr:git-unfinished".to_string());
    }
    let before = place(dir)?;
    let mut upstream = None;
    let mut renamed = None;
    match action {
        GitAction::BranchNew { name, at, switch } => {
            check_name(dir, name)?;
            let at = commit_of(dir, at)?;
            if *switch {
                if is_dirty(dir)? {
                    save(dir, "브랜치 이동")?;
                }
                switched(dir, quiet(dir, &["switch", "--no-track", "-c", name, &at])?)?;
            } else {
                ran(quiet(dir, &["branch", "--no-track", name, &at])?)?;
            }
        }
        GitAction::Switch { name, remote } => {
            commit_of(dir, &format!("refs/{}/{name}", if *remote { "remotes" } else { "heads" }))?;
            if *remote {
                let short = name.split_once('/').map_or(name.as_str(), |(_, short)| short);
                check_name(dir, short)?;
            }
            if is_dirty(dir)? {
                save(dir, "브랜치 이동")?;
            }
            switched(dir, if *remote { quiet(dir, &["switch", "--track", name])? } else { quiet(dir, &["switch", "--no-guess", name])? })?;
        }
        GitAction::BranchRename { name, to } => {
            commit_of(dir, &format!("refs/heads/{name}"))?;
            check_name(dir, to)?;
            ran(quiet(dir, &["branch", "-m", "--", name, to])?)?;
            renamed = Some((name.clone(), to.clone()));
        }
        GitAction::BranchDelete { name } => {
            commit_of(dir, &format!("refs/heads/{name}"))?;
            if before.head == format!("refs/heads/{name}") {
                return Err("reynr:branch-in-use".to_string());
            }
            upstream = upstream_of(dir, name).map(|u| (name.clone(), u));
            // Git itself refuses one that another folder has open. The commits can be brought back.
            ran(quiet(dir, &["branch", "-D", "--", name])?)?;
        }
        GitAction::Fetch => ran(quiet(dir, &["fetch", "--all", "--prune"])?)?,
        GitAction::Push => {
            push_branch(dir).map_err(|e| if e.contains("[rejected]") || e.contains("non-fast-forward") { "reynr:push-behind".to_string() } else { e })?;
        }
        GitAction::Pull => {
            let head = before.head.strip_prefix("refs/heads/").ok_or("reynr:no-upstream")?;
            upstream_of(dir, head).ok_or("reynr:no-upstream")?;
            ran(quiet(dir, &["fetch", "--prune"])?)?;
            let theirs = text(dir, &["rev-parse", "--verify", "-q", "@{upstream}^{commit}"]).map_err(|_| "reynr:no-upstream")?;
            if !is_ancestor(dir, &theirs, "HEAD")? {
                if !is_ancestor(dir, "HEAD", &theirs)? {
                    return Err("reynr:pull-diverged".to_string());
                }
                save(dir, "받기")?;
                ran(quiet(dir, &["merge", "--ff-only", &theirs])?)?;
            }
        }
        GitAction::Merge { target } => {
            let id = commit_of(dir, target)?;
            needs_clean(dir)?;
            if is_ancestor(dir, &id, "HEAD")? {
                return Err("reynr:nothing-to-merge".to_string());
            }
            save(dir, "병합")?;
            settle(dir, quiet(dir, &["merge", "--no-edit", target])?)?;
        }
        GitAction::Rebase { target } => {
            let id = commit_of(dir, target)?;
            if !before.head.starts_with("refs/heads/") {
                return Err("reynr:no-branch".to_string());
            }
            needs_clean(dir)?;
            if is_ancestor(dir, &id, "HEAD")? {
                return Err("reynr:nothing-to-rebase".to_string());
            }
            if rewritten(dir, &id)? {
                return Err("reynr:already-pushed".to_string());
            }
            save(dir, "rebase")?;
            settle(dir, quiet(dir, &["rebase", "--rebase-merges", &id])?)?;
        }
        GitAction::CherryPick { id } | GitAction::Revert { id } => {
            let id = commit_of(dir, id)?;
            if text(dir, &["rev-list", "--parents", "-n1", &id])?.split(' ').count() > 2 {
                return Err("reynr:is-a-merge".to_string());
            }
            needs_clean(dir)?;
            let pick = matches!(action, GitAction::CherryPick { .. });
            save(dir, if pick { "커밋 가져오기" } else { "커밋 되돌리기" })?;
            let out = if pick { quiet(dir, &["cherry-pick", &id])? } else { quiet(dir, &["revert", "--no-edit", &id])? };
            if !out.status.success() && doing(dir).is_none_or(|d| d.conflicts.is_empty()) {
                // Its changes are here already, which Git calls an empty commit.
                let _ = quiet(dir, &[if pick { "cherry-pick" } else { "revert" }, "--abort"]);
                let empty = run_git(dir, &["diff", "--quiet", "HEAD"])?.status.success();
                return Err(if empty { "reynr:nothing-to-apply".to_string() } else { git_error(&out) });
            }
            settle(dir, out)?;
        }
        GitAction::Continue => {
            let now = now.ok_or("reynr:git-nothing-open")?;
            if !now.unsolved.is_empty() {
                return Err(format!("reynr:conflicts-left: {}", now.unsolved.join(", ")));
            }
            for path in &now.conflicts {
                // One that was deleted to solve it has to be taken off the list instead.
                ran(quiet(dir, &["--literal-pathspecs", "add", "-A", "--", path])?)?;
            }
            let out = quiet(dir, &[now.kind, "--continue"])?;
            if !out.status.success() && doing(dir).is_some_and(|d| d.kind == now.kind && d.conflicts.is_empty()) {
                // Nothing was left of this commit after it was solved.
                if now.kind != "merge" && run_git(dir, &["diff", "--quiet", "HEAD"])?.status.success() {
                    settle(dir, quiet(dir, &[now.kind, "--skip"])?)?;
                } else {
                    return Err(git_error(&out));
                }
            } else {
                settle(dir, out)?;
            }
        }
        GitAction::Abort => {
            let now = now.ok_or("reynr:git-nothing-open")?;
            save(dir, "그만두기")?;
            ran(quiet(dir, &[now.kind, "--abort"])?)?;
        }
    }
    let doing = doing(dir);
    let after = place(dir)?;
    let changed = before != after && doing.is_none() && !matches!(action, GitAction::Abort);
    Ok(ActResult { undo: changed.then_some(GitUndo { before, after, upstream, renamed }), doing })
}

/// Git does not switch when that would overwrite changes that are not committed.
fn switched(dir: &Path, out: Output) -> Result<(), String> {
    if !out.status.success() && is_dirty(dir)? {
        return Err("reynr:switch-blocked".to_string());
    }
    ran(out)
}

/// Stopping at files that both sides changed is no error.
fn settle(dir: &Path, out: Output) -> Result<(), String> {
    if out.status.success() || doing(dir).is_some_and(|d| !d.conflicts.is_empty()) { Ok(()) } else { Err(git_error(&out)) }
}

/// Puts the branches back where they were, as long as nothing has moved them since.
pub fn undo(project_dir: &Path, undo: &GitUndo) -> Result<(), String> {
    let root = repo_root(project_dir).ok_or("reynr:not-a-git-repo")?;
    let dir = root.as_path();
    if doing(dir).is_some() {
        return Err("reynr:git-unfinished".to_string());
    }
    if place(dir)? != undo.after {
        return Err("reynr:git-moved-on".to_string());
    }
    if let Some((from, to)) = &undo.renamed {
        return ran(quiet(dir, &["branch", "-m", "--", to, from])?);
    }
    save(dir, "취소")?;
    let (before, after) = (&undo.before, &undo.after);
    if before.head != after.head {
        let args = match before.head.strip_prefix("refs/heads/") {
            Some(name) => vec!["switch", "--no-guess", name],
            None => vec!["switch", "--detach", &before.head],
        };
        ran(quiet(dir, &args)?)?;
    }
    for name in before.branches.keys().chain(after.branches.keys().filter(|n| !before.branches.contains_key(*n))) {
        let (old, new) = (before.branches.get(name), after.branches.get(name));
        if old == new {
            continue;
        }
        match (old, new) {
            // Changes that are not committed stay, or it is not done.
            (Some(old), _) if *name == before.head => ran(quiet(dir, &["reset", "--keep", old])?)?,
            (Some(old), new) => ran(quiet(dir, &["update-ref", name, old, new.map_or("", String::as_str)])?)?,
            (None, Some(new)) => ran(quiet(dir, &["update-ref", "-d", name, new])?)?,
            (None, None) => {}
        }
    }
    if let Some((name, upstream)) = &undo.upstream {
        let _ = quiet(dir, &["branch", &format!("--set-upstream-to={upstream}"), name]);
    }
    Ok(())
}

/// Files that both sides changed in the same place. Empty when this Git can't tell.
fn clashes(dir: &Path, args: &[&str]) -> Vec<String> {
    let Ok(out) = run_git(dir, &[&["merge-tree", "--write-tree", "--name-only", "-z"][..], args].concat()) else { return Vec::new() };
    if out.status.code() != Some(1) {
        return Vec::new();
    }
    // The tree, then the files, then an empty field and what Git says about them.
    let mut files: Vec<String> = out.stdout.split(|b| *b == 0).skip(1).take_while(|f| !f.is_empty()).map(|f| String::from_utf8_lossy(f).into_owned()).collect();
    files.dedup();
    files
}

pub fn preview(project_dir: &Path, action: &GitAction) -> Result<Preview, String> {
    let root = repo_root(project_dir).ok_or("reynr:not-a-git-repo")?;
    let dir = root.as_path();
    let mut seen = Preview { dirty: is_dirty(dir)?, ..Preview::default() };
    let mut list = |range: &[&str]| -> Result<(), String> {
        let titles = text(dir, &[&["log", "--format=%s"][..], range, &["--"]].concat())?;
        seen.count = titles.lines().count();
        seen.commits = titles.lines().take(6).map(str::to_string).collect();
        Ok(())
    };
    match action {
        GitAction::Merge { target } => {
            let id = commit_of(dir, target)?;
            list(&[&id, "^HEAD"])?;
            seen.files = text(dir, &["diff", "--name-only", &format!("HEAD...{id}")])?.lines().count();
            seen.conflicts = clashes(dir, &["HEAD", &id]);
        }
        GitAction::Rebase { target } => {
            let id = commit_of(dir, target)?;
            list(&["HEAD", &format!("^{id}")])?;
            seen.files = text(dir, &["diff", "--name-only", &format!("{id}...HEAD")])?.lines().count();
            seen.conflicts = clashes(dir, &["HEAD", &id]);
            seen.pushed = rewritten(dir, &id)?;
        }
        GitAction::CherryPick { id } | GitAction::Revert { id } => {
            let id = commit_of(dir, id)?;
            list(&["-n1", &id])?;
            seen.files = text(dir, &["diff-tree", "--root", "--no-commit-id", "--name-only", "-r", &id])?.lines().count();
            if let Ok(parent) = text(dir, &["rev-parse", "--verify", "-q", &format!("{id}^")]) {
                let (base, theirs) = if matches!(action, GitAction::CherryPick { .. }) { (&parent, &id) } else { (&id, &parent) };
                seen.conflicts = clashes(dir, &[&format!("--merge-base={base}"), "HEAD", theirs]);
            }
        }
        // Commits that are on no other branch.
        GitAction::BranchDelete { name } => {
            commit_of(dir, &format!("refs/heads/{name}"))?;
            list(&[&format!("refs/heads/{name}"), "--not", &format!("--exclude={name}"), "--branches", "--remotes", "--tags"])?;
        }
        _ => {}
    }
    Ok(seen)
}

async fn off_thread<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn git_look(project_dir: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || look(Path::new(&project_dir))).await.map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn git_act(project_dir: String, action: GitAction) -> Result<ActResult, String> {
    off_thread(move || act(Path::new(&project_dir), &action)).await
}

#[tauri::command]
pub async fn git_act_preview(project_dir: String, action: GitAction) -> Result<Preview, String> {
    off_thread(move || preview(Path::new(&project_dir), &action)).await
}

#[tauri::command]
pub async fn git_act_undo(project_dir: String, undo: GitUndo) -> Result<(), String> {
    off_thread(move || self::undo(Path::new(&project_dir), &undo)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn git(dir: &Path, args: &[&str]) -> String {
        text(dir, args).unwrap()
    }
    fn write(dir: &Path, name: &str, body: &str) {
        fs::write(dir.join(name), body).unwrap();
    }
    fn read(dir: &Path, name: &str) -> String {
        fs::read_to_string(dir.join(name)).unwrap_or_default()
    }
    fn commit(dir: &Path, name: &str, body: &str) -> String {
        write(dir, name, body);
        git(dir, &["add", "-A"]);
        git(dir, &["commit", "-qm", &format!("{name} {}", body.trim())]);
        git(dir, &["rev-parse", "HEAD"])
    }
    fn repo() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("reynr-gitops-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        for args in [&["init", "-q", "-b", "main"][..], &["config", "user.name", "t"], &["config", "user.email", "t@t"], &["config", "core.autocrlf", "false"]] {
            git(&dir, args);
        }
        commit(&dir, "a.txt", "1\n");
        repo_root(&dir).unwrap()
    }
    fn branch(dir: &Path) -> String {
        git(dir, &["branch", "--show-current"])
    }
    /// main and side both went on, in different files or in the same one.
    fn split(dir: &Path, file: &str) {
        git(dir, &["switch", "-qc", "side"]);
        commit(dir, file, "side\n");
        git(dir, &["switch", "-q", "main"]);
        commit(dir, "a.txt", "main\n");
    }
    fn done(dir: &Path, action: GitAction) -> ActResult {
        act(dir, &action).unwrap()
    }
    fn refused(dir: &Path, action: GitAction) -> String {
        act(dir, &action).unwrap_err()
    }
    fn side() -> String {
        "refs/heads/side".to_string()
    }

    #[test]
    fn branches_are_made_renamed_deleted_and_brought_back() {
        let dir = repo();
        let first = git(&dir, &["rev-parse", "HEAD"]);
        write(&dir, "a.txt", "mine\n");
        let new = done(&dir, GitAction::BranchNew { name: "기능/결제".into(), at: first.clone(), switch: true });
        assert_eq!(branch(&dir), "기능/결제");
        assert_eq!(read(&dir, "a.txt"), "mine\n");
        undo(&dir, &new.undo.unwrap()).unwrap();
        assert_eq!((branch(&dir).as_str(), git(&dir, &["branch", "--list"]).as_str()), ("main", "* main"));
        assert_eq!(read(&dir, "a.txt"), "mine\n");
        git(&dir, &["checkout", "-q", "."]);

        split(&dir, "b.txt");
        assert_eq!(refused(&dir, GitAction::BranchNew { name: "side".into(), at: first.clone(), switch: false }), "reynr:branch-exists");
        for bad in ["-f", "a b", "", "a..b"] {
            assert_eq!(refused(&dir, GitAction::BranchNew { name: bad.into(), at: first.clone(), switch: false }), "reynr:branch-name-bad", "{bad}");
        }
        let renamed = done(&dir, GitAction::BranchRename { name: "side".into(), to: "other".into() });
        undo(&dir, &renamed.undo.unwrap()).unwrap();
        assert_eq!(preview(&dir, &GitAction::BranchDelete { name: "side".into() }).unwrap().commits, ["b.txt side"]);
        assert_eq!(refused(&dir, GitAction::BranchDelete { name: "main".into() }), "reynr:branch-in-use");
        let tip = git(&dir, &["rev-parse", "side"]);
        let deleted = done(&dir, GitAction::BranchDelete { name: "side".into() });
        assert!(text(&dir, &["rev-parse", "--verify", "side"]).is_err());
        undo(&dir, &deleted.undo.unwrap()).unwrap();
        assert_eq!(git(&dir, &["rev-parse", "side"]), tip);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn merges_and_takes_it_back_with_the_files() {
        let dir = repo();
        split(&dir, "b.txt");
        let before = git(&dir, &["rev-parse", "HEAD"]);
        let seen = preview(&dir, &GitAction::Merge { target: side() }).unwrap();
        assert_eq!((seen.count, seen.files, seen.conflicts.len(), seen.dirty), (1, 1, 0, false));
        write(&dir, "a.txt", "not yet\n");
        assert_eq!(refused(&dir, GitAction::Merge { target: side() }), "reynr:uncommitted-changes");
        git(&dir, &["checkout", "-q", "."]);
        let merged = done(&dir, GitAction::Merge { target: side() });
        assert!(merged.doing.is_none() && dir.join("b.txt").exists());
        assert_eq!(refused(&dir, GitAction::Merge { target: side() }), "reynr:nothing-to-merge");
        // Work begun since stays when the merge is taken back.
        write(&dir, "a.txt", "later\n");
        let back = merged.undo.unwrap();
        undo(&dir, &back).unwrap();
        assert_eq!((git(&dir, &["rev-parse", "HEAD"]), dir.join("b.txt").exists(), read(&dir, "a.txt")), (before, false, "later\n".to_string()));
        assert_eq!(undo(&dir, &back).unwrap_err(), "reynr:git-moved-on");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_conflict_can_be_solved_or_given_up() {
        let dir = repo();
        split(&dir, "a.txt");
        assert_eq!(preview(&dir, &GitAction::Merge { target: side() }).unwrap().conflicts, ["a.txt"]);
        let before = git(&dir, &["rev-parse", "HEAD"]);
        for (action, kind) in [
            (GitAction::Merge { target: side() }, "merge"),
            (GitAction::Rebase { target: side() }, "rebase"),
            (GitAction::CherryPick { id: git(&dir, &["rev-parse", "side"]) }, "cherry-pick"),
        ] {
            let stopped = done(&dir, action.clone());
            assert!(stopped.undo.is_none());
            assert_eq!(stopped.doing, Some(Doing { kind, conflicts: vec!["a.txt".into()], unsolved: vec!["a.txt".into()] }));
            assert_eq!(refused(&dir, GitAction::Pull), "reynr:git-unfinished");
            assert_eq!(refused(&dir, GitAction::Continue), "reynr:conflicts-left: a.txt");
            assert!(done(&dir, GitAction::Abort).doing.is_none());
            assert_eq!((branch(&dir), git(&dir, &["rev-parse", "HEAD"]), read(&dir, "a.txt")), ("main".into(), before.clone(), "main\n".into()), "{kind}");

            done(&dir, action);
            write(&dir, "a.txt", "both\n");
            assert_eq!(doing(&dir).unwrap().unsolved, Vec::<String>::new());
            let finished = done(&dir, GitAction::Continue);
            assert!(finished.doing.is_none(), "{kind}");
            assert_eq!((branch(&dir).as_str(), read(&dir, "a.txt").as_str()), ("main", "both\n"));
            undo(&dir, &finished.undo.unwrap()).unwrap();
            assert_eq!((branch(&dir), git(&dir, &["rev-parse", "HEAD"]), read(&dir, "a.txt")), ("main".into(), before.clone(), "main\n".into()), "{kind}");
        }
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn picks_and_reverts_one_commit() {
        let dir = repo();
        split(&dir, "b.txt");
        let id = git(&dir, &["rev-parse", "side"]);
        done(&dir, GitAction::CherryPick { id: id.clone() });
        assert_eq!(read(&dir, "b.txt"), "side\n");
        assert_eq!(refused(&dir, GitAction::CherryPick { id }), "reynr:nothing-to-apply");
        assert!(doing(&dir).is_none());
        let own = git(&dir, &["rev-parse", "HEAD"]);
        done(&dir, GitAction::Revert { id: own });
        assert!(!dir.join("b.txt").exists());
        git(&dir, &["merge", "-q", "--no-edit", "-s", "ours", "side"]);
        assert_eq!(refused(&dir, GitAction::Revert { id: git(&dir, &["rev-parse", "HEAD"]) }), "reynr:is-a-merge");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn never_rewrites_or_overwrites_what_was_pushed() {
        let dir = repo();
        let remote = dir.with_extension("git");
        git(&dir, &["init", "-q", "--bare", &remote.to_string_lossy()]);
        git(&dir, &["remote", "add", "origin", &remote.to_string_lossy()]);
        assert_eq!(refused(&dir, GitAction::Pull), "reynr:no-upstream");
        done(&dir, GitAction::Push);
        assert_eq!(upstream_of(&dir, "main").as_deref(), Some("origin/main"));
        split(&dir, "b.txt");
        let rebased = done(&dir, GitAction::Rebase { target: side() });
        assert_eq!(git(&dir, &["log", "--format=%s", "-2"]), "a.txt main\nb.txt side");
        undo(&dir, &rebased.undo.unwrap()).unwrap();
        done(&dir, GitAction::Push);
        assert!(preview(&dir, &GitAction::Rebase { target: side() }).unwrap().pushed);
        assert_eq!(refused(&dir, GitAction::Rebase { target: side() }), "reynr:already-pushed");

        // Someone else pushes.
        let other = dir.with_extension("other");
        git(&dir, &["clone", "-q", "-b", "main", &remote.to_string_lossy(), &other.to_string_lossy()]);
        for (k, v) in [("user.name", "o"), ("user.email", "o@o"), ("core.autocrlf", "false")] {
            git(&other, &["config", k, v]);
        }
        commit(&other, "c.txt", "theirs\n");
        git(&other, &["push", "-q"]);
        let pulled = done(&dir, GitAction::Pull);
        assert!(pulled.undo.is_some() && read(&dir, "c.txt") == "theirs\n");
        assert!(done(&dir, GitAction::Pull).undo.is_none());
        commit(&other, "c.txt", "again\n");
        git(&other, &["push", "-q"]);
        commit(&dir, "d.txt", "mine\n");
        assert_eq!(refused(&dir, GitAction::Push), "reynr:push-behind");
        assert_eq!(refused(&dir, GitAction::Pull), "reynr:pull-diverged");
        // Changes that are not committed are never overwritten by going to another branch.
        write(&dir, "b.txt", "mine\n");
        git(&dir, &["add", "b.txt"]);
        assert_eq!(refused(&dir, GitAction::Switch { name: "side".into(), remote: false }), "reynr:switch-blocked");
        assert_eq!((branch(&dir).as_str(), read(&dir, "b.txt").as_str()), ("main", "mine\n"));
        git(&dir, &["rm", "-q", "--cached", "b.txt"]);
        fs::remove_file(dir.join("b.txt")).unwrap();
        // Their branch gets one here.
        git(&other, &["switch", "-qc", "theirs"]);
        git(&other, &["push", "-q", "-u", "origin", "theirs"]);
        let known = |dir: &Path| git(dir, &["for-each-ref", "--format=%(refname:short)", "refs/remotes/"]);
        assert!(!known(&dir).contains("origin/theirs"));
        look(&dir).unwrap();
        assert!(known(&dir).contains("origin/theirs"));
        done(&dir, GitAction::Fetch);
        done(&dir, GitAction::Switch { name: "origin/theirs".into(), remote: true });
        assert_eq!((branch(&dir).as_str(), upstream_of(&dir, "theirs").as_deref()), ("theirs", Some("origin/theirs")));
        for d in [&dir, &remote, &other] {
            fs::remove_dir_all(d).unwrap();
        }
    }
}
