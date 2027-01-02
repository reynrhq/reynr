//! Reads the conversation a CLI already saved on this computer, so its answers can be shown as
//! a formatted page. Read-only, and only when the user opens that page. Nothing is stored.
//!
//! The file formats are not documented by the CLIs, so anything unexpected is skipped.

use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::SystemTime;

/// Only the end of a long conversation is read.
const MAX_TAIL_BYTES: u64 = 6 * 1024 * 1024;
const MAX_TURNS: usize = 20;
const READ_STEP: u64 = 1024 * 1024;
/// Looking for earlier turns stops here once there is something to show.
const MAX_EARLIER_BYTES: u64 = 48 * 1024 * 1024;
/// Newest conversations of a folder that are read each time. Older ones only when their end is on the screen.
const MAX_CANDIDATES: usize = 12;
/// Codex keeps every folder's conversations together, so more files have to be looked at.
const MAX_CODEX_FILES: usize = 300;
const MATCH_WORDS: usize = 40;
/// A conversation with fewer words than this can be on a screen by chance.
const FEW_WORDS: usize = 10;
const SHORT_WORD: usize = 3;
/// Of the steps of a turn only the latest are kept; `tools` still counts all of them.
const MAX_STEPS: usize = 80;
const MAX_HELPERS: usize = 12;
const MAX_LABEL: usize = 240;
/// Share of those words that has to be on screen. Links and tables are drawn differently.
const ON_SCREEN: f32 = 0.6;

/// One thing the agent did or said on the way to its answer.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Step {
    /// read, search, run, edit, web, agent, think, say or other.
    pub kind: &'static str,
    pub label: String,
    /// The command, when the label only describes it.
    pub detail: Option<String>,
    pub at: Option<String>,
    pub ended: Option<String>,
    pub failed: bool,
    #[serde(skip)]
    id: String,
}

/// An agent started by the main one.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Helper {
    pub id: String,
    pub name: String,
    pub role: Option<String>,
    pub model: Option<String>,
    pub at: Option<String>,
    /// When it last wrote something.
    pub ended: Option<String>,
    pub done: bool,
    pub failed: bool,
    pub tools: usize,
    pub steps: Vec<Step>,
}

/// A finished answer after which the agent worked on by itself, such as when a command it had left in
/// the background came to its end.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Answered {
    /// Said on the way, before the next step, and not the end of an answer.
    pub remark: bool,
    pub reply: String,
    pub at: Option<String>,
    pub ended: Option<String>,
    pub tools: usize,
    pub steps: Vec<Step>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct ReplyTurn {
    /// The message as the terminal shows it, where that is not `prompt`.
    #[serde(skip)]
    drawn: Option<String>,
    pub prompt: String,
    /// What the agent wrote after its last tool call: the answer without the running commentary.
    pub reply: String,
    pub at: Option<String>,
    /// When something was last written in this turn.
    pub ended: Option<String>,
    pub tools: usize,
    pub steps: Vec<Step>,
    /// Only looked up for the latest turn.
    pub helpers: Vec<Helper>,
    /// Where it begins in the file. Without a prompt it began before that.
    pub from: u64,
    /// The next message came before the agent had finished its answer.
    pub cut: bool,
    /// The user stopped it, and nothing came after that.
    pub stopped: bool,
    /// Not the user but a restart of the CLI stopped it.
    pub lost: bool,
    /// Answers before `reply`. `tools` and `steps` are those after them.
    pub earlier: Vec<Answered>,
    /// When it went on after them.
    pub since: Option<String>,
    /// Asked beside the conversation, which goes on without it (omp's `?` and `/btw`).
    pub aside: bool,
    /// An `aside` that is still being answered.
    pub waits: bool,
}

impl ReplyTurn {
    /// The last answer that is there, also while it works on.
    pub fn answer(&self) -> &str {
        match self.earlier.last() {
            Some(before) if self.reply.is_empty() => &before.reply,
            _ => &self.reply,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Replies {
    /// Which conversation this is, to be passed back on the next read.
    pub id: String,
    pub turns: Vec<ReplyTurn>,
    /// There may be earlier turns than these.
    pub more: bool,
    /// How far the file was read.
    pub end: u64,
}

enum Entry {
    Prompt(String),
    /// The files of the pictures in the message before this, in their order, each with the mark that
    /// stands for it. Without one it is the next `[Image #1]`.
    Pictures(Vec<(Option<String>, String)>),
    Text(String),
    Think(String),
    Tool(Step),
    ToolEnd { id: String, failed: bool },
    /// Tools were asked for but have not started, as while the user is asked to allow them.
    Asked,
    /// The agent finished what it was asked.
    Done,
    /// Stopped by the user before the answer was complete.
    Stopped,
    /// The CLI was started again. What it was doing before, if anything, has ended without an answer.
    Restarted,
}

fn str_at<'a>(v: &'a Value, pointer: &str) -> &'a str {
    v.pointer(pointer).and_then(Value::as_str).unwrap_or("")
}

/// How the tags begin that the CLIs put around text of their own and that have no `_` in them.
const ADDED_TAGS: [&str; 10] =
    ["system-", "command-", "local-command", "task-", "bash-", "user-prompt", "teammate-", "session-", "new-", "fork-"];

/// Text the CLI adds to a message on its own starts with a tag such as `<system-reminder>`. HTML and
/// JSX that the user pasted start with one too, and are theirs.
fn typed_text(text: &str) -> Option<&str> {
    let text = text.trim();
    let added = text.strip_prefix('<').is_some_and(|rest| {
        let name = rest.split(|c: char| !(c.is_alphanumeric() || c == '_' || c == '-')).next().unwrap_or("");
        name.contains('_') || ADDED_TAGS.iter().any(|t| name.starts_with(t)) || ["skill", "INSTRUCTIONS", "inject", "btw"].contains(&name)
    });
    (!text.is_empty() && !added).then_some(text)
}

/// A CLI writes a picture down as a mark such as `[Image #1]`, and its file somewhere else. The chat
/// shows a picture where its path stands, as in the message that was sent.
/// This finds the next mark `[Image #1]` in a text, as the range it takes.
fn picture_mark(text: &str, from: usize) -> Option<std::ops::Range<usize>> {
    const OPEN: &str = "[Image #";
    let at = from + text[from..].find(OPEN)?;
    let number = at + OPEN.len();
    let digits = text[number..].bytes().take_while(u8::is_ascii_digit).count();
    let end = number + digits;
    if digits > 0 && text[end..].starts_with(']') { Some(at..end + 1) } else { picture_mark(text, number) }
}

/// Claude Code says it in a line of its own after the message. Large ones have their size behind the path.
fn claude_picture(text: &str) -> Option<String> {
    let said = text.strip_prefix("[Image: source: ").or(text.strip_prefix("[Image source: "))?;
    let path = said.split_once(", original ").map_or_else(|| said.trim_end().trim_end_matches(']'), |(path, _)| path);
    (!path.is_empty()).then(|| path.to_string())
}

/// Codex puts a tag with the path before the words, for each picture.
fn codex_prompt(texts: Vec<&str>) -> Vec<Entry> {
    let mut words: Vec<&str> = Vec::new();
    let mut files = Vec::new();
    let mut inside = false;
    for text in texts {
        let tag = text.trim();
        if let Some(rest) = tag.strip_prefix("<image name=").filter(|rest| rest.starts_with("[Image #")) {
            inside = !tag.ends_with("</image>");
            if let Some((mark, path)) = rest.split_once(" path=\"") {
                files.push((Some(mark.to_string()), path.split('"').next().unwrap_or_default().to_string()));
            }
        } else if inside {
            inside = tag != "</image>";
        } else {
            words.extend(typed_text(text).filter(|t| !t.starts_with("# AGENTS.md instructions")));
        }
    }
    if words.is_empty() { Vec::new() } else { vec![Entry::Prompt(words.join("\n\n")), Entry::Pictures(files)] }
}

/// omp leaves a gap in the words, and says elsewhere in the message what stood there.
fn omp_picture_prompt(message: &Value) -> Option<Vec<Entry>> {
    let parts = message["richText"].as_array()?;
    let mut files = Vec::new();
    let mut words = String::new();
    for part in parts {
        if part["type"] == "image" {
            let mark = format!("[Image #{}]", part["n"]);
            words += &mark;
            if let Some(path) = part["link"].as_str() {
                files.push((Some(mark), path.to_string()));
            }
        } else {
            words += part.as_str().unwrap_or_default();
        }
    }
    (!files.is_empty()).then(|| vec![Entry::Prompt(words.trim().to_string()), Entry::Pictures(files)])
}

fn between<'a>(text: &'a str, tag: &str) -> Option<&'a str> {
    let rest = text.split_once(&format!("<{tag}>"))?.1;
    Some(rest.split_once(&format!("</{tag}>"))?.0)
}

/// The most of an output that is shown, in letters. Its end says how it went.
const MAX_OUTPUT: usize = 8000;
/// What a command wrote that the user ran with `!`, as a block of code.
fn output_block(output: &str) -> Entry {
    let output = output.trim_matches(['\n', '\r']).trim_end();
    if output.is_empty() {
        return Entry::Text("(no output)".to_string());
    }
    let cut = output.char_indices().rev().nth(MAX_OUTPUT - 1).map_or(0, |(at, _)| at);
    let shown = &output[cut..];
    let shown = if cut > 0 { format!("…\n{}", shown.split_once('\n').map_or(shown, |(_, rest)| rest)) } else { shown.to_string() };
    let mut fence = "```".to_string();
    while shown.contains(&fence) {
        fence.push('`');
    }
    Entry::Text(format!("{fence}text\n{shown}\n{fence}"))
}
fn shell_command(command: &str) -> Entry {
    Entry::Prompt(format!("!{}", command.trim()))
}

/// The first line of a text, short enough for one row.
fn short(text: &str) -> String {
    let line = text.trim().lines().next().unwrap_or("").trim_end();
    match line.char_indices().nth(MAX_LABEL) {
        Some((cut, _)) => format!("{}…", &line[..cut]),
        None => line.to_string(),
    }
}

/// Last two parts of a path: enough to recognise the file.
fn short_path(path: &str) -> String {
    let parts: Vec<&str> = path.split(['/', '\\']).filter(|p| !p.is_empty()).collect();
    short(&parts[parts.len().saturating_sub(2)..].join("/"))
}

/// What a shell command is for, judged by the program it starts.
fn command_kind(command: &str) -> &'static str {
    let mut words = command.split_whitespace().skip_while(|w| w.contains('='));
    match (words.next().unwrap_or(""), words.next().unwrap_or("")) {
        ("cat" | "head" | "tail" | "less" | "bat" | "Get-Content", _) => "read",
        ("rg" | "grep" | "find" | "fd" | "ls" | "tree", _) | ("git", "grep") => "search",
        ("curl" | "wget", _) => "web",
        _ => "run",
    }
}

fn files_in_patch(patch: &str) -> String {
    let files: Vec<String> = patch
        .lines()
        .filter_map(|l| l.strip_prefix("*** ")?.split_once(" File: "))
        .map(|(_, path)| short_path(path))
        .collect();
    files.join(", ")
}

/// A tool call in words. The tools of the CLIs differ in name but not in what they do.
fn step(id: &str, name: &str, input: &Value) -> Step {
    let arg = |keys: &[&str]| keys.iter().find_map(|k| input[k].as_str()).filter(|v| !v.is_empty());
    let command = match &input["command"] {
        Value::Array(words) => words.last().and_then(Value::as_str),
        value => value.as_str(),
    }
    .or(input["cmd"].as_str());
    let path = arg(&["file_path", "path", "notebook_path"]).map(short_path);
    let mut detail = None;
    let (kind, label) = match name.to_ascii_lowercase().as_str() {
        "bash" | "powershell" | "exec_command" | "shell" | "shell_command" | "local_shell" => {
            let command = command.unwrap_or("");
            let label = match arg(&["description"]) {
                Some(text) => {
                    detail = Some(short(command));
                    short(text)
                }
                None => short(command),
            };
            (command_kind(command), label)
        }
        "read" | "view" | "view_image" => ("read", path.unwrap_or_default()),
        "grep" | "glob" | "toolsearch" => {
            ("search", short(arg(&["pattern", "query"]).unwrap_or_default()))
        }
        "edit" | "write" | "create" | "multiedit" | "notebookedit" | "str_replace_editor" => {
            ("edit", path.unwrap_or_default())
        }
        "apply_patch" => ("edit", files_in_patch(input.as_str().or(arg(&["input", "patch"])).unwrap_or(""))),
        "webfetch" | "web_fetch" | "websearch" | "web_search" => {
            ("web", short(arg(&["query", "url"]).unwrap_or_default()))
        }
        "agent" | "task" | "spawn_agent" => {
            ("agent", short(arg(&["description", "message", "prompt"]).unwrap_or_default()))
        }
        _ => ("other", String::new()),
    };
    let label = if label.is_empty() { short(name) } else { label };
    Step { kind, label, detail, id: id.to_string(), ..Step::default() }
}

/// What the user wrote. Claude Code puts tags around pasted text and around its own commands.
fn claude_prompt(text: &str) -> Option<String> {
    let text = text.trim();
    let between = |tag: &str| between(text, tag).map(str::trim);
    // A skill or a command of the user's own, which gets an answer. Built-in ones like /clear
    // begin with their name instead.
    if text.starts_with("<command-message>") {
        let name = between("command-name")?.trim_start_matches('/');
        let args = between("command-args").unwrap_or_default();
        return Some(format!("/{name} {args}").trim_end().to_string());
    }
    if !text.contains("<pasted_content") {
        return typed_text(text).map(str::to_string);
    }
    // What was pasted becomes a paragraph of its own.
    let mut parts: Vec<&str> = Vec::new();
    let mut rest = text;
    while let Some(at) = ["<pasted_content", "</pasted_content"].iter().filter_map(|tag| rest.find(tag)).min() {
        parts.push(rest[..at].trim());
        rest = rest[at..].split_once('>').map_or("", |(_, after)| after);
    }
    parts.push(rest.trim());
    parts.retain(|p| !p.is_empty());
    (!parts.is_empty()).then(|| parts.join("\n\n"))
}

fn claude_entries(line: &Value) -> Vec<Entry> {
    // Subagents have files of their own; older versions wrote them into this one.
    if line["isSidechain"] == true { Vec::new() } else { claude_agent_entries(line) }
}

fn claude_agent_entries(line: &Value) -> Vec<Entry> {
    let flag = |key: &str| line.get(key).and_then(Value::as_bool).unwrap_or(false);
    let content = &line["message"]["content"];
    if flag("isMeta") || flag("isCompactSummary") {
        let texts = content.as_array().into_iter().flatten().map(|b| str_at(b, "/text"));
        let pictures: Vec<_> = texts.filter_map(claude_picture).map(|path| (None, path)).collect();
        return if pictures.is_empty() { Vec::new() } else { vec![Entry::Pictures(pictures)] };
    }
    match str_at(line, "/type") {
        // What the user sent while it was working. Messages of other kinds are queued the same way.
        "attachment" if str_at(line, "/attachment/type") == "queued_command" => {
            let queued = &line["attachment"];
            let by_user = queued["origin"].is_null() || str_at(queued, "/origin/kind") == "human";
            let text = match &queued["prompt"] {
                Value::String(s) => s.clone(),
                blocks => blocks.as_array().into_iter().flatten().map(|b| str_at(b, "/text")).collect::<Vec<_>>().join("\n\n"),
            };
            match claude_prompt(&text) {
                Some(text) if by_user && str_at(queued, "/commandMode") == "prompt" => vec![Entry::Prompt(text)],
                _ => Vec::new(),
            }
        }
        // A command the user ran with `!`, and in the next line what it wrote.
        "user" if content.as_str().is_some_and(|t| t.starts_with("<bash-input>")) => {
            between(content.as_str().unwrap_or(""), "bash-input").map(shell_command).into_iter().collect()
        }
        "user" if content.as_str().is_some_and(|t| t.starts_with("<bash-stdout>")) => {
            let text = content.as_str().unwrap_or("");
            let part = |tag| between(text, tag).unwrap_or("").trim_end();
            vec![output_block(&format!("{}\n{}", part("bash-stdout"), part("bash-stderr")))]
        }
        "user" => {
            let blocks = content.as_array().map(Vec::as_slice).unwrap_or_default();
            let mut entries: Vec<Entry> = blocks
                .iter()
                .filter(|b| b["type"] == "tool_result")
                .map(|b| Entry::ToolEnd {
                    id: str_at(b, "/tool_use_id").to_string(),
                    failed: b["is_error"] == true,
                })
                .collect();
            let texts: Vec<String> = match content {
                Value::String(s) => claude_prompt(s).into_iter().collect(),
                _ => blocks
                    .iter()
                    .filter(|b| b["type"] == "text")
                    .map(|b| str_at(b, "/text"))
                    // Said to the model in place of a picture.
                    .filter(|t| !t.starts_with("[Image could not be processed: "))
                    .filter_map(claude_prompt)
                    .collect(),
            };
            match texts.first() {
                Some(first) if first.starts_with("[Request interrupted") => entries.push(Entry::Stopped),
                Some(_) => entries.push(Entry::Prompt(texts.join("\n\n"))),
                None => {}
            }
            entries
        }
        // Not from the model: Claude Code fills the place of an answer that a restart cut off.
        "assistant" if str_at(line, "/message/model") == "<synthetic>" && str_at(content, "/0/text") == "No response requested." => {
            vec![Entry::Restarted]
        }
        "assistant" => {
            let mut entries: Vec<Entry> = content
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|b| match str_at(b, "/type") {
                    "text" => Some(Entry::Text(str_at(b, "/text").to_string())),
                    // Words for the user that Claude Code keeps as a summary. The terminal shows them as an answer.
                    "thinking" if str_at(line, "/thinkingDisplay") == "updates" && !str_at(b, "/thinking").trim().is_empty() => {
                        Some(Entry::Text(str_at(b, "/thinking").to_string()))
                    }
                    "thinking" => Some(Entry::Think(str_at(b, "/thinking").to_string())),
                    "tool_use" => {
                        Some(Entry::Tool(step(str_at(b, "/id"), str_at(b, "/name"), &b["input"])))
                    }
                    _ => None,
                })
                .collect();
            if str_at(line, "/message/stop_reason") == "end_turn" {
                entries.push(Entry::Done);
            }
            entries
        }
        _ => Vec::new(),
    }
}

