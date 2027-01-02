//! The two ways in over HTTP: `POST /v1/<command>` with the input as JSON, and MCP at `/mcp` (Streamable HTTP).

use crate::behind::{problem, Behind};
use crate::http::{Answer, Asked, Service};
use crate::json::Json;
use crate::keys::Keys;

/// Versions of MCP that begin with `initialize`, the newest first
const VERSIONS: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

pub struct Answers {
    pub keys: Keys,
    pub behind: Behind,
}
impl Service for Answers {
    fn agent_of(&self, key: &str) -> Option<String> {
        self.keys.agent_of(key)
    }
    fn answer(&self, asked: Asked) -> Answer {
        let path = asked.path.split('?').next().unwrap_or_default();
        match (asked.method.as_str(), path, path.strip_prefix("/v1/")) {
            ("GET", "/v1", _) => self.commands(),
            ("POST", _, Some(command)) if is_name(command) => self.command(command, &asked.body),
            ("POST", "/mcp", _) => self.mcp(&asked.body),
            (_, "/mcp" | "/v1", _) | (_, _, Some(_)) => {
                failed(405, "wrong_method", "GET /v1 lists the commands. POST /v1/<command> and POST /mcp ask")
            }
            _ => failed(404, "not_found", "There are /v1, /v1/<command> and /mcp"),
        }
    }
}
fn is_name(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}
fn failed(status: u16, code: &str, message: &str) -> Answer {
    let error = Json::object([("code", Json::text(code)), ("message", Json::text(message))]);
    Answer::json(status, Json::object([("error", error)]).to_string())
}
fn message_of(error: &Json) -> &str {
    error.get("message").and_then(Json::as_text).unwrap_or("It failed")
}
fn read(body: &[u8]) -> Result<Json, String> {
    std::str::from_utf8(body).map_err(|_| "The body is not UTF-8".to_string()).and_then(Json::read)
}

impl Answers {
    /// Name, description and input of every command, with what it does outside
    fn commands(&self) -> Answer {
        match self.behind.ask("tools/list", Json::object([])) {
            Ok(list) => {
                let tools = list.get("tools").cloned().unwrap_or(Json::List(Vec::new()));
                Answer::json(200, Json::object([("commands", tools)]).to_string())
            }
            Err(error) => failed(502, "no_answer", message_of(&error)),
        }
    }
    fn command(&self, name: &str, body: &[u8]) -> Answer {
        let input = if body.is_empty() { Ok(Json::object([])) } else { read(body) };
        let input = match input {
            Ok(input @ Json::Object(_)) => input,
            Ok(_) => return failed(400, "no_object", "Send the input of the command as a JSON object"),
            Err(why) => return failed(400, "no_json", &why),
        };
        match self.behind.ask("tools/call", Json::object([("name", Json::text(name)), ("arguments", input)])) {
            Ok(result) => plain(&result),
            Err(error) => failed(502, "no_answer", message_of(&error)),
        }
    }
    fn mcp(&self, body: &[u8]) -> Answer {
        let respond = |id: Json, field: &str, value: Json| {
            let answer = Json::object([("jsonrpc", Json::text("2.0")), ("id", id), (field, value)]);
            Answer::json(200, answer.to_string())
        };
        let message = match read(body) {
            Ok(message @ Json::Object(_)) => message,
            Ok(_) => return respond(Json::Null, "error", problem(-32600, "Send one message as a JSON object")),
            Err(why) => return respond(Json::Null, "error", problem(-32700, &why)),
        };
        // Notifications, and answers to questions that nobody asked
        let (Some(method), Some(id)) = (message.get("method").and_then(Json::as_text), message.get("id")) else {
            return Answer::json(202, "");
        };
        let params = message.get("params").cloned().unwrap_or(Json::object([]));
        let result = if method == "initialize" {
            self.behind.about().map(|about| begun(about, &params)).map_err(|why| problem(-32603, &why))
        } else {
            self.behind.ask(method, params)
        };
        match result {
            Ok(result) => respond(id.clone(), "result", result),
            Err(error) => respond(id.clone(), "error", error),
        }
    }
}
/// One program answers all agents, so what it agreed on with the service does not count for them.
fn begun(mut about: Json, params: &Json) -> Json {
    let wanted = params.get("protocolVersion").and_then(Json::as_text);
    let version = VERSIONS.into_iter().find(|one| wanted == Some(one)).unwrap_or(VERSIONS[0]);
    about.set("protocolVersion", Json::text(version));
    about
}
/// What a tool gave, without the wrapping of MCP
fn plain(result: &Json) -> Answer {
    let parts = result.get("content").and_then(Json::as_list).unwrap_or_default();
    let of = |kind: &str| parts.iter().find(|part| part.get("type").and_then(Json::as_text) == Some(kind));
    let text = of("text").and_then(|part| part.get("text")).and_then(Json::as_text).unwrap_or_default();
    if result.get("isError") == Some(&Json::Bool(true)) {
        let message = Json::read(text).ok().and_then(|all| all.get("error")?.as_text().map(String::from));
        return failed(400, "refused", message.as_deref().unwrap_or(text));
    }
    match of("image") {
        Some(image) => {
            let field = |name| image.get(name).cloned().unwrap_or(Json::Null);
            let picture = Json::object([("mime", field("mimeType")), ("base64", field("data"))]);
            Answer::json(200, Json::object([("picture", picture), ("note", Json::text(text))]).to_string())
        }
        // It is JSON already.
        None => Answer::json(200, text),
    }
}
