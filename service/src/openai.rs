//! Chat Completions as OpenAI began it. OpenRouter, Ollama, LM Studio and many others speak it too.

use crate::format::{input_of, Call, End, Format, Given, Heard, Listener, Question, Reply, Used, Wrong};
use crate::json::Json;
use crate::models::Model;
use crate::web::{send, Request, Stop};

pub struct OpenAi;
fn message(role: &str, text: impl Into<String>) -> Json {
    Json::object([("role", Json::text(role)), ("content", Json::text(text))])
}
impl Format for OpenAi {
    fn path(&self) -> &'static str {
        "/chat/completions"
    }
    fn fields(&self, _: &Model, key: Option<&str>) -> Vec<(&'static str, String)> {
        key.map(|key| ("Authorization", format!("Bearer {key}"))).into_iter().collect()
    }
    fn body(&self, question: &Question) -> Json {
        let tool = |tool: &Json| {
            let field = |name| tool.get(name).cloned().unwrap_or(Json::Null);
            let (name, about, input) = (field("name"), field("description"), field("inputSchema"));
            let function = Json::object([("name", name), ("description", about), ("parameters", input)]);
            Json::object([("type", Json::text("function")), ("function", function)])
        };
        let mut messages = vec![message("system", question.words)];
        messages.extend_from_slice(question.messages);
        let mut body = Json::object([
            ("model", Json::text(&*question.model.model)),
            ("stream", Json::Bool(true)),
            ("stream_options", Json::object([("include_usage", Json::Bool(true))])),
            ("tools", Json::List(question.tools.iter().map(tool).collect())),
            ("messages", Json::List(messages)),
        ]);
        if let Some(effort) = &question.model.effort {
            body.set("reasoning_effort", Json::text(&**effort));
        }
        body
    }
    fn listener(&self) -> Box<dyn Listener> {
        Box::new(Hears::default())
    }
    fn asked(&self, text: &str) -> Json {
        message("user", text)
    }
    fn given(&self, all: Vec<(String, Given)>) -> Vec<Json> {
        let result = |(id, given): (String, Given)| {
            // Only text can come back in this format.
            let picture = if given.picture.is_some() { "\n(The picture can not be shown to this model.)" } else { "" };
            let mut one = message("tool", given.text + picture);
            one.set("tool_call_id", Json::Text(id));
            one
        };
        all.into_iter().map(result).collect()
    }
    fn check(&self, model: &mut Model, key: Option<&str>) -> Result<(), String> {
        let address = format!("{}/models", model.address);
        let fields = self.fields(model, key);
        let answer =
            send(&Request { method: "GET", address: &address, fields, body: b"", may_move: false }, &Stop::default())?;
        let status = answer.status;
        let body = answer.all(32 << 20)?;
        match status {
            200 => {}
            404 | 405 => return Ok(()), // This one has no list. The first question will show it.
            _ => return Err(crate::models::said(status, &body)),
        }
        let list = Json::read(&String::from_utf8_lossy(&body))?;
        let names: Vec<&str> = list
            .get("data")
            .and_then(Json::as_list)
            .unwrap_or_default()
            .iter()
            .filter_map(|one| one.text_at(&["id"]))
            .collect();
        if names.is_empty() || names.contains(&model.model.as_str()) {
            return Ok(());
        }
        let near: Vec<&str> = names.iter().filter(|name| name.contains(&model.model)).take(5).copied().collect();
        let near = if near.is_empty() { names[..names.len().min(5)].join(", ") } else { near.join(", ") };
        Err(format!("There is no model {} at {}. There are {near}", model.model, model.address))
    }
}

