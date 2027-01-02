//! The agent inside: a conversation with the model that the person chose. It asks the model, runs the commands it wants,
//! and goes on until the question is answered, a limit is reached or the person stops it.

use crate::behind::Behind;
use crate::format::{self, Call, End, Given, Heard, Question, Reply, Stream, Used, Wrong};
use crate::json::Json;
use crate::models::{said, without, Model, Models};
use crate::points::{points_in, HOW_TO_POINT};
use crate::sound::{devices, Device, Devices};
use crate::tongues;
use crate::voice::Voice;
use crate::web::{send, Request, Stop};
use std::cell::Cell;
use std::io::{BufRead, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, RecvTimeoutError};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

const LONGEST_QUESTION: usize = 100_000;
/// Letters that one command may give the model. The commands give pages, so this is for what forgot to.
const LONGEST_ANSWER: usize = 400_000;
const TRIES: u32 = 5;
const LONGEST_WAIT: u64 = 60;
/// These draw a view in a chat of another program. Here the page is beside the conversation.
const VIEWS: &str = "show_";

/// For one question
#[derive(Clone, Copy)]
pub struct Limits {
    pub steps: u32,
    /// Read anew and written
    pub tokens: u64,
    pub dollars: f64,
}
impl Default for Limits {
    fn default() -> Limits {
        Limits { steps: 60, tokens: 2_000_000, dollars: 5.0 }
    }
}
pub type Tell<'a> = &'a (dyn Fn(Json) + Sync);

fn line<const N: usize>(is: &str, more: [(&str, Json); N]) -> Json {
    let mut line = Json::object([("is", Json::text(is))]);
    more.into_iter().for_each(|(name, value)| line.set(name, value));
    line
}
fn failed(is: &str, why: impl Into<String>) -> Json {
    line(is, [("why", Json::Text(why.into()))])
}

