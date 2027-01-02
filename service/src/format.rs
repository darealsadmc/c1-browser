//! What the formats of the providers have in common. A conversation is kept in the form of its provider and only grows:
//! some models refuse their own thinking when something before it has changed.

use crate::json::Json;
use crate::models::Model;

pub struct Call {
    pub id: String,
    pub name: String,
    /// Or the text that was no JSON
    pub input: Result<Json, String>,
}
/// What a command gave for a call
pub struct Given {
    pub text: String,
    /// Kind and base64
    pub picture: Option<(String, String)>,
    pub is_error: bool,
}
#[derive(Debug, PartialEq)]
pub enum End {
    Done,
    /// It waits for what the commands give.
    Calls,
    /// It reached the longest answer. Calls in it may be cut off, so none is run.
    Cut,
    /// The conversation does not fit any more.
    Full,
    Refused(String),
}
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Used {
    /// Read anew
    pub input: u64,
    /// Read from what the provider kept
    pub cached: u64,
    /// Kept there for next time
    pub stored: u64,
    pub output: u64,
    /// Dollars, if the provider says it
    pub cost: Option<f64>,
}
pub struct Reply {
    /// For the conversation. None: there is nothing that could be kept.
    pub message: Option<Json>,
    pub said: Vec<String>,
    pub calls: Vec<Call>,
    pub end: End,
    pub used: Used,
}
pub enum Heard {
    Part(String),
    Thinks(String),
}
#[derive(Debug, PartialEq)]
pub struct Wrong {
    pub why: String,
    /// Whether the same question may be answered a little later
    pub may_pass: bool,
}
impl Wrong {
    pub fn lasting(why: impl Into<String>) -> Wrong {
        Wrong { why: why.into(), may_pass: false }
    }
    pub fn passing(why: impl Into<String>) -> Wrong {
        Wrong { why: why.into(), may_pass: true }
    }
}
pub struct Question<'a> {
    pub model: &'a Model,
    /// How to work here
    pub words: &'a str,
    /// As MCP describes them
    pub tools: &'a [Json],
    pub messages: &'a [Json],
}
pub trait Format: Sync {
    /// Behind the address of the provider
    fn path(&self) -> &'static str;
    fn fields(&self, model: &Model, key: Option<&str>) -> Vec<(&'static str, String)>;
    fn body(&self, question: &Question) -> Json;
    fn listener(&self) -> Box<dyn Listener>;
    fn asked(&self, text: &str) -> Json;
    /// What the commands gave, each with the number of its call, in the order of the calls
    fn given(&self, all: Vec<(String, Given)>) -> Vec<Json>;
    /// Asks about the model without using it, so that a wrong key or name is seen at once. Says what it can do.
    fn check(&self, model: &mut Model, key: Option<&str>) -> Result<(), String>;
}
/// Takes what comes while the model answers.
pub trait Listener {
    fn take(&mut self, event: &Json) -> Result<Vec<Heard>, Wrong>;
    fn end(self: Box<Self>) -> Result<Reply, Wrong>;
}
pub fn of(name: &str) -> Option<&'static dyn Format> {
    match name {
        "anthropic" => Some(&crate::anthropic::Anthropic),
        "openai" => Some(&crate::openai::OpenAi),
        _ => None,
    }
}

/// Input of a call from its pieces. Without any, the command takes nothing.
pub fn input_of(text: &str) -> Result<Json, String> {
    match text.trim() {
        "" => Ok(Json::object([])),
        some => Json::read(some).ok().filter(|all| matches!(all, Json::Object(_))).ok_or_else(|| text.to_string()),
    }
}

/// The events of a stream: lines `data: …`, one JSON each.
#[derive(Default)]
pub struct Stream {
    held: Vec<u8>,
}
/// One event is never longer than this.
const MOST: usize = 64 << 20;
impl Stream {
    pub fn take(&mut self, bytes: &[u8]) -> Result<Vec<Json>, Wrong> {
        self.held.extend_from_slice(bytes);
        let Some(end) = self.held.iter().rposition(|&byte| byte == b'\n') else {
            return if self.held.len() > MOST {
                Err(Wrong::lasting("The answer is no stream"))
            } else {
                Ok(Vec::new())
            };
        };
        let whole: Vec<u8> = self.held.drain(..=end).collect();
        let lines = whole.split(|&byte| byte == b'\n').filter_map(|line| line.strip_prefix(b"data:"));
        let texts = lines.map(|line| String::from_utf8_lossy(line.trim_ascii()).into_owned());
        let events = texts.filter(|text| !text.is_empty() && text != "[DONE]");
        events.map(|text| Json::read(&text).map_err(|_| Wrong::passing("The answer was damaged on the way"))).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn events_come_whole_however_they_are_cut() {
        let all = "event: a\r\ndata: {\"x\":\"ü\"}\r\n\r\n: still there\n\ndata:{\"x\":2}\n\ndata: [DONE]\n\n";
        for size in 1..all.len() {
            let mut stream = Stream::default();
            let found: Vec<Json> = all.as_bytes().chunks(size).flat_map(|piece| stream.take(piece).unwrap()).collect();
            let expected = [Json::object([("x", Json::text("ü"))]), Json::object([("x", Json::number(2))])];
            assert_eq!(found, expected, "{size}");
        }
        assert!(Stream::default().take(b"data: {\"x\n").is_err());
    }
}
