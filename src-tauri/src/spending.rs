//! How much was done in Reynr, and what it cost: turns and amounts of every hour, for all CLIs.
//! The amounts are those the CLIs work out themselves. Claude Code passes one to its status line,
//! Copilot and omp write theirs to the conversation. Codex gives none, and none is made up for it.
//! Kept in `~/.reynr/activity.json` on this computer. It holds no words of a conversation.

use crate::daemon::{endpoint_file_path, write_private};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const HOUR_MS: u64 = 3_600_000;
const KEEP_HOURS: u64 = 400 * 24;
/// One AI credit, as GitHub's documentation on Copilot billing says.
const USD_PER_CREDIT: f64 = 0.01;

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Done {
    pub turns: u32,
    pub usd: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Ledger {
    /// When counting began, in ms.
    since: u64,
    /// By the hour since 1970, so that the window can put them into days of the user's own time.
    hours: BTreeMap<u64, BTreeMap<String, Done>>,
    /// What each conversation had cost when it was last counted, and in which hour that was.
    counted: BTreeMap<String, (f64, u64)>,
}

impl Ledger {
    fn done(&mut self, cli: &str, now: u64) -> &mut Done {
        self.hours.entry(now / HOUR_MS).or_default().entry(cli.to_string()).or_default()
    }

    /// `total` is what the whole conversation has cost by now, and `before` what it had before this work.
    /// Without that, what was there when it is first heard of was spent at a time nobody knows.
    fn take(&mut self, cli: &str, conversation: &str, total: f64, before: Option<f64>, now: u64) {
        if !total.is_finite() || total < 0.0 {
            return;
        }
        let key = format!("{cli}:{conversation}");
        let base = match (self.counted.get(&key), before) {
            // Claude Code begins at nothing again when it is started again.
            (Some((counted, _)), _) if *counted <= total => *counted,
            (Some(_), _) => 0.0,
            (None, before) => before.unwrap_or(total),
        };
        if total > base {
            self.done(cli, now).usd += total - base;
        }
        self.counted.insert(key, (total, now / HOUR_MS));
    }

    fn tidy(&mut self, now: u64) {
        let oldest = (now / HOUR_MS).saturating_sub(KEEP_HOURS);
        self.hours = self.hours.split_off(&oldest);
        self.counted.retain(|_, (_, hour)| *hour >= oldest);
    }
}

fn file() -> PathBuf {
    // A test that starts a task must not count it among the user's own.
    if cfg!(test) {
        return std::env::temp_dir().join("reynr-test-activity.json");
    }
    endpoint_file_path().with_file_name("activity.json")
}

fn read(path: &Path) -> Ledger {
    fs::read_to_string(path).ok().and_then(|raw| serde_json::from_str(&raw).ok()).unwrap_or_default()
}

/// The background process and every Claude Code write to it, so each has to see what the one before wrote.
fn change(path: &Path, now: u64, change: impl FnOnce(&mut Ledger)) {
    if let Some(folder) = path.parent() {
        let _ = fs::create_dir_all(folder);
    }
    let lock = fs::File::create(path.with_extension("lock"));
    let _held = lock.as_ref().map(fs::File::lock);
    let mut ledger = read(path);
    if ledger.since == 0 {
        ledger.since = now;
    }
    change(&mut ledger);
    ledger.tidy(now);
    let _ = write_private(path, &serde_json::to_string(&ledger).unwrap_or_default());
}

pub fn count_turn(cli: &str) {
    let now = crate::history::now_ms();
    change(&file(), now, |l| l.done(cli, now).turns += 1);
}

/// From the status line of Claude Code, which runs each time it draws: written only when it grew.
pub fn note_claude(conversation: &str, total: f64) {
    let path = file();
    let known = read(&path).counted.get(&format!("claude:{conversation}")).is_some_and(|(counted, _)| *counted == total);
    if !known {
        let now = crate::history::now_ms();
        change(&path, now, |l| l.take("claude", conversation, total, None, now));
    }
}

/// What a line of a conversation says it cost. `Total`: all of the conversation until then.
enum Cost {
    One(f64),
    Total(f64),
}

fn cost_of(cli: &str, line: &Value) -> Option<Cost> {
    match cli {
        "omp" => {
            let usage = if line["type"] == "message" { &line["message"]["usage"] } else { &line["usage"] };
            usage["cost"]["total"].as_f64().map(Cost::One)
        }
        "copilot" => {
            let usd = |nano: &Value| nano.as_f64().map(|nano| nano / 1e9 * USD_PER_CREDIT);
            let data = &line["data"];
            match line["type"].as_str()? {
                "session.usage_record" => usd(&data["usage"]["copilotUsage"]["totalNanoAiu"]).map(Cost::One),
                // Written only now and then, and at the end.
                "session.usage_checkpoint" | "session.shutdown" => usd(&data["totalNanoAiu"]).map(Cost::Total),
                _ => None,
            }
        }
        _ => None,
    }
}

/// The amounts of a conversation as far as it was read. Conversations grow to hundreds of megabytes and
/// are asked for every few seconds, so only what was added since is read.
#[derive(Clone, Default)]
struct Costs {
    /// Up to here it was read: always the end of a line.
    read: u64,
    /// The sum after each amount, and when it was written.
    sums: Vec<(u64, f64)>,
}

/// More conversations than that are not looked at again and again.
const MAX_KEPT: usize = 24;

fn read_costs(cli: &str, word: &str, path: &Path, costs: &mut Costs) -> Option<()> {
    let mut file = fs::File::open(path).ok()?;
    // Written anew, as when it is taken back to an earlier message.
    if file.metadata().ok()?.len() < costs.read {
        *costs = Costs::default();
    }
    file.seek(SeekFrom::Start(costs.read)).ok()?;
    let mut lines = BufReader::with_capacity(256 * 1024, file);
    let mut raw = Vec::new();
    loop {
        raw.clear();
        let size = lines.read_until(b'\n', &mut raw).ok()?;
        // The last line may still be written.
        if size == 0 || raw.last() != Some(&b'\n') {
            return Some(());
        }
        costs.read += size as u64;
        let Some(text) = std::str::from_utf8(&raw).ok().filter(|l| l.contains(word)) else { continue };
        let Ok(line) = serde_json::from_str::<Value>(text) else { continue };
        let Some(cost) = cost_of(cli, &line) else { continue };
        let so_far = costs.sums.last().map_or(0.0, |(_, sum)| *sum);
        let sum = match cost {
            Cost::One(usd) => so_far + usd,
            Cost::Total(usd) => so_far.max(usd),
        };
        let at = line["timestamp"].as_str().and_then(crate::replies::millis_of).and_then(|ms| u64::try_from(ms).ok());
        costs.sums.push((at.unwrap_or(u64::MAX), sum));
    }
}

/// What a conversation has cost until `before`, and until now. None when the CLI writes no amounts.
pub fn cost_in(cli: &str, path: &Path, before: u64) -> Option<(f64, f64)> {
    static KEPT: Mutex<Vec<(PathBuf, Costs)>> = Mutex::new(Vec::new());
    let word = match cli {
        "omp" => "\"cost\"",
        "copilot" => "\"totalNanoAiu\"",
        _ => return None,
    };
    let lock = || KEPT.lock().unwrap_or_else(|e| e.into_inner());
    let mut costs = lock().iter().find(|(p, _)| p == path).map(|(_, c)| c.clone()).unwrap_or_default();
    read_costs(cli, word, path, &mut costs)?;
    let until = costs.sums.iter().rev().find(|(at, _)| *at < before).map_or(0.0, |(_, sum)| *sum);
    let all = costs.sums.last().map(|(_, sum)| *sum);
    let mut kept = lock();
    kept.retain(|(p, _)| p != path);
    if kept.len() >= MAX_KEPT {
        kept.remove(0);
    }
    kept.push((path.to_path_buf(), costs));
    Some((until, all?))
}

/// The CLI writes to its conversation before the background process hears that it works. Seen with Copilot:
/// a short answer was written whole by then, and its conversation looked as if nothing had happened in it.
const HEARD_LATE_MS: u64 = 3_000;

fn began(heard: u64) -> u64 {
    heard.saturating_sub(HEARD_LATE_MS)
}

/// After a turn that was heard of at `heard`. Of the conversations of this folder those that were written since.
pub fn count_cost(cli: &str, folder: &Path, heard: u64) {
    let began = began(heard);
    let found: Vec<(String, (f64, f64))> = crate::replies::written_since(cli, folder, began)
        .into_iter()
        .filter_map(|(id, path)| Some((id, cost_in(cli, &path, began)?)))
        .collect();
    if found.is_empty() {
        return;
    }
    let now = crate::history::now_ms();
    change(&file(), now, |l| {
        for (id, (before, total)) in found {
            l.take(cli, &id, total, Some(before), now);
        }
    });
}

#[derive(Debug, Clone, Serialize)]
pub struct Hour {
    /// Its begin, in ms.
    at: u64,
    cli: String,
    turns: u32,
    usd: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct Activity {
    /// When counting began, in ms. 0: nothing was counted yet.
    since: u64,
    hours: Vec<Hour>,
}

/// What was done in Reynr, for all projects and CLIs together.
#[tauri::command]
pub async fn read_activity() -> Result<Activity, String> {
    let ledger = tauri::async_runtime::spawn_blocking(|| read(&file())).await.map_err(|e| e.to_string())?;
    let hours = ledger.hours.iter().flat_map(|(hour, clis)| {
        clis.iter().map(move |(cli, d)| Hour { at: hour * HOUR_MS, cli: cli.clone(), turns: d.turns, usd: d.usd })
    });
    Ok(Activity { since: ledger.since, hours: hours.collect() })
}

/// How full a conversation is and what it has cost so far. What a CLI does not say stays out.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Meter {
    pub percent: Option<f64>,
    pub usd: Option<f64>,
}

fn meter_file(task: &str) -> Option<PathBuf> {
    crate::usage::is_plain_id(task).then(|| endpoint_file_path().with_file_name("meters").join(task))
}

pub fn forget_meter(task: &str) {
    let _ = meter_file(task).map(fs::remove_file);
}

pub fn claude_meter(status: &Value) -> Meter {
    Meter { percent: status["context_window"]["used_percentage"].as_f64(), usd: status["cost"]["total_cost_usd"].as_f64() }
}

pub fn note_meter(task: &str, meter: &Meter) {
    let Some(file) = meter_file(task) else { return };
    let body = serde_json::to_string(meter).unwrap_or_default();
    if fs::read_to_string(&file).is_ok_and(|old| old == body) {
        return;
    }
    let _ = write_private(&file, &body);
}

/// What every conversation with Codex begins with. Codex leaves it out on both sides, so that a new one is empty.
/// As its `/status` in 0.179: 40K of 258K are "89% left".
const CODEX_BASE: f64 = 12_000.0;

/// The last thing Codex wrote about the room in its conversation.
fn codex_percent(path: &Path) -> Option<f64> {
    let text = crate::replies::end_of_file(path, 512 * 1024)?;
    text.lines().rev().filter(|l| l.contains("\"token_count\"")).find_map(|l| {
        let line: Value = serde_json::from_str(l).ok()?;
        let info = &line["payload"]["info"];
        let (used, size) = (info["last_token_usage"]["total_tokens"].as_f64()?, info["model_context_window"].as_f64()?);
        (size > CODEX_BASE).then(|| ((used - CODEX_BASE) / (size - CODEX_BASE) * 100.0).clamp(0.0, 100.0))
    })
}

/// `conversation` is the one the chat shows. omp draws how full it is on its screen, which the window reads.
#[tauri::command]
pub async fn conversation_meter(task: String, command: String, cwd: String, conversation: Option<String>) -> Result<Meter, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if command == "claude" {
            let noted = meter_file(&task).and_then(|f| fs::read_to_string(f).ok());
            return noted.and_then(|raw| serde_json::from_str(&raw).ok()).unwrap_or_default();
        }
        let Some(path) = conversation.and_then(|id| crate::replies::file_of(&command, &cwd, &id)) else { return Meter::default() };
        Meter {
            percent: if command == "codex" { codex_percent(&path) } else { None },
            // Copilot says 0 for a model without credits, which is not the same as free.
            usd: cost_in(&command, &path, 0).map(|(_, all)| all).filter(|usd| *usd > 0.0),
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Write;

    const NOW: u64 = 1_798_822_344_000;
    fn spent(l: &Ledger, cli: &str) -> f64 {
        l.hours.values().filter_map(|h| h.get(cli)).map(|d| d.usd).sum()
    }

    #[test]
    fn counts_what_a_conversation_cost_once() {
        let mut l = Ledger::default();
        // A new one is first heard of before it has cost anything.
        for total in [0.0, 0.5, 0.5, 2.0] {
            l.take("claude", "a", total, None, NOW);
        }
        assert_eq!(spent(&l, "claude"), 2.0);
        // Started again, where its count begins at nothing.
        l.take("claude", "a", 0.25, None, NOW);
        assert_eq!(spent(&l, "claude"), 2.25);
        // Most of this one was spent before Reynr counted.
        l.take("claude", "old", 30.0, None, NOW);
        l.take("claude", "old", 31.0, None, NOW);
        assert_eq!(spent(&l, "claude"), 3.25);
        l.take("omp", "b", 5.0, Some(4.0), NOW);
        l.take("omp", "b", 5.5, Some(5.0), NOW);
        assert_eq!(spent(&l, "omp"), 1.5);
        l.take("omp", "b", f64::NAN, Some(5.0), NOW);
        assert_eq!(spent(&l, "omp"), 1.5);
    }

    #[test]
    fn forgets_what_is_older_than_the_year_that_is_shown() {
        let mut l = Ledger::default();
        l.done("codex", NOW).turns += 1;
        l.take("claude", "a", 1.0, Some(0.0), NOW);
        l.tidy(NOW + 366 * 24 * HOUR_MS);
        assert_eq!((l.hours.len(), l.counted.len()), (1, 1));
        l.tidy(NOW + 401 * 24 * HOUR_MS);
        assert_eq!((l.hours.len(), l.counted.len()), (0, 0));
    }

    #[test]
    fn several_can_write_at_once() {
        let folder = std::env::temp_dir().join(format!("reynr-spending-{}", std::process::id()));
        let path = folder.join("activity.json");
        std::thread::scope(|s| {
            for _ in 0..8 {
                s.spawn(|| (0..10).for_each(|_| change(&path, NOW, |l| l.done("omp", NOW).turns += 1)));
            }
        });
        let kept = read(&path);
        assert_eq!((kept.since, kept.hours[&(NOW / HOUR_MS)]["omp"].turns), (NOW, 80));
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn reads_the_amounts_the_clis_write() {
        let path = std::env::temp_dir().join(format!("reynr-costs-{}.jsonl", std::process::id()));
        let write = |lines: &[Value]| {
            // Seen empty first, as it is another conversation each time.
            fs::write(&path, "").unwrap();
            cost_in("omp", &path, 0);
            fs::write(&path, lines.iter().map(|l| format!("{l}\n")).collect::<String>()).unwrap();
        };
        let before = crate::replies::millis_of("2027-01-01T12:00:00.000Z").unwrap() as u64;
        let omp = |at: &str, usd: f64| json!({ "type": "message", "timestamp": at, "message": { "role": "assistant", "usage": { "cost": { "total": usd } } } });
        let side = json!({ "type": "model_usage", "timestamp": "2027-01-01T13:00:00.000Z", "usage": { "cost": { "total": 0.25 } } });
        write(&[omp("2027-01-01T11:00:00.000Z", 1.0), omp("2027-01-01T12:30:00.000Z", 0.5), side]);
        assert_eq!(cost_in("omp", &path, before), Some((1.0, 1.75)));
        // Copilot 1.0.129 writes the sum only after the first answer and at the end, each time with what is in the records.
        let sum = |at: &str, nano: f64| json!({ "type": "session.usage_checkpoint", "timestamp": at, "data": { "totalNanoAiu": nano } });
        let one = |at: &str, nano: f64| json!({ "type": "session.usage_record", "timestamp": at, "data": { "usage": { "copilotUsage": { "totalNanoAiu": nano } } } });
        let (then, now) = ("2027-01-01T11:00:00.000Z", "2027-01-01T12:30:00.000Z");
        write(&[one(then, 250e9), sum(then, 250e9), one(now, 50e9)]);
        assert_eq!(cost_in("copilot", &path, before), Some((2.5, 3.0)));
        write(&[one(then, 250e9), sum(then, 250e9), one(now, 50e9), sum(now, 300e9)]);
        assert_eq!(cost_in("copilot", &path, before), Some((2.5, 3.0)));
        // A model of the user's own has no credits.
        write(&[json!({ "type": "session.usage_record", "data": { "usage": { "aiCreditsStatus": "unavailable" } } })]);
        assert_eq!(cost_in("copilot", &path, before), None);
        write(&[json!({ "type": "event_msg", "payload": { "type": "token_count", "info": { "last_token_usage": { "total_tokens": 40_001 }, "model_context_window": 258_400 } } })]);
        assert_eq!(cost_in("codex", &path, before), None);
        assert_eq!(codex_percent(&path).map(f64::round), Some(11.0));
        fs::remove_file(path).unwrap();
        let status = json!({ "cost": { "total_cost_usd": 1.84 }, "context_window": { "used_percentage": 42 } });
        assert_eq!(claude_meter(&status), Meter { percent: Some(42.0), usd: Some(1.84) });
        // Before the first answer.
        assert_eq!(claude_meter(&json!({ "context_window": { "used_percentage": null } })), Meter::default());
    }

    #[test]
    fn counts_an_answer_that_was_written_before_it_was_heard_of() {
        let home = std::env::temp_dir().join(format!("reynr-late-{}", std::process::id()));
        let path = home.join("c.jsonl");
        fs::create_dir_all(&home).unwrap();
        let heard = crate::replies::millis_of("2027-01-01T12:00:00.000Z").unwrap() as u64;
        // 36 ms before, as seen with Copilot 1.0.129.
        let line = json!({ "type": "session.usage_record", "timestamp": "2027-01-01T11:59:59.964Z", "data": { "usage": { "copilotUsage": { "totalNanoAiu": 2.5e9 } } } });
        fs::write(&path, format!("{line}\n")).unwrap();
        assert_eq!(cost_in("copilot", &path, began(heard)), Some((0.0, 0.025)));
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn reads_only_what_was_added_to_a_conversation() {
        let path = std::env::temp_dir().join(format!("reynr-added-{}.jsonl", std::process::id()));
        let line = |usd: f64| format!("{}\n", json!({ "type": "message", "timestamp": "2027-01-01T12:00:00.000Z", "message": { "usage": { "cost": { "total": usd } } } }));
        let add = |text: &str| fs::OpenOptions::new().append(true).create(true).open(&path).and_then(|mut f| f.write_all(text.as_bytes())).unwrap();
        add(&line(1.0));
        assert_eq!(cost_in("omp", &path, 0), Some((0.0, 1.0)));
        // Half a line is taken when the rest has come.
        let next = line(0.5);
        add(&next[..40]);
        assert_eq!(cost_in("omp", &path, 0), Some((0.0, 1.0)));
        add(&next[40..]);
        assert_eq!(cost_in("omp", &path, 0), Some((0.0, 1.5)));
        // What was read is not read again: its first line is gone without a difference.
        let text = fs::read_to_string(&path).unwrap();
        fs::write(&path, text.replacen("1.0", "9.0", 1)).unwrap();
        assert_eq!(cost_in("omp", &path, 0), Some((0.0, 1.5)));
        // A shorter file is another one.
        fs::write(&path, line(0.25)).unwrap();
        assert_eq!(cost_in("omp", &path, 0), Some((0.0, 0.25)));
        fs::remove_file(path).unwrap();
    }

    /// cargo test --release how_long_a_large -- --ignored --nocapture
    #[test]
    #[ignore]
    fn how_long_a_large_conversation_takes() {
        let path = std::env::temp_dir().join("reynr-large.jsonl");
        let mut file = std::io::BufWriter::new(fs::File::create(&path).unwrap());
        let filler = "x".repeat(4000);
        for _ in 0..50_000 {
            writeln!(file, "{}", json!({ "type": "message", "timestamp": "2027-01-01T12:00:00.000Z", "text": filler, "message": { "usage": { "cost": { "total": 0.01 } } } })).unwrap();
        }
        drop(file);
        for what in ["whole", "again"] {
            let began = std::time::Instant::now();
            cost_in("omp", &path, 0);
            println!("{what}: {:?} for {} MB", began.elapsed(), path.metadata().unwrap().len() / 1_000_000);
        }
        fs::remove_file(path).unwrap();
    }
}