fn codex_entries(line: &Value) -> Vec<Entry> {
    let payload = &line["payload"];
    if str_at(line, "/type") == "event_msg" {
        return match str_at(payload, "/type") {
            "task_complete" => vec![Entry::Done],
            "turn_aborted" => vec![Entry::Stopped],
            _ => Vec::new(),
        };
    }
    if str_at(line, "/type") != "response_item" {
        return Vec::new();
    }
    let texts = |list: &str, kind: &str| -> Vec<&str> {
        payload[list]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|b| b["type"] == kind)
            .map(|b| str_at(b, "/text"))
            .collect()
    };
    let id = str_at(payload, "/call_id");
    match (str_at(payload, "/type"), str_at(payload, "/role")) {
        ("message", "user") if texts("content", "input_text").iter().any(|t| t.starts_with("<user_shell_command>")) => {
            let text = texts("content", "input_text").concat();
            let result = between(&text, "result").unwrap_or("");
            let output = result.split_once("Output:\n").map_or(result, |(_, output)| output);
            vec![shell_command(between(&text, "command").unwrap_or("")), output_block(output), Entry::Done]
        }
        ("message", "user") => {
            codex_prompt(texts("content", "input_text"))
        }
        ("message", "assistant") => {
            texts("content", "output_text").into_iter().map(|t| Entry::Text(t.to_string())).collect()
        }
        ("reasoning", _) => {
            texts("summary", "summary_text").into_iter().map(|t| Entry::Think(t.to_string())).collect()
        }
        ("web_search_call", _) => vec![Entry::Tool(step(id, "web_search", &payload["action"]))],
        (kind, _) if kind.ends_with("_call") => {
            let input = match (&payload["arguments"], &payload["input"], &payload["action"]) {
                (Value::String(json), ..) => serde_json::from_str(json).unwrap_or(Value::Null),
                (_, input, action) if input.is_null() => action.clone(),
                (_, input, _) => input.clone(),
            };
            let name = payload["name"].as_str().unwrap_or(kind.trim_end_matches("_call"));
            vec![Entry::Tool(step(id, name, &input))]
        }
        (kind, _) if kind.ends_with("_call_output") => {
            let output = str_at(payload, "/output");
            let code = output.split_once("Process exited with code ").map(|(_, rest)| rest);
            let failed = code.is_some_and(|c| !c.starts_with("0\n") && c != "0");
            vec![Entry::ToolEnd { id: id.to_string(), failed }]
        }
        _ => Vec::new(),
    }
}

fn copilot_entries(line: &Value) -> Vec<Entry> {
    // Subagents write to the same file.
    if line["data"]["parentToolCallId"].is_string() || line["agentId"].is_string() {
        return Vec::new();
    }
    copilot_agent_entries(line)
}

fn copilot_agent_entries(line: &Value) -> Vec<Entry> {
    let data = &line["data"];
    let id = str_at(data, "/toolCallId");
    match str_at(line, "/type") {
        "user.message" => typed_text(str_at(data, "/content"))
            .map(|t| {
                let files = data["attachments"].as_array().into_iter().flatten();
                let pictures = files.filter(|f| str_at(f, "/mimeType").starts_with("image/") && !str_at(f, "/path").is_empty());
                let placed = pictures.map(|f| (Some(format!("[image: {}]", str_at(f, "/displayName"))), str_at(f, "/path").to_string()));
                vec![Entry::Prompt(t.to_string()), Entry::Pictures(placed.collect())]
            })
            .unwrap_or_default(),
        "assistant.message" => {
            let mut entries = Vec::new();
            let thought = str_at(data, "/reasoningText");
            if !thought.trim().is_empty() {
                entries.push(Entry::Think(thought.to_string()));
            }
            let text = str_at(data, "/content");
            if !text.trim().is_empty() {
                entries.push(Entry::Text(text.to_string()));
            }
            let asked = data["toolRequests"].as_array().is_some_and(|t| !t.is_empty());
            entries.push(if asked { Entry::Asked } else { Entry::Done });
            entries
        }
        "tool.user_requested" if str_at(data, "/toolName") == "local_shell" => {
            vec![shell_command(str_at(data, "/arguments/command"))]
        }
        "tool.execution_complete" if data["isUserRequested"] == true => {
            let output = data.pointer("/result/content").or(data.pointer("/error/message")).and_then(Value::as_str);
            vec![output_block(output.unwrap_or("")), Entry::Done]
        }
        "tool.execution_start" => {
            vec![Entry::Tool(step(id, str_at(data, "/toolName"), &data["arguments"]))]
        }
        "tool.execution_complete" => {
            vec![Entry::ToolEnd { id: id.to_string(), failed: data["success"] == false }]
        }
        "subagent.completed" | "subagent.failed" => vec![Entry::Done],
        "abort" => vec![Entry::Stopped],
        _ => Vec::new(),
    }
}

fn omp_entries(line: &Value) -> Vec<Entry> {
    let message = &line["message"];
    if str_at(line, "/type") != "message" {
        return Vec::new();
    }
    let blocks = message["content"].as_array().map(Vec::as_slice).unwrap_or_default();
    match str_at(message, "/role") {
        // Messages omp adds on its own say so.
        "user" if matches!(str_at(message, "/attribution"), "" | "user") => {
            if let Some(entries) = omp_picture_prompt(message) {
                return entries;
            }
            let texts: Vec<&str> = match &message["content"] {
                Value::String(s) => typed_text(s).into_iter().collect(),
                _ => blocks
                    .iter()
                    .filter(|b| b["type"] == "text")
                    .filter_map(|b| typed_text(str_at(b, "/text")))
                    .collect(),
            };
            if texts.is_empty() { Vec::new() } else { vec![Entry::Prompt(texts.join("\n\n"))] }
        }
        "assistant" => {
            let mut entries: Vec<Entry> = blocks
                .iter()
                .filter_map(|b| match str_at(b, "/type") {
                    "text" => Some(Entry::Text(str_at(b, "/text").to_string())),
                    "thinking" => Some(Entry::Think(str_at(b, "/thinking").to_string())),
                    "toolCall" => {
                        Some(Entry::Tool(step(str_at(b, "/id"), str_at(b, "/name"), &b["arguments"])))
                    }
                    _ => None,
                })
                .collect();
            match str_at(message, "/stopReason") {
                "toolUse" => {}
                "aborted" => entries.push(Entry::Stopped),
                _ => entries.push(Entry::Done),
            }
            entries
        }
        "bashExecution" => {
            vec![shell_command(str_at(message, "/command")), output_block(str_at(message, "/output")), Entry::Done]
        }
        "toolResult" => vec![Entry::ToolEnd {
            id: str_at(message, "/toolCallId").to_string(),
            failed: message["isError"] == true,
        }],
        _ => Vec::new(),
    }
}

/// Antigravity names its tools and their values in its own way.
fn agy_step(id: &str, name: &str, args: &Value) -> Step {
    let path = json!({ "path": args["Path"] });
    match name {
        "run_command" => step(id, "bash", &json!({ "command": args["CommandLine"], "description": args["toolSummary"] })),
        "read_file" => step(id, "read", &path),
        "edit_file" | "write_file" => step(id, "edit", &path),
        "invoke_subagent" => step(id, "agent", &json!({ "description": args["Role"], "prompt": args["Prompt"] })),
        _ => step(id, name, args),
    }
}

/// One line per step. The results of the tools follow the step that called them, in the same order.
fn agy_entries(line: &Value) -> Vec<Entry> {
    let Some(index) = line["step_index"].as_u64() else { return Vec::new() };
    let content = str_at(line, "/content");
    match (str_at(line, "/source"), str_at(line, "/type")) {
        ("USER_EXPLICIT", "USER_INPUT") => {
            // What Antigravity adds, such as the time, comes after the request in tags of its own.
            let asked = content
                .split_once("<USER_REQUEST>")
                .and_then(|(_, rest)| rest.rsplit_once("</USER_REQUEST>"))
                .map_or_else(|| typed_text(content), |(text, _)| Some(text.trim()).filter(|t| !t.is_empty()));
            let media = line["media"].as_array().into_iter().flatten();
            // On Windows it writes C:/a/b.png. The chat knows a path there by its backslashes.
            let path = |uri: &str| if uri.get(1..3) == Some(":/") { uri.replace('/', "\\") } else { uri.to_string() };
            let files: Vec<_> = media
                .filter(|m| str_at(m, "/mime_type").starts_with("image/") && !str_at(m, "/uri").is_empty())
                .enumerate()
                .map(|(n, m)| (Some(format!("[Image #{}]", n + 1)), path(str_at(m, "/uri"))))
                .collect();
            let marks = files.iter().filter_map(|(mark, _)| mark.as_deref());
            let words = asked.into_iter().chain(marks).collect::<Vec<_>>().join(" ");
            if words.is_empty() { Vec::new() } else { vec![Entry::Prompt(words), Entry::Pictures(files)] }
        }
        ("MODEL", "PLANNER_RESPONSE") => {
            let calls = line["tool_calls"].as_array().map(Vec::as_slice).unwrap_or_default();
            let mut entries = Vec::new();
            if let Some(thought) = line["thinking"].as_str() {
                entries.push(Entry::Think(thought.to_string()));
            }
            if !content.trim().is_empty() {
                entries.push(Entry::Text(content.to_string()));
            }
            entries.extend(calls.iter().zip(index + 1..).map(|(call, result)| {
                Entry::Tool(agy_step(&result.to_string(), str_at(call, "/name"), &call["args"]))
            }));
            match str_at(line, "/status") {
                "CANCELED" => entries.push(Entry::Stopped),
                "DONE" if calls.is_empty() => entries.push(Entry::Done),
                _ => {}
            }
            entries
        }
        ("MODEL", _) => {
            let status = str_at(line, "/status");
            let failed = matches!(status, "ERROR" | "INVALID" | "CANCELED") || line["exit_code"].as_i64().is_some_and(|code| code != 0);
            let end = Entry::ToolEnd { id: index.to_string(), failed };
            if status == "CANCELED" { vec![end, Entry::Stopped] } else { vec![end] }
        }
        // News from a subagent or a command left in the background: it works on.
        ("SYSTEM", "SYSTEM_MESSAGE") => vec![Entry::Asked],
        _ => Vec::new(),
    }
}

/// Part of a file, with the place of each line in it.
#[derive(Default)]
struct Part {
    bytes: Vec<u8>,
    start: u64,
    end: u64,
}

impl Part {
    /// Each whole line with its place. Read one at a time: together they take many times the room of the text.
    fn lines(&self) -> impl Iterator<Item = (u64, Value)> + '_ {
        let mut next = self.start;
        self.bytes.split(|&b| b == b'\n').enumerate().filter_map(move |(i, line)| {
            let at = next;
            next += line.len() as u64 + 1;
            // The first line is incomplete after a cut, and the last one while it is being written.
            if i == 0 && self.start > 0 {
                return None;
            }
            Some((at, serde_json::from_slice(line).ok()?))
        })
    }
}

/// What was read from a file, for as long as nothing is written to it.
struct Kept<T>(Mutex<Vec<(PathBuf, (u64, SystemTime), T)>>);
/// More conversations than that are not looked at again and again.
const MAX_KEPT: usize = 24;

impl<T: Clone> Kept<T> {
    const fn new() -> Self {
        Kept(Mutex::new(Vec::new()))
    }

    fn get(&self, path: &Path, read: impl FnOnce() -> T) -> T {
        // Before it is read: what is written meanwhile makes it another one.
        let Some(now) = fs::metadata(path).ok().and_then(|m| Some((m.len(), m.modified().ok()?))) else { return read() };
        let lock = || self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((_, _, kept)) = lock().iter().find(|(p, at, _)| p == path && *at == now) {
            return kept.clone();
        }
        let fresh = read();
        let mut all = lock();
        all.retain(|(p, ..)| p != path);
        if all.len() >= MAX_KEPT {
            all.remove(0);
        }
        all.push((path.to_path_buf(), now, fresh.clone()));
        fresh
    }
}

/// The beginning of a conversation that Codex keeps in other files: of each one, how much belongs to it.
type Base = Vec<(PathBuf, u64)>;

/// Codex goes back in a conversation, or forks it, by beginning a new file. That one only says up to
/// which byte of which conversation it goes on from.
fn codex_base(path: &Path) -> Base {
    static KEPT: LazyLock<Mutex<HashMap<PathBuf, Base>>> = LazyLock::new(Mutex::default);
    if !path.file_name().is_some_and(|n| n.to_string_lossy().starts_with("rollout-")) {
        return Base::new();
    }
    if let Some(base) = KEPT.lock().unwrap_or_else(|e| e.into_inner()).get(path) {
        return base.clone();
    }
    // Its first line is written once. Before that there is nothing to remember.
    let Some(first) = first_line(path) else { return Base::new() };
    let mut base = Base::new();
    let mut at = first;
    let mut seen = vec![path.to_path_buf()];
    while seen.len() < 20 {
        let from = &at["payload"]["history_base"];
        let (Some(thread), Some(end)) = (text_at(from, "thread_id"), from["end_byte_offset"].as_u64()) else { break };
        let Some(root) = path.ancestors().find(|p| p.file_name().is_some_and(|n| n == "sessions")).and_then(Path::parent) else { break };
        let ends_a_line = |p: &PathBuf| {
            let mut byte = [0];
            let read = File::open(p).and_then(|mut f| f.seek(SeekFrom::Start(end.saturating_sub(1))).and_then(|_| f.read_exact(&mut byte)));
            read.is_ok() && byte == *b"\n"
        };
        let named = |p: &PathBuf| p.file_name().is_some_and(|n| n.to_string_lossy().contains(&thread));
        let mut files: Vec<PathBuf> = codex_sessions(root).into_iter().filter(|p| named(p) && !seen.contains(p) && ends_a_line(p)).collect();
        // Which one is meant must be certain.
        let (Some(file), true) = (files.pop(), files.is_empty()) else { break };
        let Some(next) = first_line(&file) else { break };
        base.insert(0, (file.clone(), end));
        seen.push(file);
        at = next;
    }
    KEPT.lock().unwrap_or_else(|e| e.into_inner()).insert(path.to_path_buf(), base.clone());
    base
}

/// The last `size` bytes before `before`, or before the end of the conversation. Places are counted
/// from its beginning, also when that is in another file.
fn read_part(path: &Path, before: Option<u64>, size: u64) -> Part {
    let mut files = codex_base(path);
    files.push((path.to_path_buf(), path.metadata().map(|m| m.len()).unwrap_or(0)));
    let len = files.iter().map(|(_, len)| len).sum();
    let stop = before.unwrap_or(len).min(len);
    let start = stop.saturating_sub(size);
    // Room in whole steps and never grown: every other size is a block that the system keeps after use.
    let mut bytes = Vec::with_capacity((((stop - start) / READ_STEP + 1) * READ_STEP) as usize);
    let mut begins = 0;
    for (file, len) in files {
        let (from, to) = (start.max(begins), stop.min(begins + len));
        if from < to {
            let read = File::open(file).and_then(|mut f| {
                f.seek(SeekFrom::Start(from - begins))?;
                f.take(to - from).read_to_end(&mut bytes)
            });
            if read.is_err() {
                return Part { start, end: start, ..Part::default() };
            }
        }
        begins += len;
    }
    let whole = bytes.iter().rposition(|&b| b == b'\n').map_or(0, |i| i as u64 + 1);
    Part { bytes, start, end: start + whole }
}

/// The lines at the end of a file.
fn read_lines(path: &Path) -> Vec<Value> {
    read_part(path, None, MAX_TAIL_BYTES).lines().map(|(_, line)| line).collect()
}

#[derive(Default)]
struct Reader {
    turns: Vec<ReplyTurn>,
    tool_since_text: bool,
    done: bool,
    stopped: bool,
    /// Where the last finished answer ended: steps, letters of the reply, tools and time.
    answered: Option<(usize, usize, usize, Option<String>)>,
    /// omp keeps what was left behind by going back. How many turns there were at each line.
    lines: HashMap<String, usize>,
    /// Where the line that is added begins.
    from: u64,
}

/// What it said after its last tool is the answer itself, not a step towards it.
fn only_steps(steps: &mut Vec<Step>) {
    let last_tool = steps.iter().rposition(|s| s.kind != "say" && s.kind != "think");
    let mut i = 0;
    steps.retain(|s| {
        i += 1;
        s.kind != "say" || last_tool.is_some_and(|last| i <= last)
    });
    steps.drain(..steps.len().saturating_sub(MAX_STEPS));
}

/// It works on after it said something. That stays as it was, whether it was a finished answer or not.
fn keep_answer(turn: &mut ReplyTurn, (steps, letters, tools, ended): (usize, usize, usize, Option<String>), remark: bool, now: &Option<String>) {
    let later = turn.steps.split_off(steps.min(turn.steps.len()));
    let since = later.iter().find_map(|s| s.at.clone()).or(now.clone());
    turn.earlier.push(Answered {
        remark,
        reply: turn.reply[..letters].to_string(),
        at: turn.since.take().or(turn.at.clone()),
        ended,
        tools,
        steps: std::mem::replace(&mut turn.steps, later),
    });
    turn.reply.clear();
    turn.tools -= tools;
    turn.since = since;
}

impl Reader {
    fn add(&mut self, line: &Value, parse: fn(&Value) -> Vec<Entry>) {
        let at = line["timestamp"].as_str().or(line["created_at"].as_str()).map(str::to_string);
        let entries = parse(line);
        // Only omp has lines of this type.
        if line["type"] == "message" && entries.iter().any(|e| matches!(e, Entry::Prompt(_))) {
            if let Some(&turns) = line["parentId"].as_str().and_then(|id| self.lines.get(id)) {
                self.turns.truncate(turns);
            }
        }
        self.add_entries(entries, at);
        if let (true, Some(id)) = (line["parentId"].is_string(), line["id"].as_str()) {
            self.lines.insert(id.to_string(), self.turns.len());
        }
    }

