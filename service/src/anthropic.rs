//! The Messages API of Anthropic.

use crate::format::{input_of, Call, End, Format, Given, Heard, Listener, Question, Reply, Used, Wrong};
use crate::json::Json;
use crate::models::Model;
use crate::web::{send, Request, Stop};

const VERSION: &str = "2026-10-21";
const OWN: &str = "https://api.anthropic.com";
/// If its check for safety refuses an answer, another model answers. Studying a protection can look like attacking one.
const ANOTHER_MODEL: &str = "server-side-fallback-2026-07-01";
const WITH_ANOTHER: [&str; 4] = ["claude-fable-5", "claude-opus-5", "claude-sonnet-5-5", "claude-sonnet-5-6"];
const MOST_LETTERS: u64 = 64_000;

pub struct Anthropic;
impl Anthropic {
    fn has_another(model: &Model) -> bool {
        model.address == OWN && WITH_ANOTHER.iter().any(|name| model.model.starts_with(name))
    }
}
fn kind(name: &str) -> (&str, Json) {
    ("type", Json::text(name))
}
fn kept() -> Json {
    Json::object([kind("ephemeral")])
}
impl Format for Anthropic {
    fn path(&self) -> &'static str {
        "/v1/messages"
    }
    fn fields(&self, model: &Model, key: Option<&str>) -> Vec<(&'static str, String)> {
        let mut fields = vec![("anthropic-version", VERSION.to_string())];
        fields.extend(key.map(|key| ("x-api-key", key.to_string())));
        if Self::has_another(model) {
            fields.push(("anthropic-beta", ANOTHER_MODEL.into()));
        }
        fields
    }
    fn body(&self, question: &Question) -> Json {
        let model = question.model;
        let tool = |tool: &Json| {
            let field = |name| tool.get(name).cloned().unwrap_or(Json::Null);
            let (name, about, input) = (field("name"), field("description"), field("inputSchema"));
            let mut one = Json::object([("name", name), ("description", about), ("input_schema", input)]);
            if model.address == OWN {
                one.set("eager_input_streaming", Json::Bool(true));
            }
            one
        };
        let words = [kind("text"), ("text", Json::text(question.words)), ("cache_control", kept())];
        let mut body = Json::object([
            ("model", Json::text(&*model.model)),
            ("max_tokens", Json::number(model.longest.unwrap_or(MOST_LETTERS).min(MOST_LETTERS))),
            ("stream", Json::Bool(true)),
            ("system", Json::List(vec![Json::object(words)])),
            ("tools", Json::List(question.tools.iter().map(tool).collect())),
            ("messages", Json::List(question.messages.to_vec())),
            ("cache_control", kept()),
        ]);
        if model.thinks {
            body.set("thinking", Json::object([kind("adaptive"), ("display", Json::text("summarized"))]));
        }
        if let Some(effort) = &model.effort {
            body.set("output_config", Json::object([("effort", Json::text(&**effort))]));
        }
        if Self::has_another(model) {
            body.set("fallbacks", Json::text("default"));
        }
        body
    }
    fn listener(&self) -> Box<dyn Listener> {
        Box::new(Hears::default())
    }
    fn asked(&self, text: &str) -> Json {
        Json::object([("role", Json::text("user")), ("content", Json::text(text))])
    }
    fn given(&self, all: Vec<(String, Given)>) -> Vec<Json> {
        let result = |(id, given): (String, Given)| {
            let mut parts = vec![Json::object([kind("text"), ("text", Json::Text(given.text))])];
            if let Some((mime, data)) = given.picture {
                let source = [kind("base64"), ("media_type", Json::Text(mime)), ("data", Json::Text(data))];
                parts.push(Json::object([kind("image"), ("source", Json::object(source))]));
            }
            let content = Json::List(parts);
            let mut one = Json::object([kind("tool_result"), ("tool_use_id", Json::Text(id)), ("content", content)]);
            if given.is_error {
                one.set("is_error", Json::Bool(true));
            }
            one
        };
        // All in one message: with one for each, the model learns to ask for one at a time.
        let content = Json::List(all.into_iter().map(result).collect());
        vec![Json::object([("role", Json::text("user")), ("content", content)])]
    }
    fn check(&self, model: &mut Model, key: Option<&str>) -> Result<(), String> {
        if !model.model.chars().all(|c| c.is_ascii_alphanumeric() || "-_.:@".contains(c)) {
            return Err(format!("{} is no name of a model", model.model));
        }
        let address = format!("{}/v1/models/{}", model.address, model.model);
        let fields = self.fields(model, key);
        let answer =
            send(&Request { method: "GET", address: &address, fields, body: b"", may_move: false }, &Stop::default())?;
        let status = answer.status;
        let body = answer.all(1 << 20)?;
        match status {
            200 => {}
            404 => return Err(format!("There is no model {} for this key", model.model)),
            _ => return Err(crate::models::said(status, &body)),
        }
        let about = Json::read(&String::from_utf8_lossy(&body))?;
        let can = |names: &[&str]| about.at(names).and_then(|can| can.get("supported")) == Some(&Json::Bool(true));
        model.longest = about.get("max_tokens").and_then(Json::as_number);
        model.thinks = can(&["capabilities", "thinking", "types", "adaptive"]);
        match &model.effort {
            Some(effort) if !can(&["capabilities", "effort", effort]) => {
                Err(format!("{} has no effort {effort}", model.model))
            }
            _ => Ok(()),
        }
    }
}