#[derive(Default)]
struct Hears {
    text: String,
    thinking: String,
    calls: Vec<(String, String, String)>,
    reason: Option<String>,
    used: Used,
}
const MOST_CALLS: usize = 1000;
impl Listener for Hears {
    fn take(&mut self, event: &Json) -> Result<Vec<Heard>, Wrong> {
        if let Some(error) = event.get("error").filter(|error| **error != Json::Null) {
            let why = error.text_at(&["message"]).or(error.as_text()).unwrap_or("It failed");
            return Err(Wrong::passing(why));
        }
        if let Some(usage) = event.get("usage").filter(|usage| matches!(usage, Json::Object(_))) {
            let of = |names: &[&str]| usage.at(names).and_then(Json::as_number::<u64>).unwrap_or(0);
            let cached = of(&["prompt_tokens_details", "cached_tokens"]);
            self.used = Used {
                input: of(&["prompt_tokens"]).saturating_sub(cached),
                cached,
                stored: 0,
                output: of(&["completion_tokens"]),
                cost: usage.get("cost").and_then(Json::as_number),
            };
        }
        let Some(choice) = event.get("choices").and_then(Json::as_list).and_then(<[Json]>::first) else {
            return Ok(Vec::new());
        };
        if let Some(reason) = choice.text_at(&["finish_reason"]) {
            self.reason = Some(reason.into());
        }
        let mut heard = Vec::new();
        let piece = |name| choice.text_at(&["delta", name]).filter(|text| !text.is_empty());
        self.thinking += piece("reasoning_content").unwrap_or_default();
        if let Some(text) = piece("reasoning_content").or_else(|| piece("reasoning")) {
            heard.push(Heard::Thinks(text.into()));
        }
        if let Some(text) = piece("content") {
            self.text += text;
            heard.push(Heard::Part(text.into()));
        }
        for call in choice.at(&["delta", "tool_calls"]).and_then(Json::as_list).unwrap_or_default() {
            let id = call.text_at(&["id"]).filter(|id| !id.is_empty());
            // Some give no number. Then an id begins the next call.
            let next = if id.is_some() { self.calls.len() } else { self.calls.len().saturating_sub(1) };
            let index = call.get("index").and_then(Json::as_number::<usize>).unwrap_or(next);
            if index >= MOST_CALLS {
                return Err(Wrong::lasting("The model asks for too many commands at once"));
            }
            if self.calls.len() <= index {
                self.calls.resize_with(index + 1, Default::default);
            }
            let (own, name, input) = &mut self.calls[index];
            if let Some(id) = id {
                *own = id.into();
            }
            if name.is_empty() {
                *name = call.text_at(&["function", "name"]).unwrap_or_default().into();
            }
            *input += call.text_at(&["function", "arguments"]).unwrap_or_default();
        }
        Ok(heard)
    }
    fn end(self: Box<Self>) -> Result<Reply, Wrong> {
        let end = match self.reason.as_deref() {
            None => return Err(Wrong::passing("The answer ended early")),
            Some("length") => End::Cut,
            Some("content_filter") => End::Refused("its filter stopped the answer".into()),
            // Some say "stop" also when they wait for commands.
            _ if !self.calls.is_empty() => End::Calls,
            _ => End::Done,
        };
        let mut message = message("assistant", self.text.clone());
        let mut calls = Vec::new();
        if end == End::Calls {
            let mut asked = Vec::new();
            for (at, (id, name, input)) in self.calls.into_iter().enumerate() {
                let id = if id.is_empty() { format!("call_{at}") } else { id };
                let arguments = if input.trim().is_empty() { "{}".into() } else { input.clone() };
                let function = Json::object([("name", Json::text(&*name)), ("arguments", Json::Text(arguments))]);
                let kind = ("type", Json::text("function"));
                asked.push(Json::object([("id", Json::text(&*id)), kind, ("function", function)]));
                calls.push(Call { id, name, input: input_of(&input) });
            }
            message.set("tool_calls", Json::List(asked));
            // Who sends its thinking under this name wants it back while it works with commands.
            if !self.thinking.is_empty() {
                message.set("reasoning_content", Json::Text(self.thinking));
            }
        }
        let is_kept = end == End::Calls || (matches!(end, End::Done | End::Cut) && !self.text.is_empty());
        let said = if self.text.is_empty() { Vec::new() } else { vec![self.text] };
        Ok(Reply { message: is_kept.then_some(message), said, calls, end, used: self.used })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn heard(events: &[&str]) -> Result<Reply, Wrong> {
        let mut hears = OpenAi.listener();
        for event in events {
            hears.take(&Json::read(event).unwrap())?;
        }
        hears.end()
    }
    #[test]
    fn two_calls_come_in_pieces() {
        let reply = heard(&[
            r#"{"choices":[{"delta":{"role":"assistant","content":"Let me see"}}]}"#,
            r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"a","function":{"name":"events","arguments":""}}]}}]}"#,
            r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\"limit\":"}}]}}]}"#,
            r#"{"choices":[{"delta":{"tool_calls":[{"index":1,"id":"b","function":{"name":"start","arguments":"{}"}}]}}]}"#,
            r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"3}"}}]}}]}"#,
            r#"{"choices":[{"delta":{},"finish_reason":"tool_calls"}]}"#,
            r#"{"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":4,"prompt_tokens_details":{"cached_tokens":6}}}"#,
        ])
        .unwrap();
        assert_eq!(reply.end, End::Calls);
        let calls: Vec<_> =
            reply.calls.iter().map(|c| (&*c.id, &*c.name, c.input.clone().unwrap().to_string())).collect();
        assert_eq!(calls, [("a", "events", "{\"limit\":3}".to_string()), ("b", "start", "{}".to_string())]);
        assert_eq!(reply.used, Used { input: 4, cached: 6, stored: 0, output: 4, cost: None });
        assert!(reply.message.unwrap().to_string().contains(r#""arguments":"{\"limit\":3}""#));
    }
    #[test]
    fn a_call_that_was_cut_off_is_not_run() {
        let call = r#"{"choices":[{"delta":{"tool_calls":[{"id":"a","function":{"name":"run","arguments":"{\"code\":\"x"}}]}}]}"#;
        let cut = heard(&[call, r#"{"choices":[{"delta":{},"finish_reason":"length"}]}"#]).unwrap();
        assert!(cut.calls.is_empty() && cut.message.is_none() && cut.end == End::Cut);
        assert!(heard(&[call]).is_err_and(|wrong| wrong.may_pass));
        let wrong = heard(&[call, r#"{"choices":[{"delta":{},"finish_reason":"tool_calls"}]}"#]).unwrap();
        assert!(wrong.calls[0].input.is_err());
    }
}