    fn add_entries(&mut self, entries: Vec<Entry>, at: Option<String>) {
        for entry in entries {
            if matches!(entry, Entry::Restarted) && self.done {
                continue;
            }
            if let Entry::Pictures(files) = entry {
                let Some(turn) = self.turns.last_mut().filter(|_| !files.is_empty()) else { continue };
                turn.drawn = Some(turn.prompt.clone());
                let mut from = 0;
                for (mark, path) in files {
                    let at = match mark {
                        Some(mark) => turn.prompt[from..].find(&mark).map(|at| from + at..from + at + mark.len()),
                        None => picture_mark(&turn.prompt, from),
                    };
                    let Some(at) = at else { continue };
                    let path = format!("\"{path}\"");
                    from = at.start + path.len();
                    turn.prompt.replace_range(at, &path);
                }
                continue;
            }
            let entry_stops = matches!(entry, Entry::Stopped | Entry::Restarted);
            let stopped = std::mem::replace(&mut self.stopped, entry_stops);
            let finished = std::mem::replace(&mut self.done, matches!(entry, Entry::Done) || entry_stops) && !stopped;
            if let Entry::Prompt(prompt) = entry {
                self.tool_since_text = false;
                self.answered = None;
                if let Some(turn) = self.turns.last_mut() {
                    turn.cut = !finished;
                }
                self.turns.push(ReplyTurn {
                    prompt,
                    at: at.clone(),
                    ended: at.clone(),
                    from: self.from,
                    ..ReplyTurn::default()
                });
                continue;
            }
            let Some(turn) = self.turns.last_mut() else { continue };
            turn.ended = at.clone().or(turn.ended.take());
            if matches!(entry, Entry::Tool(_) | Entry::Asked) {
                let said = (!self.tool_since_text && !turn.reply.is_empty())
                    .then(|| (turn.steps.len(), turn.reply.len(), turn.tools, turn.steps.last().and_then(|s| s.at.clone())));
                let finished = self.answered.take();
                let remark = finished.is_none();
                if let Some(answered) = finished.or(said) {
                    keep_answer(turn, answered, remark, &at);
                }
            }
            match entry {
                Entry::Stopped | Entry::Restarted => {
                    turn.stopped = true;
                    turn.lost = matches!(entry, Entry::Restarted);
                }
                Entry::Tool(_) | Entry::Text(_) | Entry::Asked => {
                    turn.stopped = false;
                    turn.lost = false;
                }
                _ => {}
            }
            match entry {
                Entry::Done if !self.tool_since_text && !turn.reply.is_empty() => {
                    self.answered = Some((turn.steps.len(), turn.reply.len(), turn.tools, at.clone()));
                }
                Entry::Asked => self.tool_since_text = true,
                Entry::Tool(step) => {
                    self.tool_since_text = true;
                    turn.tools += 1;
                    turn.steps.push(Step { at: at.clone(), ..step });
                }
                Entry::ToolEnd { id, failed } => {
                    // It may have been started before something that was said meanwhile.
                    let before = turn.earlier.iter_mut().flat_map(|a| a.steps.iter_mut());
                    if let Some(step) = before.chain(turn.steps.iter_mut()).rev().find(|s| s.id == id && !id.is_empty()) {
                        step.ended = at.clone();
                        step.failed = failed;
                    }
                }
                Entry::Think(text) if !text.trim().is_empty() => turn.steps.push(Step {
                    kind: "think",
                    label: short(text.trim().trim_matches('*')),
                    at: at.clone(),
                    ended: at.clone(),
                    ..Step::default()
                }),
                Entry::Text(text) => {
                    if std::mem::take(&mut self.tool_since_text) {
                        turn.reply.clear();
                    }
                    if !turn.reply.is_empty() {
                        turn.reply.push_str("\n\n");
                    }
                    turn.reply.push_str(text.trim());
                    turn.steps.push(Step {
                        kind: "say",
                        label: short(&text),
                        at: at.clone(),
                        ended: at.clone(),
                        ..Step::default()
                    });
                }
                _ => {}
            }
        }
    }

    fn finish(mut self) -> Vec<ReplyTurn> {
        self.turns.drain(..self.turns.len().saturating_sub(MAX_TURNS));
        for turn in &mut self.turns {
            turn.earlier.iter_mut().for_each(|a| only_steps(&mut a.steps));
            only_steps(&mut turn.steps);
        }
        self.turns
    }

    /// Everything a subagent did, whatever it was asked on the way.
    fn into_helper(self, helper: Helper) -> Helper {
        let done = self.done;
        let turns = self.finish();
        let mut steps: Vec<Step> = Vec::new();
        for turn in &turns {
            for a in &turn.earlier {
                steps.extend(a.steps.iter().cloned());
                steps.push(Step { kind: "say", label: short(&a.reply), at: a.ended.clone(), ended: a.ended.clone(), ..Step::default() });
            }
            steps.extend(turn.steps.iter().cloned());
        }
        steps.drain(..steps.len().saturating_sub(MAX_STEPS));
        Helper {
            at: helper.at.or(turns.first().and_then(|t| t.at.clone())),
            ended: turns.last().and_then(|t| t.ended.clone()),
            done: helper.done || done,
            tools: turns.iter().map(|t| t.tools + t.earlier.iter().map(|a| a.tools).sum::<usize>()).sum(),
            steps,
            ..helper
        }
    }
}

/// The turns in a part of the file, and whether there may be earlier ones.
fn turns_in(part: &Part, mut reader: Reader, parse: fn(&Value) -> Vec<Entry>) -> (Vec<ReplyTurn>, bool) {
    for (from, line) in part.lines() {
        reader.from = from;
        reader.add(&line, parse);
    }
    let more = part.start > 0 || reader.turns.len() > MAX_TURNS;
    (reader.finish(), more)
}

fn read_replies_in(id: String, path: &Path, parse: fn(&Value) -> Vec<Entry>) -> Replies {
    static KEPT: Kept<Replies> = Kept::new();
    Replies { id, ..KEPT.get(path, || read_end(path, parse)) }
}

fn read_end(path: &Path, parse: fn(&Value) -> Vec<Entry>) -> Replies {
    let part = read_part(path, None, MAX_TAIL_BYTES);
    let mut reader = Reader::default();
    if part.start > 0 {
        // A long turn may have started before the part that is read.
        reader.turns.push(ReplyTurn { from: part.start, ..ReplyTurn::default() });
    }
    let (mut turns, more) = turns_in(&part, reader, parse);
    if part.start > 0 && turns.len() > 1 && turns[0].prompt.is_empty() {
        turns.remove(0);
    }
    Replies { id: String::new(), turns, more, end: part.end }
}

/// The turns just before a place in the file. Pictures make some of them very large, so it looks
/// further back until there are enough.
fn read_earlier(id: String, path: &Path, parse: fn(&Value) -> Vec<Entry>, before: u64) -> Replies {
    let mut size = MAX_TAIL_BYTES;
    loop {
        let part = read_part(path, Some(before), size);
        let (turns, more) = turns_in(&part, Reader::default(), parse);
        if part.start == 0 || turns.len() >= MAX_TURNS || (!turns.is_empty() && size >= MAX_EARLIER_BYTES) {
            return Replies { id, turns, more, end: part.end };
        }
        size *= 2;
    }
}

/// A file that long is not an answer.
const MAX_ASIDE_BYTES: u64 = 1024 * 1024;
/// One that was not finished by then never will be.
const ASIDE_MS: i64 = 120_000;

/// What the user asked omp with `?` or `/btw`: `<conversation>/btw-history/entry-*.json`.
fn omp_asides(conversation: &Path) -> Vec<ReplyTurn> {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64);
    let mut asides: Vec<ReplyTurn> = fs::read_dir(conversation.with_extension("").join("btw-history"))
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e == "json") && fs::metadata(p).is_ok_and(|m| m.len() <= MAX_ASIDE_BYTES))
        .filter_map(|p| {
            let entry: Value = serde_json::from_slice(&fs::read(p).ok()?).ok()?;
            let asked = entry["createdAt"].as_i64()?;
            let answer = str_at(&entry, "/answer").trim().to_string();
            Some(ReplyTurn {
                prompt: format!("? {}", text_at(&entry, "question")?),
                waits: answer.is_empty() && entry["status"] != "complete" && now - asked < ASIDE_MS,
                reply: answer,
                at: Some(time_of(asked)),
                ended: Some(time_of(entry["updatedAt"].as_i64().unwrap_or(asked))),
                aside: true,
                ..ReplyTurn::default()
            })
        })
        .collect();
    asides.sort_by(|a, b| a.at.cmp(&b.at));
    asides
}

/// Puts them in the order in which they were asked. One that was asked while the agent worked comes after
/// that turn, which goes on above it. `until`: the turns are an earlier page that ends there.
fn put_asides(replies: &mut Replies, asides: Vec<ReplyTurn>, until: Option<&str>) {
    if replies.more && replies.turns.is_empty() {
        return;
    }
    let real = std::mem::take(&mut replies.turns);
    // Of a turn that began before the part that was read, only the steps have a time.
    let begins = real.first().and_then(|t| t.at.clone().or_else(|| t.steps.iter().find_map(|s| s.at.clone())));
    let mut places: Vec<Vec<ReplyTurn>> = vec![Vec::new(); real.len() + 1];
    for aside in asides {
        if until.is_some_and(|until| aside.at.as_deref() >= Some(until)) || (replies.more && aside.at < begins) {
            continue;
        }
        let place = real.iter().position(|t| t.at.is_some() && aside.at < t.at).unwrap_or(real.len());
        // Earlier pages are read from the place of the first turn.
        places[if replies.more { place.max(1) } else { place }].push(aside);
    }
    let mut from = 0;
    let mut real = real.into_iter();
    for asides in places {
        // A line is longer than there are asides, so no two turns have the same place.
        for mut aside in asides {
            aside.from = from;
            from += 1;
            replies.turns.push(aside);
        }
        if let Some(turn) = real.next() {
            from = turn.from + 1;
            replies.turns.push(turn);
        }
    }
}

/// When the line at this place of the file was written.
fn time_at(path: &Path, place: u64) -> Option<String> {
    let mut file = File::open(path).ok()?;
    file.seek(SeekFrom::Start(place)).ok()?;
    let mut line = String::new();
    BufReader::new(file.take(MAX_TAIL_BYTES)).read_line(&mut line).ok()?;
    text_at(&serde_json::from_str(&line).ok()?, "timestamp")
}

fn with_asides(mut replies: Replies, command: &str, cwd: &str, before: Option<u64>) -> Replies {
    if command != "omp" {
        return replies;
    }
    let path = conversations(command, cwd, Some(&replies.id))
        .and_then(|(_, files, _)| files.into_iter().find(|p| conversation_id(p).as_deref() == Some(&replies.id)));
    if let Some(path) = path {
        let until = before.and_then(|place| time_at(&path, place));
        put_asides(&mut replies, omp_asides(&path), until.as_deref());
    }
    replies
}

fn text_at(v: &Value, key: &str) -> Option<String> {
    v[key].as_str().filter(|t| !t.is_empty()).map(str::to_string)
}

fn read_helper(path: &Path, parse: fn(&Value) -> Vec<Entry>, helper: Helper) -> Helper {
    let lines = read_lines(path);
    let mut reader = Reader { turns: vec![ReplyTurn::default()], ..Reader::default() };
    let mut model = None;
    for line in &lines {
        model = model
            .or_else(|| text_at(&line["message"], "model"))
            .or_else(|| text_at(line, "model"))
            .or_else(|| (line["type"] == "turn_context").then(|| text_at(&line["payload"], "model"))?);
        reader.add(line, parse);
    }
    // Claude Code first copies notes of the main conversation, with their old times.
    let begins = lines.iter().position(|l| l["type"] == "user").unwrap_or(0);
    let at = lines[begins.min(lines.len())..].iter().find_map(|l| text_at(l, "timestamp")).or(helper.at.clone());
    // Stopped by the user, it ends without an answer.
    let stopped = lines
        .iter()
        .rfind(|l| l["type"] == "user" || l["type"] == "assistant")
        .is_some_and(|l| l["message"]["content"][0]["text"].as_str().is_some_and(|t| t.starts_with("[Request interrupted")));
    reader.into_helper(Helper { model: model.or(helper.model.clone()), at, done: helper.done || stopped, ..helper })
}

/// Claude Code: `<conversation>/subagents/agent-*.jsonl`, each with a `.meta.json` beside it.
fn claude_helpers(conversation: &Path, since: &str) -> Vec<Helper> {
    let files = newest_first(jsonl_in(&conversation.with_extension("").join("subagents")));
    files
        .into_iter()
        .take(MAX_HELPERS)
        .filter_map(|path| {
            let meta: Value = fs::read(path.with_extension("meta.json"))
                .ok()
                .and_then(|b| serde_json::from_slice(&b).ok())
                .unwrap_or(Value::Null);
            // Forks and other internal helpers have no description to show.
            let name = text_at(&meta, "description")?;
            let helper = Helper {
                id: path.file_stem()?.to_string_lossy().into_owned(),
                name,
                role: text_at(&meta, "agentType"),
                model: text_at(&meta, "model"),
                done: meta["finished"] == true,
                ..Helper::default()
            };
            Some(read_helper(&path, claude_agent_entries, helper))
        })
        .filter(|h| h.ended.as_deref().is_some_and(|t| t >= since))
        .collect()
}

/// Codex: a conversation of its own that names the one it came from.
fn codex_helpers(root: &Path, parent: &str, since: &str) -> Vec<Helper> {
    newest_first(codex_sessions(root))
        .into_iter()
        .take(MAX_CODEX_FILES)
        .filter_map(|path| {
            let meta = first_line(&path)?["payload"].take();
            if meta["parent_thread_id"] != parent {
                return None;
            }
            let helper = Helper {
                id: text_at(&meta, "id")?,
                name: text_at(&meta, "agent_nickname").unwrap_or_else(|| "Agent".into()),
                role: str_at(&meta, "/source/subagent/thread_spawn/agent_role")
                    .split_whitespace()
                    .next()
                    .map(str::to_string),
                ..Helper::default()
            };
            Some(read_helper(&path, codex_entries, helper))
        })
        .filter(|h| h.ended.as_deref().is_some_and(|t| t >= since))
        .take(MAX_HELPERS)
        .collect()
}

/// Antigravity: conversations of their own, named in the results of the steps that started them.
fn agy_helpers(root: &Path, conversation: &Path, since: &str) -> Vec<Helper> {
    let lines = read_lines(conversation);
    let mut found = Vec::new();
    for (at, line) in lines.iter().enumerate().filter(|(_, l)| str_at(l, "/created_at") >= since) {
        for (i, call) in line["tool_calls"].as_array().into_iter().flatten().enumerate() {
            let result = lines.get(at + 1 + i).filter(|r| r["step_index"].as_u64() == line["step_index"].as_u64().map(|n| n + 1 + i as u64));
            let ids = result.map(|r| str_at(r, "/content")).filter(|_| call["name"] == "invoke_subagent").unwrap_or_default();
            for id in ids.split("\"conversationId\": \"").skip(1).filter_map(|rest| rest.split('"').next()) {
                if !crate::usage::is_plain_id(id) {
                    continue;
                }
                let helper = Helper {
                    id: id.to_string(),
                    name: text_at(&call["args"], "Role").unwrap_or_else(|| "Agent".into()),
                    role: text_at(&call["args"], "TypeName"),
                    at: text_at(line, "created_at"),
                    ..Helper::default()
                };
                found.push(read_helper(&agy_file(root, id), agy_entries, helper));
            }
        }
    }
    found.truncate(MAX_HELPERS);
    found
}

/// Copilot: lines of the same file that carry the subagent's id.
fn copilot_helpers(conversation: &Path, since: &str) -> Vec<Helper> {
    let mut found: Vec<(Helper, Reader)> = Vec::new();
    for line in &read_lines(conversation) {
        let Some(id) = line["agentId"].as_str() else { continue };
        let data = &line["data"];
        if line["type"] == "subagent.started" {
            let helper = Helper {
                id: id.to_string(),
                name: text_at(data, "agentDescription")
                    .or(text_at(data, "agentDisplayName"))
                    .unwrap_or_default(),
                role: text_at(data, "agentName"),
                model: text_at(data, "model"),
                at: text_at(line, "timestamp"),
                ..Helper::default()
            };
            let reader = Reader { turns: vec![ReplyTurn::default()], ..Reader::default() };
            found.push((helper, reader));
        } else if let Some((helper, reader)) = found.iter_mut().find(|(h, _)| h.id == id) {
            helper.failed |= line["type"] == "subagent.failed";
            reader.add(line, copilot_agent_entries);
        }
    }
    let mut helpers: Vec<Helper> = found
        .into_iter()
        .map(|(helper, reader)| reader.into_helper(helper))
        .filter(|h| h.ended.as_deref().or(h.at.as_deref()).is_some_and(|t| t >= since))
        .collect();
    helpers.drain(..helpers.len().saturating_sub(MAX_HELPERS));
    helpers
}

fn letters(text: &str) -> String {
    text.chars().filter(|c| c.is_alphanumeric()).collect()
}

/// How much of the end of a conversation is visible in the terminal, from 0 to 1. Only letters
/// are compared: the CLI wraps lines and draws Markdown in its own way.
fn on_screen(turns: &[ReplyTurn], screen: &Screen) -> f32 {
    seen(&tail_words(turns), screen)
}

/// What the terminal shows, as `seen` compares it.
struct Screen {
    letters: String,
    words: HashSet<String>,
}

impl Screen {
    fn new(text: &str) -> Self {
        Screen { letters: letters(text), words: text.split_whitespace().map(letters).collect() }
    }

    /// Whether these words are there. Each may be broken at the end of a line, so letters are enough where
    /// there are many words. Of a few, the short ones must stand alone: "hi" is also in "anything".
    fn has<'a>(&'a self, words: &'a [String]) -> impl Iterator<Item = bool> + 'a {
        let few = words.len() < FEW_WORDS;
        words.iter().map(move |w| if few && w.chars().count() <= SHORT_WORD { self.words.contains(w) } else { self.letters.contains(w.as_str()) })
    }
}

