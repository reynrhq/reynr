// Stands in for the models of Claude Code, Codex, Copilot and omp, so that the real CLIs can be run in
// tests without an account. It repeats the end of the question; "RUN:<command>;;" in a question
// makes it ask for that shell command first.
import { appendFileSync } from "node:fs";
import http from "node:http";

const text = (c) =>
  typeof c === "string"
    ? c
    : (c ?? []).filter((x) => ["text", "input_text"].includes(x?.type)).map((x) => x.text).join(" ");
const strip = (t) => t.replace(/<(system-reminder|current_datetime|environment_context)>[\s\S]*?<\/\1>/g, "").trim();
// Claude Code also asks for the user's next message, to show it faintly in its box.
export const SUGGESTED = "run the tests and commit";
const reply = (t) => (/SUGGESTION MODE/.test(t) ? SUGGESTED : `ANSWER<${strip(t).split(/\s+/).join(" ").slice(-70)}>`);
const wanted = (t) => [...t.matchAll(/RUN:(.*?);;/g)].pop()?.[1];

function responses(r) {
  const input = r.input ?? [];
  const names = (r.tools ?? []).map((t) => t.name);
  const asked = input
    .filter((i) => i.role === "user")
    .map((i) => strip(text(i.content)))
    .filter((t) => t && !/^[#<]/.test(t));
  const last = asked.pop() ?? "";
  const run = wanted(last);
  const answered = String(input.at(-1)?.type ?? "").includes("output");
  const tool = ["exec_command", "shell_command"].find((n) => names.includes(n));
  const item =
    run && tool && !answered
      ? {
          type: "function_call",
          id: "f1",
          call_id: `c${Date.now()}`,
          name: tool,
          arguments: JSON.stringify(tool === "exec_command" ? { cmd: run } : { command: run }),
        }
      : { type: "message", role: "assistant", id: "m1", content: [{ type: "output_text", text: reply(last) }] };
  return [
    { type: "response.created", response: { id: "r1" } },
    { type: "response.output_item.done", output_index: 0, item },
    {
      type: "response.completed",
      response: { id: "r1", usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } },
    },
  ];
}

function messages(r) {
  const names = (r.tools ?? []).map((t) => t.name);
  const users = r.messages.filter((m) => m.role === "user");
  const asked = users.map((m) => strip(text(m.content))).filter(Boolean);
  const last = asked.at(-1) ?? "";
  const results = users.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((x) => x.type === "tool_result");
  const run = wanted(last);
  const tool = ["Bash", "bash", "_bash", "PowerShell", "powershell"].find((n) => names.includes(n));
  const call = run && tool && results.length < asked.reduce((n, t) => n + t.split("RUN:").length - 1, 0);
  const block = call ? { type: "tool_use", id: `t${Date.now()}`, name: tool, input: {} } : { type: "text", text: "" };
  const delta = call
    ? { type: "input_json_delta", partial_json: JSON.stringify({ command: run, description: "x" }) }
    : { type: "text_delta", text: reply(last) };
  return [
    {
      type: "message_start",
      message: {
        id: "m1",
        type: "message",
        role: "assistant",
        model: r.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    },
    { type: "content_block_start", index: 0, content_block: block },
    { type: "content_block_delta", index: 0, delta },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: call ? "tool_use" : "end_turn", stop_sequence: null },
      usage: { output_tokens: 2 },
    },
    { type: "message_stop" },
  ];
}

/** What the user said last in Antigravity, which wraps it and adds notes of its own, and where that stands. */
function ownWords(r) {
  const said = (c) => (c.parts ?? []).filter((p) => p.text && !p.thought).map((p) => p.text).join(" ");
  const own = (t) => strip([...t.matchAll(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/g)].at(-1)?.[1] ?? "");
  const contents = r.contents ?? [];
  const at = contents.findLastIndex((c) => c.role === "user" && own(said(c)));
  return { contents, at, last: at < 0 ? strip(contents.map(said).at(-1) ?? "") : own(said(contents[at])) };
}
/** What "ASK:one;;" and "ASK:many;;" make Antigravity ask. */
const ASKS = {
  one: { question: "어떤 작업을 할까요?", options: ["버그 고치기", "새 기능", "문서 정리"] },
  many: { question: "무엇을 할까요?", options: ["테스트", "문서", "정리"], is_multi_select: true },
};
/** The Gemini API, for Antigravity: each event is a whole part of the answer. */
function gemini(r) {
  const { contents, at, last } = ownWords(r);
  const names = (r.tools ?? []).flatMap((t) => t.functionDeclarations ?? []).map((f) => f.name);
  const step = contents.slice(at + 1).flatMap((c) => c.parts ?? []).filter((p) => p.functionResponse).length;
  const runs = [...last.matchAll(/RUN:(.*?);;/g)].map((m) => m[1]);
  const tool = names.includes("run_command");
  const call = (command) => ({ functionCall: { name: "run_command", args: { CommandLine: command, WaitMsBeforeAsync: 10000, toolSummary: "Run a command" } } });
  // "CHANGE:<path>|<text>|<new text>;;" changes a file, "ASK:one;;" asks the user.
  const change = /CHANGE:(.*?)\|(.*?)\|(.*?);;/.exec(last), ask = ASKS[/ASK:(\w+);;/.exec(last)?.[1]];
  const other = change ? { name: "edit_file", args: { Path: change[1], Target: change[2], Replacement: change[3] } } : ask && { name: "ask_question", args: { questions: [ask] } };
  const parts = tool && step < runs.length ? [call(runs[step])] : other && names.includes(other.name) && step === 0 ? [{ functionCall: other }] : [{ text: reply(last) }];
  return [{ candidates: [{ content: { role: "model", parts }, finishReason: "STOP", index: 0 }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 }, modelVersion: "gemini" }];
}

export function startFakeModels(port, log) {
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const json = (o) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(o));
      let r;
      try {
        r = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return json({ data: [], models: [] });
      }
      const path = req.url.split("?")[0];
      const google = /:(stream)?[gG]enerateContent$/.exec(path);
      const tools = (google ? (r.tools ?? []).flatMap((t) => t.functionDeclarations ?? []) : (r.tools ?? [])).map((t) => t.name).join();
      const pictures = google ? (r.contents ?? []).flatMap((c) => c.parts ?? []).filter((p) => p.inlineData).length : 0;
      appendFileSync(log, `${path} [${tools.slice(0, 160)}]${pictures ? ` pictures:${pictures}` : ""} ${JSON.stringify(r.messages ?? r.input ?? r.contents ?? "").slice(-1500)}\n`);
      if (google) {
        const events = gemini(r);
        const answer = JSON.stringify(events);
        if (answer.includes("functionCall")) await new Promise((r) => setTimeout(r, 1500));
        if (/ANSWER<[^"]*SLOW/.test(answer)) await new Promise((r) => setTimeout(r, 6000));
        if (!google[1]) return json(events[0]);
        res.writeHead(200, { "content-type": "text/event-stream" });
        return res.end(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""));
      }
      const events = path.endsWith("responses")
        ? responses(r)
        : path.endsWith("messages")
          ? messages(r)
          : null;
      if (!events) return json({ input_tokens: 1 });
      // A model never answers with a command at once. Reynr notes the state of the files meanwhile.
      if (/tool_use|function_call/.test(JSON.stringify(events))) await new Promise((r) => setTimeout(r, 1500));
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""));
    });
  });
  return new Promise((done) => server.listen(port, "127.0.0.1", () => done(server)));
}
