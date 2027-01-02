//! How much of the subscription limits is used. The figures come from the CLIs themselves:
//! Claude Code passes them to its status line, Codex writes them to its conversation files, and omp
//! keeps what it has seen and lists it with a command of its own. Copilot only draws them on its screen,
//! where the window reads them.
//! No login is read and nothing is asked over the network.

use crate::daemon::{endpoint_file_path, write_private};
use crate::cli::run_quietly;
use crate::launch::{agy_dir, claude_dir};
use crate::replies::newest_codex_sessions;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Limit {
    /// Length of the window in minutes.
    pub minutes: u64,
    pub used_percent: f64,
    /// Seconds since 1970.
    pub resets_at: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Usage {
    pub cli: String,
    /// Whose subscription it is, for a CLI that uses several.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    pub limits: Vec<Limit>,
    /// When the CLI reported it, in seconds since 1970.
    pub at: u64,
}

fn seconds(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

fn claude_file() -> PathBuf {
    endpoint_file_path().with_file_name("usage-claude.json")
}

fn claude_limits(status: &Value) -> Vec<Limit> {
    [("five_hour", 300), ("seven_day", 10_080)]
        .into_iter()
        .filter_map(|(name, minutes)| {
            let window = status.get("rate_limits")?.get(name)?;
            Some(Limit {
                minutes,
                used_percent: window.get("used_percentage")?.as_f64()?,
                resets_at: window.get("resets_at").and_then(Value::as_f64).map(|s| s as u64),
            })
        })
        .collect()
}

/// What each conversation of Claude Code said last, kept beside the figures that are shown.
#[derive(Default, Serialize, Deserialize)]
struct ClaudeUsage {
    #[serde(flatten)]
    usage: Option<Usage>,
    #[serde(default)]
    said: Vec<(String, Vec<Limit>)>,
}

/// Takes what one conversation reports. Every open Claude Code repeats the figures of its own last
/// answer whenever it draws its screen, so an idle one says what has long changed. Once its five hours
/// are over it leaves them out and still repeats the old week, so each limit is looked at by itself.
fn take_claude(kept: &mut ClaudeUsage, cli: &str, id: &str, limits: Vec<Limit>, now: u64) -> bool {
    const KEPT: usize = 50;
    let before = kept.said.iter().position(|(of, _)| of == id).map(|i| kept.said.remove(i).1);
    kept.said.push((id.to_string(), limits.clone()));
    if before.as_ref() == Some(&limits) {
        return false;
    }
    kept.said.drain(..kept.said.len().saturating_sub(KEPT));
    let mut shown = kept.usage.as_ref().map_or(Vec::new(), |u| u.limits.clone());
    let mut news = false;
    for new in limits {
        let said = before.iter().flatten().find(|l| l.minutes == new.minutes);
        if said == Some(&new) {
            continue;
        }
        let at = shown.iter().position(|l| l.minutes == new.minutes);
        // Of one that was not heard before nothing tells how old its figure is. Within a window it only grows.
        if said.is_none() && at.is_some_and(|i| is_older(&new, &shown[i])) {
            continue;
        }
        news = true;
        match at {
            Some(i) => shown[i] = new,
            None => shown.push(new),
        }
    }
    if news {
        shown.sort_by_key(|l| l.minutes);
        kept.usage = Some(Usage { cli: cli.into(), provider: None, limits: shown, at: now });
    }
    true
}

fn is_older(new: &Limit, shown: &Limit) -> bool {
    const SAME: u64 = 600;
    let (new_end, shown_end) = (new.resets_at.unwrap_or(0), shown.resets_at.unwrap_or(0));
    new_end + SAME < shown_end || (new_end <= shown_end + SAME && new.used_percent < shown.used_percent)
}

/// Seconds since 1970 of a time such as `2027-01-02T10:27:27Z`.
fn utc_seconds(time: &str) -> Option<u64> {
    let (date, clock) = time.strip_suffix('Z')?.split_once('T')?;
    let numbers = |text: &str, by: char| -> Option<[u64; 3]> {
        let parts: Vec<u64> = text.split(by).map(|p| p.parse().ok()).collect::<Option<_>>()?;
        parts.try_into().ok()
    };
    let [year, month, day] = numbers(date, '-')?;
    let [hour, minute, second] = numbers(clock.split('.').next()?, ':')?;
    if year < 1970 || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    // Years that begin in March have the leap day at their end.
    let (y, m) = if month > 2 { (year, month - 3) } else { (year - 1, month + 9) };
    let days = 365 * y + y / 4 - y / 100 + y / 400 + (153 * m + 2) / 5 + day - 1 - 719_468;
    Some(days * 86_400 + hour * 3600 + minute * 60 + second)
}

fn agy_file() -> PathBuf {
    endpoint_file_path().with_file_name("usage-agy.json")
}

/// Of the limits Antigravity passes to its status line, those of Gemini. It counts the models of other
/// companies apart. One without a time to start over was not used yet.
fn agy_limits(status: &Value) -> Vec<Limit> {
    [("gemini-5h", 300), ("gemini-weekly", 10_080)]
        .into_iter()
        .filter_map(|(name, minutes)| {
            let bucket = status.get("quota")?.get(name)?;
            Some(Limit {
                minutes,
                used_percent: ((1.0 - bucket.get("remaining_fraction")?.as_f64()?) * 1000.0).round() / 10.0,
                resets_at: bucket["reset_time"].as_str().and_then(utc_seconds),
            })
        })
        .collect()
}

fn codex_limits(line: &str) -> Vec<Limit> {
    let Ok(entry) = serde_json::from_str::<Value>(line) else { return Vec::new() };
    let limits = &entry["payload"]["rate_limits"];
    ["primary", "secondary"]
        .into_iter()
        .filter_map(|name| {
            let window = limits.get(name)?;
            Some(Limit {
                minutes: window.get("window_minutes")?.as_u64()?,
                used_percent: window.get("used_percent")?.as_f64()?,
                resets_at: window.get("resets_at").and_then(Value::as_u64),
            })
        })
        .collect()
}

/// The last figures in a conversation file, looking only at its end.
fn codex_usage(path: &Path) -> Option<Usage> {
    const TAIL: u64 = 512 * 1024;
    let mut file = fs::File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    file.seek(SeekFrom::Start(meta.len().saturating_sub(TAIL))).ok()?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    let (line, limits) = text
        .lines()
        .rev()
        .filter(|l| l.contains("\"rate_limits\""))
        .map(|l| (l, codex_limits(l)))
        .find(|(_, limits)| !limits.is_empty())?;
    // The file also changes when an old conversation is only opened again.
    let said = serde_json::from_str::<Value>(line).ok().and_then(|v| crate::replies::millis_of(v["timestamp"].as_str()?));
    let at = said.map_or_else(|| meta.modified().ok().map(seconds), |ms| u64::try_from(ms / 1000).ok())?;
    Some(Usage { cli: "codex".into(), provider: None, limits, at })
}

/// "5 Hour", "7 Day" or "Weekly" in minutes.
fn window_minutes(label: &str) -> Option<u64> {
    let label = label.to_lowercase();
    let unit = [("min", 1), ("hour", 60), ("day", 1_440), ("dai", 1_440), ("week", 10_080), ("month", 43_200)];
    let (_, minutes) = unit.into_iter().find(|(name, _)| label.contains(name))?;
    let digits: String = label.chars().skip_while(|c| !c.is_ascii_digit()).take_while(char::is_ascii_digit).collect();
    let count = if digits.is_empty() { 1 } else { digits.parse().ok()? };
    (count > 0).then_some(minutes * count)
}

/// `omp usage --history --json`: what omp has kept on this computer, one entry an hour for each limit.
fn omp_usage(out: &str) -> Vec<Usage> {
    let Ok(kept) = serde_json::from_str::<Value>(out) else { return Vec::new() };
    let entries = kept["entries"].as_array().map(Vec::as_slice).unwrap_or_default();
    let text = |e: &Value, key: &str| e[key].as_str().unwrap_or_default().to_string();
    let at = |e: &Value| e["recordedAt"].as_u64().unwrap_or(0) / 1000;
    let mut providers: Vec<String> = entries.iter().map(|e| text(e, "provider")).filter(|p| !p.is_empty()).collect();
    providers.sort();
    providers.dedup();
    let of = |provider: String| {
        let mine = || entries.iter().filter(|e| text(e, "provider") == provider);
        // Of several accounts, the one that was used last.
        let last = mine().max_by_key(|e| at(e))?;
        let account = text(last, "accountKey");
        // One limit may count only some models, such as "anthropic:7d:fable" beside "anthropic:7d".
        let mut limits: Vec<(usize, u64, Limit)> = Vec::new();
        for entry in mine().filter(|e| text(e, "accountKey") == account) {
            let Some(used) = entry["usedFraction"].as_f64() else { continue };
            let label = entry["windowLabel"].as_str().or(entry["label"].as_str()).unwrap_or_default();
            let Some(minutes) = window_minutes(label) else { continue };
            let found = Limit { minutes, used_percent: used * 100.0, resets_at: entry["resetsAt"].as_u64().map(|ms| ms / 1000) };
            let (name, when) = (text(entry, "limitId").len(), at(entry));
            match limits.iter_mut().find(|(_, _, l)| l.minutes == minutes) {
                Some(kept) if name < kept.0 || (name == kept.0 && when >= kept.1) => *kept = (name, when, found),
                Some(_) => {}
                None => limits.push((name, when, found)),
            }
        }
        limits.sort_by_key(|(_, _, l)| l.minutes);
        let when = limits.iter().map(|(_, when, _)| *when).max()?;
        let limits = limits.into_iter().map(|(_, _, l)| l).collect();
        Some(Usage { cli: "omp".into(), provider: Some(provider.clone()), limits, at: when })
    };
    providers.into_iter().filter_map(of).collect()
}

/// omp is a program of its own to start, so it is asked only now and then, and only where it is in use.
/// Returns what it said before: the figures of the others do not wait for it. It names no accounts.
fn ask_omp() -> Vec<Usage> {
    static SAID: Mutex<Vec<Usage>> = Mutex::new(Vec::new());
    static ASKED: Mutex<Option<Instant>> = Mutex::new(None);
    const EVERY: Duration = Duration::from_secs(60);
    let mut asked = ASKED.lock().unwrap_or_else(|e| e.into_inner());
    if asked.is_none_or(|when| when.elapsed() >= EVERY) && crate::launch::home().is_some_and(|h| h.join(".omp").is_dir()) {
        *asked = Some(Instant::now());
        std::thread::spawn(|| {
            let said = run_quietly("omp", &["usage", "--history", "--json", "--redact"]).map(|out| omp_usage(&out));
            *SAID.lock().unwrap_or_else(|e| e.into_inner()) = said.unwrap_or_default();
        });
    }
    SAID.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Has Copilot draw its plan usage below its box, with its own command. Only when the user asks for it.
#[tauri::command]
pub async fn show_copilot_usage() -> Result<(), String> {
    const KEY: &str = "footer.showQuota";
    let on = || {
        // An older version would take the words for a question.
        run_quietly("copilot", &["help", "config"]).filter(|help| help.contains(KEY))?;
        run_quietly("copilot", &["config", KEY, "on"])?;
        run_quietly("copilot", &["config", KEY]).filter(|now| now.trim() == "true")
    };
    let done = tauri::async_runtime::spawn_blocking(on).await.map_err(|e| e.to_string())?;
    done.map(|_| ()).ok_or_else(|| "reynr:copilot-usage".to_string())
}

fn read_usage_sync() -> Vec<Usage> {
    crate::collab::repair_command(endpoint_file_path().with_file_name("bin"));
    let kept = |file: PathBuf| fs::read_to_string(file).ok().and_then(|raw| serde_json::from_str(&raw).ok());
    let codex = newest_codex_sessions(5).iter().filter_map(|p| codex_usage(p)).max_by_key(|u| u.at);
    [kept(claude_file()), codex, kept(agy_file())].into_iter().flatten().chain(ask_omp()).collect()
}

#[tauri::command]
pub async fn read_usage() -> Result<Vec<Usage>, String> {
    tauri::async_runtime::spawn_blocking(read_usage_sync).await.map_err(|e| e.to_string())
}

/// Where the conversation is kept that Claude Code shows in a task.
fn shown_file(task: &str) -> Option<PathBuf> {
    is_plain_id(task).then(|| endpoint_file_path().with_file_name("shown").join(task))
}

pub fn is_plain_id(id: &str) -> bool {
    !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// The conversation Claude Code shows in this task, as it says itself. `/resume` can bring one from
/// another folder, which can't be found by looking in the folder of the task.
pub fn shown_conversation(task: &str) -> Option<String> {
    let noted = fs::read_to_string(shown_file(task)?).ok()?;
    let id = match noted.strip_prefix(RUNS_AS) {
        Some(pids) => conversation_of(&claude_dir()?.join("sessions"), pids)?,
        None => noted,
    };
    is_plain_id(&id).then_some(id)
}

const RUNS_AS: &str = "pid:";

/// Claude Code that the user started in a shell does not report through the status line. It writes
/// down for each of its processes which conversation is open there.
pub fn note_running(task: &str, pids: &[u32]) {
    let Some(file) = shown_file(task).filter(|f| !f.exists()) else { return };
    let pids: Vec<String> = pids.iter().map(u32::to_string).collect();
    let _ = write_private(&file, &format!("{RUNS_AS}{}", pids.join(",")));
}

fn conversation_of(sessions: &Path, pids: &str) -> Option<String> {
    pids.split(',').filter_map(|pid| pid.parse::<u32>().ok()).find_map(|pid| {
        let session: Value = serde_json::from_slice(&fs::read(sessions.join(format!("{pid}.json"))).ok()?).ok()?;
        (session["pid"] == pid).then(|| session["sessionId"].as_str().map(str::to_string))?
    })
}

fn note_shown(task: &str, status: &Value) {
    let Some(id) = status["session_id"].as_str().filter(|id| is_plain_id(id)) else { return };
    let Some(file) = shown_file(task) else { return };
    if fs::read_to_string(&file).is_ok_and(|old| old == id) {
        return;
    }
    let _ = write_private(&file, id);
}

fn model_file(task: &str) -> Option<PathBuf> {
    is_plain_id(task).then(|| endpoint_file_path().with_file_name("models").join(task))
}

fn model_and_effort(name: &str, effort: Option<&str>) -> String {
    match effort.filter(|e| !e.is_empty() && e.len() < 20 && e.chars().all(|c| c.is_ascii_alphanumeric())) {
        Some(effort) => format!("{name} · {effort}"),
        None => name.to_string(),
    }
}

/// Which model Claude Code uses in a task, and how much it thinks. Its screen only says so at the start of a conversation.
fn note_model(task: &str, status: &Value) {
    let Some(name) = status["model"]["display_name"].as_str().filter(|n| !n.is_empty() && n.len() < 100) else { return };
    let Some(file) = model_file(task) else { return };
    let name = &model_and_effort(name, status["effort"]["level"].as_str());
    if fs::read_to_string(&file).is_ok_and(|old| old == *name) {
        return;
    }
    let _ = write_private(&file, name);
}

#[tauri::command]
pub async fn shown_model(session_id: String) -> Option<String> {
    let name = fs::read_to_string(model_file(&session_id)?).ok()?;
    Some(name.chars().filter(|c| !c.is_control()).collect())
}

/// For when Claude Code ended in a task. Without a task, forget all of them.
pub fn forget_shown(task: Option<&str>) {
    let _ = match task {
        Some(task) => {
            let _ = model_file(task).map(fs::remove_file);
            crate::spending::forget_meter(task);
            shown_file(task).map(fs::remove_file)
        }
        None => Some(fs::remove_dir_all(endpoint_file_path().with_file_name("shown"))),
    };
}

/// The status line the user has set up, looked up like Claude Code does.
fn own_status_line(project: Option<&str>) -> Option<String> {
    let project = project.map(|p| Path::new(p).join(".claude"));
    let files = [
        project.as_ref().map(|p| p.join("settings.local.json")),
        project.as_ref().map(|p| p.join("settings.json")),
        claude_dir().map(|d| d.join("settings.json")),
    ];
    files.into_iter().flatten().find_map(|file| {
        let settings: Value = serde_json::from_str(&fs::read_to_string(file).ok()?).ok()?;
        settings["statusLine"]["command"].as_str().map(String::from)
    })
}

fn agy_status_line() -> Option<String> {
    let settings: Value = serde_json::from_str(&fs::read_to_string(agy_dir()?.join("settings.json")).ok()?).ok()?;
    settings["statusLine"]["command"].as_str().map(String::from)
}

/// `reynr usage`: Claude Code and Antigravity run this as its status line. Keep the figures, then show the
/// user's own line, if there is one, exactly as it would look without Reynr.
pub fn run_usage_command() -> i32 {
    let mut input = Vec::new();
    if std::io::stdin().take(1024 * 1024).read_to_end(&mut input).is_err() {
        return 0;
    }
    let status: Value = serde_json::from_slice(&input).unwrap_or_default();
    if let Ok(task) = std::env::var("REYNR_TASK") {
        note_shown(&task, &status);
        note_model(&task, &status);
        crate::spending::note_meter(&task, &crate::spending::claude_meter(&status));
        if let (Some(id), Some(usd)) = (status["session_id"].as_str(), status["cost"]["total_cost_usd"].as_f64()) {
            crate::spending::note_claude(id, usd);
        }
    }
    let agy = status["product"] == "antigravity";
    let (cli, file, limits) = if agy {
        ("agy", agy_file(), agy_limits(&status))
    } else {
        ("claude", claude_file(), claude_limits(&status))
    };
    if !limits.is_empty() {
        // Several Claude Codes can report at once. Each must see what the one before it wrote.
        let lock = fs::File::create(claude_file().with_extension("lock"));
        let _held = lock.as_ref().map(fs::File::lock);
        let mut kept: ClaudeUsage =
            fs::read_to_string(&file).ok().and_then(|raw| serde_json::from_str(&raw).ok()).unwrap_or_default();
        let id = status["session_id"].as_str().unwrap_or_default();
        if take_claude(&mut kept, cli, id, limits, seconds(SystemTime::now())) {
            let _ = write_private(&file, &serde_json::to_string(&kept).unwrap_or_default());
        }
    }
    if cfg!(windows) {
        return 0;
    }
    let own = if agy { agy_status_line() } else { own_status_line(status["workspace"]["project_dir"].as_str()) };
    let Some(command) = own.filter(|c| !c.contains(".reynr/bin/reynr")) else { return 0 };
    let Ok(mut child) = Command::new("/bin/sh").arg("-c").arg(command).stdin(Stdio::piped()).spawn() else {
        return 0;
    };
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(&input);
    }
    child.wait().ok().and_then(|s| s.code()).unwrap_or(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn says_how_much_the_model_thinks_only_when_claude_does() {
        assert_eq!(model_and_effort("Opus 5.6", Some("medium")), "Opus 5.6 · medium");
        assert_eq!(model_and_effort("Haiku 5.5", None), "Haiku 5.5");
        assert_eq!(model_and_effort("Haiku 5.5", Some("a\nb")), "Haiku 5.5");
    }

    #[test]
    fn reads_what_claude_passes_to_its_status_line() {
        let limits = claude_limits(&json!({ "rate_limits": {
            "five_hour": { "used_percentage": 23.5, "resets_at": 1738425600 },
            "seven_day": { "used_percentage": null },
        }}));
        assert_eq!(limits, [Limit { minutes: 300, used_percent: 23.5, resets_at: Some(1738425600) }]);
        assert!(claude_limits(&json!({})).is_empty());
    }

    #[test]
    fn an_idle_conversation_does_not_bring_old_figures_back() {
        let limits = |used: f64, end: u64| vec![Limit { minutes: 300, used_percent: used, resets_at: Some(end) }];
        let mut kept = ClaudeUsage::default();
        let shown = |kept: &ClaudeUsage| kept.usage.as_ref().map(|u| (u.limits[0].used_percent, u.at));
        take_claude(&mut kept, "claude", "a", limits(10.0, 9_000), 1);
        take_claude(&mut kept, "claude", "b", limits(15.0, 9_000), 2);
        // Drawn again, but nothing new.
        assert!(!take_claude(&mut kept, "claude", "a", limits(10.0, 9_000), 3));
        assert_eq!(shown(&kept), Some((15.0, 2)));
        // Not heard before, and older.
        take_claude(&mut kept, "claude", "c", limits(12.0, 9_001), 4);
        assert_eq!(shown(&kept), Some((15.0, 2)));
        take_claude(&mut kept, "claude", "a", limits(16.0, 9_000), 5);
        assert_eq!(shown(&kept), Some((16.0, 5)));
        // The window started over.
        take_claude(&mut kept, "claude", "d", limits(1.0, 27_000), 6);
        assert_eq!(shown(&kept), Some((1.0, 6)));
        take_claude(&mut kept, "claude", "e", limits(16.0, 9_000), 7);
        assert_eq!(shown(&kept), Some((1.0, 6)));
        // Lowered by Anthropic: said by one that said something else before.
        take_claude(&mut kept, "claude", "d", limits(0.0, 27_000), 8);
        assert_eq!(shown(&kept), Some((0.0, 8)));

        // Its five hours are over, so an idle one leaves them out. It still repeats its old week.
        let week = |used: f64| Limit { minutes: 10_080, used_percent: used, resets_at: Some(90_000) };
        let five = |used: f64, end: u64| Limit { minutes: 300, used_percent: used, resets_at: Some(end) };
        let mut both = ClaudeUsage::default();
        take_claude(&mut both, "claude", "a", vec![five(40.0, 9_000), week(89.0)], 1);
        take_claude(&mut both, "claude", "b", vec![five(41.0, 27_000), week(91.0)], 2);
        take_claude(&mut both, "claude", "a", vec![week(89.0)], 3);
        assert_eq!(both.usage.as_ref().unwrap().limits, [five(41.0, 27_000), week(91.0)]);
        take_claude(&mut both, "claude", "a", vec![five(43.0, 27_000), week(92.0)], 4);
        assert_eq!(both.usage.as_ref().unwrap().limits, [five(43.0, 27_000), week(92.0)]);

        // The file of earlier versions, and the app reads the new one.
        let old = r#"{"cli":"claude","limits":[{"minutes":300,"used_percent":3.0,"resets_at":9}],"at":1}"#;
        assert_eq!(shown(&serde_json::from_str(old).unwrap()), Some((3.0, 1)));
        let read: Usage = serde_json::from_str(&serde_json::to_string(&kept).unwrap()).unwrap();
        assert_eq!(read.at, 8);
    }

    #[test]
    fn knows_what_a_claude_started_by_hand_shows() {
        let dir = std::env::temp_dir().join(format!("reynr-sessions-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("42.json"), r#"{"pid":42,"sessionId":"abc-1","cwd":"/elsewhere"}"#).unwrap();
        assert_eq!(conversation_of(&dir, "7,42").as_deref(), Some("abc-1"));
        assert_eq!(conversation_of(&dir, "7"), None);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn reads_what_antigravity_passes_to_its_status_line() {
        let status = json!({ "product": "antigravity", "email": "a@b.c", "quota": {
            "gemini-5h": { "remaining_fraction": 0.765, "reset_time": "2027-01-02T10:27:27Z" },
            "gemini-weekly": { "remaining_fraction": 1 },
            "3p-5h": { "remaining_fraction": 0.1, "reset_time": "2027-01-02T10:27:27Z" },
        }});
        let limits = agy_limits(&status);
        assert_eq!(limits, [
            Limit { minutes: 300, used_percent: 23.5, resets_at: Some(1_798_885_647) },
            Limit { minutes: 10_080, used_percent: 0.0, resets_at: None },
        ]);
        assert_eq!(utc_seconds("2024-02-29T00:00:00.5Z"), Some(1_709_164_800));
        assert_eq!(utc_seconds("1970-01-01T00:00:01Z"), Some(1));
        assert!(["", "soon", "2027-13-02T10:27:27Z", "2027-01-02T10:27:27+09:00"].into_iter().all(|t| utc_seconds(t).is_none()));
        assert!(claude_limits(&status).is_empty());
        let mut kept = ClaudeUsage::default();
        take_claude(&mut kept, "agy", "one", limits, 1);
        let saved = serde_json::to_string(&kept).unwrap();
        assert!(saved.contains(r#""cli":"agy""#) && !saved.contains('@'), "{saved}");
    }

    #[test]
    fn only_plain_names_become_files() {
        assert!(is_plain_id("sess-qc-1798117685278-di1"));
        for bad in ["", "../daemon", "a/b", "a\\b", "a.json"] {
            assert!(shown_file(bad).is_none());
        }
    }

    #[test]
    fn reads_what_omp_has_kept() {
        let entry = |at: u64, provider: &str, account: &str, id: &str, window: &str, used: f64| {
            json!({ "recordedAt": at, "provider": provider, "accountKey": account, "limitId": id, "label": "x",
                "windowLabel": window, "usedFraction": used, "resetsAt": 9_000_000 })
        };
        let kept = json!({ "generatedAt": 1, "sinceMs": 0, "entries": [
            entry(1_000, "anthropic", "a", "anthropic:5h", "5 Hour", 0.1),
            entry(5_000, "anthropic", "a", "anthropic:5h", "5 Hour", 0.25),
            entry(5_000, "anthropic", "a", "anthropic:7d", "7 Day", 0.5),
            entry(5_000, "anthropic", "a", "anthropic:7d:fable", "7 Day", 0.9),
            entry(4_000, "anthropic", "b", "anthropic:5h", "5 Hour", 0.99),
            entry(3_000, "openai-codex", "c", "openai-codex:primary", "Weekly", 0.4),
            json!({ "recordedAt": 5_000, "provider": "x", "limitId": "x", "label": "Credits" }),
        ]});
        let usage = omp_usage(&kept.to_string());
        let shown: Vec<_> = usage.iter().map(|u| (u.provider.as_deref().unwrap(), u.at, u.limits.iter().map(|l| (l.minutes, l.used_percent)).collect::<Vec<_>>())).collect();
        assert_eq!(shown, [("anthropic", 5, vec![(300, 25.0), (10_080, 50.0)]), ("openai-codex", 3, vec![(10_080, 40.0)])]);
        assert_eq!(usage[0].limits[0].resets_at, Some(9_000));
        assert!(omp_usage("No usage history recorded yet.").is_empty());
        assert!(omp_usage(r#"{"entries":[]}"#).is_empty());
        assert_eq!(["Monthly", "30 Day", "Daily", "Credits"].map(window_minutes), [Some(43_200), Some(43_200), Some(1_440), None]);
    }

    #[test]
    fn finds_the_last_codex_figures_that_say_something() {
        let dir = std::env::temp_dir().join(format!("reynr-usage-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("rollout.jsonl");
        let line = |limits: Value| json!({ "payload": { "type": "token_count", "rate_limits": limits } }).to_string();
        let window = |p: f64, m: u64| json!({ "used_percent": p, "window_minutes": m, "resets_at": 9 });
        let body = [
            line(json!({ "primary": window(1.0, 300), "secondary": null })),
            line(json!({ "primary": window(40.0, 300), "secondary": window(12.0, 10_080) })),
            line(json!({ "primary": null, "secondary": null })),
            r#"{"payload":{"text":"half a li"#.to_string(),
        ];
        fs::write(&file, body.join("\n")).unwrap();
        let usage = codex_usage(&file).unwrap();
        assert_eq!(usage.limits.iter().map(|l| l.used_percent).collect::<Vec<_>>(), [40.0, 12.0]);
        let dated = json!({ "timestamp": "2026-12-30T13:37:38.109Z", "payload": { "rate_limits": { "primary": window(5.0, 300) } } });
        fs::write(&file, dated.to_string()).unwrap();
        assert_eq!(codex_usage(&file).unwrap().at, 1_798_637_858);
        fs::remove_dir_all(dir).unwrap();
    }
}