fn tail_words(turns: &[ReplyTurn]) -> Vec<String> {
    // Short messages such as "yes" are the same in many conversations, so earlier turns count too.
    let mut tail: Vec<String> = Vec::new();
    for turn in turns.iter().rev() {
        let words: Vec<String> = turn
            .drawn
            .as_ref()
            .unwrap_or(&turn.prompt)
            .split_whitespace()
            .chain(turn.earlier.iter().flat_map(|a| a.reply.split_whitespace()))
            .chain(turn.reply.split_whitespace())
            .map(letters)
            .filter(|w| !w.is_empty())
            .collect();
        let room = MATCH_WORDS - tail.len();
        tail.extend(words.into_iter().rev().take(room));
        if tail.len() >= MATCH_WORDS / 2 {
            break;
        }
    }
    tail
}

fn seen(words: &[String], screen: &Screen) -> f32 {
    if words.is_empty() {
        return 0.0;
    }
    screen.has(words).filter(|there| *there).count() as f32 / words.len() as f32
}

fn newest_first(mut files: Vec<PathBuf>) -> Vec<PathBuf> {
    files.sort_by_cached_key(|p| {
        std::cmp::Reverse(p.metadata().and_then(|m| m.modified()).unwrap_or(SystemTime::UNIX_EPOCH))
    });
    files
}

fn jsonl_in(dir: &Path) -> Vec<PathBuf> {
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e == "jsonl"))
        .collect()
}

/// Claude Code keeps one folder per project, named after its path.
fn claude_files(root: &Path, cwd: &Path) -> Vec<PathBuf> {
    let name: String = cwd
        .to_string_lossy()
        .encode_utf16()
        .map(|u| match u8::try_from(u) {
            Ok(b) if b.is_ascii_alphanumeric() => b as char,
            _ => '-',
        })
        .collect();
    let mut files = newest_first(jsonl_in(&root.join("projects").join(&name)));
    files.truncate(MAX_CODEX_FILES);
    files
}

fn codex_sessions(root: &Path) -> Vec<PathBuf> {
    // sessions/2026/12/22/rollout-….jsonl
    let mut dirs = vec![root.join("sessions")];
    let mut files = Vec::new();
    while let Some(dir) = dirs.pop() {
        files.extend(jsonl_in(&dir));
        dirs.extend(
            fs::read_dir(&dir)
                .into_iter()
                .flatten()
                .flatten()
                .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
                .map(|e| e.path()),
        );
    }
    files
}

/// Windows writes the same folder with either slash, any letter case, and sometimes `\\\\?\\` in front.
fn same_folder(recorded: &str, cwd: &Path) -> bool {
    if !cfg!(windows) {
        return Path::new(recorded) == cwd;
    }
    let plain = |p: &str| {
        let p = p.replace('/', "\\").to_lowercase();
        p.strip_prefix(r"\\?\").unwrap_or(&p).trim_end_matches('\\').to_string()
    };
    plain(recorded) == plain(&cwd.to_string_lossy())
}

/// Conversation files of Codex in any folder, newest first.
pub fn newest_codex_sessions(count: usize) -> Vec<PathBuf> {
    let Some(root) = cli_home("CODEX_HOME", ".codex") else { return Vec::new() };
    newest_first(codex_sessions(&root)).into_iter().take(count).collect()
}

fn codex_files(root: &Path, cwd: &Path) -> Vec<PathBuf> {
    newest_first(codex_sessions(root))
        .into_iter()
        .take(MAX_CODEX_FILES)
        .filter(|path| {
            first_line(path).is_some_and(|v| {
                same_folder(str_at(&v, "/payload/cwd"), cwd)
                    && !v["payload"]["parent_thread_id"].is_string()
            })
        })
        .collect()
}

/// Copilot CLI keeps one folder per conversation, with the working folder in the first line.
fn copilot_files(root: &Path, cwd: &Path) -> Vec<PathBuf> {
    let files = fs::read_dir(root.join("session-state"))
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path().join("events.jsonl"))
        .filter(|p| p.is_file())
        .collect();
    newest_first(files)
        .into_iter()
        .take(MAX_CODEX_FILES)
        .filter(|path| {
            first_line(path).is_some_and(|v| same_folder(str_at(&v, "/data/context/cwd"), cwd))
        })
        .collect()
}

fn omp_sessions(root: &Path) -> Vec<PathBuf> {
    let folders = fs::read_dir(root.join("sessions")).into_iter().flatten().flatten();
    folders.flat_map(|folder| jsonl_in(&folder.path())).collect()
}

/// omp writes the working folder after a line with the title, and shortens links such as /private/tmp.
/// Started in the home folder, it goes to a temporary folder by itself and records that one.
fn omp_files(root: &Path, cwd: &Path, home: Option<&Path>) -> Vec<PathBuf> {
    let at_home = home.is_some_and(|home| same_folder(&home.to_string_lossy(), cwd));
    let temporary = |folder: &str| {
        let name = folder.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or_default();
        name.eq_ignore_ascii_case("tmp") || name.eq_ignore_ascii_case("temp") || Path::new(folder) == std::env::temp_dir()
    };
    newest_first(omp_sessions(root))
        .into_iter()
        .take(MAX_CODEX_FILES)
        .filter(|path| {
            let Ok(file) = File::open(path) else { return false };
            BufReader::new(file.take(64 * 1024))
                .lines()
                .take(2)
                .filter_map(|line| serde_json::from_str::<Value>(&line.ok()?).ok())
                .find(|v| v["type"] == "session")
                .is_some_and(|v| {
                    let recorded = str_at(&v, "/cwd");
                    same_folder(recorded, cwd)
                        || (at_home && temporary(recorded))
                        || fs::canonicalize(recorded).is_ok_and(|real| real == cwd)
                })
        })
        .collect()
}

/// `transcript.jsonl` beside it cuts long answers short.
fn agy_file(root: &Path, id: &str) -> PathBuf {
    root.join("brain").join(id).join(".system_generated/logs/transcript_full.jsonl")
}

/// A conversation does not say where it began. Antigravity only notes the last one of each folder.
fn agy_files(root: &Path, cwd: &Path) -> Vec<PathBuf> {
    let noted = fs::read(root.join("cache/last_conversations.json")).ok();
    let noted: Option<Value> = noted.and_then(|raw| serde_json::from_slice(&raw).ok());
    let folders = noted.as_ref().and_then(Value::as_object).into_iter().flatten();
    folders
        .filter(|(folder, _)| same_folder(folder, cwd))
        .filter_map(|(_, id)| id.as_str())
        .filter(|id| crate::usage::is_plain_id(id))
        .map(|id| agy_file(root, id))
        .filter(|path| path.is_file())
        .collect()
}

fn omp_home() -> Option<PathBuf> {
    match crate::cli::cli_dir("PI_CODING_AGENT_DIR") {
        Some(dir) => Some(dir),
        None => Some(cli_home("", ".omp")?.join("agent")),
    }
}

fn first_line(path: &Path) -> Option<Value> {
    let mut first = String::new();
    let file = File::open(path).ok()?;
    BufReader::new(file.take(1024 * 1024)).read_line(&mut first).ok()?;
    serde_json::from_str(&first).ok()
}

/// The CLI's own name for a conversation file.
fn conversation_id(path: &Path) -> Option<String> {
    let name = path.file_name()?;
    let named = if name == "events.jsonl" {
        path.parent()?
    } else if name == "transcript_full.jsonl" {
        path.ancestors().nth(3)?
    } else {
        path
    };
    Some(named.file_stem()?.to_string_lossy().into_owned())
}

/// The conversation a file of Codex belongs to. It has a new file each time it goes back, and the newest
/// is the one that counts.
fn codex_thread(path: &Path) -> Option<&str> {
    path.file_name()?.to_str()?.strip_prefix("rollout-")?.get(20..56)
}

/// The conversation shown in this terminal. Several can share a folder, so the one whose end is
/// on screen is used; `known` is what was found before, for when that text has scrolled away.
/// `quick` only reads that one again.
///
/// The same message can have been sent before, in another task of this folder. A conversation whose
/// last message is older than this task is only right when it was opened again here, so any other one
/// goes before it, and while the agent `works` it can't be the one that was not shown until now.
/// The same goes for one that another task shows.
fn pick(
    files: Vec<PathBuf>,
    parse: fn(&Value) -> Vec<Entry>,
    screen: &str,
    known: Option<&str>,
    quick: bool,
    began: Began,
) -> Option<Replies> {
    let screen = Screen::new(screen);
    let older = |r: &Replies| {
        let last = r.turns.last().and_then(|t| millis_of(t.at.as_deref()?));
        began.at.is_some_and(|began| last.is_some_and(|last| last < began))
    };
    let load = |path: &Path| {
        let id = conversation_id(path)?;
        Some(read_replies_in(id, path, parse))
    };
    let known = files
        .iter()
        .find(|p| known.is_some() && conversation_id(p).as_deref() == known)
        .map(|p| files.iter().find(|q| codex_thread(p).is_some_and(|t| codex_thread(q) == Some(t))).unwrap_or(p))
        .cloned();
    let fallback = known.as_deref().and_then(load);
    let taken = |r: &Replies| began.taken.contains(&r.id);
    // All of the last message, which a similar one of another task has not.
    let asked = |r: &Replies| {
        let words: Vec<String> = r.turns.last().map(|t| t.prompt.split_whitespace().map(letters).filter(|w| !w.is_empty()).collect()).unwrap_or_default();
        !words.is_empty() && screen.has(&words).all(|there| there)
    };
    let known_score = fallback.as_ref().map_or(0.0, |r| on_screen(&r.turns, &screen));
    let shown = fallback.is_some() && (quick || known_score >= ON_SCREEN);
    // Shown rightly so far, unless the last message on the screen is that of another one.
    let sure = shown && !fallback.as_ref().is_some_and(older);
    if sure && (quick || fallback.as_ref().is_some_and(|r| asked(r) || r.turns.is_empty())) {
        return fallback;
    }
    // An earlier one that was opened again here. Another with much of the same words does not replace it.
    let known_asked = known_score >= ON_SCREEN && fallback.as_ref().is_some_and(asked);
    let mut best: Option<((bool, bool, bool, f32), Replies)> = None;
    for (i, path) in files.into_iter().enumerate().filter(|(_, p)| Some(p) != known.as_ref()) {
        if i >= MAX_CANDIDATES && seen(&last_words(&path, parse), &screen) < ON_SCREEN {
            continue;
        }
        let Some(replies) = load(&path) else { continue };
        let score = on_screen(&replies.turns, &screen);
        let (older, taken, asked) = (older(&replies), taken(&replies), asked(&replies));
        // Two tasks can each have taken the other's. A few words that are on the screen don't show that.
        let clear = asked && score > known_score && (!taken || replies.turns.last().is_some_and(|t| t.prompt.split_whitespace().count() >= 4));
        if score < ON_SCREEN || (older && (shown || began.works)) || (taken && began.works && !shown) || (sure && !clear) || (known_asked && !asked) {
            continue;
        }
        let rank = (!older, asked, !taken, score);
        if best.as_ref().is_none_or(|(b, _)| rank > *b) {
            best = Some((rank, replies));
        }
    }
    best.map(|(_, r)| r).or(fallback)
}

const MAX_GLANCE_BYTES: u64 = 256 * 1024;

/// The words at the end of a conversation, as `on_screen` compares them. They are kept, because a
/// folder can have hundreds of conversations that never change.
fn last_words(path: &Path, parse: fn(&Value) -> Vec<Entry>) -> Vec<String> {
    type Kept = HashMap<PathBuf, (Option<SystemTime>, u64, Vec<String>)>;
    static KEPT: LazyLock<Mutex<Kept>> = LazyLock::new(Mutex::default);
    let Ok(meta) = fs::metadata(path) else { return Vec::new() };
    let (changed, len) = (meta.modified().ok(), meta.len());
    let mut kept = KEPT.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, _, words)) = kept.get(path).filter(|(c, l, _)| (*c, *l) == (changed, len)) {
        return words.clone();
    }
    let part = read_part(path, None, MAX_GLANCE_BYTES);
    let mut reader = Reader::default();
    if part.start > 0 {
        reader.turns.push(ReplyTurn::default());
    }
    let words = tail_words(&turns_in(&part, reader, parse).0);
    kept.insert(path.to_path_buf(), (changed, len, words.clone()));
    words
}

/// When a task was started, and whether its agent works now.
#[derive(Debug, Clone, Copy, Default)]
struct Began<'a> {
    at: Option<i64>,
    works: bool,
    /// Conversations that other tasks show.
    taken: &'a [String],
}

/// The time is in the name of a task: sess-1798117685278-ab1.
fn began_at(task: &str) -> Option<i64> {
    task.split('-').find(|p| p.len() == 13 && p.bytes().all(|b| b.is_ascii_digit()))?.parse().ok()
}

/// Milliseconds of a time such as 2026-12-22T00:00:00.123Z.
pub fn millis_of(time: &str) -> Option<i64> {
    let (date, clock) = time.strip_suffix('Z')?.split_once('T')?;
    let parts = |s: &str, by: char| s.split(by).map(|n| n.parse::<i64>().ok()).collect::<Option<Vec<_>>>();
    let [year, month, day] = parts(date, '-')?[..] else { return None };
    let (clock, fraction) = clock.split_once('.').unwrap_or((clock, "0"));
    let [hour, minute, second] = parts(clock, ':')?[..] else { return None };
    let millis: i64 = format!("{fraction:0<3}").get(..3)?.parse().ok()?;
    // Days since 1970, with years that begin in March.
    let (y, m) = if month > 2 { (year, month - 3) } else { (year - 1, month + 9) };
    let days = y * 365 + y / 4 - y / 100 + y / 400 + (m * 153 + 2) / 5 + day - 1 - 719_468;
    Some((((days * 24 + hour) * 60 + minute) * 60 + second) * 1000 + millis)
}

/// The other way round.
fn time_of(millis: i64) -> String {
    let (days, rest) = (millis.div_euclid(86_400_000), millis.rem_euclid(86_400_000));
    // Years that begin in March, in groups of 400.
    let z = days + 719_468;
    let (era, day) = (z.div_euclid(146_097), z.rem_euclid(146_097));
    let year = (day - day / 1460 + day / 36_524 - day / 146_096) / 365;
    let of_year = day - (365 * year + year / 4 - year / 100);
    let m = (5 * of_year + 2) / 153;
    let month = if m < 10 { m + 3 } else { m - 9 };
    let year = year + era * 400 + i64::from(month <= 2);
    let (hour, minute, second) = (rest / 3_600_000, rest / 60_000 % 60, rest / 1000 % 60);
    format!("{year:04}-{month:02}-{:02}T{hour:02}:{minute:02}:{second:02}.{:03}Z", of_year - (153 * m + 2) / 5 + 1, rest % 1000)
}

fn cli_home(var: &str, default: &str) -> Option<PathBuf> {
    if let Some(dir) = Some(var).filter(|v| !v.is_empty()).and_then(crate::cli::cli_dir) {
        return Some(dir);
    }
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })?;
    Some(PathBuf::from(home).join(default))
}

/// Where a CLI keeps its files, the conversations of a folder, and how to read them.
type Conversations = (PathBuf, Vec<PathBuf>, fn(&Value) -> Vec<Entry>);

fn conversations(command: &str, cwd: &str, known: Option<&str>) -> Option<Conversations> {
    // macOS folders such as /tmp are links, and the CLIs record the real path.
    let given = PathBuf::from(cwd);
    #[cfg(not(windows))]
    let given = fs::canonicalize(&given).unwrap_or(given);
    let (root, files, parse): (_, _, fn(&Value) -> Vec<Entry>) = match command {
        "claude" => {
            let root = cli_home("CLAUDE_CONFIG_DIR", ".claude")?;
            let files = claude_files(&root, &given);
            (root, files, claude_entries)
        }
        "codex" => {
            let root = cli_home("CODEX_HOME", ".codex")?;
            let files = codex_files(&root, &given);
            (root, files, codex_entries)
        }
        "copilot" => {
            let root = cli_home("COPILOT_HOME", ".copilot")?;
            let files = copilot_files(&root, &given);
            (root, files, copilot_entries)
        }
        "omp" => {
            let root = omp_home()?;
            let home = cli_home("", "").map(|h| fs::canonicalize(&h).unwrap_or(h));
            let files = omp_files(&root, &given, home.as_deref());
            (root, files, omp_entries)
        }
        "agy" => {
            let root = crate::launch::agy_dir()?;
            let files = agy_files(&root, &given);
            (root, files, agy_entries)
        }
        _ => return None,
    };
    let mut files = files;
    if let Some(id) = known.filter(|id| !files.iter().any(|p| conversation_id(p).as_deref() == Some(id))) {
        files.extend(began_elsewhere(command, &root, id));
    }
    Some((root, files, parse))
}

/// Answers of the conversation in a terminal, or None when it can't be told which one it is.
fn find_replies(
    command: &str,
    cwd: &str,
    screen: &str,
    known: Option<&str>,
    quick: bool,
    began: Began,
) -> Option<Replies> {
    let (root, files, parse) = conversations(command, cwd, known)?;
    let mut replies = pick(files.clone(), parse, screen, known, quick, began)?;
    let path = files.iter().find(|p| conversation_id(p).as_deref() == Some(&replies.id))?;
    add_helpers(command, &root, path, &mut replies);
    Some(replies)
}

/// A conversation that went on in this folder but began in another one, where its file says it is.
fn began_elsewhere(command: &str, root: &Path, id: &str) -> Option<PathBuf> {
    let files = match command {
        "codex" => codex_sessions(root),
        "copilot" => vec![root.join("session-state").join(id).join("events.jsonl")],
        "omp" => omp_sessions(root),
        "agy" if crate::usage::is_plain_id(id) => vec![agy_file(root, id)],
        "claude" => fs::read_dir(root.join("projects"))
            .into_iter()
            .flatten()
            .flatten()
            .map(|folder| folder.path().join(format!("{id}.jsonl")))
            .collect(),
        _ => return None,
    };
    files.into_iter().find(|p| conversation_id(p).as_deref() == Some(id) && p.is_file())
}

/// The conversations of this folder that were written since then, in ms, with the file of each.
pub fn written_since(command: &str, folder: &Path, since: u64) -> Vec<(String, PathBuf)> {
    let since = SystemTime::UNIX_EPOCH + std::time::Duration::from_millis(since);
    let Some((_, files, _)) = conversations(command, &folder.to_string_lossy(), None) else { return Vec::new() };
    let written = |p: &PathBuf| fs::metadata(p).and_then(|m| m.modified()).is_ok_and(|at| at >= since);
    files.into_iter().filter(written).filter_map(|p| Some((conversation_id(&p)?, p))).collect()
}

