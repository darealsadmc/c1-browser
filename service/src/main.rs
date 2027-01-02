//! `agent-service run` answers agents over HTTP, and `agent-service key` says who they are.

use service::answers::Answers;
use service::behind::Behind;
use service::http::Server;
use service::keys::Keys;
use std::process::ExitCode;
use std::sync::Arc;

const HELP: &str = "\
agent-service run --keys <file> [--port <n>] -- <program> <argument>...
    Answers on 127.0.0.1 alone: GET /v1, POST /v1/<command>, POST /mcp.
    The program is the one that serves the tools over standard input.
agent-service key add <name> --keys <file>       Makes a key and shows it once
agent-service key remove <name> --keys <file>    Takes it back, at once
agent-service key list --keys <file>";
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