#[derive(Default)]
struct Block {
    start: Option<Json>,
    text: String,
    thinking: String,
    signature: String,
    input: String,
}
#[derive(Default)]
struct Hears {
    blocks: Vec<Block>,
    used: Used,
    reason: Option<String>,
    why: Option<String>,
    is_whole: bool,
}
impl Hears {
    fn count(&mut self, usage: Option<&Json>) {
        let of = |name: &str, was: u64| usage.and_then(|all| all.get(name)?.as_number()).unwrap_or(was);
        let was = self.used;
        self.used = Used {
            input: of("input_tokens", was.input),
            cached: of("cache_read_input_tokens", was.cached),
            stored: of("cache_creation_input_tokens", was.stored),
            output: of("output_tokens", was.output),
            cost: None,
        };
    }
}
/// Blocks are numbered by the provider. More than this is a mistake.
const MOST_BLOCKS: usize = 10_000;
impl Listener for Hears {
    fn take(&mut self, event: &Json) -> Result<Vec<Heard>, Wrong> {
        let index = event.get("index").and_then(Json::as_number::<usize>).filter(|&i| i < MOST_BLOCKS);
        match event.text_at(&["type"]).unwrap_or_default() {
            "message_start" => self.count(event.at(&["message", "usage"])),
            "content_block_start" => {
                let index = index.ok_or_else(|| Wrong::lasting("A part of the answer has no number"))?;
                if self.blocks.len() <= index {
                    self.blocks.resize_with(index + 1, Block::default);
                }
                let start = event.get("content_block").cloned();
                let text = start.as_ref().and_then(|start| start.text_at(&["text"])).unwrap_or_default().to_string();
                self.blocks[index] = Block { start, text: text.clone(), ..Block::default() };
                return Ok(if text.is_empty() { Vec::new() } else { vec![Heard::Part(text)] });
            }
            "content_block_delta" => {
                let block = index.and_then(|index| self.blocks.get_mut(index));
                let block = block.ok_or_else(|| Wrong::lasting("A piece of the answer belongs to no part"))?;
                let piece = |name| event.text_at(&["delta", name]).unwrap_or_default();
                match event.text_at(&["delta", "type"]).unwrap_or_default() {
                    "text_delta" => {
                        block.text += piece("text");
                        return Ok(vec![Heard::Part(piece("text").into())]);
                    }
                    "thinking_delta" => {
                        block.thinking += piece("thinking");
                        return Ok(vec![Heard::Thinks(piece("thinking").into())]);
                    }
                    "signature_delta" => block.signature += piece("signature"),
                    "input_json_delta" => block.input += piece("partial_json"),
                    _ => {}
                }
            }
            "message_delta" => {
                self.count(event.get("usage"));
                self.reason = event.text_at(&["delta", "stop_reason"]).map(String::from).or(self.reason.take());
                let why = event.text_at(&["delta", "stop_details", "explanation"]);
                let kind = event.text_at(&["delta", "stop_details", "category"]);
                self.why = why.or(kind).map(String::from).or(self.why.take());
            }
            "message_stop" => self.is_whole = true,
            "error" => {
                let why = event.text_at(&["error", "message"]).unwrap_or("It failed").to_string();
                let kind = event.text_at(&["error", "type"]).unwrap_or_default();
                let passes = ["overloaded_error", "api_error", "rate_limit_error", "timeout_error"].contains(&kind);
                return Err(Wrong { why, may_pass: passes });
            }
            _ => {}
        }
        Ok(Vec::new())
    }
    fn end(self: Box<Self>) -> Result<Reply, Wrong> {
        if !self.is_whole {
            return Err(Wrong::passing("The answer ended early"));
        }
        let mut blocks: Vec<(String, Json)> = Vec::new();
        let (mut said, mut calls) = (Vec::new(), Vec::new());
        for block in self.blocks {
            let Some(mut one) = block.start else { continue };
            let kind = one.text_at(&["type"]).unwrap_or_default().to_string();
            match kind.as_str() {
                "text" if block.text.is_empty() => continue, // It is not taken back.
                "text" => {
                    said.push(block.text.clone());
                    one.set("text", Json::Text(block.text));
                }
                "thinking" => {
                    one.set("thinking", Json::Text(block.thinking));
                    one.set("signature", Json::Text(block.signature));
                }
                "tool_use" => {
                    let input = input_of(&block.input);
                    one.set("input", input.clone().unwrap_or(Json::object([])));
                    let name = |name| one.text_at(&[name]).unwrap_or_default().to_string();
                    calls.push(Call { id: name("id"), name: name("name"), input });
                }
                // Another model goes on from here. What the first one thought and wanted to do is not taken back.
                "fallback" => {
                    calls.clear();
                    blocks.retain(|(kind, _)| !["thinking", "redacted_thinking", "tool_use"].contains(&kind.as_str()));
                }
                _ => {}
            }
            blocks.push((kind, one));
        }
        let end = match self.reason.as_deref().unwrap_or_default() {
            "tool_use" => End::Calls,
            "max_tokens" => End::Cut,
            "model_context_window_exceeded" => End::Full,
            "refusal" => End::Refused(self.why.unwrap_or_else(|| "no reason was given".into())),
            "schema_enforcement_failed" => return Err(Wrong::passing("The answer did not have the form it needs")),
            _ => End::Done,
        };
        let is_kept = matches!(end, End::Done | End::Calls) || (end == End::Cut && calls.is_empty());
        let content: Vec<Json> = blocks.into_iter().map(|(_, one)| one).collect();
        let message = (is_kept && !content.is_empty())
            .then(|| Json::object([("role", Json::text("assistant")), ("content", Json::List(content))]));
        if end != End::Calls {
            calls.clear();
        }
        Ok(Reply { message, said, calls, end, used: self.used })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn heard(events: &[&str]) -> Result<Reply, Wrong> {
        let mut hears = Anthropic.listener();
        for event in events {
            hears.take(&Json::read(event).unwrap())?;
        }
        hears.end()
    }
    const START: &str =
        r#"{"type":"message_start","message":{"usage":{"input_tokens":5,"cache_read_input_tokens":7}}}"#;
    const THINKS: [&str; 3] = [
        r#"{"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"","signature":""}}"#,
        r#"{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"hm"}}"#,
        r#"{"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"abc"}}"#,
    ];
    const CALLS: [&str; 3] = [
        r#"{"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"t1","name":"events","input":{}}}"#,
        r#"{"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\"lim"}}"#,
        r#"{"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"it\":3}"}}"#,
    ];
    const STOP: &str = r#"{"type":"message_stop"}"#;
    fn ends(reason: &str) -> String {
        format!(r#"{{"type":"message_delta","delta":{{"stop_reason":"{reason}"}},"usage":{{"output_tokens":9}}}}"#)
    }

    #[test]
    fn thinking_goes_back_as_it_came_and_calls_are_whole() {
        let end = ends("tool_use");
        let reply = heard(&[&[START], &THINKS[..], &CALLS[..], &[&end, STOP]].concat()).unwrap();
        let message = reply.message.unwrap().to_string();
        let expected = concat!(
            r#"{"role":"assistant","content":[{"type":"thinking","thinking":"hm","signature":"abc"},"#,
            r#"{"type":"tool_use","id":"t1","name":"events","input":{"limit":3}}]}"#
        );
        assert_eq!(message, expected);
        assert_eq!(reply.calls.len(), 1);
        assert_eq!(reply.used, Used { input: 5, cached: 7, stored: 0, output: 9, cost: None });
    }
    #[test]
    fn a_call_that_was_cut_off_or_refused_is_not_run() {
        for (reason, end) in [("max_tokens", End::Cut), ("refusal", End::Refused("no reason was given".into()))] {
            let stop = ends(reason);
            let reply = heard(&[&[START], &CALLS[..2], &[&stop, STOP]].concat()).unwrap();
            assert!(reply.calls.is_empty() && reply.message.is_none());
            assert_eq!(reply.end, end);
        }
        let early = heard(&[&[START], &CALLS[..]].concat());
        assert!(early.is_err_and(|wrong| wrong.may_pass));
    }
    #[test]
    fn what_a_model_wanted_before_another_took_over_is_left_out() {
        let over = r#"{"type":"content_block_start","index":2,"content_block":{"type":"fallback","to":{"model":"b"}}}"#;
        let text = r#"{"type":"content_block_start","index":3,"content_block":{"type":"text","text":"Yes"}}"#;
        let end = ends("end_turn");
        let reply = heard(&[&[START], &THINKS[..], &CALLS[..], &[over, text, &end, STOP]].concat()).unwrap();
        let message = reply.message.unwrap().to_string();
        assert!(reply.calls.is_empty());
        assert!(message.contains("fallback") && !message.contains("tool_use") && !message.contains("thinking"));
        assert_eq!(reply.said, ["Yes"]);
    }
}