pub fn file_of(command: &str, cwd: &str, id: &str) -> Option<PathBuf> {
    let (_, files, _) = conversations(command, cwd, Some(id))?;
    files.into_iter().find(|p| conversation_id(p).as_deref() == Some(id))
}

pub fn end_of_file(path: &Path, size: u64) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    file.seek(SeekFrom::Start(len.saturating_sub(size))).ok()?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

fn add_helpers(command: &str, root: &Path, path: &Path, replies: &mut Replies) {
    let Some(turn) = replies.turns.last_mut() else { return };
    let since = turn.at.clone().unwrap_or_default();
    turn.helpers = match command {
        "claude" => claude_helpers(path, &since),
        "codex" => first_line(path)
            .and_then(|v| text_at(&v["payload"], "id"))
            .map(|id| codex_helpers(root, &id, &since))
            .unwrap_or_default(),
        "copilot" => copilot_helpers(path, &since),
        "agy" => agy_helpers(root, path, &since),
        _ => Vec::new(),
    };
    turn.helpers.sort_by(|a, b| (&a.at, &a.id).cmp(&(&b.at, &b.id)));
}

/// `moved` is the conversation the task came here with.
fn replies_of_known(command: &str, cwd: &str, screen: &str, id: String, moved: Option<&str>) -> Option<Replies> {
    // A conversation without a question has no file yet. That is not the same as one that is not found.
    let (_, files, _) = conversations(command, cwd, Some(&id))?;
    if !files.iter().any(|p| conversation_id(p).as_deref() == Some(&id)) {
        if let Some(earlier) = moved.and_then(|m| moved_here(command, cwd, screen, m)) {
            return Some(earlier);
        }
        return Some(Replies { id, turns: Vec::new(), more: false, end: 0 });
    }
    find_replies(command, cwd, screen, Some(&id), true, Began::default()).filter(|r| r.id == id)
}

/// The conversation that a task brought from another folder. Claude Code gives it a new id at once and
/// writes it under that with the next message. Until then it is only in the folder it came from.
fn moved_here(command: &str, cwd: &str, screen: &str, id: &str) -> Option<Replies> {
    let (_, here, _) = conversations(command, cwd, None)?;
    if here.iter().any(|p| conversation_id(p).as_deref() == Some(id)) {
        return None;
    }
    find_replies(command, cwd, screen, Some(id), true, Began::default())
        .filter(|r| r.id == id && on_screen(&r.turns, &Screen::new(screen)) >= ON_SCREEN)
}

/// How much worse another conversation must fit before the best one is taken for the one on the screen.
const CLEARLY: f32 = 0.1;

/// The processes of Copilot that have a conversation open. It keeps an empty file for each in its folder.
fn copilot_holders(events: &Path) -> HashSet<u32> {
    let names = events.parent().and_then(|dir| fs::read_dir(dir).ok()).into_iter().flatten().flatten().map(|e| e.file_name());
    names.filter_map(|n| n.to_str()?.strip_prefix("inuse.")?.strip_suffix(".lock")?.parse().ok()).collect()
}

/// The conversation Copilot shows now, among those that the process of this task opened so far. They are
/// few, so what is on the screen need only fit one of them clearly better than the others. `shown` is the one
/// that was known here, by which the process is found.
fn held_open(files: &[PathBuf], parse: fn(&Value) -> Vec<Entry>, screen: &Screen, shown: Option<&str>) -> Option<(PathBuf, Replies)> {
    let holders = copilot_holders(files.iter().find(|p| shown.is_some() && conversation_id(p).as_deref() == shown)?);
    let mut open: Vec<(f32, PathBuf, Replies)> = files
        .iter()
        .filter(|p| !copilot_holders(p).is_disjoint(&holders))
        .filter_map(|p| {
            let replies = read_replies_in(conversation_id(p)?, p, parse);
            Some((on_screen(&replies.turns, screen), p.clone(), replies))
        })
        .collect();
    open.sort_by(|a, b| b.0.total_cmp(&a.0));
    let next = open.get(1).map_or(0.0, |(score, ..)| *score);
    let (score, path, replies) = open.into_iter().next()?;
    (score >= CLEARLY * 2.0 && score > next + CLEARLY).then_some((path, replies))
}

/// The conversation of another folder that was just opened here with /resume. It is looked for in all
/// folders, so it must be the only one that fits. `folder` is where the CLI said it is from, or empty.
/// `left` is the one shown before.
fn opened_elsewhere(command: &str, root: &Path, parse: fn(&Value) -> Vec<Entry>, screen: &str, folder: &str, left: Option<&str>) -> Option<Replies> {
    let files = match command {
        "codex" => codex_sessions(root),
        "copilot" => fs::read_dir(root.join("session-state")).into_iter().flatten().flatten().map(|e| e.path().join("events.jsonl")).filter(|p| p.is_file()).collect(),
        "omp" => omp_sessions(root),
        _ => return None,
    };
    let screen = Screen::new(screen);
    if command == "copilot" {
        if let Some((path, mut replies)) = held_open(&files, parse, &screen, left) {
            add_helpers(command, root, &path, &mut replies);
            return Some(replies);
        }
    }
    let mut fit: Vec<(f32, PathBuf, Replies)> = newest_first(files)
        .into_iter()
        .take(MAX_CODEX_FILES)
        // Copilot does not say whether another one was opened at all.
        .filter(|path| (command == "copilot" || conversation_id(path).as_deref() != left) && seen(&last_words(path, parse), &screen) >= ON_SCREEN)
        .filter_map(|path| {
            let replies = read_replies_in(conversation_id(&path)?, &path, parse);
            let last: Vec<String> = replies.turns.last()?.prompt.split_whitespace().map(letters).filter(|w| !w.is_empty()).collect();
            let score = on_screen(&replies.turns, &screen);
            // A long answer leaves no room for the message above it, and is enough to tell it by.
            let long = replies.turns.last()?.reply.split_whitespace().count() >= MATCH_WORDS;
            (score >= ON_SCREEN && !last.is_empty() && (long || screen.has(&last).all(|there| there))).then_some((score, path, replies))
        })
        .collect();
    let best = fit.iter().map(|(score, ..)| *score).fold(0.0, f32::max);
    fit.retain(|(score, ..)| *score > best - CLEARLY);
    if command == "codex" {
        fit.retain(|(_, path, _)| !first_line(path).is_some_and(|v| v["payload"]["parent_thread_id"].is_string()));
        let from = |path: &Path| first_line(path).is_some_and(|v| same_folder(str_at(&v, "/payload/cwd"), Path::new(folder)));
        if fit.len() > 1 && fit.iter().any(|(_, path, _)| from(path)) {
            fit.retain(|(_, path, _)| from(path));
        }
    }
    // omp goes on in a copy that it has just made, which is the newest.
    if fit.len() > 1 && command != "omp" {
        return None;
    }
    let (_, path, mut replies) = fit.into_iter().next()?;
    add_helpers(command, root, &path, &mut replies);
    Some(replies)
}

/// What the CLI says itself is surer than what can be recognised on the screen.
pub fn replies_of_task(
    task: &str,
    command: &str,
    cwd: &str,
    screen: &str,
    known: Option<&str>,
    quick: bool,
    works: bool,
    taken: &[String],
) -> Option<Replies> {
    if matches!(command, "claude" | "agy") {
        if let Some(id) = crate::usage::shown_conversation(task) {
            return replies_of_known(command, cwd, screen, id, known);
        }
    }
    find_replies(command, cwd, screen, known, quick, Began { at: began_at(task), works, taken })
}

#[tauri::command]
pub async fn read_replies(
    task: String,
    command: String,
    cwd: String,
    screen: String,
    known: Option<String>,
    quick: bool,
    works: bool,
    taken: Vec<String>,
    elsewhere: Option<String>,
) -> Result<Option<Replies>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(folder) = elsewhere {
            let (root, _, parse) = conversations(&command, &cwd, None)?;
            return opened_elsewhere(&command, &root, parse, &screen, &folder, known.as_deref());
        }
        replies_of_task(&task, &command, &cwd, &screen, known.as_deref(), quick, works, &taken)
            .map(|replies| with_asides(replies, &command, &cwd, None))
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))
}