pub struct Talk<'a> {
    behind: &'a Behind,
    limits: Limits,
    stop: Stop,
    may_act: bool,
    words: String,
    /// What the model may use, and whether that only reads
    tools: Vec<(Json, bool)>,
    messages: Vec<Json>,
    /// A conversation has the form of one provider, and its thinking belongs to one model.
    of: Option<(String, String, String)>,
}
impl<'a> Talk<'a> {
    pub fn new(behind: &'a Behind, limits: Limits, stop: Stop, may_act: bool) -> Talk<'a> {
        let (words, tools, messages) = (String::new(), Vec::new(), Vec::new());
        Talk { behind, limits, stop, may_act, words, tools, messages, of: None }
    }
    /// Fetches the commands, once for a conversation: whatever stands before its first question must stay as it was.
    fn begin(&mut self) -> Result<(), String> {
        if !self.words.is_empty() {
            return Ok(());
        }
        let about = self.behind.about()?;
        let list = self.behind.ask("tools/list", Json::object([])).map_err(|error| message_of(&error))?;
        let tools = list.get("tools").and_then(Json::as_list).unwrap_or_default().iter();
        let reads = |tool: &Json| tool.at(&["annotations", "readOnlyHint"]) == Some(&Json::Bool(true));
        let is_view = |tool: &Json| tool.text_at(&["name"]).is_some_and(|name| name.starts_with(VIEWS));
        let usable = tools.filter(|tool| !is_view(tool)).map(|tool| (tool.clone(), reads(tool)));
        self.tools = usable.filter(|(_, reads)| *reads || self.may_act).collect();
        let how = about.text_at(&["instructions"]).unwrap_or_default();
        self.words = format!("You talk to a person who looks at a recording in this browser. {HOW_TO_POINT}\n\n{how}");
        Ok(())
    }
    /// One question of the person, until its answer. Everything worth seeing goes to `tell`.
    pub fn ask(&mut self, text: &str, model: &Model, key: Option<&str>, tell: Tell) {
        let begun = Instant::now();
        let ms = || Json::number(begun.elapsed().as_millis());
        let (mut used, mut cost, mut steps) = (Used::default(), Some(0.0), 0);
        let end = self.answer(text, model, key, tell, |one| {
            steps += 1;
            used.input += one.input + one.stored;
            used.cached += one.cached;
            used.output += one.output;
            cost = cost.zip(model.cost_of(one)).map(|(all, one)| all + one);
            (steps, used.input + used.output, cost.unwrap_or(0.0))
        });
        let mut last = match end {
            Ok(None) => line("done", []),
            Ok(Some(limit)) => failed("limit", limit),
            Err(_) if self.stop.is_over() => line("stopped", []),
            Err(why) => failed("failed", without(&why, key)),
        };
        last.set("ms", ms());
        last.set("steps", Json::number(steps));
        last.set("read", Json::number(used.input));
        last.set("cached", Json::number(used.cached));
        last.set("written", Json::number(used.output));
        last.set("cost", cost.filter(|_| steps > 0).map_or(Json::Null, Json::number));
        tell(last);
    }
    /// The limit that was reached, or None when the question is answered
    fn answer(
        &mut self,
        text: &str,
        model: &Model,
        key: Option<&str>,
        tell: Tell,
        mut count: impl FnMut(&Used) -> (u32, u64, f64),
    ) -> Result<Option<String>, String> {
        let format = format::of(&model.format).ok_or("There is no such format")?;
        let of = (model.format.clone(), model.address.clone(), model.model.clone());
        if self.of.as_ref().is_some_and(|was| *was != of) {
            return Err("This conversation was with another model. Begin a new one".into());
        }
        self.begin()?;
        self.of = Some(of);
        tell(line("ready", [("model", Json::text(&*model.name))]));
        self.messages.push(format.asked(text));
        loop {
            let reply = self.reply(format, model, key, tell)?;
            let (steps, tokens, dollars) = count(&reply.used);
            for text in reply.said.iter().filter(|text| !text.trim().is_empty()) {
                tell(line("said", [("pieces", points_in(text))]));
            }
            self.messages.extend(reply.message);
            match reply.end {
                End::Done => return Ok(None),
                End::Cut => return Err("The answer was longer than the model can write at once".into()),
                End::Full => return Err("The conversation is too long for this model. Begin a new one".into()),
                End::Refused(why) => return Err(format!("The provider refused to answer: {why}")),
                End::Calls => {}
            }
            let given = self.run(reply.calls, tell);
            self.messages.extend(format.given(given));
            if self.stop.is_over() {
                return Err("stopped".into());
            }
            let Limits { steps: most, tokens: most_tokens, dollars: most_dollars } = self.limits;
            let reached = [
                (steps >= most, format!("{most} steps")),
                (tokens >= most_tokens, format!("{most_tokens} tokens")),
                (dollars >= most_dollars, format!("{most_dollars} dollars")),
            ];
            if let Some((_, limit)) = reached.into_iter().find(|(is_reached, _)| *is_reached) {
                return Ok(Some(limit));
            }
        }
    }
    /// Asks the model, and again when the provider is busy. Nothing was run before an answer is whole.
    fn reply(
        &self,
        format: &dyn format::Format,
        model: &Model,
        key: Option<&str>,
        tell: Tell,
    ) -> Result<Reply, String> {
        let tools: Vec<Json> = self.tools.iter().map(|(tool, _)| tool.clone()).collect();
        let question = Question { model, words: &self.words, tools: &tools, messages: &self.messages };
        let body = format.body(&question).to_string();
        let address = format!("{}{}", model.address, format.path());
        let mut tried = 0;
        loop {
            let (wrong, wait) = match self.once(format, &address, format.fields(model, key), body.as_bytes(), tell) {
                Ok(reply) => return Ok(reply),
                Err(wrong) => wrong,
            };
            tried += 1;
            if self.stop.is_over() || !wrong.may_pass || tried == TRIES {
                return Err(wrong.why);
            }
            let wait = wait.unwrap_or(1 << tried).min(LONGEST_WAIT);
            let why = without(&wrong.why, key);
            tell(line("waits", [("why", Json::Text(why)), ("seconds", Json::number(wait))]));
            let until = Instant::now() + Duration::from_secs(wait);
            while Instant::now() < until && !self.stop.is_over() {
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    }
    fn once(
        &self,
        format: &dyn format::Format,
        address: &str,
        mut fields: Vec<(&'static str, String)>,
        body: &[u8],
        tell: Tell,
    ) -> Result<Reply, (Wrong, Option<u64>)> {
        fields.push(("Content-Type", "application/json".into()));
        let passing = |why: String| (Wrong::passing(why), None);
        let mut answer =
            send(&Request { method: "POST", address, fields, body, may_move: false }, &self.stop).map_err(passing)?;
        let (status, wait) = (answer.status, answer.wait);
        if status != 200 {
            let why = said(status, &answer.all(1 << 20).unwrap_or_default());
            return Err((Wrong { why, may_pass: matches!(status, 408 | 409 | 429 | 500..) }, wait));
        }
        let (mut stream, mut listener) = (Stream::default(), format.listener());
        loop {
            let bytes = answer.more().map_err(passing)?;
            if bytes.is_empty() {
                return listener.end().map_err(|wrong| (wrong, None));
            }
            for event in stream.take(&bytes).map_err(|wrong| (wrong, None))? {
                for heard in listener.take(&event).map_err(|wrong| (wrong, None))? {
                    match heard {
                        Heard::Part(text) => tell(line("part", [("text", Json::Text(text))])),
                        Heard::Thinks(text) => tell(line("thinks", [("text", Json::Text(text))])),
                    }
                }
            }
        }
    }
    /// What only reads runs side by side. What changes something runs alone and in the order the model gave.
    fn run(&self, calls: Vec<Call>, tell: Tell) -> Vec<(String, Given)> {
        let reads = |call: &Call| self.tools.iter().any(|(tool, reads)| *reads && is_named(tool, &call.name));
        let all_read = calls.iter().all(reads);
        let mut given = Vec::new();
        for some in calls.chunks(if all_read { 4 } else { 1 }) {
            given.extend(std::thread::scope(|scope| {
                let running: Vec<_> = some.iter().map(|call| scope.spawn(|| self.one(call, tell))).collect();
                let ended = running.into_iter().map(|one| one.join().unwrap_or_else(|_| wrong("The command failed")));
                ended.collect::<Vec<_>>()
            }));
        }
        calls.into_iter().map(|call| call.id).zip(given).collect()
    }
    fn one(&self, call: &Call, tell: Tell) -> Given {
        let begun = Instant::now();
        let id = || ("id", Json::text(&*call.id));
        let about = match &call.input {
            Ok(input) => input.to_string().chars().take(300).collect(),
            Err(_) => String::new(),
        };
        tell(line("asks", [id(), ("tool", Json::text(&*call.name)), ("about", Json::Text(about))]));
        let given = self.given(call);
        let letters = Json::number(given.text.chars().count());
        let ms = Json::number(begun.elapsed().as_millis());
        let mut got = line("got", [id(), ("ok", Json::Bool(!given.is_error)), ("letters", letters), ("ms", ms)]);
        if given.is_error {
            got.set("why", Json::Text(given.text.chars().take(300).collect()));
        }
        tell(got);
        given
    }
    fn given(&self, call: &Call) -> Given {
        if self.stop.is_over() {
            return wrong("The person stopped this. It did not run");
        }
        if !self.tools.iter().any(|(tool, _)| is_named(tool, &call.name)) {
            return wrong("There is no such command, or the person has not allowed it");
        }
        let input = match &call.input {
            Ok(input) => input.clone(),
            Err(text) => return wrong(Json::object([("INVALID_JSON", Json::text(&**text))]).to_string()),
        };
        let params = Json::object([("name", Json::text(&*call.name)), ("arguments", input)]);
        match self.behind.ask_until("tools/call", params, || self.stop.is_over()) {
            Ok(result) => given_by(&result),
            Err(error) => wrong(message_of(&error)),
        }
    }
}
fn is_named(tool: &Json, name: &str) -> bool {
    tool.text_at(&["name"]) == Some(name)
}
fn message_of(error: &Json) -> String {
    error.text_at(&["message"]).unwrap_or("It failed").to_string()
}
fn wrong(why: impl Into<String>) -> Given {
    Given { text: why.into(), picture: None, is_error: true }
}
fn given_by(result: &Json) -> Given {
    let parts = result.get("content").and_then(Json::as_list).unwrap_or_default();
    let texts: Vec<&str> = parts.iter().filter_map(|part| part.text_at(&["text"])).collect();
    let text = texts.join("\n");
    if text.chars().count() > LONGEST_ANSWER {
        return wrong(format!("The answer has more than {LONGEST_ANSWER} letters. Ask for less at once"));
    }
    let picture = parts.iter().find_map(|part| Some((part.text_at(&["mimeType"])?, part.text_at(&["data"])?)));
    let picture = picture.map(|(mime, data)| (mime.to_string(), data.to_string()));
    Given { text, picture, is_error: result.get("isError") == Some(&Json::Bool(true)) }
}

enum Work {
    Ask(String),
    Add(Json),
    New { may_act: bool },
}
const KNOWN: &str = "There are ask, stop, new, models, add, choose, remove, voice, install_voice and listen";
/// Every work ends with one of these lines, and says none of them before.
const LAST: [&str; 7] = ["done", "limit", "stopped", "failed", "models", "refused", "new"];

fn shown(device: &Device) -> Json {
    let text = |text: &str| Json::text(text);
    Json::object([("id", text(&device.id)), ("name", text(&device.name)), ("kind", text(device.kind.name()))])
}
/// How often it looks whether somebody has put a microphone or headphones in or out
const LOOK: Duration = Duration::from_secs(2);

/// Lines of JSON come in until the input ends: `ask`, `stop`, `new`, `models`, `add`, `choose` and `remove` for the models,
/// and `voice`, `install_voice` and `listen` for speech, which goes on beside an answer.
pub fn serve(
    models: &Models,
    behind: &Behind,
    voice: &Voice,
    limits: Limits,
    may_act: bool,
    input: impl BufRead,
    output: impl Write + Send,
) {
    let output = Mutex::new(output);
    let tell = |line: Json| {
        let mut output = output.lock().unwrap_or_else(PoisonError::into_inner);
        let _ = writeln!(output, "{line}").and_then(|()| output.flush());
    };
    let list = |tell: Tell| match models.list() {
        Ok(mut all) => {
            all.set("is", Json::text("models"));
            tell(all);
        }
        Err(why) => tell(failed("refused", why)),
    };
    // Whoever shows a conversation learns from this that what was said before is not known any more.
    tell(line("began", [("act", Json::Bool(may_act))]));
    let stop = Stop::default();
    let is_busy = Arc::new(AtomicBool::new(false));
    let (to, works) = channel();
    std::thread::scope(|scope| {
        let (stop_of, busy) = (stop.clone(), is_busy.clone());
        let (tell, list) = (&tell, &list);
        scope.spawn(move || {
            // It is free before the last line of a work is out: whoever reads that line can ask at once.
            let tell = &|line: Json| {
                if line.text_at(&["is"]).is_some_and(|is| LAST.contains(&is)) {
                    busy.store(false, Ordering::SeqCst);
                }
                tell(line);
            };
            let mut talk = Talk::new(behind, limits, stop_of.clone(), may_act);
            for work in works {
                match work {
                    Work::Ask(text) => {
                        tell(line("asked", [("text", Json::text(&*text))]));
                        match models.chosen() {
                            Ok((model, key)) => talk.ask(&text, &model, key.as_deref(), tell),
                            Err(why) => tell(failed("failed", why)),
                        }
                    }
                    Work::Add(asked) => match models.add(&asked) {
                        Ok(_) => list(tell),
                        Err(why) => tell(failed("refused", without(&why, asked.text_at(&["key"])))),
                    },
                    Work::New { may_act } => {
                        talk = Talk::new(behind, limits, stop_of.clone(), may_act);
                        tell(line("new", [("act", Json::Bool(may_act))]));
                    }
                }
            }
        });
        let (ends, over) = channel::<()>();
        let mut over = Some(over);
        let say_devices = move |Devices { microphones, output }: Devices| {
            let microphones = Json::List(microphones.iter().map(shown).collect());
            tell(line(
                "devices",
                [("microphones", microphones), ("output", output.as_ref().map_or(Json::Null, shown))],
            ));
        };
        // What speech to text is doing. `why` says what went wrong.
        let speech = move |state: &str, more: Option<(&str, Json)>| {
            let mut line = line("voice", [("state", Json::text(state)), ("size", Json::number(voice.size()))]);
            more.into_iter().for_each(|(name, value)| line.set(name, value));
            tell(line);
        };
        let rest = move |why: Option<String>| {
            speech(voice.state(), why.map(|why| ("why", Json::Text(why))));
        };
        let install = move || {
            let (shown, all) = (Cell::new(None), voice.size().max(1));
            let done = voice.fetch(|has| {
                let part = has * 100 / all;
                if shown.replace(Some(part)) != Some(part) {
                    speech("loading", Some(("percent", Json::number(part))));
                }
            });
            rest(done.err());
        };
        let listen = move |microphone: Option<String>| match voice.listen(
            microphone.as_deref(),
            |level| tell(line("hears", [("level", Json::number(level))])),
            |text| tell(line("writes", [("text", Json::text(text))])),
        ) {
            Ok(Some(text)) => tell(line("heard", [("text", Json::Text(text))])),
            Ok(None) => rest(None),
            Err(why) => rest(Some(why)),
        };
        let begin = |work: Work| {
            if is_busy.swap(true, Ordering::SeqCst) {
                return tell(failed("refused", "It is still answering. Stop it first"));
            }
            stop.again();
            let _ = to.send(work);
        };
        for text in input.lines().map_while(Result::ok) {
            let line = match Json::read(&text) {
                Ok(line) => line,
                Err(why) => {
                    tell(failed("refused", why));
                    continue;
                }
            };
            let done = |result: Result<(), String>| match result {
                Ok(()) => list(&tell),
                Err(why) => tell(failed("refused", why)),
            };
            let Json::Object(fields) = &line else {
                tell(failed("refused", "A line is an object"));
                continue;
            };
            match fields.first().map(|(name, value)| (name.as_str(), value)) {
                Some(("ask", Json::Text(text))) if text.trim().is_empty() => {
                    tell(failed("refused", "Nothing was asked"))
                }
                Some(("ask", Json::Text(text))) if text.chars().count() > LONGEST_QUESTION => {
                    tell(failed("refused", format!("A question takes up to {LONGEST_QUESTION} letters")));
                }
                Some(("ask", Json::Text(text))) => begin(Work::Ask(text.clone())),
                Some(("stop", _)) => stop.now(),
                Some(("new", how)) => {
                    begin(Work::New { may_act: how.get("act").map_or(may_act, |act| *act == Json::Bool(true)) })
                }
                Some(("models", _)) => list(&tell),
                Some(("add", asked)) => begin(Work::Add(asked.clone())),
                Some(("choose", Json::Text(name))) => done(models.choose(name)),
                Some(("remove", Json::Text(name))) => done(models.remove(name)),
                Some(("voice", _)) => {
                    let known = tongues::all().map(|(language, _)| Json::text(language)).collect();
                    tell(self::line("languages", [("languages", Json::List(known))]));
                    say_devices(devices());
                    rest(line.text_at(&["language"]).and_then(|language| voice.speaks(language).err()));
                    if let Some(over) = over.take() {
                        scope.spawn(move || {
                            let mut last = devices();
                            while over.recv_timeout(LOOK) == Err(RecvTimeoutError::Timeout) {
                                let now = devices();
                                if now != last {
                                    say_devices(now.clone());
                                    last = now;
                                }
                            }
                        });
                    }
                }
                Some(("install_voice", _)) => drop(scope.spawn(install)),
                Some(("listen", Json::Bool(true))) => match voice.start() {
                    Ok(()) => {
                        let microphone = line.text_at(&["microphone"]).map(str::to_string);
                        scope.spawn(move || listen(microphone));
                    }
                    Err(why) => rest(Some(why)),
                },
                Some(("listen", how)) => voice.end(*how == Json::Bool(false)),
                _ => tell(failed("refused", KNOWN)),
            }
        }
        stop.now();
        voice.close();
        drop(ends);
        drop(to);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufReader, Read, Result};
    use std::sync::mpsc::{Receiver, Sender};

    /// Somebody who reads a line at once, while the program is still busy with having written it.
    struct Reader(Sender<String>, String);
    impl Write for Reader {
        fn write(&mut self, bytes: &[u8]) -> Result<usize> {
            self.1 += &String::from_utf8_lossy(bytes);
            if self.1.ends_with('\n') {
                let _ = self.0.send(std::mem::take(&mut self.1));
            }
            Ok(bytes.len())
        }
        fn flush(&mut self) -> Result<()> {
            std::thread::sleep(std::time::Duration::from_millis(50));
            Ok(())
        }
    }
    struct Writer(Receiver<&'static str>);
    impl Read for Writer {
        fn read(&mut self, to: &mut [u8]) -> Result<usize> {
            let line = self.0.recv().unwrap_or_default();
            to[..line.len()].copy_from_slice(line.as_bytes());
            Ok(line.len())
        }
    }

    #[test]
    fn a_question_right_after_an_answer_is_taken() {
        let models = Models::at(std::env::temp_dir().join("no-models-here.json"));
        let behind = Behind::new(vec!["nothing".into()]);
        let voice = Voice::at("no-voice-here");
        let ((says, said), (to, lines)) = (channel(), channel());
        std::thread::scope(|scope| {
            let input = BufReader::new(Writer(said));
            scope.spawn(|| serve(&models, &behind, &voice, Limits::default(), false, input, Reader(to, String::new())));
            for _ in 0..3 {
                says.send("{\"ask\":\"Hello\"}\n").unwrap();
                let end = lines.iter().find(|line| LAST.iter().any(|is| line.contains(&format!("\"{is}\"")))).unwrap();
                assert!(end.contains("No model was added"), "{end}");
            }
            drop(says);
        });
    }
}
