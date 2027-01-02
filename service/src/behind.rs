//! The commands that are still JavaScript: one Node program behind the service answers them for every agent, in the form
//! of MCP over its standard input. When it ends, whoever waits is told, and the next question starts a new one.

use crate::json::Json;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

const VERSION: &str = "2025-11-25";

/// Number of a question -> who waits for its answer
type Waiting = Arc<Mutex<HashMap<u64, Sender<Json>>>>;

struct Running {
    child: Child,
    input: ChildStdin,
    waiting: Waiting,
    /// What it said of itself at the beginning
    about: Json,
}
pub struct Behind {
    program: Vec<String>,
    now: Mutex<Option<Running>>,
    asked: Mutex<u64>,
}
/// Somebody who held it may have panicked. What it holds is whole in every moment.
fn held<T>(of: &Mutex<T>) -> MutexGuard<'_, T> {
    of.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Behind {
    /// The program and its arguments. Nothing is started until somebody asks.
    pub fn new(program: Vec<String>) -> Behind {
        Behind { program, now: Mutex::new(None), asked: Mutex::new(0) }
    }
    /// The result of a method, or the error as JSON-RPC has it
    pub fn ask(&self, method: &str, params: Json) -> Result<Json, Json> {
        let answer = self.send(method, params).and_then(|(answer, _)| answer.recv().map_err(|_| ended()));
        result_of(&answer.map_err(|why| problem(-32603, &why))?)
    }
    /// The same, but it ends as soon as `is_over` holds. The program is told that nobody waits any more.
    pub fn ask_until(&self, method: &str, params: Json, is_over: impl Fn() -> bool) -> Result<Json, Json> {
        let (answer, id) = self.send(method, params).map_err(|why| problem(-32603, &why))?;
        loop {
            match answer.recv_timeout(Duration::from_millis(50)) {
                Ok(answer) => return result_of(&answer),
                Err(RecvTimeoutError::Disconnected) => return Err(problem(-32603, &ended())),
                Err(RecvTimeoutError::Timeout) if is_over() => break,
                Err(RecvTimeoutError::Timeout) => {}
            }
        }
        if let Some(running) = held(&self.now).as_mut() {
            held(&running.waiting).remove(&id);
            let params = Json::object([("requestId", Json::number(id))]);
            let (version, method) = (Json::text("2.0"), Json::text("notifications/cancelled"));
            let note = Json::object([("jsonrpc", version), ("method", method), ("params", params)]);
            let _ = writeln!(running.input, "{note}").and_then(|()| running.input.flush());
        }
        Err(problem(-32800, "Stopped by the person"))
    }
    /// What the program said at its beginning: its name, what it can do and how to use it
    pub fn about(&self) -> Result<Json, String> {
        let mut now = held(&self.now);
        self.started(&mut now).map(|running| running.about.clone())
    }
    /// Where the answer comes, and the number of the question
    fn send(&self, method: &str, params: Json) -> Result<(Receiver<Json>, u64), String> {
        let mut now = held(&self.now);
        let id = self.next();
        let (to, answer) = channel();
        let running = self.started(&mut now)?;
        held(&running.waiting).insert(id, to);
        let question = Json::object([
            ("jsonrpc", Json::text("2.0")),
            ("id", Json::number(id)),
            ("method", Json::text(method)),
            ("params", params),
        ]);
        if writeln!(running.input, "{question}").and_then(|()| running.input.flush()).is_err() {
            stop(now.take());
            return Err(ended());
        }
        Ok((answer, id))
    }
    fn next(&self) -> u64 {
        let mut asked = held(&self.asked);
        *asked += 1;
        *asked
    }
    fn started<'a>(&self, now: &'a mut Option<Running>) -> Result<&'a mut Running, String> {
        let is_over = now.as_mut().is_none_or(|running| !matches!(running.child.try_wait(), Ok(None)));
        if is_over {
            stop(now.take());
            *now = Some(start(&self.program)?);
        }
        now.as_mut().ok_or_else(ended)
    }
}
impl Drop for Behind {
    fn drop(&mut self) {
        stop(held(&self.now).take());
    }
}

fn result_of(answer: &Json) -> Result<Json, Json> {
    match (answer.get("result"), answer.get("error")) {
        (Some(result), _) => Ok(result.clone()),
        (_, Some(error)) => Err(error.clone()),
        _ => Err(problem(-32603, "The answer holds nothing")),
    }
}
fn start(program: &[String]) -> Result<Running, String> {
    let [name, arguments @ ..] = program else {
        return Err("No program for the other commands was named".into());
    };
    let mut command = Command::new(name);
    command.args(arguments).stdin(Stdio::piped()).stdout(Stdio::piped());
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000); // No window of its own
    let mut child = command.spawn().map_err(|e| format!("{name} did not start: {e}"))?;
    let (Some(mut input), Some(output)) = (child.stdin.take(), child.stdout.take()) else {
        return Err(format!("{name} has no input or output"));
    };
    let mut lines = BufReader::new(output).lines();
    let hello = Json::object([
        ("protocolVersion", Json::text(VERSION)),
        ("capabilities", Json::object([])),
        ("clientInfo", Json::object([("name", Json::text("service")), ("version", Json::text("1"))])),
    ]);
    let first = Json::object([
        ("jsonrpc", Json::text("2.0")),
        ("id", Json::number(0)),
        ("method", Json::text("initialize")),
        ("params", hello),
    ]);
    let begun = "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}";
    let sent = writeln!(input, "{first}\n{begun}").and_then(|()| input.flush());
    let about = match lines.next() {
        Some(Ok(line)) if sent.is_ok() => Json::read(&line)?,
        _ => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("{name} ended at once"));
        }
    };
    let waiting = Waiting::default();
    let answers = waiting.clone();
    std::thread::spawn(move || {
        for line in lines.map_while(Result::ok) {
            let Ok(message) = Json::read(&line) else { continue };
            // Notifications and questions of the program have nobody here who could take them.
            let Some(Json::Number(id)) = message.get("id").filter(|_| message.get("method").is_none()) else {
                continue;
            };
            let asker = id.parse().ok().and_then(|id: u64| held(&answers).remove(&id));
            if let Some(asker) = asker {
                let _ = asker.send(message);
            }
        }
        held(&answers).clear(); // Nobody waits for ever.
    });
    let about = about.get("result").cloned().ok_or_else(|| format!("{name} speaks no MCP"))?;
    Ok(Running { child, input, waiting, about })
}
/// Its input ends first, so that it can close what it has open.
fn stop(running: Option<Running>) {
    let Some(Running { mut child, input, .. }) = running else { return };
    drop(input);
    for _ in 0..50 {
        if !matches!(child.try_wait(), Ok(None)) {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let _ = child.kill();
    let _ = child.wait();
}
fn ended() -> String {
    "The program behind the service ended. Ask again: it starts anew".into()
}
pub fn problem(code: i32, message: &str) -> Json {
    Json::object([("code", Json::number(code)), ("message", Json::text(message))])
}