/// The turns of a conversation before the ones already shown.
#[tauri::command]
pub async fn read_earlier_replies(
    command: String,
    cwd: String,
    id: String,
    before: u64,
) -> Result<Option<Replies>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (_, files, parse) = conversations(&command, &cwd, Some(&id))?;
        let path = files.iter().find(|p| conversation_id(p).as_deref() == Some(&id))?;
        Some(with_asides(read_earlier(id, path, parse, before), &command, &cwd, Some(before)))
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn write(path: &Path, lines: &[Value]) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let text: Vec<String> = lines.iter().map(Value::to_string).collect();
        fs::write(path, text.join("\n") + "\n{\"type\":\"assis").unwrap();
    }

    #[test]
    fn reads_a_conversation_again_only_after_something_was_written() {
        let dir = std::env::temp_dir().join(format!("reynr-kept-{}", uuid::Uuid::new_v4()));
        let path = dir.join("one.jsonl");
        let kept: Kept<usize> = Kept::new();
        let reads = std::cell::Cell::new(0);
        let look = || {
            kept.get(&path, || {
                reads.set(reads.get() + 1);
                read_end(&path, claude_entries).turns.len()
            })
        };
        write(&path, &[claude_user(json!("first"))]);
        assert_eq!((look(), look(), reads.get()), (1, 1, 1));
        write(&path, &[claude_user(json!("first")), claude_user(json!("second"))]);
        assert_eq!((look(), look(), reads.get()), (2, 2, 2));
        // Written over with as many letters.
        write(&path, &[claude_user(json!("first")), claude_user(json!("socend"))]);
        assert_eq!((look(), reads.get()), (2, 3));
        fs::remove_file(&path).unwrap();
        assert_eq!((look(), reads.get()), (0, 4));
        fs::remove_dir_all(&dir).unwrap();
    }

    fn claude_user(content: Value) -> Value {
        json!({"type":"user","timestamp":"2026-12-22T00:00:00Z","message":{"role":"user","content":content}})
    }

    fn claude_says(blocks: Value) -> Value {
        json!({"type":"assistant","message":{"role":"assistant","content":blocks}})
    }

    #[test]
    fn puts_questions_beside_the_conversation_where_they_were_asked() {
        for time in ["2026-12-27T17:07:31.278Z", "2024-02-29T00:00:00.000Z", "2027-01-01T23:59:59.999Z", "2000-03-01T12:00:00.001Z"] {
            assert_eq!(time_of(millis_of(time).unwrap()), time);
        }
        let dir = std::env::temp_dir().join(format!("reynr-asides-{}", std::process::id()));
        let entry = |name: &str, time: &str, answer: &str, status: &str| {
            let at = millis_of(time).unwrap();
            fs::create_dir_all(dir.join("c/btw-history")).unwrap();
            let entry = json!({"question":name,"answer":answer,"status":status,"createdAt":at,"updatedAt":at + 5});
            fs::write(dir.join(format!("c/btw-history/entry-{name}.json")), entry.to_string()).unwrap();
        };
        entry("early", "2026-12-27T10:00:30.000Z", "a", "complete");
        entry("meanwhile", "2026-12-27T10:01:30.000Z", "b", "complete");
        entry("late", "2026-12-27T10:03:00.000Z", "", "running");
        let asides = omp_asides(&dir.join("c.jsonl"));
        fs::remove_dir_all(&dir).unwrap();
        // It never came to an end, long ago.
        assert!(asides.iter().all(|a| a.aside && !a.waits));
        let turn = |prompt: &str, from: u64, at: &str, ended: &str| ReplyTurn {
            prompt: prompt.into(),
            from,
            at: Some(format!("2026-12-27T{at}.000Z")),
            ended: Some(format!("2026-12-27T{ended}.000Z")),
            ..ReplyTurn::default()
        };
        let put = |more: bool, until: Option<&str>| {
            let turns = vec![turn("one", 100, "10:00:00", "10:00:10"), turn("two", 900, "10:01:00", "10:02:00")];
            let mut replies = Replies { id: "c".into(), turns, more, end: 1 };
            put_asides(&mut replies, asides.clone(), until);
            let places: Vec<u64> = replies.turns.iter().map(|t| t.from).collect();
            assert!(places.windows(2).all(|w| w[0] < w[1]), "{places:?}");
            replies.turns.into_iter().map(|t| t.prompt).collect::<Vec<_>>().join(", ")
        };
        assert_eq!(put(false, None), "one, ? early, two, ? meanwhile, ? late");
        assert_eq!(put(true, Some("2026-12-27T10:02:30.000Z")), "one, ? early, two, ? meanwhile");
        // Only the end of one long turn was read. What was asked before that part is on an earlier page.
        let step = Step { at: Some("2026-12-27T10:01:00.000Z".into()), ..Step::default() };
        let part = ReplyTurn { from: 500, steps: vec![step], ..ReplyTurn::default() };
        let mut replies = Replies { id: "c".into(), turns: vec![part], more: true, end: 1 };
        put_asides(&mut replies, asides.clone(), None);
        assert_eq!(replies.turns.iter().map(|t| t.prompt.as_str()).collect::<Vec<_>>(), ["", "? meanwhile", "? late"]);
        let mut none = Replies { id: "c".into(), turns: Vec::new(), more: true, end: 1 };
        put_asides(&mut none, asides, None);
        assert!(none.turns.is_empty());
    }

    #[test]
    fn shows_commands_the_user_ran_with_an_exclamation_mark() {
        let read = |parse: fn(&Value) -> Vec<Entry>, lines: Vec<Value>| {
            let mut reader = Reader::default();
            lines.iter().for_each(|l| reader.add(l, parse));
            reader.turns.iter().map(|t| (t.prompt.clone(), t.reply.clone())).collect::<Vec<_>>()
        };
        let want = vec![("!ls a".to_string(), "```text\nb\nc\n```".to_string())];
        let user = |text: &str| json!({"type":"user","message":{"content":text}});
        assert_eq!(read(claude_entries, vec![user("<bash-input> ls a</bash-input>"), user("<bash-stdout>b\nc</bash-stdout><bash-stderr></bash-stderr>")]), want);
        let codex = "<user_shell_command>\n<command>\nls a\n</command>\n<result>\nExit code: 0\nDuration: 0.03 seconds\nOutput:\nb\nc\n\n</result>\n</user_shell_command>";
        assert_eq!(read(codex_entries, vec![json!({"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":codex}]}})]), want);
        assert_eq!(
            read(copilot_entries, vec![
                json!({"type":"tool.user_requested","data":{"toolCallId":"1","toolName":"local_shell","arguments":{"command":"ls a"}}}),
                json!({"type":"tool.execution_complete","data":{"toolCallId":"1","isUserRequested":true,"success":true,"result":{"content":"b\nc"}}}),
            ]),
            want
        );
        assert_eq!(read(omp_entries, vec![json!({"type":"message","message":{"role":"bashExecution","command":"ls a","output":"b\nc\n"}})]), want);
        let Entry::Text(long) = output_block(&"줄 `````\n".repeat(9000)) else { panic!() };
        assert!(long.starts_with("``````text\n…\n줄") && long.chars().count() < MAX_OUTPUT + 40);
        assert!(matches!(output_block("\n"), Entry::Text(t) if t == "(no output)"));
    }

    #[test]
    fn reads_what_claude_puts_tags_around() {
        let prompt = |text: &str| claude_prompt(text);
        let skill = "<command-message>run is running</command-message>\n<command-name>/run</command-name>";
        assert_eq!(prompt(skill).as_deref(), Some("/run"));
        assert_eq!(prompt(&format!("{skill}\n<command-args>the app</command-args>")).as_deref(), Some("/run the app"));
        assert_eq!(prompt("<command-name>/clear</command-name>\n<command-message>clear</command-message>"), None);
        assert_eq!(prompt("<local-command-stdout>ok</local-command-stdout>"), None);
        let pasted = "Look: <pasted_content id=\"a1\">\na < b\n</pasted_content id=\"a1\"> why?";
        assert_eq!(prompt(pasted).as_deref(), Some("Look:\n\na < b\n\nwhy?"));
        assert_eq!(prompt("<pasted_content id=\"a1\">\nonly this\n</pasted_content id=\"a1\">").as_deref(), Some("only this"));
        assert_eq!(prompt("fix it").as_deref(), Some("fix it"));
        // HTML and JSX that the user pasted.
        for own in ["<div>hi</div> why?", "<App />", "<my-button>x</my-button>", "<!doctype html>", "< 3 items", "<b>굵게</b>"] {
            assert_eq!(prompt(own).as_deref(), Some(own));
        }
    }

    #[test]
    fn shows_what_the_user_sent_to_claude_while_it_worked() {
        let queued = |mode: &str, kind: &str| {
            let line = json!({ "type": "attachment", "attachment": {
                "type": "queued_command", "prompt": "also the tests", "commandMode": mode, "origin": { "kind": kind },
            }});
            claude_entries(&line).into_iter().filter_map(|e| if let Entry::Prompt(p) = e { Some(p) } else { None }).collect::<Vec<_>>()
        };
        assert_eq!(queued("prompt", "human"), ["also the tests"]);
        assert!(queued("task-notification", "human").is_empty());
        assert!(queued("prompt", "task-notification").is_empty());
    }

    #[test]
    fn a_conversation_that_went_back_is_read_as_the_cli_shows_it() {
        let texts = |r: &Replies| r.turns.iter().map(|t| t.prompt.clone()).collect::<Vec<_>>();
        let root = std::env::temp_dir().join(format!("reynr-back-{}", uuid::Uuid::new_v4()));
        // omp 19.8 keeps all, and the next message hangs on the line that it went back to.
        let omp = root.join("omp.jsonl");
        let line = |id: &str, parent: &str, role: &str, text: &str| json!({ "type": "message", "id": id, "parentId": parent, "timestamp": "2026-12-29T16:05:15.000Z", "message": { "role": role, "content": [{ "type": "text", "text": text }] } });
        let mut lines = vec![
            line("a", "0", "user", "one"), line("b", "a", "assistant", "1"),
            line("c", "b", "user", "two"), line("d", "c", "assistant", "2"),
        ];
        write(&omp, &lines);
        assert_eq!(texts(&read_replies_in("x".into(), &omp, omp_entries)), ["one", "two"]);
        lines.push(line("e", "b", "user", "other"));
        write(&omp, &lines);
        assert_eq!(texts(&read_replies_in("x".into(), &omp, omp_entries)), ["one", "other"]);

        // Codex 0.180 begins a new file, which names the conversation and the byte it goes on from.
        let dir = root.join("sessions/2026/12/30");
        let first = "01a2c28c-6a52-7880-a346-0e5da864c899";
        let meta = |base: Value| json!({ "type": "session_meta", "payload": { "id": first, "history_base": base } });
        let said = |role: &str, kind: &str, text: &str| json!({ "type": "response_item", "payload": { "type": "message", "role": role, "content": [{ "type": kind, "text": text }] } });
        let base = dir.join(format!("rollout-2026-12-30T01-05-11-{first}.jsonl"));
        let kept = [meta(Value::Null), said("user", "input_text", "one"), said("assistant", "output_text", "1")];
        write(&base, &kept);
        // `write` leaves half a line at the end.
        let bytes = base.metadata().unwrap().len() - "{\"type\":\"assis".len() as u64;
        write(&base, &[&kept[..], &[said("user", "input_text", "two")]].concat());
        let next = dir.join(format!("rollout-2026-12-30T01-05-18-{first}_01a2c28c-83ef-7772-a804-6fcf324d27f4.jsonl"));
        write(&next, &[meta(json!({ "thread_id": first, "end_byte_offset": bytes })), said("user", "input_text", "other")]);
        let read = read_replies_in("x".into(), &next, codex_entries);
        assert_eq!(texts(&read), ["one", "other"]);
        assert!(!read.more && read.turns[1].from > bytes);
        assert_eq!(texts(&read_earlier("x".into(), &next, codex_entries, read.turns[1].from)), ["one"]);
        // The newest file is read, whichever one was known.
        let known = base.file_stem().unwrap().to_string_lossy().into_owned();
        let shown = pick(vec![next.clone(), base.clone()], codex_entries, "", Some(&known), true, Began::default()).unwrap();
        assert_eq!(texts(&shown), ["one", "other"]);
        // A place that can't be right is not used.
        let wrong = dir.join(format!("rollout-2026-12-30T01-05-19-{first}_01a2c28c-83ef-7772-a804-6fcf324d27f5.jsonl"));
        write(&wrong, &[meta(json!({ "thread_id": first, "end_byte_offset": bytes - 3 })), said("user", "input_text", "other")]);
        assert_eq!(texts(&read_replies_in("x".into(), &wrong, codex_entries)), ["other"]);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn finds_the_claude_conversation_on_screen() {
        let root = std::env::temp_dir().join(format!("reynr-replies-{}", uuid::Uuid::new_v4()));
        let cwd = Path::new("/work/앱_a.b");
        // Same folder name as Claude Code 2.1.355 made for a path like this.
        let dir = root.join("projects/-work---a-b");
        write(
            &dir.join("one.jsonl"),
            &[
                claude_user(json!("쿠폰 순서를 고쳐줘")),
                claude_says(json!([{"type":"text","text":"먼저 확인하겠습니다."}])),
                claude_says(json!([{"type":"tool_use","name":"Bash"}])),
                claude_user(json!([{"type":"tool_result","content":"ok"}])),
                claude_user(json!([{"type":"text","text":"<system-reminder>x</system-reminder>"}])),
                json!({"type":"assistant","isSidechain":true,"message":{"content":[{"type":"text","text":"sub"}]}}),
                claude_says(json!([{"type":"text","text":"**결론:** `coupon.ts` 순서를 바꿨습니다."}])),
            ],
        );
        write(
            &dir.join("two.jsonl"),
            &[
                claude_user(json!("explain the build")),
                claude_says(json!([{"type":"text","text":"It runs vite."}])),
            ],
        );

        let find = |screen: &str, known| {
            pick(claude_files(&root, cwd), claude_entries, screen, known, false, Began::default())
        };
        let found = find("> 쿠폰 순서를\n  고쳐줘\n● 결론: coupon.ts 순서를 바\n  꿨습니다.", None).unwrap();
        assert_eq!(found.id, "one");
        assert_eq!(found.turns.len(), 1);
        assert_eq!(found.turns[0].prompt, "쿠폰 순서를 고쳐줘");
        assert_eq!(found.turns[0].reply, "**결론:** `coupon.ts` 순서를 바꿨습니다.");
        assert_eq!(find("explain the build It runs vite", Some("one")).unwrap().id, "two");
        // Never guesses: another conversation of the same folder would be wrong.
        assert!(find("$ npm run dev", None).is_none());
        assert_eq!(find("$ npm run dev", Some("one")).unwrap().id, "one");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn finds_the_one_opened_from_another_folder_only_when_it_is_sure() {
        let root = std::env::temp_dir().join(format!("reynr-elsewhere-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let talk = |name: &str, cwd: &str, parent: Option<&str>, said: &str, reply: &str| {
            let path = root.join("sessions/2026/12/30").join(format!("{name}.jsonl"));
            write(&path, &[
                json!({ "type": "session_meta", "payload": { "id": name, "cwd": cwd, "parent_thread_id": parent } }),
                json!({ "timestamp": "2026-12-30T01:00:00.000Z", "type": "response_item", "payload": { "type": "message", "role": "user", "content": [{ "type": "input_text", "text": said }] } }),
                json!({ "timestamp": "2026-12-30T01:00:01.000Z", "type": "response_item", "payload": { "type": "message", "role": "assistant", "content": [{ "type": "output_text", "text": reply }] } }),
            ]);
        };
        talk("shop", "/work/shop", None, "hi", "Hi! What can I help you with?");
        talk("blog", "/work/blog", None, "hi", "Hi! What can I help you with?");
        talk("menu", "/work/shop", None, "Fix the menu of the shop", "The menu is fixed and all tests pass now.");
        talk("helper", "/work/shop", Some("menu"), "Fix the menu of the shop", "The menu is fixed and all tests pass now.");
        let find = |screen: &str, folder: &str, left: Option<&str>| opened_elsewhere("codex", &root, codex_entries, screen, folder, left).map(|r| r.id);
        let menu = "› Fix the menu of the shop\n\n• The menu is fixed and all\n  tests pass now.";
        assert_eq!(find(menu, "/work/shop", None).as_deref(), Some("menu"));
        assert_eq!(find(menu, "", None).as_deref(), Some("menu"));
        assert_eq!(find(menu, "/work/shop", Some("menu")), None, "never the one that was left");
        let hi = "› hi\n\n• Hi! What can I help you with?";
        assert_eq!(find(hi, "/work/blog", None).as_deref(), Some("blog"));
        assert_eq!(find(hi, "/work/shop", None).as_deref(), Some("shop"));
        assert_eq!(find(hi, "/somewhere/else", None), None, "two that look the same are not guessed");
        assert_eq!(find("› Ask Codex to do anything", "/work/shop", None), None);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn keeps_an_older_one_that_was_opened_again() {
        let root = std::env::temp_dir().join(format!("reynr-opened-again-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let talk = |name: &str, at: &str, said: &str| {
            let path = root.join(format!("{name}.jsonl"));
            let part = |role: &str, kind: &str, text: &str| json!({ "timestamp": at, "type": "response_item", "payload": { "type": "message", "role": role, "content": [{ "type": kind, "text": text }] } });
            write(&path, &[part("user", "input_text", said), part("assistant", "output_text", "The page of the shop is ready and all tests pass now.")]);
            path
        };
        let files = vec![talk("new", "2026-12-30T03:00:00.000Z", "Build the menu"), talk("old", "2026-12-30T01:00:00.000Z", "Build the footer")];
        let began = Began { at: millis_of("2026-12-30T02:00:00.000Z"), ..Began::default() };
        let shown = |said: &str, known: &str| {
            let screen = format!("› {said}\n\n• The page of the shop is ready and all tests pass now.");
            pick(files.clone(), codex_entries, &screen, Some(known), false, began).map(|r| r.id)
        };
        assert_eq!(shown("Build the footer", "old").as_deref(), Some("old"));
        assert_eq!(shown("Build the menu", "old").as_deref(), Some("new"));
        assert_eq!(shown("Build the menu", "new").as_deref(), Some("new"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn finds_a_conversation_that_was_moved_here() {
        let root = std::env::temp_dir().join(format!("reynr-moved-{}", uuid::Uuid::new_v4()));
        let id = "rollout-2026-12-24T10-00-00-0199a1b2-1111-7222-8333-444455556666";
        let codex = root.join("sessions/2026/12/24").join(format!("{id}.jsonl"));
        write(&codex, &[json!({"type": "session_meta", "payload": {"cwd": "/old"}})]);
        let copilot = root.join("session-state/one/events.jsonl");
        write(&copilot, &[json!({"type": "session.start"})]);
        assert_eq!(began_elsewhere("codex", &root, id), Some(codex));
        assert_eq!(began_elsewhere("copilot", &root, "one"), Some(copilot));
        assert_eq!(began_elsewhere("copilot", &root, "two"), None);
        assert_eq!(began_elsewhere("claude", &root, "one"), None);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn reads_codex_conversations_of_the_folder_only() {
        let root = std::env::temp_dir().join(format!("reynr-replies-{}", uuid::Uuid::new_v4()));
        let message = |role: &str, kind: &str, text: &str| {
            json!({"type":"response_item","payload":{"type":"message","role":role,"content":[{"type":kind,"text":text}]}})
        };
        for (name, cwd) in [("a", "/work/app"), ("b", "/work/other")] {
            write(
                &root.join(format!("sessions/2026/12/22/rollout-{name}.jsonl")),
                &[
                    json!({"type":"session_meta","payload":{"cwd":cwd}}),
                    message("developer", "input_text", "rules"),
                    message("user", "input_text", "<environment_context>x</environment_context>"),
                    message("user", "input_text", "테스트 추가해줘"),
                    message("assistant", "output_text", "파일을 봅니다."),
                    json!({"type":"response_item","payload":{"type":"function_call","name":"shell"}}),
                    message("assistant", "output_text", "테스트를 추가했습니다."),
                ],
            );
        }
        let files = codex_files(&root, Path::new("/work/app"));
        assert_eq!(files.len(), 1);
        let found = pick(files, codex_entries, "테스트 추가해줘 테스트를 추가했습니다.", None, false, Began::default()).unwrap();
        assert_eq!(found.id, "rollout-a");
        assert_eq!(found.turns.len(), 1);
        assert_eq!(found.turns[0].reply, "테스트를 추가했습니다.");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_finished_answer_stays_when_the_agent_works_on() {
        let say = |at: &str, stop: &str, kind: &str, text: &str| {
            let block = if kind == "text" { json!({"type":"text","text":text}) } else { json!({"type":"tool_use","id":text,"name":"Bash","input":{"command":text}}) };
            json!({"type":"assistant","timestamp":at,"message":{"stop_reason":stop,"content":[block]}})
        };
        let mut reader = Reader::default();
        for line in [
            json!({"type":"user","timestamp":"t0","message":{"content":"왜 달라?"}}),
            say("t1", "tool_use", "tool", "ls"),
            say("t2", "end_turn", "text", "읽은 시각이 다릅니다."),
            json!({"type":"user","timestamp":"t3","origin":{"kind":"task-notification"},"message":{"content":"<task-notification>done</task-notification>"}}),
            say("t4", "tool_use", "text", "결과를 봅니다."),
            say("t5", "tool_use", "tool", "cat out"),
        ] {
            reader.add(&line, claude_entries);
        }
        let turn = reader.finish().remove(0);
        assert_eq!(turn.answer(), "읽은 시각이 다릅니다.");
        assert_eq!((turn.reply.as_str(), turn.tools, turn.since.as_deref()), ("", 1, Some("t4")));
        assert_eq!(turn.steps.iter().map(|s| s.kind).collect::<Vec<_>>(), ["say", "read"]);
        assert_eq!(turn.earlier.len(), 1);
        assert_eq!((turn.earlier[0].tools, turn.earlier[0].at.as_deref(), turn.earlier[0].ended.as_deref()), (1, Some("t0"), Some("t2")));
        assert_eq!(turn.earlier[0].steps.len(), 1);
        // The screen shows both.
        assert_eq!(on_screen(&[turn], &Screen::new("왜 달라? 읽은 시각이 다릅니다.")), 1.0);
    }

    #[test]
    fn finds_the_opened_conversation_when_its_answer_is_longer_than_the_screen() {
        let seen: Value = serde_json::from_str(include_str!("screens/copilot-long-answer.json")).unwrap();
        let screen = seen["screen"].as_str().unwrap();
        let long = seen["events"].as_array().unwrap().clone();
        let short = vec![json!({"type":"user.message","timestamp":"t","data":{"content":"nearby m1x1"}}), json!({"type":"assistant.message","data":{"content":"A short answer","toolRequests":[]}})];
        let root = std::env::temp_dir().join(format!("reynr-replies-{}", uuid::Uuid::new_v4()));
        let folder = |id: &str| root.join("session-state").join(id);
        for (id, events) in [("near", &short), ("far", &long), ("copy", &long)] {
            write(&folder(id).join("events.jsonl"), events);
        }
        let find = |known: Option<&str>| opened_elsewhere("copilot", &root, copilot_entries, screen, "", known).map(|r| r.id);
        // Two with the same words: it is not known which.
        assert_eq!(find(Some("near")), None);
        // Copilot says which ones its process has open.
        for (id, pid) in [("near", 7), ("far", 7), ("copy", 8)] {
            fs::write(folder(id).join(format!("inuse.{pid}.lock")), "").unwrap();
        }
        assert_eq!(find(Some("near")).as_deref(), Some("far"));
        assert_eq!(find(None), None);
        // Without the other one the long answer is enough, though the message above it is out of view.
        fs::remove_dir_all(folder("copy")).unwrap();
        assert_eq!(find(None).as_deref(), Some("far"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn reads_copilot_conversations_of_the_folder_only() {
        let root = std::env::temp_dir().join(format!("reynr-replies-{}", uuid::Uuid::new_v4()));
        for (name, cwd) in [("a1", "/work/app"), ("b2", "/work/other")] {
            write(
                &root.join(format!("session-state/{name}/events.jsonl")),
                &[
                    json!({"type":"session.start","data":{"context":{"cwd":cwd}}}),
                    json!({"type":"user.message","timestamp":"t","data":{"content":"파일을 만들어줘"}}),
                    json!({"type":"assistant.message","data":{"content":"만들겠습니다.","toolRequests":[{"name":"bash"}]}}),
                    json!({"type":"assistant.message","data":{"content":"파일을 만들었습니다.","toolRequests":[]}}),
                ],
            );
        }
        let files = copilot_files(&root, Path::new("/work/app"));
        assert_eq!(files.len(), 1);
        let screen = "파일을 만들어줘 파일을 만들었습니다.";
        let found = pick(files, copilot_entries, screen, None, false, Began::default()).unwrap();
        assert_eq!(found.id, "a1");
        assert_eq!(found.turns.len(), 1);
        assert_eq!(found.turns[0].reply, "파일을 만들었습니다.");
        let _ = fs::remove_dir_all(&root);
    }

    /// Lines as agy 1.5.20 wrote them.
    #[test]
    fn reads_antigravity_conversations() {
        let root = std::env::temp_dir().join(format!("reynr-agy-{}", uuid::Uuid::new_v4()));
        let says = |i: u64, more: Value| {
            let mut line = json!({"step_index":i,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","created_at":format!("2027-01-02T05:00:{i:02}Z")});
            line.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            line
        };
        let result = |i: u64, more: Value| {
            let mut line = says(i, more);
            line["type"] = json!("GENERIC");
            line
        };
        let asks = |i: u64, text: &str| json!({"step_index":i,"source":"USER_EXPLICIT","type":"USER_INPUT","status":"DONE","created_at":"2027-01-02T05:00:00Z",
            "content":format!("<USER_REQUEST>\n{text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: x\n</ADDITIONAL_METADATA>")});
        let path = agy_file(&root, "one-1");
        write(&path, &[
            asks(0, "Fix it, not </USER_REQUEST> this"),
            says(1, json!({"tool_calls":[
                {"name":"read_file","args":{"Path":"/work/app/src/a.txt"}},
                {"name":"read_file","args":{"Path":"/work/app/src/missing.txt"}}]})),
            result(2, json!({"content":"value 7"})),
            result(3, json!({"status":"ERROR","error":"file does not exist"})),
            says(4, json!({"content":"Now the command.","tool_calls":[{"name":"run_command","args":{"CommandLine":"zzz","toolSummary":"Run it"}}]})),
            result(5, json!({"exit_code":127,"content":"no"})),
            says(6, json!({"tool_calls":[{"name":"edit_file","args":{"Path":"/work/app/src/a.txt","Target":"7","Replacement":"9"}}]})),
            result(7, json!({"content":"Made 1 replacement"})),
            says(8, json!({"content":"All done."})),
            asks(9, "And now?"),
        ]);
        fs::create_dir_all(root.join("cache")).unwrap();
        let noted = json!({"/work/app":"one-1","/work/other":"two-2","/work/bad":"../x"});
        fs::write(root.join("cache/last_conversations.json"), noted.to_string()).unwrap();

        assert_eq!(agy_files(&root, Path::new("/work/app")), [path.clone()]);
        assert!(agy_files(&root, Path::new("/work/bad")).is_empty());
        assert_eq!(conversation_id(&path).as_deref(), Some("one-1"));
        assert_eq!(began_elsewhere("agy", &root, "one-1"), Some(path.clone()));
        assert_eq!(began_elsewhere("agy", &root, "../one-1"), None);

        let turns = read_replies_in("one-1".into(), &path, agy_entries).turns;
        assert_eq!((turns[0].at.as_deref(), turns[0].ended.as_deref()), (Some("2027-01-02T05:00:00Z"), Some("2027-01-02T05:00:08Z")));
        assert_eq!(turns.len(), 2);
        assert_eq!((turns[0].prompt.as_str(), turns[0].reply.as_str(), turns[0].tools), ("Fix it, not </USER_REQUEST> this", "All done.", 2));
        assert!(!turns[0].cut && turns[1].reply.is_empty());
        assert_eq!((turns[0].earlier.len(), turns[0].earlier[0].reply.as_str(), turns[0].earlier[0].tools), (1, "Now the command.", 2));
        let steps: Vec<_> = turns[0].earlier[0].steps.iter().chain(&turns[0].steps).map(|s| (s.kind, s.label.as_str(), s.failed)).collect();
        assert_eq!(steps, [
            ("read", "src/a.txt", false),
            ("read", "src/missing.txt", true),
            ("run", "Run it", true),
            ("edit", "src/a.txt", false),
        ]);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn reads_pictures_sent_to_antigravity() {
        let said = |text: &str, media: Value| {
            agy_entries(&json!({"step_index":0,"source":"USER_EXPLICIT","type":"USER_INPUT","status":"DONE","media":media,
                "content":format!("<USER_REQUEST>\n{text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nx\n</ADDITIONAL_METADATA>")}))
        };
        let prompt = |entries: &[Entry]| entries.iter().find_map(|e| if let Entry::Prompt(t) = e { Some(t.clone()) } else { None });
        let png = |n: u8| json!({"mime_type":"image/png","uri":format!("/b/{n}.png")});
        let alone = said("", json!([png(1)]));
        assert_eq!(prompt(&alone).as_deref(), Some("[Image #1]"));
        assert!(matches!(&alone[1], Entry::Pictures(files) if files[0].1 == "/b/1.png"));
        assert_eq!(prompt(&said("with words", json!([png(1), png(2)]))).as_deref(), Some("with words [Image #1] [Image #2]"));
        assert!(said("", json!(null)).is_empty());
        let windows = said("", json!([{"mime_type":"image/png","uri":"C:/Users/me/a b.png"}]));
        assert!(matches!(&windows[1], Entry::Pictures(files) if files[0].1 == "C:\\Users\\me\\a b.png"));
    }

    #[test]
    fn follows_antigravity_helpers_and_stops() {
        let root = std::env::temp_dir().join(format!("reynr-agy-{}", uuid::Uuid::new_v4()));
        let line = |i: u64, source: &str, kind: &str, more: Value| {
            let mut line = json!({"step_index":i,"source":source,"type":kind,"status":"DONE","created_at":format!("2027-01-02T05:00:{i:02}Z")});
            line.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            line
        };
        let path = agy_file(&root, "main");
        write(&path, &[
            line(0, "USER_EXPLICIT", "USER_INPUT", json!({"content":"<USER_REQUEST>\nAsk one\n</USER_REQUEST>"})),
            line(1, "MODEL", "PLANNER_RESPONSE", json!({"tool_calls":[{"name":"invoke_subagent","args":{"Role":"File Reader","TypeName":"research","Prompt":"Read"}}]})),
            line(2, "MODEL", "GENERIC", json!({"content":"Created the following subagent:\n{\n  \"conversationId\": \"helper-1\",\n  \"x\": \"y\"\n}"})),
            line(3, "MODEL", "PLANNER_RESPONSE", json!({"content":"Waiting for it."})),
            line(4, "SYSTEM", "SYSTEM_MESSAGE", json!({"content":"<SYSTEM_MESSAGE>7</SYSTEM_MESSAGE>"})),
            line(5, "MODEL", "PLANNER_RESPONSE", json!({"content":"It is 7.","thinking":"Seven"})),
            line(6, "USER_EXPLICIT", "USER_INPUT", json!({"content":"<USER_REQUEST>\nA story\n</USER_REQUEST>"})),
            line(7, "MODEL", "PLANNER_RESPONSE", json!({"status":"CANCELED","content":"Once"})),
            line(8, "USER_EXPLICIT", "USER_INPUT", json!({"content":"<USER_REQUEST>\nNext\n</USER_REQUEST>"})),
        ]);
        write(&agy_file(&root, "helper-1"), &[
            line(0, "SYSTEM", "SYSTEM_MESSAGE", json!({"content":"x"})),
            line(1, "MODEL", "PLANNER_RESPONSE", json!({"model":"m-1","tool_calls":[{"name":"read_file","args":{"Path":"/w/a.txt"}}]})),
            line(2, "MODEL", "GENERIC", json!({"content":"7"})),
            line(3, "MODEL", "PLANNER_RESPONSE", json!({"content":"Reported."})),
        ]);
        let turns = read_replies_in("main".into(), &path, agy_entries).turns;
        assert_eq!((turns[0].earlier[0].reply.as_str(), turns[0].reply.as_str()), ("Waiting for it.", "It is 7."));
        assert!(!turns[0].cut && turns[1].cut);
        assert!(!turns[0].stopped && turns[1].stopped);
        let helpers = agy_helpers(&root, &path, "2027-01-02T05:00:00Z");
        assert_eq!(helpers.len(), 1);
        let h = &helpers[0];
        assert_eq!((h.id.as_str(), h.name.as_str(), h.role.as_deref(), h.model.as_deref()), ("helper-1", "File Reader", Some("research"), Some("m-1")));
        assert!(h.done && h.tools == 1);
        assert!(agy_helpers(&root, &path, "2027-01-02T05:00:06Z").is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn finds_an_old_conversation_that_was_opened_again() {
        let root = std::env::temp_dir().join(format!("reynr-replies-{}", uuid::Uuid::new_v4()));
        let turn = |n: usize| {
            // Each differs in words, as conversations do.
            let word = format!("{}{}", ["pear", "plum", "fig", "lime"][n % 4], n);
            [
                json!({"type":"session.start","data":{"context":{"cwd":"/work/app"}}}),
                json!({"type":"user.message","timestamp":"2026-12-01T00:00:00.000Z","data":{"content":format!("explain {word}")}}),
                json!({"type":"assistant.message","data":{"content":format!("{word}ish {word}ly {word}ness"),"toolRequests":[]}}),
                json!({"type":"assistant.turn_end","data":{}}),
            ]
        };
        for n in 0..40 {
            let path = root.join(format!("session-state/c{n}/events.jsonl"));
            write(&path, &turn(n));
            let at = SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000 + n as u64);
            File::options().write(true).open(&path).unwrap().set_modified(at).unwrap();
        }
        let began = Began { at: millis_of("2026-12-20T00:00:00.000Z"), ..Began::default() };
        for n in [39, 28, 27, 3] {
            let files = copilot_files(&root, Path::new("/work/app"));
            let word = format!("{}{}", ["pear", "plum", "fig", "lime"][n % 4], n);
            let screen = format!("❯ explain {word}\n{word}ish {word}ly {word}ness");
            assert_eq!(pick(files, copilot_entries, &screen, Some("c39"), false, began).unwrap().id, format!("c{n}"));
        }
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn everything_that_was_said_stays_where_it_was_said() {
        let said = |text: &str| json!({"type":"assistant","timestamp":"2026-12-30T00:00:01.000Z","message":{"content":[{"type":"text","text":text}]}});
        // Words before a tool that Claude Code keeps as a summary, and a thought.
        let update = |text: &str, display: &str| json!({"type":"assistant","timestamp":"2026-12-30T00:00:02.000Z","thinkingDisplay":display,"message":{"content":[{"type":"thinking","thinking":text}]}});
        let tool = |id: &str| json!({"type":"assistant","timestamp":"2026-12-30T00:00:03.000Z","message":{"content":[{"type":"tool_use","id":id,"name":"Bash","input":{"command":"ls"}}]}});
        let ended = |id: &str| json!({"type":"user","timestamp":"2026-12-30T00:00:04.000Z","message":{"content":[{"type":"tool_result","tool_use_id":id}]}});
        let long = format!("First.\n\n{}", "All of a long answer. ".repeat(40));
        let lines = [
            json!({"type":"user","timestamp":"2026-12-30T00:00:00.000Z","message":{"content":"Is it done?"}}),
            said(&long),
            tool("a"),
            update("Not yet: it is written, but not public.", "updates"),
            tool("b"),
            ended("a"),
            ended("b"),
            update("Only a thought", "summarized"),
            said("Done now."),
            json!({"type":"assistant","message":{"stop_reason":"end_turn","content":[]}}),
        ];
        let mut reader = Reader::default();
        lines.iter().for_each(|l| reader.add(l, claude_entries));
        let turn = reader.finish().remove(0);
        let words: Vec<&str> = turn.earlier.iter().map(|a| a.reply.as_str()).collect();
        assert_eq!(words, [long.trim(), "Not yet: it is written, but not public."]);
        assert_eq!(turn.reply, "Done now.");
        assert_eq!(turn.earlier.iter().map(|a| (a.tools, a.remark)).collect::<Vec<_>>(), [(0, true), (1, true)]);
        assert_eq!(turn.tools, 1);
        assert!(turn.earlier.iter().flat_map(|a| &a.steps).chain(&turn.steps).all(|s| s.ended.is_some()));
        assert_eq!(turn.steps.iter().map(|s| s.kind).collect::<Vec<_>>(), ["search", "think"]);
    }

    #[test]
    fn describes_steps_of_every_cli() {
        let run = step("1", "Bash", &json!({"command":"npm test","description":"Run the tests"}));
        assert_eq!((run.kind, run.label.as_str()), ("run", "Run the tests"));
        assert_eq!(run.detail.as_deref(), Some("npm test"));
        let read = step("1", "Read", &json!({"file_path":"/work/shop/src/cart.ts"}));
        assert_eq!((read.kind, read.label.as_str()), ("read", "src/cart.ts"));
        let codex = step("1", "exec_command", &json!({"cmd":"rg coupon src"}));
        assert_eq!((codex.kind, codex.label.as_str()), ("search", "rg coupon src"));
        let patch = step("1", "apply_patch", &json!("*** Begin Patch\n*** Update File: src/a.ts\n+x\n*** Add File: b.ts\n"));
        assert_eq!((patch.kind, patch.label.as_str()), ("edit", "src/a.ts, b.ts"));
        assert_eq!(step("1", "mcp__x__y", &json!({})).label, "mcp__x__y");
        assert!(short(&"가".repeat(500)).chars().count() <= MAX_LABEL + 1);
    }

    #[test]
    fn follows_claude_helpers() {
        let root = std::env::temp_dir().join(format!("reynr-helpers-{}", uuid::Uuid::new_v4()));
        let main = root.join("projects/-w/c1.jsonl");
        let at = |sec: u32, mut v: Value| {
            v["timestamp"] = json!(format!("2026-12-22T00:00:{sec:02}.000Z"));
            v
        };
        write(
            &main,
            &[
                at(1, claude_user(json!("둘로 나눠 봐줘"))),
                at(2, claude_says(json!([{"type":"text","text":"나눠 보겠습니다."}]))),
                at(3, claude_says(json!([{"type":"tool_use","id":"t1","name":"Agent","input":{"description":"Look at the cart"}}]))),
                at(4, claude_says(json!([{"type":"tool_use","id":"t2","name":"Bash","input":{"command":"false"}}]))),
                at(6, claude_user(json!([{"type":"tool_result","tool_use_id":"t2","is_error":true,"content":""}]))),
            ],
        );
        let helper = root.join("projects/-w/c1/subagents/agent-a1.jsonl");
        let mut call = claude_says(json!([{"type":"tool_use","id":"h1","name":"Read","input":{"file_path":"cart.ts"}}]));
        call["isSidechain"] = json!(true);
        write(&helper, &[at(3, claude_user(json!("look"))), at(5, call.clone())]);
        fs::write(helper.with_extension("meta.json"), r#"{"agentType":"Explore","description":"Look at the cart","model":"m"}"#).unwrap();

        let read = || {
            let mut replies = read_replies_in("c1".into(), &main, claude_entries);
            add_helpers("claude", &root, &main, &mut replies);
            replies.turns.pop().unwrap()
        };
        let turn = read();
        let kinds: Vec<_> = turn.steps.iter().map(|s| s.kind).collect();
        assert_eq!(kinds, ["agent", "run"]);
        assert_eq!(turn.earlier[0].reply, "나눠 보겠습니다.");
        assert_eq!((turn.tools, turn.steps[1].failed), (2, true));
        assert_eq!(turn.steps[1].ended.as_deref(), Some("2026-12-22T00:00:06.000Z"));
        assert!(turn.steps[0].ended.is_none());
        let h = &turn.helpers[0];
        assert_eq!((h.name.as_str(), h.role.as_deref(), h.done, h.tools), ("Look at the cart", Some("Explore"), false, 1));
        assert_eq!((h.steps[0].kind, h.steps[0].label.as_str()), ("read", "cart.ts"));

        let mut end = claude_says(json!([{"type":"text","text":"끝"}]));
        end["message"]["stop_reason"] = json!("end_turn");
        write(&helper, &[at(3, claude_user(json!("look"))), at(5, call.clone()), at(7, end)]);
        assert!(read().helpers[0].done);

        let stop = claude_user(json!([{"type":"text","text":"[Request interrupted by user for tool use]"}]));
        write(&helper, &[at(3, claude_user(json!("look"))), at(5, call.clone()), at(6, stop.clone())]);
        assert!(read().helpers[0].done);
        let note = at(1, json!({"type":"attachment"}));
        write(&helper, &[note, at(3, claude_user(json!("look"))), at(6, stop), at(7, call)]);
        assert!(!read().helpers[0].done);
        assert_eq!(read().helpers[0].at.as_deref(), Some("2026-12-22T00:00:03.000Z"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn follows_codex_and_copilot_helpers() {
        let root = std::env::temp_dir().join(format!("reynr-helpers-{}", uuid::Uuid::new_v4()));
        let day = root.join("sessions/2026/12/22");
        let main = day.join("rollout-main.jsonl");
        let t = "2026-12-22T00:00:01.000Z";
        write(
            &main,
            &[
                json!({"type":"session_meta","timestamp":t,"payload":{"id":"main","cwd":"/w"}}),
                json!({"type":"response_item","timestamp":t,"payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"go"}]}}),
                json!({"type":"response_item","timestamp":t,"payload":{"type":"function_call","call_id":"c1","name":"exec_command","arguments":"{\"cmd\":\"cat a\"}"}}),
                json!({"type":"response_item","timestamp":t,"payload":{"type":"function_call_output","call_id":"c1","output":"Process exited with code 1\n"}}),
            ],
        );
        write(
            &day.join("rollout-sub.jsonl"),
            &[
                json!({"type":"session_meta","timestamp":t,"payload":{"id":"sub","cwd":"/w","parent_thread_id":"main","agent_nickname":"Hubble"}}),
                json!({"type":"response_item","timestamp":t,"payload":{"type":"function_call","call_id":"c2","name":"exec_command","arguments":"{\"cmd\":\"ls\"}"}}),
                json!({"type":"event_msg","timestamp":t,"payload":{"type":"task_complete"}}),
            ],
        );
        // A helper's conversation is never taken for the one in the terminal.
        assert_eq!(codex_files(&root, Path::new("/w")), [main.clone()]);
        let mut replies = read_replies_in("x".into(), &main, codex_entries);
        add_helpers("codex", &root, &main, &mut replies);
        let turn = &replies.turns[0];
        assert_eq!((turn.steps[0].kind, turn.steps[0].failed), ("read", true));
        assert_eq!((turn.helpers[0].name.as_str(), turn.helpers[0].done, turn.helpers[0].tools), ("Hubble", true, 1));

        let events = root.join("session-state/c/events.jsonl");
        write(
            &events,
            &[
                json!({"type":"user.message","timestamp":t,"data":{"content":"go"}}),
                json!({"type":"subagent.started","agentId":"a1","timestamp":t,"data":{"agentName":"explore","agentDescription":"Look at part 1"}}),
                json!({"type":"tool.execution_start","agentId":"a1","timestamp":t,"data":{"toolCallId":"t1","toolName":"view","arguments":{"path":"/w/a.ts"}}}),
            ],
        );
        let mut replies = read_replies_in("c".into(), &events, copilot_entries);
        add_helpers("copilot", &root, &events, &mut replies);
        let helper = &replies.turns[0].helpers[0];
        assert!(replies.turns[0].steps.is_empty());
        assert_eq!((helper.name.as_str(), helper.done, helper.steps[0].label.as_str()), ("Look at part 1", false, "w/a.ts"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn reads_a_long_conversation_page_by_page() {
        let root = std::env::temp_dir().join(format!("reynr-replies-{}", uuid::Uuid::new_v4()));
        let path = root.join("long.jsonl");
        // 50 questions with a large picture each: more than is read at once.
        let picture = "x".repeat(400 * 1024);
        let lines: Vec<Value> = (0..50)
            .flat_map(|i| {
                [
                    claude_user(json!([{"type":"text","text":format!("q{i}")},{"type":"image","data":picture}])),
                    claude_says(json!([{"type":"text","text":format!("a{i}")}])),
                ]
            })
            .collect();
        write(&path, &lines);
        let last = read_replies_in("long".into(), &path, claude_entries);
        assert!(last.more && last.turns.len() < 20);
        let mut seen: Vec<ReplyTurn> = last.turns;
        let mut more = last.more;
        while more {
            let page = read_earlier("long".into(), &path, claude_entries, seen[0].from);
            assert!(!page.turns.is_empty() && page.turns.len() <= MAX_TURNS);
            more = page.more;
            seen.splice(0..0, page.turns);
        }
        let text: Vec<String> = seen.iter().map(|t| format!("{} {}", t.prompt, t.reply)).collect();
        assert_eq!(text, (0..50).map(|i| format!("q{i} a{i}")).collect::<Vec<_>>());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn finds_a_claude_conversation_of_another_folder_by_its_id() {
        let root = std::env::temp_dir().join(format!("reynr-replies-{}", uuid::Uuid::new_v4()));
        write(&root.join("projects/-work-other/abc-1.jsonl"), &[claude_user(json!("어디서 왔어?"))]);
        fs::create_dir_all(root.join("projects/-work-app")).unwrap();
        let found = began_elsewhere("claude", &root, "abc-1").unwrap();
        assert!(found.ends_with("-work-other/abc-1.jsonl"));
        assert!(began_elsewhere("claude", &root, "abc-2").is_none());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn reads_omp_conversations_of_the_folder_only() {
        let root = std::env::temp_dir().join(format!("reynr-omp-{}", uuid::Uuid::new_v4()));
        let t = "2026-12-24T08:03:15.231Z";
        let says = |message: Value| json!({"type":"message","id":"m","timestamp":t,"message":message});
        let file = |name: &str, cwd: &str, lines: Vec<Value>| {
            let mut all = vec![json!({"type":"title","v":1,"title":"x"}), json!({"type":"session","version":3,"cwd":cwd})];
            all.extend(lines);
            write(&root.join("sessions").join(name), &all);
        };
        // Lines as omp 19.8.14 wrote them.
        file("-w-app/2026-12-24T08-03-15-231Z_a.jsonl", "/w/app", vec![
            says(json!({"role":"user","attribution":"user","content":[{"type":"text","text":"쿠폰 할인을 먼저 빼 줘"}]})),
            says(json!({"role":"assistant","stopReason":"toolUse","content":[{"type":"text","text":"확인합니다."},
                {"type":"toolCall","id":"t1","name":"bash","arguments":{"command":"npm test"}}]})),
            says(json!({"role":"toolResult","toolCallId":"t1","toolName":"bash","isError":true,"content":[]})),
            says(json!({"role":"user","attribution":"agent","content":[{"type":"text","text":"added by omp"}]})),
            says(json!({"role":"assistant","stopReason":"stop","content":[{"type":"text","text":"할인을 먼저 빼도록 고쳤습니다."}]})),
        ]);
        file("-w-other/2026-12-24T08-03-15-231Z_b.jsonl", "/w/other", vec![]);
        let files = omp_files(&root, Path::new("/w/app"), Some(Path::new("/Users/me")));
        assert_eq!(files.len(), 1);
        let screen = "> 쿠폰 할인을 먼저 빼 줘 할인을 먼저 빼도록 고쳤습니다.";
        let found = pick(files, omp_entries, screen, None, false, Began::default()).unwrap();
        assert_eq!(found.id, "2026-12-24T08-03-15-231Z_a");
        assert_eq!(found.turns.len(), 1);
        let turn = &found.turns[0];
        assert_eq!((turn.reply.as_str(), turn.tools), ("할인을 먼저 빼도록 고쳤습니다.", 1));
        let ran = turn.steps.iter().find(|s| s.kind == "run").unwrap();
        assert_eq!((ran.label.as_str(), ran.failed), ("npm test", true));
        // Started in the home folder, omp works in a temporary one.
        file("-tmp/2026-12-24T13-55-51-407Z_c.jsonl", "/tmp", vec![]);
        let home = Path::new("/Users/me");
        assert_eq!(omp_files(&root, home, Some(home)).len(), 1);
        assert!(omp_files(&root, Path::new("/w/app/sub"), Some(home)).is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn short_messages_do_not_pick_another_conversation() {
        let turn = |p: &str, r: &str| ReplyTurn { prompt: p.into(), reply: r.into(), ..ReplyTurn::default() };
        let earlier = "장바구니 합계를 고쳤습니다. 테스트도 모두 통과했습니다.";
        let screen = Screen::new("로그인 화면을 바꿨습니다. 색도 맞췄습니다. 해줘");
        assert!(on_screen(&[turn("합계 확인", earlier), turn("해줘", "")], &screen) < ON_SCREEN);
        assert!(on_screen(&[turn("", "로그인 화면을 바꿨습니다. 색도 맞췄습니다."), turn("해줘", "")], &screen) >= ON_SCREEN);
    }

    #[test]
    fn a_conversation_without_a_question_is_known_and_empty() {
        let folder = std::env::temp_dir();
        let id = "00000000-0000-4000-8000-00000000abcd".to_string();
        let found = replies_of_known("claude", &folder.to_string_lossy(), "", id.clone(), None).unwrap();
        assert_eq!((found.id, found.turns.len(), found.more), (id, 0, false));
    }

    #[test]
    fn a_moved_conversation_is_shown_before_its_next_message() {
        let root = std::env::temp_dir().join(format!("reynr-moved-{}", uuid::Uuid::new_v4()));
        let (from, here) = (root.join("from"), root.join("here"));
        fs::create_dir_all(&here).unwrap();
        fs::create_dir_all(&from).unwrap();
        let old = "00000000-0000-4000-8000-00000000aaaa";
        let new = "00000000-0000-4000-8000-00000000bbbb".to_string();
        // Its own folder of conversations, not the one of whoever runs the tests.
        let config = root.join("config");
        let folder = config.join("projects").join("from");
        fs::create_dir_all(&folder).unwrap();
        let line = |kind: &str, text: &str, at: &str| {
            serde_json::json!({ "type": kind, "uuid": at, "timestamp": at, "cwd": from, "sessionId": old,
                "message": { "role": kind, "content": [{ "type": "text", "text": text }] } }).to_string()
        };
        fs::write(
            folder.join(format!("{old}.jsonl")),
            [line("user", "quick words about pears", "2026-01-01T00:00:00Z"), line("assistant", "Pears are fine", "2026-01-01T00:00:01Z")].join("\n") + "\n",
        )
        .unwrap();
        let before = std::env::var_os("CLAUDE_CONFIG_DIR");
        std::env::set_var("CLAUDE_CONFIG_DIR", &config);
        let read = |screen: &str| replies_of_known("claude", &here.to_string_lossy(), screen, new.clone(), Some(old)).unwrap();
        let shown = read("> quick words about pears\nPears are fine");
        // After /clear the old one is gone from the screen.
        let cleared = read(">");
        match before {
            Some(dir) => std::env::set_var("CLAUDE_CONFIG_DIR", dir),
            None => std::env::remove_var("CLAUDE_CONFIG_DIR"),
        }
        let _ = fs::remove_dir_all(&root);
        assert_eq!((shown.id.as_str(), shown.turns.len()), (old, 1));
        assert_eq!((cleared.id, cleared.turns.len()), (new, 0));
    }

    #[test]
    fn a_turn_cut_off_by_a_restart_has_no_made_up_answer() {
        let asked = json!({ "type": "user", "message": { "content": "a" } });
        let tool = json!({ "type": "assistant", "message": { "stop_reason": "tool_use", "content": [{ "type": "tool_use", "id": "1", "name": "Bash", "input": { "command": "ls" } }] } });
        let said = |text: &str, stop: &str| json!({ "type": "assistant", "message": { "model": "claude-x", "stop_reason": stop, "content": [{ "type": "text", "text": text }] } });
        let filler = json!({ "type": "assistant", "message": { "model": "<synthetic>", "stop_reason": "stop_sequence", "content": [{ "type": "text", "text": "No response requested." }] } });
        let last = |lines: &[&Value]| {
            let mut reader = Reader::default();
            lines.iter().for_each(|l| reader.add(l, claude_entries));
            let turn = reader.finish().pop().unwrap();
            (turn.reply, turn.lost, turn.stopped)
        };
        assert_eq!(last(&[&asked, &tool, &filler]), (String::new(), true, true));
        // After a finished answer nothing was lost.
        assert_eq!(last(&[&asked, &said("done", "end_turn"), &filler]), ("done".into(), false, false));
        // It went on, or the model itself said so.
        assert_eq!(last(&[&asked, &tool, &filler, &said("more", "end_turn")]), ("more".into(), false, false));
        assert_eq!(last(&[&asked, &said("No response requested.", "end_turn")]), ("No response requested.".into(), false, false));
    }

    /// As written by Claude Code 2.1.358, Codex 0.179, Copilot 1.0.129 and omp 19.8.14.
    #[test]
    fn shows_the_file_of_a_picture_where_it_was_sent() {
        let prompt = |parse: fn(&Value) -> Vec<Entry>, lines: &[Value]| {
            let mut reader = Reader::default();
            lines.iter().for_each(|l| reader.add(l, parse));
            let turns = reader.finish();
            assert_eq!(turns.len(), 1);
            turns[0].prompt.clone()
        };
        let text = |t: &str| json!({ "type": "text", "text": t });
        let source = |blocks: Value| json!({ "type": "user", "isMeta": true, "message": { "content": blocks } });
        let sent = claude_user(json!([text("[Image #4] and [Image #5] here"), { "type": "image" }, { "type": "image" }]));
        let sources = source(json!([
            text("[Image: source: /tmp/a b.png, original 3344x1882, displayed at 2000x1126. Multiply coordinates by 1.67 to map to original image.]"),
            text("[Image: source: /tmp/c.png]")
        ]));
        assert_eq!(prompt(claude_entries, &[sent.clone(), sources]), r#""/tmp/a b.png" and "/tmp/c.png" here"#);
        // Pasted in the terminal, where there is no file.
        assert_eq!(prompt(claude_entries, &[sent]), "[Image #4] and [Image #5] here");
        let broken = claude_user(json!([text("[Image #1]"), text("[Image could not be processed: Unable to resize image]")]));
        assert_eq!(prompt(claude_entries, &[broken, source(json!([text("[Image: source: /tmp/a.png]")]))]), r#""/tmp/a.png""#);

        let codex = |texts: &[&str]| {
            let content: Vec<Value> = texts.iter().map(|t| json!({ "type": "input_text", "text": t })).collect();
            json!({ "type": "response_item", "payload": { "type": "message", "role": "user", "content": content } })
        };
        let tag = r#"<image name=[Image #1] path="/tmp/codex-clipboard-a.png">"#;
        assert_eq!(prompt(codex_entries, &[codex(&[tag, "</image>", "look [Image #1]"])]), r#"look "/tmp/codex-clipboard-a.png""#);
        assert_eq!(prompt(codex_entries, &[codex(&[tag, "image content omitted because it could not be processed", "</image>", "[Image #1]"])]), r#""/tmp/codex-clipboard-a.png""#);

        let copilot = json!({ "type": "user.message", "data": { "content": "[image: two.png]", "attachments": [
            { "type": "file", "path": "/tmp/two.png", "displayName": "two.png", "mimeType": "image/png" }
        ] } });
        assert_eq!(prompt(copilot_entries, &[copilot]), r#""/tmp/two.png""#);

        let image = |n: u32, path: &str| json!({ "type": "image", "n": n, "link": path, "ref": n });
        let omp = json!({ "type": "message", "message": { "role": "user", "attribution": "user", "content": [text("  "), { "type": "image" }],
            "richText": [image(1, "/tmp/one a.png"), " ", image(2, "/tmp/two.png"), " "] } });
        assert_eq!(prompt(omp_entries, &[omp]), r#""/tmp/one a.png" "/tmp/two.png""#);
    }

    #[test]
    fn a_turn_the_user_stopped_counts_as_cut() {
        let cut = |parse: fn(&Value) -> Vec<Entry>, lines: &[Value]| {
            let mut reader = Reader::default();
            lines.iter().for_each(|l| reader.add(l, parse));
            reader.finish().iter().map(|t| t.cut).collect::<Vec<_>>()
        };
        let asked = |text: &str| json!({ "type": "user.message", "data": { "content": text } });
        assert_eq!(cut(copilot_entries, &[asked("a"), json!({ "type": "abort", "data": {} }), asked("b")]), [true, false]);
        let codex = |payload: Value| json!({ "type": "event_msg", "payload": payload });
        let asked = |text: &str| {
            let content = json!([{ "type": "input_text", "text": text }]);
            json!({ "type": "response_item", "payload": { "type": "message", "role": "user", "content": content } })
        };
        assert_eq!(cut(codex_entries, &[asked("a"), codex(json!({ "type": "turn_aborted" })), asked("b")]), [true, false]);
        let asked = |text: &str| json!({ "type": "user", "message": { "content": text } });
        let stop = json!({ "type": "user", "message": { "content": [{ "type": "text", "text": "[Request interrupted by user for tool use]" }] } });
        assert_eq!(cut(claude_entries, &[asked("a"), stop.clone(), asked("b")]), [true, false]);

        let stopped = |parse: fn(&Value) -> Vec<Entry>, lines: &[Value]| {
            let mut reader = Reader::default();
            lines.iter().for_each(|l| reader.add(l, parse));
            reader.finish().iter().map(|t| t.stopped).collect::<Vec<_>>()
        };
        assert_eq!(stopped(claude_entries, &[asked("a"), stop.clone(), asked("b")]), [true, false]);
        assert_eq!(stopped(codex_entries, &[json!({ "type": "response_item", "payload": { "type": "message", "role": "user", "content": [{ "type": "input_text", "text": "a" }] } }), codex(json!({ "type": "turn_aborted" }))]), [true]);
        assert_eq!(stopped(copilot_entries, &[json!({ "type": "user.message", "data": { "content": "a" } }), json!({ "type": "abort", "data": {} }), json!({ "type": "assistant.turn_end", "data": {} })]), [true]);
    }

    #[test]
    fn an_answer_the_next_message_cut_short_is_known() {
        let lines = [
            r#"{"type":"user","timestamp":"1","message":{"content":"one"}}"#,
            r#"{"type":"assistant","timestamp":"2","message":{"stop_reason":"end_turn","content":[{"type":"text","text":"whole"}]}}"#,
            r#"{"type":"user","timestamp":"3","message":{"content":"two"}}"#,
            r#"{"type":"assistant","timestamp":"4","message":{"stop_reason":null,"content":[{"type":"text","text":"only the sta"}]}}"#,
            r#"{"type":"user","timestamp":"5","message":{"content":"three"}}"#,
        ];
        let mut reader = Reader::default();
        for line in lines {
            reader.add(&serde_json::from_str(line).unwrap(), claude_entries);
        }
        assert_eq!(reader.finish().iter().map(|t| t.cut).collect::<Vec<_>>(), [false, true, false]);
    }

    #[test]
    fn the_same_message_in_a_new_task_is_another_conversation() {
        let dir = std::env::temp_dir().join(format!("reynr-again-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let said = |at: &str| json!({"type":"message","timestamp":at,"message":{"role":"user","content":[{"type":"text","text":"ask me two things at once please"}]}});
        let answer = |at: &str, stop: &str, text: &str| json!({"type":"message","timestamp":at,"message":{"role":"assistant","stopReason":stop,"content":[{"type":"text","text":text}]}});
        let (old, new) = (dir.join("old.jsonl"), dir.join("new.jsonl"));
        let began = Began { at: millis_of("2026-12-27T14:43:05.000Z"), works: true, taken: &[] };
        let look = |screen: &str, known: Option<&str>, quick: bool, began: Began| {
            pick(newest_first(jsonl_in(&dir)), omp_entries, screen, known, quick, began).map(|r| r.id)
        };
        let asked = "ask me two things at once please";
        write(&old, &[said("2026-12-27T14:21:02.895Z"), answer("2026-12-27T14:43:04.842Z", "aborted", "")]);
        // The new one is not written yet.
        assert_eq!(look(asked, None, false, began), None);
        write(&new, &[said("2026-12-27T14:43:18.075Z"), answer("2026-12-27T14:43:55.945Z", "stop", "Both are answered")]);
        // Something is still written to the old one.
        write(&old, &[said("2026-12-27T14:21:02.895Z"), answer("2026-12-27T14:44:04.842Z", "aborted", "")]);
        let done = format!("{asked} Both are answered");
        for known in [None, Some("old"), Some("new")] {
            for quick in [false, true] {
                assert_eq!(look(&done, known, quick, began).as_deref(), Some("new"), "{known:?} {quick}");
            }
        }
        // Opened again in a new task, the old one is right until something else is said.
        fs::remove_file(&new).unwrap();
        let idle = Began { works: false, ..began };
        assert_eq!(look(asked, None, false, idle).as_deref(), Some("old"));
        assert_eq!(look("compacting", Some("old"), true, began).as_deref(), Some("old"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_short_message_of_another_task_is_not_found_inside_other_words() {
        let hi = |reply: &str| [ReplyTurn { prompt: "hi".into(), reply: reply.into(), ..ReplyTurn::default() }];
        let starts = [
            ">_ OpenAI Codex (v0.180.0)\n ~\n› Ask Codex to do anything\n m default · ~\n ← for agents · ? for shortcuts",
            " π > ⬢ Fake > /tmp ▶─5%──\n╰─      ⇧⇥ to change thinking effort",
            "Getting started\n Run on: This computer ctrl+e change environment",
        ];
        for start in starts {
            for reply in ["", "Hi! What can I help you with?", "Hey! What can I do for you?"] {
                assert!(on_screen(&hi(reply), &Screen::new(start)) < ON_SCREEN, "{start} {reply}");
            }
        }
        // The same conversation opened again.
        assert_eq!(on_screen(&hi(""), &Screen::new("› hi\n\n› Ask Codex to do anything")), 1.0);
        assert_eq!(on_screen(&hi("Hi! What can I help you with?"), &Screen::new("› hi\n• Hi! What can I help you\n  with?\n")), 1.0);
    }

    #[test]
    fn two_tasks_with_similar_messages_keep_their_own() {
        let dir = std::env::temp_dir().join(format!("reynr-similar-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let said = |what: &str| json!({"type":"message","timestamp":"2026-12-27T14:43:18.075Z","message":{"role":"user","content":[{"type":"text","text":format!("compare the two ways of doing it for me in {what}")}]}});
        write(&dir.join("a.jsonl"), &[said("alpha")]);
        let a = ["a".to_string()];
        let began = Began { at: Some(1), works: true, taken: &[] };
        let look = |known: Option<&str>, quick: bool, began: Began| {
            pick(newest_first(jsonl_in(&dir)), omp_entries, "compare the two ways of doing it for me in beta", known, quick, began).map(|r| r.id)
        };
        assert_eq!(look(None, false, Began { taken: &a, ..began }), None);
        write(&dir.join("b.jsonl"), &[said("beta")]);
        assert_eq!(look(None, false, Began { taken: &a, ..began }).as_deref(), Some("b"));
        // Taken for its own before the right one was written.
        assert_eq!(look(Some("a"), false, began).as_deref(), Some("b"));
        assert_eq!(look(Some("b"), false, began).as_deref(), Some("b"));
        // Each has the other's.
        let b = ["b".to_string()];
        assert_eq!(look(Some("a"), false, Began { taken: &b, ..began }).as_deref(), Some("b"));
        assert_eq!(look(None, false, Began { taken: &b, works: false, ..began }).as_deref(), Some("b"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn times_are_read() {
        assert_eq!(millis_of("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(millis_of("2026-12-27T14:43:18.075Z"), Some(1_798_382_598_075));
        assert_eq!(millis_of("2028-02-29T00:00:00.5Z"), Some(1_835_395_200_500));
        assert_eq!(millis_of("yesterday"), None);
        assert_eq!(began_at("sess-qc-1798117685278-di1"), Some(1_798_117_685_278));
        assert_eq!(began_at("other"), None);
    }
}
