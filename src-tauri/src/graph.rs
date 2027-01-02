//! The commits of a project together with what agents did in between. A record of an agent's work is
//! matched to the commit it went into by the contents of its files, never by its time or its name.

use crate::git::{git_list_records, is_git_repo, nul_fields, run_git, run_git_with_input, GitCheckpoint};
use crate::gitops::{doing, Doing};
use crate::history::{repo_root, TurnInfo, OPEN_REF_PREFIX};
use serde::Serialize;
use std::collections::hash_map::DefaultHasher;
use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::path::Path;

const MAX_COMMITS: usize = 2000;
/// More branches than that say nothing in a picture, and would not fit a command line.
const MAX_BRANCHES: usize = 200;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct GraphRef {
    pub name: String,
    /// "branch", "remote" or "tag".
    pub kind: &'static str,
}

#[derive(Debug, Clone, Serialize)]
pub struct CommitTurn {
    pub ref_name: String,
    /// The commit holds the files of this task and no others.
    pub whole: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct GraphCommit {
    pub id: String,
    pub parents: Vec<String>,
    pub time: i64,
    pub title: String,
    pub author: String,
    /// Made with the name that is set in this repository.
    pub mine: bool,
    pub refs: Vec<GraphRef>,
    /// Tasks whose changes are in it, newest first.
    pub turns: Vec<CommitTurn>,
}

#[derive(Debug, Clone, Serialize)]
pub struct GraphRecord {
    #[serde(flatten)]
    pub entry: GitCheckpoint,
    /// The commit the folder was at. Empty when an older version made the record.
    pub head: String,
    /// All it changed is in commits by now.
    pub committed: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct GraphFolder {
    pub root: String,
    pub head: String,
    pub branch: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Graph {
    /// Stays the same as long as nothing in it changes.
    pub key: String,
    /// The folder that is looked at.
    pub root: String,
    pub commits: Vec<GraphCommit>,
    /// There are older commits.
    pub more: bool,
    pub folders: Vec<GraphFolder>,
    pub records: Vec<GraphRecord>,
    /// Work that goes on now, or was cut off.
    pub running: Vec<TurnInfo>,
    /// A merge or the like that stopped at conflicts.
    pub doing: Option<Doing>,
    pub sync: Sync,
}

/// How the branch stands to the one it is pushed to, as of the last fetch.
#[derive(Debug, Clone, Default, Serialize)]
pub struct Sync {
    /// There is somewhere to push to.
    pub remote: bool,
    pub upstream: Option<String>,
    pub ahead: usize,
    pub behind: usize,
}

fn sync(dir: &Path) -> Sync {
    let remote = text(dir, &["remote"]).is_ok_and(|r| !r.trim().is_empty());
    let upstream = text(dir, &["rev-parse", "--abbrev-ref", "@{upstream}"]).ok().map(|u| u.trim().to_string());
    let counts = upstream.as_ref().and_then(|_| text(dir, &["rev-list", "--left-right", "--count", "HEAD...@{upstream}"]).ok());
    let mut counts = counts.iter().flat_map(|c| c.split_whitespace()).map(|n| n.parse().unwrap_or(0));
    Sync { remote, upstream, ahead: counts.next().unwrap_or(0), behind: counts.next().unwrap_or(0) }
}

fn text(dir: &Path, args: &[&str]) -> Result<String, String> {
    let out = run_git(dir, args)?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

/// The repository's own folder and the separate ones of its tasks.
fn folders(list: &str) -> Vec<GraphFolder> {
    list.split("\n\n")
        .filter_map(|block| {
            let of = |key: &str| block.lines().find_map(|l| l.strip_prefix(key)).map(str::to_string);
            Some(GraphFolder {
                root: of("worktree ")?,
                head: of("HEAD ").filter(|h| h.bytes().any(|b| b != b'0')).unwrap_or_default(),
                branch: of("branch refs/heads/"),
            })
        })
        .collect()
}

/// Path, blob before and blob after, for every commit asked about. Merges have none of their own.
type Changes = HashMap<String, HashMap<String, (String, String)>>;

fn changes_of(dir: &Path, commits: &[&str]) -> Result<Changes, String> {
    let args = ["diff-tree", "--stdin", "-r", "--root", "--raw", "--no-abbrev", "--no-renames", "-z"];
    let out = run_git_with_input(dir, &args, &(commits.join("\n") + "\n"))?;
    let mut all = Changes::new();
    let mut at = String::new();
    let mut fields = nul_fields(&out.stdout).into_iter();
    while let Some(field) = fields.next() {
        // ":100644 100644 <before> <after> M", and then the path.
        let Some(entry) = field.strip_prefix(':') else {
            at = field.trim().to_string();
            continue;
        };
        let parts: Vec<&str> = entry.split(' ').collect();
        let (Some(path), [_, _, before, after, _]) = (fields.next(), &parts[..]) else { break };
        all.entry(at.clone()).or_default().insert(path, (before.to_string(), after.to_string()));
    }
    Ok(all)
}

/// Follows every file of a commit back through the tasks: the last one left it as it was committed,
/// the one before left it as that one found it, and so on, up to where the commit began.
fn match_turns(commits: &mut [GraphCommit], records: &mut [GraphRecord], changes: &Changes) {
    let mut found: HashMap<usize, HashSet<&str>> = HashMap::new();
    let mut newest: Vec<usize> = (0..records.len()).filter(|&i| records[i].entry.turn.is_some()).collect();
    newest.sort_by_key(|&i| std::cmp::Reverse(records[i].entry.turn.as_ref().map_or(0, |t| t.ended_ms)));
    for commit in commits.iter_mut() {
        let Some(files) = changes.get(&commit.id) else { continue };
        let mut hits: Vec<usize> = Vec::new();
        for (path, (from, to)) in files {
            let mut wanted = to;
            for &i in &newest {
                // An agent may commit before it is done, but not before it began.
                let began = records[i].entry.turn.as_ref().map_or(0, |t| (t.started_ms / 1000) as i64);
                if began > commit.time {
                    continue;
                }
                let Some((before, after)) = changes.get(&records[i].entry.commit).and_then(|c| c.get(path)) else { continue };
                if after != wanted {
                    continue;
                }
                found.entry(i).or_default().insert(path);
                if !hits.contains(&i) {
                    hits.push(i);
                }
                wanted = before;
                if wanted == from {
                    break;
                }
            }
        }
        hits.sort_by_key(|i| newest.iter().position(|n| n == i));
        commit.turns = hits
            .into_iter()
            .map(|i| CommitTurn {
                ref_name: records[i].entry.ref_name.clone(),
                whole: changes.get(&records[i].entry.commit).is_some_and(|c| c.len() == files.len() && files.iter().all(|(p, f)| c.get(p) == Some(f))),
            })
            .collect();
    }
    for (i, paths) in found {
        records[i].committed = changes.get(&records[i].entry.commit).is_some_and(|c| c.len() == paths.len());
    }
}

/// None when it is still the one with the key `known`.
fn read(project_dir: &str, limit: usize, known: Option<&str>) -> Result<Option<Graph>, String> {
    let dir = Path::new(project_dir);
    if !dir.is_dir() || !is_git_repo(dir) {
        return Err("reynr:not-a-git-repo".to_string());
    }
    let limit = limit.clamp(1, MAX_COMMITS);
    let refs = text(dir, &["for-each-ref", "--sort=-committerdate", "--format=%(refname)%1f%(objectname)%1f%(*objectname)%1f%(upstream)"])?;
    let list = text(dir, &["worktree", "list", "--porcelain"])?;
    let doing = doing(dir);
    let mut hasher = DefaultHasher::new();
    (&refs, &list, limit, &doing).hash(&mut hasher);
    let key = format!("{:x}", hasher.finish());
    if known == Some(key.as_str()) {
        return Ok(None);
    }

    let folders = folders(&list);
    let mut tips: Vec<String> = folders.iter().map(|f| f.head.clone()).filter(|h| !h.is_empty()).collect();
    let mut named: HashMap<String, Vec<GraphRef>> = HashMap::new();
    let mut branches = 0;
    for line in refs.lines() {
        let parts: Vec<&str> = line.split('\u{1f}').collect();
        let [name, id, peeled, upstream] = parts[..] else { continue };
        let (kind, short) = if let Some(short) = name.strip_prefix("refs/heads/") {
            branches += 1;
            if branches <= MAX_BRANCHES {
                tips.push(id.to_string());
                // What others pushed is worth seeing where this repository follows it.
                if !upstream.is_empty() {
                    tips.extend(refs.lines().find_map(|l| l.strip_prefix(upstream)?.strip_prefix('\u{1f}')?.split('\u{1f}').next()).map(str::to_string));
                }
            }
            ("branch", short)
        } else if let Some(short) = name.strip_prefix("refs/remotes/").filter(|s| !s.ends_with("/HEAD")) {
            ("remote", short)
        } else if let Some(short) = name.strip_prefix("refs/tags/") {
            ("tag", short)
        } else {
            continue;
        };
        let at = if peeled.is_empty() { id } else { peeled };
        named.entry(at.to_string()).or_default().push(GraphRef { name: short.to_string(), kind });
    }
    tips.sort();
    tips.dedup();

    let me = text(dir, &["config", "user.email"]).unwrap_or_default().trim().to_string();
    let count = format!("-n{}", limit + 1);
    let mut commits: Vec<GraphCommit> = Vec::new();
    if !tips.is_empty() {
        let mut args = vec!["log", &count, "--format=%H%x1f%P%x1f%ct%x1f%an%x1f%ae%x1f%s%x1e"];
        args.extend(tips.iter().map(String::as_str));
        args.push("--");
        for record in text(dir, &args)?.split('\u{1e}') {
            let parts: Vec<&str> = record.trim_start_matches('\n').splitn(6, '\u{1f}').collect();
            let [id, parents, time, author, email, title] = parts[..] else { continue };
            commits.push(GraphCommit {
                id: id.to_string(),
                parents: parents.split_whitespace().map(str::to_string).collect(),
                time: time.parse().unwrap_or(0),
                title: title.to_string(),
                author: author.to_string(),
                mine: !me.is_empty() && email == me,
                refs: named.remove(id).unwrap_or_default(),
                turns: Vec::new(),
            });
        }
    }
    let more = commits.len() > limit;
    commits.truncate(limit);

    let mut records: Vec<GraphRecord> = git_list_records(dir)?
        .into_iter()
        .map(|(entry, parent)| {
            let head = entry.turn.as_ref().map_or(parent, |t| t.head.clone());
            GraphRecord { entry, head, committed: false }
        })
        .collect();
    let first = records.iter().filter_map(|r| r.entry.turn.as_ref()).map(|t| (t.started_ms / 1000) as i64).min();
    if let Some(first) = first {
        let ids: Vec<&str> = commits
            .iter()
            .filter(|c| c.time >= first)
            .map(|c| c.id.as_str())
            .chain(records.iter().filter(|r| r.entry.turn.is_some()).map(|r| r.entry.commit.as_str()))
            .collect();
        let changes = changes_of(dir, &ids)?;
        match_turns(&mut commits, &mut records, &changes);
    }

    let running = text(dir, &["for-each-ref", "--format=%(body)%1e", OPEN_REF_PREFIX])?
        .split('\u{1e}')
        .filter_map(|body| serde_json::from_str::<TurnInfo>(body.trim()).ok())
        .collect();
    let root = repo_root(dir).map(|r| r.to_string_lossy().into_owned()).unwrap_or_default();
    Ok(Some(Graph { key, root, commits, more, folders, records, running, doing, sync: sync(dir) }))
}

#[derive(Debug, Clone, Serialize)]
pub struct Branch {
    pub name: String,
    /// "branch" or "remote".
    pub kind: &'static str,
    pub id: String,
    /// Everything in it is in the branch in use too.
    pub mine: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Branches {
    pub root: String,
    /// Empty before the first commit.
    pub head: String,
    pub folders: Vec<GraphFolder>,
    /// Latest commit first.
    pub branches: Vec<Branch>,
    pub doing: Option<Doing>,
    pub sync: Sync,
}

/// Every branch, also those whose commits are too old for the graph.
fn branches(project_dir: &str) -> Result<Branches, String> {
    let dir = Path::new(project_dir);
    if !dir.is_dir() || !is_git_repo(dir) {
        return Err("reynr:not-a-git-repo".to_string());
    }
    let head = text(dir, &["rev-parse", "--verify", "-q", "HEAD"]).map(|h| h.trim().to_string()).unwrap_or_default();
    let merged = if head.is_empty() { String::new() } else { text(dir, &["for-each-ref", "--merged", "HEAD", "--format=%(refname)", "refs/heads/", "refs/remotes/"])? };
    let merged: HashSet<&str> = merged.lines().collect();
    let list = text(dir, &["for-each-ref", "--sort=-committerdate", "--format=%(refname)%1f%(objectname)%1f%(symref)", "refs/heads/", "refs/remotes/"])?;
    let branches = list
        .lines()
        .filter_map(|line| {
            let parts: Vec<&str> = line.split('\u{1f}').collect();
            // A name that only stands for another, such as origin/HEAD, is left out.
            let [name, id, ""] = parts[..] else { return None };
            let (kind, short) = match name.strip_prefix("refs/heads/") {
                Some(short) => ("branch", short),
                None => ("remote", name.strip_prefix("refs/remotes/")?),
            };
            Some(Branch { name: short.to_string(), kind, id: id.to_string(), mine: merged.contains(name) })
        })
        .collect();
    let root = repo_root(dir).map(|r| r.to_string_lossy().into_owned()).unwrap_or_default();
    Ok(Branches { root, head, folders: folders(&text(dir, &["worktree", "list", "--porcelain"])?), branches, doing: doing(dir), sync: sync(dir) })
}

#[tauri::command]
pub async fn git_branches(project_dir: String) -> Result<Branches, String> {
    tauri::async_runtime::spawn_blocking(move || branches(&project_dir)).await.map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn git_graph(project_dir: String, limit: usize, known: Option<String>) -> Result<Option<Graph>, String> {
    tauri::async_runtime::spawn_blocking(move || read(&project_dir, limit, known.as_deref()))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::history::{begin, finish};
    use std::fs;
    use std::path::PathBuf;

    fn git(dir: &Path, args: &[&str]) -> String {
        text(dir, args).unwrap().trim().to_string()
    }

    fn repo() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("reynr-graph-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        for args in [&["init", "-q", "-b", "main"][..], &["config", "user.name", "t"], &["config", "user.email", "t@t"], &["config", "core.autocrlf", "false"]] {
            git(&dir, args);
        }
        for name in ["a.txt", "b.txt", "c.txt"] {
            fs::write(dir.join(name), "1\n").unwrap();
        }
        commit(&dir, "first");
        repo_root(&dir).unwrap()
    }

    fn commit(dir: &Path, title: &str) {
        git(dir, &["add", "-A"]);
        git(dir, &["commit", "-qm", title]);
    }

    fn turn(dir: &Path, name: &str, work: impl FnOnce()) -> String {
        let info = TurnInfo { kind: "turn".into(), command: Some(name.into()), started_ms: crate::history::now_ms(), ..TurnInfo::default() };
        begin(dir, name, &info).unwrap();
        work();
        finish(dir, name, info).unwrap().unwrap()
    }

    fn write(dir: &Path, name: &str, text: &str) {
        fs::write(dir.join(name), text).unwrap();
    }

    fn graph(dir: &Path) -> Graph {
        read(&dir.to_string_lossy(), 50, None).unwrap().unwrap()
    }

    fn turns(g: &Graph, title: &str) -> Vec<String> {
        g.commits.iter().find(|c| c.title == title).unwrap().turns.iter().map(|t| t.ref_name.clone()).collect()
    }

    #[test]
    fn a_commit_knows_the_tasks_whose_contents_it_holds() {
        let dir = repo();
        // Two tasks change the same file one after the other, and a third one another file.
        let one = turn(&dir, "one", || write(&dir, "a.txt", "2\n"));
        let two = turn(&dir, "two", || write(&dir, "a.txt", "3\n"));
        let left = turn(&dir, "left", || write(&dir, "b.txt", "9\n"));
        git(&dir, &["add", "a.txt"]);
        git(&dir, &["commit", "-qm", "both"]);
        let g = graph(&dir);
        assert_eq!(turns(&g, "both"), [two.clone(), one.clone()]);
        assert!(turns(&g, "first").is_empty());
        let committed = |r: &str| g.records.iter().find(|x| x.entry.ref_name == r).unwrap().committed;
        assert!(committed(&one) && committed(&two) && !committed(&left));
        // The file as the user changed it is nobody's.
        write(&dir, "b.txt", "10\n");
        commit(&dir, "by hand");
        assert!(turns(&graph(&dir), "by hand").is_empty());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_task_that_commits_itself_is_known_too() {
        let dir = repo();
        let own = turn(&dir, "own", || {
            write(&dir, "c.txt", "5\n");
            commit(&dir, "own work");
        });
        let g = graph(&dir);
        assert_eq!(turns(&g, "own work"), [own]);
        assert!(g.commits[0].turns[0].whole);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn names_branches_folders_and_what_goes_on() {
        let dir = repo();
        git(&dir, &["tag", "-a", "v1", "-m", "v1"]);
        git(&dir, &["branch", "이름"]);
        let other = dir.with_extension("other");
        git(&dir, &["worktree", "add", "-q", "-b", "side", &other.to_string_lossy()]);
        write(&other, "a.txt", "side\n");
        commit(&other, "on the side");
        begin(&dir, "busy", &TurnInfo { session: "s1".into(), ..TurnInfo::default() }).unwrap();
        let g = graph(&dir);
        assert_eq!(g.folders.len(), 2);
        assert_eq!(g.folders.iter().find(|f| f.root == g.root).unwrap().branch.as_deref(), Some("main"));
        let first = g.commits.iter().find(|c| c.title == "first").unwrap();
        let mut names: Vec<_> = first.refs.iter().map(|r| (r.kind, r.name.as_str())).collect();
        names.sort();
        assert_eq!(names, [("branch", "main"), ("branch", "이름"), ("tag", "v1")]);
        assert_eq!(g.commits.iter().find(|c| c.title == "on the side").unwrap().parents, [first.id.clone()]);
        assert_eq!(g.running.len(), 1);
        // Nothing new is read again until something changes.
        assert!(read(&dir.to_string_lossy(), 50, Some(&g.key)).unwrap().is_none());
        commit_empty(&dir);
        assert!(read(&dir.to_string_lossy(), 50, Some(&g.key)).unwrap().is_some());
        assert!(read(&dir.to_string_lossy(), 1, None).unwrap().unwrap().more);
        fs::remove_dir_all(&other).unwrap();
        fs::remove_dir_all(&dir).unwrap();
    }

    fn commit_empty(dir: &Path) {
        git(dir, &["commit", "-q", "--allow-empty", "-m", "more"]);
    }

    #[test]
    fn every_branch_is_listed_with_where_it_stands() {
        let dir = repo();
        git(&dir, &["branch", "old"]);
        git(&dir, &["switch", "-q", "-c", "side"]);
        write(&dir, "a.txt", "side\n");
        commit(&dir, "on the side");
        git(&dir, &["switch", "-q", "main"]);
        let far = dir.with_extension("git");
        git(&dir, &["init", "-q", "--bare", "-b", "main", &far.to_string_lossy()]);
        git(&dir, &["remote", "add", "origin", &far.to_string_lossy()]);
        git(&dir, &["push", "-q", "-u", "origin", "main", "side"]);
        git(&dir, &["remote", "set-head", "origin", "main"]);
        git(&dir, &["branch", "-D", "side"]);
        commit_empty(&dir);
        let b = branches(&dir.to_string_lossy()).unwrap();
        let mut names: Vec<_> = b.branches.iter().map(|x| (x.kind, x.name.as_str(), x.mine)).collect();
        names.sort();
        assert_eq!(names, [("branch", "main", true), ("branch", "old", true), ("remote", "origin/main", true), ("remote", "origin/side", false)]);
        assert_eq!((b.sync.upstream.as_deref(), b.sync.ahead, b.sync.behind), (Some("origin/main"), 1, 0));
        assert_eq!(b.head, git(&dir, &["rev-parse", "HEAD"]));
        fs::remove_dir_all(&far).unwrap();
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_folder_without_commits_has_only_its_records() {
        let dir = std::env::temp_dir().join(format!("reynr-graph-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        git(&dir, &["init", "-q"]);
        let root = repo_root(&dir).unwrap();
        turn(&root, "one", || write(&root, "a.txt", "1\n"));
        let g = graph(&root);
        assert!(g.commits.is_empty() && g.records.len() == 1 && !g.more);
        let b = branches(&root.to_string_lossy()).unwrap();
        assert!(b.head.is_empty() && b.branches.is_empty());
        fs::remove_dir_all(&dir).unwrap();
    }
}
