//! `agent-service run` answers agents over HTTP, and `agent-service key` says who they are. `agent-service talk` is the
//! agent inside, and `agent-service model` says which model it uses.

use service::answers::Answers;
use service::behind::Behind;
use service::http::Server;
use service::json::Json;
use service::keys::Keys;
use service::models::Models;
use service::talk::{serve, Limits};
use service::voice::Voice;
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;

const HELP: &str = "\
agent-service run --keys <file> [--port <n>] -- <program> <argument>...
    Answers on 127.0.0.1 alone: GET /v1, POST /v1/<command>, POST /mcp.
    The program is the one that serves the tools over standard input.
agent-service key add <name> --keys <file>       Makes a key and shows it once
agent-service key remove <name> --keys <file>    Takes it back, at once
agent-service key list --keys <file>

agent-service talk --models <file> [--act] [--steps <n>] [--tokens <n>] [--dollars <n>] -- <program> <argument>...
    Talks to the chosen model, one line of JSON for each question and each part of an answer. With --act it may use
    the browser and write, otherwise it only reads. The limits are for one question.
agent-service model add --models <file> --provider <name> --model <name> [--name <own name>] [--effort <level>]
    Reads the key from standard input. Instead of --provider: --format anthropic|openai --address <https://…>
agent-service model choose|remove <own name> --models <file>
agent-service model list --models <file>";
const PORT: u16 = 7337;

fn main() -> ExitCode {
    match run(std::env::args().skip(1).collect()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(why) => {
            eprintln!("error: {why}");
            ExitCode::FAILURE
        }
    }
}
/// Takes `--name value` out of the words.
fn option(words: &mut Vec<String>, name: &str) -> Result<Option<String>, String> {
    let Some(at) = words.iter().position(|word| word == name) else {
        return Ok(None);
    };
    if at + 1 == words.len() {
        return Err(format!("{name} needs a value"));
    }
    words.remove(at);
    Ok(Some(words.remove(at)))
}
fn run(mut words: Vec<String>) -> Result<(), String> {
    let program = words.iter().position(|word| word == "--").map(|at| words.split_off(at).split_off(1));
    let keys = option(&mut words, "--keys")?;
    let port = option(&mut words, "--port")?;
    if matches!(words.first().map(String::as_str), Some("talk" | "model")) {
        return own_model(words, program);
    }
    let words: Vec<&str> = words.iter().map(String::as_str).collect();
    if words.is_empty() || words == ["help"] {
        println!("{HELP}");
        return Ok(());
    }
    let keys = Keys::at(keys.ok_or("Name the file of the keys with --keys")?);
    match &words[..] {
        ["run"] => {
            let program = program.filter(|all| !all.is_empty()).ok_or("Name the program of the tools after --")?;
            let port = port.map_or(Ok(PORT), |text| text.parse().map_err(|_| format!("{text} is no port")))?;
            let server = Server::open(port).map_err(|e| format!("Port {port} can not be used: {e}"))?;
            let agents = keys.names()?.len();
            let s = if agents == 1 { "" } else { "s" };
            println!("http://{} for {agents} agent{s}, process {}", server.address, std::process::id());
            server.run(Arc::new(Answers { keys, behind: Behind::new(program) })).map_err(|e| e.to_string())
        }
        ["key", "add", name] => {
            println!("{}", keys.add(name)?);
            eprintln!("This key is shown only now. Agents send it as Authorization: Bearer <key>");
            Ok(())
        }
        ["key", "remove", name] => match keys.remove(name)? {
            true => Ok(()),
            false => Err(format!("There is no agent {name}")),
        },
        ["key", "list"] => {
            keys.names()?.iter().for_each(|name| println!("{name}"));
            Ok(())
        }
        _ => Err(format!("This is no command\n{HELP}")),
    }
}

fn own_model(mut words: Vec<String>, program: Option<Vec<String>>) -> Result<(), String> {
    let file = PathBuf::from(option(&mut words, "--models")?.ok_or("Name the file of the models with --models")?);
    let voice = Voice::at(file.with_file_name("voice"));
    let models = Models::at(file);
    if words[0] == "talk" {
        let mut number = |name: &str| option(&mut words, name);
        let wrong = |text: String| format!("{text} is no number");
        let mut limits = Limits::default();
        if let Some(text) = number("--steps")? {
            limits.steps = text.parse().map_err(|_| wrong(text))?;
        }
        if let Some(text) = number("--tokens")? {
            limits.tokens = text.parse().map_err(|_| wrong(text))?;
        }
        if let Some(text) = number("--dollars")? {
            limits.dollars = text.parse().map_err(|_| wrong(text))?;
        }
        let may_act = match &words[1..] {
            [] => false,
            [act] if act == "--act" => true,
            [word, ..] => return Err(format!("talk does not know {word}")),
        };
        let program = program.filter(|all| !all.is_empty()).ok_or("Name the program of the tools after --")?;
        let behind = Behind::new(program);
        serve(&models, &behind, &voice, limits, may_act, std::io::stdin().lock(), std::io::stdout());
        return Ok(());
    }
    let mut asked = Json::object([]);
    for name in ["provider", "format", "address", "model", "name", "effort"] {
        if let Some(value) = option(&mut words, &format!("--{name}"))? {
            asked.set(name, Json::Text(value));
        }
    }
    let words: Vec<&str> = words.iter().map(String::as_str).collect();
    match &words[..] {
        ["model", "add"] => {
            let mut key = String::new();
            std::io::stdin().read_line(&mut key).map_err(|e| e.to_string())?;
            asked.set("key", Json::Text(key));
            println!("{}", models.add(&asked)?.name);
            Ok(())
        }
        ["model", "choose", name] => models.choose(name),
        ["model", "remove", name] => models.remove(name),
        ["model", "list"] => {
            println!("{}", models.list()?);
            Ok(())
        }
        _ => Err(format!("This is no command\n{HELP}")),
    }
}
